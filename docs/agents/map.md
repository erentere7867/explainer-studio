# Code map

Where things are and how to work in each area. Read the overview, then only the section you need. Every source file
starts with a comment saying what it is: read that before you open the whole file. Keep this map true when you change
the structure (AGENTS.md, rule 5).

## Overview

```
browser (app/public, plain ES modules; it plays lessons itself with engine/stage/player.js)
   │  fetch /api/*  ·  SSE /api/events (library, uploads, lessons being made)  ·  NDJSON streams (agent, practice)
   ▼
app/server.mjs ── auth ── route handlers (app/routes/*, app/practice.mjs) ── stores (one SQLite file)
   │
   │  app/lessons.mjs queues a lesson, then app/jobs/runner.mjs spawns:  node engine/lesson/cli.mjs <folder>
   ▼
engine/lesson/make.mjs   three sketches → the best one → one long session that writes, watches, corrects → reviewed → recorded
   │                     the lesson is code (parts/*.js) for engine/stage; numbers come from sandboxed Python
   ▼
APP_DATA/lessons/<id>/   lesson.json (what the player draws), voice.m4a, cover.jpg, about.json, lesson.md, parts/, log.txt
```

**Five things carry the app.** Understand them before changing how it works:
- **An idea** ("Gauss's law") is the one name for something to learn. Lessons, practice, courses, the plan and what a
  student knows all point at idea ids. `app/ideas.mjs` turns any wording into an idea: known wordings from the database, new
  ones by one model call that sees every idea, whose answer is kept for every student. These calls run one after another
  (one waits 3 s at most). A name no model could file is kept as an idea of its own (`by = 'student'`) and filed the next time it comes up.
- **A lesson** belongs to a topic (an idea in a subject), not to a student: it is made once, by an agent, and everyone gets the
  same one. Only a student's own problems and the versions they ask for are theirs. Its quiz comes after it.
- **Events** are what a student did (watched, answer, work, stuck, says). `app/learner.mjs` works out from them what the
  student knows and what is fading. Nothing else stores mastery. The logs of the students seen last stay in memory (`HELD`), so only
  its `record` may write events.
- **The plan** is computed when asked for (`nextSteps` in `learner.mjs`), never stored: every course whole, in syllabus order and beside the others, from its ideas,
  the exam dates, the student's study time and days off, and the events. Home, the calendar, a course page and the agent all show the same one.
- **The agent** is the one AI a student talks to, in the chat and beside a lesson: one conversation, one fixed prompt, one
  fixed set of tools (`app/agent.mjs`). It teaches in writing; it offers a lesson
  only when the student asks for one or turns the lesson switch on. The lesson maker is the other AI; it runs in the engine and never talks to students.

