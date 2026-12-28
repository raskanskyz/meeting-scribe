# Store layout, format 1

A **store** is a place outside the recordings folder where Meeting Scribe can
keep shared files. This version connects any **S3-compatible bucket** (Amazon
S3, Cloudflare R2, Backblaze B2, Garage, MinIO and the like). A plain folder
on disk, for example inside a git repository or a synced drive, is deferred:
the store interface and the layout below do not depend on the backend, so one
can be added later, but this version does not offer it.

You connect a store under Settings → Shared library or Settings → Phone → Away route. With no store connected,
Meeting Scribe behaves exactly as before and nothing leaves your Mac.

## Layout

```
<root>/
  store.json                               {"format":1,"createdAt":"…"}  written once
  inbox/<deviceId>/<captureId>/
      audio.ogg.age                        the phone writes it once
      meta.json.age                        the phone writes it once, after the audio;
                                           its presence means the upload is complete
      ack.json                             the Mac writes it after ingest:
                                           {"captureId","status":"ingested"|"rejected","reason"?,"at"}
  library/
      README.md                            a static guide for agents; the first publisher writes it
      digests/<yyyy>/<mm>/<stem>.<writer>.md
      meetings/<yyyy>/<mm>/<stem>.<writer>/
          meta.json  transcript.md  transcript.json  speakers.json  summary.json  [merged.json]  [mic.webm  system.webm]
      changes/<yyyy-mm-dd>/<utc-stamp>.<writer>.<captureId>.json
                                           {"op":"publish"|"retract","stem","writer","rev","at"}
      members/<writer>.json                {"id","name","appVersion","updatedAt"}; only that member writes it
```

- `<root>` is the bucket, or the optional folder inside it that you chose.
- `<stem>` is `<date>_<hhmm>_<slug>_<key8>`, for example
  `2026-12-24_1000_weekly-sync_k3f9a2c1`. `key8` is the first 8 hex characters
  of the SHA-256 of the meeting key, so two captures of one meeting sort next to
  each other. `<yyyy>/<mm>` and `<date>_<hhmm>` come from the meeting's start in UTC.
- `<writer>` is one install of Meeting Scribe that publishes to the library,
  for example `m-7f3a9c`.
- `speakers.json` in the library holds names and talk time only. It never
  holds voiceprints; those never leave the Mac.
- Change markers are immutable and uniquely named. A client finds new work by
  listing today's and yesterday's `changes/` folders and does a full listing once
  a day and on request.
- A retraction deletes the writer's own digest and meeting folder, then writes
  a `retract` marker.
- A client that finds a `store.json` with a `format` other than 1 refuses to
  use the store. Test connection says so.

Which of these objects exist depends on the features in use: the library
objects are written when a meeting is shared (see Sharing meetings below); the
inbox objects are written by the optional phone away route.

## One writer per object

Every object has exactly one writer. No file is shared and mutable, and nothing
needs a conditional write, which Backblaze B2 and Garage do not support. Where
two parties could want the same name, the writer's id is part of the name.

## Keys and access

| Key | Needs |
|---|---|
| Mac key | Read, write, list and delete on the whole store. |
| Phone key (away route only) | Read, write and list on `inbox/` only. Where the provider cannot limit a key to a prefix (Cloudflare R2), use a separate inbox bucket. |
| Team member key | Read, write and list on `library/`. |

Any member key can overwrite or delete any library object. If a team shares a
bucket, turn on bucket versioning so a deletion can be undone.

## Phone away route

In Settings → Phone → Away route, select a connected store or connect one, and enter a separate phone key limited to `inbox/`. The app gives the phone this route over its pinned direct connection, not in the pairing code. The route starts off. A change or removal reaches the phone on its next direct connection; until then it may still use its previous route. A provider that cannot restrict a key to the inbox prefix needs a separate bucket. The scope is configured at the provider, not enforced by Meeting Scribe.

