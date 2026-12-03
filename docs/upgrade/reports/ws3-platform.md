# WS3 · platform — report

Branch `upgrade/ws3-platform` (on `f9b4861`). No paid calls: everything below ran on the stub engine,
`replay:` providers built from recorded answers (`out/dev-live/q01/ai`, a hand-written `extract-N.txt`) and
`APP_TTS_MODEL=fake`. Cost of this workstream: **$0.00**.

## What changed, and why

**1. Events, not log scraping.** `runCli` now reads stdout and stderr separately (a shared buffer could splice a
stderr chunk into a stdout line), and a lesson's state comes only from `@@event` lines, through one pure function,
`applyEvent` (`app/state.mjs`): `step` (the engine's stage) and `stage` (its label), progress (monotonic; 100 only when
the server sees a clean exit after `done`), `built`/`total` from `board`, the answer from `solved`, `usage` (calls,
tokens, dollars, dollars per stage) summed from `cost`, a timeline (seconds since the lesson started: each stage,
`first board`, `solved`, `solved ahead`, `done`) and `end` (`done`/`failed`). A step succeeds only when the process
exits 0 *and* said `done`; a failure's message is the `failed` event's, else the last stderr line. The `STAGES` table
and the `board N ready` / `plan accepted` regexes are gone. Human log lines go to `jobs/<id>/logs/<part>.log`
(they were in `job.json`, capped at 400 lines; old ones are moved there at start).

`engine/cli.mjs` (the only engine file touched) says how each command went: `live` (stage `solving` at the start,
`checking` around the board check), `generate` (now solves first into the cache, then writes from it, so the events say
when writing starts — `solving` → `solved` → `writing` → `done`/`failed`; it exits 1 when a lesson is rejected),
`build`/`check`/`render` (`recording`, `checking`, `done` with boards and seconds, `failed` on any error, the TTS cost)
and the new `solve`. After a run it adds, from the summaries, the `cost`/`solved`/`done`/`failed` events **of any type
the libraries did not send themselves** (it watches the event sink), so when WS1's `live.mjs` emits its own, nothing is
counted twice. The question-set loading and solution dirs are shared by `live`, `generate` and `solve`, so a solve
ahead is stored under exactly the cache key the lesson looks for.

**2. Server-Sent Events.** `GET /api/events`: the whole library once (`library`), then `job` (the public job JSON: no
log, no ledger refs; cached per job until it changes), `removed`, `status` (credits, running, queued), `ping` every
20 s. Changes within 50 ms go out together. `/lesson/<job>/<part>/live.events?from=k`: the segments the page lacks
(`id:` = k, so a browser reconnect resumes with `Last-Event-ID`), then `status`; each `board` event triggers one read
of the feed (`liveFeed`) for every page watching that lesson (a feed still behind the event is read again 100 ms later);
a finished lesson's stream ends, and a lesson the engine left without saying so (crash, watchdog) is reported failed.
Headers `text/event-stream`, `Cache-Control: no-store, no-transform`, `X-Accel-Buffering: no`; Nagle off, no socket
timeout (a stream stayed open 380 s, past Node's 5-minute request timeout); a page that stops reading is dropped at
8 MB buffered; listeners and ping timers go on `close`. Clients: `store.js` keeps the library from the stream (the
newest copy of a job by `rev` wins, so a stream message and a request response can cross), closes it in hidden tabs
(browsers allow ~6 connections per host on HTTP/1.1) and resyncs when shown; `runtime.js` takes boards from the stream
one at a time in order. Both fall back to the old polling when the stream is refused, fails before it ever delivered,
fails three times running, or is silent past 45 s (a buffering proxy). Actions (start, rename) take the job from their
own response instead of a full `GET /api/jobs`.

**3. Prefetch solving.** `node engine/cli.mjs solve lessons/<x> --only qNN`; `POST /api/jobs/<id>/questions/<qid>/prefetch`
answers `started | running | done | failed | lesson | cached | busy | limit`. Once per (job, question) (concurrent
requests dedupe), 3 at once per upload and 6 across the server, 15 per upload in all; skipped when a lesson exists or a
solution is already kept. Free for the student; booked as the server's own `spend` against the daily cap
(`APP_DAILY_CREDITS`, `ledger.spend`), undone when the solve turned out to be cached. A lesson (live or whole) that
starts while its question is being solved ahead waits for it, showing "Solving it with code", then finds the answer in
the cache (`agreement: cached`, no solver call). `home.js`: a pointer-down or focus anywhere on a question card except
its Start button (one line plus an import).

**4. Nothing blocking on request paths.** `job.json`: coalesced (`APP_SAVE_MS`, 300 ms; at once for status and credit
changes), never overlapping, atomic (temp file + rename), flushed synchronously on SIGTERM/SIGINT; 2–6× smaller without
logs (e.g. 21.1 KB → 3.3 KB). A lesson's boards and length are read once when it finishes (startup back-fills old ones
in the background), not in `GET /api/jobs`, which now serializes cached strings only. Pages, `live.html`, app files,
assets, audio and video are streamed after an async `stat`; uploads, the cached-lesson copy, a re-narration's copies,
`DELETE`'s removal, ink (serialized per file, so overlapping saves keep both boards), changes and the login page are
async. Watchdog: an engine process (lesson, solve ahead or MP4) with no line at all for `APP_WATCHDOG_MINUTES` (10)
gets SIGTERM, then SIGKILL; its lesson fails ("stopped: nothing happened for 10 minutes") and is refunded.

