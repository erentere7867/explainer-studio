# Code map

Where things are and how to work in each area. Read the overview, then only the section you need. Every source file
starts with a comment saying what it is: read that before you open the whole file. Keep this map true when you change
the structure (AGENTS.md, rule 5).

## Overview

```
browser (app/public, plain ES modules)
   │  fetch /api/*  ·  SSE /api/events (library, live boards)  ·  NDJSON streams (tutor, assistant)
   ▼
app/server.mjs ── auth ── route handlers (app/routes/*) ── stores (SQLite via app/db.mjs, memory, learner, threads)
   │
   │  app/jobs.mjs queues a lesson, then app/jobs/runner.mjs spawns:  node engine/cli.mjs live lessons/<job> --only q01
   ▼
engine/ai/live.mjs   question board → model writes boards (stream) → each board fixed, checked, narrated, built
   │                 numbers come from sandboxed Python (engine/ai/python.mjs, solve.mjs)
   ▼
out/<job>/<part>/    built lesson pages, played in an iframe by app/public/js/lesson.js
```

| Folder | What | Size |
|---|---|---|
| `app/` | Server: wiring, auth, billing, jobs, stores, routes | ~5k lines + 1.9k tests |
| `app/public/` | Client: views, board and ink, tutor, design system | ~6.5k lines |
| `engine/` | Lesson engine: plan schema and repair, build, narration, render | ~4k lines + 1.2k tests |
| `engine/ai/` | Model stages: read, solve, write, check, tutor, quiz, assistant loop | ~4.4k lines + 2.1k tests |
| `services/` | Python sandbox image, narration workers (Kokoro, Modal GPU) | small |
| `mobile/` | Capacitor shells that load the live site. Rarely touched | small |
| `deploy/` | `vps.sh` (full install), litestream backup | small |
| `scripts/factory/` | `gate.sh` (the check every change passes), `deploy.sh` (put main live), `guard.mjs` (hook that blocks forbidden commands) | small |
| `docs/` | `agents/` is for you; `design/` holds designs the owner is deciding on. The other files are past reports: ignore them unless a task names one | |

## Client — `app/public/`

**Where:** `index.html` loads everything. `js/main.js` is the router: `PLACES` (the tab bar) and `route()` map
`#/path` to a view. One file per screen:

| Screen | File | Route |
|---|---|---|
| Home (greeting, ask box, continue, plan, courses, library) | `home.js`, `today.js`, `ask.js` | `#/` |
| Courses list and one course | `courses.js` | `#/courses`, `#/c/<id>` |
| Lesson player (1920×1080 board, scrub, versions) | `lesson.js`, `board.js`, `ink.js`, `ink-erase.js`, `answer.js`, `explore.js` | `#/l/<job>/<part>` |
| Tutor beside a lesson | `tutor.js`, `quiz.js`, `judge.js` | inside the lesson |
| Practice and review | `review.js`, `quiz.js` | `#/review` |
| Calendar | `calendar.js` | `#/calendar` |
| Study assistant chat | `agent.js` | `#/a` |
| Cheat sheets, printable sheet | `cheat.js`, `sheet.js` | `#/cheat/...`, `#/s/...` |
| Onboarding, student memory | `memory.js` | `#/welcome`, `#/memory` |
| Modal sheets (settings, account, help, library) | `sheets.js` | — |

Shared modules: `store.js` (all state, every API call, SSE sync, unified `loadOverview` cache with in-flight dedup and
60 s TTL), `dom.js` (`h()` builds elements, `icon()`, `brand()` the logo, helpers), `reply.js` (safe Markdown and TeX), `top.js` (top bar),
`notify.js` (push).

**How:**
- A view is `export function xView(root, ...args)`. It renders into `root` and returns a cleanup function that removes
  its listeners. Add a route in `main.js`.
- Build DOM with `h(tag, attrs, ...children)`. Never set `innerHTML` with data. Render model text with `reply.js`.
- Talk to the server only through `store.js` (`api`, `apiJson`, `readNdjson`). Don't call `fetch` in a view.
- Styles: `css/app.css` holds the design tokens (`:root`) and all component styles. Lesson board styles are in
  `engine/style.css`. Use the existing tokens and components; don't add one-off colours or sizes.
