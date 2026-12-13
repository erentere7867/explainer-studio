# Explainer Studio — the 100× overhaul

Started 2026-12-10. This file is the single source of truth for the overhaul: what was found, what the product
should become, the plan, and a running log. Anyone (human or agent) picking this up should read it top to bottom.

---

## TL;DR

- **The gap was never features — it was speed, waste and polish.** Measured on this VPS, a topic lesson spent ~24 s in
  serial model calls before its first board existed, and in one lesson ~54 % of all output tokens were repairs,
  rewrites and a full regeneration caused by one malformed line.
- **Rebuilt:** topic lessons are designed and written in one streamed call; the stream reader can no longer lose
  boards; cut answers are continued exactly; broken parts are taken out of a board instead of dropping and rewriting
  it; typed problems skip two model hops (assistant + reader) and open their lesson directly; a free, verified
  answer card appears as soon as the code has the answer.
- **Measured result:** see §9 (benchmark, before → after, same cases, real model, fake narration).

## 0. Where things stand (update this first)

| Phase | What | Status |
|---|---|---|
| A | Inspection, measurements, this report | done |
| B | Benchmark harness (real model, fake narration) + baseline | done (§9) |
| C | Topic lessons in one streamed call (design + its program + boards) | done; the old chain deleted (§10) |
| C' | Question lessons: solve-then-write in one conversation | decided against: solving is hidden behind the question board (§12) |
| D | Board harness v2: stream reader, exact continuation, degrade instead of drop, figure salvage, drawing patch | done |
| E | Free practice from every lesson's own code | decided against: the quiz path already serves verified practice at $0 after its first round (§12) |
| F | Plumbing: typed problems skip the reader, direct lessons, Python pre-warm, one streaming transport, versioned files, topic sharing | done (warm engine processes: not needed, §2.5) |
| G | UI/UX: answer card, direct lesson open, tutor declutter, goal card, "next topic", iPad polish pass | done (§13) |
| H | Proofreading pass (topics; questions with unverified numbers) | done (§11, §12) |

Safety net: the working tree as found (58 uncommitted files from an earlier session) is preserved at
`refs/snapshots/pre-overhaul-2026-12-10` (`git stash show -p refs/snapshots/pre-overhaul-2026-12-10` to inspect).

Paid model budget: the DeepSeek account had **$3.50** at the start. Every paid run is logged in §7.

---

## 1. What the app is today (one paragraph)

A STEM study platform: a student uploads a question (photo/PDF/text) or names a topic; the engine reads it, solves
it with sandboxed Python, and streams a narrated "board lesson" (JSON boards → HTML/SVG/KaTeX, narration with
word-level timing) board by board. Around it: a board-aware tutor (marks the board, checks handwritten work), a study
assistant agent with 15 tools, courses/exams, persistent student memory, spaced-repetition review, Mistake Radar,
verified practice quizzes with $0 parameterised variants, cheat sheets. Node.js server + plain-ES-module client,
SQLite (WAL), DeepSeek V4.1 Flash for every model stage, Kokoro (CPU) narration on this VPS for testing.

The feature set is already broad. **The gap is not features — it is speed, reliability, cost and polish.**

---

## 2. Findings (with evidence)

Evidence sources: the two real lessons made on this VPS (`out/job-057903854628-t01-topic`,
`out/job-2a3ffe9f3bc1-t01-topic`), their `ai/live-summary.json` and raw prompts/answers, code reading of every AI
module, timing probes on this machine, the provider's live `/models` and pricing table.

### 2.1 The critical path is a serial chain of model calls

**Topic lesson (measured, run A "dot and cross product"):**
design → review → solve example → verify example → escalate (high effort, 2 calls) → write lesson.
`designed` at **24.6 s**, first lesson board written at **26.5 s**, lesson written at 47.5 s — *before* any
narration. Run B: design → review → **redesign** → solve → verify: designed at **21.6 s**.

**Question lesson (code reading):** extract (stream) → [home box: agent call first] → solve (low thinking; MC may
stop at one call, **open questions always take two sequential solves**, disagreements escalate) → writer stream.
The writer cannot start until solving is completely finished. The deterministic question board hides some of this
for uploads, but every second of solving is a second the student may wait after the question board.

### 2.2 Half of the output tokens are waste

Output tokens are ~80 % of the bill (output $0.60/M vs fresh input $0.15/M and cached input $0.003/M).
Run A spent 16,439 output tokens (+1,839 thinking, $0.0122):

