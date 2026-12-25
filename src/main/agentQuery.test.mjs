// Intent: the agent-access brief (MES-42 part agent-access): meeting-scribe-query
// lists, searches, shows a digest, an excerpt around a time and action items,
// answers a Hebrew and an English question, caps every answer at 4,000
// characters, and its derived index rebuilds after deletion.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { run } from "./agentCli.ts";
import { buildDigest } from "./share/digest.ts";

const write = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
};

const hebrew = [
  { start: 2, end: 9, speaker: "דנה לוי", text: "בוקר טוב, היום נדבר על התמחור ועל תאריך ההשקה." },
  { start: 10, end: 20, speaker: "אלכס כהן", text: "אני חושב שנשאיר את החבילה החינמית בשלושה פרויקטים, ונעלה את מחיר החבילה העסקית." },
  { start: 300, end: 312, speaker: "דנה לוי", text: "החלטנו שהעדכון בתמחור ייכנס לתוקף בתחילת הרבעון הבא." },
  { start: 340, end: 351, speaker: "סם אורטיז", text: "אכתוב את הטקסט לדף המחירים עד יום חמישי." },
  { start: 900, end: 910, speaker: "דנה לוי", text: "תודה לכולם, נסיים כאן." },
];
const english = [
  { start: 1, end: 8, speaker: "Alex Example", text: "Thanks for joining. Today: the Q3 roadmap and the on-call rotation." },
  { start: 30, end: 41, speaker: "Sam Ortiz", text: "We decided to move the on-call handover to Mondays at ten." },
  { start: 60, end: 70, speaker: "Alex Example", text: "Who writes the runbook for the new alerting rules?" },
  { start: 71, end: 80, speaker: "Sam Ortiz", text: "I will, by the end of next week." },
];

const summaryHe = {
  executiveSummary: "הצוות סיכם את התמחור החדש ואת תאריך ההשקה.",
  actionItems: [
    { owner: "סם אורטיז", text: "לכתוב את הטקסט לדף המחירים" },
    { owner: "דנה לוי", text: "לשלוח עדכון ללקוחות", doneAt: "2026-12-23T12:00:00Z" },
  ],
  keyDecisions: ["העדכון בתמחור ייכנס לתוקף בתחילת הרבעון הבא"],
  openQuestions: [],
  model: "m",
  generatedAt: "2026-12-23T11:00:00Z",
};
const summaryEn = {
  executiveSummary: "On-call handover moves to Mondays; the Q3 roadmap was reviewed.",
  actionItems: [{ owner: "Sam Ortiz", text: "Write the alerting runbook" }],
  keyDecisions: ["Move the on-call handover to Mondays at ten"],
  openQuestions: ["Who owns paging for the data pipeline?"],
  model: "m",
  generatedAt: "2026-12-24T11:00:00Z",
};

const HE = "2026-12-23_0900_pricing_aaaa1111";
const EN = "2026-12-24_1000_platform-sync_bbbb2222.m-7f3a9c";

