import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

/**
 * Recordings sent by hand - Quick Share, AirDrop, a cable - land in Downloads
 * as MeetingScribe_<start>.ogg. This watches that folder and hands each such
 * file to `onFile` once it has stopped growing, so a transfer still being
 * written is never read half-done.
 */

export const PICKUP_NAME = /^MeetingScribe_.+\.ogg$/i;

export interface PickupOptions {
  dir: string;
  /** only files modified after this are taken; older ones were never meant for us */
  since: () => Date | null;
  onFile: (file: string) => Promise<void>;
  /** a file imported in an earlier run stays imported if its recording was
   *  deleted since: the key is its path, size and modified time */
  handled: (key: string) => boolean;
  markHandled: (key: string) => Promise<void>;
  /** a file is whole when its size and mtime hold for this long */
  settleMs?: number;
  pollMs?: number;
}

export interface Pickup {
  /** look now, as at start and when the switch is turned on */
  scan(): Promise<void>;
  stop(): void;
}

export function startPickup(opts: PickupOptions): Pickup {
  const settleMs = opts.settleMs ?? 2000;
  const pollMs = opts.pollMs ?? 1000;
  const waiting = new Map<string, { sig: string; since: number }>();
  let scanning: Promise<void> | null = null;
  let stopped = false;

  async function tick(): Promise<void> {
    const since = opts.since();
    if (!since) return;
    let names: string[];
    try {
      names = await fsp.readdir(opts.dir);
    } catch {
      return;
    }
    const now = Date.now();
    for (const name of names.filter((n) => PICKUP_NAME.test(n))) {
      const file = path.join(opts.dir, name);
      const st = await fsp.stat(file).catch(() => null);
      if (!st?.isFile() || st.mtimeMs < since.getTime()) continue;
      const sig = `${st.size}:${st.mtimeMs}`;
      const key = `${file}|${sig}`;
      if (opts.handled(key)) continue;
      const w = waiting.get(file);
      if (!w || w.sig !== sig) {
        waiting.set(file, { sig, since: now });
        continue;
      }
      if (now - w.since < settleMs || st.size === 0) continue;
      waiting.delete(file);
      // marked before the import so a failure is not retried on every poll;
      // the person can drop the file on the window, which says why it failed
      await opts.markHandled(key);
      await opts.onFile(file).catch(() => {});
    }
  }

  const scan = () => {
    scanning ??= tick().finally(() => {
      scanning = null;
    });
    return scanning;
  };

  let watcher: fs.FSWatcher | undefined;
  try {
    // the poll is what imports; the watcher only brings the first look forward
    watcher = fs.watch(opts.dir, () => void scan());
    watcher.on("error", () => {});
  } catch {
    /* no Downloads folder to watch yet; polling still finds it later */
  }
  const timer = setInterval(() => void scan(), pollMs);
  void scan();

  return {
    scan,
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      watcher?.close();
    },
  };
}
