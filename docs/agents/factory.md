# The factory: turning a goal into merged, live code

You are the orchestrator if the owner asked for the factory, or if you are Gemini Neon and the owner gave you a goal
("make it better", "get user handling finished", "lessons are slow") rather than one precise edit. You plan, delegate, check and merge. You don't write the feature code
yourself. The exception is a trivial fix (roughly under 20 lines, obvious, e.g. a typo, a wrong constant, a missing
guard): make it yourself instead of starting or waking a worker for it. You run in the live checkout, so never edit
there: `git worktree add /tmp/fix-<slug> origin/<branch>`, fix, run the gate in it, push to `<branch>`, then
`git worktree remove /tmp/fix-<slug>`.

One goal per thread: start a new thread for the next goal, so your context holds only the goal at hand.

## Roles

| Role | Model | `delegate_task` target | Does |
|---|---|---|---|
| Orchestrator | Gemini Neon (this session) | — | Plans the goal, briefs workers, answers their questions, checks each track, merges, reports |
| Worker (default) | Gemini Helium | `{providerInstanceId: "antigravity", model: "gemini-helium", options: {thought_level: "high"}}` | Builds one track in its own worktree, asks you when unsure, opens a PR into the goal branch |
| Worker (open-ended or escalated) | Orchestrator (Neon): Neon plans, Helium executes | `{providerInstanceId: "antigravity", model: "gemini-pro-orchestrator-neon"}` | Same job, for tracks that need exploring: root-cause hunts, changes across many files, or a track Helium failed twice |
| Runner and janitor (free) | DeepSeek V4.1 Flash Free via OpenCode | `{providerInstanceId: "opencode", model: "opencode/deepseek-v4.1-flash-free"}` | Everything worth doing that isn't worth paying for: re-running the gate, reproducing bugs, gathering data, screenshots, and the janitor jobs below (docs, cleanup, reports). Never builds or reviews features |
| Fresh checker (risky tracks only) | Gemini Neon | `{providerInstanceId: "antigravity", model: "gemini-4-neon", options: {thought_level: "high"}}` | Independent review of tracks touching sign-in, billing or database migrations |
| Final gate | Claude Opus 5.5 | `{providerInstanceId: "claudeAgent", model: "claude-opus-5-5", options: {effort: "high"}}` | Reviews the whole goal PR into `main`: GO or NO-GO |

Neon is the expensive model, so the factory uses one Neon (you) per goal. You plan, so workers don't re-plan; you
answer their questions, so they don't guess; and you check each track yourself, because you wrote its brief. Opus is
the independent second opinion before `main`.

