# Explainer Studio

Narrated, subtitled teaching videos from study material: each question becomes a sequence of full-screen boards
(KaTeX maths and chemistry, SVG drawings that build themselves, rotating 3D models) timed word by word to a
text-to-speech narration, with pauses for the viewer to think, burned-in subtitles and an `.srt` file.

The teaching method (puzzle first, concepts just in time, one colour per quantity, built equations, prediction and
"your turn" pauses, recognition and transfer) and the full authoring guide are in
[.claude/skills/explain/SKILL.md](.claude/skills/explain/SKILL.md): attach this repository to a Claude Code session
and ask for a question, a problem set or an exam to be explained.

## Setup

```bash
npm install                     # KaTeX, three.js, fonts
# For Modal narration (recommended): TTS_PROVIDER=modal TTS_WORKER_URL=... TTS_WORKER_TOKEN=...
#   (runs Libra-TTS + Qwen3-ForcedAligner-0.6B on Modal GPU; VPS only needs sympy + numpy)
# For Gemini TTS fallback: export GEMINI_API_KEY=...
# Also needed: ffmpeg, poppler-utils (pdftoppm), and Playwright with Chromium
export DEEPSEEK_API_KEY=...     # the models (DeepSeek V4.1 Flash: solving, lessons, tutor)
```

## Use

```bash
node engine/cli.mjs live    lessons/<lesson> --only q01 --check   # streamed lesson (live.html) + board screenshots
node engine/cli.mjs solve   lessons/<lesson> --only q01           # solve and verify one question (shared cache)
node engine/cli.mjs check   lessons/<lesson> --only q01           # narration + boards, screenshots in out/<lesson>/q01/check/
node engine/cli.mjs render  lessons/<lesson> --only q01           # out/<lesson>/q01/video.mp4
node engine/cli.mjs preview lessons/<lesson>                      # watch built pages in a browser with sound
node engine/cli.mjs validate lessons/<lesson>                     # check JSON lesson plans (qNN.json), no API calls
npm test                                                          # full plan, AI, and app self-test suite
```

A part is either a hand-written `qNN.mjs` or a **JSON lesson plan** `qNN.json`: the format a low-cost model fills
in, validated by the harness and compiled to the same scenes. See [docs/lesson-plan.md](docs/lesson-plan.md).

## Web app (prototype)

An iPad-first study app (works on a phone and a desktop too). Sign in with a password; the home screen keeps your
uploads and lessons and lets you continue where you left off. Add a photo, scan, PDF or text of a question, pick a
question and an explanation (teach, explain, quick), and the lesson plays large in the centre, with its boards as
chapters underneath and the tutor on the right (a bottom sheet in portrait). On an iPad, Safari → Share → Add to Home
Screen installs it as a full-screen app.

- **Lessons play while they are written** (`engine/ai/live.mjs`). For text-only questions, a fast call can write the
  question board while the solver works. For an attached image or PDF, the writer uses the solver's transcription
  for the opening board. The lesson writer streams JSON Lines (a header, one board per line); each
  board is checked on its own (`validateBoard`), repaired on its own if needed, narrated and aligned on the
  Modal Libra-TTS + Qwen3-ForcedAligner worker, and appended to the playing page (`window.addSegment`). At the end the
  lesson-wide checks run (`validateLesson`) and the boards are joined into the usual page for the board check,
  thumbnails and MP4.
- **Progress without polling.** The server runs each lesson as an engine process and keeps its state from the typed
  events the engine prints (`engine/events.mjs`, `app/state.mjs`), never from log text; the log goes to
  `jobs/<id>/logs/`. The library (`/api/events`) and a lesson being written (`live.events`) are Server-Sent Events
  streams: a board reaches the player a few milliseconds after it is published, and the page polls only where a
  stream does not get through. A question the student opens is solved in the background (`solve`, free for the
  student), so the lesson asked for next starts with its answer verified. An engine process silent for
  `APP_WATCHDOG_MINUTES` (10) is stopped and its lesson refunded. `APP_ENGINE=app/stub-engine.mjs` stands in for the
  engine in tests.
