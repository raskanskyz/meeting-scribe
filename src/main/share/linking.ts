import fsp from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { MeetingLink, RecordingMeta, TranscriptSegment } from "../../shared/types.ts";
import { meetingKey, startOf } from "./layout.ts";
import { mergeCaptures, mergedFile, type MergedFile } from "./merge.ts";
import {
  groupCaptures,
  isCandidate,
  isNamed,
  matchText,
  nameOffers,
  pairKey,
  phrasesOf,
  type LinkCapture,
  type TextMatch,
} from "./link.ts";

export interface Linker {
  /** adds `link` to every row whose meeting has several captures or an open offer */
  annotate(rows: RecordingMeta[]): Promise<RecordingMeta[]>;
  /** a person's answer to Same meeting? for two rows */
  answer(a: string, b: string, yes: boolean): Promise<void>;
}

export interface LinkerEnv {
  /** where answers and text matches are kept: derived data, safe to delete */
  file: string;
  /** this install's library writer id, "" before it has one */
  selfWriter(): string;
  /** the name of this Mac's owner, who recorded the Mac's own captures */
  ownerName(): string;
  /** the folder holding a row's text files */
  dirFor(id: string): string | null;
  /** a merged transcript was written or removed beside this Mac's own capture, which the library should publish again */
  merged?(id: string): void;
}

interface Saved {
  answers: Record<string, "yes" | "no">;
  /** text matches by pair; `sig` says which versions of the two captures it was made from */
  matches: Record<string, TextMatch & { sig: string }>;
  /** the version of each merge's inputs, by primary capture; a merge is made again when one changes */
  merges: Record<string, string>;
}

const readJson = async <T>(file: string): Promise<T | null> => {
  try {
    return JSON.parse(await fsp.readFile(file, "utf8")) as T;
  } catch {
    return null;
  }
};

const sigOf = (r: RecordingMeta) => `${r.id}:${r.durationSec}:${r.polishedAt ?? ""}:${r.publishedRev ?? 0}:${r.hasTranscript}`;

