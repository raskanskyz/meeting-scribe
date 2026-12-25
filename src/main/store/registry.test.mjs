// Intent: Offline mode makes every store call refuse (one guard), the library
// and away-route stores are separate ids in settings that may differ, and the
// keys never land in settings (task goal, store-core). Requests are counted by
// a proxy in front of a real S3-compatible server, so "zero requests" is read
// from the server's side, not from the code under test.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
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
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (s) => Buffer.from(s, "utf8").reverse(),
  decryptStringAsync: async (b) => ({ result: Buffer.from(b).reverse().toString("utf8"), shouldReEncrypt: false }),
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
  return {
    registry,
    vault,
    dir,
    settings: () => settings,
    setSettings: (patch) => (settings = { ...settings, ...patch }),
    setOffline: (v) => (settings = { ...settings, offlineMode: v }),
  };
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
const without = ({ target: _t, ...rest }) => rest;
const keys = () => ({ accessKeyId: server.accessKeyId, secretAccessKey: server.secretAccessKey });

test("Offline mode refuses every call on a store opened before it was turned on, with zero requests", async () => {
  const t = setup();
  const id = await t.registry.save(s3Config(), keys());
  await t.registry.assign("library", id);
  const store = await t.registry.forRole("library");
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
  await assert.rejects((await t.registry.forRole("library")).get("k"), refused);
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
  await assert.rejects((await t.registry.forRole("library")).put("k", "v"), { code: "offline" });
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
  await (await t.registry.forRole("library")).put("who", "bucket");
  await (await t.registry.forRole("away")).put("who", "folder");
  assert.equal(fs.readFileSync(path.join(folder, "who"), "utf8"), "folder");
  assert.equal(new TextDecoder().decode(await (await t.registry.forRole("library")).get("who")), "bucket");
  assert.equal((await t.registry.forRole("away")) === null, false);
  await t.registry.assign("library", "");
  assert.equal(await t.registry.forRole("library"), null);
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
  assert.equal(await t.vault.has(a), false);
  assert.equal(await t.vault.has(b), true);
  assert.equal(await t.registry.forRole("library"), null);
  await assert.rejects(t.registry.assign("library", "s-missing"), /not connected/);
});

test("the keys are never written to settings, and saving without keys keeps the saved ones", async () => {
  const t = setup();
  const id = await t.registry.save(s3Config(), keys());
  await t.registry.save({ ...s3Config({ name: "Renamed" }), id });
  const written = JSON.stringify(t.settings());
  assert.ok(!written.includes(server.secretAccessKey) && !written.includes(server.accessKeyId));
  assert.equal(t.settings().stores[0].name, "Renamed");
  assert.deepEqual(without(await t.vault.get(id)), keys());
  assert.deepEqual((await t.registry.state()).stores[0].hasKeys, true);
});

test("a bucket cannot be saved without keys, whether new or converted from a folder, and nothing is kept of the refused change", async () => {
  const t = setup();
  await assert.rejects(t.registry.save(s3Config()), { code: "failed", message: "Enter the access key ID and secret access key." });
  assert.deepEqual(t.settings().stores, []);

  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ms-registry-folder-"));
  const id = await t.registry.save({ name: "Notes", kind: "folder", path: folder });
  await assert.rejects(t.registry.save({ ...s3Config(), id }), { message: "Enter the access key ID and secret access key." });
  assert.equal(t.settings().stores[0].kind, "folder", "the folder store is still a folder");
  assert.equal((await t.registry.state()).stores[0].hasKeys, true, "a folder reports no keys needed");

  await t.registry.save({ ...s3Config(), id }, keys());
  assert.equal((await t.registry.state()).stores[0].kind, "s3");
  assert.deepEqual(without(await t.vault.get(id)), keys());
});

