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
import { createRegistry, OFFLINE_MESSAGE, probeStore } from "./registry.ts";
import { folderStore } from "./folderStore.ts";
import { StoreError } from "./types.ts";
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

function setup(over = {}, { slowSave = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ms-registry-"));
  let settings = { offlineMode: false, stores: [], libraryStore: "", awayStore: "", ...over };
  const vault = createVault(path.join(dir, "store-keys", "keys.json"), plainStorage);
  const registry = createRegistry({
    loadSettings: () => settings,
    saveSettings: async (patch) => {
      // a settings file takes a moment to write; a change that starts before
      // the previous one landed must not start from the old content
      if (slowSave) await new Promise((r) => setTimeout(r, 15));
      settings = { ...settings, ...patch };
    },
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
  assert.deepEqual(mine, ["GET", "PUT", "GET", "GET", "DELETE", "HEAD"]);
  const urls = server.requests.slice(before);
  assert.match(urls[1], /^PUT \/[^/]+\/probe-ok\/library\/connection-test-[0-9a-f]{12}$/);
  assert.match(urls[3], /^GET \/[^/]+\?list-type=2&prefix=probe-ok%2Flibrary%2Fconnection-test-/);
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

test("Offline mode turned on in the middle of a listing stops the next page request", async () => {
  const t = setup();
  const prefix = "paging-offline";
  const seed = s3Store({ ...s3Config({ prefix }), ...keys() });
  for (let i = 0; i < 1005; i++) await seed.put(`k/${String(i).padStart(4, "0")}`, "x");
  const id = await t.registry.save(s3Config({ prefix }), keys());
  await t.registry.assign("library", id);

  const seen = [];
  let sent;
  await assert.rejects(
    (async () => {
      for await (const e of t.registry.forRole("library").list("k/")) {
        seen.push(e.key);
        if (seen.length === 5) {
          t.setOffline(true);
          sent = server.requests.length;
        }
      }
    })(),
    { code: "offline" },
  );
  assert.ok(seen.length >= 5 && seen.length < 1005);
  assert.equal(server.requests.length, sent, "the second page was never requested");
});

test("changes that overlap keep every store and role, because each starts from what the one before saved", async () => {
  const t = setup({}, { slowSave: true });
  const folder = (n) => ({ name: n, kind: "folder", path: fs.mkdtempSync(path.join(os.tmpdir(), "ms-registry-folder-")) });
  const [a, b, c] = await Promise.all([t.registry.save(folder("A")), t.registry.save(folder("B")), t.registry.save(folder("C"))]);
  assert.deepEqual(t.settings().stores.map((s) => s.name), ["A", "B", "C"]);
  await Promise.all([t.registry.assign("away", c), t.registry.remove(b), t.registry.assign("library", a)]);
  assert.deepEqual(t.settings().stores.map((s) => s.id), [a, c]);
  assert.equal(t.settings().libraryStore, a);
  assert.equal(t.settings().awayStore, c);
});

test("the first store connected becomes the library; later ones and edits leave the roles as they are, None included", async () => {
  const t = setup();
  const folder = (n) => ({ name: n, kind: "folder", path: fs.mkdtempSync(path.join(os.tmpdir(), "ms-registry-folder-")) });
  const first = await t.registry.save(folder("First"));
  assert.equal(t.settings().libraryStore, first);
  const second = await t.registry.save(folder("Second"));
  assert.equal(t.settings().libraryStore, first);
  await t.registry.assign("library", "");
  await t.registry.save({ ...folder("Second, renamed"), id: second });
  await t.registry.save(folder("Third"));
  assert.equal(t.settings().libraryStore, "", "a role someone cleared stays cleared");
});

// A stand-in for a team member's key: it reaches library/ and nothing else.
function libraryOnly(inner, touched) {
  const ok = (key) => key.startsWith("library/");
  const gate = (key) => {
    touched.push(key);
    if (!ok(key)) throw new StoreError("denied", `Access denied (${key})`);
  };
  return {
    list: async function* (prefix) { gate(prefix); yield* inner.list(prefix); },
    get: async (key) => (gate(key), inner.get(key)),
    head: async (key) => (gate(key), inner.head(key)),
    put: async (key, body, opts) => (gate(key), inner.put(key, body, opts)),
    delete: async (key) => (gate(key), inner.delete(key)),
  };
}

test("the probe of the library role passes for a key that reaches library/ only, and stays inside it after the header read", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ms-probe-"));
  const touched = [];
  const res = await probeStore(libraryOnly(folderStore(root), touched), "library");
  assert.deepEqual(res, { ok: true });
  assert.deepEqual(touched.filter((k) => !k.startsWith("library/")), ["store.json"]);
  assert.ok(touched.some((k) => k.startsWith("library/connection-test-")));
  assert.deepEqual(fs.readdirSync(path.join(root, "library")), []);
});

test("the probe fails when the key can write but not list, and still deletes its object", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ms-probe-"));
  const inner = folderStore(root);
  const noList = { ...inner, list: async function* () { throw new StoreError("denied", "Access denied (list)"); } };
  const res = await probeStore(noList, "library");
  assert.deepEqual(res, { ok: false, error: "Access denied (list)" });
  assert.deepEqual(fs.readdirSync(path.join(root, "library")), [], "the object written before the failure is gone");
});

test("a probe object that reads back wrong is still deleted; one that cannot be deleted is named in the result", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ms-probe-"));
  const inner = folderStore(root);
  const wrongBack = { ...inner, get: async (key) => (key.startsWith("library/") ? new TextEncoder().encode("other") : inner.get(key)) };
  const first = await probeStore(wrongBack, "library");
  assert.equal(first.ok, false);
  assert.match(first.error, /did not read back the same/);
  assert.deepEqual(fs.readdirSync(path.join(root, "library")), []);

  const stuck = { ...inner, delete: async () => { throw new StoreError("denied", "Access denied (delete)"); } };
  const second = await probeStore(stuck, "library");
  assert.equal(second.ok, false);
  assert.match(second.error, /library\/connection-test-[0-9a-f]{12} could not be deleted and may still be in the store/);
});

test("a remote endpoint must use https; only a server on this Mac may use http, and a refused one sends nothing", async () => {
  const t = setup();
  const before = server.requests.length;
  const remote = s3Config({ endpoint: "http://s3.example.org" });
  const tested = await t.registry.test({ id: "", ...remote }, keys());
  assert.equal(tested.ok, false);
  assert.match(tested.error, /must start with https:\/\/.*only for a server on this Mac/);
  await assert.rejects(t.registry.save(remote, keys()), /must start with https:\/\//);
  assert.deepEqual(t.settings().stores, [], "a refused store is not saved");
  for (const endpoint of ["http://localhost:9000", "http://127.0.0.1:9000", "http://[::1]:9000", "https://s3.example.org"])
    await t.registry.save(s3Config({ endpoint }), keys());
  assert.equal(t.settings().stores.length, 4);
  assert.equal(server.requests.length, before);
});
