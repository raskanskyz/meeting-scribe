// Intent: store keys live in a file under userData encrypted with Electron
// safeStorage, never in settings.json, with a user-only file when encryption
// fails and an honest "locked" state when a reinstall breaks decryption (task
// goal, store-core). safeStorage here is a stand-in that scrambles bytes: it
// proves this module's handling, not what the macOS Keychain does after a
// reinstall (that is a separate live check).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createVault } from "./secrets.ts";

const KEYS = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "very-secret/value+1" };
const OTHER = { accessKeyId: "AKIDOTHER", secretAccessKey: "another-secret" };

function fakeSafeStorage({ available = true, encryptThrows = false, decryptThrows = false } = {}) {
  const calls = { is: 0, enc: 0, dec: 0 };
  return {
    calls,
    isEncryptionAvailable: () => (calls.is++, available),
    encryptString: (s) => {
      calls.enc++;
      if (encryptThrows) throw new Error("keychain refused");
      return Buffer.concat([Buffer.from("v10"), Buffer.from(s, "utf8").reverse()]);
    },
    decryptString: (b) => {
      calls.dec++;
      if (decryptThrows) throw new Error("cannot decrypt");
      return Buffer.from(b.subarray(3)).reverse().toString("utf8");
    },
  };
}
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ms-vault-")), "ud", "store-keys", "keys.json");

test("keys round trip through a restart and the file never holds the secret in clear", () => {
  const file = tmpFile();
  const ss = fakeSafeStorage();
  createVault(file, ss).set("s-1", KEYS);
  const raw = fs.readFileSync(file, "utf8");
  assert.ok(!raw.includes(KEYS.secretAccessKey) && !raw.includes(KEYS.accessKeyId));
  assert.ok(!Buffer.from(JSON.parse(raw).data, "base64").toString("latin1").includes(KEYS.secretAccessKey));
  const again = createVault(file, ss);
  assert.deepEqual(again.get("s-1"), KEYS);
  assert.deepEqual(again.status(), { mode: "encrypted", locked: false });
});

test("with no file the vault never calls safeStorage, for status, get or has", () => {
  const ss = fakeSafeStorage();
  const v = createVault(tmpFile(), ss);
  assert.deepEqual(v.status(), { mode: "none", locked: false });
  assert.equal(v.get("s-1"), null);
  assert.equal(v.has("s-1"), false);
  v.remove("s-1");
  assert.deepEqual(ss.calls, { is: 0, enc: 0, dec: 0 });
});

test("when encryption is unavailable the keys go to a file only this user can read, and status says so", () => {
  const file = tmpFile();
  const ss = fakeSafeStorage({ available: false });
  const v = createVault(file, ss);
  v.set("s-1", KEYS);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(v.status(), { mode: "user-only", locked: false });
  assert.deepEqual(createVault(file, ss).get("s-1"), KEYS);
});

test("when safeStorage throws while encrypting the keys still save, as a user-only file", () => {
  const file = tmpFile();
  const v = createVault(file, fakeSafeStorage({ encryptThrows: true }));
  v.set("s-1", KEYS);
  assert.deepEqual(v.status(), { mode: "user-only", locked: false });
  assert.deepEqual(createVault(file, fakeSafeStorage({ encryptThrows: true })).get("s-1"), KEYS);
});

test("a file that can no longer be decrypted is locked: no keys, no crash, and saved keys never replace unreadable ones", () => {
  const file = tmpFile();
  const first = createVault(file, fakeSafeStorage());
  first.set("s-1", KEYS);
  first.set("s-2", OTHER);

  const after = createVault(file, fakeSafeStorage({ decryptThrows: true }));
  assert.deepEqual(after.status(), { mode: "encrypted", locked: true });
  assert.equal(after.get("s-1"), null);
  assert.equal(after.has("s-2"), false);

  // entering the keys of one store again must not cost the other store its keys
  const NEW = { accessKeyId: "AKIDNEW", secretAccessKey: "replacement-secret" };
  after.set("s-1", NEW);
  assert.deepEqual(after.status(), { mode: "encrypted", locked: false });

  const fresh = fakeSafeStorage();
  const readable = createVault(file, fresh);
  assert.deepEqual(readable.get("s-1"), NEW);
  assert.deepEqual(readable.get("s-2"), OTHER);
});

test("disconnecting while the file is locked changes nothing on disk", () => {
  const file = tmpFile();
  createVault(file, fakeSafeStorage()).set("s-1", KEYS);
  const before = fs.readFileSync(file, "utf8");
  createVault(file, fakeSafeStorage({ decryptThrows: true })).remove("s-1");
  assert.equal(fs.readFileSync(file, "utf8"), before);
});

test("a keys file that is not even JSON is kept beside new keys, not deleted", () => {
  const file = tmpFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{ not json");
  const v = createVault(file, fakeSafeStorage());
  assert.deepEqual(v.status(), { mode: "encrypted", locked: true });
  v.set("s-1", KEYS);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).previous, "{ not json");
  assert.deepEqual(createVault(file, fakeSafeStorage()).get("s-1"), KEYS);
});

test("the keys sit in a folder only this user can enter, and a leftover temp file does not loosen the mode", () => {
  const file = tmpFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
  fs.writeFileSync(`${file}.tmp`, "stale", { mode: 0o644 });
  createVault(file, fakeSafeStorage()).set("s-1", KEYS);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("removing a store's keys keeps the others, and removing the last one deletes the file", () => {
  const file = tmpFile();
  const ss = fakeSafeStorage();
  const v = createVault(file, ss);
  v.set("s-1", KEYS);
  v.set("s-2", OTHER);
  v.remove("s-1");
  assert.deepEqual(createVault(file, ss).get("s-2"), OTHER);
  assert.equal(createVault(file, ss).get("s-1"), null);
  v.remove("s-2");
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(v.status(), { mode: "none", locked: false });
});
