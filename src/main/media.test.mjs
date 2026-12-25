// Intent, from the request for notes and markers while recording: the meeting
// page shows each still with its marker, so a still in a meeting's folder is
// served to the window as the picture it is.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { serveMedia } from "./media.ts";

// the app's icon scaled to 8x8 and saved as a JPEG by macOS's sips
const JPEG = fs.readFileSync(
  new URL("../../tests/fixtures/marker-still.jpg", import.meta.url),
);

test("a marker's still is served whole, as a JPEG", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "media-"));
  fs.mkdirSync(path.join(base, "2026-12-24T17-54-02"));
  fs.writeFileSync(path.join(base, "2026-12-24T17-54-02", "marker-01.jpg"), JPEG);
  const res = serveMedia(base, "/2026-12-24T17-54-02/marker-01.jpg", null);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/jpeg");
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), JPEG);
});
