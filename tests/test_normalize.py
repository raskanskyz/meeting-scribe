"""Outside-audio intake: `normalize` and the room-mic naming rule.

Source: task "Import outside audio as a Meeting Scribe recording" (spec.md section 4):
Ogg/WebM Opus is remuxed with no re-encoding, other formats become Opus mono at
32 kbps, a cut-off file keeps what was read, and audio the Mac did not capture
never labels unmatched mic speech with the owner's name (MES-24 names by voice).

Run: uv run --with 'av<19' --with numpy python tests/test_normalize.py
The signal is band-limited noise gated on and off like phrases and pauses: the
checks are about containers, codecs, durations and bitrate, not recognition.
"""
import io
import json
import sys
import tempfile
from contextlib import redirect_stdout
from pathlib import Path

import av
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "python"))
import transcribe as t  # noqa: E402

TMP = Path(tempfile.mkdtemp(prefix="normalize-test-"))
SECONDS = 20


def signal(rate):
    rng = np.random.default_rng(7)
    n = np.arange(rate * SECONDS) / rate
    noise = np.convolve(rng.standard_normal(len(n)), np.ones(6) / 6, "same")
    gate = (np.floor(n * 2) % 3 != 0)  # phrase, phrase, pause
    return (6000 * noise * gate).astype("<i2")


def write_audio(path, fmt, codec, rate, layout="mono", bit_rate=None):
    """Encode `signal` into `path`; returns nothing."""
    out = av.open(str(path), "w", format=fmt)
    st = out.add_stream(codec, rate=rate, layout=layout)
    if bit_rate:
        st.bit_rate = bit_rate
    rs = av.AudioResampler(format=st.format, layout=layout, rate=rate)
    data = signal(rate)
    if layout == "stereo":
        data = np.stack([data, data]).T.reshape(1, -1)
    else:
        data = data.reshape(1, -1)
    step = rate * (2 if layout == "stereo" else 1)
    for i in range(0, data.shape[1], step):
        fr = av.AudioFrame.from_ndarray(
            data[:, i:i + step], format="s16", layout=layout)
        fr.sample_rate = rate
        for r in rs.resample(fr):
            out.mux(st.encode(r))
    for r in rs.resample(None):
        out.mux(st.encode(r))
    out.mux(st.encode(None))
    out.close()


def normalize(src, name):
    dest = TMP / name
    buf = io.StringIO()
    with redirect_stdout(buf):
        t.cmd_normalize(str(src), str(dest))
    events = [json.loads(line) for line in buf.getvalue().splitlines()]
    return dest, next(e for e in events if e["type"] == "normalized")


def probe(path):
    c = av.open(str(path))
    s = c.streams.audio[0]
    info = dict(container=c.format.name, codec=s.codec_context.name,
                channels=s.codec_context.channels, rate=s.codec_context.sample_rate)
    seconds = 0.0
    for fr in c.decode(s):
        seconds += fr.samples / fr.sample_rate
    c.close()
    return info, seconds


def opus_packets(path):
    c = av.open(str(path))
    s = c.streams.audio[0]
    pk = [bytes(p) for p in c.demux(s) if p.dts is not None and p.size]
    c.close()
    return pk


# 1. Ogg Opus (what an Android recorder writes): remuxed, packets byte-identical
ogg = TMP / "phone.ogg"
write_audio(ogg, "ogg", "libopus", 48000, bit_rate=32000)
dest, ev = normalize(ogg, "remuxed.webm")
info, secs = probe(dest)
assert ev["remuxed"] is True, ev
assert info["codec"] == "opus" and "webm" in info["container"], info
assert abs(secs - SECONDS) < 0.5 and abs(ev["durationSec"] - SECONDS) < 0.5, (secs, ev)
assert opus_packets(dest) == opus_packets(ogg), "remux must not re-encode"

# 2. WAV, stereo 44.1 kHz (not Opus): encoded to Opus mono near 32 kbps
wav = TMP / "call.wav"
write_audio(wav, "wav", "pcm_s16le", 44100, layout="stereo")
dest, ev = normalize(wav, "encoded.webm")
info, secs = probe(dest)
assert ev["remuxed"] is False, ev
assert info["codec"] == "opus" and info["channels"] == 1, info
assert abs(secs - SECONDS) < 0.5 and abs(ev["durationSec"] - SECONDS) < 0.5, (secs, ev)
kbps = dest.stat().st_size * 8 / SECONDS / 1000
assert 20 < kbps < 40, kbps  # 32 kbps target; pauses make VBR a little smaller

# 3. M4A (AAC) is decoded and encoded, not remuxed
m4a = TMP / "voice.m4a"
write_audio(m4a, "ipod", "aac", 44100, bit_rate=64000)
dest, ev = normalize(m4a, "from-m4a.webm")
info, secs = probe(dest)
assert ev["remuxed"] is False and info["codec"] == "opus", (ev, info)
assert abs(secs - SECONDS) < 0.6, secs

# 4. a cut-off Ogg (phone killed mid-recording) keeps what was written
data = ogg.read_bytes()
cut = TMP / "cut.ogg"
cut.write_bytes(data[: len(data) * 2 // 3 + 137])
dest, ev = normalize(cut, "cut.webm")
info, secs = probe(dest)
assert 8 < secs < SECONDS - 3 and abs(ev["durationSec"] - secs) < 0.5, (secs, ev)

# 5. a file that is not audio is refused and leaves nothing behind
junk = TMP / "notes.txt"
junk.write_text("not audio")
try:
    normalize(junk, "junk.webm")
    raise AssertionError("expected a refusal")
except ValueError as e:
    assert "audio" in str(e), e
assert not (TMP / "junk.webm").exists() and not (TMP / "junk.webm.part").exists()

# 6. room-mic audio never takes the owner's name as its fallback label
rec = TMP / "rec"
rec.mkdir()
(rec / "mic.webm").write_bytes(b"x")
assert t.open_tracks(str(rec), "Eran")["mic"][1] == "Eran"
assert t.open_tracks(str(rec), "Eran", room_mic=True)["mic"][1] == t.MIC_FALLBACK


def reidentified(room_mic):
    folder = TMP / f"re-{room_mic}"
    folder.mkdir()
    segs = [{"start": 0, "end": 5, "text": "hello", "speaker": "Speaker 1", "cluster": "mic"}]
    (folder / "transcript.json").write_text(json.dumps(segs))
    (folder / "meta.json").write_text(json.dumps({"title": "t"}))
    with redirect_stdout(io.StringIO()):
        t.reidentify(str(folder), None, owner="Eran", room_mic=room_mic)
    return json.loads((folder / "transcript.json").read_text())[0]["speaker"]


assert reidentified(False) == "Eran"          # a Mac recording: the owner's own mic
assert reidentified(True) == "Speaker 1"      # a phone or file: stays numbered
print("ok")
