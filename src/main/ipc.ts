import { downloadError } from "../shared/downloadError";
import { themeSource } from "../shared/appearance";
import {
  app,
  clipboard,
  desktopCapturer,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  shell,
  systemPreferences,
  type BrowserWindow,
  type MenuItemConstructorOptions,
} from "electron";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { diarizeSidecar, runSidecar } from "./sidecar";
import { fetchAt, fetchUpcoming } from "./calendar";
import { createLinker, viewSegments } from "./share/linking";
import { eventAround, ingestAudio, keyOfEvent } from "./ingest";
import { registerPhoneIpc } from "./phoneIpc";
import { storeRegistry } from "./store/ipc";
import {
  ensureMultiOutput,
  getOutputVolume,
  setOutputVolume,
  switchOutputForRecording,
} from "./audio";
import { audioEnsure, audioStatus, captureMode } from "./audiosetup";
import { validateHfToken } from "./hf";
import { setTrayCallSilent, setTrayRecording } from "./tray";
import { setCaptureRecording } from "./captureStatus";
import { createLiveTranscriber, liveTranscriptionWanted } from "./liveTranscribe";
import { machineIsHot } from "./powerState";
import {
  recordingFolder,
  removeSessionFolder,
  systemReason,
} from "./recordingFolder";
import { readSummary, saveSummary, setActionDone } from "./actionItems";
import { searchTranscripts } from "./searchIndex";
import { isSharingMode, registerShareIpc } from "./share/ipc";
import { rosterTracks } from "./standInIndex";
import {
  collectMeetingImages,
  collectScreenContext,
  removeImageCopies,
  type ScreenContext,
} from "./screenContext";
import {
  notesSettled,
  readNotes,
  saveStill,
  stillsInProgress,
  stillsSettled,
  writeNotes,
} from "./notes";
import {
  buildTranscriptMd,
  type SpeakerRecord,
  type TranscriptSegment,
} from "./transcript";
import {
  generateSummary,
  lintTranscript,
  type Llm,
} from "./summarize";
import { detect, listProviders, selected, status } from "./providers";
import { updateSettingsFile } from "./settingsFile";
import { answerQuestion } from "./ask";
import { appendChat, readChat } from "./chat";
import { DIARIZE_MODEL, modelEngine } from "../shared/types";
import type { TranscriptMatch } from "../shared/search";
import type {
  AskResult,
  AskTurn,
  FinishResult,
  KeptFolder,
  FileTrack,
  IngestResult,
  LintResult,
  MeetingNotes,
  MeetingSummary,
  ProviderTestResult,
  RecordingMeta,
  ScreenSourcesResult,
  Settings,
  ReidentifyResult,
  SpeakerInfo,
  SummaryResult,
  TrackName,
} from "../shared/types";

const DEFAULT_SETTINGS: Settings = {
  recordingsDir: path.join(app.getPath("home"), "Documents", "Meeting Scribe"),
  language: "he",
  activeModel: "mlx-community/ivrit-ai-whisper-large-v3-turbo-mlx",
  modelMap: { en: "mlx-community/whisper-large-v3-turbo" },
  outputDevice: "Meeting Scribe",
  diarize: true,
  hfToken: "",
  matchThreshold: 0.55,
  ownerName: "Eran",
  claudeBinary: "",
  provider: "claude",
  summaryModel: "sonnet",
  codexBinary: "",
  codexModel: "",
  lintTranscripts: true,
  autoSummarize: true,
  offlineMode: false,
  transcribeDuringCall: true,
  screenContext: false,
  deleteAudioWhenDone: false,
  onboardedAt: "",
  hideFromCapture: true,
  systemCapture: "auto",
  appearance: "system",
  theme: "",
  myTheme: "",
  stores: [],
  libraryStore: "",
  awayStore: "",
  memberId: "",
  memberName: "",
  defaultSharing: "local",
};

const settingsPath = () => path.join(app.getPath("userData"), "settings.json");
const modelsDir = () => path.join(app.getPath("userData"), "models");
const modelDirFor = (repo: string) =>
  path.join(modelsDir(), repo.replace("/", "__"));
const voiceprintsPath = () =>
  path.join(app.getPath("userData"), "voiceprints.json");

/** model repo for a language, honoring per-language overrides */
const modelFor = (s: Settings, lang: string) =>
  (lang !== "auto" && s.modelMap[lang]) || s.activeModel;
/** the on-disk file that marks a model as downloaded, per engine */
const modelMarker = (repo: string) =>
  modelEngine(repo) === "mlx" ? "weights.safetensors" : "model.bin";
const diarizeCache = () => path.join(modelsDir(), "diarization");
// written by FluidAudio only once the Nemotron download is complete
const diarizeModelReady = () =>
  fs.existsSync(
    path.join(diarizeCache(), "nemotron-3-diarization", ".fluidaudio-nemotron3-weights"),
  );
const isDownloaded = (repo: string) =>
  fs.existsSync(path.join(modelDirFor(repo), modelMarker(repo)));

async function readJson<T>(p: string): Promise<T | null> {
  try {
    return JSON.parse(await fsp.readFile(p, "utf8"));
  } catch {
    return null;
  }
}

/** sidecar network posture: HF token when allowed, hard offline otherwise */
const sidecarEnv = (s: Settings): Record<string, string> =>
  s.offlineMode
    ? { HF_HUB_OFFLINE: "1", UV_OFFLINE: "1" }
    : s.hfToken
      ? { HF_TOKEN: s.hfToken }
      : {};

const sanitizeSpeakers = (list: SpeakerRecord[]): SpeakerInfo[] =>
  list.map(({ cluster, name, matched }) => ({ cluster, name, matched }));

/** Audio this Mac did not capture (a phone, a dropped file) is not the owner's
 *  own mic: speech no voiceprint names must stay a numbered speaker. */
function roomMicArgs(recDir: string): string[] {
  try {
    const meta: RecordingMeta = JSON.parse(
      fs.readFileSync(path.join(recDir, "meta.json"), "utf8"),
    );
    return meta.source && meta.source !== "mac" ? ["--room-mic"] : [];
  } catch {
    return [];
  }
}

const OFFLINE_ON =
  "Offline mode is on (Settings) - AI polish and summaries are disabled.";
// true whether the job had started the AI tool once already or not at all
const MEETING_GONE =
  "This meeting is no longer on this Mac, so work on it stopped and nothing more was sent to the AI tool.";

/** the selected AI provider ready to run, or why it can't be. The callers
 *  check offline mode first, and every start checks it again: a job gathers
 *  pictures for a while and may try twice, and the switch can be turned on in
 *  between. So it gates every provider and every start the same way.
 *  `folders` are the meeting folders the job reads; a start is refused once
 *  one of them is gone, so a meeting deleted, or moved off this Mac, while its
 *  job was preparing or between two tries sends nothing more. */
async function activeLlm(
  s: Settings,
  folders: () => string[] = () => [],
): Promise<{ llm: Llm } | { error: string }> {
  const { provider, override, model } = selected(s);
  const bin = await detect(provider, override);
  if (!bin)
    return {
      error: `${provider.name} CLI not found. Install it and sign in (${provider.installUrl.replace(/^https?:\/\//, "")}), or set its path in Settings.`,
    };
  const guarded: Llm["provider"] = {
    ...provider,
    run: async (...start) => {
      if (loadSettings().offlineMode) throw new Error(OFFLINE_ON);
      if (!folders().every((dir) => fs.existsSync(dir)))
        throw new Error(MEETING_GONE);
      return provider.run(...start);
    },
  };
  return { llm: { provider: guarded, bin, model } };
}

