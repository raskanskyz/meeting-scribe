import fsp from "node:fs/promises";
import path from "node:path";
import {
  MARKER_NOTE_MAX_CHARS,
  MARKERS_MAX,
  NOTES_MAX_CHARS,
  STILL_MAX_WIDTH,
} from "../shared/types.ts";
import type { Marker, MeetingNotes } from "../shared/types.ts";

export const NOTES_FILE = "notes.json";

// a 1280-pixel JPEG of a busy screen is a few hundred KB; the cap only stops a
// runaway write from filling the disk
const MAX_STILL_BYTES = 4 * 1024 * 1024;

/** The still's file name is derived from its marker, never taken from a caller. */
export const stillName = (id: number): string =>
  `marker-${String(id).padStart(2, "0")}.jpg`;

const STILL_FILE = /^marker-\d{2,}\.jpg$/;

/**
 * Notes and markers as they may be stored, from anything a window or a file
 * hands over. `still` is dropped here: only a file on disk can put it back.
 */
export function cleanNotes(raw: unknown): MeetingNotes {
  const src = (raw && typeof raw === "object" ? raw : {}) as {
    notes?: unknown;
    markers?: unknown;
  };
  const seen = new Set<number>();
  const markers: Marker[] = [];
  for (const m of Array.isArray(src.markers) ? src.markers : []) {
    if (markers.length >= MARKERS_MAX) break;
    const { id, t, note } = (m && typeof m === "object" ? m : {}) as Record<
      string,
      unknown
    >;
    if (typeof id !== "number" || !Number.isInteger(id) || id < 1 || id > 9999)
      continue;
    if (typeof t !== "number" || !Number.isFinite(t) || t < 0) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    markers.push({
      id,
      t: Math.round(t * 10) / 10,
      note:
        typeof note === "string" ? note.slice(0, MARKER_NOTE_MAX_CHARS) : "",
    });
  }
  markers.sort((a, b) => a.t - b.t || a.id - b.id);
  return {
    notes:
      typeof src.notes === "string" ? src.notes.slice(0, NOTES_MAX_CHARS) : "",
    markers,
  };
}

async function withStills(
  dir: string,
  doc: MeetingNotes,
): Promise<MeetingNotes> {
  const present = new Set(await fsp.readdir(dir).catch(() => [] as string[]));
  return {
    notes: doc.notes,
    markers: doc.markers.map(({ id, t, note }) =>
      present.has(stillName(id))
        ? { id, t, note, still: stillName(id) }
        : { id, t, note },
    ),
  };
}

// a reader must never see half a file: the meeting page and the summary read
// notes.json while a recording may still be writing it
async function writeWhole(
  file: string,
  data: string | Uint8Array,
): Promise<void> {
  const tmp = `${file}.tmp`;
  await fsp.writeFile(tmp, data);
  await fsp.rename(tmp, file);
}

const save = (dir: string, doc: MeetingNotes): Promise<void> =>
  writeWhole(path.join(dir, NOTES_FILE), JSON.stringify(doc, null, 2));

// Both writers read notes.json, change it and write it back, so two running at
// once would lose one of the changes. Each folder takes one at a time, in the
// order they were asked for.
const tails = new Map<string, Promise<void>>();
function inTurn<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const run = (tails.get(dir) ?? Promise.resolve()).then(fn);
  const tail = run.then(
    () => {},
    () => {},
  );
  tails.set(dir, tail);
  void tail.then(() => {
    if (tails.get(dir) === tail) tails.delete(dir);
  });
  return run;
}

/**
 * Resolves once every change to notes.json asked of this folder so far has
 * ended. A still's bytes are written outside that queue: see stillsSettled.
 */
export const notesSettled = (dir: string): Promise<void> =>
  tails.get(dir) ?? Promise.resolve();

/** A meeting's notes and markers; a marker names its still only while the file exists. */
export async function readNotes(dir: string): Promise<MeetingNotes> {
  let raw: unknown = null;
  try {
    raw = JSON.parse(await fsp.readFile(path.join(dir, NOTES_FILE), "utf8"));
  } catch {
    /* nothing was typed or flagged in this meeting */
  }
  return withStills(dir, cleanNotes(raw));
}

