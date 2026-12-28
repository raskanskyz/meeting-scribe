# /// script
# requires-python = ">=3.10,<3.14"
# dependencies = [
#   "faster-whisper>=1.1.0",
#   "av<19",  # same pins as transcribe.py, so uv reuses its environment
#   "huggingface_hub>=0.26",
#   "pyannote.audio>=4.0,<5",
#   "mlx-whisper",
# ]
# ///
"""In-call sidecar for Meeting Scribe: transcribes a recording while it is written.

  live.py --dir <recording-dir> --model-dir <dir> --language <code>

It follows mic.webm and system.webm read-only while the recorder appends to them
(it never writes, locks or renames either file), cuts each track into the speech
stretches transcribe.py cuts after Stop, and appends one line per transcribed
stretch to <dir>/live.jsonl: track, first and last sample, a hash of the samples,
model, language and the kept segments. The transcribe step after Stop takes a
line's text only when all of those match what it cut itself.

stdin, one JSON per line: {"cmd":"pause"}, {"cmd":"resume"}, or
{"cmd":"snapshot", "id":<request id>}; closing stdin stops it.
stdout, JSON lines: ready, span, snapshot, error. It is killed at Stop: the stretch still
open then, and any one being transcribed, are left to the step after Stop.
"""
import argparse
import json
import os
import queue
import sys
import threading
import time
from pathlib import Path

import numpy as np

import transcribe as T

SR = T.SAMPLE_RATE
WIN = 512  # the Silero model's window; faster-whisper cuts on it too
CTX = 64   # samples of the previous window the model reads as context


class TailReader:
    """File object for PyAV over a file that is still growing. read() waits at
    the end for the writer instead of reporting end of file; the process ends
    when the app closes its stdin or sends SIGTERM, so there is no end here."""

    def __init__(self, path):
        self.path = path
        self.pos = 0
        self.f = None
        self.on_wait = None

    def read(self, n):
        while True:
            if self.f is None:
                if not os.path.exists(self.path):
                    time.sleep(0.25)
                    continue
                self.f = open(self.path, "rb")
            size = os.fstat(self.f.fileno()).st_size
            if self.pos < size:
                data = self.f.read(min(n, size - self.pos))
                self.pos += len(data)
                return data
            if self.on_wait:
                self.on_wait(self.pos)
            time.sleep(0.05)


class SpanCutter:
    """faster_whisper.vad.get_speech_timestamps with default options, fed a
    stretch of samples at a time. Same model, thresholds and padding, with the
    model's state and the open span carried between calls, so a span closed here
    is the span the whole-file call cuts. tests/test_live_follow.py compares them
    on a real recording, which is what catches a faster-whisper release changing
    the cutting; a span that stopped matching is then transcribed again after
    Stop, never mis-reused."""

    def __init__(self):
        from faster_whisper.vad import VadOptions, get_vad_model

        o = VadOptions()
        # a split at a maximum length is a rule this cutter does not have
        assert o.max_speech_duration_s == float("inf")
        self.model = get_vad_model()
        self.threshold = o.threshold
        self.neg = max(o.threshold - 0.15, 0.01) if o.neg_threshold is None else o.neg_threshold
        self.min_silence = SR * o.min_silence_duration_ms / 1000
        self.min_speech = SR * o.min_speech_duration_ms / 1000
        self.pad = SR * o.speech_pad_ms / 1000
        self.h = np.zeros((1, 1, 128), dtype="float32")
        self.c = np.zeros((1, 1, 128), dtype="float32")
        self.ctx = np.zeros(CTX, dtype="float32")
        self.windows = 0
        self.triggered = False
        self.temp_end = 0
        self.cur_start = 0
        self.rem = np.zeros(0, dtype="float32")

    def feed(self, samples):
        """-> spans closed by these samples, as padded (first, last) sample"""
        buf = np.concatenate([self.rem, samples]) if self.rem.size else samples
        n = buf.size // WIN
        self.rem = buf[n * WIN:].copy()
        closed = []
        if not n:
            return closed
        wins = buf[: n * WIN].reshape(n, WIN)
        ctx = np.concatenate([self.ctx[None, :], wins[:-1, -CTX:]], axis=0)
        self.ctx = wins[-1, -CTX:].copy()
        batch = np.concatenate([ctx, wins], axis=1).astype("float32")
        probs = []
        for k in range(0, n, 10000):
            out, self.h, self.c = self.model.session.run(
                None, {"input": batch[k:k + 10000], "h": self.h, "c": self.c})
            probs.append(out)
        for p in np.concatenate(probs, axis=0).reshape(-1):
            at = WIN * self.windows
            self.windows += 1
            if p >= self.threshold and self.temp_end:
                self.temp_end = 0
            if p >= self.threshold and not self.triggered:
                self.triggered = True
                self.cur_start = at
                continue
            if p < self.neg and self.triggered:
                if not self.temp_end:
                    self.temp_end = at
                if at - self.temp_end < self.min_silence:
                    continue
                if self.temp_end - self.cur_start > self.min_speech:
                    closed.append((int(max(0, self.cur_start - self.pad)),
                                   int(self.temp_end + self.pad)))
                self.triggered, self.temp_end = False, 0
        return closed

    def keep_from(self):
        """First sample a later span could still need. A span not yet open starts
        in a window not yet read, less the padding."""
        later = WIN * self.windows - self.pad
        return int(max(0, min(later, self.cur_start - self.pad) if self.triggered else later))


