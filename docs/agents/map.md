# Code map

Where things are and how to work in each area. Read the overview, then only the section you need. Every source file
starts with a comment saying what it is: read that before you open the whole file. Keep this map true when you change
the structure (AGENTS.md, rule 5).

## Overview

```
browser (app/public, plain ES modules)
   │  fetch /api/*  ·  SSE /api/events (library, live boards)  ·  NDJSON streams (agent, practice)
   ▼
app/server.mjs ── auth ── route handlers (app/routes/*, app/practice.mjs) ── stores (one SQLite file)
   │
   │  app/jobs.mjs queues a lesson, then app/jobs/runner.mjs spawns:  node engine/cli.mjs live <job folder> <question id>
   ▼
engine/ai/live.mjs   first board → model writes boards (stream) → each board fixed, checked, narrated, built
   │                 numbers come from sandboxed Python (engine/ai/python.mjs, program.mjs, solve.mjs)
   ▼
APP_DATA/out/<job>/<part>/    built lesson pages, played in an iframe by app/public/js/lesson.js
```

**Four things carry the app.** Understand them before changing how it works:
- **An idea** ("Gauss's law") is the one name for something to learn. Lessons, practice, courses, the plan and what a
  student knows all point at idea ids. `app/ideas.mjs` turns any wording into an idea: known wordings from the database, new
  ones by one model call, whose answer is kept for every student.
- **Events** are what a student did (watched, answer, work, stuck, says) and answered before a lesson (level, style). `app/learner.mjs` works out from them what the
  student knows and what is fading. Nothing else stores mastery.
- **The plan** is computed when asked for (`nextSteps` in `learner.mjs`), never stored: every course whole, in syllabus order, from its ideas,
  the exam dates, the student's study time and days off, and the events. Home, the calendar, a course page and the agent all show the same one.
- **The agent** is the one AI a student talks to, in the chat and beside a lesson: one conversation, one fixed prompt, one
  fixed set of tools (`app/agent.mjs`). It teaches in writing; it offers a lesson
  only when the student asks for one or turns the lesson switch on. The lesson writer is the other AI; it runs in the engine and never talks.

| Folder | What |
|---|---|
| `app/` | Server: wiring, accounts, billing, lessons, the agent, stores, routes |
| `app/public/` | Client: views, board and ink, design system |
| `engine/` | Lesson engine: plan schema and repair, build, narration |
| `engine/ai/` | Model stages: read an upload, solve, write, check, practice questions, the agent's loop |
| `bench/` | `run.mjs` measures the real model (below); `cases.json` holds its cases |
| `services/` | Python sandbox image, narration workers (Kokoro, Modal GPU) |
| `mobile/` | Capacitor shells that load the live site. Rarely touched |
| `deploy/` | `vps.sh` (full install), litestream backup |
| `scripts/factory/` | `gate.sh` (the check every change passes), `deploy.sh` (put main live), `guard.mjs` (hook that blocks forbidden commands) |
| `docs/` | `agents/` is for you. `design/ideas-and-agent.md` says why the app is built this way; `launch-plan.md` is the way to a public launch |

## Client — `app/public/`

**Where:** `index.html` loads everything. `js/main.js` is the router: `PLACES` (the tab bar) and `route()` map
`#/path` to a view. One file per screen:

