// Intent: store keys live in a file under userData encrypted with Electron
// safeStorage, never in settings.json, with a user-only file when encryption
// fails and an honest "locked" state when a reinstall breaks decryption (task
// goal, store-core); and a Keychain password dialog must not stop the app, so
// only safeStorage's nonblocking calls are used (review of store-core).
// safeStorage here is a stand-in that scrambles bytes: it proves this module's
// handling, not what the macOS Keychain does after a reinstall (the scratch
// Keychain check saw the dialog; see the task's evidence).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createVault } from "./secrets.ts";

const KEYS = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "very-secret/value+1" };
const OTHER = { accessKeyId: "AKIDOTHER", secretAccessKey: "another-secret" };
const THIRD = { accessKeyId: "AKIDTHIRD", secretAccessKey: "third-secret" };

function fakeSafeStorage({ available = true, encryptThrows = false, decryptThrows = false, hold = null, entered = null } = {}) {
  const calls = { is: 0, enc: 0, dec: 0 };
  return {
    calls,
    isAsyncEncryptionAvailable: async () => (calls.is++, available),
    encryptStringAsync: async (s) => {
      calls.enc++;
      if (encryptThrows) throw new Error("keychain refused");
      return Buffer.concat([Buffer.from("v10"), Buffer.from(s, "utf8").reverse()]);
    },
    decryptStringAsync: async (b) => {
      calls.dec++;
      entered?.();
      if (hold) await hold;
      if (decryptThrows) throw new Error("cannot decrypt");
      return { result: Buffer.from(b.subarray(3)).reverse().toString("utf8"), shouldReEncrypt: false };
    },
  };
}
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ms-vault-")), "ud", "store-keys", "keys.json");
const recordsOf = (file) => JSON.parse(fs.readFileSync(file, "utf8")).records;

test("keys round trip through a restart and the file never holds the secret in clear", async () => {
  const file = tmpFile();
  const ss = fakeSafeStorage();
  await createVault(file, ss).set("s-1", KEYS);
  const raw = fs.readFileSync(file, "utf8");
  assert.ok(!raw.includes(KEYS.secretAccessKey) && !raw.includes(KEYS.accessKeyId));
  assert.ok(!Buffer.from(recordsOf(file)["s-1"].data, "base64").toString("latin1").includes(KEYS.secretAccessKey));
  const again = createVault(file, ss);
  assert.deepEqual(await again.get("s-1"), KEYS);
  assert.deepEqual(await again.status(), { mode: "encrypted", locked: false, checking: false });
});

test("with no file the vault never calls safeStorage, for status, get, has or remove", async () => {
  const ss = fakeSafeStorage();
  const v = createVault(tmpFile(), ss);
  assert.deepEqual(await v.status(), { mode: "none", locked: false, checking: false });
  assert.equal(await v.get("s-1"), null);
  assert.equal(await v.has("s-1"), false);
  await v.remove("s-1");
  assert.deepEqual(ss.calls, { is: 0, enc: 0, dec: 0 });
});

test("when encryption is unavailable the keys go to a file only this user can read, and status says so", async () => {
  const file = tmpFile();
  const ss = fakeSafeStorage({ available: false });
  const v = createVault(file, ss);
  await v.set("s-1", KEYS);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(await v.status(), { mode: "user-only", locked: false, checking: false });
  assert.deepEqual(await createVault(file, ss).get("s-1"), KEYS);
});

test("when safeStorage throws while encrypting the keys still save, as a user-only file", async () => {
  const file = tmpFile();
  const v = createVault(file, fakeSafeStorage({ encryptThrows: true }));
  await v.set("s-1", KEYS);
  assert.deepEqual(await v.status(), { mode: "user-only", locked: false, checking: false });
  assert.deepEqual(await createVault(file, fakeSafeStorage({ encryptThrows: true })).get("s-1"), KEYS);
});

