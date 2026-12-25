import { createHash, createHmac } from "node:crypto";

export interface SigningInput {
  method: string;
  url: URL;
  /** extra headers to sign; a name may repeat as an array. host, x-amz-date,
   *  x-amz-content-sha256 (s3) and x-amz-security-token are added here. */
  headers?: Record<string, string | string[]>;
  /** SHA-256 of the body as lower-case hex, or "UNSIGNED-PAYLOAD" */
  payloadHash: string;
  region: string;
  service: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  date: Date;
  /** S3 wants the payload hash sent as the x-amz-content-sha256 header */
  s3?: boolean;
}

export interface SignedRequest {
  /** every header to send, lower-case names, authorization included */
  headers: Record<string, string>;
  canonicalRequest: string;
  stringToSign: string;
  signature: string;
}

export const sha256Hex = (data: Uint8Array | string): string =>
  createHash("sha256").update(data).digest("hex");

const hmac = (key: Uint8Array | string, data: string): Buffer =>
  createHmac("sha256", key).update(data).digest();

/** RFC 3986 encoding: everything but A-Z a-z 0-9 - _ . ~ is percent-encoded,
 *  which encodeURIComponent alone leaves out for ! ' ( ) * */
export const uriEncode = (s: string): string =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

function canonicalQuery(search: string): string {
  const pairs = search
    .replace(/^\?/, "")
    .split("&")
    .filter((p) => p !== "")
    .map((p) => {
      const eq = p.indexOf("=");
      const name = eq < 0 ? p : p.slice(0, eq);
      const value = eq < 0 ? "" : p.slice(eq + 1);
      return [uriEncode(decodeURIComponent(name)), uriEncode(decodeURIComponent(value))] as const;
    });
  pairs.sort(([an, av], [bn, bv]) => (an < bn ? -1 : an > bn ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
  return pairs.map(([n, v]) => `${n}=${v}`).join("&");
}

const isoBasic = (d: Date): string => d.toISOString().replace(/[:-]|\.\d{3}/g, "");

/** AWS Signature Version 4 for a single-chunk request, as S3 and the S3-compatible
 *  servers check it. The path is signed exactly as it will be sent (S3 does
 *  not normalise or double-encode it), so `url.pathname` must already be the
 *  wire form. */
export function signRequest(input: SigningInput): SignedRequest {
  const amzDate = isoBasic(input.date);
  const day = amzDate.slice(0, 8);

  const headers = new Map<string, string[]>();
  const add = (name: string, value: string | string[]) => {
    const k = name.toLowerCase();
    headers.set(k, [...(headers.get(k) ?? []), ...(Array.isArray(value) ? value : [value])]);
  };
  for (const [name, value] of Object.entries(input.headers ?? {})) add(name, value);
  if (!headers.has("host")) add("host", input.url.host);
  if (!headers.has("x-amz-date")) add("x-amz-date", amzDate);
  if (input.s3) add("x-amz-content-sha256", input.payloadHash);
  if (input.sessionToken && !headers.has("x-amz-security-token"))
    add("x-amz-security-token", input.sessionToken);

  const names = [...headers.keys()].sort();
  const canonicalHeaders = names
    .map((n) => `${n}:${headers.get(n)!.map((v) => v.replace(/\s+/g, " ").trim()).join(",")}\n`)
    .join("");
  const signedHeaders = names.join(";");

  const canonicalRequest = [
    input.method.toUpperCase(),
    input.url.pathname || "/",
    canonicalQuery(input.url.search),
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join("\n");

  const scope = `${day}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const key = hmac(
    hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, day), input.region), input.service),
    "aws4_request",
  );
  const signature = createHmac("sha256", key).update(stringToSign).digest("hex");

  const out: Record<string, string> = {};
  for (const n of names) out[n] = headers.get(n)!.join(",");
  out.authorization = `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { headers: out, canonicalRequest, stringToSign, signature };
}
