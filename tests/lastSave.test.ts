// node tests/lastSave.test.ts
// Intent, from the review of notes and markers while recording: a last notes
// save that fails or does not answer by the time Stop stops waiting is told to
// the finished meeting's page, apart from the saved audio; a still that is
// late is not such a failure; and each write still on its way when the wait
// ended is told again when it has landed, on its own, so one stuck write does
// not keep the page from showing the others.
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
// whether a late write has been told as landed, looked at after `ms`
const toldWithin = async (write: Promise<boolean>, ms: number): Promise<boolean> => {
  let told = false;
  void write.then(() => {
    told = true;
  });
  await new Promise((resolve) => setTimeout(resolve, ms));
  return told;
};

// stored, with nothing else on its way
assert.deepEqual(await lastSave(Promise.resolve(true), [], WAIT_MS), {
  stored: true,
  late: [],
});
// main answered that it no longer takes notes for this recording
assert.deepEqual(await lastSave(Promise.resolve(false), [], WAIT_MS), {
  stored: false,
  late: [],
});
// the save was rejected, as when the folder cannot be written
assert.deepEqual(
  await lastSave(Promise.reject(new Error("ENOSPC: no space left on device, write")), [], WAIT_MS),
  { stored: false, late: [] },
);

// no answer within the wait: not stored, and the save is still on its way
const stuck = await lastSave(never, [], WAIT_MS);
assert.equal(stuck.stored, false);
assert.equal(stuck.late.length, 1);

// the save lands after the wait: not stored then, stored after all
const slowSave = later(true);
const afterWait = await lastSave(slowSave.job, [], WAIT_MS);
assert.equal(afterWait.stored, false);
assert.equal(afterWait.late.length, 1);
slowSave.land();
assert.equal(await afterWait.late[0], true);

// the notes are stored and one still lands after the wait: the notes count as
// stored at once, and only the still is told as late, when it lands
const slowStill = later("marker-01.jpg");
const withStill = await lastSave(Promise.resolve(true), [slowStill.job], WAIT_MS);
assert.equal(withStill.stored, true);
assert.equal(withStill.late.length, 1);
assert.equal(await toldWithin(withStill.late[0], WAIT_MS), false);
slowStill.land();
assert.equal(await withStill.late[0], true);

// a late save and two late stills, one of which the disk never takes: the save
// and the other still are each told when they land, the stuck one never is
const lateSave = later(true);
const lateStill = later("marker-01.jpg");
const mixed = await lastSave(lateSave.job, [never, lateStill.job], WAIT_MS);
assert.equal(mixed.stored, false);
assert.equal(mixed.late.length, 3);
const [saveTold, stuckTold, stillTold] = mixed.late;
lateStill.land();
// the notes are not stored yet when this still lands
assert.equal(await stillTold, false);
lateSave.land();
assert.equal(await saveTold, true);
assert.equal(await toldWithin(stuckTold, WAIT_MS), false);

console.log("lastSave ok");
