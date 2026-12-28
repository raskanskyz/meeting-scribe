# /// script
# requires-python = ">=3.10,<3.14"
# dependencies = [
#   "faster-whisper>=1.1.0",
#   "av<19",
#   "huggingface_hub>=0.26",
#   "pyannote.audio>=4.0,<5",
#   "mlx-whisper",
# ]
# ///
"""Transcribing during the call and reusing that text after Stop.

Run: uv run tests/test_live_follow.py

The audio is a real recording written by Meeting Scribe's recorder (see
tests/fixtures/README.md). Only the Whisper call is replaced, by a stand-in whose
text depends on the samples it is given, so a stretch reused from the wrong audio
shows up in the transcript. Cutting, decoding, hashing, files and the sidecar's
own loop all run for real.

Intents:
  - the sidecar following a file that is still growing cuts the same stretches,
    from the same samples, as a decode of the finished file
  - the transcript with reuse equals the one without, and only the stretches
    the call did not close are transcribed after Stop
  - text made for other samples, another model or another language is never reused
  - only samples not yet transcribed stay in memory
"""
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import types
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "python"))
import live  # noqa: E402
import transcribe as T  # noqa: E402

FIXTURE = HERE / "fixtures" / "ami-es2002b-mic-40s.webm"
MODEL_DIR = "/models/mlx-community__whisper-large-v3-turbo"
emitted = []
snapshot_done = threading.Event()
pause_violation = threading.Event()

def record_event(**kw):
    emitted.append(kw)
    if kw.get("type") == "snapshot":
        snapshot_done.set()

T.emit = record_event

whisper_calls = []


def fake_whisper(samples, path_or_hf_repo, language, fp16, verbose):
    whisper_calls.append((len(samples), path_or_hf_repo, language))
    text = f"heard {len(samples)} samples summing {float(np.sum(samples)):.3f}"
    return {"segments": [{"start": 0.0, "end": len(samples) / T.SAMPLE_RATE, "text": " " + text,
                          "no_speech_prob": 0.0, "avg_logprob": -0.2, "compression_ratio": 1.0}]}


sys.modules["mlx_whisper"] = types.SimpleNamespace(transcribe=fake_whisper)


def batch_spans():
    from faster_whisper.audio import decode_audio
    from faster_whisper.vad import get_speech_timestamps

    audio = decode_audio(str(FIXTURE), sampling_rate=T.SAMPLE_RATE)
    return audio, get_speech_timestamps(audio)


def follow_growing_file(rec: Path, language="en", pieces=8, interval=0.4, ask=True, paused=False):
    """Run the sidecar's own main() while a writer appends the fixture to
    rec/mic.webm in the recorder's 5-second pieces; -> its Track objects."""
    snapshot_done.clear()
    pause_violation.clear()
    (rec / "mic.webm").unlink(missing_ok=True)
    data = FIXTURE.read_bytes()
    first = 77170  # the recorder's first piece carries the WebM header
    size = (len(data) - first) // (pieces - 1)
    cuts = [0, first] + [first + size * i for i in range(1, pieces - 1)] + [len(data)]
    tracks = []

    class Spy(live.Track):
        def __init__(self, *a):
            super().__init__(*a)
            tracks.append(self)
            self.max_held = 0

    live.Track = Spy
    # the largest buffer each track held, to show it does not keep everything
    add = live.Samples.add

    def spy_add(self, a):
        add(self, a)
        for t in tracks:
            if t.samples is self:
                t.max_held = max(t.max_held, self.n)

    live.Samples.add = spy_add

    def writer():
        with open(rec / "mic.webm", "ab") as f:
            for a, b in zip(cuts, cuts[1:]):
                f.write(data[a:b])
                f.flush()
                time.sleep(interval)
        if ask:
            # A question catches up to the last piece and includes open speech.
            if paused:
                os.write(w, b'{"cmd":"pause"}\n')
            os.write(w, b'{"cmd":"snapshot","id":"question"}\n')
            if paused:
                if not snapshot_done.wait(20):
                    pause_violation.set()
                os.write(w, b'{"cmd":"resume"}\n')
            snapshot_done.wait(20)
        else:
            time.sleep(6)
        os.close(w)

    r, w = os.pipe()
    sys.stdin = os.fdopen(r)
    sys.argv = ["live.py", "--dir", str(rec), "--model-dir", MODEL_DIR, "--language", language]
    threading.Thread(target=writer).start()
    live.main()
    live.Samples.add = add
    return tracks


