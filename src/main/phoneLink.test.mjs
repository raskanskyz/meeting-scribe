// Source: task "Pair a phone and receive its recordings over Wi-Fi" (spec.md
// section 6): a kage-encrypted sample decrypts; a wrong token and a wrong
// certificate are refused; a test client's capture becomes a recording with an
// `ingested` ack; the pairing code carries what the phone needs and nothing
// goes through Bonjour or the internet.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ingestAudio } from "./ingest.ts";
import { call, sendCapture } from "./phoneClient.ts";
import { createSelfSigned } from "./phoneCert.ts";
import { createPhoneLink, decodePairing, localAddresses } from "./phoneLink.ts";
import { PENDING_TTL_MS, PhoneStore } from "./phoneState.ts";

const FX = path.join(import.meta.dirname, "../../tests/fixtures/phone");
const fx = (name) => fs.readFileSync(path.join(FX, name));
const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), "phone-"));

/** a Mac with one empty recordings folder and the real ingestAudio; the
 *  sidecar and transcription are replaced by what they report */
async function mac({ normalizeFails = "", ageKey = null } = {}) {
  const root = scratch();
  if (ageKey) {
    const cert = createSelfSigned({
      commonName: "Meeting Scribe",
      dnsNames: ["localhost"],
      notBefore: new Date(),
      years: 1,
    });
    fs.mkdirSync(path.join(root, "phone"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "phone/secrets.json"),
      JSON.stringify({
        ageIdentity: ageKey.identity,
        ageRecipient: ageKey.recipient,
        tlsKeyPem: cert.keyPem,
        tlsCertPem: cert.certPem,
      }),
    );
  }
  const recordingsDir = path.join(root, "recordings");
  const transcribed = [];
  const ingest = (req) =>
    ingestAudio(req, {
      recordingsDir,
      normalize: async (src, dest) => {
        if (normalizeFails) throw new Error(normalizeFails);
        fs.copyFileSync(src, dest);
        return { durationSec: 9 };
      },
      eventsAt: async () => [],
      transcribe: (id) => transcribed.push(id),
    });
  const link = createPhoneLink({
    dir: path.join(root, "phone"),
    ingest,
    mac: async () => ({ name: "Dana's MacBook", host: "danas-macbook.local", addrs: ["127.0.0.1"] }),
    exe: "/Applications/Meeting Scribe.app/Contents/MacOS/Meeting Scribe",
    downloadsDir: path.join(root, "Downloads"),
    onChange: () => {},
    portOverride: 0,
    bindHost: "127.0.0.1",
  });
  await link.start();
  const folders = () =>
    fs.existsSync(recordingsDir)
      ? fs.readdirSync(recordingsDir).filter((n) => !n.startsWith("."))
      : [];
  const meta = (id) =>
    JSON.parse(fs.readFileSync(path.join(recordingsDir, id, "meta.json"), "utf8"));
  return { root, link, transcribed, folders, meta, recordingsDir };
}

const captureMeta = {
  startedAt: "2026-12-24T08:00:12Z",
  title: "Launch plan sync",
  deviceModel: "Pixel 8",
};

test("the pairing code holds what a phone needs to find, trust and encrypt to this Mac", async () => {
  const { link } = await mac();
  try {
    const code = await link.pair();
    assert.match(code.text, /^msp1:[A-Za-z0-9_-]+$/);
    const p = decodePairing(code.text);
    assert.equal(p.v, 1);
    assert.equal(p.mac, "Dana's MacBook");
    assert.equal(p.host, "danas-macbook.local");
    assert.deepEqual(p.addrs, ["127.0.0.1"]);
    assert.ok(p.port > 0);
    assert.match(p.fp, /^[0-9a-f]{64}$/);
    assert.ok(p.token.length >= 43, "a 256-bit token");
    assert.equal(p.device, code.deviceId);
    // X25519, not the post-quantum recipient: that one is ~2,000 characters
    assert.match(p.recipient, /^age1[a-z0-9]{58}$/);
    assert.ok(code.text.length < 700, `${code.text.length} characters fit a QR code`);
    assert.match(code.svg, /^<\?xml|^<svg/);
  } finally {
    await link.stop();
  }
});

