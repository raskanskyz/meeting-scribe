// Intent: the window follows macOS's light or dark appearance by default and
// holds one when the person picks it in Settings (the redesign's brief).
import assert from "node:assert/strict";
import { test } from "node:test";
import { themeSource } from "../shared/appearance.ts";

test("a settings file written before the appearance setting follows macOS", () => {
  const saved = JSON.parse('{"language":"he","hideFromCapture":true}');
  assert.equal(themeSource(saved.appearance), "system");
});

test("a picked appearance is held", () => {
  assert.equal(themeSource("light"), "light");
  assert.equal(themeSource("dark"), "dark");
  assert.equal(themeSource("system"), "system");
});

test("a value Electron would reject follows macOS instead of stopping the launch", () => {
  assert.equal(themeSource("sepia"), "system");
  assert.equal(themeSource(null), "system");
  assert.equal(themeSource(1), "system");
});
