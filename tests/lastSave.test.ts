// node tests/lastSave.test.ts
// Intent, from the review of notes and markers while recording: a last notes
// save that fails or does not answer by the time Stop stops waiting is told to
// the finished meeting's page, apart from the saved audio; a still that is
// late is not such a failure; and what was still on its way when the wait
// ended is told again once it has landed, so the page can show it.
import assert from "node:assert/strict";
import { lastSave } from "../src/renderer/src/lastSave.ts";

// a save or a still the disk never answers
const never = new Promise<never>(() => {});
// one the disk answers after Stop has stopped waiting
const later = <T>(value: T) => {
  let land = (): void => {};
  const job = new Promise<T>((resolve) => {
    land = () => resolve(value);
  });
  return { job, land };
};
// Stop's wait, shortened from the app's two seconds
const WAIT_MS = 20;

// stored, with nothing else on its way
assert.deepEqual(await lastSave(Promise.resolve(true), [], WAIT_MS), {
  stored: true,
  late: null,
});
// main answered that it no longer takes notes for this recording
assert.deepEqual(await lastSave(Promise.resolve(false), [], WAIT_MS), {
  stored: false,
  late: null,
});
// the save was rejected, as when the folder cannot be written
assert.deepEqual(
  await lastSave(Promise.reject(new Error("ENOSPC: no space left on device, write")), [], WAIT_MS),
  { stored: false, late: null },
);

// no answer within the wait: not stored, and something is still on its way
const stuck = await lastSave(never, [], WAIT_MS);
assert.equal(stuck.stored, false);
assert.ok(stuck.late);

// the save lands after the wait: not stored then, stored after all
const slowSave = later(true);
const afterWait = await lastSave(slowSave.job, [], WAIT_MS);
assert.equal(afterWait.stored, false);
slowSave.land();
assert.equal(await afterWait.late, true);

// the notes are stored and one still lands after the wait: the notes count as
// stored at once, and the still's landing is told when it happens
const slowStill = later("marker-01.jpg");
const withStill = await lastSave(Promise.resolve(true), [slowStill.job], WAIT_MS);
assert.equal(withStill.stored, true);
let landed = false;
void withStill.late?.then(() => {
  landed = true;
});
await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
assert.equal(landed, false);
slowStill.land();
assert.equal(await withStill.late, true);

console.log("lastSave ok");
