// What the lesson writer is told: how to teach, how a board is written, the drawing tool, and each request. The roles,
// lengths and colours come from the schema the validator uses.
import { readFileSync } from 'node:fs';
import { COMPONENTS } from '../plan/components.mjs';
import { QUANTITY_COLORS, defaultBoardLayout, effectiveStyle } from '../plan/schema.mjs';
import { formatOptions } from '../shared/text.mjs';
import { questionNumberOf } from '../shared/question.mjs';
import { PEN_RULES } from './pen.mjs';
import { PROGRAM_RULES } from './program.mjs';
import { QUESTION_FORMAT } from './questions.mjs';

const EXAMPLES = Object.fromEntries(['teach', 'explain', 'quick', 'topic'].map((s) => [s, new URL(`./examples/compact-${s}.json`, import.meta.url)]));

const TEACHING = `You are a great private teacher at a board, with one student beside you. You talk, and you write and draw while you talk. What you write here is played back exactly like that: the voice reads every "say", and what stands in "show" appears on the board as it is said.

HOW YOU TEACH
1. Every step has a reason, and you say it before you take it ("we want the field at 5 cm, so the surface goes exactly there"). At any moment the student could answer "why are we doing this?".
2. Results come out in front of the student. Derive them, compute them line by line, or read them off the drawing; never announce one that could be seen coming out. A line of working says what was done to the line before it. No step is skipped because it is "easy algebra".
3. The drawing does the explaining. Point at it, build it part by part as you speak, and draw a new one whenever the situation changes. A board without a drawing needs a good reason (a few lines of algebra or a calculation are one).
4. Concrete before general: a real situation and small numbers first, the letters after, each letter introduced on the drawing.
5. Meet the wrong idea where it tempts ("it is tempting to use the whole charge here; but look at what lies inside"), say why it fails, and go on. It does not need a board of its own.
6. When a result is there, look at it: does the size make sense, what happens at zero, far away, or when something doubles?
7. Talk like a person who thinks along: short sentences, "we" and "you", everyday words, the exact term once it is needed. The voice explains; the board holds what is worth keeping (a drawing, a line of maths, a few words). Never read the board aloud.
8. Say each thing once and move on. No announcements ("In this lesson we will…", "Now let's look at…"), no filler ("As we can see", "Simply put"), no praise, no summary of what was just said, no second thoughts ("wait", "careful, actually"): what you say is settled.

WEAK: "Now apply the formula. E equals the enclosed charge over four pi epsilon zero r squared. That gives 1350 newtons per coulomb."
GOOD: "How much of the 3 nanocoulombs sits inside our surface? It reaches half way out. Half the radius is an eighth of the volume, so an eighth of the charge. [then, as its own beat] Only that eighth pushes on our probe. Put it into the field of a point charge, 5 centimetres away."`;

