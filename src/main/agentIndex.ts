import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { MeetingSummary, RecordingMeta, TranscriptSegment } from "./../shared/types.ts";
import { buildDigest } from "./share/digest.ts";
import { meetingKey, splitFolder, startOf } from "./share/layout.ts";

/** Bump when a table changes: an index of another version is dropped and
 *  rebuilt from the files, which is always safe because it holds nothing else. */
export const INDEX_VERSION = 1;

export interface IndexSources {
  /** the recordings folder: one folder per meeting made on this Mac */
  recordingsDir: string;
  /** the folders of the shared library's mirror, each holding `digests/` and `meetings/` */
  libraryDirs: string[];
}

/** where a meeting came from: only this Mac, the shared library, or both */
export type Scope = "local" | "shared" | "both";

export interface SyncResult {
  meetings: number;
  indexed: number;
  removed: number;
}

const SCHEMA = `
CREATE TABLE meetings (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  title TEXT NOT NULL,
  date TEXT NOT NULL,
  start TEXT NOT NULL,
  duration_min INTEGER NOT NULL,
  language TEXT,
  people TEXT NOT NULL,
  recorded_by TEXT,
  writer TEXT,
  capture TEXT,
  dir TEXT NOT NULL,
  sig TEXT NOT NULL
);
CREATE INDEX meetings_start ON meetings(start DESC);
CREATE TABLE action_items (
  id INTEGER PRIMARY KEY,
  meeting_id TEXT NOT NULL,
  ord INTEGER NOT NULL,
  owner TEXT,
  text TEXT NOT NULL,
  done INTEGER NOT NULL
);
CREATE INDEX action_items_meeting ON action_items(meeting_id);
CREATE TABLE decisions (
  id INTEGER PRIMARY KEY,
  meeting_id TEXT NOT NULL,
  ord INTEGER NOT NULL,
  text TEXT NOT NULL
);
CREATE INDEX decisions_meeting ON decisions(meeting_id);
CREATE TABLE digests (
  meeting_id TEXT PRIMARY KEY,
  body TEXT NOT NULL
);
CREATE TABLE turns (
  id INTEGER PRIMARY KEY,
  meeting_id TEXT NOT NULL,
  ord INTEGER NOT NULL,
  start REAL NOT NULL,
  end REAL NOT NULL,
  speaker TEXT NOT NULL,
  text TEXT NOT NULL
);
CREATE INDEX turns_meeting ON turns(meeting_id, start);
-- trigram: a word is found inside longer words, which is how Hebrew prefixes
-- (ה, ב, ל, ו) attach; rowid = digests.rowid and turns.id
CREATE VIRTUAL TABLE digests_fts USING fts5(body, tokenize = 'trigram');
CREATE VIRTUAL TABLE turns_fts USING fts5(text, tokenize = 'trigram');
`;

/** Opens `file`, creating or rebuilding it empty when it is missing, of
 *  another version, or damaged. */
export function openIndex(file: string): DatabaseSync {
  const removeFiles = () => {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) fs.rmSync(file + suffix, { force: true });
  };
  const attempt = (): DatabaseSync => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    db.exec("PRAGMA busy_timeout = 5000");
    const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (version === INDEX_VERSION) return db;
    const empty = !db.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get();
    if (!empty) {
      db.close();
      throw new Error("index of another version");
    }
    db.exec(SCHEMA);
    db.exec(`PRAGMA user_version = ${INDEX_VERSION}`);
    return db;
  };
  try {
    return attempt();
  } catch {
    removeFiles();
    return attempt();
  }
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fsp.readFile(file, "utf8"));
  } catch {
    return null;
  }
}

async function dirs(parent: string): Promise<string[]> {
  const ents = await fsp.readdir(parent, { withFileTypes: true }).catch(() => []);
  return ents.filter((e) => e.isDirectory()).map((e) => e.name);
}

interface Candidate {
  id: string;
  scope: "local" | "shared";
  dir: string;
  /** the digest file the library wrote, for a shared meeting */
  digestFile?: string;
}

