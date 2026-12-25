// Source: task "Import outside audio as a Meeting Scribe recording" (spec.md
// section 4): any audio file becomes a normal recording folder through
// ingestAudio; the same capture never ingests twice; a start inside a calendar
// event prefills its title and invitees.
process.env.TZ = "Asia/Jerusalem"; // the phone names files in local time

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ingestAudio, pickEvent, eventAround, keyOfEvent } from "./ingest.ts";
import { calendarKey } from "./share/link.ts";

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), "ingest-"));

// the shape the calendar sidecar prints
const weekly = {
  id: "A1B2:weekly",
  title: "Weekly sync",
  start: "2026-12-24T07:00:00Z",
  end: "2026-12-24T08:00:00Z",
  isAllDay: false,
  myStatus: "accepted",
  attendees: [
    { name: "Dana Levi", status: "accepted" },
    { name: "Omer Katz", status: "declined" },
    { name: "Noa Bar", status: "tentative" },
  ],
};

function setup(events = []) {
  const dir = scratch();
  const inbox = scratch();
  const transcribed = [];
  const deps = {
    recordingsDir: path.join(dir, "recordings"),
    // stands in for the sidecar: writes the track and reports its length
    normalize: async (src, dest) => {
      fs.copyFileSync(src, dest);
      return { durationSec: 1800 };
    },
    eventsAt: async () => events,
    transcribe: (id) => transcribed.push(id),
  };
  const audio = (name, bytes = name) => {
    const f = path.join(inbox, name);
    fs.writeFileSync(f, bytes);
    return f;
  };
  const meta = (id) =>
    JSON.parse(fs.readFileSync(path.join(deps.recordingsDir, id, "meta.json"), "utf8"));
  const folders = () =>
    fs.readdirSync(deps.recordingsDir).filter((n) => !n.startsWith("."));
  return { deps, audio, meta, folders, transcribed };
}

test("a phone file becomes a recording folder with mic.webm and the new meta fields", async () => {
  const { deps, audio, meta, folders, transcribed } = setup();
  const file = audio("MeetingScribe_2026-12-25T10-30-00.ogg");
  const r = await ingestAudio(
    { file, source: "phone", captureId: "pixel-7:0001", device: "Pixel 7" },
    deps,
  );
  // 10:30 on the phone, Jerusalem winter time (UTC+2)
  assert.equal(r.id, "2026-12-25T08-30-00");
  assert.equal(r.duplicate, false);
  assert.deepEqual(folders(), ["2026-12-25T08-30-00"]);
  assert.ok(fs.existsSync(path.join(deps.recordingsDir, r.id, "mic.webm")));
  assert.deepEqual(meta(r.id), {
    id: "2026-12-25T08-30-00",
    title: "Phone recording, Dec 25, 10:30 AM",
    createdAt: "2026-12-25T08:30:00.000Z",
    durationSec: 1800,
    tracks: ["mic"],
    hasTranscript: false,
    source: "phone",
    device: "Pixel 7",
    captureId: "pixel-7:0001",
    startedAt: "2026-12-25T08:30:00.000Z",
  });
  assert.deepEqual(transcribed, [r.id]);
});

test("a second drop of the same capture makes no second recording", async () => {
  const { deps, audio, folders, transcribed } = setup();
  const file = audio("standup.ogg", "same bytes");
  const first = await ingestAudio({ file, source: "import" }, deps);
  const again = await ingestAudio({ file, source: "import" }, deps);
  assert.equal(again.id, first.id);
  assert.equal(again.duplicate, true);
  assert.equal(folders().length, 1);
  assert.deepEqual(transcribed, [first.id]);
});

test("the same file dropped under another name is still the same capture", async () => {
  const { deps, audio, folders } = setup();
  await ingestAudio({ file: audio("a.ogg", "one recording"), source: "import" }, deps);
  const copy = await ingestAudio(
    { file: audio("copy of a.ogg", "one recording"), source: "import" },
    deps,
  );
  assert.equal(copy.duplicate, true);
  assert.equal(folders().length, 1);
});

test("two drops of one capture at the same moment give one recording", async () => {
  const { deps, audio, folders, transcribed } = setup();
  const file = audio("x.ogg", "race");
  const [a, b] = await Promise.all([
    ingestAudio({ file, source: "import" }, deps),
    ingestAudio({ file, source: "import" }, deps),
  ]);
  assert.equal(a.id, b.id);
  assert.equal(folders().length, 1);
  assert.equal(transcribed.length, 1);
});

test("two different captures that started in the same second get -2", async () => {
  const { deps, audio, folders } = setup();
  const startedAt = new Date("2026-12-25T08:30:00Z");
  const a = await ingestAudio({ file: audio("a.m4a", "A"), source: "import", startedAt }, deps);
  const b = await ingestAudio({ file: audio("b.m4a", "B"), source: "import", startedAt }, deps);
  assert.deepEqual([a.id, b.id], ["2026-12-25T08-30-00", "2026-12-25T08-30-00-2"]);
  assert.equal(folders().length, 2);
});

