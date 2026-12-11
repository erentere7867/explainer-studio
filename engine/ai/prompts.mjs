// Planner and single-board prompts derived from the same schema, styles and component catalogue as the validator.
import { readFileSync } from 'node:fs';
import { COMPONENTS } from '../plan/components.mjs';
import { QUANTITY_COLORS, catalogue, defaultBoardLayout, effectiveStyle } from '../plan/schema.mjs';
import { formatOptions } from '../shared/text.mjs';
import { questionNumberOf } from './question-board.mjs';

const EXAMPLES = Object.fromEntries(['teach', 'explain', 'quick', 'topic'].map((s) => [s, new URL(`./examples/compact-${s}.json`, import.meta.url)]));

const CURRENCY_RULE = String.raw`Escape literal dollars in board text (JSON: {"text":"\\$12.50"}); unescaped $ delimit math.`;
const SAY_RULE = '"say" is read verbatim: no math, markup or stage directions. Spell symbols or use [[ΔV|delta V]]. Do not read question options.';
const NUMBER_RULE = 'NUMBERS: FACTS, question values, 0–12 or 1-sf estimates. Compute via {{expr}} or {{expr:sf}} (1–10 sf, default 4), or "derived":[{"name":"x","expr":"..."}] after "beats" (optional unit, means). Use exact FACTS names or earlier "derived" names only. Name a needed question quantity using its given literal and unit: {"name":"depth","expr":"1.2","unit":"m"}.';
const LAYOUT = 'Default layout: split with right-side blocks, else wide.';

const PRINCIPLES = `PRINCIPLES (style guide sets length, pauses, concept boards):
1. Puzzle first, tools just in time.
2. Orient with board: state plan; title steps "Step k of N · [question]"; re-show used results (boards wipe screen).
3. Symbols: picture → words → symbol → unit aloud → value (≤ 2 new/board).
4. Concrete numbers + picture before symbolic equations.
5. One colour/quantity: {blue|..}, \\blue{..}, "color":"blue"; declare in "colors" (${QUANTITY_COLORS.join(',')}; yellow/pink=emphasis/warn).
6. One reusable picture doing the reasoning, revealed part by part.
7. One focal area/board: 30–65 s, ≤ ~6 blocks, keywords/equations only; 3–6 crisp beats (12–28 words, reveal→takeaway, bridge from prior result); box result.
8. Pause on predictions, 1-step calcs, estimates, recap; reveal next beat.
9. Estimate before exact; sense-check sign, size, comparison, trap.
10. Signs as viewpoint ("reaction's side: out is minus"), not rule list.
11. Write for ear: short sentences, units in words, digits ("101 thousand 325"), exact key_sentence, no filler.
12. Teach recognition clues and ordered recipe.`;

const FORMAT = `FORMAT: Board keys: role, title, layout (wide|split|half|model), beats, derived. Require role, title, beats.
Beat keys only: "say", "show", "cues", "pause". Require "say"; show/cues are arrays.
- ${SAY_RULE}
- ${NUMBER_RULE}
- ${CURRENCY_RULE}
- "side" on show entries only; "at" is an exact phrase from this beat's "say". IDs unique per board ([A-Za-z][A-Za-z0-9_]*). Pauses: 4–6 s (6–7 s recap), answer next beat.`;

/** Shared cached prefix across all planner styles and mid-lesson changes. */
export const SHARED_CORE_SYSTEM = `Write narrated-video lesson plans in JSON (engine draws layout; no coordinates/code).
${PRINCIPLES}
${FORMAT}
CATALOGUE
${catalogue({ compact: true })}`;

