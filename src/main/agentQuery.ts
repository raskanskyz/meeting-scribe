import type { DatabaseSync } from "node:sqlite";
import { withoutFrontMatter } from "./agentIndex.ts";

/** an answer never passes this many characters unless `--max` raises it */
export const DEFAULT_MAX_CHARS = 4000;
/** `excerpt` shows this many seconds around the time asked for */
export const DEFAULT_WINDOW_SEC = 120;
/** FTS5 trigram finds nothing for a term of fewer letters than this */
export const TRIGRAM = 3;

interface MeetingRow {
  id: string;
  scope: string;
  title: string;
  date: string;
  start: string;
  duration_min: number;
  people: string;
  recorded_by: string | null;
}

/** Whole lines up to `max` characters, then one line saying what was left out. */
export function cap(lines: readonly string[], max: number, hint = "narrow the query or raise --max"): string {
  const budget = Math.max(80, max);
  const out: string[] = [];
  let used = 0;
  for (let i = 0; i < lines.length; i++) {
    const room = budget - used - 120; // keeps room for the closing line
    const cost = lines[i].length + 1;
    if (cost > room) {
      if (out.length === 0) {
        // one line longer than the whole answer: cut it, never return nothing
        out.push(Array.from(lines[i]).slice(0, Math.max(0, room - 1)).join("") + "…");
      }
      const left = lines.length - out.length;
      out.push(`(${left} more line${left === 1 ? "" : "s"} left out at ${budget} characters: ${hint})`);
      return out.join("\n");
    }
    out.push(lines[i]);
    used += cost;
  }
  return out.join("\n");
}

export const clock = (sec: number): string => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
};

/** seconds from `90`, `1:30` or `1:02:03` */
export function parseAt(v: string): number | null {
  if (/^\d+(\.\d+)?$/.test(v)) return Number(v);
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(v);
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
}

const flat = (s: string) => s.replace(/\s+/g, " ").trim();

/** the text around the first of `terms` found in `text`, as spoken */
export function snippet(text: string, terms: readonly string[], radius = 70): string {
  const t = flat(text);
  const low = t.toLowerCase();
  let at = -1;
  for (const term of terms) {
    const i = low.indexOf(term.toLowerCase());
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at < 0) return t.length > radius * 2 ? t.slice(0, radius * 2) + "…" : t;
  const from = Math.max(0, at - radius);
  const to = Math.min(t.length, at + radius);
  return `${from > 0 ? "…" : ""}${t.slice(from, to)}${to < t.length ? "…" : ""}`;
}

// Hebrew points: nobody types them and no transcriber writes them
const POINTS = /[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7]/g;
const HEBREW_PREFIX = /^[והבכלמש]/;

/** The words of a question that can be looked up, each with the forms it may
 *  take in a transcript: Hebrew attaches ו, ה, ב, כ, ל, מ and ש to the next word. */
