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
| Interfaces with the AI engineer | v1 written (§2), waiting for its additions |
| Student-view benchmark + baseline | in progress |
| Design | draft (§4) |
| Build | not started |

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
answer, not from model text; text that explains a verdict is checked to agree with it (AI side).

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
  describe the fix here before touching it.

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
- Reminders landed (backend, `b2e9183`+): `app/reminders.mjs` with `add(uid, { text, at, repeat?, tz?, courseId? })`
  (`repeat`: null | daily | weekdays | weekly; `tz`: IANA name such as `Europe/Istanbul`, kept right across
  daylight-saving changes, or minutes as `getTimezoneOffset()` gives them, a fixed offset), `list(uid)` sorted by next
  fire, `recent(uid)` (fired in the last day), `cancel(uid, id)`. Passed to `createAgentRoutes({ ..., reminders })`.
  SSE event `reminder {id, text, at, courseId}`. Routes `GET/POST /api/reminders`, `DELETE /api/reminders/:id`.

---

## 3. Baseline (measured before any change)

Pending: student-view benchmark (time to first playable board in the browser's live stream, total build time),
model calls, tokens and cost per lesson, and per-feature cost (Assistant, Practice, Quiz me, tutor).

## 4. Design (draft)

Pending.

## 5. Decisions

- 2026-12-10: the branch starts from the `vps-testing` working tree, not only its commits, because the code the
  Dec 10 test exercised (the proofread hold, the assistant's direct path) exists only as uncommitted changes there.

## 6. Done

## 7. Next

## 8. Paid model runs

| When (UTC) | What | Cost |
|---|---|---|
