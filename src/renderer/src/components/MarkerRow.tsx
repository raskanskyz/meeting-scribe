import { useState } from "react";
import { Flag } from "lucide-react";
import { fmtTs } from "../fmt";
import { textDir } from "../textDir";
import type { Marker } from "../../../shared/types";

interface Props {
  recId: string;
  marker: Marker;
  /** left out when there is nothing to play */
  onSeek?: (sec: number) => void;
  onStill: (marker: Marker) => void;
}

/** A marker in the transcript's two columns: when it was pressed, then its
 *  note and the still saved with it. */
export default function MarkerRow({ recId, marker, onSeek, onStill }: Props) {
  // a still deleted from the folder by hand shows as no still, not a broken one
  const [gone, setGone] = useState(false);
  const at = fmtTs(marker.t);
  return (
    <div
      className="seg mark"
      dir={marker.note ? textDir(marker.note) : undefined}
    >
      <button
        className="seg-who"
        title={onSeek ? "Play from here" : undefined}
        disabled={!onSeek}
        onClick={() => onSeek?.(marker.t)}
      >
        <b>
          <Flag size={11} aria-hidden="true" /> Marker
        </b>
        <time>{at}</time>
      </button>
      <div className="mark-body">
        {marker.note ? (
          <p className="mark-note">{marker.note}</p>
        ) : (
          <p className="mark-note none">No note</p>
        )}
        {marker.still && !gone && (
          <button
            className="mark-still"
            title="Show the still at full size"
            onClick={() => onStill(marker)}
          >
            <img
              src={`media://rec/${recId}/${marker.still}`}
              alt={`The recorded screen at ${at}`}
              loading="lazy"
              onError={() => setGone(true)}
            />
          </button>
        )}
      </div>
    </div>
  );
}
