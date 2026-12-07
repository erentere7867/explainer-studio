# Explainer Studio — line-by-line audit

Date: 2026-12-06
Scope: every production source file in the repository (`app/`, `engine/`, `services/`, `deploy/`), read line by line.
Selftests were skimmed by search; `node_modules/`, `.venv/`, generated `out/`, `cache/`, `app-data/` and docs were excluded
from the audit. No load tests or live model runs were performed: performance and cost impacts below are reasoned from the
code unless marked "verified".

Lens for every line: *is this needed? is this performative? is this efficient? is there a better way? can this be done
with less code? why is this here?*

Legend for confidence:
- **verified** — confirmed by running a check or by direct, unambiguous code reading.
- **reasoned** — follows from the code but was not reproduced at runtime.

Counts: 1 blocker · 4 high · 14 medium · 9 low · 15 performance · 6 cost · 11 code-reduction · 7 performative.

---

## 1. Blocker

### B1. Deployment self-test imports a function that does not exist
- **Where:** `deploy/vps.sh:57`; `engine/ai/python.mjs:440`
- **Evidence (verified):** the script runs
  `import { runPython } from './engine/ai/python.mjs'; const r = runPython(...)`, but the module exports only
  `runPythonAsync`. The import throws at module instantiation and `set -euo pipefail` aborts the deploy.
- **Why it matters:** `bash deploy/vps.sh` cannot finish; the app is never started by the installer.
- **Fix:** use top-level await with `runPythonAsync`, or re-export a sync wrapper. Add the deploy self-test to CI.

---

## 2. High

### H1. Stored XSS in lesson pages
- **Where:** `engine/build.mjs:501,515`; `engine/dsl.mjs:17`; `app/public/js/lesson.js:324-334`; `engine/plan/validate.mjs:230-234`
- **Evidence (reasoned + code reading):**
  - `page()` writes `<script>window.TL = ${JSON.stringify(tl)};</script>`. `JSON.stringify` does not escape `<`,
    so any subtitle containing `</script>` closes the tag. Subtitle text is `shown(beat.say)` (`build.mjs:335`) and
    the narration checks do not forbid `<`.
  - The lesson is embedded in a **same-origin** iframe whose `contentWindow` the app reaches into, so script there
    runs with the app's origin and can call authenticated APIs.
  - `engine/dsl.mjs:17` renders model-written TeX with KaTeX `trust: true`, which allows `\href{javascript:...}` and
    the HTML extensions. `app/public/js/reply.js:8` already uses `trust: false` for tutor output.
  - `<title>${part.label}</title>` (`build.mjs:501`) is also unescaped.
- **Why it matters:** the content is model output shaped by untrusted uploads; a prompt-injected question can reach
  the subtitle/TeX channels. This is stored XSS on the app origin, i.e. potential account compromise, not a cosmetic bug.
- **Fix:** embed JSON with `JSON.stringify(tl).replace(/</g, '\\u003c')` (same for any inline JSON); set `trust: false`
  or a narrow trust callback; escape `part.label`; add a Content-Security-Policy header.

### H2. Deleting an upload does not delete its content
- **Where:** `app/jobs.mjs:966-991`; `engine/ai/solve.mjs:252-265`; `app/db.mjs:357-371`; `app/learner.mjs:256-269`
- **Evidence (verified):** `deleteJob` removes `DATA/jobs/<id>`, `DATA/lessons/job-…` and `out/…`. It does not touch:
  - shared solutions (`app-data/solved/<key>.json` and `index/`), which store `q` (question text) and the solved analysis;
  - `learner.sqlite` rows: `rounds.body` (full review questions), `concepts`, `events` (mistake text), `sources`;
  - `lesson_cache` rows (`words_json` is the question's content words, `plan_path`, `audio_path`);
  - `usage_events`.
  The removal dialog promises the upload, lessons, writing and tutor conversations "will be deleted"
  (`app/public/js/home.js:154-157`).
- **Why it matters:** a student who deletes an upload still has its question text, solution and review questions on
  disk; the shared solution cache is explicitly cross-user. This is a trust and privacy/retention problem.
- **Fix:** purge by `source_job`/`job_id` in every table; define a retention policy for cross-user solution caches
  (or store them without question text and purge on request); update the dialog to match whatever is kept.

### H3. `prefetch` can crash the server
- **Where:** `app/jobs.mjs:715-718`; `app/state.mjs:19-21`
- **Evidence (reasoned):** `ahead.done.then(() => { lesson.timeline['solved ahead'] = ... })`. `lesson.timeline` is
  created only by `applyEvent`. When the prefetch finishes before the live engine's first event (very likely on a
  cached solve), the callback throws inside a `.then` with no handler; Node terminates on unhandled rejection by
  default.
