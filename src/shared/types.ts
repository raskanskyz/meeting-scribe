import type { Appearance } from "./appearance";

/** A place that holds the shared layout of docs/store.md. Everything here may
 *  sit in settings.json; the access keys never do (see main/store/secrets.ts). */
export interface StoreConfig {
  id: string;
  /** what the person calls it, shown in Settings */
  name: string;
  /** the closed set of store kinds this version can connect */
  kind: "s3";
  /** https://host[:port] of the S3-compatible API */
  endpoint?: string;
  region?: string;
  bucket?: string;
  /** folder inside the bucket that is the store's root */
  prefix?: string;
  /** bucket in the URL path rather than the host name */
  pathStyle?: boolean;
  /** the library store only: shared meetings also carry their audio. Off by
   *  default; screen video and voiceprints are never shared either way. */
  shareAudio?: boolean;
}

/** The two access keys of a store, as typed into the Connect a store form */
export interface StoreKeys {
  accessKeyId: string;
  secretAccessKey: string;
  /** which address the saved keys were saved for; set by the store registry, never
   *  by the window. Keys are used only while it matches the saved store. */
  target?: string;
}

export type StoreRole = "library" | "away";

/** How the saved access keys are protected on this Mac */
export interface StoreKeyStorage {
  /** none: nothing saved yet; encrypted: Electron safeStorage (macOS Keychain);
   *  user-only: a file only this macOS user can read, used when encryption failed */
  mode: "none" | "encrypted" | "user-only";
  /** a saved file exists but safeStorage could not decrypt it, for example
   *  after reinstalling an unsigned build: the keys must be entered again */
  locked: boolean;
  /** some saved keys have not finished unlocking yet, for example while macOS
   *  asks for the login keychain password; `locked` may change once they do */
  checking: boolean;
}

export interface StoreState {
  stores: (StoreConfig & { hasKeys: boolean })[];
  libraryStore: string;
  awayStore: string;
  keyStorage: StoreKeyStorage;
}

export interface StoreTestResult {
  ok: boolean;
  /** what a person can act on, when ok is false */
  error?: string;
}

export interface Settings {
  recordingsDir: string;
  language: string;
  activeModel: string;
  /** language code -> model repo; unmapped languages and 'auto' use activeModel */
  modelMap: Record<string, string>;
  /** output device auto-selected while recording ('' disables auto-switch) */
  outputDevice: string;
  /** split the meeting track into individual speakers (pyannote diarization) */
  diarize: boolean;
  /** Hugging Face token for the gated pyannote diarization model */
  hfToken: string;
  /** minimum cosine similarity for a voice to match a saved voiceprint (0–1) */
  matchThreshold: number;
  /** enrolled voiceprint name that is the person running this app; always counts as invited
   *  and takes the mic voice no voiceprint claims */
  ownerName: string;
  /** which AI command-line tool does polish and summaries */
  provider: ProviderId;
  /** path to the Claude Code CLI ('' auto-detects from PATH and common installs) */
  claudeBinary: string;
  /** model alias passed to `claude --model` for meeting summaries */
  summaryModel: string;
  /** path to the Codex CLI ('' auto-detects) */
  codexBinary: string;
  /** model passed to `codex exec --model` ('' = the Codex login's default) */
  codexModel: string;
  /** automatically polish new transcripts with the AI provider after transcription */
  lintTranscripts: boolean;
  /** automatically generate a summary with the AI provider after transcription */
  autoSummarize: boolean;
  /** never touch the network: no AI polish/summaries, no model downloads,
   *  sidecars forced to HF_HUB_OFFLINE */
  offlineMode: boolean;
  /** opt-in: polish and summaries also get screenshots from screen.webm (and the
   *  text read from them on-device). Sent to the AI provider when on; never in offline mode */
  screenContext: boolean;
  /** transcribe speech while recording (MLX models, never in Offline mode) so the step
   *  after Stop reuses it; off means the Mac only records until Stop */
  transcribeDuringCall: boolean;
  /** delete the raw track audio once transcript (+ polish/summary, when those
   *  are enabled) is on disk - reclaims space, makes re-transcribing impossible */
  deleteAudioWhenDone: boolean;
  /** ISO timestamp the setup wizard was completed or skipped; '' shows it on launch */
  onboardedAt: string;
  /** exclude the app's windows from screen sharing, recordings and screenshots */
  hideFromCapture: boolean;
  /** how meeting audio is captured; 'auto' prefers loopback when macOS supports it */
  systemCapture: "auto" | "loopback" | "blackhole";
  /** light or dark window; 'system' follows macOS */
  appearance: Appearance;
  /** the theme's line of hex colors; '' or a bad value is Paper */
  theme: string;
  /** the last pasted or surprise theme line, offered as Yours; '' until there is one */
  myTheme: string;
  /** every store the person connected; their keys live in the secrets file, not here */
  stores: StoreConfig[];
  /** id of the store that holds the shared library ('' = none) */
  libraryStore: string;
  /** id of the store a phone uses to reach this Mac when away ('' = none); may differ from libraryStore */
  awayStore: string;
  /** this Mac's writer id in a shared library ('' until sharing creates one) */
  memberId: string;
  /** the name other people see for this Mac's meetings in a shared library */
  memberName: string;
  /** what a new recording is shared as; Offline mode and a missing library
   *  store always make it Local */
  defaultSharing: SharingMode;
}

