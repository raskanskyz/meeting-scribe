import fs from "node:fs";
import net from "node:net";

/** Read-only capture status for other local apps (e.g. a meetings panel).
 *
 *  Connect to the unix socket `capture-status.sock` in the app's userData
 *  folder (~/Library/Application Support/meeting-scribe/). The server writes
 *  one JSON line and closes; anything sent to it is ignored, so a client can
 *  neither start nor stop recording through it (use the meeting-scribe://
 *  links for that). If the app is not running the connect fails (ENOENT or
 *  ECONNREFUSED): treat that as "not recording".
 *
 *    {"recording":true,"since":"2026-12-17T12:00:00.000Z"}
 *    {"recording":false,"since":null}
 *
 *  `recording` is true from the moment a capture session is open until it is
 *  saved or aborted, so it includes a paused recording. A socket (not a file)
 *  is used so a crash can never leave a stale "recording" behind. */
export interface CaptureStatus {
  recording: boolean;
  since: string | null;
}

let since: string | null = null;

export const getCaptureStatus = (): CaptureStatus => ({
  recording: since !== null,
  since,
});

export function setCaptureRecording(rec: boolean, now = new Date()): void {
  if (rec) since ??= now.toISOString();
  else since = null;
}

export const CAPTURE_STATUS_SOCKET = "capture-status.sock";

/** Starts the status server at `socketPath`, replacing a stale socket file. */
export function startCaptureStatusServer(socketPath: string): net.Server {
  try {
    fs.unlinkSync(socketPath);
  } catch {
    /* none left behind */
  }
  const server = net.createServer((conn) => {
    conn.on("error", () => {});
    conn.end(JSON.stringify(getCaptureStatus()) + "\n");
  });
  server.on("error", () => {
    /* status is best-effort; never let it take the app down */
  });
  server.listen(socketPath, () => {
    // owner-only: other users on the machine must not see meeting activity
    fs.chmodSync(socketPath, 0o600);
  });
  return server;
}