test("records that can no longer be decrypted are locked, and saving, replacing or deleting one store never touches the others", async () => {
  const file = tmpFile();
  const first = createVault(file, fakeSafeStorage());
  await first.set("s-1", KEYS);
  await first.set("s-2", OTHER);
  await first.set("s-3", THIRD);
  const original = recordsOf(file);

  const locked = createVault(file, fakeSafeStorage({ decryptThrows: true }));
  assert.equal(await locked.get("s-1"), null);
  assert.deepEqual(await locked.status(), { mode: "encrypted", locked: true, checking: true }, "s-2 and s-3 have not finished");
  await Promise.all([locked.get("s-2"), locked.get("s-3")]);
  assert.deepEqual(await locked.status(), { mode: "encrypted", locked: true, checking: false });
  assert.equal(await locked.has("s-2"), true);

  // entering one store's keys again, then locking again, keeps every other record byte for byte
  const NEW = { accessKeyId: "AKIDNEW", secretAccessKey: "replacement-secret" };
  await locked.set("s-1", NEW);
  const afterSet = recordsOf(file);
  assert.notDeepEqual(afterSet["s-1"], original["s-1"]);
  assert.deepEqual(afterSet["s-2"], original["s-2"]);
  assert.deepEqual(afterSet["s-3"], original["s-3"]);
  const lockedAgain = createVault(file, fakeSafeStorage({ decryptThrows: true }));
  await lockedAgain.set("s-3", NEW);
  assert.deepEqual(recordsOf(file)["s-2"], original["s-2"], "older records survive a second lock");

  // disconnecting a store deletes its record, readable or not, and only its record
  await lockedAgain.remove("s-2");
  assert.equal(await lockedAgain.has("s-2"), false);
  assert.deepEqual(Object.keys(recordsOf(file)).sort(), ["s-1", "s-3"]);

  const readable = createVault(file, fakeSafeStorage());
  assert.deepEqual(await readable.get("s-1"), NEW);
  assert.equal(await readable.get("s-2"), null, "a disconnected store's keys do not come back");
});

test("a keys file that is not ours to read is moved aside, not overwritten", async () => {
  const file = tmpFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{ not json");
  const v = createVault(file, fakeSafeStorage());
  assert.deepEqual(await v.status(), { mode: "encrypted", locked: true, checking: false });
  await v.set("s-1", KEYS);
  const aside = fs.readdirSync(path.dirname(file)).filter((n) => n.startsWith("keys.json.unreadable-"));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(path.dirname(file), aside[0]), "utf8"), "{ not json");
  assert.deepEqual(await createVault(file, fakeSafeStorage()).get("s-1"), KEYS);
});

