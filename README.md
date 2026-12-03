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
pip install faster-whisper      # word timing for the narration
# also needed: ffmpeg, and Playwright with Chromium (npm i -g playwright && npx playwright install chromium)
export DEEPSEEK_API_KEY=...     # the models (DeepSeek V4.1 Flash: solving, lessons, tutor)
export GEMINI_API_KEY=...       # narration with Gemini TTS, or the Libra-TTS worker instead (services/tts-worker):
                                # TTS_PROVIDER=modal TTS_WORKER_URL=... TTS_WORKER_TOKEN=...
```

## Use

```bash
node engine/cli.mjs check   lessons/<lesson> --only q01   # narration + boards, screenshots in out/<lesson>/q01/check/
node engine/cli.mjs render  lessons/<lesson> --only q01   # out/<lesson>/q01/video.mp4
node engine/cli.mjs render  lessons/<lesson>              # every part, then out/<lesson>/<lesson>.mp4 with chapters
node engine/cli.mjs preview lessons/<lesson>              # watch built pages in a browser with sound
node engine/cli.mjs join    lessons/<lesson>              # join rendered parts into one MP4 with chapters and subtitles
node engine/cli.mjs voices                                 # the 30 prebuilt voices
node engine/cli.mjs voices --sample "Hi!" --only Kore,Puck   # record samples to compare, in out/voices/
node engine/cli.mjs render lessons/<lesson> --voice Kore --style "calm, friendly"   # another voice or tone
node engine/cli.mjs validate lessons/<lesson>             # check JSON lesson plans (qNN.json), no API calls
node engine/cli.mjs live lessons/<lesson> --only q01 --check   # a lesson that plays while it is written (live.html)
node engine/cli.mjs solve lessons/<lesson> --only q01      # solve and verify one question, no lesson (the same caches as live)
node engine/cli.mjs eval lessons/<lesson> --explanation teach --tag low --llm deepseek:deepseek-flash#low --only q01,q04
                                                          # measure a model and effort: answers, repairs, length, $ per lesson
npm test                                                  # lesson-plan harness self-test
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
  board is checked on its own (`validateBoard`), repaired on its own if needed, narrated with one TTS request, aligned
  by a Whisper process that stays loaded, and appended to the playing page (`window.addSegment`). At the end the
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
`APP_PLANNER` (`deepseek:deepseek-flash`, effort per explanation type from `EFFORT` in `engine/ai/pipeline.mjs`),
`APP_TUTOR` (also changes and quizzes), `APP_READ_LLM` and `APP_BOARD_LLM`; thinking is high for solving, low for explain and teach lessons, the tutor checking written work and reading uploads, and off for quick lessons, the question board and the tutor's other turns (`EFFORT` in `engine/ai/pipeline.mjs`, measured with `eval --live`). The solver runs its
program with a `run_python` tool before it answers (it sees the facts, the answer and the option it matches, and what
the later checks would refuse); `APP_SOLVER_TOOLS=0` turns that off. Any stage can use
another model: `openrouter:<model>@<host>` (`OPENROUTER_API_KEY`; the host is pinned, with no fallback to another),
`gemini:<model>`, `openai:<model>@<url>`. For development without credits: `replay:<dir>` / `agent:<dir>` for any of
them (`agent:` waits for answers written by hand), `APP_TTS_MODEL=fake` (silent narration with real timing),
`APP_DATA=<dir>` (another data folder), `APP_STREAM=0` (the whole lesson first, as before).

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
APP_PASSWORD='...' DEEPSEEK_API_KEY='...' GEMINI_API_KEY='...' node app/server.mjs   # here, on the first free port from 8787
APP_PASSWORD='...' DEEPSEEK_API_KEY='...' bash deploy/vps.sh        # on a Debian/Ubuntu server (see the script for narration)
```

The web app runs generated Python in Bubblewrap. On Linux, install `bubblewrap` and `util-linux` and allow
Bubblewrap to create user and network namespaces. The VPS installer tests this before starting the app.
The server will not run generated Python outside the sandbox. Standalone CLI generation is for trusted inputs only.

## How it works

| File | Role |
|---|---|
| `engine/dsl.mjs` | Authoring vocabulary: scenes, beats, blocks (text, maths, tables, options, SVG, 3D) and ops (highlight, show, strike, pick, pause). |
| `engine/tts.mjs` | Gemini TTS, one request per question, cached on disk; tone set with `speech_metadata.style`. |
| `engine/align.py` | Whisper word timestamps, so every block appears when its sentence is actually spoken. |
| `engine/build.mjs` | Lays out the timeline: cuts the narration between beats, inserts board changes and pauses, writes the page, audio and subtitles. |
| `engine/runtime.js` | Runs in the page: `seek(t)` sets the board exactly as it is at time t, so frames are reproducible. |
| `engine/render.mjs` | Headless Chromium captures only frames that change; ffmpeg holds still frames and adds the audio. |
| `engine/plan/` | JSON lesson plans: schema and teaching styles, component library (parameterised drawings), validator with fix messages (per board and per lesson), compiler to scenes. |
| `engine/ai/` | The model stages: reading uploads, solving with code, writing lessons (whole or streamed), the tutor, changes and quizzes; one provider layer for every model. |
| `lessons/` | One folder per lesson; `lesson.mjs` sets the title and voice, `qNN.mjs` or `qNN.json` are the parts. |
