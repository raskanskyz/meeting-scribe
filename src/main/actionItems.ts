import fsp from "node:fs/promises";
import path from "node:path";
import type { ActionItem, MeetingSummary } from "../shared/types";

/** An item's words: its letters and digits only. Case, spacing and
 *  punctuation vary between two runs of the same model on the same
 *  transcript, and are not a change of words. */
const words = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+/gu)
    ?.join(" ") ?? "";

const person = (item: ActionItem): string =>
  (item.owner ?? "").trim().toLowerCase();

/** `after` with the ticks of `before` on every item whose words did not
 *  change. Each old tick is spent once. */
export function carryTicks(
  before: readonly ActionItem[],
  after: readonly ActionItem[],
): ActionItem[] {
  const spare = before.filter((b) => b.doneAt && words(b.text));
  const out = after.map((a) => ({ ...a }));
  // Same owner first: when two people are given the same task and one has
  // done it, the tick must not land on the other's row.
  for (const sameOwner of [true, false]) {
    for (const item of out) {
      if (item.doneAt) continue;
      const key = words(item.text);
      const i = spare.findIndex(
        (b) =>
          words(b.text) === key && (!sameOwner || person(b) === person(item)),
      );
      if (i >= 0) item.doneAt = spare.splice(i, 1)[0].doneAt;
    }
  }
  return out;
}

const fileOf = (dir: string): string => path.join(dir, "summary.json");

async function read(dir: string): Promise<MeetingSummary | null> {
  try {
    return JSON.parse(await fsp.readFile(fileOf(dir), "utf8"));
  } catch {
    return null;
  }
}

/** Written beside the file and renamed over it, so a reader never sees a
 *  half-written summary: a tick rewrites the whole file, AI text included. */
async function write(dir: string, summary: MeetingSummary): Promise<void> {
  const tmp = fileOf(dir) + ".tmp";
  await fsp.writeFile(tmp, JSON.stringify(summary, null, 2));
  await fsp.rename(tmp, fileOf(dir));
}

const tails = new Map<string, Promise<void>>();

/** One change per folder at a time. A tick and a regenerated summary each
 *  read the file, change it and write it back; interleaved, the later write
 *  would drop the earlier change. */
function inTurn<T>(dir: string, work: () => Promise<T>): Promise<T> {
  const key = path.resolve(dir);
  const result = (tails.get(key) ?? Promise.resolve()).then(work);
  const tail = result.then(
    () => {},
    () => {},
  );
  tails.set(key, tail);
  void tail.then(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  return result;
}

/** The meeting's saved summary, read in turn with the changes above: a read
 *  asked for after a tick never answers with the summary from before it. */
export function readSummary(dir: string): Promise<MeetingSummary | null> {
  return inTurn(dir, () => read(dir));
}

/** Save a newly generated summary over the meeting's old one, keeping the
 *  old one's ticks. Returns what was saved. */
export function saveSummary(
  dir: string,
  fresh: MeetingSummary,
): Promise<MeetingSummary> {
  return inTurn(dir, async () => {
    // Read now, not before the minutes-long generation: an item ticked while
    // the new summary was being written keeps its tick too.
    const old = await read(dir);
    const summary: MeetingSummary = {
      ...fresh,
      actionItems: carryTicks(
        Array.isArray(old?.actionItems) ? old.actionItems : [],
        fresh.actionItems,
      ),
    };
    await write(dir, summary);
    return summary;
  });
}

/** Tick an action item off or open it again. `text` is the item the person
 *  saw at `index`: when the saved summary holds other words there (it was
 *  regenerated since), nothing changes. Returns the summary as saved now. */
export function setActionDone(
  dir: string,
  index: number,
  text: string,
  done: boolean,
  at: string = new Date().toISOString(),
): Promise<MeetingSummary | null> {
  return inTurn(dir, async () => {
    const summary = await read(dir);
    const item = Array.isArray(summary?.actionItems)
      ? summary.actionItems[index]
      : undefined;
    if (!summary || !item || item.text !== text) return summary;
    if (Boolean(item.doneAt) === done) return summary;
    if (done) item.doneAt = at;
    else delete item.doneAt;
    await write(dir, summary);
    return summary;
  });
}
