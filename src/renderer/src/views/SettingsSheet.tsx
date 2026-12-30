import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { api } from "../api";
import AgentAccessSettings from "../components/AgentAccessSettings";
import ConnectStoreForm from "../components/ConnectStoreForm";
import DownloadError from "../components/DownloadError";
import PhoneSettings from "../components/PhoneSettings";
import ProviderPicker from "../components/ProviderPicker";
import ThemeColors from "../components/ThemeColors";
import Toggle from "../components/Toggle";
import { useModalFocus } from "../modalFocus";
import type { Appearance } from "../../../shared/appearance";
import {
  CURATED_MODELS,
  type AudioSetupStatus,
  type DownloadProgress,
  type Settings,
  type StoreState,
} from "../../../shared/types";

export type SettingsGroup =
  | "recording"
  | "speakers"
  | "ai"
  | "privacy"
  | "library"
  | "storage"
  | "phone"
  | "models"
  | "appearance";

const GROUPS: { id: SettingsGroup; label: string }[] = [
  { id: "recording", label: "Recording" },
  { id: "speakers", label: "Speakers" },
  { id: "ai", label: "Polish and summaries" },
  { id: "privacy", label: "Privacy" },
  { id: "library", label: "Shared library" },
  { id: "storage", label: "Storage" },
  { id: "phone", label: "Phone" },
  { id: "models", label: "Transcription models" },
  { id: "appearance", label: "Appearance" },
];

const THEMES: { id: Appearance; label: string; detail: string }[] = [
  { id: "system", label: "Match macOS", detail: "Light or dark with the system" },
  { id: "light", label: "Light", detail: "Always light" },
  { id: "dark", label: "Dark", detail: "Always dark" },
];

interface Props {
  group: SettingsGroup;
  onGroup: (g: SettingsGroup) => void;
  onClose: () => void;
  settings: Settings;
  onChange: (s: Settings) => void;
  devices: MediaDeviceInfo[];
  micId: string;
  setMicId: (id: string) => void;
  recordScreen: boolean;
  setRecordScreen: (v: boolean) => void;
  /** a recording is running: its microphone cannot change under it */
  recording: boolean;
  /** each model download's progress or error, kept by App across this sheet
   *  closing and opening again */
  modelProgress: Record<string, DownloadProgress>;
  onDownloadModel: (repo: string) => void;
}