/** Where a meeting lives: only on this Mac, in the shared library only (the
 *  local folder goes to the Trash after a confirmed publish), or both. */
export type SharingMode = "local" | "shared" | "both";

/** Who recorded a meeting that was read from the shared library */
export interface SharedOrigin {
  /** the Mac that published it */
  writer: string;
  /** the name that Mac's owner chose to be shown under */
  name: string;
  /** published by this Mac, so it can be edited and unshared from here */
  own: boolean;
  rev: number;
}

/** How the call-audio track is captured. `loopback` taps the system audio
 *  directly via ScreenCaptureKit/CATap - no driver, no output switching.
 *  `blackhole` is the legacy virtual-device route, kept for macOS < 14.2. */
export type SystemCaptureMode = "loopback" | "blackhole";

export interface AudioSetupStatus {
  /** a BlackHole output device is installed */
  blackhole: boolean;
  /** the managed Multi-Output Device exists */
  device: boolean;
  deviceName: string;
  /** the existing device actually routes into BlackHole (absent when no device) */
  deviceHasBlackhole?: boolean;
  defaultOutput?: string;
  /** set when this call created (or recreated) the device */
  created?: boolean;
  /** the physical output the device mirrors to */
  pairedWith?: string;
  /** this macOS can tap system audio directly (14.2+) */
  loopbackSupported: boolean;
  /** the capture route in effect, given the setting and what this Mac supports */
  mode: SystemCaptureMode;
  /** system output is muted - loopback taps post-volume, so it would record silence */
  outputMuted?: boolean;
  /** system output volume, 0–1 */
  outputVolume?: number;
  error?: string;
}

export interface HfValidation {
  ok: boolean;
  /** Hugging Face account name once the token itself checks out */
  user?: string;
  stage?: "network" | "token" | "gated";
  message?: string;
}

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
  speaker: string;
  cluster?: string;
}

/** A moment flagged while recording, with what was typed for it. */
export interface Marker {
  id: number;
  /** seconds on the recording's clock - pauses excluded, so the transcript's clock */
  t: number;
  note: string;
  /** the still's file name in the meeting folder. Main sets it once the file
   *  exists; absent when the screen was not being recorded at that moment */
  still?: string;
}

/** what one recording may hold; the page stops at these and main enforces them */
export const NOTES_MAX_CHARS = 20_000;
export const MARKER_NOTE_MAX_CHARS = 300;
export const MARKERS_MAX = 200;
/** the widest a marker's still is saved, in pixels: the recorder scales a
 *  wider screen down to it, and main stores no still wider than it */
export const STILL_MAX_WIDTH = 1280;

/** What was typed and flagged during a recording: notes.json in its folder. */
export interface MeetingNotes {
  notes: string;
  markers: Marker[];
}

export interface ActionItem {
  owner: string | null;
  text: string;
  /** ISO timestamp the item was ticked off; absent while it is open */
  doneAt?: string;
}

