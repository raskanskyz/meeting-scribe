#!/usr/bin/env node
// A stand-in for the Mac's phone-link listener, for testing the phone app on its own.
// It speaks the protocol in android/README.md: HTTPS with a pinned self-signed certificate,
// a bearer token, PUT of two age-encrypted files, an ack on the second. It decrypts with the
// age-encryption npm package, which is the Mac's real library, so it also cross-tests kage.
//
//   node android/tools/phone-link-stub.mjs --out DIR [--port 0] [--host 10.0.2.2] [--reject REASON]
//
// Prints one line, the pairing text (msp1:...), then logs each capture it ingests.
import { createServer } from "node:https";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Decrypter, generateX25519Identity, identityToRecipient } from "age-encryption";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith("--") ? [...a, [v.slice(2), all[i + 1]]] : a), []));
const out = args.out;
if (!out) { console.error("--out DIR is required"); process.exit(2); }
mkdirSync(out, { recursive: true });

const work = mkdtempSync(join(tmpdir(), "ms-stub-"));
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=meeting-scribe-stub",
  "-keyout", join(work, "k.pem"), "-out", join(work, "c.pem")], { stdio: "ignore" });
const cert = readFileSync(join(work, "c.pem"));
const fp = createHash("sha256").update(new X509Certificate(cert).raw).digest("hex");
const identity = await generateX25519Identity();
const recipient = await identityToRecipient(identity);
const token = randomBytes(16).toString("hex");

const server = createServer({ key: readFileSync(join(work, "k.pem")), cert }, async (req, res) => {
  const reply = (code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  if (req.headers.authorization !== `Bearer ${token}`) return reply(401, {});
  if (req.method === "GET" && req.url === "/v1/hello") return reply(200, { app: "meeting-scribe" });
  const m = /^\/v1\/captures\/([\w-]+)\/(audio\.ogg|meta\.json)\.age$/.exec(req.url ?? "");
  if (req.method !== "PUT" || !m) return reply(404, {});
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const d = new Decrypter();
  d.addIdentity(identity);
  let plain;
  try { plain = await d.decrypt(new Uint8Array(Buffer.concat(chunks))); }
  catch { return reply(400, { status: "rejected", reason: "Could not decrypt" }); }
  const dir = join(out, m[1]);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, m[2]), plain);
  if (m[2] === "audio.ogg") return reply(200, {});
  console.log(`ingested ${m[1]} (${readFileSync(join(dir, "audio.ogg")).length} bytes of audio)`);
  if (args.reject) return reply(200, { status: "rejected", reason: args.reject });
  return reply(200, { status: "ingested" });
});

server.listen(Number(args.port ?? 0), "0.0.0.0", () => {
  const code = {
    v: 1, name: "Stub Mac", host: "stub-mac.invalid", addrs: [args.host ?? "127.0.0.1"], port: server.address().port,
    fp, token, device: "phone-test", recipient,
  };
  console.log("msp1:" + Buffer.from(JSON.stringify(code)).toString("base64url"));
});
