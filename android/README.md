# Meeting Scribe for Android

A recorder and uploader. The phone only holds the raw audio; the Mac transcribes it.
Nothing here transcribes or summarises. The optional away route stores encrypted audio in a
bucket you choose until the Mac receives it. The app needs no app store: it installs over USB.

- Kotlin and Jetpack Compose, minimum Android 10 (API 29), screens Record, Recordings and Pair in the Mac app's Paper look.
- **Record** starts a microphone foreground service from the visible app (partial wake lock,
  notification with the running time and Stop), so it keeps recording with the screen off.
- Audio is 16 kHz mono Opus at 32 kbps in an Ogg file written by Android's own `MediaMuxer`
  (`MUXER_OUTPUT_OGG`, why the minimum is Android 10). The muxer puts each packet on its own
  page, so a recording killed by Android or a dead battery is still readable to within two seconds
  of the kill (see "The Ogg file"). One page per 20 ms packet adds about 28% to the 32 kbps payload,
  roughly 18 MB an hour.
- A call or another app taking the microphone is recorded as a gap, not as lost time.
  A capture the app never closed is finished on the next launch.
- After Stop the recording is encrypted to the Mac's age recipient with
  [kage](https://github.com/android-password-store/kage) (version pinned in `app/build.gradle.kts`)
  and sent straight to the Mac over HTTPS. The transport refuses any file that does not start with the age header.
- One status line per recording: Waiting for your Mac, Sending to your Mac, On your Mac.
  The phone deletes its audio when the Mac says ingested, and keeps it with the reason when it says rejected.
- **Away route** is off until you configure it on the Mac. When the Mac is unreachable for two minutes after Stop, or the phone is off Wi-Fi, the phone can upload encrypted audio to the inbox. The Mac imports it and writes an acknowledgement before the phone deletes its copy; transcription runs on the Mac. Use mobile data is on by default and can be turned off on Pair; Upload now starts a user-initiated transfer on Android 14 and later.
- **Share file** hands `MeetingScribe_<start>.ogg` (start in UTC, `yyyyMMdd'T'HHmmss'Z'`) to the share sheet.
  The Mac imports files with that name from its Downloads folder.

## Install

```bash
./scripts/install-android.sh            # build, then install on the phone that adb sees
./scripts/install-android.sh --build-only
```

The script downloads the Android command-line tools and the SDK packages it needs into
`~/.local/share/meeting-scribe/android-sdk` (override with `MS_ANDROID_SDK`), with no administrator rights.
It asks you to accept Android's SDK licences; `MS_ANDROID_ACCEPT=yes` accepts them up front.
It needs a JDK 17 or newer, builds the debug app from the `android/` folder of the folder it runs in
and installs it with adb. Turn on USB debugging on the phone first.

## The phone link

The Mac's Settings, Phone, Pair a phone shows a QR code (and the same text) of the form
`msp1:<base64url JSON>`:

| field | meaning |
| --- | --- |
| `v` | format version, `1` |
| `mac` | the Mac's display name |
| `host` | the Mac's `.local` name |
| `addrs` | addresses it last had |
| `port` | the HTTPS port |
| `fp` | SHA-256 of the Mac's self-signed certificate, hex |
| `token` | a secret for this phone |
| `device` | this phone's id |
| `recipient` | the Mac's age X25519 public key (`age1...`) |

The phone finds the Mac by trying `host`, then the address that worked last time and `addrs`,
then every host of its own Wi-Fi /24 network. Nothing is advertised or browsed, so the Mac needs no Bonjour.
Every request carries `Authorization: Bearer <token>` and is accepted only on a TLS connection whose
certificate hashes to `fp`. The name in the certificate is not checked: the pin is the identity.

| request | answer |
| --- | --- |
| `GET /v1/hello` | `200` when the token is known |
| `PUT /v1/captures/<captureId>/audio` | `200` once stored |
| `PUT /v1/captures/<captureId>/meta` | `200` with `{"status":"ingested"}`, or `422` with `{"status":"rejected","reason":"..."}`; the Mac ingests when this arrives, so a cut-off upload ingests nothing |

`401` means the Mac does not know this phone. Sending again is safe: the same `captureId`
ingests once. The decrypted meta holds `v`, `captureId`, `startedAt`, `durationSec`, `deviceModel`,
`appVersion`, `sampleRate`, `codec`, `container`, `bitrate`, `gaps` `interrupted` (true when the app
was killed and the recording was finished on the next launch) and `title` when the person typed one on the Record
screen. It carries no place or account.
`hello` also sends the phone's model in `X-Device-Name`. When configured, its response carries the away-route address and separate inbox-only phone key over the pinned connection; a change or removal reaches the phone on its next direct connection. The Android Keystore protects that route on the phone. The Mac side is `src/main/phone*.ts`; this app follows it.

Sends run through WorkManager: on Stop, when Wi-Fi comes up, on every app open, and with backoff
while the Mac is away. On a build that targets Android 17 the app asks for `ACCESS_LOCAL_NETWORK` once, right after pairing.
While the app targets API 36 its manifest must not declare that permission: Android 17 gives target-36 apps local-network
access implicitly but withholds it from one that declares the permission, and every send to the Mac times out. Every build
checks its merged manifest and fails on a mismatch either way, so moving `targetSdk` to 37 means adding the line back.

## The Ogg file

The platform muxer is the only Ogg writer: a recording killed with SIGKILL stays readable, so no Kotlin
writer ships. `RecorderPipelineTest` kills a recording process (a separate process of the debug build)
about 6 seconds in and decodes what is left with the platform's Opus decoder; it must decode to within two
seconds of what had been recorded at the kill. That was shown on an Android 14 (API 34) emulator; no
physical phone was available. `OggScan` reads a file back page by page, checking each CRC, to finish a
capture the app never closed; its unit tests use real muxer files, one cut by a kill.

## Tests

```bash
cd android
./gradlew testDebugUnitTest                # JVM: OggScan, recorder, age, pairing, TLS pinning, sender, the Mac's description format
./gradlew connectedDebugAndroidTest        # emulator or phone: MediaCodec pipeline, kill, service, screens, share
./gradlew check                            # also checks each variant's manifest against its targetSdk (runs on assemble too)
node tools/mac-receiver.mjs --dir /tmp/mac --host 10.0.2.2 --port 47999   # the Mac's real receiver, for the journey test
```

`tools/mac-receiver.mjs` runs the Mac's own pairing, HTTPS receiver, age decryption and `ingestAudio`
(only audio conversion and transcription are replaced). Its first output line is the pairing code that
`JourneyTest` takes as `-e pairing <code>`; a capture it ingests proves kage and the Mac's age library agree
and that the phone speaks the Mac's protocol.
