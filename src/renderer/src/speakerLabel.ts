import type { TrackName } from "../../shared/types";

export const TRACK_NAME: Record<TrackName, string> = {
  mic: "Mic",
  system: "Call audio",
};

/** the numbered stand-in the transcriber gives a voice nobody has named */
const PLACEHOLDER = /^Speaker \d+$/;

/**
 * The name to show for a speaker as the transcript stores it.
 *
 * Speech no voice was told apart in belongs to its whole track and reads as
 * that track. The transcriber stores such a turn under its track as `cluster`
 * with a numbered stand-in for a name, and versions before voices were named
 * stored it as Me or Them. Stored names are only read here, never rewritten: a
 * person's name on a whole track (the owner's) stays.
 */
export function speakerLabel(speaker: string, cluster?: string): string {
  if (speaker === "Me") return TRACK_NAME.mic;
  if (speaker === "Them") return TRACK_NAME.system;
  if ((cluster === "mic" || cluster === "system") && PLACEHOLDER.test(speaker))
    return TRACK_NAME[cluster];
  return speaker;
}

/** Whether a stored speaker names a person: not a track, and not the
 *  numbered stand-in of a voice nobody has named. */
export function isPerson(speaker: string): boolean {
  return speaker !== "Me" && speaker !== "Them" && !PLACEHOLDER.test(speaker);
}

/**
 * The names for a meeting's row in the list, from its saved roster.
 *
 * The roster holds names without their track, so only the old labels can be
 * translated here. Where no voice was told apart (naming was off or failed),
 * every numbered stand-in names a whole track and not a person, and which
 * track is not saved with it: those are left out.
 */
export function rosterLabels(speakers: string[], voicesNamed: boolean): string[] {
  return speakers
    .filter((name) => voicesNamed || !PLACEHOLDER.test(name))
    .map((name) => speakerLabel(name));
}
