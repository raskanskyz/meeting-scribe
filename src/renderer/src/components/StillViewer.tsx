import { useEffect, useRef } from "react";
import { fmtTs } from "../fmt";
import { useModalFocus } from "../modalFocus";
import { textDir } from "../textDir";
import type { Marker } from "../../../shared/types";

interface Props {
  recId: string;
  marker: Marker;
  onClose: () => void;
}

/** A marker's still at the size it was saved. */
export default function StillViewer({ recId, marker, onClose }: Props) {
  const box = useRef<HTMLDivElement>(null);
  useModalFocus(box);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const at = fmtTs(marker.t);
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal still-view"
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={`The recorded screen at ${at}`}
        onClick={(e) => e.stopPropagation()}
      >
        <img
          src={`media://rec/${recId}/${marker.still}`}
          alt={`The recorded screen at ${at}`}
        />
        <div className="still-foot">
          <p dir={marker.note ? textDir(marker.note) : undefined}>
            <time>{at}</time>
            {marker.note}
          </p>
          <button onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
