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

/** Which of the optional steps are due to run, from the settings. */
export interface StepPlan {
  speakers: boolean;
  polish: boolean;
  summarize: boolean;
}

/**
 * What is known about one job's optional steps.
 *
 * Each optional step is decided when a different part of the app reads the
 * settings: the transcriber is told whether to name speakers when the job
 * starts, and the main process reads its settings for polish and summary only
 * once the transcriber has exited. So naming is fixed at the start, and polish
 * and summary follow the settings as they are now until the first of them
 * begins.
 */
export interface StepRun {
  /** speaker naming was due when the job began */
  speakers: boolean;
  /** polish and summary as the settings stood when the first of them began */
  ai?: { polish: boolean; summarize: boolean };
  /** optional steps this window saw running */
  seen: { speakers: boolean; polish: boolean };
  /** the job was watched from its first step, so `seen` is the whole story */
  whole: boolean;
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
 * A job's progress after one more event. A percent arrives without its phase
 * and joins the phase before it; a new phase starts clean, so one step's
 * percent is never shown as the next step's.
 */
export function nextProgress<T extends Progress>(prev: T | undefined, p: T): T {
  return p.phase ? p : { ...prev, ...p };
}

/**
 * A job's record after one more progress event. `prev` is undefined for the
 * first event of a job, and `plan` is the settings' answer at that moment.
 */
export function stepRun(
  prev: StepRun | undefined,
  p: Progress,
  plan: StepPlan,
): StepRun {
  const run = prev ?? {
    speakers: plan.speakers,
    seen: { speakers: false, polish: false },
    // every optional step comes after transcription, so a job met in its
    // first step has hidden nothing
    whole: p.phase !== undefined && STEP_OF_PHASE[p.phase] === 0,
  };
  const speakers = run.seen.speakers || p.phase === "diarizing";
  const polish = run.seen.polish || p.phase === "linting";
  const aiBegan =
    !run.ai && (p.phase === "linting" || p.phase === "summarizing");
  if (speakers === run.seen.speakers && polish === run.seen.polish && !aiBegan)
    return run;
  return {
    ...run,
    seen: { speakers, polish },
    ...(aiBegan
      ? { ai: { polish: plan.polish, summarize: plan.summarize } }
      : {}),
  };
}

/**
 * The four steps for a job in flight, or null when nothing is running (no
 * progress yet, done, or failed). `plan` is the settings' answer now.
 *
 * A step behind the running one reads as done only when it ran, and as off
 * when it was skipped: the transcriber sends "merging" whether or not it named
 * speakers, so a later phase alone proves nothing about an earlier step. A job
 * this window joined midway (it reloaded) could not see its earlier steps and
 * falls back to what was due when it joined. Polish and summary ahead of the
 * running step are an estimate until the main process begins them; the phases
 * it sends then are what the steps show.
 *
 * A percent with no phase before it (the window reloaded mid-job) still means
 * a job is running. Which step is unknown until the next phase arrives, so the
 * first one shows as running, without that percent.
 */
export function processingSteps(
  p: Progress | undefined,
  run: StepRun | undefined,
  plan: StepPlan,
): Step[] | null {
  if (p === undefined || run === undefined) return null;
  const at = p.phase ? STEP_OF_PHASE[p.phase] : p.track ? 0 : undefined;
  if (at === undefined) return null;
  const ai = run.ai ?? plan;
  const ran = [
    true,
    run.seen.speakers || (!run.whole && run.speakers),
    run.seen.polish || (!run.whole && ai.polish),
  ];
  // "merging" without speaker naming before it is the tail of transcription
  const current = p.phase === "merging" && !ran[1] ? 0 : at;
  const due = [true, run.speakers, ai.polish, ai.summarize];
  const ownPct =
    p.phase && typeof p.pct === "number"
      ? Math.round(Math.min(100, Math.max(0, p.pct)))
      : undefined;
  return STEP_NAMES.map((name, i) => {
    if (i === current)
      return { name, state: "now", ...(ownPct === undefined ? {} : { pct: ownPct }) };
    if (i <= at) return { name, state: ran[i] ? "done" : "off" };
    return { name, state: due[i] ? "next" : "off" };
  });
}

/** One line for a list row: "Transcribe 62%" or "Polish". */
export function stepLine(steps: Step[]): string {
  const now = steps.find((s) => s.state === "now");
  if (!now) return "";
  return now.pct === undefined ? now.name : `${now.name} ${now.pct}%`;
}
