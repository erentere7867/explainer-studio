// The lesson plan: a strict JSON description of one question's lesson. A model fills it in; the harness validates it
// (validate.mjs) and compiles it to the engine's scenes (compile.mjs). The model decides what to teach, in what
// order, what to say and which pictures to use; the engine decides where things go and how they look.
//
// `node engine/plan/schema.mjs` writes plan.schema.json (one JSON Schema, usable as a structured-output schema)
// and prints the component catalogue.
import { writeFileSync } from 'node:fs';
import { COMPONENTS } from './components.mjs';

export const QUANTITY_COLORS = ['blue', 'orange', 'green', 'purple', 'grey'];
/** Emphasis colours need no entry in the colour key. */
export const EMPHASIS_COLORS = ['yellow', 'pink', 'ink', 'muted'];

/** Board roles, in the order of the lesson template (.claude/skills/explain/SKILL.md). Styles may reword them. */
export const ROLES = {
  question: 'The full question and its options on the board; the narration reads the question itself in full, but not the options (they are on the board). Key data highlighted in its future colour, and a one-line summary "[situation] · [given] · want: [quantity]". No solving.',
  picture: 'The question as a drawing built part by part; the unknown is something you can point at. Ends with a prediction pause on the central puzzle.',
  concept: 'One fundamental the lesson needs, introduced just in time: picture → plain words → symbol → unit → value.',
  idea: 'The answer to the prediction: the single principle in plain words (the key sentence) and a picture, then the plan as numbered steps.',
  step: 'One step of the plan: re-show what it uses, introduce at most two new symbols, calculate with units, box the result.',
  formula: 'Where the textbook equation comes from: the concrete case → signed or symbolic form → words under each term.',
  answer: 'Pick the option and strike the rest; sense checks (sign, estimate, everyday comparison) and the most likely trap.',
  spot: 'How to recognise this type next time: the clues and the recipe in 3–5 coloured steps, and one variant.',
  recap: 'Say it back: 2–3 questions, a pause, short answers, and the key sentence word for word.',
  // A lesson that teaches a topic (no question was asked):
  hook: 'One concrete situation the student can picture, and the puzzle in it that this topic answers. Told in words: no definitions, no symbols, no formula or equation, and not the answer or the numbers that settle it: the puzzle is left open. Ends with a prediction pause.',
  build: 'One new idea, and only one: start from the picture, say it in plain words, and only then give it its name, its symbol and its unit. Each build board leans on the one before.',
  example: 'The idea used on real numbers: say what is asked, set it up from the picture, calculate one visible step at a time with units, box the result, and say whether its size makes sense.',
  mistake: 'The wrong idea most students arrive with: show it as a student would write it, say why it is tempting, show the one thing that breaks it, and put the right idea next to it.',
  try: 'The student\'s turn: one short question that uses the idea in a slightly new way, a pause, then the answer and the one-line reason.',
};

/**
 * The three explanation types. One shared method (principles, components, checks); the type decides which boards
 * exist, how much room each idea gets, and the length. `ranks` gives each allowed role its place [earliest, latest]
 * (boards never go backwards); `required` is the minimum count of each role; `words` is the spoken-word budget
 * (2.6 words per second); `max` caps the count of a role; `roles` rewords a role for this type.
 */
const teachRanks = { question: [0, 0], picture: [1, 1], concept: [1, 3], idea: [2, 2], step: [3, 3], formula: [3, 3],
  answer: [4, 4], spot: [5, 5], recap: [6, 6] };
