import { contextBridge, ipcRenderer, webUtils } from "electron";
import type {
  AskResult,
  AskTurn,
  AudioSetupStatus,
  CalendarResult,
  ProviderInfo,
  ProviderStatus,
  ProviderTestResult,
  DownloadProgress,
  FinishResult,
  KeptFolder,
  FileTrack,
  HfValidation,
  IngestResult,
  LintResult,
  MeetingNotes,
  MeetingSummary,
  PhonePairing,
  PhoneStatus,
  RecordingMeta,
  ScreenSourcesResult,
  Settings,
  StoreConfig,
  StoreKeys,
  StoreRole,
  StoreState,
  StoreTestResult,
  ReidentifyResult,
  ShareResult,
  ShareState,
  SharingMode,
  SpeakerInfo,
  SummaryResult,
  SystemCaptureMode,
  TranscribeProgress,
  TranscriptSegment,
} from "../shared/types";
import type { TranscriptMatch } from "../shared/search";

const api = {
  getSettings: (): Promise<Settings> => ipcRenderer.invoke("settings:get"),
  voiceprintNames: (): Promise<string[]> => ipcRenderer.invoke("voiceprints:names"),
  setSettings: (patch: Partial<Settings>): Promise<Settings> =>
    ipcRenderer.invoke("settings:set", patch),
  storeState: (): Promise<StoreState> => ipcRenderer.invoke("store:state"),
  storeSave: (
    config: Omit<StoreConfig, "id"> & { id?: string },
    keys?: StoreKeys,
  ): Promise<StoreState> => ipcRenderer.invoke("store:save", config, keys),
  storeRemove: (id: string): Promise<StoreState> =>
    ipcRenderer.invoke("store:remove", id),
  storeAssign: (role: StoreRole, id: string): Promise<StoreState> =>
    ipcRenderer.invoke("store:assign", role, id),
  storeTest: (
    config: StoreConfig,
    keys?: StoreKeys,
    role?: StoreRole,
  ): Promise<StoreTestResult> => ipcRenderer.invoke("store:test", config, keys, role),
  pickFolder: (): Promise<string | null> =>
    ipcRenderer.invoke("dialog:pickFolder"),
  confirmDialog: (opts: {
    message: string;
    detail?: string;
    confirmLabel?: string;
  }): Promise<boolean> => ipcRenderer.invoke("dialog:confirm", opts),
  installBlackhole: (): Promise<{ ok: boolean; message?: string }> =>
    ipcRenderer.invoke("blackhole:install"),
  /** used by the reminder toast window only */
  toastAction: (action: string): void =>
    ipcRenderer.send("toast:action", action),
  getVolume: (): Promise<number | null> => ipcRenderer.invoke("volume:get"),
  setVolume: (v: number): Promise<void> => ipcRenderer.invoke("volume:set", v),
  copyText: (text: string): Promise<void> =>
    ipcRenderer.invoke("clipboard:write", text),
  /** transcript.md's format plus the summary, or null if not transcribed */
  transcriptMarkdown: (id: string): Promise<string | null> =>
    ipcRenderer.invoke("transcript:markdown", id),
  audioStatus: (): Promise<AudioSetupStatus> =>
    ipcRenderer.invoke("audio:status"),
  audioEnsure: (rebuild?: boolean): Promise<AudioSetupStatus> =>
    ipcRenderer.invoke("audio:ensure", rebuild),
  validateHfToken: (token: string): Promise<HfValidation> =>
    ipcRenderer.invoke("hf:validate", token),
  recordingMenu: (opts: {
    canTranscribe: boolean;
    hasTranscript: boolean;
    currentLang: string;
    languages: { code: string; label: string }[];
  }): Promise<string | null> => ipcRenderer.invoke("menu:recording", opts),

  upcomingMeetings: (hours?: number): Promise<CalendarResult> =>
    ipcRenderer.invoke("calendar:upcoming", hours),
  openCalendarPrivacy: (): Promise<void> =>
    ipcRenderer.invoke("calendar:openPrivacySettings"),
  openExternal: (url: string): Promise<void> =>
    ipcRenderer.invoke("shell:openExternal", url),
  screenSources: (withThumbs?: boolean): Promise<ScreenSourcesResult> =>
    ipcRenderer.invoke("screen:sources", withThumbs),
  openScreenPrivacy: (): Promise<void> =>
    ipcRenderer.invoke("screen:openPrivacySettings"),
  /** same pane - macOS 15 renamed it "Screen & System Audio Recording" */
  openScreenRecordingPrivacy: (): Promise<void> =>
    ipcRenderer.invoke("screen:openPrivacySettings"),

  recBegin: (): Promise<{
    id: string;
    mode: SystemCaptureMode;
  }> => ipcRenderer.invoke("rec:begin"),
  recAppend: (id: string, track: FileTrack, data: ArrayBuffer): Promise<void> =>
    ipcRenderer.invoke("rec:append", id, track, data),
  recFinish: (
    id: string,
    meta: Omit<RecordingMeta, "id" | "hasTranscript">,
  ): Promise<FinishResult> => ipcRenderer.invoke("rec:finish", id, meta),
  recAbort: (id: string): Promise<KeptFolder | null> =>
    ipcRenderer.invoke("rec:abort", id),
  /** store what the open recording has typed and flagged so far; null once it
   *  has ended. The answer names the stills that are on disk */
  recNotes: (id: string, doc: MeetingNotes): Promise<MeetingNotes | null> =>
    ipcRenderer.invoke("rec:notes", id, doc),
  /** store one marker's still (a JPEG); resolves with its file name, or null
   *  when it was refused or the recording has ended */
  recStill: (
    id: string,
    markerId: number,
    jpeg: ArrayBuffer,
  ): Promise<string | null> =>
    ipcRenderer.invoke("rec:still", id, markerId, jpeg),
  getNotes: (id: string): Promise<MeetingNotes> =>
    ipcRenderer.invoke("notes:get", id),
  /** tell the tray whether the call audio has gone silent mid-recording */
  recCallSilent: (silent: boolean): Promise<void> =>
    ipcRenderer.invoke("rec:callSilent", silent),
  onMeetingReminder: (
    cb: (p: {
      title: string;
      invitees: string[];
      start?: boolean;
      skipPicker?: boolean;
    }) => void,
  ): (() => void) => {
    const fn = (
      _e: unknown,
      p: {
      title: string;
      invitees: string[];
      start?: boolean;
      skipPicker?: boolean;
    },
    ) => cb(p);
    ipcRenderer.on("notify:meeting", fn);
    // tells main a queued meeting-scribe:// link can be delivered: sending it
    // from did-finish-load could beat this subscription
    ipcRenderer.send("renderer:ready");
    return () => ipcRenderer.removeListener("notify:meeting", fn);
  },

  onTrayCommand: (
    cb: (cmd: "start" | "stop" | "toggle") => void,
  ): (() => void) => {
    const fn = (_e: unknown, cmd: "start" | "stop" | "toggle") => cb(cmd);
    ipcRenderer.on("tray:command", fn);
    return () => ipcRenderer.removeListener("tray:command", fn);
  },

  /** ⌘M was pressed while a recording is open */
  onMarkerKey: (cb: () => void): (() => void) => {
    const fn = () => cb();
    ipcRenderer.on("rec:markerKey", fn);
    return () => ipcRenderer.removeListener("rec:markerKey", fn);
  },

  /** the audio files the person picks in the system dialog; [] when cancelled */
  pickAudio: (): Promise<string[]> => ipcRenderer.invoke("audio:pick"),
  /** turn outside audio files into recordings, one result per file */
  importAudio: (paths: string[]): Promise<IngestResult[]> =>
    ipcRenderer.invoke("audio:import", paths),
  /** the path of a file dropped on the window (File.path is gone from Electron) */
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
  listRecordings: (): Promise<RecordingMeta[]> =>
    ipcRenderer.invoke("recordings:list"),
  deleteRecording: (id: string): Promise<void> =>
    ipcRenderer.invoke("recordings:delete", id),
  revealRecording: (id: string): Promise<void> =>
    ipcRenderer.invoke("recordings:reveal", id),
  /** absolute folder holding the transcript/summary, or null if missing */
  recordingFolder: (id: string): Promise<string | null> =>
    ipcRenderer.invoke("recordings:folder", id),
  renameRecording: (id: string, title: string): Promise<RecordingMeta | null> =>
    ipcRenderer.invoke("recordings:rename", id, title),
  readTranscript: (id: string): Promise<string | null> =>
    ipcRenderer.invoke("transcript:read", id),
  getTranscriptSegments: (id: string): Promise<TranscriptSegment[]> =>
    ipcRenderer.invoke("transcript:segments", id),
  /** the meetings a phrase was said in, each with its first matching lines;
   *  `opened` are the meetings whose lines are all wanted */
  searchTranscripts: (
    query: string,
    opened: string[] = [],
  ): Promise<TranscriptMatch[]> =>
    ipcRenderer.invoke("transcripts:search", query, opened),

  providerStatus: (): Promise<ProviderStatus & { name: string }> =>
    ipcRenderer.invoke("provider:status"),
  listProviders: (refresh = false): Promise<ProviderInfo[]> =>
    ipcRenderer.invoke("provider:list", refresh),
  testProvider: (): Promise<ProviderTestResult> =>
    ipcRenderer.invoke("provider:test"),
  lintTranscript: (id: string): Promise<LintResult> =>
    ipcRenderer.invoke("transcript:lint", id),
  getSummary: (id: string): Promise<MeetingSummary | null> =>
    ipcRenderer.invoke("summary:get", id),
  generateSummary: (id: string): Promise<SummaryResult> =>
    ipcRenderer.invoke("summary:generate", id),
  /** tick the action item showing `text` at `index` off, or open it again;
   *  resolves to the summary as saved now */
  setActionDone: (
    id: string,
    index: number,
    text: string,
    done: boolean,
  ): Promise<MeetingSummary | null> =>
    ipcRenderer.invoke("summary:actionDone", id, index, text, done),
  /** one question about one meeting, answered from its transcript, notes and markers */
  askMeeting: (id: string, question: string, recording?: { title: string; elapsed: number }): Promise<AskResult> =>
    ipcRenderer.invoke("ask:question", id, question, recording),
  askHistory: (id: string): Promise<AskTurn[]> => ipcRenderer.invoke("ask:history", id),
  liveAskStatus: (id: string): Promise<string | null> => ipcRenderer.invoke("ask:liveStatus", id),
  cancelAsk: (id: string): Promise<void> => ipcRenderer.invoke("ask:cancel", id),
  askBusy: (id: string): Promise<boolean> => ipcRenderer.invoke("ask:busy", id),

  getSpeakers: (id: string): Promise<SpeakerInfo[]> =>
    ipcRenderer.invoke("speakers:get", id),
  renameSpeaker: (
    id: string,
    cluster: string,
    name: string,
  ): Promise<SpeakerInfo[] | null> =>
    ipcRenderer.invoke("speakers:rename", id, cluster, name),

  reidentifySpeakers: (id: string): Promise<ReidentifyResult> =>
    ipcRenderer.invoke("speakers:reidentify", id),

  startTranscribe: (id: string, language?: string): Promise<number> =>
    ipcRenderer.invoke("transcribe:start", id, language),
  onTranscribeProgress: (cb: (p: TranscribeProgress) => void): (() => void) => {
    const fn = (_e: unknown, p: TranscribeProgress) => cb(p);
    ipcRenderer.on("transcribe:progress", fn);
    return () => ipcRenderer.removeListener("transcribe:progress", fn);
  },

  agentStatus: (): Promise<{ installed: boolean }> => ipcRenderer.invoke("agent:status"),
  /** writes the meeting-scribe-query command and its Claude Code skill */
  agentInstall: (): Promise<{ installed: boolean; command: string; skill: string }> =>
    ipcRenderer.invoke("agent:install"),

  phoneStatus: (): Promise<PhoneStatus> => ipcRenderer.invoke("phone:status"),
  /** a new pairing code; the window is kept out of screen capture while it shows */
  phonePair: (): Promise<PhonePairing> => ipcRenderer.invoke("phone:pair"),
  /** the code is off the screen: capture protection returns to Settings' choice */
  phonePairHidden: (): Promise<void> => ipcRenderer.invoke("phone:pairHidden"),
  phoneUnpair: (id: string): Promise<void> => ipcRenderer.invoke("phone:unpair", id),
  phoneSetPickup: (on: boolean): Promise<void> =>
    ipcRenderer.invoke("phone:setPickup", on),
  phoneSaveAwayRoute: (id: string, keys: StoreKeys): Promise<void> =>
    ipcRenderer.invoke("phone:saveAwayRoute", id, keys),
  phoneDisableAwayRoute: (): Promise<void> => ipcRenderer.invoke("phone:disableAwayRoute"),
  /** a phone was paired, unpaired or heard from */
  onPhoneChanged: (cb: () => void): (() => void) => {
    const fn = () => cb();
    ipcRenderer.on("phone:changed", fn);
    return () => ipcRenderer.removeListener("phone:changed", fn);
  },
  /** a recording arrived from a phone or from Downloads */
  onPhoneRecording: (cb: (r: { id: string }) => void): (() => void) => {
    const fn = (_e: unknown, r: { id: string }) => cb(r);
    ipcRenderer.on("phone:recording", fn);
    return () => ipcRenderer.removeListener("phone:recording", fn);
  },

  downloadedModels: (): Promise<string[]> =>
    ipcRenderer.invoke("models:downloaded"),
  downloadModel: (repo: string): Promise<number> =>
    ipcRenderer.invoke("models:download", repo),
  /** what the share control on a meeting page shows */
  shareState: (id: string): Promise<ShareState> =>
    ipcRenderer.invoke("share:state", id),
  /** Local, Both or Shared; resolves to the meeting to show afterwards */
  shareSet: (id: string, mode: SharingMode): Promise<ShareResult> =>
    ipcRenderer.invoke("share:set", id, mode),
  /** answer Same meeting? for two recordings */
  answerSameMeeting: (a: string, b: string, yes: boolean): Promise<void> =>
    ipcRenderer.invoke("links:answer", a, b, yes),
  /** a local recording made from a meeting in the shared library */
  saveLibraryCopy: (id: string): Promise<RecordingMeta> =>
    ipcRenderer.invoke("library:saveCopy", id),
  /** read the whole library now; resolves to why that failed, or null */
  refreshLibrary: (): Promise<string | null> =>
    ipcRenderer.invoke("library:refresh"),
  libraryError: (): Promise<string | null> =>
    ipcRenderer.invoke("library:error"),
  onLibraryChanged: (cb: () => void): (() => void) => {
    const fn = () => cb();
    ipcRenderer.on("library:changed", fn);
    return () => ipcRenderer.removeListener("library:changed", fn);
  },
  onModelProgress: (cb: (p: DownloadProgress) => void): (() => void) => {
    const fn = (_e: unknown, p: DownloadProgress) => cb(p);
    ipcRenderer.on("models:progress", fn);
    return () => ipcRenderer.removeListener("models:progress", fn);
  },
};

export type Api = typeof api;
contextBridge.exposeInMainWorld("api", api);
