# Lesson plans: how a low-cost model makes a lesson

## The idea in one paragraph

A lesson used to be a JavaScript file written by a strong model: narration, board text and hand-placed SVG
coordinates (q01 has about 110 lines of `<path d="M540 60 V380 H820 V60"…>`). A cheap model cannot write that
reliably, and a mistake there shows up as a broken picture, not an error. So the model no longer writes code. It
fills in a **form**: a JSON lesson plan that says *what to teach* (boards, narration, which picture, which numbers,
when each part appears). The **harness** checks the form against the rules of a good lesson and sends any problem
back to the model with the fix. The **engine** decides *how it looks* (layout, sizes, coordinates, colours, timing).
The quality comes from the template, the rules and the components, which are written once and shared by every lesson,
and much less from the model.

```
question ─► [planner model] ─► plan.json ─► harness fixes ─► validate ──✗──► one board + its errors ─► [repair] (≤ 2 per board)
                                               │
                                               ✓
                                               ▼
                             compile (engine/plan/compile.mjs) ─► scenes ─► TTS + Whisper ─► page / video
```

## What a plan looks like

The plan has one board per row of the lesson template, and each board has beats (one or two narrated sentences,
plus what appears while they are spoken):

```json
{
  "role": "picture", "title": "Picture it: same reaction, two containers",
  "beats": [
    {
      "say": "On the right, a cylinder with a sliding lid, called a piston. The air presses down on it at a steady one atmosphere.",
      "show": [{ "type": "piston", "id": "cyl",
                 "pressure": { "label": "air presses: 1 atm, constant", "color": "grey" },
                 "heat": { "label": "72.16 kJ", "note": "heat out", "color": "orange" } }],
      "cues": [{ "do": "reveal", "target": "cyl.pressure", "at": "air presses" }],
      "pause": 0
    }
  ]
}
```

- `say`: what the voice reads, word for word. Symbols are written `[[ΔH|delta H]]` (shown | spoken).
- `show`: blocks: `text`, `math` (KaTeX, `\ce{}`), `list`, `box`, `table`, `options`, `molecule`, and the
  **components** (drawings with parameters, below). Text markup: `{blue|phrase}`, `{blue#id|phrase}`, `**bold**`, `$TeX$`.
- `cues`: `reveal` a part of a drawing, `highlight`, `answer` (pick an option and strike the rest), `dim`, each `at` a
  phrase of this beat's narration, so it happens when the phrase is spoken.
- `pause`: a "pause and try" hold after the beat (seconds).

At the top: `style` (quick, explain, teach, deep, cram, socratic), the `colors` key (what each quantity colour
means), the `key_sentence`, and the `answer`. The whole of q01 as a plan:
[lessons/kim101e-plan/q01.json](../lessons/kim101e-plan/q01.json). The JSON Schema
([engine/plan/plan.schema.json](../engine/plan/plan.schema.json)) can be given to any API that supports structured
output (Gemini `responseSchema`, OpenAI strict JSON schema); for DeepSeek's JSON mode it goes in the prompt.

## Components (engine/plan/components.mjs)

The model names a component and fills its parameters; it never writes coordinates. Each component is built from
named parts. A part is drawn with its block unless a `reveal` cue names it, and then it waits for that phrase.

