"""Word timestamps from Qwen3-ForcedAligner-0.6B: one non-autoregressive pass, no decoding loop.

Drop-in replacement for align.py (MMS_FA) inside the GPU worker — same load()/align(audio, text, rate)
contract, same [[word, start, end], ...] output. 11 languages (English, Chinese, Cantonese, French, German,
Italian, Japanese, Korean, Portuguese, Russian, Spanish); the worker keeps MMS_FA for the rest.

Numbers are spelled out exactly as spoken ("4.12" -> "four point one two") with align.romanize, and because
the aligner's English tokenization is whitespace-based, feeding it the romanized pieces themselves makes the
mapping back to script words exact: piece i of the input is word i of the output.
"""
import numpy as np
import torch
import torchaudio

from align import romanize  # same number-spelling the TTS voice actually performs

LANGS = {"en": "English", "zh": "Chinese", "yue": "Cantonese", "fr": "French", "de": "German",
         "it": "Italian", "ja": "Japanese", "ko": "Korean", "pt": "Portuguese", "ru": "Russian",
         "es": "Spanish"}

MODEL_ID = "Qwen/Qwen3-ForcedAligner-0.6B-hf"
RATE = 16000
_model = _processor = None
_device = "cpu"
_resamplers = {}


def _resample(wav, rate):
    if rate == RATE:
        return wav
    rs = _resamplers.get(rate)
    if rs is None:
        rs = torchaudio.transforms.Resample(orig_freq=rate, new_freq=RATE)
        _resamplers[rate] = rs
    return rs(wav)


def load(device=None):
    global _model, _processor, _device
    if _model is None:
        from transformers import AutoModelForTokenClassification, AutoProcessor
        _device = device or ("cuda" if torch.cuda.is_available() else "cpu")
        _processor = AutoProcessor.from_pretrained(MODEL_ID)
        dtype = torch.bfloat16 if _device == "cuda" else torch.float32
        _model = AutoModelForTokenClassification.from_pretrained(MODEL_ID, dtype=dtype).to(_device).eval()
    return _model


def align(audio, text, rate=24000, lang="en"):
    """audio: float32 mono samples at `rate`; text: the exact script. Returns [[word, start, end], ...]."""
    words = text.split()
    pieces = [(i, p) for i, w in enumerate(words) for p in romanize(w)]
    if not pieces:
        return []
    spoken = " ".join(p for _, p in pieces)
    wav = torch.from_numpy(np.ascontiguousarray(audio, dtype=np.float32)).unsqueeze(0)
    wav = _resample(wav, rate).squeeze(0).numpy()

    model = load()
    inputs, word_lists = _processor.prepare_forced_aligner_inputs(
        audio=wav, transcript=spoken, language=LANGS.get(lang, "English"))
    inputs = inputs.to(_device, model.dtype)
    with torch.inference_mode():
        outputs = model(**inputs)
    stamps = _processor.decode_forced_alignment(
        logits=outputs.logits, input_ids=inputs["input_ids"], word_lists=word_lists,
        timestamp_token_id=model.config.timestamp_token_id)[0]

    if len(stamps) != len(pieces):
        # The aligner tokenized differently than the whitespace pieces we fed it. Falling back to a proportional
        # mapping would invent timings, so refuse: the caller falls back to MMS_FA rather than trusting these.
        raise ValueError(f"aligner word count {len(stamps)} != pieces {len(pieces)}")

    out = {}
    for (i, _), item in zip(pieces, stamps):
        s, e = float(item["start_time"]), float(item["end_time"])
        prev = out.get(i)
        out[i] = (s if prev is None else min(prev[0], s), e)
    return [[words[i], round(s, 3), round(e, 3)] for i, (s, e) in sorted(out.items())]