| Folder | What |
|---|---|
| `app/` | Server: wiring, accounts, billing, lessons, the agent, stores, routes |
| `app/public/` | Client: views, board and ink, design system |
| `engine/stage/` | The stage: what lesson code can do, its timing, the player, the studio that runs and looks at it |
| `engine/open/` | Open web-stage lesson engine: pure-black HTML/Canvas/SVG/KaTeX stage, Pedagogy Gate, PubChem/Wikimedia media, Playwright inspector, sandboxed `stage.html` bundler |
| `engine/lesson/` | The legacy stage lesson maker: its prompts, its tools, its readers |
| `engine/ai/` | Models: the provider, the loops, reading an upload, practice questions, the tutor's tags and pen, sandboxed Python |
| `bench/` | `run.mjs` measures the real model (below); `cases.json` holds its cases |
| `services/` | Python sandbox image |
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
| Study (practice, mock exam, calendar, courses, library) | `study.js` | `#/study` |
| Courses list and one course | `courses.js` | `#/courses`, `#/c/<id>` |
| A lesson: the film, its parts, writing on it, its quiz | `lesson.js`, `open-player.js`, `lesson-quiz.js`, `board.js`, `ink.js`, `ink-erase.js` | `#/l/<id>` |
| The tutor: the whole chat, or the part beside a lesson | `agent.js`, `tutor.js`, both on `chat.js`; its drawings `drawing.js` | `#/a`, inside the lesson |
| Practice, review and mock exams | `practice.js`, `quiz.js`, `judge.js` | `#/practice` |
| Calendar | `calendar.js` | `#/calendar` |
| Cheat sheets, the study sheet of a lesson | `cheat.js`, `sheet.js` | `#/cheat/...`, `#/s/<id>` |
| The first run: the tutor asks, a plan draws itself (`?step=courses` opens one question of it) | `onboarding.js`, `catalog.js`, `first-looks.js` | `#/welcome` |
| Student memory | `memory.js` | `#/memory` |
| Sheets (settings, account, an idea, help) and the library drawer | `sheets.js` | — |
| Plus: what it gives, prices, buying, the plan in the account sheet | `plus.js` | — |
| The owner's developer tools: the first run again, a new student to look as, lessons ahead, slow motion, costs | `dev.js` | — |
| Outside the app: sign-in, and terms, privacy and refunds | `signin.html`, `signin.js`, `terms.html`, `privacy.html`, `refunds.html`, `css/signin.css` | `/`, `/terms`, … |

Shared modules: `ask.js` (the one message box, on every page: words, a photo, a file, and the lesson switch; words
and photos go to the tutor, other files are read first), `store.js` (all state, every API call, streams, SSE sync), `plan.js` (draws the plan's steps, and opens the lesson on an idea or a problem: `learn`, `solve`),
`exam-sheet.js` (adding an exam), `welcome-boards.js` (the drawings of the sign-in page, and `drawBoard`, which draws any of them line by line), `dom.js` (`h()` builds elements, `item()` a row of a list, `icon()`, `brand()` the logo, helpers), `reply.js` (safe Markdown and TeX), `top.js` (top
bar), `notify.js` (push), `../sw.js` (the service worker: opens the app from the device, shows pushed reminders).

**How:**
- A view is `export function xView(root, ...args)`. It renders into `root` and returns a cleanup function that removes
  its listeners. Add a route in `main.js`.
- Build DOM with `h(tag, attrs, ...children)`. Never set `innerHTML` with data. Render model text with `reply.js`.
- Talk to the server only through `store.js` (`api`, `streamJson`). Don't call `fetch` in a view.
- Styles: `css/app.css` holds the design tokens (`:root`) and all component styles. What a lesson looks like is
  in the lesson; the player only draws it. Use the existing tokens and components; don't add one-off colours or sizes.
- A phone and an iPad have their own layouts. From 744 px wide and 600 px high (the same query in `main.js` and `app.css`) the
  navigation is a sidebar with every place, the courses and the account; below that, three tabs at the foot. `.on-phone` and
  `.on-ipad` show something on one of them only. How many columns a page has follows from the room it has: container queries on
  `.scroll` (named `page`), near the end of `app.css`. An upright iPad shows a lesson's parts and the tutor side by side.
- A page with its own large title passes `large` to `topBar`, which shows it in the bar once it has scrolled away. The visual rules
  are in `docs/agents/standards.md` (UI).
- `i18n.js` has the words in the student's language: t`Go on with ${n} courses` looks the English text up in `words-tr.js` (a test names
  what is missing). So far the first run is written with it; other screens are in English, with courses and topics by their translated names.
- The first run asks one question at a time; `order()` in `onboarding.js` says which ones an answer leads to. What the tutor says to an
  answer is written there, so it costs nothing; the usual courses, a course's topics, the first look at a field and a path are asked for
  while the student answers the next question (`/api/setup/*`). What is typed is searched on the page (`matches` in `i18n.js`), then by the
  server (`names.search`); a sentence goes to `first-run.mjs`: the tutor changes a draft of the plan with tools,
  reads what that did and then speaks, and `tell()` does the changes on the page. A topic can be covered and still not understood (`lost`): that one is taught first. What differs by country (grades, tracks, entrance exams) is in `catalog.js`.