- **Fix:** `(lesson.timeline ||= {})['solved ahead'] = ...` and attach `.catch(() => {})`.

### H4. The aligner can hang a build or crash the process
- **Where:** `engine/build.mjs:206-228`; `engine/align.py:92-95`
- **Evidence (reasoned):** `spawn(...)` has no `'error'` listener (a spawn failure throws an uncaught EventEmitter
  error), and no `'exit'` handling: if the Python aligner dies, every promise in `waiting` never settles. The serve loop
  has no per-line error handling either, so one bad request kills it.
- **Fix:** reject all waiters on exit/error, listen for `'error'`, and restart the child once. Add a per-request timeout.

---

## 3. Medium

### M1. Tutor busy flag can leak forever
- **Where:** `app/routes/tutor.mjs:100-102,186-188`
- **Evidence (verified):** `tutorBusy.add(busyKey)` happens before `loadSessionAsync`/`tutorMessages`, outside the
  try/finally that clears it. A corrupt session JSON or a read error leaves that conversation returning 409 until the
  server restarts.
- **Fix:** wrap everything after the add in try/finally.

### M2. Free plan upgrades
- **Where:** `app/config.mjs:24`; `app/routes/account.mjs:24-32`
- **Evidence (verified):** `ALLOW_PLAN_SWITCH` defaults to `true` (`!== '0'`), and the route only blocks switching *to*
  owner. Any signed-in student can PATCH themselves to `pro` (500 lessons/month) for free.
- **Fix:** default off until billing exists; keep the switch for the owner or a dev flag.

### M3. Fuzzy lesson cache can reuse the wrong voice
- **Where:** `app/jobs.mjs:646-659`
- **Evidence (reasoned):** `audioSig(srcLesson?.settings || {})` falls back to defaults when the source lesson is no
  longer in memory (after a restart). If the student also uses defaults, a lesson narrated with another voice/pace is
  copied as "same audio".
- **Fix:** store the audio signature in `lesson_cache` and compare that instead of in-memory settings.

### M4. The daily spend cap is not server-wide
- **Where:** `app/ledger.mjs:59-75`; `app/jobs.js:677,885`; `app/plans.mjs:25-50`
- **Evidence (verified):** `dailyCap` is enforced only in `debit`/`spend`; `debit` is called only for the owner and
  `spend` only for prefetch. Student lessons never count against it.
- **Fix:** book a server-side spend entry for every lesson or check `spentToday()` in `quotaCheck`.

### M5. The watchdog can kill healthy work
- **Where:** `app/config.mjs:27`; `engine/ai/provider.mjs:15-17`; `engine/tts.mjs:60-67`
- **Evidence (verified):** the default is 4 minutes of child silence, while provider calls deliberately wait up to 20
  minutes and TTS retries can sleep through 429s. `README.md` says 10 minutes.
- **Fix:** align the default; emit a heartbeat event from the engine during long waits.

### M6. PDFs are silently cut at 12 pages for most providers
- **Where:** `engine/ai/provider.mjs:527-543`
- **Evidence (verified):** `pdftoppm … '-l', '12'` applies to every provider that isn't Gemini/DeepSeek/replay/agent,
  including `openrouter:` (documented). The conversion also runs twice for the two parallel solves of one question.
- **Fix:** convert all pages (or fail with a clear message), and convert once per question and share the result.

### M7. Rate limiting trusts `X-Forwarded-For` unconditionally
- **Where:** `app/auth.mjs:36-40`
- **Evidence (verified):** the header is read even when the server is directly exposed, giving a fresh bucket per
  spoofed request; that defeats login throttling.
