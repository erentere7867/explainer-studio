// Prompts for the two model stages. Everything the model is told about the format comes from the same schema,
// roles, styles and catalogue the validator enforces, so instructions and checks cannot drift apart.
import { readFileSync } from 'node:fs';
import { MARKUP, QUANTITY_COLORS, STYLES, catalogue, effectiveStyle } from '../plan/schema.mjs';

// ───────────────────────────────────────── solver ─────────────────────────────────────────

// The Python rules every program written for the harness follows (the solver's, and a practice problem's).
const PYTHON_RULES = `Python rules:
- Two helpers already exist: fact(name, value, unit="", means="") records a number (or a text result, such as a
  formula) the lesson may show and returns it;
  answer(value=None, option=None, unit="") records the final answer. Do not print anything yourself.
- Call fact() for EVERY number the lesson will show or say: each given value, each intermediate result, each unit
  conversion, each rounded value you will display, the estimate or rule of thumb, and the final answer. Names are
  snake_case and say what the number is (rb87_fraction, dV_litres).
- Use the data exactly as given in the question and the constants (including the atomic masses listed there).`;
const PYTHON_LIMITS = `- Allowed imports: math, fractions, decimal, statistics, itertools, collections, sympy. No files, no network,
  no eval/exec, no dunder names.`;

// Fixed for every question and every solve (the request at the end of the user message says what varies: a twin
// problem, a second opinion), so the whole system prompt is one cached prefix.
export const SOLVER_SYSTEM = `You solve exam questions (chemistry, physics, maths) for a teaching video, and you prove every number with code.

When the original material (a photo, scan or PDF) is attached, it is the truth: the question text you are given was
copied from it by a quick reader and may contain mistakes. Check every number, unit, sign, option and figure detail
against the original, use the original's values, and return the question as it really is in "question". Use what a
figure shows (labels, values, arrows) even when the text does not mention it.

Return one JSON object:
{
  "question": only when the original material is attached: { "text": "the question exactly as in the original (corrected if the copy was wrong; any figure described in words with all its values)",
                "options": ["option texts, without the letters", ...] or [] },
  "asked": "what the question really asks, in one plain sentence",
  "big_idea": "the single principle that cracks it, in plain words a beginner understands",
  "steps": ["each step of the solution as a question it answers, e.g. 'How many moles of gas are there?'"],
  "trap": "the most likely mistake and what catches it",
  "twin": only when the request asks for one: "a twin problem for the student: same type and recipe, different numbers (and options if the original has them)",
  "python": "a Python program (see rules)"
}

${PYTHON_RULES}
- For multiple choice: compute the answer, then pick the option in code (for numeric options, the closest one) and
  call answer(value, option="D"). For a conceptual question, encode the reasoning (data tables, comparisons) in code
  and call answer(option="B").
- When a twin problem is asked for, solve it in the same program, independently, with facts named twin_... and a fact
  twin_answer.
${PYTHON_LIMITS}`;

/** Added to SOLVER_SYSTEM when the solver has the run_python tool (APP_SOLVER_TOOLS=1). */
export const SOLVER_TOOLS = `

You have a tool, run_python(code): it runs a program under the rules above (fact() and answer() exist; print() is
allowed here to look at intermediate values) and returns what it printed, the facts it recorded, its answer and, for
multiple choice, which option that answer matches, and anything still missing. Work out the method first: what exactly
is asked, what the measured or given quantities include, which principle applies. Then run your program; if a number
looks wrong, no option matches or something is missing, fix it and run it again (at most 4 runs). Wrong options are
built from common mistakes, so matching one proves nothing: before you answer, read the question's wording once more
and check that your program computes exactly the asked quantity, and name in "trap" the mistake behind the most
tempting wrong option. Then reply with the JSON object. When your final program is the one you ran last (it usually is), write
"python": "same as last run" instead of copying it.`;