// how long Discard waits for notes and stills still being written before it
// removes the folder anyway
const DISCARD_WAIT_MS = 2000;
// how long a summary waits for marker stills still being written before it is
// made without them
const SUMMARY_STILL_WAIT_MS = 5000;

/** resolves when `job` ends or `ms` have passed, whichever is first */
function settledWithin(job: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const done = (): void => {
      clearTimeout(timer);
      resolve();
    };
    job.then(done, done);
  });
}

/** run `fn` with screen context: the caller's, or (when none was passed) one
 *  collected here and cleaned up after. null means transcript-only. */
async function withScreen<T>(
  dir: string,
  given: ScreenContext | null | undefined,
  fn: (screen: ScreenContext | null) => Promise<T>,
): Promise<T> {
  const own =
    given === undefined ? await collectScreenContext(dir, loadSettings()) : null;
  try {
    return await fn(given ?? own);
  } finally {
    await own?.cleanup().catch(() => {});
  }
}

async function lintAndSave(
  dir: string,
  screen?: ScreenContext | null,
): Promise<LintResult> {
  const s = loadSettings();
  if (s.offlineMode) return { error: OFFLINE_ON };
  const active = await activeLlm(s, () => [dir]);
  if ("error" in active) return active;
  const metaPath = path.join(dir, "meta.json");
  const meta = await readJson<RecordingMeta>(metaPath);
  const segs = await readJson<TranscriptSegment[]>(
    path.join(dir, "transcript.json"),
  );
  if (!meta || !segs?.length)
    return { error: "Transcribe this recording first." };
  try {
    const { segments, changed, failedBatches, totalBatches } = await withScreen(
      dir,
      screen,
      (sc) => lintTranscript(active.llm, segs, sc),
    );
    if (changed) {
      // keep the untouched ASR output around; only the first lint writes it
      const rawPath = path.join(dir, "transcript.raw.json");
      if (!fs.existsSync(rawPath))
        await fsp.copyFile(path.join(dir, "transcript.json"), rawPath);
      await fsp.writeFile(
        path.join(dir, "transcript.json"),
        JSON.stringify(segments, null, 1),
      );
      await fsp.writeFile(
        path.join(dir, "transcript.md"),
        buildTranscriptMd(meta, segments),
      );
    }
    // mark polished even with zero corrections, so the badge means "swept", not "edited"
    const polishedAt = new Date().toISOString();
    meta.polishedAt = polishedAt;
    await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2));
    return { segments, changed, polishedAt, failedBatches, totalBatches };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

async function summarizeAndSave(
  dir: string,
  screen?: ScreenContext | null,
): Promise<SummaryResult> {
  const s = loadSettings();
  if (s.offlineMode) return { error: OFFLINE_ON };
  const active = await activeLlm(s, () => [dir]);
  if ("error" in active) return active;
  const meta = await readJson<RecordingMeta>(path.join(dir, "meta.json"));
  const segs = await readJson<TranscriptSegment[]>(
    path.join(dir, "transcript.json"),
  );
  if (!meta || !segs?.length)
    return { error: "Transcribe this recording first." };
  try {
    await settledWithin(stillsSettled(dir), SUMMARY_STILL_WAIT_MS);
    // Listed before the notes are read: a still that lands in between is in
    // the notes then, and is not counted as missed.
    const unsaved = stillsInProgress(dir);
    const notes = await readNotes(dir);
    const stillsMissed = notes.markers.filter(
      (m) => !m.still && unsaved.includes(m.id),
    ).length;
    const summary = await withScreen(dir, screen, async (sc) => {
      // read now, not at the start: Offline mode may have been switched on
      // while the automatic screenshots were being extracted
      const images = await collectMeetingImages(dir, notes, loadSettings(), sc);
      try {
        return await generateSummary(active.llm, {
          title: meta.title,
          createdAt: meta.createdAt,
          speakers: meta.speakers ?? [],
          segments: segs,
          notes,
          images,
        });
      } finally {
        await images?.cleanup().catch(() => {});
      }
    });
    return {
      summary: await saveSummary(
        dir,
        stillsMissed ? { ...summary, stillsMissed } : summary,
      ),
    };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** Drop the raw track audio once every enabled stage has produced its artifact.
 *  Irreversible - the recording can never be re-transcribed after this. */
async function pruneAudio(dir: string): Promise<boolean> {
  const s = loadSettings();
  if (!s.deleteAudioWhenDone) return false;
  const metaPath = path.join(dir, "meta.json");
  const meta = await readJson<RecordingMeta>(metaPath);
  if (!meta || meta.audioDeletedAt) return false;

  // every stage the user asked for must have landed, or we'd throw away the
  // only input a retry could use
  if (!fs.existsSync(path.join(dir, "transcript.json"))) return false;
  const aiReachable = !s.offlineMode && "llm" in (await activeLlm(s));
  if (aiReachable) {
    if (s.lintTranscripts && !meta.polishedAt) return false;
    if (s.autoSummarize && !fs.existsSync(path.join(dir, "summary.json")))
      return false;
  }

  for (const track of ["mic", "system"] as TrackName[]) {
    await fsp.rm(path.join(dir, `${track}.webm`), { force: true });
  }
  meta.audioDeletedAt = new Date().toISOString();
  await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2));
  return true;
}

/** Have the sidecar write `dest` (Opus in WebM) from any audio file. */
async function normalizeAudio(
  src: string,
  dest: string,
): Promise<{ durationSec: number }> {
  let durationSec = 0;
  let error: string | undefined;
  const { promise } = runSidecar(
    ["normalize", "--in", src, "--out", dest],
    (ev) => {
      if (ev.type === "normalized") durationSec = Number(ev.durationSec);
      if (ev.type === "error") error = String(ev.message);
    },
    sidecarEnv(loadSettings()),
  );
  const code = await promise;
  if (code !== 0 || error)
    throw new Error(
      error?.replace(/^ValueError: /, "") ??
        `reading the audio exited with code ${code}`,
    );
  return { durationSec };
}