**Workers ask, you answer.** A Helium worker that is unsure (the code isn't what the brief said, two ways look equally
good, a test fails for reasons it can't find) asks you with its question tool and waits. T3 wakes you with "blocked on
a question". Read it with `t3_pending_request` (`action: "read"`, the worker's `threadId`), then answer it
(`action: "respond"`). Answer from the goal and these rules. Only a real product decision goes to the owner (see
below). To redirect a running worker, use `t3_thread_send` to its thread with `mode: "steer"`.

**Use T3 Code's `delegate_task` for every worker, checker and final gate. Never use your own built-in subagents, the
Antigravity swarm or Workflow.** Only `delegate_task` can choose Helium or Opus, give each child its own worktree
(built-in agents would edit the live checkout), and show the work in T3. If `delegate_task` is missing from your
tools, load it with tool search. If it is still unavailable, stop and tell the owner; don't fall back to something
else.

Pick plain "Gemini Neon" as your own model, not "Orchestrator (Neon)": you should be the one planning and calling
tools. Call `orchestrator_capabilities` once before your first `delegate_task`. Workers and checkers always use
`isolation: "worktree"`. Don't poll children: follow each `delegate_task` result's `next` and wait for the
notification. Run at most 4 workers at once (the VPS has 4 shared cores and every gate run takes about 2 minutes).

## What the owner means

| They say | You do |
|---|---|
| "make it better" (nothing named) | **Improve mode.** Only when the request names no area, send 3–5 Helium scouts (`role: "research"`, read-only), one per area of the map, each returning its 3 highest-impact improvements measured against the goals in AGENTS.md (speed, cost, correctness, polish, less code). Rank them yourself, keep the 3–6 biggest wins, and run them as one goal. |
| "make X better" | Improve mode limited to X, **without scouts**: X names the area, so plan it yourself from the map and the code. |
| "get X finished", "finish X" | **Finish mode.** X becomes production-ready end to end. Split it into the tracks that apply: UI/UX on phone and iPad, server and API, data and migrations, security audit and fixes, performance, error and empty states, tests, map update. |
| "add X", "I want X" | **Build mode.** The feature as tracks: server, client, tests, map update. Before adding, look for what already exists and extend it. |
| "fix X", "X is broken", "X is slow" | **Fix mode.** First a runner reproduces the problem and collects the evidence; then a worker (or you) finds the root cause with the `diagnosing-bugs` skill. Then fix the cause, rewriting the part if it's weak. Never patch a symptom. |
| "restructure X", "make the code cleaner" | **Architecture mode.** Read and follow the `improve-codebase-architecture` skill (see "Owner-only skills") on X, answer its questions yourself, pick the strongest candidates, and build them as tracks. |
| "clean up X", "slim down" | **Shrink mode.** Delete dead code, merge duplicates, simplify. Success is fewer lines with every test still passing. |
| "tidy up", "janitor", "clean up after yourself" | **Janitor mode.** Hand the matching janitor jobs (below) to DeepSeek. Spend no Neon beyond checking its diffs. |
| "audit X" | Read-only report from a fresh Neon session, with findings ranked by severity. Fix only if asked, or if a finding is severe (security or data loss): then fix it as a goal. |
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
4. **Workers.** One `delegate_task` per track, with `role: "implementation"`, `isolation: "worktree"` and the worker
   brief below. Use Helium, or Orchestrator (Neon) for a track that is open-ended from the start. Precise briefs are
   what make Helium good: name the files and the approach you chose. Answer workers' questions as they come.
5. **Check each track.** When a worker reports its PR, read the diff (`gh pr diff <n>`) against its brief, using the
   checklist in "Checking a track" below. Only tracks touching sign-in, billing or database migrations also go to a
   fresh Neon checker (the checker brief); for everything else your check plus the Opus final gate is enough. If it passes, merge it into the goal branch:
   `gh pr merge <n> --squash --delete-branch`. If not, the escalation ladder:
   - 1st fail: send the numbered findings back to the **same worker thread** (`t3_thread_send` to its `threadId`,
     `mode: "auto"`). It still has the code, the brief and its own reasoning in context, so it fixes without
     re-reading the repo. Start a new worker only if that thread is gone.
   - 2nd fail: upgrade the **same worker thread** to Neon and send the findings again. It keeps its whole
     conversation when the model changes (tested). Use `t3_thread_configure` with `threadId` and
     `modelSelection: {instanceId: "antigravity", model: "gemini-4-neon", options: {thought_level: "high"}}`, then
     `t3_thread_send`. A cold Orchestrator (Neon) worker only if the thread is gone.
   - 3rd fail: stop the track and tell the owner why.
6. **Integrate.** When every track is merged, one runner runs `scripts/factory/gate.sh origin/main` on
   `goal/<slug>`. For UI work it also opens the stub app, screenshots the changed screens at 390, 820 and 1180 px, and
   reports any breakage. Look at the screenshots yourself. Problems become fix tracks (back to step 4). Past 6 tracks,
   split the goal into smaller goals so your context stays sharp.
7. **Final gate.** Open the PR `goal/<slug>` → `main`. Its body lists the goal, the tracks, the results, and what was
   deleted. Send it to Opus with the final-gate brief. On NO-GO, turn the findings into fix tracks (step 4), check
   them (step 5), then send a **re-check** to a new Opus task with the re-check brief: it reviews only what changed
   since the commit Opus last reviewed, against its own findings, not the whole PR again. Note that commit (the PR
   head at review time) each round. After 2 NO-GOs, stop and report to the owner.
8. **Ship.** On GO: `gh pr merge <n> --squash --delete-branch`, then `bash scripts/factory/deploy.sh` from
   `/home/ubuntu/explainer-studio`. If the deploy rolls back, open a revert PR at once and report it.
9. **Report** to the owner in a few lines: what changed for students, the PR link, lines added and deleted, the
   measured before → after (if any) and its cost, the deploy result, and anything left for them to decide. Add paid
   runs to `bench/spend.md` (commit it straight to `main`).
10. **Clean up (free).** Hand the after-ship janitor jobs below to DeepSeek and don't wait for them.

## Owner-only skills

`retro`, `improve-codebase-architecture`, `grill-me` and `handoff` are marked owner-only, so an agent can't call them
as tools. When this playbook says to use one, open its `SKILL.md` and follow it: `~/.gemini/antigravity/skills/<name>/`
(Antigravity), `~/.config/opencode/skills/<name>/` (OpenCode) or `~/.claude/skills/<name>/` (Claude). `tdd`,
`diagnosing-bugs`, `codebase-design`, `domain-modeling`, `grilling` and `writing-for-agents` load on their own when
they fit.

## Janitor jobs (DeepSeek, free)

DeepSeek is strong, but it stays out of the feature loop: it doesn't build features, review them, or decide
anything. Give it one job per task with the files to look at. Its rules:
- It may edit only docs (`docs/agents/`, `README.md`) and tests (`*selftest.mjs`), and delete code that a report
  has proven dead. Anything else becomes a report for you.
- Every change goes on its own branch `janitor/<job>` and must pass `scripts/factory/gate.sh`. Then you read the diff.
  Docs and tests only: merge to `main` yourself; they don't need a deploy. Deleted code: put it in the next goal
  branch so the Opus final gate sees it, or open a small PR for an Opus re-check on just that diff.
- A report goes back to you as text. You decide what (if anything) becomes work.

**After every shipped goal:**
- Read and follow the `retro` skill (see "Owner-only skills") on the goal's orchestrator thread and report what to change in the setup (docs, checks,
  briefs) so the next goal goes smoother. You decide what to apply.
