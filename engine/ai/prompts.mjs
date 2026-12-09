// Prompts for the two model stages. Everything the model is told about the format comes from the same schema,
// roles, styles and catalogue the validator enforces, so instructions and checks cannot drift apart.
import { readFileSync } from 'node:fs';
import { COMPONENTS } from '../plan/components.mjs';
import { QUANTITY_COLORS, STYLES, catalogue, defaultBoardLayout, effectiveStyle } from '../plan/schema.mjs';
import { questionNumberOf } from './question-board.mjs';

export { RUN_PYTHON, SOLVER_SYSTEM, SOLVER_TOOLS, VERIFIER_SYSTEM, solverPrompt, wrapSolver } from './solver-prompts.mjs';

// ───────────────────────────────────────── planner ─────────────────────────────────────────

// One compact worked example per explanation type, all of the same question.
const EXAMPLES = {
  teach: new URL('./examples/compact-teach.json', import.meta.url),
  explain: new URL('./examples/compact-explain.json', import.meta.url),
  quick: new URL('./examples/compact-quick.json', import.meta.url),
  topic: new URL('./examples/compact-topic.json', import.meta.url),
};

/** Rules every board is checked against: voice narration and number provenance. */
const CURRENCY_RULE = String.raw`Escape literal dollars in board text (JSON: {"text":"\\$12.50"}); unescaped $ delimit math.`;
export const SAY_RULE = '"say" is read verbatim: no math, markup or stage directions. Spell symbols or use [[ΔV|delta V]]. Do not read question options.';
export const NUMBER_RULE = 'NUMBERS: FACTS, question values, 0–12 or 1-sf estimates. Compute via {{expr}} or {{expr:sf}} (1–10 sf, default 4), or "derived":[{"name":"x","expr":"..."}] after "beats" (optional unit, means). Use exact FACTS names or earlier "derived" names only. Name a needed question quantity using its given literal and unit: {"name":"depth","expr":"1.2","unit":"m"}.';

export const PRINCIPLES = `PRINCIPLES (style guide sets length, pauses, concept boards):
1. Puzzle first, tools just in time.
2. Orient with board: state plan; title steps "Step k of N · [question]"; re-show used results (boards wipe screen).
3. Symbols: picture → words → symbol → unit aloud → value (≤ 2 new/board).
4. Concrete numbers + picture before symbolic equations.
5. One colour/quantity: {blue|..}, \\blue{..}, "color":"blue"; declare in "colors" (${QUANTITY_COLORS.join(',')}; yellow/pink=emphasis/warn).
6. One reusable picture doing the reasoning, revealed part by part.
7. One focal area/board: 30–70 s, ≤ ~6 blocks, keywords/equations only ("say" holds sentences); box result.
8. Pause on predictions, 1-step calcs, estimates, recap; reveal next beat.
9. Estimate before exact; sense-check sign, size, comparison, trap.
10. Signs as viewpoint ("reaction's side: out is minus"), not rule list.
11. Write for ear: short sentences, units in words, digits ("101 thousand 325"), exact key_sentence, no filler.
12. Teach recognition clues and ordered recipe.`;

const LAYOUT = 'Default layout: split with right-side blocks, else wide.';

