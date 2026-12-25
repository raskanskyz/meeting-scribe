const midnight = (d: Date) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** whole calendar days from `then` to `now` (positive = in the past) */
const daysAgo = (then: Date, now = new Date()) =>
  Math.round((midnight(now) - midnight(then)) / 86_400_000);

/** list section for the day a recording began */
export function groupLabel(start: Date, now = new Date()): string {
  const days = daysAgo(start, now);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return "This week";
  if (days < 31) return "This month";
  return "Earlier";
}

const hm = (d: Date) =>
  d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

/** "Today", "Yesterday", "Tue", or "Dec 3" for older dates */
export function dayName(d: Date, now = new Date()): string {
  const days = daysAgo(d, now);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days === -1) return "Tomorrow";
  if (days > 1 && days < 7) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** list row time: "10:00" today and yesterday, "Tue 09:15" this week, "Dec 3" before */
export function rowTime(d: Date, now = new Date()): string {
  const days = daysAgo(d, now);
  if (days <= 1) return hm(d);
  if (days < 7) return `${dayName(d, now)} ${hm(d)}`;
  return dayName(d, now);
}

/** When a recording began. Audio that came in from a phone or a file records
 *  its own start time. Otherwise its folder is named for the UTC second it
 *  started; createdAt is written when it is saved, at the end. A folder named
 *  any other way falls back to the saved time less the recorded length. */
export function startedAt(rec: {
  id: string;
  createdAt: string;
  durationSec: number;
  startedAt?: string;
}): Date {
  if (rec.startedAt) return new Date(rec.startedAt);
  const m = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)$/.exec(rec.id);
  if (m) return new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`);
  return new Date(new Date(rec.createdAt).getTime() - rec.durationSec * 1000);
}

/** a meeting's eyebrow: "Today · 10:00 – 10:45 · 45 min" */
export function meetingWhen(
  rec: { id: string; createdAt: string; durationSec: number; startedAt?: string },
  now = new Date(),
): string {
  const start = startedAt(rec);
  const from = hm(start);
  // createdAt is the end of a Mac recording but the start of ingested audio
  const to = hm(
    rec.startedAt
      ? new Date(start.getTime() + rec.durationSec * 1000)
      : new Date(rec.createdAt),
  );
  const span = from === to ? from : `${from} – ${to}`;
  return `${dayName(start, now)} · ${span} · ${minutes(rec.durationSec)}`;
}

/** "45 min", "1 h 5 min", or "40 s" under a minute */
export function minutes(sec: number): string {
  if (sec < 60) return `${Math.round(sec)} s`;
  const m = Math.round(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}

export const clock = hm;
