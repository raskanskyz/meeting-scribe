// Source: task "Pair a phone and receive its recordings over Wi-Fi" (spec.md
// section 6): the Phone group says plainly when macOS blocks incoming
// connections, read with socketfilterfw --getappblocked.
import assert from "node:assert/strict";
import { test } from "node:test";
import { firewallStateFor, parseAppBlocked } from "./phoneFirewall.ts";

// the format socketfilterfw prints ("Incoming connection to %s is %s.")
test("socketfilterfw's answers read as blocked or permitted", () => {
  assert.equal(
    parseAppBlocked("Incoming connection to /Applications/Meeting Scribe.app is permitted.\n"),
    "permitted",
  );
  assert.equal(
    parseAppBlocked("Incoming connection to /Applications/Meeting Scribe.app is blocked.\n"),
    "blocked",
  );
  assert.equal(parseAppBlocked("Firewall is disabled.\n"), "unknown");
});

test("a failing socketfilterfw reads as unknown, not blocked", async () => {
  const state = await firewallStateFor("/x", () => Promise.reject(new Error("timed out")));
  assert.equal(state, "unknown");
});

test("the app is asked about by its own binary", async () => {
  let asked;
  await firewallStateFor("/Applications/Meeting Scribe.app/Contents/MacOS/Meeting Scribe", async (file, args) => {
    asked = [file, ...args];
    return "Incoming connection to x is blocked.";
  });
  assert.deepEqual(asked, [
    "/usr/libexec/ApplicationFirewall/socketfilterfw",
    "--getappblocked",
    "/Applications/Meeting Scribe.app/Contents/MacOS/Meeting Scribe",
  ]);
});
