/** Spots a call track that went digitally silent while the mic stays live.
 *
 *  Source: a lost system-audio source records exact zeros (not quiet noise)
 *  while the mic keeps hearing the call; 149 of 289 saved recordings had such
 *  a stretch. Quiet-but-nonzero audio never counts: a live source always has
 *  some noise floor, so only a sample peak of exactly 0 is "silent". */
export const SILENT_CALL_MS = 60_000;

export class CallSilenceWatch {
  private heardCall = false;
  private silentSince: number | null = null;
  private micLive = false;

  /** Peaks are the largest absolute sample of the latest audio block.
   *  Returns true while the warning should show. Time only advances while
   *  fed, so skip paused spans and call `reset()` when resuming. */
  feed(nowMs: number, systemPeak: number, micPeak: number): boolean {
    if (systemPeak > 0) {
      this.heardCall = true;
      this.silentSince = null;
      this.micLive = false;
      return false;
    }
    // before any call sound there is nothing to have lost (call not started)
    if (!this.heardCall) return false;
    this.silentSince ??= nowMs;
    if (micPeak > 0) this.micLive = true;
    return this.micLive && nowMs - this.silentSince > SILENT_CALL_MS;
  }

  /** drop the running silent stretch (e.g. after a pause) */
  reset(): void {
    this.silentSince = null;
    this.micLive = false;
  }
}