export const FORMAT = `FORMAT: Board keys: role, title, layout (wide|split|half|model), beats, derived. Require role, title, beats.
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

/** How a topic is taught: the craft, as rules a lesson can be held to. */
export const TEACHING = `HOW TO TEACH
1. One new idea per board, and each board answers one question the board before it left open. End a board by opening the next ("so we have a number; now it needs a name").
2. Problem before tool. The student must want the idea before they get it: the hook's puzzle is solved by the lesson, and the recap says so.
3. Thing → picture → words → name → symbol. Never say a term, a symbol or a formula before the student has seen the thing it names. A definition comes after its example, never before.
4. Start from what this student already knows, and say the link out loud ("you already know speed is distance over time").
5. Concrete first: one specific case with small friendly numbers, then the general statement. A formula appears only after the student has done it once with numbers, and every term in it gets its meaning in words.
6. Show and say the same thing at the same moment. Each part of a drawing appears when the voice names it (a "reveal" cue with "at"), and the voice says where to look ("the orange arrow", "the flat part at the top"). The board is not read aloud and the voice says nothing the board contradicts.
7. One picture carries the lesson. Later boards re-show it, or point back to it in words; colours keep their meaning from the first board to the last.
8. Make the student think before telling: ask, pause, answer. The hook asks for a prediction, the try board for a use of the idea. After a pause, give the answer first, then the reason.
9. Name the wrong idea. Say it the way a student would, grant why it is tempting, and break it with one concrete case, not with a rule.
10. One analogy at most, from everyday life, and say where it stops being true.
11. Check sense out loud: is the number about the size you would expect, is the sign right, what happens in an extreme case.
12. Talk like a person at a board: "you" and "we", short sentences, plain verbs, one thought per sentence. No "in this video", "let's dive in", "simply", "obviously", "as you know", no praise, no summary of what you are about to say beyond one line of plan.
13. Leave space. A board holds keywords, one drawing and the equations: at most about five items. If a board needs more, it is two boards.
14. Finish by giving the idea back: the key sentence word for word, the mistake to avoid, and what to learn next.`;

/** Which drawing a topic board uses, and how a free sketch is written (the writer has no other example of one). */
const DRAWING = `DRAWINGS
- The picture board always has a drawing with at least three parts, each revealed by its own cue as the voice names it. The example board shows the picture again with the example's numbers on it, or a drawing of its own. A board with neither a drawing nor an equation is a slide, not a board: avoid it.
- Choose by what is being shown: a relationship between two quantities → graph; shapes, paths, forces, angles, geometry, anything in space → sketch; a quantity split into parts or compared → bars; a process, a cycle or a chain of causes → diagram (never for geometry); something that has a direction at every point → field; a purpose-built drawing from the catalogue when one fits exactly.
- The whole drawing is declared in the one block that shows it: every shape, node or part a later beat reveals must already be in that block's lists. A later beat cannot add a shape; it can only reveal or highlight one that is there.
- Program code goes in a "code" block (one string per line, indented with spaces), never in a math block; trace what it does in a table or a diagram beside it.
- A diagram in a side column runs "down"; a chain of more than four boxes always runs "down" or sits on a wide board.
- A sketch's shapes (point, segment, arrow, angle, curve...) exist only inside a "sketch" block's "shapes". A "figure" holds whole catalogue drawings side by side and nothing else; do not use it for a sketch.
- Something pointing out of or into the page is a small circle with a label ("B, out of the page"), never an arrow drawn in the plane.
- A drawing is shown once per board (one block, one id); later beats point at it with cues ("reveal" a part, "highlight" a part). Cues target only ids that are on this board: "reveal" takes a drawing's part ("s.step"), "highlight" a block's id or a part. When unsure, leave the cue out.
- A sketch is drawn in your own coordinate window, like graph paper: {"type":"sketch","id":"s","side":"right","x":[0,10],"y":[0,6],"shapes":[{"id":"path","kind":"curve","points":[[1,1],[4,2],[7,4],[9,5]],"color":"grey","label":"path"},{"id":"step","kind":"arrow","from":[4,2],"to":[6,3.3],"color":"blue","label":"tiny step"},{"id":"force","kind":"arrow","from":[4,2],"to":[5,5],"color":"orange","label":"force"},{"id":"ang","kind":"angle","at":[4,2],"start":33,"end":72,"label":"θ"}]} with cues {"do":"reveal","target":"s.step","at":"one tiny step"}. A segment, arrow, rect or brace is given by "from" and "to" (a rect by two opposite corners), a point, circle or label by "at", an angle by "at" with "start" and "end" in degrees (0 = right, 90 = up), a polygon or curve by "points". Code is {"type":"code","lines":["one string per line"]}. Keep it to 3–7 shapes, labels of one to three words, and shapes well apart so labels do not collide. Labels are plain text: no markup, no TeX.`;

// Explicit flag per guide: whether the guide already enumerates its board roles inline.
const GUIDES = {
  teach: {
    includesRoleList: false,
    text: (st) => `TYPE: TEACH (${st.minutes[0]}–${st.minutes[1]} min, ${st.words[0]}–${st.words[1]} words, ${st.pauses[0]}–${st.pauses[1]} pauses)
