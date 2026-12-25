import fsp from "node:fs/promises";
import path from "node:path";
import type { RecordingMeta, Settings, ShareResult, SharingMode, ShareState } from "../../shared/types.ts";
import type { Store } from "../store/types.ts";
import { StoreError } from "../store/types.ts";
import { createMirror, folderFromId, sharedId, type Mirror } from "./mirror.ts";
import { keysFor, newWriterId, splitFolder, TEXT_FILES } from "./layout.ts";
import { publishMeeting, retractMeeting } from "./publish.ts";

type Cfg = Pick<
  Settings,
  "offlineMode" | "stores" | "libraryStore" | "memberId" | "memberName" | "ownerName" | "defaultSharing" | "recordingsDir"
>;

export interface SharingEnv {
  loadSettings(): Cfg;
  saveSettings(patch: Partial<Cfg>): Promise<unknown>;
  /** the library store, behind the Offline guard; null when none is usable */
  libraryStore(): Promise<Store | null>;
  /** userData/library: one folder per store holds its mirror */
  mirrorsDir: string;
  trash(dir: string): Promise<void>;
  appVersion: string;
  /** the list of meetings changed: the window reads it again */
  changed(): void;
  republishDelayMs?: number;
  now?: () => Date;
}

const OFFLINE = "Offline mode is on. Turn it off in Settings to share or unshare.";
const NO_STORE = "Connect a library store in Settings to share meetings.";

export interface Sharing {
  state(id: string): Promise<ShareState>;
  /** `id` is the meeting to show afterwards: sharing without a local copy moves it to the library, and back */
  set(id: string, mode: SharingMode): Promise<ShareResult>;
  /** what a new recording starts as */
  initialSharing(): SharingMode;
  /** called when a recording's transcription and AI steps are finished */
  autoPublish(id: string): Promise<void>;
  /** the recorder edited a shared meeting: publish again after the edit delay */
  edited(id: string): void;
  /** the library's meetings that are not already a local recording */
  listShared(localMetas: readonly RecordingMeta[]): Promise<RecordingMeta[]>;
  /** where a meeting's files are: its recording folder or its mirror folder */
  dirFor(id: string): string | null;
  /** may the text of this meeting be edited from this Mac */
  canEditText(id: string): boolean;
  saveCopy(id: string): Promise<RecordingMeta>;
  /** one poll of the library; true when the mirror changed */
  poll(opts?: { full?: boolean }): Promise<boolean>;
  startPolling(ms: number): void;
  stop(): void;
  /** the last poll's failure, if it failed */
  lastError(): string | null;
}

