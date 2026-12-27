/**
 * Messages from the transcriber and the main process, and the diagnostics
 * saved in a recording's files, point at settings by the place they had when
 * the message was written. Each is shown with the place those settings have
 * now, so a diagnostic saved long ago still leads somewhere.
 */
const MOVED: [was: string, now: string][] = [
  ["Settings → Speaker identification", "Settings → Speakers"],
  ["the Models tab", "Settings → Transcription models"],
];

export function currentPlaces(message: string): string {
  return MOVED.reduce((text, [was, now]) => text.replaceAll(was, now), message);
}