const FORMAT = String.raw`HOW A BOARD IS WRITTEN
{"role":"…","title":"…","beats":[{"say":"…","show":[…],"cues":[…],"pause":5}]}
- A beat is one thing said (one to three sentences) and the one thing that appears with it. A board has 3–7 beats and one subject; it starts empty, so draw or write again what it still needs. Beside a drawing there is room for about five lines of maths, each up to half a board wide: longer working goes on over a second board, a long line is split in two.
- "say" is spoken by a voice: plain words, no symbols, TeX or markup; numbers as digits, units in words ("5 centimetres"), letters as they are said. [[shown|spoken]] when the subtitle should differ. Never read out answer options.
- "pause" (seconds, 4–7) only right after you really asked the student something; the player waits for them. The next beat gives the answer.
- "title": what this board settles, in a few words ("How much charge is inside?"), never "Introduction" or "The formula".
- "at":"words" on a block makes it appear when those words of its beat are said; without it, with the beat.

WHAT CAN BE SHOWN (each entry of "show" is one of these; "side":"right" puts it in the right column)
- {"math":"\\blue{E} = \\frac{kQ}{r^2}"} one line of maths in TeX. One line per step.
- {"text":"…"} a few words; {"list":["…","…"]}; {"type":"note","text":"…"} handwritten aside.
- {"type":"box","kind":"idea|rule|warn|answer","title":"…","text":"…"} for the few things worth framing: a result, a rule, a trap.
- {"type":"table","rows":[["…"],…]} (first row is the header); {"code":["line","line"]} for program code only.
- {"options":true,"id":"o"} the question's own answer options.
- {"draw":["python line","python line"],"id":"s","side":"right"} A DRAWING, see below.
- {"type":"bars","id":"b","rows":[{"label":"…","segments":[{"id":"w","value":2,"label":"2 kJ","color":"green"}]}],"total":{"label":"…"}} amounts compared as lengths.
- {"type":"diagram","id":"d","direction":"right|down|cycle","nodes":[{"id":"a","label":"…"}],"arrows":[{"from":"a","to":"b","label":"…"}]} a chain of causes or a process; never a picture of a thing.
- {"type":"molecule","id":"m","atoms":[{"el":"O","p":[0,0,0]}],"bonds":[[0,1,1]]} a turning 3D molecule (positions in Å).
In text: $TeX$ (\\ce{} for chemistry), **bold**, {blue|coloured words}, \\$ for a dollar sign. In TeX: \\blue{…} \\orange{…} and so on.
- One colour for one quantity through the whole lesson, in words, maths and drawings alike; "colors" in the header says which (${QUANTITY_COLORS.join(', ')}; yellow is emphasis, pink is a warning).
- "cues" point while you talk: ["hl","s.E","words said"] makes a part of drawing s (or a block's id) glow at those words; ["ans","o.B","words"] picks an option.

THE DRAWING TOOL
"draw" holds a short Python program, one string a line. It has the lesson's facts by name, what "scene" in the header defines, and these calls:
${PEN_RULES}
A new drawing on the same side of the board takes the place of the one before: that is how a picture changes. Draw it again with the change, and say what changed.
A drawing is true: an arrow points the way you say and is as long as its value, a weight points down, a winding path winds. Read each line once more against what the voice says about it.
Make drawings big and plain: what matters in colour, the rest grey; at most about eight labels. Use the real numbers and functions of the lesson, so the drawing is right by itself. Let the parts come as you name them (when="…").
Example: {"draw":["circle((0,0), 10, color='green', fill=True, label='ball')","circle((0,0), r, color='orange', dashed=True, label='our surface', when='surface goes exactly there')","for a in range(0, 360, 45): arrow(polar(r, a), polar(r + 3, a), color='blue', label='E' if a == 0 else '', when='points straight out')"],"id":"s","side":"right"}
Next to it, a graph of the same thing: ["axes('r (cm)', 'E (N/C)', xticks={10: 'R'})","curve(lambda r: E_R*r/10 if r < 10 else E_R*(10/r)**2, 0, 30, color='blue')","point((5, E_in), 'here', color='orange')"]

NUMBERS
- Every number the student sees or hears was computed: a fact by its name, {{Q_in}} or {{Q_in:3}} (significant figures; 4 without), also in "say"; or {{expression}} of facts. Typed as digits are only the question's own numbers and small whole ones.
- What you say about a number must be true of it: "half", "three times", "a bit less than". Check it against the values before you write it. A comparison with everyday things ("like a car battery") has numbers in it too: only one the program computed, or none.
- A new value for one board: "derived":{"x":["expression of facts","unit"]} after "beats".`;

/** The start every writer's prompt shares: the planner's styles, repairs and mid-lesson changes read it from one cache. */
export const SHARED_CORE_SYSTEM = `${TEACHING}

${FORMAT}`;

/** Strip blank lines and full-line comments from Python code, capped at maxLines. */
export function compactPython(code, maxLines = 25) {
  if (typeof code !== 'string') return '';
  const lines = code.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim() && !l.trimStart().startsWith('#'));
  return lines.length > maxLines ? [...lines.slice(0, maxLines), '# ...'].join('\n') : lines.join('\n');
}

