import type { Settings } from "../shared/types";
import { modelEngine } from "../shared/types";
import { randomUUID } from "node:crypto";
import type { TranscriptSegment } from "../shared/types";

/** The in-call transcriber: python/live.py, one process per recording, following
 *  mic.webm and system.webm while the recorder appends to them. */
export interface LiveSidecar {
  promise: Promise<number>;
  cancel: () => void;
  /** SIGKILL to the process and whatever it started */
  kill: () => void;
  send: (message: object) => void;
}

export interface LiveDeps {
  spawn: (
    args: string[],
    onEvent: (ev: { type: string; [key: string]: unknown }) => void,
  ) => LiveSidecar;
  /** a serious or critical thermal state, or Low Power Mode: transcription waits */
  hot: () => Promise<boolean>;
  log: (message: string) => void;
  pollMs?: number;
  /** how long stop() waits after SIGTERM before it kills the process (default 5 s) */
  stopWaitMs?: number;
}

/**
 * Whether a recording gets transcription during the call. Offline mode gets
 * none (what the chat sends to an AI tool is built from it), and neither does a
 * model on the CPU engine, which was not measured.
 */
export function liveTranscriptionWanted(
  s: Settings,
  model: string,
  modelDownloaded: boolean,
): boolean {
  return (
    s.transcribeDuringCall &&
    !s.offlineMode &&
    modelEngine(model) === "mlx" &&
    modelDownloaded
  );
}

interface Run {
  args: string[];
  proc: LiveSidecar;
  restarts: number;
  stopping: boolean;
  paused: boolean;
  timer: ReturnType<typeof setInterval>;
}

export function createLiveTranscriber(deps: LiveDeps) {
  const pollMs = deps.pollMs ?? 15_000;
  const stopWaitMs = deps.stopWaitMs ?? 5_000;
  let run: Run | null = null;
  const snapshots = new Map<string, { resolve: (segments: TranscriptSegment[]) => void; reject: (error: Error) => void }>();
  const failSnapshots = (message: string) => {
    for (const request of snapshots.values()) request.reject(new Error(message));
    snapshots.clear();
  };

  const check = async (r: Run) => {
    const hot = await deps.hot();
    if (r.stopping || hot === r.paused) return;
    r.paused = hot;
    r.proc.send({ cmd: hot ? "pause" : "resume" });
  };

  const launch = (r: Run) => {
    r.paused = false;
    r.proc = deps.spawn(r.args, (ev) => {
      // runSidecar reports the exit code 143 of the SIGTERM at Stop as an error
      if (ev.type === "error" && !r.stopping) deps.log(`live transcription: ${String(ev.message)}`);
      if (ev.type === "snapshot" && typeof ev.id === "string") {
        const request = snapshots.get(ev.id);
        if (request && Array.isArray(ev.segments)) {
          snapshots.delete(ev.id);
          request.resolve(ev.segments as TranscriptSegment[]);
        }
      }
    });
    const proc = r.proc;
    void proc.promise.then(
      (code) => onExit(r, proc, code),
      () => onExit(r, proc, 1),
    );
    void check(r);
  };

  // The recording goes on whatever happens here. One restart is tried; the
  // sidecar resumes from live.jsonl. After that the step after Stop
  // transcribes whatever the call did not.
  const onExit = (r: Run, proc: LiveSidecar, code: number) => {
    if (r.stopping || r.proc !== proc) return;
    failSnapshots("Transcription stopped before the question could be answered.");
    if (r.restarts < 1) {
      r.restarts++;
      deps.log(`live transcription exited with code ${code}; restarting once`);
      launch(r);
      return;
    }
    clearInterval(r.timer);
    if (run === r) run = null;
    deps.log(`live transcription stopped (exit code ${code}); the rest is transcribed after Stop`);
  };

  return {
    start(args: string[]) {
      if (run) return;
      const r = { args, restarts: 0, stopping: false, paused: false } as Run;
      r.timer = setInterval(() => void check(r), pollMs);
      run = r;
      launch(r);
    },
    /** Ends the process and returns once it has exited, so nothing is still
     *  appending to live.jsonl or holding the GPU when the step after Stop starts.
     *  A process still alive after stopWaitMs is killed: Stop never waits on it. */
    async stop(): Promise<void> {
      const r = run;
      if (!r) return;
      run = null;
      failSnapshots("Transcription stopped before the question could be answered.");
      r.stopping = true;
      clearInterval(r.timer);
      r.proc.cancel();
      const exited = r.proc.promise.then(() => true, () => true);
      const wait = (ms: number) =>
        new Promise<boolean>((resolve) => {
          const t = setTimeout(() => resolve(false), ms);
          void exited.then(() => clearTimeout(t));
        });
      if (await Promise.race([exited, wait(stopWaitMs)])) return;
      deps.log("live transcription did not exit when asked; killing it");
      r.proc.kill();
      await Promise.race([exited, wait(stopWaitMs)]);
    },
    snapshot(signal?: AbortSignal): Promise<TranscriptSegment[]> {
      const r = run;
      if (!r || signal?.aborted) return Promise.reject(new Error("Transcription is not running."));
      const id = randomUUID();
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => finish(new Error("Transcription did not catch up in time.")), 30 * 60_000);
        const abort = () => finish(new Error("Question cancelled."));
        const finish = (error?: Error, segments?: TranscriptSegment[]) => {
          clearTimeout(timeout);
          signal?.removeEventListener("abort", abort);
          snapshots.delete(id);
          if (error) {
            r.proc.send({ cmd: "cancel_snapshot", id });
            reject(error);
          } else resolve(segments ?? []);
        };
        snapshots.set(id, { resolve: (segments) => finish(undefined, segments), reject: (error) => finish(error) });
        signal?.addEventListener("abort", abort, { once: true });
        r.proc.send({ cmd: "snapshot", id });
      });
    },
    running: () => run !== null,
  };
}
