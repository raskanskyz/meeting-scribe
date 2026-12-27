// Intent: MES-51, spec section 7a: the phone receives only its own inbox key,
// stored apart from settings, and the route follows the selected store.
import assert from "node:assert/strict";
import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createRegistry } from "./registry.ts";
import { createVault } from "./secrets.ts";

const homes = [];
after(() => { for (const home of homes) fs.rmSync(home, { recursive: true, force: true }); });

function setup(wrapVault = (vault) => vault) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ms-phone-route-"));
  homes.push(home);
  const key = randomBytes(32);
  const safe = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (text) => {
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", key, iv);
      const bytes = Buffer.concat([c.update(text, "utf8"), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), bytes]);
    },
    decryptStringAsync: async (bytes) => {
      const d = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      d.setAuthTag(bytes.subarray(12, 28));
      return { result: Buffer.concat([d.update(bytes.subarray(28)), d.final()]).toString(), shouldReEncrypt: false };
    },
  };
  const file = path.join(home, "keys.json");
  const settings = { offlineMode: false, stores: [], libraryStore: "", awayStore: "" };
  const registry = createRegistry({ loadSettings: () => settings, saveSettings: async (patch) => Object.assign(settings, patch), vault: wrapVault(createVault(file, safe)) });
  return { file, settings, registry };
}

test("the away route gives the phone its separate key and never places it in settings", async () => {
  const { file, settings, registry } = setup();
  const config = { name: "Phone inbox", kind: "s3", endpoint: "https://s3.example.test", region: "us-east-1", bucket: "meeting-inbox", prefix: "family", pathStyle: true };
  const id = await registry.save(config, { accessKeyId: "MACKEY123", secretAccessKey: "mac-example-secret" });
  assert.equal(await registry.phoneRoute(), null);
  await registry.savePhoneRoute(id, { accessKeyId: "PHONEKEY123", secretAccessKey: "phone-example-secret" });
  assert.deepEqual(await registry.phoneRoute(), { endpoint: config.endpoint, region: config.region, bucket: config.bucket, prefix: "family", pathStyle: true, accessKeyId: "PHONEKEY123", secretAccessKey: "phone-example-secret" });
  assert.equal(JSON.stringify(settings).includes("phone-example-secret"), false);
  assert.equal(fs.readFileSync(file, "utf8").includes("phone-example-secret"), false);
  settings.offlineMode = true;
  assert.equal(await registry.phoneRoute(), null);
  settings.offlineMode = false;
  await registry.assign("away", "");
  assert.equal(await registry.phoneRoute(), null);
});

test("the phone key cannot be either the inbox Mac key or the library key", async () => {
  const { registry, settings } = setup();
  const base = { kind: "s3", endpoint: "https://s3.example.test", region: "us-east-1", bucket: "meeting-inbox", pathStyle: true };
  const inbox = await registry.save({ ...base, name: "Inbox" }, { accessKeyId: "MACKEY123", secretAccessKey: "mac-example-secret" });
  const library = await registry.save({ ...base, name: "Library", bucket: "team-library" }, { accessKeyId: "LIBRARYKEY123", secretAccessKey: "library-example-secret" });
  await registry.assign("library", library);
  await assert.rejects(registry.savePhoneRoute(inbox, { accessKeyId: "MACKEY123", secretAccessKey: "mac-example-secret" }), /separate inbox-only key/);
  await assert.rejects(registry.savePhoneRoute(inbox, { accessKeyId: "LIBRARYKEY123", secretAccessKey: "library-example-secret" }), /separate inbox-only key/);
  assert.equal(settings.awayStore, "");
  assert.equal(await registry.phoneRoute(), null);
});

test("a route read interrupted by phone-key rotation does not hand out a stale route", async () => {
  let hold = false;
  let started;
  const waiting = new Promise((resolve) => { started = resolve; });
  let release;
  const released = new Promise((resolve) => { release = resolve; });
  const { registry } = setup((vault) => ({
    ...vault,
    peek: async (id) => {
      const state = await vault.peek(id);
      if (hold && id.startsWith("phone:")) { started(); await released; }
      return state;
    },
  }));
  const config = { name: "Inbox", kind: "s3", endpoint: "https://s3.example.test", region: "us-east-1", bucket: "meeting-inbox", pathStyle: true };
  const id = await registry.save(config, { accessKeyId: "MACKEY123", secretAccessKey: "mac-example-secret" });
  await registry.savePhoneRoute(id, { accessKeyId: "PHONEKEY123", secretAccessKey: "old-phone-secret" });
  hold = true;
  const reading = registry.phoneRoute();
  await waiting;
  await registry.savePhoneRoute(id, { accessKeyId: "PHONEKEY456", secretAccessKey: "new-phone-secret" });
  hold = false;
  release();
  assert.equal(await reading, undefined);
  assert.equal((await registry.phoneRoute()).accessKeyId, "PHONEKEY456");
});

test("a phone key cannot follow a store moved to another endpoint", async () => {
  const { registry } = setup();
  const config = { name: "Inbox", kind: "s3", endpoint: "https://s3.example.test", region: "us-east-1", bucket: "meeting-inbox", pathStyle: true };
  const id = await registry.save(config, { accessKeyId: "MACKEY123", secretAccessKey: "mac-example-secret" });
  await registry.savePhoneRoute(id, { accessKeyId: "PHONEKEY123", secretAccessKey: "phone-example-secret" });
  await registry.save({ ...config, id, endpoint: "https://other.example.test" });
  assert.equal(await registry.phoneRoute(), null);
});
