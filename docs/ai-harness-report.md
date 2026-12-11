# Explainer Studio: the AI harness report

Living report of the AI-engineer session (branch `claude/ai-harness`, worktree `/home/ubuntu/es-wt/ai-harness`,
started 2026-12-10 20:45 UTC from `8cc5157` = `vps-testing` plus its uncommitted work, the state the Dec 10 test ran).
Re-read top to bottom after any context loss. The backend session (`claude/100x-overhaul`, `/home/ubuntu/es-wt/100x`)
owns the pipeline, data and infra; our shared contract is §2 of its `docs/100x-report.md` (my notes: §2.6, its
answers: §2.7).

## 0. Status (2026-12-11 06:40 UTC)

| Step | State |
|---|---|
| Inspect the AI path, find the Dec 10 evidence | done (§2) |
| Interfaces with the backend | agreed (100x-report §2.6–2.7) |
| Eval set + per-feature baseline (real model) | done (§7) |
| Practice / Quiz me / review rebuild (question programs) | built (`71076ef`, `f660524`); calculus yield to re-measure |
| Assistant rebuild (intent routing, confirm cards, plans, reminders, mistakes) | built (`dc63398`), offline tests green; live run pending |
| Batched model check in `checkBoard` + `flushChecks` | built (`633a4e7`, `f660524`); backend wired `llm` (8c01b95) and measured it |
| Tutor: praise, stray tags, written arithmetic | built (`3fe4a3f`) |
| `lessonBudget` + 60 s stall timeout (my files, done by the backend while I was paused) | `e0b76b0`, `6876ab5`, reviewed |
| Live eval on the rebuilt harness | next, at 10:00 UTC (peak pricing 06–10 UTC) |

## 1. Where things are

- Worktree `/home/ubuntu/es-wt/ai-harness` (`.venv` and `node_modules` are symlinks to the main checkout, excluded from
  git). Tests: `npm test` (231 ok at the start, 1 min 27 s).
- Real model: `node --env-file=/home/ubuntu/explainer-studio/.env …` (never print it). DeepSeek balance $3.44 at
  20:50 UTC. Peak (2x price): weekdays 01–04 and 06–10 UTC.
- Models available: `deepseek-flash` (every stage) and `deepseek-v4-pro`. "Smallest model per job" therefore means
  flash at the lowest effort (none / low / high) that does the job.
- Provider additions (this session): `APP_AI_LOG=<file>` writes one JSON line per model call (stage, tokens, cost,
  ms, time to first token); `APP_CASSETTE=<dir>` records model answers keyed by the exact request and replays them
  (`APP_CASSETTE_MODE=replay|record|auto`), so evals re-run harness changes at $0.
- Dec 10 test data (read-only): `/tmp/claude-1000/-home-ubuntu-explainer-studio/4c403c3f-1060-4976-b5fa-d5197c17c66f/scratchpad/realdata`.

## 2. Findings (evidence)

### 2.1 Assistant: planning messages become paid lessons
`app/routes/agent.mjs` `directProblem` = "not matching a keyword list" AND `readTypedQuestion` ("asks something" and
"has a digit"). "I have a General Chemistry exam on December 22. Add the course and the exam, then tell me what to study
this week." matched (no "my exam", has "what" and "22"): no model call, a lesson was started, the solver tried to
"solve" it (two solves disagreed, escalated to high effort, 6 solver calls) and wrote "answer 7 (day study plan)":
11,061 output tokens, $0.0071, 3.7 min, one of a free student's 15 monthly lessons. The course and exam were not
added. Root cause: routing by surface features, and no confirmation before an action that spends the student's quota.

### 2.2 Practice: wrong keys, explanations that disagree, raw reasoning shown
Dec 10 practice round (topic "limiting reagent percent yield", 4 questions, 4,809 output tokens, $0.0029, 11.9 s):
2 of 4 had a wrong key. Q1: key "A) N2", explanation (shown to the student) "…Since 1.5 = 1.5, they are in
stoichiometric amounts? Wait, check: … Actually, if they are exactly in stoichiometric ratio, neither is limiting …
So correct option D." Q4: the same pattern. Q2: key 13.35 g, explanation 13.33 g.
Reproduced on the Dec 10 lesson (Quiz me, recorded): with no reasoning budget the model reasons inside the Python
("# Actually 54/20=2.7 … Let's adjust numbers … mass=50.0"), silently changes a given (the question says 54.0 g,
the program uses 50.0 g), hard-codes the option letter (`answer(x, option='A')`), types the explanation's numbers
itself, and its "template" never reads its parameters (`P['mass']` unused). Consequences:
- the key is whatever the model asserted; nothing independent checks it;
- the explanation is free text, never compared with the key; leak words ("Wait", "Actually") are not screened;
- **$0 question-bank variants are wrong by construction** when the program ignores `P`: the text gets new numbers,
  the answer stays the old one (no test that the answer depends on the parameters).