test("the keys sit in a folder only this user can enter, and a keys file written over a wider one is tightened", async () => {
  const file = tmpFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
  const v = createVault(file, fakeSafeStorage());
  await v.set("s-1", KEYS);
  fs.chmodSync(file, 0o644);
  await v.set("s-2", OTHER);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("while one record waits for a Keychain answer, status, other saves and a disconnect all complete, and the answer is used when given", async () => {
  const file = tmpFile();
  const first = createVault(file, fakeSafeStorage());
  await first.set("s-1", KEYS);
  await first.set("s-3", THIRD);
  let answer;
  let entered;
  const inDecrypt = new Promise((r) => (entered = r));
  const hold = new Promise((r) => (answer = r));
  const v = createVault(file, fakeSafeStorage({ hold, entered }));
  const pending = v.get("s-1");
  await inDecrypt;

  assert.deepEqual(await v.status(), { mode: "encrypted", locked: false, checking: true });
  assert.equal(await v.peek("s-1"), "pending");
  assert.equal(await v.has("s-1"), true);
  await v.set("s-2", OTHER);
  assert.deepEqual(Object.keys(recordsOf(file)).sort(), ["s-1", "s-2", "s-3"]);
  // a disconnect during the wait must not break status for the others
  await v.remove("s-3");
  assert.deepEqual(await v.status(), { mode: "encrypted", locked: false, checking: true });
  assert.equal(await v.peek("s-3"), "missing");

  answer();
  assert.deepEqual(await pending, KEYS);
  assert.deepEqual(await v.status(), { mode: "encrypted", locked: false, checking: false });
  assert.equal(await v.peek("s-1"), "readable");
});

test("a disconnect while the same record is still being read leaves no stale answer behind", async () => {
  const file = tmpFile();
  await createVault(file, fakeSafeStorage()).set("s-1", KEYS);
  let answer;
  let entered;
  const inDecrypt = new Promise((r) => (entered = r));
  const v = createVault(file, fakeSafeStorage({ hold: new Promise((r) => (answer = r)), entered }));
  const pending = v.get("s-1");
  await inDecrypt;
  await v.remove("s-1");
  answer();
  assert.equal(await pending, null, "a read of a disconnected store gives no keys");
  assert.equal(await v.peek("s-1"), "missing");
  assert.deepEqual(await v.status(), { mode: "none", locked: false, checking: false });
});

test("keys entered again while the old record is still being read are not reported locked when the old read fails", async () => {
  const file = tmpFile();
  await createVault(file, fakeSafeStorage()).set("s-1", KEYS);
  let answer;
  let entered;
  const inDecrypt = new Promise((r) => (entered = r));
  const v = createVault(file, fakeSafeStorage({ hold: new Promise((r) => (answer = r)), decryptThrows: true, entered }));
  const old = v.get("s-1");
  await inDecrypt;
  await v.set("s-1", OTHER);
  answer();
  assert.deepEqual(await old, OTHER, "the caller of the old read is given the keys saved now, not the old record's result");
  assert.equal(await v.peek("s-1"), "readable");
  assert.deepEqual(await v.status(), { mode: "encrypted", locked: false, checking: false });
  assert.deepEqual(await v.get("s-1"), OTHER);
});

// fs.promises.rename that fails once for the keys file, as a full disk or a
// permission error at the last step of a write would
async function failingRename(file, body) {
  const real = fs.promises.rename;
  fs.promises.rename = async (from, to) => {
    if (to === file) throw Object.assign(new Error("simulated rename failure"), { code: "EIO" });
    return real(from, to);
  };
  try {
    return await body();
  } finally {
    fs.promises.rename = real;
  }
}

test("a write that fails changes nothing the vault believes is saved, and the next write starts from what is on disk", async () => {
  const file = tmpFile();
  const v = createVault(file, fakeSafeStorage());
  await v.set("s-1", KEYS);
  await v.set("s-4", OTHER);
  const before = fs.readFileSync(file, "utf8");
  await failingRename(file, async () => {
    await assert.rejects(v.set("s-2", THIRD));
    assert.equal(await v.has("s-2"), false);
    assert.equal(await v.get("s-2"), null);
    await assert.rejects(v.remove("s-1"));
    assert.equal(await v.has("s-1"), true);
    assert.deepEqual(await v.get("s-1"), KEYS);
  });
  assert.equal(fs.readFileSync(file, "utf8"), before);
  await v.set("s-3", THIRD);
  assert.deepEqual(Object.keys(recordsOf(file)).sort(), ["s-1", "s-3", "s-4"], "the failed s-2 did not come back");
});

test("a save that fails at the last step leaves no staged credentials behind, in either storage mode", async () => {
  for (const available of [true, false]) {
    const file = tmpFile();
    const v = createVault(file, fakeSafeStorage({ available }));
    await failingRename(file, async () => {
      await assert.rejects(v.set("s-1", KEYS));
    });
    const left = fs.readdirSync(path.dirname(file));
    assert.deepEqual(left, [], `nothing is left in the keys folder (${available ? "encrypted" : "user-only"})`);
  }
  // and after a store was disconnected, a failed save of another leaves nothing that holds the old keys
  const file = tmpFile();
  const v = createVault(file, fakeSafeStorage({ available: false }));
  await v.set("s-1", KEYS);
  await v.remove("s-1");
  await failingRename(file, async () => {
    await assert.rejects(v.set("s-2", OTHER));
  });
  for (const name of fs.readdirSync(path.dirname(file))) {
    const raw = fs.readFileSync(path.join(path.dirname(file), name), "utf8");
    assert.ok(!raw.includes(Buffer.from(KEYS.secretAccessKey).toString("base64")), `${name} holds no disconnected store's keys`);
  }
});

test("a keys file that cannot be read for now is an error, never an empty vault that a save would overwrite", async (t) => {
  const file = tmpFile();
  const ss = fakeSafeStorage();
  await createVault(file, ss).set("s-1", KEYS);
  const before = fs.readFileSync(file, "utf8");
  fs.chmodSync(file, 0o000);
  t.after(() => fs.chmodSync(file, 0o600));
  const v = createVault(file, ss);
  await assert.rejects(v.has("s-1"));
  await assert.rejects(v.set("s-2", OTHER));
  assert.equal(await v.get("s-1"), null);
  assert.deepEqual(await v.status(), { mode: "encrypted", locked: true, checking: false });
  fs.chmodSync(file, 0o600);
  assert.equal(fs.readFileSync(file, "utf8"), before, "nothing was written over the unreadable file");
  assert.deepEqual(await v.get("s-1"), KEYS, "a later attempt reads it");
  await v.set("s-2", OTHER);
  assert.deepEqual(Object.keys(recordsOf(file)).sort(), ["s-1", "s-2"]);
});

test("removing a store's keys keeps the others, and removing the last one deletes the file", async () => {
  const file = tmpFile();
  const ss = fakeSafeStorage();
  const v = createVault(file, ss);
  await v.set("s-1", KEYS);
  await v.set("s-2", OTHER);
  await v.remove("s-1");
  assert.deepEqual(await createVault(file, ss).get("s-2"), OTHER);
  assert.equal(await createVault(file, ss).get("s-1"), null);
  await v.remove("s-2");
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(await v.status(), { mode: "none", locked: false, checking: false });
});