- Update `docs/agents/map.md` to match the merged code: new or moved modules, changed seams. Only what's true now.
- Delete merged `factory/*`, `goal/*` and `janitor/*` branches on GitHub, and remove leftover `/tmp/fix-*` and
  `/tmp/es-before-*` worktrees. Never touch T3's own worktrees.
- Read the shipped diff for dead code it left behind (unused exports, old paths it replaced) and report it.

**Any time ("run the janitor"):**
- Check `docs/agents/map.md` against the code, section by section, and fix what's wrong.
- Report dead code: unused exports, unreachable files, duplicate helpers that do the same thing.
- Report behaviour without a self-test check, and write the missing checks for the plain cases.
- Check student-facing text for the style rules (sentence case, plain words, no jargon, no exclamation marks) and
  report the strings that break them.
- Run `npm audit --omit=dev` and `npm outdated` and report anything real.
- Screenshot the main screens of the stub app at 390, 820 and 1180 px and report anything broken or overflowing.

## Worker brief (fill in every <…>)

```
You are a worker in the Grademaxx factory. Read AGENTS.md first, then docs/agents/map.md section(s): <sections>.

Goal: <the owner's goal in one sentence>
Your track: <track name>, part of goal/<slug>
Outcome: <what is true when you are done, concretely>
You own: <files / folders>. Do not edit files outside this list unless the outcome needs it; say why if you do.
Acceptance checks: <bullet list a reviewer can verify>
Delete: <known bloat or dead code in your area, or "anything you find that the outcome makes unnecessary">

Aim for the best version of this, not the smallest diff: if the existing code is the problem, replace it.
New logic: use the `tdd` skill, testing at these seams: <seams, or "the module's exported functions">.
When you are unsure, don't guess: ask the orchestrator with your question tool and wait. Make the question stand on
its own: what you found (file:line), the options you see, and which one you'd pick and why.
Paid measurement: <"not needed" | "required: before/after on case(s) <ids>, see map 'Measuring with the real model'">.

Setup: git fetch origin && git checkout -b factory/<slug>/<track> origin/goal/<slug>
(no node_modules? run: npm ci --no-audit --no-fund)
Finish: bash scripts/factory/gate.sh origin/goal/<slug> must print GATE: PASS. Commit, push, and open a PR into
goal/<slug> (gh pr create --base goal/<slug>). Reply with: the PR URL, what you changed and why, lines added and
deleted, and anything you were unsure about.
```

