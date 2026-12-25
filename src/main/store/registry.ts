import { randomBytes } from "node:crypto";
import type {
  Settings,
  StoreConfig,
  StoreKeys,
  StoreRole,
  StoreState,
  StoreTestResult,
} from "../../shared/types.ts";
import { folderStore } from "./folderStore.ts";
import { s3Store } from "./s3Store.ts";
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
    async *list(prefix) {
      if (offline()) refuse();
      yield* store.list(prefix);
    },
    get: async (key) => (offline() ? refuse() : store.get(key)),
    head: async (key) => (offline() ? refuse() : store.head(key)),
    put: async (key, body, opts) => (offline() ? refuse() : store.put(key, body, opts)),
    delete: async (key) => (offline() ? refuse() : store.delete(key)),
  };
}

function build(config: StoreConfig, keys: StoreKeys | null): Store {
  if (config.kind === "folder") {
    if (!config.path) throw new StoreError("failed", "Choose the folder that holds the store.");
    return folderStore(config.path);
  }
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

/** Writes, reads back and deletes one probe object, and refuses a store that
 *  announces a layout format this version does not know. */
export async function probeStore(store: Store): Promise<StoreTestResult> {
  try {
    const header = await store.get("store.json");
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
    const key = `connection-test-${randomBytes(6).toString("hex")}`;
    const body = `Meeting Scribe connection test ${new Date().toISOString()}`;
    await store.put(key, body);
    const back = await store.get(key);
    if (!back || new TextDecoder().decode(back) !== body)
      return { ok: false, error: "The test object was written but did not read back the same." };
    await store.delete(key);
    if (await store.head(key)) return { ok: false, error: "The test object could not be deleted." };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** drop stray spaces and slashes a person pastes in with an endpoint or prefix */
function tidy(c: StoreConfig): StoreConfig {
  const t = (v?: string) => v?.trim() || undefined;
  return {
    id: c.id,
    name: c.name.trim() || "Untitled store",
    kind: c.kind,
    path: c.kind === "folder" ? t(c.path) : undefined,
    endpoint: c.kind === "s3" ? t(c.endpoint)?.replace(/\/+$/, "") : undefined,
    region: c.kind === "s3" ? t(c.region) : undefined,
    bucket: c.kind === "s3" ? t(c.bucket) : undefined,
    prefix: c.kind === "s3" ? t(c.prefix)?.replace(/^\/+|\/+$/g, "") : undefined,
    pathStyle: c.kind === "s3" ? !!c.pathStyle : undefined,
  };
}

const newId = (): string => `s-${randomBytes(4).toString("hex")}`;

export interface StoreRegistry {
  /** the store assigned to a role, or null when none is (or its keys are missing) */
  forRole(role: StoreRole): Store | null;
  state(): StoreState;
  /** keys omitted: keep the saved ones. Returns the saved store's id. */
  save(config: Omit<StoreConfig, "id"> & { id?: string }, keys?: StoreKeys): Promise<string>;
  remove(id: string): Promise<void>;
  assign(role: StoreRole, id: string): Promise<void>;
  /** keys omitted: use the ones saved for config.id */
  test(config: StoreConfig, keys?: StoreKeys): Promise<StoreTestResult>;
}

export function createRegistry(env: {
  loadSettings(): StoreSettings;
  saveSettings(patch: Partial<StoreSettings>): Promise<unknown>;
  vault: Vault;
}): StoreRegistry {
  const offline = () => env.loadSettings().offlineMode;
  const guard = (s: Store) => guarded(s, offline);

  return {
    forRole(role) {
      const s = env.loadSettings();
      const id = role === "library" ? s.libraryStore : s.awayStore;
      const config = s.stores.find((c) => c.id === id);
      if (!config) return null;
      try {
        return guard(build(config, config.kind === "s3" ? env.vault.get(config.id) : null));
      } catch {
        return null;
      }
    },

    state() {
      const s = env.loadSettings();
      return {
        stores: s.stores.map((c) => ({ ...c, hasKeys: c.kind === "folder" || env.vault.has(c.id) })),
        libraryStore: s.libraryStore,
        awayStore: s.awayStore,
        keyStorage: env.vault.status(),
      };
    },

    async save(input, keys) {
      const s = env.loadSettings();
      const id = input.id ?? newId();
      const config = tidy({ ...input, id });
      if (config.kind === "s3" && keys) env.vault.set(id, keys);
      // a store switched to a folder has no use for the keys it had
      if (config.kind === "folder") env.vault.remove(id);
      const stores = s.stores.some((c) => c.id === id)
        ? s.stores.map((c) => (c.id === id ? config : c))
        : [...s.stores, config];
      await env.saveSettings({ stores });
      return id;
    },

    async remove(id) {
      const s = env.loadSettings();
      env.vault.remove(id);
      await env.saveSettings({
        stores: s.stores.filter((c) => c.id !== id),
        libraryStore: s.libraryStore === id ? "" : s.libraryStore,
        awayStore: s.awayStore === id ? "" : s.awayStore,
      });
    },

    async assign(role, id) {
      const s = env.loadSettings();
      if (id !== "" && !s.stores.some((c) => c.id === id)) throw new StoreError("failed", "That store is not connected.");
      await env.saveSettings(role === "library" ? { libraryStore: id } : { awayStore: id });
    },

    async test(config, keys) {
      if (offline()) return { ok: false, error: OFFLINE_MESSAGE };
      try {
        const store = guard(build(config, keys ?? env.vault.get(config.id)));
        return await probeStore(store);
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
  };
}
