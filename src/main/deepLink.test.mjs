import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDeepLink } from "./deepLink.ts";

test("record links carry a cleaned title and invitee list", () => {
  assert.deepEqual(
    parseDeepLink(
      "meeting-scribe://record?title=Daily%20standup&invitees=Dana,%20Eran,,",
    ),
    { action: "record", title: "Daily standup", invitees: ["Dana", "Eran"] },
  );
  assert.deepEqual(parseDeepLink("meeting-scribe://record"), {
    action: "record",
    title: "",
    invitees: [],
  });
  assert.equal(parseDeepLink("meeting-scribe:record?title=x").title, "x");
  assert.equal(parseDeepLink("meeting-scribe://start/").action, "record");
});

test("stop links and junk", () => {
  assert.deepEqual(parseDeepLink("meeting-scribe://stop"), { action: "stop" });
  assert.equal(parseDeepLink("meeting-scribe://delete-everything"), null);
  assert.equal(parseDeepLink("https://record?title=x"), null);
  assert.equal(parseDeepLink("not a url"), null);
});

test("untrusted text is stripped and bounded", () => {
  const link = parseDeepLink(
    `meeting-scribe://record?title=${encodeURIComponent("a\n\tb\u0000c" + "x".repeat(500))}`,
  );
  assert.ok(link.title.startsWith("a b c"));
  assert.equal(link.title.length, 200);
});
