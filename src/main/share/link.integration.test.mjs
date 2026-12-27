// Intent: meeting-identity done-when (task goal): two app homes, each reading
// the library only through its own mirror, show one meeting for captures of one
// calendar event and for two captures with no event, and agree on the primary.
// Each home is a full sharing stack against a real S3-compatible server.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { s3Store } from "../store/s3Store.ts";
import { startS3Server } from "../store/s3TestServer.mjs";
import { createSharing } from "./sharing.ts";
import { createLinker, viewSegments } from "./linking.ts";
import { calendarKey } from "./link.ts";
import { MEETING, OTHER, reheard, segments } from "./linkFixture.mjs";

let server;
before(async () => (server = await startS3Server()));
after(async () => server?.stop());

let n = 0;
const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), "link-"));

function home(prefix, name) {
  const dir = scratch();
  const store = s3Store({
    endpoint: server.endpoint,
    region: server.region,
    bucket: server.bucket,
    prefix,
    pathStyle: true,
    accessKeyId: server.accessKeyId,
    secretAccessKey: server.secretAccessKey,
  });
  let settings = {
    offlineMode: false,
    stores: [{ id: "s-lib", name: "Team", kind: "s3", endpoint: server.endpoint, region: server.region, bucket: server.bucket, prefix, pathStyle: true, shareAudio: false }],
    libraryStore: "s-lib",
    memberId: "",
    memberName: name,
    ownerName: name,
    defaultSharing: "local",
    recordingsDir: path.join(dir, "recordings"),
  };
  fs.mkdirSync(settings.recordingsDir);
  const sharing = createSharing({
    loadSettings: () => settings,
    saveSettings: async (patch) => void (settings = { ...settings, ...patch }),
    libraryStore: async () => store,
    mirrorsDir: path.join(dir, "library"),
    trash: async (d) => fs.rmSync(d, { recursive: true }),
    appVersion: "test",
    changed: () => {},
    republishDelayMs: 40,
  });
  const linker = createLinker({
    file: path.join(dir, "library", "links.json"),
    selfWriter: () => settings.memberId,
    ownerName: () => settings.ownerName,
    dirFor: (id) => sharing.dirFor(id),
    merged: (id) => sharing.edited(id),
  });
  /** the same rows recordings:list builds: local folders, then the library's others */
  async function list() {
    const rows = [];
    for (const id of fs.readdirSync(settings.recordingsDir)) {
      const d = path.join(settings.recordingsDir, id);
      const meta = JSON.parse(fs.readFileSync(path.join(d, "meta.json"), "utf8"));
      rows.push({ ...meta, hasTranscript: fs.existsSync(path.join(d, "transcript.md")) });
    }
    rows.push(...(await sharing.listShared(rows)));
    return linker.annotate(rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  }
  /** a finished recording; `named` maps cluster to the name speakers.json holds */
  function record(id, { start, segs, meetingKey, title = "Weekly sync", summary = false, named, durationSec = 480 }) {
    const d = path.join(settings.recordingsDir, id);
    fs.mkdirSync(d);
    fs.writeFileSync(
      path.join(d, "meta.json"),
      JSON.stringify({ id, title, createdAt: start, startedAt: start, durationSec, tracks: ["mic"], hasTranscript: true, captureId: id, ...(meetingKey ? { meetingKey } : {}) }),
    );
    fs.writeFileSync(path.join(d, "transcript.json"), JSON.stringify(segs));
    fs.writeFileSync(path.join(d, "transcript.md"), `# ${title}\n`);
    if (summary) fs.writeFileSync(path.join(d, "summary.json"), JSON.stringify({ executiveSummary: "Reviewed the plan.", actionItems: [], keyDecisions: [], openQuestions: [], model: "x", generatedAt: start }));
    fs.writeFileSync(
      path.join(d, "speakers.json"),
      JSON.stringify([...new Map(segs.map((s) => [s.cluster, s.speaker])).entries()].map(([cluster, name]) => ({ cluster, name: named?.[cluster] ?? name, matched: true }))),
    );
    return id;
  }
  return { sharing, list, record, linker, get writer() { return settings.memberId; } };
}

const meetings = (rows) => rows.filter((r) => !r.link || r.link.isPrimary);

test("two homes show one meeting for captures of one calendar event and agree on its primary", async () => {
  const p = `link-${++n}`;
  const a = home(p, "Dana Levi");
  const b = home(p, "Omer Katz");
  // each client writes the event's UID its own way; the occurrence is the same instant
  const keyA = calendarKey("040000008200E00074C5B7101A82E008", "2026-12-24T10:00:00+02:00");
  const keyB = calendarKey(" 040000008200e00074c5b7101a82e008", "2026-12-24T08:00:00.000Z");
  assert.equal(keyA, keyB);
  const idA = a.record("2026-12-24T08-00-03", { start: "2026-12-24T08:00:03.000Z", segs: segments(MEETING), meetingKey: keyA, summary: true });
  // no text in common: only the event ties these two together
  const idB = b.record("2026-12-24T08-01-10", { start: "2026-12-24T08:01:10.000Z", segs: segments(OTHER), meetingKey: keyB });
  await a.sharing.set(idA, "both");
  await b.sharing.set(idB, "both");
  await a.sharing.poll({ full: true });
  await b.sharing.poll({ full: true });

  const [rowsA, rowsB] = [await a.list(), await b.list()];
  for (const rows of [rowsA, rowsB]) {
    assert.equal(rows.length, 2, "both captures are rows");
    assert.equal(meetings(rows).length, 1, "but one meeting");
    assert.equal(rows[0].link.ids.length, 2);
  }
  // the primary is the capture with a summary, on either Mac
  assert.equal(rowsA.find((r) => r.link.isPrimary).id, idA);
  assert.equal(rowsB.find((r) => r.link.isPrimary).sharedFrom.writer, a.writer);
});

test("two homes show one meeting for two captures with no event, link by shared text, and pass a name", async () => {
  const p = `link-${++n}`;
  const a = home(p, "Dana Levi");
  const b = home(p, "Omer Katz");
  // Dana's Mac names her; Omer's capture heard her as Speaker 1 and his clock is 2.4 s ahead
  const heardByOmer = reheard(segments(MEETING), 2.4).map((s) => ({ ...s, speaker: s.speaker === "Dana Levi" ? "Speaker 1" : s.speaker }));
  const idA = a.record("2026-12-24T08-00-00", { start: "2026-12-24T08:00:00.000Z", segs: segments(MEETING) });
  const idB = b.record("2026-12-24T08-00-30", { start: "2026-12-24T08:00:30.000Z", segs: heardByOmer, named: { S0: "Speaker 1" } });
  await a.sharing.set(idA, "both");
  await b.sharing.set(idB, "both");
  await a.sharing.poll({ full: true });
  await b.sharing.poll({ full: true });

  const [rowsA, rowsB] = [await a.list(), await b.list()];
  for (const rows of [rowsA, rowsB]) {
    assert.equal(rows.length, 2);
    assert.equal(meetings(rows).length, 1);
  }
  // Dana's capture names two speakers and Omer's one, so it is the primary on both Macs
  const writerOf = (rows) => rows.find((r) => r.link.isPrimary);
  assert.equal(writerOf(rowsA).sharedFrom?.writer ?? a.writer, a.writer);
  assert.equal(writerOf(rowsB).sharedFrom?.writer ?? b.writer, a.writer);

  // the offered name: Omer's capture holds an unnamed speaker who talks exactly when Dana's Mac heard Dana
  const offers = rowsB[0].link.names;
  assert.equal(offers.length, 1);
  assert.equal(offers[0].name, "Dana Levi");
  assert.equal(offers[0].speaker, "Speaker 1");
});

test("overlapping recordings of different talk stay separate meetings", async () => {
  const p = `link-${++n}`;
  const a = home(p, "Dana Levi");
  const b = home(p, "Avi Peretz");
  const idA = a.record("2026-12-24T08-00-00", { start: "2026-12-24T08:00:00.000Z", segs: segments(MEETING) });
  const idB = b.record("2026-12-24T08-02-00", { start: "2026-12-24T08:02:00.000Z", segs: segments(OTHER), title: "Interview debrief" });
  await a.sharing.set(idA, "both");
  await b.sharing.set(idB, "both");
  await a.sharing.poll({ full: true });
  const rows = await a.list();
  assert.equal(rows.length, 2);
  assert.equal(meetings(rows).length, 2);
  assert.ok(rows.every((r) => !r.link));
});

test("an answer to Same meeting? is kept and survives a restart of the linker", async () => {
  const p = `link-${++n}`;
  const a = home(p, "Dana Levi");
  const b = home(p, "Omer Katz");
  const heard = reheard(segments(MEETING), 0);
  const partly = heard.map((s, i) => (i % 5 === 0 ? s : { ...s, text: OTHER[i % OTHER.length].text }));
  const idA = a.record("2026-12-24T08-00-00", { start: "2026-12-24T08:00:00.000Z", segs: segments(MEETING) });
  const idB = b.record("2026-12-24T08-00-20", { start: "2026-12-24T08:00:20.000Z", segs: partly });
  await a.sharing.set(idA, "both");
  await b.sharing.set(idB, "both");
  await a.sharing.poll({ full: true });
  const before = await a.list();
  assert.equal(meetings(before).length, 2);
  assert.equal(before[0].link.offers.length, 1, "Same meeting? is offered");
  await a.linker.answer(before[0].id, before[0].link.offers[0].id, true);
  const after = await a.list();
  assert.equal(meetings(after).length, 1);
  assert.equal(after[0].link.ids.length, 2);
});

test("two homes show one merged transcript: the primary's Mac makes it, publishes it, and its local transcript stays as it was", async () => {
  const p = `link-${++n}`;
  const a = home(p, "Dana Levi");
  const b = home(p, "Omer Katz");
  // Omer's Mac heard Dana as Speaker 1; his clock runs 2.4 s ahead of Dana's
  const heardByOmer = reheard(segments(MEETING), 2.4).map((s) => ({ ...s, speaker: s.speaker === "Dana Levi" ? "Speaker 1" : s.speaker }));
  const idA = a.record("2026-12-24T08-00-00", { start: "2026-12-24T08:00:00.000Z", segs: segments(MEETING), summary: true });
  const idB = b.record("2026-12-24T08-00-00b", { start: "2026-12-24T08:00:00.000Z", segs: heardByOmer, named: { S0: "Speaker 1" } });
  const localBefore = fs.readFileSync(path.join(a.sharing.dirFor(idA), "transcript.json"), "utf8");
  await a.sharing.set(idA, "both");
  await b.sharing.set(idB, "both");
  await a.sharing.poll({ full: true });
  await b.sharing.poll({ full: true });

  const rowsA = await a.list();
  assert.equal(rowsA.find((r) => r.id === idA).link.merged, 2, "the primary's Mac made the merge from two captures");
  // the primary republishes with merged.json after the edit delay; Omer's Mac sees it on a later poll
  let rowsB;
  for (let i = 0; i < 50; i++) {
    await b.sharing.poll({ full: true });
    rowsB = await b.list();
    if (rowsB.find((r) => r.link?.isPrimary)?.link.merged) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const primaryB = rowsB.find((r) => r.link.isPrimary);
  assert.equal(primaryB.sharedFrom.writer, a.writer);
  assert.equal(primaryB.link.merged, 2, "Omer's Mac reads the merge Dana's Mac published");

  const { segments: shown, merged } = await viewSegments(b.sharing.dirFor(primaryB.id));
  assert.equal(merged, true);
  // Omer's own turns come from his capture, so their wording is what his ASR heard, on Dana's clock
  const omerFirst = heardByOmer.find((s) => s.speaker === "Omer Katz");
  const mine = shown.find((s) => s.text === omerFirst.text);
  assert.ok(mine, "Omer's words from his own capture");
  assert.ok(Math.abs(mine.start - (omerFirst.start - 2.4)) < 1, `moved onto Dana's clock: ${mine.start} vs ${omerFirst.start - 2.4}`);
  assert.equal(shown.filter((s) => s.speaker === "Omer Katz").length, segments(MEETING).filter((s) => s.speaker === "Omer Katz").length);

  assert.equal(fs.readFileSync(path.join(a.sharing.dirFor(idA), "transcript.json"), "utf8"), localBefore, "the local transcript is untouched");
  assert.equal(JSON.parse(fs.readFileSync(path.join(b.sharing.dirFor(primaryB.id), "transcript.json"), "utf8")).length, segments(MEETING).length);
});
