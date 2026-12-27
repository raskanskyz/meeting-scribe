// Intent: each action item in a summary has a checkbox whose state is saved
// with its meeting, and regenerating a summary keeps the ticks of items whose
// words did not change (the action items add-on's brief).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { carryTicks, saveSummary, setActionDone } from "./actionItems.ts";

const TICKED_MON = "2026-11-23T09:12:40.000Z";
const TICKED_TUE = "2026-11-24T16:03:05.000Z";

/** a summary as the app saves it after a product sync */
const summary = () => ({
  executiveSummary:
    "The team agreed to launch the widget next Tuesday. Both blocking bugs are fixed.",
  actionItems: [
    { owner: "Alex Example", text: "Send final pricing page copy by Thursday" },
    { owner: "Sam Sample", text: "Share a draft support rotation for launch week" },
    { owner: null, text: "Book two usability sessions for next sprint" },
  ],
  keyDecisions: ["Launch the widget next Tuesday"],
  openQuestions: ["Who covers support over the launch weekend?"],
  model: "sonnet",
  provider: "Claude Code",
  generatedAt: "2026-11-20T10:50:12.000Z",
});

const folders = [];
after(() => {
  for (const dir of folders) fs.rmSync(dir, { recursive: true, force: true });
});

/** a meeting's folder, holding `saved` as its summary when given */
function meeting(saved) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actions-"));
  folders.push(dir);
  if (saved)
    fs.writeFileSync(path.join(dir, "summary.json"), JSON.stringify(saved, null, 2));
  return dir;
}

const onDisk = (dir) =>
  JSON.parse(fs.readFileSync(path.join(dir, "summary.json"), "utf8"));

test("a regenerated summary keeps a tick where the words are the same and drops it where they changed", () => {
  const before = [
    { owner: "Alex Example", text: "Send final pricing page copy by Thursday", doneAt: TICKED_MON },
    { owner: "Sam Sample", text: "Share a draft support rotation for launch week", doneAt: TICKED_TUE },
    { owner: "Jordan Placeholder", text: "Announce the free tier limits in the changelog" },
  ];
  const after = [
    // the model's second run ends the sentence and capitalizes differently
    { owner: "Alex Example", text: "Send final pricing page copy by thursday." },
    { owner: "Sam Sample", text: "Draft the support rotation for launch week" },
    { owner: "Jordan Placeholder", text: "Announce the free tier limits in the changelog" },
    { owner: "Alex Example", text: "Decide on a status page banner for launch day" },
  ];
  assert.deepEqual(carryTicks(before, after), [
    { owner: "Alex Example", text: "Send final pricing page copy by thursday.", doneAt: TICKED_MON },
    { owner: "Sam Sample", text: "Draft the support rotation for launch week" },
    { owner: "Jordan Placeholder", text: "Announce the free tier limits in the changelog" },
    { owner: "Alex Example", text: "Decide on a status page banner for launch day" },
  ]);
});

test("a tick stays with its own item when two people have the same task", () => {
  const before = [
    { owner: "Sam Sample", text: "Review the launch checklist" },
    { owner: "Jordan Placeholder", text: "Review the launch checklist", doneAt: TICKED_MON },
  ];
  const after = [
    { owner: "Sam Sample", text: "Review the launch checklist" },
    { owner: "Jordan Placeholder", text: "Review the launch checklist" },
  ];
  assert.deepEqual(carryTicks(before, after), [
    { owner: "Sam Sample", text: "Review the launch checklist" },
    { owner: "Jordan Placeholder", text: "Review the launch checklist", doneAt: TICKED_MON },
  ]);
});

test("a tick follows its words to a voice named since the first summary", () => {
  const before = [{ owner: "Speaker 2", text: "Write up the incident timeline", doneAt: TICKED_TUE }];
  const after = [{ owner: "Sam Sample", text: "Write up the incident timeline" }];
  assert.deepEqual(carryTicks(before, after), [
    { owner: "Sam Sample", text: "Write up the incident timeline", doneAt: TICKED_TUE },
  ]);
});

test("ticking saves the time in the meeting's summary and opening the item again removes it", async () => {
  const dir = meeting(summary());

  const ticked = await setActionDone(
    dir,
    1,
    "Share a draft support rotation for launch week",
    true,
    TICKED_MON,
  );
  const expected = summary();
  expected.actionItems[1].doneAt = TICKED_MON;
  assert.deepEqual(onDisk(dir), expected);
  assert.deepEqual(ticked, expected);

  await setActionDone(dir, 1, "Share a draft support rotation for launch week", false);
  assert.deepEqual(onDisk(dir), summary());
});

test("a tick for a row whose words were replaced since it was shown marks nothing", async () => {
  const dir = meeting(summary());
  const now = await setActionDone(
    dir,
    0,
    "Send the old pricing deck to the team",
    true,
    TICKED_MON,
  );
  assert.deepEqual(onDisk(dir), summary());
  assert.deepEqual(now, summary());
});

test("two items ticked at the same moment are both saved", async () => {
  const dir = meeting(summary());
  await Promise.all([
    setActionDone(dir, 0, "Send final pricing page copy by Thursday", true, TICKED_MON),
    setActionDone(dir, 2, "Book two usability sessions for next sprint", true, TICKED_TUE),
  ]);
  const expected = summary();
  expected.actionItems[0].doneAt = TICKED_MON;
  expected.actionItems[2].doneAt = TICKED_TUE;
  assert.deepEqual(onDisk(dir), expected);
});

test("saving a regenerated summary keeps the ticks already saved with the meeting", async () => {
  const dir = meeting(summary());
  await setActionDone(dir, 0, "Send final pricing page copy by Thursday", true, TICKED_MON);
  await setActionDone(dir, 2, "Book two usability sessions for next sprint", true, TICKED_TUE);

  const regenerated = {
    executiveSummary: "Launch is set for next Tuesday.",
    actionItems: [
      { owner: "Alex Example", text: "Send final pricing page copy by Thursday" },
      { owner: "Sam Sample", text: "Share a draft support rotation for launch week" },
      { owner: null, text: "Book three usability sessions for next sprint" },
    ],
    keyDecisions: ["Launch the widget next Tuesday"],
    openQuestions: [],
    model: "sonnet",
    provider: "Claude Code",
    generatedAt: "2026-11-25T08:00:00.000Z",
  };
  const saved = await saveSummary(dir, regenerated);

  const expected = structuredClone(regenerated);
  expected.actionItems[0].doneAt = TICKED_MON;
  assert.deepEqual(onDisk(dir), expected);
  assert.deepEqual(saved, expected);
});

test("a meeting's first summary is saved as generated", async () => {
  const dir = meeting();
  await saveSummary(dir, summary());
  assert.deepEqual(onDisk(dir), summary());
});
