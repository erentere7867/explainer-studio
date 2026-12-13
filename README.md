# Explainer Studio

An all-in-one STEM studying platform built around **verified, narrated board lessons**, an interactive **board-aware tutor**, a **study assistant**, **courses & exam tracking**, **persistent student memory**, **exam cheat sheets**, and **spaced-repetition daily review**.

Every numeric step in a lesson, tutor reply, or practice quiz is computed by sandboxed Python (`sympy`/`numpy`) and verified against the question or derived expressions before it reaches the student.

## Setup

```bash
npm install                     # KaTeX, three.js, perfect-freehand, fonts, playwright
export DEEPSEEK_API_KEY=...     # Default LLM stage (DeepSeek V4.1 Flash)
# Recommended GPU narration (Modal L4: Libra-TTS + Qwen3-ForcedAligner-0.6B):
#   export TTS_PROVIDER=modal TTS_WORKER_URL=... TTS_WORKER_TOKEN=...
# CPU narration alternative (Kokoro-82M):
#   export APP_TTS_MODEL=kokoro KOKORO_WORKER_URL=http://127.0.0.1:8791 KOKORO_WORKER_TOKEN=...
# Gemini TTS fallback:
#   export GEMINI_API_KEY=...
# System tools needed for full builds/renders: ffmpeg, poppler-utils (pdftoppm), bubblewrap, Chromium
```

## Commands

```bash
# Run the web app (sign-in with an emailed code; with no APP_MAIL the code is printed to the log; first free port from 8788)
APP_OWNER_EMAIL='you@example.com' DEEPSEEK_API_KEY='...' node app/server.mjs

# Deploy on Debian/Ubuntu VPS
APP_OWNER_EMAIL='you@example.com' DEEPSEEK_API_KEY='...' bash deploy/vps.sh

# Engine CLI
node engine/cli.mjs live     lessons/<lesson> --only q01 --check   # streamed live.html + board snapshots
node engine/cli.mjs solve    lessons/<lesson> --only q01           # solve and verify (shared cache)
node engine/cli.mjs check    lessons/<lesson> --only q01           # narrate + build + board screenshots
node engine/cli.mjs render   lessons/<lesson> --only q01           # render video.mp4
node engine/cli.mjs preview  lessons/<lesson>                      # preview built pages in Chromium
node engine/cli.mjs validate lessons/<lesson>                      # validate JSON plans (offline)

# Benchmark (real model, fake narration, fresh caches; see docs/OVERHAUL.md)
node --env-file=.env engine/ai/bench.mjs --json after.json         # time to first board, calls, tokens, cost, repairs
node engine/ai/bench.mjs --compare before.json after.json          # side by side

# Verification & schema export
npm test                                                           # plan + AI + app selftests
npm run schema                                                     # regenerate engine/plan/plan.schema.json
npm run validate lessons/kim101e-plan                              # validate reference lesson plan
```

## Platform Features

