import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { recordingFolder, removeSessionFolder } from "./recordingFolder.ts";

test("recordingFolder resolves existing folders only", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "rf-"));
  fs.mkdirSync(path.join(base, "rec1"));
  fs.writeFileSync(path.join(base, "file"), "");
  assert.equal(recordingFolder(base, "rec1"), path.join(base, "rec1"));
  assert.ok(path.isAbsolute(recordingFolder(base + "/", "rec1")));
  assert.equal(recordingFolder(base, "missing"), null);
  assert.equal(recordingFolder(base, "file"), null);
  assert.equal(recordingFolder(base, "../x"), null);
  assert.equal(recordingFolder(base, ""), null);
  assert.equal(recordingFolder(base, "rec1/.."), null);
});

// A discard whose folder cannot be deleted must say which folder still holds
// the audio instead of rejecting, so the recorder can go idle and tell the person.
test("removeSessionFolder reports the folder it could not delete", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "rf-"));
  const take = path.join(base, "2026-12-25T10-00-00");
  fs.mkdirSync(take);
  fs.writeFileSync(path.join(take, "mic.webm"), "audio");
  fs.chmodSync(take, 0o555);
  try {
    const left = await removeSessionFolder(base, "2026-12-25T10-00-00");
    assert.equal(left?.folder, take);
    assert.equal(left?.reason, "permission denied");
    assert.ok(fs.existsSync(path.join(take, "mic.webm")));
  } finally {
    fs.chmodSync(take, 0o755);
    fs.rmSync(base, { recursive: true });
  }
});

test("removeSessionFolder deletes a discarded take", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "rf-"));
  const take = path.join(base, "2026-12-25T10-00-00");
  fs.mkdirSync(take);
  fs.writeFileSync(path.join(take, "mic.webm"), "audio");
  assert.equal(await removeSessionFolder(base, "2026-12-25T10-00-00"), null);
  assert.equal(fs.existsSync(take), false);
  fs.rmSync(base, { recursive: true });
});
