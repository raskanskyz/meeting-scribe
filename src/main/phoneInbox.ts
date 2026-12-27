import { Decrypter } from "age-encryption";
import fs from "node:fs/promises";
import path from "node:path";
import type { PhoneIngest } from "./phoneReceiver.ts";
import { MAX_AUDIO_BYTES } from "./phoneReceiver.ts";
import type { Ack, PhoneSecrets, PhoneStore } from "./phoneState.ts";
import type { Store } from "./store/types.ts";

const INBOX_META = /^inbox\/([^/]{1,80})\/([A-Za-z0-9_-]{8,80})\/meta\.json\.age$/;
const MAX_META_BYTES = 64 * 1024;

export interface PhoneInboxOptions {
  store: () => Promise<Store | null>;
  phones: PhoneStore;
  secrets: () => Promise<PhoneSecrets | null>;
  ingest: PhoneIngest;
  stagingDir: string;
  unknownDevice: (deviceId: string) => void;
  changed?: () => void;
  onError?: (message: string | null) => void;
  now?: () => number;
}

/** Only a completed metadata upload makes a capture eligible for processing. */
export function createPhoneInbox(options: PhoneInboxOptions) {
  let running: Promise<void> | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  const now = options.now ?? Date.now;

  async function process(store: Store, deviceId: string, captureId: string): Promise<void> {
    const prefix = `inbox/${deviceId}/${captureId}/`;
    const metaKey = `${prefix}meta.json.age`;
    const audioKey = `${prefix}audio.ogg.age`;
    const ackKey = `${prefix}ack.json`;
    const existingAck = await store.get(ackKey);
    if (existingAck) {
      await store.delete(audioKey);
      await store.delete(metaKey);
      return;
    }
    let ack: Ack | null = await options.phones.ack(deviceId, captureId);
    if (ack?.status !== "ingested") {
      ack = null;
      const secret = await options.secrets();
      if (!secret) return;
      const metaHead = await store.head(metaKey);
      const audioHead = await store.head(audioKey);
      if (!metaHead || !audioHead) return;
      const devices = await options.phones.devices();
      const device = devices.find((d) => d.id === deviceId && d.firstSeenAt);
      if (!device) return;
      const oversized = metaHead.size > MAX_META_BYTES || audioHead.size > MAX_AUDIO_BYTES;
      const metaBytes = oversized ? null : await store.get(metaKey);
      const audioBytes = oversized ? null : await store.get(audioKey);
      if (!oversized && (!metaBytes || !audioBytes)) return;
      let meta: Record<string, unknown> | undefined;
      let audio: Uint8Array | undefined;
      try {
        if (!metaBytes || !audioBytes || metaBytes.length > MAX_META_BYTES || audioBytes.length > MAX_AUDIO_BYTES)
          throw new Error("The recording or its description is too large.");
        const decrypt = () => {
          const d = new Decrypter();
          d.addIdentity(secret.ageIdentity);
          return d;
        };
        meta = JSON.parse(await decrypt().decrypt(metaBytes, "text")) as Record<string, unknown>;
        if (!meta || typeof meta !== "object" || Array.isArray(meta) || meta.captureId !== captureId)
          throw new Error("The description belongs to a different recording.");
        audio = await decrypt().decrypt(audioBytes);
      } catch {
        ack = { status: "rejected", reason: "This Mac could not read the encrypted recording or its description.", at: new Date(now()).toISOString() };
      }
      if (meta && audio && !ack) {
        await fs.mkdir(options.stagingDir, { recursive: true, mode: 0o700 });
        const staging = await fs.mkdtemp(path.join(options.stagingDir, "inbox-"));
        try {
          const file = path.join(staging, "audio.ogg");
          await fs.writeFile(file, audio, { mode: 0o600 });
          const started = typeof meta.startedAt === "string" ? new Date(meta.startedAt) : null;
          const title = typeof meta.title === "string" ? meta.title.trim().slice(0, 200) : "";
          const model = typeof meta.deviceModel === "string" ? meta.deviceModel.trim().slice(0, 80) : "";
          const result = await options.ingest({
            file, source: "phone", captureId,
            ...(started && !Number.isNaN(started.getTime()) ? { startedAt: started } : {}),
            ...(title ? { title } : {}),
            device: model || device.name,
          });
          ack = { status: "ingested", recordingId: result.id, at: new Date(now()).toISOString() };
        } finally {
          await fs.rm(staging, { recursive: true, force: true });
        }
      }
      if (!ack) return;
      await options.phones.setAck(deviceId, captureId, ack);
      options.changed?.();
    }
    await store.put(ackKey, JSON.stringify({ captureId, ...ack }), { contentType: "application/json" });
    await store.delete(audioKey);
    await store.delete(metaKey);
  }

  async function pollOnce(): Promise<void> {
    const store = await options.store();
    if (!store) return;
    const devices = new Set((await options.phones.devices()).filter((d) => d.firstSeenAt).map((d) => d.id));
    for await (const entry of store.list("inbox/")) {
      const match = INBOX_META.exec(entry.key);
      if (!match) continue;
      const [, deviceId, captureId] = match;
      if (!devices.has(deviceId)) {
        options.unknownDevice(deviceId);
        continue;
      }
      await process(store, deviceId, captureId);
    }
  }

  function poll(): Promise<void> {
    if (running) return running;
    running = pollOnce().finally(() => { running = null; });
    return running;
  }

  return {
    poll,
    start() {
      if (timer) return;
      const tick = () => {
        void poll().then(() => options.onError?.(null), (error) => {
          options.onError?.(error instanceof Error ? error.message : String(error));
        });
      };
      tick();
      timer = setInterval(tick, 60_000);
    },
    async stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
      if (running) await running.catch((error) => {
        options.onError?.(error instanceof Error ? error.message : String(error));
      });
    },
  };
}
