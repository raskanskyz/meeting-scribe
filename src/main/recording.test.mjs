import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import jpegJs from "jpeg-js";
import * as shared from "../shared/types.ts";
import { modelEngine } from "../shared/types.ts";
import * as actionItems from "./actionItems.ts";
import * as ask from "./ask.ts";
import * as chat from "./chat.ts";
import * as notesPrompt from "./notesPrompt.ts";
import * as recordingFolder from "./recordingFolder.ts";
import * as screenPrompt from "./screenPrompt.ts";
import * as transcript from "./transcript.ts";
import * as ingest from "./ingest.ts";
import * as linking from "./share/linking.ts";
import { createSharing } from "./share/sharing.ts";
import * as standInIndex from "./standInIndex.ts";
import * as notes from "./notes.ts";
import { loadTs } from "./loadTs.mjs";

// the first bytes of a mic track this app recorded, and a run from later in it
const MIC_CHUNK = Buffer.from(
  "1a45dfa39f4286810142f7810142f2810442f381084282847765626d428781044285810218538067",
  "hex",
);
const LATE_CHUNK = Buffer.from(
  "322c754dff163a2a754a02f29ab4c44c44c44c44c44c43d0",
  "hex",
);
// the app's icon scaled to 8x8 and saved as a JPEG by macOS's sips
const STILL = fs.readFileSync(
  new URL("../../tests/fixtures/marker-still.jpg", import.meta.url),
);

// Execute the actual IPC handlers with real recording files, replacing only
// Electron and external services so this runs without devices, a GPU or models.
// `parts` swaps in what one test needs to steer: `notes` (the notes module over
// a disk the test slows down), `ai` (an AI tool from aiTool, with the summary
// and Ask code itself around it) and `globals` (ipc.ts's timers).
function recordingApp(t, model, settings = {}, parts = {}) {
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
  const hooks = new Map();
  // The handlers write audio without waiting for the disk, so a test that
  // reads a track back first has to see every stream they opened finish.
  const streams = [];
  const trackedFs = {
    ...fs,
    createWriteStream: (...args) => {
      const ws = fs.createWriteStream(...args);
      streams.push(ws);
      return ws;
    },
  };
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
      // the Trash is a folder of the test's own
      shell: { trashItem: async (dir) => {
        fs.mkdirSync(path.join(root, "Trash"), { recursive: true });
        fs.renameSync(dir, path.join(root, "Trash", path.basename(dir)));
      } },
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
        const run = { args, interactive, onEvent: _onEvent, cancelled: false, sent: [],
          promise: new Promise((resolve) => { exit = resolve; }) };
        run.cancel = () => { run.cancelled = true; setTimeout(() => { order.push("live exited"); exit(143); }, 5); };
        run.send = (m) => {
          run.sent.push(m);
          if (m.cmd === "snapshot") parts.onSnapshot?.();
          if (m.cmd === "snapshot" && parts.snapshot)
            queueMicrotask(() => _onEvent({ type: "snapshot", id: m.id, segments: parts.snapshot }));
        };
        liveRuns.push(run);
        return run;
      }
      order.push("transcribe started");
      calls.push(args);
      // The batch job must see flushed audio and persisted recording metadata.
      const dir = args[args.indexOf("--dir") + 1];
      assert.deepEqual(fs.readFileSync(path.join(dir, "mic.webm")), MIC_CHUNK);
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
    // the real module: it only reads and writes the recording's folder
    "./notes": parts.notes ?? notes,
    "node:fs": trackedFs,
    ...(parts.ai ? {
      "./providers": {
        selected: () => ({ provider: parts.ai.provider, override: "", model: "" }),
        detect: async () => "/Users/dana/.local/bin/claude",
      },
      "./summarize": loadTs("./summarize.ts", {
        "./transcript": transcript, "./screenPrompt": screenPrompt, "./notesPrompt": notesPrompt,
      }),
      "./screenContext": loadTs("./screenContext.ts", {
        "./notesPrompt": notesPrompt,
        "./sidecar": { ocrSidecar: () => "ocr-sidecar" },
        // the text recognizer is a program main runs with the pictures' paths
        "node:child_process": { execFile: (_bin, files, _opts, done) => parts.ai.readText(files)
          .then((rows) => done(null, { stdout: JSON.stringify(rows) }), done) },
      }),
      "./ask": ask,
      "./chat": chat,
      "./actionItems": actionItems,
    } : {}),
  };
  // The modules around ipc.ts are loaded here, outside its own context, and
  // tell an error by `instanceof Error`; in the app they share one Error.
  const module = { exports: loadTs("./ipc.ts", mocks, { Error, ...parts.globals }) };
  module.exports.registerIpc({
    isDestroyed: () => false, setTitle: () => {}, setProgressBar: () => {},
    webContents: {
      send: (channel, payload) => events.push({ channel, ...payload }),
      on: (name, fn) => hooks.set(name, fn),
    },
  });
  // the in-call transcriber polls on a timer that would keep the test process alive
  t.after(() => handlers.get("rec:abort")(null, "none"));
  return {
    invoke: (name, ...args) => handlers.get(name)(null, ...args),
    // a key press as Electron hands it to the window; true when the app took it
    press: (input) => {
      let taken = false;
      hooks.get("before-input-event")(
        { preventDefault: () => { taken = true; } },
        { type: "keyDown", control: false, alt: false, shift: false, isAutoRepeat: false, ...input },
      );
      return taken;
    },
    written: () => Promise.all(streams.map((ws) => ws.writableFinished
      ? null : new Promise((resolve) => ws.end(resolve)))),
    recordingsDir, calls, events, complete, captureStates, liveRuns, order,
  };
}

