---
name: explain
description: Turn study material (an exam, a problem set, a single question, a textbook topic) into narrated, subtitled explainer videos that teach from zero, in any problem-solving subject (chemistry, physics, maths, statistics, engineering, economics...). Use when the user asks to have questions explained, solved "from scratch", taught, or turned into a video or lesson they can study from.
---

# Explain: teaching videos that a beginner can learn from

You produce one MP4 per question (plus an optional joined video with chapters) using this repository's engine:
HTML boards (KaTeX maths and `\ce{}` chemistry, SVG drawings that build themselves, rotating 3D models), one Gemini
TTS narration per question, Whisper word timing so the board follows the voice, burned-in subtitles and an `.srt`.

The goal is not "a correct solution with narration". The goal is that a viewer who knows nothing can **follow every
step, understand why it works, and solve the next similar question alone**. Everything below serves that.

## Workflow

1. **Solve and verify first.** Solve every question yourself before writing a word of script. Check every number with
   a short script (Python or node), compare with any answer key, and note anything ambiguous or any key you disagree
   with (tell the user; never silently "fix" the question). Also solve the twin "your turn" problem you will invent.
2. **Write one lesson file per question** in `lessons/<lesson>/qNN.mjs` (format below), following the lesson template
   and the teaching principles. `lessons/kim101e-midterm-2026/q01.mjs` is the reference lesson: read it first.
3. **Check:** `node engine/cli.mjs check lessons/<lesson> --only q02`. It generates the narration (cached), aligns it
   with Whisper, builds the page and screenshots the finished state of every board into
   `out/<lesson>/q02/check/sheet.jpg`. Look at the sheet (Read the image). Fix everything the command reports as
   "off the board" and anything that looks cramped, overlapping or cut. Edits that do not touch narration text do
   not regenerate audio.
4. **Render:** `node engine/cli.mjs render lessons/<lesson> --only q02` (about half real time). Sample 3–4 frames
   with ffmpeg (`-ss <t>`) and look at them to confirm sync, then **send each video to the user as soon as it is
   done** rather than batching. Rendering every part (no `--only`) also writes `<lesson>.mp4` with chapters and a
   joined `.srt`.
5. If the user is reviewing a first sample, render one question, send it, and wait for feedback before the rest.

Requirements: `npm install`, ffmpeg, Playwright with Chromium, `pip install faster-whisper`, and `GEMINI_API_KEY`.
Narration uses `gemini-3.8-flash-lite-tts` (cheap): one request per question, so a narration edit costs one request.
The voice and tone are set in `lessons/<lesson>/lesson.mjs`, or per run with `--voice <Name> --style "<tone>"` (its
output goes to `out/<lesson>-<voice>/`). `node engine/cli.mjs voices` lists the 30 prebuilt voices, and
`--sample "text"` records each one to `out/voices/` so the user can choose.
The free tier has a per-minute quota; the TTS module waits and retries on 429.

## The lesson template (any calculation or reasoning question)

Each row is a board (a full-screen scene). Aim for 6–10 minutes for a hard question, 4–6 for an easy one.