class Samples:
    """A track's decoded audio from `base` on; what a span has used is dropped."""

    def __init__(self):
        self.base = 0
        self.chunks = []
        self.n = 0  # samples held, from base

    def add(self, a):
        self.chunks.append(a)
        self.n += a.size

    def slice(self, start, end):
        a = np.concatenate(self.chunks) if len(self.chunks) > 1 else self.chunks[0]
        self.chunks = [a]
        return a[start - self.base:end - self.base]

    def drop_before(self, sample):
        cut = sample - self.base
        if cut <= 0 or not self.chunks:
            return
        a = self.slice(self.base, self.base + self.n)[cut:]
        self.chunks, self.base, self.n = ([a] if a.size else []), sample, a.size


class Track:
    def __init__(self, name, path):
        self.name = name
        self.reader = TailReader(str(path))
        self.samples = Samples()
        self.cutter = SpanCutter()
        self.thread = None
        self.barriers = queue.Queue()


def decode(track, out, failed):
    """Decode the growing file to 16 kHz mono float samples, a second at a time.
    Same resampling as faster_whisper.audio.decode_audio, so the samples match."""
    import av

    pending, n = [], 0

    def put(frames):
        nonlocal pending, n
        for frame in frames:
            a = frame.to_ndarray().reshape(-1).astype(np.float32) / 32768.0
            pending.append(a)
            n += a.size
        if n >= SR:
            out.put((track.name, np.concatenate(pending)))
            pending, n = [], 0

    def caught_up(pos):
        nonlocal pending, n
        try:
            request, target = track.barriers.get_nowait()
        except queue.Empty:
            return
        if pos < target:
            track.barriers.put((request, target))
            return
        if n:
            out.put((track.name, np.concatenate(pending)))
            pending, n = [], 0
        out.put((None, (track.name, request)))

    track.reader.on_wait = caught_up
    try:
        res = av.audio.resampler.AudioResampler(format="s16", layout="mono", rate=SR)
        with av.open(track.reader, mode="r", format="matroska", metadata_errors="ignore") as c:
            for frame in c.decode(audio=0):
                put(res.resample(frame))
        # the reader never reports end of file, so the demuxer giving up is a failure
        failed.append(f"{track.name}: the recording stopped being readable")
    except Exception as e:  # noqa: BLE001 - reported, then the process exits for a restart
        failed.append(f"{track.name}: {type(e).__name__}: {e}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", required=True)
    ap.add_argument("--model-dir", required=True)
    ap.add_argument("--language", default="he")
    args = ap.parse_args()
    rec = Path(args.dir)
    model = Path(args.model_dir).name

    # a restart skips what an earlier run of this recording already transcribed
    done = {(k[0], k[1], k[2]) for k in T.read_live(args.dir) if k[4] == model and k[5] == args.language}

    tracks = {n: Track(n, rec / f"{n}.webm") for n in ("mic", "system")}
    chunks = queue.Queue(maxsize=64)  # bounded: while paused the files hold the backlog
    failed, state = [], {"paused": False, "stop": False}
    snapshots = queue.Queue()
    cancelled = set()

    def control():
        for line in sys.stdin:
            try:
                message = json.loads(line)
                cmd = message.get("cmd")
            except (ValueError, AttributeError):
                continue
            if cmd in ("pause", "resume"):
                state["paused"] = cmd == "pause"
            elif cmd == "snapshot" and isinstance(message.get("id"), str):
                snapshots.put(message["id"])
            elif cmd == "cancel_snapshot" and isinstance(message.get("id"), str):
                cancelled.add(message["id"])
        state["stop"] = True  # the app is gone or closed our stdin

    threading.Thread(target=control, daemon=True).start()
    for t in tracks.values():
        t.thread = threading.Thread(target=decode, args=(t, chunks, failed), daemon=True)
        t.thread.start()

    T.emit(type="ready")
    live = open(rec / T.LIVE_FILE, "a", encoding="utf-8")
    snapshot_id = None
    waiting = set()
    while not state["stop"]:
        if failed:
            T.emit(type="error", message=failed[0])
            sys.exit(1)
        if snapshot_id in cancelled:
            cancelled.discard(snapshot_id)
            snapshot_id = None
            waiting.clear()
        if snapshot_id is None:
            try:
                snapshot_id = snapshots.get_nowait()
            except queue.Empty:
                pass
            if snapshot_id in cancelled:
                cancelled.discard(snapshot_id)
                snapshot_id = None
            if snapshot_id is not None:
                for name, track in tracks.items():
                    try:
                        size = os.path.getsize(track.reader.path)
                    except FileNotFoundError:
                        continue
                    waiting.add(name)
                    track.barriers.put((snapshot_id, size))
        if snapshot_id is not None and not waiting:
            by_track = {"mic": [], "system": []}
            for key, segments in T.read_live(args.dir).items():
                if key[0] in by_track and key[4] == model and key[5] == args.language:
                    by_track[key[0]].extend(segments)
            for name, track in tracks.items():
                cutter = track.cutter
                if cutter.triggered and track.samples.n:
                    first = int(max(track.samples.base, cutter.cur_start - cutter.pad))
                    last = track.samples.base + track.samples.n
                    if last > first:
                        by_track[name].extend(T.transcribe_span(
                            track.samples.slice(first, last), first, args.model_dir, args.language))
            by_track["mic"] = T.drop_bleed(by_track["mic"], by_track["system"])
            segments = sorted(
                ({**segment, "speaker": "Mic" if name == "mic" else "Call audio"}
                 for name, items in by_track.items() for segment in items),
                key=lambda segment: segment["start"],
            )
            T.emit(type="snapshot", id=snapshot_id, segments=segments)
            snapshot_id = None
        if state["paused"] and snapshot_id is None:
            time.sleep(0.2)
            continue
        try:
            name, a = chunks.get(timeout=0.5)
        except queue.Empty:
            continue
        if name is None:
            track_name, request = a
            if request == snapshot_id:
                waiting.discard(track_name)
            continue
        t = tracks[name]
        t.samples.add(a)
        for first, last in t.cutter.feed(a):
            if (name, first, last) not in done:
                audio = t.samples.slice(first, last)
                t0 = time.time()
                segs = T.transcribe_span(audio, first, args.model_dir, args.language)
                live.write(json.dumps({
                    "track": name, "start": first, "end": last, "sha": T.span_sha(audio),
                    "model": model, "language": args.language, "segs": segs,
                }, ensure_ascii=False) + "\n")
                live.flush()
                T.emit(type="span", track=name, audio_s=round((last - first) / SR, 1),
                       wall_s=round(time.time() - t0, 2), segments=len(segs))
        t.samples.drop_before(t.cutter.keep_from())


if __name__ == "__main__":
    main()
