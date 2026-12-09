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
7. One focal area/board: 30–70 s, ≤ ~6 blocks, keywords/equations only ("say" holds sentences); box result.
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
- Pick kind: relationship → graph; spatial/forces/geometry → sketch; split/comparison → bars; process/causes → diagram (never geometry); vectors at points → field; or exact catalogue match.
- Declare all shapes/parts in the drawing block up front (later beats only reveal/highlight them, one block/id per board).
- Code goes in {"type":"code","lines":[...]} (indented with spaces), traced via table/diagram, never math.
- Side-column diagrams run "down" (chains >4 always "down" or wide). "figure" holds catalogue drawings side-by-side only, never sketch shapes. Out/into-page vectors use a small labelled circle.
- Sketch example (coordinate window, 3–7 well-spaced shapes, short plain labels, no TeX): {"type":"sketch","id":"s","side":"right","x":[0,10],"y":[0,6],"shapes":[{"id":"path","kind":"curve","points":[[1,1],[4,2],[7,4],[9,5]],"color":"grey","label":"path"},{"id":"step","kind":"arrow","from":[4,2],"to":[6,3.3],"color":"blue","label":"tiny step"},{"id":"ang","kind":"angle","at":[4,2],"start":33,"end":72,"label":"θ"}]} with {"do":"reveal","target":"s.step","at":"one tiny step"}. segment/arrow/rect/brace use from/to; point/circle/label use at; angle uses at+start/end (deg, 0=right, 90=up); polygon/curve use points.`;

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
Teach one idea to one student following the LESSON DESIGN's order and content.
${TEACHING}
${DRAWING}`,
  },
};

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
Required: ${required}.${st.max ? ` Max: ${Object.entries(st.max).map(([r, n]) => `${n} ${r}`).join(', ')}.` : ''}

JSON Lines: header, then one board/line. No fences. Omit version, style, label, facts, answer.option.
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

export function lessonOutline(style, options = {}, solved = {}, { label = 'Question 1' } = {}) {
  const st = effectiveStyle(style, options);
  const roles = Object.keys(st.ranks).sort((a, b) => st.ranks[a][0] - st.ranks[b][0] || st.ranks[a][1] - st.ranks[b][1]);
  const asked = (solved.steps || []).filter((x) => !/\b(options?|choices?)\b/i.test(x));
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

export function plannerPrompt(q, solved, facts, verified, style, options = {}, { stream = null } = {}) {
  const st = effectiveStyle(style, options);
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
  big idea: ${solved.big_idea}
  trap: ${solved.trap}

${outlineText(lessonOutline(style, options, solved, { label }), { qboard: !!stream?.qboard })}

FACTS (computed by code; the only numbers you may use besides question values, small integers and round estimates):
${factTable(facts)}

Length: about ${st.words[0]}–${st.words[1]} spoken words.${q.concepts?.length ? '' : ' In the header, add "concepts": 2–5 lower-case concept names.'}${STREAM_FORMAT(stream?.qboard ?? null, stream?.colors ?? {}, stream?.corrected)}${studentSection(options.learner)}`;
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

export const BOARD_SYSTEM = `Write one narrated-lesson board on its own (engine draws layout; no coordinates/code). Request says FIX or WRITE.

Reply with one single-line JSON object:
{"role":"...","title":"...","beats":[{"say":"...","show":[...],"cues":[...]}],"derived":[...]}
${LAYOUT} ("derived" optional after "beats"; "pause": <seconds> only where allowed.)

- ${SAY_RULE}
- Beat keys only: "say", "show", "cues", "pause". "side" on show entries only. Blocks/cues fire at beat start or "at": exact phrase from this beat's "say".
- IDs: [A-Za-z][A-Za-z0-9_]*, unique per board. One colour/quantity: {blue|...}, \\blue{...}, "color":"blue".
- ${NUMBER_RULE}
- ${CURRENCY_RULE}
- Keep math short; ≤ ~6 blocks/board. FIX: change only what errors name. WRITE: match neighbours without repeating.

${catalogue({ components: [], compact: true })}`;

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
