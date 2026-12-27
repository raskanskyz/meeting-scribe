import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type {
  CalendarEvent,
  IngestSource,
  RecordingMeta,
  SharingMode,
} from "../shared/types";
import { calendarKey } from "./share/link.ts";

/**
 * The one way audio that was not captured on this Mac becomes a recording: a
 * normal recording folder holding `mic.webm`, transcribed like one that just
 * stopped. A phone's file and a file the person drops on the window both end
 * here, so everything downstream - the list, the player, transcription -
 * sees only recording folders.
 */

export interface IngestRequest {
  /** the audio file to read; it is never modified or moved */
  file: string;
  source: IngestSource;
  /** when the meeting's audio began; else read from the file name, else the
   *  file's modified time less its length */
  startedAt?: Date;
  title?: string;
  /** names this capture; the same one never ingests twice. A file with no id
   *  is identified by its content. */
  captureId?: string;
  device?: string;
}

export interface IngestDeps {
  recordingsDir: string;
  /** write the Opus WebM track for `src` at `dest`; resolves with its length */
  normalize: (src: string, dest: string) => Promise<{ durationSec: number }>;
  /** the calendar events running at `at`; empty when none or unreadable */
  eventsAt: (at: Date) => Promise<CalendarEvent[]>;
  /** called once the folder is complete, as rec:finish does after Stop */
  transcribe: (id: string) => void;
  /** how a new recording starts out when it is not Local (the person's default, Offline mode considered) */
  initialSharing?: () => SharingMode;
}

export interface Ingested {
  id: string;
  duplicate: boolean;
}

/** the id of a Mac recording folder: UTC `YYYY-MM-DDTHH-MM-SS`. The window
 *  reads a folder name back as UTC, so ingested ids use the same form. */
