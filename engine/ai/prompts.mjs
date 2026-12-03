// Prompts for the two model stages. Everything the model is told about the format comes from the same schema,
// roles, styles and catalogue the validator enforces, so instructions and checks cannot drift apart.
import { readFileSync } from 'node:fs';
import { COMPONENTS } from '../plan/components.mjs';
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
const SECOND_OPINION = `Your solution will be compared with another solver's, so work it out on your own: from the definitions, balances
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

/** The rules every board is checked against, in one text for every writer (the planner's FORMAT, the one-board
 * prompt): what the voice can read, and where numbers may come from. */
export const SAY_RULE = '"say" is read aloud word for word by a text-to-speech voice: plain English only. No $, no markup, no symbols such ' +
  'as Δ × ÷ ° ⁻ ² ₂ (write "18 degrees Celsius", "delta V", or [[ΔV|delta V]] to show one thing and say another). ' +
  'Never start with stage directions like "Say warmly:". Say chemical symbols and formulas in words, or show one thing ' +
  'and say another: [[Rb-85|rubidium 85]], [[CaCO3|calcium carbonate]], [[H2O|water]].';
export const NUMBER_RULE = 'NUMBERS: every number on the board or in the narration must be one of the computed FACTS (at the precision you ' +
  'write it, any power of ten: 1.986 × 10^-25 is written $1.986 \\times 10^{-25}$), a number from the question or the ' +
  'twin problem, a small integer, or a one-significant-digit estimate (20, 100, 0.5). Never work a number out yourself: ' +
  'for any other number (a sum, a difference, a percentage, a unit conversion, a rounded intermediate), add it to that ' +
  'board\'s "derived" as an expression over fact names, e.g. "derived": [{ "name": "total_parts", "expr": "ratio + 1" }]; ' +
  'the harness computes it, and you write it at the precision you choose. Later boards may show it too.';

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
11. Write for the ear: short sentences, one idea each; units always spoken, in words; the key sentence phrased
    identically each time; no filler ("now let's go ahead and"); numbers as digits ("4.12 kilojoules per kelvin"),
    big ones as "101 thousand 325".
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
- ${SAY_RULE}
- Blocks appear when their beat starts; a block or cue with "at" waits until that phrase is spoken ("at": a phrase
  copied exactly from the same beat's "say"). "side": "right" puts a block in the right column (text left, picture right).
- Ids: letters, digits and _, unique within a board. Cues can only point at things on their own board.
- ${NUMBER_RULE}
- "pause": about 5 s for a prediction, a one-step calculation or an estimate; 6–7 s for the recap questions; 8–10 s
  for the twin problem. The beat after a pause reveals the answer.
- "layout": "split" when a drawing sits beside text (put the drawing on "side": "right"); "wide" otherwise.
- Long equations overflow the board: keep each math block short; split a long chain into two blocks.`;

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
  // The types whose guide gives every role its line need no list of roles besides (teach's guide is prose).
  const listed = roles.every((r) => new RegExp(`^- ${r}[ :(]`, 'm').test(GUIDES[style](st)));
  return `You write lesson plans for narrated teaching videos: full-screen boards that build up while a voice explains.
The engine draws everything from your plan; you never write coordinates or code.
${PRINCIPLES}

${GUIDES[style](st)}
${listed ? '' : `
Boards, in this order (roles):
  ${roles.map((r) => `${r}: ${st.roleText(r)}`).join('\n  ')}`}
Required: ${required}.${st.max ? ` At most: ${Object.entries(st.max).map(([r, n]) => `${n} ${r}`).join(', ')}.` : ''}
${FORMAT}

CATALOGUE
${catalogue()}

EXAMPLE of this explanation type (${st.name}), for another question. A real student rated the full-length version of
this lesson "wow, that was great". Match this example's depth and length for this type, its way of introducing symbols,
building equations from numbers, and explaining with pictures. Your lesson is for a different question: its own
picture, numbers and wording.
${JSON.stringify(example)}`;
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

/** Default titles of the boards that are not steps (the reference lessons'); the writer may write its own. */
const TITLES = { question: null, picture: 'Picture it: …', idea: 'The big idea', answer: 'Answer and sense check', spot: 'Spot it next time',
  your_turn: 'Your turn', recap: 'Recap: say it back' };