- **The tutor** (`engine/ai/tutor.mjs`, `js/tutor.js`) keeps one conversation per question. Each turn is laid out for
  the API's cache: fixed instructions, the question record (question, verified answer, analysis, facts, the lesson's
  narration), the recent turns, then the screen as text (the visible ids, kinds, positions and contents, and the
  sentence being said). "I didn't understand here" asks for the current point another way; a loop drawn around
  something on the board (with the Pencil, or a finger after "Circle to ask") asks about it and adds a small picture
  of it. Replies stream with mark tags (`<circle target=…/>`, `<underline>`, `<arrow>`, `<tick>`, `<cross>`,
  `<note>`…) that the app draws on the board as the words arrive (`js/board.js`). A number in a reply must be a fact,
  on the screen or in the question, or a `<calc expr=…/>` the server computes; others are marked as not verified,
  and a note with one is not drawn. Replies are rendered as safe Markdown + KaTeX built element by element (no model
  HTML). While a lesson is still being written, the tutor works from the boards written so far.
- **Writing on the board** (`js/board.js`, `js/ink.js`): the Pencil always writes (Pointer Events, pressure,
  perfect-freehand); a finger or the mouse when writing is on, and otherwise a tap plays or pauses. Pen colours,
  highlighter, eraser and undo take the place of the board strip; strokes are saved per board and come back on replay.
  The tutor sees the ink as shapes in the screen text (`ink:3 writing over res`) and can tick or cross a stroke; a loop
  written around something offers to ask about it; "Check my work" adds a small crop of the board with the ink. The
  study sheet (`js/sheet.js`) prints each board with the ink and the tutor's explanations.
- **Changing the lesson, and quizzes.** "Another way" adds boards after the current one and "Slower" writes it again
  (`engine/ai/change.mjs`): one call with a fixed, cached system prompt; the new boards pass the same per-board checks
  (numbers traced, new `derived` values allowed), are repaired on their own, narrated with the lesson's voice and
  put into the player (`player.change`, which splits a single-audio lesson where needed). The original is kept;
  Versions switches the changes on or off. "Quiz me" (`engine/ai/quiz.mjs`) writes a round of questions, each with a
  program; the harness runs them and drops any whose answer is not computed or not an option, and marks the student's
  replies against the computed answers (2% tolerance, units and SI prefixes, a power-of-ten slip named). Each program
  also computes what typical mistakes give (`mistake(name, value, says)`): a wrong reply that matches one is told which
  ("That is what you get if the 25.0 mL is not converted to litres"), and each wrong option is tied to the mistake that
  produces it. The tutor can offer any of these at the end of a reply (`<offer kind="detour|slower|quiz">`); it
  happens only if the student taps it.
- **Learning across sessions** (`app/learner.mjs`, `app/routes/learning.mjs`, `js/review.js`). Every lesson has 1–5
  concepts (the lesson's or the question's, else from its topic); lessons finished, "I didn't understand here", circled
  questions, checked work (the tutor's ticks and crosses), quiz and review answers and "slower"/"another way" are
  weighted signals that move a per-concept mastery estimate (a weighted share of successes that fades with time) and
  a spaced-repetition due date. The tutor's turn and the lesson writer get a profile of at most 120 tokens ("STUDENT:
  secure: … Shaky: … New: …"). The home screen shows a daily review (due ideas, streak, strengths and ideas to
  practise); its questions are written ahead per lesson by the quiz writer and marked and diagnosed the same way.
  The tutor thinks (low effort) only to check written work; other turns answer without thinking.

Client: `app/public/` (plain ES modules, no framework): `js/main.js` routes, `js/home.js` library and questions,
`js/lesson.js` the lesson view, `js/board.js` the layer over the board (ink, circle to ask, the tutor's marks, the
screen as text), `js/ink.js` strokes, `js/tutor.js` the tutor panel, `js/quiz.js` quiz cards, `js/sheet.js` the study sheet, `js/sheets.js` sheets and the library drawer, `css/app.css` the design tokens.

Models (environment): every stage uses DeepSeek V4.1 Flash by default (`DEEPSEEK_API_KEY`): `APP_SOLVER` and
`APP_PLANNER` (`deepseek:deepseek-flash`, effort per explanation type from `EFFORT` in `engine/ai/live.mjs`),
`APP_TUTOR` (also changes and quizzes), and `APP_EXTRACT`. The solver defaults to `APP_SOLVER_MODE=adaptive` (one
low-effort Python-verified solve on clean multiple-choice questions; independent second solve + high-effort escalation
on open questions, OCR corrections, or repairs; set `APP_SOLVER_MODE=agree` or `single` to override). `APP_SOLVER_TOOLS=0`
turns off the `run_python` tool. Plan switching via `/api/account/plan` is disabled by default (`APP_ALLOW_PLAN_SWITCH=1`
to enable for dev/testing); set `TRUST_PROXY=1` only when deployed behind a trusted reverse proxy. Any stage can use
another model: `openrouter:<model>@<host>` (`OPENROUTER_API_KEY`; the host is pinned, with no fallback to another),
`gemini:<model>`, `openai:<model>@<url>`. For development without credits: `replay:<dir>` / `agent:<dir>` for any of
them (`agent:` waits for answers written by hand), `APP_TTS_MODEL=fake` (silent narration with real timing),
`APP_DATA=<dir>` (another data folder), `APP_STREAM=0` (the whole lesson first, as before).