- **Today & Three Looks** (`app/public/js/today.js`, `app/public/js/sheets.js`, `app/public/css/app.css`): the home page opens on today's plan and why (nearest exam, shakiest idea, due reviews, course-plan steps), with the exam countdown, the course's idea map and the lesson to resume. Settings › Style switches the whole app between Studio (default, light or dark), Board (pure black with the lesson boards' inks) and Lab (graph paper, monospaced figures); lessons themselves look the same in every style.
- **Courses & Multi-Exam Schedules** (`app/memory.mjs`, `engine/ai/course.mjs`, `app/public/js/courses.js`): organize uploads and topic lessons by course, auto-file uploads, track multiple upcoming exams per course, and see per-course mastery and due reviews.
- **Study Assistant** (`app/agent.mjs`, `app/threads.mjs`, `engine/ai/agent.mjs`, `app/routes/agent.mjs`, `app/public/js/agent.js`): ongoing NDJSON-streaming conversation with 15 tools (manage courses/exams, start topic lessons, find/open lessons, inspect memory/preferences, check due concepts, launch drills) persisted per user.
- **Persistent Student Memory & Onboarding** (`app/memory.mjs`, `app/routes/memory.mjs`, `app/public/js/memory.js`): first-run onboarding (`#/welcome`) and editable profile (`#/memory`) storing study level, major, pace, order, tutor language, courses, and standing preferences injected into lessons, tutor, and assistant.
- **Live Streaming Question & Topic Lessons** (`engine/ai/live.mjs`, `engine/ai/topic.mjs`, `engine/ai/solve.mjs`, `app/jobs/`): upload a photo, scan, PDF, or text—or name a topic to learn from zero. Lessons stream JSONL boards over SSE (`/api/events`, `/lesson/.../live.events`) so board 1 plays while later boards are written, validated, repaired, and narrated.
- **Board-Aware Tutor & Apple Pencil Ink** (`engine/ai/tutor.mjs`, `app/routes/tutor.mjs`, `app/public/js/tutor.js`, `app/public/js/board.js`, `app/public/js/ink.js`, `app/public/js/ink-erase.js`): Pencil always writes on the 1920×1080 board (pen, highlighter, stroke/precise eraser, undo); loop to circle-and-ask; upload photos of handwritten paper work for step-by-step grading (`<verdict>`, `<seek>`); toggle Direct vs. Guided mode; tutor streams animated SVG marks (`<circle>`, `<underline>`, `<arrow>`, `<tick>`, `<cross>`, `<note>`) and verified `<calc>` numbers.
- **Mid-Lesson Detours, Slower Versions & Printable Study Sheets** (`engine/ai/change.mjs`, `app/public/js/lesson.js`, `app/public/js/sheet.js`): generate "Another way" or "Slower" boards on demand without mutating the original lesson; print or save boards with ink and tutor explanations as a PDF (`#/s/<job>/<part>`).
- **Exam Cheat Sheets** (`app/routes/jobs.mjs`, `app/public/js/cheat.js`): aggregate key sentences, verified answers, core formulas, constants, common traps, and readiness estimates across an upload (`#/cheat/<job>`), with Markdown copy and print layout.
- **Spaced-Repetition Daily Review, Mistake Radar & Question Bank** (`app/learner.mjs`, `app/quiz-service.mjs`, `engine/ai/quiz.mjs`, `app/routes/learning.mjs`, `app/public/js/review.js`, `app/public/js/quiz.js`): tracks per-concept mastery and due dates from lessons, tutor interactions, work checks, and quizzes; groups recurring computed mistakes into a Mistake Radar; serves `$0.00` parameterized question-bank variants with fresh Python-verified numbers and named mistake diagnostics.
- **Multi-User Auth, Plans, Caching & Cost Metering** (`app/auth.mjs`, `app/plans.mjs`, `app/ledger.mjs`, `app/db.mjs`, `engine/ai/prices.mjs`): owner passcode + student email/password accounts with SQLite WAL persistence, per-user isolation, fuzzy lesson caching, shared verified solution cache, and daily spend caps.

## Architecture & Module Map

| Path | Responsibility |
|---|---|
| `engine/dsl.mjs` | Scene/beat/block/op authoring DSL (`text`, `math`, `table`, `options`, `svg`, `mol`, `pause`). |
| `engine/plan/` | JSON plan schema (`schema.mjs`, `plan.schema.json`), parameterised SVG components (`components.mjs`), coercion/normalization/auto-fix/cue-recovery (`coerce-text.mjs`, `normalize.mjs`, `fix.mjs`, `cue-recovery.mjs`), numeric provenance (`numbers.mjs`), validator (`validate.mjs`), compiler (`compile.mjs`). |
| `engine/shared/` | Shared filesystem, speech/TTS normalization, text/HTML escaping, and unit-parsing helpers. |
| `engine/ai/` | Model provider (`provider.mjs`), pricing (`prices.mjs`), Bubblewrap/Docker Python sandbox (`python.mjs`), extraction (`extract.mjs`), adaptive solver (`solve.mjs`, `solver-prompts.mjs`), lesson pipeline (`live.mjs`: per-board gating, narration, publishing) with its model steps (`writer.mjs`, `prompts.mjs`), board content check (`check.mjs`), deterministic opening and answer boards (`question-board.mjs`), topic designer (`topic.mjs`), course matcher (`course.mjs`), study agent (`agent.mjs`), tutor (`tutor.mjs`), lesson changes (`change.mjs`), parameterized quiz engine (`quiz.mjs`). |
| `engine/build.mjs`, `engine/tts.mjs`, `engine/runtime.js`, `engine/render.mjs`, `engine/settings.mjs`, `engine/events.mjs` | Timeline builder, Modal/Kokoro/Gemini TTS + alignment cache, browser playback runtime, Chromium/ffmpeg renderer, settings registry, structured CLI event protocol. |
| `app/server.mjs`, `app/config.mjs`, `app/http.mjs`, `app/sse.mjs` | HTTP server, env config, request/response/NDJSON/SSE helpers, per-user event hub. |
| `app/db.mjs`, `app/sqlite.mjs`, `app/auth.mjs`, `app/entitlements.mjs`, `app/billing.mjs`, `app/ledger.mjs` | SQLite WAL database (`app-data/app.sqlite`), passwordless sign-in and sessions, plans and their limits, subscriptions from any provider, lessons in the making and upload limits. |
| `app/jobs.mjs`, `app/jobs/{runner,live,media}.mjs`, `app/state.mjs`, `app/stub-engine.mjs` | Job lifecycle, subprocess lanes & watchdog, live SSE feed, media covers/snapshots, event-to-state reducer, offline test stub. |
| `app/agent.mjs`, `app/threads.mjs`, `app/memory.mjs`, `app/learner.mjs`, `app/quiz-service.mjs`, `app/reminders.mjs`, `app/push.mjs` | Study assistant tool runner, thread store, student profile/courses/exams/preferences, mastery & spaced-repetition engine, shared quiz/bank/grading service, study reminders (one-off or repeating, kept at their local time) and their Web Push notifications. |
| `app/routes/` | Modular route handlers: `auth`, `account`, `jobs`, `lessons`, `tutor`, `learning`, `memory`, `agent`, `reminders`, `media`. |
| `app/public/` | Zero-framework ES module client (`js/main.js`, `dom.js`, `store.js`, `reply.js`, `top.js`, `sheets.js`, `home.js`, `today.js`, `ask.js`, `courses.js`, `agent.js`, `memory.js`, `lesson.js`, `board.js`, `ink.js`, `ink-erase.js`, `tutor.js`, `quiz.js`, `review.js`, `cheat.js`, `sheet.js`) and design tokens with the Studio, Board and Lab looks (`css/app.css`). |
| `services/` | `tts-worker/` (Modal L4 Libra-TTS + Qwen3-ForcedAligner), `kokoro-worker/` (CPU Kokoro-82M), `python-sandbox/` (Docker image). |
| `lessons/kim101e-plan/`, `evals/`, `bench/` | Reference validated lesson plan, evaluation fixtures, and the student-view benchmark (`node --env-file=.env bench/run.mjs --features`: an isolated server, the browser's live stream, every main flow with a verdict). |

## Key Environment Variables

- **Models**: `APP_SOLVER`, `APP_PLANNER`, `APP_TUTOR`, `APP_EXTRACT` (default `deepseek:deepseek-flash`; also supports `openrouter:<model>@<host>`, `gemini:<model>`, `openai:<model>@<url>`, `replay:<dir>`, `agent:<dir>`).
- **Solver & streaming**: `APP_SOLVER_MODE=adaptive|agree|single` (default `adaptive`), `APP_SOLVER_TOOLS=1|0`, `APP_STREAM=1|0`, `APP_WATCHDOG_MINUTES=10`.
- **Topic lessons**: designed and written in one streamed call; the header carries a Python program for every number the lesson works out. Topic lessons are shared across students by topic, level and depth.
- **Lesson pipeline**: every board is settled and content-checked on its own and published as soon as it and the boards before it are ready (no lesson-wide hold); a lesson's length follows its solution's steps (`plan.budget`); a question lesson always ends on its verified answer (a deterministic board when the writer's is missing or fails its check). A model stream quiet for `APP_STALL_MS` (60 s) is stopped and continued.
- **Data**: `APP_DATA` holds the database, uploads and the lessons (`APP_DATA/out`); `deploy/move-lessons.mjs` moves an older install's lessons there. Reminder notifications use Web Push (VAPID keys made once in the database; set `APP_PUSH_SUBJECT` to a contact URL or `mailto:`).
- **Narration**: `TTS_PROVIDER=modal|gemini`, `TTS_WORKER_URL`, `TTS_WORKER_TOKEN`, `APP_TTS_MODEL=libra-tts|kokoro|gemini-...|fake`, `KOKORO_WORKER_URL`, `KOKORO_WORKER_TOKEN`, `APP_TTS_CACHE_DAYS=14`, `MODAL_L4_PER_HOUR`.
- **Accounts**: students sign in with a 6-digit code sent to their email, or with Google or Apple; there are no passwords. `APP_OWNER_EMAIL` is the owner's email (unlimited plan, owner metrics). `APP_MAIL=outbox` (the default) writes codes to `APP_DATA/outbox.jsonl` and the console instead of mailing them, so a server with an `https://` `APP_PUBLIC_URL` refuses to start until a real sender is set. Google and Apple sign-in turn on with `APP_PUBLIC_URL` and `GOOGLE_CLIENT_IDS` / `APPLE_CLIENT_IDS` (comma-separated); add `<APP_PUBLIC_URL>/auth/google/callback` and `/auth/apple/callback` as redirect URLs at each provider. `APP_DAILY_USD_CAP` (default 20) stops new AI work for students once the whole server has spent that many dollars today. Plans come only from subscriptions (`app/billing.mjs`). Paddle web checkout turns on with `PADDLE_WEBHOOK_SECRET`, `PADDLE_API_KEY`, `PADDLE_CLIENT_TOKEN`, `PADDLE_PRICES` (`pri_…:plus,pri_…:pro`) and `PADDLE_ENV` (`sandbox` or `live`); its webhook is `<APP_PUBLIC_URL>/api/billing/paddle` (setup in `docs/launch-plan.md`, section 8). App Store and Google Play subscriptions arrive through RevenueCat at `<APP_PUBLIC_URL>/api/billing/revenuecat`, signed with `REVENUECAT_WEBHOOK_SECRET`; a student can download their data and delete their account from the account sheet. The phone apps live in `mobile/` (Capacitor); they sign in natively (`GOOGLE_IOS_CLIENT_ID`, the bundle id in `APPLE_CLIENT_IDS`) and sell plans through RevenueCat once `REVENUECAT_IOS_KEY` / `REVENUECAT_ANDROID_KEY` are set (`docs/launch-plan.md`, section 9).
- **App & security**: `APP_DATA`, `PORT` (default 8788), `TRUST_PROXY=1` (only behind a trusted reverse proxy), `APP_ENGINE=app/stub-engine.mjs` (offline testing; add `STUB_LESSON=<a finished lesson folder>` to have every stub lesson play that lesson's boards and audio).

Generated Python runs inside Bubblewrap (`bwrap`) on Linux; the web server refuses to execute untrusted solver/quiz code outside a sandbox. See [docs/lesson-plan.md](docs/lesson-plan.md) for the lesson-plan format and [.claude/skills/explain/SKILL.md](.claude/skills/explain/SKILL.md) for the teaching method.
