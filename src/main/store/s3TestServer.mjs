// Starts a real S3-compatible server (rclone serve s3) as the current user for
// tests: no administrator rights, loopback only, a throw-away data folder.
// rclone is looked up in $MS_RCLONE, then in a download cache; a missing
// binary is downloaded once at the pinned version and checked against the
// pinned SHA-256 before it is ever run.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const VERSION = "v1.76.1";
const ARCHIVES = {
  "darwin-arm64": ["osx-arm64", "f8a11796fca19cf93e8f2ea9975c63ce976b48975af3f3ccf734441479eac292"],
  "darwin-x64": ["osx-amd64", "e87e6578a46f1f4fc6c47f06cc998b738c6ef4499ead8409f1a85fef63386213"],
  "linux-x64": ["linux-amd64", "76e009a1d5d9325eeec3f9e0f6140c48f7b06a8cc66cec4d8ce8f1024ffa6c31"],
  "linux-arm64": ["linux-arm64", "3eef4b7ed3f71f9d8c37ab63939caafb35f61441819bb91c53b4ce5c1181c698"],
};

export const ACCESS_KEY_ID = "MSTESTACCESSKEY";
export const SECRET_ACCESS_KEY = "ms-test-secret-key/with+symbols";
export const BUCKET = "ms-test-bucket";

async function rcloneBinary() {
  if (process.env.MS_RCLONE) return process.env.MS_RCLONE;
  const entry = ARCHIVES[`${process.platform}-${process.arch}`];
  if (!entry) throw new Error(`No pinned rclone for ${process.platform}-${process.arch}; set MS_RCLONE to an rclone binary`);
  const [slug, sha256] = entry;
  const dir = path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache"), "meeting-scribe-test", `rclone-${VERSION}-${slug}`);
  const bin = path.join(dir, "rclone");
  if (fs.existsSync(bin)) return bin;
  fs.mkdirSync(dir, { recursive: true });
  const res = await fetch(`https://downloads.rclone.org/${VERSION}/rclone-${VERSION}-${slug}.zip`);
  if (!res.ok) throw new Error(`rclone download failed: HTTP ${res.status}`);
  const zip = Buffer.from(await res.arrayBuffer());
  const got = createHash("sha256").update(zip).digest("hex");
  if (got !== sha256) throw new Error(`rclone download checksum mismatch: ${got}`);
  // The contract and registry tests run as separate processes and may both find
  // the cache cold. Each unpacks into its own folder and publishes the verified
  // binary with one rename, so the other never sees a partly written file.
  const staging = fs.mkdtempSync(path.join(dir, "staging-"));
  try {
    const zipPath = path.join(staging, "rclone.zip");
    fs.writeFileSync(zipPath, zip);
    execFileSync("unzip", ["-o", "-j", zipPath, "*/rclone", "-d", staging]);
    fs.chmodSync(path.join(staging, "rclone"), 0o755);
    fs.renameSync(path.join(staging, "rclone"), bin);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  return bin;
}

/** a port nothing listens on, for tests of an unreachable endpoint */
export const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

async function waitForPort(port, child) {
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`rclone exited early with code ${child.exitCode}`);
    const ok = await new Promise((r) => {
      const c = net.connect(port, "127.0.0.1", () => (c.destroy(), r(true)));
      c.once("error", () => r(false));
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("rclone did not start listening");
}

/**
 * Returns { endpoint, region, bucket, accessKeyId, secretAccessKey, requests, stop }.
 * `requests` is every request that reached the server, counted by a proxy in
 * front of it, so "zero requests" is observed outside the code under test.
 */
export async function startS3Server({ virtualHosted = false } = {}) {
  const bin = await rcloneBinary();
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "ms-s3-"));
  fs.mkdirSync(path.join(data, BUCKET));
  const backPort = await freePort();
  const child = spawn(
    bin,
    ["serve", "s3", data, "--addr", `127.0.0.1:${backPort}`, "--auth-key", `${ACCESS_KEY_ID},${SECRET_ACCESS_KEY}`,
      ...(virtualHosted ? ["--force-path-style=false"] : [])],
    { stdio: "ignore" },
  );
  try {
    await waitForPort(backPort, child);
  } catch (e) {
    child.kill();
    throw e;
  }

  const requests = [];
  const proxy = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    const up = http.request(
      { host: "127.0.0.1", port: backPort, method: req.method, path: req.url, headers: req.headers },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    up.on("error", () => res.writeHead(502).end());
    req.pipe(up);
  });
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r));

  return {
    endpoint: `http://127.0.0.1:${proxy.address().port}`,
    region: "us-east-1",
    bucket: BUCKET,
    accessKeyId: ACCESS_KEY_ID,
    secretAccessKey: SECRET_ACCESS_KEY,
    dataDir: data,
    requests,
    // Keep the signed Host and path intact while routing reserved test hostnames to loopback.
    request: (url, { method, headers, body }) => new Promise((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1", port: proxy.address().port,
        path: `${url.pathname}${url.search}`, method, headers: { ...headers, host: url.host },
      }, (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => resolve(new Response(
          method === "HEAD" || res.statusCode === 204 ? null : Buffer.concat(chunks),
          { status: res.statusCode, headers: res.headers },
        )));
      });
      req.on("error", reject);
      req.end(body);
    }),
    async stop() {
      proxy.closeAllConnections();
      await new Promise((r) => proxy.close(r));
      child.kill();
      await new Promise((r) => (child.exitCode !== null ? r() : child.once("exit", r)));
      fs.rmSync(data, { recursive: true, force: true });
    },
  };
}