Teach from scratch: question (full text read, options shown not read) → picture (prediction pause) → concept boards only as needed → idea+plan → steps → optional formula → answer (sense check+trap) → spot → recap. Say each thing once.`,
  },
  explain: {
    includesRoleList: true,
    text: (st) => `TYPE: EXPLAIN (${st.minutes[0]}–${st.minutes[1]} min, ${st.words[0]}–${st.words[1]} words, ≤${st.pauses[1]} pauses)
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
    text: (st) => `TYPE: QUICK (${st.minutes[0]}–${st.minutes[1]} min, ${st.words[0]}–${st.words[1]} words, 0 pauses)
Revise directly: justify steps, define each new concept in 1 clause. No pauses/concept/picture/formula/recap boards.
- question: read full question (not options).
- idea: key sentence + 1-line plan (picture only if instant).
- step (1..${st.max.step}): calc with units, box result (2 short steps may share a board).
- answer: answer cue + 1 sense check.
- spot: 1-sentence recognition + exact key sentence.`,
  },
  topic: {
    includesRoleList: false,
    text: (st) => `TYPE: TOPIC LESSON (${st.minutes[0]}–${st.minutes[1]} min, ${st.words[0]}–${st.words[1]} words, ${st.pauses[0]}–${st.pauses[1]} pauses)
Nobody asked a question: you are teaching one idea to one student who wants to understand it. Teach the way the best teacher you can imagine would, at a board, talking to that one student. The LESSON DESIGN in the request decides what is taught and in which order; you decide how it is said and shown.
${TEACHING}
${DRAWING}`,
  },
};

const requiredText = (st) => Object.entries(st.required).map(([r, n]) => (n > 1 ? `${n}× ${r}` : r)).join(', ');

/** The planner's system prompt: shares SHARED_CORE_SYSTEM as exact prefix across all styles and changes. */
export function plannerSystem(style) {
  const st = effectiveStyle(style);
  const roles = Object.keys(st.ranks).sort((a, b) => st.ranks[a][0] - st.ranks[b][0]);
  const required = requiredText(st);
  const { version, style: _, label, facts, source, boards, answer, ...header } = JSON.parse(readFileSync(EXAMPLES[style], 'utf8'));
  const example = [{ ...header, answer: { text: answer.text } }, ...boards.map(({ derived, ...board }) => {
    if (board.layout === defaultBoardLayout(board)) delete board.layout;
    return derived ? { ...board, derived } : board;
  })];
  const guide = GUIDES[style];
  return `${SHARED_CORE_SYSTEM}

${guide.text(st)}${guide.includesRoleList ? '' : `
Boards in order: ${roles.map((r) => `${r}: ${st.roleText(r)}`).join(' | ')}`}
Required: ${required}.${st.max ? ` Max: ${Object.entries(st.max).map(([r, n]) => `${n} ${r}`).join(', ')}.` : ''}

JSON Lines: header, then one board/line. No fences. Omit version, style, label, facts, answer.option.
${LAYOUT}
EXAMPLE (${st.name}; match depth, markup, style):
${example.map((line) => JSON.stringify(line)).join('\n')}`;
}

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
  recap: 'Recap: say it back', mistake: 'The usual mistake', try: 'Your turn' };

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
  const off = [options.recap === false && 'the recap', options.pauses === false && 'pauses'].filter(Boolean);
  const label = `Question ${questionNumberOf(q)}`;
  return `Write the ${st.name} lesson plan for this question.
${off.length ? `The student turned off ${off.join(' and ')}: leave ${off.length > 1 ? 'them' : 'it'} out.\n` : ''}
QUESTION ${q.id} (label it "${label}")
${q.text}
${q.options?.length ? `Options: ${q.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('   ')}` : '(open question: no options)'}

VERIFIED ANSWER: ${verified.option ? `option ${verified.option}` : 'open question'}${verified.value !== undefined && verified.value !== null ? ` (computed value ${+verified.value.toPrecision(7)}${verified.unit ? ` ${verified.unit}` : ''})` : ''}. It was computed by code${q.key ? ' and matches the answer key' : ''}.${verified.option ? ` The answer board picks it with an "answer" cue on its options block.` : ' There are no options: show the answer in a box, with no options block and no answer cue.'}

THE SOLVER'S ANALYSIS (use it, improve the teaching; its steps are the outline's):
  asked: ${solved.asked}
  big idea: ${solved.big_idea}
  trap: ${solved.trap}

${outlineText(lessonOutline(style, options, solved, { label }), st, { qboard: !!stream?.qboard })}

FACTS (computed by code; the only numbers you may use, besides the question's own, small integers and round estimates):
${factTable(facts)}

Length: about ${st.words[0]}–${st.words[1]} spoken words in total.${q.concepts?.length ? '' : ' In the header, add "concepts": the 2–5 lower-case names of the concepts this lesson teaches (e.g. "limiting reagent").'}${STREAM_FORMAT(stream?.qboard ?? null, stream?.colors ?? {}, stream?.corrected)}${studentSection(options.learner)}`;
}