/**
 * The lesson's boards, decided by the harness before a word is written: the type's roles in their order and counts,
 * and one step board per step of the solver's analysis ("Step k of N · <the question it answers>"; consecutive steps
 * share a board when the type allows fewer, and choosing the option is the answer board's). Structure comes from
 * here, not from the writer's thinking: a required board that does not arrive is written by the harness (live.mjs).
 * Returns [{ role, title, answers?, optional? }] in order; optional entries (concept, formula) may be left out.
 */
export function lessonOutline(style, options = {}, solved = {}, { label = 'Question 1' } = {}) {
  const st = effectiveStyle(style, options);
  const roles = Object.keys(st.ranks).sort((a, b) => st.ranks[a][0] - st.ranks[b][0] || st.ranks[a][1] - st.ranks[b][1]);
  const asked = (solved.steps || []).filter((x) => !/\b(options?|choices?)\b/i.test(x)); // picking the option is the answer board's
  const n = Math.max(1, Math.min(asked.length, st.max?.step ?? asked.length));
  const groups = Array.from({ length: n }, (_, k) => asked.slice(Math.floor((k * asked.length) / n), Math.floor(((k + 1) * asked.length) / n)));
  return roles.flatMap((role) => {
    if (role === 'step') return groups.map((g, k) => ({ role, title: `Step ${k + 1} of ${n} · …`, answers: g.join(' Then: ') || solved.asked || '' }));
    if (!st.required[role]) return [{ role, optional: true }];
    return [{ role, title: role === 'question' ? label : TITLES[role] }];
  });
}

/** The outline as the writer reads it. */
function outlineText(outline, st, { qboard = false } = {}) {
  const line = (e) => {
    if (e.optional) return e.role === 'concept' ? '  (concept boards, 0–2, here only for fundamentals the steps need)'
      : `  (a ${e.role} board, here only if ${e.role === 'formula' ? 'the question rests on a textbook equation' : 'it helps'})`;
    const extra = e.role === 'step' ? `   answers: ${e.answers}` : e.role === 'question' && qboard ? '   (already playing: do not write it)' : '';
    return `  ${e.role.padEnd(9)} "${e.title}"${extra}`;
  };
  return `LESSON OUTLINE (decided for you: write exactly these boards, in this order, each as the guide for its role says;
a step's title keeps "Step k of N · " and ends with the question that step answers, in at most 8 words):
${outline.map(line).join('\n')}`;
}

/** The student's profile (a short text from the learner model), last in the prompt: it changes per student, and the
 * prompt before it stays a shared, cached prefix. */
export const studentSection = (learner) => (learner ? `\n\nSTUDENT (adapt the explanations to this student; never the structure or the numbers):\n${String(learner).trim()}` : '');

/**
 * The planner's request for one lesson (the user prompt; plannerSystem is the cached system prompt): the question,
 * the verified answer, the solver's analysis, the outline and the facts, then `stream` (the streamed output's format:
 * { qboard, colors } or {} for no question board yet), then the student's profile (options.learner), always last.
 */
