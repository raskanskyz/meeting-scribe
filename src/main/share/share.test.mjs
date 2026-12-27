// Intent: share-library (spec.md section 8, task goal). A meeting is Local, Both
// or Shared; publishing writes a digest, the meeting folder and a change marker,
// each named by its writer; audio only when the store's switch is on, never
// screen video or voiceprints; Unshare removes the writer's objects; another
// Mac's mirror shows and drops the meeting by polling; a Local recording and
// Offline mode send nothing. Everything runs against a real S3-compatible
// server whose requests a proxy counts from outside the code under test.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { s3Store } from "../store/s3Store.ts";
import { startS3Server } from "../store/s3TestServer.mjs";
import { createSharing } from "./sharing.ts";
import { createMirror } from "./mirror.ts";
import { parseMarker, splitFolder, stemFor } from "./layout.ts";

let server;
before(async () => (server = await startS3Server()));
after(async () => server?.stop());

let n = 0;
const storeAt = (prefix) =>
  s3Store({
    endpoint: server.endpoint,
    region: server.region,
    bucket: server.bucket,
    prefix,
    pathStyle: true,
    accessKeyId: server.accessKeyId,
    secretAccessKey: server.secretAccessKey,
  });
const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), "share-"));

const EMBEDDING = [0.8123456, -0.1234567, 0.5550123, 0.0420042]; // a voiceprint: must never be uploaded
const SEGMENTS = [
  { start: 0, end: 12.4, text: "בוקר טוב לכולם, נתחיל בסטטוס של הגרסה החדשה.", speaker: "Dana Levi", cluster: "S0" },
  { start: 12.4, end: 31, text: "The migration finished on Tuesday; two services still read the old table.", speaker: "Omer Katz", cluster: "S1" },
  { start: 31, end: 44.2, text: "Then let's freeze deploys until Thursday and re-check.", speaker: "Dana Levi", cluster: "S0" },
];
const SUMMARY = {
  executiveSummary: "The team reviewed the migration and agreed to freeze deploys until Thursday.",
  actionItems: [{ owner: "Omer Katz", text: "Move the two remaining services to the new table" }],
  keyDecisions: ["Freeze deploys until Thursday"],
  openQuestions: ["Who owns the rollback runbook?"],
  model: "sonnet",
  generatedAt: "2026-12-24T09:30:00.000Z",
};

/** a finished recording folder: audio, screen video, voiceprints, transcript, summary */
function recording(root, id = "2026-12-24T08-00-12", over = {}) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  const meta = {
    id,
    title: "Weekly sync",
    createdAt: "2026-12-24T08:00:12.000Z",
    durationSec: 2820,
    tracks: ["mic", "system"],
    hasTranscript: true,
    speakers: ["Dana Levi", "Omer Katz"],
    attendees: 2,
    invitees: ["Dana Levi", "Omer Katz", "Noa Bar"],
    diarization: "ok",
    device: "Pixel 8",
    ...over,
  };
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(meta));
  fs.writeFileSync(path.join(dir, "transcript.json"), JSON.stringify(SEGMENTS));
  fs.writeFileSync(path.join(dir, "transcript.md"), "# Weekly sync\n");
  fs.writeFileSync(path.join(dir, "summary.json"), JSON.stringify(SUMMARY));
  fs.writeFileSync(
    path.join(dir, "speakers.json"),
    JSON.stringify([
      { cluster: "S0", name: "Dana Levi", matched: true, embedding: EMBEDDING },
      { cluster: "S1", name: "Omer Katz", matched: false, embedding: EMBEDDING.map((v) => -v) },
    ]),
  );
  fs.writeFileSync(path.join(dir, "mic.webm"), Buffer.from("MICAUDIO-opus-bytes"));
  fs.writeFileSync(path.join(dir, "system.webm"), Buffer.from("SYSAUDIO-opus-bytes"));
  fs.writeFileSync(path.join(dir, "screen.webm"), Buffer.from("SCREENVIDEO-bytes"));
  return dir;
}

