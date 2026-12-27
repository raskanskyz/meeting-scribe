import fsp from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { RecordingMeta } from "../../shared/types.ts";
import type { PublishedMeta } from "./digest.ts";
import type { Store } from "../store/types.ts";
import { LIBRARY, TEXT_FILES, keysFor, parseMarker, splitFolder } from "./layout.ts";

/** the id a window and the main process use for a meeting read from the library */
export const SHARED_PREFIX = "shared:";
export const sharedId = (folder: string): string => `${SHARED_PREFIX}${folder}`;
export const folderFromId = (id: string): string | null => {
  if (!id.startsWith(SHARED_PREFIX)) return null;
  const folder = id.slice(SHARED_PREFIX.length);
  return splitFolder(folder) ? folder : null;
};

interface State {
  /** last listing of the whole library; a full one runs once a day and on request */
  lastFull: string;
  /** change markers already applied, kept for the two days a poll can see */
  seen: string[];
  /** etag of meta.json per mirrored folder: what was fetched is what the store has */
  etags: Record<string, string>;
  /** etag per mirrored digest key */
  digests: Record<string, string>;
}

const DAY = 24 * 3600_000;
const emptyState = (): State => ({ lastFull: "", seen: [], etags: {}, digests: {} });

export interface Mirror {
  /** brings the mirror up to date; resolves to whether anything in it changed */
  sync(opts?: { full?: boolean }): Promise<boolean>;
  /** every meeting in the mirror, newest first, as list rows */
  list(selfWriter: string, storeId: string): Promise<RecordingMeta[]>;
  /** where a meeting's text is, or null when the mirror does not have it */
  folderPath(folder: string): string | null;
  /** fetch one folder now, after this Mac published it */
  refreshFolder(stem: string, writer: string): Promise<void>;
  /** drop one folder now, after this Mac retracted it */
  dropFolder(stem: string, writer: string): Promise<void>;
}

/**
 * A copy of the library's text under `root`, kept current from the change
 * markers: a poll lists today's and yesterday's `changes/` folders (UTC) and
 * fetches what they name, so a quiet library costs two list requests.
 * `getStore` returns null when there is no library or Offline mode makes the
 * store refuse; nothing is sent then.
 */
