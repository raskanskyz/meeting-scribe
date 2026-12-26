import { useEffect, useState } from "react";
import { api } from "../api";
import type { RecordingMeta, ShareState, SharingMode } from "../../../shared/types";

const LABEL: Record<SharingMode, string> = { local: "Local", both: "Both", shared: "Shared" };
const HELP: Record<SharingMode, string> = {
  local: "Only on this Mac.",
  both: "On this Mac and in your team's library.",
  shared: "In your team's library only. The folder on this Mac goes to the Trash.",
};

interface Props {
  rec: RecordingMeta;
  /** the meeting to show changed (sharing without a local copy moves it to the library) */
  onMoved: (id: string) => void;
  /** a publish or an unshare changed the saved meetings */
  onChanged: () => void;
}

/**
 * Local, Both or Shared for one meeting. Moving a meeting from Local first
 * says what leaves this Mac and waits for a yes; Unshare says that text
 * already read cannot be recalled.
 */
export default function ShareControl({ rec, onMoved, onChanged }: Props) {
  const [state, setState] = useState<ShareState | null>(null);
  const [asking, setAsking] = useState<SharingMode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    api.shareState(rec.id).then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, [rec.id, rec.sharing, rec.publishedRev, rec.shareError]);

  if (!state) return null;
  const mode = state.mode;

  const apply = async (next: SharingMode) => {
    setBusy(true);
    setError("");
    try {
      const res = await api.shareSet(rec.id, next);
      setAsking(null);
      setState(res.state);
      onChanged();
      if (res.id !== rec.id) onMoved(res.id);
    } catch (e) {
      setError((e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
    } finally {
      setBusy(false);
    }
  };

  const pick = (next: SharingMode) => {
    if (busy) return;
    setError("");
    // Local pressed while an automatic share is waiting: skip it
    if (next === mode) return state.intent ? void apply(next) : undefined;
    // leaving Local publishes, and leaving anything else for Local removes
    setAsking(next);
  };

  return (
    <section className="share" aria-label="Sharing">
      <div className="share-row">
        <span className="share-h">Sharing</span>
        <div className="share-mode" role="group" aria-label="Share this meeting as">
          {(["local", "both", "shared"] as const).map((m) => (
            <button
              key={m}
              className={m === mode ? "on" : undefined}
              aria-pressed={m === mode}
              disabled={!state.canShare || busy}
              title={state.canShare ? HELP[m] : state.reason}
              onClick={() => pick(m)}
            >
              {LABEL[m]}
            </button>
          ))}
        </div>
        <span className="share-note">
          {state.canShare
            ? mode === "local"
              ? state.intent
                ? `Will be shared as ${LABEL[state.intent]} once it is transcribed. Press Local to keep it only on this Mac.`
                : HELP.local
              : `${HELP[mode]}${state.publishedRev ? ` Published as revision ${state.publishedRev}.` : ""}`
            : state.reason}
        </span>
      </div>

      {(state.error || rec.shareError) && !asking && <p className="warn-banner">{state.error ?? rec.shareError}</p>}

      {asking && mode === "local" && (
        <div className="share-ask" role="group" aria-label="What leaves this Mac">
          <p>
            <b>What leaves this Mac.</b> The transcript, the speakers' names, the summary and the meeting's title and
            date go to your team's library store. {state.shareAudio ? "The audio goes too, because the store's Also share audio switch is on." : "The audio does not."}{" "}
            Screen video and voiceprints never do.
          </p>
          <p>Everyone connected to that library can read it, and others' agents may. You can unshare later.</p>
          {asking === "shared" && (
            <p>
              The meeting's folder on this Mac, audio and screen video included, then goes to the Trash. You can still open
              the meeting from the library and save a local copy.
            </p>
          )}
          <div className="row">
            <button className="primary" disabled={busy} onClick={() => apply(asking)}>
              {busy ? "Publishing…" : `Share as ${LABEL[asking]}`}
            </button>
            <button disabled={busy} onClick={() => setAsking(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {asking && mode !== "local" && asking === "local" && (
        <div className="share-ask" role="group" aria-label="Unshare">
          <p>
            <b>Unshare removes this meeting from the library.</b> Text that someone or an agent has already read cannot
            be recalled.
          </p>
          {state.libraryOnly && <p>This meeting has no copy on this Mac, so Meeting Scribe saves one here first.</p>}
          <div className="row">
            <button className="primary" disabled={busy} onClick={() => apply("local")}>
              {busy ? "Removing…" : "Unshare"}
            </button>
            <button disabled={busy} onClick={() => setAsking(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {asking && mode !== "local" && asking !== "local" && (
        <div className="share-ask" role="group" aria-label="Change sharing">
          <p>
            {asking === "shared"
              ? "The folder on this Mac goes to the Trash once the library has the meeting. You can still open it from the library and save a local copy."
              : "This Mac gets a local copy of the meeting again."}
          </p>
          <div className="row">
            <button className="primary" disabled={busy} onClick={() => apply(asking)}>
              {busy ? "Working…" : `Make it ${LABEL[asking]}`}
            </button>
            <button disabled={busy} onClick={() => setAsking(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {error && <p className="warn-banner">{error}</p>}
    </section>
  );
}
