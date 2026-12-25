import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { modelEngine } from "../shared/types.ts";
import * as recordingFolder from "./recordingFolder.ts";
import * as ingest from "./ingest.ts";
import * as linking from "./share/linking.ts";
import { createSharing } from "./share/sharing.ts";
import * as standInIndex from "./standInIndex.ts";
import { loadTs } from "./loadTs.mjs";

// Execute the actual IPC handlers with real recording files, replacing only
// Electron and external services so this runs without devices, a GPU or models.
function recordingApp(t, model, settings = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "recording-ipc-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const recordingsDir = path.join(root, "recordings");
  const modelDir = path.join(root, "models", model.replace("/", "__"));
  fs.mkdirSync(modelDir, { recursive: true });
  fs.writeFileSync(path.join(modelDir,
    modelEngine(model) === "mlx" ? "weights.safetensors" : "model.bin"), "");
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({
    recordingsDir, activeModel: model, language: "he", diarize: false,
    offlineMode: true, liveTranscription: true, ...settings,
  }));
  const handlers = new Map();
  const calls = [];
  const events = [];
  const captureStates = [];
  const liveRuns = [];
  const order = [];
  let complete;
  const finished = new Promise((resolve) => { complete = resolve; });
  const mocks = {
    electron: {
      app: { getPath: () => root, on: () => {} },
      ipcMain: { handle: (name, fn) => handlers.set(name, fn), on: () => {} },
    },
    "./audiosetup": { captureMode: () => "loopback" },
    "./tray": { setTrayRecording: () => {}, setTrayCallSilent: () => {} },
    "./captureStatus": { setCaptureRecording: (rec) => captureStates.push(rec) },
    // opens a network listener when a phone is paired; none is in these tests
    "./phoneIpc": { registerPhoneIpc: () => {} },
    "./settingsFile": loadTs("./settingsFile.ts", {}),
    "./powerState": { machineIsHot: async () => false },
    "./liveTranscribe": loadTs("./liveTranscribe.ts", { "../shared/types": { modelEngine } }),
    "./sidecar": { runSidecar: (args, _onEvent, _env, script, interactive) => {
      if (script === "live.py") {
        // the in-call sidecar: stays up until cancelled, then exits like a killed process
        let exit;
        const run = { args, interactive, cancelled: false, sent: [],
          promise: new Promise((resolve) => { exit = resolve; }) };
        run.cancel = () => { run.cancelled = true; setTimeout(() => { order.push("live exited"); exit(143); }, 5); };
        run.send = (m) => run.sent.push(m);
        liveRuns.push(run);
        return run;
      }
      order.push("transcribe started");
      calls.push(args);
      // The batch job must see flushed audio and persisted recording metadata.
      const dir = args[args.indexOf("--dir") + 1];
      assert.equal(fs.readFileSync(path.join(dir, "mic.webm"), "utf8"), "audio");
      assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "meta.json"))).title, "Meeting");
      return { promise: finished };
    } },
    "../shared/types": { modelEngine },
    "./recordingFolder": recordingFolder,
    "./ingest": ingest,
    "./share/linking": linking,
    // no calendar on the test machine: a recording keeps its own key
    "./calendar": { fetchAt: async () => [], fetchUpcoming: async () => ({ status: "ok", events: [] }) },
    // the real sharing logic with no library store: these recordings stay Local
    "./share/ipc": {
      isSharingMode: (v) => ["local", "shared", "both"].includes(v),
      registerShareIpc: (_win, env) => createSharing({
        loadSettings: env.loadSettings, saveSettings: env.saveSettings,
        libraryStore: async () => null, mirrorsDir: path.join(root, "library"),
        trash: async () => {}, appVersion: "test", changed: () => {},
      }),
    },
    "./standInIndex": standInIndex,
  };
  const module = { exports: loadTs("./ipc.ts", mocks) };
  module.exports.registerIpc({
    isDestroyed: () => false, setTitle: () => {}, setProgressBar: () => {},
    webContents: { send: (channel, payload) => events.push({ channel, ...payload }) },
  });
  // the in-call transcriber polls on a timer that would keep the test process alive
  t.after(() => handlers.get("rec:abort")(null, "none"));
  return {
    invoke: (name, ...args) => handlers.get(name)(null, ...args),
    recordingsDir, calls, events, complete, captureStates, liveRuns, order,
  };
}

