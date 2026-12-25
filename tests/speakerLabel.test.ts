// node tests/speakerLabel.test.ts
// Intent: a recording shows its two tracks, Mic and Call audio, until voices
// are named, and never the old Me or Them (the redesign's brief). Stored names
// are read, not rewritten.
import assert from "node:assert/strict";
import { rosterLabels, speakerLabel } from "../src/renderer/src/speakerLabel.ts";

// Saved by a real recording transcribed with "Name speakers by voice" off:
// each track is one numbered stand-in.
assert.equal(speakerLabel("Speaker 1", "mic"), "Mic");
assert.equal(speakerLabel("Speaker 2", "system"), "Call audio");

// Saved by a real recording whose naming failed, with the owner's name set:
// the name on the mic track is a person's and stays; the call is a track.
assert.equal(speakerLabel("Sam Sample", "mic"), "Sam Sample");
assert.equal(speakerLabel("Speaker 1", "system"), "Call audio");

// Saved by a real recording whose voices were told apart: a voice nobody has
// named yet keeps its number, on either track.
assert.equal(speakerLabel("Sam Sample", "mic:speaker_0"), "Sam Sample");
assert.equal(speakerLabel("Speaker 1", "speaker_0"), "Speaker 1");
assert.equal(speakerLabel("Speaker 2", "mic:speaker_1"), "Speaker 2");

// versions before voices were named stored the tracks as Me and Them
assert.equal(speakerLabel("Me", "mic"), "Mic");
assert.equal(speakerLabel("Them", "system"), "Call audio");
assert.equal(speakerLabel("Me", "mic:speaker_0"), "Mic");
// a summary's action item owner comes without its track
assert.equal(speakerLabel("Them"), "Call audio");
assert.equal(speakerLabel("Speaker 2"), "Speaker 2");

// The list row reads a meeting's saved roster, which has no tracks.
// Voices told apart: every name shows, the unnamed voice included.
assert.deepEqual(rosterLabels(["Sam Sample", "Speaker 1"], true), [
  "Sam Sample",
  "Speaker 1",
]);
assert.deepEqual(rosterLabels(["דנה", "יואב", "Sam Sample"], true), [
  "דנה",
  "יואב",
  "Sam Sample",
]);
// Naming off or failed (the two real rosters above): a number there is a
// track, and the roster does not say which, so the row names people only.
assert.deepEqual(rosterLabels(["Speaker 1", "Speaker 2"], false), []);
assert.deepEqual(rosterLabels(["Sam Sample", "Speaker 1"], false), ["Sam Sample"]);
// Voices told apart, but the mic's speech was not (no owner name set): the
// list reads the stand-in's track from the transcript, and the row says Mic
// as the meeting page does (a display finding from the redesign's proof run).
assert.deepEqual(
  rosterLabels(["Sam Sample", "Speaker 1", "Speaker 2"], true, { "Speaker 2": "mic" }),
  ["Sam Sample", "Speaker 1", "Mic"],
);
assert.deepEqual(rosterLabels(["Speaker 1", "Speaker 2"], true, { "Speaker 1": "system" }), [
  "Call audio",
  "Speaker 2",
]);
// the old labels do say which track
assert.deepEqual(rosterLabels(["Me", "Them"], false), ["Mic", "Call audio"]);
assert.deepEqual(rosterLabels(["Me", "Alex Example", "Speaker 1"], true), [
  "Mic",
  "Alex Example",
  "Speaker 1",
]);

console.log("speakerLabel ok");
