// Intent: the "search inside transcripts" brief - typing in the search field
// also matches spoken words in saved transcripts, and the search stays
// current as meetings are added, renamed or deleted.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { TranscriptIndex } from "./searchIndex.ts";

const planning = [
  { start: 2.0, end: 8.4, speaker: "Alex Example", cluster: "mic", text: "Before we plan the week: support asked again about the free tier limit." },
  { start: 9.1, end: 13.0, speaker: "Speaker 2", cluster: "system", text: "I can write the answer for the help center today." },
];

const sync = [
  { start: 0.4, end: 6.1, speaker: "Alex Example", cluster: "mic", text: "Thanks for joining. Two things today: pricing, and the launch date." },
  { start: 6.8, end: 13.9, speaker: "Dana Levi", cluster: "system", text: "On pricing, I think we keep the free tier at three projects." },
  { start: 14.6, end: 20.2, speaker: "Sam Ortiz", cluster: "system", text: "Fine by me, as long as the free tier still gets the status page." },
  { start: 20.9, end: 26.0, speaker: "Alex Example", cluster: "mic", text: "It does. Who writes the free tier copy for the pricing page?" },
  { start: 26.5, end: 31.7, speaker: "Dana Levi", cluster: "system", text: "I will, and I'll add a line on what moves out of the free tier." },
];

/** a recordings folder as the app keeps it: one folder per meeting, named by
 *  when it started, a transcript.json in each transcribed one */
function library(meetings) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ms-search-"));
  for (const [id, segs] of Object.entries(meetings)) save(dir, id, segs);
  return dir;
}

function save(dir, id, segs) {
  fs.mkdirSync(path.join(dir, id), { recursive: true });
  fs.writeFileSync(path.join(dir, id, "meta.json"), JSON.stringify({ id }));
  if (segs)
    fs.writeFileSync(
      path.join(dir, id, "transcript.json"),
      JSON.stringify(segs, null, 2),
    );
}

const lines = (matches) =>
  Object.fromEntries(matches.map((m) => [m.id, m.hits.map((h) => h.line)]));

test("a phrase is found in every saved transcript that holds it", async () => {
  const dir = library({
    "2026-12-22T07-15-00": planning,
    "2026-12-24T08-00-00": sync,
    // recorded, not transcribed
    "2026-12-24T13-30-00": null,
  });
  const found = await new TranscriptIndex().search(dir, "status page");
  assert.deepEqual(found, [
    {
      id: "2026-12-24T08-00-00",
      total: 1,
      hits: [
        {
          line: 2,
          start: 14.6,
          speaker: "Sam Ortiz",
          cluster: "system",
          parts: ["…free tier still gets the ", "status page", "."],
        },
      ],
    },
  ]);
});

test("a meeting lists its first three lines until all are asked for", async () => {
  const dir = library({ "2026-12-24T08-00-00": sync });
  const index = new TranscriptIndex();
  const [first] = await index.search(dir, "free tier");
  assert.equal(first.total, 4);
  assert.deepEqual(
    first.hits.map((h) => h.line),
    [1, 2, 3],
  );
  const [all] = await index.search(dir, "free tier", ["2026-12-24T08-00-00"]);
  assert.deepEqual(
    all.hits.map((h) => h.line),
    [1, 2, 3, 4],
  );
});

test("a meeting transcribed after a search is found by the next one", async () => {
  const dir = library({
    "2026-12-22T07-15-00": planning,
    "2026-12-24T08-00-00": null,
  });
  const index = new TranscriptIndex();
  assert.deepEqual(lines(await index.search(dir, "free tier")), {
    "2026-12-22T07-15-00": [0],
  });
  save(dir, "2026-12-24T08-00-00", sync);
  assert.deepEqual(lines(await index.search(dir, "free tier")), {
    "2026-12-22T07-15-00": [0],
    "2026-12-24T08-00-00": [1, 2, 3],
  });
});

test("a deleted meeting is no longer found", async () => {
  const dir = library({
    "2026-12-22T07-15-00": planning,
    "2026-12-24T08-00-00": sync,
  });
  const index = new TranscriptIndex();
  await index.search(dir, "free tier");
  fs.rmSync(path.join(dir, "2026-12-24T08-00-00"), { recursive: true });
  assert.deepEqual(lines(await index.search(dir, "free tier")), {
    "2026-12-22T07-15-00": [0],
  });
});

test("a speaker named after a search has that name in the next one", async () => {
  const dir = library({ "2026-12-22T07-15-00": planning });
  const index = new TranscriptIndex();
  const [before] = await index.search(dir, "help center");
  assert.equal(before.hits[0].speaker, "Speaker 2");
  save(
    dir,
    "2026-12-22T07-15-00",
    planning.map((s) =>
      s.speaker === "Speaker 2" ? { ...s, speaker: "Dana Levi" } : s,
    ),
  );
  const [after] = await index.search(dir, "help center");
  assert.equal(after.hits[0].speaker, "Dana Levi");
});