export const STYLES = {
  teach: {
    name: 'Teach from zero', minutes: [5, 10], words: [800, 1500], pauses: [4, 8], keyRepeats: 2,
    brief: 'For a student starting from nothing: the full template, with fundamentals just in time, prediction and try-it pauses, how to spot the type, and a recap.',
    required: { question: 1, picture: 1, idea: 1, step: 1, answer: 1, spot: 1, recap: 1 }, ranks: teachRanks, roles: {},
  },
  explain: {
    name: 'Explain while solving', minutes: [3, 5], words: [450, 780], pauses: [0, 2], keyRepeats: 2, max: { step: 5 },
    brief: 'For a student who wants to understand this question: it is solved step by step, and each concept is explained at the moment the solution uses it. No theory boards.',
    required: { question: 1, idea: 1, step: 1, answer: 1, spot: 1 },
    ranks: { question: [0, 0], idea: [1, 1], step: [2, 2], formula: [2, 2], answer: [3, 3], spot: [4, 4] },
    roles: {
      idea: 'What is going on: a picture of the situation (one component, built as its parts are named), the key idea in one or two sentences (the key sentence), and the plan as numbered steps.',
      step: 'One step of the plan: say what it finds and why; when a term, symbol or formula is used for the first time, explain it right there in one or two plain sentences (what it is, its unit); calculate with units; box the result.',
      formula: 'Optional: the textbook equation built from this problem\'s numbers in one pass (plain words → symbols), only if the question is about that equation.',
      answer: 'Pick the option and strike the rest; one sense check against an estimate; the most likely trap in one sentence.',
      spot: 'The takeaway: one line of clues to recognise this type, the recipe in 3–4 short steps, and the key sentence word for word.',
    },
  },
  quick: {
    name: 'Quick solve', minutes: [1.5, 3], words: [220, 450], pauses: [0, 0], keyRepeats: 1, max: { step: 3 },
    brief: 'For a student revising: the question is solved directly and cleanly, every step justified, each concept named in one plain clause as it is used.',
    required: { question: 1, idea: 1, step: 1, answer: 1, spot: 1 },
    ranks: { question: [0, 0], idea: [1, 1], step: [2, 2], answer: [3, 3], spot: [4, 4] },
    roles: {
      question: 'The full question and its options on the board; the narration reads the question itself, not the options. Key data highlighted in its future colour. No summary, no solving.',
      idea: 'The key idea in one or two sentences (the key sentence) and the plan in one line. A picture only if it makes the idea instant.',
      step: 'Up to three steps: what is computed and why in one sentence, a concept explained in one clause the first time it appears, the calculation with units, the result boxed.',
      answer: 'The option picked, the rest struck, one quick sense check.',
      spot: 'The takeaway: one line to recognise this type next time, and the key sentence.',
    },
  },
};

// A topic lesson teaches one idea in a few minutes; no question was asked, so it opens on a hook, and its worked
// example is the part the solver computes.
STYLES.topic = {
  name: 'Topic lesson', minutes: [3, 6], words: [430, 900], pauses: [2, 4], keyRepeats: 2, keyOn: ['recap'], max: { build: 3, example: 2 }, first: 'hook', asks: 'topic',
  brief: 'Teaches one topic to a student who did not ask a question: a puzzle, a picture, the idea built one piece at a time, a worked example, the usual mistake, a turn for the student, and a recap.',
  required: { hook: 1, picture: 1, build: 1, example: 1, mistake: 1, try: 1, recap: 1 },
  ranks: { hook: [0, 0], picture: [1, 1], build: [2, 2], example: [3, 3], mistake: [4, 4], try: [5, 5], recap: [6, 6] },
  roles: {
    picture: 'The hook\'s situation as a drawing, built part by part while it is described: the one picture the rest of the lesson keeps pointing at. Every part the voice names is a shape in the drawing. The puzzle stays open: no formula, no answer yet.',
    recap: 'The whole lesson in three short lines (what it is, how to use it, the mistake to avoid), the key sentence word for word, and one line on what to learn next.',
  },
};
/** The styles a student picks for a question of their own (a topic lesson is asked for by topic, not picked). */
export const QUESTION_STYLES = Object.fromEntries(Object.entries(STYLES).filter(([, s]) => !s.asks));

const styleCache = new Map();

/** The type a plan is checked against, after the options the user chose (recap board, pauses). Memoized and frozen. */
export function effectiveStyle(name, options = {}) {
  if (!STYLES[name]) return null;
  const recap = options?.recap === false ? 0 : 1;
  const pauses = options?.pauses === false ? 0 : 1;
  const key = `${name}:${recap}:${pauses}`;
  let st = styleCache.get(key);
  if (st) return st;
  st = structuredClone(STYLES[name]);
  const drop = (role) => { delete st.required[role]; delete st.ranks[role]; };
  if (!recap) drop('recap');
  if (!pauses) st.pauses = [0, 0];
  st.roleText = (r) => st.roles[r] || ROLES[r];
  Object.freeze(st.required);
  Object.freeze(st.ranks);
  Object.freeze(st.pauses);
  Object.freeze(st);
  styleCache.set(key, st);
  return st;
}

const str = { type: 'string', minLength: 1 };
const id = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_]*$' };
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
/** Fields every block may have: id (to point cues at it), side (right column), at (appear when this phrase is said). */
const common = { id, side: { enum: ['left', 'right'] }, at: str };

