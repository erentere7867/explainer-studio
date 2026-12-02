"""Word timestamps for a narration whose words we already know: CTC forced alignment with MMS_FA (torchaudio).

  python3 -I engine/align.py <file.pcm> < transcript.txt   -> JSON [[word, start, end], ...]
  python3 -I engine/align.py --serve                       one JSON line {"pcm": path, "text": transcript} per line on
                                                           stdin, one JSON line of words per line on stdout

Input is the raw 24 kHz 16-bit mono PCM the TTS returned. The script is aligned word by word instead of being
transcribed, so chemistry and maths terms are never misheard: numbers are aligned as the words they are read as
("4.12" -> "four point one two"), and a word with nothing alignable ("=", "→") is left out (the engine times it from
its neighbours). The Modal GPU worker (services/tts-worker) uses the same functions.
"""
import json
import re
import sys
import unicodedata

import numpy as np
import torch
import torchaudio
from num2words import num2words

RATE_IN = 24000
_model = _dictionary = None
_device = "cpu"


def load(device=None):
    """Loads MMS_FA once (about 1.2 GB, cached by torch hub)."""
    global _model, _dictionary, _device
    if _model is None:
        _device = device or ("cuda" if torch.cuda.is_available() else "cpu")
        bundle = torchaudio.pipelines.MMS_FA
        _model = bundle.get_model(with_star=False).to(_device).eval()
        _dictionary = bundle.get_dict(star=None)
    return _model


def _number(tok):
    tok = tok.replace(",", "")
    try:
        return num2words(float(tok) if "." in tok else int(tok)).replace("-", " ")
    except (ValueError, OverflowError):
        return " ".join(num2words(int(d)) for d in tok if d.isdigit())


def romanize(word):
    """The letters MMS_FA aligns for one script word: lowercase a-z and ', with numbers spelled out."""
    s = re.sub(r"\d[\d,]*(?:\.\d+)?", lambda m: f" {_number(m.group())} ", word)
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return [w for w in (re.sub(r"[^a-z']", "", p) for p in re.split(r"[\s\-/]+", s)) if w.strip("'")]


def align(audio, text, rate=RATE_IN):
    """audio: float32 mono samples at `rate`; text: the exact script. Returns [[word, start, end], ...] in seconds."""
    model = load()
    words = text.split()
    pieces = [(i, p) for i, w in enumerate(words) for p in romanize(w)]
    if not pieces:
        return []
    wav = torch.from_numpy(np.ascontiguousarray(audio, dtype=np.float32)).unsqueeze(0)
    wav = torchaudio.functional.resample(wav, rate, 16000).to(_device)
    with torch.inference_mode():
        emission, _ = model(wav)
    tokens = [_dictionary[c] for _, p in pieces for c in p]
    if emission.size(1) < len(tokens):  # far too little audio for the script: nothing sensible to align
        return []
    labels, scores = torchaudio.functional.forced_align(emission, torch.tensor([tokens], dtype=torch.int32, device=_device), blank=0)
    spans = torchaudio.functional.merge_tokens(labels[0], scores[0].exp())
    sec = wav.size(1) / emission.size(1) / 16000
    out, k = {}, 0
    for i, p in pieces:
        first, last = spans[k], spans[k + len(p) - 1]
        k += len(p)
        s, e = out.get(i, (first.start * sec, None))[0], (last.end) * sec
        out[i] = (s, e)
    return [[words[i], round(s, 3), round(e, 3)] for i, (s, e) in sorted(out.items())]


def pcm_file(path):
    return np.fromfile(path, dtype="<i2").astype(np.float32) / 32768


if __name__ == "__main__":
    # Only results go to stdout, which the engine reads as JSON: anything a library prints (the model download on
    # first use, warnings) goes to stderr instead.
    out, sys.stdout = sys.stdout, sys.stderr

    def reply(words):
        out.write(json.dumps(words) + "\n")
        out.flush()

    if sys.argv[1] == "--serve":
        for line in sys.stdin:
            req = json.loads(line)
            reply(align(pcm_file(req["pcm"]), req["text"]))
    else:
        reply(align(pcm_file(sys.argv[1]), sys.stdin.read()))
