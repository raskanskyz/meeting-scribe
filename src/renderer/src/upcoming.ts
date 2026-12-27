import type { CalendarEvent } from "../../shared/types";

/** the video service behind a meeting link */
export function provider(url: string): string {
  if (/meet\.google\.com/.test(url)) return "Google Meet";
  if (/zoom\.us/.test(url)) return "Zoom";
  if (/teams\.(microsoft|live)\.com/.test(url)) return "Teams";
  if (/webex\.com/.test(url)) return "Webex";
  if (/whereby\.com/.test(url)) return "Whereby";
  return "Video call";
}

/** "in progress" for a meeting under way, "in 12 min" for one about to start */
export function startsIn(startIso: string, now = Date.now()): string | null {
  const mins = Math.round((new Date(startIso).getTime() - now) / 60_000);
  if (mins < 0 && mins > -120) return "in progress";
  if (mins >= 0 && mins <= 15) return `in ${mins} min`;
  return null;
}

/** the people a recording of this event is expected to hear */
export const eventPeople = (e: CalendarEvent): string[] =>
  e.attendees
    .filter((a) => a.status.toLowerCase() !== "declined")
    .map((a) => a.name.trim())
    .filter(Boolean);
