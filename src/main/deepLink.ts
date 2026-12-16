/** meeting-scribe:// links let other local apps (calendar tools, launchers,
 *  dashboards) start or stop a recording:
 *
 *    meeting-scribe://record?title=Daily%20standup&invitees=Dana,Eran
 *    meeting-scribe://stop
 *
 *  `record` goes through the Record view exactly like the reminder toast's
 *  Start button: capture begins at once (system audio tap, no screen picker)
 *  and the window is not shown. */
export type DeepLink =
  | { action: "record"; title: string; invitees: string[] }
  | { action: "stop" };

export const DEEP_LINK_SCHEME = "meeting-scribe";

const MAX_TITLE = 200;
const MAX_INVITEES = 50;
const MAX_NAME = 100;

// strip control characters and collapse whitespace - link text is untrusted
const clean = (s: string, max: number): string =>
  s
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

/** Parses a meeting-scribe:// URL; anything unknown or malformed is null. */
export function parseDeepLink(raw: string): DeepLink | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== `${DEEP_LINK_SCHEME}:`) return null;
  // meeting-scribe://record parses "record" as the host; meeting-scribe:record
  // as the path - accept both
  const action = (url.hostname || url.pathname.replace(/^\/+/, ""))
    .replace(/\/+$/, "")
    .toLowerCase();
  if (action === "stop") return { action: "stop" };
  if (action !== "record" && action !== "start") return null;
  const invitees = (url.searchParams.get("invitees") ?? "")
    .split(",")
    .map((n) => clean(n, MAX_NAME))
    .filter(Boolean)
    .slice(0, MAX_INVITEES);
  return {
    action: "record",
    title: clean(url.searchParams.get("title") ?? "", MAX_TITLE),
    invitees,
  };
}