test("a file with no stamp in its name starts at its modified time less its length", async () => {
  const { deps, audio, meta } = setup();
  const file = audio("voice memo.m4a");
  const modified = new Date("2026-12-25T09:00:00Z");
  fs.utimesSync(file, modified, modified);
  const r = await ingestAudio({ file, source: "import" }, deps);
  // 30 minutes long (1800 s), so it began at 08:30
  assert.equal(meta(r.id).startedAt, "2026-12-25T08:30:00.000Z");
  assert.equal(meta(r.id).title, "voice memo");
  assert.equal(meta(r.id).source, "import");
});

test("a start inside a calendar event prefills its title and its invitees", async () => {
  const { deps, audio, meta } = setup([weekly]);
  const r = await ingestAudio(
    {
      file: audio("w.ogg"),
      source: "phone",
      startedAt: new Date("2026-12-24T07:05:00Z"),
    },
    deps,
  );
  assert.equal(meta(r.id).title, "Weekly sync");
  // the declined invitee does not count as someone in the room
  assert.deepEqual(meta(r.id).invitees, ["Dana Levi", "Noa Bar"]);
});

test("a typed title wins over the calendar event", async () => {
  const { deps, audio, meta } = setup([weekly]);
  const r = await ingestAudio(
    {
      file: audio("w.ogg"),
      source: "phone",
      title: "Hallway chat",
      startedAt: new Date("2026-12-24T07:05:00Z"),
    },
    deps,
  );
  assert.equal(meta(r.id).title, "Hallway chat");
});

test("pickEvent skips an event that ended, a declined one and all-day blocks", () => {
  const at = new Date("2026-12-24T08:00:00Z"); // the weekly's end is not inside it
  assert.equal(pickEvent([weekly], at), null);
  const inside = new Date("2026-12-24T07:30:00Z");
  assert.equal(pickEvent([{ ...weekly, myStatus: "declined" }], inside), null);
  assert.equal(pickEvent([{ ...weekly, isAllDay: true }], inside), null);
  assert.equal(pickEvent([weekly], inside)?.title, "Weekly sync");
});

test("of two overlapping events, the one that began later is the match", () => {
  const review = { ...weekly, id: "B2", title: "Design review", start: "2026-12-24T07:30:00Z", end: "2026-12-24T08:30:00Z" };
  assert.equal(pickEvent([weekly, review], new Date("2026-12-24T07:45:00Z"))?.title, "Design review");
});

test("an unreadable calendar does not stop the import", async () => {
  const { deps, audio, meta } = setup();
  deps.eventsAt = async () => {
    throw new Error("calendar access denied");
  };
  const r = await ingestAudio({ file: audio("c.ogg"), source: "import" }, deps);
  assert.equal(meta(r.id).invitees, undefined);
});

test("a file the sidecar rejects leaves no folder and starts no transcription", async () => {
  const { deps, audio, folders, transcribed } = setup();
  deps.normalize = async () => {
    throw new Error("the file has no audio track");
  };
  await assert.rejects(
    ingestAudio({ file: audio("notes.txt"), source: "import" }, deps),
    /no audio track/,
  );
  assert.deepEqual(fs.readdirSync(deps.recordingsDir), []);
  assert.deepEqual(folders(), []);
  assert.deepEqual(transcribed, []);
});

test("a path that is not a file is refused", async () => {
  const { deps } = setup();
  await assert.rejects(
    ingestAudio({ file: os.tmpdir(), source: "import" }, deps),
    /could not be read/,
  );
});

// Source: task "Link captures of one meeting with no server" (meeting key from
// the calendar UID and the occurrence start).
test("a capture inside a calendar event carries that event's meeting key", async () => {
  const ev = { ...weekly, externalId: "040000008200E00074C5B7101A82E008" };
  const { deps, audio, meta } = setup([ev]);
  const r = await ingestAudio({ file: audio("k.ogg"), source: "phone", startedAt: new Date("2026-12-24T07:05:00Z") }, deps);
  assert.equal(meta(r.id).meetingKey, calendarKey("040000008200e00074c5b7101a82e008", "2026-12-24T07:00:00Z"));
  // no UID from the calendar, no event: the capture is its own meeting
  const none = setup([weekly]);
  const r2 = await ingestAudio({ file: none.audio("n.ogg"), source: "phone", startedAt: new Date("2026-12-24T07:05:00Z") }, none.deps);
  assert.equal(none.meta(r2.id).meetingKey, undefined);
});

test("pressing Record a few minutes before the event still finds it, but not an event hours away", async () => {
  const ev = { ...weekly, externalId: "uid-1" };
  const at = (iso) => (when) => Promise.resolve([ev].filter((e) => Date.parse(e.start) <= when.getTime() && when.getTime() < Date.parse(e.end)));
  const early = await eventAround(at(), new Date("2026-12-24T06:55:00Z"));
  assert.equal(keyOfEvent(early), calendarKey("uid-1", "2026-12-24T07:00:00Z"));
  assert.equal(await eventAround(at(), new Date("2026-12-24T06:30:00Z")), null);
  assert.equal(keyOfEvent(null), undefined);
});
