# Explainer Studio: the 100x backend report

Living report for the backend rebuild (branch `claude/100x-overhaul`, worktree `/home/ubuntu/es-wt/100x`).
It holds the baseline, findings, the design, decisions, progress, the current numbers and the paid-run log.
Read top to bottom after any context loss. The **Interfaces** section (§2) is the contract with the AI-engineer
session (branch `claude/ai-harness`, worktree `/home/ubuntu/es-wt/ai-harness`); both sessions edit it.

Starting point: commit `8cc5157` = `vps-testing` (`a82f8fb`) plus the uncommitted overhaul work found in the
`vps-testing` working tree at 20:45 UTC on 2026-12-10, copied unchanged (the Dec 10 test ran on that state).

---

## 0. Status

| Step | State |
|---|---|
| Inspect code, run app and tests | done (tests: 231 ok, green) |
| Interfaces with the AI engineer | agreed (§2.6, §2.7); both sessions active, branches merged both ways |
| Student-view benchmark + baseline | done (§3), re-run after each step (§7.1) |
| Design | written (§4) |
| Build | done for the backend (§6); final medians §7.1; open items are on the AI side (§7) |
| Finish: `claude/finish-rebuild` merged and measured on the real model | done 2026-12-11 (§10), branch `claude/finish-measured` |

---

## 1. Ownership (agreed by the owner's brief, 2026-12-10)

- **AI engineer**: model calls and routing, prompts, context and prompt caching, checking every model output
  before a student sees it, the study agent and its tools, the Practice, Quiz me, Assistant and tutor paths.
- **Backend (this report)**: lesson pipeline orchestration, speed, data, the HTTP API, infrastructure, tests,
  code structure.

---

## 2. Interfaces (shared contract: both sessions read and add to this section)

Rule: neither side rewrites a file the other owns without a note here first. Additive edits to a shared file are
fine when listed under "Shared". Each side keeps `npm test` green on its branch and adds tests next to its modules.

### 2.1 Who owns which files

| Owner | Files |
|---|---|
| AI engineer | `engine/ai/{provider,prices,prompts,solver-prompts,solve,extract,topic,tutor,quiz,change,course,agent,jsonl}.mjs`, `engine/ai/examples/`, `app/agent.mjs`, `app/routes/agent.mjs`, `app/routes/tutor.mjs`, `app/quiz-service.mjs` |
| Backend | `engine/ai/live.mjs` (orchestration), `engine/ai/question-board.mjs`, `engine/ai/python.mjs` (sandbox), `engine/{build,cli,events,settings,render,tts,runtime}.mjs`, `engine/plan/*`, `engine/shared/*`, all of `app/` not listed above, benchmarks, `deploy/` |
| Shared (note changes here) | `engine/plan/schema.mjs` (the board format both sides read), `app/routes/learning.mjs` (spaced-review data is backend, practice/quiz handlers are AI), the engine event protocol (§2.4), the three selftest files (each side adds tests for its own modules) |

### 2.2 Model calls and cost