// ───────────────────────────────────────── streamed lessons ─────────────────────────────────────────

/**
 * Appended to the planner's prompt (after the question) for a streamed lesson: JSON Lines, from the board after the
 * question board when that is already playing (qboard), from the question board otherwise. `corrected`: the solver's
 * correction of a question the playing board shows as it was misread ({ before, after }).
 */
export const STREAM_FORMAT = (qboard, colors, corrected = null) => `
STREAMED OUTPUT: header first, then boards in order${qboard ? ', starting AFTER the question board' : ', starting with the question board'}.${qboard ? `
Keep the question board's colours with the same meanings (${Object.entries(colors).map(([k, v]) => `${k}: ${v}`).join('; ')}); add more if needed.
THE QUESTION BOARD (already written and playing; do not write it again):
${JSON.stringify(qboard)}` : ''}${qboard && corrected ? `
It shows the question as a quick reader copied it from the photo, and the solver, reading the original, corrected it:
  copied: ${corrected.before?.text}
  really: ${corrected.after?.text}
Open the next board with one short sentence that puts the student right ("On the paper it is really ..."), then go on.` : ''}`;

// ───────────────────────────────────────── one board on its own ─────────────────────────────────────────

/**
 * The system prompt for one board written on its own: a board the checks refused (a repair), or one the lesson is
 * missing. The format, markup and number rule only, and no drawing's details (the request brings those of the board's
 * own drawings), so every call of every lesson shares it as a cached prefix, and a repair costs about 2–3k tokens
 * instead of the planner's whole conversation.
 */
export const BOARD_SYSTEM = `You write one board of a narrated lesson on its own: a full-screen board that builds up while a voice explains.
The engine draws everything from the board's JSON; never write coordinates or code. The request says FIX or WRITE.

Reply with the board alone, as one JSON object on one line:
{"role":"...","title":"...","beats":[{"say":"...","show":[...],"cues":[...]}],"derived":[...]}
${LAYOUT}
("derived" only when needed, placed after "beats"; "pause": <seconds> only where allowed.)

- ${SAY_RULE}
- Beat keys only: "say", "show", "cues", "pause". "side" on show entries only. Blocks/cues fire at beat start or "at": exact phrase from this beat's "say".
- Ids: [A-Za-z][A-Za-z0-9_]*, unique within the board. One colour per quantity: {blue|...} in text, \\blue{...} in TeX, "color":"blue" in drawings.
- ${NUMBER_RULE}
- ${CURRENCY_RULE}
- Keep math blocks short; ≤ ~6 blocks per board. FIX: change only what errors name. WRITE: match neighbouring boards without repeating them.

${catalogue({ components: [], compact: true })}`;

/** The lesson as every one-board request sees it: the same text for each request of a lesson, first, so requests of
 * the same lesson share it as a cached prefix too. */
function lessonBrief(plan) {
  const src = plan.source || {};
  const facts = plan.facts || {};
  const answer = plan.answer || {};
  return `QUESTION: ${src.text || ''}
${src.options?.length ? `Options: ${src.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('   ')}\n` : ''}VERIFIED ANSWER: ${answer.option ? `option ${answer.option}` : 'open question'}${answer.text ? ` (${answer.text})` : ''}
KEY SENTENCE (say it word for word where a board repeats it): ${plan.key_sentence || ''}
COLOURS (keep them): ${Object.entries(plan.colors || {}).map(([k, v]) => `${k}: ${v}`).join('; ')}
FACTS (computed by code; the only numbers you may use besides the question's, small integers and one-digit estimates):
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
  return `${lessonBrief(plan)}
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
  return `${lessonBrief(plan)}
${boardExtras(plan, at, null)}
WRITE the missing board (${at > 0 ? `after "${before?.title}"` : 'first'}${next ? `, before "${next}"` : ', the last board'}): role "${role}", title "${title}".
What it does (${st.name}): ${st.roleText(role)}
${pauses}${note ? `\n${note}` : ''}
${before ? `THE BOARD BEFORE IT (for its colours, symbols and voice):\n${JSON.stringify(before)}` : ''}`;
}