export function createMirror(o: { root: string; getStore(): Promise<Store | null>; now?: () => Date }): Mirror {
  const now = o.now ?? (() => new Date());
  const statePath = path.join(o.root, "state.json");
  const meetingsRoot = path.join(o.root, "library", "meetings");
  const digestsRoot = path.join(o.root, "library", "digests");
  const dirOf = (stem: string, writer: string) => path.join(o.root, keysFor(stem, writer).meetingPrefix);
  const digestPath = (stem: string, writer: string) => path.join(o.root, keysFor(stem, writer).digestKey);

  // one sync at a time: two polls that overlap would race on the same folders
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = turn.then(fn, fn);
    turn = run.catch(() => {});
    return run;
  };

  async function readState(): Promise<State> {
    try {
      return { ...emptyState(), ...JSON.parse(await fsp.readFile(statePath, "utf8")) };
    } catch {
      return emptyState();
    }
  }
  async function writeState(s: State): Promise<void> {
    await fsp.mkdir(o.root, { recursive: true });
    const tmp = `${statePath}.${randomBytes(4).toString("hex")}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(s));
    await fsp.rename(tmp, statePath);
  }

  const decode = (b: Uint8Array) => new TextDecoder().decode(b);

  /** fetches the text files of one folder into place; returns whether it changed */
  async function fetchFolder(store: Store, st: State, stem: string, writer: string): Promise<boolean> {
    const { folder, meetingPrefix } = keysFor(stem, writer);
    const entries: { key: string; etag: string }[] = [];
    for await (const e of store.list(meetingPrefix)) entries.push({ key: e.key, etag: e.etag });
    const metaEntry = entries.find((e) => e.key === `${meetingPrefix}meta.json`);
    if (!metaEntry) return removeFolder(st, stem, writer);
    const dest = dirOf(stem, writer);
    if (st.etags[folder] === metaEntry.etag && (await fsp.stat(dest).catch(() => null))) return false;
    const staging = path.join(o.root, `.fetch-${randomBytes(4).toString("hex")}`);
    await fsp.mkdir(staging, { recursive: true });
    try {
      for (const name of TEXT_FILES) {
        const entry = entries.find((e) => e.key === `${meetingPrefix}${name}`);
        if (!entry) continue;
        const bytes = await store.get(entry.key);
        if (bytes) await fsp.writeFile(path.join(staging, name), bytes);
      }
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.rm(dest, { recursive: true, force: true });
      await fsp.rename(staging, dest);
    } finally {
      await fsp.rm(staging, { recursive: true, force: true });
    }
    st.etags[folder] = metaEntry.etag;
    const { digestKey } = keysFor(stem, writer);
    const digest = await store.head(digestKey);
    if (digest && st.digests[digestKey] !== digest.etag) {
      const bytes = await store.get(digestKey);
      if (bytes) {
        await fsp.mkdir(path.dirname(digestPath(stem, writer)), { recursive: true });
        await fsp.writeFile(digestPath(stem, writer), bytes);
        st.digests[digestKey] = digest.etag;
      }
    }
    return true;
  }

  async function removeFolder(st: State, stem: string, writer: string): Promise<boolean> {
    const { folder, digestKey } = keysFor(stem, writer);
    const had = !!(await fsp.stat(dirOf(stem, writer)).catch(() => null));
    await fsp.rm(dirOf(stem, writer), { recursive: true, force: true });
    await fsp.rm(digestPath(stem, writer), { force: true });
    delete st.etags[folder];
    delete st.digests[digestKey];
    return had;
  }

  async function fullListing(store: Store, st: State): Promise<boolean> {
    let changed = false;
    const listed = new Set<string>();
    const folders = new Map<string, { stem: string; writer: string }>();
    for await (const e of store.list(`${LIBRARY}meetings/`)) {
      const parts = e.key.split("/"); // library/meetings/yyyy/mm/<folder>/<file>
      const split = parts.length >= 6 ? splitFolder(parts[4]) : null;
      if (split) folders.set(parts[4], split);
    }
    for (const [folder, { stem, writer }] of folders) {
      listed.add(folder);
      if (await fetchFolder(store, st, stem, writer)) changed = true;
    }
    for (const folder of Object.keys(st.etags)) {
      if (listed.has(folder)) continue;
      const split = splitFolder(folder);
      if (split && (await removeFolder(st, split.stem, split.writer))) changed = true;
    }
    // a mirrored folder that left no etag (state lost) is also not listed
    for (const f of await mirroredFolders()) {
      if (listed.has(f)) continue;
      const split = splitFolder(f);
      if (split && (await removeFolder(st, split.stem, split.writer))) changed = true;
    }
    st.lastFull = now().toISOString();
    return changed;
  }

  async function mirroredFolders(): Promise<string[]> {
    const out: string[] = [];
    for (const yyyy of await fsp.readdir(meetingsRoot).catch(() => [])) {
      for (const mm of await fsp.readdir(path.join(meetingsRoot, yyyy)).catch(() => []))
        for (const f of await fsp.readdir(path.join(meetingsRoot, yyyy, mm)).catch(() => []))
          if (splitFolder(f)) out.push(f);
    }
    return out;
  }

  async function applyMarkers(store: Store, st: State): Promise<boolean> {
    const t = now();
    const days = [new Date(t.getTime() - DAY), t].map((d) => d.toISOString().slice(0, 10));
    const fresh: string[] = [];
    for (const day of days) for await (const e of store.list(`${LIBRARY}changes/${day}/`)) if (!st.seen.includes(e.key)) fresh.push(e.key);
    let changed = false;
    for (const key of fresh.sort()) {
      const raw = await store.get(key);
      const m = raw && parseMarker(raw);
      if (m) {
        const did = m.op === "publish" ? await fetchFolder(store, st, m.stem, m.writer) : await removeFolder(st, m.stem, m.writer);
        changed = changed || did;
      }
      st.seen.push(key);
    }
    st.seen = st.seen.filter((k) => days.some((d) => k.startsWith(`${LIBRARY}changes/${d}/`)));
    return changed;
  }

  return {
    sync: (opts) =>
      inTurn(async () => {
        const store = await o.getStore();
        if (!store) return false;
        const st = await readState();
        const stale = !st.lastFull || now().getTime() - new Date(st.lastFull).getTime() > DAY;
        let changed: boolean;
        try {
          changed = opts?.full || stale ? await fullListing(store, st) : await applyMarkers(store, st);
        } finally {
          // what was fetched before a failure stays recorded, so the next poll does not fetch it again
          await writeState(st);
        }
        return changed;
      }),

    async list(selfWriter, storeId) {
      const rows: RecordingMeta[] = [];
      for (const folder of await mirroredFolders()) {
        const split = splitFolder(folder)!;
        try {
          const dir = dirOf(split.stem, split.writer);
          const m: PublishedMeta = JSON.parse(await fsp.readFile(path.join(dir, "meta.json"), "utf8"));
          // a meta.json from another version or a hand edit is skipped, never allowed to hide the library
          if (typeof m.title !== "string" || typeof m.createdAt !== "string") continue;
          rows.push({
            id: sharedId(folder),
            title: m.title,
            createdAt: m.createdAt,
            durationSec: m.durationSec,
            tracks: [],
            hasTranscript: true,
            attendees: m.attendees,
            speakers: m.speakers,
            diarization: m.diarization,
            polishedAt: m.polishedAt,
            source: m.source as RecordingMeta["source"],
            startedAt: m.startedAt,
            captureId: m.captureId,
            ...(typeof m.key === "string" && m.key.startsWith("cal:") ? { meetingKey: m.key } : {}),
            sharedTo: storeId,
            sharedStem: split.stem,
            publishedAt: m.publishedAt,
            publishedRev: m.rev,
            sharedFrom: { writer: split.writer, name: m.recordedBy, own: split.writer === selfWriter, rev: m.rev },
          });
        } catch {
          /* a folder that is being replaced or was damaged is skipped until the next sync */
        }
      }
      return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    folderPath(folder) {
      const split = splitFolder(folder);
      return split ? dirOf(split.stem, split.writer) : null;
    },

    refreshFolder: (stem, writer) =>
      inTurn(async () => {
        const store = await o.getStore();
        if (!store) return;
        const st = await readState();
        try {
          await fetchFolder(store, st, stem, writer);
        } finally {
          await writeState(st);
        }
      }),

    dropFolder: (stem, writer) =>
      inTurn(async () => {
        const st = await readState();
        await removeFolder(st, stem, writer);
        await writeState(st);
      }),
  };
}