### 2.3 Quiz me: every round failed
Dec 10 log: `quiz: dropped 3: Traceback (most recent call last):` twice; the log keeps only the first line of the
error, so the cause is lost. My reproduction on the same lesson: 1 of 3 kept, the other two dropped because the
model's hand-typed options did not contain the program's (wrong) answer; 2,628 output tokens and 9.3 s for one usable
question. No repair round: a failing question is dropped, and a round with fewer than 3 survivors fails.

### 2.4 Lesson length does not fit the problem
"How many moles of water are in 36 g of water?" (one division) became 12 boards (question, 2 concept, picture, idea,
3 steps, formula, answer, spot, recap), 8 calls, 4,618 output tokens, 3.9 min to build. The "teach" style fixes
5–10 min / 800–1,500 words for every question, and the solver always reports "2–4 steps".

### 2.5 Smaller findings
- Tutor reply on Dec 10 opened with "Nice question —" (praise the prompt forbids); a number it typed (17.008) was
  untraced. Tutor turns cost ~$0.0003 and answer in 1.4 s: not a cost problem.
- `generateQuizSet` logs `d.why.split('\n')[0]` (first traceback line only).
- `verifyQuestions` accepts a numeric MC answer only if the model's typed options contain it; options are never
  built from the computed answer.
- The agent has no reminder capability; study plans are dated by the model (date arithmetic in the model's head).

## 3. Design (built)

**Questions as programs** (`engine/ai/quiz.mjs`, `app/quiz-service.mjs`). The model writes JSONL templates: text with
`{{given}}` placeholders, given ranges, a program (`fact`, three `mistake`s, `answer`), worked steps with `{{name}}` or
`{{expr}}` placeholders (a given, a fact, or any variable the program assigns). The harness refuses a template that hides
a given, reassigns one, uses a reserved name, leaks reasoning, types a number in a step that the program did not
compute, or whose answer does not change with its givens; it builds multiple-choice options from the computed slips
(2–3); a choice question's program gets its choices as `options` and answers with one. An independent solve (a fresh
program from the question's words; it may call `invalid()`) must agree before a question is shown. Templates go to the
bank as `v: 2`; older bank templates are ignored (they could ignore their numbers). Questions stream to `onQuestion`.
The first variant is seeded by the template's hash, so checks replay from the cassette. Model: flash, no reasoning.

**The Assistant** (`app/agent.mjs`, `app/routes/agent.mjs`, `engine/ai/agent.mjs`). Every message goes to the model
with 22 tools; routing is the model's reading of the whole message (the prompt says dates and numbers are not a problem
to solve unless asked). Tools that spend the student's lessons (`explain_question`, `teach_topic`) carry a `confirm`:
the loop does not run them, it returns a card (what, how long, lessons left) and waits; `{ confirm, action }` runs the
tool with no model call, and a new message declines it. Code does what the model is bad at: `plan_study` takes topics
in teaching order and computes dated steps (lesson, practice next day, practise-again for weak ideas, reviews, mock exam
two days before, last review the day before, about four days a topic); `reminder` (set) turns the student's local
time into an instant with their IANA zone; `mistakes` lists the student's own wrong answers and, with a ref, hands
the model the checked worked solution. Each record family is one tool with an action (`exam`, `course`, `reminder`,
`mistakes`): 15 tools. The `<student>` block adds a coarse "where they stand" line. Replies stream
sentence by sentence; a sentence of leaked reasoning is dropped.

**Board content check** (`engine/ai/check.mjs`). Deterministic first (leaked reasoning, untraced numbers). A model
reads every teaching board (a wrong formula or explanation carries no wrong number) without reasoning, with the
untraced numbers named; a topic's example and try are read at low effort. Setup boards (question, title, picture, hook)
go to the model only with an untraced number. Boards arriving within 1.5 s (or three) share a call; `flushChecks(plan)`
ends the wait when the writer is done. Fixes are exact find → replace, and a fix that brings a number nothing computed is
refused; `drop` for a board wrong beyond a fix. A call that fails marks its boards unchecked: a question's answer board
with an untraced number gives way to the verified answer board, any other board goes out and is counted in lesson
health (`lesson_runs.unchecked`).

**Tutor** (`engine/ai/tutor.mjs`, `app/routes/tutor.mjs`). Numbers one arithmetic step from known values count as
computed (and join them); split closing tags never reach the text. Praise is ruled out by the prompt and measured by the eval; the reply
streams from its first word.

## 4. Decisions