/**
 * Stores the notes and markers a recording has now. A still whose marker is no
 * longer listed is deleted with it; an empty document leaves no file.
 */
export function writeNotes(dir: string, raw: unknown): Promise<MeetingNotes> {
  return inTurn(dir, async () => {
    const doc = cleanNotes(raw);
    const keep = new Set(doc.markers.map((m) => stillName(m.id)));
    for (const name of await fsp.readdir(dir))
      if (STILL_FILE.test(name) && !keep.has(name))
        await fsp.rm(path.join(dir, name), { force: true });
    const saved = await withStills(dir, doc);
    if (saved.notes || saved.markers.length) await save(dir, saved);
    else await fsp.rm(path.join(dir, NOTES_FILE), { force: true });
    return saved;
  });
}

/**
 * Whether these bytes are one whole JPEG no wider than a still is captured:
 * the header segments are walked to the frame size and the picture must run
 * to its end mark, so a cut-off or oversized file is never stored as a still.
 * Nothing is decoded; the walk reads a few bytes of each header segment.
 */
export function isStillJpeg(jpeg: Uint8Array): boolean {
  const n = jpeg.byteLength;
  if (n < 4 || n > MAX_STILL_BYTES) return false;
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return false;
  if (jpeg[n - 2] !== 0xff || jpeg[n - 1] !== 0xd9) return false;
  let framed = false;
  for (let at = 2; at + 4 <= n; ) {
    if (jpeg[at] !== 0xff) return false;
    const kind = jpeg[at + 1];
    // FF may be repeated as padding before a segment's kind
    if (kind === 0xff) {
      at += 1;
      continue;
    }
    // kinds that carry no length never come before the picture's data
    if (kind <= 0x01 || (kind >= 0xd0 && kind <= 0xd9)) return false;
    const size = (jpeg[at + 2] << 8) | jpeg[at + 3];
    if (size < 2 || at + 2 + size > n) return false;
    // the picture's data starts here; a frame size must have come first
    if (kind === 0xda) return framed;
    // C0-CF are frame headers, but for C4, C8 and CC, which are tables
    if (kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind)) {
      if (size < 8) return false;
      const height = (jpeg[at + 5] << 8) | jpeg[at + 6];
      const width = (jpeg[at + 7] << 8) | jpeg[at + 8];
      if (height < 1 || width < 1 || width > STILL_MAX_WIDTH) return false;
      framed = true;
    }
    at += 2 + size;
  }
  return false;
}

// Stills whose bytes are on their way to disk, by folder. They are written
// outside the folder's turn: a slow disk can hold one for seconds, and the
// last notes save at Stop must not queue behind it.
const writing = new Map<string, Set<Promise<unknown>>>();

/** Resolves once every still handed to this folder so far is stored or given up. */
export const stillsSettled = (dir: string): Promise<void> =>
  Promise.allSettled([...(writing.get(dir) ?? [])]).then(() => {});

/**
 * Stores one marker's still and returns its file name, or null when it is not
 * a whole JPEG of a still's size or its marker is not (or no longer) in
 * notes.json.
 */
export function saveStill(
  dir: string,
  markerId: number,
  jpeg: Uint8Array,
): Promise<string | null> {
  if (!isStillJpeg(jpeg)) return Promise.resolve(null);
  const name = stillName(markerId);
  const file = path.join(dir, name);
  const listed = async (): Promise<MeetingNotes | null> => {
    const doc = await readNotes(dir);
    return doc.markers.some((m) => m.id === markerId) ? doc : null;
  };
  const job = (async () => {
    if (!(await inTurn(dir, listed))) return null;
    await writeWhole(file, jpeg);
    return inTurn(dir, async () => {
      // the marker may have been removed while its still was being written
      const doc = await listed();
      if (!doc) {
        await fsp.rm(file, { force: true });
        return null;
      }
      await save(dir, doc);
      return name;
    });
  })();
  const mine = writing.get(dir) ?? new Set();
  writing.set(dir, mine.add(job));
  const done = (): void => {
    mine.delete(job);
    if (!mine.size && writing.get(dir) === mine) writing.delete(dir);
  };
  job.then(done, done);
  return job;
}
