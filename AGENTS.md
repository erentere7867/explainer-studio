# Explainer Studio: how to work here

Every agent reads this file first. Then read only the part of [docs/agents/map.md](docs/agents/map.md) for the area
you work in. If you were given a goal rather than one precise edit, you are the orchestrator: follow
[docs/agents/factory.md](docs/agents/factory.md).

## What we are building

A STEM study app students pay a subscription for, used mostly on an iPad or a phone. A student asks a question or
names a topic and gets a lesson that builds itself live on a board, with narration, verified numbers and a tutor that
sees the board. Around it are courses, exams, practice, review and a study assistant.

What matters, in order:
1. **Fast.** The first board shows in seconds and the app reacts instantly.
2. **Cheap to run.** Every model call costs money. Fewer calls, fewer tokens and more caching mean more usage per
   subscriber.
3. **Correct and useful.** Numbers are computed and verified, never guessed. The AI helps; it doesn't pad.
4. **Polished.** Calm, dark and touch-first. It should look designed, not generated.

## How to write code here

- **Make it better, not just different.** Bring your best knowledge to the task. A 10x or 100x improvement beats 10%.
  If the part you're working on is weak, replace it rather than patching it. Anything can be rewritten.
- **Fix causes, not symptoms.** No band-aids, special cases or retries that hide a bug. Find out why it fails and fix
  that.
- **Smaller is better.** Every line must earn its place. Don't write logic you don't need right now. When you see dead
  code, duplicated logic or bloat in the area you're touching, delete it.
- **One home per idea.** Before writing a helper, search for one that exists (`grep`). Never write the same logic
  twice; extend or reuse the existing module.
- **Modular.** A module does one thing behind a small interface. Keep the existing seams: route factories, views,
  engine stages (see the map).
- **Fast by default.** No extra round trips, no blocking work on the request path, no work repeated on every render or
  request. Stream when you can. Cache when the result is stable.
- **Match the code around you:** ES modules, 2-space indent, single quotes, semicolons, lines up to ~120. Plain
  JavaScript, no frameworks, no build step, no TypeScript.
- **Comments say why**, in short plain sentences. Text that students see is sentence case, friendly and free of jargon.
- **No new dependencies** unless the task needs one and nothing in the repo does the job. Pin exact versions.

## Hard rules

1. **Spend money only to measure, and as little as possible.** `npm test` is free and is the test you always run.
   A paid run is allowed only to show that a change to model use or lesson quality is cheaper or better than before.
   Run it as a before/after pair on the same 1–2 cases with `bench/run.mjs` (see the map, "Measuring with the real
   model"). Use the app's default model (DeepSeek Flash) at each stage's default effort, and never override the model
   or effort settings. Stay under $0.05 per goal unless the owner says otherwise. Never run `evals/` or any other paid
   API.
2. **Never touch** `.env*` (a paid run reads it in place, see the map; never copy, print or commit it), `app-data/`, `out/`, `cache/` or `lessons/*/solved/`, or any process you didn't start. The
   live app runs on port 8788 from `/home/ubuntu/explainer-studio`: never stop it, restart it, or change that
   checkout's branch. Work in your own worktree.
3. **Prove it.** Run `bash scripts/factory/gate.sh` and make it pass before you hand work back. A behaviour change in
   server or engine code comes with a check in its self-test (see the map). To see the UI, run the stub app (map,
   "Trying it").
4. **Keep the map true.** If you add, move or delete a module, or change how an area works, update that area's section
   of `docs/agents/map.md` in the same change. Write what is true now; no history.

## Git

- Branch `factory/<goal-slug>/<track>` for factory work, otherwise `fix/<slug>` or `feat/<slug>`.
- Commit subject: one plain sentence saying what changed, under 80 characters. The body says why.
- PR body: what changed and why, how it was tested, and what got deleted.