| Component | Use | Parts |
|---|---|---|
| `calorimeter` | bomb calorimeter, constant volume | bath, bomb, thermometer, rise, title, subtitle |
| `piston` | gas at constant pressure, work = PΔV | cylinder, pressure, heat, expansion, distance, area, title, subtitle |
| `energy_flow` | a system losing or gaining heat, work, matter | system, one per flow |
| `bars` | comparing amounts, budgets, "where the rest went" | row0…, segments with ids, total, guide |
| `scales` | offset unit conversions (°C/K, °F) | scale0…, span, caption |
| `unit_cube` | volume conversions, counting in 3D | cube, edge, row, layer, stack, caption |
| `number_line` | signs, intervals, inequalities, hops | line, points, intervals, hops |
| `graph` | functions (safe expression parser) and data | axes, curves, points |
| `orbital_boxes` | electron configurations (Hund's rule automatic) | one per subshell |
| `forces` | free-body diagrams, flat or inclined | surface, body, one per force |
| `energy_levels` | one-electron atoms and ions, emission and absorption lines | levels, one per transition, caption |
| `periodic_snippet` | a window of the table with trend arrows (radius, ionisation energy) | cells, el_<Symbol>…, one per trend |
| `two_bulbs` | gases joined by a valve, before and after mixing | bulb0, bulb1, valve, mix, caption |
| `gas_over_water` | gas collected over water: P = gas + water vapour | flask, trough, cylinder, bubbles, bar_gas, bar_water, total, caption |
| `manometer` | open or closed U-tube, height difference | bulb, tube, mercury, levels, labels, caption |
| `mole_map` | stoichiometry chains (mass → mol → mol → volume…) | box0…, step1…, caption |
| `reaction_profile` | activation energy, ΔH, a catalyst | axes, curve, reactants, products, ea, dh, catalyst, caption |
| `titration_curve` | pH curves computed from the concentrations | axes, curve, equivalence, half, buffer, caption |

`figure` puts two or three components side by side (the bomb next to the cylinder). `node engine/plan/gallery.mjs` draws
every component's example into `out/gallery.jpg` for review. Each component has a one-line description, a parameter
schema and an example; `node engine/plan/schema.mjs` prints the catalogue that goes into the planner prompt.

A component may carry its own checks (`check(params)`, e.g. a mole map needs one step per arrow) and name the numbers
it draws from its parameters (`shownNumbers(params)`), which are then traced like any label.

Components to add next, in order of how many questions they unlock: circuits, molecules from a formula or SMILES
(3D, via VSEPR), vectors on a grid, probability tree, right triangle with sides and angles (add physics and maths
questions with keys to the evaluation set first).

## What the harness refuses (engine/plan/validate.mjs)

Every error has a location, what is wrong and how to fix it, written for the model to act on.

- **Structure**: unknown fields, missing fields, wrong types, unknown block or component, bad component parameters.
- **Template**: the roles the chosen style requires (teach: question, picture, idea, step, answer, spot it,
  your turn, recap), in template order; the first board is the question.
- **Sync**: every `at` phrase is in its beat's narration; every cue target exists on its own board; every revealed
  part exists (the message lists the real parts).
- **Voice**: no symbols (Δ, ×, °, ⁻, subscripts), markup or "Say cheerfully:" in the narration; `[[shown|spoken]]` is
  well formed.
- **Maths**: every TeX formula compiles; very long equations are flagged to split.
- **Colour key**: every quantity colour used in text, TeX or drawings is declared in `colors`.
- **Teaching**: pause count for the style; no pause on the last beat; the twin problem has a long pause; the key
  sentence is said word for word at least twice (warning below three); the answer cue matches the answer key;
  warnings for boards over about 85 s, beats over 70 words, more than eight blocks on a board, and a length outside
  the style's range (estimated at 2.6 words per second, which matched q01 within 3%).

- **Numbers** (engine/plan/numbers.mjs, when the plan carries `facts`): every number on the board or in the narration
  must be a value the solver's code computed (at the precision written, any power of ten; an integer's trailing zeros
  are its rounding, 740 for 737.7), a number of the question, a small integer, a one-significant-digit estimate, or a
  `derived` expression over facts (`"expr": "ratio + 1"`). A spoken power of ten ("10 to the minus 34") is notation,
  as in TeX. On the gold lesson all 151 numbers trace back; a swapped digit is reported with the nearest real value.

## What the harness fixes itself (engine/plan/fix.mjs)

