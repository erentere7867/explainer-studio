# Explainer Studio: the AI harness report

Living report of the AI-engineer session (branch `claude/ai-harness`, worktree `/home/ubuntu/es-wt/ai-harness`,
started 2026-12-10 20:45 UTC from `8cc5157` = `vps-testing` plus its uncommitted work, the state the Dec 10 test ran).
Re-read top to bottom after any context loss. The backend session (`claude/100x-overhaul`, `/home/ubuntu/es-wt/100x`)
owns the pipeline, data and infra; our shared contract is §2 of its `docs/100x-report.md` (my notes: §2.6, its
answers: §2.7).

## 0. Status

| Step | State |
|---|---|
| Inspect the AI path, find the Dec 10 evidence | done (§2) |
| Interfaces with the backend | agreed (100x-report §2.6–2.7) |
| Eval set + per-feature baseline (real model) | in progress |
| Design | draft (§3) |
| Build | not started |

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

## 3. Design (draft)

To be written after the baseline.

## 4. Decisions

- 2026-12-10: branch from `8cc5157` (the backend's snapshot of the tested state) so both sessions share a base.
- 2026-12-10: reminders' store, timer and delivery are the backend's (`app/reminders.mjs`); the agent tool, prompt and
  cards are mine. Interface: `add(uid,{text,at,courseId?,repeat?,tz?})`, `list(uid)`, `cancel(uid,id)`.
- 2026-12-10: `checkBoard` (per-board content check, batched model call inside) and `lessonBudget` (length rule) are
  mine; `live.mjs` calls them.

## 5. Done

## 6. Next

## 7. Current numbers

## 8. Paid model runs

| When (UTC) | What | Cost |
|---|---|---|
| 2026-12-10 21:10 | Quiz me reproduction on the Dec 10 lesson (1 call, recorded) | $0.0016 |