/** Pedagogical craft rules for topic lessons. */
export const TEACHING = `HOW TO TEACH
1. One idea/board; each answers what the previous opened and sets up the next.
2. Problem before tool: hook's puzzle is solved during builds; recap confirms it.
3. Thing → picture → words → name → symbol (definition after example).
4. Start from what the student knows; state the link aloud.
5. Concrete friendly numbers before general formulas; explain every term in words.
6. Sync voice and visual: reveal drawing parts with "at" as named; say where to look; never contradict or read the board verbatim.
7. One picture and fixed quantity colours carry the whole lesson.
8. Make the student think before telling (ask, pause, answer first then reason).
9. Name the wrong idea as a student would, grant its appeal, break it with one concrete case.
10. At most one everyday analogy, stating where it breaks.
11. Sense-check size, sign, or extreme case aloud.
12. Talk directly ("you", "we"), short plain sentences, no filler/hype/praise ("in this video", "simply", "obviously").
13. Leave space (≤ ~5 items/board); recap with exact key sentence, mistake to avoid, and next topic.`;

const DRAWING = `DRAWINGS
- Picture board: 1 drawing with ≥3 parts revealed via cues; example board re-shows it or draws its own. Avoid text-only slides.
- Pick kind: relationship → graph; spatial/forces/geometry → sketch; split/comparison → bars; process/causes → diagram (never geometry); vectors at points → field; scale/intervals → number_line.
- Declare all shapes/parts in the drawing block up front (later beats only reveal/highlight them, one block/id per board).
- Code goes in {"type":"code","lines":[...]} (indented with spaces), traced via table/diagram, never math.
- Side-column diagrams run "down" (chains >4 always "down" or wide). "figure" holds catalogue drawings side-by-side only, never sketch shapes. Out/into-page vectors use a small labelled circle.
- Sketch example (coordinate window, 3–7 well-spaced shapes, short plain labels, no TeX): {"type":"sketch","id":"s","side":"right","x":[0,10],"y":[0,6],"shapes":[{"id":"path","kind":"curve","points":[[1,1],[4,2],[7,4],[9,5]],"color":"grey","label":"path"},{"id":"step","kind":"arrow","from":[4,2],"to":[6,3.3],"color":"blue","label":"tiny step"},{"id":"ang","kind":"angle","at":[4,2],"start":33,"end":72,"label":"θ"}]} with {"do":"reveal","target":"s.step","at":"one tiny step"}. segment/arrow/rect/brace use from/to; point/circle/label use at; angle uses at+start/end (deg, 0=right, 90=up); polygon/curve use points.`;

const TOPIC_DESIGN = `LESSON DESIGN (decide it in the header, then teach exactly that)
- Scope: ONE load-bearing idea. A broad or two-part topic: teach the first part, name the rest in "next", say so in the title. A relationship between two quantities is one idea.
- Prerequisites: "knows" lists 2–3 real prerequisites. If the student lacks one or asks to start from zero, teach it as the first build. Example, mistake, try and key sentence use only "knows" and the builds.
- One carrying situation: the hook's specific, believable situation and its numbers recur in the picture and the builds; the build that earns it resolves the puzzle once, with those numbers.
- Hook and picture: words and measured quantities only (no formula, equation or symbol); the puzzle stays open. The first formula enters in a build, with one sentence on why we want it and what each term means.
- General method: never the special case where the idea collapses (straight line, right angle, zero). The example needs the real method of a first textbook exercise, one step harder than the builds, with small friendly numbers.
- Picture: ONE drawing of the hook's situation, 3–6 named parts revealed in order. Builds: 1–3, each one new idea (plain words → name → symbol → unit).
- Mistake: the slip students make when USING the idea (not the hook's puzzle), in a student's words, broken by one concrete case. Try: a new case matching the goal (1–2 mental steps), then its answer and one-line reason.
- Key sentence: ≤16 plain words, sayable aloud, no symbols, one idea. 2–3 fixed quantity colours. Every statement true; name the convention where conventions differ.
THE HEADER (first line) carries the design:
- "plan": ≤40 words of notes: the situation and why it needs no formula yet; the special case avoided; the build where the first formula enters.
- "hook": the situation and its numbers in one line. "goal": "After this lesson you can …". "knows": prerequisites. "next": what to learn after.
- "example": {"question": the worked example asked in full, or "" when it is not numeric; "python": a program computing every number the lesson works out: the hook puzzle's resolution and each number the example shows}. Python: fact(name, value, unit="", means="") for each of them and answer(value, unit="") for the example's result (when the result is an expression, also record its value at one point with fact()); imports only math, fractions, decimal, statistics, itertools, collections, sympy, numpy; never print.
- On the boards, write every worked-out number as {{fact_name}} or {{fact_name:3}} (3 significant figures): the engine fills in the computed value, so it is right by construction. Only the hook's givens and small counts are typed as digits.`;

