import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";

/**
 * What the Mac keeps about paired phones, under `<userData>/phone/`:
 * `state.json` (names, token hashes, acks, the Downloads switch) and
 * `secrets.json` (the age private key and the TLS private key), both readable
 * by this user only. The same trust boundary as the recordings folder and
 * settings.json beside them.
 */

export interface PhoneDevice {
  /** `d-<6 hex>`: the phone's id in pairing codes and in acks */
  id: string;
  name: string;
  /** SHA-256 of the token; the token itself exists only in the pairing code */
  tokenHash: string;
  createdAt: string;
  /** the first request that proved the phone holds the token */
  firstSeenAt?: string;
  lastSeenAt?: string;
}

export type Ack = {
  status: "ingested" | "rejected";
  reason?: string;
  recordingId?: string;
  at: string;
};

export interface PhoneStateFile {
  v: 1;
  port: number;
  devices: PhoneDevice[];
  /** the Downloads pickup: `since` keeps files that were already there out */
  pickup: { enabled: boolean; since: string } | null;
  /** `<deviceId>/<captureId>` -> the answer the phone reads */
  acks: Record<string, Ack>;
  /** Downloads files already imported, by path, size and modified time */
  picked: string[];
}

export interface PhoneSecrets {
  /** `AGE-SECRET-KEY-1...`: X25519, so the pairing code stays small */
  ageIdentity: string;
  ageRecipient: string;
  tlsKeyPem: string;
  tlsCertPem: string;
}

export const DEFAULT_PORT = 47913;
export const DEFAULT_PHONE_NAME = "New phone";
/** a code nobody scanned stops working: a stray one must not stay valid */
export const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_ACKS = 500;
const MAX_PICKED = 500;

const emptyState = (): PhoneStateFile => ({
  v: 1,
  port: DEFAULT_PORT,
  devices: [],
  pickup: null,
  acks: {},
  picked: [],
});

export const hashToken = (token: string): string =>
  createHash("sha256").update(token).digest("hex");

export const newToken = (): string => randomBytes(32).toString("base64url");

const sameHash = (a: string, b: string): boolean => {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
};

async function writePrivate(file: string, text: string): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, text, { mode: 0o600 });
  await fsp.rename(tmp, file);
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fsp.readFile(file, "utf8"));
  } catch {
    return null;
  }
}

export class PhoneStore {
  private state: PhoneStateFile = emptyState();
  private loaded = false;
  private chain: Promise<unknown> = Promise.resolve();

  private dir: string;
  private now: () => number;

  constructor(dir: string, now: () => number = Date.now) {
    this.dir = dir;
    this.now = now;
  }

  private get stateFile() {
    return path.join(this.dir, "state.json");
  }
  private get secretsFile() {
    return path.join(this.dir, "secrets.json");
  }

  async load(): Promise<PhoneStateFile> {
    if (!this.loaded) {
      const read = await readJson<PhoneStateFile>(this.stateFile);
      this.state = read?.v === 1 ? { ...emptyState(), ...read } : emptyState();
      this.loaded = true;
      await this.dropExpired();
    }
    return this.state;
  }

  /** run `fn` on the state, then save it; changes never interleave */
  private mutate<T>(fn: (s: PhoneStateFile) => T): Promise<T> {
    const run = this.chain.then(async () => {
      await this.load();
      const out = fn(this.state);
      await writePrivate(this.stateFile, JSON.stringify(this.state, null, 2));
      return out;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async dropExpired(): Promise<void> {
    const t = this.now();
    const live = this.state.devices.filter(
      (d) => d.firstSeenAt || t - Date.parse(d.createdAt) < PENDING_TTL_MS,
    );
    if (live.length !== this.state.devices.length) {
      this.state.devices = live;
      await writePrivate(this.stateFile, JSON.stringify(this.state, null, 2));
    }
  }

  async secrets(): Promise<PhoneSecrets | null> {
    const s = await readJson<PhoneSecrets>(this.secretsFile);
    return s?.ageIdentity && s.tlsKeyPem && s.tlsCertPem ? s : null;
  }

  async saveSecrets(s: PhoneSecrets): Promise<void> {
    await writePrivate(this.secretsFile, JSON.stringify(s));
  }

  async devices(): Promise<PhoneDevice[]> {
    await this.load();
    await this.dropExpired();
    return [...this.state.devices];
  }

  async port(): Promise<number> {
    return (await this.load()).port;
  }

  /** register a phone that will get `token` in its pairing code */
  async addDevice(token: string, name = DEFAULT_PHONE_NAME): Promise<PhoneDevice> {
    return this.mutate((s) => {
      let id: string;
      do id = `d-${randomBytes(3).toString("hex")}`;
      while (s.devices.some((d) => d.id === id));
      const device: PhoneDevice = {
        id,
        name,
        tokenHash: hashToken(token),
        createdAt: new Date(this.now()).toISOString(),
      };
      s.devices.push(device);
      // paired phones' files in Downloads are meant to import: the switch
      // starts on with the first phone and stays as the person leaves it
      if (!s.pickup)
        s.pickup = { enabled: true, since: new Date(this.now()).toISOString() };
      return device;
    });
  }

  /** the phone that holds `token`, or null; checks every hash in the same time */
  async deviceForToken(token: string): Promise<PhoneDevice | null> {
    await this.load();
    await this.dropExpired();
    const hash = hashToken(token);
    let found: PhoneDevice | null = null;
    for (const d of this.state.devices) if (sameHash(d.tokenHash, hash)) found = d;
    return found;
  }

  /** note a request that carried a valid token */
  async touch(id: string, name?: string): Promise<void> {
    await this.mutate((s) => {
      const d = s.devices.find((x) => x.id === id);
      if (!d) return;
      const at = new Date(this.now()).toISOString();
      d.firstSeenAt ??= at;
      d.lastSeenAt = at;
      if (name) d.name = name;
    });
  }

  async removeDevice(id: string): Promise<void> {
    await this.mutate((s) => {
      s.devices = s.devices.filter((d) => d.id !== id);
      for (const k of Object.keys(s.acks)) if (k.startsWith(`${id}/`)) delete s.acks[k];
    });
  }

  async ack(deviceId: string, captureId: string): Promise<Ack | null> {
    return (await this.load()).acks[`${deviceId}/${captureId}`] ?? null;
  }

  async setAck(deviceId: string, captureId: string, ack: Ack): Promise<void> {
    await this.mutate((s) => {
      s.acks[`${deviceId}/${captureId}`] = ack;
      const keys = Object.keys(s.acks);
      // oldest first: insertion order is time order here
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_ACKS)))
        delete s.acks[k];
    });
  }

  async setPickup(enabled: boolean): Promise<void> {
    await this.mutate((s) => {
      const now = new Date(this.now()).toISOString();
      // turning it on again starts from now, not from the first pairing
      s.pickup = { enabled, since: enabled ? now : (s.pickup?.since ?? now) };
    });
  }

  wasPicked(key: string): boolean {
    return this.state.picked.includes(key);
  }

  async markPicked(key: string): Promise<void> {
    await this.mutate((s) => {
      s.picked = [...s.picked.filter((k) => k !== key), key].slice(-MAX_PICKED);
    });
  }

  async pickup(): Promise<{ enabled: boolean; since: string } | null> {
    return (await this.load()).pickup;
  }
}
