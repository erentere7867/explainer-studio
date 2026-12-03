# WS1 · writer — report

Branch `upgrade/ws1-writer` (11 commits on `f9b4861`). Everything about writing a lesson once the question is solved:
the harness now fixes what a cheap writer gets wrong before asking for a repair, repairs one board with a small fixed
prompt, decides the lesson's boards itself (outline, thinking off), writes a missing or dropped required board in its
place, and compiles the question board from the reader's fields without a model call.

## Results in one table (free benchmark, 48 recorded DeepSeek lessons, no model call)

| | BEFORE (`dc0f75a`) | AFTER (`HEAD`) |
|---|---:|---:|
| boards that need a repair call | 70 of 375 (18.7 %) | 35 of 388 (9.0 %) |
| repair calls per lesson: quick / teach / explain | 1.00 / 2.05 / 2.00 | 0.37 / 1.25 / 0.00 |
| input tokens per repair (mean, max) | ~15,000 (10k quick, 18.5k teach) | ~2,360 (max 2,861) |
| boards the harness writes itself (completion) | 0 (lesson failed or kept short) | 5 (0.10 per lesson) |
| lessons that need no call after the planner | 17 / 48 | 29 / 48 |
| lessons failed by the lesson-wide check (blocking) | 3 | 0 |
| lines of the stream thrown away | 703 (one pretty-printed lesson) | 4 |
| planner system prompt, tokens: quick / explain / teach | 7,339 / 9,785 / 14,031 | 6,681 / 8,279 / 11,712 |
| planner user prompt, tokens: quick / explain / teach | 1,694 / 1,103 / 1,851 | 1,937 / 1,361 / 2,168 (outline added) |
| planner thinking | quick off, explain/teach low (16k thinking tokens for teach, first board 85 s) | off for every type |

The token estimate is characters / 3.5, calibrated on 169 recorded DeepSeek calls of these prompts (3.45–3.51); the
benchmark's estimate for the old repairs (10.0k quick, 18.5k teach) matches the recorded ones (10.0k, 19.0k).
BEFORE has 375 boards and AFTER 388 because one recorded teach lesson (`live-teach-stream-none/q16`) was written as one
pretty-printed JSON object: the old harness skipped its 700 lines (lesson failed), the new one reads it (13 boards).

Reproduce (free, ~2 s each):

```bash
# AFTER (this branch)
node engine/ai/bench-writer.mjs --corpus /home/ubuntu/explainer-studio/out [--verbose] [--json after.json]
# BEFORE (the first commit: the benchmark on the unchanged harness)
mkdir /tmp/before && git archive dc0f75a | tar -x -C /tmp/before && ln -s /home/ubuntu/explainer-studio/node_modules /tmp/before/node_modules
node /tmp/before/engine/ai/bench-writer.mjs --corpus /home/ubuntu/explainer-studio/out
npm test && node engine/cli.mjs validate lessons/kim101e-plan
```