/** Board text markup, explained once for the model. */
export const MARKUP = 'Board text markup: $TeX$ inline (\\ce{} for chemistry), **bold**, {colour|phrase} for a coloured phrase, ' +
  '{colour#id|phrase} to make it highlightable by a cue, ==yellow== emphasis. In TeX: \\blue{...} \\orange{...} etc.';

export function defaultBoardLayout(board) {
  return board.beats.some((beat) => (beat.show || []).some((block) => block.side === 'right')) ? 'split' : 'wide';
}

export const BLOCKS = {
  text: { doc: 'A short paragraph: keywords and labels, not the narrated sentence.', schema: obj({ text: str }, ['text']) },
  heading: { doc: 'A heading on the board.', schema: obj({ text: str }, ['text']) },
  note: { doc: 'A short handwritten-style note in yellow.', schema: obj({ text: str }, ['text']) },
  math: { doc: 'One display equation (KaTeX). Long equations: split across several math blocks.', schema: obj({ tex: str }, ['tex']) },
  list: { doc: 'Bulleted list of short items.', schema: obj({ items: { type: 'array', minItems: 1, maxItems: 6, items: str } }, ['items']) },
  box: { doc: 'Callout: idea (key sentence, results), rule (definitions, rules of thumb, recipes), warn (puzzles, traps), answer (final result).',
    schema: obj({ kind: { enum: ['idea', 'rule', 'warn', 'answer'] }, title: str, text: str }, ['kind', 'title', 'text']) },
  table: { doc: 'Table; the first row is the header.', schema: obj({ rows: { type: 'array', minItems: 2, maxItems: 8, items: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string' } } } }, ['rows']) },
  code: { doc: 'Program code or pseudocode, one string per line, written line by line in a monospace face (indent with spaces). Plain text: no markup, no TeX. Never put code in a math block.',
    schema: obj({ lines: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'string', maxLength: 64 } } }, ['lines']) },
  options: { doc: 'Answer options A, B, C... Cue targets are "<id>.A" etc. Needs an id.',
    schema: obj({ items: { type: 'array', minItems: 2, maxItems: 8, items: str }, cols: { type: 'integer', minimum: 1, maximum: 5 } }, ['items']) },
  molecule: { doc: 'Rotating 3D molecule: atoms with element and position (Å), bonds [i, j, order], optional lone pairs.',
    schema: obj({ atoms: { type: 'array', minItems: 1, items: obj({ el: str, p: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }, label: { type: ['string', 'boolean'] } }, ['el', 'p']) },
      bonds: { type: 'array', items: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 3 } },
      lonePairs: { type: 'array', items: obj({ on: { type: 'integer' }, dir: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 } }, ['on', 'dir']) },
      height: { type: 'number' }, spin: { type: 'number' }, tilt: { type: 'number' } }, ['atoms']) },
  figure: { doc: 'Several components side by side in one drawing (e.g. two containers to compare). items: component blocks without side/at.',
    schema: obj({ items: { type: 'array', minItems: 2, maxItems: 3, items: { type: 'object', required: ['type', 'id'] } } }, ['items']) },
};
const BLOCK_TYPES = [...Object.keys(BLOCKS), ...Object.keys(COMPONENTS)];

/** Schema of a block's own fields (without type/id/side/at), for per-type validation with clear errors. */
export function blockFieldSchema(type) {
  if (BLOCKS[type]) return BLOCKS[type].schema;
  return COMPONENTS[type].params;
}

export const CUES = {
  highlight: 'Glow around a block, a {colour#id|phrase} or a component part, then fade (hold: seconds, or "forever").',
  reveal: 'Draw a component part when the phrase is said ("<component id>.<part>"). Parts never revealed are drawn with their block.',
  answer: 'Pick the right option ("<options id>.E") and strike all the others.',
  pick: 'Mark one option as chosen.',
  strike: 'Strike out one option.',
  dim: 'Fade a block or part into the background.',
};

const cue = obj({ do: { enum: Object.keys(CUES) }, target: str, at: str,
  hold: { anyOf: [{ type: 'number', exclusiveMinimum: 0 }, { const: 'forever' }] } }, ['do', 'target']);

