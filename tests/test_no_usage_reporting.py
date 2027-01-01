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
import http.server
import json
import os
import sys
import tempfile
import threading
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
FIXTURE = HERE / "fixtures" / "ami-es2002b-mic-40s.webm"
hosts_contacted = []


class RefusingProxy(http.server.BaseHTTPRequestHandler):
    def refuse(self):
        hosts_contacted.append(self.path)
        self.send_error(403)

    do_CONNECT = do_GET = do_HEAD = do_POST = refuse

    def log_message(self, *args):
        pass


proxy = http.server.ThreadingHTTPServer(("127.0.0.1", 0), RefusingProxy)
threading.Thread(target=proxy.serve_forever, daemon=True).start()
for name in ("http_proxy", "https_proxy"):
    os.environ[name] = os.environ[name.upper()] = f"http://127.0.0.1:{proxy.server_port}"
for name in ("no_proxy", "NO_PROXY", "PYANNOTE_METRICS_ENABLED"):
    os.environ.pop(name, None)

sys.path.insert(0, str(HERE.parent / "python"))
import transcribe as t  # noqa: E402

import pytorch_lightning  # noqa: E402
import torch  # noqa: E402
from pyannote.audio import Pipeline  # noqa: E402
from pyannote.audio.core.task import Problem, Resolution, Specifications  # noqa: E402
from pyannote.audio.models.embedding import WeSpeakerResNet34  # noqa: E402
from pyannote.audio.pipelines.speaker_verification import PretrainedSpeakerEmbedding  # noqa: E402
from pyannote.audio.telemetry import metrics  # noqa: E402


class LocalVoicePipeline(Pipeline):
    def __init__(self, embedding, token=None, cache_dir=None):
        super().__init__()
        self._embedding = PretrainedSpeakerEmbedding(embedding, token=token, cache_dir=cache_dir)


def save_untrained_voice_model(path):
    model = WeSpeakerResNet34()
    model.specifications = Specifications(
        problem=Problem.REPRESENTATION, resolution=Resolution.CHUNK, duration=5.0)
    checkpoint = {"state_dict": model.state_dict(), "hyper_parameters": dict(model.hparams),
                  "pytorch-lightning_version": pytorch_lightning.__version__}
    model.on_save_checkpoint(checkpoint)
    torch.save(checkpoint, path)


def test_naming_speakers_contacts_no_server():
    with tempfile.TemporaryDirectory() as tmp:
        model, config, diarizer = (Path(tmp) / n for n in ("voice.bin", "config.yaml", "diarizer"))
        save_untrained_voice_model(model)
        config.write_text(json.dumps({"pipeline": {
            "name": f"{__name__}.LocalVoicePipeline", "params": {"embedding": str(model)}}}))
        turns = json.dumps({"turns": [[3.0, 9.0, "S0"], [12.0, 20.0, "S1"]]})
        diarizer.write_text(f"#!/bin/sh\necho '{turns}'\n")
        diarizer.chmod(0o755)
        os.environ["DIARIZE_SIDECAR"] = str(diarizer)
        t.EMBEDDING_MODEL = str(config)

        _, speakers, voices = t.diarize_file(FIXTURE, tmp)

    metrics.provider.force_flush()
    assert speakers == ["S0", "S1"] and np.isfinite(voices).all(), (speakers, voices)
    assert hosts_contacted == [], f"naming speakers contacted {sorted(set(hosts_contacted))}"


test_naming_speakers_contacts_no_server()
print("ok")
