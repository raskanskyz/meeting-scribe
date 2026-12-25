#!/usr/bin/env node
// Plays a paired phone: sends one audio file to a Meeting Scribe Mac over the
// local network, as the Android app does, and prints the Mac's ack.
//
//   node --experimental-strip-types scripts/send-capture.mjs <pairing text|@file> <audio.ogg> [title] [--host <address>]
//
// Settings, Phone, Pair a phone shows the pairing text (msp1:...). The file
// should be Ogg or WebM Opus; the phone app records Ogg Opus.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { decodePairing } from "../src/main/phoneLink.ts";
import { sendCapture } from "../src/main/phoneClient.ts";

const args = process.argv.slice(2);
const hostAt = args.indexOf("--host");
const host = hostAt >= 0 ? args.splice(hostAt, 2)[1] : undefined;
const [pairingArg, file, title] = args;
if (!pairingArg || !file) {
  console.error("usage: send-capture.mjs <pairing text|@file> <audio file> [title] [--host <address>]");
  process.exit(2);
}
const text = pairingArg.startsWith("@") ? fs.readFileSync(pairingArg.slice(1), "utf8") : pairingArg;
const pairing = decodePairing(text);
const audio = fs.readFileSync(file);
const captureId = `cap-${crypto.randomBytes(8).toString("hex")}`;
const startedAt = new Date(fs.statSync(file).mtimeMs).toISOString();
const reply = await sendCapture(
  pairing,
  {
    captureId,
    audio,
    meta: { startedAt, title: title ?? path.basename(file, path.extname(file)), deviceModel: "Test client" },
  },
  { host },
);
console.log(reply.status, JSON.stringify(reply.body));
process.exit(reply.status === 200 ? 0 : 1);
