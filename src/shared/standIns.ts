import type { TrackName, TranscriptSegment } from "./types";

/** the numbered stand-in the transcriber gives a voice nobody has named */
export const PLACEHOLDER = /^Speaker \d+$/;

/**
 * Which track each whole-track stand-in in a saved transcript names.
 *
 * Speech no voice was told apart in is stored with its track as `cluster` and
 * a numbered stand-in as its speaker, even when other voices in the meeting
 * were told apart. The saved roster keeps only the stand-in, so this is the
 * one place the list can learn that "Speaker 2" is the mic track.
 */
export function standInTracks(
  segments: Pick<TranscriptSegment, "speaker" | "cluster">[],
): Record<string, TrackName> {
  const out: Record<string, TrackName> = {};
  for (const { speaker, cluster } of segments)
    if ((cluster === "mic" || cluster === "system") && PLACEHOLDER.test(speaker))
      out[speaker] ??= cluster;
  return out;
}
