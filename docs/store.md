# Store layout, format 1

A **store** is a place outside the recordings folder where Meeting Scribe can
keep shared files. It is either a plain **folder** (for example inside a git
repository, a notes vault or a synced drive) or any **S3-compatible bucket**
(Amazon S3, Cloudflare R2, Backblaze B2, Garage, MinIO and the like). The same
layout is used on both.

You connect a store under Settings → Shared library. With no store connected,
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
          meta.json  transcript.md  transcript.json  speakers.json  summary.json  [audio.ogg]
      changes/<yyyy-mm-dd>/<utc-stamp>.<writer>.<captureId>.json
                                           {"op":"publish"|"retract","stem","writer","rev","at"}
      members/<writer>.json                {"id","name","appVersion","updatedAt"}; only that member writes it
```

- `<root>` is the folder you chose, or the optional folder inside the bucket.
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

Which of these objects exist depends on the features in use: this version
connects, tests and guards stores; the inbox and library objects are written by
the phone and sharing features that build on it.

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

## How the keys are kept

The access key ID and secret access key you type into the Connect a store form
are sent once to the app's main process and never come back to the window. They
are **not** in `settings.json`; that file holds only the store's name, endpoint,
region, bucket, folder, path-style switch and which store is the library and
which the away-route store.

The keys are kept in `store-keys/keys.json` in the app's data folder, a folder
only your macOS user can enter, and the file is rewritten as mode 0600 each time.
Each store has its own record in it, so saving, replacing or disconnecting one
store never changes another store's record. They are encrypted with Electron's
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

A store folder or a Keychain you never use is never touched: the file is only
read once a store is connected.

## Offline mode

With Offline mode on, every store call refuses before anything is sent: no
listing, no reads, no writes, and Test connection is unavailable. One guard in
the store registry enforces this for every store the app opens, and it reads the
setting on each call, so switching Offline mode on also stops stores opened
earlier.

## Key rules

Keys use `/` between segments and are the same on both backends:

- no empty, `.` or `..` segment, no leading or trailing `/`, no backslash or
  control character;
- at most 1024 bytes in UTF-8, and at most 200 bytes in each segment;
- `list(prefix)` matches a raw string prefix (`p/a` finds `p/a` and `p/ab`),
  returns keys in ascending byte order and follows every page.

A folder store never follows a symbolic link inside the folder: a key whose
path passes through one is refused, so nothing outside the folder you chose is
read or written. The folder you choose may itself be reached through a link.
The check is made on each file operation, not only once before it: a listing
checks every directory before reading it, files are opened without following a
final link and confirmed to be the file inside the folder, and a write checks
the directory before and after it creates its temporary file. Someone who can
swap folders for links on your disk at exactly the wrong moment is not
defended against; the store is meant for folders you own.

A folder store keeps each key as a file, so on a case-insensitive file system
(the macOS default) keys that differ only in case are the same file. Meeting
Scribe's own names are lower-case apart from the writer id, so this does not
arise in the layout above.

## Using a bucket

The S3 backend signs requests with AWS Signature Version 4, implemented in the
app (`src/main/store/sigv4.ts`), not with the AWS SDK: the SDK's default
checksums break several S3-compatible stores. It uses ListObjectsV2, GetObject,
HeadObject, PutObject and DeleteObject.

| Field | Meaning |
|---|---|
| Endpoint | `https://host[:port]` of the S3 API. Plain `http://` is accepted only for a server on this Mac (`localhost`, `127.0.0.1`, `::1`) with path-style addressing, because with the bucket in the host name the request would no longer go to that address; any other endpoint must use https. The rule is checked on the address each request is sent to |
| Region | the region the bucket lives in; `us-east-1` for servers that ignore it |
| Bucket | the bucket name: letters, numbers, dots, hyphens and underscores, so it cannot change where a request goes |
| Access key ID, Secret access key | a key that may read, write, list and delete in the bucket |
| Path-style | on: the bucket is in the path (`endpoint/bucket/key`); off: in the host (`bucket.endpoint/key`) |
| Folder inside the bucket | optional; the store's root is this folder |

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
the examples from the Amazon S3 documentation) and one contract suite against
the folder store and against a real S3-compatible server. The test script starts
that server (`rclone serve s3`, pinned version and checksum, downloaded once
into `~/.cache/meeting-scribe-test`) as your user on a loopback port; it needs no
administrator rights. Set `MS_RCLONE` to use an rclone binary you already have.
