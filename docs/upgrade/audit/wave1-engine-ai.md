# Audit: engine/ai (agent 8ef330fc) — 22 findings, UNVERIFIED, triage pending

## BUG candidates (verify before fixing)
1. solve.mjs:312-332 — local solution cache hit never validated against q.key (shared path is; local isn't). Include key in cache identity or validate before reuse.
2. solve.mjs:173-209 — fuzzy shared-solution matching uses sorted/deduped word SETS: order invisible, different questions can collide. Use ordered tokens or edit distance; version+invalidate existing entries.
3. solve.mjs:421-425/pipeline.mjs:58-64/change.mjs:82-85/extract.mjs:100-101 — truncated retry output still parsed silently (the quiz fix pattern not applied elsewhere). Centralize capped-retry handling: never parse capped output.
4. live.mjs:163-164,360-363 — streamed lesson: trailing incomplete object read as complete; stream finish reason never checked. Carry finish into end-of-stream; fail or repair, don't publish partial.
5. solve.mjs:51-71,89-94 — numeric MC verification holes: answer(option) accepted for numeric options; agreement compares letter only (different values matching same coarse option "agree"); unit-blind comparison.
6. solve.mjs:100-101,404-405,527-534 — twin/practice answer unverified (only existence of fact checked) yet becomes authoritative fact for lesson validation.
7. quiz.mjs:140-157 — DESIGN GAP: quiz answers from one model-written program, internally consistent but possibly wrong formula. Deterministic != correct. Owner decision needed: accept, or agreement-pair quiz answers too.
8. quiz.mjs:163-172 — unit conversion wrong for powered units: 1000 cm^3 -> m^3 uses 10^-2 not 10^-6; case flattened (m vs M). Parse factors+powers, preserve case, reject unknown conversions.
9. quiz.mjs:126-130,207 — model-declared q.unit silently overrides program-computed answer.unit, no consistency check. Prefer computed unit; drop inconsistent questions.
10. tutor.mjs:51-54,95-99,196-200 — <calc> numeric literals untraced (q_bomb + 999 passes), units unchecked. Whitelist conversion constants or trace literals; validate units.
11. change.mjs:95-101 — change boards validated in wrong context (appended after whole lesson, ctx includes future boards). Splice at insertion point bi+1.
12. solve.mjs:421-430/pipeline.mjs:58-64/provider.mjs — first capped call's usage/cost dropped entirely (noText discards usage). Merge usage across retries; enforce budget by capping next call.
13. provider.mjs:347-370 — DeepSeek file parsing cost ($0.225/1000 pages) never recorded: cost invisible. Store page_count, price at upload.
14. quiz.mjs:152/live.mjs:400-401/tts.mjs:100 — unknown costs coerced to $0 via (x||0), violating "unknown not free" policy. Propagate null.
15. solve.mjs:283-284 — cache key for files = mime+length only: same-length different files collide. Hash bytes.
16. solve.mjs:51-53 vs quiz.mjs:71,181-184 — divergent numeric parsing: dot-only, unanchored ("3,1 L" parsed as 3). One shared parser, comma decimals.
17. extract.mjs:107-113 — extraction can return zero questions as success (check before filtering, not after). Re-check after mapping.

## DEAD candidates
18. python.mjs:84-99 — runPython sync version production-dead (only selftest uses). Move to test-only or remove.
19. quiz.mjs:128 — unreachable guard after verifyAnswer.
20. change.mjs:123 — returned `derived` has no production consumer (unfinished integration or remove).
21. SLOPPY — cap-retry logic duplicated 3x with drifted behavior; numeric parsing duplicated. Centralize (caused bugs above).
22. BUG/SLOPPY — provider.mjs:27 removeAllListeners('warning') global side effect on import.

Overall: thoughtful, validation-heavy code; moat weakened by cache-identity bugs + inconsistent truncation handling; cost accounting leaky.
