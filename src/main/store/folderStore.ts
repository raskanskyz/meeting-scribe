import { randomBytes } from "node:crypto";
import fsp from "node:fs/promises";
import { constants } from "node:fs";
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

  const refused = (key: string) =>
    new StoreError("denied", `${key} goes through a link, which a store folder does not follow.`);

  /** A link inside the store folder could lead anywhere, and the key rules only
   *  check the key's text. Refuse any key whose path below the root passes
   *  through a symbolic link, so every operation stays inside the chosen folder. */
  async function confine(key: string): Promise<void> {
    let at = root;
    for (const part of key.split("/")) {
      at = path.join(at, part);
      try {
        if ((await fsp.lstat(at)).isSymbolicLink()) throw refused(key);
      } catch (e) {
        if (e instanceof StoreError) throw e;
        const code = (e as NodeJS.ErrnoException).code;
        // nothing exists from here down, so nothing can be a link
        if (code === "ENOENT" || code === "ENOTDIR") return;
        throw failure(e, key);
      }
    }
  }

  /** confine() looks at the path before it is used, and the folder can change
   *  in between. Once a file is open, check that the path now resolves inside
   *  the root to the very file that was opened. */
  async function stillInside(key: string, target: string, opened: { dev: bigint | number; ino: bigint | number }): Promise<void> {
    const realRoot = await fsp.realpath(root);
    const real = await fsp.realpath(target);
    const now = await fsp.stat(real, { bigint: true });
    if (!real.startsWith(realRoot + path.sep) || BigInt(now.ino) !== BigInt(opened.ino) || BigInt(now.dev) !== BigInt(opened.dev))
      throw refused(key);
  }

  /** the directory a new file is about to be created in, checked just before */
  async function dirInside(key: string, dir: string): Promise<void> {
    const realRoot = await fsp.realpath(root);
    const real = await fsp.realpath(dir);
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw refused(key);
  }

  /** the file's handle, or null when nothing is there. Never follows a link at the last step. */
  async function open(key: string): Promise<fsp.FileHandle | null> {
    try {
      return await fsp.open(file(key), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return null;
      if (code === "ELOOP") throw refused(key);
      throw failure(e, key);
    }
  }

  /** the handle of a regular file that is really inside the root, or null */
  async function openFile(key: string): Promise<{ fh: fsp.FileHandle; size: number; mtimeNs: bigint; mtimeMs: number } | null> {
    const fh = await open(key);
    if (!fh) return null;
    try {
      const s = await fh.stat({ bigint: true });
      if (!s.isFile()) {
        await fh.close();
        return null;
      }
      await stillInside(key, file(key), s);
      return { fh, size: Number(s.size), mtimeNs: s.mtimeNs, mtimeMs: Number(s.mtimeMs) };
    } catch (e) {
      await fh.close();
      if (e instanceof StoreError) throw e;
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return null;
      throw failure(e, key);
    }
  }

  async function stat(key: string): Promise<StoreEntry | null> {
    const f = await openFile(key);
    if (!f) return null;
    await f.fh.close();
    return { key, size: f.size, etag: `${f.size}-${f.mtimeNs}`, modified: f.mtimeMs };
  }

  async function* walk(dirKey: string): AsyncGenerator<StoreEntry> {
    let names;
    try {
      if (dirKey !== "") await confine(dirKey);
      names = await fsp.readdir(dirKey === "" ? root : file(dirKey), { withFileTypes: true });
    } catch (e) {
      if (e instanceof StoreError) throw e;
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
      await confine(key);
      const f = await openFile(key);
      if (!f) return null;
      try {
        return new Uint8Array(await f.fh.readFile());
      } catch (e) {
        throw failure(e, key);
      } finally {
        await f.fh.close();
      }
    },

    async head(key) {
      assertValidKey(key);
      await confine(key);
      return stat(key);
    },

    async put(key, body) {
      assertValidKey(key);
      await confine(key);
      const target = file(key);
      const dir = path.dirname(target);
      const tmp = path.join(dir, `.${path.basename(target)}.${randomBytes(6).toString("hex")}${PARTIAL}`);
      try {
        await fsp.mkdir(dir, { recursive: true });
        await dirInside(key, dir);
        // "wx" never follows a link at the last step and never reuses a name
        const fh = await fsp.open(tmp, "wx");
        try {
          await fh.writeFile(toBytes(body));
        } finally {
          await fh.close();
        }
        await dirInside(key, dir);
        await fsp.rename(tmp, target);
      } catch (e) {
        await fsp.rm(tmp, { force: true }).catch(() => {});
        if (e instanceof StoreError) throw e;
        throw failure(e, key);
      }
    },

    async delete(key) {
      assertValidKey(key);
      await confine(key);
      try {
        // a directory at this path is not this key, so there is nothing to delete
        if (await stat(key)) await fsp.rm(file(key), { force: true });
      } catch (e) {
        if (e instanceof StoreError) throw e;
        throw failure(e, key);
      }
    },
  };
}