test("turning a bucket into a folder deletes its keys, and turning it back asks for keys again", async () => {
  const t = setup();
  const id = await t.registry.save(s3Config(), keys());
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ms-registry-folder-"));
  await t.registry.save({ name: "Notes", kind: "folder", path: folder, id });
  assert.equal(await t.vault.has(id), false);
  await assert.rejects(t.registry.save({ ...s3Config(), id }), { message: "Enter the access key ID and secret access key." });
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
  assert.match(urls[3], /^GET \/[^/]+\?list-type=2&prefix=probe-ok%2Flibrary%2F$/, "the listing asks for the role's own part, not a name only the probe knows");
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

test("with no store connected the registry hands out nothing and touches no keys", async () => {
  const t = setup();
  assert.equal(await t.registry.forRole("library"), null);
  assert.equal(await t.registry.forRole("away"), null);
  assert.deepEqual(await t.registry.state(), {
    stores: [], libraryStore: "", awayStore: "", keyStorage: { mode: "none", locked: false, checking: false },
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
      for await (const e of (await t.registry.forRole("library")).list("k/")) {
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

// A stand-in for a team member's key: it reaches library/ and nothing else,
// and may list that part by its exact prefix only, as a bucket policy that
// names the prefix does.
function libraryOnly(inner, touched) {
  const gate = (key, allowed) => {
    touched.push(key);
    if (!allowed) throw new StoreError("denied", `Access denied (${key})`);
  };
  return {
    list: async function* (prefix) { gate(prefix, prefix === "library/"); yield* inner.list(prefix); },
    get: async (key) => (gate(key, key.startsWith("library/")), inner.get(key)),
    head: async (key) => (gate(key, key.startsWith("library/")), inner.head(key)),
    put: async (key, body, opts) => (gate(key, key.startsWith("library/")), inner.put(key, body, opts)),
    delete: async (key) => (gate(key, key.startsWith("library/")), inner.delete(key)),
  };
}

test("the probe of the library role passes for a key that reaches library/ only, and stays inside it after the header read", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ms-probe-"));
  const touched = [];
  const res = await probeStore(libraryOnly(folderStore(root), touched), "library");
  assert.deepEqual(res, { ok: true });
  assert.deepEqual(touched.filter((k) => !k.startsWith("library/")), ["store.json"]);
  assert.ok(touched.some((k) => k.startsWith("library/connection-test-")));
  assert.ok(touched.includes("library/"), "the listing used the role's own prefix");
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

// A capture server counts what actually reaches it, so "refused" is read from
// the network side: the address a request is really sent to is what decides.
async function capture() {
  const hits = [];
  const srv = http.createServer((req, res) => (hits.push(`${req.method} ${req.url} host=${req.headers.host}`), res.writeHead(500).end()));
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { port: srv.address().port, hits, stop: () => new Promise((r) => srv.close(r)) };
}

test("the https rule is applied to the address a request really goes to, in both addressing modes, with zero requests when refused", async () => {
  const a = await capture();
  const b = await capture();
  try {
    const t = setup();
    // virtual-hosted style puts the bucket in the host name: on a loopback
    // endpoint that would be a host a server on this Mac does not own
    const virtual = await t.registry.test(
      { id: "", ...s3Config({ endpoint: `http://127.0.0.1:${a.port}`, pathStyle: false }) },
      keys(),
    );
    assert.equal(virtual.ok, false);
    assert.match(virtual.error, /Plain http:\/\/ needs path-style addressing/);

    // a bucket name that bends the host of a virtual-hosted address is refused before any request
    for (const bucket of [`@127.0.0.1:${b.port}#`, `x.127.0.0.1:${b.port}/`, "bad bucket", "-start", ""]) {
      for (const pathStyle of [true, false]) {
        const res = await t.registry.test({ id: "", ...s3Config({ endpoint: `http://127.0.0.1:${a.port}`, bucket, pathStyle }) }, keys());
        assert.equal(res.ok, false, `bucket ${JSON.stringify(bucket)} ${pathStyle ? "path-style" : "virtual-hosted"}`);
      }
    }
    await assert.rejects(
      t.registry.save(s3Config({ endpoint: `http://127.0.0.1:${a.port}`, pathStyle: false }), keys()),
      /Plain http:\/\/ needs path-style addressing/,
    );
    assert.deepEqual([a.hits, b.hits], [[], []], "nothing was sent to either address");

    // path-style on loopback is allowed and does reach that server
    const ok = await t.registry.test({ id: "", ...s3Config({ endpoint: `http://127.0.0.1:${a.port}` }) }, keys());
    assert.equal(ok.ok, false, "the capture server answers 500");
    assert.ok(a.hits.length > 0 && b.hits.length === 0);
  } finally {
    await a.stop();
    await b.stop();
  }
});

test("a Keychain dialog left open on one bucket's keys does not hold up a folder store or the Offline guard", async () => {
  const t = setup();
  const id = await t.registry.save(s3Config(), keys());
  await t.registry.assign("library", id);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ms-registry-folder-"));
  const notes = await t.registry.save({ name: "Notes", kind: "folder", path: folder });
  await t.registry.assign("away", notes);

  // a fresh app start: the keys file exists, and the first decrypt waits for an answer
  let answer;
  const hold = new Promise((r) => (answer = r));
  const waiting = createVault(path.join(t.dir, "store-keys", "keys.json"), {
    ...plainStorage,
    decryptStringAsync: async (b) => (await hold, plainStorage.decryptStringAsync(b)),
  });
  const registry = createRegistry({
    loadSettings: t.settings,
    saveSettings: async (patch) => t.setSettings(patch),
    vault: waiting,
  });
  const pending = registry.forRole("library");
  const first = await Promise.race([pending, "still waiting"]);
  assert.equal(first, "still waiting");

  const away = await Promise.race([registry.forRole("away"), new Promise((r) => setTimeout(() => r("stuck"), 1000))]);
  assert.notEqual(away, "stuck", "the folder store was handed out while the dialog was open");
  await away.put("note", "hello");
  assert.equal(fs.readFileSync(path.join(folder, "note"), "utf8"), "hello");
  t.setOffline(true);
  await assert.rejects(away.get("note"), { code: "offline" });
  t.setOffline(false);

  answer();
  const library = await pending;
  assert.ok(library, "the bucket store is handed out once the answer is given");
  await library.put("after-unlock", "x");
});

test("the store list and unrelated changes come back while one bucket's keys wait for a Keychain answer", async () => {
  const t = setup();
  const id = await t.registry.save(s3Config(), keys());
  const notes = await t.registry.save({ name: "Notes", kind: "folder", path: fs.mkdtempSync(path.join(os.tmpdir(), "ms-registry-folder-")) });

  let answer;
  let entered;
  const inDecrypt = new Promise((r) => (entered = r));
  const hold = new Promise((r) => (answer = r));
  const registry = createRegistry({
    loadSettings: t.settings,
    saveSettings: async (patch) => t.setSettings(patch),
    vault: createVault(path.join(t.dir, "store-keys", "keys.json"), {
      ...plainStorage,
      decryptStringAsync: async (b) => (entered(), await hold, plainStorage.decryptStringAsync(b)),
    }),
  });
  const soon = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r("stuck"), 1000))]);

  const first = await soon(registry.state());
  assert.notEqual(first, "stuck", "the store list came back");
  await inDecrypt;
  assert.deepEqual(first.stores.map((s) => [s.id, s.hasKeys]), [[id, true], [notes, true]]);
  assert.equal(first.keyStorage.checking, true);

  const second = await soon(registry.save({ name: "Another", kind: "folder", path: fs.mkdtempSync(path.join(os.tmpdir(), "ms-registry-folder-")) }));
  assert.notEqual(second, "stuck", "an unrelated save finished");
  assert.notEqual(await soon(registry.assign("away", notes)), "stuck");
  assert.notEqual(await soon(registry.state()), "stuck");

  answer();
  let settled;
  for (let i = 0; i < 100 && (settled = await registry.state()).keyStorage.checking; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(settled.keyStorage, { mode: "encrypted", locked: false, checking: false });
});

test("a store edited while its keys were being unlocked is never opened with the old keys, and state never shows a saved row beside a finished check", async () => {
  const t = setup();
  const id = await t.registry.save(s3Config({ prefix: "before-edit" }), keys());
  await t.registry.assign("library", id);

  let answer;
  let entered;
  const inDecrypt = new Promise((r) => (entered = r));
  const hold = new Promise((r) => (answer = r));
  const failing = {
    ...plainStorage,
    decryptStringAsync: async () => (entered(), await hold, Promise.reject(new Error("cannot decrypt"))),
  };
  const file = path.join(t.dir, "store-keys", "keys.json");
  const registry = createRegistry({ loadSettings: t.settings, saveSettings: async (patch) => t.setSettings(patch), vault: createVault(file, failing) });

  const opening = registry.forRole("library");
  await inDecrypt;
  // while the answer is pending the person re-enters the keys for the same store, which edits its folder
  await registry.save({ ...s3Config({ prefix: "after-edit" }), id }, keys());
  answer();
  const store = await opening;
  const sent = server.requests.length;
  await store.put("who", "edited");
  assert.match(server.requests[sent], /\/after-edit\/who$/, "the store that was opened is the edited one");

  // a decrypt that fails while states are being read: every state is consistent
  const t2 = setup();
  const id2 = await t2.registry.save(s3Config(), keys());
  const gate = new Promise((r) => setTimeout(r, 30));
  const reg2 = createRegistry({
    loadSettings: t2.settings,
    saveSettings: async (patch) => t2.setSettings(patch),
    vault: createVault(path.join(t2.dir, "store-keys", "keys.json"), {
      ...plainStorage,
      decryptStringAsync: async () => (await gate, Promise.reject(new Error("cannot decrypt"))),
    }),
  });
  const seen = [];
  for (let i = 0; i < 500; i++) {
    const st = await reg2.state();
    seen.push(st);
    if (!st.keyStorage.checking) break;
    await new Promise((r) => setTimeout(r, 2));
  }
  for (const st of seen) {
    const row = st.stores.find((s) => s.id === id2);
    assert.equal(row.hasKeys, st.keyStorage.checking, "a row counts as saved only while the check is still running");
    assert.equal(st.keyStorage.locked, !st.keyStorage.checking);
  }
  assert.equal(seen[0].keyStorage.checking, true);
  assert.equal(seen.at(-1).keyStorage.checking, false);
});

test("a Test connection that uses saved keys and waits for the Keychain is not sent to the old address after the store was edited", async () => {
  const t = setup();
  const id = await t.registry.save(s3Config({ prefix: "probe-old" }), keys());
  let answer;
  let entered;
  const inDecrypt = new Promise((r) => (entered = r));
  const hold = new Promise((r) => (answer = r));
  const registry = createRegistry({
    loadSettings: t.settings,
    saveSettings: async (patch) => t.setSettings(patch),
    vault: createVault(path.join(t.dir, "store-keys", "keys.json"), {
      ...plainStorage,
      decryptStringAsync: async (b) => (entered(), await hold, plainStorage.decryptStringAsync(b)),
    }),
  });
  const sent = server.requests.length;
  const testing = registry.test({ id, ...s3Config({ prefix: "probe-old" }) });
  await inDecrypt;
  await registry.save({ ...s3Config({ prefix: "probe-new" }), id }, { ...keys() });
  answer();
  const res = await testing;
  assert.equal(res.ok, false);
  assert.match(res.error, /changed while its saved keys were being unlocked/);
  assert.equal(server.requests.length, sent, "nothing was sent to either address");

  // unchanged while waiting: the same test goes through
  assert.deepEqual(await registry.test({ id, ...s3Config({ prefix: "probe-new" }) }), { ok: true });
});

// The keys file and settings.json are written one after the other. Until both
// belong to the same saved store, a store with new keys and an old address (or
// the reverse) must not be used: not while the settings write is pending, and
// not if it fails.
async function editedStore(settingsWrite) {
  const t = setup();
  const id = await t.registry.save(s3Config({ prefix: "rev-old" }), keys());
  await t.registry.assign("library", id);
  const registry = createRegistry({
    loadSettings: t.settings,
    saveSettings: async (patch) => {
      await settingsWrite();
      t.setSettings(patch);
    },
    vault: t.vault,
  });
  return { t, id, registry };
}

test("while a store's new settings are still being written, its new keys are not used with the old address", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  let written;
  const inWrite = new Promise((r) => (written = r));
  const { id, registry } = await editedStore(async () => (written(), await gate));
  const sent = server.requests.length;
  const saving = registry.save({ ...s3Config({ prefix: "rev-new" }), id }, keys());
  await inWrite; // the keys are saved; settings.json still holds the old address

  assert.equal(await registry.forRole("library"), null);
  const res = await registry.test({ id, ...s3Config({ prefix: "rev-old" }) });
  assert.equal(res.ok, false);
  assert.match(res.error, /saved keys do not match its saved address/);
  assert.equal(server.requests.length, sent, "nothing was sent while the two disagreed");

  release();
  await saving;
  const store = await registry.forRole("library");
  await store.put("who", "after");
  assert.match(server.requests.at(-1), /\/rev-new\/who$/);
  assert.deepEqual(await registry.test({ id, ...s3Config({ prefix: "rev-new" }) }), { ok: true });
});

test("when the settings write of an edit fails, the store stays unusable until it is saved again", async () => {
  let fail = true;
  const { id, registry } = await editedStore(async () => {
    if (fail) throw new Error("disk full");
  });
  const sent = server.requests.length;
  await assert.rejects(registry.save({ ...s3Config({ prefix: "rev-new" }), id }, keys()), /disk full/);
  assert.equal(await registry.forRole("library"), null);
  const res = await registry.test({ id, ...s3Config({ prefix: "rev-old" }) });
  assert.match(res.error, /saved keys do not match its saved address/);
  assert.equal(server.requests.length, sent);

  fail = false;
  await registry.save({ ...s3Config({ prefix: "rev-new" }), id });
  assert.ok(await registry.forRole("library"), "saving again makes the keys and the address one revision");
});

test("changing a bucket's address while keeping its saved keys moves the keys with it", async () => {
  const t = setup();
  const id = await t.registry.save(s3Config({ prefix: "keep-old" }), keys());
  await t.registry.assign("library", id);
  await t.registry.save({ ...s3Config({ prefix: "keep-new" }), id });
  const store = await t.registry.forRole("library");
  const sent = server.requests.length;
  await store.put("who", "kept");
  assert.match(server.requests[sent], /\/keep-new\/who$/);
});

// A kept-key edit of a bucket's address has to unlock its saved keys, and a
// Keychain prompt can stay open for a long time.
async function heldKeychain(t, writes = async () => {}) {
  let answer;
  let entered;
  const inDecrypt = new Promise((r) => (entered = r));
  const hold = new Promise((r) => (answer = r));
  const vault = createVault(path.join(t.dir, "store-keys", "keys.json"), {
    ...plainStorage,
    decryptStringAsync: async (b) => (entered(), await hold, plainStorage.decryptStringAsync(b)),
  });
  const registry = createRegistry({
    loadSettings: t.settings,
    saveSettings: async (patch) => (await writes(), t.setSettings(patch)),
    vault,
  });
  return { registry, vault, answer, inDecrypt };
}
const soon = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r("stuck"), 1000))]);

