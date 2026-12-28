import type {
  AskAnswer,
  AskCite,
  MeetingNotes,
  TranscriptSegment,
} from "../../shared/types";

/** the question last asked of one meeting and what came of it */
export interface AskState {
  question: string;
  pending?: boolean;
  answer?: AskAnswer;
  error?: string;
}

/**
 * The transcript row a link points at now, or -1. An answer outlives a
 * transcript that is written again (transcribed again), so a link whose row
 * moved follows its time instead of its old place.
 */
export function citedRow(segs: TranscriptSegment[], cite: AskCite): number {
  if (segs[cite.seg]?.start === cite.start) return cite.seg;
  return segs.findIndex((s) => s.start <= cite.start && cite.start < s.end);
}

/** What of a meeting a question sends, in the words of the hint under the field. */
export function askSends(notes: MeetingNotes | null): string {
  const markers = notes?.markers ?? [];
  if (markers.some((m) => m.still))
    return "this meeting's transcript, notes, markers and marker stills";
  if (markers.length || notes?.notes.trim())
    return "this meeting's transcript, notes and markers";
  return "this meeting's transcript";
}