The phone trusts acknowledgement objects in the inbox. Someone who can write `ack.json` can forge an acknowledgement and make the phone delete its local audio without the Mac importing it. Where the provider supports object-level policies, restrict the phone key's writes to `audio.ogg.age` and `meta.json.age`, while allowing it to read acknowledgements. Otherwise, use a store and inbox key you trust.

When the Mac has not answered for two minutes after Stop, or the phone is off Wi-Fi, the phone writes age-encrypted audio, then age-encrypted metadata. The Mac polls every minute while running with Offline mode off, imports completed captures once, writes an acknowledgement and deletes the encrypted objects. Unknown device IDs are ignored and shown in Phone settings. The phone retains its audio until an `ingested` acknowledgement. Offline mode makes no store calls from the Mac; a phone that has not reconnected can retain its prior route.

## How the keys are kept

The access key ID and secret access key you type into the Connect a store form
are sent once to the app's main process and never come back to the window. They
are **not** in `settings.json`; that file holds only the store's name, endpoint,
region, bucket, folder inside the bucket, path-style switch and which store is the library and
which the away-route store.

The keys are kept in `store-keys/keys.json` in the app's data folder, a folder
only your macOS user can enter, and the file is rewritten as mode 0600 each time.
Each store has its own record in it, and a separate record holds its phone inbox key, so saving, replacing or disconnecting one store never changes another store's record. The Android app keeps its copy under an Android Keystore key. On the Mac, the records are encrypted with Electron's
`safeStorage` (the macOS Keychain), using its nonblocking calls: Meeting Scribe
is not code-signed by Apple, so after reinstalling it macOS asks for the login
keychain password before it hands the Keychain key to the new build (the check
on a scratch app of this kind showed that dialog, with Allow, Always Allow and
Deny). While the dialog is open the rest of the app keeps working. Settings
lists the stores and saves other changes without waiting; keys still unlocking
count as saved, and Settings checks again every moment or two until they have
unlocked, so a lock found late appears then. Only a call that must use those keys
(Test connection, or reading and writing that store) waits for the answer. Then:

- if encryption works but a saved record cannot be decrypted (for example after
  Deny), Settings says the saved keys could not be unlocked and you enter them
  again; the unreadable records are kept rather than deleted, and disconnecting
  a store removes only that store's record, readable or not;
- if encryption is not available or fails when saving, that store's keys are
  written to the same file as a user-only record, and Settings says so;
- a keys file that cannot be parsed at all is moved aside as
  `keys.json.unreadable-<time>` before new keys are written;
- a keys file that cannot be read right now (a permission or disk error) is
  treated as an error, not as an empty file: nothing is written over it, and the
  next attempt reads it again. A write reaches disk before the app counts it as
  saved, so a failed write leaves the saved keys as they were. A write is staged in a
  private file with a name nothing else uses, which is deleted if the write fails;
- keys read for a store that was edited, disconnected or reassigned while macOS
  was asking are discarded, and the store is opened again from its current
  settings and keys. A Test
  connection that uses a store's saved keys is cancelled, with a message, if the
  store was edited while they were being unlocked, so the old address is never
  paired with the new keys.
- saved keys carry the address they were saved for (inside the encrypted
  record). They are used only while that equals the saved store's address.
  The keys file and `settings.json` are written one after the other, so while
  the second write is pending, or if it fails, the store counts as unusable
  (Test connection says the keys do not match the address yet) until it is
  saved again; keeping the saved keys while changing the address moves them to
  the new address when you save. Unlocking them for that move can wait on a
  Keychain prompt; it happens outside the queue that orders store changes, so other
  saves, disconnects and role changes go on, and the change is committed only if
  the store and its keys are still what was unlocked (otherwise it unlocks again).
- Test connection with saved keys sends nothing when the form names another
  address than the one the keys belong to, as a form opened before the store was
  edited does. To test an address other than the saved one, enter the keys; keys
  typed into the form are used for whatever address it names.

A Keychain you never use is never touched: the keys file is only read once a
store is connected.

## Sharing meetings

