export interface LastSave {
  /** the notes were stored within the wait */
  stored: boolean;
  /**
   * One per write, the save or a still, that was not done when the wait
   * ended. Each resolves when its own write has ended, with whether the notes
   * are stored by then: what the meeting's page shows is behind until the last
   * one, and one stuck write must not keep the others from being shown.
   */
  late: Promise<boolean>[];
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
  const writes = [saving, ...stills].map((write) => {
    const state = { done: false, ended: write.then(() => {}, () => {}) };
    void state.ended.then(() => {
      state.done = true;
    });
    return state;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(writes.map((write) => write.ended)),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]);
  clearTimeout(timer);
  return {
    stored,
    late: writes
      .filter((write) => !write.done)
      .map((write) => write.ended.then(() => stored)),
  };
}
