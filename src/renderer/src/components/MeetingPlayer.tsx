import { useRef, useState, type MutableRefObject } from "react";
import { Pause, Play } from "lucide-react";
import { fmtTs } from "../fmt";
import type { Marker, TrackName } from "../../../shared/types";

export interface PlayerHandle {
  /** jump to a position (seconds) and start playing */
  seek: (sec: number) => void;
  /** go to a position (seconds) without starting: a paused player waits
   *  there, a playing one carries on from it */
  moveTo: (sec: number) => void;
}

/** one stretch of speech on the who-spoke ribbon */
export interface RibbonSpan {
  start: number;
  end: number;
  color: string;
}

interface Props {
  recId: string;
  tracks: TrackName[];
  /** MediaRecorder webm reports Infinity duration - trust the metadata instead */
  durationSec: number;
  /** who spoke when; empty until speakers are known */
  ribbon: RibbonSpan[];
  /** the moments flagged while recording, marked above the ribbon */
  markers: Marker[];
  onTime?: (sec: number) => void;
  handleRef?: MutableRefObject<PlayerHandle | null>;
  /** a video element that mirrors playback, muted - the audio stems lead */
  follower?: MutableRefObject<HTMLVideoElement | null>;
  /** keep the part being played in view; left out while there is no transcript to follow */
  follow: boolean;
  onFollow?: (on: boolean) => void;
}

const SPEEDS = [1, 1.5, 2];

/** One player for the whole meeting: both stems (mic + system) play in sync
 *  as a mix, with per-track mute instead of two separate browser players. */
export default function MeetingPlayer({
  recId,
  tracks,
  durationSec,
  ribbon,
  markers,
  onTime,
  handleRef,
  follower,
  follow,
  onFollow,
}: Props) {
  const els = useRef<Partial<Record<TrackName, HTMLAudioElement | null>>>({});
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [muted, setMuted] = useState<Partial<Record<TrackName, boolean>>>({});
  const [speed, setSpeed] = useState(1);
  const total = durationSec || 1;

  const all = () =>
    tracks
      .map((t) => els.current[t])
      .filter((el): el is HTMLAudioElement => !!el);

  const sync = (fn: (v: HTMLVideoElement) => void) => {
    const v = follower?.current;
    if (v) fn(v);
  };

  // every element gets the rate on each play, because a media element drops
  // back to 1x whenever its source loads
  const applySpeed = (rate: number) => {
    all().forEach((el) => {
      el.playbackRate = rate;
    });
    sync((v) => {
      v.playbackRate = rate;
    });
  };

  const playAll = (at?: number) => {
    for (const el of all()) {
      if (at !== undefined) el.currentTime = at;
      void el.play().catch(() => {});
    }
    sync((v) => {
      v.muted = true; // its own audio is the same mix - the stems lead
      if (at !== undefined) v.currentTime = at;
      void v.play().catch(() => {});
    });
    applySpeed(speed);
    setPlaying(true);
  };
  const pauseAll = () => {
    all().forEach((el) => el.pause());
    sync((v) => v.pause());
    setPlaying(false);
  };

  const seekTo = (sec: number) => {
    setTime(sec);
    onTime?.(sec);
    playAll(sec);
  };

  const moveTo = (sec: number) => {
    setTime(sec);
    onTime?.(sec);
    all().forEach((el) => {
      el.currentTime = sec;
    });
    sync((v) => {
      v.currentTime = sec;
    });
  };

  if (handleRef) handleRef.current = { seek: seekTo, moveTo };

  const pct = (sec: number) => `${(Math.min(sec, total) / total) * 100}%`;

  return (
    <div className="player">
      <button
        className="player-play"
        title={playing ? "Pause" : "Play"}
        aria-label={playing ? "Pause" : "Play"}
        onClick={() => (playing ? pauseAll() : playAll())}
      >
        {playing ? (
          <Pause size={13} fill="currentColor" aria-hidden="true" />
        ) : (
          <Play size={13} fill="currentColor" aria-hidden="true" />
        )}
      </button>
      <span className="player-time">{fmtTs(time)}</span>
      <div className="ribbon-wrap">
        {/* A pointer's shortcut only: the keyboard reaches each marker through
          its row in the transcript, so these add no stops to the player. */}
        {markers.map((m) => (
          <button
            key={m.id}
            className="ribbon-mark"
            tabIndex={-1}
            aria-hidden="true"
            title={`Marker at ${fmtTs(m.t)}${m.note ? `: ${m.note}` : ""}`}
            style={{ left: pct(m.t) }}
            onClick={() => seekTo(m.t)}
          />
        ))}
        <div className="ribbon">
          {ribbon.length === 0 ? (
            <i className="ribbon-all" />
          ) : (
            ribbon.map((s, i) => (
              <i
                key={i}
                style={{
                  left: pct(s.start),
                  width: `max(1px, ${((s.end - s.start) / total) * 100}%)`,
                  background: s.color,
                }}
              />
            ))
          )}
          <span className="ribbon-head" style={{ left: pct(time) }} />
          {/* the slider is the control; the ribbon under it is its track */}
          <input
            type="range"
            aria-label="Position in the meeting"
            min={0}
            max={total}
            step={0.1}
            value={Math.min(time, durationSec)}
            onChange={(e) => moveTo(Number(e.target.value))}
          />
        </div>
      </div>
      <span className="player-time">{fmtTs(durationSec)}</span>
      {tracks.map((t) => (
        <button
          key={t}
          className="chip track"
          aria-pressed={!muted[t]}
          title={muted[t] ? "Unmute this track" : "Mute this track"}
          onClick={() => {
            const el = els.current[t];
            if (el) el.muted = !muted[t];
            setMuted((m) => ({ ...m, [t]: !m[t] }));
          }}
        >
          {t === "mic" ? "Mic" : "Call audio"}
        </button>
      ))}
      <button
        className="chip speed"
        title="Playback speed"
        aria-label={`Playback speed ${speed}×`}
        onClick={() => {
          const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
          setSpeed(next);
          applySpeed(next);
        }}
      >
        {speed}×
      </button>
      {onFollow && (
        <button
          className="chip"
          aria-pressed={follow}
          title="Keep the part being played in view"
          onClick={() => onFollow(!follow)}
        >
          Follow
        </button>
      )}
      {tracks.map((t, i) => (
        <audio
          key={t}
          hidden
          preload="metadata"
          src={`media://rec/${recId}/${t}.webm`}
          ref={(el) => {
            els.current[t] = el;
          }}
          // the first track is the clock; the rest just follow
          onTimeUpdate={
            i === 0
              ? (e) => {
                  const sec = e.currentTarget.currentTime;
                  setTime(sec);
                  onTime?.(sec);
                  // gentle drift correction only - constant seeking stutters
                  sync((v) => {
                    if (!v.paused && Math.abs(v.currentTime - sec) > 0.5)
                      v.currentTime = sec;
                  });
                }
              : undefined
          }
          onEnded={
            i === 0
              ? () => {
                  setPlaying(false);
                  sync((v) => v.pause());
                }
              : undefined
          }
        />
      ))}
    </div>
  );
}
