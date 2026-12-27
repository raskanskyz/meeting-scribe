import { Encrypter } from "age-encryption";
import https from "node:https";
import type { Duplex } from "node:stream";
import tls from "node:tls";
import type { PairingPayload } from "./phoneLink";

/**
 * A phone's side of the protocol in Node: what the Android app does, kept here
 * so tests and scripts/send-capture.mjs can play the phone. It pins the
 * certificate by SHA-256 and sends the token only after that check passes.
 */

export interface Reply {
  status: number;
  body: Record<string, unknown>;
}

/** Connects with no certificate authority, then refuses any certificate whose
 *  fingerprint is not the pinned one before a request byte is written. */
class PinnedAgent extends https.Agent {
  private pin: string;

  constructor(pin: string) {
    super({ keepAlive: false });
    this.pin = pin.toLowerCase();
  }

  // http.Agent calls createConnection(options, callback) when it has two params
  createConnection(
    options: https.RequestOptions,
    cb?: (e: Error | null, s: Duplex) => void,
  ): undefined {
    const done = cb!;
    const socket = tls.connect({
      ...(options as tls.ConnectionOptions),
      rejectUnauthorized: false,
    });
    socket.once("error", (e) => done(e, socket));
    socket.once("secureConnect", () => {
      const seen = socket.getPeerCertificate().fingerprint256?.replace(/:/g, "").toLowerCase();
      if (seen !== this.pin) {
        socket.destroy();
        done(new Error("The certificate is not the one this phone was paired with."), socket);
        return;
      }
      socket.removeAllListeners("error");
      done(null, socket);
    });
    return undefined;
  }
}

export async function encryptTo(recipient: string, data: Uint8Array | string): Promise<Uint8Array> {
  const e = new Encrypter();
  e.addRecipient(recipient);
  return e.encrypt(data as Uint8Array);
}

export function call(
  p: PairingPayload,
  opts: {
    method: "GET" | "PUT";
    path: string;
    body?: Uint8Array;
    /** an address to use instead of the pairing's names, as a phone does when scanning */
    host?: string;
    token?: string;
    headers?: Record<string, string>;
  },
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: opts.host ?? p.addrs[0] ?? p.host,
        port: p.port,
        method: opts.method,
        path: opts.path,
        agent: new PinnedAgent(p.fp),
        headers: {
          authorization: `Bearer ${opts.token ?? p.token}`,
          ...(opts.body ? { "content-length": String(opts.body.length) } : {}),
          ...opts.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          let body: Record<string, unknown> = {};
          try {
            body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch {
            /* an empty or non-JSON answer reads as no fields */
          }
          resolve({ status: res.statusCode ?? 0, body });
        });
      },
    );
    req.on("error", reject);
    req.end(opts.body);
  });
}

/** Encrypt and send one capture the way the phone app does: audio, then the
 *  description, which answers with the ack. */
export async function sendCapture(
  p: PairingPayload,
  capture: { captureId: string; audio: Uint8Array; meta: Record<string, unknown> },
  opts: { host?: string; token?: string; plain?: boolean } = {},
): Promise<Reply> {
  const enc = (d: Uint8Array | string) =>
    opts.plain
      ? Promise.resolve(typeof d === "string" ? Buffer.from(d) : d)
      : encryptTo(p.recipient, d);
  const base = `/v1/captures/${capture.captureId}`;
  const audio = await call(p, {
    method: "PUT",
    path: `${base}/audio`,
    body: await enc(capture.audio),
    ...opts,
  });
  if (audio.status !== 200) return audio;
  return call(p, {
    method: "PUT",
    path: `${base}/meta`,
    body: await enc(JSON.stringify({ v: 1, ...capture.meta, captureId: capture.captureId })),
    ...opts,
  });
}
