import { useRef, useState } from "react";
import { api } from "../api";
import Toggle from "./Toggle";
import type {
  StoreConfig,
  StoreKeys,
  StoreRole,
  StoreState,
  StoreTestResult,
} from "../../../shared/types";

type Existing = StoreConfig & { hasKeys: boolean };

interface Props {
  /** a connected store to edit; absent connects a new one */
  existing?: Existing;
  /** Offline mode is on: Test connection and everything that reaches a store is unavailable */
  offline: boolean;
  /** the part of the store Test connection checks; the Shared library form uses "library" */
  role?: StoreRole;
  /** the state after a save */
  onSaved: (state: StoreState) => void;
  onCancel?: () => void;
}

/**
 * The one Connect a store form, shown wherever a store is used (first in
 * Settings, Shared library; later in Phone, Away route). The secret access key
 * is typed here and sent to the main process once; it never comes back.
 */
export default function ConnectStoreForm({ existing, offline, role = "library", onSaved, onCancel }: Props) {
  const [name, setName] = useState(existing?.name ?? "");
  const [endpoint, setEndpoint] = useState(existing?.endpoint ?? "");
  const [region, setRegion] = useState(existing?.region ?? "us-east-1");
  const [bucket, setBucket] = useState(existing?.bucket ?? "");
  const [prefix, setPrefix] = useState(existing?.prefix ?? "");
  const [pathStyle, setPathStyle] = useState(existing?.pathStyle ?? true);
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const canKeepKeys = !!existing?.hasKeys;
  const [replaceKeys, setReplaceKeys] = useState(!canKeepKeys);
  const [testing, setTesting] = useState(false);
  // a result belongs to the exact inputs it tested; any edit makes it obsolete
  const [tested, setTested] = useState<{ inputs: string; result: StoreTestResult } | null>(null);
  const [saveError, setSaveError] = useState<{ inputs: string; message: string } | null>(null);

  const inputs = JSON.stringify([
    endpoint,
    region,
    bucket,
    prefix,
    pathStyle,
    replaceKeys ? [accessKeyId, secretAccessKey] : null,
  ]);
  const inputsNow = useRef(inputs);
  inputsNow.current = inputs;
  const result = tested?.inputs === inputs ? tested.result : null;
  const error = saveError?.inputs === inputs ? saveError.message : "";

  const keys: StoreKeys | undefined = replaceKeys ? { accessKeyId: accessKeyId.trim(), secretAccessKey } : undefined;
  const complete =
    !!endpoint.trim() &&
    !!region.trim() &&
    !!bucket.trim() &&
    (replaceKeys ? !!accessKeyId.trim() && !!secretAccessKey : true);

  const config = (): StoreConfig => ({
    id: existing?.id ?? "",
    name: name.trim() || bucket.trim(),
    kind: "s3",
    endpoint,
    region,
    bucket,
    prefix,
    pathStyle,
    // set from Settings, not from this form: editing the address keeps it
    ...(existing?.shareAudio ? { shareAudio: true } : {}),
  });

  const test = async () => {
    const sent = inputs;
    setTesting(true);
    setTested(null);
    let outcome: StoreTestResult;
    try {
      outcome = await api.storeTest(config(), keys, role);
    } catch (e) {
      outcome = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    if (inputsNow.current === sent) setTested({ inputs: sent, result: outcome });
    setTesting(false);
  };

  const save = async () => {
    setSaveError(null);
    try {
      const { id: _id, ...rest } = config();
      onSaved(await api.storeSave(existing ? { ...rest, id: existing.id } : rest, keys));
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setSaveError({ inputs, message: message.replace(/^Error invoking remote method 'store:save': (?:\w+Error: |Error: )?/, "") });
    }
  };

  return (
    <form
      className="connect-store"
      aria-label="Connect a store"
      onSubmit={(e) => {
        e.preventDefault();
        if (complete) save();
      }}
    >
      <div className="field">
        <label htmlFor="cs-name">Name</label>
        <input id="cs-name" value={name} placeholder="Team library" onChange={(e) => setName(e.target.value)} />
      </div>

      <div className="field">
        <label htmlFor="cs-endpoint">Endpoint</label>
        <input
          id="cs-endpoint"
          value={endpoint}
          placeholder="https://s3.eu-west-1.amazonaws.com"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(e) => setEndpoint(e.target.value)}
        />
        <p className="hint">Use https://. Plain http:// works only for a server on this Mac.</p>
      </div>
      <div className="row" style={{ alignItems: "flex-start", gap: 16 }}>
        <div className="field">
          <label htmlFor="cs-region">Region</label>
          <input id="cs-region" className="short" value={region} spellCheck={false} onChange={(e) => setRegion(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="cs-bucket">Bucket</label>
          <input id="cs-bucket" value={bucket} spellCheck={false} onChange={(e) => setBucket(e.target.value)} />
        </div>
      </div>
      {replaceKeys ? (
        <>
          <div className="field">
            <label htmlFor="cs-akid">Access key ID</label>
            <input id="cs-akid" value={accessKeyId} spellCheck={false} autoComplete="off" onChange={(e) => setAccessKeyId(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="cs-secret">Secret access key</label>
            <input id="cs-secret" type="password" value={secretAccessKey} autoComplete="off" onChange={(e) => setSecretAccessKey(e.target.value)} />
          </div>
        </>
      ) : (
        <div className="field">
          <span className="lbl">Access keys</span>
          <div className="row">
            <span className="badge ok">Saved on this Mac</span>
            <button type="button" onClick={() => setReplaceKeys(true)}>Replace keys</button>
          </div>
        </div>
      )}
      <div className="field">
        <label className="check">
          <Toggle on={pathStyle} onChange={setPathStyle} label="Path-style addressing" />
          <span>Path-style addressing</span>
        </label>
        <p className="hint">
          Bucket in the address path (endpoint/bucket) rather than the host name. Leave it on for
          most S3-compatible services and local servers.
        </p>
      </div>
      <div className="field">
        <label htmlFor="cs-prefix">Folder inside the bucket (optional)</label>
        <input id="cs-prefix" value={prefix} placeholder="meeting-scribe" spellCheck={false} onChange={(e) => setPrefix(e.target.value)} />
      </div>

      <div className="row">
        <button type="button" onClick={test} disabled={!complete || testing || offline}>
          {testing ? "Testing…" : "Test connection"}
        </button>
        <button type="submit" className="primary" disabled={!complete}>
          {existing ? "Save changes" : "Connect"}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      <p className="hint store-status" role="status" aria-live="polite">
        {result?.ok && <span className="badge ok">Connected - wrote, read and deleted a test object</span>}
        {result && !result.ok && <span className="store-error">{result.error}</span>}
        {error && (result?.ok !== false || result.error !== error) && <span className="store-error">{error}</span>}
      </p>
      {offline && <p className="hint">Offline mode is on, so Test connection is unavailable. Switch it off under Privacy to test.</p>}
    </form>
  );
}
