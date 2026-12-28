import { Flag } from "lucide-react";
import { fmtClock } from "../fmt";
import type { useRecorder } from "../hooks/useRecorder";
import LevelMeter from "./LevelMeter";

interface Props {
  recorder: ReturnType<typeof useRecorder>;
  title: string;
  /** markers added so far: the sign that ⌘M landed, on any page */
  markers: number;
  /** show the recording page */
  onOpen: () => void;
  onStop: () => void;
  onDiscard: () => void;
}

const STATE = {
  idle: "",
  starting: "Starting",
  recording: "Recording",
  paused: "Paused",
  saving: "Saving",
} as const;

/** The strip across the top of the window for as long as a recording exists,
 *  whichever meeting is open underneath. */
export default function RecordBar({
  recorder,
  title,
  markers,
  onOpen,
  onStop,
  onDiscard,
}: Props) {
  const { status, elapsed, analysers, pause, resume } = recorder;
  const running = status === "recording" || status === "paused";
  return (
    <div
      className="recbar"
      data-state={status}
      role="group"
      aria-label="Recording"
    >
      <button
        className="recbar-open"
        onClick={onOpen}
        title="Show the recording"
      >
        <span className="recbar-dot" aria-hidden="true" />
        <b aria-live="polite">{STATE[status]}</b>
        <span className="recbar-clock">{fmtClock(elapsed)}</span>
        <span className="recbar-title">{title.trim() || "Untitled meeting"}</span>
      </button>
      {markers > 0 && (
        <span
          className="recbar-marks"
          aria-live="polite"
          aria-label={`${markers} marker${markers === 1 ? "" : "s"}`}
          title="Markers in this recording"
        >
          <Flag size={11} aria-hidden="true" /> {markers}
        </span>
      )}
      <span className="recbar-meters">
        <span className="recbar-key">Mic</span>
        <LevelMeter analyser={analysers.mic ?? null} label="Mic level" />
        <span className="recbar-key">Call</span>
        <LevelMeter
          analyser={analysers.system ?? null}
          label="Call audio level"
        />
      </span>
      {running && (
        <>
          {status === "recording" ? (
            <button className="recbar-btn" onClick={pause}>
              Pause
            </button>
          ) : (
            <button className="recbar-btn" onClick={resume}>
              Resume
            </button>
          )}
          <button
            className="recbar-btn solid"
            onClick={onStop}
            title="Stop and save (⌘R)"
          >
            Stop and save
          </button>
          <button
            className="recbar-btn"
            onClick={onDiscard}
            title="Stop without saving - deletes this recording"
          >
            Discard
          </button>
        </>
      )}
    </div>
  );
}