export function queryTerms(query: string): { words: string[][]; short: string } {
  const words = query
    .normalize("NFKC")
    .replace(POINTS, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const long = words.filter((w) => Array.from(w).length >= TRIGRAM);
  const variants = long.map((w) => {
    const forms = new Set([w]);
    let cur = w;
    for (let i = 0; i < 2; i++) {
      if (Array.from(cur).length >= 5 && HEBREW_PREFIX.test(cur)) {
        cur = Array.from(cur).slice(1).join("");
        forms.add(cur);
      }
    }
    return [...forms];
  });
  return { words: variants, short: flat(query.normalize("NFKC").replace(POINTS, "")) };
}

const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;
const group = (forms: string[]) => (forms.length === 1 ? quote(forms[0]) : `(${forms.map(quote).join(" OR ")})`);
const like = (s: string) => `%${s.replace(/[\\%_]/g, "\\$&")}%`;

export interface DigestHit {
  id: string;
  title: string;
  date: string;
  text: string;
}
export interface TurnHit {
  id: string;
  title: string;
  at: number;
  speaker: string;
  text: string;
}

/** every form of every term: what a snippet is centred on */
const flatTerms = (words: string[][]) => words.flat();

/** Digest and transcript matches for a typed question. All the words first;
 *  when no digest or turn holds them all, any of them, best match first. A
 *  question with no word of three letters is looked up as typed with LIKE. */
export function searchIndex(
  db: DatabaseSync,
  query: string,
  o: { scope?: string; digests?: number; turns?: number } = {},
): { digests: DigestHit[]; turns: TurnHit[]; terms: string[] } {
  const { words, short } = queryTerms(query);
  const nDigests = o.digests ?? 6;
  const nTurns = o.turns ?? 10;
  const scopeSql = o.scope ? "AND m.scope IN (?, 'both')" : "";
  const scopeArgs = o.scope ? [o.scope === "local" ? "local" : "shared"] : [];

  const digestRows = (sql: string, args: (string | number)[]) =>
    db.prepare(sql).all(...args, ...scopeArgs, nDigests) as { id: string; title: string; date: string; body: string }[];
  const turnRows = (sql: string, args: (string | number)[]) =>
    db.prepare(sql).all(...args, ...scopeArgs, nTurns) as { id: string; title: string; start: number; speaker: string; text: string }[];

  const dFts = `SELECT m.id, m.title, m.date, d.body FROM digests_fts f JOIN digests d ON d.rowid = f.rowid JOIN meetings m ON m.id = d.meeting_id WHERE digests_fts MATCH ? ${scopeSql} ORDER BY bm25(digests_fts) LIMIT ?`;
  const tFts = `SELECT m.id, m.title, t.start, t.speaker, t.text FROM turns_fts f JOIN turns t ON t.id = f.rowid JOIN meetings m ON m.id = t.meeting_id WHERE turns_fts MATCH ? ${scopeSql} ORDER BY bm25(turns_fts) LIMIT ?`;

  let d: ReturnType<typeof digestRows> = [];
  let t: ReturnType<typeof turnRows> = [];
  let terms: string[];
  if (words.length) {
    terms = flatTerms(words);
    const all = words.map(group).join(" AND ");
    d = digestRows(dFts, [all]);
    t = turnRows(tFts, [all]);
    if (!d.length && !t.length && words.length > 1) {
      const any = words.map(group).join(" OR ");
      d = digestRows(dFts, [any]);
      t = turnRows(tFts, [any]);
    }
  } else {
    if (!short) return { digests: [], turns: [], terms: [] };
    terms = [short];
    const p = like(short);
    d = digestRows(
      `SELECT m.id, m.title, m.date, d.body FROM digests d JOIN meetings m ON m.id = d.meeting_id WHERE d.body LIKE ? ESCAPE '\\' ${scopeSql} ORDER BY m.start DESC LIMIT ?`,
      [p],
    );
    t = turnRows(
      `SELECT m.id, m.title, t.start, t.speaker, t.text FROM turns t JOIN meetings m ON m.id = t.meeting_id WHERE t.text LIKE ? ESCAPE '\\' ${scopeSql} ORDER BY m.start DESC, t.start LIMIT ?`,
      [p],
    );
  }
  return {
    terms,
    digests: d.map((r) => ({ id: r.id, title: r.title, date: r.date, text: snippet(bodyOf(r.body), terms) })),
    turns: t.map((r) => ({ id: r.id, title: r.title, at: r.start, speaker: r.speaker, text: snippet(r.text, terms) })),
  };
}

const bodyOf = withoutFrontMatter;

export function resolveId(db: DatabaseSync, given: string): { id: string } | { error: string } {
  const exact = db.prepare("SELECT id FROM meetings WHERE id = ?").get(given) as { id: string } | undefined;
  if (exact) return { id: exact.id };
  const like = given.replace(/[\\%_]/g, "\\$&") + "%";
  const rows = db.prepare("SELECT id FROM meetings WHERE id LIKE ? ESCAPE '\\' ORDER BY id LIMIT 6").all(like) as { id: string }[];
  if (rows.length === 1) return { id: rows[0].id };
  if (!rows.length) return { error: `No meeting has the id ${given}. Run list to see ids.` };
  return { error: `More than one meeting starts with ${given}: ${rows.map((r) => r.id).join(", ")}. Give more of the id.` };
}

const people = (json: string): string => (JSON.parse(json) as string[]).join(", ");

export function list(db: DatabaseSync, o: { limit?: number; since?: string; scope?: string }, max: number): string {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (o.since) {
    where.push("date >= ?");
    args.push(o.since);
  }
  if (o.scope) {
    where.push("scope IN (?, 'both')");
    args.push(o.scope === "local" ? "local" : "shared");
  }
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM meetings ${where.length ? "WHERE " + where.join(" AND ") : ""}`).get(...args) as { n: number }).n;
  const rows = db
    .prepare(`SELECT * FROM meetings ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY start DESC LIMIT ?`)
    .all(...args, o.limit ?? 20) as unknown as MeetingRow[];
  if (!rows.length) return "No meetings. Nothing is indexed yet, or none matches.";
  const lines = [`${rows.length} of ${total} meetings, newest first. Next: digest <id>.`];
  for (const r of rows) {
    const who = people(r.people);
    lines.push(`${r.id} | ${r.date} | ${r.duration_min} min | ${r.scope} | ${r.title}${who ? ` | ${who}` : ""}`);
  }
  return cap(lines, max, "use --limit or --since to narrow the list");
}

export function search(db: DatabaseSync, query: string, o: { scope?: string }, max: number): string {
  const r = searchIndex(db, query, o);
  if (!r.digests.length && !r.turns.length) return `Nothing matches "${query}". Try fewer or different words.`;
  const lines = [`Matches for "${query}". Next: digest <id>, or excerpt <id> --at <seconds>.`];
  for (const h of r.digests) lines.push(`[digest] ${h.id} | ${h.date} | ${h.title}: ${h.text}`);
  for (const h of r.turns) lines.push(`[said] ${h.id} @${Math.floor(h.at)}s (${clock(h.at)}) | ${h.title} | ${h.speaker}: ${h.text}`);
  return cap(lines, max);
}

export function digest(db: DatabaseSync, id: string, max: number): string {
  const found = resolveId(db, id);
  if ("error" in found) return found.error;
  const row = db.prepare("SELECT body FROM digests WHERE meeting_id = ?").get(found.id) as { body: string } | undefined;
  const lines = [`id: ${found.id}`, ...(row?.body ?? "").split("\n"), "", `Next: excerpt ${found.id} --at <seconds> for what was said.`];
  return cap(lines, max, "the digest is longer than --max; raise it");
}

export function excerpt(db: DatabaseSync, id: string, at: number, windowSec: number, max: number): string {
  const found = resolveId(db, id);
  if ("error" in found) return found.error;
  const half = windowSec / 2;
  const rows = db
    .prepare("SELECT start, speaker, text FROM turns WHERE meeting_id = ? AND end >= ? AND start <= ? ORDER BY start, ord")
    .all(found.id, at - half, at + half) as { start: number; speaker: string; text: string }[];
  if (!rows.length) return `${found.id} has no speech between ${clock(Math.max(0, at - half))} and ${clock(at + half)}.`;
  const lines = [`${found.id} | ${clock(Math.max(0, at - half))} to ${clock(at + half)}`];
  for (const r of rows) lines.push(`[${clock(r.start)}] ${r.speaker}: ${flat(r.text)}`);
  return cap(lines, max, "use a smaller --window");
}

export function actions(db: DatabaseSync, o: { meeting?: string; owner?: string; all?: boolean; limit?: number }, max: number): string {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (o.meeting) {
    const found = resolveId(db, o.meeting);
    if ("error" in found) return found.error;
    where.push("a.meeting_id = ?");
    args.push(found.id);
  }
  if (o.owner) {
    where.push("a.owner LIKE ? ESCAPE '\\'");
    args.push(like(o.owner));
  }
  if (!o.all) where.push("a.done = 0");
  const rows = db
    .prepare(
      `SELECT a.meeting_id, m.date, a.owner, a.text, a.done FROM action_items a JOIN meetings m ON m.id = a.meeting_id ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY m.start DESC, a.ord LIMIT ?`,
    )
    .all(...args, o.limit ?? 50) as { meeting_id: string; date: string; owner: string | null; text: string; done: number }[];
  if (!rows.length) return o.all ? "No action items." : "No open action items. Add --all to include done ones.";
  const lines = [`${rows.length} action item${rows.length === 1 ? "" : "s"}${o.all ? "" : " (open)"}, newest meeting first. Next: digest <id>.`];
  for (const r of rows) lines.push(`${r.meeting_id} | ${r.date} | ${r.done ? "[x]" : "[ ]"} ${r.owner ? `${r.owner}: ` : ""}${flat(r.text)}`);
  return cap(lines, max, "use --meeting, --owner or --limit");
}