- Look: Host Grotesk, chalk-blue accent; looks are chosen in Settings. Navigation is a floating tab bar: at the bottom
  below 1024 px, in the top bar from 1024 px up. The visual rules are in `docs/agents/standards.md` (UI).
- Files are served under content-versioned URLs (`app/routes/media.mjs`), so a changed file is picked up without cache
  tricks.

## Server — `app/`

**Where:**
- `server.mjs` wires everything: config, SQLite, auth, billing, jobs, and the ordered list of route handlers.
- `config.mjs` reads every `APP_*` environment variable. New settings go there.
- Routes, one file per area in `routes/`: `account` (atomic idle pre-check and upload-cache purge before account deletion,
  password set/change), `auth` (email routing, password sign-up/sign-in, IP rate limits on email verify, native nonce,
  and native Google/Apple sign-in), `agent` (assistant), `jobs` (uploads with
  quota + pre-multipart `canUpload` check, topic requests with cache check before upload bucket & quota/active-slot
  check before job creation, course/job cheat sheets with `tz` + 15 s rev cache, `$0` `personalFocus` metadata),
  `lessons` (quota + abort-wired mid-lesson changes, corrupt-segment skipping, `<1 s` resume write dedup), `learning`
  (concept-first interleaved review, practice, twins, `autoCompletePlan`, unified mistake history), `memory` (profile,
  courses, exams, study plan), `reminders`, `tutor`, `media` (cached `appShell` with watch invalidation and core-only
  modulepreloads, singleflight cover/thumbnail generation with atomic rename, lesson output, allow-listed
  `/engine/shared/*.mjs` including `speech.mjs`).
- Stores: `db.mjs` (SQLite: users, sessions, jobs, lesson cache and SHA-256 `extract_cache` bounded to 30 days / 500
  newest entries by `pruneCaches` with `v2:<sha256>` keys for file and text uploads, `meta`, language-scoped question
  bank with `fallbackLevel` lookup, usage with O(1)
  daily budget cache), `memory.mjs` (profile, courses, exams,
  unified `studyPlan()` engine), `learner.mjs` (mastery, spaced repetition, time-decayed resolvable Mistake Radar,
  readiness, `personalFocus`, course-linked `sources`), `threads.mjs` (assistant threads), `reminders.mjs`, `ledger.mjs`
  (lessons in progress, non-consuming `canStart`/`canUpload` checks, upload rate limits), `quiz-service.mjs`
  (language-scoped question-bank lookup with unique templates per round, progressive hints, `$0` isomorphic twins).
- Lessons: `jobs.mjs` (job lifecycle, queue, content-addressed hardlinked shared lesson cache under `cache/lessons/`
  decoupled from single-job deletion, 30-day / 500-entry newest-first cache retention and `.tmp`/`.old` cleanup via
  `pruneOrphans`, upload-derived cache removal on account deletion via `purgeAccountCaches` while keeping topic lessons,
  singleflight coalescing, `v2:<sha256>` upload extraction cache, shared `engine/shared/question.mjs` keys,
  `isTopicCached` / `isJobBusy` helpers, orphan rollback on failed `createTopic`, per-user SSE announcements, cleanup),
  `jobs/media.mjs` (aspect-preserving screenshot/photo `downscale`), `jobs/runner.mjs` (spawns the
  engine with a watchdog, isolated lanes including `extract`, and process-group kill), `jobs/live.mjs` (streams boards
  over SSE), `state.mjs` (engine events → job state).
- Accounts and money: `auth.mjs` (salted scrypt passwords, email routing to password/code/signup, email code with
  send-failure rollback, throttled `hits`/`codes` sweeps, Google, Apple; session cookie), `entitlements.mjs` (what a plan allows), `billing.mjs` + `billing-paddle.mjs` (web) +
  `billing-revenuecat.mjs` (app stores).
- Helpers: `http.mjs` (`reply`, `readJson`, streaming, static files, idempotent `securityHeaders`, CSP), `sse.mjs`
  (2 MB per-client backpressure cap), `sqlite.mjs`, `mail.mjs`, `push.mjs`.