export interface MeetingSummary {
  executiveSummary: string;
  actionItems: ActionItem[];
  keyDecisions: string[];
  openQuestions: string[];
  model: string;
  /** AI tool that wrote it; absent on summaries from before providers = Claude Code */
  provider?: string;
  generatedAt: string;
  /** markers whose still had not finished saving when this summary was made,
   *  so it was written without those stills; absent when there were none */
  stillsMissed?: number;
}

export type ProviderId = "claude" | "codex";

export interface ProviderStatus {
  available: boolean;
  path?: string;
  reason?: string;
}

/** a supported AI tool plus whether it was found on this machine */
export interface ProviderInfo extends ProviderStatus {
  id: ProviderId;
  name: string;
  installUrl: string;
}

export interface ProviderTestResult {
  ok: boolean;
  /** the model's reply to the test prompt */
  text?: string;
  error?: string;
}

export interface SummaryResult {
  summary?: MeetingSummary;
  error?: string;
}

export interface LintResult {
  segments?: TranscriptSegment[];
  changed?: number;
  polishedAt?: string;
  error?: string;
  /** batches the AI provider failed on; corrections from the surviving batches still apply */
  failedBatches?: number;
  totalBatches?: number;
}

/** the longest question the Ask field takes, in characters */
export const ASK_MAX_QUESTION_CHARS = 1000;

/** a transcript row an answer points at */
export interface AskCite {
  /** index of the row in the meeting's transcript */
  seg: number;
  /** that row's start in seconds, as the answering tool was shown it */
  start: number;
}

/** a stretch of an answer, then the rows that support it */
export interface AskPart {
  text: string;
  cites: AskCite[];
}

export interface AskAnswer {
  parts: AskPart[];
  /** the AI tool that answered and the model it was asked for */
  provider: string;
  model: string;
  /** Context omitted or an answer that could not be stored. */
  warning?: string;
}

export interface AskTurn {
  question: string;
  answer: AskAnswer;
}

export interface AskResult {
  answer?: AskAnswer;
  error?: string;
}

export type TrackName = "mic" | "system";

/** on-disk recording files: the two audio tracks plus the optional screen video */
export type FileTrack = TrackName | "screen";

export interface ScreenSource {
  id: string;
  name: string;
  kind: "screen" | "window";
  /** data-URL preview, present when the sources were fetched with thumbnails */
  thumbnail?: string;
}

export interface ScreenSourcesResult {
  /** macOS Screen Recording permission: 'granted', 'denied', … */
  status: string;
  sources: ScreenSource[];
}

export interface CalendarAttendee {
  name: string;
  status: string;
}

/** What the meeting list knows about a row's meeting: the captures that were
 *  linked into it and the matches not sure enough to link */
export interface MeetingLink {
  /** the row that stands for the meeting; its Mac does any post-processing */
  primary: string;
  /** every capture of the meeting, primary first */
  ids: string[];
  /** a capture other than the primary is shown inside the meeting, not as a row */
  isPrimary: boolean;
  /** captures of other meetings that may be this one, from text only */
  offers: { id: string; title: string; score: number }[];
  /** unnamed speakers in a capture of this meeting that another capture's recorder may be */
  names: { id: string; cluster: string; speaker: string; name: string; share: number }[];
  /** how many captures the primary's merged transcript was made from; absent when it has none */
  merged?: number;
}

export interface CalendarEvent {
  id: string;
  /** the iCal UID (EventKit's calendarItemExternalIdentifier), shared by every attendee's copy; one per series */
  externalId?: string;
  title: string;
  start: string;
  end: string;
  isAllDay: boolean;
  location?: string;
  notes?: string;
  url?: string;
  videoLink?: string;
  myStatus: string;
  organizer?: string;
  attendees: CalendarAttendee[];
}

export interface CalendarResult {
  /** 'ok' means access is granted; anything else means no events were read */
  status: "ok" | "denied" | "restricted" | "notDetermined" | "error";
  message?: string;
  events: CalendarEvent[];
}

/** where a recording's audio was captured: absent or "mac" is this Mac's own
 *  mic and call audio; the others entered through ingestAudio */
export type RecordingSource = "mac" | "phone" | "import";

/** the sources ingestAudio accepts - anything not captured on this Mac */
export type IngestSource = Exclude<RecordingSource, "mac">;