// Intent: where the call is not transcribed as it is recorded (these run in
// Offline mode), nothing is transcribed while recording, and Stop starts one
// batch job over the finished files.
for (const model of [
  "ivrit-ai/whisper-large-v3-turbo-ct2",
  "mlx-community/ivrit-ai-whisper-large-v3-turbo-mlx",
]) {
  test(`${modelEngine(model)}: recording stays idle until stop starts full batch transcription`, async (t) => {
    const app = recordingApp(t, model);
    const { id } = await app.invoke("rec:begin");
    assert.equal(app.calls.length, 0);
    await app.invoke("rec:append", id, "mic", MIC_CHUNK);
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
    await app.invoke("rec:append", id, "mic", LATE_CHUNK);
    await app.written();
    assert.deepEqual(fs.readFileSync(path.join(app.recordingsDir, id, "mic.webm")), MIC_CHUNK);
    app.complete(0);
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(app.events.some((e) => e.phase === "done" && e.recordingId === id));
  });
}

// Intent: Discard on the recording page stops without saving and deletes the
// recording.
test("abort deletes the take without starting transcription", async (t) => {
  const app = recordingApp(t, "mlx-community/ivrit-ai-whisper-large-v3-turbo-mlx");
  const { id } = await app.invoke("rec:begin");
  await app.invoke("rec:append", id, "mic", MIC_CHUNK);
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
  await app.invoke("rec:append", id, "mic", MIC_CHUNK);
  const take = path.join(app.recordingsDir, id);
  // the track file opens asynchronously; the folder may only lock once the
  // take holds audio, as it does after the first chunk of a real recording
  while (fs.statSync(path.join(take, "mic.webm"), { throwIfNoEntry: false })?.size !== MIC_CHUNK.length)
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
  assert.deepEqual(fs.readFileSync(path.join(take, "mic.webm")), MIC_CHUNK);
  assert.deepEqual(app.captureStates, [true, false]);
  assert.equal(app.calls.length, 0);
});

// Intent: the request for a read-only capture status other local apps can
// read, which says whether a recording is in progress.
test("capture status follows recording begin and abort", async (t) => {
  const app = recordingApp(t, "mlx-community/ivrit-ai-whisper-large-v3-turbo-mlx");
  const { id } = await app.invoke("rec:begin");
  assert.deepEqual(app.captureStates, [true]);
  await app.invoke("rec:abort", id);
  assert.deepEqual(app.captureStates, [true, false]);
});

// Intent: meetings recorded under the app's earlier live preview, with that
// preview's settings field and files, still open.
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

// The typed mark protects a name from a better match. Without it Re-identify
// still keeps a name when nothing matches, but a match replaces it.
test("renaming a speaker marks the name as typed, and a numbered label is not one", async (t) => {
  const app = recordingApp(t, "mlx-community/ivrit-ai-whisper-large-v3-turbo-mlx");
  const id = "2026-12-24T11-00-00";
  const dir = path.join(app.recordingsDir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "speakers.json"), JSON.stringify([
    { cluster: "SPEAKER_00", name: "Speaker 1", matched: false, embedding: [] },
  ]));
  const saved = () => JSON.parse(fs.readFileSync(path.join(dir, "speakers.json"), "utf8"))[0];
  await app.invoke("speakers:rename", id, "SPEAKER_00", "Jordan Lee");
  assert.equal(saved().typed, true);
  await app.invoke("speakers:rename", id, "SPEAKER_00", "Speaker 2");
  assert.equal(saved().typed, false);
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
    fs.writeFileSync(path.join(dir, "mic.webm"), MIC_CHUNK);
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

  await app.invoke("rec:append", id, "mic", MIC_CHUNK);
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
    await app.invoke("rec:append", id, "mic", MIC_CHUNK);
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
  await app.invoke("rec:append", id, "mic", MIC_CHUNK);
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
  await app.invoke("rec:append", id, "mic", MIC_CHUNK);
  await app.invoke("rec:finish", id, {
    title: "Meeting", createdAt: new Date().toISOString(), durationSec: 3, tracks: ["mic"],
  });
  assert.deepEqual(fs.readFileSync(path.join(app.recordingsDir, id, "mic.webm")), MIC_CHUNK);
});

test("Re-transcribe never takes text from a call", async (t) => {
  const app = recordingApp(t, MLX);
  const id = "2026-12-25T09-00-00";
  const dir = path.join(app.recordingsDir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "mic.webm"), MIC_CHUNK);
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({
    id, title: "Meeting", createdAt: "2026-12-25T09:00:00.000Z", durationSec: 60, tracks: ["mic"],
  }));
  void app.invoke("transcribe:start", id);
  assert.equal(app.calls[0].includes("--reuse-live"), false);
  app.complete(0);
});