test("a capture from a kage-encrypted sample decrypts and becomes a recording with an ingested ack", async () => {
  // the sample was encrypted by kage to a key made for the tests; this Mac takes that key as its own
  const [identity, recipient] = fs.readFileSync(path.join(FX, "test-key.txt"), "utf8").trim().split("\n");
  const { root, link, transcribed, folders, meta } = await mac({ ageKey: { identity, recipient } });
  try {
    const p = decodePairing((await link.pair()).text);
    assert.equal(p.recipient, recipient);
    const base = "/v1/captures/cap-7f3a9c2e41b8";
    const audio = await call(p, { method: "PUT", path: `${base}/audio`, body: fx("speech.ogg.age") });
    assert.equal(audio.status, 200);
    const ack = await call(p, { method: "PUT", path: `${base}/meta`, body: fx("meta.json.age") });
    assert.equal(ack.status, 200);
    assert.equal(ack.body.status, "ingested");

    assert.equal(folders().length, 1);
    const id = ack.body.recordingId;
    assert.deepEqual(
      fs.readFileSync(path.join(root, "recordings", id, "mic.webm")),
      fx("speech.ogg"),
      "the Mac's decrypted audio is byte for byte what the phone encrypted",
    );
    const m = meta(id);
    assert.equal(m.source, "phone");
    assert.equal(m.captureId, "cap-7f3a9c2e41b8");
    assert.equal(m.device, "Pixel 8");
    assert.equal(m.title, "Launch plan sync");
    assert.equal(m.startedAt, "2026-12-24T08:00:12.000Z");
    assert.deepEqual(transcribed, [id]);
  } finally {
    await link.stop();
  }
});

test("a capture sent by the phone's client is ingested, acked, and a resend makes no second recording", async () => {
  const { link, transcribed, folders } = await mac();
  try {
    const p = decodePairing((await link.pair()).text);
    const capture = { captureId: "cap-0a1b2c3d4e5f", audio: fx("speech.ogg"), meta: captureMeta };
    const first = await sendCapture(p, capture);
    assert.equal(first.status, 200);
    assert.equal(first.body.status, "ingested");

    const ack = await call(p, { method: "GET", path: "/v1/captures/cap-0a1b2c3d4e5f/ack" });
    assert.equal(ack.status, 200);
    assert.equal(ack.body.status, "ingested");
    assert.equal(ack.body.recordingId, first.body.recordingId);

    const resent = await sendCapture(p, capture);
    assert.equal(resent.status, 200);
    assert.equal(resent.body.status, "ingested");
    assert.equal(folders().length, 1);
    assert.equal(transcribed.length, 1);
    // the phone was never named, so the list shows the model it reported
    assert.deepEqual((await link.status()).devices.map((d) => d.name), ["Pixel 8"]);
  } finally {
    await link.stop();
  }
});

test("a wrong token is refused and nothing is stored or ingested", async () => {
  const { link, folders, root } = await mac();
  try {
    const p = decodePairing((await link.pair()).text);
    const r = await sendCapture(
      p,
      { captureId: "cap-9f8e7d6c5b4a", audio: fx("speech.ogg"), meta: captureMeta },
      { token: "not-the-token-this-mac-issued" },
    );
    assert.equal(r.status, 401);
    assert.equal(folders().length, 0);
    assert.equal(fs.existsSync(path.join(root, "phone/incoming")), false);
    const noToken = await call(p, { method: "GET", path: "/v1/hello", token: "" });
    assert.equal(noToken.status, 401);
  } finally {
    await link.stop();
  }
});

test("a phone that pinned another certificate never sends its token", async () => {
  const { link, folders } = await mac();
  try {
    const p = decodePairing((await link.pair()).text);
    const other = { ...p, fp: "0".repeat(64) };
    await assert.rejects(
      sendCapture(other, { captureId: "cap-1122334455aa", audio: fx("speech.ogg"), meta: captureMeta }),
      /certificate is not the one/,
    );
    // the Mac saw no request at all: the phone is still unused and nothing arrived
    const devices = (await link.status()).devices;
    assert.equal(devices.length, 1);
    assert.equal(devices[0].lastSeenAt, null);
    assert.equal(folders().length, 0);
  } finally {
    await link.stop();
  }
});

test("a recording that is not age-encrypted is refused, and one for another key says to pair again", async () => {
  const { link, folders } = await mac();
  try {
    const p = decodePairing((await link.pair()).text);
    const plain = await sendCapture(
      p,
      { captureId: "cap-aaaa1111bbbb", audio: fx("speech.ogg"), meta: captureMeta },
      { plain: true },
    );
    assert.equal(plain.status, 400);
    assert.equal(plain.body.status, "rejected");
    assert.match(plain.body.reason, /not age-encrypted/);

    // the sample is encrypted to the test key, not to this Mac's key
    const base = "/v1/captures/cap-cccc2222dddd";
    await call(p, { method: "PUT", path: `${base}/audio`, body: fx("speech.ogg.age") });
    const wrongKey = await call(p, { method: "PUT", path: `${base}/meta`, body: fx("meta.json.age") });
    assert.equal(wrongKey.status, 422);
    assert.equal(wrongKey.body.status, "rejected");
    assert.match(wrongKey.body.reason, /Pair the phone with this Mac again/);
    assert.equal(folders().length, 0);
    const ack = await call(p, { method: "GET", path: `${base}/ack` });
    assert.equal(ack.body.status, "rejected");
  } finally {
    await link.stop();
  }
});

