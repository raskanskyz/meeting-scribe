import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openIndex, syncIndex } from "./agentIndex.ts";
import {
  DEFAULT_MAX_CHARS,
  DEFAULT_WINDOW_SEC,
  actions,
  digest,
  excerpt,
  list,
  parseAt,
  search,
} from "./agentQuery.ts";

export const USAGE = `meeting-scribe-query: read Meeting Scribe meetings without loading them whole.

  list [--limit N] [--since YYYY-MM-DD] [--scope local|shared]
  search <words> [--scope local|shared]
  digest <id>
  excerpt <id> --at <seconds|mm:ss> [--window 120]
  actions [--meeting <id>] [--owner <name>] [--all] [--limit N]

Every answer is cut at 4000 characters; --max N changes that. Ids may be shortened to a unique start.
Read in this order: list or search, then digest, then excerpt.`;

const VALUE_FLAGS = new Set(["limit", "since", "scope", "at", "window", "meeting", "owner", "max", "data"]);

export interface Parsed {
  command: string;
  rest: string[];
  flags: Map<string, string>;
  bools: Set<string>;
}

export function parseArgs(argv: readonly string[]): Parsed | { error: string } {
  const [command = "", ...tail] = argv;
  const flags = new Map<string, string>();
  const bools = new Set<string>();
  const rest: string[] = [];
  for (let i = 0; i < tail.length; i++) {
    const a = tail[i];
    if (!a.startsWith("--")) {
      rest.push(a);
      continue;
    }
    const name = a.slice(2);
    if (VALUE_FLAGS.has(name)) {
      const v = tail[++i];
      if (v === undefined) return { error: `--${name} needs a value.` };
      flags.set(name, v);
    } else if (name === "all") bools.add(name);
    else return { error: `Unknown option --${name}.` };
  }
  return { command, rest, flags, bools };
}

/** where the app keeps its files: `--data`, MEETING_SCRIBE_DATA, or the app's own folder */
export const dataDir = (flag?: string): string =>
  flag ?? process.env.MEETING_SCRIBE_DATA ?? path.join(os.homedir(), "Library", "Application Support", "meeting-scribe");

function sourcesFor(data: string) {
  let settings: { recordingsDir?: string; libraryStore?: string } = {};
  try {
    settings = JSON.parse(fs.readFileSync(path.join(data, "settings.json"), "utf8"));
  } catch {
    /* no settings yet: the defaults below */
  }
  const mirrors = path.join(data, "library");
  const stores = settings.libraryStore
    ? [settings.libraryStore]
    : fs.existsSync(mirrors)
      ? fs.readdirSync(mirrors, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
      : [];
  return {
    recordingsDir: settings.recordingsDir || path.join(os.homedir(), "Documents", "Meeting Scribe"),
    libraryDirs: stores.map((s) => path.join(mirrors, s, "library")),
  };
}

const num = (v: string | undefined, name: string): number | { error: string } => {
  if (v === undefined) return NaN;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : { error: `--${name} must be a positive number.` };
};

/** Runs one command and returns the text to print and the exit code. */
export async function run(argv: readonly string[]): Promise<{ out: string; code: number }> {
  const p = parseArgs(argv);
  if ("error" in p) return { out: `${p.error}\n\n${USAGE}`, code: 2 };
  if (!["list", "search", "digest", "excerpt", "actions"].includes(p.command)) return { out: USAGE, code: p.command ? 2 : 0 };

  const maxN = num(p.flags.get("max"), "max");
  if (typeof maxN === "object") return { out: maxN.error, code: 2 };
  const max = Number.isNaN(maxN) ? DEFAULT_MAX_CHARS : maxN;
  const limitN = num(p.flags.get("limit"), "limit");
  if (typeof limitN === "object") return { out: limitN.error, code: 2 };
  const limit = Number.isNaN(limitN) ? undefined : Math.floor(limitN);
  const scope = p.flags.get("scope");
  if (scope && scope !== "local" && scope !== "shared") return { out: "--scope is local or shared.", code: 2 };

  const at = parseAt(p.flags.get("at") ?? "");
  const win = num(p.flags.get("window"), "window");
  if (typeof win === "object") return { out: win.error, code: 2 };
  const needs: Record<string, [boolean, string]> = {
    search: [p.rest.length > 0, "search needs words to look for."],
    digest: [p.rest.length > 0, "digest needs a meeting id (see list)."],
    excerpt: [p.rest.length > 0 && at !== null, "excerpt needs a meeting id and --at <seconds|mm:ss>."],
  };
  if (needs[p.command] && !needs[p.command][0]) return { out: needs[p.command][1], code: 2 };

  const data = dataDir(p.flags.get("data"));
  const db = openIndex(path.join(data, "index.sqlite"));
  try {
    await syncIndex(db, sourcesFor(data));
    switch (p.command) {
      case "list":
        return { out: list(db, { limit, since: p.flags.get("since"), scope }, max), code: 0 };
      case "search": {
        return { out: search(db, p.rest.join(" ").trim(), { scope }, max), code: 0 };
      }
      case "digest":
        return { out: digest(db, p.rest[0], max), code: 0 };
      case "excerpt": {
        return { out: excerpt(db, p.rest[0], at ?? 0, Number.isNaN(win) ? DEFAULT_WINDOW_SEC : win, max), code: 0 };
      }
      default:
        return { out: actions(db, { meeting: p.flags.get("meeting"), owner: p.flags.get("owner"), all: p.bools.has("all"), limit }, max), code: 0 };
    }
  } finally {
    db.close();
  }
}

// The packaged app runs this file as `ELECTRON_RUN_AS_NODE=1 <app binary> query.js`; a test imports it without running
if (path.basename(process.argv[1] ?? "") === "query.js") {
  run(process.argv.slice(2)).then(
    ({ out, code }) => {
      process.stdout.write(out + "\n");
      process.exitCode = code;
    },
    (e) => {
      process.stderr.write(`meeting-scribe-query failed: ${e instanceof Error ? e.message : e}\n`);
      process.exitCode = 1;
    },
  );
}