- **Fix:** trust the header only behind a configured proxy (`TRUST_PROXY=1`).

### M8. Upload slot and folder are consumed before the file type is checked
- **Where:** `app/routes/jobs.mjs:165-192`; `app/jobs.mjs:1019-1036`
- **Evidence (verified):** `ledger.upload()` and `mkdir` run before the MIME check. An unsupported extension returns 400
  after burning an hourly slot and leaving an unreferenced `app-data/jobs/<id>` directory (orphan pruning only scans
  `out/`).
- **Fix:** validate the extension first, create the directory after.

### M9. Learner signal recorded before the change succeeds
- **Where:** `app/routes/lessons.mjs:147`
- **Evidence (verified):** `learning.changed(...)` runs before `makeChange`. If the model or TTS fails, a struggle is
  still recorded in the learner model.
- **Fix:** record after the change is accepted.

### M10. MP4 renders are free for non-owners
- **Where:** `app/jobs.mjs:881-890`
- **Evidence (verified):** only the owner is debited; no `quotaCheck` for `mp4` is made for anyone.
- **Fix:** charge or quota every user.

### M11. Replay/agent counters are global
- **Where:** `engine/ai/provider.mjs:191-235`; `engine/cli.mjs:261`
- **Evidence (reasoned):** `replayCount` is keyed by `model|stage` for the whole process, but `eval` runs questions
  concurrently in one process, so concurrent replays of the same stage hand each other the wrong recorded answers.
- **Fix:** keep the counter per run/conversation.

### M12. `openai:<model>` without `@url` throws a raw TypeError
- **Where:** `engine/ai/provider.mjs:71`
- **Evidence (verified):** `m.url.replace(...)` when `m.url` is undefined → `TypeError: Cannot read properties of
  undefined (reading 'replace')`.
- **Fix:** a clear error naming the missing URL.

### M13. Local render server's path check is prefix-only
- **Where:** `engine/render.mjs:21`
- **Evidence (reasoned):** `path.startsWith(ROOT)` accepts a sibling `/home/ubuntu/explainer-studio-evil`. The server is
  bound to 127.0.0.1, but it is still a traversal.
- **Fix:** `relative(ROOT, path)` must not start with `..`.

### M14. Delete can race a lesson start
- **Where:** `app/routes/jobs.mjs:221-229`; `app/jobs.mjs:966-976`
- **Evidence (reasoned):** the route checks status, then `deleteJob` awaits prefetch; another request can start a
  lesson in that window and have its folder deleted under it.
- **Fix:** mark `job.deleting` and re-check inside `startLesson`, or take a per-job lock.

---

## 4. Low

### L1. NUL placeholder injection in tutor replies
- **Where:** `app/public/js/reply.js:19,44`
- **Evidence (reasoned):** a model reply containing a literal `\u0000<digits>\u0000` indexes an empty `marked` array;
  `numberEl(undefined)` reads `p.text` and throws. Strip NUL from model text.

### L2. SSE decoder is not flushed
- **Where:** `engine/ai/provider.mjs:376-389`
- **Evidence (reasoned):** `decoder.decode()` is never called without `{stream:true}` at the end, so a multi-byte
  character split across the final chunk is lost. Add a final flush.

### L3. Multipart size guard is fragile
- **Where:** `app/http.mjs:110-129`
- **Evidence (reasoned):** adding a `'data'` listener puts the request into flowing mode while `Readable.toWeb`
  consumes the same stream. It works today; a counting `Transform` is the safe pattern.

### L4. Compound units with `°` or parentheses are unreadable
- **Where:** `engine/ai/quiz.mjs:405-441,474-477`
- **Evidence (verified by running the parser):** `m/s`, `kJ/mol`, `mol/L`, `g/cm^3`, `s^-1`, `kg m s^-2` parse, but
  `J/(g·°C)` returns null. `inUnit` then returns null, and a reply that wrote the correct unit is marked wrong with
  "check the unit".
- **Fix:** normalize `°C`/`°F`, parentheses and `/` before tokenizing.

