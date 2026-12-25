import { useEffect, useRef, type CSSProperties } from "react";
import { fmtTs } from "../fmt";
import { speakerLabel } from "../speakerLabel";
import { textDir } from "../textDir";
import type { TranscriptSegment } from "../../../shared/types";

interface Props {
  segs: TranscriptSegment[];
  curTime: number;
  /** keep the segment being played in view */
  follow: boolean;
  colorOf: (name: string) => string;
  onSeek: (sec: number) => void;
}

/** segments playing at `t`; overlap is common (two people at once) */
export const playingAt = (segs: TranscriptSegment[], t: number): number[] =>
  t > 0
    ? segs.flatMap((s, i) => (s.start <= t && t < s.end ? [i] : []))
    : [];

export default function Transcript({
  segs,
  curTime,
  follow,
  colorOf,
  onSeek,
}: Props) {
  const box = useRef<HTMLDivElement>(null);
  const playing = playingAt(segs, curTime);
  // follow the most recent voice
  const active = playing.length ? playing[playing.length - 1] : -1;

  // the transcript scrolls with the page, so the page is what moves: the live
  // row is brought a third of the way down its scroller
  useEffect(() => {
    const seg = box.current?.querySelector<HTMLElement>(`[data-i="${active}"]`);
    const scroller = box.current?.closest<HTMLElement>(".doc");
    if (!follow || !seg || !scroller) return;
    const top =
      seg.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop;
    scroller.scrollTo({
      top: top - scroller.clientHeight / 3,
      behavior: "smooth",
    });
  }, [active, follow]);

  return (
    <div className="tx" ref={box}>
      {segs.map((s, i) => {
        const prev = segs[i - 1];
        const turn = !prev || prev.speaker !== s.speaker;
        const who = speakerLabel(s.speaker, s.cluster);
        let cls = turn ? "seg turn" : "seg";
        if (playing.includes(i)) cls += " on";
        return (
          <p
            className={cls}
            // the row, not just its text: a Hebrew row puts its speaker on the
            // right, where a Hebrew reader starts the line
            dir={textDir(s.text)}
            style={{ "--sc": colorOf(s.speaker) } as CSSProperties}
            key={i}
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
            <span className="seg-text">{s.text}</span>
          </p>
        );
      })}
    </div>
  );
}
