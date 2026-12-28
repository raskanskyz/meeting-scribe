/**
 * The last save of a recording's notes, made at Stop. Waits up to `ms` for it
 * and for the stills still on their way to disk, then resolves whether the
 * notes were stored by then. A still that misses the wait is not a failure:
 * it joins the meeting when it lands.
 */
export async function lastSave(
  save: Promise<boolean>,
  stills: Iterable<Promise<unknown>>,
  ms: number,
): Promise<boolean> {
  let stored = false;
  const saving = save.then(
    (ok) => {
      stored = ok;
    },
    () => {},
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled([saving, ...stills]),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]);
  clearTimeout(timer);
  return stored;
}