| Call | Output tokens | Why it happened |
|---|---:|---|
| planner #1 | 3,026 | the lesson |
| **planner #2** | **3,291** | the stream parser flagged a "cut"; the recovery asked the model for "the rest" but it **re-wrote the whole lesson** and the harness threw most of it away |
| **5 board repairs** | **3,804** | boards the validator refused (mostly drawings) |
| **3 board writes** | **1,831** | replacements for 3 dropped boards |
| design + review | 1,685 | topic design |
| 4 solver calls | 2,802 | solve, verify, escalate ×2 |

≈ **54 % of the output (8.9k tokens) bought nothing a robust first pass would not have produced.** Run B wasted 27 %
(a second design + review).

### 2.3 Boards are dropped instead of degraded — and the drop is expensive and visible

Run A: the *picture* board (the lesson's one reusable drawing) failed validation three times (a `figure` wrapper
holding `point`/`segment`/`component`/`text` items, "too much in one column", cues to ids that do not exist). Each
failure = drop + rewrite + repair. It was finally written **out of order** (board index 9 placed in slot 2) at 48 s.
The accepted picture still lost its force vector (only an angle arc and the motion arrow render — see
`check/s1.jpg`), and the worked example draws "B (out of page)" as an upward arrow (`check/s5.jpg`).
Policy today: deterministic fixes → 1 LLM repair → **drop the whole board** → LLM rewrite if the role is required.
A board missing one bad block is far better than a missing board plus 2–3 extra calls.

### 2.4 Latency is not even measured correctly

`fetchWithRetry` returns `ms` when the **response headers** arrive. DeepSeek's non-streaming endpoint sends headers
immediately and keeps the body open while generating, so every non-streamed call in the summaries shows ~300 ms
(design, review, solver, repairs). The stage timings that drove past decisions are blind to the slowest calls.

### 2.5 Per-lesson process cost

Every lesson spawns `node engine/cli.mjs live …`: cold module graph, cold HTTPS/TLS to the provider, and a cold Python
sandbox. Measured here: **630 ms** for the first sandboxed Python run in a fresh process vs **12 ms** warm.

### 2.6 The home "Ask" box puts an extra model call (and a retype) in front of every lesson

Home → `/api/agent` → the agent decides to call `explain_question(question=<the whole problem re-typed>)` → the job
then runs extraction (another model pass that re-types it again as JSON) → solve → write. The agent's retype costs
output tokens, adds a round trip and risks transcription errors in numbers. When the agent fails (as in the dev
instance) the student's first action ends in "The assistant could not answer just now."

### 2.7 Pricing facts that the architecture ignores

- DeepSeek V4.1 Flash: input $0.15/M, **cache hit $0.003/M (50× cheaper)**, output $0.60/M, **2× at peak**
  (weekdays 01–04 and 06–10 UTC). Background work (solving ahead up to 15 questions per upload, review questions
  written ahead, quiz banks) runs at peak price whenever it happens to be triggered.
- Default effort on the API is **high** thinking: any call that forgets to pass an effort pays for thinking.
- Prefix (chat-prefix) completion works on `/beta` (verified 2026-12-10): a cut stream can be **continued exactly**.

### 2.8 Smaller things found on the way

- `writer.cut` recovery restarts from scratch (see 2.2) — fixable with prefix completion.
- Topic designs carry a long JSON design (~1.3k tokens) that the writer then re-expresses; the design and the lesson
  could be one artefact.
- `solveLock` polls the filesystem every 250 ms; shared-solution index writes take a lock file per write.
- The lesson writer's hand-written incremental JSON scanner (`lessonStream.pushDelta`) is 100+ lines of state
  machine; one desync triggered the full regeneration in run A.
- Narration on this VPS: Kokoro on CPU runs at ~1× real time (298 s of audio took 281 s) — out of scope now (the
  owner is moving narration to a self-hosted GPU worker), but the pipeline must keep narration off the critical path
  of *writing*.

### 2.9 What is already good (keep it)

- Verified numbers end-to-end (sandboxed Python, number tracing in boards, `<calc>` in the tutor) — the moat.
- The deterministic question board (zero model calls) that plays while the rest is made.
- Prompt-cache-aware prompts (shared system prefixes, fixed tool order), a cost ledger per call.
- Parameterised question-bank templates that serve fresh, verified practice at $0.
- Thorough self-tests (94 engine + 31 app, all green at the start).

---

## 3. What a perfect AI learning app is (the product we are building)

**North star:** *the study partner that is instant, never wrong about a number, and knows exactly what you should do
next.* A student should feel three things within the first minute: "it understood my question", "it's fast", "it's
right".

