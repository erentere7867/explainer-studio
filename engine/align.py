"""Word timestamps for a narration: python3 -I engine/align.py <file.pcm> -> JSON [[word, start, end], ...].

The board is timed from these, so a sentence appears when the narrator actually starts saying it. Input is the raw
24 kHz 16-bit mono PCM the TTS returned; Whisper wants 16 kHz, so ffmpeg resamples it (plain decimation garbled words
in a test: "chemistry exam" came back as "tennis-free game").
"""
import json
import os
import subprocess
import sys

import numpy as np
from faster_whisper import WhisperModel

raw = subprocess.run(["ffmpeg", "-v", "error", "-f", "s16le", "-ar", "24000", "-ac", "1", "-i", sys.argv[1],
                      "-ar", "16000", "-f", "s16le", "-"], capture_output=True, check=True).stdout
audio = np.frombuffer(raw, np.int16).astype(np.float32) / 32768
# base.en heard the script as well as small.en on a 10-minute lesson (91.1% vs 90.3% of words) in a quarter of the time
# (35 s vs 132 s on 4 cores): the words only need lining up with a script we already know. ALIGN_MODEL overrides it.
name = os.environ.get("ALIGN_MODEL", "base.en")
model = WhisperModel(name, device="cpu", compute_type="int8")
segments, _ = model.transcribe(audio, word_timestamps=True, beam_size=1 if name != "small.en" else 5, condition_on_previous_text=False)
print(json.dumps([[w.word.strip(), round(w.start, 3), round(w.end, 3)] for s in segments for w in s.words]))
