// node tests/ask.test.ts
// Intent: "The answer links to the transcript moment it cites" (the Ask
// add-on's goal). A link keeps pointing at that moment after the transcript
// is written again.
import assert from "node:assert/strict";
import { askSends, citedRow } from "../src/renderer/src/ask.ts";

// rows as transcript.json stores them
const segs = [
  { start: 0.8, end: 7.26, text: "Okay, let's get started.", speaker: "Dana Levi", cluster: "mic:0" },
  { start: 7.61, end: 10.15, text: "Jordan, where are we on the installer?", speaker: "Dana Levi", cluster: "mic:0" },
  { start: 10.5, end: 14.87, text: "The signing step failed twice last night.", speaker: "Jordan Lee", cluster: "system:0" },
];

// the usual case: the row is where the answer found it
assert.equal(citedRow(segs, { seg: 2, start: 10.5 }), 2);

// transcribed again with one more row at the start: the same moment is now row 3
const again = [{ start: 0.2, end: 0.7, text: "Hi.", speaker: "Dana Levi", cluster: "mic:0" }, ...segs];
assert.equal(citedRow(again, { seg: 2, start: 10.5 }), 3);

// nothing is spoken at that moment any more: the link has no row to show
assert.equal(citedRow(segs.slice(0, 2), { seg: 2, start: 10.5 }), -1);

// Intent, from the request for notes and markers while recording ("Ask
// receives the same notes, markers and stills") and its review: the hint under
// the question field names everything a question sends, also before the page
// has read the meeting's notes.
assert.equal(
  askSends(null),
  "this meeting's transcript and any of its notes, markers and marker stills",
);
assert.equal(askSends({ notes: "", markers: [] }), "this meeting's transcript");
assert.equal(
  askSends({ notes: "Ask Jordan who holds the signing certificate.", markers: [] }),
  "this meeting's transcript, notes and markers",
);
assert.equal(
  askSends({
    notes: "",
    markers: [{ id: 1, t: 12.4, note: "Signing failure", still: "marker-01.jpg" }],
  }),
  "this meeting's transcript, notes, markers and marker stills",
);

console.log("ask ok");