const LESSON_DESIGN = `HOW TO PLAN IT
- Find what makes this idea hard: what does a student believe before it, and what has to be seen for it to click? The lesson is built around that moment.
- One idea. If the request is wider, teach its first building block, say so in the title, and name what comes after in "next".
- Choose the boards this idea needs, in the order it needs them, as many as it takes: a small idea is done in 4–5 boards, a hard one may take 12. No fixed pattern. Their "role" only says what a board mostly is: hook (a situation that raises the question), picture, build (reasoning, deriving, explaining), example (real numbers, worked in full), mistake, try (the student's own question), recap.
- Start with a situation the student can see and a question it raises, drawn on the first board; no definitions first. That situation comes back when the idea can answer it.
- Every idea of the lesson is used on numbers at least once, with every line of the calculation shown.
- One "try" board near the end: the first practice question in full, a pause, then its working. It is a case the lesson has not worked out, so knowing the example is not enough. Say nothing before the pause that gives part of it away.
- End when it is done. If a last board helps, it is one drawing or one line that holds the whole idea; not a list of what was said.
- Use only what "knows" lists and what the lesson has built. When the student starts from zero, build that first.

THE HEADER (first turn, one JSON line) decides it:
- "think" comes first: 120–250 words of your own thinking, for nobody else. What does a student believe before this lesson, and what must they see for it to click? Which situation shows it? Which drawing carries it, and what changes in it from board to board? What is derived, in which steps? Where do they slip? What can be left out?
- "title" (≤ 8 words, what gets understood), "topic", "goal" ("After this lesson you can …"), "knows" (1–3 things it leans on), "next" (what follows), "concepts" (2–4 names).
- "outline": the boards, in order, each as "role: what the student sees or understands on it that they did not before".
- "hook": the situation of the first board with its numbers, one or two sentences.
- "key_sentence": the idea in one plain sentence, ≤ 16 words, no symbols. The lesson says it, in these or nearly these words, where it clicks.
- "colors": {"blue":"what it stands for", …}.
- "example": {"question":"the worked problem in full","python":"…"}: the program computes every number of the hook, the boards and the example with fact(…), wrong results worth showing with mistake(…), and ends with answer(…). Define functions there too (E = lambda r: …); drawings can use them.
- "scene": Python lines (may be []) defining the drawings that come back: "def ball(): …" with the drawing calls inside; a board then writes ["ball()", "arrow(…)"].
- "practice": two questions in the form below. The first is the "try" board: numbers, 1–3 steps. The second is one step harder and stays for later.
${QUESTION_FORMAT}
${PROGRAM_RULES}
- "answer": {"text":"the example's result in one line"}.`;

// A lesson that solves a question: its answer is known and computed, so the boards follow the solution. Which boards and how
// long is in the request (lessonOutline, lessonBudget), sized by the solution's steps.
const SOLVING = `The question is solved and its answer verified; you teach the way there. The question board is already playing: start after it.
The header (first line) may bring "scene": Python lines defining the drawings that come back ("def tank(): …").
- Steps: each finds one thing, and its title says which ("Step 1 of 3 · How much energy in all?"). Say why we need it, write the relation, put the numbers in, look at what comes out (sign, unit, size). A new term or letter is explained in the sentence that first uses it.
- answer: pick the option with the "ans" cue (an open question gets its result in a box), compare with the estimate, and show the likeliest wrong way with its number ({{trap_name}}, if there is one) and why it is wrong.
- spot: the clue that tells this kind of question from others, and what to do when you see it. One or two sentences.
- The key sentence is said word for word where it clicks`;
const GUIDES = {
  teach: {
    text: (st) => `TEACH FROM ZERO: the student has never seen this.
${SOLVING}, and again at the end.
- picture: the situation of the question, built part by part; at its end the student is asked something they can only guess, and the guess is answered.
- concept (at most ${st.max?.concept ?? 2}, only when a step would be lost without it): one thing the steps need, from the drawing to its name, letter and unit.
- idea: the one principle, why it holds here, and what it lets us do step by step.
- formula: only when the question is about a textbook equation: where it comes from.
- recap: the same idea turned round into a small new question, a pause, and its answer.
- Ask for a guess or a one-step calculation before you give it, as often as the request allows.`,
  },
  explain: {
    text: () => `EXPLAIN WHILE SOLVING: the student wants to understand this question; everything is explained when the solution needs it. No boards of theory, no recap.
${SOLVING}, and once more in "spot".
- idea: the situation as a drawing, built as its parts are named, the key idea and what it lets us do.`,
  },
  quick: {
    text: () => `QUICK SOLVE: the student knows the subject and revises. Direct and clean, no pauses.
${SOLVING}.
- idea: the key idea in one or two sentences, with a drawing if it makes the idea instant.
- A term gets one clause when it is first used, no more.`,
  },
  topic: {
    format: 'the header in the first turn, one board per line in the second',
    text: (st) => `A LESSON ON ONE IDEA, usually ${st.minutes[0]}–${st.minutes[1]} minutes (${st.words[0]}–${st.words[1]} spoken words): as long as the idea needs, never padded.
${LESSON_DESIGN}`,
  },
};