**5. Restarts and instances.** At start, lessons and MP4s that were running are failed and refunded (as before),
solves ahead that were running are marked failed, a solution file of those questions that does not parse (a write cut
off) is removed, stray temp files go, and the fixes are written at once. On SIGTERM the server kills its engine
processes (before, they ran on, orphaned, spending). Instances on another `APP_DATA` share `out/` with the main one:
they now name their output folders `<hash of APP_DATA>-job-…` (`EXPLAINER_OUT_PREFIX` for the CLI), so a test instance
holding a copied job can neither overwrite nor `DELETE` the main instance's pages; the default `app-data` keeps today's
names and the legacy fallbacks.

Also fixed on the way: `player.play()` before the first board arrived did nothing, so a new live lesson could stay
paused (a race the faster stream made common: measured, play came 22 ms before the first board); now it plays when the
board comes. The build steps on the lesson card follow the engine's stages (`lesson.step`) instead of progress numbers.

## Before / after

Measured in Chromium (`docs/upgrade/reports/ws3-measure.mjs`) on the same stub lesson (the 7 boards and audio of a
recorded live lesson, one board every 3 s after a 6 s solve), "before" being `f9b4861` with the stub as its CLI.

| | before | after |
|---|---|---|
| polling requests while a lesson builds | 30 in 27.5 s = **65/min** (14 `GET /api/jobs` + 16 `live.json`) | **0** (one library stream, one lesson stream, a ping per 20 s on each) |
| all requests while it builds (assets, resume beacons, tutor) | 63 = 138/min | 35 = 77/min |
| board published → in the player | 22–1459 ms, mean **748 ms** | 4–15 ms, mean **8 ms** (first board 310–350 ms: the lesson view loads the live page when the library hears of it) |
| upload changed on another device → on screen | next poll: up to 15 s idle, 2 s busy | **95–128 ms**, no request |
| streams refused (`FALLBACK=404`) / failing (`abort`) | — | falls back to polling: 13 + 16 polls, boards 10–1500 ms late, as before |
| `job.json` writes per 7-board lesson | 14, sync, in place, with the log | 12, async, atomic, without it |

Time from "Start" to the solution, with the solve ahead:

- Real engine, replay providers (docker sandbox): solved ahead in 0.8–1.7 s; the lesson then found it (`reusing the
  solution from before (no solver call)`, `agreement: cached`, calls: board + planner only). The live run's own
  `solved` mark: 0.5 s without the solve ahead, 0 s with it. With DeepSeek's measured solve (20–75 s, PLAN §1) that
  whole wait moves before the press whenever the question was open that long.
- Stub, 6 s solve, the student reads the question 8 s before Start: first lesson board **6.1 s** after Start instead of
  **12.1 s** (question board 3.5 s either way).
- Worst case, Start 0.2 s after opening: the lesson waits for the solve already under way, so its question board comes
  at 9.4 s instead of 3.4 s (the lesson boards at 12.1 s either way). See risks.

## Tests added (`npm test`, all pass)

`app/selftest.mjs`, 11 new checks: event lines round-trip and log lines are not events; a realistic event sequence →
step, label, monotonic progress, built/total, answer, usage per stage, timeline, end; coalesced saves (50 saves → one
write, a change during a write → exactly one more, the last state lands, no temp file); the ledger's server spend
against the daily cap and its undo; the real CLI's `solve` (from the shared cache: `stage, solved(cached), done`, exit 0;
a failing solve: `failed`, exit 1) and `check` of a missing part (`failed`); then a server on the stub engine:
library stream headers and snapshot; three concurrent prefetches → one solve; the lesson started meanwhile waits for it
(trace order) and makes no solver call; library stream shows solving → writing → checking → done with boards, length,
usage and timeline; lesson stream delivers boards 0–3 in order, within 1 s of publishing (measured 2–6 ms), then ends;
reconnects with `Last-Event-ID: 1` and `from=3`; a second tab coming and going; a lesson failing after one board (kept
playable, error shown, refunded, stream says failed); the watchdog (silent engine stopped, failed, refunded); `job.json`
on disk equal to what the page saw; a restart during a running lesson and solve ahead (both failed, lesson refunded,
engine processes gone, a cut-off solution file removed, good ones kept).

