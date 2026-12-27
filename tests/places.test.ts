// node tests/places.test.ts
// Intent: settings live in one grouped sheet (the redesign's brief), so a
// message that sends the reader to a setting names the group it is in now.
// The transcriber and the main process keep their own words; only what the
// window shows is brought up to date.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { currentPlaces } from "../src/renderer/src/places.ts";

const source = (file: string) =>
  readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

// saved in a recording's files when the speaker model cannot be fetched
const saved =
  "Hugging Face token missing or model terms not accepted (Settings → Speaker identification)";
// sent when a model download fails before transcription
const sent =
  "model download failed - see the Models tab (a Hugging Face token may be required)";
// a reworded message would pass through untranslated: these are the words in use
assert.ok(source("python/transcribe.py").includes(saved));
assert.ok(source("src/main/ipc.ts").includes(sent));

assert.equal(
  currentPlaces(saved),
  "Hugging Face token missing or model terms not accepted (Settings → Speakers)",
);
assert.equal(
  currentPlaces(sent),
  "model download failed - see Settings → Transcription models (a Hugging Face token may be required)",
);

// a diagnostic that names no place is shown as saved (read from a real
// recording whose speaker helper was missing)
const plain = "RuntimeError: diarization helper not built - run `npm run build:diarize`";
assert.equal(currentPlaces(plain), plain);
assert.equal(currentPlaces(""), "");

console.log("places ok");
