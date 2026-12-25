// node tests/screenCapture.test.ts
// When screen recording setup fails after the screen stream is open, the
// stream and its mix context are released at once, and the meeting audio
// keeps recording.
import assert from "node:assert/strict";
import {
  openScreenCapture,
  startScreenCapture,
} from "../src/renderer/src/screenCapture.ts";

class Track {
  readyState: "live" | "ended" = "live";
  onended: (() => void) | null = null;
  kind: "audio" | "video";
  constructor(kind: "audio" | "video") {
    this.kind = kind;
  }
  stop() {
    this.readyState = "ended";
  }
}

class Stream {
  tracks: Track[];
  constructor(tracks: Track[]) {
    this.tracks = tracks;
  }
  getTracks() {
    return [...this.tracks];
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === "video");
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === "audio");
  }
  addTrack(t: Track) {
    this.tracks.push(t);
  }
}

const contexts: { state: string }[] = [];
class AudioContext {
  state = "running";
  constructor() {
    contexts.push(this);
  }
  createMediaStreamDestination() {
    return { stream: new Stream([new Track("audio")]) };
  }
  createMediaStreamSource() {
    return { connect() {} };
  }
  async close() {
    this.state = "closed";
  }
}

let recorderFails: "construct" | "start" | null = null;
class MediaRecorder {
  ondataavailable: unknown = null;
  constructor() {
    if (recorderFails === "construct")
      throw new DOMException(
        "Failed to construct 'MediaRecorder': Execution context is going to be gone.",
        "NotSupportedError",
      );
  }
  start() {
    if (recorderFails === "start")
      throw new DOMException(
        "Failed to execute 'start' on 'MediaRecorder': There was an error starting the MediaRecorder.",
        "NotSupportedError",
      );
  }
}

let screen: Stream;
Object.assign(globalThis, { AudioContext, MediaRecorder });
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    mediaDevices: {
      getUserMedia: async () => {
        screen = new Stream([new Track("video")]);
        return screen;
      },
    },
  },
});

const open = (mic: Stream) =>
  openScreenCapture(
    "screen:1:0",
    [mic as unknown as MediaStream],
    () => {},
    () => {},
  );
const settle = () => new Promise((r) => setTimeout(r));

// the recorder constructor throws
{
  recorderFails = "construct";
  const mic = new Stream([new Track("audio")]);
  await assert.rejects(open(mic), { name: "NotSupportedError" });
  await settle();
  assert.deepEqual(
    screen.getTracks().map((t) => [t.kind, t.readyState]),
    [
      ["video", "ended"],
      ["audio", "ended"],
    ],
  );
  assert.equal(contexts.at(-1)!.state, "closed");
  assert.equal(mic.getTracks()[0].readyState, "live");
}

// the recorder builds but refuses to start
{
  recorderFails = "start";
  const mic = new Stream([new Track("audio")]);
  const capture = await open(mic);
  assert.throws(() => startScreenCapture(capture, 5000), {
    name: "NotSupportedError",
  });
  await settle();
  assert.deepEqual(
    screen.getTracks().map((t) => [t.kind, t.readyState]),
    [
      ["video", "ended"],
      ["audio", "ended"],
    ],
  );
  assert.equal(contexts.at(-1)!.state, "closed");
  assert.equal(mic.getTracks()[0].readyState, "live");
}

console.log("screenCapture ok");
