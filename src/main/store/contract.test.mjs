// Intent: one store interface with two backends, a plain folder and any
// S3-compatible bucket (task goal, store-core; spec.md section 5). The same
// contract runs against both; the S3 half talks to a real rclone S3 server
// that verifies Signature Version 4, started by s3TestServer.mjs without
// administrator rights.
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { folderStore } from "./folderStore.ts";
import { s3Store } from "./s3Store.ts";
import { freePort, startS3Server } from "./s3TestServer.mjs";

const text = (b) => new TextDecoder().decode(b);
const collect = async (it) => {
  const out = [];
  for await (const e of it) out.push(e);
  return out;
};
const byteOrder = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

let server;
const folders = [];
before(async () => {
  server = await startS3Server();
});
after(async () => {
  await server?.stop();
  for (const f of folders) fs.rmSync(f, { recursive: true, force: true });
});

let n = 0;
const backends = {
  folder: () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ms-folder-store-"));
    folders.push(dir);
    return folderStore(dir);
  },
  // each case gets its own folder inside the bucket so cases never see each other's objects
  s3: () =>
    s3Store({
      endpoint: server.endpoint,
      region: server.region,
      bucket: server.bucket,
      prefix: `case-${n++}-${process.pid}`,
      pathStyle: true,
      accessKeyId: server.accessKeyId,
      secretAccessKey: server.secretAccessKey,
    }),
};

for (const [name, make] of Object.entries(backends)) {
  describe(`store contract: ${name}`, () => {
    test("every byte value, an empty body and Hebrew text survive a round trip", async () => {
      const s = make();
      const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
      await s.put("blob.bin", bytes);
      assert.deepEqual(await s.get("blob.bin"), bytes);
      await s.put("empty", "");
      assert.equal((await s.get("empty")).length, 0);
      await s.put("notes/שלום עולם.md", "# סיכום פגישה\n");
      assert.equal(text(await s.get("notes/שלום עולם.md")), "# סיכום פגישה\n");
    });

    test("put replaces an object; head reports its new size and a new etag", async () => {
      const s = make();
      await s.put("k", "one");
      const first = await s.head("k");
      assert.equal(first.size, 3);
      await new Promise((r) => setTimeout(r, 20));
      await s.put("k", "three");
      const second = await s.head("k");
      assert.equal(second.size, 5);
      assert.notEqual(second.etag, first.etag);
      assert.equal(text(await s.get("k")), "three");
      assert.ok(Math.abs(second.modified - Date.now()) < 60_000);
    });

    test("a missing key reads as null for get and head, also under a path that is an object", async () => {
      const s = make();
      assert.equal(await s.get("nope"), null);
      assert.equal(await s.head("nope"), null);
      await s.put("a", "x");
      assert.equal(await s.get("a/b"), null);
      assert.equal(await s.head("a/b"), null);
    });

    test("keys with spaces, reserved characters and a long multi-segment Hebrew name keep their exact spelling", async () => {
      const s = make();
      const keys = [
        "with space/a b.txt",
        "sym/plus+and&equals=question?hash#percent%25.txt",
        "sym/bang!quote'paren(star*)tilde~dollar$at@colon:semi;comma,brackets[].txt",
        "he/ישיבת צוות 2026-12-24.md",
        `long/${"ש".repeat(99)}/${"ש".repeat(99)}/${"ש".repeat(99)}/${"ש".repeat(99)}`,
      ];
      for (const k of keys) await s.put(k, `body of ${k.length}`);
      assert.deepEqual((await collect(s.list(""))).map((e) => e.key).sort(byteOrder), [...keys].sort(byteOrder));
      for (const k of keys) assert.equal(text(await s.get(k)), `body of ${k.length}`);
    });

    test("list matches a raw string prefix, not a folder, and returns keys in byte order", async () => {
      const s = make();
      for (const k of ["p/a", "p/ab", "p/b/c", "q/x", "Z/upper", "p/ת"]) await s.put(k, k);
      const keys = async (prefix) => (await collect(s.list(prefix))).map((e) => e.key);
      assert.deepEqual(await keys("p/a"), ["p/a", "p/ab"]);
      assert.deepEqual(await keys("p/"), ["p/a", "p/ab", "p/b/c", "p/ת"]);
      assert.deepEqual(await keys("p"), ["p/a", "p/ab", "p/b/c", "p/ת"]);
      assert.deepEqual(await keys(""), ["Z/upper", "p/a", "p/ab", "p/b/c", "p/ת", "q/x"]);
      assert.deepEqual(await keys("p/b/c/"), []);
      const [entry] = await collect(s.list("q/"));
      assert.deepEqual({ key: entry.key, size: entry.size }, { key: "q/x", size: 3 });
    });

    test("list pages through more than one page (1005 objects) without gaps or repeats", async () => {
      const s = make();
      const keys = Array.from({ length: 1005 }, (_, i) => `bulk/${String(i).padStart(4, "0")}`);
      for (let i = 0; i < keys.length; i += 25) await Promise.all(keys.slice(i, i + 25).map((k) => s.put(k, k)));
      assert.deepEqual((await collect(s.list("bulk/"))).map((e) => e.key), keys);
    });

    test("delete removes one object, leaves its neighbours, and succeeds on a missing key", async () => {
      const s = make();
      await s.put("d/one", "1");
      await s.put("d/two", "2");
      await s.delete("d/one");
      await s.delete("d/one");
      await s.delete("never-existed");
      assert.equal(await s.get("d/one"), null);
      assert.deepEqual((await collect(s.list("d/"))).map((e) => e.key), ["d/two"]);
    });

    test("keys and prefixes that could leave the root are refused before anything is sent", async () => {
      const s = make();
      const before = server.requests.length;
      for (const k of ["", "/a", "a//b", "a/", "../x", "a/../b", "a/./b", "a\\b", "a\u0000b", "x".repeat(1025), "x".repeat(201), `${"ש".repeat(101)}`]) {
        for (const op of [() => s.get(k), () => s.head(k), () => s.put(k, "x"), () => s.delete(k)])
          await assert.rejects(op, { name: "StoreError", code: "invalid-key" }, JSON.stringify(k));
      }
      for (const p of ["../", "a/../b", "/a", "a//"])
        await assert.rejects(collect(s.list(p)), { name: "StoreError", code: "invalid-key" }, p);
      assert.equal(server.requests.length, before);
    });
  });
}