/** one Mac: its own settings, recordings folder, mirror folder and Trash */
function mac(prefix, { name, shareAudio = false, offline = false } = {}) {
  const home = scratch();
  const trashed = [];
  let settings = {
    offlineMode: offline,
    stores: [{ id: "s-lib", name: "Team", kind: "s3", endpoint: server.endpoint, region: server.region, bucket: server.bucket, prefix, pathStyle: true, shareAudio }],
    libraryStore: "s-lib",
    memberId: "",
    memberName: name,
    ownerName: name,
    defaultSharing: "local",
    recordingsDir: path.join(home, "recordings"),
  };
  fs.mkdirSync(settings.recordingsDir);
  const store = storeAt(prefix);
  // Offline mode is read on each call, as the registry's guard does
  const guarded = new Proxy(store, {
    get: (t, k) => (typeof t[k] === "function" ? (...a) => (settings.offlineMode ? Promise.reject(new Error("offline")) : t[k](...a)) : t[k]),
  });
  let changes = 0;
  const sharing = createSharing({
    loadSettings: () => settings,
    saveSettings: async (patch) => void (settings = { ...settings, ...patch }),
    libraryStore: async () => (settings.stores.find((c) => c.id === settings.libraryStore) ? guarded : null),
    mirrorsDir: path.join(home, "library"),
    trash: async (dir) => {
      trashed.push(dir);
      fs.rmSync(dir, { recursive: true });
    },
    appVersion: "test",
    changed: () => changes++,
    republishDelayMs: 40,
  });
  return {
    sharing,
    store,
    trashed,
    get settings() {
      return settings;
    },
    set: (patch) => (settings = { ...settings, ...patch }),
    changes: () => changes,
    recordings: settings.recordingsDir,
  };
}

const keys = async (store, prefix = "") => {
  const out = [];
  for await (const e of store.list(prefix)) out.push(e.key);
  return out;
};
const text = async (store, key) => new TextDecoder().decode(await store.get(key));
const prefix = () => `share-${++n}`;
const writes = () => server.requests.filter((r) => /^(PUT|DELETE) /.test(r));