**How:**
- A route file exports `createXRoutes(deps)`, which returns `async (req, res, url, user) => boolean` (true when it
  handled the request). Pass dependencies in; don't import other stores directly. Register it in `server.mjs`.
- Read bodies with `readJson(req, maxBytes)` and answer with `reply(res, status, body)`. Throw `httpError(status, msg)`
  for client errors. Every route except auth and billing webhooks receives a signed-in `user`; always scope data to
  `user.id`.
- Schema changes go in `db.mjs` and must migrate existing databases in place (the live database is real).
- Plans and limits are decided only in `entitlements.mjs`. Never let a route change a plan.

## Lesson engine — `engine/`

**Where:**
- `cli.mjs` is the entry the server spawns: `live` (make a lesson), `solve`, `check`, `build`, `render`, `validate`,
  `preview`, `snapshot`.
- `plan/` is the lesson plan: `schema.mjs` (board roles, fields, compact catalogue), `components.mjs` (parametrised SVG
  drawings, batched `field` SVG), `validate.mjs` (lazy Ajv compilation), `fix.mjs` (single-pass compact wire-format
  expansion, canonicalising and repairing model output deterministically, degrading a broken board instead of dropping
  it), `numbers.mjs`, `compile.mjs`.
- `build.mjs` turns a settled board into a playable segment and joins segments with async streaming ffmpeg
  (`joinSegments`); `dsl.mjs` renders KaTeX and text; `runtime.js` is the idle-skipping player inside the lesson page;
  `style.css` holds the board styles.
- `tts.mjs` handles narration (providers plus cache); `shared/` holds file IO, speech text, `units.mjs` (dimensional
  linear SI cross-unit and angle conversions), `question.mjs` (pure question cleanup, normalization, option quantity
  parsing, text equality, OCR-tolerant fingerprinting), text helpers, `answer-check.mjs` (`$0` misconception diagnosis),
  and `expr.mjs` (safe expression parsing/evaluation).
- `render.mjs` makes video files.

**How:** the engine runs as a child process and reports progress as events on stdout (`events.mjs`). Keep it free of
server imports. Deterministic repair belongs in `plan/fix.mjs`, never in prompts or the server.

## AI pipeline — `engine/ai/`

The most expensive and most sensitive code: every change here changes cost and quality per lesson.

**Where:**
- `provider.mjs` is the only way to call a model (DeepSeek by default, plus Gemini, OpenRouter, OpenAI, replay). It
  handles streaming, caching, usage and cost (`prices.mjs`).
