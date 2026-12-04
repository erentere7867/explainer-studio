# TTS + alignment decision (2026-12-04, in progress)

## Cold baseline measured (Gemini TTS + CPU MMS_FA alignment, teach style, real TTS)
- first board playable 44.4 s, all 9 boards ready 178 s, done 184 s
- cost $0.133 total: model $0.089 (planner teach $0.048 + 2 board repairs $0.019 + solver pair $0.022), TTS $0.045 (3418 chars)
- TTS synthesis is FAST (~3 s/clip) — bottleneck is CPU alignment (~15-20 s/board) + lazy aligner startup (~8 s torch/MMS load after first clip)

## Decisions
- TTS: LibraTTS 0.3B on GPU (user decided). 72x realtime long-text on RTX3090, Apache 2.0, 16 lang, 8 voices. No native timestamps (autoregressive codec LM — verified from source).
- Alignment: Qwen3-ForcedAligner-0.6B (Apache 2.0) replacing MMS_FA. Single non-autoregressive forward pass, 80ms resolution, 11 languages incl English. Literature: 15 s audio in ~10-70 ms GPU.
- Worker design: services/tts-worker (modal_app.py exists, L4 + memory snapshot, scale-to-zero 30 s). Update worker.py: Libra synth + Qwen3-FA instead of engine/align.py MMS_FA. Response shape unchanged (audioBase64 + words [[w,s,e]] + beatTimestamps).
- Beats are synthesized separately in the worker, so beat boundaries are exact by construction; alignment only refines within-beat karaoke timing.
- Fallback plan if Libra quality disappoints: pocket-tts-timestamped 1.4.0 (MIT) — measured on this VPS CPU: RTF 0.62x warm (22.7 s audio in 14.1 s), model load 4.5 s warm/128 s cold-download, voice catalog 27 voices no auth. Sample at /tmp/pocket-sample.wav, words /tmp/pocket-words.json.

## Test state
- /tmp/ttstest venv: torch 2.8.0 CPU, pocket-tts-timestamped, transformers (git), accelerate, librosa, soundfile
- /tmp/align-test.wav: 15.94 s 16kHz clip (Gemini voice) with known transcript (physics incline text, in /tmp/qwen_align_test.py)
- /tmp/qwen_align_test.py: Qwen3-FA CPU correctness+timing test — RUNNING when written
- test venv for the app itself untouched; .venv is production

## Colab plan
- User has Colab L4s. Need: notebook that installs libra-tts[cuda] + qwen3-fa, runs services/tts-worker/worker.py, exposes via tunnel, prints URL+token. Then point TTS_WORKER_URL/TOKEN at it and rerun cold measurement.
- Production after proof: Modal (modal_app.py already written). Colab is NOT production-viable (sessions die, ToS).

## Env/config fixes already done this session
- commit a28894a: quiz/review cap-truncation fix (never parse capped JSON, retry 2x cap, effort low for quiz/review/change gen)
- .env unpinned: APP_SOLVER/PLANNER/READ_LLM/TUTOR gemini no-effort-suffix, BOARD_LLM keeps #none
- cold lesson job: /tmp/e2e-cold ab5ba32164ac, server pid on port 8822 (APP_DATA=/tmp/e2e-cold)
