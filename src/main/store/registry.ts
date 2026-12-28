import { randomBytes } from "node:crypto";
import type {
  Settings,
  PhoneAwayRoute,
  StoreConfig,
  StoreKeys,
  StoreRole,
  StoreState,
  StoreTestResult,
} from "../../shared/types.ts";
import { assertS3ServiceEndpoint, assertS3Target, s3Store } from "./s3Store.ts";
import type { Vault } from "./secrets.ts";
import { StoreError, type Store } from "./types.ts";

export const OFFLINE_MESSAGE = "Offline mode is on - nothing is read from or written to a store.";

type StoreSettings = Pick<Settings, "offlineMode" | "stores" | "libraryStore" | "awayStore">;

/**
 * The one guard. Every Store this app hands out is wrapped by it, and it
 * reads the Offline mode setting on each call, so turning the mode on also
 * stops stores that were opened earlier. A refused call sends nothing.
 */
function guarded(store: Store, offline: () => boolean): Store {
  const refuse = (): never => {
    throw new StoreError("offline", OFFLINE_MESSAGE);
  };
  return {
    // checked before every pull, because a lazy listing sends its next page
    // request inside the pull and Offline mode can turn on between pages
    async *list(prefix) {
      if (offline()) refuse();
      const it = store.list(prefix)[Symbol.asyncIterator]();
      try {
        for (;;) {
          if (offline()) refuse();
          const next = await it.next();
          if (next.done) return;
          yield next.value;
        }
      } finally {
        await it.return?.();
      }
    },
    get: async (key) => (offline() ? refuse() : store.get(key)),
    head: async (key) => (offline() ? refuse() : store.head(key)),
    put: async (key, body, opts) => (offline() ? refuse() : store.put(key, body, opts)),
    delete: async (key) => (offline() ? refuse() : store.delete(key)),
  };
}

function build(config: StoreConfig, keys: StoreKeys | null): Store {
  // settings.json is a file a person can edit; a kind this version does not know is no store
  if ((config as { kind: string }).kind !== "s3") throw new StoreError("failed", "This kind of store is not supported by this version.");
  if (!config.endpoint || !config.bucket || !config.region)
    throw new StoreError("failed", "Fill in the endpoint, region and bucket.");
  if (!keys?.accessKeyId || !keys.secretAccessKey)
    throw new StoreError("failed", "Enter the access key ID and secret access key.");
  return s3Store({
    endpoint: config.endpoint,
    region: config.region,
    bucket: config.bucket,
    prefix: config.prefix,
    pathStyle: config.pathStyle,
    accessKeyId: keys.accessKeyId,
    secretAccessKey: keys.secretAccessKey,
  });
}

/** The part of a store each role uses. A team member's key reaches `library/`
 *  only and a phone's key `inbox/` only, so a test of that role stays inside
 *  its part and can pass for those keys. */
const SCOPE: Record<StoreRole, string> = { library: "library/", away: "inbox/" };

/** Writes, reads back, lists and deletes one probe object inside the role's
 *  part of the store, and refuses a store that announces a layout format this
 *  version does not know. The probe object is deleted on every exit after the
 *  write; when that is not possible the result says so. */
