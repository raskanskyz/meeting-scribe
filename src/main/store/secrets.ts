import fs from "node:fs";
import path from "node:path";
import type { StoreKeyStorage, StoreKeys } from "../../shared/types.ts";

/** the part of Electron's safeStorage this file uses */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

interface SecretsFile {
  version: 1;
  encryption: "safeStorage" | "user-only";
  /** base64 of the encrypted (or, user-only, plain) JSON map of store id to keys */
  data: string;
}

export interface Vault {
  get(storeId: string): StoreKeys | null;
  set(storeId: string, keys: StoreKeys): void;
  remove(storeId: string): void;
  has(storeId: string): boolean;
  status(): StoreKeyStorage;
}

/**
 * Store access keys, kept apart from settings.json. They are encrypted with
 * Electron's safeStorage (the macOS Keychain). The build is unsigned, so a
 * reinstall can make the Keychain refuse to hand the key back; then the file
 * is reported as locked and the person enters the keys again. If encrypting
 * fails or is unavailable, the keys go to a file that only this macOS user can
 * read, and status() says so, which Settings shows in words.
 *
 * Nothing touches safeStorage until a file exists or a key is saved, so an app
 * with no store connected never reaches the Keychain.
 */
export function createVault(file: string, safeStorage: SafeStorageLike): Vault {
  let cache: Map<string, StoreKeys> | null = null;
  let mode: StoreKeyStorage["mode"] = "none";
  let locked = false;

  function load(): Map<string, StoreKeys> {
    if (cache) return cache;
    cache = new Map();
    let raw: string;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch {
      return cache;
    }
    try {
      const f = JSON.parse(raw) as SecretsFile;
      const bytes = Buffer.from(f.data, "base64");
      const json = f.encryption === "safeStorage" ? safeStorage.decryptString(bytes) : bytes.toString("utf8");
      cache = new Map(Object.entries(JSON.parse(json) as Record<string, StoreKeys>));
      mode = f.encryption === "safeStorage" ? "encrypted" : "user-only";
    } catch {
      // unreadable or undecryptable: nothing in it can be recovered
      locked = true;
      mode = "encrypted";
    }
    return cache;
  }

  function save(map: Map<string, StoreKeys>): void {
    if (map.size === 0) {
      fs.rmSync(file, { force: true });
      mode = "none";
      locked = false;
      return;
    }
    const json = JSON.stringify(Object.fromEntries(map));
    let out: SecretsFile;
    try {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("encryption unavailable");
      out = { version: 1, encryption: "safeStorage", data: safeStorage.encryptString(json).toString("base64") };
    } catch {
      out = { version: 1, encryption: "user-only", data: Buffer.from(json, "utf8").toString("base64") };
    }
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    // temp file then rename: a crash never leaves a half-written keys file
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(out), { mode: 0o600 });
    fs.renameSync(tmp, file);
    mode = out.encryption === "safeStorage" ? "encrypted" : "user-only";
    locked = false;
  }

  return {
    get: (id) => load().get(id) ?? null,
    has: (id) => load().has(id),
    set(id, keys) {
      const map = new Map(load());
      map.set(id, keys);
      save(map);
      cache = map;
    },
    remove(id) {
      const map = new Map(load());
      if (!map.delete(id) && !locked) return;
      save(map);
      cache = map;
    },
    status() {
      // a status read must not wake the Keychain when no file exists
      if (cache === null && !fs.existsSync(file)) return { mode: "none", locked: false };
      load();
      return { mode, locked };
    },
  };
}
