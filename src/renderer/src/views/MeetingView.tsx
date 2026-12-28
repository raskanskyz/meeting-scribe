import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { Check, Pencil, Sparkles } from "lucide-react";
import { api } from "../api";
import { askSends, citedRow, type AskState } from "../ask";
import { fmtTs } from "../fmt";
import { summaryClipboardSections } from "../summaryClipboard";
import { SPEAKER_COLORS } from "../speakerColors";
import { meetingWhen } from "../days";
import { currentPlaces } from "../places";
import { speakerLabel, TRACK_NAME } from "../speakerLabel";
import { processingSteps, type StepPlan, type StepRun } from "../steps";
import { textDir } from "../textDir";
import Tick from "../components/Tick";
import MeetingPlayer, {
  type PlayerHandle,
  type RibbonSpan,
} from "../components/MeetingPlayer";
import SpeakerTimeline, { type Lane } from "../components/SpeakerTimeline";
import Transcript from "../components/Transcript";
import MarkerRow from "../components/MarkerRow";
import StillViewer from "../components/StillViewer";
import ShareControl from "../components/ShareControl";
import type { FoundLine } from "../components/Sidebar";
import type { AiJobType, AiNotice } from "../aiJobs";
import { lineMarks, phrasePattern, searchText } from "../../../shared/search";
import {
  ASK_MAX_QUESTION_CHARS,
  type AskCite,
  type AskTurn,
  type Marker,
  type MeetingNotes,
  type ProviderStatus,
  type MeetingSummary,
  type RecordingMeta,
  type SpeakerInfo,
  type TranscribeProgress,
  type TranscriptSegment,
} from "../../../shared/types";

interface Props {
  rec: RecordingMeta;
  /** in-flight AI job for this recording (owned by App so it survives navigation) */
  job?: AiJobType;
  /** outcome of the last finished AI job for this recording */
  notice?: AiNotice;
  /** the last notes save of this recording was not confirmed when it ended */
  notesUnsaved?: boolean;
  /** how many of that save and the markers' stills are still on their way
   *  into the folder */
  notesLanding?: number;
  /** transcription progress for this recording (owned by App) */
  progress?: TranscribeProgress;
  /** what is known of the running job's optional steps (owned by App) */
  run?: StepRun;
  /** the optional steps the settings would run now */
  plan: StepPlan;
  /** bumped when an action item of any meeting was ticked or opened again */
  ticks: number;
  onActionDone: (index: number, text: string, done: boolean) => void;
  /** the AI tool chosen in Settings and whether it was found; null until read */
  ai: (ProviderStatus & { name: string }) | null;
  /** Offline mode is on: nothing may be sent to an AI tool */
  offline: boolean;
  /** the question last asked of this meeting (owned by App, like `job`) */
  ask?: AskState;
  onAsk: (question: string) => void;
  onGenerate: () => void;
  onLint: () => void;
  onRename: (title: string) => void;
  /** the sidecar rewrote meta.json (speaker names), so the list refreshes */
  onMetaChanged: (meta: RecordingMeta) => void;
  /** a rename rewrote meta.json's speaker names without returning them */
  onSpeakersRenamed: () => void;
  onTranscribe: () => void;
  /** the line a search result was opened at; `n` changes with each opening */
  find?: FoundLine & { n: number };
  /** the saved meetings changed (published, unshared); `show` is the meeting to open instead of this one */
  onSharingChanged: (show?: string) => void;
  /** every recording in the list, to show the other captures of this meeting */
  all: readonly RecordingMeta[];
  onOpenCapture: (id: string) => void;
}

/** what the running step is busy with, when the transcriber says */
function stepDetail(p: TranscribeProgress): string {
  if (p.phase === "downloading") return "Downloading the transcription model";
  if (p.phase === "loading") return "Loading the transcription model";
  if (p.phase === "transcribing" && (p.track === "mic" || p.track === "system"))
    return `${TRACK_NAME[p.track]} track`;
  return "";
}

