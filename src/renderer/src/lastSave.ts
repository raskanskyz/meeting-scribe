export interface LastSave {
  /** the notes were stored within the wait */
  stored: boolean;
  /**
   * Set when the save or a still was not done when the wait ended. It
   * resolves once all of them have ended, with whether the notes were stored
   * after all: what the meeting's page shows is behind until then.
   */
  late: Promise<boolean> | null;
}

/**
 * The last save of a recording's notes, made at Stop. Waits up to `ms` for it
 * and for the stills still on their way to disk. A still that misses the wait
 * is not a failed save: it joins the meeting when it lands.
 */
export async function lastSave(
  save: Promise<boolean>,
  stills: Iterable<Promise<unknown>>,
  ms: number,
): Promise<LastSave> {
  let stored = false;
  const saving = save.then(
    (ok) => {
      stored = ok;
    },
    () => {},
  );
  const all = Promise.allSettled([saving, ...stills]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const inTime = await Promise.race([
    all.then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    }),
  ]);
  clearTimeout(timer);
  return { stored, late: inTime ? null : all.then(() => stored) };
}