Narration without a GPU or an outside service: `APP_TTS_MODEL=kokoro` reads lessons with Kokoro on the server's own CPU
(about as long to make as the audio lasts on 4 cores). Start `services/kokoro-worker/worker.py` (its header has the
install line) and give both it and the app the same `KOKORO_WORKER_TOKEN`.

**Cost.** Every model call records what it cost in dollars (`engine/ai/prices.mjs`: a price table with DeepSeek's peak
hours and Gemini's scheduled price changes; OpenRouter reports each call's cost itself), and so does the narration
(Gemini TTS by seconds of audio, the Libra worker by GPU time, `MODAL_L4_PER_HOUR`). Lesson summaries
(`ai/summary.json`, `ai/live-summary.json`) carry the totals; the server log shows each tutor turn, change and quiz.

**Cache.** A lesson is cached by stage (`app/ledger.mjs`, `lessonKeys`): the same question with the same lesson
settings reuses the written lesson whatever the voice, tone, speed or gaps (only the narration and page are made again,
no model call, nothing charged), and with the same settings throughout the finished lesson is copied. Solutions are
shared by every upload (`DATA/solved`, by the question alone), so a question another student asked is not solved
again; one whose answer key disagrees is solved again. Lessons keep only compressed audio (AAC); narration clips not
used for `APP_TTS_CACHE_DAYS` (14) are deleted.

Measured on Gemini 4 Hydrogen: a quick lesson was written in 7.3 s at low thinking (7.6k input, 1.1k output, 0.4k
thinking tokens); the question board takes 4.6 s with Flash at low thinking; a tutor turn is about 4.2k input tokens
(2.2k cached from the second turn), 160 output and 400–530 thinking tokens, first text after about 3.8 s.

```bash
APP_PASSWORD='...' DEEPSEEK_API_KEY='...' TTS_PROVIDER=modal TTS_WORKER_URL='...' TTS_WORKER_TOKEN='...' node app/server.mjs   # first free port from 8788
APP_PASSWORD='...' DEEPSEEK_API_KEY='...' bash deploy/vps.sh        # on a Debian/Ubuntu server (see the script for narration)
```

The web app runs generated Python in Bubblewrap. On Linux, install `bubblewrap` and `util-linux` and allow
Bubblewrap to create user and network namespaces. The VPS installer tests this before starting the app.
The server will not run generated Python outside the sandbox. Standalone CLI generation is for trusted inputs only.

## How it works

| File | Role |
|---|---|
| `engine/dsl.mjs` | Authoring vocabulary: scenes, beats, blocks (text, maths, tables, options, SVG, 3D) and ops (highlight, show, strike, pick, pause). |
| `engine/tts.mjs` | Narration with on-disk cache: Libra-TTS + Qwen3-ForcedAligner on Modal (`services/tts-worker`), or Gemini TTS fallback. |
| `engine/build.mjs` | Lays out the timeline: cuts the narration between beats, inserts board changes and pauses, writes the page, audio and subtitles. |
| `engine/runtime.js` | Runs in the page: `seek(t)` sets the board exactly as it is at time t, so frames are reproducible. |
| `engine/render.mjs` | Headless Chromium captures only frames that change; ffmpeg holds still frames and adds the audio. |
| `engine/plan/` | JSON lesson plans: schema and teaching styles, component library (parameterised drawings), validator with fix messages (per board and per lesson), compiler to scenes. |
| `engine/ai/` | The model stages: reading uploads, solving with code, streaming lessons, the tutor, changes and quizzes; one provider layer for every model. |
| `app/db.mjs` | Single unified SQLite WAL database (`app-data/app.sqlite`) storing users, sessions, jobs, resumes, lesson cache, question bank, usage rollups, credits/ledger, and learner mastery. |
| `lessons/` | One folder per lesson; `lesson.mjs` sets the title and voice, `qNN.mjs` or `qNN.json` are the parts. |