for (const model of [
  "ivrit-ai/whisper-large-v3-turbo-ct2",
  "mlx-community/ivrit-ai-whisper-large-v3-turbo-mlx",
]) {
  test(`${modelEngine(model)}: recording stays idle until stop starts full batch transcription`, async (t) => {
    const app = recordingApp(t, model);
    const { id } = await app.invoke("rec:begin");
    assert.equal(app.calls.length, 0);
    await app.invoke("rec:append", id, "mic", Buffer.from("audio"));
    const { saved } = await app.invoke("rec:finish", id, {
      title: "Meeting", createdAt: new Date().toISOString(), durationSec: 3, tracks: ["mic"],
    });
    assert.equal(saved.hasTranscript, false);
    assert.equal(app.calls.length, 1);
    assert.equal(app.calls[0][0], "transcribe");
    assert.equal(app.calls[0][app.calls[0].indexOf("--engine") + 1], modelEngine(model));
    assert.equal(fs.existsSync(path.join(app.recordingsDir, id, "live.json")), false);
    // Finishing returns while inference is still pending; late chunks cannot
    // reopen or change the full recording the batch job is reading.
    await app.invoke("rec:append", id, "mic", Buffer.from("late"));
    assert.equal(fs.readFileSync(path.join(app.recordingsDir, id, "mic.webm"), "utf8"), "audio");
    app.complete(0);
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(app.events.some((e) => e.phase === "done" && e.recordingId === id));
  });
}

test("abort deletes the take without starting transcription", async (t) => {
  const app = recordingApp(t, "mlx-community/ivrit-ai-whisper-large-v3-turbo-mlx");
  const { id } = await app.invoke("rec:begin");
  await app.invoke("rec:append", id, "mic", Buffer.from("audio"));
  assert.equal(await app.invoke("rec:abort", id), null);
  assert.equal(fs.existsSync(path.join(app.recordingsDir, id)), false);
  assert.equal(app.calls.length, 0);
});

// Stop and save that cannot write the recording must not leave the app
// recording: it reports the folder still holding the audio and ends the
// recording state, so the recorder can go idle and the next take can start.
test("a save that cannot be written keeps the audio, names its folder and ends recording", async (t) => {
  const app = recordingApp(t, "mlx-community/ivrit-ai-whisper-large-v3-turbo-mlx");
  const { id } = await app.invoke("rec:begin");
  await app.invoke("rec:append", id, "mic", Buffer.from("audio"));
  const take = path.join(app.recordingsDir, id);
  // the track file opens asynchronously; the folder may only lock once the
  // take holds audio, as it does after the first chunk of a real recording
  while (fs.statSync(path.join(take, "mic.webm"), { throwIfNoEntry: false })?.size !== 5)
    await new Promise((resolve) => setTimeout(resolve, 5));
  fs.chmodSync(take, 0o555);
  let result;
  try {
    result = await app.invoke("rec:finish", id, {
      title: "Meeting", createdAt: new Date().toISOString(), durationSec: 3, tracks: ["mic"],
    });
  } finally {
    // after hooks run in order, so the harness would remove root before a later hook unlocked it
    fs.chmodSync(take, 0o755);
  }
  assert.equal(result.saved, undefined);
  assert.equal(result.kept.folder, take);
  assert.equal(result.kept.reason, "permission denied");
  assert.equal(fs.readFileSync(path.join(take, "mic.webm"), "utf8"), "audio");
  assert.deepEqual(app.captureStates, [true, false]);
  assert.equal(app.calls.length, 0);
});

test("capture status follows recording begin and abort", async (t) => {
  const app = recordingApp(t, "mlx-community/ivrit-ai-whisper-large-v3-turbo-mlx");
  const { id } = await app.invoke("rec:begin");
  assert.deepEqual(app.captureStates, [true]);
  await app.invoke("rec:abort", id);
  assert.deepEqual(app.captureStates, [true, false]);
});