// Intent, from the request for notes and markers while recording: notes,
// markers and stills are saved in the meeting's folder; discarding a recording
// deletes its stills; and a still is a picture of someone's screen, so one that
// arrives after its recording ended is not written anywhere.
test("notes and a marker's still are saved in the folder of the recording in progress, and only there", async (t) => {
  const app = recordingApp(t, "mlx-community/ivrit-ai-whisper-large-v3-turbo-mlx");
  const { id } = await app.invoke("rec:begin");
  const dir = path.join(app.recordingsDir, id);
  await app.invoke("rec:append", id, "mic", MIC_CHUNK);
  await app.invoke("rec:notes", id, {
    notes: "Ask Omar which tier the pilot customers are on.",
    markers: [{ id: 1, t: 65, note: "Pricing slide" }, { id: 2, t: 187.3, note: "" }],
  });
  assert.equal(await app.invoke("rec:still", id, 1, STILL.buffer.slice(STILL.byteOffset, STILL.byteOffset + STILL.byteLength)), "marker-01.jpg");
  // nothing is recording under this name, so nothing is created for it
  assert.equal(await app.invoke("rec:notes", "2026-01-01T00-00-00", { notes: "x" }), null);
  assert.equal(fs.existsSync(path.join(app.recordingsDir, "2026-01-01T00-00-00")), false);

  await app.invoke("rec:finish", id, {
    title: "Meeting", createdAt: new Date().toISOString(), durationSec: 200, tracks: ["mic"],
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "notes.json"), "utf8")), {
    notes: "Ask Omar which tier the pilot customers are on.",
    markers: [
      { id: 1, t: 65, note: "Pricing slide", still: "marker-01.jpg" },
      { id: 2, t: 187.3, note: "" },
    ],
  });
  assert.deepEqual(fs.readFileSync(path.join(dir, "marker-01.jpg")), STILL);
  // the recording has ended: a still that arrives now is dropped
  assert.equal(await app.invoke("rec:still", id, 2, STILL.buffer.slice(STILL.byteOffset, STILL.byteOffset + STILL.byteLength)), null);
  assert.equal(fs.existsSync(path.join(dir, "marker-02.jpg")), false);
});

test("discarding a recording deletes its notes and stills with it", async (t) => {
  const app = recordingApp(t, "mlx-community/ivrit-ai-whisper-large-v3-turbo-mlx");
  const { id } = await app.invoke("rec:begin");
  await app.invoke("rec:notes", id, { markers: [{ id: 1, t: 65, note: "Pricing slide" }] });
  // not awaited, as when Discard is pressed while a still is on its way
  const still = app.invoke("rec:still", id, 1, STILL.buffer.slice(STILL.byteOffset, STILL.byteOffset + STILL.byteLength));
  await app.invoke("rec:abort", id);
  await still;
  assert.equal(fs.existsSync(path.join(app.recordingsDir, id)), false);
});

// Intent: the approved design's Add marker control carries the key ⌘M. The
// same key minimizes a Mac window, so the app takes it only while it records.
test("⌘M flags a moment while recording, and is left to macOS otherwise", async (t) => {
  const app = recordingApp(t, "mlx-community/ivrit-ai-whisper-large-v3-turbo-mlx");
  const markerKeys = () => app.events.filter((e) => e.channel === "rec:markerKey").length;
  assert.equal(app.press({ key: "m", meta: true }), false);
  assert.equal(markerKeys(), 0);

  const { id } = await app.invoke("rec:begin");
  assert.equal(app.press({ key: "m", meta: true }), true);
  assert.equal(markerKeys(), 1);
  // a held key is one marker, and typing an m in the notes is not a marker
  assert.equal(app.press({ key: "m", meta: true, isAutoRepeat: true }), true);
  assert.equal(app.press({ key: "m", meta: false }), false);
  assert.equal(markerKeys(), 1);

  await app.invoke("rec:abort", id);
  assert.equal(app.press({ key: "m", meta: true }), false);
  assert.equal(markerKeys(), 1);
});

const bytes = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);

// the files a write goes to before it takes its final name
const STILL_BYTES = ".jpg.tmp";
const NOTES_TEXT = "notes.json.tmp";

/**
 * The notes module over a disk that does not take one kind of write until the
 * test lets it, a still's bytes or the text of notes.json: `held` lists the
 * writes waiting, and `holding` resolves when the first one is.
 */
function slowDisk(kind) {
  const held = [];
  let seen;
  const holding = new Promise((resolve) => { seen = resolve; });
  const fsp = {
    ...fs.promises,
    writeFile: (file, data) => {
      if (!String(file).endsWith(kind)) return fs.promises.writeFile(file, data);
      return new Promise((resolve, reject) => {
        held.push(() => fs.promises.writeFile(file, data).then(resolve, reject));
        seen();
      });
    },
  };
  return {
    held, holding,
    notes: loadTs("./notes.ts", { "../shared/types.ts": shared, "node:fs/promises": fsp, "jpeg-js": jpegJs }),
  };
}