export const RUN_PYTHON = { type: 'function', function: { name: 'run_python',
  description: 'Run a solver program (fact() and answer() are defined) and see its facts, its answer and the option it matches.',
  parameters: { type: 'object', properties: { code: { type: 'string', description: 'the Python program' } }, required: ['code'] } } };

/** The second of two solves that must agree: the same question, approached on its own. */
export const SECOND_OPINION = `Your solution will be compared with another solver's, so work it out on your own: from the definitions, balances
and units rather than a remembered shortcut, and compute the answer before you compare it with the options.`;

/**
 * The question as the solver gets it. The parts that vary between solves of one question come last (twin: a twin
 * problem is asked for; second: the second opinion of a pair), so every solve of it shares the prefix before them.
 */
export function solverPrompt(q, constants, { attached = false, twin = true, second = false } = {}) {
  return `${attached ? `The original material is attached; it may contain several questions. This is question ${Number(q.id.replace(/\D/g, ''))} of it.
Its text as copied by a quick reader (check it against the original):
` : ''}QUESTION ${q.id}
${q.text}
${q.options?.length ? `Options: ${q.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('   ')}` : '(open question: no options; call answer(value, unit=...))'}

Constants and data given with the exam:
${constants || '(none)'}

${twin ? 'Also write a twin problem ("twin") and solve it in the same program (twin_... facts and a twin_answer fact).'
    : 'No twin problem: leave out "twin" and the twin_... facts.'}${second ? `\n${SECOND_OPINION}` : ''}`;
}

/** A practice problem for a question solved without one (its lesson had no "your turn" board; this one has). */
export const TWIN_SYSTEM = `You write a practice problem for a teaching video and prove every number with code.

You get a solved exam question: its analysis and its program. Write a twin problem for the student: the same type and
recipe, different numbers (and options if the original has them, one of them the right answer), and a program that
solves it independently.

Return one JSON object:
{
  "twin": "the twin problem, with its options if the original has them",
  "python": "a Python program (see rules) that solves the twin only"
}

${PYTHON_RULES}
- Every fact name starts with twin_, and the twin's answer is a fact named twin_answer. Do not call answer().
${PYTHON_LIMITS}`;

export function twinPrompt(q, constants, solved) {
  return `QUESTION ${q.id}
${q.text}
${q.options?.length ? `Options: ${q.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('   ')}` : '(open question: no options)'}

Constants and data given with the exam:
${constants || '(none)'}

ITS SOLUTION
  asked: ${solved.asked}
  big idea: ${solved.big_idea}
  steps: ${(solved.steps || []).map((s, i) => `${i + 1}. ${s}`).join('  ')}
  program:
${solved.python}`;
}

const PRELUDE = `_facts = {}
_answer = {}
def fact(name, value, unit="", means=""):
    # Numbers are what the lesson's numbers are checked against; a text result (a formula, an element) is kept as text.
    try:
        v = float(value)
    except (TypeError, ValueError):
        v = str(value)
    _facts[str(name)] = {"value": v, "unit": str(unit), "means": str(means)}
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

// One worked example per explanation type, all of the same question, so the model sees what each type keeps and cuts.
const EXAMPLES = {
  teach: new URL('../../lessons/kim101e-plan/q01.json', import.meta.url),
  explain: new URL('./examples/q01-explain.json', import.meta.url),
  quick: new URL('./examples/q01-quick.json', import.meta.url),
};

export const PRINCIPLES = `
THE METHOD (for every explanation type; the type's guide further down decides how much room each part gets, and the
guide wins where they differ, e.g. on pauses, concept boards and the twin problem)

WHAT REAL STUDENTS REJECTED (never do these):
- Text that appears word by word or long sentences on the board: the board holds keywords, equations and labels;
  the full sentences are in the narration (subtitles carry them).