/** the app's data folder: settings, one local recording, one shared meeting in the library mirror */
function home({ extraShared = 0 } = {}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "ms-agent-"));
  const rec = path.join(data, "recordings");
  write(path.join(data, "settings.json"), { recordingsDir: rec, libraryStore: "s1" });
  const he = path.join(rec, HE);
  write(path.join(he, "meta.json"), { id: HE, title: "תמחור והשקה", createdAt: "2026-12-23T09:00:00Z", startedAt: "2026-12-23T09:00:00Z", durationSec: 930, tracks: [], hasTranscript: true, speakers: ["דנה לוי", "אלכס כהן", "סם אורטיז"] });
  write(path.join(he, "transcript.json"), hebrew);
  write(path.join(he, "summary.json"), summaryHe);

  const lib = path.join(data, "library", "s1", "library");
  const add = (folder, title, startIso, segs, summary, capture) => {
    const m = folder.slice(5, 7);
    const dir = path.join(lib, "meetings", folder.slice(0, 4), m, folder);
    write(path.join(dir, "meta.json"), { id: folder, title, createdAt: startIso, startedAt: startIso, durationSec: 1200, tracks: [], hasTranscript: true, speakers: ["Alex Example", "Sam Ortiz"], captureId: capture, writer: "m-7f3a9c", recordedBy: "Alex Example" });
    write(path.join(dir, "transcript.json"), segs);
    write(path.join(dir, "summary.json"), summary);
    write(
      path.join(lib, "digests", folder.slice(0, 4), m, `${folder}.md`),
      buildDigest({ title, key: `cap:${capture}`, start: new Date(startIso), durationSec: 1200, people: ["Alex Example", "Sam Ortiz"], recordedBy: "Alex Example", writer: "m-7f3a9c", source: "mac", folder: "x", rev: 1, summary, language: "en" }),
    );
  };
  add(EN, "Platform sync", "2026-12-24T10:00:00Z", english, summaryEn, "cap-en");
  for (let i = 0; i < extraShared; i++) {
    const f = `2026-12-${String(10 + (i % 10)).padStart(2, "0")}_1100_weekly-${i}_${String(i).padStart(8, "0").replace(/\d/g, (d) => "abcdef0123"[+d])}.m-7f3a9c`;
    add(f, `Weekly ${i}`, `2026-12-${String(10 + (i % 10)).padStart(2, "0")}T11:00:00Z`, english.map((t) => ({ ...t, text: `${t.text} Pricing note ${i}: the on-call pricing budget.` })), summaryEn, `cap-${i}`);
  }
  return data;
}
const q = async (data, ...args) => (await run([...args, "--data", data])).out;

test("a Hebrew question finds the line whose words carry prefixes the question does not", async () => {
  const data = home();
  // "בתמחור" (in pricing) is in the transcript; the question says "התמחור" (the pricing)
  const out = await q(data, "search", "מה החלטנו לגבי התמחור");
  assert.match(out, /\[said\] 2026-12-23_0900_pricing_aaaa1111 @300s \(05:00\) \| תמחור והשקה \| דנה לוי: .*בתמחור/);
});

test("a Hebrew word with a prefix is found where the transcript has the word with another prefix", async () => {
  const data = home();
  // the question says "לרבעון" (to the quarter); the transcript says "הרבעון" (the quarter)
  assert.match(await q(data, "search", "לרבעון"), /@300s .*הרבעון/);
});

test("an English question finds the digest and the spoken line", async () => {
  const data = home();
  const out = await q(data, "search", "what was decided about the on-call handover");
  assert.match(out, /\[digest\] 2026-12-24_1000_platform-sync_bbbb2222\.m-7f3a9c \| 2026-12-24 \| Platform sync/);
  assert.match(out, /\[said\] .*@30s \(00:30\) \| Platform sync \| Sam Ortiz: .*on-call handover to Mondays/);
});

test("a search under three letters is looked up as typed", async () => {
  const data = home();
  const out = await q(data, "search", "Q3");
  assert.match(out, /@1s .*Q3 roadmap/);
});

test("every answer stays under the cap, and --max moves it", async () => {
  const data = home({ extraShared: 60 });
  const found = await q(data, "search", "pricing");
  assert.ok(found.length <= 4000, `answer was ${found.length} characters`);
  const out = await q(data, "list", "--limit", "60");
  assert.ok(out.length <= 4000, `answer was ${out.length} characters`);
  assert.match(out, /more lines? left out at 4000 characters/);
  const small = await q(data, "list", "--limit", "60", "--max", "600");
  assert.ok(small.length <= 600);
  assert.match(small, /left out at 600 characters/);
  const wide = await q(data, "list", "--limit", "60", "--max", "20000");
  assert.ok(wide.length > 4000 && !/left out/.test(wide));
});

