import {
  createHash,
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  X509Certificate,
} from "node:crypto";

/**
 * The self-signed certificate the phone receiver presents. Phones do not
 * trust a certificate authority here: the pairing code carries the SHA-256
 * of this exact certificate and the phone refuses any other, so the name in
 * the certificate and its issuer never matter. Node cannot build a
 * certificate itself, so the few DER structures needed are written here.
 */

const der = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  const n = body.length;
  const len =
    n < 0x80
      ? Buffer.from([n])
      : n < 0x100
        ? Buffer.from([0x81, n])
        : Buffer.from([0x82, n >> 8, n & 0xff]);
  return Buffer.concat([Buffer.from([tag]), len, body]);
};

const SEQ = 0x30;
const SET = 0x31;
const oid = (dotted: string): Buffer => {
  const [a, b, ...rest] = dotted.split(".").map(Number);
  const bytes = [a * 40 + b];
  for (const n of rest) {
    const groups = [n & 0x7f];
    for (let v = n >> 7; v > 0; v >>= 7) groups.unshift((v & 0x7f) | 0x80);
    bytes.push(...groups);
  }
  return der(0x06, Buffer.from(bytes));
};

const ECDSA_SHA256 = der(SEQ, oid("1.2.840.10045.4.3.2"));
const COMMON_NAME = oid("2.5.4.3");

const name = (cn: string): Buffer =>
  der(SEQ, der(SET, der(SEQ, COMMON_NAME, der(0x0c, Buffer.from(cn, "utf8")))));

/** UTCTime holds years up to 2049; a certificate lasting past that is not made here. */
const utcTime = (d: Date): Buffer => {
  const p = (n: number) => String(n).padStart(2, "0");
  const s = `${p(d.getUTCFullYear() % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  return der(0x17, Buffer.from(s, "ascii"));
};

/** a non-negative INTEGER: a leading zero keeps the top bit from reading as a sign */
const positiveInt = (bytes: Buffer): Buffer => {
  let b = bytes;
  while (b.length > 1 && b[0] === 0) b = b.subarray(1);
  return der(0x02, b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
};

const extension = (id: string, critical: boolean, value: Buffer): Buffer =>
  der(
    SEQ,
    oid(id),
    ...(critical ? [der(0x01, Buffer.from([0xff]))] : []),
    der(0x04, value),
  );

export interface SelfSignedOptions {
  commonName: string;
  /** names the certificate answers to; phones pin the fingerprint instead */
  dnsNames: string[];
  notBefore: Date;
  years: number;
}

export interface SelfSigned {
  certPem: string;
  keyPem: string;
  /** SHA-256 of the certificate, lower-case hex: what a pairing code pins */
  fingerprint: string;
}

const toPem = (label: string, body: Buffer): string =>
  `-----BEGIN ${label}-----\n${body
    .toString("base64")
    .replace(/(.{64})/g, "$1\n")
    .replace(/\n$/, "")}\n-----END ${label}-----\n`;

export function fingerprintOfPem(certPem: string): string {
  return new X509Certificate(certPem).fingerprint256.replace(/:/g, "").toLowerCase();
}

export function createSelfSigned(opts: SelfSignedOptions): SelfSigned {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const notAfter = new Date(opts.notBefore);
  notAfter.setUTCFullYear(notAfter.getUTCFullYear() + opts.years);
  if (notAfter.getUTCFullYear() > 2049)
    throw new Error("certificate would outlast UTCTime");

  const serial = randomBytes(16);
  serial[0] &= 0x7f;
  const names = opts.dnsNames.map((d) => der(0x82, Buffer.from(d, "ascii")));
  const tbs = der(
    SEQ,
    der(0xa0, der(0x02, Buffer.from([2]))),
    positiveInt(serial),
    ECDSA_SHA256,
    name(opts.commonName),
    der(SEQ, utcTime(opts.notBefore), utcTime(notAfter)),
    name(opts.commonName),
    publicKey.export({ type: "spki", format: "der" }),
    der(
      0xa3,
      der(
        SEQ,
        extension("2.5.29.19", true, der(SEQ)), // basicConstraints: not a CA
        extension("2.5.29.15", true, der(0x03, Buffer.from([0x07, 0x80]))), // digitalSignature
        extension("2.5.29.37", false, der(SEQ, oid("1.3.6.1.5.5.7.3.1"))), // serverAuth
        extension("2.5.29.17", false, der(SEQ, ...names)), // subjectAltName
      ),
    ),
  );
  const signature = sign("sha256", tbs, { key: privateKey, dsaEncoding: "der" });
  const cert = der(
    SEQ,
    tbs,
    ECDSA_SHA256,
    der(0x03, Buffer.concat([Buffer.from([0]), signature])),
  );
  const certPem = toPem("CERTIFICATE", cert);
  return {
    certPem,
    keyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    fingerprint: createHash("sha256").update(cert).digest("hex"),
  };
}

/** true when `keyPem` is the private half of the key `certPem` certifies */
export function certMatchesKey(certPem: string, keyPem: string): boolean {
  try {
    return new X509Certificate(certPem).checkPrivateKey(createPrivateKey(keyPem));
  } catch {
    return false;
  }
}