### L5. `new URL(...).pathname` breaks on spaces or `%` in the path
- **Where:** `engine/render.mjs:12`, `engine/build.mjs:14`, `engine/tts.mjs:22`, `engine/python-path.mjs:5`,
  `engine/ai/provider.mjs:476`, `app/stub-engine.mjs:17`
- **Evidence (verified):** `pathname` keeps percent-encoding. `fileURLToPath` is already used in `app/config.mjs:11`.
  Use it consistently.

### L6. README drift
- **Where:** `README.md:66,135`; `app/config.mjs:20,27`
- **Evidence (verified):** README says port 8787 (default is 8788) and a 10-minute watchdog (default is 4).

### L7. `publicJson` cache is FIFO, not LRU
- **Where:** `app/jobs.mjs:214-227`
- **Evidence (verified):** eviction takes the oldest inserted key even when it is the hottest. Make it LRU.

### L8. Dead defaults and config
- **Where:** `app/jobs.mjs:195`; `app/config.mjs:26,31`
- **Evidence (verified):** `config.SAVE_MS ?? 300` can never fall back (SAVE_MS is always set); `CONCURRENCY` and
  `ENFORCE_LEDGER` are defined and never read.

### L9. `summary.planner` is overwritten each attempt
- **Where:** `engine/ai/pipeline.mjs:164`
- **Evidence (verified):** only the last attempt's error counts survive, losing the first-attempt quality signal that
  `eval` exists to measure. Keep an array.

---

## 5. Performance

### P1. `live.json` is quadratic
- **Where:** `engine/ai/live.mjs:295,303,543-559`; `app/jobs.mjs:446-465,422`
- **Evidence (verified):** every publish rewrites all segments (each with full `html` + timeline), and every watcher
  re-reads and re-parses the whole file. O(n²) bytes over a lesson.
- **Fix:** metadata-only `live.json` (`{status, built, total}`) and serve `seg/<k>.json` individually (they already
  exist), or append NDJSON.

### P2. `applyPace` recomputes the same frame loudness ~13 times
- **Where:** `engine/build.mjs:142-186`
- **Evidence (verified):** each candidate 10 ms frame checks 13 neighbours, each looping 240 samples; `mapTime` is
  O(cuts) per word.
- **Fix:** precompute one RMS array for the PCM; binary-search cumulative cuts in `mapTime`. Expect 5–10× on builds.

### P3. Pure renders repeat during validation
- **Where:** `engine/plan/validate.mjs:113-117,181`; `engine/plan/components.mjs:1061`; `engine/plan/fix.mjs:782-795`
- **Evidence (verified):** `words()`/`tex()` (full KaTeX) run per text/math field on every settle round; `partNames`
  re-renders each component every round, and compile renders again. `titration_curve` alone does ~10k bisection
  evaluations per render (`components.mjs:719-732`).
- **Fix:** memoize `words`, `tex` and component `render(type, params)` by their inputs.

### P4. `effectiveStyle` clones a large object on every call
- **Where:** `engine/plan/schema.mjs:70-78`
- **Evidence (verified):** called from `lessonContext` on every validation round. Memoize by `(name, recap, pauses)`.

### P5. `evalExpr`'s compiled cache never evicts
- **Where:** `engine/plan/components.mjs:997-1003`
- **Evidence (verified):** a `Map` keyed by model-provided expression strings, in a process (the web server) that lives
  for weeks. Cap it (LRU) or clear per request.

### P6. Status pushes aggregate the whole usage history
- **Where:** `app/jobs.mjs:230-241,273-306`; `app/db.mjs:214-228`; `app/ledger.mjs:37-38`
- **Evidence (verified):** every debounced announce runs the lifetime `SUM(CASE…)` over a user's `usage_events` and a
  `SUM` over all ledger entries.
- **Fix:** daily rollup table or retention, plus a short status memo.

### P7. Resume rewrites the whole job blob every 2 s
- **Where:** `app/routes/lessons.mjs:100-102`; `app/jobs.mjs:181-195`
- **Evidence (verified):** every playback resume update serializes and upserts the entire job JSON.
- **Fix:** keep `resume` in its own small row/file.