Before any repair call, every board (streamed, whole plan or a change) gets the harness's own fixes, none of which
changes what the board teaches or a number it shows: symbols and formulas in the narration get a spoken form
(`[[CO2|carbon dioxide]]`, `[[Mn2+|manganese two plus]]`, unknown compounds symbol by symbol), board markup and voice
directions are dropped from it, maths written in LaTeX's own delimiters or without any goes into `$...$`; then, from
the board's check: cue phrases are matched to the narration's own words (or fire when the beat starts), cues at ids
or parts the board lacks are retargeted when unambiguous or dropped, the answer board gets the verified answer's cue,
cues written on the board go into their beats, a caption a drawing has no field for becomes text, and a number
written with made-up extra digits or a wrong last digit is written as the computed value (`snapNumber`, only when
exactly one known value is that close). What is still refused is repaired with one small call for that board alone
(`BOARD_SYSTEM`: the format, the number rule, the board, its errors and the lesson's facts, about 2.5k tokens).

A streamed lesson is written from an outline the harness builds (`lessonOutline`: the type's roles in order, one step
board per step of the solver's analysis) and sized by its solution (`lessonBudget`: a one-step problem gets question,
idea, step, answer and takeaway; longer solutions grow within the style's range; kept as `plan.budget`), with thinking
off. Each board is settled on its own, passes the content check (`engine/ai/check.mjs`) and is published as soon as it
and the boards before it are ready. No call writes a board the writer left out: a question lesson whose answer board
is missing or failed its check ends on a deterministic answer board (`answerBoard`); anything else missing is reported
as the lesson's shape. Only a missing or wrong answer fails a lesson that played.

## From a question to a lesson (engine/ai/)

Calls per upload and per question (the web app; the command line works the same):

| Call | Model (app default) | Sees | Does |
|---|---|---|---|
| list the questions, once per upload | `gemini-3.8-flash` (cheap; copying, not reasoning) | the photo, scan or PDF | copies each question and its options, so the student can pick |
| solve, per question | `gemini-4-hydrogen` | the original file and the copied question | checks the copy against the original (and corrects it), writes the analysis and the Python |
| write the lesson, per question | `gemini-4-hydrogen` | text only: the corrected question, the analysis, the computed facts | the lesson plan; one more call per repair round |

Solving and writing stay separate: the lesson may only use numbers the solver's code produced, and that code runs
between the two calls. It also stops a wrong answer before the expensive call, and lets a new explanation type reuse
the solution.

```
question ─► solver model ─► JSON: asked, big idea, steps, trap, twin problem, Python
                              │
                              ▼  the harness runs the Python: fact("name", value, unit) for every number,
                              │  answer(value, option); the twin problem is solved in the same program
           verify ─► closest option within 1.5%, same as the program's pick, same as the answer key ─✗─► stop
                              │
                              ▼
           planner model ─► lesson plan (prompt: method, style, catalogue, the reference lesson, the facts)
                              │
           harness fixes, validate ─✗─► each refused board is repaired on its own (one small call per board);
                              │      errors outside boards send the report back for the whole plan (≤ 2 rounds)
                              ▼
           lessons/<lesson>/qNN.json (with source and facts) ─► check ─► render
```

- `engine/ai/provider.mjs`: `gemini:<model>`, `opencode:<model>`, `openai:<model>@<url>`, `replay:<dir>`. The solver
  and the planner can use different models (`--solver-llm`).
- Every prompt, answer, validation report, token count and timing is saved in `out/<lesson>/<id>/ai/` (summary.json).
- `npm test` runs the whole pipeline offline on recorded answers: no credits.
- Not yet: solving twice and sending disagreements to a stronger model; a real sandbox for the solver's Python in a
  hosted product (here: an import list and a timeout).

## Commands

```bash
node engine/cli.mjs validate lessons/kim101e-plan            # check plans, no API calls
node engine/cli.mjs check    lessons/kim101e-plan --only q01  # build + contact sheet (qNN.json or qNN.mjs)
npm test                                                     # harness self-test
node engine/plan/schema.mjs                                  # regenerate plan.schema.json, print the catalogue
node engine/cli.mjs generate lessons/kim101e-2023-mt1 --only q01 --llm gemini:gemini-4-hydrogen --render
node engine/cli.mjs generate lessons/kim101e-2023-mt1 --only q01 --llm gemini:gemini-4-hydrogen --dry   # free token count
```