test("old settings fields and live preview files do not prevent loading recordings", async (t) => {
  const app = recordingApp(t, "ivrit-ai/whisper-large-v3-turbo-ct2");
  assert.equal((await app.invoke("settings:get")).recordingsDir, app.recordingsDir);
  const dir = path.join(app.recordingsDir, "old-recording");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({
    id: "old-recording", title: "Old meeting", createdAt: "2026-01-01T00:00:00Z",
    durationSec: 1, tracks: ["mic"],
  }));
  fs.writeFileSync(path.join(dir, "live.json"), "legacy preview");
  const recordings = await app.invoke("recordings:list");
  assert.equal(recordings.length, 1);
  assert.equal(recordings[0].title, "Old meeting");
  assert.equal(fs.readFileSync(path.join(dir, "live.json"), "utf8"), "legacy preview");
});

// Source: a display finding from the redesign's proof run - the list row read
// Speaker N where the meeting page read Mic. The list carries what its row
// needs to name the mic track; standInIndex.test.mjs owns how it is read.
test("the recordings list names the track behind a whole-track stand-in", async (t) => {
  const app = recordingApp(t, "mlx-community/ivrit-ai-whisper-large-v3-turbo-mlx");
  const dir = path.join(app.recordingsDir, "2026-12-24T09-14-02");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({
    id: "2026-12-24T09-14-02", title: "Product sync", createdAt: "2026-12-24T09:14:02.000Z",
    durationSec: 22, tracks: ["mic", "system"], attendees: 2,
    speakers: ["Sam Sample", "Speaker 1"], diarization: "ok",
  }));
  fs.writeFileSync(path.join(dir, "transcript.json"), JSON.stringify([
    { start: 0.6, end: 4.9, text: "Thanks for dialing in.", speaker: "Sam Sample", cluster: "speaker_0" },
    { start: 5.4, end: 9.8, text: "Can you say a bit more?", speaker: "Speaker 1", cluster: "mic" },
  ]));
  const [listed] = await app.invoke("recordings:list");
  assert.deepEqual(listed.rosterTracks, { "Speaker 1": "mic" });
});

// Source: task "Import outside audio as a Meeting Scribe recording" - audio the
// Mac did not capture must never label unmatched mic speech with the owner's
// name, while naming by voice (MES-24) stays on for it.
for (const [source, flagged] of [["phone", true], ["import", true], ["mac", false], [undefined, false]]) {
  test(`transcribing a recording whose source is ${source ?? "absent"} ${flagged ? "marks" : "does not mark"} its mic as a room mic`, async (t) => {
    const app = recordingApp(t, "mlx-community/ivrit-ai-whisper-large-v3-turbo-mlx");
    const id = "2026-12-25T08-30-00";
    const dir = path.join(app.recordingsDir, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "mic.webm"), "audio");
    fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({
      id, title: "Meeting", createdAt: "2026-12-25T08:30:00.000Z", durationSec: 60,
      tracks: ["mic"], ...(source ? { source } : {}),
    }));
    void app.invoke("transcribe:start", id);
    assert.equal(app.calls[0].includes("--room-mic"), flagged);
    app.complete(0);
  });
}

// Intent: the call is transcribed while it is recorded and the step after Stop
// reuses that text. Recording stays as it was with the switch off, in Offline
// mode and for models the in-call transcriber was not measured on.
const MLX = "mlx-community/ivrit-ai-whisper-large-v3-turbo-mlx";
const online = { offlineMode: false, transcribeDuringCall: true };