### P8. Client: every SSE event re-serializes and redraws the library
- **Where:** `app/public/js/store.js:45-51`; `app/public/js/home.js:70-78`; `app/public/js/lesson.js:272-303`
- **Evidence (verified):** `JSON.stringify(store.jobs)` per event; all upload cards rebuilt; the lesson top bar rebuilt
  on every job event.
- **Fix:** compare per-job `rev`; keyed DOM updates.

### P9. Learner queried repeatedly per request
- **Where:** `app/routes/learning.mjs:266-277`; `app/learner.mjs:290-296,326,338,369,508`
- **Evidence (verified):** one `GET /api/review` calls `states(uid)` 5+ times and runs a sources query per concept.
- **Fix:** load states once; batch the sources query.

### P10. One CPU lane shared by MP4 renders and board snapshots
- **Where:** `app/jobs.mjs:197-200`
- **Evidence (verified):** `cpu.limit = 1`; a multi-minute render blocks snapshots for every other lesson.
- **Fix:** separate render and snapshot lanes, or allow 2.

### P11. `gzipSync` on the request path
- **Where:** `app/http.mjs:51`
- **Evidence (verified):** synchronous gzip for every JSON payload ≥1 KB, including the full library payload per SSE
  connection. Use async gzip or cache the compressed library by rev.

### P12. Ink is O(n²) per stroke; precise erasing samples every 2 px
- **Where:** `app/public/js/board.js:213-217,296`; `app/public/js/ink-erase.js:47-58`
- **Evidence (verified):** `strokePath` recomputes the whole stroke outline on every pointermove; `getScreenCTM` per
  sample; `sweepTouchesPath` calls `getPointAtLength` every 2 px.
- **Fix:** cache the CTM per gesture, redraw incrementally or throttle to rAF; sweep the source polyline instead of
  re-sampling the path.

### P13. `targets()` walks and measures the DOM per mark/loop
- **Where:** `app/public/js/board.js:49-63,322,426`
- **Evidence (verified):** called for each tutor tag and each loop. Cache by board id + mutation counter.

### P14. All jobs live in memory forever
- **Where:** `app/jobs.mjs:119-179`
- **Evidence (verified):** every job's full JSON is kept in a `Map` with no eviction. Keep metadata only, load lesson
  payloads on demand if the deployment grows.

### P15. Plan + solved files re-read per tutor turn
- **Where:** `engine/ai/tutor.mjs:359-369`; `app/jobs.mjs:993-1006`
- **Evidence (verified):** synchronous disk reads on every turn. Cache by path + mtime.

---

## 6. Model cost

### C1. Agreement is the default solver mode
- **Where:** `engine/ai/solve.mjs:329,415-430`
- **Evidence (verified):** default `mode='agree'` runs two full solves per question (plus escalation on disagreement).
  `adaptive` already exists and is measurable with `eval`.
- **Bug in adaptive:** it counts calls, not solves (`:417`), so a solve that used `run_python` rounds always triggers
  the second solve. Count `tried` entries.
- **Expected impact:** the largest recurring spend; a large fraction of solver cost saved on keyless questions.

### C2. Prefetch fires on any touch of a question card
- **Where:** `app/public/js/home.js:243-244`; `app/jobs.mjs:828-879`
- **Evidence (verified):** `pointerdown`/`focusin` on the whole article starts a paid solve; scrolling that grazes a
  card counts. Caps are 15 per upload and 2×parallel globally, but the trigger is far too eager.
- **Fix:** prefetch only when the question is opened or Start is pressed; debounce.

