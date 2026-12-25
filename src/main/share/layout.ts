import { createHash, randomBytes } from "node:crypto";
import type { RecordingMeta } from "../../shared/types.ts";

/** library/ is the part of a store a team member's key reaches (docs/store.md) */
export const LIBRARY = "library/";

/** Meeting-folder files that are text. The mirror and the readers handle only
 *  these; audio is never downloaded for the mirror. */
export const TEXT_FILES = ["meta.json", "transcript.md", "transcript.json", "speakers.json", "summary.json", "merged.json"] as const;
/** local audio that is shared, as it is on disk, when the store's Also share audio switch is on */
export const AUDIO_FILES = ["mic.webm", "system.webm"] as const;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** `m-` and six hex characters: this install as a library writer */
export const newWriterId = (): string => `m-${randomBytes(3).toString("hex")}`;
export const isWriterId = (s: string): boolean => /^m-[0-9a-f]{6}$/.test(s);

/** Identifies one meeting across captures: `cal:<hash>` of the calendar event
 *  when the capture began in one (see calendarKey), else the capture itself. */
export const meetingKey = (meta: Pick<RecordingMeta, "id" | "captureId" | "meetingKey">): string =>
  meta.meetingKey || `cap:${meta.captureId ?? meta.id}`;

export const startOf = (meta: Pick<RecordingMeta, "startedAt" | "createdAt">): Date => {
  const d = new Date(meta.startedAt ?? meta.createdAt);
  return Number.isNaN(d.getTime()) ? new Date(0) : d;
};

/** ASCII only: an object name never depends on how a backend treats Hebrew or
 *  accents, and the title itself travels in the digest. */
function slug(title: string): string {
  const s = title
    .normalize("NFKD")
    .replace(/[^\x00-\x7f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return s || "meeting";
}

const p2 = (n: number) => String(n).padStart(2, "0");

/** `<date>_<hhmm>_<slug>_<key8>`, from the meeting's start in UTC. key8 is the
 *  first 8 hex characters of the SHA-256 of the meeting key. */
export function stemFor(meta: Pick<RecordingMeta, "id" | "captureId" | "meetingKey" | "title" | "startedAt" | "createdAt">): string {
  const d = startOf(meta);
  const date = `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
  return `${date}_${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}_${slug(meta.title)}_${sha256(meetingKey(meta)).slice(0, 8)}`;
}

/** `<stem>.<writer>`: the name of a meeting's folder and digest */
export const folderOf = (stem: string, writer: string): string => `${stem}.${writer}`;

const STEM = /^\d{4}-\d{2}-\d{2}_\d{4}_[a-z0-9-]{1,40}_[0-9a-f]{8}$/;

export function splitFolder(folder: string): { stem: string; writer: string } | null {
  const i = folder.lastIndexOf(".");
  if (i <= 0) return null;
  const writer = folder.slice(i + 1);
  const stem = folder.slice(0, i);
  // the whole shape stemFor writes: a marker from any library member names folders on this Mac's disk
  return isWriterId(writer) && STEM.test(stem) ? { stem, writer } : null;
}

/** where a stem sits in the tree: the year and month of its date */
const ym = (stem: string) => ({ yyyy: stem.slice(0, 4), mm: stem.slice(5, 7) });

export function keysFor(stem: string, writer: string) {
  const folder = folderOf(stem, writer);
  const { yyyy, mm } = ym(stem);
  return {
    folder,
    meetingPrefix: `${LIBRARY}meetings/${yyyy}/${mm}/${folder}/`,
    digestKey: `${LIBRARY}digests/${yyyy}/${mm}/${folder}.md`,
  };
}

/** change markers are immutable and uniquely named by time, writer and capture */
export function markerKey(at: Date, writer: string, captureId: string): string {
  const day = at.toISOString().slice(0, 10);
  const stamp = at.toISOString().replace(/[-:.]/g, "");
  const safe = captureId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
  return `${LIBRARY}changes/${day}/${stamp}.${writer}.${safe}.json`;
}

export interface ChangeMarker {
  op: "publish" | "retract";
  stem: string;
  writer: string;
  rev: number;
  at: string;
}

/** a marker read from a store that another version or a person wrote: only a
 *  well-formed one names a folder to fetch or remove */
export function parseMarker(bytes: Uint8Array): ChangeMarker | null {
  try {
    const m = JSON.parse(new TextDecoder().decode(bytes));
    if ((m.op !== "publish" && m.op !== "retract") || typeof m.stem !== "string" || typeof m.writer !== "string") return null;
    if (!splitFolder(folderOf(m.stem, m.writer))) return null;
    return { op: m.op, stem: m.stem, writer: m.writer, rev: Number(m.rev) || 0, at: String(m.at ?? "") };
  } catch {
    return null;
  }
}
