import type { TranscriptSegment } from "../../shared/types.ts";
import { isNamed, phrasesOf, type LinkCapture, type Phrase } from "./link.ts";

/** Merging captures of one meeting into one transcript (spec.md section 11).
 *  It reads only the captures' published text: segments, speaker labels and
 *  each capture's recorder name. No audio and no voiceprint is used. */

/** fewer shared phrases than this and the clocks cannot be told apart from chance */
export const MIN_PAIRS = 20;
/** the fit may not be looser than this: it is shorter than a typical turn */
export const MAX_SPREAD_SEC = 1;
/** a primary turn is dropped when another recorder's own turns cover more than this share of it */
export const COVER_SHARE = 0.5;
/** a primary speaker whose talk another recorder's turns cover by more than this share is that recorder.
 *  Measured on the six trial meetings: pooled speaker-attributed errors are 22.7% at 0.5, 21.2% at 0.25
 *  and 19.9% at 0.22 or less, which equals replacing every other speaker. One speaker there is covered
 *  only 22% to 25%. */
export const REPLACE_SHARE = 0.2;
const FIRST_KEEP_SEC = 2;
const REFIT_SEC = [1, 0.6];
const MIN_KEPT = 10;

export interface ClockFit {
  /** primary time = offsetSec + rate * the other capture's time, both in seconds from the primary's start */
  offsetSec: number;
  rate: number;
  /** the other capture's drift against the primary, in parts per million */
  driftPpm: number;
  /** phrases that occur once in each capture, and how many the final line rests on */
  pairs: number;
  kept: number;
  /** the median distance of the phrases near the first guess from the line, in seconds */
  spreadSec: number;
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

function line(xs: number[], ys: number[]): { a: number; b: number } {
  const n = xs.length;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (xs[i] - mx) ** 2;
    sxy += (xs[i] - mx) * (ys[i] - my);
  }
  const b = sxx > 0 ? sxy / sxx : 1;
  return { a: my - b * mx, b };
}

/** Phrases that occur once in each capture give pairs of times. The first
 *  guess is the median offset; the pairs within 2 s of it are fitted by a
 *  line, and the line is refitted on the pairs within 1 s and then 0.6 s of it,
 *  so wrongly paired phrases fall away. Null when too few phrases pair or the
 *  fit is looser than 1 s. */
export function fitClock(primary: readonly Phrase[], other: readonly Phrase[], originMs: number): ClockFit | null {
  const once = (ps: readonly Phrase[]) => {
    const m = new Map<string, number | null>();
    for (const p of ps) m.set(p.text, m.has(p.text) ? null : (p.at - originMs) / 1000);
    return m;
  };
  const a = once(primary);
  const b = once(other);
  const tp: number[] = [];
  const to: number[] = [];
  for (const [text, at] of a) {
    const bt = b.get(text);
    if (at != null && bt != null) {
      tp.push(at);
      to.push(bt);
    }
  }
  if (tp.length < MIN_PAIRS) return null;
  const med = median(tp.map((t, i) => t - to[i]));
  let keep = tp.map((t, i) => Math.abs(t - to[i] - med) < FIRST_KEEP_SEC);
  const pick = (v: number[]) => v.filter((_, i) => keep[i]);
  let fit = { a: 0, b: 1 };
  for (const tol of [...REFIT_SEC, Infinity]) {
    if (keep.filter(Boolean).length < MIN_KEPT) return null;
    fit = line(pick(to), pick(tp));
    if (tol !== Infinity) keep = tp.map((t, i) => Math.abs(t - (fit.a + fit.b * to[i])) < tol);
  }
  // judged over every pair near the first guess, so phrases the refits threw out still count against the fit; pairs made by chance spread evenly over 2 s and give a median near 1 s
  const near = tp.map((t, i) => Math.abs(t - (fit.a + fit.b * to[i]))).filter((_, i) => Math.abs(tp[i] - to[i] - med) < FIRST_KEEP_SEC).sort((x, y) => x - y);
  const spreadSec = median(near);
  if (spreadSec > MAX_SPREAD_SEC) return null;
  return { offsetSec: fit.a, rate: fit.b, driftPpm: (fit.b - 1) * 1e6, pairs: tp.length, kept: keep.filter(Boolean).length, spreadSec };
}

export interface MergeInput {
  /** the primary capture first */
  captures: readonly LinkCapture[];
}

export interface MergedCapture {
  id: string;
  writer: string;
  recorder: string;
  /** null for the primary itself */
  fit: ClockFit | null;
  /** how many turns it gave the merge */
  turns: number;
}

export type MergeResult =
  | { ok: true; segments: TranscriptSegment[]; used: MergedCapture[]; skipped: { id: string; reason: string }[] }
  | { ok: false; reason: string };

/** A capture can give its own recorder's turns only when it says who the
 *  recorder is; "Speaker 2" names nobody. */
const recorderOf = (c: LinkCapture): string | null => (c.recorder && isNamed(c.recorder) ? c.recorder.trim() : null);

