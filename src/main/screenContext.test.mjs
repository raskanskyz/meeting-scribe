// Intent, from the review of notes and markers while recording: the pictures a
// summary or a question carries follow the same reading of the notes as its
// prompt, and the automatic screenshots are not copied a second time when no
// marker still joins them.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadTs } from "./loadTs.mjs";
import * as notesPrompt from "./notesPrompt.ts";

// the app's icon scaled to 8x8 and saved as a JPEG by macOS's sips
const STILL = fs.readFileSync(
  new URL("../../tests/fixtures/marker-still.jpg", import.meta.url),
);
const folder = (name) => fs.mkdtempSync(path.join(os.tmpdir(), name));

const { collectMeetingImages } = loadTs("./screenContext.ts", {
  "./notesPrompt": notesPrompt,
  // no text recognizer at this path: the pictures go without recognized text
  "./sidecar": { ocrSidecar: () => path.join(os.tmpdir(), "no-ocr-sidecar-here") },
});

test("the stills copied for a call are the ones in the notes its prompt was built from", async () => {
  const rec = folder("meeting-");
  fs.writeFileSync(path.join(rec, "marker-01.jpg"), STILL);
  // marker 2's still landed after the notes below were read
  fs.writeFileSync(path.join(rec, "marker-02.jpg"), STILL);
  fs.writeFileSync(path.join(rec, "notes.json"), JSON.stringify({
    notes: "",
    markers: [
      { id: 1, t: 65, note: "Pricing slide", still: "marker-01.jpg" },
      { id: 2, t: 187.3, note: "Omar's objection", still: "marker-02.jpg" },
    ],
  }));
  const notes = {
    notes: "",
    markers: [
      { id: 1, t: 65, note: "Pricing slide", still: "marker-01.jpg" },
      { id: 2, t: 187.3, note: "Omar's objection" },
    ],
  };
  const images = await collectMeetingImages(rec, notes, { offlineMode: false, screenContext: false }, null);
  assert.deepEqual(
    Array.from(images.markerStills, (s) => [s.id, path.basename(s.file)]),
    [[1, "marker-01.jpg"]],
  );
  assert.deepEqual(fs.readdirSync(images.dir), ["marker-01.jpg"]);
  await images.cleanup();
  assert.equal(fs.existsSync(images.dir), false);
});

test("with no marker still, the automatic screenshots are used where they are", async () => {
  const rec = folder("meeting-");
  const dir = folder("meeting-scribe-screen-");
  const files = ["frame-01.jpg", "frame-02.jpg"].map((name) => path.join(dir, name));
  for (const file of files) fs.writeFileSync(file, STILL);
  const screen = {
    dir,
    frames: [
      { t: 0, file: files[0], text: "Atlas 2.4 launch readiness" },
      { t: 120, file: files[1], text: "Roadmap Q3" },
    ],
    cleanup: async () => {},
  };
  const notes = { notes: "", markers: [{ id: 1, t: 65, note: "Pricing slide" }] };
  const images = await collectMeetingImages(rec, notes, { offlineMode: false, screenContext: true }, screen);
  assert.equal(images.dir, dir);
  assert.equal(images.markerStills.length, 0);
  assert.deepEqual(Array.from(images.frames, (f) => f.file), files);
  // polish reads the same screenshots: the summary's clean-up leaves them
  await images.cleanup();
  assert.deepEqual(fs.readdirSync(dir), ["frame-01.jpg", "frame-02.jpg"]);
});