describe("folder store", () => {
  test("a write in progress is not listed, and a finished write leaves nothing behind", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ms-folder-store-"));
    folders.push(dir);
    const s = folderStore(dir);
    fs.writeFileSync(path.join(dir, ".half.1a2b3c.ms-partial"), "partial");
    await s.put("x/done.txt", "ok");
    assert.deepEqual((await collect(s.list(""))).map((e) => e.key), ["x/done.txt"]);
    assert.deepEqual(fs.readdirSync(path.join(dir, "x")), ["done.txt"]);
  });

  test("a key never reaches outside the store folder", async () => {
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), "ms-folder-outer-"));
    folders.push(outer);
    fs.writeFileSync(path.join(outer, "secret.txt"), "outside");
    fs.mkdirSync(path.join(outer, "root"));
    const s = folderStore(path.join(outer, "root"));
    await assert.rejects(s.get("../secret.txt"), { code: "invalid-key" });
    await assert.rejects(s.put("../planted.txt", "x"), { code: "invalid-key" });
    assert.equal(fs.existsSync(path.join(outer, "planted.txt")), false);
  });

  test("a link inside the store folder is never followed, by any of the five operations", async () => {
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), "ms-folder-outer-"));
    folders.push(outer);
    fs.mkdirSync(path.join(outer, "elsewhere"));
    fs.writeFileSync(path.join(outer, "elsewhere", "secret.txt"), "outside");
    fs.mkdirSync(path.join(outer, "root"));
    fs.symlinkSync(path.join(outer, "elsewhere"), path.join(outer, "root", "linked"));
    fs.symlinkSync(path.join(outer, "elsewhere", "secret.txt"), path.join(outer, "root", "file-link"));
    const s = folderStore(path.join(outer, "root"));
    const denied = { name: "StoreError", code: "denied" };
    await assert.rejects(s.get("linked/secret.txt"), denied);
    await assert.rejects(s.get("file-link"), denied);
    await assert.rejects(s.head("linked/secret.txt"), denied);
    await assert.rejects(s.put("linked/planted.txt", "x"), denied);
    await assert.rejects(s.put("file-link", "overwritten"), denied);
    await assert.rejects(s.delete("linked/secret.txt"), denied);
    await assert.rejects(s.delete("file-link"), denied);
    await assert.rejects(collect(s.list("linked/")), denied);
    assert.deepEqual((await collect(s.list(""))).map((e) => e.key), [], "linked entries are not listed either");
    assert.equal(fs.readFileSync(path.join(outer, "elsewhere", "secret.txt"), "utf8"), "outside");
    assert.deepEqual(fs.readdirSync(path.join(outer, "elsewhere")), ["secret.txt"]);
  });

  test("a folder or file swapped for a link after a listing read the folder's names is not followed", async () => {
    const realReaddir = fsp.readdir;
    try {
      for (const swap of ["folder", "file"]) {
        const outer = fs.mkdtempSync(path.join(os.tmpdir(), "ms-folder-outer-"));
        folders.push(outer);
        fs.mkdirSync(path.join(outer, "elsewhere"));
        fs.writeFileSync(path.join(outer, "elsewhere", "secret.txt"), "outside");
        fs.mkdirSync(path.join(outer, "root", "b"), { recursive: true });
        fs.writeFileSync(path.join(outer, "root", "b", "inside.txt"), "second");
        fs.writeFileSync(path.join(outer, "root", "c.txt"), "third");
        const root = path.join(outer, "root");
        // the swap happens in the gap between reading the names and visiting each
        const enumerated = [];
        fsp.readdir = async (dir, ...rest) => {
          enumerated.push(String(dir));
          const names = await realReaddir(dir, ...rest);
          if (dir === root) {
            if (swap === "folder") {
              fs.rmSync(path.join(root, "b"), { recursive: true });
              fs.symlinkSync(path.join(outer, "elsewhere"), path.join(root, "b"));
            } else {
              fs.rmSync(path.join(root, "c.txt"));
              fs.symlinkSync(path.join(outer, "elsewhere", "secret.txt"), path.join(root, "c.txt"));
            }
          }
          return names;
        };
        const seen = [];
        await assert.rejects(
          (async () => {
            for await (const e of folderStore(root).list("")) seen.push(e.key);
          })(),
          { name: "StoreError", code: "denied" },
          `swapped ${swap}`,
        );
        assert.ok(!seen.some((k) => k.includes("secret")), `nothing from outside was listed (${swap})`);
        assert.ok(!enumerated.includes(path.join(root, "b")) || swap === "file", "the link that replaced a folder was never read as a folder");
      }
    } finally {
      fsp.readdir = realReaddir;
    }
  });

  test("a file swapped for a link between the link check and the read is not returned", async () => {
    const realLstat = fsp.lstat;
    try {
      const outer = fs.mkdtempSync(path.join(os.tmpdir(), "ms-folder-outer-"));
      folders.push(outer);
      fs.writeFileSync(path.join(outer, "secret.txt"), "outside");
      fs.mkdirSync(path.join(outer, "root"));
      const target = path.join(outer, "root", "note.txt");
      fs.writeFileSync(target, "inside");
      // after the check saw an ordinary file, a link takes its place
      fsp.lstat = async (p, ...rest) => {
        const st = await realLstat(p, ...rest);
        if (p === target && st.isFile()) {
          fs.rmSync(target);
          fs.symlinkSync(path.join(outer, "secret.txt"), target);
        }
        return st;
      };
      await assert.rejects(folderStore(path.join(outer, "root")).get("note.txt"), { name: "StoreError", code: "denied" });
    } finally {
      fsp.lstat = realLstat;
    }
  });

  test("a store folder swapped for a link while a write is under way never lands the file outside", async () => {
    const realOpen = fsp.open;
    try {
      for (const when of ["before the temp file is created", "after the temp file is written"]) {
        const outer = fs.mkdtempSync(path.join(os.tmpdir(), "ms-folder-outer-"));
        folders.push(outer);
        fs.mkdirSync(path.join(outer, "elsewhere"));
        const root = path.join(outer, "root");
        fs.mkdirSync(path.join(root, "d"), { recursive: true });
        const swap = () => {
          fs.renameSync(path.join(root, "d"), path.join(outer, "moved"));
          fs.symlinkSync(path.join(outer, "elsewhere"), path.join(root, "d"));
        };
        fsp.open = async (p, ...rest) => {
          const partial = String(p).endsWith(".ms-partial");
          if (partial && when.startsWith("before")) swap();
          const fh = await realOpen(p, ...rest);
          if (partial && when.startsWith("after")) {
            const close = fh.close.bind(fh);
            fh.close = async () => (await close(), swap());
          }
          return fh;
        };
        await assert.rejects(folderStore(root).put("d/new.txt", "body"), { name: "StoreError", code: "denied" }, when);
        assert.deepEqual(fs.readdirSync(path.join(outer, "elsewhere")), [], `nothing was left outside (${when})`);
        fs.rmSync(path.join(outer, "moved"), { recursive: true, force: true });
      }
    } finally {
      fsp.open = realOpen;
    }
  });

  test("the chosen folder itself may be reached through a link", async () => {
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), "ms-folder-outer-"));
    folders.push(outer);
    fs.mkdirSync(path.join(outer, "real"));
    fs.symlinkSync(path.join(outer, "real"), path.join(outer, "chosen"));
    const s = folderStore(path.join(outer, "chosen"));
    await s.put("a/b.txt", "ok");
    assert.equal(new TextDecoder().decode(await s.get("a/b.txt")), "ok");
    assert.deepEqual((await collect(s.list(""))).map((e) => e.key), ["a/b.txt"]);
  });
});