export default function SettingsSheet({
  group,
  onGroup,
  onClose,
  settings,
  onChange,
  devices,
  micId,
  setMicId,
  recordScreen,
  setRecordScreen,
  recording,
  modelProgress,
  onDownloadModel,
}: Props) {
  const [downloaded, setDownloaded] = useState<string[]>([]);
  const [newLang, setNewLang] = useState("");
  const [audioNote, setAudioNote] = useState("");
  // transient "Saved" tick so silent onBlur saves are visible
  const [saved, setSaved] = useState(false);
  const savedTimer = useRef<number | undefined>(undefined);
  const [audio, setAudio] = useState<AudioSetupStatus | null>(null);
  const [voices, setVoices] = useState<string[]>([]);
  const [stores, setStores] = useState<StoreState | null>(null);
  const libraryConfig = stores?.stores.find((s) => s.id === stores.libraryStore);
  const [memberName, setMemberName] = useState(settings.memberName);
  // the id being edited, "new" for a store being connected, null for neither
  const [editing, setEditing] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  useModalFocus(sheet);

  const refreshModels = () => api.downloadedModels().then(setDownloaded);
  useEffect(() => {
    refreshModels();
    api.voiceprintNames().then(setVoices);
    return () => clearTimeout(savedTimer.current);
  }, []);

  useEffect(
    () =>
      api.onModelProgress((p) => {
        if (p.done && !p.error) refreshModels();
      }),
    [],
  );

  useEffect(() => {
    // read only when the group is opened, so an app with no store never asks the Keychain
    if (group === "library") api.storeState().then(setStores);
  }, [group]);

  // keys still unlocking (macOS may be asking for the login keychain password):
  // ask again until they are, so a lock found late is shown
  const unlocking = stores?.keyStorage.checking === true;
  useEffect(() => {
    if (!unlocking || group !== "library") return;
    const t = setTimeout(() => api.storeState().then(setStores), 1500);
    return () => clearTimeout(t);
  }, [unlocking, group, stores]);

  useEffect(() => {
    api.audioStatus().then(setAudio);
  }, [settings.systemCapture]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // text fields save on blur, and closing unmounts them without one
      (document.activeElement as HTMLElement | null)?.blur();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    body.current?.scrollTo({ top: 0 });
  }, [group]);

  const save = async (patch: Partial<Settings>) => {
    onChange(await api.setSettings(patch));
    setSaved(true);
    clearTimeout(savedTimer.current);
    savedTimer.current = window.setTimeout(() => setSaved(false), 1800);
  };

  const pickFolder = async () => {
    const dir = await api.pickFolder();
    if (dir) save({ recordingsDir: dir });
  };

  const addMapping = () => {
    const lang = newLang.trim().toLowerCase();
    if (
      !lang ||
      lang === "auto" ||
      settings.modelMap[lang] ||
      !downloaded.length
    )
      return;
    save({ modelMap: { ...settings.modelMap, [lang]: downloaded[0] } });
    setNewLang("");
  };

  const removeMapping = (lang: string) => {
    const { [lang]: _, ...rest } = settings.modelMap;
    save({ modelMap: rest });
  };

  const title = GROUPS.find((g) => g.id === group)!.label;

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="sheet"
        ref={sheet}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onClick={(e) => e.stopPropagation()}
      >
        <nav className="sheet-nav" aria-label="Settings groups">
          <p className="sec-h">Settings</p>
          {GROUPS.map((g) => (
            <button
              key={g.id}
              className={g.id === group ? "on" : undefined}
              aria-current={g.id === group ? "page" : undefined}
              onClick={() => onGroup(g.id)}
            >
              {g.label}
            </button>
          ))}
          <span className="sheet-nav-space" />
          <button
            className="link"
            onClick={async () => {
              onClose();
              onChange(await api.setSettings({ onboardedAt: "" }));
            }}
          >
            Run setup again
          </button>
        </nav>

        <div className="sheet-body" ref={body}>
          <header className="sheet-head">
            <h2>{title}</h2>
            <span
              className={saved ? "saved-tick show" : "saved-tick"}
              aria-live="polite"
            >
              <Check size={12} aria-hidden="true" /> Saved
            </span>
            <button onClick={onClose}>Done</button>
          </header>

          {group === "recording" && (
            <>
              <div className="field">
                <label htmlFor="set-mic">Microphone</label>
                <select
                  id="set-mic"
                  value={micId}
                  disabled={recording}
                  onChange={(e) => setMicId(e.target.value)}
                >
                  {devices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || d.deviceId.slice(0, 12)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="set-capture">Meeting audio capture</label>
                <select
                  id="set-capture"
                  value={settings.systemCapture}
                  onChange={(e) => {
                    save({
                      systemCapture: e.target
                        .value as Settings["systemCapture"],
                    });
                    setAudioNote("");
                  }}
                >
                  <option value="auto">
                    Automatic - system audio when supported
                  </option>
                  <option value="loopback">System audio (macOS 14.2+)</option>
                  <option value="blackhole">BlackHole virtual device</option>
                </select>
                <p className="hint">
                  {audio?.mode === "loopback" ? (
                    <>
                      Using <b>system audio</b> - recorded straight from your
                      Mac's output. No driver, no output switching, volume keys
                      keep working. Captures what's actually played, so unmute
                      before recording.
                    </>
                  ) : (
                    <>
                      Using <b>BlackHole</b>
                      {audio &&
                        !audio.loopbackSupported &&
                        " (this macOS is older than 14.2)"}{" "}
                      - needs the BlackHole driver and a Multi-Output Device,
                      and the app switches your sound output while recording
                      (volume keys go dead; use the volume slider on the
                      recording page).
                    </>
                  )}
                </p>
                {audio?.mode === "blackhole" && (
                  <button
                    onClick={async () => {
                      const res = await api.audioEnsure(true);
                      setAudioNote(
                        res.error ??
                          `"${res.deviceName}" rebuilt, paired with ${res.pairedWith ?? "your speakers"}.`,
                      );
                    }}
                  >
                    Rebuild audio device for current speakers
                  </button>
                )}
                {audioNote && <p className="hint">{audioNote}</p>}
              </div>

              {audio?.mode === "blackhole" && (
                <div className="field">
                  <label htmlFor="set-output">
                    Meeting output device (auto-selected while recording,
                    restored after; empty = off)
                  </label>
                  <input
                    id="set-output"
                    defaultValue={settings.outputDevice}
                    onBlur={(e) =>
                      e.target.value.trim() !== settings.outputDevice &&
                      save({ outputDevice: e.target.value.trim() })
                    }
                  />
                </div>
              )}

              <div className="field">
                <label className="check">
                  <Toggle
                    on={recordScreen}
                    onChange={setRecordScreen}
                    label="Record the screen"
                  />
                  <span>Record the screen</span>
                </label>
                <p className="hint">
                  You pick the screen or window when recording starts.
                </p>
              </div>

              <div className="field">
                <label htmlFor="set-lang">
                  Default transcription language (ISO code, e.g. he, en - or
                  auto)
                </label>
                <input
                  id="set-lang"
                  className="short"
                  defaultValue={settings.language}
                  key={settings.language}
                  onBlur={(e) =>
                    e.target.value !== settings.language &&
                    save({ language: e.target.value.trim() })
                  }
                />
              </div>

              <div className="field">
                <label className="check">
                  <Toggle
                    on={settings.transcribeDuringCall && !settings.offlineMode}
                    disabled={settings.offlineMode}
                    onChange={(on) => save({ transcribeDuringCall: on })}
                    label="Transcribe during the call"
                  />
                  <span>Transcribe during the call</span>
                </label>
                <p className="hint">
                  This Mac transcribes each stretch of speech as it ends, so
                  transcribing after you stop took 27 seconds instead of about
                  3.5 minutes for a 30-minute call on an M3 Pro. The GPU is
                  busy about 7% of the call, and it waits while the Mac is hot
                  or in Low Power Mode, unless you ask a question. Off
                  means the Mac only records until you stop, and questions during
                  the call are unavailable. Not used in
                  offline mode or with a CPU model. Applies to the next
                  recording.
                </p>
              </div>
            </>
          )}

          {group === "speakers" && (
            <>
              <div className="field">
                <label className="check">
                  <Toggle
                    on={settings.diarize}
                    onChange={(on) => save({ diarize: on })}
                    label="Name speakers by voice"
                  />
                  <span>
                    Name speakers by voice - split the meeting into individual
                    speakers (NVIDIA Nemotron, runs fully locally)
                  </span>
                </label>
                <p className="hint">
                  Requires a free Hugging Face account: accept the terms at{" "}
                  <code>hf.co/pyannote/speaker-diarization-community-1</code>{" "}
                  (its voice-embedding model powers speaker recognition), then
                  paste a read token below. The first transcription downloads
                  the models (~200 MB speaker model, ~30 MB voice model) plus
                  Python dependencies (one-time, ~1 GB); after that everything
                  runs offline. Rename a speaker once on a meeting's page and
                  they'll be recognized by voice in future recordings.
                </p>
              </div>
              <div className="field">
                <label htmlFor="set-hf">Hugging Face token</label>
                <div className="row">
                  <input
                    id="set-hf"
                    type="password"
                    placeholder="hf_…"
                    defaultValue={settings.hfToken}
                    onBlur={(e) =>
                      e.target.value.trim() !== settings.hfToken &&
                      save({ hfToken: e.target.value.trim() })
                    }
                  />
                  <button
                    title="Opens huggingface.co/settings/tokens in your browser"
                    onClick={() =>
                      api.openExternal("https://huggingface.co/settings/tokens")
                    }
                  >
                    Get token ↗
                  </button>
                </div>
                <p className="hint">
                  Also fixes 401 model download errors and unlocks gated repos.
                </p>
              </div>
              <div className="field">
                <label htmlFor="set-owner">Your name</label>
                <select
                  id="set-owner"
                  value={settings.ownerName}
                  onChange={(e) => save({ ownerName: e.target.value })}
                >
                  <option value="">Not set</option>
                  {[
                    ...new Set([...voices, settings.ownerName].filter(Boolean)),
                  ].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
                <p className="hint">
                  Which saved voiceprint is you. You always count as invited,
                  and if none of the voices on your mic matches a voiceprint,
                  the one talking most is named after you. Applies to the next
                  transcription.
                </p>
              </div>
              <div className="field">
                <label htmlFor="set-strict">Voice recognition strictness</label>
                <div className="row">
                  <span className="range-end">More matches</span>
                  <input
                    id="set-strict"
                    type="range"
                    min={0.3}
                    max={0.8}
                    step={0.05}
                    value={settings.matchThreshold}
                    onChange={(e) =>
                      save({ matchThreshold: Number(e.target.value) })
                    }
                  />
                  <span className="range-end">Stricter</span>
                  <span className="badge">
                    {settings.matchThreshold.toFixed(2)}
                  </span>
                </div>
                <p className="hint">
                  How closely a voice must match a saved voiceprint before it's
                  auto-named (default 0.55). Lower it if people you've already
                  named keep showing up as "Speaker N"; raise it if speakers get
                  labeled with the wrong name. Applies to the next
                  transcription.
                </p>
              </div>
            </>
          )}

          {group === "ai" && (
            <>
              <div className="field">
                <p className="hint">
                  Generated by an AI command-line tool installed on this
                  machine, using your own login for it - no API key is stored
                  or needed. The transcript goes to the tool you pick and
                  nowhere else. Leave the path empty to auto-detect.
                </p>
                <ProviderPicker settings={settings} patch={(p) => save(p)} />
              </div>
              <div className="field">
                <label className="check">
                  <Toggle
                    on={settings.lintTranscripts}
                    onChange={(on) => save({ lintTranscripts: on })}
                    label="Automatically polish new transcripts"
                  />
                  <span>
                    Automatically polish new transcripts (fix recognition
                    errors, normalize terms)
                  </span>
                </label>
                <label className="check">
                  <Toggle
                    on={settings.autoSummarize}
                    onChange={(on) => save({ autoSummarize: on })}
                    label="Automatically generate a summary after transcription"
                  />
                  <span>
                    Automatically generate a summary after transcription
                  </span>
                </label>
              </div>
              {settings.provider === "codex" ? (
                <>
                  <div className="field">
                    <label htmlFor="set-codex">
                      Codex binary path (empty = auto-detect)
                    </label>
                    <input
                      id="set-codex"
                      key="codexBinary"
                      defaultValue={settings.codexBinary}
                      placeholder="/opt/homebrew/bin/codex"
                      onBlur={(e) =>
                        e.target.value.trim() !== settings.codexBinary &&
                        save({ codexBinary: e.target.value.trim() })
                      }
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="set-codex-model">
                      Model (passed to codex exec --model; empty = Codex
                      default)
                    </label>
                    <input
                      id="set-codex-model"
                      className="short"
                      key="codexModel"
                      defaultValue={settings.codexModel}
                      onBlur={(e) =>
                        e.target.value.trim() !== settings.codexModel &&
                        save({ codexModel: e.target.value.trim() })
                      }
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="field">
                    <label htmlFor="set-claude">
                      Claude binary path (empty = auto-detect)
                    </label>
                    <input
                      id="set-claude"
                      key="claudeBinary"
                      defaultValue={settings.claudeBinary}
                      placeholder="/opt/homebrew/bin/claude"
                      onBlur={(e) =>
                        e.target.value.trim() !== settings.claudeBinary &&
                        save({ claudeBinary: e.target.value.trim() })
                      }
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="set-claude-model">
                      Summary model (alias passed to claude --model)
                    </label>
                    <input
                      id="set-claude-model"
                      className="short"
                      key="summaryModel"
                      defaultValue={settings.summaryModel}
                      placeholder="sonnet"
                      onBlur={(e) =>
                        e.target.value.trim() !== settings.summaryModel &&
                        save({ summaryModel: e.target.value.trim() })
                      }
                    />
                  </div>
                </>
              )}
            </>
          )}

          {group === "privacy" && (
            <>
              <div className="field">
                <label className="check">
                  <Toggle
                    on={settings.offlineMode}
                    onChange={(on) => save({ offlineMode: on })}
                    label="Offline mode"
                  />
                  <span>Offline mode - nothing leaves this Mac</span>
                </label>
                <p className="hint">
                  Disables AI polish, summaries and questions, blocks model
                  downloads, and forces the transcription sidecars fully
                  offline (transcription and speaker identification run from
                  already-downloaded local models). Recordings and transcripts
                  are still saved locally; recordings made while this is on get
                  no polish or summary, and you can generate them by hand
                  later. Also available as a switch at the bottom of the
                  meeting list.
                </p>
              </div>
              <div className="field">
                <label className="check">
                  <Toggle
                    on={settings.screenContext && !settings.offlineMode}
                    disabled={settings.offlineMode}
                    onChange={(on) => save({ screenContext: on })}
                    label="Screen context"
                  />
                  <span>
                    Screen context - polish and summaries also see automatic
                    screenshots
                  </span>
                </label>
                <p className="hint">
                  Off by default. For recordings with a screen video, up to 10
                  screenshots taken automatically when the screen changed, plus
                  the text read from them on this Mac, are sent to the AI tool
                  together with the transcript. They can show other people's
                  information. Unavailable in offline mode; if it fails, polish
                  uses the transcript alone and a summary uses the transcript
                  with your notes and markers.
                </p>
                <p className="hint">
                  A still you save with Add marker while recording is
                  separate: it goes with that meeting's summary, and with
                  questions you ask about it, whether this is on or off.
                  Offline mode sends nothing.
                </p>
              </div>
              <div className="field">
                <label className="check">
                  <Toggle
                    on={settings.hideFromCapture}
                    onChange={(on) => save({ hideFromCapture: on })}
                    label="Hide from screen sharing"
                  />
                  <span>
                    Hide from screen sharing - asks macOS to keep this window
                    out of shared screens and recordings
                  </span>
                </label>
                <p className="hint">
                  A request to macOS, not a guarantee: Apple lets apps that
                  capture through ScreenCaptureKit show a hidden window
                  anyway, so try a test share in the tool you use before you
                  rely on it. While recording, the menu-bar icon and Dock stay
                  neutral too (no red REC) - use the app window or the tray
                  menu to check recording state. Where it holds, it also hides
                  the app from your own screenshots - turn it off temporarily
                  if you need one.
                </p>
              </div>
            </>
          )}

          {group === "library" && (
            <>
              <p className="hint lede">
                Connect a store to share meetings with other people: any S3-compatible
                bucket. Nothing is shared until you choose to share a
                meeting, and recordings stay Local by default.
              </p>
              {settings.offlineMode && (
                <div className="warn-banner">
                  Offline mode is on, so Meeting Scribe does not contact any store.
                </div>
              )}
              {stores?.keyStorage.locked && (
                <div className="warn-banner">
                  The saved access keys could not be unlocked, which can happen after
                  reinstalling the app. Open each store with Edit and enter its keys
                  again.
                </div>
              )}
              {stores && stores.keyStorage.mode === "user-only" && (
                <div className="warn-banner">
                  macOS could not encrypt the access keys here, so they are saved in a file
                  that only your macOS user can read.
                </div>
              )}
              {stores && stores.keyStorage.mode === "encrypted" && !stores.keyStorage.locked && (
                <p className="hint">Access keys are encrypted with the macOS Keychain.</p>
              )}
              {stores && stores.stores.length > 0 && (
                <>
                  <ul className="store-list" aria-label="Connected stores">
                    {stores.stores.map((st) => (
                      <li key={st.id}>
                        <div className="store-main">
                          <b>{st.name}</b>
                          <span className="store-where">
                            {`${st.endpoint} / ${st.bucket}${st.prefix ? `/${st.prefix}` : ""}`}
                          </span>
                        </div>
                        {st.id === stores.libraryStore && <span className="badge ok">Library</span>}
                        {!st.hasKeys && <span className="badge">Keys needed</span>}
                        <button onClick={() => setEditing(st.id)}>Edit</button>
                        <button
                          onClick={async () => {
                            const ok = await api.confirmDialog({
                              message: `Disconnect "${st.name}"?`,
                              detail: "Meeting Scribe forgets this store and its saved keys. Nothing in the store is deleted.",
                              confirmLabel: "Disconnect",
                            });
                            if (ok) setStores(await api.storeRemove(st.id));
                          }}
                        >
                          Disconnect
                        </button>
                      </li>
                    ))}
                  </ul>
                  <div className="field">
                    <label htmlFor="set-library-store">Library store</label>
                    <select
                      id="set-library-store"
                      value={stores.libraryStore}
                      onChange={async (e) => setStores(await api.storeAssign("library", e.target.value))}
                    >
                      <option value="">None</option>
                      {stores.stores.map((st) => (
                        <option key={st.id} value={st.id}>
                          {st.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  {stores.libraryStore && (
                    <>
                      <div className="field">
                        <label htmlFor="set-member-name">Your name in the library</label>
                        <input
                          id="set-member-name"
                          value={memberName}
                          placeholder={settings.ownerName || "Your name"}
                          onChange={(e) => setMemberName(e.target.value)}
                          onBlur={() => memberName.trim() !== settings.memberName && save({ memberName: memberName.trim() })}
                        />
                        <p className="hint">The name other people see on the meetings you share.</p>
                      </div>
                      <div className="field">
                        <label htmlFor="set-default-sharing">New recordings are</label>
                        <select
                          id="set-default-sharing"
                          value={settings.defaultSharing}
                          onChange={(e) => save({ defaultSharing: e.target.value as Settings["defaultSharing"] })}
                        >
                          <option value="local">Local - only on this Mac</option>
                          <option value="both">Both - here and in the library</option>
                          <option value="shared">Shared - in the library only</option>
                        </select>
                        <p className="hint">
                          Applies to recordings made from now on, once they are transcribed. Offline mode and a
                          missing library store always keep a recording Local, and you can change any meeting on
                          its page. Choosing Both or Shared here shares every new recording without asking again, and with
                          Shared each new recording's folder on this Mac, audio and screen video included, goes to the
                          Trash once the library has it.
                        </p>
                      </div>
                      <div className="field">
                        <label className="check">
                          <Toggle
                            on={!!libraryConfig?.shareAudio}
                            onChange={async (on) => {
                              if (libraryConfig) {
                                const { hasKeys: _k, id, ...rest } = libraryConfig;
                                setStores(await api.storeSave({ ...rest, id, shareAudio: on }));
                              }
                            }}
                            label="Also share audio"
                          />
                          <span>Also share audio</span>
                        </label>
                        <p className="hint">
                          Off: the library gets text only. On: the meeting's audio files go with the text of each
                          meeting you share. Screen video and voiceprints are never shared.
                        </p>
                      </div>
                    </>
                  )}
                </>
              )}
              {stores && editing === null && (
                <button onClick={() => setEditing("new")}>
                  {stores.stores.length ? "Connect another store" : "Connect a store"}
                </button>
              )}
              {stores && editing !== null && (
                <ConnectStoreForm
                  key={editing}
                  existing={stores.stores.find((st) => st.id === editing)}
                  offline={settings.offlineMode}
                  onSaved={(next) => {
                    setStores(next);
                    setEditing(null);
                  }}
                  onCancel={() => setEditing(null)}
                />
              )}
              <AgentAccessSettings />
            </>
          )}

          {group === "storage" && (
            <>
              <div className="field">
                <label htmlFor="set-folder">Recordings folder</label>
                <div className="row">
                  <input
                    id="set-folder"
                    className="grow"
                    value={settings.recordingsDir}
                    readOnly
                  />
                  <button onClick={pickFolder}>Choose…</button>
                </div>
              </div>
              <div className="field">
                <label className="check">
                  <Toggle
                    on={settings.deleteAudioWhenDone}
                    onChange={(on) => save({ deleteAudioWhenDone: on })}
                    label="Delete the raw audio once processing is complete"
                  />
                  <span>Delete the raw audio once processing is complete</span>
                </label>
                <p className="hint">
                  Removes <code>mic.webm</code> and <code>system.webm</code>{" "}
                  after the transcript - and any polish and summary passes you
                  have enabled - have all been written. The transcript, summary
                  and speaker data are kept.
                </p>
                {settings.deleteAudioWhenDone && (
                  <div className="warn-banner">
                    The audio is deleted permanently and is not sent to the
                    Trash. Those recordings can never be re-transcribed,
                    re-diarized or played back.
                  </div>
                )}
              </div>
            </>
          )}

          {group === "phone" && <PhoneSettings />}

          {group === "models" && (
            <>
              <p className="hint">
                Models are downloaded from Hugging Face and run fully locally
                (faster-whisper, CPU int8). A download that fails with a 401
                needs a Hugging Face token:{" "}
                <button className="link" onClick={() => onGroup("speakers")}>
                  set it under Speakers
                </button>
                .
              </p>
              {CURATED_MODELS.map((m) => {
                const isDownloaded = downloaded.includes(m.repo);
                const isActive = settings.activeModel === m.repo;
                const p = modelProgress[m.repo];
                const downloading = p && !p.done;
                return (
                  <div className="model" key={m.repo}>
                    <div className="model-row">
                      <div>
                        <div className="model-name">
                          {m.label}{" "}
                          {m.recommended && (
                            <span className="badge">recommended</span>
                          )}{" "}
                          {isActive && <span className="badge ok">active</span>}
                        </div>
                        <div className="hint">
                          {m.repo} · ~{m.sizeGb} GB - {m.detail}
                        </div>
                      </div>
                      {!isDownloaded && !downloading && (
                        <button onClick={() => onDownloadModel(m.repo)}>
                          Download
                        </button>
                      )}
                      {isDownloaded && !isActive && (
                        <button
                          className="primary"
                          onClick={() => save({ activeModel: m.repo })}
                        >
                          Use
                        </button>
                      )}
                    </div>
                    {downloading && (
                      <>
                        <div className="hint">Downloading - {p.pct}%</div>
                        <span className="bar">
                          <i style={{ width: `${p.pct}%` }} />
                        </span>
                      </>
                    )}
                    {p?.error && (
                      <DownloadError error={p.error} details={p.errorDetails} />
                    )}
                  </div>
                );
              })}

              <div className="field">
                <label>Language → model mapping</label>
                <p className="hint">
                  Transcribing in a mapped language uses that model; unmapped
                  languages and <code>auto</code> use the active model (
                  {settings.activeModel}).
                </p>
                {Object.entries(settings.modelMap).map(([lang, repo]) => (
                  <div className="row" key={lang}>
                    <span className="badge">{lang}</span>
                    <select
                      className="grow"
                      aria-label={`Model for ${lang}`}
                      value={repo}
                      onChange={(e) =>
                        save({
                          modelMap: {
                            ...settings.modelMap,
                            [lang]: e.target.value,
                          },
                        })
                      }
                    >
                      {[...new Set([repo, ...downloaded])].map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                    <button
                      className="danger"
                      onClick={() => removeMapping(lang)}
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <div className="row">
                  <input
                    className="short"
                    placeholder="lang code (e.g. en)"
                    aria-label="Language code to map"
                    value={newLang}
                    onChange={(e) => setNewLang(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && addMapping()}
                  />
                  <button
                    onClick={addMapping}
                    disabled={!newLang.trim() || !downloaded.length}
                  >
                    Add mapping
                  </button>
                </div>
                {!downloaded.length && (
                  <p className="hint">
                    Download at least one model first to create mappings.
                  </p>
                )}
              </div>
            </>
          )}

          {group === "appearance" && (
            <fieldset className="field themes">
              <legend>Light or dark</legend>
              {THEMES.map((t) => (
                <label
                  key={t.id}
                  className={
                    settings.appearance === t.id ? "theme on" : "theme"
                  }
                >
                  <input
                    type="radio"
                    name="appearance"
                    checked={settings.appearance === t.id}
                    onChange={() => save({ appearance: t.id })}
                  />
                  <span className={`theme-swatch ${t.id}`} aria-hidden="true" />
                  <b>{t.label}</b>
                  <small>{t.detail}</small>
                </label>
              ))}
            </fieldset>
          )}

          {group === "appearance" && (
            <ThemeColors theme={settings.theme} myTheme={settings.myTheme} onSave={save} />
          )}
        </div>
      </div>
    </div>
  );
}
