// Intent: Offline mode makes every store call refuse (one guard), the library
// and away-route stores are separate ids in settings that may differ, and the
// keys never land in settings (task goal, store-core). Requests are counted by
// a proxy in front of a real S3-compatible server, so "zero requests" is read
// from the server's side, not from the code under test.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { createRegistry, OFFLINE_MESSAGE } from "./registry.ts";
import { createVault } from "./secrets.ts";
import { s3Store } from "./s3Store.ts";
import { freePort, startS3Server } from "./s3TestServer.mjs";

let server;
before(async () => (server = await startS3Server()));
after(async () => server?.stop());

const plainStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s, "utf8").reverse(),
  decryptString: (b) => Buffer.from(b).reverse().toString("utf8"),
};

function setup(over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ms-registry-"));
  let settings = { offlineMode: false, stores: [], libraryStore: "", awayStore: "", ...over };
  const vault = createVault(path.join(dir, "store-keys.json"), plainStorage);
  const registry = createRegistry({
    loadSettings: () => settings,
    saveSettings: async (patch) => void (settings = { ...settings, ...patch }),
    vault,
  });
  return { registry, vault, dir, settings: () => settings, setOffline: (v) => (settings = { ...settings, offlineMode: v }) };
}

const s3Config = (over = {}) => ({
  name: "Test bucket",
  kind: "s3",
  endpoint: server.endpoint,
  region: server.region,
  bucket: server.bucket,
  prefix: "registry-test",
  pathStyle: true,
  ...over,
});
const keys = () => ({ accessKeyId: server.accessKeyId, secretAccessKey: server.secretAccessKey });

test("Offline mode refuses every call on a store opened before it was turned on, with zero requests", async () => {
  const t = setup();
  const id = await t.registry.save(s3Config(), keys());
  await t.registry.assign("library", id);
  const store = t.registry.forRole("library");
  await store.put("k", "v");
  assert.equal((await store.get("k")).length, 1);

  const sent = server.requests.length;
  t.setOffline(true);
  const refused = { name: "StoreError", code: "offline", message: OFFLINE_MESSAGE };
  await assert.rejects(store.put("k", "w"), refused);
  await assert.rejects(store.get("k"), refused);
  await assert.rejects(store.head("k"), refused);
  await assert.rejects(store.delete("k"), refused);
  await assert.rejects(async () => { for await (const _ of store.list("")); }, refused);
  await assert.rejects(t.registry.forRole("library").get("k"), refused);
  assert.deepEqual(await t.registry.test({ ...s3Config(), id }), { ok: false, error: OFFLINE_MESSAGE });
  assert.deepEqual(await t.registry.test(s3Config(), keys()), { ok: false, error: OFFLINE_MESSAGE });
  assert.equal(server.requests.length, sent, "no request reached the server while Offline mode was on");

  t.setOffline(false);
  assert.equal(new TextDecoder().decode(await store.get("k")), "v");
  assert.ok(server.requests.length > sent);
});

test("the guard also covers a folder store", async () => {
  const t = setup();
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ms-registry-folder-"));
  const id = await t.registry.save({ name: "Notes", kind: "folder", path: folder });
  await t.registry.assign("library", id);
  t.setOffline(true);
  await assert.rejects(t.registry.forRole("library").put("k", "v"), { code: "offline" });
  assert.deepEqual(fs.readdirSync(folder), []);
});

test("library and away route are separate ids that may be different stores", async () => {
  const t = setup();
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ms-registry-folder-"));
  const bucketId = await t.registry.save(s3Config({ prefix: "company" }), keys());
  const folderId = await t.registry.save({ name: "Personal", kind: "folder", path: folder });
  await t.registry.assign("library", bucketId);
  await t.registry.assign("away", folderId);
  assert.equal(t.settings().libraryStore, bucketId);
  assert.equal(t.settings().awayStore, folderId);
  await t.registry.forRole("library").put("who", "bucket");
  await t.registry.forRole("away").put("who", "folder");
  assert.equal(fs.readFileSync(path.join(folder, "who"), "utf8"), "folder");
  assert.equal(new TextDecoder().decode(await t.registry.forRole("library").get("who")), "bucket");
  assert.equal(t.registry.forRole("away") === null, false);
  await t.registry.assign("library", "");
  assert.equal(t.registry.forRole("library"), null);
});