- Several places to look at once: one focal area per board; each step re-shows what it uses.
- Starting to solve too fast: first show and read the whole question, then say what it is really asking, then the givens.
- Hearing the answer options read out: they are on the board; the narration reads the question, not the options.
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

export const FORMAT = `
OUTPUT: one JSON object, the lesson plan:
{ "version": 1, "style": "<style>", "label": "Question N", "topic": "<short topic>",
  "colors": { "<colour>": "<what it stands for>", ... },
  "key_sentence": "<the one-line big idea>",   (copy it into "say" character for character, same words and punctuation,
                   as often as the type asks: a paraphrase does not count)
  "answer": { "option": "<letter>", "text": "<answer in words and units>" },
  "boards": [ { "role": "...", "title": "...", "layout": "wide|split",
                "derived": [ { "name": "...", "expr": "...", "unit": "...", "means": "..." } ],   (optional, see NUMBERS)
                "beats": [ ... ] } ] }

A beat: { "say": "<narration, 1–3 short sentences>", "show": [blocks], "cues": [cues], "pause": <seconds, optional> }
- "say" is read aloud word for word by a text-to-speech voice: plain English only. No $, no markup, no symbols such
  as Δ × ÷ ° ⁻ ² ₂ (write "18 degrees Celsius", "delta V", or [[ΔV|delta V]] to show one thing and say another).
  Never start with stage directions like "Say warmly:". Say chemical symbols and formulas in words, or show one thing
  and say another: [[Rb-85|rubidium 85]], [[CaCO3|calcium carbonate]], [[H2O|water]].
- Blocks appear when their beat starts (or at "at": a phrase copied exactly from this beat's "say").
- "side": "right" puts a block in the right column (the board becomes split: text left, picture right).
- Cues fire when their "at" phrase is spoken; "at" must be copied exactly from this beat's "say".
- Ids: letters, digits and _, unique within a board. Cues can only point at things on their own board.
- NUMBERS: every number on the board or in the narration must be one of the computed FACTS (at the precision you
  write it, any power of ten: 1.986 × 10^-25 is written $1.986 \\times 10^{-25}$), a number from the question or the
  twin problem, a small integer, or a one-significant-digit estimate (20, 100, 0.5). Never work a number out yourself:
  for any other number (a sum, a difference, a percentage, a unit conversion, a rounded intermediate), add it to that
  board's "derived" as an expression over fact names, e.g. "derived": [{ "name": "total_parts", "expr": "ratio + 1" }];
  the harness computes it, and you write it at the precision you choose. Later boards may show it too.
- "pause": about 5 s for a prediction, a one-step calculation or an estimate; 6–7 s for the recap questions; 8–10 s
  for the twin problem. The beat after a pause reveals the answer.
- "layout": "split" when a drawing sits beside text (put the drawing on "side": "right"); "wide" otherwise.
- Long equations overflow the board: keep each math block short; split a long chain into two blocks.

${MARKUP}`;

