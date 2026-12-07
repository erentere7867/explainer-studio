"""Board narration: Libra-TTS speech and Qwen3-ForcedAligner word times for one board, behind one HTTP endpoint.

  POST /synth-board  (Authorization: Bearer $TTS_WORKER_TOKEN)
    { "boardId": "s3", "beats": [{ "id": "b0", "text": "..." }, ...], "voice": "nina", "style": "warm", "lang": "en" }
  POST /synth-batch  (Authorization: Bearer $TTS_WORKER_TOKEN)
    { "boards": [ { "boardId": "s3", "beats": [...], ... }, ... ] }
  -> { "audioBase64": raw 24 kHz 16-bit mono PCM (or compressed OGG/FLAC), "sampleRate": 24000, "duration": s, "voice": used,
       "beatTimestamps": [{ "id", "start", "end" }], "words": [[word, start, end], ...] }
  GET /health

The beats are read in one call (one performance, batched on the GPU) and aligned against their exact text, so the
words need no recognition. modal_app.py serves this on a Modal L4; `python worker.py` serves it on this machine
(ONNX Runtime on a CPU) for development.
"""
import base64
from concurrent.futures import ThreadPoolExecutor
import hmac
import io
import os
import threading
import time

import numpy as np

import align
import qalign

LANGS = {"en", "zh", "ja", "ko", "de", "fr", "es", "it", "pt", "ru", "ar", "hi", "pa", "bn", "ur", "id"}
BEAT_GAP = 0.3  # silence between beats, as Libra puts between utterances