test("an address edit that keeps saved keys waits for the Keychain without holding up other changes, then moves the keys", async () => {
  const t = setup();
  const id = await t.registry.save(s3Config({ prefix: "wait-old" }), keys());
  await t.registry.assign("library", id);
  const { registry, answer, inDecrypt } = await heldKeychain(t);

  const editing = registry.save({ ...s3Config({ prefix: "wait-new" }), id });
  await inDecrypt;
  try {
    const notes = await soon(registry.save({ name: "Notes", kind: "folder", path: fs.mkdtempSync(path.join(os.tmpdir(), "ms-registry-folder-")) }));
    assert.notEqual(notes, "stuck", "an unrelated save finished while the prompt was open");
    assert.notEqual(await soon(registry.assign("away", notes)), "stuck");
    assert.notEqual(await soon(registry.remove(notes)), "stuck");
  } finally {
    answer();
  }
  assert.equal(await editing, id);
  const sent = server.requests.length;
  await (await registry.forRole("library")).put("who", "moved");
  assert.match(server.requests[sent], /\/wait-new\/who$/);
});

test("keys replaced at the same address after an address edit unlocked its own keys are not overwritten with the older ones", async () => {
  const t = setup();
  const id = await t.registry.save(s3Config({ prefix: "race-old" }), keys());
  await t.registry.assign("library", id);
  let open;
  const settingsBusy = new Promise((r) => (open = r));
  const held = await heldKeychain(t, () => settingsBusy);
  held.answer(); // unlocking finishes at once; only the queue is busy
  let unlocked;
  const edit = new Promise((r) => (unlocked = r));
  const registry = createRegistry({
    loadSettings: t.settings,
    saveSettings: async (patch) => (await settingsBusy, t.setSettings(patch)),
    vault: { ...held.vault, get: async (k) => { const got = await held.vault.get(k); unlocked(); return got; } },
  });

  // one change holds the queue; the next one replaces the keys at the saved
  // address; the edit moves the address and unlocks its keys in between
  const busy = registry.assign("away", id);
  const replacing = registry.save({ ...s3Config({ prefix: "race-old" }), id }, { accessKeyId: "newer-key", secretAccessKey: "newer-secret" });
  const editing = registry.save({ ...s3Config({ prefix: "race-new" }), id });
  await edit; // the edit holds the old keys and is queued behind the other two
  open();
  await Promise.all([busy, replacing, editing]);

  assert.equal(t.settings().stores[0].prefix, "race-new");
  const now = await held.vault.get(id);
  assert.equal(now.accessKeyId, "newer-key", "the edit moved the newer keys, not the ones it had unlocked earlier");
  assert.equal(now.target, JSON.stringify(["s3", server.endpoint, server.region, server.bucket, "race-new", true]));
});

test("a form opened before a store was edited sends nothing with the store's saved keys, and still tests keys typed into it", async () => {
  const t = setup();
  const id = await t.registry.save(s3Config({ prefix: "form-old" }), keys());
  await t.registry.save({ ...s3Config({ prefix: "form-new" }), id });
  const sent = server.requests.length;

  const stale = await t.registry.test({ id, ...s3Config({ prefix: "form-old" }) });
  assert.equal(stale.ok, false);
  assert.match(stale.error, /not the one in this form/);
  assert.equal(server.requests.length, sent, "the old address got no request");

  assert.deepEqual(await t.registry.test({ id, ...s3Config({ prefix: "form-new" }) }), { ok: true });
  assert.deepEqual(await t.registry.test({ id, ...s3Config({ prefix: "form-old" }) }, keys()), { ok: true });
});
