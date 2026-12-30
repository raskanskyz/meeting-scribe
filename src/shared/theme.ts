/** A theme is four hex colors in Slack's order: sidebar, selected/accent,
 *  highlight, attention. It is stored and shared as the pasted line; every
 *  color drawn is derived from it, moved in lightness until its text reads. */

export type ThemeMode = "light" | "dark";

/** Paper is the stylesheet's own look and sets nothing; this line is what Copy
 *  gives for it and what its swatch shows. */
export const PAPER_LINE = "#EEE7DA, #A4322A, #F7E7A6, #A4322A";

export const BUILTIN_THEMES: { name: string; line: string }[] = [
  { name: "Paper", line: "" },
  { name: "Pine", line: "#1E3A2F, #3B8C6E, #E8B93E, #C2552E" },
  { name: "Plum", line: "#3D1F45, #8A5CC2, #3FB68B, #D2456B" },
  { name: "Harbor", line: "#16324F, #2E86C8, #F0C330, #D1495B" },
  { name: "Graphite", line: "#2B2D31, #6173E0, #9BC53D, #E0743C" },
];

/** The stylesheet's Paper colors that derivation reads or checks against;
 *  theme.test.mjs holds them equal to styles.css. */
export const PAPER = {
  light: {
    bg: "#f6f1e8", pn: "#eee7da", pn2: "#fbf8f2", tx: "#1f1b16", dm: "#5f564a",
    rec: "#c2362b", s0: "#2f6f73", s1: "#8a4a2f", s2: "#6a4c93", s3: "#a8741a",
    recfill: "#a4322a", onrec: "#ffffff",
  },
  dark: {
    bg: "#1c1915", pn: "#171411", pn2: "#221f1a", tx: "#ece4d6", dm: "#b1a694",
    rec: "#e0705f", s0: "#6fb8bc", s1: "#d9916f", s2: "#a88fd0", s3: "#d9a94e",
    recfill: "#e0705f", onrec: "#1c1915",
  },
} as const;

type Triple = [number, number, number];

