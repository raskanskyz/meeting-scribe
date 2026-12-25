// node tests/openActions.test.ts
// Intent: one list shows the open action items across all meetings, grouped by
// person, each linking to its meeting (the action items add-on's brief). The
// prototype it names counts the open items on the list's tab and keeps a row
// ticked in the list on show, struck through.
import assert from "node:assert/strict";
import { actionKey, openActions, openCount } from "../src/renderer/src/openActions.ts";

// newest first, as the app lists its recordings
const recs = [
  { id: "2026-11-24T08-00-00", title: "Product sync: Acme widget launch" },
  { id: "2026-11-23T13-30-00", title: "Weekly planning" },
  { id: "2026-11-23T09-00-00", title: "סנכרון שבועי: צוות הפלטפורמה" },
  { id: "2026-11-20T12-00-00", title: "Retro: Q1 sprint" },
  { id: "2026-11-19T10-15-00", title: "1:1 with Jordan" },
];

// each meeting's saved summary; the last was never transcribed and has none
const actions = {
  "2026-11-24T08-00-00": [
    { owner: "Alex Example", text: "Send final pricing page copy by Thursday" },
    { owner: "Sam Sample", text: "Share a draft support rotation for launch week" },
    {
      owner: "Jordan Placeholder",
      text: "Announce the free tier limits in the changelog",
      doneAt: "2026-11-24T15:02:11.000Z",
    },
  ],
  "2026-11-23T13-30-00": [
    { owner: "Sam Sample", text: "Finish the import flow and hand it to QA" },
    { owner: null, text: "Book two usability sessions for next sprint" },
  ],
  "2026-11-23T09-00-00": [
    { owner: "יואב", text: "להעביר את שירות ההתראות לתשתית החדשה עד יום ראשון" },
    { owner: "sam sample", text: "Confirm the cutover window with the on-call team" },
  ],
  "2026-11-20T12-00-00": [
    // a voice nobody named: the same number is another voice in each meeting
    { owner: "Speaker 2", text: "Write up the incident timeline" },
    { owner: "Alex Example", text: "Move the retro to Mondays" },
  ],
};

const row = (rec: number, index: number, done = false) => ({
  id: recs[rec].id,
  index,
  text: actions[recs[rec].id as keyof typeof actions][index].text,
  title: recs[rec].title,
  done,
});

// The person running the app first, then people by name, then the items no
// person was named for. The ticked item is not listed.
assert.deepEqual(openActions(recs, actions, { me: "Sam Sample" }), [
  { owner: "Sam Sample", items: [row(0, 1), row(1, 0), row(2, 1)] },
  { owner: "Alex Example", items: [row(0, 0), row(3, 1)] },
  { owner: "יואב", items: [row(2, 0)] },
  { owner: null, items: [row(1, 1), row(3, 0)] },
]);

// nine items are saved and one is ticked
assert.equal(openCount(recs, actions), 8);

// A row ticked while the list shows stays, marked done, so the tick can be
// undone where it was made.
const kept = openActions(recs, actions, {
  keep: new Set([actionKey(recs[0].id, 2)]),
});
assert.deepEqual(
  kept.find((g) => g.owner === "Jordan Placeholder"),
  { owner: "Jordan Placeholder", items: [row(0, 2, true)] },
);

// The sidebar's search box narrows the list it sits above: by the item's
// words, its person or its meeting.
assert.deepEqual(openActions(recs, actions, { query: "cutover" }), [
  { owner: "sam sample", items: [row(2, 1)] },
]);
assert.deepEqual(openActions(recs, actions, { query: "retro" }), [
  { owner: "Alex Example", items: [row(3, 1)] },
  { owner: null, items: [row(3, 0)] },
]);
assert.deepEqual(openActions(recs, actions, { query: "יואב" }), [
  { owner: "יואב", items: [row(2, 0)] },
]);

// a meeting deleted from the list takes its items with it
assert.equal(openCount(recs.slice(1), actions), 6);
console.log("openActions ok");
