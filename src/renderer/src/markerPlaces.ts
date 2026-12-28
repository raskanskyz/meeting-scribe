/**
 * Where each marker sits in a transcript: slot `i` holds the markers shown
 * before segment `i`, and the last slot those after the final segment. A
 * marker goes before the first segment that starts at or after its time, so
 * it follows the line that was being spoken when it was pressed.
 */
export function markerPlaces<M extends { t: number }>(
  segStarts: number[],
  markers: M[],
): M[][] {
  const slots: M[][] = segStarts.map(() => []);
  slots.push([]);
  for (const m of [...markers].sort((a, b) => a.t - b.t)) {
    const at = segStarts.findIndex((start) => start >= m.t);
    slots[at === -1 ? segStarts.length : at].push(m);
  }
  return slots;
}
