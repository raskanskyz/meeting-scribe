# /// script
# requires-python = ">=3.10,<3.14"
# dependencies = [
#   "faster-whisper>=1.1.0",
#   "av<19",  # 19 dropped av.open(metadata_errors=), faster-whisper 1.2.1 still passes it
#   "huggingface_hub>=0.26",
#   "pyannote.audio>=4.0,<5",
#   "mlx-whisper",
# ]
# ///
"""Sidecar for Meeting Scribe. Speaks JSONL on stdout.

Commands:
  download   --repo <hf-repo> --dest <dir>
  transcribe --dir <recording-dir> --model-dir <dir> --language <code>
             [--diarize-cache <dir>] [--voiceprints <path>] [--match-threshold <0-1>]
             [--reuse-live]   take text live.py made during the call (mlx engine only)
  reidentify --dir <recording-dir> [--voiceprints <path>] [--match-threshold <0-1>]
             [--owner <name>]   re-name speakers from speakers.json; no audio
  normalize  --in <audio-file> --out <dir>/mic.webm
             outside audio -> the recording folder's Opus track; prints {type:"normalized"}
The transcribe and reidentify commands take [--room-mic] for audio the owner's Mac
did not capture: speech no voiceprint names gets a numbered speaker, never --owner.
"""
import argparse
import difflib
import hashlib
import json
import os
import re
import sys
import threading
from datetime import datetime
from pathlib import Path

# speaker embeddings only (voiceprints); diarization itself is Nemotron 3
EMBEDDING_MODEL = "pyannote/speaker-diarization-community-1"
MATCH_THRESHOLD = 0.55
# a voice that is not on the invite needs at least this much: a walk-in can be named,
# while a merely similar voice stays numbered
GUEST_THRESHOLD = 0.70
# a cluster with less than this much speech (and under 8% of the busiest
# speaker) is treated as an over-segmentation fragment, not a real attendee
FRAGMENT_SEC = 15.0
# ...but only folded into a neighbour it actually resembles, so a genuinely
# brief distinct speaker (low similarity to everyone) is kept
FOLD_COSINE = 0.30

# Whisper hallucination gates (the openai-whisper defaults). A segment is kept
# only when it doesn't look like silence decoded into filler ("Thank you.") or
# a repetition loop ("situation situation ..." compresses extremely well).
NO_SPEECH_MAX = 0.6
LOGPROB_MIN = -1.0
COMPRESSION_MAX = 2.4

_emit_lock = threading.Lock()


def seg_ok(seg) -> bool:
    """Quality gate for one raw whisper segment dict."""
    if seg.get("no_speech_prob", 0.0) > NO_SPEECH_MAX and seg.get("avg_logprob", 0.0) < LOGPROB_MIN:
        return False
    if seg.get("compression_ratio", 0.0) > COMPRESSION_MAX:
        return False
    return True


def collapse_runs(text: str, max_run: int = 2) -> str:
    """Cap immediate word repetitions that survive the compression gate."""
    out = []
    for w in text.split():
        if len(out) >= max_run and all(x.casefold() == w.casefold() for x in out[-max_run:]):
            continue
        out.append(w)
    return " ".join(out)


def emit(**kw):
    line = json.dumps(kw, ensure_ascii=False) + "\n"
    with _emit_lock:
        sys.stdout.write(line)
        sys.stdout.flush()


def cmd_normalize(src: str, dest: str):
    """Write `dest` (a WebM holding one Opus track) from any audio PyAV decodes.

    Ogg or WebM Opus is remuxed packet by packet with no re-encoding, so a phone's
    file costs no quality and no time. Anything else is decoded and encoded to
    Opus mono at 32 kbps - no ffmpeg binary, PyAV carries libopus. The file is
    written under a temporary name and renamed, so a crash never leaves a
    half-written mic.webm that open_tracks would treat as a recording.

    A file cut off mid-way (a phone killed while recording) keeps everything
    before the cut: both paths stop at the first read error instead of failing."""
    import av

    out_path = Path(dest)
    part = out_path.with_name(out_path.name + ".part")
    try:
        inp = av.open(src)
    except Exception as e:
        raise ValueError(f"not an audio file Meeting Scribe can read ({type(e).__name__})") from e
    try:
        if not inp.streams.audio:
            raise ValueError("the file has no audio track")
        ist = inp.streams.audio[0]
        opus = ist.codec_context.name == "opus"
        container = set(inp.format.name.split(","))
        remux = opus and bool(container & {"ogg", "webm", "matroska"})
        out = av.open(str(part), "w", format="webm")
        try:
            seconds = _remux_opus(inp, ist, out) if remux else _encode_opus(inp, ist, out)
        finally:
            out.close()
    finally:
        inp.close()
    if seconds <= 0:
        part.unlink(missing_ok=True)
        raise ValueError("the file holds no audio that could be read")
    os.replace(part, out_path)
    emit(type="normalized", durationSec=round(seconds, 3), remuxed=remux)


def _remux_opus(inp, ist, out) -> float:
    import av

    ost = out.add_stream_from_template(ist)
    end = 0.0
    try:
        for pkt in inp.demux(ist):
            if pkt.dts is None:  # the demuxer's flush packet
                continue
            pkt.stream = ost
            out.mux(pkt)
            if pkt.duration is not None and pkt.pts is not None:
                end = max(end, float((pkt.pts + pkt.duration) * pkt.time_base))
    except av.error.FFmpegError as e:
        emit(type="log", message=f"normalize: input ends early ({type(e).__name__}); kept what was read")
    return end


def _encode_opus(inp, ist, out) -> float:
    import av

    rate = 48000
    ost = out.add_stream("libopus", rate=rate, layout="mono")
    ost.bit_rate = 32000
    resampler = av.AudioResampler(format="s16", layout="mono", rate=rate)
    samples = 0
    try:
        for frame in inp.decode(ist):
            for r in resampler.resample(frame):
                samples += r.samples
                out.mux(ost.encode(r))
    except av.error.FFmpegError as e:
        emit(type="log", message=f"normalize: input ends early ({type(e).__name__}); kept what was read")
    for r in resampler.resample(None):
        samples += r.samples
        out.mux(ost.encode(r))
    out.mux(ost.encode(None))
    return samples / rate


def cmd_download(repo: str, dest: str):
    from huggingface_hub import HfApi, hf_hub_download

    api = HfApi()
    info = api.model_info(repo, files_metadata=True)
    files = [(s.rfilename, s.size or 0) for s in info.siblings]
    total = sum(size for _, size in files) or 1
    done = 0
    emit(type="progress", pct=0)
    for name, size in files:
        hf_hub_download(repo_id=repo, filename=name, local_dir=dest)
        done += size
        emit(type="progress", pct=round(100 * done / total, 1))
    emit(type="progress", pct=100)