The corpus is every `out/**/ai/planner-1.txt` with its `facts.json` (48 DeepSeek lessons: the eval runs `live-*`,
`quick-*`, `teach-*`, and the app's `job-b1f67dd1ee6d` explain and quick); `--all-models` adds the Hydrogen ones. Each
stream is replayed through the live harness's own code (`lessonStream` → `settleBoard`), with the question board the
writer was given, the solver's facts and the exam's constants; a board that still has errors counts as one repair
call (and is assumed repaired, so later boards see its derived values); `missingRoles` gives the boards the harness
would write; the lesson-wide check runs on the result.

## What changed, task by task

1. **Benchmark** — `engine/ai/bench-writer.mjs`. Per lesson: boards, boards that need a repair (by error class), boards
   the harness writes, blocking vs shape errors, recorded repairs; per type: prompt tokens, tokens per repair. The
   first commit only made the live harness's per-board path importable (no behaviour change), so BEFORE is the old
   harness measured by the same script.
2. **Deterministic fixes before any repair call** — the board fixes moved from `pipeline.mjs` to `engine/plan/fix.mjs`
   (shared by streamed lessons, whole plans and changes; `autofix`, the old last resort, is gone: its cue-phrase fix
   now runs first). Mined from the recorded reports and repair prompts; each class has a test:
   - narration: formulas and ions get a spoken form (`[[CO2|carbon dioxide]]`, `[[Mn2+|manganese two plus]]`,
     `[[MnO₄⁻|permanganate]]`, unknown compounds symbol by symbol with counts in words, `C4H5O2Cl` → "C four H five O
     two C L"; one element with a count, digitless compounds and ordinary words are left alone unless in the
     dictionary of ~90 names); a practice problem's `X-121` → "X 121"; board markup in narration (`{blue#mn|Mn2+}`,
     `**x**`, `$4.12$`) and voice directions ("Say warmly:") dropped;
   - board text: `\(...\)`/`\[...\]` → `$...$`, a whole equation typed without delimiters → `$...$`, `\green{x}` outside
     maths → `{green|x}`, a lone `\times`/`\div`/`\to`… → `$\times$`;
   - from the check: cue `at` phrases matched to the narration's own words, including the spoken side of a pair
     ("sodium chloride" → "NaCl", the 9.9k-token repair of the findings), else the cue fires when its beat starts;
     cues at unknown ids retargeted (other case, the only options block, the one component with that part) or dropped;
     unknown parts retargeted (`per.Ca` → `per.el_Ca`), a highlight of a missing part highlights the component, a
     reveal of nothing is dropped; the answer board's missing or wrong answer cue put on its options block with the
     verified letter (the options are shown first if the board has none), unless the narration itself names another
     option; cues written on the board moved into their beats; a caption on a drawing without one becomes a text block;
     an enum value containing exactly one allowed value is that value; `"table"` → `"rows"`;
   - numbers: a number written with made-up extra digits (`0.27847` for a fact of exactly 0.2785) or a wrong last digit
     (`24.2017` for 24.20178) is rewritten as the computed value — only with ≥ 4 significant digits and exactly one
     known value that close (`snapNumber`); a spoken power of ten ("10 to the minus 34") is notation, as in TeX; an
     integer's trailing zeros are its rounding (740 for 737.7 at two significant digits). A number not traceable to
     facts, the question or `derived` is still refused (tests: `24.2081`, `74.61`, `730`, `86.9085` between two values);
   - stream: a JSON line whose list was left open before the next key (`"show":[{...},"cues":[]}]}]}`, a DeepSeek
     slip that made `jsonrepair` produce garbage) is closed; a writer that pretty-prints the whole plan is read as
     header + boards; the question board written again while one is playing is skipped.
3. **Compact repairs** — `BOARD_SYSTEM` (prompts.mjs): one fixed system prompt (the board format, the narration and
   number rules, blocks, cues and markup — no drawings), the same text for every repair and every lesson (a cached
   prefix), ~1.2k tokens. The user message starts with the lesson's brief (question, verified answer, key sentence,
   colour key, facts; identical for every repair of a lesson, so it is cached too; twin facts only for "your turn"),
   then the derived values of earlier boards and the catalogue entries of the drawings this board uses, then the task:
   the board's position (between which titles), its role, its errors with fixes, the board JSON. Thinking off, at most
   2 repairs per board, each from the board's latest version (no conversation); a board still failing is dropped.
   Used by live lessons, by `generate`'s plan loop (a plan whose errors are all inside boards gets one call per board
   instead of `BOARDS_PATCH`; `applyBoardPatch` is gone) and by `change.mjs` (the change is written once with its
   cached system prompt; each refused board is repaired on its own; a board that cannot be accepted is left out).
4. **Outline first, thinking off** — `lessonOutline(style, options, solved)` builds the boards from the type (required
   roles, order, max counts) and the solver's steps (`Step k of N · …`, consecutive steps merged when the type allows
   fewer, the option-picking step left to the answer board, optional concept/formula slots); `plannerPrompt` shows it as
   "write exactly these boards, in this order". `EFFORT.planner` is `none` for every type. **Completion guarantee**
   (live.mjs): placing boards in order is where the lesson is completed — before a board is placed, a required board
   ranked before it that never came is written first (`writeMissing`: `boardWritePrompt` + `BOARD_SYSTEM`, then the same
   fixes, check and repairs as any board); a dropped required or step board is rewritten in its place; at the end of the
   stream the missing ones are written in the template's order. Only a missing or wrong verified answer fails a lesson
   (`isBlocking`); the rest of the lesson-wide check is kept as its shape. A board check that cannot run (no browser)
   no longer fails a lesson that played.
