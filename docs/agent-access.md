# Agent access

`meeting-scribe-query` lets an AI agent on your Mac read your meetings without
loading whole transcripts. Settings > Shared library > **Install for Claude Code**
writes two files, and nothing else:

- `~/.local/bin/meeting-scribe-query`, a shell script that runs the app's own
  binary with `ELECTRON_RUN_AS_NODE=1` on the bundled `out/main/query.js`;
- `~/.claude/skills/meeting-scribe/SKILL.md`, a short skill in the Agent Skills
  format that teaches the reading order: list or search, then `digest`, then `excerpt`.

## Commands

```
meeting-scribe-query list [--limit N] [--since YYYY-MM-DD] [--scope local|shared]
meeting-scribe-query search <words> [--scope local|shared]
meeting-scribe-query digest <id>
meeting-scribe-query excerpt <id> --at <seconds|mm:ss> [--window 120]
meeting-scribe-query actions [--meeting <id>] [--owner <name>] [--all] [--limit N]
```

Every answer is capped at 4,000 characters (`--max N` changes it) and gives ids
and snippets; the last line says how much was left out. Ids may be shortened to
a unique start. `excerpt` shows the `--window` seconds centred on `--at`.
`--data <folder>` (or `MEETING_SCRIBE_DATA`) points at another app data folder.

## The index

`<app data>/index.sqlite` is derived: it is made from the recordings folder and
the shared library's local mirror, brought up to date by every command, and rebuilt
from scratch if you delete it or it was made by another version. It holds
`meetings`, `action_items`, `decisions`, the digests and transcript turns, and
two FTS5 tables over digests and turns with the `trigram` tokenizer, which finds a
word inside longer ones (Hebrew prefixes). A query with no word of three letters is
looked up with `LIKE`. A question is matched on all its words first, then on any of
them. A recording that was also published shows once, as `both`.

The in-app transcript search does not use this index; it reads the transcripts itself.
No MCP server is part of this; no vectors or graph are built.