export function idFromStart(at: Date): string {
  return at.toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

/** `MeetingScribe_<YYYY-MM-DDTHH-MM-SS>.ogg`, as the phone app names its
 *  files, holds the phone's local start time */
const PHONE_FILE = /^MeetingScribe_(\d{4})-(\d\d)-(\d\d)T(\d\d)-(\d\d)-(\d\d)/;

export function startFromFileName(file: string): Date | null {
  const m = PHONE_FILE.exec(path.basename(file));
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  const at = new Date(y, mo - 1, d, h, mi, s);
  // new Date rolls 31 February over to March; a name like that is not a time
  return at.getMonth() === mo - 1 && at.getDate() === d ? at : null;
}

/** The meeting the audio began in: not declined, not all-day, running at `at`.
 *  Of several overlapping, the one that began latest is the nearest fit. */
export function pickEvent(
  events: CalendarEvent[],
  at: Date,
): CalendarEvent | null {
  const t = at.getTime();
  const fits = events
    .filter(
      (e) =>
        e.myStatus !== "declined" &&
        !e.isAllDay &&
        Date.parse(e.start) <= t &&
        t < Date.parse(e.end),
    )
    .sort((a, b) => Date.parse(b.start) - Date.parse(a.start));
  return fits[0] ?? null;
}

/** People press Record a few minutes before the event starts: when nothing
 *  runs at `at`, an event beginning within this window after it is the one. */
const EARLY_MS = 10 * 60_000;

/** The calendar event a capture beginning at `at` belongs to, or null. The
 *  calendar never delays or fails a capture. */
export async function eventAround(
  eventsAt: (at: Date) => Promise<CalendarEvent[]>,
  at: Date,
): Promise<CalendarEvent | null> {
  const running = pickEvent(await eventsAt(at).catch(() => []), at);
  if (running) return running;
  const soon = new Date(at.getTime() + EARLY_MS);
  const later = (await eventsAt(soon).catch(() => [])).filter((e) => Date.parse(e.start) >= at.getTime());
  return pickEvent(later, soon);
}

/** `cal:<hash>` for the event's UID and this occurrence's start, when the calendar gave a UID */
export const keyOfEvent = (e: CalendarEvent | null): string | undefined =>
  (e?.externalId ? (calendarKey(e.externalId, e.start) ?? undefined) : undefined);

const invitees = (e: CalendarEvent): string[] =>
  e.attendees
    .filter((a) => a.status.toLowerCase() !== "declined")
    .map((a) => a.name.trim())
    .filter(Boolean);

function defaultTitle(req: IngestRequest, at: Date): string {
  const name = path.basename(req.file, path.extname(req.file)).trim();
  if (req.source === "import" && name && !PHONE_FILE.test(name)) return name;
  const when = at.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return `${req.source === "phone" ? "Phone recording" : "Imported audio"}, ${when}`;
}

async function contentId(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return `sha256:${hash.digest("hex").slice(0, 32)}`;
}

async function existingCapture(
  dir: string,
  captureId: string,
): Promise<string | null> {
  let names: string[];
  try {
    names = await fsp.readdir(dir);
  } catch {
    return null;
  }
  for (const name of names) {
    try {
      const meta = JSON.parse(
        await fsp.readFile(path.join(dir, name, "meta.json"), "utf8"),
      );
      if (meta.captureId === captureId) return name;
    } catch {
      /* not a recording folder */
    }
  }
  return null;
}

/** Claim the first free folder for a start time: `id`, then `id-2`, `id-3`.
 *  mkdir without `recursive` fails on an existing folder, so two claims for
 *  the same second cannot share one. */
async function claimFolder(dir: string, at: Date): Promise<string> {
  const base = idFromStart(at);
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    try {
      await fsp.mkdir(path.join(dir, id));
      return id;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
}

// Ingests run one at a time. The check for an earlier copy of a capture and
// the folder that records it are separate steps; two drops of the same file
// at once would otherwise both pass the check.
let queue: Promise<unknown> = Promise.resolve();

export function ingestAudio(
  req: IngestRequest,
  deps: IngestDeps,
): Promise<Ingested> {
  const run = queue.then(() => ingestOne(req, deps));
  queue = run.catch(() => undefined);
  return run;
}

async function ingestOne(
  req: IngestRequest,
  deps: IngestDeps,
): Promise<Ingested> {
  const dir = deps.recordingsDir;
  const st = await fsp.stat(req.file).catch(() => null);
  if (!st?.isFile()) throw new Error("That file could not be read.");

  const captureId = req.captureId ?? (await contentId(req.file));
  const before = await existingCapture(dir, captureId);
  if (before) return { id: before, duplicate: true };

  await fsp.mkdir(dir, { recursive: true });
  // a folder without meta.json is not a recording, so a half-made one never
  // shows in the list; it is removed whether or not the ingest succeeds
  const stage = await fsp.mkdtemp(path.join(dir, ".ingest-"));
  let id: string | null = null;
  try {
    const { durationSec } = await deps.normalize(
      req.file,
      path.join(stage, "mic.webm"),
    );
    const startedAt =
      req.startedAt ??
      startFromFileName(req.file) ??
      new Date(st.mtimeMs - durationSec * 1000);
    const event = await eventAround(deps.eventsAt, startedAt);

    id = await claimFolder(dir, startedAt);
    const recDir = path.join(dir, id);
    await fsp.rename(path.join(stage, "mic.webm"), path.join(recDir, "mic.webm"));
    const sharing = deps.initialSharing?.();
    const meta: RecordingMeta = {
      id,
      title: req.title?.trim() || event?.title || defaultTitle(req, startedAt),
      createdAt: startedAt.toISOString(),
      durationSec,
      tracks: ["mic"],
      hasTranscript: false,
      ...(event ? { invitees: invitees(event) } : {}),
      source: req.source,
      ...(req.device ? { device: req.device } : {}),
      captureId,
      ...(keyOfEvent(event) ? { meetingKey: keyOfEvent(event) } : {}),
      startedAt: startedAt.toISOString(),
      ...(sharing && sharing !== "local" ? { shareIntent: sharing } : {}),
    };
    await fsp.writeFile(
      path.join(recDir, "meta.json"),
      JSON.stringify(meta, null, 2),
    );
  } catch (e) {
    if (id) await fsp.rm(path.join(dir, id), { recursive: true, force: true });
    throw e;
  } finally {
    await fsp.rm(stage, { recursive: true, force: true });
  }
  deps.transcribe(id);
  return { id, duplicate: false };
}