const GUIDES = {
  teach: {
    includesRoleList: false,
    text: () => `TYPE: TEACH (length and pauses: as the request says)
Teach from scratch: question (full text read, options shown not read) → picture (prediction pause) → concept boards only as needed → idea+plan → steps → optional formula → answer (sense check+trap) → spot → recap. Say each thing once.`,
  },
  explain: {
    includesRoleList: true,
    text: (st) => `TYPE: EXPLAIN (length and pauses: as the request says)
Explain concepts inline when first used (1–2 plain sentences); no concept/picture/recap boards.
- question: read full question (not options) + 1-line summary.
- idea: picture (parts revealed), key sentence, 2–4 step plan.
- step (1..${st.max.step}): explain new terms inline, numbers → symbols, box result.
- formula: optional, only if question centres on a textbook equation.
- answer: answer cue, 1 sense check, 1-sentence trap.
- spot: recognition clues, 3–4 step recipe, exact key sentence.`,
  },
  quick: {
    includesRoleList: true,
    text: (st) => `TYPE: QUICK (length: as the request says; 0 pauses)
Revise directly: justify steps, define each new concept in 1 clause. No pauses/concept/picture/formula/recap boards.
- question: read full question (not options).
- idea: key sentence + 1-line plan (picture only if instant).
- step (1..${st.max.step}): calc with units, box result (2 short steps may share a board).
- answer: answer cue + 1 sense check.
- spot: 1-sentence recognition + exact key sentence.`,
  },
  topic: {
    includesRoleList: false,
    format: 'the lesson header (the design and its program), then one board per line',
    text: (st) => `TYPE: TOPIC LESSON (${st.minutes[0]}–${st.minutes[1]} min, ${st.words[0]}–${st.words[1]} words, ${st.pauses[0]}–${st.pauses[1]} pauses)
Design one idea for one student in the header, then teach exactly that design.
${TEACHING}
${DRAWING}
${TOPIC_DESIGN}`,
  },
};

