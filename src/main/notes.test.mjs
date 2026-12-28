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
// the same icon saved by sips 8 pixels high and 1280 wide, the widest a still
// is captured, and one pixel wider than that
const fixture = (name) =>
  fs.readFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url));
const FULL_WIDTH = fixture("still-1280-wide.jpg");
const TOO_WIDE = fixture("still-1281-wide.jpg");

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

// Intent, from the same request: a still is "a JPEG at most 1280 pixels wide".
test("a still as wide as the limit is stored; a wider one and a cut-off one are not", async () => {
  const dir = folder();
  await writeNotes(dir, {
    markers: [
      { id: 1, t: 65, note: "" },
      { id: 2, t: 187.3, note: "" },
      { id: 3, t: 201, note: "" },
    ],
  });
  assert.equal(await saveStill(dir, 1, FULL_WIDTH), "marker-01.jpg");
  assert.equal(await saveStill(dir, 2, TOO_WIDE), null);
  // the first 500 of the still's 795 bytes, as a write that stopped early leaves them
  assert.equal(await saveStill(dir, 3, JPEG.subarray(0, 500)), null);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["marker-01.jpg", "notes.json"]);
});

// Intent, from the review of the same request: a still is stored only when it
// is a whole picture. A file can keep a sound header and its end mark and
// still have lost part of the picture between them.
test("a still whose picture data is damaged is not stored, though its header and end mark are whole", async () => {
  const dir = folder();
  await writeNotes(dir, { markers: [{ id: 1, t: 65, note: "" }] });
  // the 1280-wide still with bytes 1500 to 2499 gone, as a transfer that lost
  // a piece leaves it: its picture data starts at byte 765 of its 3404, so the
  // header before it and the end mark after it are untouched
  const damaged = Buffer.concat([FULL_WIDTH.subarray(0, 1500), FULL_WIDTH.subarray(2500)]);
  assert.equal(await saveStill(dir, 1, damaged), null);
  assert.deepEqual(fs.readdirSync(dir), ["notes.json"]);
});

test("a marker removed while its still is being stored leaves no still behind", async () => {
  const dir = folder();
  await writeNotes(dir, { markers: [{ id: 1, t: 65, note: "Pricing slide" }] });
  // as the recording page sends them when a marker is added and removed at once
  const still = saveStill(dir, 1, JPEG);
  await writeNotes(dir, { markers: [] });
  assert.equal(await still, null);
  assert.deepEqual(fs.readdirSync(dir), []);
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
