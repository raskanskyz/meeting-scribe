// Source: task "Pair a phone and receive its recordings over Wi-Fi" (spec.md
// section 6): files named MeetingScribe_*.ogg arriving in Downloads import
// automatically, behind a switch.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { startPickup } from "./phonePickup.ts";

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), "pickup-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function watch(dir, since) {
  const got = [];
  const handled = new Set();
  const pickup = startPickup({
    dir,
    since: () => since,
    onFile: async (f) => void got.push(path.basename(f)),
    handled: (k) => handled.has(k),
    markHandled: async (k) => void handled.add(k),
    settleMs: 50,
    pollMs: 20,
  });
  return { got, pickup, handled };
}

async function until(fn) {
  for (let i = 0; i < 200 && !fn(); i++) await sleep(10);
}

test("a MeetingScribe ogg that arrives is imported once it stops growing; other files are not", async () => {
  const dir = scratch();
  const { got, pickup } = watch(dir, new Date(Date.now() - 1000));
  try {
    fs.writeFileSync(path.join(dir, "holiday.ogg"), "x");
    fs.writeFileSync(path.join(dir, "MeetingScribe_2026-12-24T10-00-00.m4a"), "x");
    // a transfer still being written: the first bytes are there, the rest is coming
    const f = path.join(dir, "MeetingScribe_2026-12-24T10-00-00.ogg");
    fs.writeFileSync(f, "first part");
    await sleep(30);
    assert.deepEqual(got, []);
    fs.appendFileSync(f, " and the rest");
    await until(() => got.length > 0);
    await sleep(120);
    assert.deepEqual(got, ["MeetingScribe_2026-12-24T10-00-00.ogg"]);
    assert.equal(fs.readFileSync(f, "utf8"), "first part and the rest", "the person's file is left as it was");
  } finally {
    pickup.stop();
  }
});

test("files that were already in Downloads before the switch came on are ignored", async () => {
  const dir = scratch();
  const old = path.join(dir, "MeetingScribe_2026-01-02T10-00-00.ogg");
  fs.writeFileSync(old, "old recording");
  const long = new Date(Date.now() - 3600_000);
  fs.utimesSync(old, long, long);
  const { got, pickup } = watch(dir, new Date());
  try {
    await sleep(250);
    assert.deepEqual(got, []);
  } finally {
    pickup.stop();
  }
});

test("a file handled in an earlier run is not imported again, so a deleted recording stays deleted", async () => {
  const dir = scratch();
  const f = path.join(dir, "MeetingScribe_2026-12-24T10-00-00.ogg");
  fs.writeFileSync(f, "a recording");
  const since = new Date(Date.now() - 1000);
  const first = watch(dir, since);
  await until(() => first.got.length > 0);
  first.pickup.stop();
  assert.equal(first.got.length, 1);

  const got = [];
  const second = startPickup({
    dir,
    since: () => since,
    onFile: async (x) => void got.push(x),
    handled: (k) => first.handled.has(k),
    markHandled: async () => {},
    settleMs: 50,
    pollMs: 20,
  });
  try {
    await sleep(250);
    assert.deepEqual(got, []);
  } finally {
    second.stop();
  }
});

test("with the switch off (no start time) nothing is read", async () => {
  const dir = scratch();
  fs.writeFileSync(path.join(dir, "MeetingScribe_2026-12-24T10-00-00.ogg"), "a recording");
  const { got, pickup } = watch(dir, null);
  try {
    await sleep(250);
    assert.deepEqual(got, []);
  } finally {
    pickup.stop();
  }
});
