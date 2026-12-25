import type {
  AskAnswer,
  AskCite,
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
