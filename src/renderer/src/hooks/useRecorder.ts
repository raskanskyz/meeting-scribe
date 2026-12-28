import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import {
  openScreenCapture,
  screenFailureWarning,
  startScreenCapture,
  type ScreenCapture,
} from "../screenCapture";
import { CallSilenceWatch } from "../../../shared/callSilence";
import { stillSize } from "../stillSize";
import type { SystemCaptureMode, TrackName } from "../../../shared/types";

export type RecStatus = "idle" | "starting" | "recording" | "paused" | "saving";

/** What a recording captures, as its start accepted it. */
export interface RecChoice {
  callAudio: boolean;
  screenSourceId: string | null;
}

interface Track {
  stream: MediaStream;
  recorder: MediaRecorder;
  analyser: AnalyserNode;
}

const CHUNK_MS = 5000;

/** a clean digital tap: no browser voice processing on either capture route */
const RAW_AUDIO = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
};

export const TAP_DENIED =
  "macOS isn't allowing system-audio recording. Approve Meeting Scribe under Privacy & Security → Screen & System Audio Recording, then start again.";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * System-audio capture without BlackHole. The main process grants
 * audio: 'loopback' on this request. `video: false` is deliberate and must stay:
 * asking for no screen source keeps this in the system-audio-recording
 * permission class instead of screen recording.
 *
 * Two first-run behaviors to survive. The macOS consent dialog aborts the
 * in-flight call (AbortError). And when the tap isn't permitted at all, macOS
 * hands back a track that is already 'ended' rather than failing the call -
 * feeding that to MediaRecorder yields only an opaque NotSupportedError, so the
 * liveness check has to happen here. Both get one retry, then a clear message.
 */
async function openLoopbackStream(): Promise<MediaStream> {
  for (let attempt = 0; attempt < 2; attempt++) {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: false,
        audio: RAW_AUDIO,
      });
    } catch (e) {
      if (
        e instanceof DOMException &&
        e.name === "AbortError" &&
        attempt === 0
      ) {
        await wait(1200);
        continue;
      }
      throw e;
    }
    // nothing should hand us video, but a video track would fail MediaRecorder
    // with the same opaque error as a dead audio track
    stream.getVideoTracks().forEach((t) => {
      t.stop();
      stream.removeTrack(t);
    });
    if (stream.getAudioTracks()[0]?.readyState === "live") return stream;
    stream.getTracks().forEach((t) => t.stop());
    if (attempt === 0) await wait(1200);
  }
  throw new Error(TAP_DENIED);
}

async function openTrack(
  ctx: AudioContext,
  source_: { deviceId: string } | { loopback: true },
  sessionId: string,
  name: TrackName,
): Promise<Track> {
  const stream =
    "loopback" in source_
      ? await openLoopbackStream()
      : await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: { exact: source_.deviceId },
            // Raw on purpose. Browser echo cancellation can't subtract audio
            // another app plays (measured: 0.4 dB on a call played by a
            // separate process), and the full voice-processing chain takes
            // over the output path the loopback tap reads. Speaker bleed is
            // stripped downstream in drop_bleed() and the echo drop instead.
            ...RAW_AUDIO,
          },
        });
  try {
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    const source = ctx.createMediaStreamSource(stream);
    source.connect(analyser);

    const recorder = new MediaRecorder(stream, {
      mimeType: "audio/webm;codecs=opus",
    });
    recorder.ondataavailable = async (e) => {
      if (e.data.size > 0)
        await api.recAppend(sessionId, name, await e.data.arrayBuffer());
    };

    return { stream, recorder, analyser };
  } catch (e) {
    // the caller never receives this stream, so only here can it be stopped
    stream.getTracks().forEach((t) => t.stop());
    throw e;
  }
}

// a recorder whose source track already ended is 'inactive'; stopping it throws
const stopRecorder = (r: MediaRecorder) =>
  new Promise<void>((res) => {
    if (r.state === "inactive") return res();
    r.onstop = () => res();
    r.stop();
  });

