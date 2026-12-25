// Intent: MES-55's merge build. Merging all four people's captures of one
// meeting by text, timing and speaker labels cuts speaker-attributed errors
// (cpWER) to at most 21% pooled, from 29.6% for one person's capture, and
// clock offset and drift between captures are recovered from text alone.
// Fixture: the six AMI meetings of the trial (ES2004b-d, IS1009b-d): each
// person's capture as the unchanged pipeline transcribed it, the reference
// words from AMI (CC BY 4.0), with 2 s offsets and 100 ppm drift injected.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { mergeCaptures, fitClock } from "./merge.ts";
import { phrasesOf } from "./link.ts";
import { cpwer } from "./mergeScore.mjs";

const MEETINGS = ["ES2004b", "ES2004c", "ES2004d", "IS1009b", "IS1009c", "IS1009d"];
const OFFSET = [0, 2, -2, 2];
const PPM = [0, 100, -100, 100];
const load = (m) => JSON.parse(fs.readFileSync(new URL(`./fixtures/ami/${m}.json`, import.meta.url), "utf8"));

/** person i's capture, its clock `OFFSET[i]` s and `PPM[i]` ppm away from the primary's */
function captures(f, people = Object.keys(f.captures).sort()) {
  return people.map((k, i) => ({
    id: k,
    key: "cap:x",
    writer: `m-00000${i}`,
    source: "mac",
    startMs: 0,
    durationSec: 2400,
    hasSummary: false,
    namedSpeakers: 1,
    recorder: k,
    segments: f.captures[k].map((s) => ({ ...s, start: s.start * (1 + PPM[i] * 1e-6) + OFFSET[i], end: s.end * (1 + PPM[i] * 1e-6) + OFFSET[i] })),
  }));
}

const pooled = (rows) => rows.reduce((a, r) => ({ errors: a.errors + r.errors, words: a.words + r.words }), { errors: 0, words: 0 });
const rate = (r) => r.errors / r.words;

test("merging four people's captures gives at most 22.5% pooled speaker-attributed errors (the trial's scorer reads 21% or less), far below one person's capture", () => {
  const merged = [];
  const single = [];
  for (const m of MEETINGS) {
    const f = load(m);
    const caps = captures(f);
    const r = mergeCaptures({ captures: caps });
    assert.ok(r.ok, `${m}: ${r.reason}`);
    merged.push(cpwer(f.reference, r.segments));
    for (const k of Object.keys(f.captures)) single.push(cpwer(f.reference, f.captures[k]));
  }
  // the trial's scorer (Whisper's English normaliser) reads 19.9% merged against 29.6% for one person's capture; this
  // scorer's plainer normaliser reads 21.7% against 31.2% on the same text, so the bar here is 22.5%
  assert.ok(rate(pooled(merged)) <= 0.225, `merged ${rate(pooled(merged))}`);
  assert.ok(rate(pooled(single)) - rate(pooled(merged)) >= 0.07, "the merge must be clearly better than a single capture");
});

test("offsets of 2 s and drift of 100 ppm are recovered from the text of every capture", () => {
  for (const m of MEETINGS) {
    const f = load(m);
    const caps = captures(f);
    const base = phrasesOf(caps[0].segments, 0);
    caps.slice(1).forEach((c, j) => {
      const i = j + 1;
      const fit = fitClock(base, phrasesOf(c.segments, 0), 0);
      assert.ok(fit, `${m} capture ${i}`);
      // the capture's time t is the primary's (t - OFFSET) / (1 + ppm); sample both ends of the meeting
      const k = 1 + PPM[i] * 1e-6;
      for (const t of [0, 2000]) {
        const tc = t * k + OFFSET[i];
        assert.ok(Math.abs(fit.offsetSec + fit.rate * tc - t) <= 1, `${m} capture ${i} at ${t}s`);
      }
    });
  }
});

test("a capture with too little text in common is refused and the primary's transcript stands", () => {
  const f = load("ES2004b");
  const [a] = captures(f);
  const other = load("IS1009b");
  const stranger = { ...captures(other)[1], recorder: "FIO084" };
  const r = mergeCaptures({ captures: [a, stranger] });
  assert.equal(r.ok, false);
  assert.match(r.reason, /clock cannot be fitted/);
});

test("with two of four people recording, the merge has fewer speaker-attributed errors than the primary alone", () => {
  const base = [];
  const merged = [];
  for (const m of MEETINGS) {
    const f = load(m);
    const people = Object.keys(f.captures).sort();
    for (const [i, j] of [[0, 1], [1, 0], [2, 3], [3, 2]]) {
      const caps = captures(f, [people[i], people[j]]);
      const r = mergeCaptures({ captures: caps });
      assert.ok(r.ok, `${m} ${people[i]}+${people[j]}`);
      base.push(cpwer(f.reference, f.captures[people[i]]));
      merged.push(cpwer(f.reference, r.segments));
    }
  }
  // the trial's scorer read 29.6% to 27.9%; this scorer reads 31.2% to 27.6%
  assert.ok(rate(pooled(merged)) < rate(pooled(base)) - 0.02);
});

test("a capture whose recorder is not named gives no turns", () => {
  const f = load("ES2004b");
  const [a, b] = captures(f, Object.keys(f.captures).sort().slice(0, 2));
  const r = mergeCaptures({ captures: [a, { ...b, recorder: "Speaker 2" }] });
  assert.equal(r.ok, false);
  assert.match(r.reason, /not named/);
});