- The tutor is on every page: `help.js` puts its box at the foot of a page that has none (`BOX`) and opens the conversation over it; `here()` sends
  what stands on the page, and a practice question goes as `place.question`, to which the server adds its solution (`forTutor` in `practice.mjs`).
- A limit of the plan is a 402: `store.js` sends a `limit` event and `main.js` opens the Plus sheet, so a view does nothing.
- Files are served under content-versioned URLs (`app/routes/media.mjs`), so a changed file is picked up without cache
  tricks. The page names every module `main.js` needs, so they come side by side; a page not everyone opens (`LATER` in `main.js`)
  comes when it is opened, or once the first page stands. Don't import one of those from a module Home uses: it would come with Home.
  `index.html` itself asks for the account, the memory and the plan, beside the code; `store.js` takes these answers. KaTeX comes last
  (`katex.js`): a formula drawn before it is here is set when it comes.
- Opening the app again does not wait for the network. `sw.js` keeps the app's page with the files it names (never an API
  answer) and answers `/` with it while it fetches the server's page for the next time. So the first open after a deploy
  still runs the version before it: an API change must work with the last version's client. `store.js` keeps what Home shows
  (`homePart`, in localStorage); `route()` calls `useKept`, so only Home draws it, until the server answers. Something new on
  Home must be added to `homePart`, or Home won't notice when it changes. The `uid` cookie (`auth.mjs`) says whose it is;
  signing out, a 401 and the sign-in page remove it.

## Server — `app/`

