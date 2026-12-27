import { Decrypter } from "age-encryption";
import fs from "node:fs";
import fsp from "node:fs/promises";
import https from "node:https";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DEFAULT_PHONE_NAME } from "./phoneState.ts";
import type { Ack, PhoneSecrets, PhoneStore } from "./phoneState.ts";
import type { PhoneAwayRoute } from "../shared/types.ts";

/**
 * The HTTPS listener a paired phone sends its recordings to. A capture is two
 * encrypted files, audio first and its description second; the description's
 * arrival means the upload is complete. The Mac decrypts both, hands the audio
 * to ingestAudio and answers `ingested` or `rejected`:
 *
 *   GET /v1/hello                       who answers (marks the phone as paired)
 *   PUT /v1/captures/<captureId>/audio  audio.ogg.age
 *   PUT /v1/captures/<captureId>/meta   meta.json.age; answers with the ack
 *   GET /v1/captures/<captureId>/ack    the ack again, for a lost answer
 *
 * Every request carries `Authorization: Bearer <token>`. The certificate is
 * pinned by the phone, never by a name, so nothing here depends on DNS.
 */

export interface PhoneIngest {
  (req: {
    file: string;
    source: "phone";
    startedAt?: Date;
    title?: string;
    /** absent for a file shared by hand: its content names it */
    captureId?: string;
    device?: string;
  }): Promise<{ id: string; duplicate: boolean }>;
}

export interface ReceiverOptions {
  store: PhoneStore;
  secrets: PhoneSecrets;
  /** where uploads wait until the capture is whole */
  stagingDir: string;
  ingest: PhoneIngest;
  /** shown to the phone in hello, with the addresses it can try next time */
  macInfo: () => { name: string; addrs: string[] };
  awayRoute?: () => Promise<PhoneAwayRoute | null | undefined>;
  /** a device or its ack changed; the window refreshes its list */
  onChange?: () => void;
  now?: () => number;
}

export const AGE_HEADER = "age-encryption.org/v1\n";
export const MAX_AUDIO_BYTES = 512 * 1024 * 1024;
const MAX_META_BYTES = 64 * 1024;
/** failed token checks one address may make a minute before it is told to wait */
const MAX_BAD_TOKENS = 10;
const CAPTURE_ID = /^[A-Za-z0-9_-]{8,80}$/;
const CAPTURE_PATH = /^\/v1\/captures\/([^/]+)\/(audio|meta|ack)$/;

type Json = Record<string, unknown>;

function reply(res: import("node:http").ServerResponse, code: number, body: Json) {
  const text = JSON.stringify(body);
  res.writeHead(code, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
    connection: code >= 400 ? "close" : "keep-alive",
  });
  res.end(text);
}

class Reject extends Error {}

/** reads the whole body into `file`, refusing more than `max` bytes */
async function bodyToFile(
  req: import("node:http").IncomingMessage,
  file: string,
  max: number,
): Promise<number> {
  let n = 0;
  const count = new Transform({
    transform(chunk, _enc, cb) {
      n += chunk.length;
      if (n > max) cb(new Reject("too large"));
      else cb(null, chunk);
    },
  });
  await pipeline(req, count, fs.createWriteStream(file, { mode: 0o600 }));
  return n;
}

async function startsWithAgeHeader(file: string): Promise<boolean> {
  const fh = await fsp.open(file, "r");
  try {
    const buf = Buffer.alloc(AGE_HEADER.length);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return bytesRead === buf.length && buf.toString("latin1") === AGE_HEADER;
  } finally {
    await fh.close();
  }
}

/** age errors read as internals ("no identity matched..."); the phone shows
 *  this text to the person, so say what happened and what to do */
async function decryptOrReject<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    throw new Reject(
      "This Mac could not decrypt the recording. Pair the phone with this Mac again.",
    );
  }
}

export interface Receiver {
  /** start listening; resolves with the port actually bound. All interfaces
   *  by default, since the phone arrives over Wi-Fi. */
  listen(port: number, host?: string): Promise<number>;
  close(): Promise<void>;
}