test("publishing writes a digest, the meeting folder and a marker, all named by writer, and never voiceprints or screen video", async () => {
  const p = prefix();
  const a = mac(p, { name: "Dana Levi" });
  const dir = recording(a.recordings);
  const { state } = await a.sharing.set("2026-12-24T08-00-12", "both");
  assert.equal(state.mode, "both");

  const w = a.settings.memberId;
  assert.match(w, /^m-[0-9a-f]{6}$/);
  const stem = stemFor({ id: "2026-12-24T08-00-12", title: "Weekly sync", createdAt: "2026-12-24T08:00:12.000Z" });
  assert.match(stem, /^2026-12-24_0800_weekly-sync_[0-9a-f]{8}$/);
  const all = await keys(a.store);
  const folder = `library/meetings/2026/12/${stem}.${w}/`;
  assert.deepEqual(
    all.filter((k) => !k.includes("/changes/")),
    [
      `library/README.md`,
      `library/digests/2026/12/${stem}.${w}.md`,
      `${folder}meta.json`,
      `${folder}speakers.json`,
      `${folder}summary.json`,
      `${folder}transcript.json`,
      `${folder}transcript.md`,
      `library/members/${w}.json`,
    ].sort(),
  );
  const markers = all.filter((k) => k.includes("/changes/"));
  assert.equal(markers.length, 1);
  assert.match(markers[0], new RegExp(`^library/changes/\\d{4}-\\d{2}-\\d{2}/\\d{8}T\\d{9}Z\\.${w}\\.2026-12-24T08-00-12\\.json$`));
  assert.deepEqual(JSON.parse(await text(a.store, markers[0])), { op: "publish", stem, writer: w, rev: 1, at: JSON.parse(await text(a.store, markers[0])).at });

  // no voiceprint value and no screen or audio bytes in any uploaded object
  for (const k of all) {
    const body = await text(a.store, k);
    for (const v of EMBEDDING) assert.ok(!body.includes(String(v)), `${k} carries a voiceprint value`);
    assert.ok(!body.includes("embedding"), `${k} has an embedding field`);
    assert.ok(!body.includes("SCREENVIDEO") && !body.includes("AUDIO-opus"), `${k} carries media`);
  }
  // invitees and the phone's device name stay on the Mac
  const meta = JSON.parse(await text(a.store, `${folder}meta.json`));
  assert.equal(meta.invitees, undefined);
  assert.equal(meta.device, undefined);
  assert.equal(meta.recordedBy, "Dana Levi");
  assert.deepEqual(JSON.parse(await text(a.store, `${folder}speakers.json`)), [
    { cluster: "S0", name: "Dana Levi", matched: true, talkSec: 25.6 },
    { cluster: "S1", name: "Omer Katz", matched: false, talkSec: 18.6 },
  ]);

  const digest = await text(a.store, `library/digests/2026/12/${stem}.${w}.md`);
  assert.match(digest, /^---\nformat: 1\nmeeting: "cap:2026-12-24T08-00-12"\ntitle: "Weekly sync"\ndate: 2026-12-24\nstart: 2026-12-24T08:00:12Z\nduration_min: 47\n/);
  assert.match(digest, /people: \["Dana Levi", "Omer Katz"\]\nrecorded_by: "Dana Levi"\nwriter: m-[0-9a-f]{6}\nsource: mac\nfolder: \.\.\/\.\.\/\.\.\/meetings\/2026\/12\//);
  assert.match(digest, /rev: 1\n---\n# Weekly sync, 2026-12-24\n\n## Summary\nThe team reviewed the migration/);
  assert.match(digest, /## Decisions\n- Freeze deploys until Thursday/);
  assert.match(digest, /## Action items\n- Omer Katz: Move the two remaining services/);
  assert.match(await text(a.store, "library/README.md"), /List `digests\/` first/);

  // Both keeps the local folder; the meeting now records where it went
  const local = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  assert.equal(local.sharing, "both");
  assert.equal(local.publishedRev, 1);
  assert.equal(local.sharedTo, "s-lib");
  assert.deepEqual(a.trashed, []);
});

test("audio is published only while the store's Also share audio switch is on, and is dropped when it goes off", async () => {
  const p = prefix();
  const a = mac(p, { name: "Dana Levi", shareAudio: true });
  recording(a.recordings);
  await a.sharing.set("2026-12-24T08-00-12", "both");
  const withAudio = (await keys(a.store)).filter((k) => /\.webm$/.test(k));
  assert.deepEqual(withAudio.map((k) => path.basename(k)), ["mic.webm", "system.webm"]);
  assert.equal(await text(a.store, withAudio[0]), "MICAUDIO-opus-bytes");

  a.set({ stores: a.settings.stores.map((c) => ({ ...c, shareAudio: false })) });
  a.sharing.edited("2026-12-24T08-00-12");
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual((await keys(a.store)).filter((k) => /\.webm$/.test(k)), []);
  const digest = (await keys(a.store)).find((k) => k.includes("/digests/"));
  assert.match(await text(a.store, digest), /rev: 2\n/);
});

test("an edit by the recorder publishes again with a higher revision under the same names", async () => {
  const p = prefix();
  const a = mac(p, { name: "Dana Levi" });
  const dir = recording(a.recordings);
  await a.sharing.set("2026-12-24T08-00-12", "both");
  const before = (await keys(a.store)).filter((k) => !k.includes("/changes/"));
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ ...meta, title: "Weekly sync (renamed)" }));
  a.sharing.edited("2026-12-24T08-00-12");
  await new Promise((r) => setTimeout(r, 400));
  const after = (await keys(a.store)).filter((k) => !k.includes("/changes/"));
  assert.deepEqual(after, before, "a rename must not create new objects");
  const digest = await text(a.store, after.find((k) => k.includes("/digests/")));
  assert.match(digest, /title: "Weekly sync \(renamed\)"/);
  assert.match(digest, /rev: 2\n/);
  assert.equal((await keys(a.store)).filter((k) => k.includes("/changes/")).length, 2);
});

test("a second Mac's mirror shows the meeting with its recorder's name, and Unshare removes it again", async () => {
  const p = prefix();
  const a = mac(p, { name: "Dana Levi" });
  const b = mac(p, { name: "Omer Katz" });
  b.set({ memberId: "m-bbbbbb" });
  recording(a.recordings);
  assert.deepEqual(await b.sharing.listShared([]), []);
  await b.sharing.poll(); // first poll: a full listing of an empty library
  assert.deepEqual(await b.sharing.listShared([]), []);

  await a.sharing.set("2026-12-24T08-00-12", "both");
  assert.equal(await b.sharing.poll(), true);
  const [row] = await b.sharing.listShared([]);
  assert.equal(row.title, "Weekly sync");
  assert.equal(row.sharedFrom.name, "Dana Levi");
  assert.equal(row.sharedFrom.own, false);
  assert.match(row.id, /^shared:2026-12-24_0800_weekly-sync_[0-9a-f]{8}\.m-[0-9a-f]{6}$/);
  assert.ok(b.sharing.dirFor(row.id) && fs.existsSync(path.join(b.sharing.dirFor(row.id), "transcript.json")));
  assert.equal(b.sharing.canEditText(row.id), false);
  const st = await b.sharing.state(row.id);
  assert.equal(st.own, false);
  assert.equal(st.canShare, false);
  assert.match(st.reason, /Shared by Dana Levi/);
  await assert.rejects(b.sharing.set(row.id, "local"), /Only the person who recorded/);

  await a.sharing.set("2026-12-24T08-00-12", "local");
  assert.deepEqual(
    (await keys(a.store)).filter((k) => !k.includes("/changes/") && !k.includes("/members/") && !k.endsWith("README.md")),
    [],
  );
  const markers = (await keys(a.store)).filter((k) => k.includes("/changes/"));
  assert.deepEqual(
    await Promise.all(markers.map(async (k) => JSON.parse(await text(a.store, k)).op)),
    ["publish", "retract"],
  );
  assert.equal(await b.sharing.poll(), true);
  assert.deepEqual(await b.sharing.listShared([]), []);
  assert.equal(fs.existsSync(path.join(b.settings.recordingsDir, "..", "library", "s-lib", "library", "meetings", "2026", "12")) && fs.readdirSync(path.join(b.settings.recordingsDir, "..", "library", "s-lib", "library", "meetings", "2026", "12")).length, 0);
  const local = JSON.parse(fs.readFileSync(path.join(a.recordings, "2026-12-24T08-00-12", "meta.json"), "utf8"));
  assert.equal(local.sharing, "local");
  assert.equal(local.publishedAt, undefined);
  assert.equal(local.sharedStem, undefined);
});

test("a Mac that has not polled for days finds meetings and retractions by a full listing", async () => {
  const p = prefix();
  const a = mac(p, { name: "Dana Levi" });
  recording(a.recordings);
  await a.sharing.set("2026-12-24T08-00-12", "both");
  // a reader whose clock is three days later sees no marker in today's or yesterday's folder
  const store = storeAt(p);
  const late = createMirror({ root: scratch(), getStore: async () => store, now: () => new Date(Date.now() + 3 * 86400_000) });
  assert.equal(await late.sync(), true, "an empty mirror lists the whole library");
  assert.equal((await late.list("m-bbbbbb", "s-lib")).length, 1);
  assert.equal(await late.sync(), false, "nothing changed since");
  await a.sharing.set("2026-12-24T08-00-12", "local");
  assert.equal(await late.sync({ full: true }), true, "a full listing drops what the library no longer has");
  assert.deepEqual(await late.list("m-bbbbbb", "s-lib"), []);
});

test("Shared without a local copy trashes the local folder only after the publish was read back, and the meeting stays listed", async () => {
  const p = prefix();
  const a = mac(p, { name: "Dana Levi" });
  const dir = recording(a.recordings);
  const res = await a.sharing.set("2026-12-24T08-00-12", "shared");
  assert.deepEqual(a.trashed, [dir]);
  assert.match(res.id, /^shared:/);
  assert.equal(res.state.libraryOnly, true);
  assert.equal(res.state.own, true);
  const rows = await a.sharing.listShared([]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sharedFrom.own, true);
  assert.equal(a.sharing.canEditText(res.id), true);

  // Both -> local copy again, then Unshare never deletes the only copy
  const back = await a.sharing.set(res.id, "local");
  assert.match(back.id, /^2026-12-24T08-00-12/);
  assert.equal(back.state.mode, "local");
  assert.ok(fs.existsSync(path.join(a.recordings, back.id, "transcript.json")));
  assert.equal(JSON.parse(fs.readFileSync(path.join(a.recordings, back.id, "meta.json"), "utf8")).sharing, "local");
  assert.deepEqual(await a.sharing.listShared([]), []);
});

test("a failed publish leaves the local folder and the meeting Local", async () => {
  const p = prefix();
  const a = mac(p, { name: "Dana Levi" });
  const dir = recording(a.recordings);
  const bad = createSharing({
    loadSettings: () => a.settings,
    saveSettings: async (patch) => a.set(patch),
    libraryStore: async () => ({ ...a.store, put: async () => { throw new Error("The store did not answer."); }, head: a.store.head, get: a.store.get, list: a.store.list, delete: a.store.delete }),
    mirrorsDir: scratch(),
    trash: async (d) => a.trashed.push(d),
    appVersion: "test",
    changed() {},
  });
  await assert.rejects(bad.set("2026-12-24T08-00-12", "shared"), /did not answer/);
  assert.deepEqual(a.trashed, []);
  assert.ok(fs.existsSync(dir));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8")).sharing, undefined);
});

test("Save a local copy makes a normal local recording from someone's shared meeting, under a capture of its own", async () => {
  const p = prefix();
  const a = mac(p, { name: "Dana Levi" });
  const b = mac(p, { name: "Omer Katz" });
  recording(a.recordings);
  await a.sharing.set("2026-12-24T08-00-12", "both");
  await b.sharing.poll();
  const [row] = await b.sharing.listShared([]);
  const copy = await b.sharing.saveCopy(row.id);
  assert.equal(copy.id, "2026-12-24T08-00-12");
  assert.equal(copy.sharing, "local");
  assert.equal(copy.copiedFrom.name, "Dana Levi");
  assert.notEqual(copy.captureId, row.captureId);
  const dir = path.join(b.recordings, copy.id);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "transcript.json"), "utf8")), SEGMENTS);
  assert.ok(fs.existsSync(path.join(dir, "summary.json")));
  // a second copy does not overwrite the first
  assert.equal((await b.sharing.saveCopy(row.id)).id, "2026-12-24T08-00-12-copy2");
  // listing hides nothing of Dana's, and Omer's own copy is a separate local meeting
  assert.equal((await b.sharing.listShared([copy])).length, 1);
});

