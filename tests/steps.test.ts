// node tests/steps.test.ts
// Intent: a recording's processing is shown as four named steps - Transcribe,
// Name speakers, Polish, Summarize - instead of one bar (the redesign's brief),
// and a step that did not run reads as off, never as done (review of the
// redesign: "merging" arrives whether or not speakers were named). Polish and
// Summarize ahead of the running step follow the settings the main process
// will read (review of the redesign: it reads them only after transcription).
import assert from "node:assert/strict";
import {
  nextProgress,
  processingSteps,
  stepLine,
  stepRun,
  type StepPlan,
  type StepRun,
} from "../src/renderer/src/steps.ts";

type Event = Parameters<typeof stepRun>[1];

// The states of the four steps after each event, folded the way the window
// folds a job's events; `plan` is the settings' answer when each one arrives.
function shown(events: Event[], plan: StepPlan | ((i: number) => StepPlan)) {
  let progress: Event | undefined;
  let run: StepRun | undefined;
  return events.map((e, i) => {
    const now = typeof plan === "function" ? plan(i) : plan;
    progress = nextProgress(progress, e);
    run = stepRun(run, e, now);
    const steps = processingSteps(progress, run, now);
    return steps && steps.map((s) => s.state).join(" ");
  });
}

const all: StepPlan = { speakers: true, polish: true, summarize: true };

// Events read from a real 46-second recording transcribed with "Name speakers
// by voice" off. The transcriber sends the same events when naming is on and
// it finds nothing to name: no "diarizing", then "merging" all the same.
const withoutNaming: Event[] = [
  { phase: "loading" },
  { phase: "transcribing" },
  { track: "mic", pct: 100 },
  { track: "system", pct: 100 },
  { phase: "merging" },
  { phase: "linting" },
  { phase: "summarizing" },
];

// Bug fixed: naming was due but did not run. "merging" is then the tail of
// transcription, and Name speakers is off from there on, never running or done.
assert.deepEqual(shown(withoutNaming, all), [
  "now next next next",
  "now next next next",
  "now next next next",
  "now next next next",
  "now off next next",
  "done off now next",
  "done off done now",
]);

// a job first seen while it transcribes has hidden no step either
assert.equal(shown(withoutNaming.slice(1), all)[3], "now off next next");

// naming switched off in Settings: off from the first event
assert.deepEqual(shown(withoutNaming, { ...all, speakers: false }), [
  "now off next next",
  "now off next next",
  "now off next next",
  "now off next next",
  "now off next next",
  "done off now next",
  "done off done now",
]);

// Events read from a real recording whose speaker naming ran and failed
// (naming on, the helper missing): "diarizing" is sent, so the step ran.
const withNaming: Event[] = [
  { phase: "loading" },
  { phase: "transcribing" },
  { track: "mic", pct: 100 },
  { track: "system", pct: 100 },
  { phase: "diarizing" },
  { track: "diarize", pct: 0 },
  { phase: "merging" },
  { phase: "linting" },
  { phase: "summarizing" },
];
assert.deepEqual(shown(withNaming, all), [
  "now next next next",
  "now next next next",
  "now next next next",
  "now next next next",
  "done now next next",
  "done now next next",
  "done now next next",
  "done done now next",
  "done done done now",
]);

// Bug fixed: a naming setting changed while a job runs does not rewrite its
// steps (the transcriber takes it when the job starts).
// Naming is switched off after the job began: it is still due, runs, and
// reads as done.
const switchedOff = (i: number) => (i < 2 ? all : { ...all, speakers: false });
assert.equal(shown(withNaming, switchedOff)[3], "now next next next");
assert.equal(shown(withNaming, switchedOff)[7], "done done now next");
// and switched on after a job began without it: it stays off and never runs
const switchedOn = (i: number) => (i < 2 ? { ...all, speakers: false } : all);
assert.equal(shown(withoutNaming, switchedOn)[3], "now off next next");
assert.equal(shown(withoutNaming, switchedOn)[5], "done off now next");

