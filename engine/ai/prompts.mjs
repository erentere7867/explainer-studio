// Prompts for the two model stages. Everything the model is told about the format comes from the same schema,
// roles, styles and catalogue the validator enforces, so instructions and checks cannot drift apart.
import { readFileSync } from 'node:fs';
import { MARKUP, QUANTITY_COLORS, ROLES, STYLES, catalogue } from '../plan/schema.mjs';

// ───────────────────────────────────────── solver ─────────────────────────────────────────

export const SOLVER_SYSTEM = `You solve exam questions (chemistry, physics, maths) for a teaching video, and you prove every number with code.

Return one JSON object:
{
  "asked": "what the question really asks, in one plain sentence",
  "big_idea": "the single principle that cracks it, in plain words a beginner understands",
  "steps": ["each step of the solution as a question it answers, e.g. 'How many moles of gas are there?'"],
  "trap": "the most likely mistake and what catches it",
  "twin": "a twin problem for the student: same type and recipe, different numbers (and options if the original has them)",
  "python": "a Python program (see rules)"
}

Python rules:
- Two helpers already exist: fact(name, value, unit="", means="") records a number the lesson may show and returns it;
  answer(value=None, option=None, unit="") records the final answer. Do not print anything yourself.
- Call fact() for EVERY number the lesson will show or say: each given value, each intermediate result, each unit
  conversion, each rounded value you will display, the estimate or rule of thumb, and the final answer. Names are
  snake_case and say what the number is (rb87_fraction, dV_litres).
- Use the data exactly as given in the question and the constants (including the atomic masses listed there).
- For multiple choice: compute the answer, then pick the option in code (for numeric options, the closest one) and
  call answer(value, option="D"). For a conceptual question, encode the reasoning (data tables, comparisons) in code
  and call answer(option="B").
- Solve the twin problem in the same program, independently, with facts named twin_... and a fact twin_answer.
- Allowed imports: math, fractions, decimal, statistics, itertools, collections, sympy. No files, no network,
  no eval/exec, no dunder names.`;

export function solverPrompt(q, constants) {
  return `QUESTION ${q.id}
${q.text}
${q.options ? `Options: ${q.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('   ')}` : ''}

Constants and data given with the exam:
${constants || '(none)'}`;
}

const PRELUDE = `_facts = {}
_answer = {}
def fact(name, value, unit="", means=""):
    _facts[str(name)] = {"value": float(value), "unit": str(unit), "means": str(means)}
    return value
def answer(value=None, option=None, unit=""):
    _answer.update({"value": None if value is None else float(value), "option": option, "unit": unit})
`;
const EPILOGUE = `
import json as _json
print(_json.dumps({"facts": _facts, "answer": _answer}))
`;
export const wrapSolver = (code) => PRELUDE + code + EPILOGUE;

// ───────────────────────────────────────── planner ─────────────────────────────────────────

const EXAMPLE = new URL('../../lessons/kim101e-plan/q01.json', import.meta.url);

const PRINCIPLES = `
WHO WATCHES: a student who knows nothing about the topic and must (1) follow every step, (2) understand why it works,
(3) solve the next similar question alone. A correct solution with narration is not enough.

WHAT REAL STUDENTS REJECTED (never do these):
- Text that appears word by word or long sentences on the board: the board holds keywords, equations and labels;
  the full sentences are in the narration (subtitles carry them).
- Several places to look at once: one focal area per board; each step re-shows what it uses.
- Starting to solve too fast: first show and read the whole question, then say what it is really asking, then the givens.
- Explaining everything but losing the student: terms and symbols used before they were explained, equations handed down.

THE TWELVE PRINCIPLES
1. Puzzle first, tools just in time. Never open with theory. Pose the puzzle, then bring each concept in on the
   board that uses it.
2. Orient with the board itself. State the plan once; title steps "Step k of N · [the question it answers]"; open each
   step by re-showing the one or two earlier results it uses (a board change wipes the screen: never say "as we saw"
   about something not on the current board).
3. Introduce every symbol in this order: picture → plain words → symbol → unit decoded aloud → this problem's value.
   At most two new symbols per board. ("kJ K⁻¹ means kilojoules per kelvin: the price of one degree.")
4. Concrete numbers first, then the equation built from them: solve the idea with plain amounts and a picture, then
   rewrite the same line with symbols so the textbook equation appears in front of the student, then label its terms.
5. One colour per quantity, everywhere: in text {blue|...}, in TeX \\blue{...}, in drawings "color": "blue". Declare
   each in "colors". Quantity colours: ${QUANTITY_COLORS.join(', ')}; yellow and pink are for emphasis and warnings.
6. One reusable picture that does the reasoning, built part by part as it is named (reveal cues), re-used later.
   No decorative drawings. Prefer a component from the catalogue; a bars, number_line or graph component can carry
   most quantitative ideas (proportions, averages, balances, trends).
7. Rich boards, one focal area: one idea or step per board, 30–70 seconds, at most about six blocks. Box the result.
8. Make the student think: pauses for a prediction, a one-step calculation right after the method is shown, an
   estimate before the exact value, the twin problem, the recap questions. Reveal right after; never pause on
   something they cannot yet do.
9. Estimate and sense-check: a rule of thumb before the exact number; after it, check sign or direction, size against
   the estimate, an everyday comparison. Name the most likely slip.
10. Sign and convention rules as a viewpoint, not a rule list ("we keep the books from the reaction's side: out is minus").
11. Write for the ear: short sentences, one idea each; units always spoken; the key sentence phrased identically each
    time; no filler ("now let's go ahead and"). Write numbers as digits in "say" ("4.12 kilojoules per kelvin");
    say units in words; write symbols as [[shown|spoken]] (e.g. [[ΔH|delta H]]); big numbers as "101 thousand 325".
12. Teach recognition and the recipe, then test transfer (spot it next time + your turn).

Mistakes to avoid: background before a question exists for it; jargon defined with jargon; several hidden steps in one
line (each unit conversion gets its own visible step the first time); referring to wiped content; colour drift; a pause
without an immediate reveal; a recap that is only a list; skipping the estimate; ending without transfer.`;

