import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import QRCode from "qrcode";
import { generateX25519Identity, identityToRecipient } from "age-encryption";
import { createSelfSigned, fingerprintOfPem } from "./phoneCert.ts";
import { firewallStateFor, type FirewallState } from "./phoneFirewall.ts";
import { startPickup, type Pickup } from "./phonePickup.ts";
import { createReceiver, sweepStaging, type PhoneIngest, type Receiver } from "./phoneReceiver.ts";
import { createPhoneInbox } from "./phoneInbox.ts";
import type { Store } from "./store/types.ts";
import {
  newToken,
  PENDING_TTL_MS,
  PhoneStore,
  type PhoneSecrets,
} from "./phoneState.ts";
import type { PhoneAwayRoute, PhoneStatus } from "../shared/types";

/**
 * Pairing and receiving, as one object the app starts with the window: it
 * makes the Mac's keys on first use, hands out pairing codes, runs the HTTPS
 * receiver while a phone is paired and watches Downloads for files sent by
 * hand. Nothing here touches the internet, so Offline mode does not stop it.
 */

export const PAIRING_PREFIX = "msp1:";

export interface PairingPayload {
  v: 1;
  /** the Mac's display name */
  mac: string;
  /** `<LocalHostName>.local`, which macOS answers by itself */
  host: string;
  /** the Mac's addresses when the code was made, tried when the name fails */
  addrs: string[];
  port: number;
  /** SHA-256 of the certificate, lower-case hex */
  fp: string;
  token: string;
  /** this phone's id */
  device: string;
  /** the age X25519 recipient the phone encrypts to */
  recipient: string;
}

export const encodePairing = (p: PairingPayload): string =>
  PAIRING_PREFIX + Buffer.from(JSON.stringify(p), "utf8").toString("base64url");

export function decodePairing(text: string): PairingPayload {
  const t = text.trim();
  if (!t.startsWith(PAIRING_PREFIX)) throw new Error("Not a Meeting Scribe pairing code.");
  const p = JSON.parse(Buffer.from(t.slice(PAIRING_PREFIX.length), "base64url").toString("utf8"));
  if (p?.v !== 1) throw new Error("This pairing code is from a newer version.");
  return p;
}

export interface PairingCode {
  text: string;
  /** the code as an SVG picture, black on white so any camera reads it */
  svg: string;
  deviceId: string;
}

export interface MacInfo {
  name: string;
  host: string;
  addrs: string[];
}

export interface PhoneLinkDeps {
  /** `<userData>/phone` */
  dir: string;
  ingest: PhoneIngest;
  mac: () => Promise<MacInfo>;
  /** the binary macOS's firewall knows this app by */
  exe: string;
  downloadsDir: string;
  onChange: () => void;
  now?: () => number;
  /** where the receiver listens; the defaults are what phones are told and
   *  every interface. A test binds one loopback port so macOS's firewall is
   *  never asked. */
  portOverride?: number;
  bindHost?: string;
  awayStore?: () => Promise<Store | null>;
  awayRoute?: () => Promise<PhoneAwayRoute | null | undefined>;
}

export interface PhoneLink {
  /** start what is already paired: the receiver and the Downloads pickup */
  start(): Promise<void>;
  pair(): Promise<PairingCode>;
  unpair(id: string): Promise<void>;
  setPickup(on: boolean): Promise<void>;
  status(): Promise<PhoneStatus>;
  stop(): Promise<void>;
}

const sh = (file: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) =>
    execFile(file, args, { timeout: 3000 }, (e, out) => (e ? reject(e) : resolve(out.trim()))),
  );

/** the Mac's own names, from the system and never from the network */
export async function readMacInfo(): Promise<MacInfo> {
  const ask = (key: string) => sh("/usr/sbin/scutil", ["--get", key]).catch(() => "");
  const [computer, local] = await Promise.all([ask("ComputerName"), ask("LocalHostName")]);
  const host = (local || os.hostname().replace(/\.local$/, "")) + ".local";
  return { name: computer || os.hostname(), host, addrs: localAddresses() };
}

/** Wi-Fi and Ethernet addresses a phone on the same network could reach;
 *  VPN, bridge and virtual interfaces are not on the phone's network */
export function localAddresses(
  ifaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces(),
): string[] {
  const out: string[] = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (!/^en\d+$/.test(name)) continue;
    for (const a of list ?? [])
      if (a.family === "IPv4" && !a.address.startsWith("169.254."))
        out.push(a.address);
  }
  return out;
}