/** The writer's system prompt for one lesson style: the shared core, the style's guide, and its example lesson. */
export function plannerSystem(style) {
  const st = effectiveStyle(style);
  const { version, style: _, label, facts, source, boards, answer, ...header } = JSON.parse(readFileSync(EXAMPLES[style], 'utf8'));
  const shownBoards = style === 'topic' ? boards : boards.filter((b) => b.role !== 'question');
  const example = [{ ...header, answer: { text: answer.text } }, ...shownBoards.map(({ derived, ...board }) => {
    if (board.layout === defaultBoardLayout(board)) delete board.layout;
    return derived ? { ...board, derived } : board;
  })];
  const guide = GUIDES[style];
  return `${SHARED_CORE_SYSTEM}

${guide.text(st)}

Write JSON Lines: ${guide.format || 'the header, then one board per line'}. No code fences. Leave out version, style, label, facts, answer.option.
EXAMPLE (${st.name}): how it should feel. Match its depth and its way of talking, not its boards.
${example.map((line) => JSON.stringify(line)).join('\n')}`;
}

export function boardNumber(v) {
  if (typeof v !== 'number') return JSON.stringify(v);
  const a = Math.abs(v);
  if (a && (a >= 1e6 || a < 1e-3)) {
    const [m, e] = v.toExponential().split('e');
    return `${+Number(m).toPrecision(10)} × 10^${Number(e)}`;
  }
  return String(+v.toPrecision(10));
}

export const factTable = (facts) => {
  const entries = Object.entries(facts || {});
  const fmt = ([k, f]) => `  ${k} = ${boardNumber(f.value)}${f.unit ? ` ${f.unit}` : ''}${f.means ? `   (${f.means})` : ''}`;
  const normal = entries.filter(([, f]) => f?.trap !== true).map(fmt);
  const traps = entries.filter(([, f]) => f?.trap === true).map(fmt);
  return [
    normal.join('\n'),
    traps.length ? `TRAP NUMBERS (use only to contrast the mistake, never as the answer):\n${traps.join('\n')}` : '',
  ].filter(Boolean).join('\n');
};

const TITLES = { question: null, picture: 'Picture it: …', idea: 'The big idea', answer: 'Answer and sense check', spot: 'Spot it next time',
  recap: 'Recap: say it back', mistake: 'The usual mistake', try: 'Your turn' };

const solutionSteps = (solved) => (solved.steps || []).filter((x) => typeof x === 'string' && x.trim() && !/\b(options?|choices?)\b/i.test(x));
// Spoken words of a question lesson: its fixed part (question, idea, answer, takeaway) and each step of the solution.
const WORDS = { quick: [100, 50], explain: [150, 75], teach: [200, 90] };
// A one-step problem needs no picture, theory or recap board: the idea board carries the picture when it helps.
const ONE_STEP_DROPS = new Set(['picture', 'concept', 'formula', 'recap']);

/**
 * The length of a question lesson, sized by its solution: the boards it has, its spoken words and its pauses grow
 * with the solution's real steps (1 for a one-step problem, at most 5), within the style's own range. The writer is
 * told it in its request; the plan keeps it (plan.budget) and the validator judges the lesson by it. Topic lessons
 * keep their style's range (null).
 */
export function lessonBudget(style, solved = {}) {
  if (!WORDS[style]) return null;
  const st = effectiveStyle(style), n = Math.max(1, Math.min(5, solutionSteps(solved).length || 1));
  const roles = Object.keys(st.required).filter((r) => n > 1 || !ONE_STEP_DROPS.has(r)), optional = n > 1 && Object.keys(st.ranks).some((r) => !st.required[r]);
  const [base, each] = WORDS[style], lo = Math.min(base + each * n, st.words[1]), steps = Math.min(n, st.max?.step ?? n);
  const pauses = style === 'teach' ? [Math.min(n, st.pauses[0]), Math.min(n + 2, st.pauses[1])] : [...st.pauses];
  return { roles, boards: [roles.length, roles.length - 1 + steps + (optional ? 1 : 0)], words: [lo, Math.min(Math.round(lo * 1.35), st.words[1])], pauses };
}

export function lessonOutline(style, solved = {}, { label = 'Question 1', budget = lessonBudget(style, solved) } = {}) {
  const st = effectiveStyle(style);
  const asked = solutionSteps(solved);
  const roles = Object.keys(st.ranks).sort((a, b) => st.ranks[a][0] - st.ranks[b][0] || st.ranks[a][1] - st.ranks[b][1])
    .filter((r) => !budget || budget.roles.includes(r) || (!st.required[r] && asked.length > 1));
  const n = Math.max(1, Math.min(asked.length, st.max?.step ?? asked.length));
  const groups = Array.from({ length: n }, (_, k) => asked.slice(Math.floor((k * asked.length) / n), Math.floor(((k + 1) * asked.length) / n)));
  return roles.flatMap((role) => {
    if (role === 'step') return groups.map((g, k) => ({ role, title: `Step ${k + 1} of ${n} · …`, answers: g.join(' Then: ') || solved.asked || solved.big_idea || '' }));
    if (!st.required[role]) return [{ role, optional: true }];
    return [{ role, title: role === 'question' ? label : TITLES[role] }];
  });
}

