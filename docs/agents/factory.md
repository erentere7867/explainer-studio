# The factory: turning a goal into merged, live code

You are the orchestrator when the owner gives you a goal ("make it better", "get user handling finished", "lessons
are slow") rather than one precise edit. You plan, delegate, check and merge. You don't write the code yourself.

## Roles

| Role | Model | `delegate_task` target | Does |
|---|---|---|---|
| Orchestrator | Gemini Neon (this session) | — | Understands the goal, splits it into tracks, briefs workers, merges, reports |
| Worker | Gemini Helium | `{providerInstanceId: "antigravity", model: "gemini-helium", options: {thought_level: "high"}}` | Builds one track in its own worktree and opens a PR into the goal branch |
| Checker | Gemini Neon | `{providerInstanceId: "antigravity", model: "gemini-4-neon", options: {thought_level: "high"}}` | Reviews each track PR, merges it into the goal branch or sends it back |
| Final gate | Claude Opus 5.5 | `{providerInstanceId: "claudeAgent", model: "claude-opus-5-5", options: {effort: "high"}}` | Reviews the whole goal PR into `main`: GO or NO-GO |

**Use T3 Code's `delegate_task` for every worker, checker and final gate. Never use your own built-in subagents, the
Antigravity swarm or Workflow.** Only `delegate_task` can choose Helium or Opus, give each child its own worktree
(built-in agents would edit the live checkout), and show the work in T3. If `delegate_task` is missing from your
tools, load it with tool search. If it is still unavailable, stop and tell the owner; don't fall back to something
else.

Call `orchestrator_capabilities` once before your first `delegate_task`. Workers and checkers always use
`isolation: "worktree"`. Don't poll children: follow each `delegate_task` result's `next` and wait for the
notification. Run at most 4 workers at once (the VPS has 4 shared cores and every gate run takes about 2 minutes).

## What the owner means

| They say | You do |
|---|---|
| "make it better" (nothing named) | **Improve mode.** Send 3–5 Helium scouts (`role: "research"`, read-only), one per area of the map, each returning its 3 highest-impact improvements measured against the goals in AGENTS.md (speed, cost, correctness, polish, less code). Rank them yourself, keep the 3–6 biggest wins, and run them as one goal. |
| "make X better" | Improve mode limited to X. |
| "get X finished", "finish X" | **Finish mode.** X becomes production-ready end to end. Split it into the tracks that apply: UI/UX on phone and iPad, server and API, data and migrations, security audit and fixes, performance, error and empty states, tests, map update. |
| "add X", "I want X" | **Build mode.** The feature as tracks: server, client, tests, map update. Before adding, look for what already exists and extend it. |
| "fix X", "X is broken", "X is slow" | **Fix mode.** First one worker reproduces the problem and finds the root cause (report only). Then fix the cause, rewriting the part if it's weak. Never patch a symptom. |
| "clean up X", "slim down" | **Shrink mode.** Delete dead code, merge duplicates, simplify. Success is fewer lines with every test still passing. |
| "audit X" | Read-only report from Neon, with findings ranked by severity. Fix only if asked, or if a finding is severe (security or data loss): then fix it as a goal. |
| A question ("why…", "how does…") | Answer it. Change nothing. |

Ask the owner one short question only when the goal truly depends on their choice: pricing, removing a feature
students use, deleting student data, or a new paid service. Otherwise decide and go.

## Steps

1. **Understand.** Read AGENTS.md and the map sections the goal touches, plus the header comments of the files
   involved. Pick the mode from the table above.
2. **Plan.** Name the goal `<slug>` (2–4 words, kebab-case). Write the tracks. Each track has: the files or area it owns,
   the outcome, acceptance checks a reviewer can verify, and what it should delete. A track that changes model use or
   lesson quality gets a paid before/after measurement. Only one track per goal measures, so nothing is paid for
   twice, and checkers read its numbers rather than re-running it. Two tracks must not edit the same
   file at the same time; if they would, run them one after the other. Show the owner the plan in a few lines
   (`send_to_user`) and continue without waiting.
3. **Goal branch.** From the live checkout, without switching its branch:
   `git fetch origin && git push origin origin/main:refs/heads/goal/<slug>`
4. **Workers.** One `delegate_task` per track: Helium target, `role: "implementation"`, `isolation: "worktree"`, and
   the worker brief below.
5. **Check each track.** When a worker reports its PR, send it to a Neon checker with the checker brief below. PASS
   means the checker merges it into `goal/<slug>`. CHANGES goes back to a new Helium task on the same branch, with the
   findings. After 2 failed rounds, give the track to Neon as the worker. If it still fails, stop that track and tell
   the owner why.
6. **Integrate.** When every track is merged, one Neon checker runs `scripts/factory/gate.sh origin/main` on
   `goal/<slug>`. For UI work it also opens the stub app and checks the changed screens at 390, 820 and 1180 px.
   Problems become fix tracks (back to step 4).
7. **Final gate.** Open the PR `goal/<slug>` → `main`. Its body lists the goal, the tracks, the results, and what was
   deleted. Send it to Opus with the final-gate brief. On NO-GO, turn the findings into fix tracks (step 4), then
   check again (step 5) and send the PR back to Opus. After 2 NO-GOs, stop and report to the owner.
8. **Ship.** On GO: `gh pr merge <n> --squash --delete-branch`, then `bash scripts/factory/deploy.sh` from
   `/home/ubuntu/explainer-studio`. If the deploy rolls back, open a revert PR at once and report it.
9. **Report** to the owner in a few lines: what changed for students, the PR link, lines added and deleted, the
   measured before → after (if any) and its cost, the deploy result, and anything left for them to decide. Add paid
   runs to the spend log in `docs/OVERHAUL.md` §7 (commit it straight to `main`).

## Worker brief (fill in every <…>)

```
You are a worker in the Explainer Studio factory. Read AGENTS.md first, then docs/agents/map.md section(s): <sections>.

Goal: <the owner's goal in one sentence>
Your track: <track name>, part of goal/<slug>
Outcome: <what is true when you are done, concretely>
You own: <files / folders>. Do not edit files outside this list unless the outcome needs it; say why if you do.
Acceptance checks: <bullet list a reviewer can verify>
Delete: <known bloat or dead code in your area, or "anything you find that the outcome makes unnecessary">

Aim for the best version of this, not the smallest diff: if the existing code is the problem, replace it.
Paid measurement: <"not needed" | "required: before/after on case(s) <ids>, see map 'Measuring with the real model'">.

Setup: git fetch origin && git checkout -b factory/<slug>/<track> origin/goal/<slug>
(no node_modules? run: npm ci --no-audit --no-fund)
Finish: bash scripts/factory/gate.sh origin/goal/<slug> must print GATE: PASS. Commit, push, and open a PR into
goal/<slug> (gh pr create --base goal/<slug>). Reply with: the PR URL, what you changed and why, lines added and
deleted, and anything you were unsure about.
```

## Checker brief

```
You are the checker in the Explainer Studio factory. Read AGENTS.md first. Review PR <url> (track <track> of goal
<slug>). The worker was asked for: <paste the track's outcome, acceptance checks and delete list>.

Check out the branch in your worktree and run: bash scripts/factory/gate.sh origin/goal/<slug>
Judge it on:
1. Does it fully meet the outcome and every acceptance check?
2. Is it correct? Look for edge cases, errors, data scoped to the user, and security.
3. AGENTS.md rules: no duplicate logic, no needless code, modular, fast, a root-cause fix rather than a patch, the map
   updated, tests added for behaviour changes.
4. Is it the best reasonable version, or a timid patch?
Fix trivial problems yourself (typos, a missing test assertion) and push. Then either:
- PASS: gh pr merge <n> --squash --delete-branch, and reply "PASS" with a one-line summary.
- CHANGES: reply "CHANGES" with a numbered list of concrete findings (file:line, what is wrong, what to do).
```

## Final-gate brief

```
You are the final gate before main in the Explainer Studio factory. Read AGENTS.md first. Review PR <url>
(goal/<slug> → main). Goal: <goal>. Tracks: <list>. Every track already passed a Neon review and the gate.

Check out the branch in your worktree and run: bash scripts/factory/gate.sh origin/main
Review the whole diff as one change, as the last line of defence before students get it:
correctness, security (auth, data scoped per user, injection, secrets), data migrations that are safe on the live
database, performance (request path, model calls, client render), AGENTS.md engineering rules, and whether it meets
the goal. Do not merge.
Reply "GO" with a two-line summary, or "NO-GO" with numbered findings (file:line, severity, what to do). Mark
anything that is a matter of taste as "nit"; nits alone are not a NO-GO.
```
