import type { TranscribeProgress } from "../../shared/types";

/** The four things that happen to a recording after it stops, in order. */
const STEP_NAMES = [
  "Transcribe",
  "Name speakers",
  "Polish",
  "Summarize",
] as const;

type StepState = "done" | "now" | "next" | "off";

export interface Step {
  name: (typeof STEP_NAMES)[number];
  state: StepState;
  /** 0-100 for the running step, when the transcriber reports one */
  pct?: number;
}

/** Which of the optional steps will run for this job, from the settings. */
export interface StepPlan {
  speakers: boolean;
  polish: boolean;
  summarize: boolean;
}

const STEP_OF_PHASE: Partial<Record<TranscribeProgress["phase"], number>> = {
  downloading: 0,
  loading: 0,
  transcribing: 0,
  diarizing: 1,
  merging: 1,
  linting: 2,
  summarizing: 3,
};

type Progress = Partial<Pick<TranscribeProgress, "phase" | "track" | "pct">>;

/**
 * The four steps for a job in flight, or null when nothing is running (no
 * progress yet, done, or failed).
 *
 * Speaker naming runs beside transcription and reports its percent without a
 * phase, so App merges it into the "transcribing" phase: that percent belongs
 * to Name speakers and is never shown as Transcribe's.
 *
 * A percent with no phase before it (the window reloaded mid-job) still means
 * a job is running. Which step is unknown until the next phase arrives, so the
 * first one shows as running, without that percent.
 */
export function processingSteps(
  p: Progress | undefined,
  plan: StepPlan,
): Step[] | null {
  if (p === undefined) return null;
  const current = p.phase ? STEP_OF_PHASE[p.phase] : p.track ? 0 : undefined;
  if (current === undefined) return null;
  const runs = [true, plan.speakers, plan.polish, plan.summarize];
  const speakerPct = p.track === "diarize";
  const ownPct =
    p.phase && typeof p.pct === "number" && speakerPct === (current === 1)
      ? Math.round(Math.min(100, Math.max(0, p.pct)))
      : undefined;
  return STEP_NAMES.map((name, i) => {
    if (i === current)
      return { name, state: "now", ...(ownPct === undefined ? {} : { pct: ownPct }) };
    // a later step that is already running proves an earlier one ran or was skipped
    if (!runs[i]) return { name, state: "off" };
    return { name, state: i < current ? "done" : "next" };
  });
}

/** One line for a list row: "Transcribe 62%" or "Polish". */
export function stepLine(steps: Step[]): string {
  const now = steps.find((s) => s.state === "now");
  if (!now) return "";
  return now.pct === undefined ? now.name : `${now.name} ${now.pct}%`;
}
