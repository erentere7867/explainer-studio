# Explainer Studio — the 100x upgrade plan

Owner: the lead agent. Sub-agents implement workstreams in their own git worktrees; the lead reviews, measures and
merges into `upgrade/main`. This file is the memory of the effort: findings, decisions, contracts, status.

## 0. Ground rules (every agent)

- **Money.** DeepSeek and OpenCode have no balance. Gemini is paid and the balance is small.
  - **The model does not change.** Production is DeepSeek V4.1 Flash (`deepseek:deepseek-flash`) for every stage: super
    cheap and good. Every change is designed for it (OpenAI-compatible API, automatic prefix caching, `#none` =
    thinking off, `#low/#high` = effort). Do not add or switch models.
  - Develop and test with `replay:<dir>` / `agent:<dir>` providers (recorded answers, free; the existing
    `out/**/ai/*.txt` and `engine/ai/fixtures` are real DeepSeek/Hydrogen answers to build replays from) and
    `APP_TTS_MODEL=fake` (silent narration, real timing, free).
  - Real paid calls (`gemini:gemini-4-hydrogen`, the only API with balance) only for a final measurement, **at most
    $0.30 per agent**, always with `APP_TTS_MODEL=fake`. Write every paid run's cost into your final report.
- **The running app** on port 8788 (`node --env-file=.env app/server.mjs`, pid in `ss -ltnp`) is the owner's. Never stop
  it, never write to `/home/ubuntu/explainer-studio/app-data`. Run your own server on your port with
  `APP_DATA=<a temp dir>`.
