// Intent: meeting-identity (spec.md section 10, task goal). Captures of one
// meeting are linked with no server, by the same rules on every Mac: the
// calendar key, else shared speech; the primary capture is the same everywhere;
// names pass between captures without voiceprints. The pure rules are tested
// here against realistic transcripts; link.integration.test.mjs runs two Macs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { calendarKey, groupCaptures, isCandidate, matchText, nameOffers, phrasesOf, pickPrimary } from "./link.ts";
import { meetingKey } from "./layout.ts";
import { MEETING, OTHER, reheard, segments } from "./linkFixture.mjs";

const START = Date.parse("2026-12-24T08:00:00Z");
const cap = (id, over = {}) => ({
  id,
  key: `cap:${id}`,
  writer: `m-${id.padEnd(6, "0").slice(0, 6)}`,
  source: "mac",
  startMs: START,
  durationSec: 480,
  hasSummary: false,
  namedSpeakers: 0,
  segments: [],
  ...over,
});
const compareText = (a, b) => matchText(phrasesOf(a.segments, a.startMs), phrasesOf(b.segments, b.startMs));

test("the calendar key hashes the normalised UID with the occurrence start in UTC", () => {
  const k = calendarKey("040000008200E00074C5B7101A82E008", "2026-12-24T10:00:00+02:00");
  assert.match(k, /^cal:[0-9a-f]{64}$/);
  // another attendee's client writes the same UID in other case, with spaces, and the start in UTC
  assert.equal(calendarKey("  040000008200e00074c5b7101a82e008 ", "2026-12-24T08:00:00Z"), k);
  // the next occurrence of a recurring event has the same UID and a new start
  assert.notEqual(calendarKey("040000008200E00074C5B7101A82E008", "2026-12-31T08:00:00Z"), k);
  assert.equal(calendarKey("", "2026-12-24T08:00:00Z"), null);
  assert.equal(calendarKey("abc", "not a date"), null);
});

test("a capture without a calendar event is its own meeting", () => {
  assert.equal(meetingKey({ id: "2026-12-24T08-00-00", captureId: "pixel-7:0001" }), "cap:pixel-7:0001");
  assert.equal(meetingKey({ id: "2026-12-24T08-00-00" }), "cap:2026-12-24T08-00-00");
  assert.equal(meetingKey({ id: "x", meetingKey: "cal:abc" }), "cal:abc");
});

test("the same speech heard by another recorder matches in five-minute windows and gives the clock offset", () => {
  const a = cap("a", { segments: segments(MEETING) });
  const b = cap("b", { writer: "m-bbbbbb", startMs: START + 25_000, segments: reheard(segments(MEETING), 2.4) });
  const m = compareText(a, b);
  assert.ok(m.score >= 0.5, `same meeting scored ${m.score}`);
  // b's clock reads 25 s later in start time and 2.4 s later in its own seconds
  assert.ok(Math.abs(m.offsetMs - 27_400) <= 600, `offset ${m.offsetMs}`);
  assert.equal(m.windows, 2);

  const other = cap("c", { writer: "m-cccccc", segments: segments(OTHER) });
  assert.ok(compareText(a, other).score < 0.1);
});

test("one calendar key is one meeting with a capture count, whatever the text says", async () => {
  const key = calendarKey("uid-1", "2026-12-24T08:00:00Z");
  const g = await groupCaptures(
    [
      cap("a", { key, writer: "m-aaaaaa", segments: segments(MEETING) }),
      cap("b", { key, writer: "m-bbbbbb", segments: segments(OTHER) }),
      cap("c", { writer: "m-cccccc", startMs: START + 3600_000 }),
    ],
    { compare: compareText },
  );
  assert.deepEqual(g.meetings.map((m) => m.ids).sort(), [["a", "b"], ["c"]]);
  assert.deepEqual(g.offers, []);
});

