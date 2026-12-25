// Intent: a store change and another setting (Offline mode) saved at the same
// moment must both survive, and settings.json must never be seen half written
// (review of store-core: Offline mode and store configuration are persisted
// together). Uses a real file in a temp folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { updateSettingsFile } from "./settingsFile.ts";

const DEFAULTS = { offlineMode: false, stores: [], libraryStore: "", awayStore: "", memberId: "", memberName: "" };
const fresh = () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ms-settings-")), "settings.json");
  const load = () => {
    try {
      return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file, "utf8")) };
    } catch {
      return { ...DEFAULTS };
    }
  };
  return { file, load };
};

test("overlapping patches all land, each merged into what the previous one wrote", async () => {
  const { file, load } = fresh();
  const stores = [{ id: "s-1", name: "Team", kind: "s3", endpoint: "https://s3.eu-west-1.amazonaws.com", region: "eu-west-1", bucket: "team-library", pathStyle: false }];
  await Promise.all([
    updateSettingsFile(file, load, { stores, libraryStore: "s-1" }),
    updateSettingsFile(file, load, { offlineMode: true }),
    updateSettingsFile(file, load, { awayStore: "s-2", memberId: "m-9f3a", memberName: "Dana" }),
  ]);
  assert.deepEqual(load(), {
    offlineMode: true,
    stores,
    libraryStore: "s-1",
    awayStore: "s-2",
    memberId: "m-9f3a",
    memberName: "Dana",
  });
});

test("a reader running while saves happen always finds a whole settings file", async () => {
  const { file, load } = fresh();
  await updateSettingsFile(file, load, { memberName: "x".repeat(200_000) });
  let torn = 0;
  let stop = false;
  const reader = (async () => {
    while (!stop) {
      try {
        JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {
        torn++;
      }
      await new Promise((r) => setImmediate(r));
    }
  })();
  try {
    for (let i = 0; i < 40; i++) await updateSettingsFile(file, load, { memberId: `m-${i}` });
  } finally {
    stop = true;
    await reader;
  }
  assert.equal(torn, 0);
  assert.equal(load().memberId, "m-39");
});
