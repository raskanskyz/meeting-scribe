// Intent: MES-51, spec section 7a: a paired phone's encrypted capture is
// ingested once, acknowledged and removed; an unknown device is flagged.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { ingestAudio } from "./ingest.ts";
import { createPhoneInbox } from "./phoneInbox.ts";
import { PhoneStore } from "./phoneState.ts";
import { s3Store } from "./store/s3Store.ts";
import { createRegistry } from "./store/registry.ts";
import { createVault } from "./store/secrets.ts";
import { startS3Server } from "./store/s3TestServer.mjs";

const fx = path.join(import.meta.dirname, "../../tests/fixtures/phone");
const read = (name) => fs.readFileSync(path.join(fx, name));
const captureId = "cap-7f3a9c2e41b8";
let server;
let root;
before(async () => {
  server = await startS3Server();
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ms-inbox-"));
});
after(async () => { await server?.stop(); if (root) fs.rmSync(root, { recursive: true, force: true }); });

async function setup(prefix) {
  const dir = path.join(root, prefix);
  const phones = new PhoneStore(path.join(dir, "phone"));
  const phone = await phones.addDevice("test-token", "Pixel 8");
  await phones.touch(phone.id);
  const [identity, recipient] = read("test-key.txt").toString().trim().split(/\r?\n/);
  const store = s3Store({ endpoint: server.endpoint, region: server.region, bucket: server.bucket, prefix, pathStyle: true, accessKeyId: server.accessKeyId, secretAccessKey: server.secretAccessKey });
  const recordingsDir = path.join(dir, "recordings");
  const ingest = (req) => ingestAudio(req, {
    recordingsDir,
    normalize: async (src, dest) => { fs.copyFileSync(src, dest); return { durationSec: 9 }; },
    eventsAt: async () => [],
    transcribe: () => {},
  });
  const unknown = [];
  const inbox = createPhoneInbox({ store: async () => store, phones, secrets: async () => ({ ageIdentity: identity, ageRecipient: recipient, tlsKeyPem: "", tlsCertPem: "" }), ingest, stagingDir: path.join(dir, "staging"), unknownDevice: (id) => unknown.push(id) });
  const putCapture = async (id = phone.id) => {
    const p = `inbox/${id}/${captureId}/`;
    await store.put(`${p}audio.ogg.age`, read("speech.ogg.age"));
    await store.put(`${p}meta.json.age`, read("meta.json.age"));
    return p;
  };
  return { phone, store, recordingsDir, ingest, unknown, inbox, putCapture };
}

test("a kage-encrypted phone capture produces a recording and ack, then removes encrypted objects", async () => {
  const t = await setup("inbox-journey");
  const p = await t.putCapture();
  await t.inbox.poll();
  const names = fs.readdirSync(t.recordingsDir);
  assert.equal(names.length, 1);
  const meta = JSON.parse(fs.readFileSync(path.join(t.recordingsDir, names[0], "meta.json"), "utf8"));
  assert.equal(meta.captureId, captureId);
  assert.equal(meta.source, "phone");
  assert.deepEqual(fs.readFileSync(path.join(t.recordingsDir, names[0], "mic.webm")), read("speech.ogg"));
  const ack = JSON.parse(Buffer.from(await t.store.get(`${p}ack.json`)).toString());
  assert.equal(ack.status, "ingested");
  assert.equal(ack.captureId, captureId);
  assert.equal(await t.store.get(`${p}audio.ogg.age`), null);
  assert.equal(await t.store.get(`${p}meta.json.age`), null);
});

test("unreadable encrypted metadata is rejected without importing a recording", async () => {
  const t = await setup("inbox-corrupt");
  const prefix = `inbox/${t.phone.id}/${captureId}/`;
  await t.store.put(`${prefix}audio.ogg.age`, read("speech.ogg.age"));
  await t.store.put(`${prefix}meta.json.age`, read("meta.json.age").subarray(0, 32));
  await t.inbox.poll();
  const ack = JSON.parse(Buffer.from(await t.store.get(`${prefix}ack.json`)).toString());
  assert.equal(ack.status, "rejected");
  assert.equal(await t.store.get(`${prefix}audio.ogg.age`), null);
  assert.equal(await t.store.get(`${prefix}meta.json.age`), null);
  assert.equal(fs.existsSync(t.recordingsDir), false);
});

test("Offline mode stops an already-open inbox store without a server request", async () => {
  const t = await setup("inbox-offline");
  const home = path.join(root, "inbox-offline-vault");
  const settings = { offlineMode: false, stores: [], libraryStore: "", awayStore: "" };
  const vault = createVault(path.join(home, "keys.json"), { isAsyncEncryptionAvailable: async () => false });
  const registry = createRegistry({ loadSettings: () => settings, saveSettings: async (patch) => Object.assign(settings, patch), vault });
  const id = await registry.save({ name: "Phone inbox", kind: "s3", endpoint: server.endpoint, region: server.region, bucket: server.bucket, prefix: "inbox-offline", pathStyle: true }, { accessKeyId: server.accessKeyId, secretAccessKey: server.secretAccessKey });
  await registry.assign("away", id);
  const opened = await registry.forRole("away");
  settings.offlineMode = true;
  const inbox = createPhoneInbox({ store: async () => opened, phones: new PhoneStore(path.join(home, "phone")), secrets: async () => null, ingest: t.ingest, stagingDir: path.join(home, "staging"), unknownDevice: () => {} });
  const before = server.requests.length;
  await assert.rejects(inbox.poll(), { code: "offline" });
  assert.equal(server.requests.length, before);
});

test("a direct arrival is not ingested twice and an unknown phone is flagged", async () => {
  const t = await setup("inbox-duplicate");
  await t.ingest({ file: path.join(fx, "speech.ogg"), source: "phone", captureId, startedAt: new Date("2026-12-24T08:00:12Z"), device: "Pixel 8" });
  const p = await t.putCapture();
  const unknownId = t.phone.id === "d-abcdef" ? "d-fedcba" : "d-abcdef";
  const unknown = await t.putCapture(unknownId);
  await t.inbox.poll();
  assert.equal(fs.readdirSync(t.recordingsDir).length, 1);
  assert.equal(JSON.parse(Buffer.from(await t.store.get(`${p}ack.json`)).toString()).status, "ingested");
  assert.equal(await t.store.get(`${p}audio.ogg.age`), null);
  assert.deepEqual(t.unknown, [unknownId]);
  assert.ok(await t.store.get(`${unknown}meta.json.age`));
  assert.equal(await t.store.get(`${unknown}ack.json`), null);
});