// Intent, from the request for notes and markers while recording: "Nothing
// here may pause or stall a recording or lose audio." A still the disk is slow
// to take must not hold up Stop or Discard.
test("a still the disk has not taken yet does not hold up the last notes or Stop", { timeout: 20_000 }, async (t) => {
  const disk = slowDisk(STILL_BYTES);
  const app = recordingApp(t, MLX, {}, { notes: disk.notes });
  const { id } = await app.invoke("rec:begin");
  const dir = path.join(app.recordingsDir, id);
  const stored = () => JSON.parse(fs.readFileSync(path.join(dir, "notes.json"), "utf8"));
  await app.invoke("rec:append", id, "mic", MIC_CHUNK);
  await app.invoke("rec:notes", id, { markers: [{ id: 1, t: 65, note: "" }] });
  const still = app.invoke("rec:still", id, 1, bytes(STILL));
  await disk.holding;

  // what the recording page sends at Stop: the last typing, then the finish
  await app.invoke("rec:notes", id, {
    notes: "Ask Omar which tier the pilot customers are on.",
    markers: [{ id: 1, t: 65, note: "Pricing slide" }],
  });
  const { saved } = await app.invoke("rec:finish", id, {
    title: "Meeting", createdAt: new Date().toISOString(), durationSec: 200, tracks: ["mic"],
  });
  assert.equal(saved.id, id);
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0][0], "transcribe");
  assert.deepEqual(stored(), {
    notes: "Ask Omar which tier the pilot customers are on.",
    markers: [{ id: 1, t: 65, note: "Pricing slide" }],
  });

  // the disk takes the still after all: it joins the meeting
  disk.held[0]();
  assert.equal(await still, "marker-01.jpg");
  assert.deepEqual(stored().markers, [{ id: 1, t: 65, note: "Pricing slide", still: "marker-01.jpg" }]);
  assert.deepEqual(fs.readFileSync(path.join(dir, "marker-01.jpg")), STILL);
});

test("Discard deletes the take although the disk never takes a still", { timeout: 20_000 }, async (t) => {
  const disk = slowDisk(STILL_BYTES);
  // Discard gives a still's write a limited wait; here that wait is over at once
  const app = recordingApp(t, MLX, {}, {
    notes: disk.notes,
    globals: { setTimeout: (fn) => setTimeout(fn, 0) },
  });
  const { id } = await app.invoke("rec:begin");
  await app.invoke("rec:append", id, "mic", MIC_CHUNK);
  await app.invoke("rec:notes", id, { markers: [{ id: 1, t: 65, note: "Pricing slide" }] });
  const still = app.invoke("rec:still", id, 1, bytes(STILL));
  await disk.holding;

  assert.equal(await app.invoke("rec:abort", id), null);
  assert.equal(fs.existsSync(path.join(app.recordingsDir, id)), false);
  // the write ends later, when the folder is gone: nothing is put back
  disk.held[0]();
  await assert.rejects(still, { code: "ENOENT" });
  assert.equal(fs.existsSync(path.join(app.recordingsDir, id)), false);
});

// Intent, from the review of the same request: Stop and Discard must not wait
// on the notes file either. The recording page stops waiting for its last save
// after two seconds and asks to finish; the write itself may still be stuck.
test("notes the disk has not taken yet do not hold up Stop", { timeout: 20_000 }, async (t) => {
  const disk = slowDisk(NOTES_TEXT);
  const app = recordingApp(t, MLX, {}, { notes: disk.notes });
  const { id } = await app.invoke("rec:begin");
  const dir = path.join(app.recordingsDir, id);
  await app.invoke("rec:append", id, "mic", MIC_CHUNK);
  const last = {
    notes: "Ask Omar which tier the pilot customers are on.",
    markers: [{ id: 1, t: 65, note: "Pricing slide" }],
  };
  const save = app.invoke("rec:notes", id, last);
  await disk.holding;

  const { saved } = await app.invoke("rec:finish", id, {
    title: "Meeting", createdAt: new Date().toISOString(), durationSec: 200, tracks: ["mic"],
  });
  assert.equal(saved.id, id);
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0][0], "transcribe");
  assert.equal(fs.existsSync(path.join(dir, "notes.json")), false);

  // the disk takes the notes after all: they join the meeting
  disk.held[0]();
  await save;
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "notes.json"), "utf8")), last);
});

test("Discard deletes the take although the disk never takes the notes", { timeout: 20_000 }, async (t) => {
  const disk = slowDisk(NOTES_TEXT);
  // Discard gives writes in progress a limited wait; here that wait is over at once
  const app = recordingApp(t, MLX, {}, {
    notes: disk.notes,
    globals: { setTimeout: (fn) => setTimeout(fn, 0) },
  });
  const { id } = await app.invoke("rec:begin");
  await app.invoke("rec:append", id, "mic", MIC_CHUNK);
  const save = app.invoke("rec:notes", id, { markers: [{ id: 1, t: 65, note: "Pricing slide" }] });
  await disk.holding;

  assert.equal(await app.invoke("rec:abort", id), null);
  assert.equal(fs.existsSync(path.join(app.recordingsDir, id)), false);
  // the write ends later, when the folder is gone: nothing is put back
  disk.held[0]();
  await assert.rejects(save, { code: "ENOENT" });
  assert.equal(fs.existsSync(path.join(app.recordingsDir, id)), false);
});

