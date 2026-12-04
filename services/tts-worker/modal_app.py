"""The board TTS worker on a Modal L4: Libra-TTS speech + Qwen3-ForcedAligner word times (worker.py), as an authenticated web app.

  modal secret create explainer-tts-token TTS_WORKER_TOKEN=<random>     once
  modal deploy services/tts-worker/modal_app.py                          prints the URL for TTS_WORKER_URL

Models are baked into the image and loaded (and warmed: CUDA graphs captured) before the memory snapshot, so a cold
start restores a ready GPU process instead of loading weights. Containers scale to zero after 30 s idle.
"""
from pathlib import Path

import modal

HERE = Path(__file__).resolve().parent
LIBRA = "libra-tts[cuda] @ https://github.com/ekambrar100/Libra-TTS/archive/refs/heads/main.zip"


def download_models():
    import torchaudio
    from huggingface_hub import snapshot_download

    snapshot_download("Ekam/Libra-TTS")
    snapshot_download("Qwen/Qwen3-ForcedAligner-0.6B-hf")
    torchaudio.pipelines.MMS_FA.get_model(with_star=False)


image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg", "libsndfile1", "gcc")  # gcc: Triton builds its launcher for torch.compile
    .pip_install("torch==2.8.0", "torchaudio==2.8.0", LIBRA, "num2words==0.5.14", "numpy<2.4", "fastapi[standard]==0.115.12", "git+https://github.com/huggingface/transformers", "accelerate", "librosa", "soundfile")
    .run_function(download_models)
    .add_local_file(HERE.parent.parent / "engine" / "align.py", "/root/align.py")
    .add_local_file(HERE / "qalign.py", "/root/qalign.py")
    .add_local_file(HERE / "worker.py", "/root/worker.py")
)

app = modal.App("explainer-tts", image=image)


@app.cls(
    gpu="L4",
    enable_memory_snapshot=True,
    experimental_options={"enable_gpu_snapshot": True},
    scaledown_window=30,
    timeout=600,
    secrets=[modal.Secret.from_name("explainer-tts-token")],
)
@modal.concurrent(max_inputs=8)
class TTS:
    @modal.enter(snap=True)
    def load(self):
        from worker import Worker

        self.worker = Worker(backend="cuda")
        self.worker.warmup()

    @modal.asgi_app()
    def web(self):
        from worker import make_app

        return make_app(self.worker)