function outlineText(outline, { qboard = false } = {}) {
  const line = (e) => {
    if (e.optional) return e.role === 'concept' ? '  (concept boards, 0–2, here only for fundamentals the steps need)'
      : `  (a ${e.role} board, here only if ${e.role === 'formula' ? 'the question rests on a textbook equation' : 'it helps'})`;
    const extra = e.role === 'step' ? `   answers: ${e.answers}` : e.role === 'question' && qboard ? '   (already playing: do not write it)' : '';
    return `  ${e.role.padEnd(9)} "${e.title}"${extra}`;
  };
  return `LESSON OUTLINE (write these boards in order; step titles keep "Step k of N · " + ≤8-word question):\n${outline.map(line).join('\n')}`;
}

export const studentSection = (learner) => {
  const text = String(learner ?? '').trim();
  if (!text) return '';
  return `\n\nSTUDENT (adapt explanations, never structure or numbers):\n${text}\n- Secure concepts: 1 brief clause only, move on.\n- Shaky concepts: add a 1-line recall and aim the trap or prediction pause at their past slip.`;
};

export function plannerPrompt(q, solved, facts, verified, style, learner = null, { stream = null, budget = lessonBudget(style, solved) } = {}) {
  const st = effectiveStyle(style);
  const [words, boards, pauses] = budget ? [budget.words, budget.boards, budget.pauses] : [st.words, null, st.pauses];
  const label = `Question ${questionNumberOf(q)}`;
  const py = compactPython(solved.python, 25);
  return `Write the ${st.name} lesson plan for this question.
QUESTION ${q.id} (label it "${label}")
${q.text}
${q.options?.length ? `Options: ${formatOptions(q.options)}` : '(open question: no options)'}

VERIFIED ANSWER: ${verified.option ? `option ${verified.option}` : 'open question'}${verified.value != null ? ` (computed value ${+verified.value.toPrecision(7)}${verified.unit ? ` ${verified.unit}` : ''})` : verified.exact ? ` (${verified.exact})` : ''}. Computed by code${q.key && q.key === verified.option ? ' and matches the answer key' : ''}.${verified.option ? ' Answer board picks it with an "answer" cue on its options block.' : ' Show the answer in a box; no options block or answer cue.'}

THE SOLVER'S ANALYSIS (use it, improve the teaching):
${[solved.asked && `  asked: ${solved.asked}`, solved.big_idea && `  big idea: ${solved.big_idea}`, solved.visual && `  visual anchor: ${solved.visual}`, solved.trap && `  trap: ${solved.trap}`].filter(Boolean).join('\n')}
${py ? `\nVERIFIED METHOD (Python; match its formulas, order, and units; translate math to plain words and TeX — never copy Python syntax onto the board):\n${py}\n` : ''}
${outlineText(lessonOutline(style, solved, { label, budget }), { qboard: !!stream?.qboard })}

FACTS (computed by code; the only numbers you may use besides question values, small integers and round estimates):
${factTable(facts)}

LENGTH (sized to this problem; say each thing once): ${boards ? `${boards[0]}–${boards[1]} boards in all, the question board included; ` : ''}about ${words[0]}–${words[1]} spoken words; ${pauses[0] === pauses[1] ? pauses[0] : `${pauses[0]}–${pauses[1]}`} pauses.${q.concepts?.length ? '' : ' In the header, add "concepts": 2–5 lower-case concept names.'}${streamFormat(stream?.qboard ?? null, stream?.colors ?? {}, stream?.corrected)}${studentSection(learner)}`;
}

const streamFormat = (qboard, colors, corrected = null, firstRole = 'question') => `
STREAMED OUTPUT: header first, then boards in order${qboard ? ', starting AFTER the question board (already playing; do not write it again)' : `, starting with the ${firstRole} board`}.${qboard && Object.keys(colors || {}).length ? `
Keep the question board's colours (${Object.entries(colors).map(([k, v]) => `${k}: ${v}`).join('; ')}); add more if needed.` : ''}${qboard && corrected ? `
The solver corrected a quick-reader copy error:
  copied: ${corrected.before?.text}
  really: ${corrected.after?.text}
