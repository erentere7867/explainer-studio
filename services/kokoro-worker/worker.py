"""Kokoro narration on this machine's CPU, speaking the same protocol as services/tts-worker.

  POST /synth-board  { "boardId", "beats": [{ "id", "text" }], "voice", "lang" }
    -> { "audioFormat": "pcm", "audioBase64" (16-bit mono), "sampleRate", "duration",
         "beatTimestamps": [{ "id", "start", "end" }], "words": [[word, start, end], ...] }
  GET  /health

The word times are Kokoro's own (the duration it gave each token), so nothing is recognised afterwards.

  python3 -m venv venv && venv/bin/pip install "kokoro>=0.9.4"
  KOKORO_WORKER_TOKEN=... venv/bin/python worker.py         # 127.0.0.1:8791 (PORT)

The app uses it when the narration model is "kokoro" (APP_TTS_MODEL=kokoro, KOKORO_WORKER_URL, KOKORO_WORKER_TOKEN).
"""
import base64
import hmac
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np

RATE = 24000
BEAT_GAP = 0.3  # silence between beats, as the Libra worker leaves
VOICES = ("af_heart", "af_bella", "af_nicole", "am_michael", "am_fenrir", "am_puck", "bf_emma", "bm_george", "bm_fable")
DEFAULT_VOICE = os.environ.get("KOKORO_VOICE", "af_heart")


def words_of(tokens, offset):
    """Kokoro's tokens (words and punctuation, each with whether a space follows) as [[word, start, end], ...]."""
    words, text, start, end = [], "", None, None
    for t in tokens:
        text += t.text
        if t.start_ts is not None:
            start = t.start_ts if start is None else start
            end = t.end_ts if t.end_ts is not None else end
        if t.whitespace:
            if text.strip() and start is not None:
                words.append([text.strip(), round(offset + start, 3), round(offset + (end or start), 3)])
            text, start, end = "", None, None
    if text.strip() and start is not None:
        words.append([text.strip(), round(offset + start, 3), round(offset + (end or start), 3)])
    return words


class Worker:
    def __init__(self):
        from kokoro import KPipeline
        self.pipes = {c: KPipeline(lang_code=c, repo_id="hexgrad/Kokoro-82M") for c in ("a", "b")}
        self.lock = threading.Lock()  # one CPU: requests take turns
        self.synth_board({"beats": [{"id": "w", "text": "Warming up the voice."}]})

    def synth_board(self, req):
        beats = [b for b in req.get("beats") or [] if str(b.get("text", "")).strip()]
        if not beats:
            raise ValueError("no beats with text")
        if (req.get("lang") or "en") != "en":
            raise ValueError("this worker narrates English only")
        voice = req.get("voice") if req.get("voice") in VOICES else DEFAULT_VOICE
        t0 = time.time()
        parts, spans, words, at = [], [], [], 0
        gap = np.zeros(int(BEAT_GAP * RATE), np.float32)
        with self.lock:
            for b in beats:
                start = at
                # Kokoro splits a long text into chunks itself; each chunk's token times start at zero.
                for r in self.pipes[voice[0]](b["text"], voice=voice, speed=1):
                    if r.audio is None:
                        continue
                    audio = r.audio.detach().cpu().numpy().astype(np.float32)
                    words += words_of(r.tokens or [], at / RATE)
                    parts.append(audio)
                    at += len(audio)
                spans.append({"id": b.get("id"), "start": round(start / RATE, 3), "end": round(at / RATE, 3)})
                parts.append(gap)
                at += len(gap)
        audio = np.concatenate(parts[:-1])
        if not words:
            raise ValueError("Kokoro returned no word times")
        pcm = (np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes()
        return {"boardId": req.get("boardId"), "voice": voice, "sampleRate": RATE, "duration": round(len(audio) / RATE, 3),
                "audioFormat": "pcm", "audioBase64": base64.b64encode(pcm).decode(), "beatTimestamps": spans,
                "words": words, "ms": {"synth": round((time.time() - t0) * 1000), "align": 0, "aligner": "kokoro",
                                       "total": round((time.time() - t0) * 1000)}}


def make_handler(worker):
    token = os.environ.get("KOKORO_WORKER_TOKEN", "")

    class Handler(BaseHTTPRequestHandler):
        def _send(self, status, body):
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            self._send(200, {"ok": True, "voices": VOICES}) if self.path == "/health" else self._send(404, {"error": "not found"})

        def do_POST(self):
            if self.path != "/synth-board":
                return self._send(404, {"error": "not found"})
            given = self.headers.get("Authorization", "")
            if not token or not hmac.compare_digest(given.encode(), f"Bearer {token}".encode()):
                return self._send(401, {"error": "bad token"})
            try:
                req = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
                self._send(200, worker.synth_board(req))
            except ValueError as e:
                self._send(400, {"error": str(e)})
            except Exception as e:  # a failed synthesis is the engine's to retry
                self._send(500, {"error": str(e)})

        def log_message(self, *a):
            pass

    return Handler


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8791))
    server = ThreadingHTTPServer(("127.0.0.1", port), make_handler(Worker()))
    print(f"kokoro worker on 127.0.0.1:{port}", flush=True)
    server.serve_forever()