def fmt_ts(sec: float) -> str:
    s = int(sec)
    return f"{s // 3600:02d}:{s % 3600 // 60:02d}:{s % 60:02d}"


def fmt_date(iso: str):
    """YYYY-MM-DD HH:MM local time, matching fmtDate in src/main/transcript.ts"""
    try:
        d = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return d.astimezone().strftime("%Y-%m-%d %H:%M")


def transcript_md(meta: dict, fallback_title: str, segs: list) -> str:
    """Same format as buildTranscriptMd in src/main/transcript.ts (no summary).
    The app rewrites transcript.md after renames and polish, so the two must match."""
    speakers = list(dict.fromkeys(seg["speaker"] for seg in segs))
    single = len(speakers) <= 1
    lines = [f"# {meta.get('title') or fallback_title or 'Meeting'}", ""]
    date = fmt_date(meta["createdAt"]) if meta.get("createdAt") else None
    if date:
        lines.append(f"- **Date:** {date}")
    if (meta.get("durationSec") or 0) > 0:
        lines.append(f"- **Duration:** {fmt_ts(meta['durationSec'])}")
    if speakers:
        lines.append(f"- **Speakers:** {', '.join(speakers)}")
    if meta.get("invitees"):
        lines.append(f"- **Invited:** {', '.join(meta['invitees'])}")
    lines += [
        "",
        "_Speaker labels are automatic and may be wrong. Timestamps are from the start of the recording._",
        "",
        "## Transcript",
        "",
    ]
    turns = []  # consecutive segments from one speaker merge into one turn
    for seg in segs:
        text = seg["text"].strip()
        if not text:
            continue
        if turns and turns[-1]["speaker"] == seg["speaker"]:
            turns[-1]["text"] += " " + text
        else:
            turns.append({"speaker": seg["speaker"], "start": seg["start"], "text": text})
    for t in turns:
        who = "" if single else f"**{t['speaker']}** "
        lines += [f"{who}[{fmt_ts(t['start'])}] {t['text']}", ""]
    out = re.sub(r"\n{3,}", "\n\n", "\n".join(lines))
    return out.rstrip() + "\n"


def transcribe_track(model, path: Path, language: str, track: str):
    segments, info = model.transcribe(
        str(path),
        language=None if language == "auto" else language,
        vad_filter=True,
        beam_size=1,
    )
    out = []
    duration = info.duration or 1
    for seg in segments:
        text = seg.text.strip()
        if text:
            out.append({"start": seg.start, "end": seg.end, "text": text})
        emit(type="progress", track=track, pct=round(min(100, 100 * seg.end / duration), 1))
    emit(type="progress", track=track, pct=100)
    return out


def _norm(text: str) -> str:
    return " ".join("".join(c.lower() for c in text if c.isalnum() or c.isspace()).split())


def _words(text: str) -> list:
    return _norm(text).split()


def _bleed_coverage(mic_words, window_words, min_run=2):
    """How much of a mic segment is echoed by the meeting audio.

    Returns (coverage 0..1, matching blocks). Runs shorter than `min_run` words
    are ignored, so incidental single-word hits ("the", "it") can't accumulate
    into a false positive.
    """
    sm = difflib.SequenceMatcher(None, mic_words, window_words, autojunk=False)
    blocks = [b for b in sm.get_matching_blocks() if b.size >= min_run]
    return sum(b.size for b in blocks) / max(len(mic_words), 1), blocks


# the whole mic segment is the meeting audio coming back
BLEED_DROP = 0.85
# partly echo - worth salvaging what the user actually said
BLEED_STRIP = 0.5
# a salvaged remainder shorter than this is fragments, not speech
BLEED_MIN_KEEP_WORDS = 4


def drop_bleed(me_segs, them_segs):
    """Remove speaker bleed from the mic track.

    Without headphones the meeting audio re-enters the microphone, so the mic
    transcript repeats what the other side said and the user gets credited with
    their words. The system track is a clean digital copy, so mic text echoing
    it at the same timestamps is bleed.

    Compared against the *concatenated* overlapping meeting text rather than
    each segment in turn: the tracks are segmented independently, so one ~10s
    mic segment routinely spans several shorter meeting segments and no single
    pairwise comparison scores high enough to catch it.

    A segment that is entirely echo is dropped; one that mixes real speech with
    echo keeps only the non-echoed words, so talking over the meeting doesn't
    cost the user their own sentence.
    """
    kept = []
    for m in me_segs:
        window = " ".join(
            t["text"]
            for t in them_segs
            if m["start"] < t["end"] + 2 and m["end"] > t["start"] - 2
        )
        if not window:
            kept.append(m)
            continue

        mic_words = _words(m["text"])
        coverage, blocks = _bleed_coverage(mic_words, _words(window))
        if coverage >= BLEED_DROP:
            continue
        if coverage < BLEED_STRIP:
            kept.append(m)
            continue

        echoed = set()
        for b in blocks:
            echoed.update(range(b.a, b.a + b.size))
        residue = [w for i, w in enumerate(mic_words) if i not in echoed]
        if len(residue) >= BLEED_MIN_KEEP_WORDS:
            kept.append({**m, "text": " ".join(residue)})
    return kept


def ready_marker(cache_dir: str) -> Path:
    return Path(cache_dir) / ".ready"


# fraction of 100 ms frames above -45 dBFS for a track to count as carrying
# meeting audio. The loopback tap reads post-volume system output, so with
# nothing playing it yields either digital silence or a low noise floor
# (~-56 dBFS, measured 0.06-0.18% active); real meeting audio measures 6% and
# up, so this threshold sits an order of magnitude clear of both.
SPEECH_ACTIVE_MIN = 0.015
SPEECH_FRAME = 1600  # 100 ms at 16 kHz
SPEECH_GATE = 10 ** (-45 / 20)

_speech_seen = {}