/** The writer's system prompt for one lesson style: the shared core, the style's guide, and its example lesson. */
export function plannerSystem(style) {
  const st = effectiveStyle(style);
  const roles = Object.keys(st.ranks).sort((a, b) => st.ranks[a][0] - st.ranks[b][0]);
  const required = Object.entries(st.required).map(([r, n]) => (n > 1 ? `${n}× ${r}` : r)).join(', ');
  const { version, style: _, label, facts, source, boards, answer, ...header } = JSON.parse(readFileSync(EXAMPLES[style], 'utf8'));
  const example = [{ ...header, answer: { text: answer.text } }, ...boards.map(({ derived, ...board }) => {
    if (board.layout === defaultBoardLayout(board)) delete board.layout;
    return derived ? { ...board, derived } : board;
  })];
  const guide = GUIDES[style];
  return `${SHARED_CORE_SYSTEM}

${guide.text(st)}${guide.includesRoleList ? '' : `\nBoards in order: ${roles.map((r) => `${r}: ${st.roleText(r)}`).join(' | ')}`}
${st.asks ? `Required: ${required}.` : 'Boards: the ones the request\'s outline lists, sized to the problem.'}${st.max ? ` Max: ${Object.entries(st.max).map(([r, n]) => `${n} ${r}`).join(', ')}.` : ''}

JSON Lines: ${guide.format || 'header, then one board/line'}. No fences. Omit version, style, label, facts, answer.option.
${LAYOUT}
EXAMPLE (${st.name}; match depth, markup, style):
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

export const factTable = (facts) => Object.entries(facts || {})
  .map(([k, f]) => `  ${k} = ${boardNumber(f.value)}${f.unit ? ` ${f.unit}` : ''}${f.means ? `   (${f.means})` : ''}`).join('\n');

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
export function lessonBudget(style, solved = {}, options = {}) {
  if (!WORDS[style]) return null;
  const st = effectiveStyle(style, options), n = Math.max(1, Math.min(5, solutionSteps(solved).length || 1));
  const roles = Object.keys(st.required).filter((r) => n > 1 || !ONE_STEP_DROPS.has(r)), optional = n > 1 && Object.keys(st.ranks).some((r) => !st.required[r]);
  const [base, each] = WORDS[style], lo = Math.min(base + each * n, st.words[1]), steps = Math.min(n, st.max?.step ?? n);
  const pauses = style === 'teach' ? [Math.min(n, st.pauses[0]), Math.min(n + 2, st.pauses[1])] : [...st.pauses];
  return { roles, boards: [roles.length, roles.length - 1 + steps + (optional ? 1 : 0)], words: [lo, Math.min(Math.round(lo * 1.35), st.words[1])], pauses };
}

export function lessonOutline(style, options = {}, solved = {}, { label = 'Question 1', budget = lessonBudget(style, solved, options) } = {}) {
  const st = effectiveStyle(style, options);
  const asked = solutionSteps(solved);
  const roles = Object.keys(st.ranks).sort((a, b) => st.ranks[a][0] - st.ranks[b][0] || st.ranks[a][1] - st.ranks[b][1])
    .filter((r) => !budget || budget.roles.includes(r) || (!st.required[r] && asked.length > 1));
  const n = Math.max(1, Math.min(asked.length, st.max?.step ?? asked.length));
  const groups = Array.from({ length: n }, (_, k) => asked.slice(Math.floor((k * asked.length) / n), Math.floor(((k + 1) * asked.length) / n)));
  return roles.flatMap((role) => {
    if (role === 'step') return groups.map((g, k) => ({ role, title: `Step ${k + 1} of ${n} · …`, answers: g.join(' Then: ') || solved.asked || '' }));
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

export const studentSection = (learner) => (learner ? `\n\nSTUDENT (adapt explanations, never structure or numbers):\n${String(learner).trim()}` : '');

export function plannerPrompt(q, solved, facts, verified, style, options = {}, { stream = null, budget = lessonBudget(style, solved, options) } = {}) {
  const st = effectiveStyle(style, options);
  const [words, boards, pauses] = budget ? [budget.words, budget.boards, budget.pauses] : [st.words, null, st.pauses];
  const off = [options.recap === false && 'the recap', options.pauses === false && 'pauses'].filter(Boolean);
  const label = `Question ${questionNumberOf(q)}`;
  return `Write the ${st.name} lesson plan for this question.
${off.length ? `The student turned off ${off.join(' and ')}: leave ${off.length > 1 ? 'them' : 'it'} out.\n` : ''}
QUESTION ${q.id} (label it "${label}")
${q.text}
${q.options?.length ? `Options: ${formatOptions(q.options)}` : '(open question: no options)'}

VERIFIED ANSWER: ${verified.option ? `option ${verified.option}` : 'open question'}${verified.value != null ? ` (computed value ${+verified.value.toPrecision(7)}${verified.unit ? ` ${verified.unit}` : ''})` : ''}. Computed by code${q.key ? ' and matches the answer key' : ''}.${verified.option ? ' Answer board picks it with an "answer" cue on its options block.' : ' Show the answer in a box; no options block or answer cue.'}

THE SOLVER'S ANALYSIS (use it, improve the teaching):
  asked: ${solved.asked}
  big idea: ${solved.big_idea}${solved.visual ? `\n  visual anchor: ${solved.visual}` : ''}
  trap: ${solved.trap}

${outlineText(lessonOutline(style, options, solved, { label, budget }), { qboard: !!stream?.qboard })}

FACTS (computed by code; the only numbers you may use besides question values, small integers and round estimates):
${factTable(facts)}

LENGTH (sized to this problem; say each thing once): ${boards ? `${boards[0]}–${boards[1]} boards in all, the question board included; ` : ''}about ${words[0]}–${words[1]} spoken words; ${pauses[0] === pauses[1] ? pauses[0] : `${pauses[0]}–${pauses[1]}`} pauses.${q.concepts?.length ? '' : ' In the header, add "concepts": 2–5 lower-case concept names.'}${STREAM_FORMAT(stream?.qboard ?? null, stream?.colors ?? {}, stream?.corrected)}${studentSection(options.learner)}`;
}

export const STREAM_FORMAT = (qboard, colors, corrected = null, firstRole = 'question') => `
STREAMED OUTPUT: header first, then boards in order${qboard ? ', starting AFTER the question board' : `, starting with the ${firstRole} board`}.${qboard ? `
Keep the question board's colours (${Object.entries(colors).map(([k, v]) => `${k}: ${v}`).join('; ')}); add more if needed.
THE QUESTION BOARD (already written and playing; do not write it again):
${JSON.stringify(qboard)}` : ''}${qboard && corrected ? `
The solver corrected a quick-reader copy error:
  copied: ${corrected.before?.text}
  really: ${corrected.after?.text}
Open the next board with one short correction ("On the paper it is really ..."), then continue.` : ''}`;

// Shares SHARED_CORE_SYSTEM prefix with plannerSystem & CHANGE_SYSTEM so repair/write calls hit warm KV cache.
export const BOARD_SYSTEM = `${SHARED_CORE_SYSTEM}

SINGLE-BOARD MODE: Request says FIX or WRITE. Reply with one single-line JSON object:
{"role":"...","title":"...","beats":[{"say":"...","show":[...],"cues":[...]}],"derived":[...]}
${LAYOUT} ("derived" optional after "beats"; "pause": <seconds> only where allowed.)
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

function boardExtras(plan, bi, board) {
  const derived = (plan.boards || []).slice(0, bi).flatMap((b) => b?.derived || []);
  const types = [...new Set(JSON.stringify(board || {}).match(/"type":"[a-z_]+"/g) || [])].map((t) => t.slice(8, -1)).filter((t) => COMPONENTS[t]);
  return `${derived.length ? `DERIVED (earlier boards; usable by name): ${derived.map((d) => `${d.name} = ${d.expr}`).join('; ')}\n` : ''}` +
    `${types.length ? `${catalogue({ blocks: false, components: types })}\n` : ''}`;
}

export function boardRepairPrompt(plan, bi, report, { style, options = {}, after = plan.boards[bi - 1]?.title, next = plan.boards[bi + 1]?.title } = {}) {
  const board = plan.boards[bi], st = effectiveStyle(style || plan.style, options);
  return `${lessonBrief(plan)}
${boardExtras(plan, bi, board)}
FIX board ${bi + 1} (${after ? `after "${after}"` : 'first'}${next ? `, before "${next}"` : ''}); role "${board.role}": ${st.roleText(board.role)}
${report}
THE BOARD:
${JSON.stringify(board)}`;
}

export function boardWritePrompt(plan, at, { role, title, style, options = {}, next = null, note = '' }) {
  const st = effectiveStyle(style || plan.style, options), before = plan.boards[at - 1];
  const pauses = st.pauses[1] ? 'Pauses: only where this role asks for one; beat after reveals answer.' : 'No pauses.';
  return `${lessonBrief(plan)}
${boardExtras(plan, at, null)}
WRITE the missing board (${at > 0 ? `after "${before?.title}"` : 'first'}${next ? `, before "${next}"` : ', last board'}): role "${role}", title "${title}".
Role (${st.name}): ${st.roleText(role)}
${pauses}${note ? `\n${note}` : ''}
${before ? `THE BOARD BEFORE IT (match colours, symbols, voice):\n${JSON.stringify(before)}` : ''}`;
}

/**
 * A drawing-only repair: the one broken block with its errors, what the voice says while it is drawn, the colour key
 * and its catalogue entry. The answer is the corrected block alone (a few hundred tokens, not a whole board).
 */
export function drawingRepairPrompt(plan, bi, ki, block, errors) {
  const board = plan.boards[bi], say = board?.beats?.[ki]?.say || '';
  const type = block?.type === 'figure' ? (block.items || []).map((it) => it?.type).filter((t) => COMPONENTS[t]) : [block?.type].filter((t) => COMPONENTS[t]);
  return `FIX the drawing on board ${bi + 1} ("${board?.title || ''}"), beat ${ki + 1}. Reply with the corrected block only: one JSON object, same type and id.
WHAT THE VOICE SAYS WHILE IT IS DRAWN: ${say}
COLOURS (keep): ${Object.entries(plan.colors || {}).map(([k, v]) => `${k}: ${v}`).join('; ')}
${type.length ? `${catalogue({ blocks: false, components: [...new Set(type)] })}\n` : ''}ERRORS:
${errors.map((e) => `- ${String(e.path || '').replace(/^.*?\)\.?/, '').replace(/^boards\[\d+\]\S*/, '') || 'the block'}: ${e.message}${e.fix ? ` (fix: ${e.fix})` : ''}`).join('\n')}
THE BLOCK:
${JSON.stringify(block)}`;
}