export async function probeStore(store: Store, role: StoreRole = "library"): Promise<StoreTestResult> {
  const key = `${SCOPE[role]}connection-test-${randomBytes(6).toString("hex")}`;
  let written = false;
  let result: StoreTestResult;
  try {
    let header: Uint8Array | null = null;
    try {
      header = await store.get("store.json");
    } catch (e) {
      // a team member's key cannot read the root; whether it can use its own
      // part is what the rest of the probe finds out
      if (!(e instanceof StoreError && e.code === "denied")) throw e;
    }
    if (header) {
      let format: unknown;
      try {
        format = JSON.parse(new TextDecoder().decode(header)).format;
      } catch {
        return { ok: false, error: "store.json in this store cannot be read." };
      }
      if (format !== 1)
        return { ok: false, error: `This store uses layout format ${String(format)}; this version of Meeting Scribe reads format 1.` };
    }
    const body = `Meeting Scribe connection test ${new Date().toISOString()}`;
    await store.put(key, body);
    written = true;
    const back = await store.get(key);
    if (!back || new TextDecoder().decode(back) !== body) {
      result = { ok: false, error: "The test object was written but did not read back the same." };
    } else {
      let listed = false;
      // the role's own prefix, which is all a scoped key may list; stop at the probe
      for await (const e of store.list(SCOPE[role])) {
        if (e.key === key) {
          listed = true;
          break;
        }
      }
      result = listed
        ? { ok: true }
        : { ok: false, error: `The test object was written but ${SCOPE[role]} could not be listed.` };
    }
  } catch (e) {
    result = { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  if (written) {
    let cleaned = false;
    try {
      await store.delete(key);
      cleaned = !(await store.head(key));
    } catch {
      cleaned = false;
    }
    if (!cleaned) {
      const left = `The test object ${key} could not be deleted and may still be in the store.`;
      result = { ok: false, error: result.ok ? left : `${result.error} ${left}` };
    }
  }
  return result;
}

/** drop stray spaces and slashes a person pastes in with an endpoint or prefix */
function tidy(c: StoreConfig): StoreConfig {
  const t = (v?: string) => v?.trim() || undefined;
  return {
    id: c.id,
    name: c.name.trim() || "Untitled store",
    kind: c.kind,
    endpoint: t(c.endpoint)?.replace(/\/+$/, ""),
    region: t(c.region),
    bucket: t(c.bucket),
    prefix: t(c.prefix)?.replace(/^\/+|\/+$/g, ""),
    pathStyle: !!c.pathStyle,
    ...(c.shareAudio ? { shareAudio: true } : {}),
  };
}

/** The address a store's keys are good for. Saved keys carry it, and are used
 *  only while it equals the saved store's own, so keys and address that were
 *  committed separately (a pending or failed settings write) never pair up. */
const targetOf = (c: StoreConfig): string =>
  JSON.stringify([c.kind, c.endpoint ?? "", c.region ?? "", c.bucket ?? "", c.prefix ?? "", !!c.pathStyle]);

const newId = (): string => `s-${randomBytes(4).toString("hex")}`;

export interface StoreRegistry {
  /** the store assigned to a role, or null when none is (or its keys are missing) */
  forRole(role: StoreRole): Promise<Store | null>;
  state(): Promise<StoreState>;
  /** keys omitted: keep the saved ones. Returns the saved store's id. */
  save(config: Omit<StoreConfig, "id"> & { id?: string }, keys?: StoreKeys): Promise<string>;
  remove(id: string): Promise<void>;
  assign(role: StoreRole, id: string): Promise<void>;
  savePhoneRoute(id: string, keys: StoreKeys): Promise<void>;
  phoneRoute(): Promise<PhoneAwayRoute | null | undefined>;
  /** keys omitted: use the ones saved for config.id. The role is the part of
   *  the store the test stays inside (the Shared library form tests "library"). */
  test(config: StoreConfig, keys?: StoreKeys, role?: StoreRole): Promise<StoreTestResult>;
}

export function createRegistry(env: {
  loadSettings(): StoreSettings;
  saveSettings(patch: Partial<StoreSettings>): Promise<unknown>;
  vault: Vault;
}): StoreRegistry {
  const offline = () => env.loadSettings().offlineMode;
  const guard = (s: Store) => guarded(s, offline);
  // Changes read settings, change them and write them back; one at a time, so
  // a later change starts from what the earlier one saved.
  let changes: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = changes.then(fn, fn);
    changes = run.catch(() => {});
    return run;
  };

  // Counts changes to saved keys, so a save that unlocked keys outside the
  // queue can tell they were replaced or removed before its turn came.
  let keysEpoch = 0;
  const setKeys = async (id: string, k: StoreKeys) => {
    keysEpoch++;
    await env.vault.set(id, k);
  };
  const dropKeys = async (id: string) => {
    keysEpoch++;
    await env.vault.remove(id);
  };

  return {
    async forRole(role) {
      for (;;) {
        const s = env.loadSettings();
        const id = role === "library" ? s.libraryStore : s.awayStore;
        const config = s.stores.find((c) => c.id === id);
        if (!config) return null;
        let keys: StoreKeys | null = null;
        keys = await env.vault.get(config.id);
        // the store may have been edited, removed or reassigned while the
        // Keychain was answering; keys read for the old one are not used
        const now = env.loadSettings();
        const nowId = role === "library" ? now.libraryStore : now.awayStore;
        if (nowId !== id || JSON.stringify(now.stores.find((c) => c.id === id)) !== JSON.stringify(config)) continue;
        if (keys?.target !== targetOf(config)) return null;
        try {
          return guard(build(config, keys));
        } catch {
          return null;
        }
      }
    },

    async state() {
      const s = env.loadSettings();
      // never waits for a Keychain answer: keys still being unlocked count as
      // present, and keyStorage.checking says so; rows and flag share one snapshot
      const snap = await env.vault.snapshot();
      const stores = s.stores.map((c) => ({
        ...c,
        hasKeys: ["pending", "readable"].includes(snap.keys[c.id] ?? "missing"),
      }));
      return { stores, libraryStore: s.libraryStore, awayStore: s.awayStore, keyStorage: snap.keyStorage };
    },

    async save(input, keys) {
      const id = input.id ?? newId();
      const config = tidy({ ...input, id });
      assertS3Target(config.endpoint ?? "", config.bucket ?? "", config.pathStyle);
      const target = targetOf(config);
      for (;;) {
        // Keeping saved keys for a different address means unlocking them, which
        // can wait on a Keychain prompt for as long as someone leaves it open.
        // That wait happens here, outside the queue, so other changes go on; the
        // queue then checks that the store and its keys are what was unlocked.
        const was = env.loadSettings().stores.find((c) => c.id === id);
        if (keys || !was || targetOf(was) !== target) assertS3ServiceEndpoint(config.endpoint, config.bucket);
        const stamp = `${JSON.stringify(was ?? null)}${keysEpoch}`;
        let kept: StoreKeys | null = null;
        if (!keys && was && targetOf(was) !== target) {
          if (!(await env.vault.has(id))) throw new StoreError("failed", "Enter the access key ID and secret access key.");
          kept = await env.vault.get(id);
          if (!kept) throw new StoreError("failed", "The saved access keys could not be unlocked. Enter them again.");
        }
        const saved = await inTurn(async () => {
          const s = env.loadSettings();
          const now = s.stores.find((c) => c.id === id);
          const moves = !keys && !!now && targetOf(now) !== target;
          if (moves && (!kept || stamp !== `${JSON.stringify(now ?? null)}${keysEpoch}`)) return null;
          if (keys) await setKeys(id, { ...keys, target });
          else if (!now || !(await env.vault.has(id))) throw new StoreError("failed", "Enter the access key ID and secret access key.");
          else if (moves && kept) await setKeys(id, { ...kept, target });
          const known = s.stores.some((c) => c.id === id);
          const stores = known ? s.stores.map((c) => (c.id === id ? config : c)) : [...s.stores, config];
          // the first store connected becomes the library; after that the roles
          // change only when someone assigns them, including leaving one at None
          await env.saveSettings(s.stores.length === 0 ? { stores, libraryStore: id } : { stores });
          return id;
        });
        if (saved !== null) return saved;
      }
    },

    remove: (id) =>
      inTurn(async () => {
        const s = env.loadSettings();
        await dropKeys(id);
        await dropKeys(`phone:${id}`);
        await env.saveSettings({
          stores: s.stores.filter((c) => c.id !== id),
          libraryStore: s.libraryStore === id ? "" : s.libraryStore,
          awayStore: s.awayStore === id ? "" : s.awayStore,
        });
      }),

    assign: (role, id) =>
      inTurn(async () => {
        const s = env.loadSettings();
        if (id !== "" && !s.stores.some((c) => c.id === id)) throw new StoreError("failed", "That store is not connected.");
        await env.saveSettings(role === "library" ? { libraryStore: id } : { awayStore: id });
      }),

    async savePhoneRoute(id, keys) {
      const accessKeyId = keys.accessKeyId.trim();
      if (!accessKeyId || !keys.secretAccessKey)
        throw new StoreError("failed", "Choose a connected store and enter the phone's inbox key.");
      for (;;) {
        const before = env.loadSettings();
        const config = before.stores.find((c) => c.id === id);
        if (!config) throw new StoreError("failed", "Choose a connected store and enter the phone's inbox key.");
        const stamp = `${JSON.stringify(config)}${before.libraryStore}${keysEpoch}`;
        const macKeys = await Promise.all([...new Set([id, before.libraryStore].filter(Boolean))].map((storeId) => env.vault.get(storeId)));
        const saved = await inTurn(async () => {
          const current = env.loadSettings();
          if (`${JSON.stringify(current.stores.find((c) => c.id === id))}${current.libraryStore}${keysEpoch}` !== stamp) return false;
          if (macKeys.some((key) => !key))
            throw new StoreError("failed", "Unlock the Mac and library store keys before setting a phone key.");
          if (macKeys.some((key) => key?.accessKeyId === accessKeyId))
            throw new StoreError("failed", "The phone needs a separate inbox-only key, not a Mac or library key.");
          await setKeys(`phone:${id}`, { accessKeyId, secretAccessKey: keys.secretAccessKey, target: targetOf(config) });
          await env.saveSettings({ awayStore: id });
          return true;
        });
        if (saved) return;
      }
    },

    async phoneRoute() {
      const before = env.loadSettings();
      if (before.offlineMode) return null;
      const config = before.stores.find((c) => c.id === before.awayStore);
      if (!config || !config.endpoint || !config.region || !config.bucket) return null;
      const epoch = keysEpoch;
      const state = await env.vault.peek(`phone:${config.id}`);
      if (state === "pending" || state === "locked") return undefined;
      const keys = await env.vault.get(`phone:${config.id}`);
      const after = env.loadSettings();
      if (keysEpoch !== epoch) return undefined;
      if (after.offlineMode || after.awayStore !== config.id ||
          JSON.stringify(after.stores.find((c) => c.id === config.id)) !== JSON.stringify(config) ||
          keys?.target !== targetOf(config)) return null;
      return { endpoint: config.endpoint, region: config.region, bucket: config.bucket, prefix: config.prefix ?? "", pathStyle: !!config.pathStyle, accessKeyId: keys.accessKeyId, secretAccessKey: keys.secretAccessKey };
    },

    async test(config, keys, role = "library") {
      if (offline()) return { ok: false, error: OFFLINE_MESSAGE };
      try {
        const probed = tidy(config);
        assertS3ServiceEndpoint(probed.endpoint, probed.bucket);
        const saved = () => env.loadSettings().stores.find((c) => c.id === config.id);
        const before = JSON.stringify(saved() ?? null);
        const useKeys = keys ?? (await env.vault.get(config.id));
        // saved keys belong to the store as it is saved: not to an older address
        // from this form, and not to an address whose settings are still being
        // written (or failed to be) after the keys already were
        if (!keys) {
          const now = saved();
          if (JSON.stringify(now ?? null) !== before)
            return { ok: false, error: "This store was changed while its saved keys were being unlocked. Test it again." };
          if (useKeys && (!now || useKeys.target !== targetOf(now)))
            return { ok: false, error: "This store's saved keys do not match its saved address yet. Save the store again, or enter the keys." };
        }
        // nor to a form that names another address, such as one opened before
        // the store was edited; keys typed into the form go wherever it says
        if (!keys && useKeys && useKeys.target !== targetOf(probed))
          return { ok: false, error: "These saved keys belong to this store's saved address, not the one in this form. Reopen the store, or enter the keys to test this address." };
        const store = guard(build(probed, useKeys));
        return await probeStore(store, role);
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
  };
}
