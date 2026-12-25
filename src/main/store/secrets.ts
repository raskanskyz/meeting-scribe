import fs from "node:fs";
import path from "node:path";
import type { StoreKeyStorage, StoreKeys } from "../../shared/types.ts";

/** the nonblocking part of Electron's safeStorage this file uses; the
 *  synchronous calls would stop the whole app while macOS shows its Keychain
 *  password dialog */
export interface SafeStorageLike {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(plain: string): Promise<Buffer>;
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
}

interface KeyRecord {
  encryption: "safeStorage" | "user-only";
  /** base64 of the encrypted (or, user-only, plain) JSON of one store's keys */
  data: string;
}

interface SecretsFile {
  version: 1;
  /** one independent record per store id, so changing or deleting one never
   *  decrypts, re-encrypts or loses another */
  records: Record<string, KeyRecord>;
}

export interface Vault {
  /** null when the store has no keys saved or they cannot be decrypted */
  get(storeId: string): Promise<StoreKeys | null>;
  set(storeId: string, keys: StoreKeys): Promise<void>;
  remove(storeId: string): Promise<void>;
  /** whether keys are saved for the store, readable or not */
  has(storeId: string): Promise<boolean>;
  status(): Promise<StoreKeyStorage>;
}

/**
 * Store access keys, kept apart from settings.json. Each store's keys are an
 * independent record encrypted with Electron's safeStorage (the macOS
 * Keychain). The build is unsigned, so a reinstall can make macOS ask for the
 * login keychain password before it hands the Keychain key back; the calls are
 * asynchronous so the app keeps running while that dialog is open. A record
 * that cannot be decrypted is reported as locked and is left untouched until
 * its store is given new keys or is disconnected. If encrypting is unavailable
 * or fails, the record is saved as plain text in a file that only this macOS
 * user can read, and status() says so, which Settings shows in words.
 *
 * The file sits in its own folder that only this macOS user can enter and is
 * rewritten as mode 0600 each time. Nothing touches safeStorage until a record
 * is read or a key is saved, so an app with no store connected never reaches
 * the Keychain.
 */
export function createVault(file: string, safeStorage: SafeStorageLike): Vault {
  let records: Record<string, KeyRecord> = {};
  // a keys file that is not ours to read is moved aside before the next write, never overwritten
  let unreadable = false;
  let loaded: Promise<void> | null = null;
  const readers = new Map<string, Promise<StoreKeys | null>>();
  // one write at a time, so two changes never write over each other's records
  let writes: Promise<unknown> = Promise.resolve();

  function load(): Promise<void> {
    loaded ??= (async () => {
      let raw: string;
      try {
        raw = await fs.promises.readFile(file, "utf8");
      } catch {
        return;
      }
      try {
        const f = JSON.parse(raw) as SecretsFile;
        if (f.version !== 1 || typeof f.records !== "object" || f.records === null) throw new Error("unknown format");
        records = f.records;
      } catch {
        unreadable = true;
      }
    })();
    return loaded;
  }

  async function persist(): Promise<void> {
    if (Object.keys(records).length === 0) {
      await fs.promises.rm(file, { force: true });
      return;
    }
    const dir = path.dirname(file);
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    await fs.promises.chmod(dir, 0o700);
    if (unreadable) {
      await fs.promises.rename(file, `${file}.unreadable-${Date.now()}`);
      unreadable = false;
    }
    // temp file then rename: a crash never leaves a half-written keys file.
    // chmod because a leftover temp file keeps the mode it was created with.
    const tmp = `${file}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify({ version: 1, records } satisfies SecretsFile), { mode: 0o600 });
    await fs.promises.chmod(tmp, 0o600);
    await fs.promises.rename(tmp, file);
  }

  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = writes.then(fn, fn);
    writes = run.catch(() => {});
    return run;
  };

  async function open(rec: KeyRecord): Promise<StoreKeys | null> {
    try {
      const bytes = Buffer.from(rec.data, "base64");
      const json = rec.encryption === "safeStorage" ? (await safeStorage.decryptStringAsync(bytes)).result : bytes.toString("utf8");
      return JSON.parse(json) as StoreKeys;
    } catch {
      return null;
    }
  }

  function get(id: string): Promise<StoreKeys | null> {
    let r = readers.get(id);
    if (!r) {
      r = load().then(() => (records[id] ? open(records[id]) : null));
      readers.set(id, r);
    }
    return r;
  }

  return {
    get,
    async has(id) {
      await load();
      return id in records;
    },
    set: (id, keys) =>
      inTurn(async () => {
        await load();
        const json = JSON.stringify(keys);
        let rec: KeyRecord;
        try {
          if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error("encryption unavailable");
          rec = { encryption: "safeStorage", data: (await safeStorage.encryptStringAsync(json)).toString("base64") };
        } catch {
          rec = { encryption: "user-only", data: Buffer.from(json, "utf8").toString("base64") };
        }
        records = { ...records, [id]: rec };
        await persist();
        readers.set(id, Promise.resolve(keys));
      }),
    remove: (id) =>
      inTurn(async () => {
        await load();
        if (!(id in records)) return;
        const { [id]: _gone, ...rest } = records;
        records = rest;
        await persist();
        readers.delete(id);
      }),
    async status() {
      await load();
      const ids = Object.keys(records);
      if (ids.length === 0) return { mode: unreadable ? "encrypted" : "none", locked: unreadable };
      const opened = await Promise.all(ids.map(get));
      return {
        mode: ids.some((id) => records[id].encryption === "user-only") ? "user-only" : "encrypted",
        locked: unreadable || opened.some((k) => k === null),
      };
    },
  };
}
