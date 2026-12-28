import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { createRegistry } from "./registry.ts";
import { s3Store } from "./s3Store.ts";
import { createVault } from "./secrets.ts";
import { BUCKET, startS3Server } from "./s3TestServer.mjs";

let server;
before(async () => { server = await startS3Server({ virtualHosted: true }); });
after(async () => { await server?.stop(); });

const service = "https://s3.example.test:9443";
const config = {
  id: "s-personal",
  name: "Personal library",
  kind: "s3",
  endpoint: `https://${BUCKET}.s3.example.test:9443`,
  bucket: BUCKET,
  region: "us-east-1",
  pathStyle: true,
};
const guidance = `The endpoint already includes the bucket name. Use ${service} as the endpoint and keep ${BUCKET} in the Bucket field.`;
const keys = () => ({ accessKeyId: server.accessKeyId, secretAccessKey: server.secretAccessKey });
const collect = async (listing) => { for await (const entry of listing) return entry; };

async function setup(t, stores = []) {
  const dir = await mkdtemp(path.join(tmpdir(), "ms-store-endpoint-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let settings = { offlineMode: false, stores, libraryStore: stores[0]?.id ?? "", awayStore: "" };
  const vault = createVault(path.join(dir, "keys.json"), { isAsyncEncryptionAvailable: async () => false });
  const registry = createRegistry({
    loadSettings: () => settings,
    saveSettings: async (patch) => { settings = { ...settings, ...patch }; },
    vault,
  });
  t.mock.method(globalThis, "fetch", (url, init) => {
    assert.ok(url.hostname.endsWith(".example.test"));
    return server.request(url, init);
  });
  return { registry, vault };
}

// Intent (store connection report): reject the duplicate bucket before Test connection sends anything or Connect saves it.
for (const pathStyle of [true, false]) {
  const style = pathStyle ? "path-style" : "virtual-hosted";
  test(`Test connection rejects a bucket in the endpoint before sending a ${style} request`, async (t) => {
    const { registry } = await setup(t);
    const before = server.requests.length;
    const result = await registry.test({ ...config, pathStyle }, keys());
    assert.deepEqual({ result, requests: server.requests.slice(before) }, {
      result: { ok: false, error: guidance }, requests: [],
    });
  });

  test(`Connect rejects a bucket in the endpoint before saving a ${style} store`, async (t) => {
    const { registry, vault } = await setup(t);
    const before = server.requests.length;
    await assert.rejects(registry.save({ ...config, pathStyle }, keys()), { message: guidance });
    assert.deepEqual((await registry.state()).stores, []);
    assert.equal(await vault.has(config.id), false);
    assert.equal(server.requests.length, before);
  });
}

// Intent (store connection report): compare the whole bucket at the start of the hostname, not a substring or IP octet.
test("Connect accepts similar hostnames and names the service endpoint for a dotted bucket", async (t) => {
  const { registry } = await setup(t);
  for (const endpoint of [
    `https://${BUCKET}-archive.s3.example.test`,
    `https://other.${BUCKET}.s3.example.test`,
    "http://127.0.0.1:9443",
  ]) {
    const bucket = endpoint.startsWith("http:") ? "127" : BUCKET;
    assert.equal(await registry.save({ ...config, endpoint, bucket }, keys()), config.id);
  }
  await assert.rejects(registry.save({ ...config, bucket: "team.archive", endpoint: "TEAM.ARCHIVE.s3.example.test:9443" }, keys()), {
    message: `The endpoint already includes the bucket name. Use ${service} as the endpoint and keep team.archive in the Bucket field.`,
  });
});

// Intent (store connection report): don't retrofit the form rule to previously saved stores.
test("an already saved store keeps working and can save changes that leave its address and keys alone", async (t) => {
  const saved = { ...config, pathStyle: false };
  const { registry, vault } = await setup(t, [saved]);
  await vault.set(saved.id, { ...keys(), target: JSON.stringify(["s3", saved.endpoint, saved.region, saved.bucket, "", false]) });
  const store = await registry.forRole("library");
  await store.put("library/legacy.md", "# Team notes");
  assert.equal((await collect(store.list("library/"))).key, "library/legacy.md");
  assert.equal(await registry.save({ ...saved, name: "Renamed library" }), saved.id);
  assert.equal((await registry.state()).stores[0].name, "Renamed library");
});

// Intent (store connection report): explain NoSuchKey from ListObjectsV2 without changing missing-object reads.
test("a NoSuchKey listing gives a routing hint, but a missing object still reads as null", async (t) => {
  await setup(t);
  const store = s3Store({ ...config, ...keys() });
  assert.equal(await store.get("library/not-published.md"), null);
  await assert.rejects(collect(store.list("library/")), {
    message: "Listing the store failed - the server looked for a file instead of listing the bucket. Check the endpoint, bucket name and Path-style addressing setting (NoSuchKey).",
  });
});
