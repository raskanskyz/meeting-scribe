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
  /** what is known about a store's keys without waiting for the Keychain: a
   *  record whose decryption has not finished is "pending" (and is started) */
  peek(storeId: string): Promise<"missing" | "pending" | "readable" | "locked">;
  /** without waiting for the Keychain; see the implementation */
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
  // what each finished read found, for callers that must not wait for the Keychain
  const settled = new Map<string, boolean>();
  // one write at a time, so two changes never write over each other's records
  let writes: Promise<unknown> = Promise.resolve();

  /** An absent file is an empty vault. Any other failure to read it is an
   *  error, never an empty vault: a write that followed would replace keys
   *  that are only temporarily out of reach. A failure is not remembered, so
   *  the next call tries again. */
  function load(): Promise<void> {
    if (loaded) return loaded;
    const attempt = (async () => {
      let raw: string;
      try {
        raw = await fs.promises.readFile(file, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
        throw e;
      }
      try {
        const f = JSON.parse(raw) as SecretsFile;
        if (f.version !== 1 || typeof f.records !== "object" || f.records === null) throw new Error("unknown format");
        records = f.records;
      } catch {
        unreadable = true;
      }
    })();
    loaded = attempt;
    attempt.catch(() => {
      if (loaded === attempt) loaded = null;
    });
    return attempt;
  }

  /** Writes `next` to disk. The caller publishes it as the current records only
   *  after this returns, so a failed write changes nothing that later reads
   *  and writes believe is saved. */
  async function persist(next: Record<string, KeyRecord>): Promise<void> {
    if (Object.keys(next).length === 0) {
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
    await fs.promises.writeFile(tmp, JSON.stringify({ version: 1, records: next } satisfies SecretsFile), { mode: 0o600 });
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
      r = load().then(
        async () => {
          const rec = records[id];
          if (!rec) return null;
          const keys = await open(rec);
          // a record replaced or removed while this read was waiting has its own answer
          if (records[id] === rec) settled.set(id, keys !== null);
          return keys;
        },
        () => {
          readers.delete(id);
          return null;
        },
      );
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
    async peek(id) {
      try {
        await load();
      } catch {
        return "locked";
      }
      if (!(id in records)) return "missing";
      if (!settled.has(id)) {
        void get(id);
        return "pending";
      }
      return settled.get(id) ? "readable" : "locked";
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
        const next = { ...records, [id]: rec };
        await persist(next);
        records = next;
        settled.set(id, true);
        readers.set(id, Promise.resolve(keys));
      }),
    remove: (id) =>
      inTurn(async () => {
        await load();
        if (!(id in records)) return;
        const { [id]: _gone, ...next } = records;
        await persist(next);
        records = next;
        settled.delete(id);
        readers.delete(id);
      }),
    /** Reads only what is already known, so it never waits for the Keychain:
     *  `locked` reflects records whose decryption has finished, and `checking`
     *  says some have not. Reads for the rest are started. */
    async status() {
      try {
        await load();
      } catch {
        return { mode: "encrypted", locked: true, checking: false };
      }
      const ids = Object.keys(records);
      if (ids.length === 0) return { mode: unreadable ? "encrypted" : "none", locked: unreadable, checking: false };
      for (const id of ids) if (!settled.has(id)) void get(id);
      return {
        mode: ids.some((id) => records[id].encryption === "user-only") ? "user-only" : "encrypted",
        locked: unreadable || ids.some((id) => settled.get(id) === false),
        checking: ids.some((id) => !settled.has(id)),
      };
    },
  };
}
