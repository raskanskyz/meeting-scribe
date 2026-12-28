import { Fragment, useEffect, useMemo, useRef, type CSSProperties } from "react";
import { fmtTs } from "../fmt";
import { markerPlaces } from "../markerPlaces";
import MarkerRow from "./MarkerRow";
import { speakerLabel } from "../speakerLabel";
import { textDir } from "../textDir";
import { cutAtMarks } from "../../../shared/search";
import type { Marker, TranscriptSegment } from "../../../shared/types";

interface Props {
  recId: string;
  segs: TranscriptSegment[];
  /** shown between the lines, at their times */
  markers: Marker[];
  onStill: (marker: Marker) => void;
  /** the meeting has audio to play; a marker's time is a control only then */
  playable: boolean;
  curTime: number;
  /** keep the segment being played in view */
  follow: boolean;
  colorOf: (name: string) => string;
  onSeek: (sec: number) => void;
  /** where a searched phrase is in each line's text, by line */
  marks?: Map<number, [number, number][]>;
  /** a line to bring into view; `n` changes each time one is asked for */
  shown?: { line: number; n: number } | null;
  /** the line an answer's link last showed, marked until another is */
  cited?: number | null;
}

/** segments playing at `t`; overlap is common (two people at once) */
export const playingAt = (segs: TranscriptSegment[], t: number): number[] =>
  t > 0
    ? segs.flatMap((s, i) => (s.start <= t && t < s.end ? [i] : []))
    : [];

export default function Transcript({
  recId,
  segs,
  markers,
  onStill,
  playable,
  curTime,
  follow,
  colorOf,
  onSeek,
  marks,
  shown,
  cited,
}: Props) {
  const box = useRef<HTMLDivElement>(null);
  const playing = playingAt(segs, curTime);
  // follow the most recent voice
  const active = playing.length ? playing[playing.length - 1] : -1;
  const places = useMemo(
    () =>
      markerPlaces(
        segs.map((s) => s.start),
        markers,
      ),
    [segs, markers],
  );
  const markerRows = (slot: number) =>
    places[slot].map((m) => (
      <MarkerRow
        key={`m${m.id}`}
        recId={recId}
        marker={m}
        onSeek={playable ? onSeek : undefined}
        onStill={onStill}
      />
    ));

  // the transcript scrolls with the page, so the page is what moves: a row
  // is brought a third of the way down its scroller
  const bring = (line: number, behavior: ScrollBehavior) => {
    const seg = box.current?.querySelector<HTMLElement>(`[data-i="${line}"]`);
    const scroller = box.current?.closest<HTMLElement>(".doc");
    if (!seg || !scroller) return;
    const top =
      seg.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop;
    scroller.scrollTo({ top: top - scroller.clientHeight / 3, behavior });
  };

  useEffect(() => {
    if (follow) bring(active, "smooth");
  }, [active, follow]);

  // A line opened from a search result or an answer's link is shown whether
  // or not the page follows playback. This runs after the effect above so
  // that, when both move the page at once, it is this line the page stops at.
  const asked = shown?.n;
  useEffect(() => {
    if (shown) bring(shown.line, "auto");
  }, [asked]);

  return (
    <div className="tx" ref={box}>
      {segs.map((s, i) => {
        const prev = segs[i - 1];
        const turn = !prev || prev.speaker !== s.speaker;
        const who = speakerLabel(s.speaker, s.cluster);
        let cls = turn ? "seg turn" : "seg";
        if (playing.includes(i)) cls += " on";
        if (cited === i) cls += " cited";
        return (
          <Fragment key={i}>
            {markerRows(i)}
            <p
              className={cls}
              // the row, not just its text: a Hebrew row puts its speaker on the
              // right, where a Hebrew reader starts the line
              dir={textDir(s.text)}
              style={{ "--sc": colorOf(s.speaker) } as CSSProperties}
              data-i={i}
            >
              <button
                className="seg-who"
                title="Play from here"
                onClick={() => onSeek(s.start)}
              >
                {turn && <b dir={textDir(who)}>{who}</b>}
                <time>{fmtTs(s.start)}</time>
              </button>
              <span className="seg-text">
                {marks?.has(i)
                  ? cutAtMarks(s.text, marks.get(i)!).map((part, k) =>
                      k % 2 ? <mark key={k}>{part}</mark> : part,
                    )
                  : s.text}
              </span>
            </p>
          </Fragment>
        );
      })}
      {markerRows(segs.length)}
    </div>
  );
}
