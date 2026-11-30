# Handoff prompt: Explainer Studio

Paste everything below the line into a new Claude Code session with this repository attached.

---

You are taking over **Explainer Studio** (`erentere7867/explainer-studio`). Read `README.md` and
`.claude/skills/explain/SKILL.md` first: the skill is the teaching method and the engine guide, and it is the most
important file in the repository. `lessons/kim101e-midterm-2026/q01.mjs` is the reference lesson the user rated
"wow, that was great"; read it before writing or generating any lesson.

## What exists

A working engine that turns a question into a narrated, subtitled teaching video:

- Lessons are JavaScript files of scenes and beats (`engine/dsl.mjs`): text, KaTeX maths and `\ce{}` chemistry,
  self-drawing SVG, rotating 3D molecules (three.js), highlights, strike/pick of options, and "pause and try" holds.
- Narration: one Gemini TTS request per question (`engine/tts.mjs`, `gemini-3.8-flash-lite-tts`, voice and tone in
  `lessons/<lesson>/lesson.mjs`, tone passed as `speech_metadata.style` so it is not spoken), cached on disk.
- Whisper word timestamps (`engine/align.py`) make every block appear when its sentence is actually spoken.
- `engine/runtime.js` makes each page deterministic (`seek(t)`); `engine/render.mjs` captures only changing frames
  with headless Chromium and encodes with ffmpeg. `node engine/cli.mjs preview` already plays a lesson live in the
  browser with its audio.
- `check` screenshots every board into a contact sheet and reports anything off the board; this caught layout
  problems in nearly every hand-written lesson.

Requirements: `npm install`, ffmpeg, Playwright with Chromium, `pip install faster-whisper`, `GEMINI_API_KEY` in the
environment (never commit it).

## What the user learned about good lessons (keep these)

The user iterated from "6/10" to "wow" on question 1. What they rejected, in order:

1. Text written word by word: too slow, they could not read the question. Text now appears at once; only drawings
   animate.
2. A permanent side panel with the question and key ideas: "I have to look at several places". Boards are full
   screen; each step re-shows what it uses.
3. Starting too fast: the question must be shown and read first, then "what is it really asking", then the givens.
4. "Explained everything but I forgot things along the way; equations and terms weren't really explained." Fixed by
   the method now in the skill: puzzle first, concepts just in time, every symbol introduced as picture → words →
   symbol → unit → value, equations built from concrete numbers, one colour per quantity, a recurring picture,
   pause-and-try moments, an estimate and sense check, "spot it next time", a "your turn" twin problem, and a
   say-it-back recap.

They also want each finished piece sent as soon as it is ready, and a first sample reviewed before a batch.

## The product direction

The user wants an app where people upload their questions and a **low-cost model** (for example a DeepSeek flash
model) produces the lesson. The agreed view: quality comes mostly from the harness and the prompts, plus checks the
model cannot skip. Build these foundations, in this order, measuring as you go:

1. **Lesson plan as strict JSON, not code.** A schema for the lesson template in the skill (question, picture it,
   big idea, steps, formula derivation, answer and check, spot it, your turn, recap). The model fills it; the harness
   validates it and refuses invalid plans with a message that says what to fix.
2. **Component library.** Parameterised visuals so the model never writes SVG coordinates: containers and pistons,
   energy or quantity bars, orbital boxes, number lines, axes and function graphs, vectors and free-body diagrams,
   circuits, unit cubes, tables, option lists, molecules from a formula or SMILES (3D), periodic-table snippets.
   Each component has a small parameter schema, appears part by part on cue, and uses the colour key.
3. **Automatic layout.** The engine fits blocks to the board (shrink within limits, then split a board in two)
   instead of relying on the model to avoid overflow. Keep `check` as the safety net.
4. **Verification harness.** The model solves with a code tool (Python or SymPy). Every number on screen or in the
   narration must come from a recorded computation; the twin problem is solved independently; compare with an
   answer key when one is uploaded; solve twice and route disagreements to a stronger model. A wrong answer in a
   teaching video is the worst possible failure.
