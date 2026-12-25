import { execFile } from "node:child_process";

const SOCKETFILTERFW = "/usr/libexec/ApplicationFirewall/socketfilterfw";

/** "blocked" only when the person answered Don't Allow to macOS's prompt for
 *  this binary. An app macOS has not asked about yet reads as permitted, and
 *  the prompt then appears the first time the listener starts. */
export type FirewallState = "permitted" | "blocked" | "unknown";

export function parseAppBlocked(output: string): FirewallState {
  if (/is blocked\b/i.test(output)) return "blocked";
  if (/is permitted\b/i.test(output)) return "permitted";
  return "unknown";
}

export function firewallStateFor(
  exe: string,
  run: (file: string, args: string[]) => Promise<string> = (file, args) =>
    new Promise((resolve, reject) =>
      execFile(file, args, { timeout: 5000 }, (e, out) =>
        e ? reject(e) : resolve(out),
      ),
    ),
): Promise<FirewallState> {
  if (process.platform !== "darwin") return Promise.resolve("unknown");
  return run(SOCKETFILTERFW, ["--getappblocked", exe]).then(
    parseAppBlocked,
    () => "unknown" as const,
  );
}