export function loadSettings(): Settings {
  try {
    return {
      ...DEFAULT_SETTINGS,
      ...JSON.parse(fs.readFileSync(settingsPath(), "utf8")),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  return updateSettingsFile(settingsPath(), loadSettings, patch);
}

const writeStreams = new Map<string, fs.WriteStream>();
const streamKey = (id: string, track: FileTrack) => `${id}:${track}`;

/**
 * Sessions whose files are already closed. A stopped MediaRecorder can still
 * deliver chunks for a while, and an append arriving after the streams are gone
 * would otherwise reopen the track and clobber the take.
 */
const closedSessions = new Set<string>();

/** flush and drop every file stream a session opened (audio tracks + screen) */
async function closeStreams(id: string): Promise<void> {
  closedSessions.add(id);
  for (const track of ["mic", "system", "screen"] as FileTrack[]) {
    const ws = writeStreams.get(streamKey(id, track));
    if (ws) {
      await new Promise((res) => ws.end(res));
      writeStreams.delete(streamKey(id, track));
    }
  }
}

/**
 * Recordings still being made. Notes and stills are written only into these:
 * the ids are main's own, so a window cannot aim a write at another folder,
 * and a write arriving after its recording ended is dropped.
 */
const openSessions = new Set<string>();

let restoreOutput: (() => Promise<void>) | null = null;

export async function restoreOutputDevice(): Promise<void> {
  await restoreOutput?.();
  restoreOutput = null;
}

export function registerIpc(win: BrowserWindow): void {
  const questions = new Map<string, AbortController>();
  const snapshotted = new Set<string>();
  const stoppedQuestions = new Set<string>();
  let liveSessionId: string | null = null;
  let liveStartReason: string | null = null;
  const share = registerShareIpc(win, { loadSettings, saveSettings });
  const linker = createLinker({
    file: path.join(app.getPath("userData"), "library", "links.json"),
    selfWriter: () => loadSettings().memberId,
    ownerName: () => loadSettings().ownerName,
    dirFor: (id) => share.dirFor(id),
    merged: (id) => share.edited(id),
  });

  /** a meeting's folder: its recording folder or, for a shared meeting, its copy of the library's text */
  const dirOf = (id: string): string => share.dirFor(id) ?? path.join(loadSettings().recordingsDir, "__missing__");
  /** the steps that need the audio, and every step on someone else's meeting, stay with local recordings */
  const localOnly = (id: string): void => {
    if (id.startsWith("shared:")) throw new Error("This meeting is in the shared library. Save a local copy to change it.");
  };
  const textEdit = (id: string): void => {
    if (!share.canEditText(id)) throw new Error("Only the person who recorded this meeting can change it.");
  };
  const send = (channel: string, payload: unknown) => {
    if (win.isDestroyed()) return;
    // mirror transcription progress on the dock icon
    if (channel === "transcribe:progress") {
      const p = payload as { phase?: string; pct?: number };
      if (p.phase === "done" || p.phase === "error") win.setProgressBar(-1);
      else if (typeof p.pct === "number")
        win.setProgressBar(Math.min(p.pct, 100) / 100);
    }
    win.webContents.send(channel, payload);
  };

  // recording state on the dock + window title, visible from any page or app.
  // The dock and menu bar are outside the protected window, so while the app
  // is hidden from capture they stay neutral - a red REC there would show up
  // in a shared screen. The title is fine: it's drawn inside the window.
  let recNow = false;
  const showRecIndicators = (hidden: boolean) => {
    setTrayRecording(win, recNow, hidden);
    app.dock?.setBadge(recNow && !hidden ? "REC" : "");
  };
  const markRecording = (rec: boolean) => {
    recNow = rec;
    if (!rec) setTrayCallSilent(win, false);
    setCaptureRecording(rec);
    showRecIndicators(loadSettings().hideFromCapture !== false);
    if (!win.isDestroyed())
      win.setTitle(rec ? "● Recording - Meeting Scribe" : "Meeting Scribe");
  };

  // Transcription during the call: one sidecar per recording, started with it
  // and ended at Stop, Discard, quit, Offline mode or the switch going off.
  const live = createLiveTranscriber({
    spawn: (args, onEvent) =>
      runSidecar(args, onEvent, sidecarEnv(loadSettings()), "live.py", true),
    hot: machineIsHot,
    log: (message) => console.warn(message),
  });
  app.on("before-quit", () => void live.stop());

  // ⌘M flags a moment while a recording is open. The key is taken here,
  // before the page and the menus see it: preventing it at this point is what
  // keeps Window > Minimize from running too. With nothing recording it is
  // left to that menu.
  win.webContents.on("before-input-event", (event, input) => {
    if (!recNow || input.type !== "keyDown") return;
    if (!input.meta || input.control || input.alt || input.shift) return;
    if (input.key.toLowerCase() !== "m") return;
    event.preventDefault();
    if (!input.isAutoRepeat) win.webContents.send("rec:markerKey");
  });

  // best-effort AI polish + summary after batch transcription; a provider
  // failure must never fail the transcription itself
  async function aiPost(id: string, recDir: string): Promise<void> {
    const after = loadSettings();
    if (!after.offlineMode && "llm" in (await activeLlm(after))) {
      // screenshots + OCR are extracted once and shared by polish and summary
      const screen =
        after.lintTranscripts || after.autoSummarize
          ? await collectScreenContext(recDir, after)
          : null;
      try {
        if (after.lintTranscripts) {
          send("transcribe:progress", { recordingId: id, phase: "linting" });
          await lintAndSave(recDir, screen);
        }
        if (after.autoSummarize) {
          send("transcribe:progress", { recordingId: id, phase: "summarizing" });
          await summarizeAndSave(recDir, screen);
        }
      } finally {
        await screen?.cleanup().catch(() => {});
      }
    }
    try {
      await pruneAudio(recDir);
    } catch {
      /* reclaiming space must never fail a finished transcription */
    }
    send("transcribe:progress", { recordingId: id, phase: "done" });
    // a recording that started as Both or Shared is published now that it is complete; the
    // upload does not hold up "done", and the list refreshes itself when it finishes
    void share.autoPublish(id).catch(() => {});
  }

  // shared by the Settings model list and the transcribe path's auto-download; always
  // emits models:progress so that list stays in sync either way
  async function downloadModelRepo(
    repo: string,
    onPct?: (pct: number) => void,
  ): Promise<number> {
    const reportError = (raw: unknown) => send("models:progress", {
      repo, pct: 0, done: true, ...downloadError(raw, repo),
    });
    try {
      const dest = modelDirFor(repo);
      await fsp.mkdir(dest, { recursive: true });
      const { promise } = runSidecar(
        ["download", "--repo", repo, "--dest", dest],
        (ev) => {
          if (ev.type === "progress") {
            send("models:progress", { repo, pct: ev.pct, done: false });
            onPct?.(Number(ev.pct) || 0);
          } else if (ev.type === "error") {
            reportError(ev.message);
          }
        },
        // the HF token, so gated repos (and stale cached logins) work
        sidecarEnv(loadSettings()),
      );
      const code = await promise;
      if (code === 0) send("models:progress", { repo, pct: 100, done: true });
      return code;
    } catch (error) {
      reportError(error);
      return 1;
    }
  }

  // prefetch the Nemotron speaker model (setup wizard), so the first
  // transcription doesn't stall on it; transcribe still fetches it if skipped
  async function prepareDiarizeModel(): Promise<number> {
    const cache = diarizeCache();
    await fsp.mkdir(cache, { recursive: true });
    return new Promise((resolve) => {
      const child = spawn(diarizeSidecar(), ["--prepare", "--cache", cache], {
        stdio: ["ignore", "pipe", "ignore"],
      });
      let buf = "";
      let error: string | undefined;
      child.stdout.on("data", (d: Buffer) => {
        buf += d.toString("utf8");
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          try {
            const ev = JSON.parse(line) as { progress?: number; error?: string };
            if (ev.error) error = ev.error;
            else if (ev.progress !== undefined)
              send("models:progress", { repo: DIARIZE_MODEL, pct: ev.progress, done: false });
          } catch {
            // non-JSON noise
          }
        }
      });
      let finished = false;
      // 'error' and 'close' can both fire; report once
      const finish = (code: number, err?: string) => {
        if (finished) return;
        finished = true;
        send("models:progress", {
          repo: DIARIZE_MODEL,
          pct: code === 0 ? 100 : 0,
          done: true,
          ...(code === 0 ? {} : downloadError(err ?? `exit ${code}`, DIARIZE_MODEL)),
        });
        resolve(code);
      };
      child.on("error", (e) => finish(1, `speaker model helper failed to start: ${e.message}`));
      child.on("close", (code) => finish(code ?? 1, error));
    });
  }

  // full batch transcription of a recording's tracks (plus diarization and
  // AI post-processing); the UI follows transcribe:progress
  async function runTranscription(
    id: string,
    language?: string,
    opts?: { reuseLive?: boolean },
  ): Promise<number> {
    const s = loadSettings();
    const lang = language || s.language;
    const model = modelFor(s, lang);
    const recDir = path.join(s.recordingsDir, id);
    // a missing model is not a dead end: fetch it first, then transcribe
    if (!isDownloaded(model)) {
      if (s.offlineMode) {
        send("transcribe:progress", {
          recordingId: id,
          phase: "error",
          message: `model not downloaded: ${model} (offline mode is on)`,
        });
        return 1;
      }
      send("transcribe:progress", {
        recordingId: id,
        phase: "downloading",
        pct: 0,
      });
      const dl = await downloadModelRepo(model, (pct) =>
        send("transcribe:progress", {
          recordingId: id,
          phase: "downloading",
          pct,
        }),
      );
      if (dl !== 0 || !isDownloaded(model)) {
        send("transcribe:progress", {
          recordingId: id,
          phase: "error",
          message:
            "model download failed - see the Models tab (a Hugging Face token may be required)",
        });
        return dl || 1;
      }
    }
    const args = [
      "transcribe",
      "--dir",
      recDir,
      "--model-dir",
      modelDirFor(model),
      "--language",
      lang,
    ];
    args.push("--engine", modelEngine(model));
    // only the transcription that follows Stop takes text made during the call;
    // Re-transcribe always starts from the audio
    if (opts?.reuseLive && modelEngine(model) === "mlx") args.push("--reuse-live");
    // the Nemotron helper downloads its model on first use, so offline mode
    // diarizes only once that model is already on disk
    if (s.diarize && (!s.offlineMode || diarizeModelReady())) {
      const cache = diarizeCache();
      await fsp.mkdir(cache, { recursive: true });
      args.push("--diarize-cache", cache, "--voiceprints", voiceprintsPath());
      args.push("--match-threshold", String(s.matchThreshold));
      if (s.ownerName) args.push("--owner", s.ownerName);
    }
    args.push(...roomMicArgs(recDir));
    const { promise } = runSidecar(
      args,
      (ev) => {
        if (ev.type === "error") {
          send("transcribe:progress", {
            recordingId: id,
            phase: "error",
            message: ev.message,
          });
        } else if (ev.type === "progress" || ev.type === "phase") {
          send("transcribe:progress", { recordingId: id, ...ev });
        }
      },
      sidecarEnv(s),
    );
    const code = await promise;
    if (code === 0) await aiPost(id, recDir);
    return code;
  }

  /** The calendar key of the event a recording began in. Saving waits at most
   *  a few seconds for EventKit, so a slow or blocked calendar costs the
   *  recording its link by event, never the recording. */
  const calendarKeyAt = async (at: Date): Promise<string | undefined> => {
    try {
      return await Promise.race([
        eventAround(fetchAt, at).then(keyOfEvent),
        new Promise<undefined>((r) => setTimeout(r, 4000)),
      ]);
    } catch {
      return undefined;
    }
  };

  const ingestDeps = () => ({
    recordingsDir: loadSettings().recordingsDir,
    normalize: normalizeAudio,
    eventsAt: fetchAt,
    transcribe: (id: string) => void runTranscription(id),
    initialSharing: () => share.initialSharing(),
  });

  // a paired phone's recordings arrive over Wi-Fi and end in the same place
  registerPhoneIpc({
    win,
    ingest: (req) => ingestAudio(req, ingestDeps()),
    awayStore: async () => loadSettings().offlineMode ? null : (await storeRegistry()?.forRole("away")) ?? null,
    awayRoute: async () => {
      const registry = storeRegistry();
      return registry ? registry.phoneRoute() : undefined;
    },
    saveAwayRoute: async (id, keys) => {
      const registry = storeRegistry();
      if (!registry) throw new Error("Store settings are not ready.");
      await registry.savePhoneRoute(id, keys);
    },
    disableAwayRoute: async () => {
      const registry = storeRegistry();
      if (!registry) throw new Error("Store settings are not ready.");
      await registry.assign("away", "");
    },
    restoreProtection: () => {
      if (!win.isDestroyed())
        win.setContentProtection(loadSettings().hideFromCapture !== false);
    },
  });

  ipcMain.handle("audio:pick", async (): Promise<string[]> => {
    const picked = await dialog.showOpenDialog(win, {
      title: "Import audio",
      properties: ["openFile", "multiSelections"],
      filters: [
        {
          name: "Audio",
          extensions: ["ogg", "opus", "webm", "m4a", "mp3", "wav", "flac", "aac", "mp4"],
        },
        { name: "All files", extensions: ["*"] },
      ],
    });
    return picked.canceled ? [] : picked.filePaths;
  });

  // Outside audio becomes a recording only through ingestAudio, whether the
  // paths came from the picker or from a drop on the window.
  ipcMain.handle(
    "audio:import",
    async (_e, paths: string[]): Promise<IngestResult[]> => {
      const out: IngestResult[] = [];
      for (const file of paths) {
        try {
          const r = await ingestAudio({ file, source: "import" }, ingestDeps());
          out.push({ file, id: r.id, duplicate: r.duplicate });
        } catch (e) {
          out.push({ file, error: e instanceof Error ? e.message : String(e) });
        }
      }
      return out;
    },
  );

  ipcMain.handle("settings:get", () => loadSettings());
  ipcMain.handle("voiceprints:names", async () =>
    Object.keys((await readJson<Record<string, unknown>>(voiceprintsPath())) ?? {}).sort(),
  );
  ipcMain.handle("settings:set", async (_e, raw: Partial<Settings>) => {
    // stores and their roles change only through store:* so their keys stay in step
    // the writer id is made by the first publish and never typed in
    const { stores: _s, libraryStore: _l, awayStore: _a, memberId: _m, ...patch } = raw;
    if ("defaultSharing" in patch && !isSharingMode(patch.defaultSharing)) delete patch.defaultSharing;
    const next = await saveSettings(patch);
    if ("appearance" in patch)
      nativeTheme.themeSource = themeSource(next.appearance);
    if (next.offlineMode) for (const question of questions.values()) question.abort();
    if (next.offlineMode || !next.transcribeDuringCall) await live.stop();
    if ("hideFromCapture" in patch) {
      if (!win.isDestroyed()) win.setContentProtection(!!next.hideFromCapture);
      showRecIndicators(!!next.hideFromCapture);
    }
    return next;
  });

  ipcMain.handle("dialog:pickFolder", async () => {
    const res = await dialog.showOpenDialog(win, {
      properties: ["openDirectory", "createDirectory"],
    });
    return res.canceled ? null : res.filePaths[0];
  });

  // native macOS confirmation - window.confirm blocks the renderer and looks
  // like a browser dialog
  ipcMain.handle(
    "dialog:confirm",
    async (
      _e,
      opts: { message: string; detail?: string; confirmLabel?: string },
    ): Promise<boolean> => {
      const res = await dialog.showMessageBox(win, {
        type: "warning",
        buttons: [opts.confirmLabel ?? "OK", "Cancel"],
        defaultId: 1,
        cancelId: 1,
        message: opts.message,
        detail: opts.detail,
      });
      return res.response === 0;
    },
  );

  ipcMain.handle("clipboard:write", (_e, text: string) => {
    clipboard.writeText(text);
  });

  // volume keys can't control the multi-output aggregate while recording, so
  // the deck exposes a slider that reaches the physical speakers underneath
  ipcMain.handle("volume:get", () => getOutputVolume());
  ipcMain.handle("volume:set", (_e, v: number) =>
    setOutputVolume(Math.min(Math.max(v, 0), 1)),
  );

  ipcMain.handle("audio:status", () => audioStatus(loadSettings()));

  ipcMain.handle("audio:ensure", (_e, rebuild?: boolean) =>
    audioEnsure(loadSettings(), rebuild),
  );

  ipcMain.handle("hf:validate", (_e, token: string) => {
    if (loadSettings().offlineMode) {
      return { ok: false, stage: "network", message: OFFLINE_ON };
    }
    return validateHfToken(token);
  });

  // one-click BlackHole install: brew only downloads the pkg (brew must never
  // run as root); Apple's installer runs it behind the native admin dialog
  ipcMain.handle(
    "blackhole:install",
    async (): Promise<{ ok: boolean; message?: string }> => {
      const run = promisify(execFile);
      const brew = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"].find((p) =>
        fs.existsSync(p),
      );
      if (!brew)
        return {
          ok: false,
          message:
            "Homebrew not found - install it from brew.sh first, or download BlackHole from existential.audio.",
        };
      try {
        await run(brew, ["fetch", "--cask", "blackhole-2ch"], {
          timeout: 180_000,
        });
        const { stdout } = await run(
          brew,
          ["--cache", "--cask", "blackhole-2ch"],
          { timeout: 30_000 },
        );
        const pkg = stdout.trim();
        if (!pkg || !fs.existsSync(pkg))
          return {
            ok: false,
            message:
              "Download failed - try `brew install blackhole-2ch` in a terminal.",
          };
        // path goes in via argv so quoting stays sane; coreaudiod only scans
        // for drivers at startup, so restart it in the same admin prompt
        await run(
          "osascript",
          [
            "-e",
            'on run argv\ndo shell script "installer -pkg " & quoted form of item 1 of argv & " -target / && killall coreaudiod" with administrator privileges\nend run',
            pkg,
          ],
          { timeout: 300_000 },
        );
        return { ok: true };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (/canceled|-128/i.test(msg))
          return { ok: false, message: "Installation canceled." };
        return { ok: false, message: msg };
      }
    },
  );

  // native context menu for a library row; resolves with the picked action
  ipcMain.handle(
    "menu:recording",
    (
      _e,
      opts: {
        canTranscribe: boolean;
        hasTranscript: boolean;
        currentLang: string;
        languages: { code: string; label: string }[];
      },
    ): Promise<string | null> =>
      new Promise((resolve) => {
        let picked: string | null = null;
        const pick = (v: string) => () => {
          picked = v;
        };
        const template: MenuItemConstructorOptions[] = [
          {
            label: opts.hasTranscript ? "Re-transcribe" : "Transcribe",
            enabled: opts.canTranscribe,
            click: pick(`transcribe:${opts.currentLang}`),
          },
          {
            label: "Transcribe in",
            enabled: opts.canTranscribe,
            submenu: opts.languages.map((l) => ({
              label: l.label,
              type: "radio" as const,
              checked: l.code === opts.currentLang,
              click: pick(`transcribe:${l.code}`),
            })),
          },
          { type: "separator" },
          { label: "Rename…", click: pick("rename") },
          { label: "Reveal in Finder", click: pick("reveal") },
          { type: "separator" },
          { label: "Delete…", click: pick("delete") },
        ];
        Menu.buildFromTemplate(template).popup({
          window: win,
          // click handlers run before the close callback's next tick
          callback: () => setTimeout(() => resolve(picked), 50),
        });
      }),
  );

  ipcMain.handle("calendar:upcoming", (_e, hours?: number) =>
    fetchUpcoming(hours),
  );

  ipcMain.handle("calendar:openPrivacySettings", () =>
    shell.openExternal(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars",
    ),
  );

  ipcMain.handle("screen:openPrivacySettings", () =>
    shell.openExternal(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
    ),
  );

  ipcMain.handle("shell:openExternal", (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });

  // listing sources is also what triggers the macOS Screen Recording
  // permission prompt on first use
  ipcMain.handle(
    "screen:sources",
    async (_e, withThumbs?: boolean): Promise<ScreenSourcesResult> => {
      const status = systemPreferences.getMediaAccessStatus("screen");
      try {
        const sources = await desktopCapturer.getSources({
          types: ["screen", "window"],
          thumbnailSize: withThumbs
            ? { width: 320, height: 180 }
            : { width: 0, height: 0 },
        });
        return {
          status,
          sources: sources.map((s) => ({
            id: s.id,
            name: s.name,
            kind: s.id.startsWith("screen")
              ? ("screen" as const)
              : ("window" as const),
            ...(withThumbs ? { thumbnail: s.thumbnail.toDataURL() } : {}),
          })),
        };
      } catch {
        // enumeration fails without Screen Recording permission - report that
        // instead of throwing so the recording page can show the fix
        return {
          status: status === "granted" ? "denied" : status,
          sources: [],
        };
      }
    },
  );

  ipcMain.handle("rec:begin", async () => {
    const s = loadSettings();
    const mode = captureMode(s);
    // the system tap needs no device or output rerouting - that's its point;
    // BlackHole route: ensure the multi-output exists, then switch to it
    if (mode === "blackhole") {
      if (s.outputDevice === "Meeting Scribe")
        await ensureMultiOutput(s.outputDevice);
      if (s.outputDevice)
        restoreOutput = await switchOutputForRecording(s.outputDevice);
    }
    const id = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    closedSessions.delete(id);
    await fsp.mkdir(path.join(s.recordingsDir, id), { recursive: true });
    openSessions.add(id);

    const model = modelFor(s, s.language);
    // A stale question must not read a new recording's transcriber.
    if (liveSessionId) questions.get(liveSessionId)?.abort();
    await live.stop();
    liveSessionId = id;
    liveStartReason = s.offlineMode ? "Turn Offline mode off before the next recording to ask during it."
      : !s.transcribeDuringCall ? "Turn on Transcribe during the call in Settings for the next recording."
      : modelEngine(model) !== "mlx" ? "Choose an MLX transcription model for the next recording to ask during it."
      : !isDownloaded(model) ? "Download the transcription model before the next recording to ask during it."
      : null;
    if (liveTranscriptionWanted(s, model, isDownloaded(model)))
      live.start([
        "--dir",
        path.join(s.recordingsDir, id),
        "--model-dir",
        modelDirFor(model),
        "--language",
        s.language,
      ]);

    markRecording(true);
    return { id, mode };
  });

  ipcMain.handle("rec:callSilent", (_e, silent: boolean) => {
    if (recNow) setTrayCallSilent(win, silent === true);
  });

  // recorder failed to start after rec:begin, or the take was discarded -
  // clean up the session and report a folder that could not be deleted
  ipcMain.handle(
    "rec:abort",
    async (_e, id: string): Promise<KeptFolder | null> => {
      questions.get(id)?.abort();
      if (liveSessionId === id) liveSessionId = null;
      await live.stop();
      markRecording(false);
      await restoreOutputDevice();
      await closeStreams(id);
      const base = loadSettings().recordingsDir;
      const dir = path.join(base, id);
      // a note or still being written now would be put back into the removed
      // folder; one a stuck disk is holding is not waited for beyond the limit
      openSessions.delete(id);
      await settledWithin(
        Promise.all([notesSettled(dir), stillsSettled(dir)]),
        DISCARD_WAIT_MS,
      );
      return removeSessionFolder(base, id);
    },
  );

  ipcMain.handle(
    "rec:notes",
    async (_e, id: string, doc: unknown): Promise<MeetingNotes | null> => {
      if (!openSessions.has(id)) return null;
      return writeNotes(path.join(loadSettings().recordingsDir, id), doc);
    },
  );

  ipcMain.handle(
    "rec:still",
    async (
      _e,
      id: string,
      markerId: number,
      jpeg: ArrayBuffer,
    ): Promise<string | null> => {
      if (!openSessions.has(id)) return null;
      return saveStill(
        path.join(loadSettings().recordingsDir, id),
        markerId,
        new Uint8Array(jpeg),
      );
    },
  );

  ipcMain.handle(
    "rec:append",
    async (_e, id: string, track: FileTrack, data: ArrayBuffer) => {
      if (closedSessions.has(id)) return; // stale chunk from an already-saved take
      const key = streamKey(id, track);
      let ws = writeStreams.get(key);
      if (!ws) {
        ws = fs.createWriteStream(
          path.join(loadSettings().recordingsDir, id, `${track}.webm`),
          { flags: "a" }, // append only: 'w' would wipe the take already on disk
        );
        writeStreams.set(key, ws);
      }
      ws.write(Buffer.from(data));
    },
  );

  // A save that fails is returned, not thrown: capture has already stopped,
  // so the recording state ends either way and the person is told which
  // folder holds the unsaved audio.
  ipcMain.handle(
    "rec:finish",
    async (
      _e,
      id: string,
      meta: Omit<RecordingMeta, "id" | "hasTranscript">,
    ): Promise<FinishResult> => {
      if (!snapshotted.has(id) && questions.has(id)) {
        stoppedQuestions.add(id);
        questions.get(id)?.abort();
      }
      if (liveSessionId === id) liveSessionId = null;
      await live.stop();
      const initial = share.initialSharing();
      // the folder name is the start time; createdAt is when Stop was pressed
      const startedAt = new Date(id.replace(/T(\d{2})-(\d{2})-(\d{2})$/, "T$1:$2:$3") + "Z");
      const started = Number.isNaN(startedAt.getTime()) ? {} : { startedAt: startedAt.toISOString() };
      const key = Number.isNaN(startedAt.getTime()) ? undefined : await calendarKeyAt(startedAt);
      const full: RecordingMeta = {
        ...meta,
        id,
        hasTranscript: false,
        ...started,
        ...(key ? { meetingKey: key } : {}),
        ...(initial === "local" ? {} : { shareIntent: initial }),
      };
      const recDir = path.join(loadSettings().recordingsDir, id);
      // No note or still is accepted from here on, and none still being
      // written is waited for: the recording page gave its last save and its
      // stills their one deadline before it asked to finish. A write that
      // lands later joins the meeting then.
      openSessions.delete(id);
      try {
        await closeStreams(id);
        await fsp.writeFile(
          path.join(recDir, "meta.json"),
          JSON.stringify(full, null, 2),
        );
      } catch (e) {
        return { kept: { folder: recDir, reason: systemReason(e) } };
      } finally {
        await restoreOutputDevice();
        markRecording(false);
      }

      void runTranscription(id, undefined, { reuseLive: true });
      return { saved: full };
    },
  );

  ipcMain.handle("recordings:list", async (): Promise<RecordingMeta[]> => {
    const dir = loadSettings().recordingsDir;
    let entries: string[] = [];
    try {
      entries = await fsp.readdir(dir);
    } catch {
      return [];
    }
    const out: RecordingMeta[] = [];
    for (const name of entries) {
      const recDir = path.join(dir, name);
      try {
        const meta = JSON.parse(
          await fsp.readFile(path.join(recDir, "meta.json"), "utf8"),
        );
        // an interrupted recording leaves a folder without the base record; the
        // transcribe sidecar then recreates meta.json with only its own fields -
        // fill the gaps so one such folder can't blank the whole library
        meta.id ??= name;
        meta.title ??= name;
        if (typeof meta.createdAt !== "string") {
          const t = new Date(
            name.replace(/T(\d{2})-(\d{2})-(\d{2})$/, "T$1:$2:$3"),
          );
          meta.createdAt = isNaN(t.getTime())
            ? new Date(0).toISOString()
            : t.toISOString();
        }
        meta.durationSec ??= 0;
        meta.tracks ??= (["mic", "system"] as TrackName[]).filter((t) =>
          fs.existsSync(path.join(recDir, `${t}.webm`)),
        );
        meta.hasTranscript = fs.existsSync(path.join(recDir, "transcript.md"));
        meta.hasScreen = fs.existsSync(path.join(recDir, "screen.webm"));
        meta.rosterTracks = await rosterTracks(recDir, meta);
        out.push(meta);
      } catch {
        /* not a recording folder */
      }
    }
    // the library's meetings that have no local recording here
    out.push(...(await share.listShared(out).catch(() => [])));
    const sorted = out.sort((a, b) =>
      (b.createdAt ?? "").localeCompare(a.createdAt ?? ""),
    );
    // linking reads only text already on this Mac; a failure leaves the rows as they are
    return linker.annotate(sorted).catch(() => sorted);
  });

  ipcMain.handle(
    "links:answer",
    (_e, a: string, b: string, yes: boolean) => linker.answer(a, b, yes === true),
  );

  ipcMain.handle("recordings:delete", async (_e, id: string) => {
    localOnly(id);
    const dir = path.join(loadSettings().recordingsDir, id);
    try {
      await shell.trashItem(dir); // recoverable beats gone
    } catch {
      await fsp.rm(dir, { recursive: true, force: true });
    }
    // its pictures copied out for a summary or a question in progress go too
    await removeImageCopies(dir);
  });

  ipcMain.handle("recordings:reveal", async (_e, id: string) => {
    shell.showItemInFolder(path.join(dirOf(id), "meta.json"));
  });

  ipcMain.handle("recordings:folder", (_e, id: string) =>
    id.startsWith("shared:")
      ? share.dirFor(id)
      : recordingFolder(loadSettings().recordingsDir, id),
  );

  ipcMain.handle("recordings:rename", async (_e, id: string, title: string) => {
    textEdit(id);
    const dir = dirOf(id);
    const meta = await readJson<RecordingMeta>(path.join(dir, "meta.json"));
    if (!meta) return null;
    meta.title = title;
    await fsp.writeFile(
      path.join(dir, "meta.json"),
      JSON.stringify(meta, null, 2),
    );
    const segs = await readJson<TranscriptSegment[]>(
      path.join(dir, "transcript.json"),
    );
    if (segs)
      await fsp.writeFile(
        path.join(dir, "transcript.md"),
        buildTranscriptMd(meta, segs),
      );
    share.edited(id);
    return meta;
  });

  ipcMain.handle(
    "speakers:get",
    async (_e, id: string): Promise<SpeakerInfo[]> => {
      const list = await readJson<SpeakerRecord[]>(
        path.join(dirOf(id), "speakers.json"),
      );
      return list ? sanitizeSpeakers(list) : [];
    },
  );

  ipcMain.handle(
    "speakers:rename",
    async (
      _e,
      id: string,
      cluster: string,
      rawName: string,
    ): Promise<SpeakerInfo[] | null> => {
      textEdit(id);
      const dir = dirOf(id);
      const list = await readJson<SpeakerRecord[]>(
        path.join(dir, "speakers.json"),
      );
      const sp = list?.find((s) => s.cluster === cluster);
      if (!list || !sp) return null;

      const reg =
        (await readJson<
          Record<string, { embedding: number[]; count?: number }>
        >(voiceprintsPath())) ?? {};

      // One person, one spelling. Names differing only in case are the same
      // identity - otherwise they'd split into two timeline lanes, two colors
      // and an inflated attendee count. What you type wins and propagates, so
      // typing "Danielle" over an enrolled "DANIELLE" re-cases her everywhere
      // instead of snapping back.
      const name = rawName.trim();
      const sameName = (a: string, b: string) =>
        a.toLowerCase() === b.toLowerCase();

      const placeholder = /^speaker[\s_]*\d+$/i.test(name);
      sp.name = name;
      sp.matched = true;
      sp.typed = !placeholder;
      for (const s of list)
        if (s !== sp && sameName(s.name, name)) s.name = name;
      await fsp.writeFile(
        path.join(dir, "speakers.json"),
        JSON.stringify(list),
      );

      // enroll (or reinforce) this voice under the given name so future
      // recordings auto-match it; default-looking labels would poison the
      // registry (renaming a chip without editing it counts as a rename)
      if (sp.embedding?.length && !placeholder) {
        // re-key an existing voice to the new casing rather than enrolling a
        // second voiceprint for the same person
        const prev = Object.keys(reg).find((k) => sameName(k, name));
        if (prev && prev !== name) {
          reg[name] = reg[prev];
          delete reg[prev];
        }
        const entry = reg[name];
        if (entry?.embedding?.length === sp.embedding.length) {
          const c = entry.count ?? 1;
          entry.embedding = entry.embedding.map(
            (v, i) => (v * c + sp.embedding[i]) / (c + 1),
          );
          entry.count = c + 1;
        } else {
          reg[name] = { embedding: sp.embedding, count: 1 };
        }
        await fsp.writeFile(voiceprintsPath(), JSON.stringify(reg));
      }

      const metaPath = path.join(dir, "meta.json");
      const meta = await readJson<RecordingMeta>(metaPath);
      const segs = await readJson<TranscriptSegment[]>(
        path.join(dir, "transcript.json"),
      );
      if (segs) {
        // the renamed cluster, plus any turn already labeled with a differently
        // cased spelling of the same name
        for (const seg of segs) {
          if (seg.cluster === cluster || sameName(seg.speaker, name))
            seg.speaker = name;
        }
        await fsp.writeFile(
          path.join(dir, "transcript.json"),
          JSON.stringify(segs, null, 1),
        );
        if (meta) {
          await fsp.writeFile(
            path.join(dir, "transcript.md"),
            buildTranscriptMd(meta, segs),
          );
          const order: string[] = [];
          for (const seg of segs)
            if (!order.includes(seg.speaker)) order.push(seg.speaker);
          meta.speakers = order;
          meta.attendees = order.length;
          await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2));
        }
      }
      share.edited(id);
      return sanitizeSpeakers(list);
    },
  );

  // Re-name speakers from the saved embeddings with today's voiceprints and
  // owner setting; no audio, diarization or transcription runs.
  ipcMain.handle(
    "speakers:reidentify",
    async (_e, id: string): Promise<ReidentifyResult> => {
      localOnly(id);
      const s = loadSettings();
      const dir = path.join(s.recordingsDir, id);
      const args = [
        "reidentify",
        "--dir",
        dir,
        "--voiceprints",
        voiceprintsPath(),
        "--match-threshold",
        String(s.matchThreshold),
      ];
      if (s.ownerName) args.push("--owner", s.ownerName);
      args.push(...roomMicArgs(dir));
      let error: string | undefined;
      let changed = false;
      const { promise } = runSidecar(
        args,
        (ev) => {
          if (ev.type === "error") error = String(ev.message);
          if (ev.type === "reidentified") changed = ev.changed === true;
        },
        sidecarEnv(s),
      );
      const code = await promise;
      if (code !== 0 || error)
        return {
          changed: false,
          meta: null,
          error: error ?? `speaker naming exited with code ${code}`,
        };
      if (changed) share.edited(id);
      const meta = await readJson<RecordingMeta>(path.join(dir, "meta.json"));
      // renumbering can move a track's stand-in to another number, and the
      // list merges this meta over the row's
      if (meta) meta.rosterTracks = await rosterTracks(dir, meta);
      return { changed, meta };
    },
  );

  ipcMain.handle("transcript:read", async (_e, id: string) => {
    try {
      const dir = dirOf(id);
      const { segments, merged } = await viewSegments(dir);
      const meta = merged ? await readJson<RecordingMeta>(path.join(dir, "meta.json")) : null;
      if (merged && segments && meta) return buildTranscriptMd(meta, segments);
      return await fsp.readFile(path.join(dir, "transcript.md"), "utf8");
    } catch {
      return null;
    }
  });

  // transcript.md's format plus the summary, for pasting into an AI chat
  ipcMain.handle(
    "transcript:markdown",
    async (_e, id: string): Promise<string | null> => {
      const dir = dirOf(id);
      const [meta, { segments: segs }, summary] = await Promise.all([
        readJson<RecordingMeta>(path.join(dir, "meta.json")),
        viewSegments(dir),
        readJson<MeetingSummary>(path.join(dir, "summary.json")),
      ]);
      if (!meta || !segs) return null;
      return buildTranscriptMd(meta, segs, summary);
    },
  );

  ipcMain.handle(
    "transcript:segments",
    async (_e, id: string): Promise<TranscriptSegment[]> => {
      return (await viewSegments(dirOf(id))).segments ?? [];
    },
  );

  ipcMain.handle(
    "transcripts:search",
    (_e, query: string, opened: string[]): Promise<TranscriptMatch[]> =>
      searchTranscripts(loadSettings().recordingsDir, query, opened),
  );

  ipcMain.handle("provider:status", async () => {
    const { provider, override } = selected(loadSettings());
    return { name: provider.name, ...(await status(provider, override)) };
  });

  // refresh=true re-probes PATH and the login shell (after an install, on focus)
  ipcMain.handle("provider:list", (_e, refresh?: boolean) =>
    listProviders(loadSettings(), !!refresh),
  );

  // installed is not signed in: send a tiny prompt and report what comes back
  ipcMain.handle("provider:test", async (): Promise<ProviderTestResult> => {
    const s = loadSettings();
    if (s.offlineMode) return { ok: false, error: OFFLINE_ON };
    const active = await activeLlm(s);
    if ("error" in active) return { ok: false, error: active.error };
    try {
      const { provider, bin, model } = active.llm;
      const text = await provider.run(bin, "Reply with exactly the word: pong", {
        model,
        timeoutMs: 60_000,
      });
      return { ok: true, text: text.trim().slice(0, 200) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  ipcMain.handle(
    "transcript:lint",
    async (_e, id: string): Promise<LintResult> => {
      textEdit(id);
      const dir = dirOf(id);
      const res = await lintAndSave(dir);
      if (!res.error) await pruneAudio(dir).catch(() => false);
      if (!res.error) share.edited(id);
      return res;
    },
  );

  ipcMain.handle("notes:get", (_e, id: string): Promise<MeetingNotes> => {
    const dir = recordingFolder(loadSettings().recordingsDir, id);
    return dir ? readNotes(dir) : Promise.resolve({ notes: "", markers: [] });
  });

  ipcMain.handle(
    "summary:get",
    (_e, id: string): Promise<MeetingSummary | null> => readSummary(dirOf(id)),
  );

  ipcMain.handle(
    "summary:actionDone",
    async (
      _e,
      id: string,
      index: number,
      text: string,
      done: boolean,
    ): Promise<MeetingSummary | null> => {
      textEdit(id);
      const dir = share.dirFor(id);
      const next = dir ? await setActionDone(dir, index, text, done) : null;
      if (next) share.edited(id);
      return next;
    },
  );

  ipcMain.handle(
    "summary:generate",
    async (_e, id: string): Promise<SummaryResult> => {
      textEdit(id);
      const dir = dirOf(id);
      const res = await summarizeAndSave(dir);
      if (!res.error) await pruneAudio(dir).catch(() => false);
      if (!res.error) share.edited(id);
      return res;
    },
  );

  ipcMain.handle("ask:liveStatus", (_e, id: string): string | null => {
    const settings = loadSettings();
    if (settings.offlineMode) return "Offline mode is on, so nothing is sent.";
    if (!openSessions.has(id) || liveSessionId !== id) return "The recording has ended.";
    if (!live.running()) return liveStartReason ?? "Transcription stopped. Ask after this recording is transcribed or start a new recording.";
    return null;
  });

  ipcMain.handle("ask:history", async (_e, id: string): Promise<AskTurn[]> => {
    const dir = typeof id === "string" ? recordingFolder(loadSettings().recordingsDir, id) : null;
    return dir ? readChat(dir) : [];
  });
  ipcMain.handle("ask:cancel", (_e, id: string) => questions.get(id)?.abort());

  ipcMain.handle(
    "ask:question",
    async (_e, id: string, question: string, recording?: { title: string; elapsed: number; notesIncomplete?: boolean }): Promise<AskResult> => {
      if (typeof id !== "string") return { error: "Recording not found." };
      if (questions.has(id)) return { error: "A question is already running." };
      const controller = new AbortController();
      questions.set(id, controller);
      const read: string[] = [];
      let historyUnavailable = false;
      const own = typeof id === "string" ? recordingFolder(loadSettings().recordingsDir, id) : null;
      try {
        const result = await answerQuestion(question, {
          offline: () => loadSettings().offlineMode,
          signal: controller.signal,
          llm: () => activeLlm(loadSettings(), () => read),
          meeting: async () => {
            const isRecording = !!recording && openSessions.has(id) && liveSessionId === id;
            if (recording && (!isRecording || !own)) return null;
            const dir = isRecording ? own : typeof id === "string" ? share.dirFor(id) : null;
            if (!dir) return null;
            read.push(dir);
            const [meta, segments, history] = await Promise.all([
              isRecording ? Promise.resolve(null) : readJson<RecordingMeta>(path.join(dir, "meta.json")),
              isRecording ? live.snapshot(controller.signal).then((segments) => { snapshotted.add(id); return segments; }) : readJson<TranscriptSegment[]>(path.join(dir, "transcript.json")),
              own ? readChat(own).catch(() => { historyUnavailable = true; return []; }) : Promise.resolve([]),
            ]);
            if ((!isRecording && !meta) || !Array.isArray(segments) || (!isRecording && !segments.length)) return null;
            if (own && own !== dir) read.push(own);
            const notes = own ? await readNotes(own) : null;
            const images = own && notes ? await collectMeetingImages(own, notes, loadSettings(), null) : null;
            return {
              title: isRecording ? String(recording?.title ?? "") : meta!.title,
              createdAt: isRecording ? `Recording, ${Math.floor(recording?.elapsed ?? 0)} seconds so far` : meta!.createdAt,
              speakers: isRecording ? ["Mic", "Call audio"] : meta!.speakers ?? [],
              recording: isRecording,
              segments, history, notes, images,
              release: async () => images?.cleanup(),
            };
          },
        });
        if (controller.signal.aborted) return { error: stoppedQuestions.has(id) ? "The recording stopped before the question could be answered." : "Question cancelled." };
        if (result.answer && recording?.notesIncomplete) {
          result.answer.warning = [result.answer.warning, "Newer notes or marker stills may not be included because their save could not be confirmed."].filter(Boolean).join(" ");
        }
        if (result.answer && own) {
          try {
            if (historyUnavailable) throw new Error("Conversation is unreadable");
            await appendChat(own, { question, answer: result.answer });
          } catch {
            result.answer.warning = [result.answer.warning, historyUnavailable
              ? "Earlier questions could not be read; this answer was not saved."
              : "This answer could not be saved."].filter(Boolean).join(" ");
          }
        }
        return result;
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      } finally {
        snapshotted.delete(id);
        stoppedQuestions.delete(id);
        if (questions.get(id) === controller) questions.delete(id);
      }
    },
  );

  ipcMain.handle("transcribe:start", (_e, id: string, language?: string) => {
    localOnly(id);
    return runTranscription(id, language);
  });

  ipcMain.handle("models:downloaded", async (): Promise<string[]> => {
    try {
      const names = await fsp.readdir(modelsDir());
      const repos = names
        .map((n) => n.replace("__", "/"))
        .filter((repo) => isDownloaded(repo));
      return diarizeModelReady() ? [...repos, DIARIZE_MODEL] : repos;
    } catch {
      return [];
    }
  });

  ipcMain.handle("models:download", async (_e, repo: string) => {
    if (loadSettings().offlineMode) {
      send("models:progress", { repo, pct: 0, done: true, error: OFFLINE_ON });
      return 1;
    }
    return repo === DIARIZE_MODEL ? prepareDiarizeModel() : downloadModelRepo(repo);
  });
}