5. **Lean, cache-friendly prompts** — the example lessons minified (`JSON.stringify(example)`; teach's example 8.2k →
   6.0k tokens, no word of it changed); the narration and number rules written once (`SAY_RULE`, `NUMBER_RULE`, shared
   by FORMAT and BOARD_SYSTEM); MARKUP no longer said twice (FORMAT and the catalogue); the two "at" rules merged; the
   role list dropped for quick and explain, whose guides give every role its line (kept for teach, whose guide is
   prose); principle 11 no longer repeats FORMAT's narration rule; the solver's steps appear once (in the outline). The
   system prompt stays fixed per type and the per-lesson text last; the student's profile is the very end. No teaching
   guidance was cut. System tokens: quick −9 %, explain −15 %, teach −17 %.
6. **Instant question board** — `engine/ai/question-board.mjs`: `questionBoard(q, { style, options, label })` returns
   `{ board, colors, held }` (or null without `q.spoken`/`q.quantities`): "Question N." (in words: a number in the
   narration is a number to trace) and the spoken question in 2–4 beats split at sentences, the question as text with
   each quantity a `{colour#qk|...}` phrase (QUANTITY_COLORS in reading order, declared with `means`; past the fifth
   highlightable without a colour), a highlight cue at each quantity's spoken words, the options block `o` as given,
   and for teach the one-line summary box. The text is made safe for the board's markup outside `$...$` (braces →
   brackets, `__` blanks kept apart, `$` as a dollar sign), formulas and powers get sub/superscripts (`CO₂`, `K⁻¹`,
   `C₂O₄²⁻`); TeX the reader kept is kept, and if it does not render the board is built again without it; the result
   must pass `validateBoard`, else null (the model writes it). live.mjs uses it first, for photos and PDFs too, and
   falls back to `writeQuestionBoard` for typed questions. When the solver then corrects a question read from a photo,
   the writer is told what the playing board showed and opens the next board with a one-sentence correction.
7. **Events** — live.mjs emits `stage` (solving "Solving it with code", writing "Writing the lesson", recording "Recording
   the last boards", checking "Checking the boards"), `solved` (agreement: the solver's own when WS2 adds it, else
   `cached` / `key` / `single`), `cost` for every model call (the solver's after solving, planner, repairs, written
   boards, the model question board) and one `stage: "tts"` at the end, `board` for each built board (`total` once every
   board is placed), `done { boards, seconds (lesson length), usd, took }` and `failed { error, published }`. Every log
   line the server parses is unchanged ("board N ready …; N published", "question board written", "plan accepted"…).
8. **Learner hook** — `plannerPrompt(q, solved, facts, verified, style, options)` puts `options.learner` in a `STUDENT`
   section at the very end of the user prompt (after the streamed format; never in the system prompt: tested). The plan
   schema has `concepts` (header); the streamed header copies `q.concepts` when present, else the prompt asks the
   writer for 2–5 lower-case names (normalized, at most 5); `generate` copies `q.concepts` too.
9. **Non-streamed paths** — `generate`'s plan check runs `settleBoard` on every board before deciding on a repair; board
   errors get one-board repairs; whole-plan REPAIR stays only for errors outside boards. `change.mjs` as in 3. The
   solver part of `pipeline.mjs` is untouched (`generate({ solveOnly: true })` returns the same shape).

## Error classes (boards that need a repair call; a board counts once per class)

| class | BEFORE | AFTER | what the harness does now |
|---|---:|---:|---|
| number not traced | 33 | 30 | snaps careless digits, spoken exponents, trailing-zero rounding; the rest (sums, differences, 0 °C = 273 K, 2 × 16.00) still needs a `derived` entry: repaired |
| schema (fields, enums, slips) | 10 | 2 | captions, board-level cues, `table`/`rows`, open lists, enum contains; left: an empty bar label, `surface: "free"` |
| cue at an unknown id | 8 | 0 | retarget or drop |
| cue phrase not said | 7 | 0 | narration's own words / spoken side of a pair / fires at beat start |
| TeX / markup shown as typed | 5 | 2 | delimiters, symbols, colours; left: two KaTeX parse errors |
| board markup in narration | 5 | 0 | dropped |
| cue at an unknown part | 4 | 0 | `el_<symbol>`, whole component, or dropped |
| symbol in narration | 3 | 0 | ions and formulas spoken |
| twin options without the twin answer | 1 | 1 | repaired |
| answer cue missing or wrong | 1 | 0 | added on the options block with the verified letter |

Harness fixes applied over the corpus (AFTER): isotopes spoken 45, formulas spoken 43, maths markup 23, narration
markup or directions 18, cue targets 17, cue phrases 13, box titles 12, fields 5, cues moved 1, answer cue 1.

