# Coding standards

What reviewers check on every diff, and what writers read when they touch UI or student-facing text. The rules for
how to write code are in [AGENTS.md](../../AGENTS.md); this file is the detail.

## Code

- Match the code around you: ES modules, 2-space indent, single quotes, semicolons, lines up to ~120. Plain
  JavaScript, no TypeScript, no frameworks, no build step.
- Comments say only the why the code can't show, in one short plain sentence.
- No new dependency unless the task needs one and nothing in the repo or the platform does the job. Pin exact
  versions.
- One home per idea: a helper that duplicates an existing one is a finding, even if it's slightly different.
- A change that leaves unused exports, files, CSS rules, routes or settings behind is unfinished.
- Server routes scope every read and write to `user.id`. Schema changes migrate the live database in place.
- Model calls: keep the cached prompt prefix stable, prefer code (Python, deterministic repair) over another call.

## Text students see

Sentence case, friendly and plain. No jargon, no exclamation marks. Say what happens, not how it's built.

## UI

- Dark Studio look by default; Studio-only rules use `:root:not([data-look])`. Use the tokens and components in
  `app/public/css/app.css`; no one-off colours or sizes.
- Touch first. Check 390 px (phone), 820 px (iPad upright) and 1180 px (iPad sideways).
- Fewer, larger elements. Filled cards without outlines or shadows, rounded pill buttons. No glows, pastel or
  gamified styling, no tracked caps.

## Review verdicts

Judgement calls and taste are "nit": they never block a merge on their own. Anything a script could check reliably
(a banned pattern, a file in the wrong place) should become a check in `scripts/factory/gate.sh` instead of a
recurring review finding.
