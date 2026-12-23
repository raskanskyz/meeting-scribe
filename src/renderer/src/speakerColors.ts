export const SPEAKER_COLORS = [
  "#38bdf8",
  "#a78bfa",
  "#f472b6",
  "#60a5fa",
  "#2dd4bf",
  "#c084fc",
];

// the two channel identities - must match --mic / --call in styles.css
// (canvas + inline SVG can't read CSS custom properties cheaply)
export const CHANNEL_COLORS = { mic: "#f5a524", call: "#38bdf8" } as const;