export function createReceiver(opts: ReceiverOptions): Receiver {
  const { store, secrets, stagingDir, ingest } = opts;
  const now = opts.now ?? Date.now;
  const inFlight = new Map<string, Promise<Ack>>();
  const bad = new Map<string, { n: number; since: number }>();

  const decrypter = () => {
    const d = new Decrypter();
    d.addIdentity(secrets.ageIdentity);
    return d;
  };

  async function process(
    device: { id: string; name: string },
    captureId: string,
    dir: string,
  ): Promise<Ack> {
    const at = () => new Date(now()).toISOString();
    try {
      const metaText = await decryptOrReject(async () =>
        decrypter().decrypt(await fsp.readFile(path.join(dir, "meta.age")), "text"),
      );
      let meta: Json;
      try {
        meta = JSON.parse(metaText);
      } catch {
        throw new Reject("The description file is not readable.");
      }
      if (!meta || typeof meta !== "object" || Array.isArray(meta))
        throw new Reject("The description file is not readable.");
      if (meta.captureId !== captureId)
        throw new Reject("The description belongs to a different recording.");

      const plain = path.join(dir, "audio.ogg");
      await decryptOrReject(async () => {
        const decrypted = await decrypter().decrypt(
          Readable.toWeb(
            fs.createReadStream(path.join(dir, "audio.age")),
          ) as ReadableStream<Uint8Array>,
        );
        await pipeline(
          Readable.fromWeb(decrypted as import("node:stream/web").ReadableStream),
          fs.createWriteStream(plain, { mode: 0o600 }),
        );
      });

      const started =
        typeof meta.startedAt === "string" ? new Date(meta.startedAt) : null;
      const title =
        typeof meta.title === "string" ? meta.title.trim().slice(0, 200) : "";
      const model =
        typeof meta.deviceModel === "string"
          ? meta.deviceModel.trim().slice(0, 80)
          : "";
      const r = await ingest({
        file: plain,
        source: "phone",
        captureId,
        ...(started && !Number.isNaN(started.getTime()) ? { startedAt: started } : {}),
        ...(title ? { title } : {}),
        device: model || device.name,
      });
      // a phone that was never named takes its model's name in the list
      if (model && device.name === DEFAULT_PHONE_NAME) await store.touch(device.id, model);
      return { status: "ingested", recordingId: r.id, at: at() };
    } catch (e) {
      return {
        status: "rejected",
        reason: e instanceof Error ? e.message : String(e),
        at: at(),
      };
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  }

  function finish(
    device: { id: string; name: string },
    captureId: string,
    dir: string,
  ): Promise<Ack> {
    const deviceId = device.id;
    const key = `${deviceId}/${captureId}`;
    const running = inFlight.get(key);
    if (running) return running;
    const p = process(device, captureId, dir)
      .then(async (ack) => {
        await store.setAck(deviceId, captureId, ack);
        opts.onChange?.();
        return ack;
      })
      .finally(() => inFlight.delete(key));
    inFlight.set(key, p);
    return p;
  }

  async function handle(
    req: import("node:http").IncomingMessage,
    res: import("node:http").ServerResponse,
  ): Promise<void> {
    const url = new URL(req.url ?? "/", "https://phone.invalid");
    const peer = req.socket.remoteAddress ?? "";

    const limit = bad.get(peer);
    if (limit && now() - limit.since < 60_000 && limit.n >= MAX_BAD_TOKENS) {
      req.resume();
      return reply(res, 429, { error: "Too many wrong tokens. Wait a minute." });
    }
    const token = /^Bearer (\S+)$/.exec(String(req.headers.authorization ?? ""))?.[1];
    const device = token ? await store.deviceForToken(token) : null;
    if (!device) {
      const l = limit && now() - limit.since < 60_000 ? limit : { n: 0, since: now() };
      bad.set(peer, { n: l.n + 1, since: l.since });
      req.resume();
      return reply(res, 401, { error: "This phone is not paired with this Mac." });
    }
    bad.delete(peer);

    if (req.method === "GET" && url.pathname === "/v1/hello") {
      const given = String(req.headers["x-device-name"] ?? "").trim().slice(0, 60);
      await store.touch(device.id, given || undefined);
      opts.onChange?.();
      const info = opts.macInfo();
      const awayRoute = opts.awayRoute ? await opts.awayRoute() : undefined;
      return reply(res, 200, { v: 1, name: info.name, addrs: info.addrs, device: device.id, ...(awayRoute === undefined ? {} : { awayRoute }) });
    }

    const m = CAPTURE_PATH.exec(url.pathname);
    if (!m) {
      req.resume();
      return reply(res, 404, { error: "Unknown path." });
    }
    const [, captureId, part] = m;
    if (!CAPTURE_ID.test(captureId)) {
      req.resume();
      return reply(res, 400, { error: "That capture id is not valid." });
    }
    await store.touch(device.id);

    const key = `${device.id}/${captureId}`;
    if (part === "ack") {
      if (req.method !== "GET") return reply(res, 405, { error: "Use GET." });
      const done = await store.ack(device.id, captureId);
      if (done) return reply(res, 200, { ...done });
      return inFlight.has(key)
        ? reply(res, 202, { status: "pending" })
        : reply(res, 404, { status: "unknown" });
    }

    if (req.method !== "PUT") {
      req.resume();
      return reply(res, 405, { error: "Use PUT." });
    }
    const already = await store.ack(device.id, captureId);
    if (already?.status === "ingested") {
      // a resend after a lost answer: take the bytes, change nothing
      req.resume();
      await new Promise((r) => req.once("end", r));
      return reply(res, 200, { ...already });
    }

    const dir = path.join(stagingDir, device.id, captureId);
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    const isAudio = part === "audio";
    const partial = path.join(dir, isAudio ? "audio.part" : "meta.part");
    const final = path.join(dir, isAudio ? "audio.age" : "meta.age");
    const max = isAudio ? MAX_AUDIO_BYTES : MAX_META_BYTES;
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > max) {
      req.resume();
      return reply(res, 413, { error: "That file is too large." });
    }
    try {
      await bodyToFile(req, partial, max);
    } catch (e) {
      await fsp.rm(partial, { force: true });
      if (e instanceof Reject) return reply(res, 413, { error: "That file is too large." });
      throw e;
    }
    if (!(await startsWithAgeHeader(partial))) {
      await fsp.rm(partial, { force: true });
      return reply(res, 400, {
        status: "rejected",
        reason: "The file is not age-encrypted, so this Mac refused it.",
      });
    }
    await fsp.rename(partial, final);

    if (isAudio) return reply(res, 200, { status: "received" });

    if (!fs.existsSync(path.join(dir, "audio.age")))
      return reply(res, 409, { status: "waiting", reason: "Send the audio first." });
    const ack = await finish(device, captureId, dir);
    return reply(res, ack.status === "ingested" ? 200 : 422, { ...ack });
  }

  const server = https.createServer(
    { key: secrets.tlsKeyPem, cert: secrets.tlsCertPem, minVersion: "TLSv1.2" },
    (req, res) => {
      handle(req, res).catch((e) => {
        if (!res.headersSent)
          reply(res, 500, { error: e instanceof Error ? e.message : String(e) });
        else res.destroy();
      });
    },
  );
  server.headersTimeout = 15_000;
  server.requestTimeout = 5 * 60_000;
  server.keepAliveTimeout = 5_000;
  // handshakes that fail (a phone pinning another certificate, a port scan)
  // are expected; without a listener they would surface as uncaught errors
  server.on("tlsClientError", () => {});

  return {
    listen: (port, host = "0.0.0.0") =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.off("error", reject);
          const addr = server.address();
          resolve(typeof addr === "object" && addr ? addr.port : port);
        });
      }),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** uploads left behind by a crash or a phone that never finished */
export async function sweepStaging(dir: string, olderThanMs: number, now = Date.now()) {
  let devices: string[];
  try {
    devices = await fsp.readdir(dir);
  } catch {
    return;
  }
  for (const d of devices) {
    const dd = path.join(dir, d);
    for (const c of await fsp.readdir(dd).catch(() => [] as string[])) {
      const cd = path.join(dd, c);
      const st = await fsp.stat(cd).catch(() => null);
      if (st && now - st.mtimeMs > olderThanMs)
        await fsp.rm(cd, { recursive: true, force: true });
    }
  }
}