test("excerpt shows the 120 seconds around a time and no other speech", async () => {
  const data = home();
  const out = await q(data, "excerpt", "2026-12-23_0900", "--at", "5:20");
  assert.match(out, /04:20 to 06:20/);
  assert.match(out, /\[05:00\] דנה לוי: החלטנו/);
  assert.match(out, /\[05:40\] סם אורטיז: אכתוב/);
  assert.doesNotMatch(out, /בוקר טוב|תודה לכולם/);
});

test("digest returns the saved digest, and a short id that is not unique is refused", async () => {
  const data = home();
  const out = await q(data, "digest", "2026-12-24");
  assert.match(out, /## Decisions\n- Move the on-call handover to Mondays at ten/);
  assert.match(out, /recorded_by: "Alex Example"/);
  const ambiguous = await q(data, "digest", "2026-12");
  assert.match(ambiguous, /More than one meeting starts with 2026-12/);
});

test("actions lists open items, with done ones on request, by owner", async () => {
  const data = home();
  const open = await q(data, "actions");
  assert.match(open, /\[ \] סם אורטיז: לכתוב את הטקסט לדף המחירים/);
  assert.match(open, /\[ \] Sam Ortiz: Write the alerting runbook/);
  assert.doesNotMatch(open, /לשלוח עדכון/);
  assert.match(await q(data, "actions", "--all"), /\[x\] דנה לוי: לשלוח עדכון ללקוחות/);
  const sam = await q(data, "actions", "--owner", "sam ortiz");
  assert.match(sam, /Write the alerting runbook/);
  assert.doesNotMatch(sam, /דף המחירים/);
});

test("the index is rebuilt from the files after it is deleted, and follows added and removed meetings", async () => {
  const data = home();
  const before = await q(data, "list");
  assert.ok(fs.existsSync(path.join(data, "index.sqlite")));
  for (const f of ["index.sqlite", "index.sqlite-wal", "index.sqlite-shm"]) fs.rmSync(path.join(data, f), { force: true });
  assert.equal(await q(data, "list"), before);
  fs.rmSync(path.join(data, "recordings", HE), { recursive: true });
  const after = await q(data, "list");
  assert.doesNotMatch(after, /תמחור והשקה/);
  assert.match(after, /1 of 1 meetings/);
  assert.match(await q(data, "search", "התמחור"), /Nothing matches/);
});

test("a recording that was also published shows once, as both", async () => {
  const both = fs.mkdtempSync(path.join(os.tmpdir(), "ms-agent-both-"));
  write(path.join(both, "settings.json"), { recordingsDir: path.join(both, "r"), libraryStore: "s1" });
  const folder = path.join(both, "r", "2026-12-24_1000_platform-sync_bbbb2222");
  write(path.join(folder, "meta.json"), { id: "x", title: "Platform sync", createdAt: "2026-12-24T10:00:00Z", durationSec: 1200, tracks: [], hasTranscript: true, captureId: "cap-en" });
  write(path.join(folder, "transcript.json"), english);
  const shared = path.join(both, "library", "s1", "library", "meetings", "2026", "12", "2026-12-24_1000_platform-sync_bbbb2222.m-7f3a9c");
  write(path.join(shared, "meta.json"), { id: "y", title: "Platform sync", createdAt: "2026-12-24T10:00:00Z", durationSec: 1200, tracks: [], hasTranscript: true, captureId: "cap-en" });
  write(path.join(shared, "transcript.json"), english);
  const listed = await q(both, "list");
  assert.match(listed, /1 of 1 meetings/);
  assert.match(listed, /\| both \|/);
});

test("a wrong option or a missing value is refused with the usage", async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "ms-agent-empty-"));
  assert.equal((await run(["search", "--data", data])).code, 2);
  assert.equal((await run(["list", "--bogus", "--data", data])).code, 2);
  assert.equal((await run(["excerpt", "x", "--at", "soon", "--data", data])).code, 2);
  // refused before anything is read or created
  assert.deepEqual(fs.readdirSync(data), []);
});