Each meeting has `meta.sharing`: `local` (nothing is sent), `both` (published,
local folder kept) or `shared` (published, local folder moved to the Trash after
the publish is confirmed by reading back the digest and change marker). New
recordings are Local unless the default in Settings is changed; Offline-mode
recordings stay Local until changed by hand.

Publishing writes, in this order, all named by the writer id so no object has
two writers: the member file and `library/README.md` (if absent), the meeting
files under `library/meetings/<yyyy>/<mm>/<stem>.<writer>/`, deletion of stale
objects, the digest `library/digests/<yyyy>/<mm>/<stem>.<writer>.md`, and last
an immutable change marker in `library/changes/<day>/`. Published files are
built from an allow-list: `speakers.json` carries only cluster, name, matched
and talk seconds (no embeddings), and screen video is never sent. Audio is sent
as it is on disk (`mic.webm`, `system.webm`) only when the store's *Also share
audio* switch is on. Edits by the recorder publish again after 30 seconds.

**Unshare** deletes the writer's meeting objects and digest, then writes a
retract marker. Text already read by someone or an agent cannot be recalled.

Other people's meetings reach a mirror under the app's data folder (text only,
no audio). A poll every 60 seconds lists today's and yesterday's `changes/`
folders (two requests when nothing changed) and fetches what the markers name;
a full listing runs once a day and on request. The sidebar lists shared meetings
with the recorder's name; they open read-only except for the recorder, and
*Save a local copy* makes an independent local recording. The polling only reads:
Local meetings cause no write, and Offline mode makes no request at all.

## Offline mode

With Offline mode on, every store call refuses before anything is sent: no
listing, no reads, no writes, and Test connection is unavailable. One guard in
the store registry enforces this for every store the app opens, and it reads the
setting on each call, so switching Offline mode on also stops stores opened
earlier.

## Key rules

Keys use `/` between segments and mean the same on every backend:

- no empty, `.` or `..` segment, no leading or trailing `/`, no backslash or
  control character;
- at most 1024 bytes in UTF-8, and at most 200 bytes in each segment;
- `list(prefix)` matches a raw string prefix (`p/a` finds `p/a` and `p/ab`),
  returns keys in ascending byte order and follows every page.

The limits are those a plain file system needs (for instance 200 bytes in a
segment, so a temporary suffix still fits in a 255-byte name), so keys stay
legal if a folder backend is added later. That backend would also have to keep
a key from leaving its folder through a symbolic link, and to treat keys that
differ only in case, which the macOS default file system does not, as the same
file; none of that is part of this version.

## Using a bucket

The S3 backend signs requests with AWS Signature Version 4, implemented in the
app (`src/main/store/sigv4.ts`), not with the AWS SDK: the SDK's default
checksums break several S3-compatible stores. It uses ListObjectsV2, GetObject,
HeadObject, PutObject and DeleteObject.

| Field | Meaning |
|---|---|
| Endpoint | `https://host[:port]` of the S3 API, without the bucket name. Plain `http://` is accepted only for a server on this Mac (`localhost`, `127.0.0.1`, `::1`) with path-style addressing, because with the bucket in the host name the request would no longer go to that address; any other endpoint must use https. The rule is checked on the address each request is sent to |
| Region | the region the bucket lives in; `us-east-1` for servers that ignore it |
| Bucket | the bucket name: letters, numbers, dots, hyphens and underscores, so it cannot change where a request goes |
| Access key ID, Secret access key | a key that may read, write, list and delete in the bucket |
| Path-style | on: the bucket is in the path (`endpoint/bucket/key`); off: in the host (`bucket.endpoint/key`) |
| Folder inside the bucket | optional; the store's root is this folder |

Enter `https://s3.eu-west-1.amazonaws.com` as the endpoint and `my-bucket` as the
bucket, not `https://my-bucket.s3.eu-west-1.amazonaws.com` as the endpoint.
With either addressing style, Test connection and Connect point out a repeated
bucket name and show the endpoint to use, without sending requests. This check
does not change the address of an already connected store. If a listing still
fails with `NoSuchKey`, check the endpoint, bucket name and Path-style setting.

