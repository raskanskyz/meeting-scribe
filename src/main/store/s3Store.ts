import { isIP } from "node:net";
import { sha256Hex, signRequest, uriEncode } from "./sigv4.ts";
import {
  assertValidKey,
  assertValidPrefix,
  StoreError,
  toBytes,
  type PutOptions,
  type Store,
  type StoreEntry,
} from "./types.ts";

export interface S3Config {
  /** https://host[:port] of the S3 API; a bare host name means https */
  endpoint: string;
  region: string;
  bucket: string;
  /** folder inside the bucket that holds this store's root ('' for the bucket root) */
  prefix?: string;
  /** bucket in the path (host/bucket/key) rather than in the host name
   *  (bucket.host/key); local servers and most S3-compatible providers need it */
  pathStyle?: boolean;
  accessKeyId: string;
  secretAccessKey: string;
}

const REQUEST_TIMEOUT_MS = 60_000;

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_m, e: string) =>
    e[0] === "#"
      ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
      : XML_ENTITIES[e.toLowerCase()],
  );
const tag = (xml: string, name: string): string | undefined => {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? unescapeXml(m[1]) : undefined;
};

/** what a person can act on, for the error codes that setting up a store hits */
const HINTS: Record<string, string> = {
  SignatureDoesNotMatch: "the secret access key or region is wrong",
  InvalidAccessKeyId: "the access key ID is not known to this endpoint",
  AccessDenied: "this key is not allowed to do that",
  RequestTimeTooSkewed: "this Mac's clock differs from the server's by too much",
  NoSuchBucket: "the bucket does not exist",
  AuthorizationHeaderMalformed: "the region does not match the bucket",
  PermanentRedirect: "the endpoint or region does not match the bucket",
};

/** Signed requests and meeting text cross the network in the clear over http,
 *  so only a server on this same Mac may use it. Checked on the URL a request
 *  is actually sent to, not only on the endpoint a person typed. */
function assertSecureUrl(url: URL): void {
  const onThisMac = url.hostname === "localhost" || url.hostname === "[::1]" || /^127(\.\d{1,3}){3}$/.test(url.hostname);
  if (url.protocol !== "https:" && !onThisMac)
    throw new StoreError("failed", "This endpoint must start with https://. Plain http:// is accepted only for a server on this Mac (localhost or 127.0.0.1) with the bucket in the address path.");
}

const endpointUrl = (endpoint: string): URL => {
  try {
    return new URL(/^https?:\/\//i.test(endpoint) ? endpoint : `https://${endpoint}`);
  } catch {
    throw new StoreError("failed", `"${endpoint}" is not a valid endpoint address.`);
  }
};

/** A bucket name becomes part of the request address (the host, with
 *  virtual-hosted addressing), so it must not be able to change where the
 *  request goes. */
export function assertS3Target(endpoint: string, bucket: string, pathStyle?: boolean): void {
  const url = endpointUrl(endpoint);
  assertSecureUrl(url);
  // with the bucket in the host name the request no longer goes to the
  // loopback address that made http acceptable
  if (url.protocol === "http:" && !pathStyle)
    throw new StoreError("failed", "Plain http:// needs path-style addressing, with the bucket in the address path.");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(bucket))
    throw new StoreError("failed", "A bucket name can only hold letters, numbers, dots, hyphens and underscores.");
}

// Form validation only: some previously saved endpoints may work as configured.
export function assertS3ServiceEndpoint(endpoint?: string, bucket?: string): void {
  if (!endpoint || !bucket) return;
  const url = endpointUrl(endpoint);
  const prefix = `${bucket.toLowerCase()}.`;
  if (isIP(url.hostname) || !url.hostname.startsWith(prefix) || url.hostname.length === prefix.length) return;
  const service = `${url.protocol}//${url.host.slice(prefix.length)}`;
  throw new StoreError("failed", `The endpoint already includes the bucket name. Use ${service} as the endpoint and keep ${bucket} in the Bucket field.`);
}

