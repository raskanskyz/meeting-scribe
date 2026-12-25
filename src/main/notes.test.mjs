// Intent, from the request for notes and markers while recording: markers are
// saved with their times and notes, notes are saved with the meeting, and with
// a screen recording a marker's still is saved in the meeting's folder beside
// it. The stills are pictures of someone's screen, so nothing but a still this
// app saved for a listed marker may be stored or named.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readNotes, saveStill, writeNotes } from "./notes.ts";

// the app's icon scaled to 8x8 and saved as a JPEG by macOS's sips
const JPEG = fs.readFileSync(
  new URL("../../tests/fixtures/marker-still.jpg", import.meta.url),
);
// the first bytes of any PNG file
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), "notes-"));
const stored = (dir) =>
  JSON.parse(fs.readFileSync(path.join(dir, "notes.json"), "utf8"));

test("notes and markers are stored in the meeting's folder with their times and notes", async () => {
  const dir = folder();
  await writeNotes(dir, {
    notes: "Ask Omar which tier the pilot customers are on.",
    markers: [
      { id: 2, t: 187.26, note: "Omar's objection" },
      { id: 1, t: 65.04, note: "Pricing slide" },
    ],
  });
  const want = {
    notes: "Ask Omar which tier the pilot customers are on.",
    markers: [
      { id: 1, t: 65, note: "Pricing slide" },
      { id: 2, t: 187.3, note: "Omar's objection" },
    ],
  };
  assert.deepEqual(stored(dir), want);
  assert.deepEqual(await readNotes(dir), want);
});

test("a still is saved beside its marker, and the marker names it", async () => {
  const dir = folder();
  await writeNotes(dir, { markers: [{ id: 1, t: 65, note: "Pricing slide" }] });
  assert.equal(await saveStill(dir, 1, JPEG), "marker-01.jpg");
  assert.deepEqual(fs.readFileSync(path.join(dir, "marker-01.jpg")), JPEG);
  const want = [{ id: 1, t: 65, note: "Pricing slide", still: "marker-01.jpg" }];
  assert.deepEqual(stored(dir).markers, want);
  assert.deepEqual((await readNotes(dir)).markers, want);
});

test("bytes that are not a JPEG, or that belong to no listed marker, are not stored", async () => {
  const dir = folder();
  await writeNotes(dir, { markers: [{ id: 1, t: 65, note: "" }] });
  assert.equal(await saveStill(dir, 1, PNG), null);
  assert.equal(await saveStill(dir, 7, JPEG), null);
  assert.deepEqual(fs.readdirSync(dir), ["notes.json"]);
});

test("a marker cannot be made to name a file the app did not save for it", async () => {
  const dir = folder();
  fs.writeFileSync(path.join(dir, "screen.webm"), "");
  await writeNotes(dir, {
    markers: [{ id: 1, t: 65, note: "", still: "screen.webm" }],
  });
  assert.deepEqual((await readNotes(dir)).markers, [{ id: 1, t: 65, note: "" }]);
});

test("removing a marker deletes its still and leaves the others", async () => {
  const dir = folder();
  const both = [
    { id: 1, t: 65, note: "Pricing slide" },
    { id: 2, t: 187.3, note: "Omar's objection" },
  ];
  await writeNotes(dir, { markers: both });
  await saveStill(dir, 1, JPEG);
  await saveStill(dir, 2, JPEG);
  await writeNotes(dir, { markers: [both[1]] });
  assert.deepEqual(fs.readdirSync(dir).sort(), ["marker-02.jpg", "notes.json"]);
  assert.deepEqual((await readNotes(dir)).markers, [
    { ...both[1], still: "marker-02.jpg" },
  ]);
});

test("a marker whose still file is gone is read without a still", async () => {
  const dir = folder();
  await writeNotes(dir, { markers: [{ id: 1, t: 65, note: "Pricing slide" }] });
  await saveStill(dir, 1, JPEG);
  fs.rmSync(path.join(dir, "marker-01.jpg"));
  assert.deepEqual((await readNotes(dir)).markers, [
    { id: 1, t: 65, note: "Pricing slide" },
  ]);
});

test("stills and typing that arrive together are all kept", async () => {
  const dir = folder();
  // as the recording page sends them: nothing waits for the one before
  const sent = [
    writeNotes(dir, { markers: [{ id: 1, t: 65, note: "" }] }),
    saveStill(dir, 1, JPEG),
    writeNotes(dir, {
      notes: "Pilot",
      markers: [
        { id: 1, t: 65, note: "Pricing slide" },
        { id: 2, t: 187.3, note: "" },
      ],
    }),
    saveStill(dir, 2, JPEG),
  ];
  await Promise.all(sent);
  assert.deepEqual(stored(dir), {
    notes: "Pilot",
    markers: [
      { id: 1, t: 65, note: "Pricing slide", still: "marker-01.jpg" },
      { id: 2, t: 187.3, note: "", still: "marker-02.jpg" },
    ],
  });
});
