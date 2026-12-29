import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AppWindow, Check, Flag, Monitor, X } from "lucide-react";
import { api } from "../api";
import LevelMeter from "../components/LevelMeter";
import Toggle from "../components/Toggle";
import RecordingAsk from "../components/RecordingAsk";
import type { AskState } from "../ask";
import { fmtClock, fmtTs, langName } from "../fmt";
import type { useRecorder } from "../hooks/useRecorder";
import type { useRecordingNotes } from "../hooks/useRecordingNotes";
import { useModalFocus } from "../modalFocus";
import {
  MARKER_NOTE_MAX_CHARS,
  MARKERS_MAX,
  NOTES_MAX_CHARS,
  type AudioSetupStatus,
  type ScreenSource,
  type Settings,
  type ProviderStatus,
} from "../../../shared/types";

interface Props {
  settings: Settings;
  onChange: (s: Settings) => void;
  recorder: ReturnType<typeof useRecorder>;
  /** what is typed and flagged in the recording in progress */
  notes: ReturnType<typeof useRecordingNotes>;
  asks: Record<string, AskState | undefined>;
  onAsk: (id: string, question: string, recording: { title: string; elapsed: number }) => void;
  onCancelAsk: (id: string) => void;
  onAskDraft: (id: string, draft: string) => void;
  ai: (ProviderStatus & { name: string }) | null;
  /** how meeting audio will be captured (system tap vs BlackHole) */
  audio: AudioSetupStatus | null;
  onRefreshAudio: () => void;
  devices: MediaDeviceInfo[];
  micId: string;
  systemId: string;
  captureSystem: boolean;
  recordScreen: boolean;
  setRecordScreen: (v: boolean) => void;
  screenSources: ScreenSource[];
  setScreenSourceId: (id: string) => void;
  /** the source the in-flight recording was started with; null = none */
  liveScreenId: string | null;
  screenPermission: string;
  setMicId: (id: string) => void;
  setSystemId: (id: string) => void;
  setCaptureSystem: (v: boolean) => void;
  title: string;
  setTitle: (t: string) => void;
  error: string;
  /** null = record without screen; undefined = use the remembered source */
  onStart: (screenSourceId?: string | null) => Promise<void>;
  onStop: () => Promise<void>;
  onDiscard: () => Promise<void>;
  onRefreshDevices: () => void;
  /** a start requested from the list, a toast, the tray or ⌘R - run the
   *  normal flow incl. picker */
  autoStart: boolean;
  onAutoStarted: () => void;
}

const EYEBROW = {
  idle: "New recording",
  starting: "Starting",
  recording: "Recording",
  paused: "Paused",
  saving: "Saving",
} as const;

