import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import {
  DIARIZE_MODEL,
  type ActionItem,
  type AudioSetupStatus,
  type CalendarResult,
  type DownloadProgress,
  type IngestResult,
  type ProviderStatus,
  type RecordingMeta,
  type ScreenSource,
  type Settings,
  type TranscribeProgress,
} from "../../shared/types";
import { useRecorder } from "./hooks/useRecorder";
import { useRecordingNotes } from "./hooks/useRecordingNotes";
import { useTheme } from "./hooks/useTheme";
import type { LastSave } from "./lastSave";
import RecordView from "./views/RecordView";
import MeetingView from "./views/MeetingView";
import SettingsSheet, { type SettingsGroup } from "./views/SettingsSheet";
import SetupWizard from "./views/SetupWizard";
import Sidebar, {
  type FoundLine,
  type SidebarHandle,
} from "./components/Sidebar";
import RecordBar from "./components/RecordBar";
import type { AiJobType, AiNotice } from "./aiJobs";
import type { AskState } from "./ask";
import { modalOpen } from "./modalFocus";
import {
  nextProgress,
  stepRun,
  type StepPlan,
  type StepRun,
} from "./steps";

type Page = "meeting" | "recording";

/** the first sentence of a summary, for a meeting's row in the list */
function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const end = flat.search(/[.!?](\s|$)/);
  return end === -1 ? flat : flat.slice(0, end + 1);
}

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [page, setPage] = useState<Page>("meeting");
  const [openId, setOpenId] = useState<string | null>(null);
  const [recs, setRecs] = useState<RecordingMeta[] | null>(null);
  const [snippets, setSnippets] = useState<Record<string, string | null>>(
    {},
  );
  // each transcribed meeting's action items, for the open list across meetings
  const [actions, setActions] = useState<Record<string, ActionItem[]>>({});
  // bumped after a tick is saved, so the open meeting reads its summary again
  const [ticks, setTicks] = useState(0);
  const [calendar, setCalendar] = useState<CalendarResult | null>(null);
  const [sheet, setSheet] = useState<SettingsGroup | null>(null);
  const sidebar = useRef<SidebarHandle>(null);
  useTheme(settings?.theme);

  // recorder + device selection live here (not in RecordView) so recording
  // keeps working while a meeting is open and can be driven from the tray menu
  const recorder = useRecorder();
  const recNotes = useRecordingNotes(recorder);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [micId, setMicId] = useState("");
  const [systemId, setSystemId] = useState("");
  const [captureSystem, setCaptureSystem] = useState(true);
  // how meeting audio will be captured (system tap vs BlackHole), decided by main
  const [audio, setAudio] = useState<AudioSetupStatus | null>(null);
  // screen recording defaults on; the source list refreshes when the picker opens
  const [recordScreen, setRecordScreen] = useState(true);
  const [screenSources, setScreenSources] = useState<ScreenSource[]>([]);
  const [screenSourceId, setScreenSourceId] = useState("");
  const [screenPermission, setScreenPermission] = useState("granted");
  const [title, setTitle] = useState("");
  // attendee names from a calendar meeting this recording was started from
  const [invitees, setInvitees] = useState<string[]>([]);
  const [recError, setRecError] = useState("");

  // transcription progress lives here so opening another meeting during a job
  // never drops events or loses the accumulated phase
  const [txProgress, setTxProgress] = useState<
    Record<string, TranscribeProgress>
  >({});
  // what each running job's optional steps were due to do and were seen doing
  const [txRuns, setTxRuns] = useState<Record<string, StepRun>>({});
  const planRef = useRef<StepPlan>({
    speakers: false,
    polish: false,
    summarize: false,
  });
  // every progress event passes through here, the first one the window writes
  // itself included; `ifNew` leaves a job that has already reported alone
  const noteProgress = useCallback((p: TranscribeProgress, ifNew = false) => {
    const id = p.recordingId;
    setTxProgress((prev) =>
      ifNew && prev[id]
        ? prev
        : { ...prev, [id]: nextProgress(prev[id], p) },
    );
    setTxRuns((prev) => {
      if (ifNew && prev[id]) return prev;
      if (p.phase === "done" || p.phase === "error") {
        if (!prev[id]) return prev;
        const { [id]: _ended, ...rest } = prev;
        return rest;
      }
      const run = stepRun(prev[id], p, planRef.current);
      return run === prev[id] ? prev : { ...prev, [id]: run };
    });
  }, []);

  // model downloads outlive the Settings sheet that starts them: closing it
  // must not forget a download in flight or the error it ended with
  const [modelProgress, setModelProgress] = useState<
    Record<string, DownloadProgress>
  >({});

  // a start requested from outside the recording page (list button, toast,
  // tray, ⌘R) - the page picks it up and runs its normal flow, screen picker
  // included
  const [autoStart, setAutoStart] = useState(false);
  // meeting-scribe://record: starts straight away, no source picker
  const [linkStart, setLinkStart] = useState(false);
  const [screenSourcesLoaded, setScreenSourcesLoaded] = useState(false);
  // bumped when the saved meetings changed on disk, so the list is read again
  const [libEpoch, setLibEpoch] = useState(0);

  // a phone's recording arrives while the list is on screen: show it and its
  // transcription at once, as an import does
  useEffect(
    () =>
      api.onPhoneRecording(({ id }) => {
        noteProgress({ recordingId: id, phase: "loading" }, true);
        setLibEpoch((n) => n + 1);
      }),
    [noteProgress],
  );

  // AI jobs (summary/polish) live here, not in the meeting page, so opening
  // another meeting doesn't lose the in-progress state or the result
  const [aiJobs, setAiJobs] = useState<Record<string, AiJobType | undefined>>(
    {},
  );
  const [aiNotices, setAiNotices] = useState<
    Record<string, AiNotice | undefined>
  >({});
  const activeAi = useRef<Set<string>>(new Set());
  // recordings that ended before their last notes save was confirmed
  // (`stored` false) or while that save or stills were not done (`landing`,
  // how many of them are still on their way)
  const [notesAtStop, setNotesAtStop] = useState<
    Record<string, { stored: boolean; landing: number } | undefined>
  >({});

  // In-flight state stays here across navigation; completed turns are saved
  // with the recording and reloaded on its meeting page.
  const [asks, setAsks] = useState<Record<string, AskState | undefined>>({});
  const asking = useRef<Set<string>>(new Set());
  const askGeneration = useRef<Record<string, number>>({});

  // the AI tool chosen in Settings and whether it was found, with the choice
  // it was read for; null until read
  const [aiTool, setAiTool] = useState<{
    status: ProviderStatus & { name: string };
    choice: string;
  } | null>(null);
  const toolReads = useRef(0);
  // which optional steps a job will run, for the four-step progress
  const aiAvailable = !!aiTool?.status.available;
  const [speakerModelReady, setSpeakerModelReady] = useState(false);

  const openRec = recs?.find((r) => r.id === openId) ?? null;

  // The line a search result was opened at, in which meeting. It lasts while
  // the search field holds the phrase it was found for; `n` tells one opening
  // from the next, so the same line can be opened again.
  const [find, setFind] = useState<
    (FoundLine & { id: string; n: number }) | null
  >(null);
  const finds = useRef(0);

  // list rows show the first sentence of each summary; null marks a meeting
  // read and found without one. A summary is read once and again after the
  // job that rewrites it
  const snippetsRead = useRef<Set<string>>(new Set());
  const [snippetEpoch, setSnippetEpoch] = useState(0);
  const rereadSnippet = useCallback((id: string) => {
    snippetsRead.current.delete(id);
    setSnippetEpoch((n) => n + 1);
  }, []);

  const pickedFirst = useRef(false);
  // the newest read wins: an older one can come back after the folder changed
  const listRead = useRef(0);
  const refreshRecs = useCallback(async () => {
    const read = ++listRead.current;
    const list = await api.listRecordings();
    if (read === listRead.current) setRecs(list);
    return list;
  }, []);

  // The list is always on screen, so it follows the recordings folder the
  // moment Settings changes it; another folder starts at its own first
  // screen. What was read from one folder is shown only for that folder:
  // another folder can hold a recording with the same id. Changing folders
  // empties what was read and takes a new number, which a read still in
  // flight compares before it stores anything.
  const folderRead = useRef(0);
  const recordingsDir = settings?.recordingsDir;
  const listedDir = useRef(recordingsDir);
  useEffect(() => {
    if (listedDir.current !== undefined && listedDir.current !== recordingsDir) {
      folderRead.current += 1;
      pickedFirst.current = false;
      snippetsRead.current = new Set();
      setSnippets({});
      setActions({});
      asking.current = new Set();
      setAsks({});
      setOpenId(null);
      setRecs(null);
    }
    listedDir.current = recordingsDir;
    void refreshRecs();
  }, [refreshRecs, libEpoch, recordingsDir]);

  // The first screen opens the newest meeting that has a summary to read; a
  // newer one still waiting for its summary does not take that place. With no
  // summary anywhere it is the newest transcript, then the newest recording.
  useEffect(() => {
    if (!recs || pickedFirst.current) return;
    if (openId) {
      // a meeting opened by hand, or just recorded, is where the reader is
      pickedFirst.current = true;
      return;
    }
    let first: RecordingMeta | undefined;
    for (const r of recs) {
      if (!r.hasTranscript) continue;
      const snippet = snippets[r.id];
      if (snippet === undefined) return; // its summary has not been read yet
      if (snippet !== null) {
        first = r;
        break;
      }
    }
    pickedFirst.current = true;
    first ??= recs.find((r) => r.hasTranscript) ?? recs[0];
    if (first) setOpenId(first.id);
  }, [recs, snippets, openId]);

  useEffect(() => {
    const folder = folderRead.current;
    const todo = (recs ?? []).filter(
      (r) => r.hasTranscript && !snippetsRead.current.has(r.id),
    );
    todo.forEach((r) => snippetsRead.current.add(r.id));
    void (async () => {
      for (const r of todo) {
        const summary = await api.getSummary(r.id);
        if (folder !== folderRead.current) return;
        const text = summary ? firstSentence(summary.executiveSummary) : null;
        setSnippets((prev) =>
          prev[r.id] === text ? prev : { ...prev, [r.id]: text },
        );
        setActions((prev) => ({
          ...prev,
          [r.id]: summary?.actionItems ?? [],
        }));
      }
    })();
  }, [recs, snippetEpoch]);

  const setActionDone = useCallback(
    async (id: string, index: number, text: string, done: boolean) => {
      const folder = folderRead.current;
      const summary = await api.setActionDone(id, index, text, done);
      if (folder !== folderRead.current) return;
      if (summary)
        setActions((prev) => ({ ...prev, [id]: summary.actionItems }));
      setTicks((n) => n + 1);
    },
    [],
  );

  // the shared library changed under the list (another Mac published or unshared)
  useEffect(
    () =>
      api.onLibraryChanged(async () => {
        const list = await refreshRecs();
        // a meeting someone unshared while it was open is no longer there to read
        setOpenId((cur) =>
          cur && !list.some((r) => r.id === cur) ? (list[0]?.id ?? null) : cur,
        );
      }),
    [refreshRecs],
  );

  const refreshCalendar = useCallback(
    () => api.upcomingMeetings(24).then(setCalendar),
    [],
  );
  useEffect(() => {
    void refreshCalendar();
    const iv = setInterval(refreshCalendar, 60_000);
    return () => clearInterval(iv);
  }, [refreshCalendar]);

  const runAiJob = useCallback(
    async (id: string, type: AiJobType) => {
      if (activeAi.current.has(id)) return;
      activeAi.current.add(id);
      setAiJobs((p) => ({ ...p, [id]: type }));
      setAiNotices((p) => ({ ...p, [id]: undefined }));
      let notice: AiNotice;
      if (type === "summary") {
        const res = await api.generateSummary(id);
        notice = { type, error: res.error };
        rereadSnippet(id);
      } else {
        const res = await api.lintTranscript(id);
        notice = { type, error: res.error, changed: res.changed };
        if (res.polishedAt) {
          const at = res.polishedAt;
          setRecs(
            (list) =>
              list?.map((r) => (r.id === id ? { ...r, polishedAt: at } : r)) ??
              list,
          );
        }
      }
      activeAi.current.delete(id);
      setAiJobs((p) => ({ ...p, [id]: undefined }));
      setAiNotices((p) => ({ ...p, [id]: notice }));
    },
    [rereadSnippet],
  );

  const askMeeting = useCallback(async (id: string, question: string, recording?: { title: string; elapsed: number }) => {
    if (asking.current.has(id)) return;
    asking.current.add(id);
    const generation = (askGeneration.current[id] ?? 0) + 1;
    askGeneration.current[id] = generation;
    const folder = folderRead.current;
    setAsks((p) => ({ ...p, [id]: { ...p[id], question, pending: true, answer: undefined, error: undefined } }));
    let res: { answer?: import('../../shared/types').AskAnswer; error?: string };
    if (recording) {
      const saved = await recNotes.flush().catch(() => null);
      if (askGeneration.current[id] !== generation) return;
      res = await api.askMeeting(id, question, { ...recording, notesIncomplete: !saved || !saved.stored || saved.late.length > 0 }).catch((e) => ({ error: String(e) }));
    } else {
      res = await api.askMeeting(id, question).catch((e) => ({ error: String(e) }));
    }
    if (folder !== folderRead.current || askGeneration.current[id] !== generation) return;
    asking.current.delete(id);
    setAsks((p) => ({ ...p, [id]: { ...p[id], question, draft: res.answer ? '' : p[id]?.draft, answer: res.answer, error: res.error, pending: false } }));
  }, [recNotes.flush]);
  const cancelAsk = useCallback((id: string) => {
    askGeneration.current[id] = (askGeneration.current[id] ?? 0) + 1;
    asking.current.delete(id);
    void api.cancelAsk(id);
    setAsks((p) => ({ ...p, [id]: { ...p[id], question: p[id]?.question ?? '', pending: false } }));
  }, []);

  useEffect(() => {
    api.getSettings().then(setSettings);
  }, []);

  // re-read on settings changes: switching capture mode changes what's required
  useEffect(() => {
    api.audioStatus().then(setAudio);
  }, [settings?.systemCapture, settings?.outputDevice]);

  // Settings re-detects the tools on its own (Check again, or coming back
  // from an install), so the answer is read again when the sheet closes, when
  // the window regains focus and when a meeting opens, whose page names the tool
  const sheetOpen = sheet !== null;
  const toolChoice = `${settings?.provider}\n${settings?.claudeBinary}\n${settings?.codexBinary}`;
  useEffect(() => {
    // finding a tool can take seconds, so reads can land out of order: only
    // the newest one counts, or the page could name a tool no longer chosen
    const read = () => {
      const n = ++toolReads.current;
      return api.providerStatus().then((status) => {
        if (n === toolReads.current) setAiTool({ status, choice: toolChoice });
      });
    };
    void read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [toolChoice, sheetOpen, openId]);

  useEffect(() => {
    const read = () =>
      api
        .downloadedModels()
        .then((list) => setSpeakerModelReady(list.includes(DIARIZE_MODEL)));
    void read();
    return api.onModelProgress((p) => {
      setModelProgress((prev) => ({ ...prev, [p.repo]: p }));
      if (p.done && !p.error) void read();
    });
  }, []);

  const downloadModel = useCallback((repo: string) => {
    setModelProgress((prev) => ({
      ...prev,
      [repo]: { repo, pct: 0, done: false },
    }));
    api.downloadModel(repo);
  }, []);

  // only the BlackHole route depends on a device being present; the system
  // tap has nothing to be missing
  useEffect(() => {
    if (audio?.mode !== "blackhole" || !devices.length) return;
    setCaptureSystem(devices.some((d) => /blackhole/i.test(d.label)));
  }, [audio?.mode, devices]);

  useEffect(
    () =>
      api.onTranscribeProgress((p) => {
        noteProgress(p);
        // the transcript, speaker names and summary land on disk at these points
        if (
          p.phase === "linting" ||
          p.phase === "summarizing" ||
          p.phase === "done" ||
          p.phase === "error"
        ) {
          setLibEpoch((n) => n + 1);
          if (p.phase === "done") rereadSnippet(p.recordingId);
        }
      }),
    [noteProgress, rereadSnippet],
  );

  const refreshScreenSources = useCallback(async () => {
    try {
      const res = await api.screenSources();
      setScreenSources(res.sources);
      setScreenPermission(res.status);
      // keep the current pick while it still exists; otherwise default to full screen
      setScreenSourceId((cur) =>
        cur && res.sources.some((s) => s.id === cur)
          ? cur
          : (res.sources.find((s) => s.kind === "screen")?.id ?? ""),
      );
    } catch {
      /* no sources just means the picker is empty until retried */
    }
    setScreenSourcesLoaded(true);
  }, []);

  useEffect(() => {
    refreshScreenSources();
  }, [refreshScreenSources]);

  // screenOverride: explicit pick from the recording page's source dialog;
  // undefined (link starts) falls back to the remembered/default source
  const startRecording = useCallback(
    async (screenOverride?: string | null) => {
      if (!settings || !micId || recorder.status !== "idle") return;
      setRecError("");
      const screenSrc =
        screenOverride !== undefined
          ? screenOverride
          : recordScreen && screenSourceId
            ? screenSourceId
            : null;
      try {
        await recorder.start(
          micId,
          captureSystem,
          captureSystem && systemId ? systemId : null,
          screenSrc,
        );
      } catch (e) {
        setRecError(`Could not start recording: ${e}`);
      }
    },
    [
      settings,
      micId,
      systemId,
      captureSystem,
      recordScreen,
      screenSourceId,
      recorder,
    ],
  );

  const stopRecording = useCallback(async () => {
    if (recorder.status !== "recording" && recorder.status !== "paused") return;
    // not stored from the moment the last save starts, so one that never
    // answers counts as not stored
    let last: LastSave = { stored: true, late: [] };
    const done = await recorder.stop(title, invitees, async () => {
      last = { stored: false, late: [] };
      last = await recNotes.flush();
    });
    setTitle("");
    setInvitees([]);
    if ("unsaved" in done) {
      // the warning lives on the recording page; a stop from the bar, the
      // tray or a link would otherwise leave the audio behind unannounced
      setRecError(done.unsaved);
      setPage("recording");
      return;
    }
    const id = done.saved;
    // the audio is saved either way; the meeting page says the notes may not
    // be, and reads them again each time something still on its way has landed
    const { stored, late } = last;
    if (!stored || late.length)
      setNotesAtStop((was) => ({
        ...was,
        [id]: { stored, landing: late.length },
      }));
    for (const write of late)
      void write.then((storedNow) =>
        setNotesAtStop((was) => {
          const at = was[id];
          if (!at) return was;
          return {
            ...was,
            [id]: { stored: at.stored || storedNow, landing: at.landing - 1 },
          };
        }),
      );
    // main starts transcribing the moment a recording is saved, but its first
    // progress event waits for the transcriber to launch; without this the
    // page would offer Transcribe for a job that is already running
    noteProgress({ recordingId: id, phase: "loading" }, true);
    await refreshRecs();
    setOpenId(id);
    setPage("meeting");
  }, [recorder, recNotes.flush, title, invitees, refreshRecs, noteProgress]);

  const discardRecording = useCallback(async () => {
    if (recorder.status !== "recording" && recorder.status !== "paused") return;
    const ok = await api.confirmDialog({
      message: "Discard this recording?",
      detail: "The audio captured so far will be permanently deleted.",
      confirmLabel: "Discard",
    });
    if (!ok) return;
    const left = await recorder.discard();
    setRecError(left ?? "");
    // the warning lives on the recording page; a discard from the bar on
    // another page would otherwise leave the audio behind unannounced
    if (left) setPage("recording");
    setTitle("");
    setInvitees([]);
  }, [recorder]);

  // A link start runs from a hidden window, where the recording page's source
  // picker could never be answered, so it uses the remembered/default screen.
  // It waits for settings, a mic and the first source list: on a cold start
  // all three load after the link arrives.
  useEffect(() => {
    if (!linkStart || !settings || !micId || !screenSourcesLoaded) return;
    setLinkStart(false);
    void startRecording();
  }, [linkStart, settings, micId, screenSourcesLoaded, startRecording]);

  const stopRef = useRef(stopRecording);
  stopRef.current = stopRecording;
  const statusRef = useRef(recorder.status);
  statusRef.current = recorder.status;
  const addMarker = recNotes.addMarker;

  // device list refreshes live (BlackHole install, headphones) - devicechange
  // only adjusts selections while idle so a running recording's UI stays honest
  const enumRetries = useRef(0);
  const enumerate = useCallback(async () => {
    const inputs = (list: MediaDeviceInfo[]) =>
      list.filter(
        (d) =>
          d.kind === "audioinput" &&
          d.deviceId !== "default" &&
          d.deviceId !== "communications",
      );
    try {
      let all = inputs(await navigator.mediaDevices.enumerateDevices());
      // labels stay empty until mic permission has been exercised once -
      // probe only then, so devicechange refreshes don't blink the mic light
      if (!all.some((d) => d.label)) {
        const probe = await navigator.mediaDevices.getUserMedia({
          audio: true,
        });
        probe.getTracks().forEach((t) => t.stop());
        all = inputs(await navigator.mediaDevices.enumerateDevices());
      }
      enumRetries.current = 0;
      setDevices(all);
      // a stale probe failure shouldn't outlive a successful refresh
      setRecError((cur) => (cur.startsWith("Microphone access") ? "" : cur));
      if (statusRef.current !== "idle") return;
      const bh = all.find((d) => /blackhole/i.test(d.label));
      setMicId((cur) =>
        cur && all.some((d) => d.deviceId === cur)
          ? cur
          : ((
              all.find((d) => /macbook.*microphone|built-in/i.test(d.label)) ??
              all[0]
            )?.deviceId ?? ""),
      );
      setSystemId((cur) =>
        cur && all.some((d) => d.deviceId === cur) ? cur : (bh?.deviceId ?? ""),
      );
      // captureSystem is driven by the audio-status effect (mode-aware)
    } catch (e) {
      // coreaudiod restarts (driver installs) fail transiently - retry first
      if (enumRetries.current < 3) {
        enumRetries.current += 1;
        setTimeout(enumerate, 2000);
        return;
      }
      setRecError(`Microphone access failed: ${e}`);
    }
  }, []);

  useEffect(() => {
    enumerate();
    navigator.mediaDevices.addEventListener("devicechange", enumerate);
    return () =>
      navigator.mediaDevices.removeEventListener("devicechange", enumerate);
  }, [enumerate]);

  // A start asked for while Settings is open closes the sheet first: the
  // screen picker would otherwise open underneath it, armed and out of sight.
  // Text fields there save on blur, and closing unmounts them without one.
  const closeSheet = useCallback(() => {
    if (sheetOpen) (document.activeElement as HTMLElement | null)?.blur();
    setSheet(null);
  }, [sheetOpen]);

  // every start outside the recording page goes through that page's own Start
  // flow, so the screen picker is never skipped
  const requestStart = useCallback(() => {
    closeSheet();
    setPage("recording");
    setAutoStart(true);
  }, [closeSheet]);

  // a "meeting starting soon" toast lands on the recording page, prefilled;
  // its "Start recording" button additionally opens the screen picker
  useEffect(
    () =>
      api.onMeetingReminder((p) => {
        if (statusRef.current !== "idle") return;
        setTitle(p.title);
        setInvitees(p.invitees);
        setPage("recording");
        if (p.start) {
          closeSheet();
          if (p.skipPicker) setLinkStart(true);
          else setAutoStart(true);
        }
      }),
    [closeSheet],
  );

  // Outside audio becomes a recording in main; the window opens the result
  // and follows its transcription like one that just stopped.
  const [importNote, setImportNote] = useState<{
    error: boolean;
    text: string;
    /** still reading: nothing to dismiss yet */
    busy?: boolean;
  } | null>(null);
  const [dropping, setDropping] = useState(false);
  const importing = useRef(false);
  const recStatus = useRef(recorder.status);
  recStatus.current = recorder.status;

  const importPaths = useCallback(
    async (paths: string[]) => {
      if (!paths.length || importing.current) return;
      if (recStatus.current !== "idle") {
        setImportNote({
          error: true,
          text: "Stop the recording before importing audio.",
        });
        return;
      }
      importing.current = true;
      setImportNote({
        error: false,
        busy: true,
        text:
          paths.length === 1
            ? "Reading the audio file…"
            : `Reading ${paths.length} audio files…`,
      });
      let results: IngestResult[];
      try {
        results = await api.importAudio(paths);
      } finally {
        importing.current = false;
      }
      const name = (r: IngestResult) => r.file.split(/[\\/]/).pop() ?? r.file;
      const failed = results.filter((r) => r.error);
      const again = results.filter((r) => r.id && r.duplicate);
      const made = results.filter((r) => r.id && !r.duplicate);
      for (const r of made)
        noteProgress({ recordingId: r.id!, phase: "loading" }, true);
      await refreshRecs();
      const last = [...made, ...again].pop();
      if (last?.id) {
        setOpenId(last.id);
        setPage("meeting");
      }
      const lines = [
        ...failed.map((r) => `Could not import ${name(r)}: ${r.error}`),
        ...(again.length
          ? [
              again.length === 1
                ? `${name(again[0])} was already imported; its recording is open.`
                : `${again.length} files were already imported.`,
            ]
          : []),
      ];
      setImportNote(
        lines.length ? { error: failed.length > 0, text: lines.join(" ") } : null,
      );
    },
    [noteProgress, refreshRecs],
  );

  const importFiles = useCallback(async () => {
    const paths = await api.pickAudio();
    await importPaths(paths);
  }, [importPaths]);

  // A file dropped anywhere on the window. Without preventDefault on dragover
  // and drop, Electron navigates the window to the dropped file.
  const dropReady = useRef(false);
  dropReady.current = !!settings?.onboardedAt;
  useEffect(() => {
    const hasFiles = (e: DragEvent) =>
      !!e.dataTransfer && [...e.dataTransfer.types].includes("Files");
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (dropReady.current) setDropping(true);
    };
    const leave = (e: DragEvent) => {
      if (e.relatedTarget === null) setDropping(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDropping(false);
      if (!dropReady.current) return;
      const paths = [...(e.dataTransfer?.files ?? [])]
        .map((f) => api.pathForFile(f))
        .filter(Boolean);
      void importPaths(paths);
    };
    window.addEventListener("dragenter", over);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", over);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [importPaths]);

  // tray menu + app menu (⌘R sends 'toggle')
  useEffect(
    () =>
      api.onTrayCommand((cmd) => {
        const busy =
          statusRef.current === "recording" || statusRef.current === "paused";
        if (cmd === "stop" || (cmd === "toggle" && busy)) stopRef.current();
        else requestStart();
      }),
    [requestStart],
  );

  // ⌘R lives in the application menu. During first-run setup there is no
  // page or sheet to open: a sheet set then would appear when setup ends.
  const onboarded = !!settings?.onboardedAt;
  useEffect(() => {
    if (!onboarded) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (modalOpen()) return;
      const go: Record<string, () => void> = {
        "1": () => setPage("recording"),
        "2": () => sidebar.current?.focusSearch(),
        "3": () => sidebar.current?.showUpcoming(),
        "4": () => setSheet("models"),
        "5": () => setSheet("recording"),
        ",": () => setSheet("recording"),
        o: () => void importFiles(),
      };
      const run = go[e.key];
      if (!run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onboarded, importFiles]);

  // ⌘M while recording: main takes the key and sends it on
  useEffect(
    () =>
      api.onMarkerKey(() => {
        if (!modalOpen()) addMarker();
      }),
    [addMarker],
  );

  const mergeMeta = useCallback((meta: RecordingMeta) => {
    setRecs(
      (list) =>
        list?.map((r) => (r.id === meta.id ? { ...r, ...meta } : r)) ?? list,
    );
  }, []);

  const rename = useCallback(
    async (id: string, next: string) => {
      const meta = await api.renameRecording(id, next);
      if (meta) mergeMeta(meta);
    },
    [mergeMeta],
  );

  const transcribe = useCallback(
    (id: string, lang?: string) => {
      noteProgress({ recordingId: id, phase: "loading" });
      api.startTranscribe(id, lang);
    },
    [noteProgress],
  );

  const removed = useCallback(
    async (id: string) => {
      const list = await refreshRecs();
      setOpenId((cur) => (cur === id ? (list[0]?.id ?? null) : cur));
    },
    [refreshRecs],
  );

  const plan = useMemo<StepPlan>(() => {
    const online = !!settings && !settings.offlineMode;
    return {
      speakers: !!settings?.diarize && (online || speakerModelReady),
      polish: online && aiAvailable && !!settings?.lintTranscripts,
      summarize: online && aiAvailable && !!settings?.autoSummarize,
    };
  }, [settings, aiAvailable, speakerModelReady]);
  planRef.current = plan;

  if (!settings) return null;

  if (!settings.onboardedAt) {
    return <SetupWizard settings={settings} onChange={setSettings} />;
  }

  const live = recorder.status !== "idle";
  // from a start's click to the recording's end, the switch shows what it records
  const callAudio = recorder.accepted?.callAudio ?? captureSystem;
  const onRecordingPage = page === "recording" || !openRec;

  return (
    <div className={live ? "app live" : "app"}>
      {live && (
        <RecordBar
          recorder={recorder}
          title={title}
          markers={recNotes.markers.length}
          onOpen={() => setPage("recording")}
          onStop={stopRecording}
          onDiscard={discardRecording}
        />
      )}

      <Sidebar
        ref={sidebar}
        settings={settings}
        onSettings={setSettings}
        recs={recs}
        activeId={onRecordingPage ? null : openId}
        onOpen={(id, found) => {
          setOpenId(id);
          setPage("meeting");
          setFind(found ? { ...found, id, n: ++finds.current } : null);
        }}
        onSearchEdit={() => setFind(null)}
        snippets={snippets}
        actions={actions}
        onActionDone={setActionDone}
        progress={txProgress}
        runs={txRuns}
        plan={plan}
        aiJobs={aiJobs}
        onTranscribe={transcribe}
        onRename={rename}
        onRefresh={() => void refreshRecs()}
        onRemoved={removed}
        calendar={calendar}
        onRefreshCalendar={refreshCalendar}
        live={live}
        onNewRecording={requestStart}
        onImport={() => void importFiles()}
        onShowRecording={() => setPage("recording")}
        onRecordEvent={(eventTitle, people) => {
          setTitle(eventTitle);
          setInvitees(people);
          requestStart();
        }}
        onPrepareEvent={(eventTitle, people) => {
          setTitle(eventTitle);
          setInvitees(people);
          setPage("recording");
        }}
        devices={devices}
        micId={micId}
        setMicId={setMicId}
        audio={audio}
        captureSystem={callAudio}
        setCaptureSystem={setCaptureSystem}
        recordScreen={recordScreen}
        setRecordScreen={setRecordScreen}
        onOpenSettings={setSheet}
      />

      <main className="main">
        {importNote && (
          <div
            className={importNote.error ? "import-note error" : "import-note"}
            role={importNote.error ? "alert" : "status"}
          >
            <span>{importNote.text}</span>
            {!importNote.busy && (
              <button
                className="link"
                onClick={() => setImportNote(null)}
                aria-label="Dismiss"
              >
                Dismiss
              </button>
            )}
          </div>
        )}
        <div className="page" hidden={!onRecordingPage}>
          <RecordView
            settings={settings}
            onChange={setSettings}
            recorder={recorder}
            notes={recNotes}
            asks={asks}
            onAsk={askMeeting}
            onCancelAsk={cancelAsk}
            onAskDraft={(id, draft) => setAsks((p) => ({ ...p, [id]: { ...p[id], question: p[id]?.question ?? '', draft } }))}
            ai={aiTool?.choice === toolChoice ? aiTool.status : null}
            devices={devices}
            micId={micId}
            systemId={systemId}
            captureSystem={callAudio}
            recordScreen={recordScreen}
            setRecordScreen={setRecordScreen}
            screenSources={screenSources}
            setScreenSourceId={setScreenSourceId}
            liveScreenId={recorder.accepted?.screenSourceId ?? null}
            screenPermission={screenPermission}
            setMicId={setMicId}
            setSystemId={setSystemId}
            setCaptureSystem={setCaptureSystem}
            title={title}
            setTitle={setTitle}
            error={recError}
            onStart={startRecording}
            onStop={stopRecording}
            onDiscard={discardRecording}
            audio={audio}
            onRefreshAudio={() => api.audioStatus().then(setAudio)}
            onRefreshDevices={enumerate}
            autoStart={autoStart}
            onAutoStarted={() => setAutoStart(false)}
          />
        </div>
        {!onRecordingPage && openRec && (
          <MeetingView
            key={openRec.id}
            rec={openRec}
            job={aiJobs[openRec.id]}
            notice={aiNotices[openRec.id]}
            notesUnsaved={notesAtStop[openRec.id]?.stored === false}
            notesLanding={notesAtStop[openRec.id]?.landing ?? 0}
            progress={txProgress[openRec.id]}
            run={txRuns[openRec.id]}
            plan={plan}
            ticks={ticks}
            onActionDone={(index, text, done) =>
              setActionDone(openRec.id, index, text, done)
            }
            ai={aiTool?.choice === toolChoice ? aiTool.status : null}
            offline={settings.offlineMode}
            ask={asks[openRec.id]}
            onAsk={(question) => askMeeting(openRec.id, question)}
            onCancelAsk={() => cancelAsk(openRec.id)}
            onGenerate={() => runAiJob(openRec.id, "summary")}
            onLint={() => runAiJob(openRec.id, "lint")}
            onRename={(next) => rename(openRec.id, next)}
            all={recs ?? []}
            onOpenCapture={(id) => setOpenId(id)}
            onMetaChanged={mergeMeta}
            onSpeakersRenamed={refreshRecs}
            onTranscribe={() => transcribe(openRec.id)}
            find={find?.id === openRec.id ? find : undefined}
            onSharingChanged={async (show) => {
              await refreshRecs();
              if (show) setOpenId(show);
            }}
          />
        )}
      </main>

      {dropping && (
        <div className="drop-veil" aria-hidden="true">
          <p>Drop audio to import it as a recording</p>
        </div>
      )}

      {sheet && (
        <SettingsSheet
          group={sheet}
          onGroup={setSheet}
          onClose={() => setSheet(null)}
          settings={settings}
          onChange={setSettings}
          devices={devices}
          micId={micId}
          setMicId={setMicId}
          recordScreen={recordScreen}
          setRecordScreen={setRecordScreen}
          recording={live}
          modelProgress={modelProgress}
          onDownloadModel={downloadModel}
        />
      )}
    </div>
  );
}