**The core loop:** Snap → Understand → Practise → Master → Exam-ready.

1. **Snap / ask anything** — the question appears on the board in ~2 s; a **verified answer card** (answer + the key
   steps, computed by code) in ~5 s; the narrated lesson streams with no gaps.
2. **Understand** — short, visual, narrated board lessons; a tutor beside the board that points, draws and checks
   handwritten work; "slower" / "another way" on demand.
3. **Practise** — every lesson immediately unlocks **unlimited verified practice** on the same method (fresh numbers,
   named mistakes: "that's what you get if you used sin instead of cos").
4. **Master** — spaced review of concepts, a Mistake Radar that tracks the slips that keep coming back.
5. **Exam-ready** — per-course readiness, a countdown plan, timed mock exams.

**Why a student subscribes and stays:** speed (no waiting), trust (verified), personal (it remembers and adapts),
a daily reason to come back (today's plan, due reviews, streak), and measurable progress towards a dated exam.

**Measurable targets for this overhaul** (excluding narration time, which is the GPU worker's job):

| Metric | Today (measured) | Target |
|---|---|---|
| Topic lesson: first lesson board written | 23.6–26.5 s | **≤ 6 s** |
| Question lesson: first board after the question board | solve time + ~2 s | **≤ 6 s** |
| Output tokens per lesson (same lesson length) | 7.0k–16.4k | **≥ 2× fewer** |
| Model cost per lesson | $0.005–$0.012 | **≥ 2–3× cheaper** |
| Repair/rewrite calls per lesson | 0–8 | **~0** |
| Boards dropped | 0–3 | **0** |
| Practice after a lesson | extra model call | **free, instant** |

---

## 4. The rebuilt AI architecture

### 4.1 One author call per lesson ("solve and write in one pass")

One streamed DeepSeek call writes JSON Lines:

1. **solve line** — `{"solve":{asked, big_idea, trap, steps[], python, params?, text_tpl?}}` for questions; for
   topics a compact **plan line** (goal, knows, key sentence, the example and its Python, mistake, try).
2. **header line** — topic, key sentence, colours, concepts, answer text.
3. **boards**, one per line. Every computed number is written as `{{name}}` / `{{name:sf}}` bound to the Python's
   facts — the engine fills the values in, so numbers are verified *by construction*.

The engine runs the Python (12 ms warm) the moment the solve line closes, so facts exist before the first board
arrives. The writer never waits for a separate solve call and the model never re-reads its own analysis.

### 4.2 Verification in parallel, answer gated

For questions, an **independent verifier** (Python-only, low effort, ~300 tokens) starts at t = 0 in parallel. The
question board plays while both run. Boards after the question board are built immediately but **published only once
the verifier agrees** (normally long before the question board finishes). A disagreement escalates to a high-effort
solve; if the author was wrong, its later boards are rewritten from the corrected solve (rare path).

### 4.3 Harness: degrade, don't drop; continue, don't regenerate

- Deterministic fixes first (existing `fix.mjs`).
- Remaining structural errors → **remove the offending block/cue** and re-validate; keep the board if it still has
  narration and something on it. Drop only an empty board.
- A stream cut by the token cap or a parser desync → **prefix completion** from the exact last good line.
- A repair call only for a board that is genuinely unusable, and then as a small patch.

### 4.4 Free practice from every lesson

The author's Python is written over a parameter dict `P` with ranges (`params`) and a question template
(`text_tpl`). That *is* a question-bank template: practice variants cost $0 and are verified by the same code.

### 4.5 Plumbing

- **Warm engine processes**: keep one pre-started engine process ready (modules loaded, Python pool warm, TLS open);
  each lesson still gets its own process (isolation), but no cold start.
- **Ask routing**: obvious problems go straight to a lesson; obvious "teach me X" goes straight to a topic lesson;
  the agent handles the rest and never re-types a problem (it passes the message by reference).
- **Peak-aware background work**: solving ahead / writing ahead shrinks during DeepSeek peak hours.
- **Honest timings**: full-body latency, TTFT, per-stage timeline in every summary; a benchmark command.

---

## 5. UI/UX direction (after the backend)

- Home becomes **Today**: continue where you left off, due reviews, nearest exam countdown, one primary action.
- The ask box answers instantly (direct routing), shows what it understood, never dead-ends.
- Lesson: answer card above/beside the board as soon as it is verified; an end screen with "Practise this" (free
  variants), "Explain slower", "Next topic"; the tutor panel shows one row of actions, not two duplicate sets.
- Polish: skeletons instead of blank boards, consistent motion, empty states that teach, iPad-first touch targets.

---

## 6. Plan and progress log

### Decision log
- **2026-12-10 — question lessons keep "solve, then write".** The instant question board (no model call) already
  plays while the solver works, so solving is mostly hidden; merging solve+write into one conversation would save
  little money (same tokens) and add risk. The big, measurable wastes were elsewhere (topic chain, repairs, rewrites,
  regenerations, the assistant/reader hops) and were fixed first. Revisit with benchmark data.
- **2026-12-10 — degrade before repair.** A remaining error is taken out of its board (block, cue, derived value,
  markup, overfull column, duplicate id) without a call; a repair call is spent only when that would lose a drawing or
  the verified answer. Boards are dropped only when nothing valid is left.
- **2026-12-10 — a broken record that ended at a bracket is repaired and kept** (jsonrepair), unless the model wrote
  the same board again on the next line; a record cut mid-string is never completed with invented text.

### Done
- `engine/ai/jsonl.mjs`: line-first JSON Lines reader. Replayed on run A's recorded stream: 9/9 boards, no "cut",
  so the 3,291-token full regeneration that run paid for cannot happen. Cut answers are continued with DeepSeek
  prefix completion from the last complete line (`provider.mjs` serves `prefix` on `/beta`).
- `fix.mjs`: `degradeBoard`/`degradeCost`, `salvageFigure` (sketch shapes typed as blocks gathered into a sketch,
  writing lifted out, `{"type":"component"}` aliases resolved), spoken fallback for leftover narration symbols.
- Topic author (`topic.mjs` `topicAuthorSystem`/`topicAuthorPrompt`/`readTopicHeader`, `live.mjs`): the header line
  carries title/goal/knows/plan/hook/example{question, python}/next; the example program runs when the header arrives;
  boards are prepared after the facts exist. Replaces up to 6 serial calls with 1.
- `extract.mjs` `readTypedQuestion`: one clearly-posed typed problem (with or without A–E options) starts its lesson
  without the reader call; ambiguous text still goes to the reader. `app/routes/agent.mjs` `directProblem`: the
  assistant starts such a problem's lesson directly (no model call, no re-typing). Verified in the dev instance.
- `provider.mjs`: calls are timed to the end of the body (was: response headers).
- `python.mjs` `warmPython()`: the sandbox container starts with the lesson, not on its first program (630 → 15 ms).
- Found: the client no longer calls `/api/jobs/:id/questions/:q/prefetch` (solving ahead is server-only dead code).
- **Verified answer card** (`app/public/js/answer.js`, tutor panel): appears as soon as the solver's code has the
  answer (the `solved` event now carries the analysis: asked, key idea, steps, trap). Folded until the student tries:
  a typed letter or number is checked against the computed value ($0, 1 % tolerance), then the answer, idea, steps
  and trap are shown. No extra model call.
- Home → typed problem → the lesson opens directly (`open` event from the assistant's direct path); tool errors on
  that path are rephrased for the student.
- Tutor panel: three actions in view (didn't understand / slower / quiz me) + "More" (new example, check my work,
  change this board) instead of six chips.
- Typed questions are narrated properly without the reader: "f(x) = x^3 sin(x)" was spoken "f of x x cubedsine of
  x" (a power rule swallowed the next space, "=" was dropped); now "f of x equals x cubed sine of x"; also
  "m/s^2" → "meters per second squared", "dy/dx" → "d y by d x", "-"/"+" between terms → minus/plus.
- The assistant's `explain_question` tool takes the problem by reference (`from_message`) instead of the model
  copying it into the tool call: fewer output tokens and no transcription slips in numbers.
- Open questions: the adaptive solver always needs a second independent solve for them; it now starts with the
  first instead of after it (same calls, about half the solve time). Multiple-choice keep "one solve, a second only
  when needed".
- First load: the server injects `modulepreload` hints for every app module, KaTeX and perfect-freehand into
  `index.html`, so the import waterfall (~4 sequential round trips, every visit, since modules are revalidated)
  becomes one parallel batch.
- Topic lessons get a "This lesson" card (goal and what comes next) in the tutor panel, fed by the author's
  `designed` event (and by `ai/design.json` for shared copies, §13).

### Phase checklists
- [x] B: `engine/ai/bench.mjs`; honest call timing; baseline and after-run on 2 MC + 1 open + 2 topic cases (§9).
- [x] C: topic author (design header + program + boards); benchmarked; the old chain deleted once the new one won.
- [~] C (questions): decided against (§12).
- [x] D: degrade-not-drop, exact continuation, drawing-only patch repairs, figure salvage.
- [~] E: decided against (§12).
- [x] F: ask routing (direct lessons, by-reference tool); Python pre-warm instead of warm processes; solving ahead
  removed instead of made peak-aware; one streaming transport; versioned static files; topic lessons shared.
- [x] G: answer card, direct lesson open, tutor declutter, goal card, end screen "next topic", polish pass (loading
  states, motion, empty states, iPad touch targets) (§13).
- [x] H: three looks (Studio, Board, Lab) chosen in Settings, Today built from the student's own data, Settings
  rebuilt (§14).

### Next (in order of value)
1. **Narration on GPU** (owner's track): with Kokoro on this VPS's CPU a board takes as long to narrate as to play;
   every other speed-up is invisible until narration is ~10× real time.
2. **Drawing faults from real use**: degraded blocks and cues now record why they were removed (§12); once real
   lessons accumulate, mine `live-summary.json` for the drawing errors that still cost a patch or a block.
3. **Topic paths**: "next topic" chains lessons one at a time (§13); a course-level path (the next three topics,
   with what each assumes) would let the end screen and the course page plan ahead.

---

## 7. Paid model spend log

| When (UTC) | What | Cost |
|---|---|---|
| 2026-12-10 09:00 | prefix-completion and tool-toggle probes | <$0.0002 |
| 2026-12-10 09:05 | reader fields for 3 benchmark questions | $0.001 |
| 2026-12-10 10:00 | benchmark: baseline (5 lessons) + after (5 lessons) | $0.027 |
| 2026-12-10 13:07 | chain-rule re-run after the cleanup | $0.002 |
| 2026-12-10 13:20 | proofreading on 2 real topic lessons + no-reasoning comparison | $0.007 |
| | **Session total** | **≈ $0.04** (balance $3.49 → about $3.46) |

---

## 8. Operations notes

- Production instance on this VPS: `node --env-file=.env app/server.mjs`, port 8788, data in `app-data/`.
- Dev instance for UI work: `.env.dev` (gitignored; isolated data dir in the session scratchpad, stub engine, port
  8890), launched via `.claude/launch.json` → `dev-stub`.
- Tests: `npm test` (all green at the start of the overhaul). Test app instances write their lessons under `out/`
  with their data dir's prefix; `clearOut()` in `app/selftest.mjs` removes them, so a run leaves `out/` as it was.
- The dev-stub can play a real lesson: `STUB_LESSON=<a finished lesson folder>` in `.env.dev` makes every stub
  lesson a copy of it (boards, audio, timings), so end screens, seeking and the tutor can be checked without a
  model call. Topic lessons in the stub also carry a design (goal, next topic) like the real author's.


---

## 9. Benchmark: before → after (2026-12-10 10:00 UTC, off-peak, same 5 cases, real DeepSeek, fake narration)

| case | 1st board s | calls | output+thinking tokens | cost $ |
|---|---|---|---|---|
| mc-he-emission (teach) | 14.5 → 16.4 | 2 → 3 | 4047 → 5602 | 0.0027 → 0.0037 |
| mc-mixing (explain) | 44.7 → 14.3 | 2 → 2 | 4875 → 4226 | 0.0027 → 0.0022 |
| open-incline (explain) | 13.7 → 11.1 | 3 → 3 | 3791 → 3298 | 0.0021 → 0.0019 |
| topic-specific-heat | **17.0 → 5.5** | **4 → 1** | 4840 → 2264 | **0.0037 → 0.0020** |
| topic-chain-rule | **36.3 → 8.0** | **7 → 1** | 7988 → 2219 | **0.0045 → 0.0014** |
| **total** | | **18 → 10** | **25541 → 17609** | **0.0157 → 0.0112** |

Topic lessons (new architecture): 3–4.5× faster to the first board, 2.2–3.6× fewer tokens, 1.9–3.2× cheaper; both
lessons were checked visually and teach coherently. Question lessons are solver-bound and within run-to-run noise
(single samples). Total paid spend this session ≈ $0.03; balance $3.49.

### Open items found in the benchmark lessons
- Content slips a program does not cover: the chain-rule build said "100π cm²/s" (should be 60π) and its "your turn"
  answer said "cosine" for e^{5t}. Fixed in part: the topic program must now compute the puzzle's resolution and
  boards write worked-out numbers as `{{fact}}` placeholders. Next: a cheap proofreading pass over not-yet-played boards.
- Two TeX placeholder patterns in `TOPIC_AUTHOR.board` (topic.mjs) do not match the JSON-escaped example (cosmetic).
- A non-streamed repair call took 35 s for 445 tokens (DeepSeek latency spike); consider streaming all calls.
- Not yet done: restart production (port 8788) on the new code — script ready in the session scratchpad
  (`restart-prod.sh`: graceful stop, same launch command); nothing committed.


---

## 10. Cleanup wave (after the benchmark)

Principle: one way to do each thing; no switches for paths the benchmark retired; no runtime patching of prompts or
programs; errors worded once for every reader.

- **One topic pipeline.** The old design → review → redesign → solve → write chain is deleted (`designTopic`, the
  designer and reviewer prompts, `topicPrompt`, the `APP_TOPIC_PIPELINE` switch). The topic style's guide in
  `prompts.mjs` now holds the design rules, and `examples/compact-topic.json` is the author's example itself (design
  header with its program, boards with `{{fact}}` placeholders), so `plannerSystem('topic')` is built like every other
  style. `topic.mjs`: 173 → 55 lines.
- **No monkeypatching.** The solver's `answer()` keeps a non-numeric result as text; `verifyAnswer` says what is wrong
  ("not a finite number (3*cos(3*t))"). Topic examples with symbolic results simply work; solvers get a clearer message.
- **Errors worded for every reader.** Tool errors read correctly to the model and the student alike ("New lessons are
  limited to 5 an hour. Try again a little later."); the regex that rephrased them is gone, and the assistant's direct
  path records the tool call it actually made.
- **One spoken-symbol table.** The narration fallback lives in `shared/speech.mjs` on the existing `SYMBOL_WORDS`
  (plus °, ∑, ∫); the duplicate tables in `fix.mjs` are gone.
- **Solving ahead deleted.** The client stopped calling it; with the instant question board it saved little and spent
  money on questions never opened (2x at peak). Removed: the job manager's prefetch path, its route, config, ledger
  cost, the CLI's TTS pre-warm, and the stub engine's solve branch and lock waiting.
- **One transport.** Every model call is streamed (`stream`); `complete` is a stream without a listener. Honest
  timings and time-to-first-token everywhere; the empty-JSON retry and Gemini block reasons live in the shared path.
- **The stream reader only reads.** Boards are prepared by the caller once their facts exist (no `defer` flag).
- Unused imports removed (`countdown`, `toast`, the CLI's narration imports).

Size against the original snapshot (production code, tests excluded): 28 files, +631 / −536, including the new
stream reader, answer card, benchmark and degrade logic. All suites green: plan 96, engine 97, app all.

Real re-run after the cleanup (chain rule, 13:07 UTC): first board 3.5 s, facts computed at 2.5 s, 1 call, 2,161
output tokens, $0.0019. The board wrote its worked-out value as `{{dy:3}}` (filled from the program) and the "your
turn" slip of the earlier run is gone. Still open: the program covered the worked example but not the hook's own
puzzle, and the hook story was muddled this time. Lesson quality varies run to run; the proofreading pass in "Next"
is the remedy. Session spend so far ≈ $0.035 (balance $3.49 at the last check).


---

## 11. Proofreading pass (topic lessons)

The benchmark lessons showed the writer still makes content slips its program does not cover ("100π" for 60π, a
wrong "your turn" answer). Built: `PROOF_SYSTEM` / `proofPrompt` / `boardTexts` (prompts.mjs), `replaceInBoard` and the
`proofread` step (live.mjs).

- One call once the lesson is written, with the computed facts and every board as compact text (~1.3K tokens in).
  It answers exact `find → replace` patches, usually none; nothing is regenerated.
- A proofread lesson publishes its first two boards (hook, picture: no worked-out numbers) at once and holds the rest
  until the check is done; boards already published are never patched. The hook and picture play for a minute or
  more, so the hold costs no waiting.
- A patch lands only if the board still passes the board check; a patched board is narrated again before it is
  published. `APP_PROOFREAD=off` disables it (see §12 for question lessons).
- Measured on real lessons (13:20 UTC): the specific-heat lesson had **4 real errors** (oil's heat capacity given as
  420 and "ten times faster", "21000 J" for 2100 J, "ten degrees versus one", "a fifth of a kilo" for 0.5 kg); the
  proofread found and fixed all four (2,389 thinking tokens, 10.5 s, $0.0018). The chain-rule lesson came back clean
  ($0.0010). First boards at 3.3–3.7 s; no playback stall.
- Effort: without thinking the same check costs $0.00036 and takes 1 s but finds only 2 of the 4 errors, so it runs
  with low effort. A topic lesson with its proofread still costs no more than the old chain and starts 5–10× sooner.
- The drawing-only repair ran on a real lesson: 51 output tokens, 0.7 s (a whole-board repair was ~450–900).
- Test: `live: a topic lesson is proofread before its later boards publish; a fix lands only if the board still checks
  out` (a patch on a held board lands and is re-narrated; one on a published board, one that matches nothing, and one
  the board check refuses do not).
- The live server (port 8788) was restarted on the new code at 13:10 UTC (graceful stop, same launch command).


---

## 12. The remaining findings, closed (2026-12-10, afternoon)

| Finding | Resolution |
|---|---|
| Calls that might default to DeepSeek's "high" reasoning | Audited every call site: all set their effort. Made it structural: a DeepSeek call naming no effort now runs without reasoning (`provider.mjs`); reasoning is opt-in. |
| Topic lessons never reused across students | Shared by `topicKey` (topic.mjs): the topic's own words (filler words and plurals folded), the level read from "what I know" (`knowsLevel`: from zero / basics / solid) and the depth, plus the student's level, pace and order already in the style key. The request now states the level, so lessons are designed for a level, not for one wording. A reworded request at the same level is served from the cache instantly (app test). |
| App files revalidated on every visit, stale for 5 min after a deploy | Content-versioned URLs: the page shell maps every module to `?v=<hash>` (import map + modulepreload) and versions the CSS; a matching version is cached for a year, anything else is revalidated. Hashes follow file changes, so development edits never stick. The defensive optional calls for mixed module versions were removed. |
| Question lessons not faster | Measured: no student-visible wait after the question board on all three benchmark questions (the solver's ~10 s runs while the question board is narrated); the one wait came from a slow whole-board repair that is now a 51-token drawing patch. Cutting the solver's reasoning would trade accuracy for nothing visible: no change. |
| Drawings the weakest part | In 8 real lessons today: one drawing needed a repair (51 tokens). Degraded blocks and cues now record the error that removed them, so remaining drawing faults can be mined from summaries. |
| Solver lock polls every 250 ms | Correct as is: it polls only while another process solves the same question (e.g. "quick" and "teach" of one question), saving that second solve; 250 ms against a ~10 s solve. No change. |
| Proofreading off for question lessons | Now on: a question lesson is proofread when a board shows a number the code did not compute; a fully verified lesson makes no call. Test covers both. |
| Practice from each lesson's own code | Decided against: the quiz path already writes verified templates on a student's first practice and serves every later round at $0. Building it into every lesson would add solver tokens to lessons never practised, and risk invalid variants, for a second path to the same result. |

---

## 13. Phase G: next topic and the polish pass (2026-12-10, evening)

| What | Change |
|---|---|
| End screen of a topic lesson | "Next: <topic>" (the author's `next`) starts that lesson in one tap with the same depth and course, carrying "Has just learned <topic>" into what the student knows. Uses the existing `startTopicLesson`; a lesson someone made at that level plays at once. Long names are cut by CSS, so the full name stays in the accessible name. |
| Shared topic lessons lost their goal and next topic | A cached copy now reads `ai/design.json`; one `designSummary()` (topic.mjs) shapes both the live `designed` event and the copy, so they cannot drift. App test asserts both. |
| Reloading a topic lesson showed the question answer card and question suggestions | The tutor panel decided "topic or question" when it was built, before the job list had arrived. It now takes the lesson on every redraw (`tutor.setLesson({ topic, solved, design })`), replacing the creation flag and two setters. |
| Touch targets (iPad mini portrait 744×1133, coarse pointer, every view, sheet, menu and the end screen measured) | Under 44 px on touch: the tutor composer's buttons and box (36), toast buttons (36), button chips (starter, field and quick-topic chips, 36). Fixed in the `pointer: coarse` block with `min-height`, so the rule holds whatever a chip's own height. Controls measured at 43 px were sheets and menus caught mid-"pop" (scale .98), not real. |
| End screen legibility | The board's text showed through the 88 % overlay and ran into the heading; the overlay now blurs what is behind it. |
| Continue-lesson card | A missing thumbnail showed the browser's broken-image icon; it is now dropped like every other lesson thumbnail. |
| Motion | Sixteen micro-interactions used ad hoc 180–260 ms durations; they share one `--med` token (220 ms) beside `--fast` and `--slow`. Reduced motion already collapses all of it. |
| Empty and loading states | Checked as a brand-new account (onboarding, home, courses, unfiled, practice, assistant, memory) and while a lesson is being written: each empty view says what will appear and offers the next action; a lesson plays while later boards are written. No change needed. |
| Test hygiene | The topic-sharing test left 2–3 lesson folders in `out/` per run (23 had piled up, plus old benchmark renders); test instances are now cleaned by their output prefix and the stale folders were removed. |
| Stub engine | Mirrors the real engine for topics (design file, `designed` event, the example's answer without an option), so the dev instance and the tests see what production sees. |

Tests: plan 96, engine 99, app all green; `out/` unchanged by a full run. No paid model calls in this phase.

## 14. Phase H: three looks, Today, and Settings (2026-12-10, night)

The owner picked three redesign directions on the design canvas and asked to keep all of them, selectable in
Settings, with Studio (the current look) as the default and lessons unchanged.

| What | Change |
|---|---|
| Looks | `data-look` on `<html>` (absent = Studio, else `board` or `lab`), saved per device like the theme and applied by the inline script in `index.html` before the first paint, so there is no flash. Each look is one token block in `app.css`: colours, plus new shape and type tokens (`--bw` border weight, `--pill` chip radius, `--display`/`--h-weight`/`--h-track` headings, `--label-*` small caps labels, `--k-*` step-kind colours). Components read the tokens; a short list of look rules adds what tokens cannot (Board's handwritten "why" line and date squares, Lab's mono figures and numbered panels). Board and Lab are dark only and win over the light/dark theme; the browser chrome colour follows. Board uses Inter, the lesson boards' own face, which only downloads when Board is on. |
| Lessons | The board itself (the rendered lesson) is the same in every look; only the page around it (controls, thumbnails, tutor) follows the look. |
| Today (home top) | `today.js`: a headline from the nearest exam and the shakiest idea, a "why this plan" line made only of facts the app has (mastery, due reviews, the course plan), up to three steps (course-plan steps due or missed, due reviews, the recommended move, a check on the shakiest idea) with minutes estimated from what each step is, an exam countdown with planned steps per day, the course's idea map, and the lesson to resume. A card with no data under it is left out; a brand-new account sees the composer and starters only. The composer survives redraws. Courses and Library stay below. |
| Settings | Rebuilt as rows (what a choice is, then its control) in sections: Style (three cards that draw each look in miniature; Brightness only for Studio), Narration, Lessons, Writing, Help. Phones get stacked rows. |
| Shared code | The plan-step launcher moved out of the course page into `launchPlanStep()` so Today and the course page open steps the same way. Hard-coded white text on accent colours (nav badge, cheat-sheet option) now uses tokens, which yellow and orange accents need. |
| Removed | The old home header, status pills and focus banner (27 CSS rules), the old switch and range-row styles. |

Checked in the dev instance with a seeded course (exam in 8 days, generated plan, 12 ideas in all four states, a
half-watched lesson): Today, Settings, lesson, course, practice and assistant pages in all three looks, desktop
1280×820 and phone 375×812, Studio in light too. No paid model calls.


## 15. Delivery performance (2026-12-12)

Smaller downloads and less CPU per request on the shared VPS. No build step added; no paid model calls.

| What | Before → after |
|---|---|
| Lesson page | `runtime.js` imported three.js at the top, so every lesson downloaded and parsed the full unminified build (1.3 MB, 207 KB brotli). It now loads only when a board has a 3D molecule, and from the minified build (692 KB, 139 KB brotli). Lessons built earlier name `three.module.js`; the server answers that URL with the minified file. |
| App shell | KaTeX came in as `katex.mjs` (606 KB unminified, the only ES build KaTeX ships) plus `mhchem.mjs`, both modulepreloaded on every visit. `index.html` now loads the minified classic builds (`katex.min.js` + `mhchem.min.js`, 309 KB) as deferred scripts, which run before any module, and `js/katex.js` hands their global to `dom.js` and `reply.js`. 132 KB → 70 KB over the wire, half the parse. |
| Compression | Static files were gzipped again on every request. `serveFile` now keeps each file's compressed bytes per version (path + size + mtime) in a 64 MB LRU: brotli for browsers that take it (all current ones), gzip otherwise. A miss is answered with a fast pass (brotli 5) and queued for brotli 11 in the background, one file at a time; the shell, vendor files and lesson runtime are compressed at startup. JSON and HTML responses use brotli 4 (gzip 4's cost, ~15% smaller). |
| Icons | PNG icons recompressed losslessly (pixel-identical): 205 KB → 66 KB. |

Measured on the dev instance: the whole first load of the app shell is ~87 KB compressed (920 KB decoded); a lesson page
without molecules is ~19 KB (HTML + runtime + styles). A lesson with a molecule still loads three.js and draws it
(headless check).