test("disconnecting a store clears the roles that used it and deletes its keys, and leaves other stores alone", async () => {
  const t = setup();
  const a = await t.registry.save(s3Config({ name: "A" }), keys());
  const b = await t.registry.save(s3Config({ name: "B" }), keys());
  await t.registry.assign("library", a);
  await t.registry.assign("away", b);
  await t.registry.remove(a);
  assert.equal(t.settings().libraryStore, "");
  assert.equal(t.settings().awayStore, b);
  assert.equal(t.vault.has(a), false);
  assert.equal(t.vault.has(b), true);
  assert.equal(t.registry.forRole("library"), null);
  await assert.rejects(t.registry.assign("library", "s-missing"), /not connected/);
});

test("the keys are never written to settings, and saving without keys keeps the saved ones", async () => {
  const t = setup();
  const id = await t.registry.save(s3Config(), keys());
  await t.registry.save({ ...s3Config({ name: "Renamed" }), id });
  const written = JSON.stringify(t.settings());
  assert.ok(!written.includes(server.secretAccessKey) && !written.includes(server.accessKeyId));
  assert.equal(t.settings().stores[0].name, "Renamed");
  assert.deepEqual(t.vault.get(id), keys());
  assert.deepEqual(t.registry.state().stores[0].hasKeys, true);
});

test("a store with no keys saved gives no store for its role, not a half-working one", async () => {
  const t = setup();
  const id = await t.registry.save(s3Config());
  await t.registry.assign("library", id);
  assert.equal(t.registry.state().stores[0].hasKeys, false);
  assert.equal(t.registry.forRole("library"), null);
});

test("Test connection writes, reads back and deletes one probe object and leaves the bucket empty", async () => {
  const t = setup();
  const before = server.requests.length;
  const res = await t.registry.test({ id: "", ...s3Config({ prefix: "probe-ok" }) }, keys());
  assert.deepEqual(res, { ok: true });
  const mine = server.requests.slice(before).map((r) => r.split(" ")[0]);
  assert.deepEqual(mine, ["GET", "PUT", "GET", "DELETE", "HEAD"]);
  const left = [];
  for await (const e of s3Store({ ...s3Config({ prefix: "probe-ok" }), ...keys() }).list("")) left.push(e.key);
  assert.deepEqual(left, [], "the probe object is gone");
});

test("Test connection with a wrong secret says the secret or region is wrong; an unreachable endpoint says so", async () => {
  const t = setup();
  const wrong = await t.registry.test({ id: "", ...s3Config() }, { ...keys(), secretAccessKey: "nope" });
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /secret access key or region is wrong/);
  const port = await freePort();
  const down = await t.registry.test({ id: "", ...s3Config({ endpoint: `http://127.0.0.1:${port}` }) }, keys());
  assert.equal(down.ok, false);
  assert.match(down.error, new RegExp(`Cannot reach 127\\.0\\.0\\.1:${port}: ECONNREFUSED`));
  const noKeys = await t.registry.test({ id: "", ...s3Config() });
  assert.deepEqual(noKeys, { ok: false, error: "Enter the access key ID and secret access key." });
});

test("Test connection refuses a store whose store.json announces a newer layout format", async () => {
  const t = setup();
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ms-registry-folder-"));
  fs.writeFileSync(path.join(folder, "store.json"), JSON.stringify({ format: 2 }));
  const res = await t.registry.test({ id: "", name: "Newer", kind: "folder", path: folder });
  assert.equal(res.ok, false);
  assert.match(res.error, /layout format 2; this version of Meeting Scribe reads format 1/);
  fs.writeFileSync(path.join(folder, "store.json"), JSON.stringify({ format: 1, createdAt: "2026-12-25T00:00:00Z" }));
  assert.deepEqual(await t.registry.test({ id: "", name: "Same", kind: "folder", path: folder }), { ok: true });
});

test("with no store connected the registry hands out nothing and touches no keys", () => {
  const t = setup();
  assert.equal(t.registry.forRole("library"), null);
  assert.equal(t.registry.forRole("away"), null);
  assert.deepEqual(t.registry.state(), {
    stores: [], libraryStore: "", awayStore: "", keyStorage: { mode: "none", locked: false },
  });
});