- Lesson flow: `extract.mjs` (resilient JSONL upload reader with string-safe `repairJsonText`/`parseExtractLine`,
  `effort:'low'` retry on empty/parse failure, no silent drops) → `question-board.mjs` (first board and fallback answer
  board supporting `verified.exact`, no model call, using `question.mjs` helpers and `mapSpoken` synthesis) →
  `solve.mjs` + `solver-prompts.mjs` + `python.mjs` (unified execute-and-reflect loop across all tracks with a shared
  KV-cached `SOLVER_SYSTEM` returning `asked`/`big_idea`/`steps`/`trap`/`python`, lean `VERIFIER_SYSTEM`, smart
  `answer()` supporting numeric, conceptual MC, SymPy symbolic, and `exact=`, typed `'mechanical' | 'mismatch'`
  verification via `question.mjs`/`units.mjs`, and adaptive verification that checks conceptual MC with `solver-b` and
  passes corrected photo questions cleanly) →
  `live.mjs` (orchestrates the stream, skipping question-board LLM checks) → `writer.mjs` (the writer's model calls) +
  `prompts.mjs` (compact wire-format prompts built from the schema, trap-separated `factTable`, compact `solved.python`,
  question-board-free non-topic examples, actionable tail `studentSection`) → `jsonl.mjs` (incremental stream reader) →
  `check.mjs` (deterministic leak, untraced-number, narration–visual drift, and pause-without-answer checks; batched
  `effort:'none'` LLM pass flushed at lesson end or when playback buffer runs low, with `effort:'low'` reserved for
  untraced numbers on worked/answer boards and separately logged `check-confirm`). `topic.mjs` holds the requests
  of a lesson on a topic: the writer's first turn is the header with its program, the program runs, and the second turn
  writes the boards from its numbers (`boardsRequest`); its `try_answer` is what the "Your turn" pause checks; `change.mjs` handles mid-lesson edits (slower, detour, example) with optional learner adaptation and
  drawing-repair / degrade fallback before full rewrite.
- Around the lesson: `tutor.mjs` (board-aware tutor with exact multi-turn KV-cache replay, window-wide screen dedup,
  board marks and server-side `<calc>`), `quiz.mjs` (batched cold review, non-blocking spares, practice questions as
  programs so later variants cost $0), `agent.mjs` (KV-cache-stable tool loop of the study assistant; its tools live in
  `app/agent.mjs`), `course.mjs` (which course an upload belongs to, with abbreviation/level-aware `$0` `directMatch`).
- `examples/` holds the reference lessons the prompts use. `fixtures/` and `evals/cassette/` hold recorded model
  answers for the tests.

**How:** count the cost. Keep the cached prompt prefix stable (the order of system text and tools matters). Prefer
code (Python, deterministic repair) over another model call. Any behaviour change needs a test in
`engine/ai/selftest.mjs` against recorded answers. If the change should make lessons cheaper, faster or better,
prove it with a measured run (next section).

## Measuring with the real model (paid, keep it minimal)

Only for changes to model use or lesson quality, to compare the change with what it replaces. Never just to try
something.

1. Choose the 1–2 cases from `bench/cases.json` (`lessons` ids) that exercise your change.
2. Measure before and after with identical arguments, once each. After means your worktree. Before means a clean
   checkout of the base:
   `git worktree add /tmp/es-before-<goal> origin/main && ln -s "$PWD/node_modules" /tmp/es-before-<goal>/`
   Run this in each of the two folders:
   `node --env-file=/home/ubuntu/explainer-studio/.env bench/run.mjs --only <id>[,<id>] --label <before|after> --json /tmp/<goal>-<label>.json`
   Each run starts its own isolated server and data folder with fake narration; the live app is not touched. Remove
   the before worktree afterwards (`git worktree remove /tmp/es-before-<goal>`).
3. Use what the live app uses. The live `.env` already picks DeepSeek Flash for every stage, each at its default
   effort (low or none). Don't set or override any `APP_*` model or effort variable on the command line.
4. Avoid peak hours, when DeepSeek charges double: weekdays 01:00–04:00 and 06:00–10:00 UTC. Stop if a goal's runs
   would pass $0.05.
5. Put the comparison in the PR: time to first board, mid-lesson waits, model calls, tokens and cost, before → after,
   plus the total spent. The orchestrator adds the spend to `docs/OVERHAUL.md` §7 when the goal ships.

## Tests — `npm test` (free, offline, about 2 minutes)

| File | Covers |
|---|---|
| `engine/plan/selftest.mjs` | Plan schema, validation, repair, components |
| `engine/ai/selftest.mjs` | The question → lesson pipeline against recorded model answers |
| `app/selftest.mjs` | The real server with a stub engine (`app/stub-engine.mjs`): routes, auth, jobs, stores, client logic |

Each check prints `ok <area>: <what it proves>`. Add yours next to the checks of the same area in the same style.
`bash scripts/factory/gate.sh` runs `npm test` plus checks for syntax, secrets and protected paths.

## Trying it

`node --env-file=.env.dev app/server.mjs` runs an isolated app on port 8890 with the stub engine and its own data; no
model is called. Copy `.env.dev` from `/home/ubuntu/explainer-studio/` if your worktree has none. Its sign-in code is
printed in the server log. Stop it when you're done. To try a change with the real model, use the live app on 8788 (see Ops).

## Ops

- Live: `/home/ubuntu/explainer-studio` on `main`, port 8788, data in `app-data/`, on a shared VPS (other services run
  there too).
- `scripts/factory/deploy.sh` puts `origin/main` live: it fast-forwards, gates, restarts the app on 8788 as the systemd
  user service `explainer-live` (so it outlives the agent that deployed it), checks that the app answers, and rolls
  back on failure. `deploy.sh --restart` only restarts the app (it fails the lessons being built). Logs:
  `app-data/server.log`; status: `systemctl --user status explainer-live`.
- `deploy/vps.sh` is a full install for a fresh server (system packages, Python, Docker sandbox image).