export default function MeetingView({
  rec,
  job,
  notice,
  notesUnsaved,
  notesLanding,
  progress,
  run,
  plan,
  ticks,
  onActionDone,
  ai,
  offline,
  ask,
  onAsk,
  onGenerate,
  onLint,
  onRename,
  onMetaChanged,
  onSpeakersRenamed,
  onTranscribe,
  find,
  onSharingChanged,
  all,
  onOpenCapture,
}: Props) {
  const [segs, setSegs] = useState<TranscriptSegment[] | null>(null);
  const [speakers, setSpeakers] = useState<SpeakerInfo[]>([]);
  const [summary, setSummary] = useState<MeetingSummary | null>(null);
  const [notes, setNotes] = useState<MeetingNotes | null>(null);
  const [history, setHistory] = useState<AskTurn[]>([]);
  const [historyError, setHistoryError] = useState(false);
  // false while `notes` was read with a save or a still on its way into the
  // folder: the question hint names what is sent only from a read made after
  const [notesWhole, setNotesWhole] = useState(false);
  const [still, setStill] = useState<Marker | null>(null);
  const [showTx, setShowTx] = useState(true);
  const [editTitle, setEditTitle] = useState<string | null>(null);
  const [curTime, setCurTime] = useState(0);
  const [copied, setCopied] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  const playerRef = useRef<PlayerHandle | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);

  const steps = processingSteps(progress, run, plan);
  // a meeting read from the library: its recorder may edit text; steps that need the recording stay local
  const fromLibrary = !!rec.sharedFrom;
  const canEditText = !rec.sharedFrom || rec.sharedFrom.own;
  const [copying, setCopying] = useState(false);
  const [copyError, setCopyError] = useState("");
  const saveCopy = async () => {
    setCopying(true);
    setCopyError("");
    try {
      const copy = await api.saveLibraryCopy(rec.id);
      onSharingChanged(copy.id);
    } catch (e) {
      setCopyError(e instanceof Error ? e.message : String(e));
    } finally {
      setCopying(false);
    }
  };

  useEffect(() => {
    let live = true;
    api.recordingFolder(rec.id).then((f) => live && setFolder(f));
    return () => {
      live = false;
    };
  }, [rec.id]);

  // refetch when an AI job or a transcription step finishes, so results appear
  // even if another meeting was open while the job ran
  useEffect(() => {
    api.getTranscriptSegments(rec.id).then(setSegs);
    api.getSpeakers(rec.id).then(setSpeakers);
  }, [rec.id, job, progress?.phase]);

  // the notes are also read again each time a save or a still that missed
  // Stop's wait has landed: no job or transcription step marks that moment
  useEffect(() => {
    let live = true;
    api.getNotes(rec.id).then((read) => {
      if (!live) return;
      setNotes(read);
      setNotesWhole(!notesLanding);
    });
    return () => {
      live = false;
    };
  }, [rec.id, job, progress?.phase, notesLanding]);

  // The summary is also read again after a tick, which the list beside this
  // page can make too. Only the newest read is shown: two quick ticks start
  // two reads, and the first can come back last.
  useEffect(() => {
    let live = true;
    api.getSummary(rec.id).then((s) => live && setSummary(s));
    return () => {
      live = false;
    };
  }, [rec.id, job, progress?.phase, ticks]);

  const generating = job === "summary";
  const linting = job === "lint";
  const genError = (notice?.type === "summary" && notice.error) || "";
  const lintMsg =
    notice?.type === "lint"
      ? (notice.error ??
        (notice.changed
          ? `Fixed ${notice.changed} segment${notice.changed === 1 ? "" : "s"}.`
          : "No corrections needed."))
      : "";

  const { lanes, duration } = useMemo(() => {
    const list = segs ?? [];
    const duration = Math.max(rec.durationSec, ...list.map((s) => s.end), 1);
    const byName = new Map<string, Lane>();
    list.forEach((s, i) => {
      const lane = byName.get(s.speaker) ?? {
        name: s.speaker,
        label: speakerLabel(s.speaker, s.cluster),
        total: 0,
        turns: 0,
        segs: [],
      };
      lane.total += Math.max(0, s.end - s.start);
      // a turn starts whenever this speaker takes over from someone else
      if (list[i - 1]?.speaker !== s.speaker) lane.turns++;
      lane.segs.push(s);
      byName.set(s.speaker, lane);
    });
    return {
      lanes: [...byName.values()].sort((a, b) => b.total - a.total),
      duration,
    };
  }, [segs, rec.durationSec]);

  // a summary names its action items' owners as the transcript stored them
  const labelOf = (name: string) =>
    lanes.find((l) => l.name === name)?.label ?? speakerLabel(name);

  const colorOf = (name: string) =>
    SPEAKER_COLORS[
      Math.max(
        0,
        lanes.findIndex((l) => l.name === name),
      ) % SPEAKER_COLORS.length
    ];

  const ribbon = useMemo<RibbonSpan[]>(
    () =>
      (segs ?? []).map((s) => ({
        start: s.start,
        end: s.end,
        color: colorOf(s.speaker),
      })),
    // colorOf reads lanes, which change only with segs
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [segs, lanes],
  );

  const spoken = lanes.reduce((sum, l) => sum + l.total, 0);

  const saveTitle = () => {
    const value = editTitle?.trim();
    setEditTitle(null);
    if (value && value !== rec.title) onRename(value);
  };

  const renameSpeaker = async (clusters: string[], name: string) => {
    for (const cluster of clusters) {
      const updated = await api.renameSpeaker(rec.id, cluster, name);
      if (updated) setSpeakers(updated);
    }
    api.getTranscriptSegments(rec.id).then(setSegs);
    onSpeakersRenamed();
  };
  const [reid, setReid] = useState<string | null>(null);
  const reidentify = async () => {
    setReid("Re-identifying…");
    const res = await api.reidentifySpeakers(rec.id);
    if (res.error) {
      setReid(`Failed: ${res.error}`);
      return;
    }
    if (res.meta) onMetaChanged(res.meta);
    api.getTranscriptSegments(rec.id).then(setSegs);
    api.getSpeakers(rec.id).then(setSpeakers);
    setReid(res.changed ? "Speaker names updated" : "No change");
  };
  const seek = (sec: number) => playerRef.current?.seek(sec);

  // the line an answer's link last showed; only the line last asked for is
  // marked, so a search opening or a new question takes the mark away
  const [cited, setCited] = useState<number | null>(null);

  const query = find?.query;
  const marks = useMemo(() => {
    const phrase = query && phrasePattern(query);
    return phrase && segs ? lineMarks(searchText(segs), phrase) : undefined;
  }, [segs, query]);

  // A search result opens the meeting at its line: the transcript shows the
  // line and the player waits at its start, without playing. Each opening is
  // gone to once, when the transcript has been read, and not again when the
  // transcript is read again.
  const [shownLine, setShownLine] = useState<{
    line: number;
    n: number;
  } | null>(null);
  const wentTo = useRef(0);
  // search openings and pressed links both ask for a line; each ask gets a
  // new number so the same line can be asked for again
  const shows = useRef(0);
  useEffect(() => {
    if (!find || !segs?.length || wentTo.current === find.n) return;
    wentTo.current = find.n;
    // the search read the transcript on its own; if the file changed between
    // the two readings, the line is the one starting where the result did
    let line = find.line;
    if (segs[line]?.start !== find.start) {
      line = segs.findIndex((s) => s.start >= find.start);
      if (line === -1) line = segs.length - 1;
    }
    setShowTx(true);
    playerRef.current?.moveTo(segs[line].start);
    // a meeting whose audio was deleted has no player to say where it is
    setCurTime(segs[line].start);
    setCited(null);
    setShownLine({ line, n: ++shows.current });
  }, [find, segs]);

  useEffect(() => {
    let active = true;
    api.askHistory(rec.id).then((turns) => {
      if (active) { setHistory(turns); setHistoryError(false); }
    }).catch(() => { if (active) setHistoryError(true); });
    return () => { active = false; };
  }, [rec.id, ask?.answer]);

  // a question that got no answer stays in the field, to be sent again
  const [question, setQuestion] = useState(
    ask && !ask.answer ? ask.question : "",
  );
  const asking = !!ask?.pending;
  const answered = ask?.answer;
  useEffect(() => {
    if (answered) setQuestion("");
  }, [answered]);
  const canAsk = !!segs?.length && !offline && !!ai?.available;
  const sendQuestion = () => {
    if (!canAsk || asking || !question.trim()) return;
    setCited(null);
    onAsk(question.trim());
  };
  const openCite = (cite: AskCite) => {
    const seg = citedRow(segs ?? [], cite);
    setShowTx(true);
    setCited(seg === -1 ? null : seg);
    if (seg !== -1) setShownLine({ line: seg, n: ++shows.current });
    seek(cite.start);
  };
  const citeLabel = (cite: AskCite) => {
    const row = (segs ?? [])[citedRow(segs ?? [], cite)];
    return (
      <>
        {row && (
          <>
            <bdi>{speakerLabel(row.speaker, row.cluster)}</bdi> at{" "}
          </>
        )}
        {fmtTs(cite.start)}
      </>
    );
  };

  const copySection = (key: string, text: string) => {
    api.copyText(text).then(() => {
      setCopied(key);
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 1500);
    });
  };
  // same format as transcript.md, for pasting into an AI chat
  const copyTranscript = () =>
    api
      .transcriptMarkdown(rec.id)
      .then((md) => md && copySection("transcript", md));

  // One source of truth for copied summary sections. Each section
  // title travels with the text, and Copy summary is the same list joined up
  const summarySections = useMemo(() => {
    if (!summary) return [];
    return summaryClipboardSections(summary, rec.title);
  }, [summary, rec.title]);

  const sectionText = (id: string) => {
    const s = summarySections.find((x) => x.id === id);
    return s ? `${s.title}\n${s.body}` : "";
  };
  const allSectionsText = summarySections
    .map((s) => `${s.title}\n${s.body}`)
    .join("\n\n");

  const copyLabel = (id: string, label: string) =>
    copied === id ? "Copied" : label;

  const sectionHead = (id: string, title: string) => (
    <div className="a-h">
      <h2>{title}</h2>
      <button
        className="a-copy"
        title="Copy to clipboard"
        onClick={() => copySection(id, sectionText(id))}
      >
        {copyLabel(id, "Copy")}
      </button>
    </div>
  );

  const hasText = segs !== null && lanes.length > 0;
  const markers = notes?.markers ?? [];
  const canPlay = !rec.audioDeletedAt && rec.tracks.length > 0;

  return (
    <div className="meeting">
      <div className="doc">
        <article className="col">
          <p className="eyebrow">
            {meetingWhen(rec)}
            {rec.sharedFrom && !rec.sharedFrom.own && (
              <>
                {" · shared by "}
                <bdi>{rec.sharedFrom.name}</bdi>
              </>
            )}
          </p>
          {editTitle !== null ? (
            <input
              className="title-input"
              autoFocus
              aria-label="Meeting title"
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") saveTitle();
                if (e.key === "Escape") setEditTitle(null);
              }}
              onBlur={saveTitle}
            />
          ) : (
            <h1 className="title" dir={textDir(rec.title)}>
              {rec.title}
              {canEditText && (
                <button
                  className="icon title-edit"
                  title="Rename meeting"
                  aria-label="Rename meeting"
                  onClick={() => setEditTitle(rec.title)}
                >
                  <Pencil size={14} aria-hidden="true" />
                </button>
              )}
            </h1>
          )}

          <p className="byline">
            {hasText
              ? lanes.map((l) => (
                  <span
                    key={l.name}
                    title="Share of the time anyone was speaking"
                    style={{ "--sc": colorOf(l.name) } as CSSProperties}
                  >
                    <i className="by-dot" />
                    <bdi>{l.label}</bdi>{" "}
                    {spoken > 0 ? `${Math.round((l.total / spoken) * 100)}%` : ""}
                  </span>
                ))
              : // until a voice has a name, the meeting is its two tracks
                rec.tracks.map((t) => (
                  <span key={t}>
                    <i className="by-dot" />
                    {TRACK_NAME[t]}
                  </span>
                ))}
          </p>

          <div className="tools">
            {rec.sharedFrom && !rec.sharedFrom.own && (
              <button className="primary" onClick={saveCopy} disabled={copying}>
                {copying ? "Saving…" : "Save a local copy"}
              </button>
            )}
            {summary && !generating && (
              <button onClick={() => copySection("all", allSectionsText)}>
                {copyLabel("all", "Copy summary")}
              </button>
            )}
            {hasText && (
              <button
                onClick={copyTranscript}
                title="Copy transcript as Markdown (for pasting into an AI chat)"
              >
                {copyLabel("transcript", "Copy transcript as Markdown")}
              </button>
            )}
            <button onClick={() => api.revealRecording(rec.id)}>
              Show in Finder
            </button>
            {folder && (
              <button onClick={() => copySection("folder", folder)}>
                {copyLabel("folder", "Copy folder path")}
              </button>
            )}
          </div>

          {copyError && <p className="warn-banner">{copyError}</p>}
          {notesUnsaved && (
            <p className="warn-banner" role="status">
              This recording was saved, but saving your last notes and markers
              did not finish in time. The notes and markers below may be missing
              your latest changes.
            </p>
          )}

          {rec.link && rec.link.ids.length > 1 && (
            <section className="captures" aria-label="Captures of this meeting">
              <h3>Captures of this meeting</h3>
              {rec.link.merged ? (
                <p className="hint" role="status">
                  The transcript below is merged from {rec.link.merged} captures: each person's own words, placed by matching what was said.
                </p>
              ) : null}
              <ul>
                {rec.link.ids.map((id) => {
                  const c = all.find((r) => r.id === id);
                  if (!c) return null;
                  const offers = rec.link!.names.filter((n) => n.id === id);
                  const mine = !c.sharedFrom || c.sharedFrom.own;
                  return (
                    <li key={id}>
                      <button className="link" onClick={() => onOpenCapture(id)} disabled={id === rec.id}>
                        <bdi>{c.title}</bdi>
                      </button>
                      {" · "}
                      {c.sharedFrom ? (c.sharedFrom.own ? "yours, shared" : <>from <bdi>{c.sharedFrom.name}</bdi></>) : c.source === "phone" ? "phone" : "this Mac"}
                      {id === rec.link!.primary && " · primary"}
                      {offers.map((n) => (
                        <span key={n.cluster} className="capture-offer">
                          {" · "}
                          <bdi>{n.speaker}</bdi> may be <bdi>{n.name}</bdi> ({Math.round(n.share * 100)}% of their talk is while {n.name} speaks)
                          {mine && (
                            <>
                              {" "}
                              <button
                                className="link"
                                onClick={() => void api.renameSpeaker(id, n.cluster, n.name).then(() => onSpeakersRenamed())}
                              >
                                Use this name
                              </button>
                            </>
                          )}
                        </span>
                      ))}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {rec.sharedFrom && !rec.sharedFrom.own && (
            <p className="share-note" role="status">
              Shared by {rec.sharedFrom.name} through your team's library. You can read it here; only they can change it.
            </p>
          )}
          {(!rec.sharedFrom || rec.sharedFrom.own) && (
            <ShareControl rec={rec} onMoved={(id) => onSharingChanged(id)} onChanged={() => onSharingChanged()} />
          )}

          {rec.audioDeletedAt && (
            <p className="hint">
              Raw audio was deleted{" "}
              {new Date(rec.audioDeletedAt).toLocaleString()} to reclaim disk
              space (Settings → Storage). Playback and re-transcription are no
              longer possible.
            </p>
          )}

          {steps && progress && (
            <section aria-label="Processing">
              <ol className="pipe">
                {steps.map((s, i) => (
                  <li key={s.name} data-state={s.state}>
                    <span className="pipe-n">
                      {s.state === "done" ? (
                        <Check size={11} aria-label="Done" />
                      ) : (
                        i + 1
                      )}
                    </span>
                    <span className="pipe-name">
                      {s.name}
                      {s.state === "now" && stepDetail(progress) && (
                        <small>{stepDetail(progress)}</small>
                      )}
                    </span>
                    <span className="pipe-pct">
                      {s.state === "now"
                        ? s.pct === undefined
                          ? "Working"
                          : `${s.pct}%`
                        : s.state === "off"
                          ? "Off"
                          : ""}
                    </span>
                  </li>
                ))}
              </ol>
              <p className="note">
                The recording is saved. These steps keep running while you read
                another meeting.
              </p>
            </section>
          )}

          {progress?.phase === "error" && (
            <div className="warn-banner">
              Transcription failed: {currentPlaces(progress.message ?? "")}
            </div>
          )}

          {segs !== null && lanes.length === 0 && !steps && (
            <div className="untx">
              <p className="hint">
                No transcript yet - transcribe this recording to see who spoke
                when, plus the full text.
              </p>
              {!rec.audioDeletedAt && !fromLibrary && (
                <button className="primary" onClick={onTranscribe}>
                  Transcribe
                </button>
              )}
            </div>
          )}

          {(hasText || summary || generating || genError) && (
            <section aria-label="Summary">
              {generating && (
                <>
                  <h2 className="a-h">Summary</h2>
                  <p className="hint">
                    Reading the transcript with {ai?.name ?? "AI"} - usually
                    15–60 seconds…
                  </p>
                  <span className="bar indeterminate">
                    <i />
                  </span>
                </>
              )}
              {genError && <div className="warn-banner">{genError}</div>}

              {!generating && !summary && !genError && (
                <>
                  <h2 className="a-h">Summary</h2>
                  <p className="hint">
                    {ai === null
                      ? "Checking for the AI tool…"
                      : ai.available
                        ? `Generate an executive summary, action items, and key decisions from the transcript. Runs through your locally installed ${ai.name} using your own login - no API key involved.`
                        : `${ai.reason}. Install ${ai.name} and sign in to enable AI summaries, pick another tool or set the binary path in Settings.`}
                  </p>
                </>
              )}

              {summary && !generating && (
                <>
                  {sectionHead("exec", "Summary")}
                  <p className="sum" dir={textDir(summary.executiveSummary)}>
                    {summary.executiveSummary}
                  </p>
                  {summary.actionItems.length > 0 && (
                    <>
                      {sectionHead("action", "Action items")}
                      <ul className="list acts">
                        {summary.actionItems.map((a, i) => (
                          <li
                            key={i}
                            dir={textDir(a.text)}
                            className={a.doneAt ? "done" : undefined}
                          >
                            <Tick
                              done={Boolean(a.doneAt)}
                              label={a.text}
                              disabled={!canEditText}
                              onChange={(done) => onActionDone(i, a.text, done)}
                            />
                            <span>
                              {a.owner && (
                                <b>
                                  <bdi>{labelOf(a.owner)}</bdi>{" "}
                                </b>
                              )}
                              {a.text}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  {summary.keyDecisions.length > 0 && (
                    <>
                      {sectionHead("decisions", "Decisions")}
                      <ul className="list">
                        {summary.keyDecisions.map((d, i) => (
                          <li key={i} dir={textDir(d)}>
                            {d}
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  {summary.openQuestions.length > 0 && (
                    <>
                      {sectionHead("questions", "Open questions")}
                      <ul className="list">
                        {summary.openQuestions.map((q, i) => (
                          <li key={i} dir={textDir(q)}>
                            {q}
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </>
              )}

              {!generating && (summary || (hasText && ai?.available)) && (
                <p className="sum-meta">
                  {summary && (
                    <span>
                      Generated {new Date(summary.generatedAt).toLocaleString()}{" "}
                      · {summary.model} · local{" "}
                      {summary.provider ?? "Claude Code"}
                    </span>
                  )}
                  {hasText && ai?.available && canEditText && (
                    <button onClick={onGenerate} disabled={!!job}>
                      {summary ? "Regenerate summary" : "Generate summary"}
                    </button>
                  )}
                </p>
              )}
              {!generating && !!summary?.stillsMissed && markers.length > 0 && (
                <p className="hint" role="status">
                  {summary.stillsMissed === 1
                    ? "This summary was made before 1 marker's still had finished saving, so it does not use that still. A summary uses only a meeting's first 10 marker stills. If this still is one of them, regenerate the summary once it shows beside its marker to include it."
                    : `This summary was made before the stills of ${summary.stillsMissed} markers had finished saving, so it does not use those stills. A summary uses only a meeting's first 10 marker stills. To include the ones that are among them, regenerate the summary once they show beside their markers.`}
                </p>
              )}
            </section>
          )}

          {(hasText || history.length > 0 || historyError) && (
            <section className="ask" aria-labelledby="ask-h">
              <h2 className="ask-h" id="ask-h">
                Ask about this meeting
              </h2>
              <form
                className="ask-q"
                onSubmit={(e) => {
                  e.preventDefault();
                  sendQuestion();
                }}
              >
                <input
                  aria-labelledby="ask-h"
                  aria-describedby="ask-note"
                  placeholder="What did we decide?"
                  value={question}
                  maxLength={ASK_MAX_QUESTION_CHARS}
                  dir={question ? textDir(question) : undefined}
                  disabled={!canAsk || asking}
                  onChange={(e) => setQuestion(e.target.value)}
                />
                <button
                  type="submit"
                  disabled={!canAsk || asking || !question.trim()}
                >
                  <Sparkles size={12} aria-hidden="true" />
                  Ask
                </button>
              </form>
              <p className="hint" id="ask-note">
                {offline
                  ? "Offline mode is on, so nothing is sent to an AI tool. Turn Offline off, below the meeting list, to ask."
                  : !hasText ? "The conversation continues after this recording is transcribed."
                  : ai === null
                    ? "Checking for the AI tool…"
                    : ai.available
                      ? `Sends your question and ${askSends(notesWhole ? notes : null)} to your locally installed ${ai.name}, on your own login.`
                      : `${ai.reason}. Install ${ai.name} and sign in to ask, pick another tool or set the binary path in Settings.`}
              </p>
              {historyError && <div className="warn-banner">The saved conversation could not be read.</div>}
              {history.filter((turn, i) => !(answered && i === history.length - 1 && turn.question === ask?.question)).map((turn, index) => (
                <div className="ask-a" key={index}>
                  <p className="ask-asked" dir={textDir(turn.question)}>{turn.question}</p>
                  <p className="ask-text" dir={textDir(turn.answer.parts.map((part) => part.text).join(" "))}>
                    {turn.answer.parts.map((part, i) => <Fragment key={i}>{part.text}{part.cites.map((cite, j) => (
                      <Fragment key={j}>{" "}{hasText ? <button type="button" className="ask-cite" dir="ltr" onClick={() => openCite(cite)}>{citeLabel(cite)}</button> : <span dir="ltr">{fmtTs(cite.start)}</span>}</Fragment>
                    ))}</Fragment>)}
                  </p>
                  <p className="ask-meta">Answered by local {turn.answer.provider} · {turn.answer.model}</p>
                </div>
              ))}
              {asking && (
                <div className="ask-a">
                  <p className="hint">
                    Reading the transcript with {ai?.name ?? "the AI tool"}…
                  </p>
                  <span className="bar indeterminate">
                    <i />
                  </span>
                </div>
              )}
              {ask?.error && !asking && (
                <div className="warn-banner">{ask.error}</div>
              )}
              {answered && !asking && (
                <div className="ask-a">
                  <p className="ask-asked" dir={textDir(ask.question)}>
                    {ask.question}
                  </p>
                  <p
                    className="ask-text"
                    dir={textDir(answered.parts.map((p) => p.text).join(" "))}
                  >
                    {answered.parts.map((part, i) => {
                      // the mark closing a statement stays on the line of the
                      // statement's last link, never alone on the next one
                      const closing = (text = "") =>
                        /^[.,;:!?)\]…]+/.exec(text)?.[0] ?? "";
                      const close = closing(answered.parts[i + 1]?.text);
                      const text = answered.parts[i - 1]?.cites.length
                        ? part.text.slice(closing(part.text).length)
                        : part.text;
                      return (
                        <Fragment key={i}>
                          {text}
                          {part.cites.map((cite, j) => (
                            <Fragment key={cite.seg}>
                              {" "}
                              <span className="ask-link">
                                <button
                                  type="button"
                                  className="ask-cite"
                                  dir="ltr"
                                  title="Show this moment in the transcript"
                                  onClick={() => openCite(cite)}
                                >
                                  {citeLabel(cite)}
                                </button>
                                {j === part.cites.length - 1 && close}
                              </span>
                            </Fragment>
                          ))}
                        </Fragment>
                      );
                    })}
                  </p>
                  <p className="ask-meta">
                    Answered by local {answered.provider} · {answered.model}
                  </p>
                </div>
              )}
            </section>
          )}

          {notes?.notes && (
            <section aria-label="Notes">
              <h2 className="a-h">Notes</h2>
              <p className="sum notes-text" dir={textDir(notes.notes)}>
                {notes.notes}
              </p>
            </section>
          )}

          {rec.hasScreen && (
            <section aria-label="Screen recording">
              <h2 className="a-h">Screen recording</h2>
              <video
                className="screen"
                controls
                preload="metadata"
                src={`media://rec/${rec.id}/screen.webm`}
                ref={screenVideoRef}
              />
              <p className="hint">
                The video follows the player below - press play there (or click
                a speaker's bar) and it stays in sync, sound included.
              </p>
            </section>
          )}

          {hasText && (
            <section aria-label="Speakers">
              <div className="a-h">
                <h2>Speakers</h2>
                <span className="a-h-side">
                  {reid && <span className="hint">{reid}</span>}
                  {!fromLibrary && (
                  <button
                    title="Re-run speaker naming with your current voiceprints and name; text edits stay"
                    disabled={reid === "Re-identifying…"}
                    onClick={reidentify}
                  >
                    Re-identify speakers
                  </button>
                  )}
                </span>
              </div>
              <SpeakerTimeline
                lanes={lanes}
                duration={duration}
                curTime={curTime}
                speakers={speakers}
                colorOf={colorOf}
                onSeek={seek}
                follow={follow}
                onFollow={setFollow}
                onRename={renameSpeaker}
                readOnly={!canEditText}
              />
              {rec.diarization && rec.diarization !== "ok" && (
                <p className="hint">
                  Speaker identification skipped:{" "}
                  {currentPlaces(rec.diarization)}
                </p>
              )}
            </section>
          )}

          {/* without a transcript to sit in, the markers stand on their own */}
          {segs !== null && segs.length === 0 && markers.length > 0 && (
            <section aria-label="Markers">
              <div className="rule">
                <h2>Markers</h2>
              </div>
              <div className="tx">
                {markers.map((m) => (
                  <MarkerRow
                    key={m.id}
                    recId={rec.id}
                    marker={m}
                    onSeek={canPlay ? seek : undefined}
                    onStill={setStill}
                  />
                ))}
              </div>
            </section>
          )}

          {segs !== null && segs.length > 0 && (
            <section aria-label="Transcript">
              <div className="rule">
                <h2>Transcript</h2>
                {rec.polishedAt && (
                  <span
                    className="badge ok"
                    title={`Polished ${new Date(rec.polishedAt).toLocaleString()}`}
                  >
                    Polished
                  </span>
                )}
                <span className="rule-side">
                  {ai?.available && canEditText && (
                    <button onClick={onLint} disabled={!!job}>
                      {linting ? "Polishing…" : `Polish with ${ai.name}`}
                    </button>
                  )}
                  <button onClick={() => setShowTx((v) => !v)}>
                    {showTx ? "Hide" : "Show"}
                  </button>
                </span>
              </div>
              {linting && (
                <>
                  <p className="hint">
                    Fixing recognition errors and normalizing terms - the
                    original is kept as transcript.raw.json…
                  </p>
                  <span className="bar indeterminate">
                    <i />
                  </span>
                </>
              )}
              {lintMsg && !linting && <p className="hint">{lintMsg}</p>}
              {showTx && (
                <Transcript
                  recId={rec.id}
                  segs={segs}
                  markers={markers}
                  onStill={setStill}
                  playable={canPlay}
                  curTime={curTime}
                  follow={follow}
                  colorOf={colorOf}
                  onSeek={seek}
                  marks={marks}
                  shown={shownLine}
                  cited={cited}
                />
              )}
            </section>
          )}
        </article>
      </div>

      {canPlay && (
        <MeetingPlayer
          recId={rec.id}
          tracks={rec.tracks}
          durationSec={rec.durationSec}
          ribbon={ribbon}
          markers={markers}
          onTime={setCurTime}
          handleRef={playerRef}
          follower={rec.hasScreen ? screenVideoRef : undefined}
          follow={follow}
          onFollow={segs?.length ? setFollow : undefined}
        />
      )}

      {still && (
        <StillViewer
          recId={rec.id}
          marker={still}
          onClose={() => setStill(null)}
        />
      )}
    </div>
  );
}