/**
 * An AI tool and the on-device text recognizer as main runs them. `starts`
 * lists every start of the tool; `onStart` is what a start does: it returns
 * the tool's reply, throws its failure, or waits on something the test holds.
 * `whileReading` runs while the text of the stills is being recognized.
 */
function aiTool(onStart, whileReading = async () => {}) {
  const starts = [];
  const read = [];
  return {
    starts, read,
    provider: {
      id: "claude", name: "Claude Code", installUrl: "https://claude.com/claude-code",
      binaryName: "claude", candidatePaths: [], defaultModel: "", supportsImages: true,
      imageHint: "View each image with the Read tool.",
      run: async (bin, prompt, opts) => {
        starts.push({ bin, prompt, opts });
        return onStart(opts);
      },
    },
    readText: async (files) => {
      read.push(files);
      await whileReading();
      return files.map((file) => ({ file, text: "notarytool submit\nError: HTTP status code: 401." }));
    },
  };
}

const TRANSCRIPT = [
  { start: 7.61, end: 10.15, text: "Jordan, where are we on the installer?", speaker: "Dana Levi", cluster: "mic:0" },
  { start: 10.5, end: 14.87, text: "The installer builds fine, but the signing step failed twice last night.", speaker: "Jordan Lee", cluster: "system:0" },
  { start: 41.05, end: 45.35, text: "Agreed. Let's ship on Thursday the twelfth instead of Tuesday.", speaker: "Dana Levi", cluster: "mic:0" },
];

// A finished meeting as its folder holds it: transcribed, with a note and one
// marker with its still.
function finishedMeeting(app) {
  const id = "2026-12-21T10-02-41";
  const dir = path.join(app.recordingsDir, id);
  fs.mkdirSync(dir, { recursive: true });
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  write("meta.json", {
    id, title: "Atlas 2.4 launch readiness", createdAt: "2026-12-21T10:02:41.000Z",
    durationSec: 136, tracks: ["mic"], hasTranscript: true, speakers: ["Dana Levi", "Jordan Lee"],
  });
  write("transcript.json", TRANSCRIPT);
  write("notes.json", {
    notes: "Ask Jordan who holds the signing certificate.",
    markers: [{ id: 1, t: 12.4, note: "Signing failure", still: "marker-01.jpg" }],
  });
  fs.writeFileSync(path.join(dir, "marker-01.jpg"), STILL);
  return { id, dir };
}
// a summary as the AI tool returns it
const SUMMARY_REPLY = JSON.stringify({
  executiveSummary: "The launch moves to Thursday the twelfth because signing failed twice.",
  actionItems: [{ owner: "Jordan Lee", text: "Find out who holds the signing certificate" }],
  keyDecisions: ["Ship on Thursday the twelfth instead of Tuesday"],
  openQuestions: [],
});
const OFFLINE_ON = "Offline mode is on (Settings) - AI polish and summaries are disabled.";

// Intent, from the same request: "In Offline mode stills are saved and nothing
// is sent." A summary reads its stills for a while and may try twice; Offline
// mode switched on at either point must keep the AI tool from being started.
test("Offline mode switched on while a summary's stills are read starts no AI tool", async (t) => {
  const tool = aiTool(() => SUMMARY_REPLY, () => app.invoke("settings:set", { offlineMode: true }));
  const app = recordingApp(t, MLX, { offlineMode: false }, { ai: tool });
  const { id } = finishedMeeting(app);
  assert.equal((await app.invoke("summary:generate", id)).error, OFFLINE_ON);
  assert.equal(tool.read.length, 1);
  assert.equal(tool.starts.length, 0);
});

test("Offline mode switched on during a summary's failed try with stills does not start the AI tool again", async (t) => {
  const tool = aiTool(async () => {
    await app.invoke("settings:set", { offlineMode: true });
    throw new Error("Could not process image");
  });
  const app = recordingApp(t, MLX, { offlineMode: false }, { ai: tool });
  const { id } = finishedMeeting(app);
  assert.equal((await app.invoke("summary:generate", id)).error, OFFLINE_ON);
  assert.equal(tool.starts.length, 1);
  assert.equal(tool.starts[0].opts.images.files.length, 1);
});

// Intent, from the same request: "Deleting a meeting deletes its stills." A
// summary or a question in progress holds a copy of them for the AI tool.
const JOBS = [
  ["a summary", (app, id) => app.invoke("summary:generate", id)],
  ["a question", (app, id) => app.invoke("ask:question", id, "What failed where I marked the signing step?")],
];
for (const [job, start] of JOBS) {
  test(`deleting a meeting removes the copy of its stills that ${job} in progress holds`, { timeout: 20_000 }, async (t) => {
    let started;
    const running = new Promise((resolve) => { started = resolve; });
    let finish;
    const tool = aiTool(() => new Promise((resolve) => {
      finish = () => resolve(SUMMARY_REPLY);
      started();
    }));
    const app = recordingApp(t, MLX, { offlineMode: false }, { ai: tool });
    const { id, dir } = finishedMeeting(app);
    const done = start(app, id);
    await running;
    const copy = tool.starts[0].opts.images;
    assert.deepEqual(copy.files.map((f) => path.basename(f)), ["marker-01.jpg"]);
    assert.deepEqual(fs.readFileSync(copy.files[0]), STILL);

    await app.invoke("recordings:delete", id);
    assert.equal(fs.existsSync(dir), false);
    assert.equal(fs.existsSync(copy.dir), false);
    finish();
    await done;
  });
}