/** the files whose change makes a meeting's rows stale, as one string */
async function signature(c: Candidate): Promise<string> {
  const files = ["meta.json", "transcript.json", "summary.json"].map((n) => path.join(c.dir, n));
  if (c.digestFile) files.push(c.digestFile);
  const parts: string[] = [];
  for (const f of files) {
    const st = await fsp.stat(f).catch(() => null);
    parts.push(st ? `${st.mtimeMs}:${st.size}` : "-");
  }
  return parts.join("|");
}

/** `key: value` lines between the two `---` of a digest; a value is plain or a JSON string/array */
export function frontMatter(text: string): Record<string, string> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const out: Record<string, string> = {};
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

/** the part of a digest a question is about: front matter holds paths and ids */
export const withoutFrontMatter = (digest: string): string => digest.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");

const unquote = (v: string | undefined): string | undefined => {
  if (v === undefined) return undefined;
  try {
    const j = JSON.parse(v);
    return typeof j === "string" ? j : v;
  } catch {
    return v;
  }
};

function peopleOf(v: string | undefined, fallback: readonly string[]): string[] {
  if (v) {
    try {
      const j = JSON.parse(v);
      if (Array.isArray(j)) return j.map(String);
    } catch {
      /* a hand-edited digest: use the meeting's own list */
    }
  }
  return [...fallback];
}

interface Loaded {
  row: {
    title: string;
    date: string;
    start: string;
    durationMin: number;
    language: string | null;
    people: string[];
    recordedBy: string | null;
    writer: string | null;
    capture: string | null;
  };
  digest: string;
  summary: MeetingSummary | null;
  turns: TranscriptSegment[];
}

async function load(c: Candidate): Promise<Loaded | null> {
  const meta = await readJson<RecordingMeta & { recordedBy?: string; writer?: string }>(path.join(c.dir, "meta.json"));
  const turns = await readJson<TranscriptSegment[]>(path.join(c.dir, "transcript.json"));
  // a meeting with no transcript has nothing to read yet
  if (!meta || !Array.isArray(turns) || !turns.length) return null;
  const summary = await readJson<MeetingSummary>(path.join(c.dir, "summary.json"));
  const start = startOf(meta);
  const people = meta.speakers ?? [];
  let digest = c.digestFile ? await fsp.readFile(c.digestFile, "utf8").catch(() => null) : null;
  const fm = digest ? frontMatter(digest) : {};
  digest ??= buildDigest({
    title: meta.title,
    key: meetingKey(meta),
    start,
    durationSec: meta.durationSec,
    people,
    recordedBy: meta.recordedBy ?? "",
    writer: meta.writer ?? "local",
    source: meta.source ?? "mac",
    folder: "",
    rev: 1,
    summary,
  });
  return {
    row: {
      title: meta.title,
      date: start.toISOString().slice(0, 10),
      start: start.toISOString(),
      durationMin: Math.max(1, Math.round(meta.durationSec / 60)),
      language: unquote(fm.language) ?? null,
      people: peopleOf(fm.people, people),
      recordedBy: unquote(fm.recorded_by) ?? meta.recordedBy ?? null,
      writer: meta.writer ?? null,
      capture: meta.captureId ?? null,
    },
    digest,
    summary,
    turns,
  };
}

/**
 * Brings the index in line with the files: a meeting whose files changed is
 * read again, one that is gone is dropped, the rest are only looked at.
 * A recording that was also published to the library shows once, as `both`.
 */
