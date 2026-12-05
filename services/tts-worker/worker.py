"""Board narration: Libra-TTS speech and Qwen3-ForcedAligner word times for one board, behind one HTTP endpoint.

  POST /synth-board  (Authorization: Bearer $TTS_WORKER_TOKEN)
    { "boardId": "s3", "beats": [{ "id": "b0", "text": "..." }, ...], "voice": "nina", "style": "warm", "lang": "en" }
  -> { "audioBase64": raw 24 kHz 16-bit mono PCM, "sampleRate": 24000, "duration": s, "voice": used,
       "beatTimestamps": [{ "id", "start", "end" }], "words": [[word, start, end], ...] }
  GET /health

The beats are read in one call (one performance, batched on the GPU) and aligned against their exact text, so the
words need no recognition. modal_app.py serves this on a Modal L4; `python worker.py` serves it on this machine
(ONNX Runtime on a CPU) for development.
"""
import base64
import hmac
import os
import threading
import time

import numpy as np

import align
import qalign

LANGS = {"en", "zh", "ja", "ko", "de", "fr", "es", "it", "pt", "ru", "ar", "hi", "pa", "bn", "ur", "id"}
BEAT_GAP = 0.3  # silence between beats, as Libra puts between utterances


class Worker:
    def __init__(self, backend="auto"):
        from libra_tts import LibraTTS
        self.tts = LibraTTS(backend=backend)
        qalign.load()
        # One GPU, CUDA graphs over shared buffers: requests take turns (a container still serves several at once,
        # without a cold start each).
        self.lock = threading.Lock()

    def warmup(self):
        self.synth_board({"beats": [{"id": "w", "text": "Warming up the voice."}]})

    def synth_board(self, req):
        beats = [b for b in req.get("beats") or [] if str(b.get("text", "")).strip()]
        if not beats:
            raise ValueError("no beats with text")
        lang = req.get("lang") or "en"
        if lang not in LANGS:
            raise ValueError(f"language {lang!r} is not supported by Libra-TTS")
        voice = str(req.get("voice") or "").lower()
        voice = voice if voice in self.tts.voices else self.tts.cfg.default_voice
        style = req.get("style") if req.get("style") in self.tts.styles else None
        t0 = time.time()
        with self.lock:
            parts, gap = [], np.zeros(int(BEAT_GAP * self.tts.sample_rate), np.float32)
            spans = []
            at = 0
            for b in beats:
                a = np.asarray(self.tts.synthesize(b["text"], voice=voice, lang=lang, style=style), dtype=np.float32)
                if a.ndim != 1:
                    raise ValueError(f"Libra returned audio of shape {a.shape}, not mono samples")
                spans.append((b.get("id"), at / self.tts.sample_rate, (at + len(a)) / self.tts.sample_rate))
                parts += [a, gap]
                at += len(a) + len(gap)
            audio = np.concatenate(parts[:-1])
            synth = time.time() - t0
            text = "\n".join(b["text"] for b in beats)
            t1 = time.time()
            try:
                if lang not in qalign.LANGS:
                    raise ValueError(f"{lang}: outside Qwen3-ForcedAligner languages")
                words = qalign.align(audio, text, self.tts.sample_rate, lang)
                used = "qwen3-fa"
            except Exception as e:
                print(f"qwen alignment failed ({e}); falling back to MMS_FA", flush=True)
                words = align.align(audio, text, self.tts.sample_rate)
                used = "mms-fa"
            if not words:
                raise ValueError("alignment returned no words")
            aligned = time.time() - t1
        pcm = (np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes()
        return {"boardId": req.get("boardId"), "voice": voice, "style": style, "sampleRate": self.tts.sample_rate,
                "duration": round(len(audio) / self.tts.sample_rate, 3), "audioBase64": base64.b64encode(pcm).decode(),
                "beatTimestamps": [{"id": i, "start": round(s, 3), "end": round(e, 3)} for i, s, e in spans],
                "words": words, "ms": {"synth": round(synth * 1000), "align": round(aligned * 1000), "aligner": used, "total": round((time.time() - t0) * 1000)}}


def make_app(worker):
    from fastapi import FastAPI, Header, HTTPException
    from fastapi.concurrency import run_in_threadpool

    token = os.environ.get("TTS_WORKER_TOKEN", "")
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/health")
    def health():
        return {"ok": True, "voices": worker.tts.voices, "styles": worker.tts.styles}

    @app.post("/synth-board")
    async def synth_board(req: dict, authorization: str = Header("")):
        if not token or not hmac.compare_digest(authorization.encode(), f"Bearer {token}".encode()):
            raise HTTPException(401, "bad token")
        try:
            return await run_in_threadpool(worker.synth_board, req)
        except ValueError as e:
            raise HTTPException(400, str(e))

    return app


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(make_app(Worker()), host="127.0.0.1", port=int(os.environ.get("PORT", 8790)))
