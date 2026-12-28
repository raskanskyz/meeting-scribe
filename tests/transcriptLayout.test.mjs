import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { app, BrowserWindow, ipcMain } from "electron";

// AMI Meeting Corpus ES2004b (CC BY 4.0): adjacent short lines, long lines,
// and simultaneous speech, including two turns that display the same time.
const { reference } = JSON.parse(readFileSync(new URL(
  "../src/main/share/fixtures/ami/ES2004b.json", import.meta.url,
)));
const segments = reference.slice(7, 19);
const recording = {
  id: "ami-es2004b",
  title: "Remote control design meeting",
  createdAt: "2026-05-12T10:00:00Z",
  durationSec: 115,
  hasTranscript: true,
  tracks: [],
  speakers: [...new Set(segments.map((segment) => segment.speaker))],
};

// Run the built app's renderer and preload without touching the real app's
// settings, recordings, calendar or audio devices through the main process.
const profile = mkdtempSync(path.join(tmpdir(), "meeting-scribe-renderer-"));
app.setPath("userData", profile);
app.setPath("sessionData", profile);
if (process.platform === "darwin") app.setActivationPolicy("prohibited");
app.on("window-all-closed", () => {});
app.on("quit", () => rmSync(profile, { recursive: true, force: true }));

const replies = {
  "settings:get": {
    onboardedAt: recording.createdAt,
    offlineMode: true,
    activeModel: "ivrit-ai/whisper-large-v3-turbo-mlx",
    language: "en",
    modelMap: {},
  },
  "audio:status": { mode: "loopback", loopbackSupported: true, blackhole: false, device: false, deviceName: "" },
  "calendar:upcoming": { status: "ok", events: [] },
  "models:downloaded": [],
  "screen:sources": { status: "denied", sources: [] },
  "provider:status": { available: false },
  "recordings:list": [recording],
  "recordings:folder": null,
  "summary:get": null,
  "ask:history": [],
  // one moment flagged while this meeting was recorded, as notes.json holds it
  "notes:get": {
    notes: "",
    markers: [{ id: 1, t: segments[3].start, note: "Casing options" }],
  },
  "speakers:get": [],
  "share:state": { mode: "local", canShare: false, reason: "No shared library configured." },
  "transcript:segments": segments,
};
for (const [channel, value] of Object.entries(replies)) {
  ipcMain.handle(channel, () => value);
}

async function checkTranscript(width, height, transcribeDuringCall) {
  Object.assign(replies["settings:get"], { offlineMode: false, transcribeDuringCall });
  const win = new BrowserWindow({
    width,
    height,
    useContentSize: true,
    show: false,
    webPreferences: {
      preload: path.resolve("out/preload/index.js"),
      backgroundThrottling: false,
      offscreen: true,
    },
  });
  try {
    await win.loadFile(path.resolve("out/renderer/index.html"));
    const rows = await win.webContents.executeJavaScript(`(async () => {
      const selector = 'section[aria-label="Transcript"] p:has(time)';
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          observer.disconnect();
          reject(new Error('The saved meeting did not render all ${segments.length} transcript rows'));
        }, 5000);
        const ready = () => {
          if (document.querySelectorAll(selector).length !== ${segments.length}) return;
          clearTimeout(timer);
          observer.disconnect();
          resolve();
        };
        const observer = new MutationObserver(ready);
        observer.observe(document.body, { childList: true, subtree: true });
        ready();
      });
      await document.fonts.ready;
      return [...document.querySelectorAll(selector)].map((row) => {
        const time = row.querySelector('time');
        const { top, bottom } = row.getBoundingClientRect();
        return {
          top, bottom, label: time.textContent,
          timeRight: time.getBoundingClientRect().right,
          textLeft: row.querySelector('.seg-text').getBoundingClientRect().left,
        };
      });
    })()`);

    // Reported transcript overlap: adjacent timestamps and utterances must not
    // share a vertical band, even if their displayed times are identical.
    for (const [i, row] of rows.entries()) {
      const previous = rows[i - 1];
      assert.ok(row.bottom > row.top, `${width}px: segment ${row.label} must be visible`);
      if (previous) {
        assert.ok(previous.bottom <= row.top,
          `${width}px: segment ${row.label} starts at ${row.top}, above the end of ${previous.label} at ${previous.bottom}`);
      }
      assert.ok(row.timeRight < row.textLeft,
        `${width}px: timestamp ${row.label} has no gap before the English transcript text`);
    }
    console.log(`${width}px: ${rows.length} transcript rows have separate bands and readable timestamps`);

    // From the review of notes and markers while recording: this meeting has
    // no audio to play (no tracks), so a marker's time between the lines is
    // shown without a control that offers to play from it.
    const markerTimes = await win.webContents.executeJavaScript(`(async () => {
      const selector = 'section[aria-label="Transcript"] .seg.mark .seg-who';
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          observer.disconnect();
          reject(new Error('The marker did not appear between the transcript rows'));
        }, 5000);
        const ready = () => {
          if (!document.querySelector(selector)) return;
          clearTimeout(timer);
          observer.disconnect();
          resolve();
        };
        const observer = new MutationObserver(ready);
        observer.observe(document.body, { childList: true, subtree: true });
        ready();
      });
      return [...document.querySelectorAll(selector)].map((time) => ({
        label: time.querySelector('time').textContent,
        disabled: time.disabled,
        title: time.title,
      }));
    })()`);
    // the marker sits at this meeting's fourth row, 81 seconds in
    assert.deepEqual(markerTimes, [{ label: "01:21", disabled: true, title: "" }]);
    console.log(`${width}px: the marker's time offers no playback without audio`);

    return await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        observer.disconnect();
        reject(new Error('The recording page did not render its note'));
      }, 5000);
      const observer = new MutationObserver(() => {
        const note = document.querySelector('p.note');
        if (!note) return;
        clearTimeout(timer);
        observer.disconnect();
        resolve(note.innerText);
      });
      observer.observe(document.body, { childList: true, subtree: true });
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '1', metaKey: true }));
    })`);
  } finally {
    win.destroy();
  }
}

app.whenReady().then(async () => {
  const noteWithLiveOn = await checkTranscript(1440, 900, true);
  const noteWithLiveOff = await checkTranscript(860, 600, false);
  // The recording page must describe transcription timing accurately with the switch on or off.
  const expected = "The app may transcribe during the call. After you stop, it finishes the transcript, " +
    "names speakers by voice, then polishes and summarizes the text.";
  assert.deepEqual({ noteWithLiveOn, noteWithLiveOff }, {
    noteWithLiveOn: expected,
    noteWithLiveOff: expected,
  });
}).then(() => app.exit(0), (error) => {
  console.error(error);
  app.exit(1);
});
