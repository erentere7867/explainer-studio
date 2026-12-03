# WS4 · learning — report

Branch `upgrade/ws4-learning` (worktree `/home/ubuntu/es-wt/ws4-learning`), on top of `f9b4861`. Design point 8 of
PLAN.md: a learner model that makes the app personal across sessions, and the features built on it.

## What was built, and why

| Piece | Where | Why |
|---|---|---|
| Learner store and model | `app/learner.mjs` (new; `DATA/learner.sqlite`, schema made on open) | One place that knows what this student can do with each idea, explainable and testable (pure maths, a small SQLite file like the ledger). |
| Signals, profile, daily review | `app/routes/learning.mjs` (new) | All logic out of `server.mjs` (WS3 refactors it): the server calls in with one line per point. |
| Computed mistake diagnosis | `engine/ai/quiz.mjs` | A wrong answer tells the student *which* slip it comes from, and the diagnosis is computed by the question's own program, never guessed. |
| Tutor effort routing | `engine/ai/tutor.mjs` (`tutorEffort`) | Thinking only where it pays (checking written work): every other turn answers 3–6× sooner. |
| Profile on the tutor's turn | `engine/ai/tutor.mjs` (`tutorMessages({ learner })`) | Personal answers without breaking the cached prefix (system prompt + question record). |
| Review UI | `app/public/js/review.js` (new), `quiz.js` (shared `quizCard`), `home.js` (+3 lines), `main.js` (+1 route), CSS section "learning" at the end of `app.css` | A reason to come back every day: what is due, a streak, strengths and ideas to practise. |

### The mastery model, as a teacher would put it

Every time the student does something with an idea, the app counts it as a piece of evidence that they can (1) or
cannot (0) use it, and each kind of evidence has a set weight: an answer marked against a value computed by code
counts fully (right first time 1, right at the second try 0.6, wrong 0); the tutor's ticks and crosses on their
handwritten work almost as much (weight 0.8, the share of ticks); "I didn't understand here" or asking for a board
again more slowly less (0.4); asking about something circled on the board or for "another way" a little; finishing a
lesson a little (0.3, a mild success). **Mastery is the weighted share of successes**, started cautiously as if the
student had given one half-right answer, and older evidence counts less: half after two weeks plus twice the current
review gap, so an idea that has been practised over long gaps fades more slowly. An idea is *secure* at 75 % with at
least one full answer's worth of evidence, *shaky* under 50 %, *new* when met but not yet tested. **Reviews are
spaced**: a lesson's ideas come back the next day; a right answer after a real gap stretches the gap 1.5 to 3 times
(more when mastery is high, at most 60 days) — right again the same day does not count, it proves little — a wrong
answer cuts the gap to a quarter (at least a day), and a struggle in a lesson brings the idea back within a day.

Numbers in the code (`SIGNALS`, `PRIOR`, `PASS`, `halfLife`, `schedule` in `app/learner.mjs`), all pure functions:

