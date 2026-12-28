import { STILL_MAX_WIDTH } from "../../shared/types.ts";

/** The size a frame is saved at: its own, or scaled to `max` wide in proportion. */
export function stillSize(
  width: number,
  height: number,
  max: number = STILL_MAX_WIDTH,
): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { width: 0, height: 0 };
  const w = Math.min(width, max);
  return { width: w, height: Math.max(1, Math.round((height * w) / width)) };
}