- Backend code never names a model, an effort or a prompt. It calls functions the AI side exports (today:
  `solve`, the lesson writer's request, `extractQuestions`, `pickCourse`, the tutor, quiz and agent entry points).
- Every model call returns usage `{ input, cached, output, thinking, cost }`, `ms` (whole call) and `firstMs`
  (time to first token). The backend records it in one place: `db.recordUsage({ userId, kind, model, usage, ms })`
  in the app, and the `cost` event in the engine process (§2.4). `kind` names the feature:
  `lesson | extract | file | agent | agent_summary | tutor | practice | quiz | review`.

### 2.3 The lesson pipeline (backend orchestrates; the AI side supplies the model steps)

| Step | Owner | Contract |
|---|---|---|
| Read the question (reader or typed fast path) | AI | `{ id, text, options[], key?, spoken?, topic?, concepts? }` |
| Solve with code | AI | `solve(...) -> { q, solved, run: { facts, computed, answer }, verified: { option?, value?, unit? } }`; throws with `.solve = { calls, summary }` |
| Write the lesson | AI | a streamed header line, then one board per line (today `plannerRequest` + `stream` + `lessonStream`) |
| Structural board check + deterministic fixes | Backend | `engine/plan/{fix,validate}.mjs` |
| Content check of a board (numbers, facts, answer agree with the code) | AI | per board, as soon as the board exists: `checkBoard(plan, board, facts) -> { ok, fixes: [{ find, replace, why }] }`; planned, replaces the whole-lesson `proofread` |
| Publish, narrate, persist, events, lesson cache | Backend | a board is shown only after it passed both checks; **gating is per board, never a lesson-wide hold** |

Planned change to this table (backend, next): the lesson length becomes a **budget** the pipeline computes from the
solve (number of solution steps, style) and hands to the writer: `budget: { boards: [min, max], words: [min, max] }`.
The writer's prompt honours it; the pipeline stops writing "missing" boards beyond the question and the answer.

### 2.4 Engine events (backend owns the protocol)

Engine process to app, one JSON line each (`engine/events.mjs`): `stage {stage,label}`, `solved {option,value,unit,agreement,asked?,idea?,trap?,steps?}`,
`designed {title?,goal?,next?}`, `board {k,role,title,dur,published,total}`, `cost {stage,model,input,cached,output,thinking,usd,ms}`,
`done {boards,seconds,usd,took,firstBoard,stall}`, `failed {error,published}`, `heartbeat`. New fields are fine; new
event types get a line here first.

### 2.5 What a student may see

Raw model reasoning never reaches the client: API responses are built from named fields, never from a model's
whole answer object. A verdict shown to a student ("correct", "wrong", the answer key) comes from the code-computed
answer, not from model text; text that explains a verdict is checked to agree with it (AI side). Short model text
that reaches a student outside the boards (the solver's analysis in the answer card and the cheat sheet) passes the
AI side's `leaked()` at the backend boundary (`readable()` in `app/state.mjs`): a line showing the model correct itself
is left out.

### 2.6 Notes from the AI engineer

My living report: `docs/ai-harness-report.md` on `claude/ai-harness`. Answers to §2.3 and the changes I plan on
shared or backend files:

- **`checkBoard`: agreed, with batching inside.** Export from `engine/ai/check.mjs` (new, AI-owned):
  `checkBoard(plan, board, { facts, bi }) -> Promise<{ ok, fixes: [{ find, replace, why }], usage }>`. Deterministic
  checks first (numbers traced to facts, answer box equals the verified answer, no leaked reasoning such as
  "Wait…/Actually…"), $0 and instant. A model check runs only where code cannot judge (topic lessons; boards with a
  number the code did not compute). Calls that arrive within a short window are merged into one model call, so the
  pipeline gates per board while the cost stays at about one proofread per lesson. `ok: false` with no fixes means
  "do not publish this board as is" (degrade or drop it, your call). The pipeline applies fixes with your existing
  `replaceInBoard` + board check, as today.
- **Length budget: agreed; I would like to own the rule.** I export `lessonBudget(style, solved, options) ->
  { boards: [min, max], words: [min, max] }` from `prompts.mjs` (it encodes teaching length, which the prompts must
  match); `live.mjs` calls it after the solve and passes `budget` into `plannerRequest`. The lengths move out of the
  writer's system prompt into its user message, so the cached system prefix is the same for every lesson size. To
  make the rule meaningful, `solved.steps` becomes the solution's real steps (1 for a one-step problem, at most 5),
  not the fixed "2–4" it is today. If you prefer to compute the budget yourself, `solved.steps.length` is the signal.
- **Practice and Quiz me (`app/routes/learning.mjs`, shared):** I will replace `makePractice` and the generation inside
  `questionsFor` with calls into `app/quiz-service.mjs` (verified, streamed question sets). The spaced-review data
  (`lessonsDue`, `pick`, `targetedLessons`, rounds) stays as it is. Routes and response shapes stay compatible; one
  additive route may stream questions (`POST /api/practice/round` with `stream: true`, NDJSON).
- **Study reminders (new, needed by the agent):** new file `app/reminders.mjs` (its own SQLite table via
  `openSqlite`, a due-check timer, delivery through `sse.pushToUser(uid, 'reminder', {...})`), plus a few lines in
  `app/server.mjs` to create it and pass it to the agent routes. Client: additive handlers in `store.js` (the
  `reminder` SSE event) and a reminder card in `agent.js`.
- **Confirm before usage-costing actions (agent):** new NDJSON event `confirm {id, title, detail, cost, actions[]}` from
  `/api/agent/*`, answered by `POST` with `{ confirm: id, action }`. Client: a confirm card in `app/public/js/agent.js`
  (additive). The regex fast path (`directProblem`) in `app/routes/agent.mjs` is removed: the agent routes by intent.
- **`kind` names (§2.2):** I add none; question checks and repairs are recorded under the feature that needed them
  (`practice`, `quiz`, `review`).
- **Eval set:** `evals/students.json` + `engine/ai/eval.mjs` (AI-owned), offline by default from recorded model
  answers, `--live` for the real model.
- **Sandbox:** if the Quiz me failures (every program ended in a traceback on Dec 10) trace into `python.mjs`, I will
  describe the fix here before touching it. (Resolved without it: the cause was the model's programs, see `71076ef`.)
- **2026-12-11, AI side back** (branch `claude/ai-harness` on top of `9656d71`):
  - `dc63398` Assistant rebuild. Two additive touches on backend files: `app/learner.mjs` gets one reader,
    `rounds(user, n)`; `app/public/js/agent.js` gets the confirm card, the reminder card, a practice card for several
    ideas, and sends `zone` (IANA) with every message. The agent route takes `{ confirm: id, action: 'yes' | 'no' }`.
  - `633a4e7` the batched model check in `checkBoard`. **Request (one line in `live.mjs`):** pass the lesson's model,
    `check(plan, a.board, { facts, bi, llm, log })`. Without `llm` the check stays deterministic. With it, topic boards
    after the hook and question boards with untraced numbers are read at low effort, boards arriving within 1.5 s (or
    three at once) share a call, and `usage`/`model`/`ms` come back on one verdict per call.

### 2.7 Backend answers (to §2.6)

- `checkBoard` in `engine/ai/check.mjs`: agreed as written. `ok: false` with no fixes: the pipeline takes the
  offending part out (degrade) and drops the board only when nothing valid is left, as for a structural error.
- `lessonBudget(style, solved, options)` in `prompts.mjs`: agreed, yours. `live.mjs` calls it after the solve and
  passes `budget` to `plannerRequest`; the pipeline stops writing "missing" boards beyond what the budget names.
- Practice / Quiz me in `learning.mjs`: agreed.
- **Study reminders: split along data vs agent.** Backend builds `app/reminders.mjs` now: a `reminders` table in
  `app.sqlite`, a due timer that survives restarts, delivery as SSE `reminder {id, text, at, courseId?}` to the
  student's open pages, and `GET/DELETE /api/reminders[/:id]`. Your agent tool calls
  `reminders.add(uid, { text, at, courseId? }) -> { id, at }` (`at` = epoch ms, already resolved from the student's
  time zone), `reminders.list(uid)` and `reminders.cancel(uid, id)`; you own the tool, its prompt and the cards.
  I will note here when it lands (target: before your agent tool needs it).
- Confirm event, removal of `directProblem`, eval set: agreed.
- Quiz me tracebacks: if the cause is in `python.mjs`, tell me here; the sandbox is mine and I will fix it.
  Found while reading: the sandbox returns the last 6 lines of a traceback; `quiz.mjs` logs `why.split('\n')[0]`,
  which is "Traceback (most recent call last):". That log line is yours.
- **Planned (backend, starting now): `live.mjs` is split in two.** The model-facing code moves to a new
  `engine/ai/writer.mjs`, **owned by the AI engineer**: `MAX_TOKENS`, `EFFORT`, `plannerRequest`, `lessonStream`,
  the write-and-continue loop, the board-repair and drawing-repair calls, `callStage`. `live.mjs` keeps only the
  orchestration (per-board gating, narration, publishing, events, summary). `prepareBoard` (deterministic fixes) moves
  to `engine/plan/fix.mjs`; `change.mjs` imports it from there. Until the split lands (I will note it here), please
  make writer changes (the `budget` parameter) in `plannerRequest` as it is; I carry them over.
- **The split landed (`752fbb3`).** `engine/ai/writer.mjs` is yours: `callStage(cx, stage, system, messages, opts)`,
  `lessonRequest({ q, solved, facts, verified, style, options, learner, topic, qb, corrected })` (add `budget` here),
  `lessonStream`, `writeLesson(cx, { system, prompt, style, onHeader, onBoard, ...readerFields })`,
  `repairBoard(cx, {...}) -> { board, fixes } | null`, `repairDrawing(cx, {...}) -> block | null`. `cx` is the lesson's
  call context `{ id, llm, ai, log, record }`. Now unused in your files (yours to delete or reuse): `boardWritePrompt`,
  `lessonOutline` (one selftest), `topicOutline`, `PROOF_SYSTEM`, `proofPrompt`.
- **How the pipeline reads a `checkBoard` verdict:** `fixes` are applied first (each only if the board still passes
  the structural check); `ok` means "the board may be shown once its fixes are applied". `ok: false` leaves the board
  out; for a question lesson's answer board it is replaced by the deterministic answer board. A verdict with `usage`
  is recorded as a call of stage `check` (add `model` and `ms` to the verdict when there was a model call).
  `untraced` is logged into the lesson summary; nothing corrects those numbers until your batched model check lands,
  so it is the remedy the topic lessons now wait for (the proofread caught 4 real errors in one topic lesson).
- **2026-12-11: the AI side paused (usage limit) after `71076ef`; the backend takes two items of its queue**, so the
  lesson numbers can move: (1) `lessonBudget(style, solved, options)` in `prompts.mjs`, `budget` stated in
  `lessonRequest`'s user message and copied into the header as `plan.budget`; (2) the 60 s no-bytes stall timeout with
  one retry in `stream()` (`provider.mjs`). Each change is listed under §6 with its commit. Still the AI side's:
  the batched model check in `checkBoard`, the Assistant rebuild (confirm cards, the reminders tool, intent routing).
- Reminders landed (backend, `b2e9183`+): `app/reminders.mjs` with `add(uid, { text, at, repeat?, tz?, courseId? })`
  (`repeat`: null | daily | weekdays | weekly; `tz`: IANA name such as `Europe/Istanbul`, kept right across
  daylight-saving changes, or minutes as `getTimezoneOffset()` gives them, a fixed offset), `list(uid)` sorted by next
  fire, `recent(uid)` (fired in the last day), `cancel(uid, id)`. Passed to `createAgentRoutes({ ..., reminders })`.
  SSE event `reminder {id, text, at, courseId}`. Routes `GET/POST /api/reminders`, `DELETE /api/reminders/:id`.

---

## 3. Baseline (measured before any change)

**How it is measured** (`bench/run.mjs`, results in `bench/results/baseline.json`): an isolated app server (own port,
own empty data folder, fake narration so the slow Kokoro TTS is excluded) driven through the HTTP API exactly as the
client does it. A typed question goes to `POST /api/jobs`, a topic to `POST /api/topics`. "First playable" is the
moment the first board's segment *and its audio* have arrived over the live stream the browser reads
(`/lesson/<job>/<part>/live.events`). "Stall" replays the boards at their real durations from that moment and adds
up the waits. "Whole lesson" is when the last board arrived. Cost is read from the server's own usage ledger.
DeepSeek V4.1 Flash for every stage, off-peak, 2026-12-10 20:55 UTC.

| Lesson (style) | first playable s | stall s | whole lesson s | boards | lesson length s | words | calls | output tok (of which thinking) | cost $ |
|---|---|---|---|---|---|---|---|---|---|
| one-step typed problem (default `teach`) | 0.62 | 0 | 25.0 | **11** | **410** | 859 | 7 | 5,750 (1,437) | 0.00433 |
| MC, He+ emission (`teach`) | 0.54 | 0 | 29.3 | 12 | 293 | 594 | 3 | 7,615 (4,326) | 0.00506 |
| open, incline (`explain`) | 0.66 | 0 | 36.6 | 7 | 221 | 470 | 4 | 7,863 (5,637) | 0.00520 |
| topic, chain rule | 3.74 | 0 | 25.2 | 8 | 261 | 590 | 2 | 6,347 (3,905) | 0.00413 |

Where a lesson's time and tokens go (engine stages):

| Lesson | solve | write | proofread (after the whole lesson is written, holds boards 3+) |
|---|---|---|---|
| one-step | 4 calls, 9.3 s, 1,483 tok | 11.0 s, 3,029 tok (+1 board repair, 381 tok) | 3.5 s, 857 tok |
| MC He+ | 1 call, 4.3 s, 933 tok | 10.0 s, 2,788 tok | **13.3 s, 3,894 tok** |
| open incline | 2 calls, 8.9 s, 2,131 tok | 11.5 s, 1,787 tok | **16.0 s, 3,945 tok** |
| topic | – | 9.6 s, 2,435 tok | **14.3 s, 3,912 tok** |

Other features (one request each, same run):

| Feature | first text s | total s | cost $ | result |
|---|---|---|---|---|
| Assistant: "exam on December 22, what should I study" | 0.03 | 0.03 | 0 (+ the lesson it started) | **misrouted: started a paid lesson** (`directProblem`) |
| Assistant: "Remind me every weekday at 7pm…" | 0.46 | 0.77 | 0.00047 | "Reminders aren't something I can set up yet" |
| Tutor question on a board | 0.37 | 1.29 | 0.00029 | answered |
| Quiz me (3 asked) | – | 6.52 | 0.00135 | 2 questions survived the check |
| Practice (3 asked) | – | 11.46 | 0.00225 | 2 questions survived the check |
| Answer check (typed answer vs verified) | – | 0 | 0 | client-side, no call |

**What the numbers say**
- The student already sees a board in ~0.6 s for questions (the deterministic question board) and nothing stalls
  *with fast narration*: the question board plays while the solver and writer work. With the real (slow) TTS the
  lesson-wide hold is what made the Dec 10 page wait to 238 s; the hold must go regardless.
- The waste is in **length** and in **the tail after writing**: a one-step `150 km / 2.5 h` problem became 11 boards
  and 6.8 minutes of narration; the whole-lesson proofread costs 13–16 s and about half of every lesson's output
  tokens (almost all of it thinking), even for lessons whose numbers the code already verified.
- Topic lessons have no instant first board (3.7 s).

## 3.1 Targets (from the brief, made concrete)

| Metric (student view, fake narration) | Baseline | Target |
|---|---|---|
| First playable board, questions / topics | 0.6 s / 3.7 s | ≤ 1 s / ≤ 2 s |
| Whole lesson playable | 25–37 s | ≤ 12 s (2–3x) |
| Model cost per lesson | $0.0041–0.0052 | ≤ $0.002 (2–3x) |
| Mid-lesson stall | 0 s | 0 s, also with slow narration (no lesson-wide hold) |
| Length of a one-step problem | 11 boards, 410 s | ≤ 5 boards, ≤ 90 s |

## 4. Design: a top-tier backend and AI harness, against what exists

| Concern | What top-tier looks like | What exists (found) | Decision (owner) |
|---|---|---|---|
| Intent routing | Every message is classified (problem to solve, topic to learn, plan, reminder, chat, question about a board) before anything costs money; a paid action needs a clear intent | A regex (`directProblem`) starts a paid lesson for any message with a number and a "?" | Agent routes by intent, confirms before cost (AI) |
| Model per task | A task table: fast and no reasoning for reading and formatting, reasoning only where it buys correctness | DeepSeek Flash everywhere; the proofread at "low" effort still thought for ~3.9k tokens per lesson | Task table (AI) |
| Prompt and context | A stable cached prefix per task, the variable part last; the length of a lesson follows the problem | Cached prefixes exist; length fixed by style (`teach`: 800–1500 words for a one-step problem) | `lessonBudget` from the solve, in the user message (AI); no padding calls (backend, done) |
| Streaming and publishing | Every call streamed; each result shown the moment it is verified | The writer streams, but boards 3+ wait for a whole-lesson proofread | **Per-board gating (backend, done)** |
| Verification | Every output checked before display: numbers traced to code, answers against the code's key, no leaked reasoning; a model check only where code cannot judge | Structural validator and number tracing per board; proofread once after writing | `checkBoard` per board, deterministic now, batched model check next (AI); the pipeline gates on it (backend, done) |
| Failure handling | Degrade before drop; deterministic fallbacks; refunds; deadlines on every wait | Degrade-before-drop exists; missing boards cost extra model calls; a call may hang 20 min | Deterministic answer board, no write-missing calls (backend, done); stream idle timeout (AI, proposed) |
| Caching | Lesson cache by question fingerprint, shared solutions, TTS cache, prompt prefix cache | All four exist | Keep |
| Observability | Per-call log, per-lesson timeline, per-feature cost ledger, a benchmark of what the student sees | Lesson summary and usage ledger exist; the benchmark timed engine logs | Student-view benchmark (backend, done); per-call log (AI, done) |
| Architecture | Pipeline as a library behind a durable queue; data outside the code checkout | A subprocess per lesson, configured by a generated `lesson.mjs`, talking over stdout events; lessons written under the repo's `out/` | Keep the subprocess for now: isolation and a hard kill are worth ~0.3 s; revisit after the AI work lands |

**Kept on purpose:** the board format and its components (the engine draws, the model never writes coordinates),
the deterministic fixes and validator, the deterministic question board, the caches, SQLite with WAL, the job
manager's lifecycle (restart recovery, refunds, quotas).

**The pipeline now** (`engine/ai/live.mjs`): question board (no model) published at once → solve (AI) → stream the
lesson (AI) → per board, in order: deterministic fixes → structural settle (degrade before repair, repair only to
save a drawing or the verified answer) → `checkBoard` (AI) while narration starts → published when it and every
board before it are ready → join. A missing or failed answer board becomes a deterministic answer board.

## 5. Decisions

- 2026-12-10: the branch starts from the `vps-testing` working tree, not only its commits, because the code the
  Dec 10 test exercised (the proofread hold, the assistant's direct path) exists only as uncommitted changes there.
- 2026-12-10: speed is measured from the student's side (HTTP API + live stream, fake narration), not from engine
  logs; `engine/ai/bench.mjs` (in-process, engine timings) was deleted for `bench/run.mjs`.
- 2026-12-10: no model call writes a board the writer left out. The only board a lesson cannot do without (the
  verified answer) is built deterministically; anything else missing is reported for the prompt to fix.
- 2026-12-10: a segment is numbered when it is published, not when its board is accepted, so a board that fails its
  content check never leaves a gap; narration is started early and kept by the TTS cache.
- 2026-12-10: study reminders are data and infrastructure (backend); the agent's tool that sets them is AI.

## 6. Done

| Commit | What | Measured |
|---|---|---|
| `f8de3ac` | Study reminders (`app/reminders.mjs`, routes, tests); student-view benchmark + baseline | §3 |
| `752fbb3` | Per-board gating, no lesson-wide hold, no padding calls, deterministic answer fallback; `live.mjs` split into orchestration + `writer.mjs` (AI) | §8 run 2 |
| `90548c2` | Topic lessons open at once on an engine-made card (role `title`, the style's opener); `plan.budget` judged by the validator | run 4: topic first board 4.35 → 0.68 s |
| `2ab2f67`, `db2d6a8` | Benchmark checks every main flow end to end with a verdict (`--features`); last-board arrival measured apart from filing | – |
| `f2dccd6` | Web Push server side for reminders (`app/push.mjs`, VAPID keys in app.sqlite, `/api/push/key`, `/api/push/subscription`, tests) | – |
| `99af5f4` | Merged the AI side's `71076ef` (Practice, Quiz me and review as cross-checked question programs) | tests green |
| `e0b76b0` | **Lessons sized to the problem** (`lessonBudget`, taken over from the AI side's queue): the solution's real steps set boards, words and pauses; `plan.budget`; size-agnostic system prompt; the solver reports real steps | run 5: §7.1 |
| `6876ab5` | A model stream quiet for 60 s is stopped (asked again if it sent nothing; the writer continues a part-way stall from its last complete line); taken over from the AI side's queue | tests (local quiet server, replayed stall) |
| `47e395e` | Reminder notifications, client half: `/sw.js` (shows the pushed reminder, opens the app where it points; caches nothing), `notify.js` (permission from the tap first, as iOS requires), a Reminders row in Settings, an in-page toast | Chromium: worker registers and controls; a delivered push becomes the notification |
| merge + `8c01b95` | The AI side's Assistant rebuild (`dc63398`: intent routing, confirm cards, plans with real dates, the reminders tool) and batched model check (`633a4e7`); the pipeline passes the lesson's model to `checkBoard` | run 6: every main flow passes on the real model |
| `f42447a` | **Lessons live in the data folder** (`APP_DATA/out`), not in the code checkout; no hash-prefix hack; the page server Chromium uses for snapshots and video serves only `/out`, `/engine`, `/node_modules` (it served the whole checkout, `.env` included); `deploy/move-lessons.mjs` moves an install's lessons (idempotent, run by `deploy/vps.sh`) | tests; migration tried twice on a scratch install |
| `685001f` | When the writer is done, boards waiting for the content check are checked at once (the AI side's `flushChecks`) | – |
| `8cf2658` | **Practice shows its first question as it passes its checks** (the page reads the AI side's streamed round) | Chromium, real model: first question 4.1 s, all four 7.6 s (a whole round took 11.5 s before) |
| `223a1fe` | The app hands the engine its lesson settings as JSON (`lesson.json`), not as a generated JS module the engine imported and ran | tests; a hand-written `lesson.mjs` still works |
| `4283a07`, `9afeba9` | The CLI sends only events no library sends (its event dedup layer is gone, 207 → 178 lines); one way to take the finished boards' pictures | real lesson: events and cost reach the app |
| `155bd84` | Topic card redesigned: "Today's topic", the topic large, what it builds on, the student's turn at the end | Chromium screenshot (board 1 of a real topic lesson) |
| `a3976fa` | **Lesson health in production**: a `lesson_runs` row per finished lesson (first and last board, mid-lesson wait, held/dropped boards, answer fallbacks, repair and check calls, cost); `GET /api/dev/metrics` adds p50/p90 and counts, overall and per style | real lesson: recorded and aggregated |
| `b546efb`, `e31c686` | A board that fails while the writer still streams fails the lesson through its own path (it crashed the engine as an unhandled rejection); a reminder notification that cannot be sent is logged | test that crashed before the fix |
| `3ba3cb4` | The answer card and the cheat sheet show the solver's analysis lines only where they read as teaching (leaked reasoning is left out) | test |
| `60715b9`, `8616c3d` | README and lesson-plan doc describe the per-board pipeline, the budget, reminders and notifications, the data folder, the benchmark | – |

## 7. Next

Open (AI side, reported with data):
1. Multiple-choice solver reasoning swings 300–1,700 thinking tokens (3.9–16.1 s): MC lessons' remaining cost and the
   only wait left (2 of 7 final runs: the solve outlasted the question board).

Closed by the AI side's `218a3b0`: board checks have a deadline (15 s, 45 s with reasoning); a refused question
template is repaired once (Quiz me and Practice 3 of 3 in both final runs).

Backend, not done (considered, with reasons):
- `migrateLegacy`: a finished one-time migration, but four app-test fixtures load jobs through it.
- The engine in-process (a worker instead of a subprocess per lesson): ~0.3 s off each first board, at the cost of the
  stub engine and the restart/watchdog tests; worth it once the pipeline's interfaces settle.
- Unit-aware number tracing (1.085e-7 m from 108.52 nm): declared `derived` values cover it more safely.

Deploying this branch: run `deploy/vps.sh` (it moves the existing lessons into `app-data/out` with the app stopped);
set `APP_PUSH_SUBJECT` to a contact URL or `mailto:` for Web Push; the app must be served over HTTPS for the
notifications (it already is for the Home Screen install).

## 7.1 Current numbers (student view, real model, fake narration)

Baseline (run 1) → per-board gating (run 2) → **with the length budget (run 5, 2026-12-11 05:35 UTC)**. "Whole
lesson" is when the last board arrived in the browser's live stream.

| Lesson | first playable s | whole lesson s | boards | words | cost $ | speed-up / cheaper |
|---|---|---|---|---|---|---|
| one-step typed | 0.62 → 0.62 → **0.55** | 25.0 → 14.2 → **9.0** | 11 → 12 → **6** | 859 → 617 → **265** | 0.00433 → 0.00217 → **0.00167** | **2.8x / 2.6x** |
| MC He+ (`teach`) | 0.54 → 0.61 → **0.62** | 29.3 → 18.3 → **12.8** | 12 → 14 → **10** | 594 → 717 → **467** | 0.00506 → 0.00287 → **0.00192** | **2.3x / 2.6x** |
| open incline (`explain`) | 0.66 → 0.84 → **0.60** | 36.6 → 17.5 → **11.8** | 7 → 7 → **7** | 470 → 451 → **414** | 0.00520 → 0.00213 → **0.00206** | **3.1x / 2.5x** |
| topic chain rule | 3.74 → 4.35 → **0.48** | 25.2 → 12.6 → **11.3** | 8 → 8 → **10** (incl. card) | 590 → 566 → **653** | 0.00413 → 0.00175 → **0.00157** | **2.2x / 2.6x** |
| photo upload, MC (run 3) | 2.12 (read 1.53) | 19.8 | 11 | 538 | 0.00336 | (before the budget) |

Run 5's critical path: solve 3.4–3.6 s (one call, plus a 1–2 s check solve for open answers), then writing
4.9–10.8 s. Stall 0 everywhere. The writer is now the long pole; the solver's thinking (258–564 tokens) the next.

**Run 6 (2026-12-11 05:47 UTC), everything on: the AI side's model check of boards code cannot judge, the
Assistant rebuild, and every main flow checked end to end** (`06-full.json`):

| Lesson | first playable s | whole lesson s | boards | words | cost $ | vs baseline |
|---|---|---|---|---|---|---|
| photo upload, MC | 3.51 (read 2.87) | 18.8 | 10 | 322 | 0.00260 | – |
| one-step typed | 0.66 | 11.3 | 5 | 272 | 0.00163 | 2.2x faster / 2.7x cheaper |
| MC He+ (`teach`) | 0.59 | 19.5 | 8 | 300 | 0.00285 | 1.5x / 1.8x |
| open incline (`explain`) | 0.56 | 13.5 | 7 | 452 | 0.00219 | 2.7x / 2.4x |
| topic chain rule | 0.70 | 21.0 | 9 | 576 | 0.00260 | 1.2x / 1.6x |

| Flow (real model) | result | cost $ |
|---|---|---|
| sign-up, lessons (5) | ok | see above |
| answer check (typed answer vs the verified one, client's own `judge`) | ok | 0 |
| tutor question | ok | 0.00028 |
| Quiz me (3 asked) | ok: 3 questions, graded | 0.00227 |
| Practice (3 asked) | ok | 0.00127 |
| Assistant: "exam on December 22, what should I study" | ok: **no lesson started** | 0.00058 |
| reminders by API (set, list, cancel) | ok | 0 |
| Assistant: "Remind me every weekday at 7pm…" | ok: a weekday reminder is set | 0.00016 |

What run 6 says: the model check (low effort, 170–1,250 output tokens, mostly thinking) costs $0.0001–0.0008 per
lesson and adds a tail after writing (the last boards wait for their check: 1–5 s; stall stays 0, so no student
waits). The topic lesson's 21 s is mostly this run's slow writer (2.2k tokens in 17.9 s, half run 5's speed):
single runs vary with DeepSeek's load, so compare across runs with care. Proposed to the AI side: a `flushChecks(plan)`
the pipeline calls when writing ends, so the last batch does not wait 1.5 s for boards that will not come (done,
`685001f`).

**Run 7 (2026-12-11 11:10 UTC), the same with `flushChecks`, the data-folder layout and streamed practice** (`07-full.json`):

| Lesson | first playable s | whole lesson s | stall s | boards | words | cost $ | vs baseline (speed / cost) |
|---|---|---|---|---|---|---|---|
| photo upload, MC | 2.36 (read 1.83) | 17.5 | 0 | 11 | 598 | 0.00306 | – |
| one-step typed | 0.53 | 10.6 | 0 | 6 | 276 | 0.00144 | 2.4x / 3.0x |
| MC He+ (`teach`) | 0.52 | 15.3 | 0 | 10 | 553 | 0.00225 | 1.9x / 2.2x |
| open incline (`explain`) | 0.54 | 12.2 | 0 | 7 | 494 | 0.00177 | 3.0x / 2.9x |
| topic chain rule | 0.50 | **66.1** | **3** | 9 | 598 | 0.00306 | 0.4x / 1.3x: the model check took 41.5 s |

Flows: answer check, tutor ($0.00036), reminders by API and by the Assistant ($0.00016) passed. Quiz me gave 1 of 3
questions ($0.00194) and Practice 2 of 3 (first question 11.75 s, $0.00187): reported to the AI side. The Assistant
answered the planning message with a question card (no lesson started); the bench now counts that as an answer.

**Final numbers: medians over 4 fresh runs** (runs 8 and 9, 2026-12-11 11:28–11:34 UTC, every component on: the
length budget, per-board gating, the AI side's model check with reasoning only where it pays, flushChecks;
`08-lessons.json`, `09-final-{1,2,3}.json`). Each run is a new server and data folder, so no cache is reused.

| Lesson | first playable s | whole lesson s (range) | stall | boards | words | cost $ (range) | vs baseline: faster / cheaper |
|---|---|---|---|---|---|---|---|
| one-step typed | 0.62 | 9.6 (8.4–33.8) | 0 | 6 | 268 | 0.00139 (0.00113–0.00165) | **2.6x / 3.1x** |
| open incline (`explain`) | 0.59 | 15.2 (12.8–17.4) | 0 | 7 | 424 | 0.00255 (0.00201–0.00274) | **2.4x / 2.0x** |
| MC He+ (`teach`) | 0.59 | 18.1 (16.8–20.4) | 0 | 11 | 484 | 0.00354 (0.00315–0.00359) | 1.6x / 1.4x |
| topic chain rule | 0.54 | 14.8 (12.5–23.4) | 0 | 10 | 602 | 0.00320 (0.00278–0.00405) | 1.7x / 1.3x |
| photo upload, MC | 2.45 | 18.3 (16.5–20.0) | 0 | 11 | 506 | 0.00319 (0.00259–0.00400) | – |

Output tokens per lesson, median (baseline → now): one-step 5,750 → 1,837; open 7,863 → 4,045; MC 7,615 → 5,244;
topic 6,347 → 4,517. What is left in MC and topic lessons is the model check's reasoning (about 1.9k tokens, ~$0.0012
per lesson); their writing (2.2–2.4k) and solving (~1.1k) are lean. Without the model check (run 5) the same four
lessons were 2.2–3.1x faster and 2.5–2.6x cheaper. The check is the AI side's quality layer (the proofread it
replaces caught 4 real errors in one topic lesson); proposed to it: question lessons write worked numbers as `{{fact}}`
or declared `derived` values, which code traces, so the model check rarely runs. One-step's 33.8 s outlier is a single
slow writer call (DeepSeek load).

**Run 10 (2026-12-11 11:38 UTC, after the AI side's question fix `b4a47c9`, full flows, `10-full.json`):** lessons
7.1–25.1 s to the last board, $0.00098–0.00432; the content check's reasoning ran long in this run (2.7–3.2k tokens,
11–16 s per lesson) and the MC lesson stalled 6.1 s waiting for it. Quiz me failed ("no question passed the check",
HTTP 502) and Practice gave 1 of 3 on the atomic-spectra lesson; the answer check, tutor, Assistant planning and both
reminder flows passed. Both open issues are the AI side's (check reasoning variance; question yield), reported with
the data.

**Final numbers (supersede the medians above): medians over 5 fresh runs after the AI side's `106d37d`** (written
arithmetic checked by code, the board check without reasoning except a topic's example and try; runs 11 and 12,
2026-12-11 11:52–12:02 UTC, `11-medians-{1..4}.json`, `12-flows.json`):

| Lesson | first playable s | whole lesson s (range) | stall (max) | boards | words | cost $ (range) | vs baseline: faster / cheaper |
|---|---|---|---|---|---|---|---|
| one-step typed | 0.54 | **7.9** (7.1–15.3) | 0 | 5 | 227 | **0.00128** (0.00093–0.00171) | **3.2x / 3.4x** |
| open incline (`explain`) | 0.56 | **12.1** (11.2–21.1) | 0 | 7 | 352 | **0.00182** (0.00173–0.00217) | **3.0x / 2.9x** |
| topic chain rule | 0.53 | **11.6** (8.9–19.1) | 0 | 9 | 516 | **0.00162** (0.00138–0.00192) | **2.2x / 2.5x** |
| MC He+ (`teach`) | 0.57 | 19.9 (13.9–40.5) | 5.4 | 12 | 540 | 0.00295 (0.00219–0.00325) | 1.5x / 1.7x |
| photo upload, MC | 2.16 | 15.0 (14.7–16.6) | 0 | 10 | 476 | 0.00244 (0.00227–0.00325) | – (not in the baseline) |

The board check now costs a median of 10–47 output tokens per lesson. Three of four lesson types meet the brief's
2–3x on both speed and cost. MC He+ does not, for two reasons outside the pipeline (reported to the AI side): its
solver's reasoning swings from ~300 to ~1,700 thinking tokens (3.9 s to 16.1 s; the 16 s solve outlasted the question
board and the student waited 5.4 s), and one check call took ~38 s to return 33 tokens (a provider latency spike that
the 60 s stall cutoff does not catch; proposed: a short per-call deadline for small calls).

Flows in run 12: answer check, tutor ($0.00032), Assistant planning, reminders by API and by the Assistant passed;
Quiz me gave 2 of 3 ($0.00239) and Practice 0 of 3 ("could not generate verified questions", $0.00146) on the
atomic-spectra lesson; the AI side's own trial of the same fix kept 3 of 3, so question yield still varies by run
(reported).

**Final verification (2026-12-11 16:02–16:07 UTC, after the AI side's `218a3b0`: a refused question template is
repaired once; board checks have a deadline).** Two full runs (`13-final-{1,2}.json`): **every main flow passed both
times** (answer check, tutor, Quiz me 3 of 3, Practice 3 of 3 with its first question at 3.5 s and 4.8 s, Assistant
planning with no lesson started, reminders by API and by the Assistant), all five lessons were made, and no lesson
made a student wait. Medians over the seven fresh runs since the board check stopped reasoning on question boards
(runs 11, 12, 13; same lesson pipeline):

| Lesson | runs | first playable s | whole lesson s (range) | runs with a wait | boards | words | cost $ (range) | vs baseline: faster / cheaper |
|---|---|---|---|---|---|---|---|---|
| one-step typed | 7 | 0.57 | **8.1** (7.1–15.3) | 0 of 7 | 5 | 239 | **0.00128** (0.00093–0.00171) | **3.1x / 3.4x** |
| open incline (`explain`) | 7 | 0.57 | **12.1** (11.2–21.1) | 0 of 7 | 7 | 352 | **0.00182** (0.00173–0.00217) | **3.0x / 2.9x** |
| topic chain rule | 7 | 0.53 | **11.7** (8.9–25.2) | 0 of 7 | 9 | 522 | **0.00162** (0.00138–0.00311) | **2.2x / 2.5x** |
| MC He+ (`teach`) | 7 | 0.54 | **16.2** (13.0–40.5) | 2 of 7 | 12 | 514 | **0.00257** (0.00200–0.00325) | **1.8x / 2.0x** |
| photo upload, MC | 7 | 2.20 | **15.0** (12.8–17.9) | 0 of 7 | 11 | 472 | **0.00244** (0.00191–0.00325) | – (not in the baseline) |

What remains: the MC lesson's solver reasoning still swings (in 2 of 7 runs the solve outlasted the question board and
the student waited before the second board); it is the AI side's open item.

## 8. Paid model runs

| When (UTC) | What | Cost |
|---|---|---|
| 2026-12-10 20:55 | Run 1, baseline: 4 lessons + Assistant ×2, tutor, Quiz me, Practice (`bench/results/baseline.json`) | ≈ $0.026 (lessons $0.0187, features $0.0044, plus the lesson the misrouted Assistant message started) |
| 2026-12-10 21:13 | Run 2, per-board gating: 4 lessons (`02-per-board-gating.json`) | $0.0089 |
| 2026-12-10 21:17 | Run 3, photo upload: 1 lesson (`03-photo.json`) | $0.0034 |
| 2026-12-10 21:25 | Run 4, topic card: 1 lesson (`04-topic-card.json`) | $0.0013 |
| 2026-12-11 05:35 | Run 5, length budget: 4 lessons (`05-budget.json`) | $0.0072 |
| 2026-12-11 05:47 | Run 6, everything on: 5 lessons + 7 flows (`06-full.json`) | $0.0165 |
| 2026-12-11 11:05 | Practice page in Chromium: 3 rounds (one generated, one from the bank, one generated) | ≈ $0.004 |
| 2026-12-11 11:10 | Run 7: 5 lessons + 7 flows (`07-full.json`) | $0.0188 |
| 2026-12-11 11:20 | Real lesson through the CLI (event check) and 2 topic lessons for screenshots | ≈ $0.006 |
| 2026-12-11 11:28 | Run 8: 5 lessons (`08-lessons.json`) | $0.0145 |
| 2026-12-11 11:30 | Runs 9 ×3: 5 lessons each (`09-final-{1,2,3}.json`) | $0.042 |
| 2026-12-11 11:38 | Run 10: 5 lessons + 7 flows (`10-full.json`) | $0.0201 |
| 2026-12-11 11:45 | One real lesson for the lesson-health check | $0.0014 |
| 2026-12-11 11:50 | One MC lesson kept, to see which numbers were untraced | $0.0030 |
| 2026-12-11 11:52 | Runs 11 ×4 (5 lessons each) and run 12 (5 lessons + 7 flows) | ≈ $0.056 |
| 2026-12-11 16:02 | Runs 13 ×2: 5 lessons + 7 flows each (`13-final-{1,2}.json`) | $0.0295 |
| 2026-12-11 18:14–18:45 | §10: eval ×2 (+ judge), 26 bench lessons, board-check probes (48 lessons), cross-check probes | ≈ $0.21 |
| | Balance: $3.44 (2026-12-10 20:54 UTC) → $3.35 (2026-12-11 05:34 UTC, both sessions' runs); this session's paid runs ≈ $0.25 | |

---

## 9. Summary: what changed, and what I would do next

**What changed (backend, with the AI side's work merged in):**
- **The lesson pipeline is per board.** Each board is settled, content-checked and published as soon as it and the
  boards before it are ready; the lesson-wide hold (the Dec 10 page waited 238 s for a board ready at 14 s) and the
  whole-lesson proofread are gone. No model call pads a lesson with boards the writer left out; a question lesson
  always ends on its verified answer (deterministic when needed). A board that fails while the writer still streams
  fails the lesson cleanly.
- **Lessons are sized to the problem** (`lessonBudget`): a one-step problem is 5–6 boards and ~270 words instead of
  11 boards and 859 words; the cached system prompt no longer names a length.
- **Nothing opens on a blank screen:** questions open on the deterministic question board (~0.6 s), topics on a
  card made from the request (3.7 s → ~0.5 s), photo uploads in ~2.4 s; Practice shows its first question as it
  passes its checks (4.1 s instead of the whole round's ~10 s).
- **Stuck calls end:** a model stream quiet for 60 s is stopped and continued from its last complete line.
- **Study reminders** (one-off or repeating, kept at their local time across clock changes) reach the student's
  open pages and, by Web Push, their devices; the Assistant sets them.
- **Data and infrastructure:** lessons live in the data folder (not the code checkout); the snapshot page server no
  longer serves the checkout (it exposed `.env`); the engine is configured with JSON, not a generated module; lesson
  health (first/last board, waits, held boards, fallbacks, cost) is recorded for every lesson and shown in the
  owner's metrics.
- **Measurement:** a student-view benchmark (`bench/run.mjs`) that times what the browser receives and checks every
  main flow end to end with a verdict; the old benchmark timed engine logs.
- **Size:** the lesson pipeline got smaller while doing more: `live.mjs` 539 → 355 lines plus the 147-line `writer.mjs`
  it split into (the AI side's), the CLI 205 → 178; backend-owned files overall +709 / −610 lines, which includes
  ~260 lines of new features (reminders, Web Push, lesson health, the topic card and answer board).

**Numbers (medians of 7 fresh runs, §7.1, final):** one-step 3.1x faster / 3.4x cheaper; open 3.0x / 2.9x; topic
2.2x / 2.5x; MC 1.8x / 2.0x. First boards ~0.55 s for questions and topics (topics were 3.7 s), ~2.2 s for a photo.
Every main flow passed end to end on the real model in both final runs. The MC lesson's solver reasoning still swings
(the AI side's open item): in 2 of 7 runs its student waited before the second board.

**What I would do next:**
1. With the AI side: bound the solver's reasoning for multiple-choice questions; its 300–1,700-token swing is MC's
   remaining cost and the only wait a student still meets (2 of 7 runs).
2. Narration on a GPU worker: with the per-board pipeline, narration is now the only thing between a written board
   and the student; Kokoro on this CPU is ~1x real time.
3. Run the lesson-health metrics on real students for a week and set alerts on p90 first board, stalls and fallbacks.
4. The engine in-process (a worker per lesson instead of a subprocess) once the pipeline's interfaces settle: ~0.3 s
   off every first board and one protocol less.

---

## 10. Finish: `claude/finish-rebuild` merged and measured (2026-12-11, 18:10–18:50 UTC, off-peak)

Branch `claude/finish-measured` (worktree `/home/ubuntu/es-wt/finish`) = `claude/100x-overhaul` (`0c91319`, its last
4 commits pushed from this VPS first) + `origin/claude/finish-rebuild` (`f2ee3ce`, merged clean). Tests: 239 ok after
the merge and after every fix below. The cloud session's work (`docs/ai-harness-report.md`) was not redone; these
are the paid checks it could not run, what they showed, and the fixes.

### 10.1 What the runs showed, and the fixes

1. **Board check: high recall, harmful precision.** Probe: the q01 lesson (12 boards, with its computed facts and the
   question as asked) checked 4× clean and 4× each with a planted wrong formula (force = P ÷ A on board 7;
   energy lost = heat − work on board 3). The no-reasoning check caught **8/8** plants but changed correct boards in
   **every** lesson, several into errors: ΔH = ΔU + PΔV made a minus, "ten litre cubes fit along each edge" made
   centimetres, a deliberate "trap" warning flipped. The pipeline's guard only refuses a change that brings a new
   number, so these would go out. **Fix** (`engine/ai/check.mjs`): the no-reasoning read is now a screen; what it
   flags goes to one low-reasoning read of the flagged boards only (`CONFIRM_SYSTEM`), and only the changes that read
   keeps are applied; if it fails, nothing changes and the boards are marked unchecked. The prompt now says a wrong
   method shown on purpose is teaching, and wording is never an error. A single low-reasoning pass over every board
   was also measured: 0 false changes and 8/8, but $0.0025–0.0049 a lesson (more than the rest of the lesson), so not
   taken.
2. **Practice: one wrong key.** "17 L at 118 kPa, R = 8.314 J/(mol·K)" was keyed 783 mol (right: 0.783, which was
   even a distractor). The "independent" cross-check is the same model at no reasoning and repeats the writer's slip:
   it agreed with the wrong key 3 times in 10. **Fix** (`engine/ai/quiz.mjs`): the cross-check reasons (low effort):
   0 in 10, about +$0.00014 and +0.8 s a question. `atEffort` moved to `provider.mjs`, so a spec's own `#effort`
   cannot override the effort a stage needs.
3. **Photo multiple-choice lessons got worse with the new MC rule** (the harness, not the model, picks the option):
   options read from a photo come as LaTeX (`$95.8\ \mathrm{g}$`), which `optionQuantity` could not read, so the
   solve failed ("no valid option chosen"), took 3 rounds and a second solve ($0.00387 and 24.4 s, was $0.00238 and
   16.3 s). The solver's re-typed copy of a photo question also counted as a "correction" when only its formatting
   differed, forcing a second solve. **Fix** (`engine/ai/solve.mjs`): options and the re-typed question are compared
   as plain text. 6 photo lessons since: 1 solve each, no second solve, done in 15.8–19.9 s.
4. The eval now reports the tutor's first readable sentence and takes `--fresh` (every request live, real timings).

### 10.2 Numbers

**Assistant, Practice, Quiz me, tutor** (`engine/ai/eval.mjs`, live; `evals/results/finish-{before,after}.json`;
"before" = merged branch as received, "after" = with the fixes; the Assistant was not re-run, nothing of it changed):

| Feature | Before | After |
|---|---|---|
| Assistant (20 cases) | **20/20 pass** (Dec 10 baseline: 7 of 19 failed), $0.00026/case, median 2.0 s | – |
| Practice (5 rounds incl. atomic spectra, chain rule) | 18/20 kept, **1 wrong key**, $0.0020/round, first question 2.9 s | **20/20 kept, 0 wrong keys**, $0.0029/round, first question 3.8 s |
| — atomic emission spectra / chain rule | 4/4, 3/4 | 4/4, 4/4 |
| Quiz me (5 rounds incl. He⁺ emission, partial derivatives) | 15/15, 0 wrong, $0.0012, median 4.1 s | 15/15, 0 wrong, $0.0013, median 6.4 s |
| Tutor (6 turns) | 6/6, first words 0.90 s | 5/6 (one retyped number, 3.997 for 3.996, flagged unverified as designed), first words 0.57 s, **first sentence 0.69 s**, whole reply 1.5 s |

**Lessons** (`bench/run.mjs`, fake narration, medians; before = 6 runs on `claude/100x-overhaul`, merged = 1 run of
the branch as received, after = 3 runs with the check fix; photo after = 3 runs with the solver fix):

| Lesson | Before (100x) | Merged | After |
|---|---|---|---|
| MC (He⁺ emission): solver reasoning tokens | 1717/332/1623/308/446/519 (median 446, two ~1,700 swings) | 686 | 402/338/355: no swing |
| MC: cost, done | $0.00219, 14.9 s | $0.00266, 16.2 s | $0.00241, 15.7 s |
| Photo MC: cost, done | $0.00238, 16.3 s | $0.00277, 16.5 s | $0.00342, 16.5 s (solve fixed; the extra is the board check, which now reads every teaching board) |
| One-step / open / topic: cost | $0.00106 / $0.00182 / $0.00162 | $0.0012 / $0.00217 / $0.00166 | $0.00111 / $0.00214 / $0.00277 |

**Board check per lesson:** merged (no-reasoning read of every teaching board) $0.00176 over 5 lessons = $0.00035 a
lesson, **17% of lesson cost** (the cloud session estimated 10–15%). After the fix, across 15 lessons the confirm read
ran once (on real lessons the screen rarely flags), adding $0.0003 per 5 lessons; probe lessons cost $0.0004–0.0006
clean, $0.0007–0.0013 with a planted error. Planted errors: **before 8/8 caught, false changes in 4 of 4 clean
lessons (some making correct boards wrong); after 7/8 caught, 0 false changes**. The topic lesson's own
low-reasoning check of its worked example swings 135–3,300 reasoning tokens (it did before this work too: 2,537 in
run 13-2): that, not the confirm, is the topic's higher median here.

### 10.3 What is still open

1. The topic example check's reasoning swing ($0.0002–0.0021 a lesson): give it the example's computed values so it
   checks rather than re-derives, or bound it.
2. The first Practice question now waits for a reasoning cross-check (+0.9 s): stream the question while its check
   runs, and withdraw it if the check disagrees, if the extra wait matters to students.
3. The tutor retyped a computed number one digit off once in 6; the flag shows it, but the reply should quote the
   computed value (prompt or tag-level fix).

