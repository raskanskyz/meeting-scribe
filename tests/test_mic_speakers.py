"""Mic-track echo drop + speaker split. Run: uv run --with numpy python tests/test_mic_speakers.py"""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "python"))
import transcribe as t  # noqa: E402

A, B, R = np.eye(4)[0], np.eye(4)[1], np.eye(4)[2]  # distinct voices; R is remote


def fake_diarize(turns, labels, embs):
    t.diarize_file = lambda *a, **k: (turns, labels, np.stack(embs))


def segs(*spans):
    return [{"start": s, "end": e, "text": "x"} for s, e in spans]


def run(mic, sys_segs=(), voiceprints=None, n0=0, owner="Eran", allowed=None):
    return t.mic_speakers("mic.webm", mic, list(sys_segs), {"R0": R}, None,
                          voiceprints or {}, 0.55, allowed, n0, owner)


# two in-room voices, nobody enrolled: the one with more speech takes the owner's
# name, the other stays a placeholder
fake_diarize([(0, 60, "S0"), (60, 90, "S1")], ["S0", "S1"], [A, B])
kept, names, chips = run(segs((0, 30), (30, 60), (60, 90)), n0=2)
assert [s["cluster"] for s in kept] == ["mic:S0", "mic:S0", "mic:S1"]
assert names == {"mic:S0": "Eran", "mic:S1": "Speaker 4"}, names  # finalize renumbers
assert {c["cluster"]: c["name"] for c in chips} == names

# the other voice matches an enrolled voiceprint -> named
_, names, _ = run(segs((0, 30), (60, 90)), voiceprints={"Michael": {"embedding": list(B)}})
assert names == {"mic:S0": "Eran", "mic:S1": "Michael"}, names

# the owner's voiceprint matches the quieter voice: the match wins over loudness
fake_diarize([(0, 60, "S0"), (60, 90, "S1")], ["S0", "S1"], [A, B])
_, names, _ = run(segs((0, 60), (60, 90)), voiceprints={"Eran": {"embedding": list(B)}})
assert names == {"mic:S0": "Speaker 1", "mic:S1": "Eran"}, names

# 2026-12-22 case: the call audio died, so the remote speaker reached only the mic
# and out-talked the owner there. His voiceprint names him; he is not the owner.
fake_diarize([(0, 60, "S0"), (60, 90, "S1")], ["S0", "S1"], [A, B])
vp = {"Eran": {"embedding": list(B)}, "Yonatan": {"embedding": list(A)}}
_, names, _ = run(segs((0, 60), (60, 90)), voiceprints=vp)
assert names == {"mic:S0": "Yonatan", "mic:S1": "Eran"}, names

# a single mic voice matching someone else's voiceprint is not renamed to the owner
fake_diarize([(0, 60, "S0")], ["S0"], [A])
_, names, _ = run(segs((0, 60)), voiceprints={"Yonatan": {"embedding": list(A)}})
assert names == {"mic:S0": "Yonatan"}, names

# the second voice is the remote speaker echoing in while they talk -> dropped,
# leaving one voice: it takes the owner's name
fake_diarize([(0, 60, "S0"), (60, 100, "S1")], ["S0", "S1"], [A, R])
remote = [{"start": 59, "end": 91, "text": "y", "cluster": "R0"}]
# (95, 97) is a straggler the system transcript missed: goes with its voice
kept, names, chips = run(segs((0, 30), (60, 90), (95, 97)), remote)
assert [(s["start"], s["cluster"]) for s in kept] == [(0, "mic:S0")], kept
assert names["mic:S0"] == "Eran", names
assert [(c["cluster"], c["name"]) for c in chips] == [("mic:S0", "Eran")], chips

# ...but a voice unlike the remote speaker is kept even while they talk over it
fake_diarize([(0, 60, "S0"), (60, 90, "S1")], ["S0", "S1"], [A, B])
kept, names, _ = run(segs((0, 30), (60, 90)), remote)
assert len(kept) == 2 and names["mic:S1"].startswith("Speaker"), names

# an invitee list without the owner (the Today's meetings panel sends one) must
# still let the owner's voiceprint match
vps = {"Eran": {}, "Yonatan": {}, "Dana": {}}
assert t.roster_allowed(["Yonatan Levi"], vps) == {"Yonatan"}
assert t.roster_allowed(["Yonatan Levi"], vps, "Eran") == {"Yonatan", "Eran"}
assert t.roster_allowed([], vps, "eran") == {"Eran"}

print("ok")