export function useRecorder() {
  const [status, setStatusState] = useState<RecStatus>("idle");
  // The same value, readable in the turn that changes it: a marker reads the
  // clock from an event handler, before the next render would show a pause.
  const statusRef = useRef<RecStatus>("idle");
  const setStatus = useCallback((next: RecStatus) => {
    statusRef.current = next;
    setStatusState(next);
  }, []);
  const [elapsed, setElapsed] = useState(0);
  // the route the in-flight recording is actually using, as decided by main
  const [captureMode, setCaptureMode] = useState<SystemCaptureMode | null>(
    null,
  );
  // why the meeting track is missing, when the mic still recorded fine
  const [systemError, setSystemError] = useState("");
  const [screenWarning, setScreenWarning] = useState("");
  const [callSilent, setCallSilent] = useState(false);
  // Taken at the click that starts a recording, before anything is awaited:
  // the controls lock to it and show it, not a switch moved while the devices
  // open. The ref turns away a second start in the same moment.
  const [accepted, setAccepted] = useState<RecChoice | null>(null);
  const acceptedRef = useRef<RecChoice | null>(null);
  const settle = useCallback((choice: RecChoice | null) => {
    acceptedRef.current = choice;
    setAccepted(choice);
  }, []);
  const [analysers, setAnalysers] = useState<
    Partial<Record<TrackName, AnalyserNode>>
  >({});

  const tracksRef = useRef<Partial<Record<TrackName, Track>>>({});
  const screenRef = useRef<ScreenCapture | null>(null);
  // Plays the screen stream off-page so a marker can copy the frame showing
  // at that moment. A still screen delivers no new frame to wait for, and the
  // element always holds the last one.
  const stillViewRef = useRef<HTMLVideoElement | null>(null);
  const releaseStillView = useCallback(() => {
    if (stillViewRef.current) stillViewRef.current.srcObject = null;
    stillViewRef.current = null;
  }, []);
  const ctxRef = useRef<AudioContext | null>(null);
  const sessionRef = useRef<string | null>(null);
  const startedAtRef = useRef(0);
  const accumRef = useRef(0);

  useEffect(() => {
    if (status !== "recording") return;
    const iv = setInterval(() => {
      setElapsed(accumRef.current + (Date.now() - startedAtRef.current) / 1000);
    }, 250);
    return () => clearInterval(iv);
  }, [status]);

  // lost call audio is exact zeros while the mic keeps hearing the room
  useEffect(() => {
    const sys = analysers.system;
    const mic = analysers.mic;
    if (status !== "recording" || !sys || !mic) return;
    const watch = new CallSilenceWatch();
    const sysBuf = new Float32Array(sys.fftSize);
    const micBuf = new Float32Array(mic.fftSize);
    const peak = (a: AnalyserNode, buf: Float32Array<ArrayBuffer>) => {
      a.getFloatTimeDomainData(buf);
      let p = 0;
      for (const v of buf) p = Math.max(p, Math.abs(v));
      return p;
    };
    // the analyser window is ~21 ms; 20 ms polling sees every sample once
    let lastSilent = false;
    const iv = setInterval(() => {
      const s = watch.feed(Date.now(), peak(sys, sysBuf), peak(mic, micBuf));
      if (s !== lastSilent) {
        lastSilent = s;
        setCallSilent(s);
        void api.recCallSilent(s);
      }
    }, 20);
    return () => {
      clearInterval(iv);
      setCallSilent(false);
      void api.recCallSilent(false);
    };
  }, [status, analysers]);

  const start = useCallback(
    async (
      micId: string,
      // false records the mic alone on either route: the direct tap takes no
      // device, so a missing device id cannot be what switches it off
      captureSystem: boolean,
      systemId: string | null,
      screenSourceId: string | null = null,
    ) => {
      if (acceptedRef.current) return;
      settle({ callAudio: captureSystem, screenSourceId });
      setStatus("starting");
      const failed = (e: unknown): never => {
        settle(null);
        setStatus("idle");
        throw e;
      };
      const { id: sessionId, mode } = await api.recBegin().catch(failed);
      sessionRef.current = sessionId;
      setCaptureMode(mode);
      setSystemError("");
      const tracks: Partial<Record<TrackName, Track>> = {};
      // Every failure after the session began leaves through here, wherever it
      // happened: what was opened is let go, the session is removed if main
      // can (a folder it leaves has no meta.json, so the library skips it),
      // and the controls unlock with the start's own error even when that
      // cleanup fails, so the next start can try again.
      const abandon = async (e: unknown): Promise<never> => {
        const screen = screenRef.current;
        screenRef.current = null;
        releaseStillView();
        tracksRef.current = {};
        setAnalysers({});
        const opened = [...Object.values(tracks), ...(screen ? [screen] : [])];
        for (const t of opened) {
          // a chunk written now would land in a session that is being removed
          t!.recorder.ondataavailable = null;
          t!.stream.getTracks().forEach((s) => s.stop());
        }
        await screen?.mixCtx?.close().catch(() => {});
        await ctxRef.current?.close().catch(() => {});
        ctxRef.current = null;
        sessionRef.current = null;
        setCaptureMode(null);
        await api.recAbort(sessionId).catch(() => {});
        return failed(e);
      };
      try {
        const ctx = new AudioContext();
        ctxRef.current = ctx;

        tracks.mic = await openTrack(
          ctx,
          { deviceId: micId },
          sessionId,
          "mic",
        );
        // loopback needs no device pick; BlackHole does
        const systemSource = !captureSystem
          ? null
          : mode === "loopback"
            ? ({ loopback: true } as const)
            : systemId
              ? { deviceId: systemId }
              : null;
        if (systemSource) {
          // losing the meeting side must not cost the whole recording -
          // capture the mic and say what went wrong instead of failing
          try {
            tracks.system = await openTrack(
              ctx,
              systemSource,
              sessionId,
              "system",
            );
          } catch (e) {
            setSystemError(e instanceof Error ? e.message : String(e));
          }
        }
      } catch (e) {
        await abandon(e);
      }

      // screen capture rides along; its failure must never block the meeting audio
      setScreenWarning("");
      if (screenSourceId) {
        try {
          const capture = await openScreenCapture(
            screenSourceId,
            Object.values(tracks).map((t) => t!.stream),
            async (data) =>
              api.recAppend(sessionId, "screen", await data.arrayBuffer()),
            () =>
              setScreenWarning(
                "Screen source ended (window closed?) - the rest of this meeting has no video.",
              ),
          );
          screenRef.current = capture;
          const view = document.createElement("video");
          view.muted = true;
          // the video track alone: the element has no use for the mixed sound
          view.srcObject = new MediaStream(capture.stream.getVideoTracks());
          void view.play().catch(() => {});
          stillViewRef.current = view;
        } catch (e) {
          setScreenWarning(screenFailureWarning(e));
        }
      }

      try {
        tracksRef.current = tracks;
        setAnalysers({
          mic: tracks.mic!.analyser,
          system: tracks.system?.analyser,
        });

        Object.values(tracks).forEach((t) => t!.recorder.start(CHUNK_MS));
      } catch (e) {
        await abandon(e);
      }
      if (screenRef.current) {
        try {
          startScreenCapture(screenRef.current, CHUNK_MS);
        } catch (e) {
          screenRef.current = null;
          releaseStillView();
          setScreenWarning(screenFailureWarning(e));
        }
      }
      accumRef.current = 0;
      startedAtRef.current = Date.now();
      setElapsed(0);
      setStatus("recording");
    },
    [settle, setStatus, releaseStillView],
  );

  const pause = useCallback(() => {
    Object.values(tracksRef.current).forEach((t) => t!.recorder.pause());
    const sr = screenRef.current?.recorder;
    if (sr?.state === "recording") sr.pause();
    accumRef.current += (Date.now() - startedAtRef.current) / 1000;
    setStatus("paused");
  }, [setStatus]);

  const resume = useCallback(() => {
    Object.values(tracksRef.current).forEach((t) => t!.recorder.resume());
    const sr = screenRef.current?.recorder;
    if (sr?.state === "paused") sr.resume();
    startedAtRef.current = Date.now();
    setStatus("recording");
  }, [setStatus]);

  /** the status as of this moment, for an event handler */
  const phase = useCallback(() => statusRef.current, []);

  /** the open recording's id, or null */
  const sessionId = useCallback(
    () => (statusRef.current === "idle" ? null : sessionRef.current),
    [],
  );

  /** seconds recorded so far, pauses excluded: the clock a transcript uses */
  const clock = useCallback(
    () =>
      accumRef.current +
      (statusRef.current === "recording"
        ? (Date.now() - startedAtRef.current) / 1000
        : 0),
    [],
  );

  /**
   * The recorded screen as it is now, as a JPEG at most 1280 pixels wide; null
   * when the screen is not being recorded at this moment (never chosen, its
   * source ended, or the recording is paused). The frame is copied before this
   * returns; only the encoding is left to wait for, and the recorders are not
   * touched.
   */
  const grabStill = useCallback(async (): Promise<Blob | null> => {
    const view = stillViewRef.current;
    const track = screenRef.current?.stream.getVideoTracks()[0];
    if (
      statusRef.current !== "recording" ||
      !view ||
      track?.readyState !== "live"
    )
      return null;
    const { width, height } = stillSize(view.videoWidth, view.videoHeight);
    if (!width) return null;
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext("2d")!.drawImage(view, 0, 0, width, height);
    return canvas.convertToBlob({ type: "image/jpeg", quality: 0.8 });
  }, []);

  /**
   * Stop and save. Resolves to the saved recording's id, or to a message
   * saying the recording was not saved and which folder kept its audio. It
   * always ends idle, since capture is already stopped and an unsaved folder
   * must not block the next recording.
   */
  const stop = useCallback(
    async (
      title?: string,
      invitees?: string[],
      // runs once the tracks are closed, so the recording ends at the click;
      // main reads the folder as soon as recFinish lands
      beforeFinish?: () => Promise<void>,
    ): Promise<{ saved: string } | { unsaved: string }> => {
      setStatus("saving");
      const tracks = tracksRef.current;
      const id = sessionRef.current!;
      const durationSec =
        accumRef.current +
        (status === "recording"
          ? (Date.now() - startedAtRef.current) / 1000
          : 0);

      try {
        await Promise.all(
          [
            ...Object.values(tracks).map((t) => t!.recorder),
            ...(screenRef.current ? [screenRef.current.recorder] : []),
          ].map(stopRecorder),
        );
        // ondataavailable handlers fire before onstop, but the async IPC appends may
        // still be in flight; give them a beat before closing the file
        await new Promise((r) => setTimeout(r, 300));

        Object.values(tracks).forEach((t) => {
          t!.stream.getTracks().forEach((s) => s.stop());
        });
        screenRef.current?.stream.getTracks().forEach((s) => s.stop());
        screenRef.current = null;
        await ctxRef.current?.close().catch(() => {});

        await beforeFinish?.().catch(() => {});
        const done = await api.recFinish(id, {
          title: title?.trim() || `Meeting ${new Date().toLocaleString()}`,
          createdAt: new Date().toISOString(),
          durationSec: Math.round(durationSec),
          tracks: Object.keys(tracks) as TrackName[],
          ...(invitees?.length ? { invitees } : {}),
        });
        return "saved" in done
          ? { saved: id }
          : {
              unsaved: `Recording stopped but not saved (${done.kept.reason}). Its audio is kept in ${done.kept.folder}.`,
            };
      } catch (e) {
        return {
          unsaved: `Recording stopped, but Meeting Scribe could not confirm it was saved (${e instanceof Error ? e.message : e}). Check the recordings folder for ${id}.`,
        };
      } finally {
        releaseStillView();
        ctxRef.current = null;
        tracksRef.current = {};
        sessionRef.current = null;
        setAnalysers({});
        setElapsed(0);
        setCaptureMode(null);
        settle(null);
        setStatus("idle");
      }
    },
    [status, settle, setStatus, releaseStillView],
  );

  /**
   * Stop without saving: tear down capture and delete the session folder.
   * Resolves to a message naming what could not be removed, or null. It always
   * ends idle, since capture is already stopped and a leftover folder must not
   * block the next recording.
   */
  const discard = useCallback(async (): Promise<string | null> => {
    setStatus("saving");
    const tracks = tracksRef.current;
    const id = sessionRef.current!;
    try {
      await Promise.all(
        [
          ...Object.values(tracks).map((t) => t!.recorder),
          ...(screenRef.current ? [screenRef.current.recorder] : []),
        ].map(stopRecorder),
      );
      Object.values(tracks).forEach((t) => {
        t!.stream.getTracks().forEach((s) => s.stop());
      });
      screenRef.current?.stream.getTracks().forEach((s) => s.stop());
      void screenRef.current?.mixCtx?.close().catch(() => {});
      screenRef.current = null;
      await ctxRef.current?.close().catch(() => {});
      // restores output and deletes the folder
      const left = await api.recAbort(id);
      return left
        ? `Recording discarded, but its audio could not be deleted from ${left.folder} (${left.reason}). Delete that folder to remove it.`
        : null;
    } catch (e) {
      return `Recording discarded, but Meeting Scribe could not confirm its audio was deleted (${e instanceof Error ? e.message : e}). Check the recordings folder for ${id}.`;
    } finally {
      releaseStillView();
      ctxRef.current = null;
      tracksRef.current = {};
      sessionRef.current = null;
      setAnalysers({});
      setElapsed(0);
      setCaptureMode(null);
      settle(null);
      setStatus("idle");
    }
  }, [settle, setStatus, releaseStillView]);

  return {
    status,
    accepted,
    elapsed,
    captureMode,
    systemError,
    screenWarning,
    callSilent,
    analysers,
    start,
    pause,
    resume,
    stop,
    discard,
    phase,
    sessionId,
    clock,
    grabStill,
  };
}