| Signal (where it comes from) | o | w | effect on the schedule |
|---|---|---|---|
| `seen` (resume route, first progress) | – | 0 | the lesson becomes a source of its concepts |
| `finished` (resume route, `done`) | 0.7 | 0.3 | first review the next day; the lesson's questions are written ahead |
| `circle` (tutor turn about a circled part; the board's concept) | 0.3 | 0.2 | – |
| `lost` ("I didn't understand here"; the board's concept) | 0 | 0.4 | due within a day |
| `slower` / `detour` (change route; that board's concept) | 0 / 0.2 | 0.4 / 0.3 | due within a day |
| `check` (check my work: ticks ÷ (ticks + crosses) in the reply shown) | share | 0.8 | graded |
| `quiz` / `review` (answers, once the question is done) | 1 / 0.6 / 0 | 1 | graded: ×(1.5 + 1.5·mastery) if ≥ half the gap passed, else unchanged; wrong: ¼ |

A signal that can arrive twice (a lesson finished, a question answered) carries a `ref` and counts once (a unique
index), so the resume route, which posts every few seconds, and a retried answer cannot inflate anything.

### Concepts

`lessonConcepts({ plan, question })`: the lesson header's `plan.concepts` (WS1 contract), else the question's
`concepts` from the reader (WS2 contract), else 1–3 derived deterministically from `plan.topic` ("Heat, work, ΔU and
ΔH" → heat, work, internal energy change; "Net ionic equations: carbonates and acids" → net ionic equation;
"Titration of a mixture and mole fraction" → titration, mole fraction), else the titles of its concept boards. Names
are normalized (lower case, NFKC, British -isation → -ization, the last word singular, a short synonym table:
limiting reactant → limiting reagent, molecular weight → molar mass, ΔH → enthalpy change, …). A board-level signal
goes to the concept(s) whose words the board's title and narration use most (`boardConcepts`); the question, answer,
recap, spot and your-turn boards are about all of them. Today every lesson in the app data falls back to the topic
(no lesson or question has `concepts` yet); the code reads the contract fields first and needs no change when WS1/WS2
land.

### The profile (`learnerProfile(user, concepts)`)

At most 120 tokens (estimated at 3.5 characters a token, which errs long), factual, grouped, the lesson's own concepts
first, then what is shaky elsewhere, then what is secure; the least relevant are dropped first when it is too long.
Real output on the seeded history (66 tokens):

```
STUDENT: secure: mass percent, redox titration, net ionic equation. Shaky: titration (lost twice, wrong once, quiz: the
moles of NaOH are taken as the moles of acid), mole fraction (wrong once). Learning: left-endpoint riemann sum.
```

- **Tutor**: `tutorMessages({ …, learner })` puts it at the start of the *current* turn's content (before SCREEN), so
  the system prompt, the question record and the history stay byte-identical turn after turn (cache prefix intact; the
  app selftest checks the prompt). `TUTOR_SYSTEM` got one rule: build on what is secure, take smaller steps on what is
  shaky or new, never mention it. Wired: `learner: learning.profile(job, part)` in `tutorRoute`.
- **Lesson writer: not wired, deliberately.** The lesson is written by a child process (`engine/cli.mjs live|generate`)
  whose settings are validated against `engine/settings.mjs` (an unknown key throws), so passing `options.learner` is
  not a one-liner in `server.mjs`. What it takes, for the lead after WS1's prompt hook lands:
  1. `server.mjs` `writeLessonFile`: add `learner: learning.profile(job, part)` to the `lesson.mjs` object (top level,
     not under `settings`);
  2. `engine/cli.mjs`: `options: { ...settings.options, learner: lesson.learner }` where `liveLesson`/`generate` are
     called;
  3. WS1: `plannerPrompt(..., options)` appends `options.learner` as the STUDENT section (contract).
  Caveat: the lesson cache (`lessonKeys`) shares a written lesson across students by question and settings. A lesson
  written with one student's profile would be served to the next; either keep the planner's profile only for lessons
  that are not cache hits (recommended: the lesson stays correct for everyone, the tutor personalises per turn), or add
  a coarse profile class to the plan key (costs cache hits).

## Tutor effort routing

`tutorEffort({ intent, image })` → `'low'` for check my work (and any picture that is not a circled part of the
lesson), `'none'` otherwise. `tutorRoute` streams with `process.env.APP_TUTOR || DEFAULT_LLM` and `effort:
tutorEffort(...)`, so an `APP_TUTOR` with its own `#effort` keeps it (provider semantics); changes, quizzes and
reviews keep `TUTOR` (`#low`).

Measured from the owner's recorded turns (`app-data/server.log` and the turn records in `app-data/jobs/*/tutor/*.json`,
which carry intent, usage and first-text time):

| DeepSeek V4.1 Flash `#low` (job b1f67dd1ee6d) | thinking tokens | first text | total | cost |
|---|---|---|---|---|
| 3 plain questions | 69, 23, 19 | 961, 863, 665 ms | 1.7–2.2 s | $0.00056 (uncached), $0.00022, $0.00023 |
| "I didn't understand here" | **624** | **4 470 ms** | 5.5 s | $0.00063 |

The lost turn streamed its 176 visible tokens in 1.08 s (≈ 164 tok/s), so its 624 thinking tokens cost ≈ 3.8 s
before the first word; the same rate puts first text without thinking at ≈ 0.55–0.72 s for all four turns.

| Per tutor turn (DeepSeek, estimated from those turns) | before (`#low` everywhere) | after (`none` unless checking work) |
|---|---|---|
| first text, mean of the 4 | 1.74 s | ≈ 0.65 s |
| first text, "I didn't understand here" | 4.47 s | ≈ 0.67 s |
| thinking tokens, mean | 184 | 0 |
| cost, mean | ≈ $0.00041 | ≈ $0.00030 (−27 %); the lost turn $0.00063 → $0.00026 (−59 %) |
| profile | – | ≤ 120 tokens on the uncached turn: ≤ $0.000018 |

For reference, the 10 non-check Hydrogen turns recorded averaged 322 thinking tokens and 2.99 s to first text
($0.0024 of thinking each). Check-my-work turns keep `#low`: reading handwriting and marking it step by step is the
one place reasoning changes the answer (1 of the 15 recorded turns). Why not lower everywhere and keep `#low` for
"lost"? An explanation another way is a writing task the model does well from the screen text; the measured cost of
thinking there was the slowest first word in the log.

## Mistake diagnosis in quizzes (computed, not guessed)

- **Program contract**: a third helper beside the solver's `fact()` and `answer()`: `mistake(name, value, says)` —
  the program computes what a typical slip gives (a unit not converted, a wrong sign, the wrong formula, a step left
  out); `says` completes "That is what you get if …". Printed on its own line before the solver's (`wrapSolver` is
  untouched).
- **Vetting** (`vetMistakes`): a mistake is kept only if its result is a finite number (or a text option written the
  same way), is not within the marking tolerance of the answer, its `says` has no number that is not in the question
  or its facts, and — in multiple choice — it gives one of the *wrong* options (then it is tied to that option). Two
  mistakes with the same result are both dropped (the student could not be told which they made). Refusals are logged
  with their reason (`quiz: mistakes not named: …`), for tuning the prompt.
- **Marking** (`checkReply`): unchanged guarantees (questions whose program fails or whose answer is not an option
  are dropped; a correct answer is never marked wrong), plus: units with an SI prefix more or less now convert
  ("2.5 mmol" for an answer in mol was marked wrong before; now right); a wrong reply in the question's own unit (or
  none) that matches a mistake's result (same 2 % tolerance, any written power of ten) gets `why: 'mistake'` and its
  `says`; a wrong option tied to a mistake gets it too. The generic hints (unit, power of ten) remain for the rest.
