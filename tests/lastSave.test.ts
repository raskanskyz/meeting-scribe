// node tests/lastSave.test.ts
// Intent, from the review of notes and markers while recording: a last notes
// save that fails or does not answer by the time Stop stops waiting is told to
// the finished meeting's page, apart from the saved audio; a still that is
// late is not such a failure.
import assert from "node:assert/strict";
import { lastSave } from "../src/renderer/src/lastSave.ts";

// a save or a still the disk never answers
const never = new Promise<never>(() => {});
// Stop's wait, shortened from the app's two seconds
const WAIT_MS = 20;

// stored, with nothing else on its way
assert.equal(await lastSave(Promise.resolve(true), [], WAIT_MS), true);
// main answered that it no longer takes notes for this recording
assert.equal(await lastSave(Promise.resolve(false), [], WAIT_MS), false);
// the save was rejected, as when the folder cannot be written
assert.equal(
  await lastSave(Promise.reject(new Error("ENOSPC: no space left on device, write")), [], WAIT_MS),
  false,
);
// no answer within the wait
assert.equal(await lastSave(never, [], WAIT_MS), false);
// the notes are stored and one still never lands: the notes still count as stored
assert.equal(await lastSave(Promise.resolve(true), [never], WAIT_MS), true);

console.log("lastSave ok");