def _encode_audio(audio, sr, fmt):
    """Encode float32 mono audio to compressed OGG/FLAC when requested, falling back cleanly to raw s16le PCM."""
    want = str(fmt or "pcm").lower()
    if want in ("ogg", "flac"):
        import soundfile as sf
        order = [("ogg", "OGG", "VORBIS"), ("flac", "FLAC", "PCM_16")] if want == "ogg" else [("flac", "FLAC", "PCM_16")]
        for tag, sf_fmt, subtype in order:
            try:
                buf = io.BytesIO()
                sf.write(buf, audio, sr, format=sf_fmt, subtype=subtype)
                return tag, buf.getvalue()
            except Exception as e:
                print(f"audio encode {tag} failed ({e}); falling back", flush=True)
    pcm = (np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes()
    return "pcm", pcm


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

    def _parse_req(self, req):
        beats = [b for b in req.get("beats") or [] if str(b.get("text", "")).strip()]
        if not beats:
            raise ValueError("no beats with text")
        lang = req.get("lang") or "en"
        if lang not in LANGS:
            raise ValueError(f"language {lang!r} is not supported by Libra-TTS")
        voice = str(req.get("voice") or "").lower()
        voice = voice if voice in self.tts.voices else self.tts.cfg.default_voice
        style = req.get("style") if req.get("style") in self.tts.styles else None
        return beats, lang, voice, style

    def _synth_texts(self, texts, voice, lang, style):
        """Synthesize utterances using batched GPU generation when supported by libra_tts."""
        if not texts:
            return []
        if hasattr(self.tts, "synthesize_batch"):
            wavs = self.tts.synthesize_batch(texts, voice=voice, lang=lang, style=style)
        else:
            wavs = [self.tts.synthesize(t, voice=voice, lang=lang, style=style) for t in texts]
        out = []
        for a in wavs:
            arr = np.asarray(a, dtype=np.float32)
            if arr.ndim != 1:
                raise ValueError(f"Libra returned audio of shape {arr.shape}, not mono samples")
            out.append(arr)
        return out

    def _assemble_and_align(self, beats, wavs, lang):
        sr = self.tts.sample_rate
        parts, gap = [], np.zeros(int(BEAT_GAP * sr), np.float32)
        spans, at = [], 0
        for b, a in zip(beats, wavs):
            spans.append((b.get("id"), at / sr, (at + len(a)) / sr))
            parts += [a, gap]
            at += len(a) + len(gap)
        audio = np.concatenate(parts[:-1])
        text = "\n".join(b["text"] for b in beats)
        t1 = time.time()
        try:
            if lang not in qalign.LANGS:
                raise ValueError(f"{lang}: outside Qwen3-ForcedAligner languages")
            words = qalign.align(audio, text, sr, lang)
            used = "qwen3-fa"
        except Exception as e:
            print(f"qwen alignment failed ({e}); falling back to MMS_FA", flush=True)
            words = align.align(audio, text, sr)
            used = "mms-fa"
        if not words:
            raise ValueError("alignment returned no words")
        return audio, spans, words, used, time.time() - t1

    def _pack_board(self, req, voice, style, audio, spans, words, used, synth_s, align_s, t0):
        sr = self.tts.sample_rate
        used_fmt, encoded = _encode_audio(audio, sr, req.get("format"))
        return {"boardId": req.get("boardId"), "voice": voice, "style": style, "sampleRate": sr,
                "duration": round(len(audio) / sr, 3), "audioFormat": used_fmt,
                "audioBase64": base64.b64encode(encoded).decode(),
                "beatTimestamps": [{"id": i, "start": round(s, 3), "end": round(e, 3)} for i, s, e in spans],
                "words": words, "ms": {"synth": round(synth_s * 1000), "align": round(align_s * 1000), "aligner": used, "total": round((time.time() - t0) * 1000)}}

    def synth_board(self, req):
        beats, lang, voice, style = self._parse_req(req)
        t0 = time.time()
        with self.lock:
            wavs = self._synth_texts([b["text"] for b in beats], voice, lang, style)
            synth = time.time() - t0
            audio, spans, words, used, aligned = self._assemble_and_align(beats, wavs, lang)
        return self._pack_board(req, voice, style, audio, spans, words, used, synth, aligned, t0)

    def synth_batch(self, req):
        """Synthesize and align a batch of boards in one GPU lock acquisition, encoding compressed audio afterward."""
        items = req.get("boards") or []
        if not isinstance(items, list) or not items:
            raise ValueError("boards list required")
        t0 = time.time()
        parsed = [self._parse_req(item) for item in items]
        groups = {}
        for idx, (beats, lang, voice, style) in enumerate(parsed):
            groups.setdefault((voice, lang, style), []).append(idx)
        raw = [None] * len(items)
        with self.lock:
            for (voice, lang, style), idxs in groups.items():
                texts = [b["text"] for i in idxs for b in parsed[i][0]]
                ts = time.time()
                wavs = self._synth_texts(texts, voice, lang, style)
                synth_s = (time.time() - ts) / len(idxs)
                pos = 0
                for i in idxs:
                    beats = parsed[i][0]
                    bw = wavs[pos:pos + len(beats)]
                    pos += len(beats)
                    audio, spans, words, used, align_s = self._assemble_and_align(beats, bw, lang)
                    raw[i] = (items[i], voice, style, audio, spans, words, used, synth_s, align_s)
        # Encode OGG/FLAC in parallel across CPU cores (libsndfile releases the GIL).
        if len(raw) > 1:
            with ThreadPoolExecutor(max_workers=min(4, len(raw))) as pool:
                boards = list(pool.map(lambda row: self._pack_board(*row, t0), raw))
        else:
            boards = [self._pack_board(*raw[0], t0)]
        return {"boards": boards, "ms": {"total": round((time.time() - t0) * 1000)}}


def make_app(worker):
    from fastapi import FastAPI, Header, HTTPException
    from fastapi.concurrency import run_in_threadpool

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    def _auth(authorization):
        token = os.environ.get("TTS_WORKER_TOKEN", "")
        if not token or not hmac.compare_digest(authorization.encode(), f"Bearer {token}".encode()):
            raise HTTPException(401, "bad token")

    @app.get("/health")
    def health():
        return {"ok": True, "voices": worker.tts.voices, "styles": worker.tts.styles}

    @app.post("/synth-board")
    async def synth_board(req: dict, authorization: str = Header("")):
        _auth(authorization)
        try:
            return await run_in_threadpool(worker.synth_board, req)
        except ValueError as e:
            raise HTTPException(400, str(e))

    @app.post("/synth-batch")
    async def synth_batch(req: dict, authorization: str = Header("")):
        _auth(authorization)
        try:
            return await run_in_threadpool(worker.synth_batch, req)
        except ValueError as e:
            raise HTTPException(400, str(e))

    return app


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(make_app(Worker()), host="127.0.0.1", port=int(os.environ.get("PORT", 8790)))