Browser (Chromium, `ws3-measure.mjs`, screenshots looked at): sign in, upload a text question with two questions, open
q01, start it; boards arrive over `live.events` and play; at home a rename from another client appears with no
request; the same with both streams refused or failing; and the real engine with replay providers end to end (solve
ahead, a 13-board teach lesson, thumbnails from the board check).

## Risks

1. **The wait for a solve ahead delays the question board** when Start is pressed right after opening (above). The
   right fix is in the solver (WS2, `pipeline.mjs`): a solve under way for a cache key leaves a lock next to its cache
   file and a second process waits for that file instead of solving; then the server can start the lesson at once and
   drop its own wait (`solvedAhead` in `server.mjs`). Pressing Start without opening the question does not solve ahead.
2. **Until WS1's `live.mjs` emits `board` events, a streamed lesson on the real engine plays only once it is done**
   (the CLI can only say `solving`, `checking`, `done`). With the stub, which follows the contract, boards stream. If
   WS1's `board` event comes before `live.json` is written, the server reads it again for up to 2 s. If WS1 emits `cost`
   for some calls but not all, the CLI will not fill in the rest (it suppresses per type).
3. **Output folder names of non-default instances changed** (`<hash>-job-…`): a job copied into a test `APP_DATA`
   finds its pages only if its `out/` folders are copied with that prefix.
4. **HTTP/1.1 connection limit**: each visible tab holds one stream (two while a lesson is written); hidden tabs hold
   none. Several visible windows of the app on one host over HTTP/1.1 could still exhaust it; HTTP/2 at the proxy
   removes the limit.
5. **Shared TTS cache** (`cache/tts`, every instance and lesson process): `engine/tts.mjs` writes clips in place, so two
   processes narrating the same sentence at the same moment could read half a clip. Not my file: a temp file + rename
   there fixes it.
6. The watchdog's 10 minutes assume no engine step is silent that long; the longest silent step seen is the MP4 encode
   at the end of `render`.
7. While measuring, one run of my script hit port 8814 (WS4's test server, `APP_DATA=/tmp/ws4-data`, replay providers,
   no cost) and left a text upload there ("1. A reaction occurs in a bomb calorimeter…"); it can be deleted.

## What is left, and why

- The quiz route's Python runs synchronously inside `engine/ai/quiz.mjs` (`runPython`), WS4's file; the route already
  awaits `makeRound`, so moving that call to `runPythonAsync` needs nothing here. The tutor's session files are read and
  written synchronously by `engine/ai/tutor.mjs` (WS4) too.
- MP4 progress is now only queued / running / done / failed (frame counts were log lines; nothing in the app showed them).
- The lesson view loads the live page when the library hears of the first board (~300 ms); loading it at once would
  bring the first board to ~10 ms but shows an empty board instead of the progress card: a WS6 decision.

## Reproduce

```bash
npm test                                                     # everything, including the platform checks above
# the app on the stub engine, boards of a recorded lesson every 3 s (any built live lesson's folder works):
PORT=8813 APP_DATA=/tmp/ws3-data APP_ENGINE=app/stub-engine.mjs STUB_LESSON=<out/.../q01-quick> STUB_STEP_MS=3000 \
  STUB_SOLVE_MS=6000 APP_READ_LLM=replay:<dir with extract-N.txt> APP_TTS_MODEL=fake node --env-file=.env app/server.mjs
BASE=http://127.0.0.1:8813 PW=<password> UPLOAD=<text file with two questions> CHROMIUM_PATH=/usr/local/bin/chromium \
  READ_MS=8000 node docs/upgrade/reports/ws3-measure.mjs   # also OPEN=0, FALLBACK=404|abort
# the real engine, no model calls: APP_SOLVER/APP_PLANNER/APP_BOARD_LLM/APP_READ_LLM=replay:<dir with solver-1, board-1,
# planner-1 and extract-N .txt>, REPLAY_DELAY=20, without APP_ENGINE (lesson logs in /tmp/ws3-data/jobs/<id>/logs/)
```