export function createLinker(env: LinkerEnv): Linker {
  let saved: Saved | null = null;
  let turn: Promise<unknown> = Promise.resolve();
  let dirtyMerges = false;
  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = turn.then(fn, fn);
    turn = run.catch(() => {});
    return run;
  };

  async function load(): Promise<Saved> {
    saved ??= { answers: {}, matches: {}, merges: {}, ...(await readJson<Partial<Saved>>(env.file)) };
    return saved;
  }
  async function persist(s: Saved): Promise<void> {
    await fsp.mkdir(path.dirname(env.file), { recursive: true });
    const tmp = `${env.file}.${randomBytes(4).toString("hex")}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(s));
    await fsp.rename(tmp, env.file);
  }

  const base = (r: RecordingMeta): LinkCapture => ({
    id: r.id,
    key: meetingKey(r),
    writer: r.sharedFrom?.writer ?? (env.selfWriter() || "local"),
    source: r.source ?? "mac",
    startMs: startOf(r).getTime(),
    durationSec: r.durationSec,
    hasSummary: false,
    namedSpeakers: 0,
    recorder: r.sharedFrom ? r.sharedFrom.name : (r.source ?? "mac") === "mac" ? env.ownerName() || undefined : undefined,
    segments: [],
  });

  /** reads what only linked or candidate captures need: summary, names and text */
  async function fill(c: LinkCapture, r: RecordingMeta): Promise<LinkCapture> {
    const dir = env.dirFor(r.id);
    if (!dir) return c;
    const segments = (await readJson<TranscriptSegment[]>(path.join(dir, "transcript.json"))) ?? [];
    const speakers = (await readJson<{ name?: unknown }[]>(path.join(dir, "speakers.json"))) ?? [];
    const hasSummary = !!(await fsp.stat(path.join(dir, "summary.json")).catch(() => null));
    return {
      ...c,
      segments,
      hasSummary,
      namedSpeakers: speakers.filter((s) => typeof s.name === "string" && isNamed(s.name)).length,
    };
  }

  /** The primary's Mac makes the merged transcript of its meeting and keeps it
   *  beside its own capture as merged.json; the local transcript is not touched.
   *  Any Mac reports how many captures a primary's merged transcript used. */
  async function mergeMeeting(s: Saved, caps: LinkCapture[], row: RecordingMeta, byId: Map<string, RecordingMeta>): Promise<number> {
    const dir = env.dirFor(row.id);
    if (!dir) return 0;
    const file = path.join(dir, "merged.json");
    if (row.sharedFrom) return (await readJson<MergedFile>(file))?.captures.length ?? 0;
    const sig = (
      await Promise.all(
        caps.map(async (c) => {
          const st = await fsp.stat(path.join(env.dirFor(c.id) ?? "", "transcript.json")).catch(() => null);
          return `${sigOf(byId.get(c.id)!)}:${st?.size ?? 0}:${Math.round(st?.mtimeMs ?? 0)}`;
        }),
      )
    ).join("|");
    const before = await readJson<MergedFile>(file);
    if (caps.length >= 2 && s.merges[row.id] === sig) return before?.captures.length ?? 0;
    const r = caps.length >= 2 ? mergeCaptures({ captures: caps }) : null;
    if (r?.ok) {
      const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify(mergedFile(r)));
      await fsp.rename(tmp, file);
    } else if (before) {
      await fsp.rm(file, { force: true });
    }
    if (caps.length >= 2) s.merges[row.id] = sig;
    else if (s.merges[row.id]) delete s.merges[row.id];
    else if (!before) return 0;
    dirtyMerges = true;
    if (r?.ok || before) env.merged?.(row.id);
    return r?.ok ? r.used.length : 0;
  }

  return {
    annotate: (rows) =>
      inTurn(async () => {
        const s = await load();
        dirtyMerges = false;
        const metaCaps = rows.map(base);
        // only rows that share a key or could be matched by text need their files read
        const involved = new Set<string>();
        const keyCount = new Map<string, number>();
        for (const c of metaCaps) keyCount.set(c.key, (keyCount.get(c.key) ?? 0) + 1);
        for (const c of metaCaps) if ((keyCount.get(c.key) ?? 0) > 1) involved.add(c.id);
        for (let i = 0; i < metaCaps.length; i++)
          for (let j = i + 1; j < metaCaps.length; j++)
            if (isCandidate(metaCaps[i], metaCaps[j])) {
              involved.add(metaCaps[i].id);
              involved.add(metaCaps[j].id);
            }
        if (!involved.size) return rows;

        const byId = new Map(rows.map((r) => [r.id, r]));
        const caps = await Promise.all(metaCaps.map((c) => (involved.has(c.id) ? fill(c, byId.get(c.id)!) : c)));
        let dirty = false;
        const g = await groupCaptures(
          caps.filter((c) => involved.has(c.id)),
          {
            answers: s.answers,
            compare(a, b) {
              // groupCaptures passes the pair with a's id first in order, so a is the canonical first
              const k = pairKey(a.id, b.id);
              const sig = `${sigOf(byId.get(a.id)!)}|${sigOf(byId.get(b.id)!)}`;
              let m = s.matches[k];
              if (!m || m.sig !== sig) {
                m = { ...matchText(phrasesOf(a.segments, a.startMs), phrasesOf(b.segments, b.startMs)), sig };
                s.matches[k] = m;
                dirty = true;
              }
              return m;
            },
          },
        );
        if (dirty) await persist(s).catch(() => {});

        const capById = new Map(caps.map((c) => [c.id, c]));
        const out = new Map<string, MeetingLink>();
        const names = nameOffers(
          [...capById.values()],
          g.links,
        );
        const mergedCounts = new Map<string, number>();
        for (const m of g.meetings) {
          const primaryRow = byId.get(m.primary);
          if (!primaryRow) continue;
          const count = await mergeMeeting(s, m.ids.map((id) => capById.get(id)!).filter(Boolean), primaryRow, byId);
          if (count) mergedCounts.set(m.primary, count);
        }
        if (dirtyMerges) await persist(s).catch(() => {});
        for (const m of g.meetings) {
          const offers = g.offers.filter((o) => m.ids.includes(o.a) || m.ids.includes(o.b));
          const mine = names.filter((n) => m.ids.includes(n.id));
          if (m.ids.length < 2 && !offers.length) continue;
          for (const id of m.ids) {
            out.set(id, {
              primary: m.primary,
              ids: m.ids,
              isPrimary: id === m.primary,
              offers: offers
                .filter((o) => o.a === id || o.b === id)
                .map((o) => {
                  const other = o.a === id ? o.b : o.a;
                  return { id: other, title: byId.get(other)?.title ?? "", score: o.score };
                }),
              ...(mergedCounts.has(m.primary) ? { merged: mergedCounts.get(m.primary) } : {}),
              names: mine.map((n) => ({ id: n.id, cluster: n.cluster, speaker: n.speaker, name: n.name, share: n.share })),
            });
          }
        }
        // a row that is only the subject of an offer from another meeting
        for (const o of g.offers) {
          for (const [id, other] of [[o.a, o.b], [o.b, o.a]] as const) {
            if (out.has(id)) continue;
            out.set(id, { primary: id, ids: [id], isPrimary: true, offers: [{ id: other, title: byId.get(other)?.title ?? "", score: o.score }], names: [] });
          }
        }
        return rows.map((r) => (out.has(r.id) ? { ...r, link: out.get(r.id) } : r));
      }),

    answer: (a, b, yes) =>
      inTurn(async () => {
        const s = await load();
        s.answers[pairKey(a, b)] = yes ? "yes" : "no";
        await persist(s);
      }),
  };
}

/** The segments a meeting page shows: the merged transcript when the primary's
 *  Mac made one and the local transcript has not been edited since, else the
 *  local transcript. A mirror folder is fetched with merged.json last, so it is
 *  never older than the transcript beside it. */
export async function viewSegments(dir: string): Promise<{ segments: TranscriptSegment[] | null; merged: boolean }> {
  const [m, t] = await Promise.all([fsp.stat(path.join(dir, "merged.json")).catch(() => null), fsp.stat(path.join(dir, "transcript.json")).catch(() => null)]);
  if (m && (!t || m.mtimeMs >= t.mtimeMs)) {
    const merged = await readJson<MergedFile>(path.join(dir, "merged.json"));
    if (merged?.segments?.length) return { segments: merged.segments, merged: true };
  }
  return { segments: await readJson<TranscriptSegment[]>(path.join(dir, "transcript.json")), merged: false };
}