export function createSharing(env: SharingEnv): Sharing {
  const now = env.now ?? (() => new Date());
  const delay = env.republishDelayMs ?? 30_000;
  const mirrors = new Map<string, Mirror>();
  let pollError: string | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const cfg = () => env.loadSettings();
  const libraryConfig = () => {
    const s = cfg();
    return s.stores.find((c) => c.id === s.libraryStore) ?? null;
  };
  /** the mirror of the current library store */
  function mirror(): Mirror | null {
    const c = libraryConfig();
    if (!c) return null;
    let m = mirrors.get(c.id);
    if (!m) {
      m = createMirror({
        root: path.join(env.mirrorsDir, c.id),
        // a mirror belongs to one store; once another store is the library it is not read from
        getStore: async () => (libraryConfig()?.id === c.id ? env.libraryStore() : null),
        now,
      });
      mirrors.set(c.id, m);
    }
    return m;
  }

  const writer = () => cfg().memberId;
  const metaPath = (dir: string) => path.join(dir, "meta.json");
  async function readMeta(dir: string): Promise<RecordingMeta | null> {
    try {
      return JSON.parse(await fsp.readFile(metaPath(dir), "utf8"));
    } catch {
      return null;
    }
  }
  async function writeMeta(dir: string, meta: RecordingMeta): Promise<void> {
    const tmp = `${metaPath(dir)}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(meta, null, 2));
    await fsp.rename(tmp, metaPath(dir));
  }

  async function ensureMember(): Promise<{ writer: string; name: string }> {
    const s = cfg();
    const id = s.memberId || newWriterId();
    const name = s.memberName.trim() || s.ownerName.trim() || "Someone";
    if (id !== s.memberId || name !== s.memberName) await env.saveSettings({ memberId: id, memberName: name });
    return { writer: id, name };
  }

  function gate(): { ok: true } | { ok: false; reason: string } {
    const s = cfg();
    if (s.offlineMode) return { ok: false, reason: OFFLINE };
    if (!libraryConfig()) return { ok: false, reason: NO_STORE };
    return { ok: true };
  }

  /** the meeting as this Mac holds it: a local recording, or an own meeting that lives only in the library */
  async function load(id: string) {
    const folder = folderFromId(id);
    if (folder) {
      const row = (await mirror()?.list(writer(), libraryConfig()!.id))?.find((r) => r.id === id);
      const dir = mirror()?.folderPath(folder) ?? null;
      if (!row || !dir) throw new Error("That shared meeting is no longer in the library.");
      const own = row.sharedFrom!.own;
      const meta: RecordingMeta = { ...row, sharing: "shared", sharedFrom: undefined };
      return { dir, meta, libraryOnly: true, own, row };
    }
    const dir = path.join(cfg().recordingsDir, id);
    const meta = await readMeta(dir);
    if (!meta) throw new Error("That recording could not be found.");
    return { dir, meta, libraryOnly: false, own: true, row: null };
  }

  const turns = new Map<string, Promise<unknown>>();
  const inTurn = <T,>(id: string, fn: () => Promise<T>): Promise<T> => {
    const run = (turns.get(id) ?? Promise.resolve()).then(fn, fn);
    turns.set(id, run.catch(() => {}));
    return run;
  };

  async function storeOrThrow(): Promise<Store> {
    const g = gate();
    if (!g.ok) throw new Error(g.reason);
    const store = await env.libraryStore();
    if (!store) throw new Error("The library store's access keys are missing. Open Settings and enter them again.");
    return store;
  }

  async function publish(id: string): Promise<RecordingMeta> {
    const store = await storeOrThrow();
    const { dir, meta, libraryOnly } = await load(id);
    const { writer: w, name } = await ensureMember();
    const c = libraryConfig()!;
    const out = await publishMeeting({
      store,
      dir,
      meta,
      writer: w,
      recordedBy: name,
      appVersion: env.appVersion,
      shareAudio: !!c.shareAudio,
      now: now(),
    });
    await mirror()?.refreshFolder(out.stem, w).catch(() => {});
    if (libraryOnly) {
      env.changed();
      return { ...meta, publishedRev: out.rev, publishedAt: out.at };
    }
    const next: RecordingMeta = {
      ...meta,
      sharing: meta.sharing && meta.sharing !== "local" ? meta.sharing : "both",
      sharedTo: c.id,
      sharedStem: out.stem,
      publishedAt: out.at,
      publishedRev: out.rev,
    };
    delete next.shareError;
    await writeMeta(dir, next);
    return next;
  }

  async function stateOf(id: string): Promise<ShareState> {
    const g = gate();
    const shareAudio = !!libraryConfig()?.shareAudio;
    let l;
    try {
      l = await load(id);
    } catch (e) {
      return { mode: "local", canShare: false, reason: (e as Error).message, shareAudio, libraryOnly: false, own: false };
    }
    const mode: SharingMode = l.meta.sharing ?? "local";
    const base = {
      mode,
      shareAudio,
      publishedAt: l.meta.publishedAt,
      publishedRev: l.meta.publishedRev,
      error: l.meta.shareError,
      libraryOnly: l.libraryOnly,
      own: l.own,
      ...(l.row && !l.own ? { recorder: l.row.sharedFrom!.name } : {}),
    };
    if (!l.own) return { ...base, canShare: false, reason: `Shared by ${base.recorder}. Only they can change it.` };
    if (!g.ok) return { ...base, canShare: false, reason: g.reason };
    if (mode !== "local" && l.meta.sharedTo && l.meta.sharedTo !== libraryConfig()!.id)
      return { ...base, canShare: false, reason: "This meeting was published to a library store that is no longer connected." };
    if (mode === "local" && !l.meta.hasTranscript && !(await fsp.stat(path.join(l.dir, "transcript.json")).catch(() => null)))
      return { ...base, canShare: false, reason: "Share after this recording has been transcribed." };
    return { ...base, canShare: true };
  }

  async function saveCopy(id: string): Promise<RecordingMeta> {
    const folder = folderFromId(id);
    if (!folder) throw new Error("Only a meeting from the shared library can be copied.");
    const l = await load(id);
    const split = splitFolder(folder)!;
    const dir = cfg().recordingsDir;
    const startIso = (l.meta.startedAt ?? l.meta.createdAt).replace(/[:.]/g, "-").slice(0, 19);
    let newId = startIso;
    for (let n = 2; await fsp.stat(path.join(dir, newId)).catch(() => null); n++) newId = `${startIso}-copy${n}`;
    const dest = path.join(dir, newId);
    const stage = await fsp.mkdtemp(path.join(dir, ".copy-"));
    try {
      for (const f of TEXT_FILES) if (f !== "meta.json") await fsp.copyFile(path.join(l.dir, f), path.join(stage, f)).catch(() => {});
      const copy: RecordingMeta = {
        ...l.meta,
        id: newId,
        tracks: [],
        hasTranscript: true,
        sharing: "local",
        sharedTo: undefined,
        sharedStem: undefined,
        publishedAt: undefined,
        publishedRev: undefined,
        // someone else's capture is a different capture once it is yours
        ...(l.own ? {} : { captureId: `copy-${split.writer}-${l.meta.captureId ?? split.stem}`, copiedFrom: { writer: split.writer, name: l.row!.sharedFrom!.name, stem: split.stem } }),
      };
      await writeMeta(stage, JSON.parse(JSON.stringify(copy)));
      await fsp.rename(stage, dest);
    } finally {
      await fsp.rm(stage, { recursive: true, force: true });
    }
    env.changed();
    return (await readMeta(dest))!;
  }

  const CLEARED = ["sharedTo", "sharedStem", "publishedAt", "publishedRev", "shareError"] as const;

  /** deletes this Mac's objects. A meeting that exists only in the library is copied here first, so
   *  unsharing it never deletes the only copy. Returns the meeting's local id. */
  async function unshare(id: string): Promise<string> {
    const store = await storeOrThrow();
    const l = await load(id);
    const stem = l.meta.sharedStem;
    if (!stem) throw new Error("This meeting was not published from this Mac.");
    const localId = l.libraryOnly ? (await saveCopy(id)).id : id;
    await retractMeeting({
      store,
      stem,
      writer: writer(),
      captureId: l.meta.captureId ?? l.meta.id,
      rev: l.meta.publishedRev ?? 0,
      now: now(),
    });
    await mirror()?.dropFolder(stem, writer());
    const dir = path.join(cfg().recordingsDir, localId);
    const m = (await readMeta(dir))!;
    const next: RecordingMeta = { ...m, sharing: "local" };
    for (const k of CLEARED) delete next[k];
    await writeMeta(dir, next);
    return localId;
  }

  const sharing: Sharing = {
    state: stateOf,

    set: (id, mode) =>
      inTurn(id, async () => {
        const before = await load(id);
        if (!before.own) throw new Error("Only the person who recorded this meeting can change how it is shared.");
        const current: SharingMode = before.meta.sharing ?? "local";
        if (mode === current) return { id, state: await stateOf(id) };
        const inLibrary = (stem: string) => sharedId(keysFor(stem, writer()).folder);
        let shown = id;
        if (mode === "local") {
          shown = await unshare(id);
        } else if (current === "local") {
          const next = await publish(id);
          if (mode === "shared") {
            // the publish read back from the store, so the local folder may go
            await env.trash(before.dir);
            shown = inLibrary(next.sharedStem!);
          }
        } else if (mode === "shared") {
          const store = await storeOrThrow();
          const stem = before.meta.sharedStem!;
          if (!(await store.head(keysFor(stem, writer()).digestKey)))
            throw new Error("The library does not have this meeting. Share it as Both again first.");
          await env.trash(before.dir);
          shown = inLibrary(stem);
        } else {
          // Shared -> Both: this Mac gets a local copy again
          const copy = await saveCopy(id);
          const dir = path.join(cfg().recordingsDir, copy.id);
          await writeMeta(dir, {
            ...copy,
            sharing: "both",
            sharedTo: before.meta.sharedTo,
            sharedStem: before.meta.sharedStem,
            publishedAt: before.meta.publishedAt,
            publishedRev: before.meta.publishedRev,
          });
          shown = copy.id;
        }
        env.changed();
        return { id: shown, state: await stateOf(shown) };
      }),

    initialSharing() {
      const s = cfg();
      return s.defaultSharing !== "local" && gate().ok ? s.defaultSharing : "local";
    },

    async autoPublish(id) {
      const dir = path.join(cfg().recordingsDir, id);
      const meta = await readMeta(dir);
      if (!meta || (meta.sharing ?? "local") === "local" || meta.publishedAt) return;
      const wanted = meta.sharing!;
      // Local until the publish is confirmed: Offline mode, a missing store or a failure leave it Local, with the reason
      const reset = async (shareError?: string) => {
        const m = (await readMeta(dir)) ?? meta;
        await writeMeta(dir, { ...m, sharing: "local", ...(shareError ? { shareError } : {}) });
      };
      await reset();
      if (!gate().ok) return;
      try {
        await sharing.set(id, wanted);
      } catch (e) {
        await reset(`Not shared: ${(e as Error).message}`);
      }
    },

    edited(id) {
      if (!cfg().memberId) return;
      clearTimeout(timers.get(id));
      timers.set(
        id,
        setTimeout(() => {
          timers.delete(id);
          void inTurn(id, async () => {
            try {
              const l = await load(id);
              if (!l.own || (l.meta.sharing ?? "local") === "local" || !gate().ok) return;
              await publish(id);
            } catch {
              /* the next edit publishes again; a failure here has nothing to undo */
            }
          });
        }, delay),
      );
    },

    async listShared(local) {
      const m = mirror();
      if (!m) return [];
      const c = libraryConfig()!;
      const rows = await m.list(writer(), c.id);
      const ownLocal = new Set(local.map((r) => r.sharedStem).filter(Boolean));
      return rows.filter((r) => !(r.sharedFrom!.own && ownLocal.has(r.sharedStem)));
    },

    dirFor(id) {
      const folder = folderFromId(id);
      if (folder) return mirror()?.folderPath(folder) ?? null;
      return path.join(cfg().recordingsDir, id);
    },

    canEditText(id) {
      const folder = folderFromId(id);
      if (!folder) return true;
      return splitFolder(folder)?.writer === writer() && !!writer();
    },

    saveCopy,

    async poll(opts) {
      const g = gate();
      const m = mirror();
      if (!g.ok || !m) return false;
      try {
        const changed = await m.sync(opts);
        pollError = null;
        if (changed) env.changed();
        return changed;
      } catch (e) {
        pollError = e instanceof StoreError || e instanceof Error ? e.message : String(e);
        return false;
      }
    },

    startPolling(ms) {
      sharing.stop();
      timer = setInterval(() => void sharing.poll(), ms);
      setTimeout(() => void sharing.poll(), 1500).unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    },
    lastError: () => pollError,
  };
  return sharing;
}
