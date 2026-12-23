// Source: task "expose a read-only capture status" - another local app must be
// able to learn whether a recording is in progress, without being able to
// control it.
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  setCaptureRecording,
  startCaptureStatusServer,
} from "./captureStatus.ts";

const read = (sock, send) =>
  new Promise((resolve, reject) => {
    const c = net.connect(sock);
    let out = "";
    c.on("data", (d) => (out += d));
    c.on("end", () => resolve(out));
    c.on("error", reject);
    if (send) c.write(send);
  });

test("socket reports recording state and ignores commands", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ms-"));
  const sock = path.join(dir, "s.sock");
  fs.writeFileSync(sock, "stale"); // a crashed run's leftover must not block startup
  const server = startCaptureStatusServer(sock);
  await new Promise((r) => server.once("listening", r));
  try {
    assert.equal(await read(sock), '{"recording":false,"since":null}\n');

    setCaptureRecording(true, new Date("2026-12-17T12:00:00Z"));
    // a repeated start keeps the original start time
    setCaptureRecording(true, new Date("2026-12-17T12:05:00Z"));
    assert.equal(
      await read(sock, "stop\n"),
      '{"recording":true,"since":"2026-12-17T12:00:00.000Z"}\n',
    );
    assert.equal(
      await read(sock, "meeting-scribe://stop\n"),
      '{"recording":true,"since":"2026-12-17T12:00:00.000Z"}\n',
    );
    assert.equal(fs.statSync(sock).mode & 0o777, 0o600);

    setCaptureRecording(false);
    assert.equal(await read(sock), '{"recording":false,"since":null}\n');
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true });
  }
});

test("connecting with no app running fails", async () => {
  await assert.rejects(read("/nonexistent/ms.sock"), { code: "ENOENT" });
});