| Board | Purpose | Must contain |
|---|---|---|
| **The question** | The viewer hears the whole question and knows what kind of thing is asked. | Full question and options at once, read aloud; key data highlighted (in its future colour) as it is read; a one-line summary: "[situation] · [what is given] · want: [quantity]". No solving. |
| **Picture it** | The question becomes something you can see; the unknown is something you can point at. | One drawing built part by part as it is named, reused later. Define any symbol of the question here. End with a **prediction pause** on the central puzzle. |
| **The big idea and the plan** | The single principle that resolves the puzzle, in plain words and a picture; then the plan. | The answer to the prediction; the key sentence (short, bold, repeated word for word at the answer and in the recap); the plan as numbered steps, each a question. |
| **Step k of N: [question]** (one per step) | One step: one new concept, applied, result boxed. | A carry-forward line (re-show the earlier result this step uses); new concepts introduced just in time; the calculation with units visibly cancelling; boxed result in its colour; a **try-it pause** at the first single-step calculation. |
| **Where the formula comes from** | The textbook equation emerges from the concrete case. | Plain-amount version → signed/symbolic version → word labels under each term (`\underbrace`). |
| **Answer and sense check** | Pick the option and convince. | Options with the answer picked and the rest struck; checks: sign/direction, estimate vs exact, an everyday comparison; one named trap. |
| **Spot it next time** | Recognition and transfer. | The clues that identify this type; the general recipe in 3–5 coloured steps; one variant (sign flipped, asked backwards). |
| **Your turn** | Near transfer. | A twin problem with different numbers (verified!), the recipe visible as a scaffold, a long pause, then a compact solution one line per recipe step. |
| **Recap: say it back** | Retrieval, not re-reading. | 2–3 questions, a pause, then short answers; end with the key sentence. |

For conceptual (non-calculation) questions keep the same spine: question → picture → big idea → apply it to each
option or case → answer and trap → spot it next time → your turn (a twin case) → recap.

## Teaching principles (why viewers get lost, and what fixes it)

1. **Puzzle first, tools just in time.** Never open with "first, some theory". Pose a puzzle the viewer cares about,
   then bring in each concept on the board that uses it. Theory taught before it is needed is forgotten by the time
   it is used.
2. **Orient with the board itself.** State the plan once; title steps "Step k of N: [question]"; open each step by
   re-showing the one or two earlier results it uses. A board change wipes everything: never say "as we saw" about
   something not on the current board. No side panels; one place to look.
3. **Introduce every symbol in this order: picture → plain words → symbol → unit decoded aloud → this problem's
   value.** At most two new symbols per board. "kJ K⁻¹ means kilojoules per kelvin, the price of one degree."
4. **Concrete numbers first, then the equation built from them.** Solve the core idea with plain amounts and a
   picture, then rewrite the same line with signs and symbols so the textbook equation appears in front of the
   viewer, then label each term in words.
5. **One colour and one shape per quantity, everywhere**: text `{blue|...}`, TeX `\blue{...}`, drawings
   `var(--q-blue)`. Colours: blue, orange, green, purple, grey (plus yellow and pink for emphasis and warnings).
   Never rely on colour alone: shapes and labels differ too.
6. **One reusable picture that does the reasoning**, drawn part by part on cue (`class="later"` + `show(id, {at})`),
   re-shown later when it is needed. Decorative drawings are cut.
7. **Rich boards with one focal area.** One idea or step per board, 30–70 s, at most about six items. On-screen text
   is keywords, equations and labels, not the narrated sentence (the subtitles carry that). Box the board's result.
8. **Make the viewer think.** About five pauses per video (`pause(5)`; `pause(8)` for the twin problem): a
   prediction, a one-step calculation right after the method, an estimate before the exact value, the twin problem,
   the recall recap. Reveal immediately after; never pause on something they cannot yet do.
9. **Estimate and sense-check every answer.** A rule of thumb before the exact number; after it, check direction or
   sign, size against the estimate, and an everyday comparison. Name the most likely slip.
