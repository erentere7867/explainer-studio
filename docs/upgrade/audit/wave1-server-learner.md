# Audit: server + learner (agent aa721b81) — 15 findings, UNVERIFIED

## SECURITY
1. Unauthenticated memory/DoS on /login — formData buffers whole body, no size limit (server.mjs:694-696,705-710). Bound it.
2. Login throttle bypassable with concurrent requests — lastFail updated only after check; no atomic slot reservation (server.mjs:106,707-711).
3. Production plaintext HTTP on 0.0.0.0, cookie without Secure (server.mjs:714,1162-1165; deploy/vps.sh:68-71). TLS or private network; known deployment risk.

## BUG candidates
4. Live streamed lessons recorded "finished" prematurely: resume endpoint trusts body.done while lesson still running; client computes done from published-so-far duration (server.mjs:829-832, lesson.js:373). Learner finished signal one-shot -> real completion never counted, corrupts review scheduling.
5. Delete/start-lesson race can orphan running engine work (server.mjs:781-790). Mark deleting atomically before awaits.
6. Local exceptions in background tasks bypass fail() -> lesson spins forever, ledger ref active (server.mjs:229-234,428-504,556-575). try/catch per task.
7. sendFile/streamFile pipe without error handling — file deleted between stat and open can crash process (server.mjs:686-691,929-939). pipeline() or error handler.
8. HTTP Range parsing invalid: negative start, unclamped end, no 416 (server.mjs:932-936).
9. Torn sessions.json prevents startup: non-atomic write + no recovery (server.mjs:95-101). writeAtomicSync + move-aside on parse failure.
10. Refunded failed lessons stop counting against daily spend circuit breaker (ledger.mjs:31-34,63-68, server.mjs:413-417). Don't exclude refunds from spend cap.
11. Concurrent prefetches rewrite same lesson.mjs non-atomically (server.mjs:539-544). Write once per upload or atomic.
12. Unbounded in-memory growth: sessions Set, known cache, firstMistake entries never shrink (server.mjs:99-100, learning.mjs:43-44,207-212).

## DEAD candidates (caveat: may be intentional API surface)
13. MP4 generation API — no caller in app/public, no selftest: startVideo, endpoint, queue task, mp4 state (server.mjs:158-162,453,556-579,811-820,899-900).
14. Tutor-reset DELETE endpoint has no client (server.mjs:1003-1008).

## SLOPPY
15. Upload-size contract drift: UI says 20MB, server rejects >5MB (server.mjs:328,744-749 vs sheets.js:122); 429 message hardcodes "five uploads an hour".

Overall: learner maths coherent; no dead env vars; no path traversal found. Main risks: login hardening, plaintext deploy, premature-finish, stuck tasks, fragile file serving.
