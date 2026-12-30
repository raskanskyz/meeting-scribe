import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { app, BrowserWindow, ipcMain } from "electron";

// The requested sidebar cleanup: rows carry a title and a time, and what moved
// out of sight must stay reachable by keyboard and readable on the row.
const DAY = 86_400_000;
const recording = {
  id: "weekly",
  title: "Weekly planning",
  createdAt: new Date(Date.now() - DAY).toISOString(),
  durationSec: 1260,
  hasTranscript: true,
  tracks: [],
  speakers: ["Dana Levi", "Jordan Lee"],
  diarization: "ok",
  source: "phone",
};
// hours away: neither under way nor about to start
const event = (id, title, hours) => ({
  id,
  title,
  start: new Date(Date.now() + hours * 3_600_000).toISOString(),
  end: new Date(Date.now() + (hours + 1) * 3_600_000).toISOString(),
  videoLink: "https://meet.google.com/abc-defg-hij",
  attendees: [],
});

const profile = mkdtempSync(path.join(tmpdir(), "meeting-scribe-sidebar-"));
app.setPath("userData", profile);
app.setPath("sessionData", profile);
if (process.platform === "darwin") app.setActivationPolicy("prohibited");
// Record is disabled without a microphone; a fake one stands in for the Mac's.
app.commandLine.appendSwitch("use-fake-device-for-media-stream");
app.commandLine.appendSwitch("use-fake-ui-for-media-stream");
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
  "calendar:upcoming": {
    status: "ok",
    events: [event("a", "Vendor intro call", 3), event("b", "Quarterly roadmap", 6)],
  },
  "models:downloaded": [],
  "screen:sources": { status: "denied", sources: [] },
  "provider:status": { available: false },
  "recordings:list": [recording],
  "recordings:folder": null,
  "summary:get": {
    executiveSummary: "Launch prep for the week.",
    actionItems: [{ owner: "Dana Levi", text: "Send the launch checklist" }],
    keyDecisions: [],
    openQuestions: [],
    model: "sonnet",
    generatedAt: recording.createdAt,
  },
  "transcripts:search": [],
  "ask:history": [],
  "notes:get": { notes: "", markers: [] },
  "speakers:get": [],
  "share:state": null,
  "transcript:segments": [],
};
for (const [channel, value] of Object.entries(replies)) {
  ipcMain.handle(channel, () => value);
}

// what has the keyboard, and whether a person could see it
const FOCUSED = `(() => {
  const el = document.activeElement;
  let seen = el.getBoundingClientRect().width > 1;
  for (let e = el; e; e = e.parentElement) {
    const style = getComputedStyle(e);
    if (style.opacity === "0" || style.visibility === "hidden" || style.clipPath !== "none") seen = false;
  }
  return { name: el.getAttribute("aria-label") || el.textContent.trim(), seen };
})()`;

async function checkSidebar() {
  const win = new BrowserWindow({
    width: 860,
    height: 600,
    useContentSize: true,
    show: false,
    webPreferences: {
      preload: path.resolve("out/preload/index.js"),
      backgroundThrottling: false,
      offscreen: true,
    },
  });
  const run = (script) => win.webContents.executeJavaScript(script);
  const until = (ready) => run(`new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(${JSON.stringify(`Never true: ${ready}`)})), 5000);
    const look = () => {
      if (!(${ready})) return requestAnimationFrame(look);
      clearTimeout(timer);
      resolve();
    };
    look();
  })`);
  const tab = async (shift = false) => {
    for (const type of ["rawKeyDown", "keyUp"]) {
      await win.webContents.debugger.sendCommand("Input.dispatchKeyEvent", {
        type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: shift ? 8 : 0,
      });
    }
    return run(FOCUSED);
  };
  try {
    win.webContents.debugger.attach();
    await win.loadFile(path.resolve("out/renderer/index.html"));
    await until(`document.querySelector(".mrow") && document.querySelector(".up-btn:enabled") && document.querySelector(".modes em")`);
    const press = (key) => run(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "${key}", metaKey: true }))`);

    const row = await run(`(() => {
      const row = document.querySelector(".mrow");
      return { title: row.title, text: row.innerText };
    })()`);
    assert.deepEqual(row.title.split("\n"), [
      "Weekly planning", "Dana Levi, Jordan Lee", "21 min", "Recorded on a phone",
    ]);
    assert.doesNotMatch(row.text, /Dana|21 min|Phone|Launch prep/);

    // Cmd-3 lands on a control that can be seen
    await press("3");
    await until(`document.activeElement.closest('section[aria-label="Up next"]')`);
    assert.deepEqual(await run(FOCUSED), { name: "Refresh upcoming meetings", seen: true });

    // Tab walks the later meetings' buttons, each shown while it has the keyboard
    const walked = [];
    for (let i = 0; i < 3; i++) walked.push(await tab());
    assert.deepEqual(walked, [
      { name: "Join Google Meet", seen: true },
      { name: "Prepare", seen: true },
      { name: "Record", seen: true },
    ]);

    // an action item's meeting is reachable forwards and backwards
    await run(`[...document.querySelectorAll(".modes button")][1].click()`);
    await until(`document.querySelector(".arow")`);
    await run(`document.querySelector(".arow .chk").focus()`);
    assert.deepEqual(await tab(), { name: "Weekly planning", seen: true });
    await run(`document.querySelector(".side-foot button").focus()`);
    assert.deepEqual(await tab(true), { name: "Weekly planning", seen: true });

    // a search that found the meeting by a person shows who was there
    await run(`[...document.querySelectorAll(".modes button")][0].click()`);
    await run(`(() => {
      const field = document.querySelector(".search input");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "jordan");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await until(`document.querySelector(".mrow-people")`);
    const people = await run(`(() => {
      const line = document.querySelector(".mrow-people");
      return { text: line.innerText, cut: line.scrollWidth > line.clientWidth };
    })()`);
    assert.deepEqual(people, { text: "Dana Levi, Jordan Lee", cut: false });
    console.log("sidebar rows, hover text, Cmd-3, Tab order and name search are as asked");
  } finally {
    win.destroy();
  }
}

app.whenReady().then(checkSidebar).then(() => app.exit(0), (error) => {
  console.error(error);
  app.exit(1);
});