test("a recording with the switch on follows its folder and stops before the step after Stop", async (t) => {
  const app = recordingApp(t, MLX, online);
  const { id } = await app.invoke("rec:begin");
  assert.equal(app.liveRuns.length, 1);
  const [run] = app.liveRuns;
  const dir = path.join(app.recordingsDir, id);
  assert.equal(run.interactive, true);
  assert.equal(run.args[run.args.indexOf("--dir") + 1], dir);
  assert.equal(path.basename(run.args[run.args.indexOf("--model-dir") + 1]), MLX.replace("/", "__"));
  assert.equal(run.args[run.args.indexOf("--language") + 1], "he");
  assert.equal(app.calls.length, 0);

  await app.invoke("rec:append", id, "mic", Buffer.from("audio"));
  await app.invoke("rec:finish", id, {
    title: "Meeting", createdAt: new Date().toISOString(), durationSec: 3, tracks: ["mic"],
  });
  assert.equal(run.cancelled, true);
  // nothing may still append to live.jsonl or hold the GPU when the step after Stop starts
  assert.deepEqual(app.order, ["live exited", "transcribe started"]);
  assert.ok(app.calls[0].includes("--reuse-live"));
});

for (const [why, model, settings] of [
  ["the switch is off", MLX, { ...online, transcribeDuringCall: false }],
  ["Offline mode is on", MLX, { ...online, offlineMode: true }],
  ["the model runs on the CPU engine", "ivrit-ai/whisper-large-v3-turbo-ct2", online],
]) {
  test(`nothing is transcribed during the call when ${why}`, async (t) => {
    const app = recordingApp(t, model, settings);
    const { id } = await app.invoke("rec:begin");
    await app.invoke("rec:append", id, "mic", Buffer.from("audio"));
    await app.invoke("rec:finish", id, {
      title: "Meeting", createdAt: new Date().toISOString(), durationSec: 3, tracks: ["mic"],
    });
    assert.equal(app.liveRuns.length, 0);
    assert.equal(app.calls.length, 1);
  });
}

test("a new recording replaces an in-call transcriber left by a call whose window crashed", async (t) => {
  const app = recordingApp(t, MLX, online);
  await app.invoke("rec:begin");
  await app.invoke("rec:begin");
  assert.equal(app.liveRuns.length, 2);
  assert.equal(app.liveRuns[0].cancelled, true);
  assert.equal(app.liveRuns[1].cancelled, false);
});

test("a model that is not downloaded gets no transcription during the call", async (t) => {
  const app = recordingApp(t, MLX, { ...online, language: "en", modelMap: { en: "mlx-community/not-downloaded" } });
  await app.invoke("rec:begin");
  assert.equal(app.liveRuns.length, 0);
});

test("discarding a recording ends the in-call transcriber and deletes the take", async (t) => {
  const app = recordingApp(t, MLX, online);
  const { id } = await app.invoke("rec:begin");
  await app.invoke("rec:append", id, "mic", Buffer.from("audio"));
  fs.writeFileSync(path.join(app.recordingsDir, id, "live.jsonl"), "{}\n");
  await app.invoke("rec:abort", id);
  assert.equal(app.liveRuns[0].cancelled, true);
  assert.equal(fs.existsSync(path.join(app.recordingsDir, id)), false);
  assert.equal(app.calls.length, 0);
});

test("turning Offline mode on during a call stops the in-call transcriber but not the recording", async (t) => {
  const app = recordingApp(t, MLX, online);
  const { id } = await app.invoke("rec:begin");
  await app.invoke("settings:set", { offlineMode: true });
  assert.equal(app.liveRuns[0].cancelled, true);
  await app.invoke("rec:append", id, "mic", Buffer.from("audio"));
  await app.invoke("rec:finish", id, {
    title: "Meeting", createdAt: new Date().toISOString(), durationSec: 3, tracks: ["mic"],
  });
  assert.equal(fs.readFileSync(path.join(app.recordingsDir, id, "mic.webm"), "utf8"), "audio");
});

test("Re-transcribe never takes text from a call", async (t) => {
  const app = recordingApp(t, MLX);
  const id = "2026-12-25T09-00-00";
  const dir = path.join(app.recordingsDir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "mic.webm"), "audio");
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({
    id, title: "Meeting", createdAt: "2026-12-25T09:00:00.000Z", durationSec: 60, tracks: ["mic"],
  }));
  void app.invoke("transcribe:start", id);
  assert.equal(app.calls[0].includes("--reuse-live"), false);
  app.complete(0);
});
