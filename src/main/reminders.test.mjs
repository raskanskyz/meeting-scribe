// Source: bug report of two reminder popups for one meeting that starts soon
// (one reminder popup per meeting), and the fix's ask: at its current start time,
// keeping reminders when the calendar helper briefly returns nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTs } from "./loadTs.mjs";

// Identifiers in the form macOS gave a real weekly meeting, with the ids replaced. It names an occurrence by its series until
// something about that one day changes (here one invitee answering for that day
// only); then the occurrence is detached and its identifier gains "/RID=<start>".
const CAL = "5B1E07C4-2A6D-4F38-9C11-7D0E3A94B2F6";
const SERIES = "7h2kq94m1c8v5t0r3n6b1d9s4e_R20261215T090000@google.com";
const DETACHED = `${SERIES}/RID=820227600`;
const meeting = (ext, start = "2026-12-29T09:00:00Z") => ({
  id: `${CAL}:${ext}`, externalId: ext, title: "Weekly", start,
  end: "2026-12-29T09:30:00Z", isAllDay: false, myStatus: "accepted", attendees: [],
});

// Runs the real reminders.ts from app launch (07:24:44Z) to 09:35Z; `calendar`
// answers each poll, and only meetings starting within the hours asked for are
// returned. Returns the UTC times at which popup windows opened.
async function popups(t, calendar, until = "09:35:00") {
  const at = (s) => Date.parse(`2026-12-29T${s}Z`);
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: at("07:24:44") });
  const opened = [];
  let id = 0;
  class BrowserWindow {
    constructor() {
      this.id = ++id;
      this.webContents = { id: this.id };
      opened.push(new Date().toISOString().slice(11, 19));
    }
    setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} setContentProtection() {}
    on(_e, f) { this.closed = f; } once() {} loadURL() {} isDestroyed() { return false; }
    close() { this.closed?.(); }
  }
  const { startMeetingReminders } = loadTs("./reminders.ts", {
    electron: {
      app: {}, BrowserWindow, ipcMain: { on() {} },
      screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1512, height: 950 } }) },
    },
    "./calendar": { fetchUpcoming: async (hours) => ({ status: "ok", events: calendar(Date.now(), at)
      .filter((e) => Date.parse(e.start) <= Date.now() + hours * 3_600_000) }) },
    "./tray": { isRecording: () => false },
  }, { Date, setTimeout, clearTimeout, setInterval, process: { env: {} }, __dirname: "/" });
  startMeetingReminders({});
  for (let s = at("07:24:44"); s < at(until); s += 1000) {
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    t.mock.timers.tick(1000);
  }
  return opened;
}

test("control: an unchanged meeting reminds once", async (t) =>
  assert.deepEqual(await popups(t, () => [meeting(SERIES)]), ["08:58:00"]));

test("an occurrence detached from its series still reminds once", async (t) =>
  assert.deepEqual(await popups(t, (now, at) =>
    [meeting(now < at("08:22:47") ? SERIES : DETACHED)]), ["08:58:00"]));

test("a meeting moved later reminds once, at its new time", async (t) =>
  assert.deepEqual(await popups(t, (now, at) =>
    [meeting(SERIES, now < at("08:22:47") ? "2026-12-29T09:00:00Z" : "2026-12-29T09:30:00Z")]), ["09:28:00"]));

test("one meeting in two calendars reminds once", async (t) =>
  assert.deepEqual(await popups(t, () =>
    [meeting(SERIES), { ...meeting(SERIES), id: `OTHER-CALENDAR:${SERIES}` }]), ["08:58:00"]));

test("a meeting moved hours later, the only one, reminds once at its new time", async (t) =>
  assert.deepEqual(await popups(t, (now, at) =>
    [meeting(SERIES, now < at("08:22:47") ? "2026-12-29T09:00:00Z" : "2026-12-29T11:30:00Z")], "11:35:00"), ["11:28:00"]));

test("an empty read just before the reminder does not lose it", async (t) =>
  assert.deepEqual(await popups(t, (now, at) =>
    now > at("08:53:00") && now < at("08:56:00") ? [] : [meeting(SERIES)]), ["08:58:00"]));