Open the next board with one short correction ("On the paper it is really ..."), then continue.` : ''}`;

// Shares SHARED_CORE_SYSTEM prefix with plannerSystem & CHANGE_SYSTEM so repair/write calls hit warm KV cache.
export const BOARD_SYSTEM = `${SHARED_CORE_SYSTEM}

SINGLE-BOARD MODE: Request says FIX or WRITE. Reply with one single-line JSON object:
{"role":"...","title":"...","beats":[{"say":"...","show":[...],"cues":[...]}],"derived":{...}}
- Keep math short; ≤ ~6 blocks/board. FIX: change only what errors name. WRITE: match neighbours without repeating.`;

function lessonBrief(plan) {
  const src = plan.source || {}, answer = plan.answer || {};
  return `QUESTION: ${src.text || ''}
${src.options?.length ? `Options: ${formatOptions(src.options)}\n` : ''}VERIFIED ANSWER: ${answer.option ? `option ${answer.option}` : 'open question'}${answer.text ? ` (${answer.text})` : ''}
KEY SENTENCE (word for word when repeated): ${plan.key_sentence || ''}
COLOURS (keep): ${Object.entries(plan.colors || {}).map(([k, v]) => `${k}: ${v}`).join('; ')}
FACTS (computed by code):
${factTable(plan.facts)}`;
}

/** A board as its writer wrote it: a drawing by its lines, not by the shapes they came to. */
export const asWritten = (board) => {
  const drawings = new Set();
  const beats = (board?.beats || []).map(({ show, cues, ...beat }) => ({ ...beat, ...(show?.length && { show: show.map((b) => { if (b?.type !== 'drawing') return b; drawings.add(b.id); const { type, code, panels, ...place } = b; return { draw: code, ...place }; }) }),
    ...(cues?.length && { cues: cues.filter((c) => !(c.do === 'reveal' && drawings.has(String(c.target).split('.')[0]))) }) }));
  return JSON.stringify({ ...board, beats });
};
const derivedBefore = (plan, bi) => {
  const derived = (plan.boards || []).slice(0, bi).flatMap((b) => b?.derived || []);
  return derived.length ? `DERIVED (earlier boards; usable by name): ${derived.map((d) => `${d.name} = ${d.expr}`).join('; ')}\n` : '';
};

export function boardRepairPrompt(plan, bi, report, { style, after = plan.boards[bi - 1]?.title, next = plan.boards[bi + 1]?.title } = {}) {
  const board = plan.boards[bi], st = effectiveStyle(style || plan.style);
  return `${lessonBrief(plan)}
${derivedBefore(plan, bi)}FIX board ${bi + 1} (${after ? `after "${after}"` : 'first'}${next ? `, before "${next}"` : ''}); role "${board.role}": ${st.roleText(board.role)}
${report}
THE BOARD:
${asWritten(board)}`;
}

/** A drawing that came out empty, sent back alone: its lines, what went wrong and what the voice says while it is drawn. */
export function drawingRepairPrompt(plan, bi, block, errors) {
  const board = plan.boards[bi];
  return `FIX the drawing on board ${bi + 1} ("${board?.title || ''}"): its program failed. Reply with one JSON object: {"draw":["line","line"]}.
WHAT THE VOICE SAYS ON THIS BOARD: ${(board?.beats || []).map((b) => b?.say).join(' ')}
COLOURS (keep): ${Object.entries(plan.colors || {}).map(([k, v]) => `${k}: ${v}`).join('; ')}
FACTS (there by name):
${factTable(plan.facts)}
WHAT WENT WRONG: ${errors.join('; ')}
THE PROGRAM:
${block.code.join('\n')}`;
}

// ── What a board says ─────────────────────────────────────────────────────────────────────────
export const SKIP_KEYS = new Set(['type', 'id', 'side', 'at', 'color', 'kind', 'expr', 'do', 'target']);
/** The text a board shows (not its ids, colours or layout): what a check needs to read. */
export function boardTexts(board) {
  const out = [];
  const walk = (v, key) => {
    if (typeof v === 'string') { if (!SKIP_KEYS.has(key) && v.trim()) out.push(v); }
    else if (Array.isArray(v)) v.forEach((x) => walk(x, key));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  for (const beat of board?.beats || []) for (const blk of beat?.show || []) if (blk?.type === 'drawing') out.push(...COMPONENTS.drawing.texts(blk)); else walk(blk);
  return out;
}