describe("S3 store", () => {
  const cfg = (over = {}) => ({
    endpoint: server.endpoint,
    region: server.region,
    bucket: server.bucket,
    pathStyle: true,
    accessKeyId: server.accessKeyId,
    secretAccessKey: server.secretAccessKey,
    ...over,
  });

  test("a wrong secret access key is refused by the server as denied", async () => {
    const s = s3Store(cfg({ secretAccessKey: "not-the-secret" }));
    await assert.rejects(s.put("k", "x"), (e) => e.code === "denied" && /SignatureDoesNotMatch/.test(e.message) && /secret access key/.test(e.message));
  });

  test("an unknown access key id is refused as denied", async () => {
    const s = s3Store(cfg({ accessKeyId: "SOMEONEELSE" }));
    await assert.rejects(s.get("k"), { code: "denied" });
  });

  test("a bucket that does not exist is a failure that says so, not a missing key", async () => {
    const s = s3Store(cfg({ bucket: "no-such-bucket" }));
    await assert.rejects(s.get("k"), (e) => e.code === "failed" || e.code === "denied");
    await assert.rejects(collect(s.list("")), (e) => e instanceof Error && e.name === "StoreError");
  });

  test("an endpoint nobody listens on is reported as unreachable", async () => {
    const port = await freePort();
    const s = s3Store(cfg({ endpoint: `http://127.0.0.1:${port}` }));
    await assert.rejects(s.get("k"), (e) => e.code === "unreachable" && e.message.includes(`127.0.0.1:${port}`) && /ECONNREFUSED/.test(e.message));
  });

  test("the store folder inside the bucket scopes keys and hides everything outside it", async () => {
    const root = `scoped-${process.pid}`;
    const inner = s3Store(cfg({ prefix: `${root}/lib` }));
    const bucketRoot = s3Store(cfg());
    await inner.put("a.txt", "inner");
    await bucketRoot.put(`${root}/outside.txt`, "outside");
    assert.deepEqual((await collect(inner.list(""))).map((e) => e.key), ["a.txt"]);
    assert.equal(text(await bucketRoot.get(`${root}/lib/a.txt`)), "inner");
    assert.equal(await inner.get("outside.txt"), null);
  });
});
