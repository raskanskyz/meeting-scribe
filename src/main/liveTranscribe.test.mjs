import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { modelEngine } from "../shared/types.ts";
import { loadTs } from "./loadTs.mjs";

const { createLiveTranscriber, liveTranscriptionWanted } = loadTs("./liveTranscribe.ts", {
  "../shared/types": { modelEngine },
});

// Intent: the in-call transcriber waits while the Mac is hot, gets one restart if
// it fails, never takes the recording down with it and never holds up Stop.
const until = async (cond) => {
  for (let i = 0; i < 1000 && !cond(); i++) await new Promise((r) => setTimeout(r, 2));
  assert.ok(cond(), "condition not reached");
};

function harness(extra = {}) {
  const procs = [];
  const logs = [];
  const state = { hot: false };
  const live = createLiveTranscriber({
    spawn: (args, onEvent) => {
      let exit;
      const proc = { args, onEvent, sent: [], cancelled: false, promise: new Promise((r) => { exit = r; }) };
      proc.exit = exit;
      proc.cancel = () => { proc.cancelled = true; exit(143); };
      proc.kill = () => { proc.killed = true; };
      proc.send = (m) => proc.sent.push(m);
      procs.push(proc);
      return proc;
    },
    hot: async () => state.hot,
    log: (m) => logs.push(m),
    pollMs: 5,
    ...extra,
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

test("a transcriber that ignores SIGTERM is killed and stopping still returns", async () => {
  // a real child that ignores SIGTERM, as a sidecar wedged in a GPU call would
  const child = spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{});setInterval(()=>{},1000);console.log('up')"], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((r) => child.stdout.once("data", r));
  const promise = new Promise((r) => child.on("close", (code, signal) => r(signal ?? code)));
  const live = createLiveTranscriber({
    spawn: () => ({
      promise,
      cancel: () => child.kill("SIGTERM"),
      kill: () => child.kill("SIGKILL"),
      send: () => {},
    }),
    hot: async () => false,
    log: () => {},
    pollMs: 1000,
    stopWaitMs: 200,
  });
  live.start(["--dir", "d"]);
  const t0 = Date.now();
  await live.stop();
  assert.equal(await promise, "SIGKILL");
  assert.ok(Date.now() - t0 >= 200 && Date.now() - t0 < 3000);
});

test("stopping logs no error for the exit its own SIGTERM causes", async () => {
  const { live, procs, logs } = harness();
  live.start(["--dir", "d"]);
  const stopped = live.stop();
  procs[0].onEvent({ type: "error", message: "exit 143" });
  await stopped;
  assert.deepEqual(logs, []);
});

test("an error the transcriber reports while it runs is logged", async (t) => {
  const { live, procs, logs } = harness();
  t.after(() => live.stop());
  live.start(["--dir", "d"]);
  procs[0].onEvent({ type: "error", message: "decode failed" });
  assert.deepEqual(logs, ["live transcription: decode failed"]);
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

test("an in-call question takes its own snapshot and a cancelled request is rejected", async (t) => {
  // The recording-chat plan requires each question to use its own call-so-far snapshot.
  const { live, procs } = harness();
  t.after(() => live.stop());
  live.start(["--dir", "d"]);
  const controller = new AbortController();
  const cancelled = live.snapshot(controller.signal);
  const current = live.snapshot();
  const [first, second] = procs[0].sent.filter((message) => message.cmd === "snapshot");
  assert.notEqual(first.id, second.id);
  controller.abort();
  await assert.rejects(cancelled, /cancelled/);
  procs[0].onEvent({ type: "snapshot", id: first.id, segments: [] });
  procs[0].onEvent({ type: "snapshot", id: second.id, segments: [
    { start: 66.81, end: 74.2, speaker: "Call audio", text: "Right okay um this is our second meeting" },
  ] });
  assert.equal((await current)[0].start, 66.81);
});