def carries_speech(path) -> bool:
    """Does this track hold speech-level audio, not just a noise floor?

    Whisper emitting segments is not proof: a noise floor decodes into a
    handful of phantom segments - enough to pass a truthiness test, not enough
    to diarize - so the check measures the audio itself. Result is cached
    because the answer is needed both before and during finalize.
    """
    key = str(path)
    if key in _speech_seen:
        return _speech_seen[key]

    import numpy as np
    from faster_whisper.audio import decode_audio

    try:
        wav = decode_audio(key, sampling_rate=16000)
        usable = len(wav) // SPEECH_FRAME * SPEECH_FRAME
        if usable:
            frames = wav[:usable].reshape(-1, SPEECH_FRAME)
            rms = np.sqrt((frames**2).mean(axis=1))
            active = float((rms > SPEECH_GATE).mean())
        else:
            active = 0.0
        _speech_seen[key] = active >= SPEECH_ACTIVE_MIN
        emit(type="log", message=f"{Path(key).stem}: {active * 100:.2f}% speech-active")
    except Exception as e:
        # unmeasurable audio won't diarize either, so prefer the other track
        emit(type="log", message=f"speech check failed for {Path(key).name}: {type(e).__name__}")
        _speech_seen[key] = False
    return _speech_seen[key]


def diar_track_for(tracks, by_track=None) -> str:
    """Which track to diarize: the meeting track when it carries the meeting.

    Everyone coming through the mic (an in-room meeting) or a tap that recorded
    silence both leave the system track without meeting audio, and the mic -
    which heard every voice in the room - is what needs diarizing. Choosing the
    system track there collapses the whole conversation into one speaker.
    """
    if "system" not in tracks:
        return "mic"
    if "mic" not in tracks:
        return "system"
    if by_track is not None and not by_track.get("system"):
        return "mic"
    return "system" if carries_speech(tracks["system"][0]) else "mic"