test("a Local recording sends no request, and neither does Offline mode, even with a default of Shared", async () => {
  const p = prefix();
  const a = mac(p, { name: "Dana Levi", offline: true });
  a.set({ defaultSharing: "shared" });
  assert.equal(a.sharing.initialSharing(), "local", "Offline mode makes new recordings Local");
  recording(a.recordings, "2026-12-24T08-00-12", { shareIntent: "shared" });
  const seen = server.requests.length;
  await a.sharing.autoPublish("2026-12-24T08-00-12");
  assert.equal(await a.sharing.poll(), false);
  const meta = JSON.parse(fs.readFileSync(path.join(a.recordings, "2026-12-24T08-00-12", "meta.json"), "utf8"));
  assert.equal(meta.sharing ?? "local", "local", "stays Local until changed by hand");
  assert.equal(meta.shareIntent, undefined);
  const st = await a.sharing.state("2026-12-24T08-00-12");
  assert.equal(st.canShare, false);
  assert.match(st.reason, /Offline mode is on/);
  await assert.rejects(a.sharing.set("2026-12-24T08-00-12", "both"), /Offline mode is on/);
  assert.equal(server.requests.length, seen, "no request reached the server");

  // online, a Local recording still sends nothing: not on edit, not on a poll
  a.set({ offlineMode: false });
  recording(a.recordings, "2026-12-24T09-00-00", { title: "Local only" });
  const before = writes().length;
  a.sharing.edited("2026-12-24T09-00-00");
  await a.sharing.autoPublish("2026-12-24T09-00-00");
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(writes().length, before, "a Local recording makes no write");
});