/**
 * A session folder that still holds audio after its recording ended - a
 * discard could not delete it, or a stop could not save it - with the
 * system's reason, so the person knows where the audio is.
 */
export interface KeptFolder {
  folder: string;
  reason: string;
}

/** what Stop and save ended with: the saved recording, or the folder kept unsaved */
export type FinishResult = { saved: RecordingMeta } | { kept: KeptFolder };

export interface RecordingMeta {
  id: string;
  title: string;
  createdAt: string;
  durationSec: number;
  tracks: TrackName[];
  hasTranscript: boolean;
  attendees?: number;
  speakers?: string[];
  /** attendee names from the calendar event this was recorded from - the
   *  authoritative roster/count when present (diarization only labels turns) */
  invitees?: string[];
  /** 'ok' or the reason speaker identification was skipped */
  diarization?: string;
  /** ISO timestamp of the last AI polish pass; absent = never polished */
  polishedAt?: string;
  /** ISO timestamp the raw track audio was reclaimed; the tracks are gone and
   *  this recording can never be re-transcribed */
  audioDeletedAt?: string;
  /** a screen.webm video exists for this recording (computed, like hasTranscript) */
  hasScreen?: boolean;
  /** the track each whole-track stand-in in `speakers` names, read from
   *  transcript.json when voices were told apart (computed, like hasTranscript) */
  rosterTracks?: Record<string, TrackName>;
  /** absent = captured on this Mac */
  source?: RecordingSource;
  /** the phone that recorded it, when one did */
  device?: string;
  /** identifies one capture so the same one never becomes a second recording */
  captureId?: string;
  /** `cal:<hash>` of the calendar event the capture began in; absent = `cap:<captureId>` */
  meetingKey?: string;
  /** set on list rows only: the other captures of this meeting and what a person may confirm */
  link?: MeetingLink;
  /** ISO (UTC) time the meeting's audio began; createdAt equals it for
   *  ingested audio, so the list sorts by when the meeting happened */
  startedAt?: string;
  /** absent = local */
  sharing?: SharingMode;
  /** id of the library store the meeting was published to */
  sharedTo?: string;
  /** the object name `<date>_<time>_<slug>_<key>` fixed at the first publish,
   *  so a later rename edits the same objects instead of making new ones */
  sharedStem?: string;
  publishedAt?: string;
  publishedRev?: number;
  /** why the last publish did not happen; cleared by the next one that does */
  shareError?: string;
  /** what a new recording will become once it is published: `sharing` stays
   *  Local until the library has it, so the control never claims more */
  shareIntent?: SharingMode;
  /** an edit that has not reached the library yet; the next poll sends it */
  sharePending?: boolean;
  /** set on rows read from the library, never written to a meeting folder */
  sharedFrom?: SharedOrigin;
  /** a local copy made from someone's shared meeting */
  copiedFrom?: { writer: string; name: string; stem: string };
}

/** The result of changing how a meeting is shared */
export interface ShareResult {
  /** the meeting to show now; it changes when the local folder goes to the Trash or comes back */
  id: string;
  state: ShareState;
}

/** What the share control on a meeting page shows */
export interface ShareState {
  mode: SharingMode;
  /** a person can pick Both or Shared now */
  canShare: boolean;
  /** why the control is disabled, when canShare is false and the meeting is local */
  reason?: string;
  /** the library store's Also share audio switch */
  shareAudio: boolean;
  publishedAt?: string;
  publishedRev?: number;
  error?: string;
  /** a new recording waiting for its automatic share; any choice made by hand cancels it */
  intent?: SharingMode;
  /** the meeting exists only in the library (shared without a local copy) */
  libraryOnly: boolean;
  /** this Mac recorded it, so it may edit and unshare it */
  own: boolean;
  /** the name shown for the recorder of a meeting someone else shared */
  recorder?: string;
}

/** What ingesting one outside audio file did, for the window to report. */
export interface IngestResult {
  file: string;
  /** the recording the file became (or already was) */
  id?: string;
  /** this capture had been ingested before; nothing new was created */
  duplicate?: boolean;
  error?: string;
}

export interface PhoneAwayRoute {
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  pathStyle: boolean;
  accessKeyId: string;
  secretAccessKey: string;
}

