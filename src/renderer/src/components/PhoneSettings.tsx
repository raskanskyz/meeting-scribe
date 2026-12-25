import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import Toggle from "./Toggle";
import type { PhonePairing, PhoneStatus } from "../../../shared/types";

/** the code is on screen this long; the window is hidden from capture meanwhile */
export const PAIRING_SHOWN_SEC = 60;

function lastHeard(iso: string | null): string {
  if (!iso) return "Not heard from yet";
  const min = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (min < 1) return "Heard from just now";
  if (min < 60) return `Heard from ${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `Heard from ${h} h ago`;
  return `Heard from ${new Date(iso).toLocaleDateString()}`;
}

export default function PhoneSettings() {
  const [status, setStatus] = useState<PhoneStatus | null>(null);
  const [code, setCode] = useState<PhonePairing | null>(null);
  const [left, setLeft] = useState(0);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const codeRef = useRef<PhonePairing | null>(null);
  codeRef.current = code;

  const refresh = useCallback(() => api.phoneStatus().then(setStatus), []);
  useEffect(() => {
    void refresh();
    const off = api.onPhoneChanged(() => void refresh());
    // the firewall answer changes outside this app
    const poll = window.setInterval(() => void refresh(), 5000);
    return () => {
      off();
      clearInterval(poll);
      // leaving Settings with a code showing hides it
      if (codeRef.current) void api.phonePairHidden();
    };
  }, [refresh]);

  const hide = useCallback(() => {
    setCode(null);
    setCopied(false);
    void api.phonePairHidden();
  }, []);

  useEffect(() => {
    if (!code) return;
    setLeft(PAIRING_SHOWN_SEC);
    const tick = window.setInterval(() => {
      setLeft((n) => {
        if (n <= 1) {
          clearInterval(tick);
          hide();
          return 0;
        }
        return n - 1;
      });
    }, 1000);
    return () => clearInterval(tick);
  }, [code, hide]);

  // the phone used its code: nothing is left to scan
  useEffect(() => {
    if (!code || !status) return;
    if (status.devices.some((d) => d.id === code.deviceId && d.paired)) hide();
  }, [status, code, hide]);

  const pair = async () => {
    setError("");
    try {
      setCode(await api.phonePair());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const unpair = async (id: string, name: string) => {
    const ok = await api.confirmDialog({
      message: `Unpair ${name}?`,
      detail:
        "The phone can no longer send recordings to this Mac. Recordings already on this Mac stay.",
      confirmLabel: "Unpair",
    });
    if (ok) await api.phoneUnpair(id);
  };

  const paired = status?.devices.filter((d) => d.paired) ?? [];
  const waiting = status?.devices.filter((d) => !d.paired) ?? [];

  return (
    <>
      <p className="hint phone-intro">
        Record on your Android phone with the Meeting Scribe phone app. When you
        stop, the phone sends the recording straight to this Mac over your Wi-Fi
        and this Mac transcribes it. The recording is encrypted on the phone
        and never leaves your network, so this also works in Offline mode.
      </p>

      {status?.error && <div className="warn-banner">{status.error}</div>}
      {status?.firewall === "blocked" && (
        <div className="warn-banner">
          macOS is blocking incoming connections to Meeting Scribe, so your
          phone cannot reach this Mac. Open System Settings, Network, Firewall,
          Options, and set Meeting Scribe to Allow incoming connections.
        </div>
      )}

      <div className="field">
        <label>Add a phone</label>
        {code ? (
          <div className="phone-code">
            <div
              className="phone-qr"
              role="img"
              aria-label="Pairing code for the phone app"
              dangerouslySetInnerHTML={{ __html: code.svg }}
            />
            <div className="phone-code-side">
              <p className="hint">
                In the phone app, choose Pair and scan this code. It hides in{" "}
                {left} s, and this window stays out of screen sharing while it
                shows.
              </p>
              <div className="row">
                <input
                  className="grow mono"
                  readOnly
                  aria-label="Pairing text"
                  value={code.text}
                  onFocus={(e) => e.currentTarget.select()}
                />
                <button
                  onClick={async () => {
                    await api.copyText(code.text);
                    setCopied(true);
                  }}
                >
                  {copied ? "Copied" : "Copy text"}
                </button>
              </div>
              <p className="hint">
                No camera? Paste the text into the phone app instead.
              </p>
              <button onClick={hide}>Hide code</button>
            </div>
          </div>
        ) : (
          <div className="row">
            <button className="primary" onClick={pair}>
              Pair a phone
            </button>
            {waiting.length > 0 && (
              <span className="hint">
                {waiting.length === 1
                  ? "One code has not been used yet."
                  : `${waiting.length} codes have not been used yet.`}{" "}
                Unused codes stop working after ten minutes.
              </span>
            )}
          </div>
        )}
        {error && <span className="hint">{error}</span>}
        {status?.listening && (
          <p className="hint">
            Listening for your phone on port {status.port}. The first time,
            macOS asks whether Meeting Scribe may accept incoming connections:
            choose Allow.
          </p>
        )}
      </div>

      <div className="field">
        <label>Paired phones</label>
        {paired.length === 0 ? (
          <p className="hint">No phone is paired with this Mac.</p>
        ) : (
          paired.map((d) => (
            <div className="row phone-row" key={d.id}>
              <span className="grow">
                <b>{d.name}</b>
                <br />
                <span className="hint">{lastHeard(d.lastSeenAt)}</span>
              </span>
              <button className="danger" onClick={() => unpair(d.id, d.name)}>
                Unpair
              </button>
            </div>
          ))
        )}
      </div>

      <div className="field">
        <label className="check">
          <Toggle
            on={!!status?.pickup.enabled && paired.length + waiting.length > 0}
            disabled={!status || paired.length + waiting.length === 0}
            onChange={(on) => void api.phoneSetPickup(on)}
            label="Import recordings shared by hand"
          />
          <span>Import recordings shared by hand</span>
        </label>
        <p className="hint">
          Files named <code>MeetingScribe_…ogg</code> that arrive in your
          Downloads folder (Quick Share, AirDrop or a cable) become recordings
          automatically. macOS asks once to let Meeting Scribe read Downloads.
          Files already there when you turn this on are left alone.
        </p>
      </div>
    </>
  );
}
