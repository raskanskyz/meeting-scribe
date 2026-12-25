import fsp from "node:fs/promises";
import path from "node:path";
import { PLACEHOLDER, standInTracks } from "../shared/standIns.ts";
import type { RecordingMeta, TrackName } from "../shared/types";

interface Entry {
  mtimeMs: number;
  size: number;
  tracks: Record<string, TrackName>;
}

// read again only when transcript.json was rewritten (a transcription, a
// renamed speaker, a re-identification), so listing stays a stat per meeting
const held = new Map<string, Entry>();

/**
 * The tracks behind a listed meeting's whole-track stand-ins, for its row.
 *
 * Only a meeting whose voices were told apart and whose roster still holds a
 * numbered stand-in needs its transcript read: with naming off or failed the
 * row leaves stand-ins out, and a roster of names has none.
 */
export async function rosterTracks(
  recDir: string,
  meta: Pick<RecordingMeta, "diarization" | "speakers">,
): Promise<Record<string, TrackName> | undefined> {
  if (meta.diarization !== "ok") return undefined;
  if (!meta.speakers?.some((name) => PLACEHOLDER.test(name))) return undefined;
  const file = path.join(recDir, "transcript.json");
  try {
    const { mtimeMs, size } = await fsp.stat(file);
    const hit = held.get(file);
    if (hit && hit.mtimeMs === mtimeMs && hit.size === size) return hit.tracks;
    const tracks = standInTracks(JSON.parse(await fsp.readFile(file, "utf8")));
    held.set(file, { mtimeMs, size, tracks });
    return tracks;
  } catch {
    // not transcribed, or caught mid-write: the row shows the roster as saved
    held.delete(file);
    return undefined;
  }
}
