/** the widest a marker's still is saved; a wider screen is scaled down to it */
export const STILL_MAX_WIDTH = 1280;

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