10. **Sign and convention rules as a viewpoint**, not a rule list ("we keep the books from the reaction's side: out is
    minus"). Re-justify each sign in five words.
11. **Write for the ear.** Short sentences, one idea each; units always spoken; the key sentence phrased identically
    three times; no filler ("now let's go ahead and"); spell out what the voice might misread
    (`[[ΔH|delta H]]`, "4.12 kilojoules per kelvin", "101 thousand 325").
12. **Teach recognition and the recipe, then test transfer** (spot it next time + your turn). This is what makes
    "after one example I can do the next one alone" true.

Mistakes to avoid: background before a question exists for it; defining jargon with more jargon; equations handed
down; several hidden steps in one line (each unit conversion gets its own visible step the first time); referring to
wiped content; decorative drawings; colour drift; pauses without an immediate reveal; a recap that is only a list;
skipping the estimate; ending without transfer; boards longer than about 70 s or with two focal areas; slow
word-by-word text (text appears at once; only drawings animate).

## Lesson file format

A part can also be a JSON lesson plan (`qNN.json`, [docs/lesson-plan.md](../../../docs/lesson-plan.md)): the same
template, with parameterised components instead of hand-written SVG; `node engine/cli.mjs validate` explains every
problem. `lessons/kim101e-plan/q01.json` is the reference lesson in that format. The hand-written format:

```js
import { B, Box, List, M, Mol, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

export default {
  label: 'Question 2',                // header and chapter title
  topic: 'Combustion analysis',
  scenes: [
    S('Question 2', 'wide',           // S(title, layout, ...beats); layouts: wide | split | half | model
      B('Narration for this beat, spoken by the TTS.',   // B(say, ...items)
        T('Board text with {blue#q1|coloured, highlightable} phrases and $\\ce{CO2}$ maths.'),
        Opts(['A text', 'B text', 'C', 'D', 'E'], { id: 'o' }), hl('q1', { at: 'coloured' })),
    ),
  ],
};
```

- **Blocks** (appear when their beat starts, or at `{ at: 'phrase from the narration' }`; `{ to: 'R' }` puts them in
  the right column of split/half/model layouts): `T` paragraph, `H` heading, `M` display TeX (`\ce{}` for
  chemistry, `\blue{}`... colours, `\cancel{}` for cancelling units), `List`, `Box(kind, title, text)` with kind
  `idea | rule | warn | answer`, `Table(rows)` (first row is the header), `Opts(items, { id, cols })` (options get
  ids `${id}-A`...), `Svg(w, h, inner, { scale })`, `Mol({ atoms, bonds, lonePairs })` (3D, rotates), `Html`.
- **Ops**: `hl(id, { at, hold })` (fades after 3 s; `hold: Infinity` keeps it), `show(id, { at })` for SVG parts
  marked `class="later d"` (stroke drawn) or `"later f"` (faded), `strike(id)`, `pick(id)`, `dim(id)`, and
  `pause(secs)` (silent hold with a "Pause and try" badge after the beat).
- **Text markup**: `**bold**`, `==yellow==`, `^^green^^`, `~~pink~~`, `{colour#id|phrase}` (colour and id optional),
  `$tex$`.
- **Narration markup**: `[[shown|spoken]]` when subtitles and voice should differ (symbols, formulas). Chemical
  formulas get subscripts in subtitles automatically.
- **SVG**: elements with class `d` are drawn stroke by stroke, `f` fade in, in document order, while the beat is
  spoken; `later` holds an element (give it an id) until `show(id)`. Use CSS variables for colours
  (`var(--q-blue)`, `var(--ink)`, `var(--muted)`...). Keep labels inside the viewBox; `scale` sets pixels per unit
  (default 1.6, capped by the column width and 600 px height).

Layout limits at 1920×1080: the board is about 1780 px wide and 800 px tall below the scene title. A `wide` board fits
about 7–8 lines of 38 px text or 6 display equations; a `split` column about 1000 px. Long equations overflow: split
them across `M` blocks. Always run `check` and read the sheet before rendering.

## Quality bar before sending

- `check` reports "every board fits", and the sheet shows nothing cut, overlapping or cramped.
- Whisper heard most of the script (`"heard"` in the page, usually 0.9 or more; the build warns below 0.8). Numbers
  ("28.72" vs "2872") and spellings ("litres" vs "liters") count as misses, so a number-heavy lesson can sit near
  0.87 with nothing wrong. If a whole sentence is missing, the TTS skipped or garbled it: rephrase and rebuild.
- Every number on screen and in the narration was computed, not typed from memory; the twin problem's answer too.
- Sampled frames show each drawing part appearing as it is named and subtitles matching the voice.
