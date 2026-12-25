import { useEffect, useState } from "react";

const api = window.api;

/** Installs the `meeting-scribe-query` command and its Claude Code skill. */
export default function AgentAccessSettings() {
  const [state, setState] = useState<{ installed: boolean; command?: string; skill?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api.agentStatus().then(setState);
  }, []);

  const install = async () => {
    setBusy(true);
    setError("");
    try {
      setState(await api.agentInstall());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not install.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="field">
      <label>Agent access</label>
      <p className="hint">
        Lets an AI agent on this Mac, such as Claude Code, read your meetings in small pieces: a command{" "}
        <code>meeting-scribe-query</code> and a skill that teaches it to list, read a digest, then read an excerpt.
        Every answer is cut at 4,000 characters. It reads your meetings, including the shared library, only on this Mac.
      </p>
      <div className="row">
        <button onClick={install} disabled={busy || !state}>
          {state?.installed ? "Reinstall for Claude Code" : "Install for Claude Code"}
        </button>
      </div>
      {state?.command && (
        <p className="hint">
          Installed: <code>{state.command}</code> and <code>{state.skill}</code>
        </p>
      )}
      {state?.installed && !state.command && <p className="hint">Installed.</p>}
      {error && <p className="hint">{error}</p>}
    </div>
  );
}
