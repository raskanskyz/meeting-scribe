"""Re-identify speakers from a saved recording's speakers.json.
Run: uv run --with numpy python tests/test_reidentify.py
Intent: MES-23's approved plan, part reidentify-past-meetings - fix past meetings
(2026-12-21 Speaker 1 -> Eran; 2026-12-22 Me -> Yonatan) without touching text."""
import json
import sys
import tempfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "python"))
import transcribe as t  # noqa: E402

ERAN, YONATAN, OTHER = np.eye(4)[0], np.eye(4)[1], np.eye(4)[2]
VOICEPRINTS = {"Eran": {"embedding": list(ERAN)}, "Yonatan": {"embedding": list(YONATAN)}}


def recording(segs, chips, meta):
    d = Path(tempfile.mkdtemp())
    (d / "transcript.json").write_text(json.dumps(segs))
    (d / "speakers.json").write_text(json.dumps(chips))
    (d / "meta.json").write_text(json.dumps(meta))
    (d / "voiceprints.json").write_text(json.dumps(VOICEPRINTS))
    return d


def seg(start, end, text, speaker, cluster):
    return {"start": start, "end": end, "text": text, "speaker": speaker, "cluster": cluster}


def chip(cluster, name, emb, matched=False):
    return {"cluster": cluster, "name": name, "matched": matched, "embedding": list(emb)}


def run(d, owner="Eran"):
    return t.reidentify(str(d), str(d / "voiceprints.json"), 0.55, owner)


# 2026-12-21: invitees left out the owner, so Eran's matching voice stayed Speaker 1
d = recording(
    [seg(0, 60, "Hi, how are you?", "Speaker 1", "mic:S0"),
     seg(60, 120, "Fine thanks.", "Yonatan", "SPEAKER_00"),
     seg(120, 400, "A third voice in the room.", "Speaker 2", "mic:S1")],
    [chip("mic:S0", "Speaker 1", ERAN), chip("SPEAKER_00", "Yonatan", YONATAN, True),
     chip("mic:S1", "Speaker 2", OTHER)],
    {"title": "Sync", "invitees": ["yonatan@example.com"],
     "speakers": ["Speaker 1", "Yonatan", "Speaker 2"]},
)
# the louder unnamed voice would take the owner's name unless Eran's own match
# is allowed through the roster
out = run(d)
assert out == {"changed": True, "speakers": ["Eran", "Yonatan", "Speaker 1"]}, out
assert [s["speaker"] for s in json.loads((d / "transcript.json").read_text())] == \
    ["Eran", "Yonatan", "Speaker 1"]
assert json.loads((d / "meta.json").read_text())["speakers"] == ["Eran", "Yonatan", "Speaker 1"]
assert "**Eran** [00:00:00] Hi, how are you?" in (d / "transcript.md").read_text()
assert {c["name"] for c in json.loads((d / "speakers.json").read_text())} == \
    {"Eran", "Yonatan", "Speaker 1"}

# an unchanged recording is not rewritten (and a second run reports no change)
assert run(d) == {"changed": False, "speakers": ["Eran", "Yonatan", "Speaker 1"]}

# 2026-12-22: the call audio died, Yonatan reached only the mic and was labelled Me
d = recording(
    [seg(0, 30, "Morning.", "Yonatan", "SPEAKER_00"),
     seg(30, 600, "Let me explain the plan.", "Me", "mic:S1"),
     seg(600, 900, "Okay.", "Eran", "mic:S0"),
     seg(900, 902, "Mm.", "Speaker 1", "mic:S2")],
    [chip("SPEAKER_00", "Yonatan", YONATAN, True), chip("mic:S1", "Me", YONATAN, True),
     chip("mic:S0", "Eran", ERAN, True), chip("mic:S2", "Speaker 1", OTHER)],
    {"title": "Planning", "invitees": ["eran@example.com", "yonatan@example.com"]},
)
out = run(d)
assert out["speakers"] == ["Yonatan", "Eran", "Speaker 1"], out
segs = json.loads((d / "transcript.json").read_text())
assert [s["speaker"] for s in segs] == ["Yonatan", "Yonatan", "Eran", "Speaker 1"]

# a polished text edit survives: only speaker fields change
d = recording(
    [seg(0, 60, "Polished wording.", "Me", "mic:S0"), seg(60, 90, "Reply.", "Them", "system")],
    [chip("mic:S0", "Me", ERAN, True)],
    {"title": "Call"},
)
run(d)
segs = json.loads((d / "transcript.json").read_text())
assert [(s["speaker"], s["text"]) for s in segs] == [("Eran", "Polished wording."), ("Them", "Reply.")]
assert "Polished wording." in (d / "transcript.md").read_text()

# plain mic track (no voiceprint match possible) takes the owner's name
d = recording([seg(0, 5, "Hello", "Me", "mic"), seg(5, 9, "Hi", "Speaker 1", "SPEAKER_00")],
              [chip("SPEAKER_00", "Speaker 1", OTHER)], {})
assert run(d)["speakers"] == ["Eran", "Speaker 1"]

# a name typed by hand that no voiceprint reproduces is kept
d = recording([seg(0, 60, "Hi", "Danielle", "SPEAKER_00")],
              [chip("SPEAKER_00", "Danielle", OTHER, True)], {})
assert run(d) == {"changed": False, "speakers": ["Danielle"]}
print("ok")
