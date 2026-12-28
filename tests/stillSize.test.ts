// node tests/stillSize.test.ts
// Intent, from the request for notes and markers while recording: a marker's
// still is saved as a JPEG at most 1280 pixels wide.
import assert from "node:assert/strict";
import { STILL_MAX_WIDTH } from "../src/shared/types.ts";
import { stillSize } from "../src/renderer/src/stillSize.ts";

assert.equal(STILL_MAX_WIDTH, 1280);

// a 16-inch MacBook Pro's screen as the recorder captures it
assert.deepEqual(stillSize(3456, 2234), { width: 1280, height: 827 });
// a window captured at 1800 x 1200
assert.deepEqual(stillSize(1800, 1200), { width: 1280, height: 853 });
// narrower than the limit: saved as it is, never enlarged
assert.deepEqual(stillSize(1000, 800), { width: 1000, height: 800 });
assert.deepEqual(stillSize(1280, 720), { width: 1280, height: 720 });

// a screen stream that has not produced a frame yet reports no size
assert.deepEqual(stillSize(0, 0), { width: 0, height: 0 });

console.log("stillSize ok");
