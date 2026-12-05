# Wave-1 audit — 71 findings consolidated (2026-12-04), VERIFICATION + FIX PLAN

Four parallel audits, files: wave1-engine-ai.md (22), wave1-server-learner.md (15), wave1-ui-worker.md (14), wave1-engine-core.md (20). Every item must be VERIFIED before fixing (agents can over-claim). Tests must stay green: `node engine/ai/selftest.mjs` + app selftest.

## TIER 1 — correctness moat (user's core value, fix first)
- numbers.mjs sign blindness (core#1), sci-notation magnitudes (core#2), unchecked component params (core#3), distractor global whitelist (core#4), twin false-rejects (core#5)
- quiz.mjs unit powers cm^3 (ai#8), unit override (ai#9), numeric parsing divergence (ai#16)
- truncation: never parse capped output anywhere — centralize (ai#3, ai#4)
- cache identity: solve q.key validation (ai#1), fuzzy word-set collision (ai#2), file hash (ai#15), tts libra key (core#8)
- 6-8 option compile broken (core#6), dsl apostrophe escaping (core#12), cue timing shown|spoken (core#13)
- fix.mjs unreachable autofix (core#15 — trivial), cue-migration crash (core#14), stale indices (core#16)

## TIER 2 — crashes / security / user data
- login DoS + throttle bypass (srv#1,2); plaintext HTTP deployment — owner decision (srv#3)
- file-stream crash (srv#7), range parsing (srv#8), torn sessions.json (srv#9)
- premature-finish corrupts learner (srv#4), delete race (srv#5), stuck tasks (srv#6)
- ink: color contract (ui#1), stroke board migration (ui#2), save races (ui#3)
- worker: qalign hardcoded English + empty-words-as-success (ui#7,8 — CONFIRMED real, written as v1)
- runtime aoff seek (ui#10), gemini retry (core#11), words.json atomic (core#10)

## TIER 3 — cost accounting honesty
- cli suppressed cost events (core#7), retry usage dropped (ai#12), null->zero coercion (ai#14), deepseek file parsing cost invisible (ai#13), circuit-breaker refund hole (srv#10)

## OWNER DECISIONS NEEDED
- quiz answers trusted from one program (ai#7): accept risk or agreement-pair quiz programs too (cost per quiz round)
- twin answer unverified (ai#6): same question
- MP4 API dead — remove or is it planned surface? (srv#13); tutor-reset endpoint (srv#14)
- tutor <calc> literal tracing strictness (ai#10)
- plaintext deploy: TLS/Tailscale plan?

## TIER 4 — dead code & cleanup (after 1-3)
- runPython sync dup (ai#18), change derived no consumer (ai#20), memory leaks (srv#12, ui#6,9), UI dead exports/css (ui#13,14), dsl dead surface (core#19), upload-size drift (srv#15), schema figure fields (core#17), ttsModel suffix (core#20), voice mapping libra (core#9), lang scaffolding (core#18), notebook/pin drift (ui#11), tutor/quiz circular (ui#12)