def diarize_file(path: Path, cache_dir: str, on_pct=None):
    """Who-spoke-when on one audio file. Returns (turns, labels, embeddings).

    Turns come from Nemotron 3 Diarization (the diarize-sidecar, CoreML).
    Per-speaker embeddings come from community-1's embedding model, the one
    every enrolled voiceprint was made with, so matching stays comparable."""
    import shutil
    import subprocess
    import tempfile
    import wave

    import numpy as np
    import torch
    from faster_whisper.audio import decode_audio
    from pyannote.audio import Pipeline

    sidecar = os.environ.get("DIARIZE_SIDECAR") or "diarize-sidecar"
    if not shutil.which(sidecar):
        raise RuntimeError("diarization helper not built - run `npm run build:diarize`")
    wav = decode_audio(str(path), sampling_rate=16000)
    with tempfile.TemporaryDirectory() as tmp:
        wav_path = Path(tmp) / "audio.wav"
        with wave.open(str(wav_path), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(16000)
            w.writeframes((np.clip(wav, -1, 1) * 32767).astype("<i2").tobytes())
        proc = subprocess.run(
            [sidecar, str(wav_path), "--cache", cache_dir],
            capture_output=True, text=True,
        )
    out = json.loads(proc.stdout or "{}")
    if "turns" not in out:
        raise RuntimeError(out.get("error") or proc.stderr.strip()[-300:] or f"exit {proc.returncode}")
    turns = sorted((float(ts), float(te), lbl) for ts, te, lbl in out["turns"])
    if on_pct:
        on_pct(50)

    pipeline = Pipeline.from_pretrained(
        EMBEDDING_MODEL,
        token=os.environ.get("HF_TOKEN") or None,
        cache_dir=cache_dir,
    )
    ready_marker(cache_dir).touch()
    embed = pipeline._embedding

    # centroid per speaker: embed its longest turns, clipped to 10 s windows
    labels = sorted({t[2] for t in turns})
    centroids = []
    for lbl in labels:
        mine = sorted((t for t in turns if t[2] == lbl), key=lambda t: t[0] - t[1])[:30]
        vecs = []
        for ts, te, _ in mine:
            a, b = int(ts * 16000), int(min(te, ts + 10) * 16000)
            if b - a < 16000 and vecs:
                continue
            chunk = torch.from_numpy(wav[a:b].copy()).reshape(1, 1, -1)
            v = np.asarray(embed(chunk))[0]
            if np.isfinite(v).all():
                vecs.append(v / (np.linalg.norm(v) or 1.0))
        centroids.append(np.mean(vecs, axis=0) if vecs else np.full(embed.dimension, np.nan))
    if on_pct:
        on_pct(100)
    return turns, labels, np.stack(centroids) if centroids else np.zeros((0, embed.dimension))


class DiarizeJob:
    """Diarization in a background thread, overlapping CPU-bound whisper.

    Progress is buffered until begin_reporting() so the UI's single progress
    bar isn't fed two phases at once.
    """

    def __init__(self, path: Path, cache_dir: str, track: str):
        self.track = track
        self._pct = 0.0
        self._show = False
        self._lock = threading.Lock()
        self._result = None
        self._error = None
        self._thread = threading.Thread(target=self._run, args=(path, cache_dir), daemon=True)
        self._thread.start()

    def _on_pct(self, pct):
        with self._lock:
            self._pct = pct
            if not self._show:
                return
        emit(type="progress", track="diarize", pct=pct)

    def _run(self, path: Path, cache_dir: str):
        try:
            self._result = diarize_file(path, cache_dir, self._on_pct)
        except BaseException as e:
            self._error = e

    def begin_reporting(self):
        with self._lock:
            self._show = True
            pct = self._pct
        emit(type="progress", track="diarize", pct=pct)

    def result(self):
        self._thread.join()
        if self._error:
            raise self._error
        return self._result


def roster_allowed(invitees, voiceprints, owner=None):
    """Voiceprint names linked to the calendar roster, or None when a group is
    invited and the roster therefore cannot say who attends.

    Invitees are full names or emails ("Alice Smith", "alice@example.com",
    "mailto:bob@example.com"); voiceprints are enrolled under short transcript-style
    labels ("Alice", "Bob", "Carol"). Bridge on case-folded tokens, allowing a
    prefix match in either direction: work emails are often <first><lastinitial>
    ("alices", "carolj"), so the enrolled first name is a prefix of the email token;
    conversely a short handle ("dan") is a prefix of the label ("Daniel").
    The 3-char floor keeps initials/noise from linking. A voiceprint that links
    to nobody on the roster is a guest (see name_clusters). An entry with no
    address that links to no voiceprint is taken for a group: the calendar gives
    a group's name, not its members. Bias is deliberately
    toward inclusion - the acoustic threshold still decides the actual name, so
    a slightly permissive roster only widens candidates, never mislabels.
    The owner (whose machine recorded this) is always allowed: invitee lists
    built from calendar links can leave the organiser's own entry out."""
    def links(name, entry):
        local = entry.casefold().split("@", 1)[0]
        for sep in "._-:+":
            local = local.replace(sep, " ")
        v = name.casefold().strip()
        return any(
            v == t or (min(len(v), len(t)) >= 3 and (t.startswith(v) or v.startswith(t)))
            for t in local.split()
        )

    allowed = set()
    for inv in map(str, invitees):
        linked = {n for n in voiceprints if links(n, inv)}
        if not linked and "@" not in inv:
            return None
        allowed |= linked
    if owner:
        allowed |= {n for n in voiceprints if n.casefold() == owner.casefold()}
    return allowed


def name_clusters(ordered, emb_by_label, voiceprints, threshold=MATCH_THRESHOLD, allowed=None,
                  typed=None):
    """Match cluster centroids against enrolled voiceprints; unknowns get Speaker N.

    Pairs are claimed best-similarity-first (one cluster per name), so an
    over-segmentation fragment can't steal a name from the speaker's main
    cluster just by appearing earlier. A leftover cluster may then reuse an
    already-claimed name when it matches that voiceprint AND resembles the
    claiming cluster - the diarizer split one person, and the same-name merge
    in finalize folds the pieces back together. With `allowed` (the calendar
    roster) any other voiceprint is a candidate only from GUEST_THRESHOLD, or
    from `threshold` when that is stricter. `typed` (cluster -> name) holds the
    names the user typed: no match replaces them, and each claims its
    voiceprint first."""
    import numpy as np

    sims = []
    for lbl in ordered:
        emb = np.asarray(emb_by_label[lbl], dtype=float)
        if not np.isfinite(emb).all():
            continue
        for name, entry in voiceprints.items():
            ref = np.asarray(entry.get("embedding", []), dtype=float)
            if ref.shape != emb.shape:
                continue
            denom = float(np.linalg.norm(emb) * np.linalg.norm(ref)) or 1.0
            sim = float(np.dot(emb, ref) / denom)
            invited = allowed is None or name in allowed
            if sim >= (threshold if invited else max(threshold, GUEST_THRESHOLD)):
                sims.append((sim, lbl, name))
    sims.sort(key=lambda s: -s[0])

    names, claimed = {}, {}
    for lbl, own in (typed or {}).items():
        names[lbl] = (own, True)
        claimed.update({name: lbl for name in voiceprints if name.casefold() == own.casefold()})
    for _sim, lbl, name in sims:
        if lbl in names or name in claimed:
            continue
        names[lbl] = (name, True)
        claimed[name] = lbl
    for _sim, lbl, name in sims:
        if lbl not in names and cosine(emb_by_label[lbl], emb_by_label[claimed[name]]) >= FOLD_COSINE:
            names[lbl] = (name, True)

    n = 0
    for lbl in ordered:
        if lbl not in names:
            n += 1
            names[lbl] = (f"Speaker {n}", False)
    return names


PLACEHOLDER = re.compile(r"^Speaker \d+$")
# a mic voice this close to a simultaneously-talking system voice is that same
# person echoing in (measured 0.89-0.98 for echo, <0.3 for a voice not on the call)
ECHO_COSINE = 0.8
# a mic voice with at least this share of its speech echoing is the call itself
ECHO_SHARE = 0.5


def owner_fallback(unnamed, emb_of, talk_of, voiceprints, owner):
    """Which unnamed mic voice takes the owner's name when none matched it."""
    refs = [entry["embedding"] for name, entry in voiceprints.items()
            if name.casefold() == owner.casefold() and entry.get("embedding")]
    if not refs:
        # nothing to compare with: the owner sits closest to their own mic
        return max(unnamed, key=talk_of), "most speech"
    return max(unnamed, key=lambda c: max(cosine(emb_of(c), r) for r in refs)), "closest voice"


def identify_speakers(turns, labels, embeddings, voiceprints, threshold, allowed,
                      n0=0, prefix=""):
    """Name one track's diarized clusters and merge the ones that are one person.

    Returns (label -> name, speaker chips). Placeholders are numbered from n0+1;
    finalize renumbers the ones that surface. `prefix` namespaces cluster ids so
    two diarized tracks' labels (both start at SPEAKER_00) can't collide."""
    first = {}
    for ts, _te, lbl in turns:
        first.setdefault(lbl, ts)
    ordered = sorted(labels, key=lambda l: first.get(l, float("inf")))
    emb_by_label = {lbl: embeddings[labels.index(lbl)] for lbl in labels}
    named = name_clusters(ordered, emb_by_label, voiceprints, threshold, allowed)

    # Collapse clusters that are really one person: duplicate voiceprints
    # (e.g. "Lior" and "LIOR") would otherwise name two clusters as two
    # attendees. Clusters merge only on the same enrolled name
    # (case-insensitive); a voice-similarity merge fused distinct
    # attendees, since Nemotron's centroids put different people at 0.5+.
    parent = {lbl: lbl for lbl in ordered}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    # fold tiny fragment clusters (diarizer over-splits, and the scraps
    # then false-match a random voiceprint) into the acoustically nearest
    # substantial cluster - but only when they clearly resemble it, so a
    # genuinely brief speaker isn't swallowed. One that sounds more like the
    # voiceprint it matched than like that cluster is someone else: folding it
    # would also hand its name to a larger voice no voiceprint matched
    dur = {lbl: 0.0 for lbl in ordered}
    for ts, te, lbl in turns:
        if lbl in dur:
            dur[lbl] += te - ts
    maxd = max(dur.values(), default=0.0)
    big = [lbl for lbl in ordered if dur[lbl] >= max(FRAGMENT_SEC, 0.08 * maxd)]
    into = {}  # short voice -> the cluster it resembles enough to fold into
    keeps = set()  # short voices closer to their own voiceprint
    for lbl in ordered:
        if lbl not in big and big:
            nearest = max(big, key=lambda b: cosine(emb_by_label[lbl], emb_by_label[b]))
            likeness = cosine(emb_by_label[lbl], emb_by_label[nearest])
            if likeness >= FOLD_COSINE:
                into[lbl] = nearest
                name, matched = named[lbl]
                if matched and cosine(emb_by_label[lbl], voiceprints[name]["embedding"]) > likeness:
                    keeps.add(lbl)
    own_voice = {named[lbl][0].lower() for lbl in keeps}
    # another short voice of such a name must not lead the same-name merge to a
    # larger voice. It still folds into one that matched a different name, and
    # then leaves its own name out of that merge; otherwise it stays out, since
    # folding would hand the name over
    unfolded, renamed = set(), set()
    for lbl, nearest in into.items():
        name, matched = named[lbl]
        if matched and name.lower() in own_voice:
            other, known = named[nearest]
            if lbl in keeps or not known or other.lower() == name.lower():
                unfolded.add(lbl)
                continue
            renamed.add(lbl)
        parent[find(lbl)] = find(nearest)

    for i, a in enumerate(ordered):
        for b in ordered[i + 1:]:
            na = named[a][0] if named[a][1] else None
            nb = named[b][0] if named[b][1] else None
            same_name = na and nb and na.strip().lower() == nb.strip().lower() \
                and not renamed & {a, b}
            if same_name:
                # the chip takes the representative's embedding, which renaming
                # enrolls: a scrap of speech must not stand for the speaker
                x, y = find(a), find(b)
                if y in unfolded and x in big:
                    x, y = y, x
                parent[x] = y

    # one representative per identity; prefer a voiceprint name over a
    # "Speaker N" placeholder
    rep_name, chips, n = {}, [], n0
    for r in dict.fromkeys(find(lbl) for lbl in ordered):
        name, matched = named[r]
        for lbl in ordered:
            if find(lbl) == r and named[lbl][1] and not matched:
                name, matched = named[lbl]
        if not matched:
            n += 1
            name = f"Speaker {n}"
        rep_name[r] = name
        chips.append({
            "cluster": prefix + r,
            "name": name,
            "matched": matched,
            "embedding": [float(x) for x in emb_by_label[r]],
        })
    merged = len(ordered) - len(rep_name)
    if merged:
        emit(type="log", message=f"merged {merged} duplicate speaker cluster(s)")
    return {prefix + lbl: rep_name[find(lbl)] for lbl in ordered}, chips


def mic_speakers(path, segs, sys_segs, sys_emb, cache_dir, voiceprints, threshold,
                 allowed, n0, owner=None):
    """Diarize the mic track: drop the call echoing into it, split who's left.

    Text-based bleed suppression misses echo the mic transcribed differently
    (another language, a garbled phrase), and in a room whose conferencing
    system is on the call every in-room voice reaches the system track too. A
    mic segment is echo when a system segment overlaps it in time AND that
    system speaker's voice matches the mic segment's voice - the pairing, not
    either signal alone, since distinct people's centroids can sit at 0.85+.

    Every surviving voice is named by voiceprint like any other speaker. The
    owner's own voice takes the owner's name by match; when no mic voice
    matches the owner, the unnamed voice closest to the owner's voiceprint
    takes it, or with no such voiceprint the one with the most speech. A voice
    that matches someone else's voiceprint keeps that name.
    Returns (kept segs, cluster -> name, chips); tags kept segs' "cluster"."""
    turns, labels, embeddings = diarize_file(path, cache_dir)
    assign_clusters(segs, turns)
    mic_emb = dict(zip(labels, embeddings))

    def echo(seg):
        return seg["cluster"] is not None and any(
            s["start"] < seg["end"] + 1 and s["end"] > seg["start"] - 1
            and cosine(mic_emb[seg["cluster"]], sys_emb[s["cluster"]]) >= ECHO_COSINE
            for s in sys_segs if s.get("cluster") in sys_emb
        )

    # judged per voice: a voice that is mostly echo is the call, so its
    # stragglers (echo the system transcript has no segment for) go too
    total, echoed, is_echo = {}, {}, {id(seg): echo(seg) for seg in segs}
    for seg in segs:
        d = seg["end"] - seg["start"]
        total[seg["cluster"]] = total.get(seg["cluster"], 0.0) + d
        if is_echo[id(seg)]:
            echoed[seg["cluster"]] = echoed.get(seg["cluster"], 0.0) + d
    call = {c for c in echoed if c is not None and echoed[c] >= ECHO_SHARE * total[c]}
    kept = [seg for seg in segs if not is_echo[id(seg)] and seg["cluster"] not in call]
    if len(kept) < len(segs):
        emit(type="log", message=f"mic: dropped {len(segs) - len(kept)} segment(s) echoing the call")
    for seg in kept:
        if seg["cluster"] is not None:
            seg["cluster"] = "mic:" + seg["cluster"]
    names, chips = identify_speakers(turns, labels, embeddings, voiceprints, threshold,
                                     allowed, n0, prefix="mic:")

    talk = {}
    for seg in kept:
        if seg["cluster"] in names:
            talk[seg["cluster"]] = talk.get(seg["cluster"], 0.0) + seg["end"] - seg["start"]
    if owner and talk and not any(names[c].casefold() == owner.casefold() for c in talk):
        unnamed = [c for c in talk if PLACEHOLDER.match(names[c])]
        if unnamed:
            # a folded fragment shares its speaker's placeholder, and the chip
            # holds that speaker's embedding: rank and rename the whole speaker
            voice = {chip["name"]: chip["embedding"] for chip in chips}
            top, why = owner_fallback(unnamed, lambda c: voice[names[c]], talk.get,
                                      voiceprints, owner)
            emit(type="log", message=f"mic: no voice matched {owner!r}; {top} ({why}) takes the name")
            old = names[top]
            names.update({c: owner for c, name in names.items() if name == old})
            for chip in chips:
                if chip["name"] == old:
                    chip["name"], chip["matched"] = owner, True
    chips = [c for c in chips if c["name"] in {names[k] for k in talk}]
    return kept, names, chips


def assign_clusters(segs, turns):
    for seg in segs:
        best, best_ov = None, 0.0
        for ts, te, lbl in turns:
            ov = min(seg["end"], te) - max(seg["start"], ts)
            if ov > best_ov:
                best_ov, best = ov, lbl
        if best is None and turns:
            mid = (seg["start"] + seg["end"]) / 2
            best = min(turns, key=lambda t: abs((t[0] + t[1]) / 2 - mid))[2]
        seg["cluster"] = best


def cosine(a, b) -> float:
    import numpy as np

    a = np.asarray(a, dtype=float)
    b = np.asarray(b, dtype=float)
    if not (np.isfinite(a).all() and np.isfinite(b).all()):
        return 0.0
    na, nb = float(np.linalg.norm(a)), float(np.linalg.norm(b))
    return float(np.dot(a, b) / (na * nb)) if na and nb else 0.0


SAMPLE_RATE = 16000
LIVE_FILE = "live.jsonl"


def transcribe_span(samples, start: int, model_dir: str, language: str):
    """One VAD speech span -> kept segments on the track's timeline. `samples` is
    the span's own audio and `start` its first sample on the track. The one call
    both the batch step and the in-call sidecar make, so text made during the
    call is text the batch step would have made."""
    import mlx_whisper

    offset = start / SAMPLE_RATE
    result = mlx_whisper.transcribe(
        samples, path_or_hf_repo=model_dir,
        language=None if language == "auto" else language, fp16=True, verbose=False,
    )
    segs = []
    for s in result.get("segments", []):
        text = collapse_runs((s.get("text") or "").strip())
        if text and seg_ok(s):
            segs.append({"start": offset + s["start"], "end": offset + s["end"], "text": text})
    return segs


def span_sha(samples) -> str:
    """Identity of a span's samples: what lets text made during the call stand in
    for a transcribe call after Stop only when both heard the same samples."""
    import numpy as np

    return hashlib.sha256(np.ascontiguousarray(samples, dtype=np.float32).tobytes()).hexdigest()


def span_key(track: str, start: int, end: int, sha: str, model_dir: str, language: str):
    return (track, start, end, sha, Path(model_dir).name, language)


def read_live(rec_dir: str) -> dict:
    """Transcribed spans in live.jsonl, by span_key. A line cut off by a crash or
    a kill is skipped; whatever cannot be matched is simply transcribed again."""
    found = {}
    try:
        lines = (Path(rec_dir) / LIVE_FILE).read_text(encoding="utf-8").splitlines()
    except OSError:
        return found
    for line in lines:
        try:
            r = json.loads(line)
            found[(r["track"], r["start"], r["end"], r["sha"], r["model"], r["language"])] = r["segs"]
        except (ValueError, KeyError, TypeError):
            continue
    return found


def transcribe_tracks_mlx(model_dir: str, language: str, tracks, live=None):
    """Batch transcription on the Apple GPU (mlx-whisper).

    live: read_live() of the recording, passed only for the transcription that
    follows Stop. A span found there is not transcribed again."""
    from faster_whisper.audio import decode_audio
    from faster_whisper.vad import get_speech_timestamps

    by_track = {}
    reused = total = 0
    for track, (path, _) in tracks.items():
        audio = decode_audio(str(path), sampling_rate=SAMPLE_RATE)
        # Whisper decodes silence into filler ("Thank you." every 30s window),
        # and on large-v3-turbo no_speech_prob stays ~0 so seg_ok can't catch
        # it. Transcribe each VAD speech span on its own instead. Not stitched
        # like faster-whisper's vad_filter: whisper skips speech across the
        # seams and seam timestamps map back to the wrong span. Not mlx
        # clip_timestamps: 0.4.3 never seeks to a clip's start, so it still
        # decodes the gaps.
        segs = []
        for span in get_speech_timestamps(audio):
            total += 1
            samples = audio[span["start"]:span["end"]]
            found = None
            if live:
                found = live.get(span_key(
                    track, span["start"], span["end"], span_sha(samples), model_dir, language))
            if found is None:
                found = transcribe_span(samples, span["start"], model_dir, language)
            else:
                reused += 1
            segs.extend(dict(x) for x in found)
        by_track[track] = segs
        emit(type="progress", track=track, pct=100)
    if live:
        emit(type="log", message=f"reused {reused} of {total} speech stretches transcribed during the call")
    return by_track


# Fallback labels for segments no diarized cluster covers. Placeholder numbers
# outside the diarizer's 1..k range: finalize renumbers surfaced placeholders by
# appearance, so these can never merge with a real cluster's "Speaker N".
SYSTEM_FALLBACK = "Speaker 900"
MIC_FALLBACK = "Speaker 901"


def open_tracks(rec_dir: str, owner=None, room_mic=False):
    """room_mic: the mic audio is not the owner's own mic (a phone, a shared file),
    so speech no voiceprint names must not fall back to the owner's name."""
    tracks = {}
    mic_label = MIC_FALLBACK if room_mic else owner or MIC_FALLBACK
    for track, speaker in (("mic", mic_label), ("system", SYSTEM_FALLBACK)):
        p = Path(rec_dir) / f"{track}.webm"
        if p.exists() and p.stat().st_size > 0:
            tracks[track] = (p, speaker)
    return tracks


def finalize(rec_dir: str, by_track, tracks, diarize_cache, voiceprints_path,
             match_threshold, diar_job=None, asr=None, owner=None, room_mic=False):
    """Diarize, suppress bleed, name speakers and write the transcript files.

    asr: {"engine": ..., "model": ...} recorded in meta.json so a stored
    transcript says what produced it - engine and model both changed over the
    life of this app and transcripts are otherwise indistinguishable."""
    meta = {}
    meta_path = Path(rec_dir) / "meta.json"
    if meta_path.exists():
        meta = json.loads(meta_path.read_text())

    diar_track = diar_track_for(tracks, by_track)

    # A track that never carried speech-level audio can only have decoded its
    # noise floor into hallucinated filler ("Thank you." on loop). Left in,
    # those segments keep the track's fallback label - the diarizer never
    # sees them - and surface as a phantom attendee in the timeline. Dropped
    # before bleed suppression so hallucinated text can't eat real mic speech.
    for track in by_track:
        if track != diar_track and by_track[track] and not carries_speech(tracks[track][0]):
            emit(type="log", message=(
                f"dropped {len(by_track[track])} hallucinated segment(s): "
                f"{track} track has no speech-level audio"
            ))
            by_track[track] = []

    if "mic" in by_track and "system" in by_track:
        before = len(by_track["mic"])
        by_track["mic"] = drop_bleed(by_track["mic"], by_track["system"])
        dropped = before - len(by_track["mic"])
        if dropped:
            emit(type="log", message=f"bleed suppression: dropped {dropped} mic segment(s)")

    cluster_names, speakers_out, diar_error = {}, [], None
    if diarize_cache and by_track.get(diar_track):
        emit(type="phase", phase="diarizing")
        try:
            if diar_job and diar_job.track == diar_track:
                diar_job.begin_reporting()
                turns, labels, embeddings = diar_job.result()
            else:
                turns, labels, embeddings = diarize_file(
                    tracks[diar_track][0],
                    diarize_cache,
                    lambda pct: emit(type="progress", track="diarize", pct=pct),
                )
            voiceprints = {}
            if voiceprints_path:
                try:
                    voiceprints = json.loads(Path(voiceprints_path).read_text())
                except Exception:
                    pass
            allowed, invitees = None, meta.get("invitees") or []
            if invitees and voiceprints:
                allowed = roster_allowed(invitees, voiceprints, owner)
                limit = "a group is invited, so every saved voice may match" if allowed is None else (
                    f"{sorted(allowed) or 'nobody'} match at {match_threshold},"
                    f" others from {max(match_threshold, GUEST_THRESHOLD)}")
                emit(type="log", message=f"roster: {limit} ({len(invitees)} calendar invitees)")
            assign_clusters(by_track[diar_track], turns)
            cluster_names, speakers_out = identify_speakers(
                turns, labels, embeddings, voiceprints, match_threshold, allowed)

            # Hybrid meeting: the system track carried the remote side, but the
            # mic may have heard several people in the room. Diarize it too so
            # they aren't all credited to the user.
            if diar_track == "system" and by_track.get("mic"):
                try:
                    by_track["mic"], mic_names, mic_chips = mic_speakers(
                        tracks["mic"][0], by_track["mic"], by_track["system"],
                        dict(zip(labels, embeddings)), diarize_cache, voiceprints,
                        match_threshold, allowed, len(speakers_out),
                        None if room_mic else owner)
                    cluster_names.update(mic_names)
                    speakers_out += mic_chips
                except Exception as e:
                    emit(type="log", message=f"mic diarization skipped: {type(e).__name__}: {e}"[:300])
        except Exception as e:
            msg = str(e)
            if "gated" in msg.lower() or "401" in msg or "403" in msg:
                diar_error = "Hugging Face token missing or model terms not accepted (Settings → Speaker identification)"
            else:
                diar_error = f"{type(e).__name__}: {msg}"[:300]
            emit(type="log", message=f"diarization skipped: {diar_error}")

    emit(type="phase", phase="merging")
    labeled = []
    for track, segs in by_track.items():
        for seg in segs:
            if seg.get("cluster") in cluster_names:
                seg["speaker"] = cluster_names[seg["cluster"]]
            else:
                seg["speaker"] = tracks[track][1]
                seg["cluster"] = track
            labeled.append(seg)
    labeled.sort(key=lambda s: s["start"])

    # placeholders were numbered per diarized cluster, including clusters that
    # got no segments; renumber the ones that surfaced 1..k in order of
    # appearance so there are no gaps
    renum = {}
    for seg in labeled:
        if PLACEHOLDER.match(seg["speaker"]) and seg["speaker"] not in renum:
            renum[seg["speaker"]] = f"Speaker {len(renum) + 1}"
    for seg in labeled:
        seg["speaker"] = renum.get(seg["speaker"], seg["speaker"])
    speakers_out = [c for c in speakers_out
                    if not PLACEHOLDER.match(c["name"]) or c["name"] in renum]
    for chip in speakers_out:
        chip["name"] = renum.get(chip["name"], chip["name"])

    # roster = the distinct speakers who ACTUALLY appear in the transcript, in
    # order of first appearance. Counting from the transcript (not the raw
    # cluster list) drops phantom diarization clusters that got no segments -
    # those were inflating the attendee count by one or more.
    roster = []
    for seg in labeled:
        if seg["speaker"] not in roster:
            roster.append(seg["speaker"])

    speakers_path = Path(rec_dir) / "speakers.json"
    if speakers_out:
        # keep only chips for clusters that surfaced in the transcript
        present = [s for s in speakers_out if s["name"] in roster]
        speakers_path.write_text(json.dumps(present, ensure_ascii=False), encoding="utf-8")
    else:
        speakers_path.unlink(missing_ok=True)
    if roster:
        meta["attendees"] = len(roster)
        meta["speakers"] = roster
    else:
        meta.pop("attendees", None)
        meta.pop("speakers", None)
    if diarize_cache:
        meta["diarization"] = diar_error or "ok"
    else:
        meta.pop("diarization", None)
    if asr:
        meta["asr"] = asr
    # computed from transcript.md on every list; persisting it only leaves a
    # stale "false" behind for anything that reads meta.json directly
    meta.pop("hasTranscript", None)
    if meta:
        meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")

    (Path(rec_dir) / "transcript.md").write_text(
        transcript_md(meta, Path(rec_dir).name, labeled), encoding="utf-8"
    )
    (Path(rec_dir) / "transcript.json").write_text(
        json.dumps(labeled, ensure_ascii=False, indent=1), encoding="utf-8"
    )


def reidentify(rec_dir: str, voiceprints_path: str | None, threshold: float = MATCH_THRESHOLD,
               owner: str | None = None, room_mic: bool = False) -> dict:
    """Re-run speaker naming for a saved recording from the embeddings in speakers.json.

    Uses today's voiceprints and owner setting, and the meeting's invitees plus the
    owner as the roster, with the same limits as finalize. No audio is read:
    only the speaker fields of transcript.json, transcript.md and meta.json (plus
    speakers.json's chips) change, so polish edits to the text stay. Returns {"changed", "speakers"}."""
    rec = Path(rec_dir)
    segs = json.loads((rec / "transcript.json").read_text())
    chips_path, meta_path = rec / "speakers.json", rec / "meta.json"
    chips = json.loads(chips_path.read_text()) if chips_path.exists() else []
    meta = json.loads(meta_path.read_text()) if meta_path.exists() else {}
    voiceprints = {}
    if voiceprints_path and Path(voiceprints_path).exists():
        voiceprints = json.loads(Path(voiceprints_path).read_text())

    allowed, invitees = None, meta.get("invitees") or []
    if invitees and voiceprints:
        allowed = roster_allowed(invitees, voiceprints, owner)

    # Segments of a merged cluster carry a cluster id other than the chip's, so
    # they find their chip by current name, preferring the same track's chip.
    def chip_for(seg):
        same = [c for c in chips if c["name"] == seg["speaker"]]
        for c in same:
            if c["cluster"] == seg.get("cluster"):
                return c
        track = str(seg.get("cluster", "")).startswith("mic:")
        for c in same:
            if c["cluster"].startswith("mic:") == track:
                return c
        return same[0] if same else None

    keyed = [chip_for(seg) for seg in segs]
    talk = {}
    for seg, chip in zip(segs, keyed):
        if chip is not None:
            talk[chip["cluster"]] = talk.get(chip["cluster"], 0.0) + seg["end"] - seg["start"]

    new_name = {}  # chip cluster -> (name, matched)
    for want_mic in (False, True):
        group = [c for c in chips if c["cluster"] in talk
                 and c["cluster"].startswith("mic:") == want_mic and c.get("embedding")]
        named = name_clusters([c["cluster"] for c in group],
                              {c["cluster"]: c["embedding"] for c in group},
                              voiceprints, threshold, allowed,
                              {c["cluster"]: c["name"] for c in group if c.get("typed")})
        for c in group:
            name, matched = named[c["cluster"]]
            # a hand-typed name the voiceprints no longer reproduce stays
            if not matched and c["matched"] and not PLACEHOLDER.match(c["name"]) \
                    and c["name"] not in ("Me", "Them"):
                name, matched = c["name"], True
            new_name[c["cluster"]] = (name, matched)
        if want_mic and owner and not room_mic:
            names = {new_name[c["cluster"]][0].casefold() for c in group}
            unnamed = [c["cluster"] for c in group if not new_name[c["cluster"]][1]]
            if group and owner.casefold() not in names and unnamed:
                voice = {c["cluster"]: c["embedding"] for c in group}
                top, _ = owner_fallback(unnamed, voice.get, talk.get, voiceprints, owner)
                new_name[top] = (owner, True)

    # identities: one per chip, else one per leftover label (call-audio fallbacks)
    ident = []
    for seg, chip in zip(segs, keyed):
        if chip is not None and chip["cluster"] in new_name:
            ident.append(("chip", chip["cluster"]))
        elif owner and not room_mic and (seg.get("cluster") == "mic" or seg["speaker"] == "Me"):
            ident.append(("name", owner))
        else:
            ident.append(("raw", seg["speaker"]))
    label, placeholders = {}, 0
    for kind, key in ident:
        if (kind, key) in label:
            continue
        name, matched = new_name[key] if kind == "chip" else (key, not PLACEHOLDER.match(key))
        if not matched:
            placeholders += 1
            name = f"Speaker {placeholders}"
        label[(kind, key)] = name

    new_speakers = [label[i] for i in ident]
    changed = new_speakers != [seg["speaker"] for seg in segs]
    roster = list(dict.fromkeys(new_speakers))
    if changed:
        for seg, name in zip(segs, new_speakers):
            seg["speaker"] = name
        (rec / "transcript.json").write_text(
            json.dumps(segs, ensure_ascii=False, indent=1), encoding="utf-8")
        (rec / "transcript.md").write_text(
            transcript_md(meta, rec.name, segs), encoding="utf-8")
        meta["speakers"], meta["attendees"] = roster, len(roster)
        meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
        for c in chips:
            if ("chip", c["cluster"]) in label:
                c["name"] = label[("chip", c["cluster"])]
                c["matched"] = new_name[c["cluster"]][1]
        chips = [c for c in chips if c["name"] in roster]
        if chips:
            chips_path.write_text(json.dumps(chips, ensure_ascii=False), encoding="utf-8")
        else:
            chips_path.unlink(missing_ok=True)
    return {"changed": changed, "speakers": roster}


def cmd_transcribe(rec_dir: str, model_dir: str, language: str, engine: str = "faster-whisper",
                   diarize_cache: str | None = None, voiceprints_path: str | None = None,
                   match_threshold: float = MATCH_THRESHOLD, owner: str | None = None,
                   room_mic: bool = False, reuse_live: bool = False):
    marker = "weights.safetensors" if engine == "mlx" else "model.bin"
    if not (Path(model_dir) / marker).exists():
        emit(type="error", message=f"model not downloaded: {model_dir}")
        sys.exit(2)

    tracks = open_tracks(rec_dir, owner, room_mic)
    if not tracks:
        emit(type="error", message="no audio tracks found")
        sys.exit(2)

    # once the diarization models are cached, stay offline so pipeline loads
    # never stall on Hugging Face reachability
    if diarize_cache and ready_marker(diarize_cache).exists():
        os.environ.setdefault("HF_HUB_OFFLINE", "1")

    # diarization runs on the Neural Engine while whisper is busy, so kick it off
    # first and let the two overlap
    diar_job = None
    if diarize_cache:
        # same track finalize() will settle on, so the overlapped job isn't wasted
        pre_track = diar_track_for(tracks)
        diar_job = DiarizeJob(tracks[pre_track][0], diarize_cache, pre_track)

    emit(type="phase", phase="loading")
    if engine == "mlx":
        emit(type="phase", phase="transcribing")
        by_track = transcribe_tracks_mlx(
            model_dir, language, tracks, read_live(rec_dir) if reuse_live else None)
    else:
        from faster_whisper import WhisperModel

        model = WhisperModel(model_dir, device="cpu", compute_type="int8")
        emit(type="phase", phase="transcribing")
        by_track = {
            track: transcribe_track(model, path, language, track)
            for track, (path, _) in tracks.items()
        }

    finalize(rec_dir, by_track, tracks, diarize_cache, voiceprints_path, match_threshold,
             diar_job, asr=asr_info(engine, model_dir), owner=owner, room_mic=room_mic)
    # in-call text is consumed once; a later Re-transcribe starts from the audio
    (Path(rec_dir) / LIVE_FILE).unlink(missing_ok=True)


def asr_info(engine: str, model_dir: str) -> dict:
    """Provenance for meta.json: the engine plus the model repo id, recovered
    from the cache directory name ('org__repo' is how downloads are stored)."""
    return {"engine": engine, "model": Path(model_dir).name.replace("__", "/")}


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)

    d = sub.add_parser("download")
    d.add_argument("--repo", required=True)
    d.add_argument("--dest", required=True)

    t = sub.add_parser("transcribe")
    t.add_argument("--dir", required=True)
    t.add_argument("--model-dir", required=True)
    t.add_argument("--language", default="he")
    t.add_argument("--engine", default="faster-whisper", choices=["faster-whisper", "mlx"])
    t.add_argument("--diarize-cache", default=None)
    t.add_argument("--voiceprints", default=None)
    t.add_argument("--match-threshold", type=float, default=MATCH_THRESHOLD)
    t.add_argument("--owner", default=None)
    t.add_argument("--room-mic", action="store_true")
    t.add_argument("--reuse-live", action="store_true")

    n = sub.add_parser("normalize")
    n.add_argument("--in", dest="src", required=True)
    n.add_argument("--out", required=True)

    r = sub.add_parser("reidentify")
    r.add_argument("--dir", required=True)
    r.add_argument("--voiceprints", default=None)
    r.add_argument("--match-threshold", type=float, default=MATCH_THRESHOLD)
    r.add_argument("--owner", default=None)
    r.add_argument("--room-mic", action="store_true")

    args = ap.parse_args()
    try:
        if args.cmd == "reidentify":
            emit(type="reidentified", **reidentify(
                args.dir, args.voiceprints, args.match_threshold, args.owner,
                args.room_mic))
        elif args.cmd == "normalize":
            cmd_normalize(args.src, args.out)
        elif args.cmd == "download":
            cmd_download(args.repo, args.dest)
        else:
            cmd_transcribe(args.dir, args.model_dir, args.language, args.engine,
                           args.diarize_cache, args.voiceprints, args.match_threshold,
                           args.owner or None, args.room_mic, args.reuse_live)
    except Exception as e:  # surface any failure as a JSON event
        emit(type="error", message=f"{type(e).__name__}: {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()
