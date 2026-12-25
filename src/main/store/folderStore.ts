import { randomBytes } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  assertValidKey,
  assertValidPrefix,
  StoreError,
  toBytes,
  type Store,
  type StoreEntry,
} from "./types.ts";

/** in-flight writes carry this suffix so list() never reports a half-written object */
const PARTIAL = ".ms-partial";

const byKeyBytes = (a: StoreEntry, b: StoreEntry): number =>
  Buffer.compare(Buffer.from(a.key), Buffer.from(b.key));

function failure(e: unknown, key: string): StoreError {
  const code = (e as NodeJS.ErrnoException).code;
  const reason = (e as Error).message;
  if (code === "EACCES" || code === "EPERM")
    return new StoreError("denied", `No permission to use the store folder (${key}): ${reason}`);
  return new StoreError("failed", `Store folder error on ${key}: ${reason}`);
}

/** A store in a plain directory, for example inside a git repository, a notes
 *  vault or a synced drive. Writes land under a temporary name and are renamed
 *  into place, so a reader never sees half an object. */
export function folderStore(root: string): Store {
  const file = (key: string) => path.join(root, ...key.split("/"));

  async function stat(key: string): Promise<StoreEntry | null> {
    try {
      const s = await fsp.stat(file(key), { bigint: true });
      if (!s.isFile()) return null;
      return { key, size: Number(s.size), etag: `${s.size}-${s.mtimeNs}`, modified: Number(s.mtimeMs) };
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return null;
      throw failure(e, key);
    }
  }

  async function* walk(dirKey: string): AsyncGenerator<StoreEntry> {
    let names;
    try {
      names = await fsp.readdir(dirKey === "" ? root : file(dirKey), { withFileTypes: true });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return;
      throw failure(e, dirKey || ".");
    }
    for (const d of names) {
      const key = dirKey === "" ? d.name : `${dirKey}/${d.name}`;
      if (d.isDirectory()) yield* walk(key);
      else if (d.isFile() && !d.name.endsWith(PARTIAL)) {
        const entry = await stat(key);
        if (entry) yield entry;
      }
    }
  }

  return {
    async *list(prefix) {
      assertValidPrefix(prefix);
      const parts = prefix.split("/");
      const partial = parts.pop()!;
      const dir = parts.join("/");
      const lead = dir === "" ? partial : `${dir}/${partial}`;
      const found: StoreEntry[] = [];
      for await (const e of walk(dir)) if (e.key.startsWith(lead)) found.push(e);
      found.sort(byKeyBytes);
      yield* found;
    },

    async get(key) {
      assertValidKey(key);
      try {
        return new Uint8Array(await fsp.readFile(file(key)));
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR") return null;
        throw failure(e, key);
      }
    },

    async head(key) {
      assertValidKey(key);
      return stat(key);
    },

    async put(key, body) {
      assertValidKey(key);
      const target = file(key);
      const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${randomBytes(6).toString("hex")}${PARTIAL}`);
      try {
        await fsp.mkdir(path.dirname(target), { recursive: true });
        await fsp.writeFile(tmp, toBytes(body));
        await fsp.rename(tmp, target);
      } catch (e) {
        await fsp.rm(tmp, { force: true }).catch(() => {});
        throw failure(e, key);
      }
    },

    async delete(key) {
      assertValidKey(key);
      try {
        // a directory at this path is not this key, so there is nothing to delete
        if (await stat(key)) await fsp.rm(file(key), { force: true });
      } catch (e) {
        throw failure(e, key);
      }
    },
  };
}