| Screen | File | Route |
|---|---|---|
| Home (exam countdown, the week, today's steps, ask box) | `home.js`, `today.js`, `ask.js` | `#/` |
| Study (the week, practice, courses, library) | `study.js` | `#/study` |
| Courses list and one course | `courses.js` | `#/courses`, `#/c/<id>` |
| Lesson player (1920×1080 board, scrub, versions) | `lesson.js`, `board.js`, `ink.js`, `ink-erase.js`, `answer.js`, `explore.js` | `#/l/<job>/<part>` |
| The tutor: the whole chat, or the part beside a lesson | `agent.js`, `tutor.js`, both on `chat.js`; its drawings `drawing.js` | `#/a`, inside the lesson |
| Practice, review and mock exams | `practice.js`, `quiz.js`, `judge.js` | `#/practice` |
| Calendar | `calendar.js` | `#/calendar` |
| Cheat sheets, printable sheet | `cheat.js`, `sheet.js` | `#/cheat/...`, `#/s/...` |
| Onboarding (`?at=material` opens one screen of it) | `onboarding.js`, `welcome-boards.js`, `exam-sheet.js` | `#/welcome` |
| Student memory | `memory.js` | `#/memory` |
| Modal sheets (settings, account, help, library) | `sheets.js` | — |

Shared modules: `ask.js` (the one message box, on every page: words, a photo, a file, and the lesson switch; words
and photos go to the tutor, other files are read first), `start.js` (opens a lesson: asks what is missing, and the switch between styles), `store.js` (all state, every API call, streams, SSE sync), `plan.js` (draws the plan's steps and starts them),
`dom.js` (`h()` builds elements, `icon()`, `brand()` the logo, helpers), `reply.js` (safe Markdown and TeX), `top.js` (top
bar), `notify.js` (push).

**How:**
- A view is `export function xView(root, ...args)`. It renders into `root` and returns a cleanup function that removes
  its listeners. Add a route in `main.js`.
- Build DOM with `h(tag, attrs, ...children)`. Never set `innerHTML` with data. Render model text with `reply.js`.
- Talk to the server only through `store.js` (`api`, `streamJson`). Don't call `fetch` in a view.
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
- What a student is learning: `ideas.mjs` (with its starting list `ideas.txt`), `learner.mjs` (events → what they know →
  the plan), `memory.mjs` (profile with study time and goal, courses with their exams and ideas, notes the agent keeps), `study.mjs` (puts those
  together: a course's standing, `levelFor`: the level a lesson should be at and whether anything shows it, the plan in words), `cheat.mjs` (cheat sheets).
- The agent: `agent.mjs` (its prompt, its tools and the card about the student), `routes/agent.mjs` (a turn, the wrap-up),
  `chat.mjs` (the stored conversation).
- Practice: `practice.mjs`, all of it: rounds, the bank of questions, answers, `/api/practice`. When a course has a past exam or
  notes on how it is examined (`examined` in `study.mjs`), its questions are written after the real ones and kept under that
  key. A question nearly every student misses moves up a level, and leaves the bank at the top.
- Lessons are made when they are opened. `start.mjs` first settles the level (zero, basics, solid) and the style (teach, explain,
  quick), asking the student only what nothing shows: a question on the idea (written once for everyone) and, the first time, the
  style. `jobs.mjs` (uploads and lessons from asking to done, lessons shared between students;
  a board where many got lost is written again for those who come after: `improve`),
  `jobs/runner.mjs` (spawns the engine, with a watchdog), `jobs/live.mjs` (streams boards over SSE), `jobs/media.mjs`
  (covers, thumbnails), `state.mjs` (engine events → job state), `ledger.mjs` (lessons in the making, upload limits).
- Accounts and money: `auth.mjs`, `entitlements.mjs` (what a plan allows), `billing.mjs` + `billing-paddle.mjs` (web) +
  `billing-revenuecat.mjs` (app stores), `db.mjs` (accounts, jobs, shared lessons, the cost of every model call).
- Routes, one file per area in `routes/`: `account`, `auth`, `agent`, `jobs`, `lessons`, `media`, `reminders`, `study`.
- Helpers: `http.mjs`, `sse.mjs`, `sqlite.mjs`, `mail.mjs`, `push.mjs`, `reminders.mjs`.
- For tests and trying things: `stub-engine.mjs` (makes a lesson without a model), `stub-model.mjs` (a pretend model server).

**How:**
- A route file exports `createXRoutes(deps)`, which returns `async (req, res, url, user) => boolean` (true when it
  handled the request). Pass dependencies in; don't import other stores directly. Register it in `server.mjs`.
- Read bodies with `readJson(req, maxBytes)` and answer with `reply(res, status, body)`. Throw `httpError(status, msg)`
  for client errors. Every route except auth and billing webhooks receives a signed-in `user`; always scope data to
  `user.id`.
- Each store creates its own tables with `CREATE TABLE IF NOT EXISTS`. A change to a table that exists goes in
  `MIGRATIONS` in `db.mjs`.
- Plans and limits are decided only in `entitlements.mjs`. Never let a route change a plan.

**The agent, and what keeps it cheap:** a request is always the fixed prompt and tools, a card about the student, then the
conversation, so the provider's cache covers all but the last message. Never put anything that changes (the date, a due
count) into the prompt or rewrite an earlier message. What changed since the card was written is said once, as an
`[UPDATE]` in the next message. When the student is idle for 90 minutes, or the conversation is too long, the wrap-up
writes what lasts into the notes, sums the rest up in a few lines and starts a new window with a new card. A tool
returns what the model needs to go on in one step; to add one, give it a `run` and, when it draws something, a `ui`.

## Lesson engine — `engine/`

**Where:**
- `cli.mjs` is the entry the server spawns: `live` makes a lesson, `voice` records a finished one with another voice.
- `plan/` is the lesson plan: `schema.mjs` (board roles, what a board can show), `components.mjs` (bars, diagrams and the
  pen's drawings as SVG), `fit.mjs` (puts what the model wrote into the schema's form: other names, numbers in quotes, lists
  of one), `fix.mjs` (text, cues, numbers and layout put right, and what is beyond that taken out), `validate.mjs`,
  `numbers.mjs` (where each number comes from), `compile.mjs`.
- `build.mjs` turns a settled board into a playable segment; `dsl.mjs` renders KaTeX and text; `runtime.js` is the player
  inside the lesson page; `style.css` holds the board styles; `render.mjs` takes pictures of boards.
- `tts.mjs` handles narration (providers plus cache). `shared/` is used by the server and the page too: question text,
  units, answers (`answer-check.mjs`), expressions, speech, drawings (`pen.mjs`).

**How:** the engine runs as a child process and reports progress as events on stdout (`events.mjs`). Keep it free of
server imports. A harmless slip of the model belongs in `plan/fit.mjs`, with a line in its test, never in the prompt or a repair call.

**Drawings: the pen.** The model never places shapes by coordinates it guessed. It writes a few lines of Python
(`circle(…)`, `curve(f, a, b)`, `field(F)`, `resistor(a, b)`, 3D solids…), which run in the sandbox with the lesson's own
numbers and functions. `ai/pen.py` is what those lines can call: every usual way to write a call works, and a line that
fails costs only itself. It gives back shapes in the drawing's units; `shared/pen.mjs` scales them, draws the axes and finds
each label a free spot, on a board and in the page alike. `ai/pen.mjs` runs it, holds its rules for the prompts
(`PEN_RULES`), and turns `when="words said"` into cues. A second drawing in a column takes the place of the first. To add a
call: `API` in `pen.py`, a line in `PEN_RULES`, a case in the pen's tests.

## AI pipeline — `engine/ai/`

The most expensive and most sensitive code: every change here changes cost and quality per lesson.

**Where:**
- `provider.mjs` is the only way to call a model: DeepSeek, any OpenAI-compatible server (`openai:<model>@<url>`) or
  recorded answers (`replay:<dir>`). It handles streaming, retries, usage and cost (`prices.mjs`).
- `program.mjs` runs what a model wrote in Python (`python.mjs` is the sandbox) and gives back its named values. Lessons,
  practice and the agent's sums all use it, so what one accepts, all accept.
- A lesson: `extract.mjs` (reads an upload) → `question-board.mjs` (the first board, no model call) → `solve.mjs`
  (a program solves the question, a second one checks it) or `topic.mjs` (a lesson on an idea: the writer's first turn
  is its thinking, its plan and a program, the second the boards written from its numbers; it takes the boards the idea needs,
  in any order) → `writer.mjs` + `prompts.mjs` + `jsonl.mjs` (the stream of boards) → `pen.mjs` (its drawings) → `check.mjs`
  (leaks, numbers without a source, written sums that are false, words or drawings that do not match: one quick read of all
  boards that writes what it worked out, then a reasoning one for what was flagged). `live.mjs` runs all of it. The writer itself does not reason out of sight: on a whole lesson that
  runs past 12,000 tokens before its first word, so it thinks in the header's `think`.
  `change.mjs` writes extra boards into a finished lesson (slower, another way, an example).
- `questions.mjs` writes practice questions as programs (one with parts is answered by its last), each with a separate program that solves it from the question's
  words alone. A question whose two answers differ is dropped. A new version of a kept question costs nothing.
- `board.mjs` is what the agent sees of a lesson, and what it may do on the board: point at an id, a word or a symbol, and
  draw (`<draw>` or its `draw` tool, with the pen), also into a drawing that is there, whose lines stand in SCREEN. `agent.mjs` is the loop of model and
  tools. `course.mjs` decides which course an upload belongs to.
- `examples/` holds the reference lessons the prompts use. `fixtures/` holds recorded model answers for the tests.

**How:** count the cost. Keep the start of every prompt the same from call to call (the order of system text and tools
matters). Prefer code over another model call. When a model's answer is refused, first ask whether it was right: if so, fix
the reader (`fit.mjs`, `program.mjs`), add the answer to the tests, and do not add a retry. Any behaviour change needs a
test in `engine/ai/selftest.mjs`. If the change should make lessons cheaper, faster or better, measure it (next section).

## Measuring with the real model (paid, keep it minimal)

Only for changes to model use or lesson quality, to compare the change with what it replaces. Never just to try
something.

1. Choose the 1–2 cases from `bench/cases.json` that exercise your change.
2. Measure before and after with identical arguments, once each. After means your worktree. Before means a clean
   checkout of the base:
   `git worktree add /tmp/es-before-<goal> origin/main && ln -s "$PWD/node_modules" /tmp/es-before-<goal>/`
   Run this in each of the two folders:
   `node --env-file=/home/ubuntu/explainer-studio/.env bench/run.mjs --only <id>[,<id>] --label <before|after> --json /tmp/<goal>-<label>.json`
   Each run starts its own isolated server and data folder with fake narration; the live app is not touched. Remove
   the before worktree afterwards (`git worktree remove /tmp/es-before-<goal>`).
3. Use what the live app uses. Don't set or override any `APP_*` model or effort variable on the command line.
4. Avoid peak hours, when DeepSeek charges double: weekdays 01:00–04:00 and 06:00–10:00 UTC. Stop if a goal's runs
   would pass $0.05.
5. Put the comparison in the PR: time to first board, mid-lesson waits, model calls, tokens and cost, before → after,
   plus the total spent. Whoever merges the change adds the spend to `bench/spend.md`.

## Tests — `npm test` (free, offline, about 3 minutes)

| File | Covers |
|---|---|
| `engine/plan/selftest.mjs` | Plan schema, validation, repair, components |
| `engine/ai/selftest.mjs` | The question → lesson pipeline, practice questions and programs, against recorded model answers |
| `app/accounts.selftest.mjs` | Sign-in, plans, payments, push, reminders |
| `app/selftest.mjs` | Ideas, events, plan, memory; then the real server with the stub engine and stub model, and its pages in a browser |

Each check prints `ok <area>: <what it proves>`. Add yours next to the checks of the same area in the same style.
`bash scripts/factory/gate.sh` runs `npm test` plus checks for syntax, secrets and protected paths.

## Trying it

`npm run try` runs the whole app on port 8890 with the stub engine and the stub model, on its own data in
`/tmp/grademaxx-try`; no real model is called. Sign in as `owner@example.com` with the code printed in the log. Ctrl-C stops it.
`STUB_LESSON=<a finished lesson folder>` makes every stub lesson play that lesson's boards and audio. To try a change with
the real model, use the app on 8788 (see Ops).

## Ops

- Live: `/home/ubuntu/explainer-studio` on `main`, port 8788, data in `app-data/`, on a shared VPS (other services run
  there too).
- `scripts/factory/deploy.sh` puts `origin/main` live: it fast-forwards, gates, restarts the app on 8788 as the systemd
  user service `explainer-live` (so it outlives the agent that deployed it), checks that the app answers, and rolls
  back on failure. `deploy.sh --restart` only restarts the app (it fails the lessons being built). Logs:
  `app-data/server.log`; status: `systemctl --user status explainer-live`.
- `deploy/vps.sh` is a full install for a fresh server (system packages, Python, Docker sandbox image).
