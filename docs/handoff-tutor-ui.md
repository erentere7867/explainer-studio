# Handoff: Explainer Studio, phase 2 — streaming lessons, a tutor that shows, iPad-first UI

Paste everything below the line into a new Claude Code session with the repository `erentere7867/explainer-studio`
attached. Work on the branch `claude/funny-clarke-ftownh` (or a new branch from it) and open a pull request when a
milestone is done.

---

You are continuing Explainer Studio, a web app that turns a student's uploaded question (photo, scan, PDF or text)
into a narrated lesson that builds itself on a board in step with the voice. This phase makes it feel like a one-to-one
teacher: the lesson starts in seconds, a tutor that knows exactly what is on the screen answers questions and draws
on the board while it explains, the student can write on the lesson with an Apple Pencil, and the whole interface is
redesigned for the iPad.

## Read first (in this order)

1. `README.md`, then `.claude/skills/explain/SKILL.md`: the teaching method. It is the product; keep it.
2. `docs/lesson-plan.md`: the JSON lesson plan, the component library, the checks, and the question-to-lesson pipeline.
3. `lessons/kim101e-plan/q01.json`: the reference lesson the user rated "wow, that was great". The examples for the
   shorter explanation types are in `engine/ai/examples/`.
4. The code: `engine/ai/pipeline.mjs` (solve → verify → plan → validate → repair), `engine/ai/provider.mjs`
   (Gemini, DeepSeek, OpenAI-compatible, replay and agent providers), `engine/ai/prompts.mjs`,
   `engine/plan/{schema,components,validate,numbers,compile}.mjs`, `engine/build.mjs` (narration, pacing, timing,
   page), `engine/runtime.js` (the lesson page: `seek(t)`, `window.player`), `engine/settings.mjs`,
   `app/server.mjs` and `app/public/*` (the current web app), `deploy/vps.sh`.
5. Run `npm test` (must pass, offline, no credits) and look at the app locally:
   `APP_PASSWORD=local-test-pass node app/server.mjs`.

## What exists and what was learned (do not re-derive)

- **Pipeline.** A question is solved by a model that writes Python; the harness runs it and keeps the printed values
  ("facts"); the answer must match an option (within 1.5%) and the answer key when one is given, or nothing is made.
  The lesson writer gets the question, the solver's analysis and the facts, and returns a JSON lesson plan; the
  validator checks structure, template order, cue phrases, narration hazards, TeX, the colour key, pauses, the key
  sentence, word budgets per explanation type, and that **every number on the board or in the narration traces to a
  fact, the question, or a `derived` expression over facts**. Errors go back to the model (repair rounds). This
  guarantee must hold for everything new in this phase (detours, edits, quizzes, tutor drawings with numbers).
- **Calls per question.** Listing the questions of an upload: one cheap call (`gemini:gemini-3.8-flash`). Solving: one
  call with the original file attached; the solver corrects the copied text from the original. Writing: one call plus
  repair rounds. Solutions are cached per question (`cacheDir`), so another explanation type skips solving.
- **Explanation types:** teach (5–10 min), explain (3–5 min), quick (1.5–3 min); one shared method. The narration reads
  the question, never the answer options (a check enforces it).
- **Models.** The app uses **Gemini 4 Hydrogen** for solving and writing. Use **low thinking for lesson writing and the
  tutor**: verified that `generationConfig.thinkingConfig.thinkingLevel: "low"` is accepted by
  `gemini-4-hydrogen` (and `thinkingBudget` too). Keep solving at the default thinking (correctness first).
  DeepSeek V4.1 Flash is wired in as an alternative (`deepseek:deepseek-flash`, `#low`/`#none` effort suffix): 20/20
  on the midterm at high effort, 19/20 at low. Keep the provider layer model-agnostic.
- **Streaming is verified.** `POST .../models/gemini-4-hydrogen:streamGenerateContent?alt=sse` with low thinking:
  headers after ~3.5 s, first text immediately after, then a chunk every ~100 ms. SSE events are separated by
  `\r\n\r\n` (parse CRLF). One JSON object per line streams cleanly.
- **Caching.** Prompts are laid out static-first (fixed instructions and examples, then the question), so the long
  fixed part is shared across lessons and repair rounds hit the cache. Gemini's `cachedContentTokenCount` and
  DeepSeek's `prompt_cache_hit_tokens` are recorded per call (`summary.json`). Keep this layout for every new prompt.
- **Narration.** Gemini TTS (`gemini-3.8-flash-lite-tts`, 30 voices, tone via `speech_metadata.style`), one request per
  lesson today. Silences between words are trimmed and the voice runs at 1.1× (pitch kept); word times come from
  Whisper `base.en` (as accurate as `small.en` here, 4× faster). Board changes are cut in the quietest part of the gap,
  found in the audio. A regression check (every board must open on its first word) caught a drift bug once; keep a
  check like it.
