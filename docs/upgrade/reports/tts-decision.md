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

## 2026-12-04 UPDATE — worker LIVE and wired
- Colab L4 worker running: URL+TOKEN now in .env (TTS_PROVIDER=modal, TTS_WORKER_URL, TTS_WORKER_TOKEN). Colab session is the user's — it WILL die within hours; for a new session re-run the notebook and update the 2 env vars.
- Probe measured end-to-end through tunnel: synth 3527ms + align 192ms (qwen3-fa!) for a 10.86s two-beat board, words correct. vs MMS_FA 15-20s CPU. ALIGNMENT BOTTLENECK DELETED, confirmed in production conditions.
- CPU correctness test also passed: 50 words monotonic, plausible boundaries, 6.2s per 15.9s clip even on 4-core CPU (3x faster than MMS already, GPU is ~100x).
- qalign word-mapping logic verified offline (multi-piece numbers span correctly).
- Commits: 5361bb6 qwen aligner integration + notebook; follow-up fix for tunnel DNS race (gaierror retry).
- NEXT: cold-lesson measurement with libra narration. Server: port 8823, APP_DATA=/tmp/e2e-libra (started fresh). Drive a novel question through UI or playwright harness (earlier harness in repo tests — search "playwright" or measure scripts), extract board-ready times vs baseline 44.4s/178s. ALSO VERIFY: voice quality by ear vs gemini; synth 3.5s/board x 9 boards is now the critical path — consider parallelizing board synth or streaming.
