import {
  forwardRef,
  Fragment,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import {
  ChevronDown,
  MoreHorizontal,
  RefreshCw,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import { api } from "../api";
import {
  clock,
  dayName,
  groupLabel,
  minutes,
  rowTime,
  startedAt,
} from "../days";
import { langName } from "../fmt";
import { actionKey, openActions, openCount } from "../openActions";
import { currentPlaces } from "../places";
import { rosterLabels } from "../speakerLabel";
import {
  processingSteps,
  stepLine,
  type StepPlan,
  type StepRun,
} from "../steps";
import { textDir } from "../textDir";
import { eventPeople, provider, startsIn } from "../upcoming";
import Tick from "./Tick";
import Toggle from "./Toggle";
import type { AiJobType } from "../aiJobs";
import type { SettingsGroup } from "../views/SettingsSheet";
import type {
  ActionItem,
  AudioSetupStatus,
  CalendarEvent,
  CalendarResult,
  RecordingMeta,
  Settings,
  TranscribeProgress,
} from "../../../shared/types";

interface Props {
  settings: Settings;
  onSettings: (s: Settings) => void;
  /** null until the first read */
  recs: RecordingMeta[] | null;
  /** the meeting open beside the list, if one is */
  activeId: string | null;
  onOpen: (id: string) => void;
  /** first sentence of each meeting's summary, by recording id; null when
   *  the meeting has no summary */
  snippets: Record<string, string | null>;
  /** each meeting's action items as its summary saves them, by recording id */
  actions: Record<string, ActionItem[]>;
  onActionDone: (
    id: string,
    index: number,
    text: string,
    done: boolean,
  ) => void;
  progress: Record<string, TranscribeProgress>;
  /** what is known of each running job's optional steps, by recording id */
  runs: Record<string, StepRun>;
  /** the optional steps the settings would run now */
  plan: StepPlan;
  aiJobs: Record<string, AiJobType | undefined>;
  onTranscribe: (id: string, lang: string) => void;
  onRename: (id: string, title: string) => void;
  onRemoved: (id: string) => void;
  calendar: CalendarResult | null;
  onRefreshCalendar: () => Promise<unknown>;
  /** a recording exists (running, paused or saving) */
  live: boolean;
  onNewRecording: () => void;
  onShowRecording: () => void;
  onRecordEvent: (title: string, invitees: string[]) => void;
  /** fills the recording page from a calendar event without starting */
  onPrepareEvent: (title: string, invitees: string[]) => void;
  devices: MediaDeviceInfo[];
  micId: string;
  setMicId: (id: string) => void;
  audio: AudioSetupStatus | null;
  captureSystem: boolean;
  setCaptureSystem: (v: boolean) => void;
  recordScreen: boolean;
  setRecordScreen: (v: boolean) => void;
  onOpenSettings: (group: SettingsGroup) => void;
}

export interface SidebarHandle {
  focusSearch: () => void;
  showUpcoming: () => void;
}

type Mode = "meetings" | "actions";
type Range = "7d" | "30d" | "90d" | "all" | "custom";
type Status = "all" | "done" | "todo";

/** how many upcoming meetings show before "Show all" */
const UPCOMING_SHOWN = 2;

function modelName(repo: string): string {
  return repo.split("/").pop() ?? repo;
}

function eventWhen(e: CalendarEvent): string {
  const start = new Date(e.start);
  const day = dayName(start);
  return `${day === "Today" ? "" : `${day} `}${clock(start)}`;
}

const Sidebar = forwardRef<SidebarHandle, Props>(function Sidebar(
  {
    settings,
    onSettings,
    recs,
    activeId,
    onOpen,
    snippets,
    actions,
    onActionDone,
    progress,
    runs,
    plan,
    aiJobs,
    onTranscribe,
    onRename,
    onRemoved,
    calendar,
    onRefreshCalendar,
    live,
    onNewRecording,
    onShowRecording,
    onRecordEvent,
    onPrepareEvent,
    devices,
    micId,
    setMicId,
    audio,
    captureSystem,
    setCaptureSystem,
    recordScreen,
    setRecordScreen,
    onOpenSettings,
  },
  ref,
) {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<Mode>("meetings");
  // rows ticked in the open list since it was shown: they stay, struck
  // through, until the list is left, so a slip can be undone where it was made
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [status, setStatus] = useState<Status>("all");
  // date window; recent meetings are what you almost always want
  const [range, setRange] = useState<Range>("7d");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [editTitle, setEditTitle] = useState<{
    id: string;
    value: string;
  } | null>(null);
  const [options, setOptions] = useState(false);
  const [allUpcoming, setAllUpcoming] = useState(false);
  const [calBusy, setCalBusy] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const upcomingRef = useRef<HTMLDivElement>(null);
  const optionsRef = useRef<HTMLDivElement>(null);

  const showMode = (next: Mode) => {
    setMode(next);
    setTicked(new Set());
  };

  useImperativeHandle(ref, () => ({
    focusSearch: () => searchRef.current?.focus(),
    showUpcoming: () => {
      // Up next is part of the Meetings list, and must be on screen before
      // it can be scrolled to and focused
      flushSync(() => {
        showMode("meetings");
        setAllUpcoming(true);
      });
      upcomingRef.current?.scrollIntoView({ block: "start" });
      upcomingRef.current?.querySelector<HTMLElement>("button")?.focus();
    },
  }));

  useEffect(() => {
    if (!options) return;
    const box = optionsRef.current;
    box
      ?.querySelector<HTMLElement>(
        ".pop select:not(:disabled), .pop button:not(:disabled)",
      )
      ?.focus();
    const onDown = (e: MouseEvent) => {
      if (!box?.contains(e.target as Node)) setOptions(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOptions(false);
      box?.querySelector<HTMLElement>(".newrec-caret")?.focus();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [options]);

  const loopback = audio?.mode === "loopback";

  const langOptions = [
    ...new Set([
      settings.language,
      "he",
      "en",
      ...Object.keys(settings.modelMap),
      "auto",
    ]),
  ];

  const remove = async (r: RecordingMeta) => {
    const ok = await api.confirmDialog({
      message: `Delete "${r.title}"?`,
      detail: "The recording and its transcript are moved to the Trash.",
      confirmLabel: "Delete",
    });
    if (!ok) return;
    await api.deleteRecording(r.id);
    onRemoved(r.id);
  };

  const isBusy = (id: string) => {
    const p = progress[id];
    return !!p && p.phase !== "done" && p.phase !== "error";
  };

  const showMenu = async (r: RecordingMeta) => {
    const action = await api.recordingMenu({
      canTranscribe: !isBusy(r.id) && !r.audioDeletedAt,
      hasTranscript: !!r.hasTranscript,
      currentLang: settings.language,
      languages: langOptions.map((code) => ({ code, label: langName(code) })),
    });
    if (!action) return;
    if (action.startsWith("transcribe:")) onTranscribe(r.id, action.slice(11));
    else if (action === "rename") setEditTitle({ id: r.id, value: r.title });
    else if (action === "reveal") api.revealRecording(r.id);
    else if (action === "delete") remove(r);
  };

  const saveTitle = () => {
    if (!editTitle) return;
    const { id, value } = editTitle;
    setEditTitle(null);
    const title = value.trim();
    if (title) onRename(id, title);
  };

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const days =
      range === "7d" ? 7 : range === "30d" ? 30 : range === "90d" ? 90 : null;
    const cutoff = days ? Date.now() - days * 86_400_000 : null;
    return (recs ?? []).filter((r) => {
      const t = new Date(r.createdAt).getTime();
      if (cutoff !== null && t < cutoff) return false;
      if (range === "custom") {
        if (fromDate && t < new Date(fromDate).getTime()) return false;
        // inclusive end day
        if (toDate && t >= new Date(toDate).getTime() + 86_400_000)
          return false;
      }
      if (status === "done" && !r.hasTranscript) return false;
      if (status === "todo" && r.hasTranscript) return false;
      if (!q) return true;
      return (
        r.title.toLowerCase().includes(q) ||
        (r.speakers ?? []).some((s) => s.toLowerCase().includes(q)) ||
        (r.invitees ?? []).some((s) => s.toLowerCase().includes(q))
      );
    });
  }, [recs, query, status, range, fromDate, toDate]);

  const open = useMemo(() => openCount(recs ?? [], actions), [recs, actions]);
  const groups = useMemo(
    () =>
      mode === "actions"
        ? openActions(recs ?? [], actions, {
            me: settings.ownerName,
            query,
            keep: ticked,
          })
        : [],
    [mode, recs, actions, settings.ownerName, query, ticked],
  );

  const refreshCalendar = async () => {
    setCalBusy(true);
    await onRefreshCalendar();
    setCalBusy(false);
  };

  const events = calendar?.events ?? [];
  const upcoming = allUpcoming ? events : events.slice(0, UPCOMING_SHOWN);

  const headcount = (r: RecordingMeta, voicesNamed: boolean) => {
    // the saved count is the roster's length: where no voice was told apart
    // it counts tracks, not people
    const count = r.invitees?.length ?? (voicesNamed ? r.attendees : undefined);
    return count == null ? "" : `${count} attendee${count === 1 ? "" : "s"}`;
  };

  let lastGroup = "";
  return (
    <nav className="side" aria-label="Meetings">
      <div className="side-top">
        <div className="brand">
          <span className="brand-name">Meeting Scribe</span>
          <button
            className="icon"
            title="Settings (⌘,)"
            aria-label="Settings"
            onClick={() => onOpenSettings("recording")}
          >
            <SlidersHorizontal size={15} aria-hidden="true" />
          </button>
        </div>

        <label className="search">
          <Search size={13} aria-hidden="true" />
          <input
            ref={searchRef}
            type="search"
            placeholder={
              mode === "actions"
                ? "Search open action items"
                : "Search meetings and people"
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>

        <div className="newrec" ref={optionsRef}>
          {live ? (
            <button className="newrec-main" onClick={onShowRecording}>
              <span className="rec-dot" aria-hidden="true" /> Show recording
            </button>
          ) : (
            <button
              className="newrec-main"
              onClick={onNewRecording}
              disabled={!micId}
              title="Start recording (⌘R)"
            >
              <span className="rec-dot" aria-hidden="true" /> New recording
              <kbd>⌘R</kbd>
            </button>
          )}
          <button
            className="newrec-caret"
            aria-label="Recording options"
            aria-expanded={options}
            title="Recording options"
            onClick={() => setOptions((v) => !v)}
          >
            <ChevronDown size={14} aria-hidden="true" />
          </button>
          {options && (
            <div className="pop" role="dialog" aria-label="Recording options">
              <label className="pop-row">
                <span>Microphone</span>
                <select
                  value={micId}
                  disabled={live}
                  onChange={(e) => setMicId(e.target.value)}
                >
                  {devices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || d.deviceId.slice(0, 12)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="pop-row">
                <span>Call audio</span>
                <Toggle
                  on={captureSystem}
                  onChange={setCaptureSystem}
                  label="Capture call audio"
                  disabled={live || (!loopback && !devices.length)}
                />
              </div>
              <div className="pop-row">
                <span>Record the screen</span>
                <Toggle
                  on={recordScreen}
                  onChange={setRecordScreen}
                  label="Record the screen"
                  disabled={live}
                />
              </div>
              <label className="pop-row">
                <span>Language</span>
                <select
                  value={settings.language}
                  disabled={live}
                  onChange={async (e) =>
                    onSettings(
                      await api.setSettings({ language: e.target.value }),
                    )
                  }
                >
                  {[...new Set([settings.language, "he", "en"])].map((l) => (
                    <option key={l} value={l}>
                      {langName(l)}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="link"
                onClick={() => {
                  setOptions(false);
                  onOpenSettings("recording");
                }}
              >
                All recording settings
              </button>
            </div>
          )}
        </div>

        <div className="modes" role="group" aria-label="Show">
          <button
            className={mode === "meetings" ? "on" : undefined}
            aria-pressed={mode === "meetings"}
            onClick={() => showMode("meetings")}
          >
            Meetings
          </button>
          <button
            className={mode === "actions" ? "on" : undefined}
            aria-pressed={mode === "actions"}
            title="Open action items across all meetings"
            onClick={() => showMode("actions")}
          >
            Actions
            {open > 0 && (
              <>
                {" "}
                <em>{open}</em>
              </>
            )}
          </button>
        </div>
      </div>

      {mode === "actions" && (
        <div className="side-scroll">
          <section aria-label="Open action items">
            {recs !== null && groups.length === 0 && (
              <p className="side-note">
                {query.trim()
                  ? `No open action item matches “${query}”.`
                  : "No open action items. Items from meeting summaries are listed here until they are ticked off."}
              </p>
            )}
            {groups.map((g) => (
              <div key={g.owner ?? ""}>
                <p className="sec-h" dir={textDir(g.owner ?? "")}>
                  {g.owner ?? "Unassigned"}
                </p>
                {g.items.map((a) => (
                  <div
                    className={a.done ? "arow done" : "arow"}
                    key={actionKey(a.id, a.index)}
                    dir={textDir(a.text)}
                  >
                    <Tick
                      done={a.done}
                      label={a.text}
                      onChange={(done) => {
                        if (done)
                          setTicked((prev) =>
                            new Set(prev).add(actionKey(a.id, a.index)),
                          );
                        onActionDone(a.id, a.index, a.text, done);
                      }}
                    />
                    <span className="arow-text">
                      <span>{a.text}</span>
                      <button
                        className="link"
                        dir={textDir(a.title)}
                        title="Open this meeting"
                        onClick={() => onOpen(a.id)}
                      >
                        {a.title}
                      </button>
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </section>
        </div>
      )}

      {/* hidden, not removed: the list keeps its place and an open rename */}
      <div className="side-scroll" hidden={mode !== "meetings"}>
        <section ref={upcomingRef} aria-label="Up next">
          <div className="sec-row">
            <p className="sec-h">Up next</p>
            <button
              className="icon"
              title="Refresh upcoming meetings"
              aria-label="Refresh upcoming meetings"
              disabled={calBusy}
              onClick={refreshCalendar}
            >
              <RefreshCw size={12} aria-hidden="true" />
            </button>
          </div>

          {calendar && calendar.status !== "ok" && (
            <p className="side-note">
              {calendar.status === "denied" ||
              calendar.status === "restricted" ? (
                <>
                  Meeting Scribe doesn't have Calendar access. Enable it under
                  System Settings → Privacy &amp; Security → Calendars, then
                  refresh.{" "}
                  <button
                    className="link"
                    onClick={() => api.openCalendarPrivacy()}
                  >
                    Open Privacy Settings
                  </button>
                </>
              ) : calendar.status === "notDetermined" ? (
                <>
                  Calendar access hasn't been granted yet - refresh to trigger
                  the permission prompt.
                </>
              ) : (
                <>Couldn't read the calendar: {calendar.message}</>
              )}
            </p>
          )}

          {calendar?.status === "ok" && events.length === 0 && (
            <p className="side-note">
              No meetings in the next 24 hours.
              {calendar.message && <span> {calendar.message}</span>}
            </p>
          )}

          {upcoming.map((e) => {
            const soon = startsIn(e.start);
            const join = e.videoLink && (
              <button
                className="link"
                title={`Join on ${provider(e.videoLink)}`}
                onClick={() => api.openExternal(e.videoLink!)}
              >
                {allUpcoming ? `Join ${provider(e.videoLink)}` : "Join"}
              </button>
            );
            const prepare = (
              <button
                className="link"
                title="Fill in this meeting's title and attendees on the recording page, without starting"
                disabled={live}
                onClick={() => onPrepareEvent(e.title, eventPeople(e))}
              >
                Prepare
              </button>
            );
            return (
              <div className="up" key={e.id}>
                <span className="up-text">
                  <b dir={textDir(e.title)}>{e.title}</b>
                  <small>
                    {soon && <em>{soon}</em>}
                    {soon && " · "}
                    {eventWhen(e)}
                    {!allUpcoming && e.videoLink && " · "}
                    {!allUpcoming && join}
                    {!allUpcoming && " · "}
                    {!allUpcoming && prepare}
                    {allUpcoming && e.myStatus === "pending" && (
                      <> · awaiting reply</>
                    )}
                  </small>
                  {allUpcoming && (
                    <small>
                      {join}
                      {join && " · "}
                      {prepare}
                    </small>
                  )}
                  {allUpcoming &&
                    (e.attendees.length > 0 || e.organizer) && (
                      <small>
                        {e.attendees.length > 0 &&
                          `${e.attendees.length} attendees`}
                        {e.attendees.length > 0 && e.organizer && " · "}
                        {e.organizer && (
                          <>
                            by <bdi>{e.organizer}</bdi>
                          </>
                        )}
                      </small>
                    )}
                </span>
                <button
                  className="up-btn"
                  title="Record this meeting"
                  disabled={live || !micId}
                  onClick={() => onRecordEvent(e.title, eventPeople(e))}
                >
                  <span className="rec-dot" aria-hidden="true" /> Record
                </button>
              </div>
            );
          })}

          {events.length > UPCOMING_SHOWN && (
            <button
              className="link side-more"
              onClick={() => setAllUpcoming((v) => !v)}
            >
              {allUpcoming
                ? "Show fewer"
                : `Show all ${events.length} in the next 24 hours`}
            </button>
          )}
        </section>

        <section aria-label="Recorded meetings">
          <div className="filters">
            <select
              value={range}
              onChange={(e) => setRange(e.target.value as Range)}
              title="Date range"
              aria-label="Date range"
            >
              <option value="7d">Last 7 days</option>
              <option value="30d">Last 30 days</option>
              <option value="90d">Last 90 days</option>
              <option value="all">All time</option>
              <option value="custom">Custom…</option>
            </select>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as Status)}
              title="Transcript"
              aria-label="Transcript"
            >
              <option value="all">All</option>
              <option value="done">Transcribed</option>
              <option value="todo">Not transcribed</option>
            </select>
            {range === "custom" && (
              <>
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                  title="From"
                  aria-label="From"
                />
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                  title="To"
                  aria-label="To"
                />
              </>
            )}
          </div>

          {recs !== null && recs.length === 0 && (
            <p className="side-note">
              No recordings yet. Recorded meetings land here, ready to
              transcribe and summarize.
            </p>
          )}

          {recs !== null && recs.length > 0 && shown.length === 0 && (
            <p className="side-note">
              {query.trim()
                ? `Nothing matches “${query}” in this date range.`
                : range === "all"
                  ? "No recordings match the current filter."
                  : "No recordings in this date range - widen it above."}
            </p>
          )}

          {shown.map((r) => {
            const p = progress[r.id];
            const steps = processingSteps(p, runs[r.id], plan);
            const now = steps?.find((s) => s.state === "now");
            const start = startedAt(r);
            const group = groupLabel(start);
            const header =
              group !== lastGroup ? <p className="sec-h">{group}</p> : null;
            lastGroup = group;
            const voicesNamed = r.diarization === "ok";
            const names = rosterLabels(r.speakers ?? [], voicesNamed);
            const count = names.length ? "" : headcount(r, voicesNamed);
            const snippet = snippets[r.id];
            return (
              <div key={r.id}>
                {header}
                <div
                  className={r.id === activeId ? "mrow on" : "mrow"}
                  role="button"
                  tabIndex={0}
                  aria-current={r.id === activeId ? "true" : undefined}
                  onClick={() => onOpen(r.id)}
                  onKeyDown={(e) => e.key === "Enter" && onOpen(r.id)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    showMenu(r);
                  }}
                >
                  {editTitle?.id === r.id ? (
                    <input
                      className="inline-edit"
                      autoFocus
                      aria-label="Meeting title"
                      value={editTitle.value}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) =>
                        setEditTitle({ id: r.id, value: e.target.value })
                      }
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter") saveTitle();
                        if (e.key === "Escape") setEditTitle(null);
                      }}
                      onBlur={saveTitle}
                    />
                  ) : (
                    <b className="mrow-title" dir={textDir(r.title)}>
                      {r.title}
                    </b>
                  )}
                  <small className="mrow-meta">
                    {rowTime(start)} · {minutes(r.durationSec)}
                    {(names.length > 0 || count) && (
                      <span title={r.invitees?.join(", ")}>
                        {" · "}
                        {count}
                        {/* each name on its own: a Hebrew name beside an
                            English one, a comma or a time would otherwise
                            trade places with it */}
                        {names.map((n, i) => (
                          <Fragment key={i}>
                            {i > 0 && ", "}
                            <bdi>{n}</bdi>
                          </Fragment>
                        ))}
                      </span>
                    )}
                    {r.audioDeletedAt && <> · transcript only</>}
                  </small>
                  {steps ? (
                    <span className="mrow-job">
                      {stepLine(steps)}
                      <span
                        className={
                          now?.pct === undefined ? "bar indeterminate" : "bar"
                        }
                      >
                        <i
                          style={
                            now?.pct === undefined
                              ? undefined
                              : { width: `${now.pct}%` }
                          }
                        />
                      </span>
                    </span>
                  ) : p?.phase === "error" ? (
                    <span className="mrow-fail">
                      Transcription failed: {currentPlaces(p.message ?? "")}
                    </span>
                  ) : aiJobs[r.id] ? (
                    <span className="mrow-job">
                      {aiJobs[r.id] === "summary" ? "Summarize" : "Polish"}
                      <span className="bar indeterminate">
                        <i />
                      </span>
                    </span>
                  ) : snippet ? (
                    <i className="mrow-snip" dir={textDir(snippet)}>
                      {snippet}
                    </i>
                  ) : !r.hasTranscript ? (
                    <span className="mrow-none">Not transcribed</span>
                  ) : null}
                  <button
                    className="icon mrow-more"
                    title="Actions"
                    aria-label={`Actions for ${r.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      showMenu(r);
                    }}
                  >
                    <MoreHorizontal size={15} aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })}
        </section>
      </div>

      <div className="side-foot">
        <Toggle
          on={settings.offlineMode}
          onChange={async (on) =>
            onSettings(await api.setSettings({ offlineMode: on }))
          }
          label="Offline mode"
          title="Offline mode: nothing leaves this Mac (no downloads, polish or summaries)"
        />
        <span>Offline</span>
        <button
          className="side-model"
          title={`Transcription model: ${settings.activeModel}`}
          onClick={() => onOpenSettings("models")}
        >
          {modelName(settings.activeModel)}
        </button>
      </div>
    </nav>
  );
});

export default Sidebar;