- 2026-12-10: branch from `8cc5157` (the backend's snapshot of the tested state) so both sessions share a base.
- 2026-12-10: reminders' store, timer and delivery are the backend's (`app/reminders.mjs`); the agent tool, prompt and
  cards are mine. Interface: `add(uid,{text,at,courseId?,repeat?,tz?})`, `list(uid)`, `cancel(uid,id)`.
- 2026-12-10: `checkBoard` (per-board content check, batched model call inside) and `lessonBudget` (length rule) are
  mine; `live.mjs` calls them.
- 2026-12-11: route every Assistant message through the model, and confirm costly tools in the runtime (not in the
  prompt). A misrouted lesson cost $0.004–0.007 and one of 15 monthly lessons; a routing call costs ~$0.0002.
- 2026-12-11: dates in plans and reminders are computed in code; the model only names topics and local times.
- 2026-12-11: the board model check runs at low effort (no-reasoning proofreading found 2 of 4 real errors in Dec 10
  measurements) and is batched, so a lesson pays about one check per three boards, not one per board.
- 2026-12-11 (superseded below): a check call that fails leaves the deterministic verdict (fail open).
- 2026-12-11 (`claude/finish-rebuild`): the model check reads every teaching board, not only boards with an untraced
  number, at no reasoning; a failed check is recorded as unchecked, and an answer board that rests on an untraced number
  falls back to the verified one. Expected cost: about one no-reasoning call per three boards, mostly input.
- 2026-12-11 (`claude/finish-rebuild`): question templates are written steps first, then the program that assigns every
  {{name}} the steps use; the typed-number check reads the template's own digits, so a filled value or {{n-1}} never
  counts as typed. Offline replay of the 118 recorded v2 templates: 86 → 94 reach the cross-check.
- 2026-12-11 (`claude/finish-rebuild`): the solver's multiple-choice rule asked the model to pick the option letter,
  so it worked the arithmetic out in its reasoning first; the harness already matches a computed value to the closest
  option within 1.5%, and the rule now says so.

## 5. Done

- `475def5`: AI call log, cassette, `check.mjs` v1, eval harness and set.
- `71076ef`: question-program rebuild (Practice, Quiz me, review); learner profile in generation; weak-idea fallback.
- `dc63398`: Assistant rebuild. `633a4e7`: batched board check. `3fe4a3f`: tutor fixes, stricter eval.
- `f660524`: `flushChecks`, choices as `options`. Merged the backend through `6a72119` (budget, stall timeout,
  reminders, Web Push, per-board gating with my check).
- Backend run 6 (05:47 UTC, real model, report §7.1 of 100x-report): all 7 flows pass end to end, including Quiz me
  3/3, Practice, Assistant planning without a lesson, reminders set by the Assistant. Lessons with my check: one-step
  $0.00163 (Dec 10: $0.0036), topic $0.0026 (4 check calls).

## 6. Next (in order)

1. 10:00 UTC: live eval of everything (practice, Quiz me, tutor, Assistant); fix what fails; record numbers in §7.
2. Calculus yield (2/4 before the `options` fix): re-measure; if still low, symbolic choices compared in sympy.
3. Practice streaming to the page (the server side exists: `onQuestion`); propose the route/UI change to the backend.
4. Agent and tutor token budgets: measure prompt sizes after the rebuild; trim tool descriptions if costly.

## 7. Current numbers

Baseline (live eval, 20:55 UTC, model cost without the judge):

| Feature | Cost / unit | Latency | Failures |
|---|---|---|---|
| Practice (4-question round) | $0.0024, 3.9k output tokens | 10.3 s, all at once | 1 of 4 rounds failed (502); Dec 10: 2 of 4 keys wrong |
| Quiz me (3-question round) | $0.0012 | 4.8 s | $0 bank round unusable: fake constants (H = 1.003), unfilled `{mH}`, wrong key |
| Tutor turn | $0.00026 | 1.8 s (first token 0.4 s) | 3 of 6 (praise ×2, untraced number), a stray `</underline>` shown |
| Assistant case | $0.00014 (94 % cached input) | 0.7 s | 7 of 19: 5 unwanted lessons, no reminders, no mistake review |

New question generator, live trials (not yet the full eval): chemistry 7/7 questions kept, first question at 1.8–2.3 s,
$0.0010–0.0012 per round (1.2–1.8k output tokens): about 2x cheaper and 4–5x faster to the first question than the
baseline round; calculus 2/4 kept.

## 8. Paid model runs

| When (UTC) | What | Cost |
|---|---|---|
| 2026-12-10 21:10 | Quiz me reproduction on the Dec 10 lesson (1 call, recorded) | $0.0016 |
| 2026-12-10 20:55 | Baseline live eval: 40 model calls $0.0173 + judge 24 calls $0.0186 | $0.036 |
| 2026-12-10 22:00 | New generator live trials (36 calls) | $0.015 |
| 2026-12-11 05:54 | Calculus trial after the `options` fix (7 calls) | $0.0017 |
| 2026-12-11 11:20 | Live eval run 1 on the rebuilt harness: 97 model calls $0.016 + judge 24 calls $0.0067 | $0.023 |
| | **Total so far** | **≈ $0.078** |
