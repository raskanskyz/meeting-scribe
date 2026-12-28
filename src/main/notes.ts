import fsp from "node:fs/promises";
import path from "node:path";
import { decode } from "jpeg-js";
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

// A still is at most STILL_MAX_WIDTH wide; its height follows the screen. Four
// times that width is taller than any display turned on its side, and keeps
// the decoder's work on a file that claims a huge picture small.
const STILL_MAX_PIXELS = STILL_MAX_WIDTH * STILL_MAX_WIDTH * 4;

/**
 * Whether these bytes decode as one whole JPEG no wider than a still is
 * captured. The picture is decoded, not only its header read: a file cut off
 * or damaged inside its picture data can carry a sound header and end mark,
 * and the decoders that show pictures draw such a file without complaint.
 * This one stops at the first fault. A full still takes about 20 ms.
 */
export function isStillJpeg(jpeg: Uint8Array): boolean {
  if (jpeg.byteLength > MAX_STILL_BYTES) return false;
  try {
    const { width } = decode(jpeg, {
      useTArray: true,
      formatAsRGBA: false,
      tolerantDecoding: false,
      maxResolutionInMP: STILL_MAX_PIXELS / 1_000_000,
      maxMemoryUsageInMB: 128,
    });
    return width <= STILL_MAX_WIDTH;
  } catch {
    return false;
  }
}

// Stills whose bytes are on their way to disk, by folder. They are written
// outside the folder's turn: a slow disk can hold one for seconds, and the
// last notes save at Stop must not queue behind it.
const writing = new Map<string, Map<Promise<unknown>, number>>();

/** Resolves once every still handed to this folder so far is stored or given up. */
export const stillsSettled = (dir: string): Promise<void> =>
  Promise.allSettled([...(writing.get(dir)?.keys() ?? [])]).then(() => {});

/** The markers of this folder whose still is not stored or given up yet. */
export const stillsInProgress = (dir: string): number[] => [
  ...(writing.get(dir)?.values() ?? []),
];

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
  const mine = writing.get(dir) ?? new Map<Promise<unknown>, number>();
  writing.set(dir, mine.set(job, markerId));
  const done = (): void => {
    mine.delete(job);
    if (!mine.size && writing.get(dir) === mine) writing.delete(dir);
  };
  job.then(done, done);
  return job;
}