// ── Proofreading ────────────────────────────────────────────────────────────────────────────────
// One cheap pass over a written lesson before its later boards are published: real errors only, answered as exact
// find → replace patches (usually none), never a rewrite.

export const PROOF_SYSTEM = `You proofread a narrated lesson before students see it. Report only real errors: wrong arithmetic or numbers, a wrong formula, derivative or fact, an answer that does not follow from the lesson's own results, narration that contradicts its board. Ignore style, wording and length.
Reply with one JSON object: {"fixes":[{"board":N,"find":"exact text copied from that board","replace":"the corrected text","why":"≤12 words"}]}. Usually {"fixes":[]}.
- "find" is copied exactly from that board's narration or board text, as short as still unique. When the narration and the board text are both wrong, give one fix for each.
- Write numbers the way the board already writes them; in narration, say symbols in words.`;

const SKIP_KEYS = new Set(['type', 'id', 'side', 'at', 'color', 'kind', 'expr', 'do', 'target']);
/** The text a board shows (not its ids, colours or layout): what a proofreader needs to read. */
export function boardTexts(board) {
  const out = [];
  const walk = (v, key) => {
    if (typeof v === 'string') { if (!SKIP_KEYS.has(key) && v.trim()) out.push(v); }
    else if (Array.isArray(v)) v.forEach((x) => walk(x, key));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  for (const beat of board?.beats || []) for (const blk of beat?.show || []) walk(blk);
  return out;
}

export function proofPrompt(plan, boards, from) {
  const facts = factTable(plan.facts);
  return `${facts ? `FACTS (computed by code; these are right):\n${facts}\n\n` : ''}THE LESSON (boards ${from + 1}–${boards.length} can still be fixed; earlier ones are context)
${boards.map((b, k) => `BOARD ${k + 1} · ${b.role} · "${b.title}"
  says: ${(b.beats || []).map((x) => x?.say).filter(Boolean).join(' ')}
  shows: ${boardTexts(b).join(' | ')}`).join('\n')}`;
}