// What each explanation type is for, and how it spends its words. These carry most of the difference between types.
const GUIDES = {
  teach: (st) => `TYPE: TEACH FROM ZERO (${st.minutes[0]}–${st.minutes[1]} minutes, about ${st.words[0]}–${st.words[1]} spoken words, ${st.pauses[0]}–${st.pauses[1]} pauses)
The student may know nothing about this topic and must (1) follow every step, (2) understand why it works, (3) solve the
next similar question alone. Use the whole template: the question read in full (the question itself; its options are
on the board, not read out); a picture of it with a prediction
pause; concept boards only for fundamentals the solution truly needs, each just before it is used; the big idea and the
plan; one board per step; a formula board when the question rests on a textbook equation; the answer with sense checks
and the trap; spot it next time; your turn; and the recap. Spend words on understanding, not on repetition: say each
thing once, and let the board carry what it already shows.`,
  explain: (st) => `TYPE: EXPLAIN WHILE SOLVING (${st.minutes[0]}–${st.minutes[1]} minutes, about ${st.words[0]}–${st.words[1]} spoken words, at most ${st.pauses[1]} pauses)
The student wants to understand THIS question, not take a course on the topic. The lesson is the solution, explained:
every concept appears at the moment the solution needs it, in one or two plain sentences, and is used straight away.
- question: read the question itself aloud, in full (never skip or shorten it); the options are shown on the board,
  never read out. Then one line: what it asks.
- idea: a picture of the situation (one component or a figure, its parts revealed as you name them), the key idea in one
  or two sentences (the key sentence), and the plan as 2–4 numbered steps.
- step (one per plan step, at most ${st.max.step}): what this step finds and why; each concept used for the first time
  explained right there (what it is, its unit, in plain words, never jargon defined with jargon); the calculation with
  units; the result boxed. Build an equation from this problem's numbers before writing it in symbols, in one pass.
- formula: only if the question is about a textbook equation; otherwise leave it out.
- answer: pick the option (answer cue), one sense check against an estimate or the sign, the likely trap in one sentence.
- spot (the takeaway): one line of clues to recognise this type, the recipe in 3–4 short steps, the key sentence again.
- No concept boards, no separate picture board, no twin problem, no recap. Pauses only for one prediction or estimate.
Stay short by cutting words, never steps or explanations: say each thing once, let the board show what it shows, no
filler, no repeated summaries.`,
  quick: (st) => `TYPE: QUICK SOLVE (${st.minutes[0]}–${st.minutes[1]} minutes, about ${st.words[0]}–${st.words[1]} spoken words, no pauses)
The student is revising and wants to see this question solved cleanly. It still teaches: every step says why, and every
concept the solution uses is named with one plain clause the first time ("heat capacity, the energy per degree").
- question: read the question itself aloud, in full (never skip or shorten it); the options are shown on the board,
  never read out. No summary.
- idea: the key idea in one or two sentences (the key sentence) and the plan in one line. A picture only if it makes the
  idea instant.
- step (one to ${st.max.step} boards): one or two sentences per step: what is computed and why; the calculation with
  units on the board; results boxed or highlighted. Two short calculations can share a board.
- answer: the option picked (answer cue) and one quick sense check, in one or two sentences.
- spot (the takeaway): one sentence to recognise this type next time, with the key sentence.
- No pauses, no concept or formula boards, no picture board, no twin problem, no recap.`,
};

const requiredText = (st) => Object.entries(st.required).map(([r, n]) => (n > 1 ? `${n}× ${r}` : r)).join(', ');

/** The planner's system prompt: the same text for every lesson of a style (the student's options go in the user
 * prompt), so consecutive lessons share a cached prefix. */
export function plannerSystem(style) {
  const st = effectiveStyle(style);
  const roles = Object.keys(st.ranks).sort((a, b) => st.ranks[a][0] - st.ranks[b][0]);
  const required = requiredText(st);
  const example = JSON.parse(readFileSync(EXAMPLES[style], 'utf8'));
  delete example.facts; delete example.source;
  return `You write lesson plans for narrated teaching videos: full-screen boards that build up while a voice explains.
The engine draws everything from your plan; you never write coordinates or code.
${PRINCIPLES}

${GUIDES[style](st)}

Boards, in this order (roles):
  ${roles.map((r) => `${r}: ${st.roleText(r)}`).join('\n  ')}
Required: ${required}.${st.max ? ` At most: ${Object.entries(st.max).map(([r, n]) => `${n} ${r}`).join(', ')}.` : ''}
${FORMAT}

CATALOGUE
${catalogue()}

EXAMPLE of this explanation type (${st.name}), for another question. A real student rated the full-length version of
this lesson "wow, that was great". Match this example's depth and length for this type, its way of introducing symbols,
building equations from numbers, and explaining with pictures. Your lesson is for a different question: its own
picture, numbers and wording.
${JSON.stringify(example, null, 1)}`;
}

