// Runs the Mac's real phone link (pairing, HTTPS receiver, age decryption and
// ingestAudio) on its own, so the phone app can be tried against it without
// the Electron app. Only audio conversion and transcription are replaced: the
// audio is copied as it arrived and the recording id is printed instead.
//
//   node android/tools/mac-receiver.mjs --dir <scratch folder> [--host 10.0.2.2] [--port 47999]
//
// Line 1 of stdout is the pairing code to paste into the phone's Pair screen;
// the Android emulator reaches this computer as 10.0.2.2.
import fs from "node:fs";
import path from "node:path";
import { ingestAudio } from "../../src/main/ingest.ts";
import { createPhoneLink } from "../../src/main/phoneLink.ts";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const dir = path.resolve(arg("dir", ""));
if (!arg("dir")) throw new Error("--dir <scratch folder> is required");
const host = arg("host", "127.0.0.1");
const recordingsDir = path.join(dir, "recordings");

const link = createPhoneLink({
  dir: path.join(dir, "phone"),
  ingest: (req) =>
    ingestAudio(req, {
      recordingsDir,
      normalize: async (src, dest) => {
        fs.copyFileSync(src, dest);
        return { durationSec: 0 };
      },
      eventsAt: async () => [],
      transcribe: (id) => console.error(`transcribe ${id}`),
    }),
  mac: async () => ({ name: "Test Mac", host: "test-mac.local", addrs: [host] }),
  exe: process.execPath,
  downloadsDir: path.join(dir, "Downloads"),
  onChange: () => {},
  portOverride: Number(arg("port", "0")),
});
await link.start();
const code = await link.pair();
console.log(code.text);
console.error("listening; ctrl-c to stop");