test("with no library store the control says why and a new recording is Local", async () => {
  const a = mac(prefix(), { name: "Dana Levi" });
  a.set({ stores: [], libraryStore: "", defaultSharing: "both" });
  recording(a.recordings);
  assert.equal(a.sharing.initialSharing(), "local");
  const st = await a.sharing.state("2026-12-24T08-00-12");
  assert.equal(st.canShare, false);
  assert.match(st.reason, /Connect a library store/);
});

test("a default of Both publishes a finished recording once, and a failed auto-publish leaves it Local with the reason", async () => {
  const p = prefix();
  const a = mac(p, { name: "Dana Levi" });
  a.set({ defaultSharing: "both" });
  assert.equal(a.sharing.initialSharing(), "both");
  recording(a.recordings, "2026-12-24T08-00-12", { shareIntent: "both" });
  await a.sharing.autoPublish("2026-12-24T08-00-12");
  assert.equal(JSON.parse(fs.readFileSync(path.join(a.recordings, "2026-12-24T08-00-12", "meta.json"), "utf8")).publishedRev, 1);

  // a recording without a transcript cannot be published: it stays Local and says so
  const dir = recording(a.recordings, "2026-12-24T10-00-00", { shareIntent: "both" });
  fs.rmSync(path.join(dir, "transcript.json"));
  await a.sharing.autoPublish("2026-12-24T10-00-00");
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  assert.equal(meta.sharing, undefined);
  assert.equal(meta.shareIntent, undefined);
  assert.match(meta.shareError, /no transcript yet/);
});