- **Player.** Lessons play as web pages (no video render; MP4 only on request). `window.player` in the lesson page:
  play/pause/seek/rate/subtitles/boards, and pause-and-try holds that wait for the student.
- **Answer boxes are not wanted** (the user decided). Pause-and-try stays as a plain pause.
- **Scope set by the user:** English only, one shared password (no accounts), Gemini 4 Hydrogen, iPad first.

## The goals of this phase, in order

### Milestone A — iPad-first UI/UX redesign (do this first; everything else lives in it)

Design and build a clean, calm study interface. It should feel like a premium study app, not a dashboard.

- **Layout (iPad landscape first, then portrait and phone):** the lesson large in the centre; the tutor panel on the
  right (collapsible); a strip of board thumbnails under the lesson that doubles as chapters and shows boards still
  being built; a compact top bar (question title, explanation type, settings). Portrait/phone: lesson on top, tutor as
  a bottom sheet.
- **Library:** the uploads and their questions and lessons (left drawer or a home screen), so nothing is lost; resume
  where you left off.
- **New-question flow:** upload or paste → questions listed → pick a question and a type (teach / explain / quick) →
  the lesson opens and starts. Settings (voice, tone, speed, silences, subtitles) in a sheet, not on the main page.
- **Installable web app:** a web app manifest, icons, `apple-touch-icon`, `theme-color`, safe-area insets, no
  rubber-band scrolling in the lesson area. Since iPadOS 26 every Home Screen site opens as a web app; there is no
  install prompt, so add a short "Add to Home Screen" hint on iPad. Only `display: standalone` is supported on iOS.
- **Design system:** one set of tokens (colour, type scale, spacing, radius), light and dark themes, touch targets of at
  least 44 px, visible focus states, no layout shift while lessons build.
- Keep it framework-free (or a very light dependency) unless you have a strong reason; the server is plain Node.

### Milestone B — Streaming lessons: playing within about 30 seconds

- **The question first.** As soon as a question and type are chosen, narrate and show the question board (it needs no
  solving: it shows the question and options and reads the question). Solving runs in parallel; the question reading
  covers most of the solving time.
- **Write the lesson board by board.** Change the writing call to stream (SSE) and to emit **one JSON object per line**:
  a header line (style, label, topic, colors, key_sentence, answer, derived) and then one line per board. Keep JSON
  mode off for this call and parse lines; repair slips with the existing `parseJsonAnswer`.
- **Per board, as it arrives:** validate the checks that are local to a board (structure, cues, narration hazards, TeX,
  colours, numbers), narrate it (one TTS request per board, a small pool in parallel, retry on 429), pace and align it,
  and append it to the player. Split `validatePlan` into per-board checks and whole-lesson checks; keep one function
  that runs both for non-streaming use.
- **At the end:** whole-lesson checks (template order, pause count, key sentence repeats, word budget). A failing board
  is regenerated on its own (a board-level repair prompt with the report), not the whole lesson.
- **Player:** the timeline grows while playing; board thumbnails show "building…"; if the student catches up, show a
  short "next board is coming" state and continue automatically.
- **Cost:** streaming is the same single request; per-board TTS costs the same characters (only the short style
  instruction repeats). Board-level repair is cheaper than whole-lesson repair. Measure and log it.
- Keep `node engine/cli.mjs generate` working for whole lessons (tests, evaluation).

### Milestone C — The tutor: one session per question, and it shows on the board

- **Session.** One persistent tutor session per question, saved on the server (survives closing the app). Each turn
  is sent with: (1) fixed tutor instructions (identical for every student: cached), (2) the question record — the
  question, the solver's analysis, the facts, the current lesson plan — identical across turns (cached), then (3) the
  chat so far and **the screen state**: lesson time, board index and title, the sentence being spoken, the blocks and
  component parts visible with their text/TeX, and the student's ink on this board (see D). Hydrogen with low
  thinking, **streamed**.
- **"I didn't understand here"** — a one-tap button: sends the screen state with that intent; the tutor explains the
  current point differently (simpler, another picture, a smaller step).
- **Free chat** at any time, with the same screen state attached.
- **Circle to ask** — the student draws a loop around something (pen or finger) and types or picks a question: send the
  elements under the loop (block ids, component parts, TeX source, values) plus a cropped image of the region.
- **The tutor draws while it talks (the key feature).** The tutor's streamed reply is text with **inline action tags**
  that the client executes as they arrive, so the drawing happens in step with the words, for example:
  `<circle target="p5_bars-work"/>`, `<underline target="p4_signed"/>`, `<arrow from="..." to="..."/>`,
  `<tick at="ink:3"/>`, `<cross at="ink:5"/>`, `<note at="x,y">ratio + 1</note>`, `<highlight target="..."/>`.
  Targets are real element ids on the current board (blocks, `{colour#id|phrase}` spans, component parts), the
  student's ink strokes, or board coordinates (1920×1080). Validate every tag client-side (unknown targets are ignored,
  never rendered as text); render on an overlay inside the lesson page with animated hand-drawn marks
  (`rough-notation`, MIT, for circle/underline/box/highlight/bracket on DOM elements; your own animated SVG paths for
  arrows, ticks, crosses and notes). Tutor marks are temporary (fade on board change or on request) and recorded in
  the chat history. Any number the tutor writes must trace to a fact or `derived` (same rule as lessons).