def rows(rec: Path):
    return [json.loads(x) for x in (rec / T.LIVE_FILE).read_text().splitlines()]


tmp = Path(tempfile.mkdtemp())
try:
    rec = tmp / "rec"
    rec.mkdir()
    # The saved plan catches up on request even during a thermal or Low Power pause.
    tracks = follow_growing_file(rec, paused=True)
    assert not pause_violation.is_set(), "a snapshot did not catch up while transcription was paused"
    got = rows(rec)

    audio, spans = batch_spans()
    assert len(spans) >= 3, spans
    # the follower never sees the end of the file, so the stretch open at the
    # end is the one stretch it leaves for after Stop
    assert len(got) in (len(spans) - 1, len(spans)), (len(got), len(spans))
    snapshots = [event for event in emitted if event.get("type") == "snapshot"]
    assert len(snapshots) == 1 and snapshots[0]["id"] == "question", snapshots
    spoken = snapshots[0]["segments"]
    assert spoken and all(segment["speaker"] == "Mic" for segment in spoken), spoken
    assert spoken[-1]["end"] > got[-1]["end"] / T.SAMPLE_RATE, (spoken[-1], got[-1])
    assert spoken[-1]["end"] <= len(audio) / T.SAMPLE_RATE, spoken[-1]
    for row, span in zip(got, spans):
        assert (row["track"], row["start"], row["end"]) == ("mic", span["start"], span["end"]), (row, span)
        assert row["sha"] == T.span_sha(audio[span["start"]:span["end"]]), "samples differ from the finished decode"
        assert row["model"] == "mlx-community__whisper-large-v3-turbo" and row["language"] == "en"
    # only samples not yet transcribed stay in memory
    held = tracks[0].max_held
    assert held < audio.size * 0.9, (held, audio.size)

    # -- reuse after Stop ---------------------------------------------------
    track = {"mic": (FIXTURE, "Speaker")}
    whisper_calls.clear()
    plain = T.transcribe_tracks_mlx(MODEL_DIR, "en", track)
    assert len(whisper_calls) == len(spans)

    whisper_calls.clear()
    reused = T.transcribe_tracks_mlx(MODEL_DIR, "en", track, T.read_live(str(rec)))
    assert reused == plain, "reuse changed the transcript"
    assert len(whisper_calls) == len(spans) - len(got), whisper_calls

    # another language, another model or other samples: transcribed again
    for name, live_map in {
        "language": T.read_live(str(rec)),
        "model": T.read_live(str(rec)),
    }.items():
        whisper_calls.clear()
        other = MODEL_DIR if name == "language" else "/models/mlx-community__other"
        lang = "he" if name == "language" else "en"
        T.transcribe_tracks_mlx(other, lang, track, live_map)
        assert len(whisper_calls) == len(spans), (name, whisper_calls)

    bad = rec / "bad"
    bad.mkdir()
    lines = (rec / T.LIVE_FILE).read_text().splitlines()
    row = json.loads(lines[0])
    row["sha"] = "0" * 64
    (bad / T.LIVE_FILE).write_text(json.dumps(row) + "\n" + lines[1] + "\n" + lines[2][:20])  # last line cut off
    whisper_calls.clear()
    out = T.transcribe_tracks_mlx(MODEL_DIR, "en", track, T.read_live(str(bad)))
    assert out == plain
    assert len(whisper_calls) == len(spans) - 1, "only the one untampered line may be reused"

    # -- the sidecar's restart skips what it already transcribed ------------
    whisper_calls.clear()
    before = len(got)
    follow_growing_file(rec, interval=0.05, ask=False)
    assert len(rows(rec)) == before, "a restart transcribed the same stretches again"
    assert whisper_calls == [], whisper_calls

    # -- samples: dropping the used part keeps the rest at the right place ---
    s = live.Samples()
    s.add(np.arange(10, dtype=np.float32))
    s.add(np.arange(10, 25, dtype=np.float32))
    s.drop_before(12)
    assert s.base == 12 and s.n == 13
    assert s.slice(15, 18).tolist() == [15.0, 16.0, 17.0]
    print("ok")
finally:
    shutil.rmtree(tmp, ignore_errors=True)
