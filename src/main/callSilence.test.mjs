// Source: task "warn when meeting-scribe call audio goes silent" - recording
// 2026-12-22T09-27-47 had exact-zero call audio from 14:10 to the end while
// the mic kept hearing the remote speaker.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CallSilenceWatch } from "../shared/callSilence.ts";

// feed 250 ms blocks from t0 for `sec` seconds; returns the warning at the end
function run(w, t0, sec, sys, mic) {
  let warn = false;
  for (let t = t0; t <= t0 + sec * 1000; t += 250) warn = w.feed(t, sys, mic);
  return warn;
}

test("warns once the call track is exact zeros for over a minute with a live mic", () => {
  const w = new CallSilenceWatch();
  assert.equal(run(w, 0, 10, 0.2, 0.1), false);
  assert.equal(run(w, 10_000, 60, 0, 0.05), false); // exactly 60 s: not yet
  assert.equal(w.feed(70_250, 0, 0.05), true);
});

test("clears when call audio returns", () => {
  const w = new CallSilenceWatch();
  run(w, 0, 5, 0.2, 0.1);
  assert.equal(run(w, 5_000, 90, 0, 0.05), true);
  assert.equal(w.feed(95_250, 0.0001, 0.05), false);
});

test("a call that never carried sound is not a lost source", () => {
  assert.equal(run(new CallSilenceWatch(), 0, 300, 0, 0.1), false);
});

test("a dead mic as well is not reported (nothing proves the call went on)", () => {
  const w = new CallSilenceWatch();
  run(w, 0, 5, 0.2, 0.1);
  assert.equal(run(w, 5_000, 120, 0, 0), false);
});

test("reset after a pause restarts the minute", () => {
  const w = new CallSilenceWatch();
  run(w, 0, 5, 0.2, 0.1);
  run(w, 5_000, 40, 0, 0.05);
  w.reset();
  assert.equal(run(w, 500_000, 40, 0, 0.05), false);
});