Test connection checks `store.json` when the key may read it, then writes,
reads back, lists and deletes one `connection-test-…` object inside the part of
the store the connection is for: `library/` for the shared library, `inbox/` for
the away route. It lists that part by its own prefix (`library/` or `inbox/`) and
stops when the probe object appears. That is why a team member's key, which
reaches `library/` only, passes. The probe object is deleted whether or not the test succeeds; if it
cannot be, the result says so and names the object. This is the only thing this
version sends to a store.

## Tests

`npm test` runs the Signature Version 4 vectors (AWS's published test suite and
the examples from the Amazon S3 documentation) and one contract suite, which
every backend must pass, against a real S3-compatible server. The test script starts
that server (`rclone serve s3`, pinned version and checksum, downloaded once
into `~/.cache/meeting-scribe-test`) as your user on a loopback port; it needs no
administrator rights. Set `MS_RCLONE` to use an rclone binary you already have.

## Several captures of one meeting

When two people record one meeting, or one person records on a Mac and a
phone, each capture stays its own recording and its own library folder. Every
Mac decides for itself, from the library text it already has, which captures
are one meeting. There is no server and no job, so every Mac applies the same
rules and reaches the same answer. Nothing is written to the library for this.

1. **Calendar event.** A capture that began in a calendar event carries the key
   `cal:` plus the SHA-256 of the event's iCal UID (EventKit's
   `calendarItemExternalIdentifier`, trimmed and lower-cased) and the
   occurrence's start in UTC, so each occurrence of a recurring event is its
   own meeting. Only the hash is stored and published. Without an event the key
   is `cap:<captureId>`. Captures with one key are one meeting, shown as one
   row with a capture count. Meeting Scribe reads events through macOS
   Calendar only, so a Google calendar counts once it is added under System
   Settings, Internet Accounts.
2. **Shared speech.** Captures with different keys, from different Macs (or a
   Mac and its own phone), that overlap for five minutes or more are compared by
   text: the share of four-word phrases the sparser capture has in each
   five-minute window that the other capture has in the same window, after
   clock correction. The clock offset is the median time difference of phrases
   that occur once in each capture, and is kept with the link. A median of 30%
   or more links the captures; from 10% the list asks *Same meeting?*, and the
   answer is kept on this Mac only (`links.json` next to the mirrors).
3. **Primary capture.** One capture stands for the meeting: the one with a
   summary, then the most named speakers, then the longest, then the lowest
   writer id. Every Mac picks the same one; its Mac is the one to do any
   post-processing and writes the result under its own prefix.
4. **Names.** An unnamed speaker in one capture whose talk falls at least 70%
   inside another capture's recorder's turns (shifted by the clock offset) is
   offered that recorder's name, which the person can accept. Voiceprints are
   never read or sent. Captures that did not come from a person's own Mac,
   such as a phone's, offer no name.
5. **Merged transcript.** On the primary capture's Mac, when at least two
   captures from different writers are linked, the text of the linked captures
   is merged into `merged.json` beside the primary's own files, published under
   the primary's own writer prefix like the rest of its meeting folder. Only
   segments, speaker labels and each capture's recorder name are read; audio
   and voiceprints are not. Each other capture's clock is fitted onto the
   primary's by a line through the four-word phrases that occur once in each
   capture (median offset, pairs within 2 s, then refits inside 1 s and 0.6 s),
   and the offset and drift are kept in `merged.json`. A capture is left out
   when fewer than 20 phrases pair, the median distance of the phrases near the
   first guess from the fitted line is over 1 s, or its recorder is not named.
   Each capture gives only its own recorder's turns. The primary keeps its own
   recorder's turns and its other speakers' turns, except those of a speaker
   whose talk another recorder's turns cover by more than a fifth, and single
   turns they cover by more than half. `transcript.json` is not changed;
   the meeting page shows the merged transcript while the local transcript has
   not been edited since. The merge is made again when any linked capture changes.