export function createPhoneLink(deps: PhoneLinkDeps): PhoneLink {
  const now = deps.now ?? Date.now;
  const store = new PhoneStore(deps.dir, now);
  const staging = path.join(deps.dir, "incoming");
  const unknownDevices = new Set<string>();
  let inboxError: string | null = null;
  const inbox = createPhoneInbox({
    store: deps.awayStore ?? (async () => null),
    phones: store,
    secrets: () => store.secrets(),
    ingest: deps.ingest,
    stagingDir: path.join(deps.dir, "inbox-staging"),
    unknownDevice: (id) => {
      if (!unknownDevices.has(id) && unknownDevices.size < 100) {
        unknownDevices.add(id);
        deps.onChange();
      }
    },
    changed: deps.onChange,
    onError: (message) => {
      if (inboxError !== message) {
        inboxError = message;
        deps.onChange();
      }
    },
    now,
  });
  let receiver: Receiver | null = null;
  let port: number | null = null;
  let error: string | null = null;
  let pickup: Pickup | null = null;
  let timer: NodeJS.Timeout | undefined;
  let secrets: PhoneSecrets | null = null;
  let syncing: Promise<void> = Promise.resolve();

  async function ensureSecrets(): Promise<PhoneSecrets> {
    if (secrets) return secrets;
    secrets = await store.secrets();
    if (secrets) return secrets;
    const info = await deps.mac();
    // X25519 on purpose: the default post-quantum recipient is about 2,000
    // characters, too long for a QR code a phone camera reads comfortably
    const ageIdentity = await generateX25519Identity();
    const cert = createSelfSigned({
      commonName: "Meeting Scribe",
      dnsNames: [info.host, "localhost"],
      notBefore: new Date(now() - 24 * 3600 * 1000),
      years: 20,
    });
    secrets = {
      ageIdentity,
      ageRecipient: await identityToRecipient(ageIdentity),
      tlsKeyPem: cert.keyPem,
      tlsCertPem: cert.certPem,
    };
    await store.saveSecrets(secrets);
    return secrets;
  }

  async function reconcile(): Promise<void> {
    const devices = await store.devices();
    const pick = await store.pickup();
    if (devices.length && !receiver) {
      try {
        const s = await ensureSecrets();
        await sweepStaging(staging, 24 * 3600 * 1000, now());
        const r = createReceiver({
          store,
          secrets: s,
          stagingDir: staging,
          ingest: deps.ingest,
          macInfo: () => {
            const i = lastInfo;
            return { name: i.name, addrs: localAddresses() };
          },
          onChange: deps.onChange,
          awayRoute: deps.awayRoute,
          now,
        });
        port = await r.listen(deps.portOverride ?? (await store.port()), deps.bindHost);
        receiver = r;
        error = null;
      } catch (e) {
        port = null;
        error =
          (e as NodeJS.ErrnoException).code === "EADDRINUSE"
            ? "Another program is using the port phones connect to."
            : e instanceof Error
              ? e.message
              : String(e);
      }
    } else if (!devices.length && receiver) {
      await receiver.close();
      receiver = null;
      port = null;
    }
    const wantPickup = !!devices.length && !!pick?.enabled;
    if (wantPickup && !pickup) {
      pickup = startPickup({
        dir: deps.downloadsDir,
        since: () => {
          const p = lastPickup;
          return p?.enabled ? new Date(p.since) : null;
        },
        handled: (k) => store.wasPicked(k),
        markHandled: (k) => store.markPicked(k),
        onFile: (file) =>
          deps
            .ingest({ file, source: "phone", device: "Shared file" })
            .then(() => deps.onChange()),
      });
    } else if (!wantPickup && pickup) {
      pickup.stop();
      pickup = null;
    }
    lastPickup = pick;
    clearTimeout(timer);
    // a code nobody scanned stops being a paired phone; look again then
    if (devices.some((d) => !d.firstSeenAt)) {
      timer = setTimeout(() => void sync(), PENDING_TTL_MS + 1000);
      timer.unref();
    }
  }

  let lastInfo: MacInfo = { name: os.hostname(), host: os.hostname(), addrs: [] };
  let lastPickup: Awaited<ReturnType<PhoneStore["pickup"]>> = null;

  const sync = (): Promise<void> => {
    syncing = syncing.then(reconcile, reconcile);
    return syncing;
  };

  return {
    async start() {
      lastInfo = await deps.mac();
      lastPickup = await store.pickup();
      await sync();
      inbox.start();
      deps.onChange();
    },

    async pair() {
      const s = await ensureSecrets();
      lastInfo = await deps.mac();
      const token = newToken();
      const device = await store.addDevice(token);
      await sync();
      if (!receiver) throw new Error(error ?? "The receiver did not start.");
      const text = encodePairing({
        v: 1,
        mac: lastInfo.name,
        host: lastInfo.host,
        addrs: lastInfo.addrs,
        port: port!,
        fp: fingerprintOfPem(s.tlsCertPem),
        token,
        device: device.id,
        recipient: s.ageRecipient,
      });
      const svg = await QRCode.toString(text, {
        type: "svg",
        errorCorrectionLevel: "L",
        margin: 2,
        color: { dark: "#000000", light: "#ffffff" },
      });
      deps.onChange();
      return { text, svg, deviceId: device.id };
    },

    async unpair(id) {
      await store.removeDevice(id);
      await fsp.rm(path.join(staging, id), { recursive: true, force: true });
      await sync();
      deps.onChange();
    },

    async setPickup(on) {
      await store.setPickup(on);
      await sync();
      deps.onChange();
    },

    async status() {
      const devices = await store.devices();
      const pick = await store.pickup();
      const firewall: FirewallState = receiver
        ? await firewallStateFor(deps.exe)
        : "unknown";
      return {
        listening: !!receiver,
        port,
        error,
        firewall,
        devices: devices.map((d) => ({
          id: d.id,
          name: d.name,
          paired: !!d.firstSeenAt,
          lastSeenAt: d.lastSeenAt ?? null,
        })),
        pickup: { enabled: !!pick?.enabled, folder: deps.downloadsDir },
        unknownInboxDevices: [...unknownDevices],
        inboxError,
      };
    },

    async stop() {
      clearTimeout(timer);
      await inbox.stop();
      pickup?.stop();
      pickup = null;
      await receiver?.close();
      receiver = null;
    },
  };
}
