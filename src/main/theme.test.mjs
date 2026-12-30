// Intent: a theme is Slack's four colors, shared as a copied line of hex, like
// Slack ("similar to how slack has. import/export is just hexas copy/pasted");
// Paper stays the default and every text pair reads at 4.5:1 or more (the
// approved theme plan).
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import {
  BUILTIN_THEMES, PAPER, contrast, deriveTheme, parseTheme, surpriseTheme, themeColors, themeVars,
} from "../shared/theme.ts";

// the line in the request's own screenshot of Slack's Import theme dialog
const SLACK_LINE = "#124426, #350D36, #EEB317, #392104";
// Slack's older Aubergine theme string: ten colors, and eight before the top bar
const AUBERGINE =
  "#3F0E40,#350D36,#1164A3,#FFFFFF,#350D36,#FFFFFF,#2BAC76,#CD2553,#350D36,#FFFFFF";

const colors = (text) => {
  const parsed = parseTheme(text);
  assert.ok(parsed.ok, `${text}: ${parsed.error}`);
  return parsed.colors;
};

test("Slack's four colors are taken as they are and copy back as the same line", () => {
  assert.equal(parseTheme(SLACK_LINE).line, SLACK_LINE);
});

test("an older Slack line gives its sidebar, selected, presence and badge colors", () => {
  const four = ["#3F0E40", "#1164A3", "#2BAC76", "#CD2553"];
  assert.deepEqual(colors(AUBERGINE), four);
  assert.deepEqual(colors(AUBERGINE.split(",").slice(0, 8).join(",")), four);
});

test("any other long line gives its first four colors", () => {
  const all = AUBERGINE.split(",");
  for (const n of [5, 6, 7, 9]) {
    assert.deepEqual(colors(all.slice(0, n).join(",")), ["#3F0E40", "#350D36", "#1164A3", "#FFFFFF"], `${n}`);
  }
  assert.deepEqual(colors([...all, "#000000"].join(",")), ["#3F0E40", "#350D36", "#1164A3", "#FFFFFF"]);
});

test("one to three colors are filled out to four", () => {
  assert.deepEqual(colors("#124426, #350D36, #EEB317"), ["#124426", "#350D36", "#EEB317", "#350D36"]);
  assert.deepEqual(colors("#124426 #350D36"), ["#124426", "#350D36", "#350D36", "#350D36"]);
  const [first, second, third, fourth] = colors("#124426");
  assert.equal(first, "#124426");
  assert.notEqual(second, first);
  assert.deepEqual([third, fourth], [second, second]);
});

test("separators, a missing #, short hex and quotes are all read", () => {
  for (const text of [
    "124426 350D36 EEB317 392104",
    "#124426\n#350d36\n#eeb317\n#392104\n",
    "#124426#350D36#EEB317#392104",
    '"#124426; #350D36; #EEB317; #392104"',
  ]) {
    assert.deepEqual(colors(text), SLACK_LINE.split(", "), text);
  }
  assert.deepEqual(colors("#abc, #000, #fff, f00"), ["#AABBCC", "#000000", "#FFFFFF", "#FF0000"]);
});

test("anything that is not a line of hex colors is refused", () => {
  for (const text of ["", "  \n ", "aubergine", "#124426, #350D36, green", "#12442", "#1244261", "rgb(1,2,3)"]) {
    assert.equal(parseTheme(text).ok, false, JSON.stringify(text));
  }
});

test("an empty or bad stored theme is Paper", () => {
  for (const stored of ["", "sepia", "#12", null, undefined, 7, ["#124426"]]) {
    assert.equal(themeColors(stored), null, JSON.stringify(stored));
  }
  assert.deepEqual(themeColors(SLACK_LINE), SLACK_LINE.split(", "));
});

/** every text pair a person reads under a theme, against the surface it is on */
function assertReadable(four, mode) {
  const { page, side } = deriveTheme(four, mode);
  const paper = PAPER[mode];
  const pairs = {
    "sidebar text": [side.tx, side.pn], "sidebar text, raised": [side.tx, side.pn2],
    "sidebar secondary text": [side.dm, side.pn], "sidebar small text": [side.ft, side.pn],
    "sidebar small text, raised": [side.ft, side.pn2], "sidebar links": [side.acci, side.pn],
    "sidebar links, raised": [side.acci, side.pn2], "starting soon": [side.soon, side.pn],
    "failed job": [side.rec, side.pn], "selected meeting": [side.seltx, side.sel],
    "selected meeting details": [side.seldm, side.sel], "selected failed job": [side.selrec, side.sel],
    "new recording button": [side.onacc, side.acc], "action count": [side.badgetx, side.badge],
    "sidebar search hit": [side.marktx, side.hl],
    "page links": [page.acc, paper.bg], "page links on a panel": [page.acc, paper.pn2],
    "button label": [page.onacc, page.acc], "section heading": [page.head, paper.bg],
    "highlighted line": [paper.tx, page.hl], "highlighted line's time": [paper.dm, page.hl],
    "link on the highlight": [page.acci, page.hl], "warning": [paper.rec, paper.bg],
    ...Object.fromEntries([0, 1, 2, 3].flatMap((n) => [
      [`speaker ${n}`, [page[`s${n}`], paper.bg]],
      [`speaker ${n} on the highlight`, [page[`s${n}`], page.hl]],
    ])),
  };
  for (const [name, [text, surface]] of Object.entries(pairs)) {
    assert.ok(contrast(text, surface) >= 4.5,
      `${name}: ${text} on ${surface} is ${contrast(text, surface).toFixed(2)}:1 for ${four} in ${mode}`);
  }
}

test("built-ins, Slack lines and extreme colors stay readable in Light and Dark", () => {
  const lines = [SLACK_LINE, AUBERGINE, ...BUILTIN_THEMES.map((t) => t.line).filter(Boolean)];
  const extremes = ["#000000", "#FFFFFF", "#FFFF00", "#FF0000", "#808080"];
  for (const a of extremes) for (const b of extremes) for (const c of extremes) for (const d of extremes) {
    lines.push([a, b, c, d].join(","));
  }
  for (const line of lines) for (const mode of ["light", "dark"]) assertReadable(colors(line), mode);
});

test("Surprise me gives a line that imports and reads", () => {
  // a fixed sequence, so a failure names the same theme on every run
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let i = 0; i < 200; i++) {
    const line = surpriseTheme(random);
    assert.equal(parseTheme(line).line, line);
    for (const mode of ["light", "dark"]) assertReadable(colors(line), mode);
  }
});

test("a theme leaves the recording bar its own color", () => {
  const set = Object.keys(themeVars(colors(SLACK_LINE), "light"));
  assert.deepEqual(set.filter((name) => /recfill|onrec/.test(name)), []);
});

test("the Paper colors themes are checked against are the stylesheet's", () => {
  const css = fs.readFileSync(new URL("../renderer/src/styles.css", import.meta.url), "utf8");
  const [light, dark] = css.split("@media (prefers-color-scheme: dark)");
  for (const [mode, block] of [["light", light], ["dark", dark.slice(0, dark.indexOf("\n}\n"))]]) {
    for (const [name, value] of Object.entries(PAPER[mode])) {
      const found = block.match(new RegExp(`--${name}: (#[0-9a-f]+);`))?.[1];
      assert.equal(found?.replace(/^#fff$/, "#ffffff"), value, `--${name} in ${mode}`);
    }
  }
});
