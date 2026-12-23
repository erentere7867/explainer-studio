# Grademaxx: how to work here

Every agent reads this file first. Then read only the part of [docs/agents/map.md](docs/agents/map.md) for the area
you work in, and [docs/agents/standards.md](docs/agents/standards.md) when you write UI, student-facing text or
review code.

**You do the work yourself**, whether it's one edit or a whole goal: plan it, code it, test it, in this session. Work
in your own worktree on a branch, make the gate pass and open a PR; merge and deploy when the owner says so.

The factory (one agent delegating to many) is a separate mode. Use it only if the owner asks for the factory, or
`GEMINI.md` sends you there; then follow [docs/agents/factory.md](docs/agents/factory.md). Otherwise don't read it.

## What we are building

A STEM study app students pay a subscription for, used mostly on an iPad or a phone. Every topic
has one narrated, animated lesson, made once by an agent that takes its time, with verified numbers and a tutor that
sees what is on the screen. Around it are courses, exams, practice, a study plan and a tutor that remembers.

What matters, in order:
1. **Fast.** The app reacts instantly, and a lesson is there when it is opened, because it was made before.
2. **Cheap to run.** Every model call costs money. Fewer calls, fewer tokens and more caching mean more usage per
   subscriber.
3. **Correct and useful.** Numbers are computed and verified, never guessed. The AI helps; it doesn't pad.
4. **Polished.** Calm, dark and touch-first. It should look designed, not generated.

## How to write code here

The best code is the code never written. Solve the whole problem with the least code, and leave the repo smaller and
cleaner than you found it.

**Before you write.** Read the task and the code it touches. List every place the change must reach: callers, tests,
fixtures, config, exports. State your assumptions. If something is unclear or two readings are possible, ask
whoever gave you the task instead of guessing. Turn the task into checks: each step of your plan ends with
"→ verify: <how you'll know it works>".

**The smallest complete change.** Take the first option that fully works:
1. Does it need to exist? Skip features, options and flexibility nobody asked for.
2. Already in this codebase (a helper, module, pattern)? Use it the way the surrounding code does.
3. The standard library, Node or the browser? Use it.
4. An installed dependency? Use it. Never add a dependency for a few lines.
5. Can it be one line a reader gets at a glance? One line.
6. Otherwise: the minimum code that works.

Be lazy about the solution, never about the change: finish every caller, test and fixture it touches. No
abstraction, wrapper, option, config or "for later" code nobody asked for. Deletion beats addition.

**Bold where it counts.** If the part you're working on is weak, replace it rather than patch around it: a 10x or 100x
improvement beats 10%, and anything can be rewritten. Fix causes, not symptoms: before editing a function, grep every
caller, then fix the root cause once in the shared code. No band-aids, special cases or retries that hide a bug.

**Surgical.** Every changed line traces to the task. Don't reformat, rename or "improve" code next to your change.

**No dead code in the repo.** Delete whatever your change makes unused, and dead code in the files you touch. Dead
code you notice elsewhere goes in your report with its file:line, so it gets removed by its own change.

**Never cut:** validation at trust boundaries, error handling that prevents data loss, security, accessibility,
anything the task asked for.

**Finish properly.** New non-trivial logic (a branch, a loop, a parser, money or security) gets one small check in the
matching test. A shortcut with a known limit gets a comment: `shortcut: <the limit>, <when to upgrade>`. End your
reply with one or two lines: what you skipped or didn't check, and any risk.

**Keep it fast and modular.** No extra round trips or blocking work on the request path; stream when you can, cache
what's stable. One module does one thing behind a small interface; keep the existing seams (see the map). Plain
JavaScript ES modules, no frameworks, no build step.

## Hard rules

1. **Spend money only to measure, and as little as possible.** `npm test` is free and is the test you always run.
   A paid run is allowed only to show that a change to model use or lesson quality is cheaper or better than before:
   a before/after pair on the same 1–2 cases with `bench/run.mjs` (map, "Measuring with the real model"), on the app's
   default model and efforts, under $0.05 per goal unless the owner says otherwise.
2. **Never touch** `.env*` (a paid run reads it in place; never copy, print or commit it), `lessons/*/solved/`, or
   any process that isn't this app's (the VPS is shared with other services).
3. **The app on port 8788 is a test instance, not production yet.** Use it, sign in, stop or restart it
   (`bash scripts/factory/deploy.sh --restart`), and read or change its data in `app-data/`, `out/` and `cache/`
   (never commit those). Lessons it builds call DeepSeek and cost money, so rule 1 applies. Its checkout,
   `/home/ubuntu/explainer-studio`, stays on `main` and is the base other agents share: edit code in your own
   worktree.
4. **Prove it.** Run `bash scripts/factory/gate.sh` and make it pass before you hand work back. To see the UI, run the
   stub app (map, "Trying it").
5. **Keep the map true.** If you add, move or delete a module, or change how an area works, update that area's section
   of `docs/agents/map.md` in the same change. Write what is true now; no history.

## Saving context

Long output costs tokens on every later turn. When the context-mode tools are available (`ctx_execute`, `ctx_search`,
`ctx_batch`), run test suites, logs, diffs and big file reads through them and print only what you need.

## Git

- Branch `factory/<goal-slug>/<track>` for factory work, otherwise `fix/<slug>` or `feat/<slug>`.
- Commit subject: one plain sentence saying what changed, under 80 characters. The body says why.
- PR body: what changed and why, how it was tested, and what got deleted.
