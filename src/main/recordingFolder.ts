import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { getSystemErrorMap } from "node:util";
import type { KeptFolder } from "../shared/types";

/**
 * Absolute path of a recording's folder (where its transcript and summary
 * live), or null when the id escapes `base` or the folder does not exist.
 */
export function recordingFolder(base: string, id: string): string | null {
  const root = path.resolve(base);
  const full = path.resolve(root, id);
  if (path.dirname(full) !== root) return null;
  try {
    return fs.statSync(full).isDirectory() ? full : null;
  } catch {
    return null;
  }
}

/**
 * The plain system description of a failed file operation, such as
 * "permission denied". A system error's message repeats the path of the file
 * it failed on, which reads badly beside the folder a message already names.
 */
export function systemReason(e: unknown): string {
  const errno = (e as NodeJS.ErrnoException).errno;
  const known =
    errno === undefined ? undefined : getSystemErrorMap().get(errno);
  return known ? known[1] : e instanceof Error ? e.message : String(e);
}

/**
 * Delete a discarded take's folder. A failure is returned, not thrown: the
 * discard has already stopped capture, so the recorder must still go idle and
 * the person needs to know which folder still holds the audio.
 */
export async function removeSessionFolder(
  base: string,
  id: string,
): Promise<KeptFolder | null> {
  const folder = path.join(base, id);
  try {
    await fsp.rm(folder, { recursive: true, force: true });
    return null;
  } catch (e) {
    return { folder, reason: systemReason(e) };
  }
}
