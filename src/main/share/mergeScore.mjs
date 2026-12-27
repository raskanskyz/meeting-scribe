// Speaker-attributed word errors (cpWER): each speaker's words are joined in
// time order, hypothesis speakers are matched to reference speakers in the
// way that gives the fewest errors, and the errors are divided by reference words.
const FILLERS = new Set(["huh", "mm", "hmm", "mhm", "mmm", "ah", "eh", "er", "erm", "uh", "um"]);

export const words = (text) =>
  text
    .toLowerCase()
    .replace(/['’`]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !FILLERS.has(w));

function distance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

const streams = (segs) => {
  const m = new Map();
  for (const s of [...segs].sort((a, b) => a.start - b.start)) m.set(s.speaker, [...(m.get(s.speaker) ?? []), ...words(s.text)]);
  return m;
};

export function cpwer(ref, hyp) {
  const R = [...streams(ref).values()];
  const H = [...streams(hyp).values()];
  const total = R.reduce((n, r) => n + r.length, 0);
  // reference speakers are few (four), so every assignment is tried; a hypothesis speaker beyond them costs its insertions
  const cost = R.map((r) => H.map((h) => distance(r, h)));
  let best = Infinity;
  const used = new Set();
  const walk = (i, sum) => {
    if (sum >= best) return;
    if (i === R.length) {
      const extra = H.reduce((n, h, j) => n + (used.has(j) ? 0 : h.length), 0);
      best = Math.min(best, sum + extra);
      return;
    }
    walk(i + 1, sum + R[i].length); // this reference speaker has no hypothesis speaker
    for (let j = 0; j < H.length; j++) {
      if (used.has(j)) continue;
      used.add(j);
      walk(i + 1, sum + cost[i][j]);
      used.delete(j);
    }
  };
  walk(0, 0);
  return { errors: best, words: total };
}