### C3. Whole-plan repairs resend the whole conversation
- **Where:** `engine/ai/pipeline.mjs:132-169`
- **Evidence (verified):** each retry appends the previous plan and report to `pm`, paying the full planner prompt
  again (10–19k tokens by the project's own notes). `live.mjs` already does one-board repairs with `BOARD_SYSTEM`
  (~2–3k). Reuse that path in `generate()`.

### C4. The question bank grows without bound and is scanned whole
- **Where:** `app/db.mjs:195-207,399-410,412-440`
- **Evidence (verified):** `randomBytes(8)` ids mean identical templates are inserted repeatedly; `findTemplatesAll`
  loads every row and filters in JS.
- **Fix:** hash the template for the id (or add a unique index); filter by level/concept in SQL. This is the lever that
  makes quiz/review unit economics improve over time.

### C5. Plan-cache reuse narrates for free
- **Where:** `app/jobs.mjs:662-681`
- **Evidence (verified):** on a plan hit, `ref` is null, no cost is applied, and TTS still runs. Changing voice or speed
  gives unlimited narration (real GPU/API spend).
- **Fix:** charge narration (a credit or the daily cap) on that path.

### C6. Tutor history keeps 12 full assistant turns
- **Where:** `engine/ai/tutor.mjs:336`
- **Evidence (verified):** the record is cached, history is not. Clip older assistant turns to their first sentence.

---

## 7. Less code

Repeated patterns in production code (counts from search):

| Pattern | Copies | Examples |
|---|---|---|
| Leading-question-number regex | 7 | `extract.mjs`, `question-board.mjs`, `dom.js`, `sheets.js` |
| Option-label regex | 4 | same files |
| `ABCDEFGH` option letters | 17 | almost every option-touching file |
| `writeAtomic` | 4 | `state.mjs`, `live.mjs`, `solve.mjs`, `provider.mjs` |
| `serially` | 2 | `routes/tutor.mjs`, `routes/lessons.mjs` |
| `readJson` | 2 | `http.mjs`, `routes/learning.mjs` (the copy throws a status-less error → 500) |
| `safeJsonParse` / `safeParse` | 9 | `db.mjs`, `learner.mjs`, `jobs.mjs`, … |
| Unit normalization | 2 different implementations | `solve.mjs:74` vs `quiz.mjs:417` |

Beyond the table:

- **R1. `STEPS` and `EXPECTED` are duplicated across the wire.** `app/state.mjs:7-10` and
  `app/public/js/lesson.js:13-16` hold the same five stage labels; `{teach:9, explain:6, quick:4}` appears in both
  `state.mjs:10` and `lesson.js:434`. One source of truth.
- **R2. Pricing exists twice.** `app/plans.mjs` has no prices; `app/public/js/sheets.js:242-246` invents `$12`/`$29`.
  Move prices to the server plan objects.
- **R3. The same normalization is written in several client files.** `normalizeReadiness` (`cheat.js:56`),
  `readinessCard` (`review.js:33`), account fallbacks (`sheets.js:284-293`). Pin one canonical API shape.
- **R4. `filesFor` (sync) is dead.** `engine/ai/provider.mjs:547` has no callers; `filesForAsync` is used.
- **R5. Dead config.** `CONCURRENCY`, `ENFORCE_LEDGER` (`app/config.mjs:26,31`).
- **R6. Sync session helpers** `loadSession`/`saveSession` (`engine/ai/tutor.mjs:296-303`) duplicate the async pair;
  check the CLI and delete if unused.
- **R7. Two lesson writers.** `pipeline.generate` and `live.liveLesson` duplicate the orchestration around the same
  validator/fixer. Converge on one core with a streaming adapter.
- **R8. Three "say it aloud" implementations.** The reader prompt rules (`extract.mjs:40-45`), deterministic
  `synthesizeReading` (`question-board.mjs:206-296`) and `fix.mjs`'s `speakFormulas`/`speakSymbols`. They will drift.
- **R9. `fix.mjs` is keyed on human-readable error strings.** `fixBoard` (`engine/plan/fix.mjs:641-739`) matches
  validator messages with regexes; any wording change silently disables a fix. Give errors stable codes.
- **R10. God modules.** `app/jobs.mjs` (1,093 lines) and `engine/plan/fix.mjs` (830) mix many responsibilities;
  split when next touched.

---

## 8. Performative / "why is this here?"

- **PF1. `savedUsd` is invented.** `app/db.mjs:221` prices cached lessons at a flat `$0.02` and bank hits at `$0.003`,
  then `sheets.js:331` shows it as "$ saved". Compute actual avoided cost or label it an estimate.
- **PF2. Progress percentages are guesses.** `app/state.mjs:7-10` hard-codes stage percentages and expected board
  counts; the UI presents them as progress. Harmless, but decoration, and duplicated on the client.
- **PF3. Exam-readiness weights are arbitrary.** `app/learner.mjs:353-365` (`0.25 + 0.75c`, secure floored at 0.85).
  Reasonable heuristic, but "Exam Readiness 78%" reads as measured. Label it an estimate or calibrate it.
- **PF4. `plannerSystem`'s `listed` check.** `engine/ai/prompts.mjs:80` regexes its own generated guide to decide
  whether to append a role list; a reworded guide silently duplicates lines. Build the list explicitly.
- **PF5. The `examReadiness` single-job branch.** `app/learner.mjs:345-350` is only reachable from the cheat sheet;
  the review path always passes an array. Easy to mistake for general logic.
- **PF6. `publicJson`'s `500` magic number.** `app/jobs.mjs:224`: an undocumented FIFO cache.
- **PF7. `mistakeRadar`'s regex classifier.** `app/learner.mjs:208-227`: an "mL" mention always classifies as Unit
  Conversion. Fine as UI, but it is a heuristic, not a diagnosis.

---

## 9. Questioned and cleared

These looked suspicious in the line-by-line pass and are actually fine (documented so they are not "fixed" later):

- **Compound units are mostly handled.** Ran the parser: `m/s`, `kJ/mol`, `mol/L`, `g/cm^3`, `s^-1`, `kg m s^-2` all
  parse. Only `°`/parenthesized compounds fail (L4).
- **`questionBoard` normalize-then-return is not a stale-board bug.** The draft holds the same board object, so
  `normalize(draft)` mutates the returned board in place (`question-board.mjs:371-378`).
- **SSE hub design is sound:** heartbeat, per-user cap, backpressure eviction, one serialization per broadcast.
- **Auth primitives are sound:** scrypt with per-user salt, `timingSafeEqual`, HttpOnly/SameSite=Lax session cookie,
  session revocation when the owner password changes. The weak spot is the proxy header (M7), not the crypto.
- **The Python sandbox is real:** the boundary is bwrap/container namespaces and rlimits; `screenPython` is only
  defense in depth. The supervisor kills process groups on timeout and the container caps memory.
- **Capped model answers are never trusted:** `pipeline`, `solve`, `live`, `quiz` and `change` check `capHit` before
  parsing.
- **The shared-solution fingerprint is well designed:** exact key + OCR-tolerant loose key + ordered LCS with
  meaning-word protection.
- **Streamed lesson parsing** handles both JSON Lines and one object with `boards: [...]`; only balanced objects are parsed.
- **`serveFile`** handles HEAD, ETag/304, byte ranges and suffix ranges correctly.
- **Coalesced atomic saves** are correct under concurrency (per-key serialization, "again" flag, atomic rename).

---

## 10. Suggested order of work

1. **Immediately:** B1 (deploy), H1 (XSS), H3 (crash), H4 (aligner), M1 (busy leak).
2. **Trust/privacy:** H2 (deletion), M2 (plan switch default off), M7 (proxy header).
3. **Cost:** C1 (adaptive default + call-count fix), C2 (prefetch gating), C3 (board-level repairs), C5 (charge
   re-narration), C4 (bank dedupe).
4. **Performance:** P1 (live.json), P6/P7 (usage rollup + resume row), P2 (pacing), P8 (client keyed updates), P3/P4
   (memoized renders).
5. **Cleanup:** the section-7 table, then `fix.mjs` error codes and the two-writer convergence.

---

## Appendix: verification notes

- `grep -n 'runPython' deploy/vps.sh engine/ai/python.mjs` → deploy imports `runPython`; the module exports only
  `runPythonAsync`.
- Ran the quiz unit tokenizer: `m/s -> {"m":1,"s":-1}`, `kJ/mol -> {"kJ":1,"mol":-1}`, `J/(g·°C) -> null`.
- Ran the `openai:` endpoint builder with no URL → `TypeError: Cannot read properties of undefined (reading 'replace')`.
- Confirmed `path.startsWith(ROOT)` in `engine/render.mjs:21` accepts sibling-prefix paths by inspection.
- Searched for pruning of `usage_events` → none.
- Searched for callers of `filesFor(` → none.
- Searched for uses of `CONCURRENCY`/`ENFORCE_LEDGER` → definitions only.