- **Async Python**: `verifyQuestions` runs all programs of a round in parallel with `runPythonAsync` (the server no
  longer blocks during quizzes; a test checks the event loop turns while they run).
- **UI**: under a wrong answer, "That is what you get if the 31.20 mL is not converted to litres. Try once more."; the
  wrong pick stays marked red after the second try. The tutor's "Quiz me" gets it too (`mistake` in its answer reply).

**Paid check** of the new prompt on `gemini:gemini-4-hydrogen#low`, docker sandbox (`repro/paid-quiz.mjs`):

| Case | Questions kept / dropped | Mistakes kept / proposed | MC distractors tied | Tokens in / out / thinking | Time | Cost |
|---|---|---|---|---|---|---|
| titration lesson, review (2 q, level 1) | 2 / 0 | 5 / – ¹ | 3 of 3 | 1175 / 1870 / 1393 | 12.0 s | $0.0262 |
| redox lesson q05, review (2 q, level 3) | 2 / 0 | 6 / 6 | 3 of 3 | 1379 / 1575 / 1543 | 14.0 s | $0.0255 |
| calorimetry lesson, quiz (3 q, level 1), run 1 | 3 / 0 | 4 / 9 ² | 1 of 6 | 816 / 2199 / 1956 | 16.6 s | $0.0324 |
| calorimetry lesson, quiz (3 q, level 1), run 2 | 3 / 0 | 7 / 8 | 5 of 6 | 816 / 2098 / 2143 | 17.2 s | $0.0330 |

¹ counted before `proposed` was added. ² this run is why refusals are now logged with their reason; run 2's one
refusal was "no option gives it" (a result in m³ against options in L). Examples of kept diagnoses: "the 1:2 reaction
ratio between H2C2O4 and NaOH is ignored", "the 5:2 mole ratio is inverted to 2:5", "the volume in m^3 is not
converted to liters", "1 atm is used instead of 1.50 atm". Every question's program ran and every answer was an
option. **Total paid spend: $0.1171** (4 Hydrogen calls; no DeepSeek or other paid call; TTS fake throughout).

## Daily review