export async function syncIndex(db: DatabaseSync, src: IndexSources): Promise<SyncResult> {
  const found = new Map<string, Candidate>();
  for (const id of await dirs(src.recordingsDir)) found.set(id, { id, scope: "local", dir: path.join(src.recordingsDir, id) });

  const shared: Candidate[] = [];
  for (const lib of src.libraryDirs) {
    const meetings = path.join(lib, "meetings");
    for (const yyyy of await dirs(meetings))
      for (const mm of await dirs(path.join(meetings, yyyy)))
        for (const folder of await dirs(path.join(meetings, yyyy, mm))) {
          // a folder that is not a library writer's is not a meeting
          if (!splitFolder(folder)) continue;
          shared.push({
            id: folder,
            scope: "shared",
            dir: path.join(meetings, yyyy, mm, folder),
            digestFile: path.join(lib, "digests", yyyy, mm, `${folder}.md`),
          });
        }
  }

  const localCaptures = new Map<string, string>();
  for (const c of found.values()) {
    const meta = await readJson<RecordingMeta>(path.join(c.dir, "meta.json"));
    if (meta?.captureId) localCaptures.set(meta.captureId, c.id);
  }
  const bothIds = new Set<string>();
  for (const c of shared) {
    const meta = await readJson<{ captureId?: string }>(path.join(c.dir, "meta.json"));
    const mine = meta?.captureId ? localCaptures.get(meta.captureId) : undefined;
    // the local folder is the fuller copy and may hold edits not yet published
    if (mine) bothIds.add(mine);
    else found.set(c.id, c);
  }

  const known = new Map(
    (db.prepare("SELECT id, sig, scope FROM meetings").all() as { id: string; sig: string; scope: string }[]).map((r) => [r.id, r]),
  );
  let indexed = 0;
  let removed = 0;

  const drop = (id: string) => {
    db.prepare("DELETE FROM turns_fts WHERE rowid IN (SELECT id FROM turns WHERE meeting_id = ?)").run(id);
    db.prepare("DELETE FROM digests_fts WHERE rowid IN (SELECT rowid FROM digests WHERE meeting_id = ?)").run(id);
    for (const t of ["turns", "digests", "decisions", "action_items"]) db.prepare(`DELETE FROM ${t} WHERE meeting_id = ?`).run(id);
    db.prepare("DELETE FROM meetings WHERE id = ?").run(id);
  };

  for (const id of known.keys()) {
    if (!found.has(id)) {
      db.exec("BEGIN IMMEDIATE");
      drop(id);
      db.exec("COMMIT");
      removed++;
    }
  }

  let meetings = 0;
  for (const c of found.values()) {
    const scope: Scope = bothIds.has(c.id) ? "both" : c.scope;
    const sig = `${await signature(c)}#${scope}`;
    const old = known.get(c.id);
    if (old && old.sig === sig) {
      meetings++;
      continue;
    }
    const loaded = await load(c);
    if (!loaded) {
      if (old) {
        db.exec("BEGIN IMMEDIATE");
        drop(c.id);
        db.exec("COMMIT");
        removed++;
      }
      continue;
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      drop(c.id);
      const r = loaded.row;
      db.prepare(
        "INSERT INTO meetings (id, scope, title, date, start, duration_min, language, people, recorded_by, writer, capture, dir, sig) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).run(c.id, scope, r.title, r.date, r.start, r.durationMin, r.language, JSON.stringify(r.people), r.recordedBy, r.writer, r.capture, c.dir, sig);
      const d = db.prepare("INSERT INTO digests (meeting_id, body) VALUES (?, ?)").run(c.id, loaded.digest);
      db.prepare("INSERT INTO digests_fts (rowid, body) VALUES (?, ?)").run(d.lastInsertRowid, `${withoutFrontMatter(loaded.digest)}\nPeople: ${r.people.join(", ")}`);
      (loaded.summary?.keyDecisions ?? []).forEach((text, i) =>
        db.prepare("INSERT INTO decisions (meeting_id, ord, text) VALUES (?,?,?)").run(c.id, i, String(text)),
      );
      (loaded.summary?.actionItems ?? []).forEach((a, i) =>
        db.prepare("INSERT INTO action_items (meeting_id, ord, owner, text, done) VALUES (?,?,?,?,?)").run(c.id, i, a.owner ?? null, String(a.text ?? ""), a.doneAt ? 1 : 0),
      );
      const insTurn = db.prepare("INSERT INTO turns (meeting_id, ord, start, end, speaker, text) VALUES (?,?,?,?,?,?)");
      const insFts = db.prepare("INSERT INTO turns_fts (rowid, text) VALUES (?, ?)");
      loaded.turns.forEach((t, i) => {
        const res = insTurn.run(c.id, i, Number(t.start) || 0, Number(t.end) || 0, String(t.speaker ?? ""), String(t.text ?? ""));
        insFts.run(res.lastInsertRowid, String(t.text ?? ""));
      });
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    indexed++;
    meetings++;
  }
  return { meetings, indexed, removed };
}