test("captures with different keys link at 30% and are offered from 10%, and an answer settles an offer", async () => {
  const mac = cap("a", { writer: "m-aaaaaa", segments: segments(MEETING) });
  const heard = reheard(segments(MEETING), 1.5);
  const alike = cap("b", { writer: "m-bbbbbb", segments: heard });
  const unrelated = cap("u", { writer: "m-uuuuuu", segments: segments(OTHER) });
  const g = await groupCaptures([mac, alike, unrelated], { compare: compareText });
  assert.deepEqual(g.meetings.map((m) => m.ids).sort(), [["a", "b"], ["u"]]);
  assert.equal(g.links[0].by, "text");
  assert.ok(g.links[0].score >= 0.3);
  assert.ok(Math.abs(g.links[0].offsetMs - 1500) <= 600, "the offset is stored on the link");

  // one sentence in five heard, the rest is talk in the room that is not in a: between 10% and 30%
  const partly = cap("p", {
    writer: "m-pppppp",
    segments: heard.map((s, i) => (i % 5 === 0 ? s : { ...s, text: OTHER[i % OTHER.length].text })),
  });
  const score = compareText(mac, partly).score;
  assert.ok(score >= 0.1 && score < 0.3, `partial scored ${score}`);
  const offered = await groupCaptures([mac, partly], { compare: compareText });
  assert.equal(offered.meetings.length, 2);
  assert.equal(offered.offers.length, 1);
  const no = await groupCaptures([mac, partly], { compare: compareText, answers: { "a|p": "no" } });
  assert.deepEqual(no.offers, []);
  assert.equal(no.meetings.length, 2);
  const yes = await groupCaptures([mac, partly], { compare: compareText, answers: { "a|p": "yes" } });
  assert.deepEqual(yes.meetings[0].ids, ["a", "p"]);
  assert.equal(yes.links[0].by, "chosen");
});

test("text is matched only for captures from different writers that overlap five minutes", () => {
  const a = cap("a", { writer: "m-aaaaaa" });
  assert.equal(isCandidate(a, cap("b", { writer: "m-bbbbbb" })), true);
  assert.equal(isCandidate(a, cap("b", { writer: "m-bbbbbb", startMs: START + 4 * 60_000 })), false, "four minutes of overlap is too little");
  assert.equal(isCandidate(a, cap("b", { writer: "m-bbbbbb", startMs: START + 3 * 60_000 })), true);
  assert.equal(isCandidate(a, cap("b", { writer: "m-aaaaaa" })), false, "one Mac's own recordings never overlap");
  // a Mac's own phone capture of the same meeting is the usual pair, with no calendar to join them
  assert.equal(isCandidate(a, cap("b", { writer: "m-aaaaaa", source: "phone" })), true);
  assert.equal(isCandidate(a, cap("b", { writer: "m-bbbbbb", key: a.key })), false);
});

test("the primary is picked by summary, then named speakers, then length, then lowest writer id", () => {
  const base = { hasSummary: true, namedSpeakers: 2, durationSec: 2000 };
  const w = (id, writer, over) => ({ id, writer, ...base, ...over });
  assert.equal(pickPrimary([w("x", "m-000001", { hasSummary: false, namedSpeakers: 5 }), w("y", "m-000002")]).id, "y");
  assert.equal(pickPrimary([w("x", "m-000001"), w("y", "m-000002", { namedSpeakers: 3 })]).id, "y");
  assert.equal(pickPrimary([w("x", "m-000001"), w("y", "m-000002", { durationSec: 2100 })]).id, "y");
  assert.equal(pickPrimary([w("y", "m-000002"), w("x", "m-000001")]).id, "x");
  assert.equal(pickPrimary([w("x", "m-000001"), w("y", "m-000002")]).id, pickPrimary([w("y", "m-000002"), w("x", "m-000001")]).id);
});

test("an unnamed speaker is offered the name of another capture's recorder when 70% of their talk falls in the recorder's turns", () => {
  // Dana's Mac named her; Omer's phone-side capture heard her as Speaker 1
  const danas = cap("a", { writer: "m-aaaaaa", recorder: "Dana Levi", segments: segments(MEETING) });
  const omers = cap("b", {
    writer: "m-bbbbbb",
    recorder: "Omer Katz",
    startMs: START + 20_000,
    segments: reheard(segments(MEETING), 0).map((s) => ({ ...s, speaker: s.speaker === "Dana Levi" ? "Speaker 1" : s.speaker })),
  });
  // b's clock is 20 s later at its start, so a's time t is b's t - 20 s
  const offers = nameOffers([danas, omers], [{ a: "a", b: "b", by: "text", offsetMs: 20_000 }]);
  assert.equal(offers.length, 1);
  assert.deepEqual({ id: offers[0].id, cluster: offers[0].cluster, name: offers[0].name, speaker: offers[0].speaker }, { id: "b", cluster: "S0", name: "Dana Levi", speaker: "Speaker 1" });
  assert.ok(offers[0].share >= 0.7);

  // a phone records nobody's own voice: it offers no name
  assert.deepEqual(nameOffers([{ ...danas, recorder: undefined }, omers], [{ a: "a", b: "b", by: "text", offsetMs: 20_000 }]), []);
  // a speaker who talks at other times is not the recorder
  const guest = { ...omers, segments: omers.segments.map((s) => (s.cluster === "S0" ? { ...s, cluster: "S9" } : s)) };
  assert.equal(nameOffers([danas, guest], [{ a: "a", b: "b", by: "text", offsetMs: 0 }]).length, 0, "wrong clock offset puts the turns apart");
});