/** The practice ("your turn") problem the solver wrote and solved, when this lesson has a board for it; else null. */
export const practiceProblem = (solved, style, options = {}) => (effectiveStyle(style, options).ranks.your_turn && solved?.twin) || null;

/** A computed value as a board writes it: full precision, and very large or small values as a × 10^n (as the tutor
 * shows them), so the writer copies a number instead of converting one. */
export function boardNumber(v) {
  if (typeof v !== 'number') return JSON.stringify(v);
  const a = Math.abs(v);
  if (a && (a >= 1e6 || a < 1e-3)) {
    const [m, e] = v.toExponential().split('e');
    return `${+Number(m).toPrecision(10)} × 10^${Number(e)}`;
  }
  return String(+v.toPrecision(10));
}

/** The facts as every writer sees them (the lesson writer, changes): one line each, name = value unit (meaning). */
export const factTable = (facts) => Object.entries(facts || {})
  .map(([k, f]) => `  ${k} = ${boardNumber(f.value)}${f.unit ? ` ${f.unit}` : ''}${f.means ? `   (${f.means})` : ''}`).join('\n');

export function plannerPrompt(q, solved, facts, verified, style, options = {}) {
  const st = effectiveStyle(style, options);
  const off = [options.practice === false && 'the "your turn" twin problem', options.recap === false && 'the recap',
    options.pauses === false && 'pauses'].filter(Boolean);
  return `Write the ${st.name} lesson plan for this question ("style": "${style}").
${off.length ? `The student turned off ${off.join(' and ')}: leave ${off.length > 1 ? 'them' : 'it'} out. Required boards for this lesson: ${requiredText(st)}.\n` : ''}
QUESTION ${q.id} (label it "Question ${Number(q.id.replace(/\D/g, ''))}")
${q.text}
${q.options?.length ? `Options: ${q.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('   ')}` : '(open question: no options)'}

VERIFIED ANSWER: ${verified.option ? `option ${verified.option}` : 'open question'}${verified.value !== undefined && verified.value !== null ? ` (computed value ${+verified.value.toPrecision(7)}${verified.unit ? ` ${verified.unit}` : ''})` : ''}. It was computed by code${q.key ? ' and matches the answer key' : ''}.${verified.option ? '' : ' There are no options: show the answer in a box, with no options block and no answer cue.'}

THE SOLVER'S ANALYSIS (use it, improve the teaching):
  asked: ${solved.asked}
  big idea: ${solved.big_idea}
  steps: ${solved.steps.map((s, i) => `${i + 1}. ${s}`).join('  ')}
  trap: ${solved.trap}${practiceProblem(solved, style, options) ? `\n  twin problem for "your turn": ${solved.twin}` : ''}

FACTS (computed by code; the only numbers you may use, besides the question's own, small integers and round estimates):
${factTable(facts)}

Length: about ${st.words[0]}–${st.words[1]} spoken words in total. Return only the JSON lesson plan.`;
}

export const REPAIR = (report) => `Your lesson plan was not accepted. Fix every error below (and the warnings where you can) and return the
complete corrected plan as one JSON object, not a list of changes.

${report}`;

// ───────────────────────────────────────── streamed lessons ─────────────────────────────────────────

/**
 * The question board, written while the question is still being solved (it needs no solution), so the lesson starts
 * within seconds. A small, fast call: the board shows and reads the question and colours its data.
 */