- `GET /api/review?tz=<minutes>` → `{ due: [{ concept, mastery, confidence, status, due, lessons: [{ job, part, qid,
  explanation, title }] }], next, streak, counts: { due, concepts, secure, learning, shaky, new }, concepts }`. The
  streak counts days (in the student's time zone) with a lesson finished, work checked or an answer.
- `POST /api/review/round { practice }` → `{ round, concepts, questions: [{ id, text, options, unit, concepts }] }`:
  up to three lessons of the due concepts (soonest due, then weakest, first), up to four questions; `practice` takes
  the weakest ideas when nothing is due. Never sends answers, facts or mistakes.
- `POST /api/review/answer { round, id, reply, reveal }` → the quiz's marking and diagnosis, two tries, then the
  answer and its explanation (numbers traced as in quizzes) and `mastery: [{ concept, before, after, status, due }]`.
  A done question answers the same again (idempotent).
- **Written ahead, per lesson**: when a lesson is finished, after a round, and when the home screen shows something
  due, every lesson due within a day that has no questions ready gets one call (its concepts as the focus, its weakest
  concept's mastery setting the level, earlier questions not repeated); they keep three days. A round takes them at
  once (measured in the browser: the round opened in 65–230 ms), and writes now, in parallel, only what is missing.
  Per lesson, not per round, so two lessons finished in one evening both come back the next day (a test covers it).

**Cost per review round** (DeepSeek, estimated from the Hydrogen token counts above; the review uses the tutor's
model, `#low`): per lesson call ≈ 1.2k input (the 480-token system prompt cached after the first call) and ≈ 3.2k
output + thinking → ≈ $0.0001 input + $0.0019 output ≈ **$0.002 per lesson, ≈ $0.004 for a typical two-lesson round**
(×2 at DeepSeek's peak hours), a tenth of a Hydrogen round ($0.026 per lesson measured). Thinking stays low rather
than off: the program is the answer key and the mistake key, and the checks drop failing programs but cannot catch a
program that is consistently wrong. Questions written ahead and never used are the waste: at most one set per lesson
per three days.

## UI (verified in Chromium at 8814, replay/agent providers, dark and light)

Home: a Review card (due count badge, the first due ideas, the streak, Start) under "New question", and a
Strengths / To practise strip of concept chips with a mastery meter (each opens the lesson that taught it). Review
view (`#/review`): what is due with the lessons it comes from, then the quiz cards (shared `quizCard`), the diagnosis
under a wrong answer, a mastery line per concept after each question (meter moving from before to after, up/down,
status, when it comes back), and an end card with the score and the next review. Mastery is shown as a meter, its
value only in the accessible label ("about 60 %"): it is an estimate, not a computed number.

Screenshots (`docs/upgrade/reports/ws4-learning/`): `ipad-home.jpg`, `ipad-review-intro.jpg`, `ipad-wrong.jpg`
(diagnosis), `ipad-right.jpg` (mastery update, wrong pick marked), `ipad-end.jpg`, `ipad-home-after.jpg` (strengths
moved, streak +1), `phone-home.jpg`, `phone-wrong.jpg`, `phone-right.jpg`, `desktop-home-after.jpg`, `light-right.jpg`,
`tutor-quiz.jpg` (the tutor's Quiz me with a distractor's mistake named). No console or page errors in any run.

## The server footprint (`app/server.mjs`, one line each)

`import { createLearning }`; `const learning = createLearning({ data: DATA, user: USER, jobs, context: tutorContext,
llm: TUTOR })`; `if (p.startsWith('/api/review')) return await learning.route(req, res, url)`; `learning.watched(...)`
in the resume route; `learning.tutorTurn(...)` after a tutor turn is saved; `learning.changed(...)` in the change
route; `learning.quizAnswer(...)` in the quiz route; and three edited lines: `learner:` in `tutorMessages(...)`, the
tutor's `stream(...)` with `tutorEffort`, `mistake:` in the quiz answer reply (plus the TUTOR comment). The hooks are
guarded: a learner-model failure is logged and never fails the route it sits in.

## Tests added (`npm test`: 39 engine + 17 app checks, all passing)

- `engine/ai/selftest.mjs`: mistakes named in the unit, at any written power of ten, with SI prefixes converting and
  never marking a right answer wrong; another unit gets no diagnosis; MC distractors tied to their mistakes, the right
  option and an unexplained one not; same-result mistakes and a number not in the question refused (with reasons); a
  review round from a replayed model with the event loop turning while programs run, failures dropped, nothing
  private in the public question; `tutorEffort` and the profile on the turn only. The existing quiz test now awaits.
- `app/selftest.mjs`: mastery maths (prior, weights, decay, slower decay with long gaps, confidence, status); due dates
  (first day, growth with mastery, no growth the same day, 60-day cap, a quarter on error, a struggle within a day);
  streaks; concept normalization, contract priority, topic fallback, board concepts; profile text (exact content,
  ≤ 120 tokens with 40 concepts, a slip quoted once); every signal hook through `createLearning` (counted once, on the
  board's concept, a failing hook only logged); a practice round through the route; two lessons written ahead and one
  round taking both; and through the real server: review overview, a round written ahead served with no model call,
  a wrong reply named by its computed mistake, the right one moving mastery, idempotent answers, the profile in the
  tutor's prompt, and the events the server recorded (lesson finished, quiz and review answers).

## Risks

- **Signal weights are judgement, not fitted.** They are explainable and in one table; once real students use it, fit
  them (e.g. how well mastery predicts the next review answer) before trusting the profile for anything that costs.
- **Lesson-level quiz answers count for every concept of the lesson**; a board-level signal needs the board's words
  to name its concept. With the topic fallback (no `concepts` yet), most lessons have one or two broad concepts and
  "titration" in one lesson is "redox titration" in another. Better names arrive with WS1/WS2's `concepts`.
- **"Finished" is posted when playback reaches the end**: scrubbing to the end counts. Its weight is small (0.3).
- **Agent/replay usage numbers are estimates** (characters ÷ 4); the DeepSeek cost per round is estimated from
  Hydrogen's token counts, not measured on DeepSeek (no balance).
- **Questions written ahead cost money even if unused** (≈ $0.002 per lesson, at most once per three days).
- **One user**: everything is keyed by `user` (today `owner`), ready for WS5's accounts; the review UI shows one
  student's data.
- The quiz text is plain ("10^-3 mol", "H2C2O4"); the cards render Markdown and $TeX$ only. Rendering ions and powers
  (the library's `rich()` mis-sets "Fe2+") is left to WS6.

## What is left, and why

- **Planner pass-through of the profile**: not a one-liner (child process, validated settings); the three changes and
  the cache caveat are above, for after WS1's prompt hook.
- **The tutor's own quiz could use the learner's level** (it adapts to the last round only): small, but the quiz route
  is in `server.mjs`, which WS3 is refactoring; the review already sets the level from mastery.
- **Concept chips in the lesson view** (what this lesson teaches and how sure the student is): belongs to WS6's lesson
  polish; the data is in `GET /api/review`.
- **Fitting the weights** needs real usage data (see risks).

## Reproduce

```bash
cd /home/ubuntu/es-wt/ws4-learning
npm test                                                     # 39 engine + 17 app checks
bash docs/upgrade/reports/ws4-learning/repro/run.sh          # copies 4 lessons read-only, seeds a history, starts :8814
curl -s -c /tmp/c -o /dev/null -X POST --data-urlencode "password=$(grep ^APP_PASSWORD .env | cut -d= -f2-)" http://127.0.0.1:8814/login
curl -s -b /tmp/c 'http://127.0.0.1:8814/api/review?tz=0'    # what is due; writes each due lesson's questions ahead
node docs/upgrade/reports/ws4-learning/repro/browser.mjs ipad 1180 820       # also: phone 390 844 1 · desktop 1440 900
SCHEME=light node docs/upgrade/reports/ws4-learning/repro/browser.mjs light 1180 820
node docs/upgrade/reports/ws4-learning/repro/tutor-quiz.mjs
# paid (≈ $0.03 per case, Hydrogen): EXPLAINER_PYTHON_SANDBOX=docker node --env-file=.env docs/upgrade/reports/ws4-learning/repro/paid-quiz.mjs titration-review
```

The review questions the agent provider serves are hand-written in `repro/agent/` (`review-1.txt`, `review-2.txt`,
`quiz-1.txt`: realistic answers with programs and three mistakes each); the browser scripts answer one question with a
computed mistake (the mass fraction for the mole fraction) and then right, and a multiple-choice question with the
1 : 1 slip and then right.