// Intent, from the review of the same request: once a meeting is deleted,
// nothing of it is sent any more - not by a summary or a question that was
// still reading its stills, and not by the second try after a failed one.
const MEETING_GONE = "This meeting is no longer on this Mac, so work on it stopped and nothing more was sent to the AI tool.";
for (const [job, start] of JOBS) {
  test(`${job} whose meeting is deleted while its stills are read starts no AI tool`, async (t) => {
    const tool = aiTool(() => SUMMARY_REPLY, () => app.invoke("recordings:delete", id));
    const app = recordingApp(t, MLX, { offlineMode: false }, { ai: tool });
    const { id } = finishedMeeting(app);
    assert.equal((await start(app, id)).error, MEETING_GONE);
    assert.equal(tool.read.length, 1);
    assert.equal(tool.starts.length, 0);
  });

  test(`${job} whose meeting is deleted during a failed try with stills does not start the AI tool again`, async (t) => {
    const tool = aiTool(async () => {
      await app.invoke("recordings:delete", id);
      throw new Error("Could not process image");
    });
    const app = recordingApp(t, MLX, { offlineMode: false }, { ai: tool });
    const { id } = finishedMeeting(app);
    assert.equal((await start(app, id)).error, MEETING_GONE);
    assert.equal(tool.starts.length, 1);
    assert.equal(tool.starts[0].opts.images.files.length, 1);
  });
}

// Intent, decided for the same request: a summary waits briefly for a marker's
// still that is still being saved, and says when one missed it; making the
// summary again then uses the still.
/**
 * A recorded and transcribed meeting with two markers: the still of the first
 * is one the disk has not taken yet, the second was pressed without a screen
 * recording and has none.
 */
async function meetingWithStillOnItsWay(t, parts = {}) {
  const disk = slowDisk(STILL_BYTES);
  const tool = aiTool(() => SUMMARY_REPLY);
  const app = recordingApp(t, MLX, { offlineMode: false }, { notes: disk.notes, ai: tool, ...parts });
  const { id } = await app.invoke("rec:begin");
  const dir = path.join(app.recordingsDir, id);
  await app.invoke("rec:append", id, "mic", MIC_CHUNK);
  await app.invoke("rec:notes", id, { markers: [
    { id: 1, t: 12.4, note: "Signing failure" },
    { id: 2, t: 41.3, note: "New ship date" },
  ] });
  const still = app.invoke("rec:still", id, 1, bytes(STILL));
  await disk.holding;
  await app.invoke("rec:finish", id, {
    title: "Meeting", createdAt: "2026-12-21T10:02:41.000Z", durationSec: 136, tracks: ["mic"],
  });
  fs.writeFileSync(path.join(dir, "transcript.json"), JSON.stringify(TRANSCRIPT));
  const saved = () => JSON.parse(fs.readFileSync(path.join(dir, "summary.json"), "utf8"));
  return { app, tool, disk, id, still, saved };
}

test("a summary waits for a still the disk takes a moment later, and uses it", { timeout: 20_000 }, async (t) => {
  const m = await meetingWithStillOnItsWay(t);
  const summary = m.app.invoke("summary:generate", m.id);
  // the disk takes the still 200 ms into the summary's wait of five seconds
  setTimeout(m.disk.held[0], 200);
  const { summary: made } = await summary;
  assert.equal(m.tool.starts.length, 1);
  assert.equal(m.tool.starts[0].opts.images.files.length, 1);
  assert.equal("stillsMissed" in made, false);
  assert.equal("stillsMissed" in m.saved(), false);
});

test("a summary made while the disk still holds a still goes without it and says so, and the next one uses it", { timeout: 20_000 }, async (t) => {
  // the summary's wait for the still is over at once
  const m = await meetingWithStillOnItsWay(t, { globals: { setTimeout: (fn) => setTimeout(fn, 0) } });
  const { summary: first } = await m.app.invoke("summary:generate", m.id);
  // the marker that never had a still is not one that missed the summary
  assert.equal(first.stillsMissed, 1);
  assert.equal(m.saved().stillsMissed, 1);
  assert.equal(m.tool.starts.length, 1);
  assert.equal(m.tool.starts[0].opts.images, undefined);
  assert.match(m.tool.starts[0].prompt, /Signing failure/);

  // the disk takes the still after all
  m.disk.held[0]();
  assert.equal(await m.still, "marker-01.jpg");
  const { summary: second } = await m.app.invoke("summary:generate", m.id);
  assert.equal(m.tool.starts[1].opts.images.files.length, 1);
  assert.equal("stillsMissed" in second, false);
  assert.equal("stillsMissed" in m.saved(), false);
});

