import type { MeetingSummary, RecordingMeta, TranscriptSegment } from "../../shared/types.ts";
import { startOf } from "./layout.ts";

export interface PublishedSpeaker {
  cluster: string;
  name: string;
  matched: boolean;
  /** seconds this speaker talked */
  talkSec: number;
}

/** speakers.json as published. Built field by field from names and talk time,
 *  so a field added to the local file later (voiceprints are one) can never
 *  travel with it. */
export function publicSpeakers(local: unknown, segs: readonly TranscriptSegment[]): PublishedSpeaker[] {
  if (!Array.isArray(local)) return [];
  const out: PublishedSpeaker[] = [];
  for (const s of local) {
    if (!s || typeof s !== "object" || typeof s.cluster !== "string" || typeof s.name !== "string") continue;
    const talk = segs.reduce((sum, g) => (g.cluster === s.cluster ? sum + Math.max(0, g.end - g.start) : sum), 0);
    out.push({ cluster: s.cluster, name: s.name, matched: s.matched === true, talkSec: Math.round(talk * 10) / 10 });
  }
  return out;
}

/** transcript.json as published: the same four fields the local file has */
export const publicSegments = (segs: readonly TranscriptSegment[]): TranscriptSegment[] =>
  segs.map((g) => ({
    start: g.start,
    end: g.end,
    text: g.text,
    speaker: g.speaker,
    ...(g.cluster !== undefined ? { cluster: g.cluster } : {}),
  }));

export interface PublishedMeta {
  id: string;
  title: string;
  createdAt: string;
  startedAt: string;
  durationSec: number;
  tracks: [];
  hasTranscript: true;
  speakers: string[];
  attendees: number;
  source: string;
  captureId: string;
  diarization?: string;
  polishedAt?: string;
  key: string;
  writer: string;
  recordedBy: string;
  rev: number;
  publishedAt: string;
}

/** meta.json as published. Not carried over: the phone's device name,
 *  calendar invitees, the audio and screen flags and every sharing field. */
export function publicMeta(
  meta: RecordingMeta,
  speakers: readonly string[],
  o: { folder: string; key: string; writer: string; recordedBy: string; rev: number; captureId: string; publishedAt: string },
): PublishedMeta {
  const start = startOf(meta).toISOString();
  return {
    id: o.folder,
    title: meta.title,
    createdAt: start,
    startedAt: start,
    durationSec: meta.durationSec,
    tracks: [],
    hasTranscript: true,
    speakers: [...speakers],
    attendees: speakers.length,
    source: meta.source ?? "mac",
    captureId: o.captureId,
    ...(meta.diarization ? { diarization: meta.diarization } : {}),
    ...(meta.polishedAt ? { polishedAt: meta.polishedAt } : {}),
    key: o.key,
    writer: o.writer,
    recordedBy: o.recordedBy,
    rev: o.rev,
    publishedAt: o.publishedAt,
  };
}

const q = (s: string) => JSON.stringify(s);

/** The digest: front matter an agent can filter on, then the parts of the
 *  summary in a fixed order. About 500 tokens for an hour of talk. */
export function buildDigest(o: {
  title: string;
  key: string;
  start: Date;
  durationSec: number;
  people: readonly string[];
  recordedBy: string;
  writer: string;
  source: string;
  /** relative path from the digest to the meeting folder */
  folder: string;
  rev: number;
  summary: MeetingSummary | null;
  language?: string;
}): string {
  const iso = o.start.toISOString();
  const lines = [
    "---",
    "format: 1",
    `meeting: ${q(o.key)}`,
    `title: ${q(o.title)}`,
    `date: ${iso.slice(0, 10)}`,
    `start: ${iso.replace(/\.\d{3}Z$/, "Z")}`,
    `duration_min: ${Math.max(1, Math.round(o.durationSec / 60))}`,
    ...(o.language ? [`language: ${o.language}`] : []),
    `people: [${o.people.map(q).join(", ")}]`,
    `recorded_by: ${q(o.recordedBy)}`,
    `writer: ${o.writer}`,
    `source: ${o.source}`,
    `folder: ${o.folder}`,
    `rev: ${o.rev}`,
    "---",
    `# ${o.title}, ${iso.slice(0, 10)}`,
    "",
    "## Summary",
    o.summary?.executiveSummary.trim() || "_No summary yet._",
    "",
  ];
  const list = (head: string, items: string[]) => {
    lines.push(`## ${head}`);
    lines.push(...(items.length ? items.map((i) => `- ${i}`) : ["_None._"]), "");
  };
  list("Decisions", o.summary?.keyDecisions ?? []);
  list(
    "Action items",
    (o.summary?.actionItems ?? []).map((a) => `${a.doneAt ? "[x] " : ""}${a.owner ? `${a.owner}: ` : ""}${a.text}`),
  );
  list("Open questions", o.summary?.openQuestions ?? []);
  return lines.join("\n");
}
