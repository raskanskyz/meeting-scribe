import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import {
  DIARIZE_MODEL,
  type AudioSetupStatus,
  type CalendarResult,
  type RecordingMeta,
  type ScreenSource,
  type Settings,
  type TranscribeProgress,
} from "../../shared/types";
import { useRecorder } from "./hooks/useRecorder";
import RecordView from "./views/RecordView";
import MeetingView from "./views/MeetingView";
import SettingsSheet, { type SettingsGroup } from "./views/SettingsSheet";
import SetupWizard from "./views/SetupWizard";
import Sidebar, { type SidebarHandle } from "./components/Sidebar";
import RecordBar from "./components/RecordBar";
import type { AiJobType, AiNotice } from "./aiJobs";
import type { StepPlan } from "./steps";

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
  const [snippets, setSnippets] = useState<Record<string, string>>({});
  const [calendar, setCalendar] = useState<CalendarResult | null>(null);
  const [sheet, setSheet] = useState<SettingsGroup | null>(null);
  const sidebar = useRef<SidebarHandle>(null);

  // recorder + device selection live here (not in RecordView) so recording
  // keeps working while a meeting is open and can be driven from the tray menu
  const recorder = useRecorder();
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
  // what the in-flight recording was started with; null = no screen video
  const [liveScreenId, setLiveScreenId] = useState<string | null>(null);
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

  // a start requested from outside the recording page (list button, toast,
  // tray, ⌘R) - the page picks it up and runs its normal flow, screen picker
  // included
  const [autoStart, setAutoStart] = useState(false);
  // meeting-scribe://record: starts straight away, no source picker
  const [linkStart, setLinkStart] = useState(false);
  const [screenSourcesLoaded, setScreenSourcesLoaded] = useState(false);
  // bumped when the saved meetings changed on disk, so the list is read again
  const [libEpoch, setLibEpoch] = useState(0);

  // AI jobs (summary/polish) live here, not in the meeting page, so opening
  // another meeting doesn't lose the in-progress state or the result
  const [aiJobs, setAiJobs] = useState<Record<string, AiJobType | undefined>>(
    {},
  );
  const [aiNotices, setAiNotices] = useState<
    Record<string, AiNotice | undefined>
  >({});
  const activeAi = useRef<Set<string>>(new Set());

  // which optional steps a job will run, for the four-step progress
  const [aiAvailable, setAiAvailable] = useState(false);
  const [speakerModelReady, setSpeakerModelReady] = useState(false);

  const openRec = recs?.find((r) => r.id === openId) ?? null;

  const pickedFirst = useRef(false);
  // the newest read wins: an older one can come back after the folder changed
  const listRead = useRef(0);
  const refreshRecs = useCallback(async () => {
    const read = ++listRead.current;
    const list = await api.listRecordings();
    if (read === listRead.current) setRecs(list);
    return list;
  }, []);

  // the list is always on screen, so it follows the recordings folder the
  // moment Settings changes it; another folder starts at its newest meeting
  const recordingsDir = settings?.recordingsDir;
  const listedDir = useRef(recordingsDir);
  useEffect(() => {
    if (listedDir.current !== undefined && listedDir.current !== recordingsDir) {
      pickedFirst.current = false;
      setRecs(null);
    }
    listedDir.current = recordingsDir;
    void refreshRecs();
  }, [refreshRecs, libEpoch, recordingsDir]);

  // the first screen opens the newest meeting that can be read
  useEffect(() => {
    if (!recs || pickedFirst.current) return;
    pickedFirst.current = true;
    const first = recs.find((r) => r.hasTranscript) ?? recs[0];
    if (first) setOpenId(first.id);
  }, [recs]);

  // list rows show the first sentence of each summary; a summary is read once
  // and again after the job that rewrites it
  const snippetsRead = useRef<Set<string>>(new Set());
  const [snippetEpoch, setSnippetEpoch] = useState(0);
  const rereadSnippet = useCallback((id: string) => {
    snippetsRead.current.delete(id);
    setSnippetEpoch((n) => n + 1);
  }, []);
  useEffect(() => {
    const todo = (recs ?? []).filter(
      (r) => r.hasTranscript && !snippetsRead.current.has(r.id),
    );
    todo.forEach((r) => snippetsRead.current.add(r.id));
    void (async () => {
      for (const r of todo) {
        const summary = await api.getSummary(r.id);
        const text = summary ? firstSentence(summary.executiveSummary) : "";
        setSnippets((prev) =>
          (prev[r.id] ?? "") === text ? prev : { ...prev, [r.id]: text },
        );
      }
    })();
  }, [recs, snippetEpoch]);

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

  useEffect(() => {
    api.getSettings().then(setSettings);
  }, []);

  // re-read on settings changes: switching capture mode changes what's required
  useEffect(() => {
    api.audioStatus().then(setAudio);
  }, [settings?.systemCapture, settings?.outputDevice]);

  // Settings re-detects the tools on its own (Check again, or coming back
  // from an install), so the answer is read again when the sheet closes and
  // when the window regains focus
  const sheetOpen = sheet !== null;
  useEffect(() => {
    const read = () =>
      api.providerStatus().then((s) => setAiAvailable(s.available));
    void read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [
    settings?.provider,
    settings?.claudeBinary,
    settings?.codexBinary,
    sheetOpen,
  ]);

  useEffect(() => {
    const read = () =>
      api
        .downloadedModels()
        .then((list) => setSpeakerModelReady(list.includes(DIARIZE_MODEL)));
    void read();
    return api.onModelProgress((p) => {
      if (p.done && !p.error) void read();
    });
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
        // progress events don't carry the phase, so merge them into the last one
        setTxProgress((prev) => ({
          ...prev,
          [p.recordingId]: p.phase ? p : { ...prev[p.recordingId], ...p },
        }));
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
    [rereadSnippet],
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
      setLiveScreenId(screenSrc);
      try {
        await recorder.start(
          micId,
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
    const id = await recorder.stop(title, invitees);
    // main starts transcribing the moment a recording is saved, but its first
    // progress event waits for the transcriber to launch; without this the
    // page would offer Transcribe for a job that is already running
    setTxProgress((prev) =>
      prev[id] ? prev : { ...prev, [id]: { recordingId: id, phase: "loading" } },
    );
    setTitle("");
    setInvitees([]);
    await refreshRecs();
    setOpenId(id);
    setPage("meeting");
  }, [recorder, title, invitees, refreshRecs]);

  const discardRecording = useCallback(async () => {
    if (recorder.status !== "recording" && recorder.status !== "paused") return;
    const ok = await api.confirmDialog({
      message: "Discard this recording?",
      detail: "The audio captured so far will be permanently deleted.",
      confirmLabel: "Discard",
    });
    if (!ok) return;
    await recorder.discard();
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

  // every start outside the recording page goes through that page's own Start
  // flow, so the screen picker is never skipped
  const requestStart = useCallback(() => {
    setPage("recording");
    setAutoStart(true);
  }, []);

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
          if (p.skipPicker) setLinkStart(true);
          else setAutoStart(true);
        }
      }),
    [],
  );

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
      const go: Record<string, () => void> = {
        "1": () => setPage("recording"),
        "2": () => sidebar.current?.focusSearch(),
        "3": () => sidebar.current?.showUpcoming(),
        "4": () => setSheet("models"),
        "5": () => setSheet("recording"),
        ",": () => setSheet("recording"),
      };
      const run = go[e.key];
      if (!run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onboarded]);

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

  const transcribe = useCallback((id: string, lang?: string) => {
    setTxProgress((prev) => ({
      ...prev,
      [id]: { recordingId: id, phase: "loading" },
    }));
    api.startTranscribe(id, lang);
  }, []);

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

  if (!settings) return null;

  if (!settings.onboardedAt) {
    return <SetupWizard settings={settings} onChange={setSettings} />;
  }

  const live = recorder.status !== "idle";
  const onRecordingPage = page === "recording" || !openRec;

  return (
    <div className={live ? "app live" : "app"}>
      {live && (
        <RecordBar
          recorder={recorder}
          title={title}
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
        onOpen={(id) => {
          setOpenId(id);
          setPage("meeting");
        }}
        snippets={snippets}
        progress={txProgress}
        aiJobs={aiJobs}
        plan={plan}
        onTranscribe={transcribe}
        onRename={rename}
        onRemoved={removed}
        calendar={calendar}
        onRefreshCalendar={refreshCalendar}
        live={live}
        onNewRecording={requestStart}
        onShowRecording={() => setPage("recording")}
        onRecordEvent={(eventTitle, people) => {
          setTitle(eventTitle);
          setInvitees(people);
          requestStart();
        }}
        devices={devices}
        micId={micId}
        setMicId={setMicId}
        audio={audio}
        captureSystem={captureSystem}
        setCaptureSystem={setCaptureSystem}
        recordScreen={recordScreen}
        setRecordScreen={setRecordScreen}
        onOpenSettings={setSheet}
      />

      <main className="main">
        <div className="page" hidden={!onRecordingPage}>
          <RecordView
            settings={settings}
            onChange={setSettings}
            recorder={recorder}
            devices={devices}
            micId={micId}
            systemId={systemId}
            captureSystem={captureSystem}
            recordScreen={recordScreen}
            setRecordScreen={setRecordScreen}
            screenSources={screenSources}
            setScreenSourceId={setScreenSourceId}
            liveScreenId={liveScreenId}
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
            progress={txProgress[openRec.id]}
            plan={plan}
            onGenerate={() => runAiJob(openRec.id, "summary")}
            onLint={() => runAiJob(openRec.id, "lint")}
            onRename={(next) => rename(openRec.id, next)}
            onMetaChanged={mergeMeta}
            onSpeakersRenamed={refreshRecs}
            onTranscribe={() => transcribe(openRec.id)}
          />
        )}
      </main>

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
        />
      )}
    </div>
  );
}