/** Each other capture gives only the turns of its own recorder, moved onto the
 *  primary's clock. The primary keeps its other speakers' turns except where
 *  another recorder's turns cover more than half of one. A capture whose clock
 *  cannot be fitted is left out, and the primary's transcript stands for its
 *  speaker. */
export function mergeCaptures(inp: MergeInput): MergeResult {
  const [primary, ...rest] = inp.captures;
  if (!primary) return { ok: false, reason: "no captures" };
  const origin = primary.startMs;
  const pPhrases = phrasesOf(primary.segments, primary.startMs);
  const used: MergedCapture[] = [{ id: primary.id, writer: primary.writer, recorder: recorderOf(primary) ?? "", fit: null, turns: 0 }];
  const skipped: { id: string; reason: string }[] = [];
  const given: { cap: LinkCapture; segs: TranscriptSegment[] }[] = [];

  for (const c of rest) {
    const who = recorderOf(c);
    if (!who) {
      skipped.push({ id: c.id, reason: "its recorder is not named" });
      continue;
    }
    if (c.writer === primary.writer && c.source === primary.source) {
      skipped.push({ id: c.id, reason: "same writer as the primary" });
      continue;
    }
    const fit = fitClock(pPhrases, phrasesOf(c.segments, c.startMs), origin);
    if (!fit) {
      skipped.push({ id: c.id, reason: "its clock cannot be fitted to the primary's" });
      continue;
    }
    // the fit is made on times from the primary's start, so this capture's own start is added first
    const shift = (c.startMs - origin) / 1000;
    const own = c.segments
      .filter((s) => s.speaker === who)
      // cluster ids name speakers of that capture and would collide with the primary's, so they are dropped
      .map(({ cluster: _theirs, ...s }) => ({
        ...s,
        start: fit.offsetSec + fit.rate * (s.start + shift),
        end: fit.offsetSec + fit.rate * (s.end + shift),
      }));
    if (!own.length) {
      skipped.push({ id: c.id, reason: "its recorder has no turns" });
      continue;
    }
    given.push({ cap: c, segs: own });
    used.push({ id: c.id, writer: c.writer, recorder: who, fit, turns: own.length });
  }
  if (!given.length) return { ok: false, reason: skipped.length ? skipped.map((s) => `${s.id}: ${s.reason}`).join("; ") : "no other capture" };

  const ownTurns = given.flatMap((g) => g.segs);
  const overlap = (s: TranscriptSegment, turns: readonly TranscriptSegment[]): number =>
    turns.reduce((n, o) => n + Math.max(0, Math.min(s.end, o.end) - Math.max(s.start, o.start)), 0);
  const length = (s: TranscriptSegment) => Math.max(s.end - s.start, 1e-3);
  const own = recorderOf(primary);
  // A speaker the primary heard from across the room is another capture's
  // recorder when that recorder's turns cover a fifth of the speaker's talk:
  // all of that speaker's turns are replaced, including the ones the
  // recorder's capture missed. Judging turn by turn alone left those stray
  // turns under the wrong name and cost 2 points of cpWER on the trial meetings.
  const talk = new Map<string, number>();
  for (const s of primary.segments) if (s.speaker !== own) talk.set(s.speaker, (talk.get(s.speaker) ?? 0) + length(s));
  const replaced = new Set<string>();
  for (const [speaker, total] of talk) {
    const mine = primary.segments.filter((s) => s.speaker === speaker);
    for (const g of given) if (mine.reduce((n, s) => n + overlap(s, g.segs), 0) / total > REPLACE_SHARE) replaced.add(speaker);
  }
  const kept = primary.segments.filter((s) => s.speaker === own || (!replaced.has(s.speaker) && overlap(s, ownTurns) / length(s) <= COVER_SHARE));
  used[0].turns = kept.filter((s) => s.speaker === own).length;
  const segments = [...kept, ...ownTurns].sort((x, y) => x.start - y.start || x.end - y.end);
  return { ok: true, segments, used, skipped };
}

/** merged.json: what is published beside the primary's own transcript. Clock
 *  fits are kept so a reader can tell how far each capture was moved. */
export interface MergedFile {
  captures: { writer: string; recorder: string; turns: number; offsetSec?: number; driftPpm?: number }[];
  segments: TranscriptSegment[];
}

export function mergedFile(r: Extract<MergeResult, { ok: true }>): MergedFile {
  return {
    captures: r.used.map((u) => ({
      writer: u.writer,
      recorder: u.recorder,
      turns: u.turns,
      ...(u.fit ? { offsetSec: Math.round(u.fit.offsetSec * 1000) / 1000, driftPpm: Math.round(u.fit.driftPpm * 10) / 10 } : {}),
    })),
    segments: r.segments.map((s) => ({ start: s.start, end: s.end, text: s.text, speaker: s.speaker, ...(s.cluster !== undefined ? { cluster: s.cluster } : {}) })),
  };
}