5. **Interactive web player instead of video.** Lessons are already deterministic web pages with audio. Make the
   player the product: "pause and try" becomes a real answer box that checks the student's input and reveals the
   step; chapters; speed control. MP4 export stays as an option (the current renderer).
6. **Teaching styles** the user can choose, each a prompt preset mapping to a variant of the template:
   - *Quick answer* (1–2 min): what is asked, the key idea, the steps, the answer, one takeaway. No pauses.
   - *Explain* (3–5 min): question, picture, big idea, steps, answer and sense check, short recap.
   - *Teach from zero* (6–10 min, the current default): the full template with fundamentals just in time, pauses,
     spot it next time, your turn, recap.
   - *Deep dive*: beyond the question: why the principle is true, a derivation, connections to other topics,
     misconceptions, limits of the model used.
   - *Exam cram*: recognition clues, the recipe, the traps in the options, and two or three rapid twin drills.
   - *Socratic*: asks before telling at every step, with more pauses and reveals.
   Keep one shared template and principles; styles change depth, length, which boards appear and how many pauses.
7. **Voice choice.** Let the user pick any prebuilt voice and a tone. The 30 prebuilt voices of Gemini TTS (name,
   character): Zephyr (bright), Puck (upbeat), Charon (informative, current default), Kore (firm), Fenrir
   (excitable), Leda (youthful), Orus (firm), Aoede (breezy), Callirrhoe (easy-going), Autonoe (bright), Enceladus
   (breathy), Iapetus (clear), Umbriel (easy-going), Algieba (smooth), Despina (smooth), Erinome (clear), Algenib
   (gravelly), Rasalgethi (informative), Laomedeia (upbeat), Achernar (soft), Alnilam (firm), Schedar (even),
   Gacrux (mature), Pulcherrima (forward), Achird (friendly), Zubenelgenubi (casual), Vindemiatrix (gentle),
   Sadachbia (lively), Sadaltager (knowledgeable), Sulafat (warm). Check the current list with
   `GET https://generativelanguage.googleapis.com/v1beta/voices` (an extended library with more voices and languages
   exists). Offer a short preview sample per voice, a tone (`speech_metadata.style`, for example "warm, patient
   teacher"), and pace. TTS supports about 100 languages; lessons in the student's language are a natural extension.
8. **Evaluation set.** 30–50 questions across chemistry, physics and maths with keys. For each pipeline or model
   change measure: correct answers, plans that pass validation, boards that pass `check` without fixes, and the
   user's rating of a sample. Use it to choose the cheap model and to decide which stages need a stronger one.

Keep the harness model-agnostic: a small provider layer so the planner, the solver/verifier and the builder can each
use a different model.

## Practical notes

- TTS: one request per question; edits to narration text regenerate that question's audio (cached by text). The
  free tier has a per-minute quota; `tts.mjs` waits and retries on 429. A 402 means the project is out of credit.
- Gemini 3.8 TTS reads the `text` field verbatim: never put "Say cheerfully:" in the text; use `speech_metadata`.
- Whisper "heard" below 0.9 is usually numbers ("28.72" vs "2872") or spellings ("litres"/"liters"); check for
  missing sentences before regenerating.
- Rendering is CPU bound (about half real time on 4 cores); the player avoids it entirely.
- Develop on a branch and open a pull request; never commit model keys, renders or caches (`.gitignore` covers
  `cache/`, `out/`, `*.mp4`, `*.wav`, `.env`).

## First steps

1. Run `node engine/cli.mjs check lessons/kim101e-midterm-2026 --only q01` and look at the sheet, then `preview`, to
   see what good looks like.
2. Propose the JSON schema and the first ten components, written against `q01.mjs` (convert q01 to the new format
   and show it renders the same).
3. Build the verification harness and the eval set before trying a cheap model, so every later change is measured.
4. Show the user one sample at each milestone and wait for feedback before scaling up.
