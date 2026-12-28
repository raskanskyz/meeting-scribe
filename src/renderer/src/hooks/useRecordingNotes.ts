import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { lastSave, type LastSave } from "../lastSave";
import { MARKERS_MAX, type Marker } from "../../../shared/types";
import type { useRecorder } from "./useRecorder";

// typing is stored at most this often; a marker is stored at once
const SAVE_EVERY_MS = 800;
// the longest Stop waits for notes and stills still on their way to disk
const FLUSH_MS = 2000;

/**
 * The notes and markers of the recording in progress. They live here while it
 * runs and are stored in its folder as they change, so a crash loses at most
 * the last moment of typing. Nothing here touches the recorders: a marker
 * reads the clock and copies one frame.
 */
export function useRecordingNotes(recorder: ReturnType<typeof useRecorder>) {
  const { status, phase, sessionId, clock, grabStill } = recorder;
  const [notes, setNotesState] = useState("");
  const [markers, setMarkersState] = useState<Marker[]>([]);
  const [saveFailed, setSaveFailed] = useState(false);
  // what is typed and flagged as of the last event; a save reads this, never
  // a render's copy
  const doc = useRef<{ notes: string; markers: Marker[] }>({
    notes: "",
    markers: [],
  });
  const nextId = useRef(1);
  const timer = useRef<number | undefined>(undefined);
  const touched = useRef(false);
  const stills = useRef(new Set<Promise<void>>());

  const setMarkers = useCallback((next: Marker[]) => {
    doc.current.markers = next;
    setMarkersState(next);
  }, []);

  /** Stores what is typed and flagged now; false when main did not store it. */
  const save = useCallback(async (): Promise<boolean> => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    const id = sessionId();
    if (!id) return false;
    // `still` is main's to set: it names a still only once the file exists
    const stored = await api
      .recNotes(id, {
        notes: doc.current.notes,
        markers: doc.current.markers.map(({ id, t, note }) => ({
          id,
          t,
          note,
        })),
      })
      .then(
        // null: main no longer takes notes for this recording
        (kept) => kept !== null,
        () => false,
      );
    setSaveFailed(!stored);
    return stored;
  }, [sessionId]);

  const saveSoon = useCallback(() => {
    touched.current = true;
    // not restarted by each key: steady typing must still reach the disk
    timer.current ??= window.setTimeout(() => void save(), SAVE_EVERY_MS);
  }, [save]);

  const setNotes = useCallback(
    (text: string) => {
      doc.current.notes = text;
      setNotesState(text);
      saveSoon();
    },
    [saveSoon],
  );

  const setMarkerNote = useCallback(
    (id: number, note: string) => {
      setMarkers(
        doc.current.markers.map((m) => (m.id === id ? { ...m, note } : m)),
      );
      saveSoon();
    },
    [setMarkers, saveSoon],
  );

  /** Flags this moment; returns the new marker's id, or null when nothing is recording. */
  const addMarker = useCallback((): number | null => {
    const session = sessionId();
    const now = phase();
    // a press that lands after Stop was clicked belongs to no recording
    if (!session || (now !== "recording" && now !== "paused")) return null;
    if (doc.current.markers.length >= MARKERS_MAX) return null;
    const id = nextId.current++;
    setMarkers([...doc.current.markers, { id, t: clock(), note: "" }]);
    // the frame is copied now, in the turn of the press; encoding and storing
    // it happen behind the recording
    const frame = grabStill();
    touched.current = true;
    void save();
    const job = (async () => {
      const blob = await frame;
      // removed while the still was being encoded
      if (!blob || !doc.current.markers.some((m) => m.id === id)) return;
      const name = await api.recStill(session, id, await blob.arrayBuffer());
      if (name && sessionId() === session)
        setMarkers(
          doc.current.markers.map((m) =>
            m.id === id ? { ...m, still: name } : m,
          ),
        );
    })().catch(() => {});
    stills.current.add(job);
    void job.finally(() => stills.current.delete(job));
    return id;
  }, [phase, sessionId, clock, grabStill, setMarkers, save]);

  /** Removes a marker; main deletes its still with it. */
  const removeMarker = useCallback(
    (id: number) => {
      setMarkers(doc.current.markers.filter((m) => m.id !== id));
      touched.current = true;
      void save();
    },
    [setMarkers, save],
  );

  /**
   * Stores what is typed and waits, briefly, for stills still being written.
   * A recording that was never typed in or flagged sends nothing. The result
   * says whether the notes and markers were stored within that wait, and
   * whether anything was still on its way: the recording page is leaving, so
   * its own warning would never be seen and the caller has to say so where
   * the person lands.
   */
  const flush = useCallback(
    async (): Promise<LastSave> =>
      touched.current
        ? lastSave(save(), stills.current, FLUSH_MS)
        : { stored: true, late: null },
    [save],
  );

  // the next recording starts empty, however the last one ended
  useEffect(() => {
    if (status !== "idle") return;
    window.clearTimeout(timer.current);
    timer.current = undefined;
    touched.current = false;
    nextId.current = 1;
    doc.current = { notes: "", markers: [] };
    setNotesState("");
    setMarkersState([]);
    setSaveFailed(false);
  }, [status]);

  return {
    notes,
    markers,
    saveFailed,
    setNotes,
    setMarkerNote,
    addMarker,
    removeMarker,
    flush,
  };
}