/** What Settings, Phone shows about phones paired with this Mac. */
export interface PhoneStatus {
  /** the receiver accepts connections from phones */
  listening: boolean;
  port: number | null;
  /** why the receiver could not start, in words for the person */
  error: string | null;
  /** macOS's firewall answer for this app; "blocked" means Don't Allow was chosen */
  firewall: "permitted" | "blocked" | "unknown";
  devices: PhoneDeviceInfo[];
  pickup: { enabled: boolean; folder: string };
  unknownInboxDevices: string[];
  inboxError: string | null;
}

export interface PhoneDeviceInfo {
  id: string;
  name: string;
  /** false until the phone has contacted this Mac with its code */
  paired: boolean;
  lastSeenAt: string | null;
}

/** A pairing code to show: scanned from `svg` or typed from `text`. */
export interface PhonePairing {
  text: string;
  svg: string;
  deviceId: string;
}

/** Outcome of re-naming a saved meeting's speakers; `meta` is the updated sidecar meta */
export interface ReidentifyResult {
  changed: boolean;
  meta: RecordingMeta | null;
  error?: string;
}

export interface SpeakerInfo {
  cluster: string;
  name: string;
  /** true when the name came from the voiceprint registry or a manual rename */
  matched: boolean;
}

export type Engine = "faster-whisper" | "mlx";

export interface ModelInfo {
  repo: string;
  label: string;
  detail: string;
  sizeGb: number;
  recommended?: boolean;
  /** which runtime the model runs on; absent = faster-whisper (CPU, batch) */
  engine?: Engine;
}

export interface TranscribeProgress {
  recordingId: string;
  phase:
    | "downloading"
    | "loading"
    | "transcribing"
    | "diarizing"
    | "merging"
    | "linting"
    | "summarizing"
    | "done"
    | "error";
  track?: TrackName | "diarize";
  pct?: number;
  message?: string;
}

export interface DownloadProgress {
  errorDetails?: string;
  repo: string;
  pct: number;
  done: boolean;
  error?: string;
}

/** Nemotron speaker model: fetched by diarize-sidecar, keyed like a repo for models:progress */
export const DIARIZE_MODEL = "FluidInference/nemotron-3-diarization-coreml";

export const CURATED_MODELS: ModelInfo[] = [
  {
    repo: "mlx-community/ivrit-ai-whisper-large-v3-turbo-mlx",
    label: "ivrit.ai large-v3-turbo (Apple GPU)",
    detail: "Hebrew fine-tune, Apple GPU - transcribe after the meeting",
    sizeGb: 1.5,
    engine: "mlx",
    recommended: true,
  },
  {
    repo: "mlx-community/whisper-large-v3-turbo",
    label: "Whisper large-v3-turbo (Apple GPU, English)",
    detail:
      "Vanilla multilingual, Apple GPU - transcribe English meetings after recording",
    sizeGb: 1.6,
    engine: "mlx",
  },
  {
    repo: "ivrit-ai/whisper-large-v3-turbo-ct2",
    label: "ivrit.ai large-v3-turbo (CPU)",
    detail: "Hebrew fine-tune, CPU, transcribe after the meeting",
    sizeGb: 1.6,
  },
  {
    repo: "ivrit-ai/whisper-large-v3-ct2",
    label: "ivrit.ai large-v3",
    detail: "Hebrew fine-tune, most accurate, ~2x slower",
    sizeGb: 3.1,
  },
  {
    repo: "Systran/faster-whisper-large-v3",
    label: "Whisper large-v3",
    detail: "Vanilla multilingual (non-Hebrew meetings)",
    sizeGb: 3.1,
  },
  {
    repo: "Systran/faster-whisper-small",
    label: "Whisper small",
    detail: "Fast drafts, low accuracy on Hebrew",
    sizeGb: 0.5,
  },
];

/** Engine a model runs on. MLX models (Apple GPU) end in `-mlx`; all
 *  others are faster-whisper (CPU, batch). Falls back to the curated entry. */
export function modelEngine(repo: string): Engine {
  const known = CURATED_MODELS.find((m) => m.repo === repo);
  if (known?.engine) return known.engine;
  return /-mlx$/.test(repo) ? "mlx" : "faster-whisper";
}
