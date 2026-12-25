import type { ActionItem, RecordingMeta } from "../../shared/types";
// The extension lets node run this module for its test without a bundler.
import { isPerson } from "./speakerLabel.ts";

/** One action item in the list across meetings. */
export interface ListedAction {
  /** the recording it comes from */
  id: string;
  /** its place in that meeting's summary */
  index: number;
  text: string;
  /** its meeting's title */
  title: string;
  done: boolean;
}

export interface OwnerGroup {
  /** the person as summaries name them; null holds the items no person was
   *  named for */
  owner: string | null;
  items: ListedAction[];
}

type Meeting = Pick<RecordingMeta, "id" | "title">;
type Saved = Readonly<Record<string, readonly ActionItem[]>>;

export const actionKey = (id: string, index: number): string =>
  `${id}:${index}`;

/** How many action items are still open across `recs`. */
export function openCount(recs: readonly Meeting[], actions: Saved): number {
  let n = 0;
  for (const r of recs)
    for (const a of actions[r.id] ?? []) if (!a.doneAt) n++;
  return n;
}

/**
 * The open action items of `recs`, grouped by person.
 *
 * A numbered stand-in or a track is not a person: "Speaker 2" is a different
 * voice in every meeting, so those items join the ones nobody was named for.
 * The person running the app comes first, then the others by name; a group
 * keeps the order `recs` lists its meetings in. `keep` holds the keys of
 * ticked items that still show, so a tick made in the list can be undone there.
 */
export function openActions(
  recs: readonly Meeting[],
  actions: Saved,
  opts: { me?: string; query?: string; keep?: ReadonlySet<string> } = {},
): OwnerGroup[] {
  const q = (opts.query ?? "").trim().toLowerCase();
  const me = (opts.me ?? "").trim().toLowerCase();
  const groups = new Map<string, OwnerGroup>();
  for (const r of recs) {
    (actions[r.id] ?? []).forEach((a, index) => {
      const done = Boolean(a.doneAt);
      if (done && !opts.keep?.has(actionKey(r.id, index))) return;
      const name = a.owner?.trim();
      const owner = name && isPerson(name) ? name : null;
      if (
        q &&
        ![a.text, owner ?? "", r.title].some((s) => s.toLowerCase().includes(q))
      )
        return;
      const key = owner?.toLowerCase() ?? "";
      const group = groups.get(key) ?? { owner, items: [] };
      group.items.push({ id: r.id, index, text: a.text, title: r.title, done });
      groups.set(key, group);
    });
  }
  const rank = (g: OwnerGroup) =>
    g.owner === null ? 2 : g.owner.toLowerCase() === me ? 0 : 1;
  return [...groups.values()].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.owner ?? "").localeCompare(b.owner ?? "", undefined, {
        sensitivity: "base",
      }),
  );
}