// Review finding pending-share-state: the control must not claim more than the library holds.
test("until a finished recording is published it reads Local, and an edit in that window publishes nothing", async () => {
  const p = prefix();
  const a = mac(p, { name: "Dana Levi" });
  a.set({ memberId: "m-aaaaaa" });
  const id = "2026-12-24T08-00-12";
  const dir = recording(a.recordings, id, { shareIntent: "shared" });
  assert.equal((await a.sharing.state(id)).mode, "local");
  a.sharing.edited(id);
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(await keys(a.store), [], "nothing published by an early edit");
  assert.deepEqual(a.trashed, []);
  assert.ok(fs.existsSync(dir));

  await a.sharing.autoPublish(id);
  assert.deepEqual(a.trashed, [dir], "Shared moves the folder once the library has the meeting");
  assert.equal((await keys(a.store)).filter((k) => k.includes("/digests/")).length, 1);
});

// Review finding publish-overwrites-edits.
test("a rename made while the upload runs stays on disk and is what the next publish sends", async () => {
  const p = prefix();
  const a = mac(p, { name: "Dana Levi" });
  const id = "2026-12-24T08-00-12";
  const dir = recording(a.recordings, id);
  const renaming = createSharing({
    loadSettings: () => a.settings,
    saveSettings: async (patch) => a.set(patch),
    libraryStore: async () => ({
      ...a.store,
      put: async (k, b, o) => {
        if (k.includes("/digests/")) {
          const m = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
          fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ ...m, title: "Renamed during the upload" }));
        }
        return a.store.put(k, b, o);
      },
    }),
    mirrorsDir: scratch(),
    trash: async () => {},
    appVersion: "test",
    changed() {},
  });
  await renaming.set(id, "both");
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  assert.equal(meta.title, "Renamed during the upload");
  assert.equal(meta.sharing, "both");
  assert.equal(meta.publishedRev, 1);
});

// Review findings missing-republish-paths and silent-stale-republish.
test("a new summary of a published meeting publishes again, and an edit made in Offline mode is sent after it ends", async () => {
  const p = prefix();
  const a = mac(p, { name: "Dana Levi" });
  const id = "2026-12-24T08-00-12";
  const dir = recording(a.recordings, id);
  await a.sharing.set(id, "both");
  const digestKey = async () => (await keys(a.store)).find((k) => k.includes("/digests/"));

  const summary = JSON.parse(fs.readFileSync(path.join(dir, "summary.json"), "utf8"));
  fs.writeFileSync(path.join(dir, "summary.json"), JSON.stringify({ ...summary, executiveSummary: "Deploys are frozen until Friday." }));
  await a.sharing.autoPublish(id); // what the end of a re-transcription or polish calls
  await new Promise((r) => setTimeout(r, 400));
  assert.match(await text(a.store, await digestKey()), /Deploys are frozen until Friday\./);
  assert.match(await text(a.store, await digestKey()), /rev: 2\n/);

  a.set({ offlineMode: true });
  fs.writeFileSync(path.join(dir, "summary.json"), JSON.stringify({ ...summary, executiveSummary: "Written while offline." }));
  a.sharing.edited(id);
  await new Promise((r) => setTimeout(r, 300));
  const held = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  assert.equal(held.sharePending, true);
  assert.match(held.shareError, /not in the library yet: Offline mode is on/);
  assert.match((await a.sharing.state(id)).error, /not in the library yet/);

  a.set({ offlineMode: false });
  await a.sharing.poll();
  await new Promise((r) => setTimeout(r, 400));
  assert.match(await text(a.store, await digestKey()), /Written while offline\./);
  const sent = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  assert.equal(sent.sharePending, undefined);
  assert.equal(sent.shareError, undefined);
});