test("audio the Mac cannot read is rejected with the reason, and the phone can ask again for the ack", async () => {
  const { link, folders } = await mac({ normalizeFails: "That audio could not be decoded." });
  try {
    const p = decodePairing((await link.pair()).text);
    const r = await sendCapture(p, {
      captureId: "cap-eeee3333ffff",
      audio: Buffer.from("not audio at all"),
      meta: captureMeta,
    });
    assert.equal(r.status, 422);
    assert.equal(r.body.status, "rejected");
    assert.equal(r.body.reason, "That audio could not be decoded.");
    assert.equal(folders().length, 0);
    const ack = await call(p, { method: "GET", path: "/v1/captures/cap-eeee3333ffff/ack" });
    assert.equal(ack.body.status, "rejected");
    assert.equal(ack.body.reason, "That audio could not be decoded.");
  } finally {
    await link.stop();
  }
});

test("a description for a different capture is rejected", async () => {
  const { link, folders } = await mac();
  try {
    const p = decodePairing((await link.pair()).text);
    const { Encrypter } = await import("age-encryption");
    const enc = async (data) => {
      const e = new Encrypter();
      e.addRecipient(p.recipient);
      return e.encrypt(data);
    };
    const base = "/v1/captures/cap-9999aaaabbbb";
    await call(p, { method: "PUT", path: `${base}/audio`, body: await enc(fx("speech.ogg")) });
    const r = await call(p, {
      method: "PUT",
      path: `${base}/meta`,
      body: await enc(JSON.stringify({ v: 1, captureId: "cap-someone-elses", startedAt: captureMeta.startedAt })),
    });
    assert.equal(r.status, 422);
    assert.match(r.body.reason, /different recording/);
    assert.equal(folders().length, 0);
  } finally {
    await link.stop();
  }
});

test("Unpair stops a phone's token at once and the listener closes with the last phone", async () => {
  const { link } = await mac();
  try {
    const p = decodePairing((await link.pair()).text);
    const hello = await call(p, { method: "GET", path: "/v1/hello", headers: { "x-device-name": "Pixel 8" } });
    assert.equal(hello.status, 200);
    assert.equal(hello.body.name, "Dana's MacBook");
    const status = await link.status();
    assert.equal(status.listening, true);
    assert.deepEqual(
      status.devices.map((d) => [d.name, d.paired]),
      [["Pixel 8", true]],
    );

    await link.unpair(p.device);
    assert.equal((await link.status()).listening, false);
    await assert.rejects(call(p, { method: "GET", path: "/v1/hello" }), /ECONNREFUSED/);
  } finally {
    await link.stop();
  }
});

test("a pairing code nobody scanned stops working after ten minutes; a used one stays", async () => {
  const dir = scratch();
  let now = Date.parse("2026-12-24T08:00:00Z");
  const store = new PhoneStore(dir, () => now);
  const idle = await store.addDevice("token-for-a-phone-never-scanned");
  const used = await store.addDevice("token-for-the-phone-that-scanned");
  await store.touch(used.id);

  assert.equal((await store.deviceForToken("token-for-a-phone-never-scanned"))?.id, idle.id);
  now += PENDING_TTL_MS + 1;
  assert.equal(await store.deviceForToken("token-for-a-phone-never-scanned"), null);
  assert.equal((await store.deviceForToken("token-for-the-phone-that-scanned"))?.id, used.id);
  assert.deepEqual(
    (await store.devices()).map((d) => d.id),
    [used.id],
  );
});

test("pairing keeps its keys across restarts so a paired phone still trusts this Mac", async () => {
  const { link, root } = await mac();
  let first;
  try {
    first = decodePairing((await link.pair()).text);
  } finally {
    await link.stop();
  }
  const secrets = path.join(root, "phone/secrets.json");
  assert.equal(fs.statSync(secrets).mode & 0o077, 0, "secrets are readable by this user only");
  const again = createPhoneLink({
    dir: path.join(root, "phone"),
    ingest: async () => ({ id: "x", duplicate: false }),
    mac: async () => ({ name: "Dana's MacBook", host: "danas-macbook.local", addrs: ["127.0.0.1"] }),
    exe: "x",
    downloadsDir: path.join(root, "Downloads"),
    onChange: () => {},
    portOverride: 0,
    bindHost: "127.0.0.1",
  });
  await again.start();
  try {
    const second = decodePairing((await again.pair()).text);
    assert.equal(second.fp, first.fp);
    assert.equal(second.recipient, first.recipient);
    assert.notEqual(second.token, first.token);
    assert.notEqual(second.device, first.device);
  } finally {
    await again.stop();
  }
});

test("only Wi-Fi and Ethernet addresses go in the code: not loopback, VPN or link-local", () => {
  const nic = (address, internal = false) => [
    { address, family: "IPv4", internal, netmask: "255.255.255.0", mac: "00:00:00:00:00:00", cidr: null },
  ];
  assert.deepEqual(
    localAddresses({
      lo0: nic("127.0.0.1", true),
      en0: nic("192.168.1.20"),
      en1: nic("169.254.8.2"),
      utun4: nic("100.64.0.9"),
      bridge100: nic("192.168.64.1"),
    }),
    ["192.168.1.20"],
  );
});
