import fsp from "node:fs/promises";
import path from "node:path";
import type { MeetingSummary, RecordingMeta, TranscriptSegment } from "../../shared/types.ts";
import { buildTranscriptMd } from "../transcript.ts";
import type { Store } from "../store/types.ts";
import { StoreError } from "../store/types.ts";
import { buildDigest, publicMeta, publicSegments, publicSpeakers } from "./digest.ts";
import { AUDIO_FILES, LIBRARY, folderOf, keysFor, markerKey, meetingKey, startOf, stemFor, type ChangeMarker } from "./layout.ts";
import { LIBRARY_README } from "./readme.ts";

export interface PublishInput {
  store: Store;
  /** the folder the meeting's files are read from: its recording folder, or its mirror folder when the local copy is gone */
  dir: string;
  meta: RecordingMeta;
  writer: string;
  /** the name other people see for this Mac */
  recordedBy: string;
  appVersion: string;
  shareAudio: boolean;
  now?: Date;
}

export interface Published {
  stem: string;
  folder: string;
  rev: number;
  at: string;
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fsp.readFile(file, "utf8"));
  } catch {
    return null;
  }
}

const listKeys = async (store: Store, prefix: string): Promise<string[]> => {
  const keys: string[] = [];
  for await (const e of store.list(prefix)) keys.push(e.key);
  return keys;
};

/**
 * Writes the digest, the meeting folder and a change marker, every object
 * under this Mac's own writer id. The marker goes last, so a reader that
 * finds it finds the objects it names; the publish counts as confirmed only
 * after the digest and the marker read back from the store.
 */
export async function publishMeeting(inp: PublishInput): Promise<Published> {
  const { store, dir, meta, writer } = inp;
  const segs = await readJson<TranscriptSegment[]>(path.join(dir, "transcript.json"));
  if (!segs?.length) throw new Error("This meeting has no transcript yet, so there is nothing to share.");
  const summary = await readJson<MeetingSummary>(path.join(dir, "summary.json"));
  const localSpeakers = await readJson<unknown>(path.join(dir, "speakers.json"));
  const speakers = publicSpeakers(localSpeakers, segs);

  const now = inp.now ?? new Date();
  const stem = meta.sharedStem ?? stemFor(meta);
  const { folder, meetingPrefix, digestKey } = keysFor(stem, writer);
  const rev = (meta.publishedRev ?? 0) + 1;
  const key = meetingKey(meta);
  const captureId = meta.captureId ?? meta.id;
  const names = [...new Set(segs.map((s) => s.speaker))];
  const people = names.length ? names : speakers.map((s) => s.name);

  // the member record and the README come first: a reader that sees a
  // meeting can always find out who wrote it
  await store.put(
    `${LIBRARY}members/${writer}.json`,
    JSON.stringify({ id: writer, name: inp.recordedBy, appVersion: inp.appVersion, updatedAt: now.toISOString() }),
    { contentType: "application/json" },
  );
  if (!(await store.head(`${LIBRARY}README.md`))) await store.put(`${LIBRARY}README.md`, LIBRARY_README, { contentType: "text/markdown" });

  const put = (name: string, body: string | Uint8Array, contentType: string) =>
    store.put(`${meetingPrefix}${name}`, body, { contentType });
  const outMeta = publicMeta(meta, names, { folder, key, writer, recordedBy: inp.recordedBy, rev, captureId, publishedAt: now.toISOString() });
  const transcriptMd = buildTranscriptMd({ title: meta.title, createdAt: outMeta.startedAt, durationSec: meta.durationSec }, segs);
  const written = new Set<string>();
  const send = async (name: string, body: string | Uint8Array, type: string) => {
    await put(name, body, type);
    written.add(`${meetingPrefix}${name}`);
  };
  await send("transcript.json", JSON.stringify(publicSegments(segs)), "application/json");
  await send("transcript.md", transcriptMd, "text/markdown");
  await send("speakers.json", JSON.stringify(speakers), "application/json");
  if (summary) await send("summary.json", JSON.stringify(summary), "application/json");
  // written only on the primary capture's Mac, where the linker made it from the linked captures' text
  const merged = await fsp.readFile(path.join(dir, "merged.json"), "utf8").catch(() => null);
  if (merged) await send("merged.json", merged, "application/json");
  if (inp.shareAudio)
    for (const f of AUDIO_FILES) {
      let bytes: Uint8Array;
      try {
        bytes = await fsp.readFile(path.join(dir, f));
      } catch {
        continue;
      }
      await send(f, bytes, "audio/webm");
    }
  await send("meta.json", JSON.stringify(outMeta), "application/json");

  // objects of an earlier revision this one no longer has: a summary that was
  // deleted, audio after the switch went off
  for (const k of await listKeys(store, meetingPrefix)) if (!written.has(k)) await store.delete(k);

  await store.put(
    digestKey,
    buildDigest({
      title: meta.title,
      key,
      start: startOf(meta),
      durationSec: meta.durationSec,
      people,
      recordedBy: inp.recordedBy,
      writer,
      source: meta.source ?? "mac",
      folder: `../../../meetings/${stem.slice(0, 4)}/${stem.slice(5, 7)}/${folder}/`,
      rev,
      summary,
    }),
    { contentType: "text/markdown" },
  );

  const marker: ChangeMarker = { op: "publish", stem, writer, rev, at: now.toISOString() };
  const mk = markerKey(now, writer, captureId);
  await store.put(mk, JSON.stringify(marker), { contentType: "application/json" });
  if (!(await store.head(digestKey)) || !(await store.head(mk)))
    throw new StoreError("failed", "The library did not keep what was published. Nothing was changed on this Mac.");
  return { stem, folder, rev, at: marker.at };
}

/**
 * Removes this Mac's objects for a meeting and writes a retract marker. The
 * deletions come first, as docs/store.md says; the call returns only when the
 * digest and the folder are gone.
 */
export async function retractMeeting(o: {
  store: Store;
  stem: string;
  writer: string;
  captureId: string;
  rev: number;
  now?: Date;
}): Promise<void> {
  const { store } = o;
  const { meetingPrefix, digestKey } = keysFor(o.stem, o.writer);
  for (const k of await listKeys(store, meetingPrefix)) await store.delete(k);
  await store.delete(digestKey);
  const now = o.now ?? new Date();
  const marker: ChangeMarker = { op: "retract", stem: o.stem, writer: o.writer, rev: o.rev + 1, at: now.toISOString() };
  await store.put(markerKey(now, o.writer, o.captureId), JSON.stringify(marker), { contentType: "application/json" });
  if ((await store.head(digestKey)) || (await listKeys(store, meetingPrefix)).length)
    throw new StoreError("failed", "The library still has this meeting. Try Unshare again.");
}

export { folderOf };
