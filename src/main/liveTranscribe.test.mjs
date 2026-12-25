import assert from "node:assert/strict";
import { test } from "node:test";
import { modelEngine } from "../shared/types.ts";
import { loadTs } from "./loadTs.mjs";

const { createLiveTranscriber, liveTranscriptionWanted } = loadTs("./liveTranscribe.ts", {
  "../shared/types": { modelEngine },
});

// Source: MES-38's plan, part 1: the in-call transcriber waits while the Mac is
// hot, gets one restart if it fails, and never takes the recording down with it.
const until = async (cond) => {
  for (let i = 0; i < 1000 && !cond(); i++) await new Promise((r) => setTimeout(r, 2));
  assert.ok(cond(), "condition not reached");
};

function harness() {
  const procs = [];
  const logs = [];
  const state = { hot: false };
  const live = createLiveTranscriber({
    spawn: (args) => {
      let exit;
      const proc = { args, sent: [], cancelled: false, promise: new Promise((r) => { exit = r; }) };
      proc.exit = exit;
      proc.cancel = () => { proc.cancelled = true; exit(143); };
      proc.send = (m) => proc.sent.push(m);
      procs.push(proc);
      return proc;
    },
    hot: async () => state.hot,
    log: (m) => logs.push(m),
    pollMs: 5,
  });
  return { live, procs, logs, state };
}

test("transcription pauses while the Mac is hot or in Low Power Mode and resumes after", async (t) => {
  const { live, procs, state } = harness();
  t.after(() => live.stop());
  live.start(["--dir", "d"]);
  state.hot = true;
  await until(() => procs[0].sent.length === 1);
  state.hot = false;
  await until(() => procs[0].sent.length === 2);
  assert.equal(JSON.stringify(procs[0].sent), '[{"cmd":"pause"},{"cmd":"resume"}]');
});

test("a failing transcriber is restarted once, then left stopped while recording goes on", async (t) => {
  const { live, procs, logs } = harness();
  t.after(() => live.stop());
  live.start(["--dir", "d"]);
  procs[0].exit(1);
  await until(() => procs.length === 2);
  assert.equal(JSON.stringify(procs[1].args), '["--dir","d"]');
  procs[1].exit(1);
  await until(() => logs.some((l) => l.includes("stopped")));
  assert.equal(procs.length, 2);
});

test("stopping returns only once the process has exited and starts no restart", async () => {
  const { live, procs } = harness();
  live.start(["--dir", "d"]);
  await live.stop();
  assert.equal(procs[0].cancelled, true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(procs.length, 1);
  assert.equal(live.running(), false);
});

for (const [why, s, model, downloaded, wanted] of [
  ["it is on, online and the model is MLX", {}, "mlx-community/whisper-large-v3-turbo", true, true],
  ["the switch is off", { transcribeDuringCall: false }, "mlx-community/whisper-large-v3-turbo", true, false],
  ["Offline mode is on", { offlineMode: true }, "mlx-community/whisper-large-v3-turbo", true, false],
  ["the model runs on the CPU engine", {}, "ivrit-ai/whisper-large-v3-turbo-ct2", true, false],
  ["the model is not downloaded", {}, "mlx-community/whisper-large-v3-turbo", false, false],
]) {
  test(`transcription during the call is ${wanted ? "wanted" : "not wanted"} when ${why}`, () => {
    assert.equal(
      liveTranscriptionWanted({ transcribeDuringCall: true, offlineMode: false, ...s }, model, downloaded),
      wanted,
    );
  });
}