// Bug fixed: polish and summary follow the settings until the main process
// begins them, since it reads its settings only once transcription ends.
// Offline at the start and switched off while transcribing: the main process
// then runs both (the events of withNaming), and the steps say so from the
// switch on.
const offline: StepPlan = { speakers: true, polish: false, summarize: false };
assert.deepEqual(shown(withNaming, (i) => (i < 2 ? offline : all)), [
  "now next off off",
  "now next off off",
  "now next next next",
  "now next next next",
  "done now next next",
  "done now next next",
  "done now next next",
  "done done now next",
  "done done done now",
]);
// Online at the start and switched to Offline while transcribing: the main
// process runs neither, the job ends after "merging", and the steps say so.
assert.deepEqual(shown(withNaming.slice(0, 7), (i) => (i < 2 ? all : offline)), [
  "now next next next",
  "now next next next",
  "now next off off",
  "now next off off",
  "done now off off",
  "done now off off",
  "done now off off",
]);
// Once polish has begun the main process has read its settings: turning the
// automatic summary off now does not take Summarize away
let ran: StepRun | undefined;
let at: Event | undefined;
for (const e of withNaming.slice(0, 8)) {
  at = nextProgress(at, e);
  ran = stepRun(ran, e, all);
}
assert.deepEqual(
  processingSteps(at, ran, { ...all, summarize: false })!.map((s) => s.state),
  ["done", "done", "now", "next"],
);

// Offline mode runs neither AI step; the job ends after "merging"
assert.deepEqual(
  shown(withNaming.slice(0, 7), { speakers: true, polish: false, summarize: false }),
  [
    "now next off off",
    "now next off off",
    "now next off off",
    "now next off off",
    "done now off off",
    "done now off off",
    "done now off off",
  ],
);

// polish due but skipped (the main process sends no "linting"): off, and
// Summarize still runs fourth
assert.equal(
  shown([...withNaming.slice(0, 7), { phase: "summarizing" }], all)[7],
  "done done off now",
);

// percents: a track's percent belongs to the step its phase names. The
// faster-whisper engine reports one decimal as it goes.
const run = stepRun(undefined, { phase: "loading" }, all);
const micAt62 = processingSteps(
  nextProgress({ phase: "transcribing" }, { track: "mic", pct: 62.4 }),
  run,
  all,
)!;
assert.deepEqual(micAt62[0], { name: "Transcribe", state: "now", pct: 62 });
assert.equal(stepLine(micAt62), "Transcribe 62%");
// a new phase starts clean: Transcribe's 100% is not Name speakers' percent
const namingRun = stepRun(run, { phase: "diarizing" }, all);
const atNaming = processingSteps(
  nextProgress({ phase: "transcribing", track: "system", pct: 100 }, { phase: "diarizing" }),
  namingRun,
  all,
)!;
assert.deepEqual(atNaming[1], { name: "Name speakers", state: "now" });
assert.equal(stepLine(atNaming), "Name speakers");
assert.equal(
  stepLine(
    processingSteps(
      nextProgress({ phase: "diarizing" }, { track: "diarize", pct: 40 }),
      namingRun,
      all,
    )!,
  ),
  "Name speakers 40%",
);
// a model download before the first transcription is part of Transcribe
assert.deepEqual(
  processingSteps(
    { phase: "downloading", pct: 8 },
    stepRun(undefined, { phase: "downloading", pct: 8 }, all),
    all,
  )![0],
  { name: "Transcribe", state: "now", pct: 8 },
);

// Bug fixed: a window reloaded mid-job receives a track's percent with no phase
// before it. The job is running, so the steps show (the page must not offer
// Transcribe again); which step is unknown, so the percent is not shown.
const joined: Event[] = [{ track: "mic", pct: 40 }, { phase: "merging" }, { phase: "linting" }];
assert.deepEqual(
  processingSteps(joined[0], stepRun(undefined, joined[0], all), all),
  [
    { name: "Transcribe", state: "now" },
    { name: "Name speakers", state: "next" },
    { name: "Polish", state: "next" },
    { name: "Summarize", state: "next" },
  ],
);
// its earlier steps were not seen, so they read as the settings had them
assert.deepEqual(shown(joined, all), [
  "now next next next",
  "done now next next",
  "done done now next",
]);
assert.deepEqual(shown(joined, { ...all, speakers: false }), [
  "now off next next",
  "now off next next",
  "done off now next",
]);

// an event that changes nothing returns the same record, so the window does
// not redraw on every percent
assert.equal(stepRun(run, { track: "mic", pct: 100 }, all), run);

// nothing in flight: no steps, so the page shows the result or the error
assert.equal(processingSteps(undefined, run, all), null);
assert.equal(processingSteps({ phase: "done" }, run, all), null);
assert.equal(processingSteps({ phase: "error" }, run, all), null);
assert.equal(processingSteps({ phase: "merging" }, undefined, all), null);

console.log("steps ok");