export function s3Store(cfg: S3Config): Store {
  assertS3Target(cfg.endpoint, cfg.bucket, cfg.pathStyle);
  const endpoint = endpointUrl(cfg.endpoint);
  const root = (cfg.prefix ?? "").split("/").filter(Boolean);
  for (const seg of root)
    if (seg === "." || seg === "..") throw new StoreError("invalid-key", "The store folder inside the bucket cannot contain . or ..");
  const rootPrefix = root.length ? `${root.join("/")}/` : "";

  /** URL for an object key or, with `key` undefined, the bucket itself */
  function urlFor(key: string | undefined, query = ""): URL {
    const host = cfg.pathStyle ? endpoint.host : `${cfg.bucket}.${endpoint.host}`;
    const path = [...(cfg.pathStyle ? [cfg.bucket] : []), ...(key === undefined ? [] : `${rootPrefix}${key}`.split("/"))]
      .map(uriEncode)
      .join("/");
    let url: URL;
    try {
      url = new URL(`${endpoint.protocol}//${host}/${path}${query}`);
    } catch {
      throw new StoreError("failed", `The bucket "${cfg.bucket}" does not make a valid request address with this endpoint.`);
    }
    assertSecureUrl(url);
    return url;
  }

  async function send(
    method: "GET" | "HEAD" | "PUT" | "DELETE",
    url: URL,
    body?: Uint8Array,
    extra: Record<string, string> = {},
  ): Promise<{ status: number; body: string; bytes: Uint8Array; headers: Headers }> {
    const signed = signRequest({
      method,
      url,
      headers: extra,
      payloadHash: sha256Hex(body ?? ""),
      region: cfg.region,
      service: "s3",
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
      date: new Date(),
      s3: true,
    });
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: signed.headers,
        body: body as BodyInit | undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (e) {
      const cause = (e as { cause?: { code?: string; message?: string } }).cause;
      const why = cause?.code ?? cause?.message ?? (e as Error).message;
      throw new StoreError("unreachable", `Cannot reach ${endpoint.host}: ${why}`);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    return { status: res.status, bytes, body: new TextDecoder().decode(bytes), headers: res.headers };
  }

  function fail(res: { status: number; body: string }, what: string, missingKeyHint?: string): StoreError {
    const code = tag(res.body, "Code");
    const message = tag(res.body, "Message");
    const detail = code ? `${code}${message ? `: ${message}` : ""}` : `HTTP ${res.status}`;
    const reason = code === "NoSuchKey" && missingKeyHint
      ? missingKeyHint
      : code && HINTS[code] ? `${HINTS[code]} (${code})` : detail;
    if (res.status >= 300 && res.status < 400)
      return new StoreError("failed", `${what}: the endpoint redirected the request; check the endpoint and region`);
    const denied = res.status === 401 || res.status === 403;
    return new StoreError(denied ? "denied" : "failed", `${what} failed - ${reason}`);
  }

  const entryOf = (key: string, size: string | null, etag: string | null, modified: string | null): StoreEntry => ({
    key,
    size: Number(size ?? 0),
    etag: (etag ?? "").replace(/^"|"$/g, ""),
    modified: modified ? Date.parse(modified) : 0,
  });

  return {
    async *list(prefix) {
      assertValidPrefix(prefix);
      let token: string | undefined;
      do {
        const q = `?list-type=2&prefix=${uriEncode(rootPrefix + prefix)}${token ? `&continuation-token=${uriEncode(token)}` : ""}`;
        const res = await send("GET", urlFor(undefined, q));
        if (res.status !== 200) throw fail(res, "Listing the store",
          "the server looked for a file instead of listing the bucket. Check the endpoint, bucket name and Path-style addressing setting (NoSuchKey).");
        for (const m of res.body.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const key = tag(m[1], "Key")!;
          yield entryOf(key.slice(rootPrefix.length), tag(m[1], "Size") ?? null, tag(m[1], "ETag") ?? null, tag(m[1], "LastModified") ?? null);
        }
        token = tag(res.body, "IsTruncated") === "true" ? tag(res.body, "NextContinuationToken") : undefined;
      } while (token);
    },

    async get(key) {
      assertValidKey(key);
      const res = await send("GET", urlFor(key));
      if (res.status === 200) return res.bytes;
      if (res.status === 404 && tag(res.body, "Code") === "NoSuchKey") return null;
      throw fail(res, `Reading ${key}`);
    },

    async head(key) {
      assertValidKey(key);
      const res = await send("HEAD", urlFor(key));
      if (res.status === 404) return null;
      if (res.status !== 200) throw fail(res, `Reading ${key}`);
      const h = res.headers;
      return entryOf(key, h.get("content-length"), h.get("etag"), h.get("last-modified"));
    },

    async put(key, body, opts?: PutOptions) {
      assertValidKey(key);
      const res = await send("PUT", urlFor(key), toBytes(body), opts?.contentType ? { "content-type": opts.contentType } : {});
      if (res.status !== 200) throw fail(res, `Writing ${key}`);
    },

    async delete(key) {
      assertValidKey(key);
      const res = await send("DELETE", urlFor(key));
      if (res.status !== 204 && res.status !== 200 && res.status !== 404) throw fail(res, `Deleting ${key}`);
    },
  };
}
