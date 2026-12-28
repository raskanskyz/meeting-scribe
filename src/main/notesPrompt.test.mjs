// Intent, from the request for notes and markers while recording: notes are
// passed to the summary as guidance; the summary receives every marker as
// labelled context (time, note, still and the text read from the still), ahead
// of automatic frames within its limit of 10; marker stills are sent with a
// summary even when the automatic Screen context setting is off; in Offline
// mode nothing is sent.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NOTES_MAX_CHARS } from "../shared/types.ts";
import {
  SUMMARY_IMAGES,
  meetingContext,
  pickImages,
  screenSharing,
} from "./notesPrompt.ts";

const NOTES = {
  notes: "Ask Omar which tier the pilot customers are on.",
  markers: [
    { id: 1, t: 65, note: "Pricing slide", still: "marker-01.jpg" },
    { id: 2, t: 187.3, note: "Omar's objection" },
  ],
};
const STILL = {
  id: 1,
  t: 65,
  file: "/ctx/marker-01.jpg",
  text: "Pricing\nPro tier 49 per seat",
};
const FRAME = { t: 120, file: "/ctx/frame-02.jpg", text: "Roadmap Q3" };
// what one kind of call is told to do with each part of the context
const USE = {
  notes: "Treat them as guidance on what matters to them.",
  markers: "Cover what was being said around each.",
  screen: "Use it as supporting context.",
};

test("marker stills go with a summary whatever Screen context says, and Offline mode sends nothing", () => {
  assert.deepEqual(screenSharing({ offlineMode: false, screenContext: false }), {
    automatic: false,
    markerStills: true,
  });
  assert.deepEqual(screenSharing({ offlineMode: false, screenContext: true }), {
    automatic: true,
    markerStills: true,
  });
  assert.deepEqual(screenSharing({ offlineMode: true, screenContext: true }), {
    automatic: false,
    markerStills: false,
  });
});

test("marker stills come ahead of automatic frames within the limit of 10", () => {
  assert.equal(SUMMARY_IMAGES, 10);
  const stills = ["m1", "m2", "m3"];
  const frames = ["f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10"];
  assert.deepEqual(pickImages(stills, frames), {
    markerStills: ["m1", "m2", "m3"],
    frames: ["f1", "f2", "f3", "f4", "f5", "f6", "f7"],
  });
  const twelve = [...frames.map((f) => `m${f}`), "m11", "m12"];
  assert.deepEqual(pickImages(twelve, frames), {
    markerStills: twelve.slice(0, 10),
    frames: [],
  });
});

test("with pictures, each marker is labelled with its time, note, still and the text read from it", () => {
  const { withImages } = meetingContext(
    NOTES,
    { dir: "/ctx", markerStills: [STILL], frames: [FRAME] },
    USE,
  );
  assert.ok(withImages);
  assert.match(withImages.text, /Ask Omar which tier the pilot customers are on\./);
  assert.match(
    withImages.text,
    /Marker 1 - at \[00:01:05\] - note: Pricing slide - still of the screen at that moment: image file: \/ctx\/marker-01\.jpg\nText recognized on the still \(OCR\):\n<<<\nPricing\nPro tier 49 per seat\n>>>/,
  );
  // no still was saved for the second marker: its line ends at the note
  assert.match(withImages.text, /Marker 2 - at \[00:03:07\] - note: Omar's objection\n/);
  assert.match(withImages.text, /at \[00:02:00\] - image file: \/ctx\/frame-02\.jpg/);
  assert.equal(withImages.dir, "/ctx");
  assert.deepEqual(withImages.files, ["/ctx/marker-01.jpg", "/ctx/frame-02.jpg"]);
});

test("without pictures, the notes and each marker's time and note still reach the summary", () => {
  const { text, withImages } = meetingContext(NOTES, null, USE);
  assert.equal(withImages, null);
  assert.match(text, /Ask Omar which tier the pilot customers are on\./);
  assert.match(text, /typed the notes below while it ran\. Treat them as guidance on what matters to them\. /);
  assert.match(text, /the note they typed for each\. Cover what was being said around each\.\n/);
  assert.match(text, /Marker 1 - at \[00:01:05\] - note: Pricing slide\n/);
  assert.match(text, /Marker 2 - at \[00:03:07\] - note: Omar's objection\n/);
  assert.doesNotMatch(text, /image file/);
});

test("notes as long as a recording may hold reach the summary whole", () => {
  // agenda lines as someone types them, up to the most the recording page takes
  const line = "- Pricing: Omar wants the pilot tier kept at 49 per seat.\n";
  const last = "Last: confirm the renewal date with Omar.";
  const notes =
    line.repeat(Math.floor((NOTES_MAX_CHARS - last.length) / line.length)) + last;
  const { text } = meetingContext({ notes, markers: [] }, null, USE);
  assert.ok(text.includes(`\n<<<\n${notes}\n>>>`));
});

test("a marker beyond the ten attached stills keeps its time and note in the prompt", () => {
  const markers = Array.from({ length: 12 }, (_, i) => ({
    id: i + 1,
    t: 30 * (i + 1),
    note: `Slide ${i + 1}`,
  }));
  const markerStills = markers.slice(0, 10).map((m) => ({
    id: m.id,
    t: m.t,
    file: `/ctx/marker-${String(m.id).padStart(2, "0")}.jpg`,
    text: "",
  }));
  const { withImages } = meetingContext(
    { notes: "", markers },
    { dir: "/ctx", markerStills, frames: [] },
    USE,
  );
  assert.ok(withImages);
  assert.equal(withImages.files.length, 10);
  assert.match(
    withImages.text,
    /Marker 10 - at \[00:05:00\] - note: Slide 10 - still of the screen at that moment: image file: \/ctx\/marker-10\.jpg/,
  );
  assert.match(withImages.text, /Marker 12 - at \[00:06:00\] - note: Slide 12\n/);
});
