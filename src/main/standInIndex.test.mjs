// Intent: a meeting's list row names the mic track the way its meeting page
// does - Mic, not a numbered stand-in - when speaker naming succeeded but the
// mic's speech was not told apart into voices and no owner name is set (a
// display finding from the redesign's proof run).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { rosterTracks } from "./standInIndex.ts";

// As transcribe.py saves such a meeting: the call's voices are diarized
// clusters, one matched to a saved voiceprint; the mic's speech fell back to
// the mic track and was renumbered with the other stand-ins.
const segments = [
  { start: 0.6, end: 4.9, text: "Thanks for joining. Today we decide whether the widget ships next week.", speaker: "Sam Sample", cluster: "speaker_0" },
  { start: 5.4, end: 9.8, text: "Beta feedback is in. Forty teams tried it.", speaker: "Speaker 1", cluster: "speaker_1" },
  { start: 10.2, end: 13.1, text: "Can you say a bit more about how that would work?", speaker: "Speaker 2", cluster: "mic" },
  { start: 13.6, end: 18.0, text: "Both blocking bugs are fixed.", speaker: "Speaker 1", cluster: "speaker_1" },
  { start: 18.4, end: 21.7, text: "Good. Then we ship on Tuesday.", speaker: "Speaker 2", cluster: "mic" },
];
const meta = {
  id: "2026-12-25T09-14-02",
  title: "Product sync",
  speakers: ["Sam Sample", "Speaker 1", "Speaker 2"],
  attendees: 3,
  diarization: "ok",
};

const saved = (segs) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stand-ins-"));
  fs.writeFileSync(path.join(dir, "transcript.json"), JSON.stringify(segs, null, 1));
  return dir;
};

test("names the track behind the mic's stand-in, and nothing for diarized voices", async () => {
  assert.deepEqual(await rosterTracks(saved(segments), meta), { "Speaker 2": "mic" });
});

test("reads a transcript again once it is rewritten", async () => {
  const dir = saved(segments);
  await rosterTracks(dir, meta);
  // re-identification named the call voice, so the mic's stand-in is now 1
  const renamed = segments.map((s) =>
    s.speaker === "Speaker 1"
      ? { ...s, speaker: "Alex Example" }
      : s.speaker === "Speaker 2"
        ? { ...s, speaker: "Speaker 1" }
        : s,
  );
  fs.writeFileSync(path.join(dir, "transcript.json"), JSON.stringify(renamed, null, 1));
  assert.deepEqual(
    await rosterTracks(dir, { ...meta, speakers: ["Sam Sample", "Alex Example", "Speaker 1"] }),
    { "Speaker 1": "mic" },
  );
});

test("leaves rows alone that need no transcript read", async () => {
  const dir = saved(segments);
  // naming off or failed: the row already leaves every stand-in out
  assert.equal(await rosterTracks(dir, { ...meta, diarization: "HTTP 401" }), undefined);
  // every speaker named: nothing to translate
  assert.equal(
    await rosterTracks(dir, { ...meta, speakers: ["Sam Sample", "Alex Example"] }),
    undefined,
  );
  // not transcribed yet
  assert.equal(
    await rosterTracks(fs.mkdtempSync(path.join(os.tmpdir(), "stand-ins-")), meta),
    undefined,
  );
});
