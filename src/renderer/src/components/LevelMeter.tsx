import { useEffect, useRef } from "react";

interface Props {
  /** null draws an empty meter */
  analyser: AnalyserNode | null;
  /** RMS of the last window, about 20 times a second */
  onLevel?: (rms: number) => void;
  label: string;
}

// 20 fps is plenty for a level meter and a fraction of the battery cost of 60
const FRAME_MS = 50;

/** A horizontal level bar for one live audio track. */
export default function LevelMeter({ analyser, onLevel, label }: Props) {
  const ref = useRef<HTMLSpanElement>(null);
  const onLevelRef = useRef(onLevel);
  onLevelRef.current = onLevel;

  useEffect(() => {
    const el = ref.current!;
    if (!analyser) {
      el.style.setProperty("--lv", "0");
      return;
    }
    const data = new Float32Array(analyser.fftSize);
    let raf = 0;
    let last = 0;
    let shown = 0;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (now - last < FRAME_MS) return;
      last = now;
      analyser.getFloatTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
      const rms = Math.sqrt(sum / data.length);
      onLevelRef.current?.(rms);
      // speech sits around 0.02-0.2 RMS; the square root spreads that range
      // over the bar, and the decay keeps it from flickering between words
      const level = Math.min(1, Math.sqrt(rms) * 2.2);
      shown = level > shown ? level : shown * 0.8 + level * 0.2;
      el.style.setProperty("--lv", shown.toFixed(3));
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [analyser]);

  return (
    <span className="meter" ref={ref} role="img" aria-label={label}>
      <i />
    </span>
  );
}