test("recording questions carry the call and notes, then save the conversation", async (t) => {
  // The accepted recording-chat plan requires the call so far, notes and prior turns.
  const { reference } = JSON.parse(fs.readFileSync(new URL("./share/fixtures/ami/ES2004b.json", import.meta.url)));
  const snapshot = reference.slice(7, 9).map((row) => ({ ...row, speaker: "Call audio" }));
  const tool = aiTool(() => "The second meeting begins with an agenda [L0].");
  const app = recordingApp(t, MLX, online, { ai: tool, snapshot });
  const { id } = await app.invoke("rec:begin");
  await app.invoke("rec:notes", id, { notes: "Check the agenda", markers: [{ id: 1, t: 67, note: "Agenda" }] });
  await app.invoke("rec:still", id, 1, STILL);
  const first = await app.invoke("ask:question", id, "What meeting is this?", { title: "Remote control design", elapsed: 80 });
  assert.ok(first.answer);
  assert.match(tool.starts[0].prompt, /RIGHT OKAY UM THIS IS OUR SECOND MEETING/);
  assert.match(tool.starts[0].prompt, /Check the agenda/);
  assert.match(tool.starts[0].prompt, /Call audio/);
  assert.equal(tool.starts[0].opts.images.files.length, 1);
  assert.match(tool.starts[0].prompt, /Agenda/);
  const second = await app.invoke("ask:question", id, "What came next?", { title: "Remote control design", elapsed: 90 });
  assert.ok(second.answer);
  assert.match(tool.starts[1].prompt, /Earlier question: What meeting is this\?/);
  const history = await app.invoke("ask:history", id);
  assert.equal(history.length, 2);
  assert.equal(history[0].question, "What meeting is this?");
  assert.equal(history[1].question, "What came next?");
  assert.equal(fs.existsSync(path.join(app.recordingsDir, id, "chat.json")), true);
  await app.invoke("rec:append", id, "mic", MIC_CHUNK);
  await app.invoke("rec:finish", id, {
    title: "Meeting", createdAt: "2026-12-21T10:02:41.000Z", durationSec: 90, tracks: ["mic"],
  });
  fs.writeFileSync(path.join(app.recordingsDir, id, "transcript.json"), JSON.stringify(reference.slice(7, 9)));
  const afterStop = await app.invoke("ask:question", id, "Who started the agenda?");
  assert.ok(afterStop.answer);
  assert.match(tool.starts[2].prompt, /Earlier question: What came next\?/);
  assert.match(tool.starts[2].prompt, /FEE013/);
  assert.equal((await app.invoke("ask:history", id)).length, 3);
});

test("switching Offline on cancels an in-call question without saving its answer", async (t) => {
  // The accepted recording-chat plan says Offline stops a running question.
  const { reference } = JSON.parse(fs.readFileSync(new URL("./share/fixtures/ami/ES2004b.json", import.meta.url)));
  const snapshot = reference.slice(7, 9).map((row) => ({ ...row, speaker: "Call audio" }));
  let started;
  const running = new Promise((resolve) => { started = resolve; });
  const tool = aiTool((opts) => new Promise((_, reject) => {
    opts.signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
    started();
  }));
  const app = recordingApp(t, MLX, online, { ai: tool, snapshot });
  const { id } = await app.invoke("rec:begin");
  const answer = app.invoke("ask:question", id, "What meeting is this?", { title: "Remote control design", elapsed: 80 });
  await running;
  await app.invoke("settings:set", { offlineMode: true });
  assert.match((await answer).error, /cancelled|Offline/i);
  assert.equal(fs.existsSync(path.join(app.recordingsDir, id, "chat.json")), false);
  assert.equal(fs.existsSync(path.join(app.recordingsDir, id)), true);
});

test("an old recording cannot ask against the next recording's transcriber", async (t) => {
  // The recording-chat plan confines each question to the current recording.
  let clock = Date.parse('2026-12-21T10:02:41Z');
  class RecordingDate extends Date {
    constructor(...args) { super(...(args.length ? args : [clock])); }
  }
  const { reference } = JSON.parse(fs.readFileSync(new URL("./share/fixtures/ami/ES2004b.json", import.meta.url)));
  const tool = aiTool(() => "The second meeting begins with an agenda [L0].");
  const app = recordingApp(t, MLX, online, { ai: tool, snapshot: reference.slice(7, 8), globals: { Date: RecordingDate } });
  const first = await app.invoke("rec:begin");
  clock += 2000;
  const second = await app.invoke("rec:begin");
  assert.notEqual(first.id, second.id);
  const result = await app.invoke("ask:question", first.id, "What meeting is this?", { title: "Earlier recording", elapsed: 3 });
  assert.ok(result.error);
  assert.equal(tool.starts.length, 0);
  assert.equal(app.liveRuns[1].sent.filter((entry) => entry.cmd === "snapshot").length, 0);
});