- **Worktrees.** Each workstream has its own worktree and branch (`/home/ubuntu/es-wt/<ws>`, branch `upgrade/<ws>`),
  with `node_modules`, `.venv` and `cache` symlinked to the main checkout and a copy of `.env`. Commit on your branch
  (small, meaningful commits, the repo's message style: a short headline that says why). Do not merge, rebase or push.
- **Quality bar.** Match the code style already here (plain ES modules, dense but readable, comments that say why,
  no frameworks). `npm test` must pass; add tests next to the existing ones (`engine/plan/selftest.mjs`,
  `engine/ai/selftest.mjs`, `app/selftest.mjs`) for everything you add. No dead code, no TODO stubs.
- **The moat stays.** Never show an unverified number; the solver's program and the number tracing stay the
  authority. Speed and cost may not be bought with wrong answers.

## 1. Findings (measured 3 Dec 2026)

Pipeline today: upload → `extract` (1 call) → [question board (1 call, text uploads only)] ‖ `solve` (1–5 calls, high
effort, run_python tool) → planner streams JSON Lines (1 call, 7–14k-token system prompt) → per-board check →
board repairs (each resends the whole planner prompt and everything written so far) → TTS per board → MMS alignment →
lesson-wide check → board pictures (Playwright) → done. The server spawns `node engine/cli.mjs live` per lesson and
scrapes its log lines with regexes for progress.

| Measurement (source) | Value |
|---|---|
| Hydrogen quick lesson, image upload (`app-data/jobs/376d4f8e9009`) | solve 20 s ($0.042), first lesson board written 26 s, **first board playable 57.5 s**, done 111 s; model $0.094 + TTS $0.024 |
| same: board repair for one wrong cue phrase | 9.9k input tokens, $0.018 (19% of the lesson) to fix `"at": "sodium chloride"` |
| DeepSeek explain, new question (`out/job-b1f67dd1ee6d-q04-explain`) | solve **74.5 s** (8.8k out, 7.2k thinking); planner first text after **50.9 s** of thinking; 4 repairs ≈ 100 s |
| DeepSeek evals, solve cached (`out/evals/*/report.json`) | teach `#low`: first board **84.7 s**, 16k thinking, $0.014; teach `#none`: first board 6.7 s but **3/6 accepted**, 3.7 repairs; quick `#none`: first board 2.6 s, 5/6 accepted |
| Planner system prompt | quick 25.7k chars (~7k tok), explain 34k (~9.5k), teach 49k (~13.6k); the example lesson is pretty-printed JSON |
| Lessons that played and were then marked failed | quick q04: "the Quick solve style needs a spot board" after every board had played |
| `runPython` | synchronous `execFileSync` (docker ≈0.5 s, +0.8 s with sympy): blocks the event loop; the quiz route runs it **inside the web server** |
| Tutor turn | Hydrogen#low ≈ $0.006–0.010, first text 2.3–4.8 s; DeepSeek ≈ $0.0002–0.0006, first text 0.7–1 s |
| Lesson "took" (app) | 115 s, 118 s, 194 s, 248 s, 468 s |

Where the time and money go, in order: (1) solving at high effort before anything but the question board can start,
(2) planner thinking before its first board, (3) repairs that resend 10–14k tokens and take 5–30 s each, (4) a
question board that needs a model call (and waits for the solver on image uploads), (5) whole-board TTS before the
first second of audio (out of scope now: narration becomes self-hosted).

Prices (per 1M tokens): DeepSeek V4.1 Flash $0.15 in / $0.60 out / $0.003 cached (×2 at peak hours) — the
production model; Gemini 4 Hydrogen (test runs only) $1.50 / $7.50 / $0.075 cached per the Gemini pricing page
(`prices.mjs` and its selftest say $0.15: to correct).

## 2. Targets

| Metric | Today | Target |
|---|---|---|
| Model $ per lesson (DeepSeek) | quick ≈ $0.008, explain ≈ $0.03, teach ≈ $0.03 | ≥ 3× lower |
| Model $ per lesson (Hydrogen) | quick $0.094 | ≥ 2× lower |
| First audio after "Explain" (any upload) | 20–60 s (image), 5–17 s (text) | ≤ TTS time of one board (no model call) |
| First lesson board after the question board | 26 s (Hydrogen), 75–160 s (DeepSeek) | ≤ 25 s DeepSeek, ≤ 12 s Hydrogen: covered by the question board's own narration, so no stall |
| Repair calls per lesson | 0.7–3.7 | ≤ 0.3, each ≤ 3k input tokens |
| Lessons failed after they played | happens | never: the harness completes the lesson |
| Event-loop blocking in the server | Python, sync fs on hot paths | none on request paths |

## 3. The design (decisions)

1. **Instant question board, no model.** The reader (`extract`) also returns, per question, the question as it is
   read aloud and its quantities. The harness compiles the question board from those deterministically
   (`engine/ai/question-board.mjs`): title, the question as a text block with each quantity a coloured, highlighted
   phrase, the options block, narration = the read-aloud text, highlight cues at each quantity. It is published the
   moment the lesson starts, for photos and PDFs too. The model call for it (`writeQuestionBoard`) remains only as a
   fallback for questions read before this change.
2. **Solve fast, stay right: agreement instead of brute effort.** Two independent low-effort solves run in parallel
   (each with run_python). If their verified answers agree (same option; or values within 0.5% for open questions),
   the solution is accepted: two independent derivations agreeing is stronger evidence than one long one. If they
   disagree, or a program fails, a high-effort solve (or `SOLVER_FALLBACK`) decides. With an answer key: one low solve,
   escalate on disagreement with the key. The twin problem is solved only when the lesson has a "your turn" board.
3. **Write without thinking, from an outline.** The planner gets a harness-built outline (board roles, step titles
   from the solver's steps, the colour key, the derived names it may use) and writes with thinking off for every type.
   Structure is enforced by the harness, not by the model's reasoning: a missing required board (answer, spot, recap)
   is written by one small targeted call, never a failed lesson.
4. **Fix deterministically first, repair compactly second.** Every harmless error class gets a harness fix applied
   before the board check (cue phrases matched loosely, answer cue inserted on the answer board, a number written
   with more digits than its fact snapped to the fact, cues at unknown ids dropped with a warning, formulas in
   narration given a spoken form from a dictionary). What still fails goes to a compact repair: a small fixed system
   prompt (board format, markup, number rule), the one board, its errors, the fact table and the colour key — not the
   whole conversation.
5. **Lean, cache-friendly prompts.** Fixed text first (cached by DeepSeek and Gemini's implicit cache), variable text
   last; the example lesson minified; no rule said twice. Measured in tokens before and after.
6. **Effort where it pays.** Same model everywhere (DeepSeek V4.1 Flash); each stage's thinking effort is tuned by
   measurement: reading and question boards need no thinking; the tutor thinks only for "check my work".
7. **Structured events, not log scraping.** The engine emits typed events (`engine/events.mjs`); the server keeps
   lesson state from them and pushes them to the page over Server-Sent Events. Python runs asynchronously everywhere.
8. **A learner model that makes the AI personal.** Every lesson is tagged with 2–5 concepts; signals (lessons
   finished, "I didn't understand", tutor questions, quiz answers with diagnosed mistakes, check-my-work marks) update
   a per-student mastery estimate. Lessons and the tutor get a ≤120-token student profile (skip what is known, slow
   down on weak spots); a daily review of due concepts uses verified quiz questions with mistake diagnosis.
9. **Shared work across students.** Solutions and lessons are reused by a fuzzy question fingerprint (same numbers,
   same options, near-identical words), not only by exact text: popular exam questions are solved once.

## 4. Contracts between workstreams

- **Reader output** (`extractQuestions`, stored in `jobs/<id>/questions.json`), per question, in addition to
  `id, text, options, key`:
  - `spoken`: the question (not the options) as a voice reads it: plain words, units in words, formulas as names
    ("2.16 grams of a mixture of oxalic acid and sodium chloride..."), digits kept exactly as in the text;
  - `quantities`: `[{ "text": "<exact substring of text>", "spoken": "<exact substring of spoken>", "means": "<2–6 words>",
    "kind": "given" | "unknown" }]`, givens in reading order, at most one unknown;
  - `topic` (short) and `concepts` (2–5 canonical lower-case concept names, e.g. "limiting reagent").
  Older questions without these fields must keep working (fallback: today's model-written question board).
- **Python**: `runPythonAsync(code, opts)` in `engine/ai/python.mjs` (already in the base) returns a Promise of
  `{ ok, stdout, error }` with the same sandbox modes, limits and messages; every caller moves to it. `runPython` (sync)
  stays until every caller has moved. (Pre-existing: `EXPLAINER_PYTHON_SANDBOX=1` fails because the `.venv` python is
  inside the checkout, which bubblewrap deliberately does not mount; docker is the production mode.)
- **Events** (`engine/events.mjs`, already in the base): `emit(type, data)` writes one line
  `@@event {"type", ...data, "t": <ms since the engine started>}` to stdout; `parseEvent(line)` reads one back. Types:
  - `stage` `{ stage, label }`: `stage` is one of `reading` | `solving` | `writing` | `recording` | `checking`; `label`
    is what the student sees ("Solving it with code", "Writing the lesson", ...);
  - `board` `{ k, role, title, dur, published, total }`: board k (0-based) is built; `published` = boards playable in
    order; `total` = boards expected, or null while unknown;
  - `solved` `{ option, value, unit, agreement }`: `agreement` is `agree` | `key` | `escalated` | `single` | `cached`;
  - `cost` `{ stage, model, input, cached, output, thinking, usd, ms }`: one per model call (and `stage: "tts"`);
  - `done` `{ boards, seconds, usd }` and `failed` `{ error, published }`.
  The server's lesson progress comes only from these (the engine's log lines stay for people).
- **Learner profile**: `plannerPrompt(q, solved, facts, verified, style, options)` and the tutor accept
  `options.learner` / a `learner` string (≤120 tokens) and add it as a `STUDENT` section at the end of the user prompt
  (never in the system prompt: the cache prefix stays shared).
- **Lesson header** gets `"concepts": [...]` (copied from the question's concepts when present, else written by the
  planner in the header line).

## 5. Workstreams

### Wave 1 (parallel)

**WS1 · writer** — `engine/ai/live.mjs`, planner/board/repair parts of `engine/ai/prompts.mjs`, `normalize`/`autofix`/
plan loop of `engine/ai/pipeline.mjs`, `engine/plan/validate.mjs`, `engine/plan/numbers.mjs`, `engine/ai/examples/`,
new `engine/ai/question-board.mjs`, `engine/ai/change.mjs` (its repairs).
Design points 1 (harness side), 3, 4, 5; emit the events of section 4 from `live.mjs`.

**WS2 · solver & reader** — solver part of `engine/ai/pipeline.mjs` (move it to `engine/ai/solve.mjs`), solver part of
`engine/ai/prompts.mjs`, `engine/ai/python.mjs`, `engine/ai/extract.mjs`, `engine/ai/prices.mjs`, `engine/ai/provider.mjs`.
Design points 1 (reader side), 2, 6 (effort per stage; Hydrogen cached price $0.075 and its selftest), 9.

**WS3 · platform** — `app/server.mjs`, `app/ledger.mjs`, new `engine/events.mjs`, `engine/cli.mjs` (event plumbing),
`app/public/js/store.js`, the live feed in `engine/runtime.js` and `app/public/js/lesson.js`.
Design point 7: events instead of log regexes, SSE for library and live lessons, async Python in the quiz route,
no sync work on request paths, prefetch (start solving a question when the student opens it).

**WS4 · learning** — new `app/learner.mjs`, `engine/ai/tutor.mjs`, `engine/ai/quiz.mjs`, new review route module
`app/routes/learning.mjs` (hooked into `server.mjs` with one line), `app/public/js/quiz.js`, a review entry on the home
screen (`app/public/js/home.js`).
Design point 8: concepts, signals, mastery, profile text, daily review, mistake diagnosis in quizzes (distractor
programs), tutor effort routing.

### Wave 2 (after merging wave 1)

- **WS5 · accounts & plans**: users, sessions and per-user data in SQLite; plans with monthly allowances; usage shown
  to the student; the single-password mode kept as the owner account.
- **WS6 · UI/UX** (impeccable skill): library, lesson, tutor, review and onboarding polished to a professional finish.
- **WS7 · end-to-end measurement**: the targets table re-measured on the eval set; README and docs updated.

## 6. Status log

- 3 Dec: findings and plan written; branch `upgrade/main` holds the previous session's UI work as its first commit
  (backup patch of that work: /tmp/es-wip-ui-backup.patch). Base contracts added: engine/events.mjs, runPythonAsync.
- 3 Dec: wave 1 launched. Worktrees /home/ubuntu/es-wt/{ws1-writer,ws2-solver,ws3-platform,ws4-learning}, branches
  upgrade/<ws>; agent ids: WS1 e23b03f9, WS2 054c98c5, WS3 ca6870a8, WS4 06839c09. Each writes
  docs/upgrade/reports/<ws>.md on its branch. Merge order planned: WS2 → WS1 → WS3 → WS4 (solver interface first,
  then the writer that consumes it, then the server, then the learning hooks), npm test after each.
- Owner directive: the model stays DeepSeek V4.1 Flash on every stage; no Gemma or other models, not even for tests.
- 3 Dec: **WS2 merged** into upgrade/main (abc551a). Verified: npm test green; code reviewed (solve.mjs: agreement,
  escalation, key path, twin on demand, fingerprint index; extract.mjs reader fields with code validation). Paid spend
  $0.426 (over cap: one escalated q08 on Hydrogen high thought 18k tokens = $0.30). Follow-ups for integration:
  (a) live.mjs must pass `style, options` to `generate({ solveOnly })` or every live lesson solves a twin;
  (b) solve.mjs already emits `solved` + per-call `cost` events: WS1 must not duplicate them;
  (c) server READ_LLM default `#low` overrides READ_EFFORT (drop the suffix); README solver-effort text outdated;
  (d) consider a per-question escalation token budget; (e) low-effort DeepSeek agreement rate unmeasured (no balance).
