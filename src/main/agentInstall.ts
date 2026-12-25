import fsp from "node:fs/promises";
import path from "node:path";

/** the command's name on the person's PATH */
export const COMMAND_NAME = "meeting-scribe-query";
/** the skill's folder name, which the Agent Skills format requires to equal its `name` */
export const SKILL_NAME = "meeting-scribe";

const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** A shell script that runs the app's own binary as plain Node, so the command
 *  needs no separate Node install and reads the files of the app that wrote it. */
export const launcher = (exe: string, script: string): string =>
  `#!/bin/sh\n# written by Meeting Scribe: reads your meetings, changes nothing\nELECTRON_RUN_AS_NODE=1 exec ${sh(exe)} ${sh(script)} "$@"\n`;

/** SKILL.md in the Agent Skills format. `command` is what the agent types:
 *  the full path, since the folder holding it may not be on PATH. */
export const skillText = (command: string): string => `---
name: ${SKILL_NAME}
description: Answer questions about the user's recorded meetings (what was decided, who said what, open action items) by reading Meeting Scribe's digests and transcripts in small pieces. Use when the user asks about a meeting, a call or something said in one, in Hebrew or English.
---

# Meeting Scribe meetings

Run \`${command}\`. Every answer is cut at 4000 characters, so a long transcript never fills your context. Read in this order and stop as soon as you can answer:

1. **Find the meeting.** \`${command} list --since 2026-12-01\` lists meetings, newest first, with ids. \`${command} search <words>\` looks in digests and in what was said and returns ids, times and snippets. Search in the language of the meeting; a Hebrew word is found inside longer words that carry a prefix (התמחור finds בתמחור).
2. **Read the digest.** \`${command} digest <id>\` is about 500 tokens: summary, decisions, action items, open questions. Most questions end here.
3. **Read an excerpt only if you need the exact words.** \`${command} excerpt <id> --at <seconds or mm:ss>\` shows the 120 seconds around that time; the times come from \`search\`. \`--window 300\` widens it.

Open action items across meetings: \`${command} actions\` (add \`--owner <name>\`, \`--meeting <id>\` or \`--all\` for done ones).

Rules: ids may be shortened to a unique start. \`--scope shared\` limits to meetings in the team library, \`--scope local\` to this Mac's. Quote people briefly and say which meeting and time you took it from. Do not try to read the meeting files directly.
`;

export interface InstallPaths {
  home: string;
  /** the app binary that runs the command */
  exe: string;
  /** the bundled command, `query.js` */
  script: string;
}

export interface Installed {
  command: string;
  skill: string;
}

/** Writes the launcher and the skill. Safe to repeat: it replaces its own two files. */
export async function installAgentAccess(p: InstallPaths): Promise<Installed> {
  const command = path.join(p.home, ".local", "bin", COMMAND_NAME);
  const skill = path.join(p.home, ".claude", "skills", SKILL_NAME, "SKILL.md");
  await fsp.mkdir(path.dirname(command), { recursive: true });
  await fsp.writeFile(command, launcher(p.exe, p.script), { mode: 0o755 });
  await fsp.chmod(command, 0o755);
  await fsp.mkdir(path.dirname(skill), { recursive: true });
  await fsp.writeFile(skill, skillText(command));
  return { command, skill };
}

/** whether both files are in place, for the Settings button's label */
export async function agentAccessInstalled(home: string): Promise<boolean> {
  const has = (f: string) => fsp.stat(f).then(() => true, () => false);
  return (
    (await has(path.join(home, ".local", "bin", COMMAND_NAME))) &&
    (await has(path.join(home, ".claude", "skills", SKILL_NAME, "SKILL.md")))
  );
}
