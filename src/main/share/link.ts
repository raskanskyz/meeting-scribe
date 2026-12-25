import { createHash } from "node:crypto";
import type { TranscriptSegment } from "../../shared/types.ts";

/** Captures of one meeting find each other by rules that read only what the
 *  library already holds, so every Mac reaches the same answer with no server
 *  (spec.md section 10). */

export const LINK_AT = 0.3;
export const OFFER_AT = 0.1;
export const MIN_OVERLAP_MS = 5 * 60_000;
export const WINDOW_MS = 5 * 60_000;
const PHRASE_WORDS = 4;
/** a window where the sparser capture has fewer phrases is silence, not evidence */
const MIN_WINDOW_PHRASES = 10;
const MIN_ANCHORS = 10;
const NAME_OVERLAP = 0.7;
/** a speaker with less talk than this is too little to name */
const MIN_NAME_TALK_SEC = 20;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** `cal:` plus SHA-256 of the normalised calendar UID and the occurrence
 *  start in UTC. Only a hash leaves the Mac, never the UID. A recurring
 *  event shares one UID, so the occurrence start tells its meetings apart. */
export function calendarKey(uid: string, occurrenceStart: string | Date): string | null {
  const id = uid.normalize("NFKC").trim().toLowerCase();
  const t = new Date(occurrenceStart).getTime();
  if (!id || Number.isNaN(t)) return null;
  const utc = new Date(Math.floor(t / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
  return `cal:${sha256(`${id}\n${utc}`)}`;
}

export interface LinkCapture {
  /** the id of the row in the meeting list */
  id: string;
  key: string;
  writer: string;
  /** phone or file captures do not come from the recorder's own Mac */
  source: string;
  startMs: number;
  durationSec: number;
  hasSummary: boolean;
  /** the number of speakers with a real name rather than "Speaker N" */
  namedSpeakers: number;
  /** the person whose Mac made this capture; absent when audio came from elsewhere */
  recorder?: string;
  segments: readonly TranscriptSegment[];
}

const PLACEHOLDER = /^Speaker \d+$/;
export const isNamed = (name: string): boolean => !!name.trim() && !PLACEHOLDER.test(name.trim());

/** summary, then most named speakers, then longest, then lowest writer id;
 *  every Mac applies the same order to the same captures */
export function pickPrimary<T extends Pick<LinkCapture, "id" | "writer" | "hasSummary" | "namedSpeakers" | "durationSec">>(caps: readonly T[]): T {
  return [...caps].sort(
    (a, b) =>
      Number(b.hasSummary) - Number(a.hasSummary) ||
      b.namedSpeakers - a.namedSpeakers ||
      b.durationSec - a.durationSec ||
      (a.writer < b.writer ? -1 : a.writer > b.writer ? 1 : 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )[0];
}

export interface Phrase {
  text: string;
  /** milliseconds on the capture's own clock, as a Unix time */
  at: number;
}

const words = (text: string): string[] =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** every run of four words inside a segment, dated by where the run's first
 *  word falls in the segment. Runs never cross a segment: another speaker's
 *  turn can be cut differently in another capture. */
export function phrasesOf(segs: readonly TranscriptSegment[], startMs: number): Phrase[] {
  const out: Phrase[] = [];
  for (const s of segs) {
    const w = words(s.text);
    for (let i = 0; i + PHRASE_WORDS <= w.length; i++) {
      const frac = w.length > 1 ? i / w.length : 0;
      out.push({ text: w.slice(i, i + PHRASE_WORDS).join(" "), at: startMs + (s.start + frac * (s.end - s.start)) * 1000 });
    }
  }
  return out;
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const countBy = (ps: readonly Phrase[]): Map<string, Phrase[]> => {
  const m = new Map<string, Phrase[]>();
  for (const p of ps) (m.get(p.text) ?? m.set(p.text, []).get(p.text)!).push(p);
  return m;
};

export interface TextMatch {
  /** the median over five-minute windows of the share of phrases the sparser
   *  capture has that the other has in the same window */
  score: number;
  /** add this to the first capture's times to get the second's */
  offsetMs: number;
  windows: number;
}

/** The clock offset is the median time difference of phrases that occur once
 *  in each capture; with the offset removed, the score is the median share of
 *  the sparser capture's phrases found in the other's same five minutes. */
export function matchText(a: readonly Phrase[], b: readonly Phrase[]): TextMatch {
  const ca = countBy(a);
  const cb = countBy(b);
  const diffs: number[] = [];
  for (const [text, pa] of ca) {
    const pb = cb.get(text);
    if (pa.length === 1 && pb?.length === 1) diffs.push(pb[0].at - pa[0].at);
  }
  const offsetMs = diffs.length >= MIN_ANCHORS ? Math.round(median(diffs)) : 0;
  if (!a.length || !b.length) return { score: 0, offsetMs, windows: 0 };
  const bAt = b.map((p) => ({ text: p.text, at: p.at - offsetMs }));
  const span = (ps: readonly { at: number }[]) => ps.reduce((r, p) => ({ lo: Math.min(r.lo, p.at), hi: Math.max(r.hi, p.at) }), { lo: Infinity, hi: -Infinity });
  const [sa, sb] = [span(a), span(bAt)];
  const lo = Math.max(sa.lo, sb.lo);
  const hi = Math.min(sa.hi, sb.hi);
  const shares: number[] = [];
  for (let w = lo; w + WINDOW_MS / 2 <= hi; w += WINDOW_MS) {
    const inA = new Set(a.filter((p) => p.at >= w && p.at < w + WINDOW_MS).map((p) => p.text));
    const inB = new Set(bAt.filter((p) => p.at >= w && p.at < w + WINDOW_MS).map((p) => p.text));
    const small = inA.size <= inB.size ? inA : inB;
    const big = small === inA ? inB : inA;
    if (small.size < MIN_WINDOW_PHRASES) continue;
    let hit = 0;
    for (const t of small) if (big.has(t)) hit++;
    shares.push(hit / small.size);
  }
  return { score: shares.length ? median(shares) : 0, offsetMs, windows: shares.length };
}

export const overlapMs = (a: Pick<LinkCapture, "startMs" | "durationSec">, b: Pick<LinkCapture, "startMs" | "durationSec">): number =>
  Math.min(a.startMs + a.durationSec * 1000, b.startMs + b.durationSec * 1000) - Math.max(a.startMs, b.startMs);

/** captures that may be matched by text: different writers (or a phone or
 *  file against a Mac capture), different keys, overlapping five minutes or more */
export function isCandidate(a: LinkCapture, b: LinkCapture): boolean {
  if (a.key === b.key) return false;
  const sameMachine = a.writer === b.writer && (a.source === "phone" || a.source === "import") === (b.source === "phone" || b.source === "import");
  return !sameMachine && overlapMs(a, b) >= MIN_OVERLAP_MS;
}

/** a pair of captures, with the text match that tied them */
export interface Link {
  a: string;
  b: string;
  /** "key" for one calendar event; "text" for matched speech; "chosen" when a person said yes */
  by: "key" | "text" | "chosen";
  score?: number;
  /** add to a's times to get b's */
  offsetMs?: number;
}

export interface Offer {
  a: string;
  b: string;
  score: number;
  offsetMs: number;
}

export interface Grouping {
  /** each meeting: its captures, primary first */
  meetings: { primary: string; ids: string[] }[];
  links: Link[];
  offers: Offer[];
}

export interface GroupOptions {
  /** the text match of two captures; the caller may cache it */
  compare(a: LinkCapture, b: LinkCapture): TextMatch | Promise<TextMatch>;
  /** pairs a person answered about, as `<a>|<b>` with the ids sorted */
  answers?: Record<string, "yes" | "no">;
}

export const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

export async function groupCaptures(caps: readonly LinkCapture[], o: GroupOptions): Promise<Grouping> {
  const parent = new Map(caps.map((c) => [c.id, c.id]));
  const find = (x: string): string => {
    while (parent.get(x) !== x) x = parent.get(x)!;
    return x;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb);
  };
  const links: Link[] = [];
  const offers: Offer[] = [];

  const byKey = new Map<string, LinkCapture[]>();
  for (const c of caps) (byKey.get(c.key) ?? byKey.set(c.key, []).get(c.key)!).push(c);
  for (const group of byKey.values()) {
    group.sort((x, y) => (x.id < y.id ? -1 : 1));
    for (let i = 1; i < group.length; i++) {
      union(group[0].id, group[i].id);
      // the text gives the clock offset even when the event already says it is one meeting
      const m = await o.compare(group[0], group[i]);
      links.push({ a: group[0].id, b: group[i].id, by: "key", score: m.score, offsetMs: m.offsetMs });
    }
  }

  const sorted = [...caps].sort((x, y) => (x.id < y.id ? -1 : 1));
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const [a, b] = [sorted[i], sorted[j]];
      if (!isCandidate(a, b)) continue;
      const answer = o.answers?.[pairKey(a.id, b.id)];
      if (answer === "no") continue;
      const m = await o.compare(a, b);
      if (answer === "yes" || m.score >= LINK_AT) {
        union(a.id, b.id);
        links.push({ a: a.id, b: b.id, by: answer === "yes" ? "chosen" : "text", score: m.score, offsetMs: m.offsetMs });
      } else if (m.score >= OFFER_AT) {
        offers.push({ a: a.id, b: b.id, score: m.score, offsetMs: m.offsetMs });
      }
    }
  }

  const members = new Map<string, LinkCapture[]>();
  for (const c of caps) (members.get(find(c.id)) ?? members.set(find(c.id), []).get(find(c.id))!).push(c);
  const meetings = [...members.values()].map((m) => {
    const primary = pickPrimary(m);
    return { primary: primary.id, ids: [primary.id, ...m.filter((c) => c !== primary).map((c) => c.id).sort()] };
  });
  // an offer between captures that ended up in one meeting by another route is moot
  const open = offers.filter((x) => find(x.a) !== find(x.b));
  return { meetings, links, offers: open };
}

export interface NameOffer {
  /** the capture holding the unnamed speaker */
  id: string;
  cluster: string;
  /** the unnamed speaker's name now, such as Speaker 2 */
  speaker: string;
  name: string;
  /** the share of the speaker's talk inside the recorder's turns */
  share: number;
  /** the capture whose recorder this is */
  from: string;
}

/** An unnamed speaker in one capture who talks while another capture's
 *  recorder talks, at least 70% of the time, is offered that recorder's name.
 *  No voiceprint is read: only who spoke when, shifted by the link's clock offset. */
export function nameOffers(caps: readonly LinkCapture[], links: readonly Link[]): NameOffer[] {
  const byId = new Map(caps.map((c) => [c.id, c]));
  const out = new Map<string, NameOffer>();
  const turns = (c: LinkCapture, pick: (s: TranscriptSegment) => boolean, shiftMs: number): [number, number][] =>
    c.segments.filter(pick).map((s) => [c.startMs + s.start * 1000 + shiftMs, c.startMs + s.end * 1000 + shiftMs]);

  for (const l of links) {
    for (const [x, y, shift] of [
      [l.a, l.b, l.offsetMs ?? 0],
      [l.b, l.a, -(l.offsetMs ?? 0)],
    ] as const) {
      const rec = byId.get(x);
      const other = byId.get(y);
      if (!rec?.recorder || !isNamed(rec.recorder) || !other) continue;
      // the recorder's turns, on the other capture's clock
      const theirs = turns(rec, (s) => s.speaker === rec.recorder, shift);
      if (!theirs.length) continue;
      const clusters = new Map<string, TranscriptSegment[]>();
      for (const s of other.segments) {
        if (!isNamed(s.speaker) && s.cluster) (clusters.get(s.cluster) ?? clusters.set(s.cluster, []).get(s.cluster)!).push(s);
      }
      for (const [cluster, segs] of clusters) {
        const mine: [number, number][] = segs.map((s) => [other.startMs + s.start * 1000, other.startMs + s.end * 1000]);
        const talk = mine.reduce((n, [s, e]) => n + (e - s), 0);
        if (talk < MIN_NAME_TALK_SEC * 1000) continue;
        let both = 0;
        for (const [s, e] of mine) for (const [rs, re] of theirs) both += Math.max(0, Math.min(e, re) - Math.max(s, rs));
        const share = both / talk;
        if (share < NAME_OVERLAP) continue;
        const k = `${y}|${cluster}`;
        if (!out.has(k) || out.get(k)!.share < share) out.set(k, { id: y, cluster, speaker: segs[0].speaker, name: rec.recorder, share, from: x });
      }
    }
  }
  return [...out.values()];
}
