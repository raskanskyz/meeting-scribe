// Intent: the "search inside transcripts" brief - typing in the search field
// also matches spoken words in saved transcripts, in Hebrew and English; each
// result shows the matching line with its speaker and time; the plan's option
// reads "finds any spoken phrase and jumps to it".
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  findLines,
  lineMarks,
  phrasePattern,
  searchText,
} from "../shared/search.ts";

// a product meeting as the transcriber saves it: one line per stretch of
// speech, a long sentence split where the speaker paused
const sync = [
  { start: 0.4, end: 6.1, speaker: "Alex Example", cluster: "mic", text: "Thanks for joining. Two things today: pricing, and the launch date." },
  { start: 6.8, end: 13.9, speaker: "Dana Levi", cluster: "system", text: "On pricing, I think we keep the Free tier at three projects." },
  { start: 14.2, end: 19.5, speaker: "Dana Levi", cluster: "system", text: "Anything above that moves to the paid plan, and the free" },
  { start: 19.5, end: 24.0, speaker: "Dana Levi", cluster: "system", text: "tier keeps the status page banner." },
  { start: 24.6, end: 29.3, speaker: "Sam Ortiz", cluster: "system", text: "Version 3.5 ships on Monday, so that is 325 dollars of credits per team." },
  { start: 29.9, end: 33.0, speaker: "Alex Example", cluster: "mic", text: "Good. Is that free" },
  { start: 33.2, end: 36.8, speaker: "Sam Ortiz", cluster: "system", text: "tier limit written down anywhere?" },
];

// a Hebrew platform meeting, with the English terms people say in one
const platform = [
  { start: 1.0, end: 7.2, speaker: "נועה כהן", cluster: "system", text: "בוקר טוב, נתחיל מהסטטוס של ההגירה לבסיס הנתונים החדש." },
  { start: 7.9, end: 14.6, speaker: "יואב מזרחי", cluster: "system", text: "סיימנו את השלב הראשון, אבל המחירונים עוד לא עברו." },
  { start: 15.0, end: 21.3, speaker: "נועה כהן", cluster: "system", text: "אז המחירון הישן נשאר עד שהמנכ״ל מאשר?" },
  { start: 21.8, end: 26.4, speaker: "יואב מזרחי", cluster: "system", text: "כן, וה-API החדש עולה ביום שלישי." },
];

const find = (segs, query, max = 10) =>
  findLines(searchText(segs), phrasePattern(query), max);

test("a phrase is found in the line it was said in, with its speaker and time", () => {
  assert.deepEqual(find(sync, "status page").hits, [
    {
      line: 3,
      start: 19.5,
      speaker: "Dana Levi",
      cluster: "system",
      parts: ["tier keeps the ", "status page", " banner."],
    },
  ]);
});

test("a phrase is found however its letters were cased", () => {
  assert.deepEqual(
    find(sync, "free TIER").hits.map((h) => h.parts[1]),
    ["Free tier", "free tier"],
  );
});

test("a phrase said across two lines of one turn belongs to the line it starts in", () => {
  const { hits } = find(sync, "the free tier keeps");
  assert.deepEqual(
    hits.map((h) => [h.line, h.start, h.parts]),
    [
      [
        2,
        14.2,
        [
          "…to the paid plan, and ",
          "the free tier keeps",
          " the status page banner.",
        ],
      ],
    ],
  );
});

test("a phrase is not put together from what two people said", () => {
  // Alex ends on "free" and Sam starts on "tier"
  assert.deepEqual(
    find(sync, "free tier").hits.map((h) => h.line),
    [1, 2],
  );
});

test("typed punctuation is searched as typed", () => {
  assert.deepEqual(
    find(sync, "3.5").hits.map((h) => h.parts),
    [["Version ", "3.5", " ships on Monday, so that is 325 dollars of credits per team."]],
  );
});

test("a Hebrew word is found inside the word it is attached to", () => {
  assert.deepEqual(find(platform, "הגירה").hits, [
    {
      line: 0,
      start: 1.0,
      speaker: "נועה כהן",
      cluster: "system",
      parts: ["בוקר טוב, נתחיל מהסטטוס של ה", "הגירה", " לבסיס הנתונים החדש."],
    },
  ]);
});

test("a Hebrew word is found whichever form its last letter takes", () => {
  assert.deepEqual(
    find(platform, "מחירון").hits.map((h) => [h.line, h.parts[1]]),
    [
      [1, "מחירונ"],
      [2, "מחירון"],
    ],
  );
});

test("a Hebrew abbreviation is found whichever quote mark was typed", () => {
  assert.deepEqual(
    find(platform, 'מנכ"ל').hits.map((h) => [h.line, h.parts[1]]),
    [[2, "מנכ״ל"]],
  );
});

test("a Hebrew phrase pasted with points or direction marks is found", () => {
  for (const pasted of ["הֲגִירָה", "\u200fהגירה\u200e"])
    assert.deepEqual(
      find(platform, pasted).hits.map((h) => h.line),
      [0],
    );
});

test("an English term said in a Hebrew meeting is found", () => {
  assert.deepEqual(
    find(platform, "api").hits.map((h) => [h.line, h.speaker, h.parts]),
    [[3, "יואב מזרחי", ["כן, וה-", "API", " החדש עולה ביום שלישי."]]],
  );
});

test("one letter is not searched in spoken words", () => {
  assert.equal(phrasePattern(" a "), null);
  assert.deepEqual(
    find(sync, "on").hits.map((h) => h.line),
    [1, 4],
  );
});

test("a meeting counts every line and lists the first ones asked for", () => {
  const { total, hits } = find(sync, "tier", 2);
  assert.equal(total, 3);
  assert.deepEqual(
    hits.map((h) => h.line),
    [1, 3],
  );
});

test("a long line is cut around the phrase", () => {
  const long = [
    {
      start: 61.0,
      end: 84.0,
      speaker: "Dana Levi",
      text: "So what we agreed with the design team last week is that the onboarding checklist moves to the first screen, the sample project is created for everyone, and the invite step waits until the second session so nobody is asked for emails before they have seen anything work.",
    },
  ];
  assert.deepEqual(find(long, "sample project").hits[0].parts, [
    "…to the first screen, the ",
    "sample project",
    " is created for everyone, and the invite step waits until the second session so nobody is asked for emails…",
  ]);
});

test("the phrase is marked in the open transcript, in both lines when it crosses", () => {
  const marks = lineMarks(searchText(sync), phrasePattern("free tier"));
  assert.deepEqual(
    [...marks],
    [
      [1, [[32, 41]]],
      [2, [[52, 56]]],
      [3, [[0, 4]]],
    ],
  );
  assert.equal(sync[1].text.slice(32, 41), "Free tier");
  assert.equal(sync[2].text.slice(52, 56), "free");
  assert.equal(sync[3].text.slice(0, 4), "tier");
});