export function plannerPrompt(q, solved, facts, verified, style, options = {}, { stream = null } = {}) {
  const st = effectiveStyle(style, options);
  const off = [options.practice === false && 'the "your turn" twin problem', options.recap === false && 'the recap',
    options.pauses === false && 'pauses'].filter(Boolean);
  const label = `Question ${Number(q.id.replace(/\D/g, ''))}`;
  return `Write the ${st.name} lesson plan for this question ("style": "${style}").
${off.length ? `The student turned off ${off.join(' and ')}: leave ${off.length > 1 ? 'them' : 'it'} out.\n` : ''}
QUESTION ${q.id} (label it "${label}")
${q.text}
${q.options?.length ? `Options: ${q.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('   ')}` : '(open question: no options)'}

VERIFIED ANSWER: ${verified.option ? `option ${verified.option}` : 'open question'}${verified.value !== undefined && verified.value !== null ? ` (computed value ${+verified.value.toPrecision(7)}${verified.unit ? ` ${verified.unit}` : ''})` : ''}. It was computed by code${q.key ? ' and matches the answer key' : ''}.${verified.option ? ` The answer board picks it with an "answer" cue on its options block.` : ' There are no options: show the answer in a box, with no options block and no answer cue.'}

THE SOLVER'S ANALYSIS (use it, improve the teaching; its steps are the outline's):
  asked: ${solved.asked}
  big idea: ${solved.big_idea}
  trap: ${solved.trap}${practiceProblem(solved, style, options) ? `\n  twin problem for "your turn": ${solved.twin}` : ''}

${outlineText(lessonOutline(style, options, solved, { label }), st, { qboard: !!stream?.qboard })}

FACTS (computed by code; the only numbers you may use, besides the question's own, small integers and round estimates):
${factTable(facts)}

Before each number you write that is not in FACTS or the question (a difference, a share, a conversion, a rounded
value, an estimate of two digits or more), put it in that board's "derived" first, as an expression over fact names.

Length: about ${st.words[0]}–${st.words[1]} spoken words in total.${q.concepts?.length ? '' : ' In the header, add "concepts": the 2–5 lower-case names of the concepts this lesson teaches (e.g. "limiting reagent").'} Return only the JSON lesson plan.${stream ? STREAM_FORMAT(stream.qboard ?? null, stream.colors ?? {}, stream.corrected) : ''}${studentSection(options.learner)}`;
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
${JSON.stringify({ colors: example.colors, board: example.boards[0] })}`;
}

export function questionBoardPrompt(q) {
  return `QUESTION ${q.id} (title it "Question ${Number(q.id.replace(/\D/g, ''))}")
${q.text}
${q.options?.length ? `Options: ${q.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('   ')}` : '(open question: no options)'}`;
}

/**
 * Appended to the planner's prompt (after the question) for a streamed lesson: JSON Lines, from the board after the
 * question board when that is already playing (qboard), from the question board otherwise. `corrected`: the solver's
 * correction of a question the playing board shows as it was misread ({ before, after }).
 */
export const STREAM_FORMAT = (qboard, colors, corrected = null) => `
STREAMED OUTPUT (this replaces "one JSON object" above). ${qboard ? 'The student is already watching the question board below, so' : 'The student watches each board as soon as it is ready, so'}
write the lesson as JSON Lines: one complete JSON object per line, nothing else (no code fences, no blank lines, no
text around them). Every line is shown to the student as soon as it is complete.
Line 1, the header: {"version":1,"style":"...","label":"...","topic":"...","colors":{...},"key_sentence":"...","answer":{...}}
${qboard ? `  Keep the question board's colours with the same meanings (${Object.entries(colors).map(([k, v]) => `${k}: ${v}`).join('; ')}); add more if needed.
` : ''}Then one line per board, in order, starting with ${qboard ? 'the board AFTER the question board' : 'the question board'}:
  {"role":"...","title":"...","layout":"...","derived":[...],"beats":[...]}   ("derived" only when the board needs it)
Each board is checked on its own as it arrives (the rules above: its own ids, "at" phrases from its own beats, every
number a fact, a question's number or a "derived" value of this or an earlier board).${qboard ? `
THE QUESTION BOARD (already written and playing; do not write it again):
${JSON.stringify(qboard)}` : ''}${qboard && corrected ? `
It shows the question as a quick reader copied it from the photo, and the solver, reading the original, corrected it:
  copied: ${corrected.before?.text}
  really: ${corrected.after?.text}
Open the next board with one short sentence that puts the student right ("On the paper it is really ..."), then go on.` : ''}`;

export const BOARD_REPAIR = (n, title, report) => `Board ${n} ("${title}") was not accepted. Fix every error below (and the warnings where you can) and
return that board alone, corrected, as one JSON object on one line (the same board format, nothing else).

${report}`;

// ───────────────────────────────────────── one board on its own ─────────────────────────────────────────

/**
 * The system prompt for one board written on its own: a board the checks refused (a repair), or one the lesson is
 * missing. The format, markup and number rule only, and no drawing's details (the request brings those of the board's
 * own drawings), so every call of every lesson shares it as a cached prefix, and a repair costs about 2–3k tokens
 * instead of the planner's whole conversation.
 */
export const BOARD_SYSTEM = `You write one board of a narrated lesson on its own: a full-screen board that builds up while a voice explains.
The rest of the lesson is written already, and the student may be watching it. The engine draws everything from the
board's JSON; you never write coordinates or code. The request says what to do: FIX a board the checks refused, or
WRITE a board the lesson is missing. It gives the lesson's question, verified answer, key sentence, colours and facts.

Reply with the board alone, as one JSON object on one line, nothing else:
{"role":"...","title":"...","layout":"wide|split","derived":[...],"beats":[{"say":"...","show":[...],"cues":[...]}]}
("derived" only when the board needs it; "pause": <seconds> on a beat only where the request allows pauses.)

- ${SAY_RULE}
- Blocks appear when their beat starts (or at "at": a phrase copied exactly from this beat's "say"). "side": "right"
  puts a block in the right column ("layout": "split"): text left, picture right.
- Cues fire when their "at" phrase is spoken ("at" copied exactly from the same beat's "say") and point only at ids on
  this board: "<id>", "<component id>.<part>", "<options id>.B".
- Ids: letters, digits and _, unique within the board.
- One colour per quantity, as in the colour key: {blue|...} in text, \\blue{...} in TeX, "color": "blue" in drawings.
- ${NUMBER_RULE}
- Keep each math block short (split a long chain into two blocks); a board holds one idea, at most about six blocks.
- FIX: change only what the errors name; keep every other word, block and cue as it was.
- WRITE: match the boards around it (their colours, symbols and voice); never repeat what they already said.

${catalogue({ components: [] })}`;

/** The lesson as every one-board request sees it: the same text for each request of a lesson, first, so requests of
 * the same lesson share it as a cached prefix too. */
function lessonBrief(plan, { twin = false } = {}) {
  const src = plan.source || {};
  // The twin problem's facts matter only to its own board.
  const facts = twin ? plan.facts : Object.fromEntries(Object.entries(plan.facts || {}).filter(([k]) => !/^twin_?/i.test(k)));
  const answer = plan.answer || {};
  return `QUESTION: ${src.text || ''}
${src.options?.length ? `Options: ${src.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('   ')}\n` : ''}VERIFIED ANSWER: ${answer.option ? `option ${answer.option}` : 'open question'}${answer.text ? ` (${answer.text})` : ''}
KEY SENTENCE (say it word for word where a board repeats it): ${plan.key_sentence || ''}
COLOURS (keep them): ${Object.entries(plan.colors || {}).map(([k, v]) => `${k}: ${v}`).join('; ')}
${twin && src.twin ? `TWIN PROBLEM (for "your turn"): ${src.twin}\n` : ''}FACTS (computed by code; the only numbers you may use besides the question's, small integers and one-digit estimates):
${factTable(facts)}`;
}

/** The derived values of the boards before board bi (usable by name), and the drawings a board uses. */
function boardExtras(plan, bi, board) {
  const derived = (plan.boards || []).slice(0, bi).flatMap((b) => b?.derived || []);
  const types = [...new Set(JSON.stringify(board || {}).match(/"type":"[a-z_]+"/g) || [])].map((t) => t.slice(8, -1)).filter((t) => COMPONENTS[t]);
  return `${derived.length ? `DERIVED (from earlier boards; usable by name): ${derived.map((d) => `${d.name} = ${d.expr}`).join('; ')}\n` : ''}` +
    `${types.length ? `${catalogue({ blocks: false, components: types })}\n` : ''}`;
}

/** A repair of one board: the lesson brief, the board, its errors (with fixes). `after` and `next` are the titles of the
 * boards it plays between, when known. */
export function boardRepairPrompt(plan, bi, report, { style, options = {}, after = plan.boards[bi - 1]?.title, next = plan.boards[bi + 1]?.title } = {}) {
  const board = plan.boards[bi], st = effectiveStyle(style || plan.style, options);
  return `${lessonBrief(plan, { twin: ['your_turn', 'drill'].includes(board.role) })}
${boardExtras(plan, bi, board)}
FIX board ${bi + 1} (${after ? `after "${after}"` : 'first'}${next ? `, before "${next}"` : ''}); role "${board.role}": ${st.roleText(board.role)}
${report}
THE BOARD:
${JSON.stringify(board)}`;
}

/** A board the lesson is missing, written on its own: `at` is where it goes in the plan (the boards before it are
 * plan.boards[0..at-1]). */
export function boardWritePrompt(plan, at, { role, title, style, options = {}, next = null, note = '' }) {
  const st = effectiveStyle(style || plan.style, options);
  const before = plan.boards[at - 1];
  const pauses = st.pauses[1] ? 'Pauses: only where this role asks for one; the beat after a pause reveals the answer.' : 'No pauses.';
  return `${lessonBrief(plan, { twin: role === 'your_turn' })}
${boardExtras(plan, at, null)}
WRITE the missing board (${at > 0 ? `after "${before?.title}"` : 'first'}${next ? `, before "${next}"` : ', the last board'}): role "${role}", title "${title}".
What it does (${st.name}): ${st.roleText(role)}
${pauses}${note ? `\n${note}` : ''}
${before ? `THE BOARD BEFORE IT (for its colours, symbols and voice):\n${JSON.stringify(before)}` : ''}`;
}