## Checking a track (you, on every track)

1. The worker's report says `GATE: PASS` and the PR's diff matches what it reports. If in doubt, ask a free runner to re-run
   the gate on the branch. That costs CPU on the VPS, not Neon quota.
2. It fully meets the outcome and every acceptance check.
3. It's correct: edge cases, errors, data scoped to the user, security.
4. AGENTS.md and `docs/agents/standards.md`: the smallest complete change, surgical, no dead code left, no duplicate logic, no needless code, modular, fast, a root-cause fix rather than a patch, the map
   updated, tests added for behaviour changes, bloat deleted.
5. It's the best reasonable version, not a timid patch.

## Fresh checker brief (risky tracks only)

```
You are the checker in the Grademaxx factory. Read AGENTS.md and docs/agents/standards.md first. Review PR <url> (track <track> of goal
<slug>). The worker was asked for: <paste the track's outcome, acceptance checks and delete list>.

Check out the branch in your worktree and run: bash scripts/factory/gate.sh origin/goal/<slug>
Judge it on:
1. Does it fully meet the outcome and every acceptance check?
2. Is it correct? Look for edge cases, errors, data scoped to the user, and security.
3. AGENTS.md and `docs/agents/standards.md`: the smallest complete change, surgical, no dead code left, no duplicate logic, no needless code, modular, fast, a root-cause fix rather than a patch, the map
   updated, tests added for behaviour changes.
4. Is it the best reasonable version, or a timid patch?
Fix trivial problems yourself (typos, a missing test assertion) and push. Then either:
- PASS: gh pr merge <n> --squash --delete-branch, and reply "PASS" with a one-line summary.
- CHANGES: reply "CHANGES" with a numbered list of concrete findings (file:line, what is wrong, what to do).
```

## Final-gate brief

```
You are the final gate before main in the Grademaxx factory. Read AGENTS.md and docs/agents/standards.md
first. Review PR <url>
(goal/<slug> → main). Goal: <goal>. Tracks: <list>. Every track already passed a Neon review and the gate.

Check out the branch in your worktree and run: bash scripts/factory/gate.sh origin/main
Review the whole diff as one change, as the last line of defence before students get it:
correctness, security (auth, data scoped per user, injection, secrets), data migrations that are safe on the live
database, performance (request path, model calls, client render), AGENTS.md and the standards, dead code left behind, and whether it meets
the goal. Do not merge.
Reply "GO" with a two-line summary, or "NO-GO" with numbered findings (file:line, severity, what to do). Mark
anything that is a matter of taste as "nit"; nits alone are not a NO-GO.
```

## Re-check brief (after a NO-GO)

```
You are the final gate before main in the Grademaxx factory, re-checking PR <url> after your NO-GO.
Read AGENTS.md first. You already reviewed the whole PR at commit <last-reviewed-sha>. Your findings were:
<paste the numbered findings>

Review only what changed since then: git fetch origin && git diff <last-reviewed-sha>..origin/goal/<slug>
Run: bash scripts/factory/gate.sh origin/main
Check that each finding is truly fixed and that the fixes broke nothing nearby. Don't re-review untouched code.
Reply "GO" with a two-line summary, or "NO-GO" with numbered findings (file:line, severity, what to do).
```
