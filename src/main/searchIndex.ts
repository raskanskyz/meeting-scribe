import fsp from "node:fs/promises";
import path from "node:path";
import {
  findLines,
  LINES_OPENED,
  LINES_SHOWN,
  phrasePattern,
  searchText,
} from "../shared/search.ts";
import type { SearchText, TranscriptMatch } from "../shared/search.ts";

const READS_AT_ONCE = 8;

interface Entry {
  mtimeMs: number;
  size: number;
  text: SearchText;
}

/**
 * The saved transcripts, held in memory to search what was said.
 *
 * Nothing is saved beside the recordings and nothing watches the folder:
 * every search looks at each meeting's transcript.json again and reads the
 * ones that are new or were rewritten (a transcription, a polish, a renamed
 * speaker), so a result is never older than the files it came from.
 */
export class TranscriptIndex {
  private entries = new Map<string, Entry>();
  private last: Promise<void> = Promise.resolve();

  /** the meetings in `dir` the phrase was said in; `opened` are the meetings
   *  whose lines are all wanted, not only the first few */
  async search(
    dir: string,
    query: string,
    opened: string[] = [],
  ): Promise<TranscriptMatch[]> {
    const phrase = phrasePattern(query);
    if (!phrase) return [];
    // one look at the folder at a time, each after the search that asked for
    // it: a search that shared an earlier look could miss a transcript saved
    // since
    const look = this.last.then(() => this.read(dir));
    this.last = look.catch(() => {});
    await look;
    const matches: TranscriptMatch[] = [];
    for (const [id, { text }] of this.entries) {
      const max = opened.includes(id) ? LINES_OPENED : LINES_SHOWN;
      const { total, hits } = findLines(text, phrase, max);
      if (total) matches.push({ id, total, hits });
    }
    return matches;
  }

  private async read(dir: string): Promise<void> {
    let ids: string[] = [];
    try {
      ids = await fsp.readdir(dir);
    } catch {
      // no recordings folder yet: nothing was said
    }
    const listed = new Set(ids);
    for (const id of this.entries.keys())
      if (!listed.has(id)) this.entries.delete(id);
    const next = ids[Symbol.iterator]();
    const reader = async () => {
      for (const id of next) await this.readOne(dir, id);
    };
    await Promise.all(Array.from({ length: READS_AT_ONCE }, reader));
  }

  private async readOne(dir: string, id: string): Promise<void> {
    const file = path.join(dir, id, "transcript.json");
    try {
      const { mtimeMs, size } = await fsp.stat(file);
      const held = this.entries.get(id);
      if (held && held.mtimeMs === mtimeMs && held.size === size) return;
      const text = searchText(JSON.parse(await fsp.readFile(file, "utf8")));
      this.entries.set(id, { mtimeMs, size, text });
    } catch {
      // not transcribed, or caught while its transcript is being written:
      // forgetting it makes the next search read it again
      this.entries.delete(id);
    }
  }
}

const saved = new TranscriptIndex();

/** searches the one index the app keeps for as long as it runs */
export const searchTranscripts = (
  dir: string,
  query: string,
  opened?: string[],
): Promise<TranscriptMatch[]> => saved.search(dir, query, opened);
