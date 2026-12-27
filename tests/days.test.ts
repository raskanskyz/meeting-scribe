// node tests/days.test.ts
// Intent (the chosen design's date line, "Today · 10:00 – 10:45 · 45 min"): a
// meeting's date line runs from when the recording began to when it was saved.
// Fails when the saved time is taken as the start, which makes a 45-minute
// meeting that began at 10:00 read "10:45 – 11:30".
import assert from "node:assert/strict";
import { startedAt } from "../src/renderer/src/days.ts";

// meta.json of a 44-second recording made by the app: the folder carries the
// UTC second it started, createdAt the moment it was saved
const saved = {
  id: "2026-12-24T22-35-25",
  createdAt: "2026-12-24T22:36:12.822Z",
  durationSec: 44,
};
assert.equal(startedAt(saved).toISOString(), "2026-12-24T22:35:25.000Z");

// a folder the user renamed in Finder no longer says when it started: the start
// is the saved time less the recorded 44 seconds
assert.equal(
  startedAt({ ...saved, id: "Widget launch check" }).toISOString(),
  "2026-12-24T22:35:28.822Z",
);

console.log("days ok");