// Review finding unshare-failure-duplicates.
test("when Unshare of a library-only meeting cannot reach the store, one local copy stays listed as Both and a retry reuses it", async () => {
  const p = prefix();
  const a = mac(p, { name: "Dana Levi" });
  const id = "2026-12-24T08-00-12";
  recording(a.recordings, id);
  const { id: libId } = await a.sharing.set(id, "shared");
  const failing = createSharing({
    loadSettings: () => a.settings,
    saveSettings: async (patch) => a.set(patch),
    libraryStore: async () => ({ ...a.store, delete: async () => { throw new Error("The store did not answer."); } }),
    mirrorsDir: path.join(path.dirname(a.recordings), "library"),
    trash: async () => {},
    appVersion: "test",
    changed() {},
  });
  await assert.rejects(failing.set(libId, "local"), /did not answer/);
  await assert.rejects(failing.set(libId, "local"), /did not answer/);
  const folders = fs.readdirSync(a.recordings).filter((f) => !f.startsWith("."));
  assert.equal(folders.length, 1, "each failed attempt must not add another copy");
  const copy = JSON.parse(fs.readFileSync(path.join(a.recordings, folders[0], "meta.json"), "utf8"));
  assert.equal(copy.sharing, "both");
  assert.ok(copy.sharedStem);
  assert.deepEqual(await a.sharing.listShared([copy]), [], "the library row is not listed beside its own copy");

  const done = await a.sharing.set(folders[0], "local");
  assert.equal(done.state.mode, "local");
  assert.equal(fs.readdirSync(a.recordings).filter((f) => !f.startsWith(".")).length, 1);
  assert.equal((await keys(a.store)).filter((k) => k.includes("/digests/")).length, 0);
});

// Review findings mirror-path-traversal and mirror-list-one-bad-row.
test("a change marker that names a path outside the library is refused, and one damaged shared meeting does not hide the rest", async () => {
  assert.deepEqual(splitFolder("2026-12-24_0800_weekly-sync_0a1b2c3d.m-0a1b2c"), { stem: "2026-12-24_0800_weekly-sync_0a1b2c3d", writer: "m-0a1b2c" });
  assert.equal(splitFolder("2026-12-24_0800_/../../../../x_0a1b2c3d.m-0a1b2c"), null);
  const evil = new TextEncoder().encode(JSON.stringify({ op: "retract", stem: "2026-12-24_0800_../../../x_0a1b2c3d", writer: "m-0a1b2c", rev: 1, at: "2026-12-24T09:00:00Z" }));
  assert.equal(parseMarker(evil), null);

  const p = prefix();
  const a = mac(p, { name: "Dana Levi" });
  const b = mac(p, { name: "Omer Katz" });
  b.set({ memberId: "m-bbbbbb" });
  recording(a.recordings, "2026-12-24T08-00-12");
  recording(a.recordings, "2026-12-24T11-00-00", { title: "Planning" });
  await a.sharing.set("2026-12-24T08-00-12", "both");
  await a.sharing.set("2026-12-24T11-00-00", "both");
  await b.sharing.poll();
  assert.equal((await b.sharing.listShared([])).length, 2);
  const mirrored = path.join(path.dirname(b.recordings), "library");
  const metas = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name === "meta.json" && metas.push(path.join(d, e.name))));
  walk(mirrored);
  fs.writeFileSync(metas[0], JSON.stringify({ title: "no date" }));
  assert.equal((await b.sharing.listShared([])).length, 1);
});

// Review finding library-pending-never-cleared.
test("a held edit on the recorder's own library-only meeting shows why and is sent once, not on every poll", async () => {
  const p = prefix();
  const a = mac(p, { name: "Dana Levi" });
  const id = "2026-12-24T08-00-12";
  recording(a.recordings, id);
  const { id: libId } = await a.sharing.set(id, "shared");
  a.set({ offlineMode: true });
  a.sharing.edited(libId);
  await new Promise((r) => setTimeout(r, 300));
  assert.match((await a.sharing.state(libId)).error, /not in the library yet: Offline mode is on/);

  a.set({ offlineMode: false });
  const markers = async () => (await keys(a.store)).filter((k) => k.includes("/changes/")).length;
  const before = await markers();
  await a.sharing.poll();
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(await markers(), before + 1);
  assert.equal((await a.sharing.state(libId)).error, undefined);
  await a.sharing.poll();
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(await markers(), before + 1, "the next poll has nothing left to send");
});

