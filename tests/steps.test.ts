// node tests/steps.test.ts
// Intent: a recording's processing is shown as four named steps - Transcribe,
// Name speakers, Polish, Summarize - instead of one bar (the redesign's brief).
import assert from "node:assert/strict";
import {
  processingSteps,
  stepLine,
  type StepPlan,
} from "../src/renderer/src/steps.ts";

const all: StepPlan = { speakers: true, polish: true, summarize: true };

// transcribe.py reports the mic track's percent while its phase is "transcribing"
const micAt62 = processingSteps(
  { phase: "transcribing", track: "mic", pct: 62.4 },
  all,
);
assert.deepEqual(micAt62, [
  { name: "Transcribe", state: "now", pct: 62 },
  { name: "Name speakers", state: "next" },
  { name: "Polish", state: "next" },
  { name: "Summarize", state: "next" },
]);
assert.equal(stepLine(micAt62!), "Transcribe 62%");

// a model download before the first transcription is part of Transcribe
assert.deepEqual(processingSteps({ phase: "downloading", pct: 8 }, all)![0], {
  name: "Transcribe",
  state: "now",
  pct: 8,
});

// speaker naming runs beside transcription and sends its percent without a
// phase; App folds it into "transcribing". It must not read as Transcribe's.
assert.deepEqual(
  processingSteps({ phase: "transcribing", track: "diarize", pct: 40 }, all)![0],
  { name: "Transcribe", state: "now" },
);

// once the sidecar says "diarizing", that percent belongs to Name speakers
const naming = processingSteps(
  { phase: "diarizing", track: "diarize", pct: 40 },
  all,
);
assert.deepEqual(naming, [
  { name: "Transcribe", state: "done" },
  { name: "Name speakers", state: "now", pct: 40 },
  { name: "Polish", state: "next" },
  { name: "Summarize", state: "next" },
]);
assert.equal(stepLine(naming!), "Name speakers 40%");
assert.equal(processingSteps({ phase: "merging" }, all)![1].state, "now");

// "Name speakers by voice" switched off: the step is marked off, never done
assert.deepEqual(
  processingSteps({ phase: "linting" }, { ...all, speakers: false }),
  [
    { name: "Transcribe", state: "done" },
    { name: "Name speakers", state: "off" },
    { name: "Polish", state: "now" },
    { name: "Summarize", state: "next" },
  ],
);
assert.equal(
  stepLine(processingSteps({ phase: "linting" }, all)!),
  "Polish",
);

// Offline mode runs neither AI step
assert.deepEqual(
  processingSteps(
    { phase: "transcribing", track: "system", pct: 100 },
    { speakers: true, polish: false, summarize: false },
  ),
  [
    { name: "Transcribe", state: "now", pct: 100 },
    { name: "Name speakers", state: "next" },
    { name: "Polish", state: "off" },
    { name: "Summarize", state: "off" },
  ],
);
// automatic polish off: Summarize still runs fourth
assert.deepEqual(
  processingSteps({ phase: "summarizing" }, { ...all, polish: false }),
  [
    { name: "Transcribe", state: "done" },
    { name: "Name speakers", state: "done" },
    { name: "Polish", state: "off" },
    { name: "Summarize", state: "now" },
  ],
);

// Bug fixed: a window reloaded mid-job receives a track's percent with no phase
// before it. The job is running, so the steps show (the page must not offer
// Transcribe again); which step is unknown, so the percent is not shown.
assert.deepEqual(processingSteps({ track: "mic", pct: 40 }, all), [
  { name: "Transcribe", state: "now" },
  { name: "Name speakers", state: "next" },
  { name: "Polish", state: "next" },
  { name: "Summarize", state: "next" },
]);

// nothing in flight: no steps, so the page shows the result or the error
assert.equal(processingSteps(undefined, all), null);
assert.equal(processingSteps({ phase: "done" }, all), null);
assert.equal(processingSteps({ phase: "error" }, all), null);

console.log("steps ok");