export function questionBoardSystem(style, options = {}) {
  const st = effectiveStyle(style, options);
  const example = JSON.parse(readFileSync(EXAMPLES[style], 'utf8'));
  return `You write the first board of a narrated lesson: the question board. A voice reads the question while the
board shows it; the rest of the lesson is written later by someone else, who keeps your colours.

The question board: ${st.roleText('question')}

Rules:
- "say" is read aloud word for word by a text-to-speech voice: plain English only. Read the question itself in full,
  in 2–4 beats, starting "Question N." Never read the answer options (they are on the board).
- No symbols or markup in "say": write "18 degrees Celsius", "kilojoules per kelvin", "10 to the minus 3". Show one
  thing and say another with [[shown|spoken]]: [[CaCO3|calcium carbonate]], [[ΔH|delta H]].
- Numbers in "say" as digits exactly as in the question ("4.12 kilojoules"); never round or change a number.
- On the board: the question as a "text" block in the board markup, with each given value and the unknown as a
  coloured phrase {colour#id|...} in the colour it will keep for the whole lesson, highlighted by a "highlight" cue
  when the voice says it ("at": words copied exactly from that beat's "say"). Then an "options" block (id "o") with
  the options exactly as given (none for an open question).${st.name === 'Teach from zero' ? '\n- Last beat: a one-line summary box "[situation] · [given] · want: [quantity]" (no solving).' : ''}
- Colours: ${QUANTITY_COLORS.join(', ')} (one per quantity); declare each in "colors" with what it stands for.

${MARKUP}

Return one JSON object: { "colors": { "<colour>": "<what it stands for>" }, "board": { "role": "question", "title": "Question N", "beats": [ { "say": "...", "show": [...], "cues": [...] } ] } }

Example (another question):
${JSON.stringify({ colors: example.colors, board: example.boards[0] }, null, 1)}`;
}

export function questionBoardPrompt(q) {
  return `QUESTION ${q.id} (title it "Question ${Number(q.id.replace(/\D/g, ''))}")
${q.text}
${q.options?.length ? `Options: ${q.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('   ')}` : '(open question: no options)'}`;
}

/**
 * Appended to the planner's prompt (after the question) for a streamed lesson: JSON Lines, from the board after the
 * question board when that is already playing (qboard), from the question board otherwise.
 */
export const STREAM_FORMAT = (qboard, colors) => `
STREAMED OUTPUT (this replaces "one JSON object" above). ${qboard ? 'The student is already watching the question board below, so' : 'The student watches each board as soon as it is ready, so'}
write the lesson as JSON Lines: one complete JSON object per line, nothing else (no code fences, no blank lines, no
text around them). Every line is shown to the student as soon as it is complete.
Line 1, the header: {"version":1,"style":"...","label":"...","topic":"...","colors":{...},"key_sentence":"...","answer":{...}}
${qboard ? `  Keep the question board's colours with the same meanings (${Object.entries(colors).map(([k, v]) => `${k}: ${v}`).join('; ')}); add more if needed.
` : ''}Then one line per board, in order, starting with ${qboard ? 'the board AFTER the question board' : 'the question board'}:
  {"role":"...","title":"...","layout":"...","derived":[...],"beats":[...]}   ("derived" only when the board needs it)
Each board is checked on its own as it arrives: cues point only at ids on the same board, "at" phrases are copied
from the same beat, and every number traces to the facts, the question, or a "derived" value of this or an earlier board.${qboard ? `
THE QUESTION BOARD (already written and playing; do not write it again):
${JSON.stringify(qboard)}` : ''}`;

/** Repair for a plan whose errors are all inside a few boards: only those boards come back. */
export const BOARDS_PATCH = (indexes, report) => `Your lesson plan was not accepted, and every error is inside board${indexes.length > 1 ? 's' : ''} ${indexes.join(', ')}
(0-based index in "boards"). Fix every error below (and the warnings where you can) and return only the corrected
board${indexes.length > 1 ? 's' : ''}, not the whole plan, as one JSON object: {"boards": {"<index>": <the complete corrected board>, ...}}.
If a fix needs a colour added to the colour key, add "colors": {...} with the new entries.

${report}`;

export const BOARD_REPAIR = (n, title, report) => `Board ${n} ("${title}") was not accepted. Fix every error below (and the warnings where you can) and
return that board alone, corrected, as one JSON object on one line (the same board format, nothing else).

${report}`;
