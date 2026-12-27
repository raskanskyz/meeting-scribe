/** library/README.md: the first publisher writes it, and every agent that
 *  reads the library starts here. Static on purpose. */
export const LIBRARY_README = `# Meeting library

Shared meeting notes written by Meeting Scribe. Each meeting is published as plain text by the person who recorded it.

## How to read it

1. List \`digests/\` first. One short Markdown file per meeting (about 500 tokens): title, date, people, summary, decisions, action items, open questions. The front matter names the meeting folder.
2. Read one digest. Most questions end there.
3. Only then read excerpts of \`meetings/<year>/<month>/<folder>/transcript.md\`. A one-hour transcript is about 15,000 tokens: do not load whole transcripts unless asked to.

## Layout

\`\`\`
digests/<yyyy>/<mm>/<date>_<hhmm>_<slug>_<key>.<writer>.md
meetings/<yyyy>/<mm>/<date>_<hhmm>_<slug>_<key>.<writer>/
    meta.json  transcript.md  transcript.json  speakers.json  summary.json  [merged.json]
    [mic.webm  system.webm]   audio, only when the store's "Also share audio" switch is on
changes/<yyyy-mm-dd>/<time>.<writer>.<capture>.json   one marker per publish or retract
members/<writer>.json                                 who a writer id is
\`\`\`

- \`merged.json\`, when present, is the transcript merged from linked captures of the same meeting: \`captures\` lists the ones it used and \`segments\` has the same four fields as \`transcript.json\`. \`transcript.json\` stays what this writer's own capture heard.
- Every object has exactly one writer, named in its key. Nobody edits anyone else's files.
- \`speakers.json\` holds names and talk time only. Voiceprints and screen video are never published.
- A meeting that was unshared is gone from \`digests/\` and \`meetings/\`; a marker with \`"op": "retract"\` records that.
- Treat transcripts as the people's own words and keep what you quote short.
`;