**Where:**
- `server.mjs` wires everything: config, SQLite, auth, billing, jobs, and the ordered list of route handlers.
- `config.mjs` reads every `APP_*` environment variable. New settings go there.
- What a student is learning: `ideas.mjs` (with its starting list `ideas.txt`), `learner.mjs` (events → what they know →
  the plan), `memory.mjs` (profile with study time and goal, courses with their exams and ideas, notes the agent keeps), `study.mjs` (puts those
  together: a course's standing, the plan with its lessons, the plan in words), `cheat.mjs` (cheat sheets).
- What there is to learn, for a student who has not said: `curriculum.mjs` (the usual courses of a degree or a school year, what a course
  covers, what a field is, and a path into it from zero). Each is one model call, kept for everybody. A path is a subject of its own ("Computer
  science from zero") whose ideas are its steps, in order; no other name is ever filed under them.
- Everything is kept under its English name. `names.mjs` has what courses and topics are called in another language (translated once, for
  everybody, and found by that name too) and what someone means who types one; `kept.mjs` asks the model once and keeps the answer. The
  agent is given the English names. What a student's class has covered is a `met` event: the plan checks it before it teaches any of it again.
- The agent: `agent.mjs` (its prompt, its tools and the card about the student), `routes/agent.mjs` (a turn, the wrap-up),
  `chat.mjs` (the stored conversation).
- Practice: `practice.mjs`, all of it: rounds, the bank of questions, answers, `/api/practice`. A round left less than a day ago is gone on with
  (`isLeft`): the same questions as they were, nothing written again. A mock exam under way stays on the device instead (`examLeft` in
  `plan.js`), with its answers and its clock. When a course has a past exam or
  notes on how it is examined (`examined` in `study.mjs`), its questions are written after the real ones and kept under that
  key. A question nearly every student misses moves up a level, and leaves the bank at the top.
  The rest of the bank is written before anyone asks (`prepare`): a round's worth at the student's level when they open an idea's lesson, and one level
  up when a round leaves them few unseen ones. One idea at a time, at most twice ever per idea, language and level (`question_fills`), paid by the
  app, and not in DeepSeek's double hours, over the daily budget, without credit or while the owner has it switched off. A student's own writing on the idea stops it.
- Lessons: `lessons.mjs` is the library. A topic has one lesson per subject; the first student to need it has it made, and the
  next three of everyone's plan are made ahead, for a credit each (`ahead`, called whenever a page asks for the plan; not in the hours DeepSeek costs double, and not while the owner has it switched off). One that
  failed is made again ahead of time at most twice (`lesson_retries`), at no further credit. The same problem asked by two
  students is one lesson, also while it is being made. `lessons.mjs` writes the maker's brief
  (the subject's notebook, the lessons before and after, what it builds on, the same topic's lesson in another subject to
  work from) and runs a queue that goes on after a restart: up to 3 at once (`APP_PARALLEL`), started 10 seconds apart and only while
  5 GB of memory is free. Those a student waits for go first, in the order they asked; work made ahead gets at most half of the slots. How far a student got, their writing and their own versions are here too.
  `jobs.mjs` keeps uploads (read, filed under a course), `jobs/runner.mjs` spawns the engine and stops one that goes silent,
  `jobs/media.mjs` makes covers of uploads, `ledger.mjs` keeps upload limits.
- Accounts and money: `auth.mjs`, `entitlements.mjs` (what Free, Plus and an account granted Unlimited (`role`) allow, and whether a subscription is paid up), `billing.mjs`
  (one door to both sellers) + `billing-paddle.mjs` (web, a webhook carries the subscription) + `billing-revenuecat.mjs` (app stores, a
  webhook has the student's purchases read again), `db.mjs` (accounts, jobs, shared lessons, the cost of every model call).
- Routes, one file per area in `routes/`: `account`, `auth`, `agent`, `dev` (the owner's tools), `jobs`, `lessons`, `media`, `reminders`, `setup` (the first run), `study`.
- Helpers: `http.mjs`, `sse.mjs`, `sqlite.mjs`, `mail.mjs`, `push.mjs`, `reminders.mjs`.
- For tests and trying things: `stub-engine.mjs` (hands out the example lesson, with no model and no voice), `stub-model.mjs` (a pretend model server).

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
conversation, so the provider's cache covers all but the last message. A turn runs to its end even when the connection goes (leaving the
page, a locked phone): the page finds the answer with GET. Only the student stops it (`/api/agent/stop`), and one message can wait for the answer under way. Never put anything that changes (the date, a due
count) into the prompt or rewrite an earlier message. What changed since the card was written is said once, as an
`[UPDATE]` in the next message. When the student is idle for 90 minutes, or the conversation is too long, the wrap-up
writes what lasts into the notes, sums the rest up in a few lines and starts a new window with a new card. A tool
returns what the model needs to go on in one step; to add one, give it a `run` and, when it draws something, a `ui`.

## The stage — `engine/stage/`

A lesson is JavaScript, in parts, that runs from top to bottom: `say()` speaks, and what happens is tied to the words that speak
of it. `engine/lesson/prompts/stage.md` is the whole guide to it (the maker reads the same page).

**Where:** `author.js` is what that code can call (things, places, motion, `say`), and `record()`, which runs the parts and returns
everything they did. `kit.js` adds what has parts of its own: matrices, axes, 3D space, tables, code, circuits, a calculation
that grows step by step; `author.js` also has the counting number and `near`, which finds words a free place when they are shown. `voice.mjs` is when each word is
said, guessed while a lesson is written and from the real voice at the end (`engine/tts.mjs`, ElevenLabs v4 Turbo, every sentence cached). It also writes
the lesson's sound, brought to -16 LUFS whatever the voice. **[voice.md](voice.md)** has the voices, what they cost and how words get their times: read it before you touch the voice.
`timeline.mjs` turns both into `lesson.json`: things with a life and tracks. `player.js` draws any moment of it as SVG (once per stretch in which nothing moves) and plays it;
the app, the study sheet and the studio all use it. `studio.mjs` is the closed Chromium page where lesson code runs; a lesson goes over to it
once, however many pictures are taken of it. `inspect.js` finds there what a student could not read, brackets included (words on words, crossed by a line,
behind a shape, too small, cut off, an arrow beyond its axes, a graph the size of a stamp), and says which way it would be free; what is only probably
wrong (a matrix without a name among others, axes without numbers, an empty half of the stage) is a remark.

**How:** a mistake in lesson code is told with its file, line and what to write instead; nothing is guessed or repaired. `fault()` notes one the
code can go on after, so everything that is wrong is told at once, and the parts that work can be looked at meanwhile. Inside `over()` a change
counts from where things stood when it began (`began`): one that counted from the frame before would run away. A new
ability goes into `kit.js` or `author.js` with a line in `stage.md`. Look at a lesson with `npm run try`, never only at its code.

## Open web-stage engine — `engine/open/`

An alternative drop-in lesson engine (`APP_ENGINE=engine/open/cli.mjs`) where the lesson agent writes unconstrained deterministic HTML5 Canvas/SVG/KaTeX scenes on Grademaxx's pure-black board (`#000`, warm chalk `#f4f4f1`, the 6 course inks).

**Where:** `stage.mjs` owns the 1920×1080 runtime shell, built-in chalk drawing primitives (`env.draw`, `env.camera`, `env.project3d`, `env.equation` KaTeX overlays), smooth scene cross-fades, interactive target collection, and `bundleStageHtml()`, which bundles all scenes, shared `motifs.js`, audio timing maps, local KaTeX, core fonts, and fetched assets into one self-contained `stage.html` safe to run inside `<iframe sandbox="allow-scripts">` under `app/http.mjs`'s strict CSP. `media.mjs` fetches license-safe Wikimedia Commons diagrams and converts PubChem 2D coordinates into dark-board chalk SVGs (lifting dark grays and serializing `manifest.json`/`credits.json` writes). `tts.mjs` records per-scene ElevenLabs v4 Turbo audio with word timestamps (throttled globally across parallel scenes via `engine/tts.mjs`), reuses in-memory PCM buffers when stitching, and checks `[[shown|spoken]]` + shown-LaTeX rules. `inspect.mjs` runs a concurrent Playwright Chromium tab pool for vision-first beat-synced verification (page reuse across unchanged files, full-timeline 0.5s crash sweeps in both dev inspect and bundled `stage.html`, blank/stagnation checks, cached beat-synced filmstrips, SVG layer bbox measurement, sandbox CSP check, `cover.jpg`, and per-part study-sheet stills). `make.mjs` orchestrates a 4-stage parallel Pi pipeline (`pi-bridge.mjs` proxies tools over localhost RPC, keeps Pi's own file tools to `scenes/*.js`, with auto `node --check`, zero-token craft/sync/target lint on JS writes, and stale screenshot pruning): Stage-1 Architect + Beginner-Student Pedagogy Critic (`submit_script` / `patch_script`), Stage-2 automatic parallel ElevenLabs TTS + shared `scenes/motifs.js`, Stage-3 parallel low-thinking Pi Scene Directors, and Stage-4 fresh Cinematic Visual Critic + targeted parallel polish. The architect is told the app's whole brief (`openBrief`: the problem word for word with its picture, the notebook, what comes before, and the lesson a version is made from); `cli.mjs` speaks the `@@event` subprocess contract (`app/jobs/runner.mjs`). `routes/lessons.mjs` serves `stage.html` under a sandboxing CSP, so its code never runs as the signed-in student. On the client, `app/public/js/open-player.js` mounts `stage.html?embed=1` in a sandboxed iframe driven by parent `<audio>`, preserving Apple Pencil ink, loop-to-circle, tutor board marks (`targets()`), and tutor snapshots (`snapshot()`).

## The lesson maker — `engine/lesson/`

**Where:** `make.mjs` runs it: three sketches in separate calls, a reader who picks one, then `work` (`engine/ai/agent.mjs`), one
session with tools that lasts until the lesson is handed in. `workshop.mjs` has the tools (write, edit, read, python, watch, review,
finish) and what they answer; all but finish run side by side, and what is written in one message is run once. A model sees some 900 tokens of a
picture, however much is on it, so `watch` shows a part one moment to a picture, with three moments of what moves. `review.mjs` has the readers. A
teacher reads the plan (`notes.md`) as soon as it is written, twice at most: nearly all a strict critic later held against a finished lesson stood in its
plan already, where it costs a fifth of a cent to find. The others go through what is made, side by side:
a checker for every three parts and for the quiz (it thinks, and recomputes), a critic for every part (it does not, and writes down what is in each
picture first), and a student who watches it once. Checkers and critics go on from review to review and see only the parts that look or
sound different; a finding whose quote stands nowhere in the lesson is let go. A part is finished when nothing its checker found, or its critic called a must in
the first two looks, is open. `notebook.mjs` writes a subject's page (notation, colours,
recurring cases). `prompts/` holds what each is told. `examples/` has two lessons written by hand, which stand in the prompt:
`determinants/` for a topic, and `two-blocks/` for a problem. They set the standard the maker copies, so a test holds
them to what the workshop asks. The first is also what tests and `npm run try` play. `cli.mjs <folder> <voice>` records a finished lesson again with another voice (paid: [voice.md](voice.md)).

**How:** the prompts set a high bar and explain the tools; they do not prescribe a form. A lesson on a path from zero (`zero` in its brief)
is told that its students have no class, no exam and none of the field's words, and so are its readers (`brief.mjs`). When a lesson is weak, look at its
`log.txt` and `session.json` first: a tool that answers badly costs more than a sentence missing in a prompt. Nothing limits time
or steps; `lessons.mjs` logs a lesson that cost more than $0.50, and keeps lessons waiting while the AI account is empty. The maker thinks while it plans
(`notes.md`) and while it corrects; in between it writes all parts in one message without thinking (`make.mjs`), which would be writing them twice.
On DeepSeek only thinking or not makes a difference: low and high effort think about as long. Making a lesson costs
about $0.27 and takes some 13 minutes, more than a third of the cost for the readers; one that a single student waits for (a problem, their own version) thinks less.

## Models — `engine/ai/`

- `provider.mjs` is the only way to call a model: DeepSeek, any OpenAI-compatible server (`openai:<model>@<url>`) or
  recorded answers (`replay:<dir>`). It handles streaming, retries, usage and cost (`prices.mjs`). While a turn has open tool calls, its
  `reasoning_content` must be sent back, or DeepSeek answers 400. No effort stands in `AGENT_MODEL`: it would win over the call's own. A tool call
  DeepSeek writes out as text is cut off here, and `runTurn` tells it on its last step to answer.
- `agent.mjs` has both loops: `runTurn` (the tutor: short, streamed) and `work` (long jobs, saved after every step). In `work` tools marked `apart`
  run side by side, a tool that breaks says that it is not the work's fault, and an answer that ran out of room is told so instead of being asked for again. `args.mjs` fits
  a call's arguments to its tool, and says what is missing.
- `extract.mjs` reads an upload. `course.mjs` decides which course it belongs to.
- `questions.mjs` writes practice questions the way each subject tests: a choice between answers, kept when a second reader answers the same and finds
  it sound, or, for what is calculated, a program (one with parts is answered by its last), each with a separate program that
  solves it from the question's words alone. A question whose two answers differ is dropped. A new version of a kept question costs nothing.
- `program.mjs` runs what a model wrote in Python (`python.mjs` is the sandbox) and gives back its named values.
- `board.mjs` takes the tutor's tags out of its text (marks on the stage, drawings, sums) and keeps only marks that land on something.
- The pen: the tutor draws by writing a few lines of Python (`circle(…)`, `curve(f, a, b)`, `resistor(a, b)`…). `pen.py` is what they can
  call: every usual way to write a call works, and a line that fails costs only itself. `shared/pen.mjs` scales the shapes, draws
  axes and finds each label a free spot. To add a call: `API` in `pen.py`, a line in `PEN_RULES`, a case in the pen's tests.
- `engine/shared/` is used by the server and the page too: text, questions, units, answers (`answer-check.mjs`), expressions.

**How:** count the cost. Keep the start of every prompt the same from call to call (the order of system text and tools
matters). Prefer code over another model call. When a model's answer is refused, first ask whether it was right: if so, fix
the reader, add the answer to the tests, and do not add a retry. If a change should make something cheaper, faster or better,
measure it (next section).

## Measuring with the real model (paid, keep it minimal)

Only for changes to model use or lesson quality, to compare the change with what it replaces. Never just to try
something.

1. Choose the 1–2 cases from `bench/cases.json` that exercise your change.
2. Measure before and after with identical arguments, once each. After means your worktree. Before means a clean
   checkout of the base:
   `git worktree add /tmp/es-before-<goal> origin/main && ln -s "$PWD/node_modules" /tmp/es-before-<goal>/`
   Run this in each of the two folders:
   `node --env-file=/home/ubuntu/explainer-studio/.env bench/run.mjs --only <id>[,<id>] --label <before|after> --json /tmp/<goal>-<label>.json`
   Each run starts its own isolated server and data folder; the live app is not touched. Remove
   the before worktree afterwards (`git worktree remove /tmp/es-before-<goal>`).
3. Use what the live app uses. Don't set or override any `APP_*` model or effort variable on the command line.
4. Avoid peak hours, when DeepSeek charges double: weekdays 01:00–04:00 and 06:00–10:00 UTC. A lesson costs $0.15 or more to
   make, so make one only when the lesson maker itself changed; to try a prompt or a tool, one call on a finished lesson is enough.
5. Put the comparison in the PR: how long it took, model calls, tokens and cost, before → after,
   plus the total spent. Whoever merges the change adds the spend to `bench/spend.md`.

## Tests — `npm test` (free, offline, under a minute)

Node's own test runner; a test stands beside what it tests, as `<area>.test.mjs`.

| File | Covers |
|---|---|
| `engine/stage/stage.test.mjs` | Lesson code run for real: timing, what stays, mistakes and what cannot be read |
| `engine/lesson/lesson.test.mjs` | Making a lesson with a model that answers from a script |
| `engine/ai/ai.test.mjs` | Reading model answers, uploads, practice questions, programs, the tutor's tags and pen |
| `app/logic.test.mjs` | Ideas, events, plan, memory, the conversation |
| `app/accounts.test.mjs` | Sign-in, plans, payments, push, reminders |
| `app/server.test.mjs` | The real server with the stub engine and stub model, and its pages in a browser |

`node --test --test-name-pattern="pen" engine/ai/ai.test.mjs` runs a few. `bash scripts/factory/gate.sh` runs `npm test` plus checks for
syntax, secrets and protected paths.

## Trying it

`npm run try` runs the whole app on port 8890 with the stub engine and the stub model, on its own data in
`/tmp/grademaxx-try`; no real model is called. Sign in as `owner@example.com` with the code printed in the log. Ctrl-C stops it.
Every topic gets the example lesson, silent; `STUB_LESSON=<a finished lesson folder>` plays that one, with its voice. To try a change with
the real model, use the app on 8788 (see Ops).

## Ops

- Live: `/home/ubuntu/explainer-studio` on `main`, port 8788, data in `app-data/`, on a shared VPS (other services run
  there too).
- `scripts/factory/deploy.sh` puts `origin/main` live: it fast-forwards, gates, restarts the app on 8788 as the systemd
  user service `explainer-live` (so it outlives the agent that deployed it), checks that the app answers, and rolls
  back on failure. `deploy.sh --restart` only restarts the app (lessons being made go on where they were). Logs:
  `app-data/server.log`; status: `systemctl --user status explainer-live`.
- `deploy/vps.sh` is a full install for a fresh server (system packages, Python, Docker sandbox image).
