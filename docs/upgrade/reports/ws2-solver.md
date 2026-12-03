# WS2 · solver & reader — report

Branch `upgrade/ws2-solver`, five commits on top of `f9b4861`. `npm test` passes (33 + 43 + app tests; 7 new engine
tests). Paid spend **$0.426, over the $0.30 cap** (see "Paid runs").

## What changed and why

| Change | Where | Why |
|---|---|---|
| The solver moved out of `generate` into `solve({ q, constants, files, llm, fallbackLlm, tools, mode, needTwin, cacheDir, sharedDir, outDir, log })` → `{ q, solved, run, verified, calls, summary }` | `engine/ai/solve.mjs` (new), `engine/ai/pipeline.mjs` | One interface for `generate`, `live.mjs` (unchanged: `generate({ solveOnly: true })` keeps its return shape and `summary.solver / corrected / question`) and a future prefetch. `optionValue`, `verifyAnswer`, `solutionKey`, `toolResult` are re-exported from `pipeline.mjs` for the server and the quiz. |
| **Agreement solving** (default `APP_SOLVER_MODE=agree`): two independent low-effort solves in parallel, each with `run_python`; accepted when the verified answers agree (same option of the same options; open questions within 0.5% in the same unit, `unitKey`: `kJ/mol` = `kJ mol^-1` = `kJ·mol⁻¹`). A disagreement, a solve that fails twice (program, checks, an API error or a runaway tool loop) → one high-effort solve, then `SOLVER_FALLBACK`; it decides. With an answer key: one low solve, the key check escalates; a key disagreement after escalation still stops the lesson. `APP_SOLVER_MODE=single` = one high solve as before. | `solve.mjs` | Design point 2. Two derivations that agree are stronger evidence than one long one and take the time of one quick solve. |
| Independence without losing the cache: system prompt and question are byte-identical for every solve; what varies comes last in the user message (the twin request; for the second solve "work it out on your own, from the definitions… compute before you compare with the options"). The escalation's prompt equals the first solve's, so its prefix is cached. | `prompts.mjs` (`solverPrompt(q, constants, { attached, twin, second })`) | DeepSeek's automatic prefix cache. |
| The key is never shown to a solver; the second solve and escalation are blind to the other answers. | tests | The moat. |
| Every program runs with `runPythonAsync` (tool runs and the final run); `runTool` / `toolResult` are async. | `solve.mjs` | Docker sandbox: two sympy programs run side by side in 1.21 s with ≤ 17 ms event-loop lag; the sync path blocked the loop 2.05 s for the same two. |
| **Twin only when needed**: `needsTwin(style, options)` (= the style has a `your_turn` board). Without it the prompt says "No twin problem" and the tool's "missing twin_answer" check is skipped; the second solve of a pair never writes one. A solution kept without a twin (`hasTwin: false` in the cache record) gets one from a small low-effort twin-only call (`TWIN_SYSTEM`, `twinPrompt`; its program's `twin_*` facts are merged, the solution is not solved again). The echoed `"question"` is asked for only when the original is attached. | `solve.mjs`, `prompts.mjs`, `generate({ needTwin })` | 33% of the solver's written output was the twin, 6% the echoed question (40 recorded solves). |
| `solved` event `{ option, value, unit, agreement }` (`agree / key / escalated / single / cached`) and a `cost` event `{ stage: "solver", model, input, cached, output, thinking, usd, ms }` per solver call, emitted from `solve.mjs` as they happen. `summary.solver` carries `agreement`, `hasTwin` and `tracks` (each solve: model, answer, problem, calls, ms). | `solve.mjs` | PLAN section 4. |
| **Reader**: per question `spoken`, `quantities [{ text, spoken, means, kind }]`, `topic`, `concepts`, validated in code (`readingFields`): a spoken form with a number the text does not have is dropped with its quantities; a quantity not an exact substring (text or spoken), overlapping an earlier one, a duplicate spoken phrase or a second unknown is dropped; `means` cut to 6 words; givens in reading order, the unknown last; concepts lower-cased, deduplicated, ≤ 5. Questions without the fields read as before. The untrusted-material and reject rules are unchanged. | `engine/ai/extract.mjs` | PLAN section 4 (question board without a model call). |
| **Fingerprint**: `questionFingerprint(q, constants)` → `{ exact, loose, words }`. `exact` = `solutionKey`. `loose` = the numbers as written, in order, each with its unit (a closed unit list; single letters keep case: M ≠ m; `mL` = `ml`), the options, the constants. A near match needs the same `loose`, Jaccard ≥ 0.85 over content words, ≤ 3 words differing, each either dropped from one reading only or a misreading of its partner (l/I/1, o/0, rn/m), and no meaning word (`not`, `least`, `increase`, `molar`…) among them. Index: `sharedDir/index/<loose>.json` lists the solutions of one group, so a lookup reads two small files; a near hit is filed under the copy's own key too (so the server's `solutionKey` lookups find it). | `solve.mjs` | Design point 9. |
| Effort per stage in one place each: `SOLVER_EFFORT = { pair: 'low', escalate: 'high', single: 'high', twin: 'low' }` (`APP_SOLVER_EFFORT`, `APP_SOLVER_ESCALATE` override; a spec's own `#effort` wins for the first solves) and `READ_EFFORT = { text: 'none', file: 'low' }`. `EFFORT.solver` and `MAX_TOKENS.solver/extract` left `pipeline.mjs`. | `solve.mjs`, `extract.mjs`, `pipeline.mjs` | Task 6. |
| Hydrogen cached input $0.15 → $0.075 per M, and its selftest. | `prices.mjs` | Gemini pricing page. |

## Measurements

Reproduce (all free unless marked):

```bash
node docs/upgrade/reports/ws2/measure-corpus.mjs                       # the recorded DeepSeek runs: accuracy, tokens, pairs, twin share, speed
node docs/upgrade/reports/ws2/measure-solver.mjs --replay solve-v3a,solve-v3b,solve              # agreement over 20 keyed questions, replayed
node docs/upgrade/reports/ws2/measure-solver.mjs --replay solve-high-tools-v2,solve-v3b,solve-v3a # a recorded wrong answer (q20) caught
node engine/cli.mjs generate lessons/kim101e-2023-mt1 --solve-only --solver-llm replay:<dir> --llm replay:<dir> --tag x  # keyed path, CLI
# paid (Hydrogen):
node --env-file=.env docs/upgrade/reports/ws2/measure-solver.mjs --llm gemini:gemini-4-hydrogen --only q20
node --env-file=.env docs/upgrade/reports/ws2/measure-reader.mjs --llm 'gemini:gemini-4-hydrogen#low' --file <photo> [--old]
```

### Solver, DeepSeek V4.1 Flash — before (recorded corpus, high effort, every run with a twin)

| Configuration (20 keyed questions each) | right | calls | out tok | thinking | s mean / median / max | $ / question |
|---|---|---|---|---|---|---|
| current prompt, run_python (v3a) | 20/20 | 2.7 | 6672 | 4362 | 36.1 / 36.0 / 138.9 | $0.0042 |
| current prompt, run_python (v3b) | 19/20 (q08 failed) | 2.7 | 6009 | 3951 | 32.0 / 29.6 / 164.1 | $0.0039 |
| previous prompt, run_python (v2) | 18/20 (q08 failed, **q20 wrong**) | 2.8 | 5563 | 3490 | 29.5 / 18.9 / 204.4 | $0.0036 |
| no tool, high (two runs) | 20/20, 19/20 | 1.2–1.3 | 5592–9490 | 3876–7198 | 28.5–47.1 | $0.0034–0.0059 |
| app, explain, image (`job-b1f67dd1ee6d`) | – | 1 | 8806 | 7221 | 74.5 | $0.0055 |

DeepSeek's documented default effort is `high`, so every recorded run is high: the corpus has **no low-effort solve**,
and DeepSeek has no balance, so low-effort DeepSeek numbers below are estimates.

Agreement on the recorded runs (two independent high runs as a pair): 18–19 of 20 agree in each of four pairings;
**no wrong answer was ever agreed on**; every wrong or failed solve (1–2 per 20) showed up as a disagreement. Through
`solve()` with the recorded answers replayed (programs re-run): v3a + v3b (+ the no-tool high run deciding) 20/20
right, 19 agree, 1 escalated (q08); v2 + v3b (+ v3a deciding) 20/20 right, 18 agree, 2 escalated, **q20's wrong B
caught**. The keyed path through the CLI (`generate --solve-only`, replayed v3a): 20/20.

Output speed over 284 recorded solver calls: seconds ≈ output tokens / 190 (intercept ≈ 0). Written output (programs,
tool calls, final JSON; not thinking) is 2.2k tokens a solve, 33% of it the twin and 6% the echoed question.

### Solver — after

Gemini 4 Hydrogen, measured (paid, key hidden from the solver, compared afterwards, no twin, docker sandbox):

| Question | Path | Result | Calls | out (thinking) | wall s | $ |
|---|---|---|---|---|---|---|
| q20 (a recorded DeepSeek high run got it wrong) | agree | A = key | 2 low in parallel | 2765 (1722) | 13.7 | $0.038 |
| q08 (3 of 6 recorded DeepSeek high runs failed it) | escalated → refused | both low solves computed 56.2% (no option within 1.5%), twice; the high solve too | 4 low + 2 high | 6946 (31077) | 219 | $0.303 |

Per low call: 7.6–9.1 s, 850–930 out, 820–1300 thinking, $0.016–0.018. Before, Hydrogen at high (recorded app runs,
with a twin): 18–40 s and $0.042–0.08 a question (`job-376d4f8e9009`: 19.7 s, 2125 out + 3044 thinking, $0.042). So a
pair costs about one high solve and is ~30% faster; a keyed question (one low solve) costs ~60% less and is ~2× faster.
q08 is a flawed item at the paper's atomic masses (the key, 59.8%, needs AgBr rounded to 188 g/mol): refusing it is the
correct outcome, and the old single-high path refused it too, but at Hydrogen's prices the escalation thought 18k
tokens ($0.15) and its repair $0.085. At DeepSeek's prices the same tokens cost ≈ $0.02.

DeepSeek, estimated from the corpus (low thinking taken as ~35% of high, Hydrogen's low/high ratio; ±50%):

| per question | before (high, twin) | after: pair, no twin (quick/explain) | after: pair, teach | after: keyed |
|---|---|---|---|---|
| output tokens | 6.3k (4.2k thinking) | 2 × ~2.8k (1.5k thinking) | ~3.5k + ~2.8k | ~2.8–3.5k |
| seconds (wall) | 34 mean, 30–36 median, 139–164 max | ~16–18 (the slower of two) | ~20 | ~16–20 |
| $ (off-peak) | $0.0040 | ~$0.0038 | ~$0.0042 | ~$0.002 |
| a shared hit (exact or near) | $0, 0 s | $0, 0 s | | |

Escalation adds one high solve (~35 s, $0.004) on the share that disagrees: 5–10% of questions in the recorded pairs.
The solving stage gets about 2× faster for the common case; its DeepSeek cost stays about the same unkeyed and halves
keyed; the time to the first lesson board falls by the same ~15–20 s.

### Reader (Gemini 4 Hydrogen, paid)

| Input | Prompt, effort | out | thinking | s | $ | spoken / quantities / concepts |
|---|---|---|---|---|---|---|
| photo, 4 questions (`376d4f8e9009/upload.jpg`) | old, low | 562 | 733 | 5.7 | $0.012 | – |
| same | new, low | 1632 | 752 | 9.3 | $0.021 | 4/4, 13, 4/4 |
| same | new, none | 1582 | 608 | 9.2 | $0.019 | 4/4, 12, 4/4 |
| text, 4 midterm questions | old, none | 605 | 133 | 3.4 | $0.007 | – |
| same | new, none | 1741 | 1459 | 11.8 | $0.026 | 4/4, 12, 4/4 |

The new fields cost ~270–285 output tokens a question (DeepSeek: ≈ $0.0002 and ≈ 1.5 s a question at 190 tok/s); they
replace the question-board call (and its repairs) for every lesson. The text run copied every question and option
character for character (checked against the eval set); the photo runs agreed with each other and with the app's
earlier reading but for one `[unreadable]` marker; every spoken form passed the digit check. Hydrogen thinks even at `none` (608 and 1459 tokens), so effort cannot be compared on it as on DeepSeek,
where `none` turns thinking off. At none and low the photo read the same but for one question cut off at the edge
(none marked it `[unreadable]`). Chosen: none for pasted text (copying), low for photos, scans and PDFs. The four
readings of one photo fingerprint as the same questions (three exact, one near: a trailing `[unreadable]`).

## Tests added (engine/ai/selftest.mjs)

- solver: two low solves that agree are accepted, side by side; one prompt prefix, the second asked to work on its
  own, no twin of it; `solved` and `cost` events.
- solver: a disagreement, or a program that fails twice (told why in between), goes to one high solve that decides; a
  high solve that fails too stops with every solve named; `SOLVER_FALLBACK` decides after the high solve.
- solver: keyed → one low solve (`key`); refuted by the key → high (`escalated`); `single` → one high solve; a spec's
  own effort kept.
- an answer the key refutes, and the high solve agreeing with the solver, stops the lesson; the key is in no prompt.
- open answers: 0.5% and units in any notation; options must be the same.
- twin on demand: quick lesson → no twin asked; teach lesson of the same question → twin-only call (one repair), twin
  facts merged (strays dropped), no re-solve; kept with the twin for this and every upload.
- fingerprint: 4 near-duplicate and 15 must-not-match pairs; a near copy reuses the shared solution and is filed under
  its own key; another number solves afresh.
- reader: field validation (substrings, overlap, second unknown, invented digit, junk types), replayed reading with
  and without fields, untrusted rules kept, a rejected upload still rejected.
- existing tests updated: async `toolResult` (and the no-twin case); a key disagreement now escalates before stopping.

End to end: `node --env-file=.env engine/cli.mjs live <lesson> --only q01 --llm replay:<answers> --set
boardModel=replay:<answers> --model fake` (docker sandbox, no key): question board, agreement (`agree`, 1.4 s), 13
boards, "plan accepted", the solution shared with its index.

## Paid runs (Gemini 4 Hydrogen; no narration was made)

| Run | $ |
|---|---|
| reader, photo, old prompt, low | 0.012 |
| reader, photo, new prompt, low | 0.021 |
| reader, photo, new prompt, none | 0.019 |
| reader, text, old prompt, none | 0.007 |
| reader, text, new prompt, none | 0.026 |
| solver q20, agreement pair | 0.038 |
| solver q08, pair + escalation (all failed) | 0.303 |
| **total** | **0.426** |

The cap was $0.30. One question (q08) cost $0.30 alone: at Hydrogen's high effort the escalation thought 18k tokens on
an item no option fits, then repaired. I stopped paying after it; the planned high-effort comparison on the same
questions was not run (the recorded Hydrogen high solves stand in for it).

## Risks

- **DeepSeek low-effort accuracy is unmeasured** (no balance). Agreement and escalation keep wrong answers out as far
  as the corpus shows (no wrong answer agreed on in 80 recorded pairs), but if low-effort pairs disagree often, the
  latency gain shrinks toward pair + high. First thing to run with balance:
  `measure-solver.mjs --llm deepseek:deepseek-flash` (≈ $0.10 for 20 questions).
- Correlated mistakes: two solves of one model can fall for the same trap. The second-opinion prompt and the key
  (when present) mitigate it; there is no measurement of it at low effort yet.
- Tail latency: an escalated question costs low + high (in the corpus, high took up to 139–204 s on q08). A
  speculative high solve started at the first failed round would cut that tail at the cost of extra calls.
- Near matches: a single substituted word now never matches, but a word dropped from one reading that changed the
  meaning and is not in the meaning list would. Numbers, units, options and constants must still be identical.
- Escalation on Hydrogen is expensive (above); on DeepSeek it is cents.

## For the lead / other workstreams

- **WS1 (`live.mjs`)**: pass `style, options` (or `needTwin: needsTwin(style, options)`) to `generate({ solveOnly: true })`;
  without them `generate` assumes teach and still asks for a twin. `solve.mjs` already emits `solved` and one `cost`
  per solver call: do not emit them again from `sol.calls`. Reader fields for the instant question board are on each
  question (`spoken`, `quantities`, `topic`, `concepts`).
- **WS3 (`server.mjs`)**: `READ_LLM` defaults to `deepseek-flash#low`, whose `#low` overrides `READ_EFFORT` (drop it
  to use none for text, low for files). The server comments still say the solver thinks at high (`EFFORT`); the log
  lines it matches (`solver call`, `: answer `) are unchanged.
- **WS7**: README still says solving thinks high and points to `EFFORT` in `pipeline.mjs`; it is `SOLVER_EFFORT` in
  `solve.mjs` and `READ_EFFORT` in `extract.mjs` now.
- Not done: Gemini has no tool path in `provider.mjs` (Hydrogen solves without `run_python`, as before); `quiz.mjs`
  (WS4) still uses the synchronous `runPython`.