const rgb = (h: string) =>
  [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as Triple;
const lin = (c: number) =>
  c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
const gam = (c: number) =>
  c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;

const lum = (h: string) => {
  const [r, g, b] = rgb(h).map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** WCAG contrast ratio of two #rrggbb colors. */
export function contrast(a: string, b: string): number {
  const x = lum(a);
  const y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** #rrggbb as OKLab */
function lab(h: string): Triple {
  const [r, g, b] = rgb(h).map(lin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function linearRgb(L: number, a: number, b: number): Triple {
  const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3);
  const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3);
  const s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3);
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** OKLab as #rrggbb; a color outside sRGB loses chroma, not hue or lightness */
function hex(L: number, a: number, b: number): string {
  L = Math.max(0, Math.min(1, L));
  let k = 1;
  let c = linearRgb(L, a, b);
  for (let i = 0; i < 40; i++) {
    c = linearRgb(L, a * k, b * k);
    if (c.every((v) => v >= -0.0005 && v <= 1.0005)) break;
    k *= 0.92;
  }
  return "#" + c
    .map((v) => Math.round(gam(Math.max(0, Math.min(1, v))) * 255).toString(16).padStart(2, "0"))
    .join("");
}

function mix(a: string, b: string, t: number): string {
  const x = lab(a);
  const y = lab(b);
  return hex(x[0] * (1 - t) + y[0] * t, x[1] * (1 - t) + y[1] * t, x[2] * (1 - t) + y[2] * t);
}

const passes = (c: string, bgs: string[], min: number) =>
  bgs.every((bg) => contrast(c, bg) >= min);

/** keep the hue, move lightness the shortest way until every background reads */
function fit(c: string, bgs: string[], min: number): string {
  if (passes(c, bgs, min)) return c;
  const [L, a, b] = lab(c);
  for (let d = 0.01; d <= 1; d += 0.01) {
    for (const t of [L - d, L + d]) {
      if (t < 0 || t > 1) continue;
      const h = hex(t, a, b);
      if (passes(h, bgs, min)) return h;
    }
  }
  return contrast("#000000", bgs[0]) > contrast("#ffffff", bgs[0]) ? "#000000" : "#ffffff";
}

const ink = (bg: string) =>
  contrast("#ffffff", bg) >= contrast("#000000", bg) ? "#ffffff" : "#000000";

/** a surface that carries white or black text at 7:1 */
function surface(c: string): string {
  const i = ink(c);
  if (contrast(i, c) >= 7) return c;
  const [start, a, b] = lab(c);
  const step = i === "#ffffff" ? -0.01 : 0.01;
  for (let L = start; L >= 0 && L <= 1; L += step) {
    const h = hex(L, a, b);
    if (contrast(i, h) >= 7) return h;
  }
  return i === "#ffffff" ? "#000000" : "#ffffff";
}

export type ParsedTheme =
  | { ok: true; colors: string[]; line: string; note: string }
  | { ok: false; error: string };

/** A pasted line of hex colors as this app's four. */
export function parseTheme(text: string): ParsedTheme {
  const raw = text
    .trim()
    .split(/[\s,;]+|(?=#)/)
    .map((s) => s.replace(/^["'`([]+|["'`)\].]+$/g, ""))
    .filter(Boolean);
  if (!raw.length) {
    return { ok: false, error: "Paste a line of hex colors, such as #124426, #350D36, #EEB317, #392104." };
  }
  const found: string[] = [];
  for (const word of raw) {
    let h = word.replace(/^#/, "");
    if (/^[0-9a-f]{3}$/i.test(h)) h = h.replace(/./g, "$&$&");
    if (!/^[0-9a-f]{6}$/i.test(h)) {
      return { ok: false, error: `"${word.slice(0, 24)}" is not a hex color. Nothing was changed.` };
    }
    found.push("#" + h.toUpperCase());
  }
  const n = found.length;
  let colors: string[];
  let note = "";
  if (n === 8 || n === 10) {
    // Slack's older line: column, menu hover, selected, selected text, hover,
    // text, presence, badge, then the two top bar colors
    colors = [found[0], found[2], found[6], found[7]];
    note = `Older Slack line of ${n} colors: using its sidebar, selected, presence and badge colors.`;
  } else if (n >= 4) {
    colors = found.slice(0, 4);
    if (n > 4) note = `${n} colors: using the first 4.`;
  } else {
    const [a, second, third] = found;
    let b = second;
    if (!b) {
      const [L, x, y] = lab(a);
      b = hex(L < 0.6 ? L + 0.25 : L - 0.25, x, y).toUpperCase();
    }
    colors = [a, b, third ?? b, b];
    note = `${n} ${n === 1 ? "color" : "colors"}: the missing ones are filled from ${n === 1 ? "it" : "the second"}.`;
  }
  return { ok: true, colors, line: colors.join(", "), note };
}

/** The colors of a stored setting; null (Paper) for an empty or bad one. */
export function themeColors(stored: unknown): string[] | null {
  if (typeof stored !== "string") return null;
  const parsed = parseTheme(stored);
  return parsed.ok ? parsed.colors : null;
}

/** Every color a theme sets. `page` is the reading page, which stays Paper
 *  apart from these; `side` is the meeting list, recolored whole. */
export function deriveTheme(colors: string[], mode: ThemeMode) {
  const P = PAPER[mode];
  const [sidebar, accent, highlight, attention] = colors;

  let bg = sidebar;
  // a bright sidebar beside the dark page would glare
  if (mode === "dark") {
    const [L, a, b] = lab(bg);
    if (L > 0.34) bg = hex(0.34, a, b);
  }
  bg = surface(bg);
  const tx = ink(bg);
  const raised = mix(bg, tx, 0.07);
  const both = [bg, raised];
  const sideAcc = fit(accent, both, 3);
  const onSideAcc = ink(sideAcc);
  const badge = fit(attention, [bg], 3);

  const pages = [P.bg, P.pn, P.pn2];
  let t = 0.36;
  let hl: string;
  do {
    hl = mix(P.bg, highlight, t);
    t -= 0.02;
  } while (t > 0 && !(contrast(P.tx, hl) >= 7 && contrast(P.dm, hl) >= 4.5));
  if (t <= 0) hl = P.bg;
  const acc = fit(accent, [...pages, hl], 4.5);

  const page = {
    hl,
    acc,
    acci: acc,
    onacc: contrast("#ffffff", acc) >= contrast("#1c1915", acc) ? "#ffffff" : "#1c1915",
    head: fit(attention, pages, 4.5),
    s0: fit(P.s0, [P.bg, hl], 4.5),
    s1: fit(P.s1, [P.bg, hl], 4.5),
    s2: fit(P.s2, [P.bg, hl], 4.5),
    s3: fit(P.s3, [P.bg, hl], 4.5),
  };
  const side = {
    bg,
    pn: bg,
    pn2: raised,
    ln: mix(bg, tx, 0.18),
    tgoff: mix(bg, tx, 0.3),
    tx,
    dm: fit(mix(tx, bg, 0.2), both, 4.5),
    ft: fit(mix(tx, bg, 0.3), both, 4.5),
    acc: sideAcc,
    acci: fit(accent, both, 4.5),
    onacc: onSideAcc,
    rec: fit(P.rec, both, 4.5),
    sel: sideAcc,
    seltx: onSideAcc,
    seldm: fit(mix(onSideAcc, sideAcc, 0.15), [sideAcc], 4.5),
    selrec: fit(P.rec, [sideAcc], 4.5),
    badge,
    badgetx: ink(badge),
    soon: fit(attention, both, 4.5),
    // a search hit keeps the page's highlight and text, whatever the sidebar is
    hl,
    marktx: P.tx,
  };
  return { page, side, scheme: tx === "#ffffff" ? "dark" : "light" };
}

/** The custom properties a theme puts on the root element; styles.css hands
 *  the --side- ones to the meeting list. */
export function themeVars(colors: string[], mode: ThemeMode): Record<string, string> {
  const { page, side, scheme } = deriveTheme(colors, mode);
  const vars: Record<string, string> = { "--side-scheme": scheme };
  for (const [name, value] of Object.entries(page)) vars[`--${name}`] = value;
  for (const [name, value] of Object.entries(side)) vars[`--side-${name}`] = value;
  return vars;
}

/** A random theme line: a dark-to-middle sidebar with related or opposed accents. */
export function surpriseTheme(random: () => number = Math.random): string {
  const hue = random() * 360;
  const offset = [30, -30, 150, 180, 210][Math.floor(random() * 5)];
  const lch = (L: number, C: number, H: number) =>
    hex(L, C * Math.cos((H * Math.PI) / 180), C * Math.sin((H * Math.PI) / 180)).toUpperCase();
  return [
    lch(0.26 + random() * 0.14, 0.05 + random() * 0.07, hue),
    lch(0.55, 0.13, hue + offset),
    lch(0.82, 0.13, hue + 60 + random() * 240),
    lch(0.58, 0.17, random() * 360),
  ].join(", ");
}
