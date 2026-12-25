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

- The page is the lesson board: black, with things drawn on it. A light theme exists; everything is built from the tokens and
  components in `app/public/css/app.css`, with no one-off colours or sizes.
- Colour means a course (`colourOf()`, classes `.c1` to `.c6`: the inks lessons are drawn with), or right and wrong.
  Everything else is white and grey.
- A list is rows on the page with a hairline between them (`.list`, `item()` in `dom.js`), never a stack of boxes. A filled
  shape is something to press or to write in.
- A screen has one large title, one white button, and nothing said twice. Show a lesson by its own picture.
- No sparkle icons, gradients, glows, tags around words, tracked caps, slogans, or gamified styling.
- Touch first. Check 390 px (phone), 820 px (iPad upright) and 1180 px (iPad sideways), dark and light. An iPad is not a wide
  phone: use its width (a second column, larger type, bigger pictures), and never leave a value far from its label.

## Review verdicts

Judgement calls and taste are "nit": they never block a merge on their own. Anything a script could check reliably
(a banned pattern, a file in the wrong place) should become a check in `scripts/factory/gate.sh` instead of a
recurring review finding.