const derived = { type: 'array', items: obj({ name: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]*$' }, expr: str, unit: { type: 'string' }, means: { type: 'string' } }, ['name', 'expr']) };

/** Structural schema (blocks checked per type afterwards, so errors stay local and readable). */
export const planSchema = obj({
  version: { const: 1 },
  style: { enum: Object.keys(STYLES) },
  label: str,
  topic: str,
  language: str,
  colors: { type: 'object', minProperties: 1, propertyNames: { enum: QUANTITY_COLORS }, additionalProperties: str },
  key_sentence: str,
  // The concepts the lesson teaches (2–5 lower-case names, e.g. "limiting reagent"), for the learner model: the
  // question's own when the reader named them, else the writer's.
  concepts: { type: 'array', maxItems: 8, items: str },
  answer: obj({ option: { type: 'string', pattern: '^[A-H]$' }, text: str }, ['text']),
  // Choices the user made (set by the harness, not the model): recap board and think pauses.
  options: obj({ recap: { type: 'boolean' }, pauses: { type: 'boolean' } }),
  // Provenance, filled in by the harness (not the model): the question as given, and the values the solver's code
  // computed. With facts present, every number in the lesson must trace back to them (numbers.mjs).
  source: obj({ text: str, options: { type: 'array', items: { type: 'string' } }, constants: { type: 'string' } }, ['text']),
  facts: { type: 'object', additionalProperties: obj({ value: { type: ['number', 'string'] }, unit: { type: 'string' }, means: { type: 'string' }, trap: { type: 'boolean' } }, ['value']) },
  computed: { type: 'object', additionalProperties: { type: 'number' } },
  // Numbers the lesson needs beyond the facts, as expressions over facts ("1 + ratio"), so they are computed too.
  derived,
  boards: { type: 'array', minItems: 1, items: obj({
    role: { enum: Object.keys(ROLES) }, title: str, layout: { enum: ['wide', 'split', 'half', 'model'] },
    // A board may bring the derived values it needs (written board by board, a lesson cannot add them to its header).
    derived,
    beats: { type: 'array', minItems: 1, items: obj({
      say: str,
      show: { type: 'array', items: { type: 'object', required: ['type'], properties: { type: { enum: BLOCK_TYPES } } } },
      cues: { type: 'array', items: cue },
      pause: { type: 'number', minimum: 0, maximum: 15 },
    }, ['say']) },
  }, ['role', 'title', 'beats']) },
}, ['version', 'style', 'label', 'topic', 'colors', 'key_sentence', 'answer', 'boards']);

/** One self-contained JSON Schema with every block type spelled out, for structured-output APIs and prompts. */
export function fullSchema() {
  const withCommon = (type, s, required = []) => ({ ...s, properties: { type: { const: type }, ...common, ...s.properties },
    required: ['type', ...required, ...(s.required || [])] });
  const definitions = {};
  for (const [t, c] of Object.entries(COMPONENTS)) definitions[t] = withCommon(t, c.params, ['id']);
  for (const [t, b] of Object.entries(BLOCKS)) if (t !== 'figure') definitions[t] = withCommon(t, b.schema, t === 'options' ? ['id'] : []);
  const ref = (t) => ({ $ref: `#/definitions/${t}` });
  const figureItem = (t) => { const x = structuredClone(definitions[t]); delete x.properties.side; delete x.properties.at; return x; };
  definitions.figure = withCommon('figure', obj({ items: { type: 'array', minItems: 2, maxItems: 3, items: { anyOf: Object.keys(COMPONENTS).map(figureItem) } } }, ['items']));
  const s = structuredClone(planSchema);
  s.properties.boards.items.properties.beats.items.properties.show = { type: 'array', items: { anyOf: Object.keys(definitions).map(ref) } };
  return { $schema: 'http://json-schema.org/draft-07/schema#', title: 'Explainer Studio lesson plan', ...s, definitions };
}

function compactType(s) {
  if (!s) return '';
  if (s.enum) return s.enum[0] === 'blue' && s.enum.includes('muted') ? '' : `:${s.enum.join('|')}`;
  if (s.type === 'boolean') return ':b';
  if (s.type === 'integer') return ':i';
  if (s.type === 'number') return ':n';
  if (s.type === 'string') return '';
  if (s.type === 'array') {
    const inner = compactType(s.items);
    return `[${inner.startsWith(':') ? inner.slice(1) : inner || 'str'}]`;
  }
  if (s.type === 'object' && s.properties) {
    const keys = Object.keys(s.properties), req = s.required || [];
    if (!req.length && keys.join(',') === 'label,color') return 'L';
    if (!req.length && keys.join(',') === 'label,note,color') return 'LN';
    return `{${compactObj(s)}}`;
  }
  return ':o';
}
function compactObj(s) {
  const req = new Set(s.required || []);
  return Object.entries(s.properties || {}).map(([k, v]) => {
    const t = compactType(v);
    const sep = t && !t.startsWith(':') && !t.startsWith('{') && !t.startsWith('[') ? ':' : '';
    return `${k}${req.has(k) ? '' : '?'}${sep}${t}`;
  }).join(',');
}
function compactParts(doc) {
  const raw = (/Parts:\s*([^\n]+)/.exec(doc)?.[1] || '').replace(/\s*\([^)]*\)/g, '').replace(/\.$/, '').trim();
  return raw
    .replace(/then each (\w+) and (\w+) by its id/g, '$1/$2 ids')
    .replace(/then each (\w+), (\w+) and (\w+) by its id/g, '$1/$2/$3 ids')
    .replace(/then each (\w+) by its id/g, '$1 ids')
    .replace(/each (\w+) by its id/g, '$1 ids')
    .replace(/each (\w+) with an id/g, '$1 ids')
    .replace(/one per subshell, by its id/g, 'subshell ids')
    .replace(/then el_<Symbol> for each element, then each trend by its id/g, 'el_<Sym>,trend ids')
    .replace(/then mix if mixed is given/g, 'mix')
    .replace(/(\w+0), (\w+1)\.\.\.(?: and (\w+1), (\w+2)\.\.\.)?/g, (_, a, _b, c) => (c ? `${a}..,${c}..` : `${a}..`))
    .replace(/,\s*/g, ',');
}

/** Plain-text catalogue of blocks, components and cues for the planner prompt. `components` picks the drawings (a
 * board written on its own sees only its own); `blocks: false` leaves out the blocks, cues and markup; `compact: true`
 * emits dense one-line typed signatures instead of full JSON examples. */
export function catalogue({ components = Object.keys(COMPONENTS), blocks = true, compact = false } = {}) {
  const lines = [];
  if (blocks) {
    if (compact) {
      lines.push('BLOCKS(id?,side?:left|right,at?): text/heading/note(text), math(tex), list(items), box(kind:idea|rule|warn|answer,title,text), table(rows), options(id,items,cols?), molecule(atoms[{el,p[n,n,n],label?}],bonds?,lonePairs?,height?,spin?,tilt?), figure(items:2–3 components with type+id, no side/at)');
    } else {
      lines.push('BLOCKS (every block may have id, side: "right", at: "phrase")');
      for (const [t, b] of Object.entries(BLOCKS)) lines.push(`- ${t}: ${b.doc}`);
      lines.push('');
    }
  }
  if (components.length) lines.push(compact ? 'COMPONENTS (type+id required; untyped fields are strings, e.g. "stack":"12 layers"; n=num,i=int,b=bool; L={label?,color?}; LN={label?,note?,color?}):' : 'COMPONENTS (drawings; need an id; cue a part with "<id>.<part>")');
  for (const t of components) {
    const c = COMPONENTS[t];
    if (compact) {
      const parts = compactParts(c.doc);
      lines.push(`${t}{${compactObj(c.params)}}${parts ? `|${parts}` : ''}`);
    } else {
      lines.push(`- ${t}: ${c.doc}`, `  example: ${JSON.stringify({ type: t, id: t.slice(0, 3), ...c.example })}`);
    }
  }
  if (blocks) {
    if (compact) {
      lines.push('CUES (do+target; same board): highlight|dim: <id> or <id>.<part>; reveal: <component>.<part>; answer|pick|strike: <options>.<letter>. Optional at (in say), hold (positive seconds or "forever"). {"do":"reveal","target":"cir.r6"}; verified B: {"do":"answer","target":"opts.B"}.');
      lines.push('Markup: $TeX$ (\\ce{} chem), **bold**, ==yellow==, {col|..}, {col#id|..}; TeX: \\blue{..} etc.');
    } else {
      lines.push(...(components.length ? [''] : []), 'CUES (fire when "at" is said; "at" must be words from this beat\'s narration)');
      for (const [k, d] of Object.entries(CUES)) lines.push(`- ${k}: ${d}`);
      lines.push('', MARKUP);
    }
  }
  return lines.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  writeFileSync(new URL('./plan.schema.json', import.meta.url), JSON.stringify(fullSchema(), null, 1) + '\n');
  console.log(catalogue());
}