## Expected cost per lesson (DeepSeek V4.1 Flash, off-peak $0.15 / $0.003 cached / $0.60 per M)

Recorded planner cost per lesson (eval `report.json`): teach `#low` $0.0141 (21.6k output of which 16.3k thinking,
first board 84.7 s), teach `#none` $0.0048 (5.9k output, first board 6.7 s, but 3/6 accepted, 3.7 repairs); quick
`#low` $0.0029–0.0033, quick `#none` $0.0016 (first board 2.6–3.8 s). Repairs: BEFORE ~15k input each (85–90 % cached),
3–30 s; AFTER ~2.4k input (~1.2k system cached after the first call of the day, the lesson brief cached after a
lesson's first repair) + ~0.5k output ≈ $0.0005 and 2–4 s each, in parallel with boards that are playing. With thinking
off and 0.4 (quick) to 1.3 (teach) small repairs per lesson, the writer costs about $0.002 (quick) and $0.006 (teach)
per lesson, against $0.003 and $0.014 + 1.2–1.9 large repairs before: about 2.5× less for teach (the solver's cost is
WS2's).

## Paid runs (Gemini 4 Hydrogen, APP_TTS_MODEL=fake, final check of the new prompts) — total $0.165

Solutions from the eval cache (no solver call), question boards compiled from hand-written reader fields (no board
call), `gemini:gemini-4-hydrogen#none` for the planner, repairs and written boards. Hydrogen still thinks a little with
thinking off (484–1,329 tokens).

| run | boards | calls | repairs (why) | lesson-wide | first board / done | cost |
|---|---:|---:|---|---|---|---:|
| q07 quick | 7 | planner + 2 repairs | 2 (`32.00`, O₂ = 2 × 16.00, on two boards) | accepted, no shape problem | question board 0.3 s, lesson written 8.7 s, done 12 s | $0.045 |
| q01 teach | 11 | planner + 1 repair | 1 (`86`, an estimate) | accepted, no shape problem; the outline followed board for board; key sentence 3×; concepts in the header | 0.4 s, written 22.8 s, done 24 s | $0.068 |
| q20 explain | 9 | planner + 1 repair | 1 (`273`, 0 °C in kelvin) | accepted, no shape problem | 0.3 s, written 16.7 s, done 17.7 s | $0.052 |

Logs and files: `out/lesson/{q07-quick,q01,q20-explain}/ai/` in this worktree (`out/` is git-ignored).

## End-to-end streamed lesson, free (agent answers)

`APP_TTS_MODEL=fake node engine/cli.mjs live /tmp/ws1-e2e/lesson --only q20 --explanation teach --llm agent:/tmp/ws1-e2e/answers --solver-llm deepseek:deepseek-flash --model fake`
with the recorded DeepSeek `#none` teach stream of q20 (`live-teach-stream-none/q20`) as the planner's answer, the
eval's cached solution and hand-written reader fields: the question board compiled at once (no call), the two boards
with untraced numbers (`273`, `0.18`) asked for one-board repairs (2.0k and 1.9k tokens; answered by hand with a
`derived` entry each), the missing recap board asked for with `board-write` (2.1k tokens), 13 boards, done, 24 typed
events. Before, the same stream needed 4 repairs of 17.6–19.1k input tokens each and ended without its recap board.

## Tests added

engine/plan/selftest.mjs (33 → 42): cue phrases (loose, spoken side, dropped); cue targets and parts
(retarget/whole/drop, `el_Ca`); the answer cue (added, options shown, wrong letter fixed, refused when the narration
names it); board-level cues and captions; number snapping and what stays refused; spoken exponents and trailing-zero
rounding; formulas spoken (and what is left alone, validated); maths markup into `$...$`; open lists closed.
engine/ai/selftest.mjs (36 → 39, two replaced): pipeline repair now one board (`board-repair`, the compact prompt, no
planner conversation); live repair prompt contents and size (< 3k tokens); pretty-printed stream and the repeated
question board; outline (roles, merged steps, options off), the STUDENT section last and never in the system prompt,
concepts copied or normalized; the completion guarantee with replay (answer and recap written in place, the answer
cue added by the harness, lesson done; and failed only when the answer cannot be written); the question board for
q01/q07/q20 × teach/quick (valid, beats, colours, cues, options, summary box) and TeX/braces/blanks; a live lesson
with reader fields and a photo (no board call, colours kept, a failing board check leaves it done); typed events
(stages in order, solved, one cost per call, every board, done); change repairs as one-board calls.

## Risks and what is left

- **Numbers remain the main repair cause** (30 boards, 0.63 per lesson on the old streams): values the writer works out
  (a difference of two facts, a share, 2 × 16.00, 0 °C = 273 K, a two-digit estimate). I did not let the harness
  search for an expression that would explain such a number: on-board combinations of a few values make hundreds of
  candidates, and a wrong number would sometimes match one — that would weaken the moat. They now cost ~2.4k-token
  repairs; the prompt says once more, last, to put any such number in `derived`. The old streams cannot show the
  prompt's effect; on Hydrogen the three new lessons needed 1–2 repairs each, all of this class. A cheap next step
  would be the solver recording these intermediate values as facts (WS2's prompt).
- `matchNumber` now accepts an integer rounded at its trailing zeros (740 for 737.7): the same rule as decimals, but a
  slight widening; `snapNumber` changes a shown digit only to the computed value's own.
- **Merge notes**: `EFFORT` and `MAX_TOKENS` (pipeline.mjs) are shared with WS2 (I changed `EFFORT.planner` and added
  `MAX_TOKENS.board`); the board fixes moved out of `pipeline.mjs` next to the solver code WS2 moves (adjacent hunks);
  `plan.schema.json` regenerated for `concepts`. README still says explain/teach lessons think low and describes the
  model-written question board (not edited here to avoid conflicts with WS3/WS7: two sentences to update).
- A photo's question board now shows the reader's copy before the solver has checked it; when the solver corrects it,
  the writer is told to correct it aloud on the next board, but the misread version did play for half a minute.
- `board` events have `total: null` until every board is placed (the outline is an estimate, not a count).
- Hydrogen does not fully honour thinking off; DeepSeek `#none` does (recorded: 0 thinking tokens).
- Playwright's browser is not installed in this environment, so the board pictures of the end-to-end run were not
  taken (the check is now non-fatal; the pages and segments were built and validated).
- Not reproducible offline: the old `live-teach-stream-none/q07` crash happened before its planner stream was saved.

## Per lesson (BEFORE → AFTER)

| run | type | boards | BEFORE: boards to repair (classes) | AFTER: boards to repair (classes) | AFTER: boards the harness writes | blocked before → after | recorded repairs |
|---|---|---:|---|---|---|---|---:|
| live-quick-fixed-low/q01-quick | quick | 5 | 0 (–) | 0 (–) | – | no → no | 0 |
| live-quick-fixed-low/q04-quick | quick | 5 | 1 (cue-part) | 0 (–) | – | no → no | 1 |
| live-quick-fixed-low/q07-quick | quick | 6 | 2 (schema, number) | 1 (number) | – | no → no | 2 |
| live-quick-fixed-low/q12-quick | quick | 6 | 1 (cue-id) | 0 (–) | – | no → no | 1 |
| live-quick-fixed-low/q16-quick | quick | 5 | 0 (–) | 0 (–) | – | no → no | 0 |
| live-quick-fixed-low/q20-quick | quick | 6 | 0 (–) | 0 (–) | – | no → no | 0 |
| live-quick-fixed-none/q01-quick | quick | 5 | 3 (number 2, tex) | 3 (number 2, tex) | – | no → no | 3 |
| live-quick-fixed-none/q04-quick | quick | 5 | 3 (cue-part, schema, cue-id, number) | 1 (number) | – | no → no | 3 |
| live-quick-fixed-none/q07-quick | quick | 5 | 1 (number) | 1 (number) | – | no → no | 1 |
| live-quick-fixed-none/q12-quick | quick | 6 | 0 (–) | 0 (–) | – | no → no | 0 |
| live-quick-fixed-none/q16-quick | quick | 5 | 1 (cue-id, narration-markup) | 0 (–) | – | no → no | 2 |
| live-quick-fixed-none/q20-quick | quick | 5 | 1 (tex) | 0 (–) | – | no → no | 0 |
| live-quick-stream-none/q01-quick | quick | 5 | 1 (number) | 1 (number) | – | no → no | 1 |
| live-quick-stream-none/q04-quick | quick | 5 | 1 (cue-id) | 0 (–) | – | no → no | 1 |
| live-quick-stream-none/q07-quick | quick | 6 | 0 (–) | 0 (–) | – | no → no | 0 |
| live-quick-stream-none/q12-quick | quick | 5 | 0 (–) | 0 (–) | – | no → no | 0 |
| live-quick-stream-none/q16-quick | quick | 6 | 5 (narration-markup 4, narration-symbol 3, tex) | 0 (–) | – | no → no | 4 |
| live-quick-stream-none/q20-quick | quick | 6 | 1 (number) | 1 (number) | – | no → no | 1 |
| live-quick-stream/q01-quick | quick | 6 | 0 (–) | 0 (–) | – | no → no | 0 |
| live-quick-stream/q04-quick | quick | 5 | 0 (–) | 0 (–) | – | no → no | 0 |
| live-quick-stream/q07-quick | quick | 6 | 1 (cue-id) | 0 (–) | – | no → no | 1 |
| live-quick-stream/q12-quick | quick | 6 | 0 (–) | 0 (–) | – | no → no | 1 |
| live-quick-stream/q16-quick | quick | 6 | 0 (–) | 0 (–) | – | no → no | 2 |
| live-quick-stream/q20-quick | quick | 5 | 1 (number) | 1 (number) | – | no → no | 1 |
| live-teach-fixed-low/q04 | teach | 10 | 0 (–) | 0 (–) | – | no → no | 0 |
| live-teach-fixed-low/q07 | teach | 12 | 0 (–) | 0 (–) | – | no → no | 0 |
| live-teach-fixed-low/q12 | teach | 12 | 0 (–) | 0 (–) | – | no → no | 0 |
| live-teach-fixed-none/q01 | teach | 11 | 7 (number 5, schema 3) | 5 (number 5) | – | no → no | 5 |
| live-teach-fixed-none/q04 | teach | 11 | 5 (cue-part 2, cue-id, schema, number) | 1 (number) | – | no → no | 6 |
| live-teach-fixed-none/q07 | teach | 12 | 3 (number 2, cue-id) | 2 (number 2) | – | no → no | 3 |
| live-teach-fixed-none/q12 | teach | 11 | 2 (cue-at, schema) | 0 (–) | – | no → no | 2 |
| live-teach-stream-none/q01 | teach | 11 | 6 (number 4, cue-at 2) | 4 (number 4) | recap | no → no | 6 |
| live-teach-stream-none/q04 | teach | 11 | 1 (schema, cue-at) | 1 (schema) | – | no → no | 1 |
| live-teach-stream-none/q12 | teach | 11 | 4 (schema 2, cue-id, tex) | 2 (schema, tex) | recap | no → no | 4 |
| live-teach-stream-none/q16 | teach | 13 | 0 (–) | 0 (–) | – | yes → no | 0 |
| live-teach-stream-none/q20 | teach | 11 | 3 (number 2, cue-at) | 2 (number 2) | recap | no → no | 4 |
| live-teach-stream/q01 | teach | 11 | 0 (–) | 0 (–) | – | no → no | 1 |
| live-teach-stream/q04 | teach | 10 | 0 (–) | 0 (–) | – | no → no | 0 |
| live-teach-stream/q07 | teach | 14 | 0 (–) | 0 (–) | – | no → no | 2 |
| live-teach-stream/q12 | teach | 11 | 0 (–) | 0 (–) | recap | no → no | 1 |
| live-teach-stream/q16 | teach | 12 | 1 (twin-options) | 1 (twin-options) | – | no → no | 2 |
| live-teach-stream/q20 | teach | 13 | 3 (number 3) | 3 (number 3) | – | no → no | 1 |
| quick-low/q01-quick | quick | 6 | 1 (tex) | 0 (–) | – | no → no | 0 |
| quick-none/q01-quick | quick | 6 | 1 (number) | 1 (number) | – | yes → no | 0 |
| teach-low/q01 | teach | 13 | 2 (number, cue-at) | 1 (number) | – | no → no | 0 |
| teach-none/q01 | teach | 12 | 4 (number 3, cue-at) | 3 (number 3) | – | no → no | 0 |
| job-b1f67dd1ee6d-q04-explain/q04-explain | explain | 8 | 2 (number 2) | 0 (–) | – | no → no | 4 |
| job-b1f67dd1ee6d-q04-quick/q04-quick | quick | 5 | 2 (number, answer-cue) | 0 (–) | spot | yes → no | 4 |

"recorded repairs": the board-repair calls the run actually made at the time (older harness versions, sometimes with
thinking). Full per-board detail: `node engine/ai/bench-writer.mjs --corpus /home/ubuntu/explainer-studio/out --verbose`.