test('a snapshotted recording question finishes and saves after Stop', async (t) => {
  // The accepted plan keeps the conversation with the meeting after Stop.
  const { reference } = JSON.parse(fs.readFileSync(new URL('./share/fixtures/ami/ES2004b.json', import.meta.url)));
  let started, finish;
  const running = new Promise((resolve) => { started = resolve; });
  const tool = aiTool(() => new Promise((resolve) => { finish = resolve; started(); }));
  const app = recordingApp(t, MLX, online, { ai: tool, snapshot: reference.slice(7, 9) });
  const { id } = await app.invoke('rec:begin');
  await app.invoke('rec:append', id, 'mic', MIC_CHUNK);
  const answer = app.invoke('ask:question', id, 'What meeting is this?', { title: 'Remote control design', elapsed: 80 });
  await running;
  await app.invoke('rec:finish', id, { title: 'Meeting', createdAt: '2026-12-21T10:02:41.000Z', durationSec: 90, tracks: ['mic'] });
  finish('The second meeting starts [L0].');
  assert.ok((await answer).answer);
  assert.equal((await app.invoke('ask:history', id))[0].question, 'What meeting is this?');
});

test('an unreadable conversation is preserved while a new question receives an unsaved answer', async (t) => {
  // A damaged saved conversation must not make questions unusable or overwrite it.
  const { reference } = JSON.parse(fs.readFileSync(new URL('./share/fixtures/ami/ES2004b.json', import.meta.url)));
  const tool = aiTool(() => 'The second meeting starts [L0].');
  const app = recordingApp(t, MLX, online, { ai: tool, snapshot: reference.slice(7, 9) });
  const { id } = await app.invoke('rec:begin');
  const file = path.join(app.recordingsDir, id, 'chat.json');
  fs.writeFileSync(file, '[{"question":');
  const result = await app.invoke('ask:question', id, 'What meeting is this?', { title: 'Remote control design', elapsed: 80 });
  assert.ok(result.answer);
  assert.match(result.answer.warning, /not saved/);
  assert.equal(fs.readFileSync(file, 'utf8'), '[{"question":');
});

test('a completed question stays visible when its conversation cannot be saved', async (t) => {
  // A storage error must not discard the answer the provider already returned.
  const { reference } = JSON.parse(fs.readFileSync(new URL('./share/fixtures/ami/ES2004b.json', import.meta.url)));
  const tool = aiTool(() => 'The second meeting starts [L0].');
  const app = recordingApp(t, MLX, online, { ai: tool, snapshot: reference.slice(7, 9) });
  const { id } = await app.invoke('rec:begin');
  fs.mkdirSync(path.join(app.recordingsDir, id, 'chat.json.tmp'));
  const result = await app.invoke('ask:question', id, 'What meeting is this?', { title: 'Remote control design', elapsed: 80 });
  assert.ok(result.answer);
  assert.match(result.answer.warning, /could not be saved/);
  assert.equal(fs.existsSync(path.join(app.recordingsDir, id, 'chat.json')), false);
});

test('a setting enabled mid-call starts live questions only in the next recording', async (t) => {
  // The Settings hint says live transcription settings apply to the next recording.
  const app = recordingApp(t, MLX, { ...online, transcribeDuringCall: false });
  const { id } = await app.invoke('rec:begin');
  assert.match(await app.invoke('ask:liveStatus', id), /next recording/);
  await app.invoke('settings:set', { transcribeDuringCall: true });
  assert.match(await app.invoke('ask:liveStatus', id), /next recording/);
  assert.equal(app.liveRuns.length, 0);
});

test('Stop explains a question that had not yet obtained its snapshot', async (t) => {
  // A stopped recording cannot supply an unfinished live transcript.
  let ready;
  const snapshotRequested = new Promise((resolve) => { ready = resolve; });
  const tool = aiTool(() => 'The second meeting starts [L0].');
  const app = recordingApp(t, MLX, online, { ai: tool, onSnapshot: ready });
  const { id } = await app.invoke('rec:begin');
  await app.invoke('rec:append', id, 'mic', MIC_CHUNK);
  const pending = app.invoke('ask:question', id, 'What meeting is this?', { title: 'Remote control design', elapsed: 80 });
  await snapshotRequested;
  await app.invoke('rec:finish', id, { title: 'Meeting', createdAt: '2026-12-21T10:02:41.000Z', durationSec: 90, tracks: ['mic'] });
  assert.match((await pending).error, /recording stopped/i);
  assert.equal(tool.starts.length, 0);
});

test('a question with unconfirmed notes returns and saves its context warning', async (t) => {
  // The review requires questions to continue when notes or stills are late or failed.
  const { reference } = JSON.parse(fs.readFileSync(new URL('./share/fixtures/ami/ES2004b.json', import.meta.url)));
  const tool = aiTool(() => 'The second meeting starts [L0].');
  const app = recordingApp(t, MLX, online, { ai: tool, snapshot: reference.slice(7, 9) });
  const { id } = await app.invoke('rec:begin');
  const result = await app.invoke('ask:question', id, 'What meeting is this?', { title: 'Remote control design', elapsed: 80, notesIncomplete: true });
  assert.ok(result.answer);
  assert.match(result.answer.warning, /notes or marker stills may not be included/i);
  const [turn] = await app.invoke('ask:history', id);
  assert.equal(turn.answer.warning, result.answer.warning);
});
