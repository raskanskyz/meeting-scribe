import type { TranscriptSegment } from "./types";

/** one transcript line a searched phrase was found in */
export interface SearchHit {
  /** the line's place in the saved transcript */
  line: number;
  /** seconds into the recording where the line starts */
  start: number;
  speaker: string;
  cluster?: string;
  /** the line around the phrase: text as spoken and the phrase found in it,
   *  in turn, starting with text as spoken (empty when the phrase leads) */
  parts: string[];
}

/** the lines of one meeting a searched phrase was found in */
export interface TranscriptMatch {
  id: string;
  /** how many lines hold the phrase; `hits` may list fewer */
  total: number;
  hits: SearchHit[];
}

/** a transcript laid out as one text to search */
export interface SearchText {
  /** every line as saved: a space joins the lines of one turn and a line
   *  break ends the turn, so a phrase is found across the lines one person
   *  said in a row and never across two people */
  text: string;
  /** where each line starts in `text` */
  at: number[];
  lines: Pick<TranscriptSegment, "start" | "speaker" | "cluster">[];
}

/** lines listed under a meeting in the results */
export const LINES_SHOWN = 3;
/** lines listed once the person asks for all of a meeting's */
export const LINES_OPENED = 200;

/** spoken words are searched from this many letters: one letter is in nearly
 *  every line of every meeting */
export const MIN_PHRASE = 2;

// Hebrew points and the direction marks that come with pasted text: no
// transcriber writes either
const TYPED_ONLY =
  /[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7\p{Cf}]/gu;

// Characters one of which is typed where a transcript may hold another: a
// Hebrew letter and the form it takes at a word's end, so the word is found
// with a suffix (מחירון in המחירונים); and the quote marks and hyphens a
// keyboard, a Hebrew keyboard and an AI model each write (מנכ"ל, ה-API)
const SAME = ["כך", "מם", "נן", "פף", "צץ", "'’‘׳", '"“”״', "-־‐‑–"].map(
  (set) => ({ set, source: `[${set.replace("-", "\\-")}]` }),
);

const literal = (ch: string) => ch.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

/**
 * The pattern that finds a typed phrase in transcripts, or null when what was
 * typed is too short to search spoken words for.
 *
 * It finds the phrase anywhere in a word, because Hebrew attaches "the",
 * "and", "in" and "to" to the word that follows (הגירה is in ההגירה), and in
 * either letter case.
 */
export function phrasePattern(query: string): RegExp | null {
  const words = query.replace(TYPED_ONLY, "").split(/\s+/).filter(Boolean);
  if (words.join("").length < MIN_PHRASE) return null;
  const source = words
    .map((word) =>
      Array.from(
        word,
        (ch) => SAME.find((s) => s.set.includes(ch))?.source ?? literal(ch),
      ).join(""),
    )
    // any white space but the line break that ends a turn
    .join("[^\\S\\n]+");
  return new RegExp(source, "giu");
}

export function searchText(segs: TranscriptSegment[]): SearchText {
  const at: number[] = [];
  const pieces: string[] = [];
  let length = 0;
  // a parsed transcript holds a copy of the speaker's name in every line
  const names = new Map<string, string>();
  const one = (name: string) =>
    names.get(name) ?? (names.set(name, name), name);
  const lines = segs.map((s, i) => {
    if (i > 0) {
      pieces.push(segs[i - 1].speaker === s.speaker ? " " : "\n");
      length += 1;
    }
    at.push(length);
    pieces.push(s.text);
    length += s.text.length;
    return {
      start: s.start,
      speaker: one(s.speaker),
      ...(s.cluster === undefined ? {} : { cluster: one(s.cluster) }),
    };
  });
  return { text: pieces.join(""), at, lines };
}

/** the line a place in the text belongs to */
function lineAt(at: number[], pos: number): number {
  let lo = 0;
  let hi = at.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (at[mid] <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

const lineEnd = (t: SearchText, line: number) =>
  line + 1 < t.at.length ? t.at[line + 1] - 1 : t.text.length;

/** each place the phrase is found, as [from, to) in the text */
function places(t: SearchText, phrase: RegExp): [number, number][] {
  const found: [number, number][] = [];
  phrase.lastIndex = 0;
  for (let m = phrase.exec(t.text); m; m = phrase.exec(t.text))
    found.push([m.index, m.index + m[0].length]);
  return found;
}

// A result is one or two lines of a narrow list: what comes before the phrase
// is kept short so the phrase itself is always in view
const LEAD = 28;
const TAIL = 110;

/**
 * The lines the phrase is found in, in the order they were said, the first
 * `max` of them with the words around the phrase. A phrase said across two
 * lines belongs to the line it starts in.
 */
export function findLines(
  t: SearchText,
  phrase: RegExp,
  max: number,
): { total: number; hits: SearchHit[] } {
  const found = places(t, phrase);
  // each line's first place, by line
  const firstIn = new Map<number, number>();
  found.forEach(([from], k) => {
    const line = lineAt(t.at, from);
    if (!firstIn.has(line)) firstIn.set(line, k);
  });
  const hits: SearchHit[] = [];
  for (const [line, k] of firstIn) {
    if (hits.length >= max) break;
    const [first, firstEnd] = found[k];
    const lineFrom = t.at[line];
    // a phrase that runs into the next line brings that line with it
    const lineTo = lineEnd(t, lineAt(t.at, firstEnd - 1));
    let from = lineFrom;
    if (first - lineFrom > LEAD) {
      const space = t.text.indexOf(" ", first - LEAD);
      from = space !== -1 && space < first ? space + 1 : first - LEAD;
    }
    let to = lineTo;
    if (lineTo - firstEnd > TAIL) {
      const space = t.text.lastIndexOf(" ", firstEnd + TAIL);
      to = space > firstEnd ? space : firstEnd + TAIL;
    }
    const parts: string[] = [];
    let pos = from;
    for (let n = k; n < found.length && found[n][0] < to; n++) {
      const [a, b] = found[n];
      parts.push(t.text.slice(pos, a), t.text.slice(a, Math.min(b, to)));
      pos = Math.min(b, to);
    }
    parts.push(t.text.slice(pos, to));
    if (from > lineFrom) parts[0] = `…${parts[0]}`;
    if (to < lineTo) parts[parts.length - 1] += "…";
    hits.push({ line, ...t.lines[line], parts });
  }
  return { total: firstIn.size, hits };
}

/**
 * Where the phrase is in each line's own text, by line, for marking it in the
 * open transcript. A phrase said across two lines is marked in both.
 */
export function lineMarks(
  t: SearchText,
  phrase: RegExp,
): Map<number, [number, number][]> {
  const marks = new Map<number, [number, number][]>();
  for (const [from, to] of places(t, phrase)) {
    const last = lineAt(t.at, to - 1);
    for (let line = lineAt(t.at, from); line <= last; line++) {
      const a = Math.max(from, t.at[line]) - t.at[line];
      const b = Math.min(to, lineEnd(t, line)) - t.at[line];
      if (b <= a) continue;
      const inLine = marks.get(line);
      if (inLine) inLine.push([a, b]);
      else marks.set(line, [[a, b]]);
    }
  }
  return marks;
}

/** a line's text cut at its marks: text as spoken and marked text in turn,
 *  starting with text as spoken */
export function cutAtMarks(text: string, marks: [number, number][]): string[] {
  const parts: string[] = [];
  let pos = 0;
  for (const [a, b] of marks) {
    parts.push(text.slice(pos, a), text.slice(a, b));
    pos = b;
  }
  parts.push(text.slice(pos));
  return parts;
}
