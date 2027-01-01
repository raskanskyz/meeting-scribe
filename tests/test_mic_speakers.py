"""Mic-track echo drop + speaker split. Run: uv run --with numpy python tests/test_mic_speakers.py"""
import json
import sys
import tempfile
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

# MES-113's approved plan, part owner-name-by-voice: neither voice reaches the
# threshold, so the one closer to the owner's voiceprint takes the name, though
# the other talks longer
mine = {"Eran": {"embedding": [0.35, 0.5, 0.0, 0.79]}}  # 0.35 to S0, 0.50 to S1
_, names, chips = run(segs((0, 60), (60, 90)), voiceprints=mine)
assert names == {"mic:S0": "Speaker 1", "mic:S1": "Eran"}, names
assert {c["cluster"]: (c["name"], c["matched"]) for c in chips} == \
    {"mic:S0": ("Speaker 1", False), "mic:S1": ("Eran", True)}, chips

# a short fragment folded into a speaker does not take the name away from the
# rest of that speaker, however close the fragment alone is to the owner
frag = np.array([0.6, 0.0, 0.0, 0.8])  # same speaker as A
fake_diarize([(0, 60, "S0"), (60, 90, "S1"), (90, 92, "S2")], ["S0", "S1", "S2"], [A, B, frag])
_, names, _ = run(segs((0, 60), (60, 90), (90, 92)),
                  voiceprints={"Eran": {"embedding": [0.1, 0.4, 0.55, 0.5]}})  # 0.47 to S1, 0.54 to S2
assert names["mic:S0"] == names["mic:S2"] != "Eran" and names["mic:S1"] == "Eran", names

fake_diarize([(0, 60, "S0"), (60, 90, "S1")], ["S0", "S1"], [A, B])

# a room mic is not the owner's: nobody takes the name by fallback
_, names, _ = run(segs((0, 60), (60, 90)), voiceprints=mine, owner=None)
assert names == {"mic:S0": "Speaker 1", "mic:S1": "Speaker 2"}, names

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

# an invite entry with no address that is no known voice is a group, whose
# members the calendar does not give, so it limits nobody
assert t.roster_allowed(["dana@example.com", "Platform Team"], vps, "Eran") is None
assert t.roster_allowed(["Dana Cohen"], vps) == {"Dana"}
assert t.roster_allowed(["team@example.com"], vps) == set()

# a voice off the invite is named only on a strong match (0.70), so a walk-in
# gets a name and a merely similar voice does not; an invited one keeps the
# threshold
def named(sim, allowed):
    voice = {"Dana": {"embedding": [sim, (1 - sim * sim) ** 0.5, 0.0, 0.0]}}
    return t.name_clusters(["S0"], {"S0": A}, voice, 0.55, allowed)["S0"]


assert named(0.69, set()) == ("Speaker 1", False)
assert named(0.71, set()) == ("Dana", True)
assert named(0.56, {"Dana"}) == ("Dana", True)
assert named(0.56, None) == ("Dana", True)


# ...and a short voice closer to its own voiceprint (0.80) than to the voice it
# resembles (0.60) keeps its name, and leaves the larger voice unnamed
def identify(turns, embs, voiceprints):
    return t.identify_speakers(turns, [f"S{i}" for i in range(len(embs))], np.stack(embs),
                               voiceprints, 0.55, None)


short = np.array([0.6, 0.8, 0.0, 0.0])
dana = {"Dana": {"embedding": [0.0, 1.0, 0.0, 0.0]}}
names, _ = identify([(0, 300, "S0"), (300, 310, "S1")], [A, short], dana)
assert names == {"S0": "Speaker 1", "S1": "Dana"}, names
# closer to the larger voice (0.95) than to its voiceprint: one speaker still
names, _ = identify([(0, 300, "S0"), (300, 310, "S1")],
                    [A, np.array([0.95, 0.312, 0.0, 0.0])],
                    {"Dana": {"embedding": [0.5, 0.866, 0.0, 0.0]}})  # 0.75 to S1
assert names == {"S0": "Dana", "S1": "Dana"}, names
# a scrap that keeps the speaker's own name joins them without replacing the
# voice data that renaming enrolls
big, scrap = np.array([0.6, 0.8, 0.0, 0.0]), np.array([0.9, 0.0, 0.436, 0.0])
names, chips = identify([(0, 300, "S0"), (300, 310, "S1")], [big, scrap],
                        {"Dana": {"embedding": list(A)}})  # 0.60 and 0.90, 0.54 apart
assert names == {"S0": "Dana", "S1": "Dana"}, names
assert [c["embedding"] for c in chips] == [list(big)], chips

# a second short voice of that name, closer to the larger voice (0.80) than to
# the voiceprint (0.60), does not carry the name over to it either
names, _ = identify([(0, 300, "S0"), (300, 310, "S1"), (310, 320, "S2")],
                    [A, short, np.array([0.8, 0.6, 0.0, 0.0])], dana)
assert names == {"S0": "Speaker 1", "S1": "Dana", "S2": "Dana"}, names
# ...while one closer to another named speaker (0.80) than to that voiceprint
# (0.60) stays with that speaker, and does not join the two
names, _ = identify([(0, 300, "S0"), (300, 310, "S1"), (310, 320, "S2")],
                    [A, short, np.array([0.8, 0.6, 0.0, 0.0])],
                    {**dana, "Noa": {"embedding": [0.7, 0.0, 0.714, 0.0]}})  # 0.56 to S2
assert names == {"S0": "Noa", "S1": "Dana", "S2": "Noa"}, names
# between two short voices the merge picks as it did: the later one stands
_, chips = identify([(0, 5, "S0"), (5, 15, "S1"), (15, 315, "S2")],
                    [np.array([0.0, 0.0, 1.0, 0.0]), np.array([0.9, 0.0, 0.436, 0.0]), big],
                    {"Dana": {"embedding": [0.6, 0.0, 0.8, 0.0]}})
assert [c["embedding"] for c in chips if c["name"] == "Dana"] == [[0.9, 0.0, 0.436, 0.0]], chips


# the same limits reach the files a transcription writes
def finalized(invitees, sim):
    rec = Path(tempfile.mkdtemp())
    (rec / "meta.json").write_text(json.dumps({"invitees": invitees}))
    (rec / "voiceprints.json").write_text(json.dumps(
        {"Noa": {"embedding": [sim, (1 - sim * sim) ** 0.5, 0.0, 0.0]}}))
    fake_diarize([(0, 60, "S0")], ["S0"], [A])
    t.finalize(str(rec), {"system": segs((0, 60))}, {"system": (rec / "system.webm", "x")},
               "cache", str(rec / "voiceprints.json"), 0.55, owner="Eran")
    return [s["speaker"] for s in json.loads((rec / "transcript.json").read_text())]


assert finalized(["dana@example.com"], 0.69) == ["Speaker 1"]
assert finalized(["dana@example.com"], 0.71) == ["Noa"]
assert finalized(["dana@example.com", "Platform Team"], 0.56) == ["Noa"]

print("ok")
