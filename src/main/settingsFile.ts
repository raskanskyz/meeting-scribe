import fsp from "node:fs/promises";

let queue: Promise<unknown> = Promise.resolve();

/**
 * Merges a patch into the settings file. Calls queue behind each other and read
 * the file when their turn comes, so overlapping patches (a store change and
 * Offline mode, say) never overwrite one another. The write goes to a temp file
 * and is renamed into place: a reader never sees a truncated file, which the
 * settings loader would take for "no settings" and answer with the defaults.
 */
export function updateSettingsFile<T extends object>(file: string, load: () => T, patch: Partial<T>): Promise<T> {
  const run = async (): Promise<T> => {
    const next = { ...load(), ...patch };
    const tmp = `${file}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(next, null, 2));
    await fsp.rename(tmp, file);
    return next;
  };
  const result = queue.then(run, run);
  queue = result.catch(() => {});
  return result;
}
