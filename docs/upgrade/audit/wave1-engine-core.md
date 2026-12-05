# Audit: engine core + plan (agent 48ebfd4b) — 20 findings, UNVERIFIED
(no infinite repair loop found; no dead settings keys)

## CORRECTNESS MOAT — highest priority
1. numbers.mjs:31,87 — SIGN IGNORED everywhere: extraction unsigned, compare uses Math.abs. "-2 kJ" fact validates "2 kJ" text. Direct moat failure (thermo, charge, work).
2. numbers.mjs:18-19,89-95 — sci-notation exponent deleted then ANY power of ten accepted: 1.986e-25 validates "1.986×10^-22" (3 orders off). Parse exponent as part of value.
3. numbers.mjs:129-141 — most quantitative component params never checked (reaction_profile dh/ea, forces magnitudes, bars values, graph points...). Exothermic can draw endothermic and pass.
4. numbers.mjs:71 — wrong MC distractor values whitelisted globally: using a distractor number anywhere validates as "traced". Scope distractors to options blocks only.
5. numbers.mjs:83,156-164 — valid simple twin answers falsely rejected (small-int/round exemptions make correct option never match) -> needless repairs.

## BUGS
6. schema.mjs:101-102/dsl.mjs:83-90 — 6-8-option lessons compile broken (Opts emits only A-E, ops for F-H hit missing elements). Use ABCDEFGH.
7. cli.mjs:131-142 — planner/repair cost events suppressed in production non-live lessons (dedup by event type not call) -> writing cost invisible in billing.
8. tts.mjs:74-76,106-107 — libra cache key omits LIBRA_VOICE/tone/lang: voice change reuses old audio.
9. settings.mjs:34-35/tts.mjs — voice selection broken on libra path: gemini voice names sent to worker, silent fallback to default; setting changes cache key but not voice.
10. build.mjs:64-70,195-201 — .words.json writes non-atomic (corrupt cache entry possible); pruneTtsCache ENOENT race.
11. tts.mjs:45-63 — gemini fetch NOT in try/catch: network failures bypass retry (worker path does retry).
12. dsl.mjs:7,79-82 — esc() misses apostrophes in single-quoted data-spec: "don't" corrupts HTML/injection.
13. build.mjs:239-249,276-294 — cue/subtitle timing wrong when [[shown|spoken]] lengths differ (fractions computed in shown, timings in spoken).
14. fix.mjs:413-420 — cue migration crashes on malformed beats (findIndex on empty/non-array).
15. fix.mjs:396-398/validate.mjs:225 — "has no parts" autofix unreachable: validate quotes the id, fix regex expects unquoted -> paid repair instead of free fix. trivial regex fix.
16. fix.mjs:421-451 — fixes applied to stale show[] indices after insertion. revalidate or apply descending.
17. schema.mjs:170-176 vs validate.mjs:133 — exported schema permits figure-item side/at that validation rejects.

## DEAD/SLOPPY
18. plan language/voice.lang scaffolding has no reader — wire or remove.
19. Html, unhl (dsl.mjs) unused; isWorkerModel/textWidth/fixBoard/checkBoard/spoken/PACE export-only.
20. settings.mjs:92-100 — ttsModel missing from output-variant suffix: gemini vs libra rebuilds overwrite same output dir.
