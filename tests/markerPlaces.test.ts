// node tests/markerPlaces.test.ts
// Intent, from the request for notes and markers while recording: the meeting
// page shows each marker beside the transcript at that time.
import assert from "node:assert/strict";
import { markerPlaces } from "../src/renderer/src/markerPlaces.ts";

// four lines of a transcript, by the second each starts
const starts = [0.4, 4.2, 9.8, 15];
const at = (...ts: number[]) => ts.map((t) => ({ t }));
const places = (...ts: number[]) =>
  markerPlaces(starts, at(...ts)).map((slot) => slot.map((m) => m.t));

// pressed while the second line (4.2 to 9.8) was being spoken: shown after it
assert.deepEqual(places(6), [[], [], [6], [], []]);
// pressed before anyone spoke: shown above the first line
assert.deepEqual(places(0), [[0], [], [], [], []]);
// pressed after the last line started: shown under the transcript
assert.deepEqual(places(31.5), [[], [], [], [], [31.5]]);
// two in the same gap keep the order they were pressed in, whatever order
// they arrive in
assert.deepEqual(places(8.1, 5.5, 12), [[], [], [5.5, 8.1], [12], []]);
// a meeting with markers and an empty transcript
assert.deepEqual(markerPlaces([], at(3, 1)), [[{ t: 1 }, { t: 3 }]]);

console.log("markerPlaces ok");
