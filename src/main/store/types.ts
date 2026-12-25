/** One object in a store, as list() and head() report it. */
export interface StoreEntry {
  key: string;
  size: number;
  /** changes whenever the object's bytes change; opaque, compare for equality only */
  etag: string;
  /** last write time, ms since epoch */
  modified: number;
}

export interface PutOptions {
  contentType?: string;
}

/**
 * Where Meeting Scribe keeps the shared layout of docs/store.md: any
 * S3-compatible bucket today, behind an interface other backends can fill. Keys are '/'-separated and relative to
 * the store's root. Absence is a value (null), failure is a StoreError.
 */
export interface Store {
  /** every object whose key starts with `prefix` (a raw string prefix, not a
   *  folder), in ascending key order, however many pages the backend needs */
  list(prefix: string): AsyncIterable<StoreEntry>;
  get(key: string): Promise<Uint8Array | null>;
  head(key: string): Promise<StoreEntry | null>;
  put(key: string, body: Uint8Array | string, opts?: PutOptions): Promise<void>;
  /** deleting a missing key succeeds */
  delete(key: string): Promise<void>;
}

export type StoreErrorCode =
  | "offline" // Offline mode refused the call before anything was sent
  | "denied" // the backend rejected the credentials or the key's permissions
  | "unreachable" // no answer from the endpoint
  | "invalid-key" // the key is not a legal store key
  | "failed"; // anything else the backend reported

export class StoreError extends Error {
  readonly code: StoreErrorCode;
  constructor(code: StoreErrorCode, message: string) {
    super(message);
    this.name = "StoreError";
    this.code = code;
  }
}

const MAX_KEY_BYTES = 1024;
/** file systems cap a name at 255 bytes and a file-backed backend adds a suffix
 *  while writing, so one segment stays well under that: keys stay legal if
 *  such a backend is added later */
const MAX_SEGMENT_BYTES = 200;

/** Keys that mean the same thing in a bucket and on a file system: no empty,
 *  "." or ".." segments (so a key can never leave the store's root), no
 *  leading slash, no control characters, at most 1024 UTF-8 bytes in all and 200 in
 *  each segment. */
export function assertValidKey(key: string): void {
  const bad = (why: string): never => {
    throw new StoreError("invalid-key", `Not a valid store key (${why}): ${JSON.stringify(key)}`);
  };
  if (key === "") bad("empty");
  if (new TextEncoder().encode(key).length > MAX_KEY_BYTES) bad("longer than 1024 bytes");
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(key)) bad("control character or backslash");
  for (const segment of key.split("/")) {
    if (segment === "" || segment === "." || segment === "..") bad("empty, . or .. segment");
    if (new TextEncoder().encode(segment).length > MAX_SEGMENT_BYTES) bad("a segment is longer than 200 bytes");
  }
}

/** A list prefix is a key that may stop mid-name: every segment before the
 *  last must be a legal key segment, so a prefix cannot reach outside the root. */
export function assertValidPrefix(prefix: string): void {
  const parts = prefix.split("/");
  parts.pop();
  // eslint-disable-next-line no-control-regex
  const bad = /[\u0000-\u001f\u007f\\]/.test(prefix) || parts.some((p) => p === "" || p === "." || p === "..");
  if (bad) throw new StoreError("invalid-key", `Not a valid store prefix: ${JSON.stringify(prefix)}`);
}

export function toBytes(body: Uint8Array | string): Uint8Array {
  return typeof body === "string" ? new TextEncoder().encode(body) : body;
}