export default function RecordView({
  settings,
  onChange,
  recorder,
  notes,
  asks,
  onAsk,
  onCancelAsk,
  onAskDraft,
  ai,
  audio,
  onRefreshAudio,
  devices,
  micId,
  systemId,
  captureSystem,
  recordScreen,
  setRecordScreen,
  screenSources,
  setScreenSourceId,
  liveScreenId,
  screenPermission,
  setMicId,
  setSystemId,
  setCaptureSystem,
  title,
  setTitle,
  error,
  onStart,
  onStop,
  onDiscard,
  onRefreshDevices,
  autoStart,
  onAutoStarted,
}: Props) {
  const {
    status,
    elapsed,
    captureMode,
    systemError,
    screenWarning,
    callSilent,
    analysers,
    pause,
    resume,
  } = recorder;
  const [systemSilent, setSystemSilent] = useState(false);
  const lastLoudRef = useRef(Date.now());

  const hasBlackhole = devices.some((d) => /blackhole/i.test(d.label));
  const recording = status === "recording" || status === "paused";
  // from the click that starts a recording to its end, what it records is fixed
  const locked = status !== "idle";
  const loopback = audio?.mode === "loopback";
  // every screen warning means the video stopped or never started
  const screenLive = !!liveScreenId && !screenWarning;
  // the name as the picker listed it: App's list is read once at launch and
  // does not hold a window opened since
  const [picked, setPicked] = useState<ScreenSource | null>(null);
  const liveScreenName = (
    picked?.id === liveScreenId
      ? picked
      : screenSources.find((x) => x.id === liveScreenId)
  )?.name;
  // the tap records what's actually played, so a muted output captures silence
  const outputSilent =
    loopback && (audio?.outputMuted === true || audio?.outputVolume === 0);
  const screenBlocked =
    recordScreen &&
    (screenSources.length === 0 || screenPermission === "denied");

  const onSystemLevel = useCallback((rms: number) => {
    if (rms > 0.004) lastLoudRef.current = Date.now();
    setSystemSilent(Date.now() - lastLoudRef.current > 8000);
  }, []);

  // The one-minute warning leaves on the first sample of returning call
  // audio, polled every 20 ms; the meter clears the 8-second hint only on a
  // later frame loud enough for speech, so the hint would take the warning's
  // place until then. Cleared while rendering, the hint never reaches the
  // page; the 8 seconds restart before the meter's next frame.
  const [hadCallSilent, setHadCallSilent] = useState(callSilent);
  if (hadCallSilent !== callSilent) {
    setHadCallSilent(callSilent);
    if (!callSilent) setSystemSilent(false);
  }
  useLayoutEffect(() => {
    if (!callSilent) lastLoudRef.current = Date.now();
  }, [callSilent]);

  // BlackHole route only: the multi-output aggregate mutes the hardware
  // volume keys while recording (macOS refuses master volume on aggregates),
  // so the page exposes the real speakers' volume. The system tap never
  // touches the output device - keys keep working, no slider needed.
  const [volume, setVolume] = useState<number | null>(null);
  const volTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!recording || captureMode !== "blackhole") {
      setVolume(null);
      return;
    }
    api.getVolume().then(setVolume);
    return () => clearTimeout(volTimer.current);
  }, [recording, captureMode]);
  // A new marker takes the keyboard for its note, and gives it back to the
  // notes on Enter. Markers already there when this page opens take nothing.
  const notesField = useRef<HTMLTextAreaElement>(null);
  const markList = useRef<HTMLOListElement>(null);
  const lastMarker = notes.markers[notes.markers.length - 1]?.id ?? 0;
  const seenMarker = useRef(lastMarker);
  useEffect(() => {
    if (lastMarker > seenMarker.current)
      markList.current
        ?.querySelector<HTMLInputElement>(`[data-marker="${lastMarker}"]`)
        ?.focus();
    seenMarker.current = lastMarker;
  }, [lastMarker]);
  const session = recorder.sessionId();

  const changeVolume = (v: number) => {
    setVolume(v);
    clearTimeout(volTimer.current); // throttle sidecar spawns while dragging
    volTimer.current = window.setTimeout(() => api.setVolume(v), 120);
  };

  // screen-source picker shown when Start is clicked with screen recording on
  const [picker, setPicker] = useState<ScreenSource[] | null>(null);
  // Only the picker on screen may start a recording. Each Start takes a new
  // number, and closing the picker by any route (Cancel, Esc, a pick) retires
  // it, so a source refresh that answers afterwards starts nothing.
  const pickerRequest = useRef(0);
  const closePicker = useCallback(() => {
    pickerRequest.current += 1;
    setPicker(null);
  }, []);

  // a recording that began another way (a link start) leaves nothing to pick
  useEffect(() => {
    if (status !== "idle") closePicker();
  }, [status, closePicker]);

  // one-click BlackHole install; success flips the checklist via devicechange
  const [bhBusy, setBhBusy] = useState(false);
  const [bhError, setBhError] = useState("");
  const installBlackhole = async () => {
    setBhBusy(true);
    setBhError("");
    const res = await api.installBlackhole();
    setBhBusy(false);
    if (!res.ok) {
      setBhError(res.message ?? "Installation failed.");
      return;
    }
    // devicechange usually fires on its own once coreaudiod is back;
    // this covers the runs where it doesn't
    setTimeout(onRefreshDevices, 2500);
  };

  // starts requested from outside this view run the exact same flow -
  // including the "what should be recorded?" picker
  // The request stays pending until a mic is known: on a cold start the device
  // list loads after the link arrives, and clearing the flag early dropped it.
  useEffect(() => {
    if (!autoStart || !micId) return;
    onAutoStarted();
    if (status === "idle") void handleStart();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart, micId]);

  const handleStart = async () => {
    lastLoudRef.current = Date.now();
    onRefreshAudio(); // catches a mute/volume change made since the page loaded
    if (!recordScreen) return void onStart(null);
    // show the picker instantly with the names we already have, then fill in
    // thumbnails - capturing one per window is the slow part, and blocking the
    // modal on it made the click feel laggy
    const request = ++pickerRequest.current;
    setPicker(screenSources);
    const res = await api.screenSources(true);
    if (request !== pickerRequest.current) return;
    if (!res.sources.length) {
      // no permission - close and record without screen; the banner explains
      closePicker();
      return void onStart(null);
    }
    setPicker(res.sources);
  };

  const pickSource = (id: string | null) => {
    setPicked(picker?.find((s) => s.id === id) ?? null);
    closePicker();
    if (id) setScreenSourceId(id); // remembered as the default for link starts
    onStart(id);
  };

  const deviceSelect = (
    value: string,
    onSelect: (v: string) => void,
    label: string,
  ) => (
    <select
      value={value}
      aria-label={label}
      onChange={(e) => onSelect(e.target.value)}
      disabled={locked}
    >
      {devices.map((d) => (
        <option key={d.deviceId} value={d.deviceId}>
          {d.label || d.deviceId.slice(0, 12)}
        </option>
      ))}
    </select>
  );

  return (
    <div className="doc">
      <div className="col recpage" data-state={status}>
        <p className="eyebrow">{EYEBROW[status]}</p>
        <input
          className="title-input"
          placeholder="Untitled meeting"
          aria-label="Meeting title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />

        <div className="rec-head">
          <span className="rec-clock">{fmtClock(elapsed)}</span>
          <div className="rec-actions">
            {status === "idle" && (
              <button
                className="primary"
                onClick={handleStart}
                disabled={!micId}
                title="Start recording (⌘R)"
              >
                <span className="rec-dot" aria-hidden="true" /> Start recording
              </button>
            )}
            {status === "recording" && <button onClick={pause}>Pause</button>}
            {status === "paused" && <button onClick={resume}>Resume</button>}
            {recording && (
              <button
                className="primary"
                onClick={onStop}
                title="Stop and save (⌘R)"
              >
                Stop and save
              </button>
            )}
            {recording && (
              <button
                className="danger"
                onClick={onDiscard}
                title="Stop without saving - deletes this recording"
              >
                Discard
              </button>
            )}
            {status === "starting" && (
              <span className="hint">Starting…</span>
            )}
            {status === "saving" && <span className="hint">Saving…</span>}
          </div>
        </div>
        <p className="rec-sub">
          {status === "recording"
            ? "Recording - ⌘R stops and saves"
            : status === "paused"
              ? "Paused - resume, or stop and save"
              : status === "starting"
                ? "Opening the microphone and call audio"
                : "⌘R starts and stops"}
        </p>

        {error && <div className="warn-banner">{error}</div>}

        {/* one-time setup checklist, shown only while something is missing;
            the system tap needs no BlackHole at all */}
        {!recording && ((!loopback && !hasBlackhole) || screenBlocked) && (
          <div className="setup">
            <p className="sec-h">Setup</p>
            {!loopback && (
              <div className="setup-row">
                {hasBlackhole ? (
                  <Check size={15} className="setup-ok" aria-hidden="true" />
                ) : (
                  <X size={15} className="setup-missing" aria-hidden="true" />
                )}
                <div>
                  <div className="setup-name">BlackHole audio driver</div>
                  {!hasBlackhole && (
                    <div className="hint">
                      Needed to capture meeting audio (mic-only until then).
                      macOS asks for your password once - audio drivers can't
                      install silently.
                      <div className="setup-act">
                        <button
                          className="primary"
                          disabled={bhBusy}
                          onClick={installBlackhole}
                        >
                          {bhBusy
                            ? "Installing… (enter your password when asked)"
                            : "Install BlackHole"}
                        </button>
                      </div>
                      {bhError && <div className="warn-banner">{bhError}</div>}
                    </div>
                  )}
                </div>
              </div>
            )}
            <div className="setup-row">
              {screenBlocked ? (
                <X size={15} className="setup-missing" aria-hidden="true" />
              ) : (
                <Check size={15} className="setup-ok" aria-hidden="true" />
              )}
              <div>
                <div className="setup-name">Screen Recording permission</div>
                {screenBlocked && (
                  <div className="hint">
                    Enable Meeting Scribe (in dev: Electron) under Screen
                    Recording, then relaunch.{" "}
                    <button
                      className="link"
                      onClick={() => api.openScreenPrivacy()}
                    >
                      Open System Settings
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {systemError && (
          <div className="warn-banner">
            Meeting audio isn't being captured - {systemError} Your microphone{" "}
            {recording ? "is still recording" : "was still recorded"}.
            {loopback && (
              <div className="setup-act">
                <button onClick={() => api.openScreenPrivacy()}>
                  Open privacy settings
                </button>
              </div>
            )}
          </div>
        )}

        {outputSilent && !recording && (
          <div className="warn-banner">
            Your Mac's output is muted - meeting audio is captured from what's
            actually played, so the meeting track would be silent. Unmute (or
            raise the volume) before recording.
          </div>
        )}

        {recording && captureSystem && systemSilent && !callSilent && (
          <div className="warn-banner">
            {loopback
              ? "Meeting audio is silent - check your Mac isn't muted and that the meeting is playing through this Mac's output."
              : "Meeting audio is silent - check that your Mac's sound output is the Multi-Output Device that includes BlackHole."}
          </div>
        )}

        {recording && callSilent && (
          <div className="warn-banner">
            Call audio has been silent for over a minute while your mic is still
            active. The meeting's audio source may have been lost - anything the
            other side says now is not being recorded on the call track.
          </div>
        )}

        {recording && screenWarning && (
          <div className="warn-banner">{screenWarning}</div>
        )}

        <div className="tracks">
          <div className="trk">
            <span className="trk-k">Mic</span>
            <span className="trk-v">
              {deviceSelect(micId, setMicId, "Microphone")}
            </span>
            <LevelMeter analyser={analysers.mic ?? null} label="Mic level" />
          </div>

          <div className={captureSystem ? "trk" : "trk off"}>
            <span className="trk-k">Call audio</span>
            <span className="trk-v">
              <Toggle
                on={captureSystem}
                onChange={setCaptureSystem}
                label="Capture call audio"
                disabled={locked || (!loopback && !devices.length)}
                title={
                  loopback
                    ? "Tapped straight from the system audio - no driver, volume keys keep working"
                    : "System audio, tapped digitally via BlackHole"
                }
              />
              {/* the system tap has no device to pick */}
              {!captureSystem ? (
                <span className="trk-t">Not captured</span>
              ) : loopback ? (
                <span className="trk-t">System audio (direct tap)</span>
              ) : (
                deviceSelect(systemId, setSystemId, "Call audio device")
              )}
            </span>
            <LevelMeter
              analyser={captureSystem ? (analysers.system ?? null) : null}
              onLevel={recording ? onSystemLevel : undefined}
              label="Call audio level"
            />
          </div>

          <div
            className={(locked ? screenLive : recordScreen) ? "trk" : "trk off"}
          >
            <span className="trk-k">Screen</span>
            <span className="trk-v">
              <Toggle
                on={locked ? screenLive : recordScreen}
                onChange={setRecordScreen}
                label="Record the screen"
                disabled={locked}
              />
              <span className="trk-t">
                {locked
                  ? screenLive
                    ? `Recording ${liveScreenName ?? "the source you picked"}`
                    : liveScreenId
                      ? "Not recording - see the note above"
                      : "Not recorded in this meeting"
                  : recordScreen
                    ? "You pick the screen or window when recording starts"
                    : "Not recorded"}
              </span>
            </span>
          </div>

          <div className="trk">
            <span className="trk-k">Language</span>
            <span className="trk-v">
              <select
                title="Language of this meeting - sets the transcription model"
                aria-label="Meeting language"
                value={settings.language}
                disabled={locked}
                onChange={async (e) =>
                  onChange(await api.setSettings({ language: e.target.value }))
                }
              >
                {[...new Set([settings.language, "he", "en"])].map((l) => (
                  <option key={l} value={l}>
                    {langName(l)}
                  </option>
                ))}
              </select>
            </span>
          </div>

          {recording && volume !== null && (
            <div
              className="trk"
              title="Speaker volume - the keyboard volume keys can't control the recording audio device (macOS limitation)"
            >
              <span className="trk-k">Volume</span>
              <span className="trk-v">
                <input
                  type="range"
                  aria-label="Speaker volume"
                  min={0}
                  max={1}
                  step={0.02}
                  value={volume}
                  onChange={(e) => changeVolume(Number(e.target.value))}
                />
              </span>
            </div>
          )}
        </div>

        {recording && (
          <section aria-label="Notes and markers">
            <h2 className="a-h">Notes</h2>
            <textarea
              className="notes-field"
              ref={notesField}
              aria-label="Notes"
              placeholder="Type while you listen. Your notes guide the summary."
              maxLength={NOTES_MAX_CHARS}
              value={notes.notes}
              onChange={(e) => notes.setNotes(e.target.value)}
            />
            <div className="marks">
              <button
                onClick={() => notes.addMarker()}
                disabled={notes.markers.length >= MARKERS_MAX}
                title={
                  notes.markers.length >= MARKERS_MAX
                    ? `A recording holds up to ${MARKERS_MAX} markers`
                    : "Flag this moment (⌘M)"
                }
              >
                <Flag size={12} aria-hidden="true" /> Add marker <kbd>⌘M</kbd>
              </button>
              <span className="hint">
                {!screenLive
                  ? "A marker saves its time and note. The screen is not being recorded, so no still is saved."
                  : status === "paused"
                    ? "While paused, a marker saves its time and note without a still."
                    : settings.offlineMode
                      ? "Each marker also saves a still of the recorded screen in the meeting's folder. Offline mode is on, so nothing is sent."
                      : "Each marker also saves a still of the recorded screen. Stills go to the AI tool with the summary and with questions you ask, even when Screen context is off."}
              </span>
            </div>
            {notes.saveFailed && (
              <div className="warn-banner">
                Your notes and markers could not be saved to the meeting's
                folder. The recording itself is not affected.
              </div>
            )}
            {notes.markers.length > 0 && (
              <ol className="mark-list" ref={markList} aria-label="Markers">
                {notes.markers.map((m) => (
                  <li key={m.id}>
                    <span className="mark-time">{fmtTs(m.t)}</span>
                    <input
                      data-marker={m.id}
                      aria-label={`Note for the marker at ${fmtTs(m.t)}`}
                      placeholder="What happened here?"
                      maxLength={MARKER_NOTE_MAX_CHARS}
                      value={m.note}
                      onChange={(e) => notes.setMarkerNote(m.id, e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === "Escape")
                          notesField.current?.focus();
                      }}
                    />
                    {m.still && session && (
                      <img
                        className="mark-thumb"
                        src={`media://rec/${session}/${m.still}`}
                        alt={`The recorded screen at ${fmtTs(m.t)}`}
                      />
                    )}
                    <button
                      className="icon"
                      title="Remove this marker"
                      aria-label={`Remove the marker at ${fmtTs(m.t)}`}
                      onClick={() => notes.removeMarker(m.id)}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </section>
        )}

        {recording && session && <RecordingAsk key={session} id={session} title={title} elapsed={elapsed}
          offline={settings.offlineMode} ai={ai} notes={notes} ask={asks[session]} onAsk={onAsk} onCancel={onCancelAsk} onDraft={onAskDraft} />}

        <p className="note">
          The app may transcribe during the call. After you stop, it finishes
          the transcript, names speakers by voice, then polishes and summarizes
          the text.
        </p>
        <p className="hint">
          The mic and the call are saved as separate tracks.
          {settings.hideFromCapture &&
            " Meeting Scribe asks macOS to keep this window out of shared screens and recordings; some capture tools still show it, so try a test share before you rely on it."}
        </p>
      </div>

      {picker && (
        <SourcePicker
          sources={picker}
          onPick={pickSource}
          onCancel={closePicker}
        />
      )}
    </div>
  );
}

function SourcePicker({
  sources,
  onPick,
  onCancel,
}: {
  sources: ScreenSource[];
  /** null = record without the screen */
  onPick: (id: string | null) => void;
  onCancel: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  useModalFocus(box);

  // Enter picks the first source: it takes the keyboard as soon as it is
  // listed, unless the keyboard has already moved inside the dialog
  const first = sources[0]?.id;
  useEffect(() => {
    if (document.activeElement === box.current)
      box.current?.querySelector<HTMLElement>(".src-item")?.focus();
  }, [first]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div className="modal-overlay" onClick={onCancel}>
      <div
        className="modal"
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="What should be recorded?"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="modal-title">What should be recorded?</h2>
        {sources.length === 0 ? (
          <p className="hint modal-wait">Finding open windows…</p>
        ) : (
          <div className="src-grid">
            {sources.map((s) => (
              <button
                key={s.id}
                className="src-item"
                onClick={() => onPick(s.id)}
              >
                {s.thumbnail ? (
                  <img src={s.thumbnail} alt="" />
                ) : (
                  <div className="src-thumb-loading" aria-hidden="true" />
                )}
                <div className="src-name">
                  {s.kind === "screen" ? (
                    <Monitor size={12} aria-hidden="true" />
                  ) : (
                    <AppWindow size={12} aria-hidden="true" />
                  )}
                  <span className="src-label">{s.name}</span>
                </div>
              </button>
            ))}
          </div>
        )}
        <div className="modal-foot">
          <button onClick={() => onPick(null)}>Record without screen</button>
          <button onClick={onCancel}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