- **Offers, not surprises.** When a deeper change would help, the tutor offers it in the chat ("Want me to show this in
  the lesson?") and does it on the student's yes (Milestone E).
- Render tutor text as sanitised Markdown + KaTeX; never inject model HTML.

### Milestone D — Writing on the lesson (Apple Pencil first)

- A drawing layer over the lesson in board coordinates (so it scales with the board), with pen, highlighter, eraser and
  a few colours; smooth pressure-sensitive strokes with `perfect-freehand` (MIT): pass Pencil pressure as the third
  point value with `simulatePressure: false`.
- Pointer Events only (`pointerType` `pen`/`touch`/`mouse`, `pressure`), `touch-action: none` on the drawing surface.
  Safari delivers Pencil `pointermove` at high rate but may not support `getCoalescedEvents()`: feature-detect it.
  Safari handles one input type at a time (a Pencil stroke blocks finger touches until it lifts), so design a clear
  pen mode: with the Pencil, draw; with a finger, use the controls (and an option to draw with a finger).
- Strokes are saved with their board and lesson time, persisted on the server, shown again on replay, and **always
  available to the tutor** (vectors, bounding boxes, and on request an image of the board with the ink, rendered
  server-side with the existing Playwright setup: `seek(t)` + strokes overlay + screenshot). "Check my work" asks the
  tutor to look at the strokes and mark them right/wrong with ticks, crosses and notes (C).
- Export: a study sheet (board snapshots with the student's notes and the tutor's marks) as PDF or images.

### Milestone E — The tutor changes the lesson, and quizzes

- **Detours.** On request, the tutor adds one to three new boards right there (another picture, a smaller step) using
  the same plan format, components and checks, narrated and inserted; afterwards the lesson continues where it was.
- **Edits with versions.** "Explain step 2 more slowly" rewrites that board (validated, re-narrated); the original
  lesson is kept and the student can switch back.
- **Quiz me.** The tutor creates new questions of the same type in the chat; **their answers are computed by code
  first** (reuse the solver: a variant question → Python → facts) so a quiz never marks a correct answer wrong; it
  checks the student's reply (number with tolerance and units, or option/term), gives feedback, and offers a detour
  when the student is stuck. Three to five questions per round, harder after correct answers.

### Milestone F — More visuals (components)

Add, in the existing component style (parameters only, named parts revealed on cue, the colour key, an example, a
gallery entry, tests), chosen from the questions in `evals/kim101e-2023-mt1.json`:
energy-level diagram (Q3), periodic-table snippet with trend arrows (Q4, Q5), two bulbs joined by a valve (Q9), gas
collected over water / manometer (Q18, Q20), a mole-map for stoichiometry chains (Q11–Q15). Then, if time allows,
a reaction energy profile and a titration curve. Add physics and maths questions with keys to the evaluation set
before building components for them.

## Not in this phase (decided)

- Spoken tutor replies and voice input (later; text with drawing first).
- Answer boxes in the lesson; automatic grading of every stroke (only "check my work" on request).
- Accounts, payments, sharing, other languages (English only), a native iOS app (the installable web app is enough).
- Real-time collaboration.

## How to work

- **Show the user a sample at each milestone and wait for feedback before the next.** The user wants each finished
  piece sent as soon as it is ready, and a first sample reviewed before scaling up. Screenshots of the iPad layout
  (Playwright with an iPad viewport, e.g. 1180×820 and 820×1180) count as samples for Milestone A.
- **Credits are limited.** Gemini credit is low: use the `replay:` and `agent:` providers and recorded answers for
  development and tests; make real model calls deliberately, log tokens and cached tokens per call, and report the
  cost of each feature (per lesson, per tutor turn).
- **Tests.** `npm test` runs offline and must keep passing; add tests for every new check, parser, tag validator and
  component. Keep `node engine/cli.mjs check` (layout) and the board-start check green on the sample lessons.
- **Do not weaken the guarantees:** answers verified by code, every shown number traced, no model HTML in the page.
- Never commit keys, `.env`, `app-data/`, `cache/`, `out/` or rendered media. Deploy with `deploy/vps.sh` (the user
  runs it on their VPS; it installs everything and starts the app on a free port).

## Definition of done for the phase

On an iPad, installed from Safari: pick a question from an uploaded PDF and a type; the question is being read within
about 10 seconds and the lesson is playing within about 30; tap "I didn't understand" on any board and the tutor's
streamed answer circles and underlines the right things on the board as the words arrive; write on the board with the
Pencil and ask "check my work"; ask for a detour or a quiz and get one whose numbers were computed by code; close the
app and resume later. All tests pass, and each milestone was shown to the user.