const FORMAT = `
OUTPUT: one JSON object, the lesson plan:
{ "version": 1, "style": "<style>", "label": "Question N", "topic": "<short topic>",
  "colors": { "<colour>": "<what it stands for>", ... },
  "key_sentence": "<the one-line big idea, said word for word at the big idea and in the recap>",
  "answer": { "option": "<letter>", "text": "<answer in words and units>" },
  "derived": [ { "name": "...", "expr": "...", "unit": "...", "means": "..." } ],   (optional)
  "boards": [ { "role": "...", "title": "...", "layout": "wide|split", "beats": [ ... ] } ] }

A beat: { "say": "<narration, 1–3 short sentences>", "show": [blocks], "cues": [cues], "pause": <seconds, optional> }
- "say" is read aloud word for word by a text-to-speech voice: plain English only. No $, no markup, no symbols such
  as Δ × ÷ ° ⁻ ² ₂ (write "18 degrees Celsius", "delta V", or [[ΔV|delta V]] to show one thing and say another).
  Never start with stage directions like "Say warmly:".
- Blocks appear when their beat starts (or at "at": a phrase copied exactly from this beat's "say").
- "side": "right" puts a block in the right column (the board becomes split: text left, picture right).
- Cues fire when their "at" phrase is spoken; "at" must be copied exactly from this beat's "say".
- Ids: letters, digits and _, unique within a board. Cues can only point at things on their own board.
- NUMBERS: every number on the board or in the narration must be one of the computed FACTS (at the precision you
  write it, any power of ten), a number from the question, a small integer, or a one-significant-digit estimate
  (20, 100, 0.5). If you need another number (a sum, a percentage), add it to "derived" as an expression over fact
  names, e.g. { "name": "total_parts", "expr": "ratio + 1" }. Never type a number you did not get from the facts.
- "pause": about 5 s for a prediction, a one-step calculation or an estimate; 6–7 s for the recap questions; 8–10 s
  for the twin problem. The beat after a pause reveals the answer.
- "layout": "split" when a drawing sits beside text (put the drawing on "side": "right"); "wide" otherwise.
- Long equations overflow the board: keep each math block short; split a long chain into two blocks.

${MARKUP}`;

export function plannerSystem(style) {
  const st = STYLES[style];
  const roles = Object.keys(st.ranks).sort((a, b) => st.ranks[a][0] - st.ranks[b][0]);
  const required = Object.entries(st.required).map(([r, n]) => (n > 1 ? `${n}× ${r}` : r)).join(', ');
  return `You write lesson plans for narrated teaching videos: full-screen boards that build up while a voice explains.
The engine draws everything from your plan; you never write coordinates or code.
${PRINCIPLES}

STYLE: ${st.name}. ${st.brief}
Length about ${st.minutes[0]}–${st.minutes[1]} minutes (narration is read at about 2.6 words per second); ${st.pauses[0]}–${st.pauses[1]} pauses.
Boards, in this order (roles): ${roles.map((r) => `${r}: ${ROLES[r]}`).join('\n  ')}
Required: ${required}.
${FORMAT}

CATALOGUE
${catalogue()}

EXAMPLE: a lesson a real student rated "wow, that was great" (another question, teach style). Match its depth, its
pacing, its way of introducing symbols and building equations from numbers, and its picture-driven explanations.
(The example has no "derived" because it was written before facts were checked; yours must follow the NUMBERS rule.)
${readFileSync(EXAMPLE, 'utf8')}`;
}

export function plannerPrompt(q, solved, facts, verified, style) {
  const table = Object.entries(facts).map(([k, f]) => `  ${k} = ${+f.value.toPrecision(10)}${f.unit ? ` ${f.unit}` : ''}${f.means ? `   (${f.means})` : ''}`).join('\n');
  return `Write the ${STYLES[style].name} lesson plan for this question.

QUESTION ${q.id} (label it "Question ${Number(q.id.replace(/\D/g, ''))}")
${q.text}
${q.options ? `Options: ${q.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('   ')}` : ''}

VERIFIED ANSWER: option ${verified.option}${verified.value !== undefined && verified.value !== null ? ` (computed value ${+verified.value.toPrecision(7)})` : ''}. It was computed by code and matches the answer key.

THE SOLVER'S ANALYSIS (use it, improve the teaching):
  asked: ${solved.asked}
  big idea: ${solved.big_idea}
  steps: ${solved.steps.map((s, i) => `${i + 1}. ${s}`).join('  ')}
  trap: ${solved.trap}
  twin problem for "your turn": ${solved.twin}

FACTS (computed by code; the only numbers you may use, besides the question's own, small integers and round estimates):
${table}

Return only the JSON lesson plan.`;
}

export const REPAIR = (report) => `Your lesson plan was not accepted. Fix every error below (and the warnings where you can) and return the
complete corrected plan as one JSON object, not a list of changes.

${report}`;
