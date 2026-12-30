import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Check, Copy, Sparkles } from "lucide-react";
import { api } from "../api";
import {
  BUILTIN_THEMES,
  PAPER_LINE,
  parseTheme,
  surpriseTheme,
  themeColors,
} from "../../../shared/theme";
import type { Settings } from "../../../shared/types";

interface Props {
  theme: string;
  myTheme: string;
  onSave: (patch: Partial<Settings>) => void;
}

function Swatch({ line }: { line: string }) {
  return (
    <span className="theme-strip" aria-hidden="true">
      {(themeColors(line) ?? themeColors(PAPER_LINE)!).map((color, i) => (
        <i key={i} style={{ background: color }} />
      ))}
    </span>
  );
}

export default function ThemeColors({ theme, myTheme, onSave }: Props) {
  const [copied, setCopied] = useState(false);
  const [importing, setImporting] = useState(false);
  // a bad stored value is drawn as Paper, so it is picked and copied as Paper
  const stored = (value: string) => themeColors(value)?.join(", ") ?? "";
  const current = stored(theme);
  const mine = stored(myTheme);
  const cards = mine ? [...BUILTIN_THEMES, { name: "Yours", line: mine }] : BUILTIN_THEMES;
  // a pasted line that equals a built-in is shown as the built-in
  const picked = cards.find((t) => t.line === current)?.name;
  const line = current || PAPER_LINE;

  useEffect(() => setCopied(false), [current]);

  const own = (next: string) => onSave({ theme: next, myTheme: next });

  return (
    <fieldset className="field theme-colors">
      <legend>Theme colors</legend>
      <div className="palettes">
        {cards.map((t) => (
          <label key={t.name} className={picked === t.name ? "theme palette on" : "theme palette"}>
            <input
              type="radio"
              name="theme-colors"
              checked={picked === t.name}
              onChange={() => onSave({ theme: t.line })}
            />
            <Swatch line={t.line} />
            {t.name}
          </label>
        ))}
      </div>
      <div className="row">
        <button
          onClick={async () => {
            await api.copyText(line);
            setCopied(true);
          }}
        >
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}{" "}
          {copied ? "Copied" : "Copy"}
        </button>
        <button onClick={() => setImporting(true)}>
          <ArrowUp size={12} aria-hidden="true" /> Import
        </button>
        <button onClick={() => own(surpriseTheme())}>
          <Sparkles size={12} aria-hidden="true" /> Surprise me
        </button>
      </div>
      <code>{line}</code>
      <p className="hint">Paper is the default look.</p>
      {importing && (
        <ImportTheme
          onClose={() => setImporting(false)}
          onApply={(next) => {
            setImporting(false);
            own(next);
          }}
        />
      )}
    </fieldset>
  );
}

function ImportTheme({ onApply, onClose }: { onApply: (line: string) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const parsed = parseTheme(text);

  useLayoutEffect(() => {
    const box = dialog.current!;
    box.showModal();
    // a layout effect's cleanup closes the dialog while it is still in the page,
    // which is what gives focus back to Import
    return () => box.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="import-theme"
      aria-labelledby="import-theme-title"
      // Settings closes on Escape and wraps Tab itself; neither may reach it
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (parsed.ok) onApply(parsed.line);
        }}
      >
        <h2 id="import-theme-title" className="modal-title">Import theme</h2>
        <label htmlFor="theme-line">Paste in a theme string</label>
        <input
          id="theme-line"
          type="text"
          autoFocus
          spellCheck={false}
          placeholder="#124426, #350D36, #EEB317, #392104"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="import-theme-result" aria-live="polite">
          {!text.trim() ? (
            <p className="hint">
              Import Slack theme strings. We'll adapt the colors as best we can to preserve contrast.
            </p>
          ) : parsed.ok ? (
            <>
              <Swatch line={parsed.line} />
              <p className="hint">{parsed.note || "4 colors."}</p>
            </>
          ) : (
            <p className="store-error">{parsed.error}</p>
          )}
        </div>
        <div className="modal-foot">
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={!parsed.ok}>Apply</button>
        </div>
      </form>
    </dialog>
  );
}