// Review finding share-intent-overrides-choice; the captain asked for a way to skip the store per recording.
test("a new recording waiting for its automatic share shows it, and any choice made by hand replaces it", async () => {
  const p = prefix();
  const a = mac(p, { name: "Dana Levi" });
  const skipped = "2026-12-24T08-00-12";
  const dir = recording(a.recordings, skipped, { shareIntent: "shared" });
  const waiting = await a.sharing.state(skipped);
  assert.equal(waiting.mode, "local");
  assert.equal(waiting.intent, "shared");

  const res = await a.sharing.set(skipped, "local");
  assert.equal(res.state.intent, undefined);
  await a.sharing.autoPublish(skipped);
  assert.deepEqual(await keys(a.store), [], "Local pressed: nothing is sent");
  assert.ok(fs.existsSync(dir));

  const chosen = "2026-12-24T10-00-00";
  const dir2 = recording(a.recordings, chosen, { shareIntent: "shared" });
  await a.sharing.set(chosen, "both");
  await a.sharing.autoPublish(chosen);
  assert.deepEqual(a.trashed, [], "Both chosen by hand is not turned into Shared");
  assert.ok(fs.existsSync(dir2));
});

// Review finding republish-to-other-store.
test("an edit to a meeting published to a store that is no longer the library is not sent to the new one", async () => {
  const p = prefix();
  const a = mac(p, { name: "Dana Levi" });
  const id = "2026-12-24T08-00-12";
  recording(a.recordings, id);
  await a.sharing.set(id, "both");
  const other = prefix();
  a.set({ stores: [...a.settings.stores, { id: "s-other", name: "Other", kind: "s3", endpoint: server.endpoint, region: server.region, bucket: server.bucket, prefix: other, pathStyle: true }], libraryStore: "s-other" });
  // only this test's two prefixes: other tests' timers share the server's request log
  const mine = () => writes().filter((r) => r.includes(`/${p}/`) || r.includes(`/${other}/`)).length;
  const before = mine();
  a.sharing.edited(id);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(mine(), before);
});

// Review finding intent-skip-blocked-until-transcribed.
test("a recording still being transcribed can have its waiting automatic share skipped", async () => {
  const p = prefix();
  const a = mac(p, { name: "Dana Levi" });
  const id = "2026-12-24T08-00-12";
  const dir = recording(a.recordings, id, { shareIntent: "both", hasTranscript: false });
  fs.rmSync(path.join(dir, "transcript.json"));
  const st = await a.sharing.state(id);
  assert.equal(st.canShare, true);
  assert.equal(st.intent, "both");

  assert.equal((await a.sharing.set(id, "local")).state.intent, undefined);
  fs.writeFileSync(path.join(dir, "transcript.json"), JSON.stringify(SEGMENTS));
  await a.sharing.autoPublish(id); // the transcript lands
  assert.deepEqual(await keys(a.store), []);
  // Both pressed before the transcript exists is remembered and sent once it does
  fs.rmSync(path.join(dir, "transcript.json"));
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8")), shareIntent: "both", hasTranscript: false }));
  const early = await a.sharing.set(id, "both");
  assert.equal(early.state.intent, "both");
  assert.equal(early.state.mode, "local");
  fs.writeFileSync(path.join(dir, "transcript.json"), JSON.stringify(SEGMENTS));
  await a.sharing.autoPublish(id);
  assert.equal((await a.sharing.state(id)).mode, "both");
  assert.equal((await keys(a.store)).filter((k) => k.includes("/digests/")).length, 1);
  const plain = recording(a.recordings, "2026-12-24T09-00-00", { hasTranscript: false });
  fs.rmSync(path.join(plain, "transcript.json"));
  assert.match((await a.sharing.state("2026-12-24T09-00-00")).reason, /transcribed/);
});
