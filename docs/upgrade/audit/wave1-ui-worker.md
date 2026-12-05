# Audit: UI + tts-worker (agent 9df427f8) — 14 findings, UNVERIFIED

## BUG candidates
1. HIGH ink colors corrupted on persist: server allows only 4 colors (server.mjs:959-963), UI offers many + custom; thick highlighter w capped 40 vs UI 52. Rewritten to white/thinner on reload. Align contracts (prefer accept validated #rrggbb).
2. HIGH active ink stroke jumps to next board if playback advances mid-stroke (board.js:272,327-328 vs lesson.js:362). Capture boardId at pointer-down or cancel on transition.
3. HIGH concurrent ink saves overwrite newer with older (lesson.js:81-87 full-snapshot PUTs, no serialization/revision). Promise-chain per board or revisions.
4. MED-HIGH tutor history fetched/rendered twice on lesson open (tutor.js:175-186 loaded set too late + synchronous first emit). In-flight promise dedup.
5. MED version reloads can bind controls to stale/missing player (lesson.js:307-331 no generation token, P never reset). Token+alive flag, error state if no player.
6. MED listener leak: 4 anonymous listeners added to persistent #app root per lesson visit (lesson.js:437). AbortController + cleanup.
7. MED (latent en-only) — worker multilingual alignment effectively English-only: qalign hardcodes language="English" (qalign.py:49-50), romanize() strips all non-ASCII (align.py:49) so zh/ja/ko/ru/ar/hi text vanishes -> empty timings reported as success. Fix: real per-lang normalization + pass LANGS[lang], or restrict contract to en for now.
8. MED — empty/failed alignment returned as successful empty words[] (qalign.py:42-43, align.py:58-66), engine interpolates invented timings and caches them (build.mjs:96-103). Treat empty/low coverage as failure + explicit coverage metadata.
9. LOW-MED overlay document listeners leak on route navigation (main.js:23-25 removes DOM without close()).
10. LOW player: pause-and-try seek omits aoff (runtime.js:464) — wrong position after board insertion splits shared audio. add segs[cur].aoff + clamp.

## SLOPPY
11. modal_app pins moving main.zip + transformers git main; notebook embeds copies of worker files that drift. Pin exact versions; generate notebook from files.
12. tutor.js <-> quiz.js circular import + duplicated render helper. Shared module.
13. DEAD js: $$ (dom.js:3), sheets re-exports (sheets.js:201), typePicker (home.js:198), 4 unused icons, store.credits written never read.
14. DEAD css: .sr, .seg.lg, .notice, .chev, .veil, .waiting-note, .scrub .buffer, .actions button — no matching elements.

Overall: UI careful but ink/playback lifecycle has real user-data races; worker alignment contract silently degrades outside happy English path; dead code modest.
