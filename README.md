# Meeting Scribe

Local meeting recorder + transcriber for macOS. Records two tracks - your mic, and everyone else via a direct system-audio tap - then transcribes (Hebrew via [ivrit.ai](https://www.ivrit.ai/) fine-tunes, English and more via Whisper), identifies who said what, and writes a summary. Everything runs on your Mac; recordings and transcripts never leave it unless you share through a store you connect (summaries, and answers to questions you ask about a meeting, optionally go through an AI command-line tool you already use, Claude Code or Codex - or turn on offline mode and nothing touches the network at all).

## Screenshots

The screenshots below use made-up demo data.

![A finished meeting: the meeting list with the next upcoming meeting beside the summary, with the player fixed at the bottom](docs/screenshots/meeting.png)

![The same meeting further down: speaker timeline and transcript, in the dark appearance](docs/screenshots/meeting-dark.png)

![A search for a phrase: the lines it was said in under each meeting, and the meeting opened at one of them](docs/screenshots/search.png)

![The Actions tab: the open action items of every meeting grouped by person, beside a meeting with two items ticked off](docs/screenshots/actions.png)

![Asking about a meeting: the question under the summary, and an answer whose links name the speaker and time of each transcript line it cites](docs/screenshots/ask.png)

![Recording: the timer with microphone, call audio and screen tracks, notes, two markers with stills, and an answered question](docs/screenshots/record.png)

![Settings: the Recording group of the grouped settings](docs/screenshots/settings.png)

![First-run setup wizard](docs/screenshots/setup-wizard.png)

## Install

```bash
git clone https://github.com/raskanskyz/meeting-scribe.git meeting-scribe
cd meeting-scribe
./scripts/setup.sh
```

That's the whole install. The script installs the system dependencies, builds the app, puts **Meeting Scribe.app** in /Applications and launches it. The script is idempotent - if it fails partway (e.g. missing Xcode Command Line Tools or Homebrew), fix what its error message says and re-run it. The in-app setup wizard walks you through the rest: transcription model, meeting-audio capture, speaker recognition, summaries and calendar.

## Phone

An Android companion lives under [android/](android/README.md): it records on the phone and sends the audio, age-encrypted, to this Mac over Wi-Fi. An optional away route can use a store you connect when the Mac cannot be reached; no store is needed for direct transfer. Transcription stays on the Mac. Install it from this folder with `./scripts/install-android.sh` (USB debugging on, no app store involved).

## What setup.sh installs

| Dependency           | Why                                                                                                |
| -------------------- | -------------------------------------------------------------------------------------------------- |
| uv                   | Runs the Python transcription sidecar (faster-whisper / MLX / pyannote), which manages its own env |
| node                 | Builds the Electron app                                                                            |

On macOS 14.2+ (the default path) the app taps system audio directly - no audio driver, no password, no output switching, and the volume keys keep working while recording. macOS asks once to allow system-audio recording.

**Legacy BlackHole route (macOS older than 14.2 only):** setup.sh additionally installs [BlackHole 2ch](https://github.com/ExistentialAudio/BlackHole), asks for your password once (audio driver, restarts coreaudiod), and the app creates the "Meeting Scribe" Multi-Output Device (speakers + BlackHole) itself. It can also be forced on newer macOS under Settings → Recording → Meeting audio capture. Speaker identification still needs macOS 14+.

## Features

- **Two-track audio** - your mic and the call's system audio (each speaker is named by voice,
  via a direct system-audio tap; BlackHole only as a legacy fallback) are recorded
  as separate `.webm` files, so who-said-what never mixes.
- **Screen recording** - on by default; capture the full screen or a specific
  window (browser, Slack, Zoom…), saved as `screen.webm` with the meeting's
  sound mixed in, playable from the meeting page.
- **Batch transcription** - as soon as recording stops, the full tracks are
  transcribed with whole-file context (faster-whisper on CPU or mlx-whisper on
  GPU). Hallucination gating filters silence-decoded filler.
- **Transcribing during the call** - with an MLX model, a sidecar
  (`python/live.py`) transcribes each stretch of speech as it ends, writing it to
  `live.jsonl` in the recording folder, and the step after Stop reuses that text
  instead of transcribing the stretch again. Measured on an M3 Pro with a
  30-minute, two-track call: the transcribing step after Stop took 27 s instead
  of about 3.5 minutes (speaker naming, polish and the summary still follow it
  and are not affected), the sidecar was transcribing 12% of the call and had the GPU busy
  for 7% of it (132 s), used 80 s of processor time and at most 1.1 GB of memory.
  It waits while the Mac is hot or in Low Power Mode, never writes to the
  recording files, and is off in offline mode, for CPU-engine models and when Settings → Recording →
  _Transcribe during the call_ is off; then the app only records until you stop.
- **Speaker identification** - NVIDIA Nemotron 3 Diarization (CoreML, via a
  FluidAudio Swift sidecar) splits the meeting track into up to 8 speakers;
  a voiceprint registry (pyannote embeddings) auto-names people it has heard
  before, and renaming a speaker once enrolls them for future meetings. When the
  meeting has a calendar invite, people on it are named at your match threshold
  and anyone else only on a strong match (0.70, or your threshold if that is
  higher); an invited group (an entry with no address that is no known voice)
  lifts that limit. **Re-identify
  speakers** on a meeting re-names it from its saved voice data with the current
  voiceprints and your name setting (no audio is re-processed; text edits stay).
  A name you type after this update stays too; one typed earlier can be replaced
  by a better match.
- **AI polish & summaries** - if a supported AI CLI is installed
  ([Claude Code](https://claude.com/claude-code) or
  [Codex](https://developers.openai.com/codex/cli)), transcripts get an
  error-correction sweep and a summary (exec summary, action items, decisions,
  open questions - each with one-click copy). Uses your own login for that tool;
  no API key. The setup wizard and Settings detect what is installed, let you
  pick one (preselected when it is the only one), and have a Test button, since
  installed does not mean signed in. Adding another tool is one adapter file in
  `src/main/providers/`. _Copy folder path_ copies the meeting's folder
  (transcript + summary) as an absolute path, handy for pointing an agent at it.
- **Action items you can tick off** - each action item in a summary has a
  checkbox, and its tick is saved with the meeting. The **Actions** tab above
  the meeting list shows the open items of every meeting, grouped by person,
  each with a link to its meeting. Regenerating a summary keeps the ticks of
  items whose words did not change. In the tab, an item's meeting link shows
  when you point at the item or Tab to it, and clicking the item opens the
  meeting.
- **Ask about a meeting** - during a recording, ask about the call so far under
  Notes. The selected AI tool receives the transcript so far, your question,
  notes, markers and up to 10 marker stills. The in-call transcript labels the
  two tracks Mic and Call audio; it can miss the most recent recorder chunk.
  The conversation is saved with the recording and continues on its meeting
  page after Stop. Any transcribed meeting can also be queried from its own
  page, where a cited line plays from that moment. Cancel ends a running question.
  Offline mode blocks questions and cancels one in progress. If a marker still
  cannot be used, Ask retries without stills and says the answer does not use them. In-call questions require a downloaded MLX model and live
  transcription to be enabled before recording starts.
- **Screen context (opt-in, off by default)** - polish and summaries can also
  use up to 10 automatic screenshots of the screen recording, taken when the
  picture changed, plus the text read from them on-device with Apple Vision.
  Turn it on in Settings → Privacy or in the setup wizard. A marker's still is
  separate from this setting. See [Privacy](#privacy).
- **Notes and markers** - while recording, type notes and press _Add marker_
  (⌘M) to flag a moment, with a note of its own. When the screen is being
  recorded, a marker also saves a still of it (JPEG, up to 1280 px wide). The
  meeting page shows your notes, each marker beside the transcript at its time
  with its still, and a mark on the player. The summary gets the notes as
  guidance and every marker with its time and note, plus the first 10 marker
  stills; a question gets the same context. A summary waits up to five seconds for
  a still that is still being saved; when one misses it, the meeting page says
  so under the summary, and _Regenerate summary_ includes it once it is saved,
  if it is among the meeting's first 10 marker stills. See [Privacy](#privacy).
- **Calendar aware** - a Swift EventKit sidecar lists the next upcoming
  meeting above the meeting list (_Show all_ or ⌘3 lists the next 24 hours),
  with a Record button that starts a recording with the title and invitees
  filled in and a Prepare link that fills them in without starting, and notifies
  you two minutes before a meeting starts. A meeting more than 15 minutes away
  shows these buttons when you point at it or Tab to it.
- **A quiet meeting list** - each row is a title and a time. Point at a row for
  the people, length and source; a search that finds a meeting by a person shows
  who was there.
- **One page per meeting** - summary, speaker timeline and transcript on one
  page, with the player (1×, 1.5× or 2×) always in view. After a recording
  stops, the page shows four steps as they run: Transcribe, Name speakers,
  Polish, Summarize.
- **Search what was said** - the search field above the meeting list finds a
  phrase in the saved transcripts as well as in titles and people, in Hebrew
  and English (a Hebrew word is found with its attached prefixes). Each
  meeting lists the lines the phrase was said in with the speaker and the
  time; opening a line shows it in the transcript and moves the player there.
  It reads the transcripts on your Mac, so it works in offline mode and
  follows meetings as they are transcribed, renamed, polished or deleted.
- **Import audio** - turn an audio file into a normal recording: choose
  **Import audio** (⌘O) or drop a file on the window. Ogg or WebM Opus (what a
  phone recorder writes) is copied into the recording with no re-encoding; m4a, mp3,
  wav, flac and other formats are encoded to Opus mono at 32 kbps. The recording
  starts when the file's audio started (a `MeetingScribe_<YYYY-MM-DDTHH-MM-SS>.ogg`
  name, else its modified time less its length), takes the title and invitees of the
  calendar event running then, and is transcribed like one that just stopped. Speech
  that no voiceprint names is a numbered speaker, never your name. Dropping the same
  file again opens the existing recording.
- **Phone link** - Settings → Phone → **Pair a phone** shows a QR code (and the
  same text to paste) holding this Mac's name, address, port, certificate
  fingerprint, a token for that phone and an age public key. A paired phone sends
  each recording over Wi-Fi to an HTTPS listener in the app, encrypted to that key;
  the Mac decrypts it and imports it like any other audio, then answers
  `ingested` or `rejected` so the phone knows it can drop its copy. Unpair a phone
  in the same group and its token stops working at once. A phone that cannot reach
  the Mac can share its `MeetingScribe_*.ogg` file (Quick Share, AirDrop, cable)
  into Downloads, where the app imports it by itself - a switch in the Phone group,
  on once a phone is paired. The first time macOS asks to allow incoming
  connections, choose Allow; the Phone group says so when they are blocked.
  `node scripts/send-capture.mjs <pairing text or @file> <audio.ogg>` plays a paired
  phone for testing.
- **Phone away route** - Settings → Phone can optionally connect an S3-compatible inbox and a separate phone key limited to `inbox/`. The Mac gives that route to the phone over the paired link. If the Mac is unreachable for two minutes after Stop, or the phone is off Wi-Fi, the phone can upload age-encrypted audio and metadata. The Mac polls while running and online, imports and acknowledges the capture, removes the encrypted uploads, and transcribes locally. The phone keeps its audio until that acknowledgement. Use mobile data is on by default and can be switched off on the phone. Turning the route off reaches the phone on its next direct connection, so it may use the previous route until then.
- **Agent access** - Settings > Shared library > Install for Claude Code writes the
  `meeting-scribe-query` command and a skill that teaches an agent to read
  meetings in small pieces: list or search, then a digest, then an excerpt. Every
  answer is cut at 4,000 characters. See [docs/agent-access.md](docs/agent-access.md).
- **Light and dark** - follows macOS by default; pick one under Settings →
  Appearance.
- **Theme colors** - Settings → Appearance recolors the meeting list and the
  accents, in Slack's four-color order: sidebar, selected, highlight, attention.
  Pick Paper (the default), Pine, Plum, Harbor, Graphite or **Surprise me**, or
  **Import** a pasted line of hex colors, a Slack theme string included;
  **Copy** gives the line to share. Text colors are lightened or darkened until
  they read; the reading page and the recording bar keep their own colors.
- **Menu-bar app** - start/stop from the tray or ⌘R; the window can be closed
  while recording continues. (BlackHole route only: the output device
  auto-switches during recording and is restored afterwards.)
- **Offline mode** - nothing leaves your Mac: hard-disables model downloads and
  Claude; sidecars run with `HF_HUB_OFFLINE=1`. Toggle it from the bottom of the
  sidebar or Settings > Privacy. Recordings are still saved locally; ones made
  while it is on get no polish or summary - generate them by hand later. A paired
  phone can still send recordings directly on your local network. This Mac makes no store calls in Offline mode; a phone away from the Mac may still use an earlier away-route configuration until it reconnects and receives the change. The
  question field on a meeting page is disabled while it is on.
- **Disk reclaim** - optionally delete raw audio once the transcript (and
  polish/summary, when enabled) is safely on disk.

## Requirements

- Apple Silicon Mac, macOS 14.2+ (14+ is the floor for speaker identification, 14.2+ for
  driver-free meeting audio; mlx-whisper transcription runs on the GPU,
  faster-whisper on CPU)
- Xcode Command Line Tools (`xcode-select --install`) and [Homebrew](https://brew.sh) - setup.sh checks and tells you if they're missing
- For speaker identification: a free Hugging Face account (the wizard links you through it)
- For summaries and questions: [Claude Code](https://claude.com/claude-code) or [Codex](https://developers.openai.com/codex/cli) CLI, signed in
- Permissions (macOS prompts on first use): microphone; Screen & System Audio Recording (system-audio tap for the meeting track, and the optional screen video); calendar

## Development

```bash
npm run dev          # hot-reload dev app
npm run typecheck
npm test             # main-process tests (src/main/**/*.test.mjs, node --test); the store tests also start a local S3-compatible server (rclone, downloaded once)
npm run test:renderer # build and check transcript layout in an isolated Electron window
npm run pack         # sidecars + electron-builder .app under dist.noindex/ (.noindex keeps build copies out of Spotlight)
npm run install:app  # pack + reinstall to /Applications
npm run package:share  # zip with DMG + INSTALL.txt for sharing with peers (unsigned, no notarization)
```

`npm test` does not run the tests under `tests/`. Run those separately:

```bash
node tests/download.test.ts          # likewise ask.test.ts, days.test.ts, lastSave.test.ts, markerPlaces.test.ts, media.test.ts, openActions.test.ts, places.test.ts, screenCapture.test.ts, speakerLabel.test.ts, steps.test.ts, stillSize.test.ts, summaryClipboard.test.ts, textDir.test.ts, timelineView.test.ts
uv run --with numpy python tests/test_mic_speakers.py   # likewise test_mlx_vad.py
uv run tests/test_live_follow.py   # transcribing during the call; decodes a real recording, no model needed
uv run tests/test_no_usage_reporting.py   # naming speakers contacts no server; no model needed
```

## How it works

```
renderer (React)                    main (Electron)              sidecars
────────────────                    ───────────────              ────────
getUserMedia mic + system tap ──►   rec:append ──► <track>.webm
getUserMedia screen (desktop) ──►   rec:append ──► screen.webm
notes, markers, marker stills ──►   rec:notes / rec:still ──► notes.json, marker-NN.jpg
                                    rec:finish  ─────────────►   python/transcribe.py (whisper + swift/diarize-sidecar)
                                                └────────────►   claude / codex exec … (polish + summary)
a question during or after a call ► ask:question ────────────►   claude / codex exec … (that meeting's transcript, notes, markers, stills and conversation)
                                    calendar:upcoming ────────►  swift/calendar-sidecar  (EventKit)
                                    (BlackHole route only)
                                    multi-out + output switch ►  swift/audio-sidecar     (CoreAudio)
                                    setup wizard status/heal ─►  swift/audiosetup-sidecar (CoreAudio)
                                    screen context (opt-in),
                                    marker stills ────────────►  swift/ocr-sidecar       (Vision OCR)
```

Each recording is a folder in the recordings directory (Settings → Storage):

```
2026-07-28T10-30-00/
  mic.webm            # you (or the imported audio, as Opus)
  system.webm         # them (system-audio tap)
  screen.webm         # optional screen video (with mixed audio)
  live.jsonl          # text made during the call; only until the transcript is written
  notes.json          # notes typed while recording, and the markers (time, note, still)
  chat.json           # questions and answers saved with this recording
  marker-01.jpg       # the still saved with marker 1, when the screen was recorded
  transcript.json/.md # final transcript (post-diarization, post-polish)
  transcript.raw.json # untouched ASR output, kept before the first polish
  speakers.json       # diarization clusters + voiceprint matches
  summary.json        # Claude summary, with the time each ticked action item was ticked off
  meta.json           # title, duration, attendees, timestamps; imported audio adds
                      # source (phone|import), device, captureId, startedAt
```

## Troubleshooting

- **Meeting track is silent** - check your Mac isn't muted (the tap records post-volume audio) and that Meeting Scribe is allowed under Privacy & Security → Screen & System Audio Recording. BlackHole route only: sound output must be the "Meeting Scribe" multi-output device (the app switches automatically); if it is stale after changing speakers, use Settings → Recording → _Rebuild audio device for current speakers_.
- **Diarization fails with 401** - your Hugging Face token is invalid **or** you haven't accepted the model terms at [hf.co/pyannote/speaker-diarization-community-1](https://huggingface.co/pyannote/speaker-diarization-community-1). Validate the token in the setup wizard (Settings → _Run setup again_) to see which one it is.
- **Player shows 00:00/00:00 after recording** - the transcription model isn't downloaded yet; grab it under Settings → Transcription models. No audio is lost.
- **BlackHole missing after install (BlackHole route only)** - the audio system caches devices; `sudo killall coreaudiod` (setup.sh and the in-app installer do this for you).
- **"CLI not found" for Claude Code or Codex** - Settings → Polish and summaries lists what was found. The app probes PATH, common install dirs and a login shell; after installing, hit _Check again_ (it also re-checks when the window regains focus), or set the binary path by hand.
- **Installed but polish, a summary or a question fails** - installed does not mean signed in. Use _Test_ in Settings to send a tiny prompt and see the tool's own error, then run `claude` or `codex login` in a terminal. A wrong model name shows up the same way; leave the model empty for Codex to use its default.
- **Screenshots with Codex** - the automatic screenshots of screen context and your marker stills go to Codex as attached images (`codex exec --image`), under the same rules as for Claude Code.

## Privacy

Recording, transcription, and diarization run entirely on-device. Network is
used only to download models from Hugging Face and, if enabled, to run AI
polish/summaries and answer questions through the CLI you picked (Claude Code or
Codex) - and offline mode turns both off. Apart from those, nothing leaves your
Mac unless you share through a store you connect (Settings → Shared library: an
S3-compatible bucket, see [docs/store.md](docs/store.md)). Connecting a store
shares nothing by itself. Each meeting is **Local** (the default, unless you
change the default in Settings), **Both** (kept here and published) or
**Shared** (published, and the local folder moved to the Trash once the
publish is confirmed); you choose per meeting on its page, and Offline-mode
recordings stay Local until you change them by hand. Publishing sends the
meeting's title, date, people, transcript, speaker names and summary, and the
audio only if Settings → Shared library → *Also share audio* is on. Screen
video, voiceprints and the notes, markers and marker stills you made while
recording never leave your Mac this way: they stay in the meeting's local
folder, so a **Shared** meeting no longer shows them once that folder is in
the Trash. Everyone connected to the same
store can read what you share, and **Unshare** removes it but cannot recall
text already read. With no store connected, or for Local meetings, nothing is
sent there, and offline mode stops every store call too. The store's access keys are kept in a separate file that is encrypted with
the macOS Keychain; if that is not possible Settings says so and the keys are
kept in a file only your macOS user can read.

**Asking about a meeting** sends your question and that one meeting's transcript
(speaker names, times and text, plus its title and date) to the CLI you picked -
when you send the question, never before, and never another meeting. The notes
you typed while recording that meeting, its markers and its marker stills (the
first 10, with the text recognized in them) go with the question, as they do
with its summary, whether screen context is on or off. If stills cannot be
prepared or the tool rejects them, Ask retries without them and says so. The
stills are copied to
a temp folder that is deleted afterwards. The automatic screenshots of screen
context are not sent with a question, also when screen context is on. Questions
asked during a recording use the transcript available so far, labelled Mic and
Call audio, including the open speech stretch. Earlier questions and answers
are included in later questions and saved in `chat.json` with the recording;
the AI tool may keep its own history of what it was sent. In offline mode the
field is disabled, a running question is cancelled, and nothing is sent.

**Screen context adds automatic screenshots to polish and summaries.** If you
enable it, up to 10 screenshots taken when the picture changed (JPEG, up to
1280 px wide) and the text recognized in them are sent to the AI tool along
with the transcript, for meetings that have a `screen.webm`. A shared screen can
show other people's information (chats, documents, emails), and that goes along
too. The frames live in a temp folder that is deleted afterwards, text
recognition runs locally, and no automatic screenshot is sent when the feature
is off, the meeting has no screen recording, or offline mode is on. If the AI
tool fails with the pictures, polish is run again on the transcript alone and a
summary on the transcript with your notes and markers. The setting does not
cover the stills you save with _Add marker_: those follow the next paragraph.

**Marker stills are sent with the summary, and with a question you ask about
the meeting, whether screen context is on or off.** Pressing _Add marker_ while the screen is recorded saves a still in the
meeting's folder, and the recording page says so beside the button. When that
meeting is summarized, its stills (the first 10) and the text recognized in
them go to the AI tool with the transcript, ahead of any automatic screenshots
and within the same limit of 10 pictures; they are copied to a temp folder that
is deleted afterwards. Polish never gets them. Your typed notes and each
marker's time and note go with the summary as text, and a question gets the
same notes, markers and stills. In offline mode the stills
and notes are still saved and nothing is sent. Deleting a meeting, or
discarding a recording, deletes its stills with it, and deleting a meeting also
removes the temp copy a summary or a question in progress is using. A summary
or a question that had not reached the AI tool yet, or was about to try a
second time, stops there and sends nothing more.

**Pairing a phone opens a listener on your Mac.** While at least one phone is
paired, the app accepts HTTPS requests on port 47913 from your local network. A
request needs the phone's token, a recording must be encrypted to the age key made
for this Mac, and a phone checks the Mac's certificate fingerprint from the pairing
code before it sends anything. The keys, the certificate and the token hashes sit
in the app's data folder (owner-only files). The pairing window is excluded from
screen capture and hides the code after a minute. The app does not advertise itself
on the network. Unpairing the last phone closes the listener. If you enable the away route, encrypted audio and metadata go to the store you chose using a separate phone key. The Mac's phone-key record is protected like other store keys; the phone protects its copy with Android Keystore. Store operators can see object names and sizes. Anyone able to write an inbox acknowledgement can make the phone delete its local audio before import, so use a trusted store and restrict acknowledgement writes where possible. Voiceprints never leave the Mac.

## License

[MIT](LICENSE)
