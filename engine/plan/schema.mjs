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

/** Board roles, in the order of the lesson template (.claude/skills/explain/SKILL.md). */
export const ROLES = {
  question: 'The full question and options, read aloud, key data highlighted in its future colour, and a one-line summary "[situation] · [given] · want: [quantity]". No solving.',
  picture: 'The question as a drawing built part by part; the unknown is something you can point at. Ends with a prediction pause on the central puzzle.',
  concept: 'One fundamental the lesson needs, introduced just in time: picture → plain words → symbol → unit → value.',
  idea: 'The answer to the prediction: the single principle in plain words (the key sentence) and a picture, then the plan as numbered steps.',
  step: 'One step of the plan: re-show what it uses, introduce at most two new symbols, calculate with units, box the result.',
  formula: 'Where the textbook equation comes from: the concrete case → signed or symbolic form → words under each term.',
  answer: 'Pick the option and strike the rest; sense checks (sign, estimate, everyday comparison) and the most likely trap.',
  spot: 'How to recognise this type next time: the clues and the recipe in 3–5 coloured steps, and one variant.',
  your_turn: 'A twin problem with different numbers, the recipe as a scaffold, a long pause, then a compact solution.',
  drill: 'A rapid twin problem (exam cram): stated, short pause, worked in one or two lines.',
  beyond: 'Deep dive: why the principle is true, a connection to another topic, a misconception, or the limits of the model used.',
  recap: 'Say it back: 2–3 questions, a pause, short answers, and the key sentence word for word.',
};

/**
 * Teaching styles: one shared template, different depth. `ranks` gives each allowed role its place [earliest,
 * latest]; boards must not go backwards. `required` is the minimum count of each role.
 */
const teachRanks = { question: [0, 0], picture: [1, 1], concept: [1, 3], idea: [2, 2], step: [3, 3], formula: [3, 3],
  answer: [4, 4], spot: [5, 5], your_turn: [6, 6], recap: [7, 7] };
export const STYLES = {
  quick: { name: 'Quick answer', minutes: [1, 2.5], pauses: [0, 0],
    brief: 'What is asked, the key idea, the steps, the answer, one takeaway. No pauses, no fundamentals unless essential.',
    required: { question: 1, idea: 1, step: 1, answer: 1 },
    ranks: { question: [0, 0], idea: [1, 1], step: [2, 2], answer: [3, 3], spot: [4, 4] } },
  explain: { name: 'Explain', minutes: [3, 5.5], pauses: [0, 2],
    brief: 'Question, picture, big idea, steps, answer with a sense check, short recap.',
    required: { question: 1, picture: 1, idea: 1, step: 1, answer: 1, recap: 1 },
    ranks: { question: [0, 0], picture: [1, 1], concept: [1, 3], idea: [2, 2], step: [3, 3], formula: [3, 3], answer: [4, 4], recap: [7, 7] } },
  teach: { name: 'Teach from zero', minutes: [5, 11], pauses: [4, 8],
    brief: 'The full template: fundamentals just in time, prediction and try-it pauses, spot it next time, your turn, recap.',
    required: { question: 1, picture: 1, idea: 1, step: 1, answer: 1, spot: 1, your_turn: 1, recap: 1 }, ranks: teachRanks },
  deep: { name: 'Deep dive', minutes: [8, 16], pauses: [2, 8],
    brief: 'Beyond the question: why the principle is true, a derivation, connections, misconceptions, limits of the model.',
    required: { question: 1, picture: 1, idea: 1, step: 1, formula: 1, answer: 1, beyond: 2, recap: 1 },
    ranks: { ...teachRanks, beyond: [5, 5], your_turn: [6, 6] } },
  cram: { name: 'Exam cram', minutes: [2, 5], pauses: [2, 6],
    brief: 'Recognition clues first, the recipe, the traps in the options, then two or three rapid twin drills.',
    required: { question: 1, spot: 1, step: 1, answer: 1, drill: 2 },
    ranks: { question: [0, 0], spot: [1, 1], idea: [1, 1], step: [2, 2], answer: [3, 3], drill: [4, 4], recap: [5, 5] } },
  socratic: { name: 'Socratic', minutes: [5, 12], pauses: [7, 14],
    brief: 'Asks before telling at every step: a question, a pause, then the reveal. More pauses, same template.',
    required: { question: 1, picture: 1, idea: 1, step: 1, answer: 1, spot: 1, your_turn: 1, recap: 1 }, ranks: teachRanks },
};

const str = { type: 'string', minLength: 1 };
const id = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_]*$' };
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
/** Fields every block may have: id (to point cues at it), side (right column), at (appear when this phrase is said). */
const common = { id, side: { enum: ['left', 'right'] }, at: str };

/** Board text markup, explained once for the model. */
export const MARKUP = 'Board text markup: $TeX$ inline (\\ce{} for chemistry), **bold**, {colour|phrase} for a coloured phrase, ' +
  '{colour#id|phrase} to make it highlightable by a cue, ==yellow== emphasis. In TeX: \\blue{...} \\orange{...} etc.';

export const BLOCKS = {
  text: { doc: 'A short paragraph: keywords and labels, not the narrated sentence.', schema: obj({ text: str }, ['text']) },
  heading: { doc: 'A heading on the board.', schema: obj({ text: str }, ['text']) },
  note: { doc: 'A short handwritten-style note in yellow.', schema: obj({ text: str }, ['text']) },
  math: { doc: 'One display equation (KaTeX). Long equations: split across several math blocks.', schema: obj({ tex: str }, ['tex']) },
  list: { doc: 'Bulleted list of short items.', schema: obj({ items: { type: 'array', minItems: 1, maxItems: 6, items: str } }, ['items']) },
  box: { doc: 'Callout: idea (key sentence, results), rule (definitions, rules of thumb, recipes), warn (puzzles, traps), answer (final result).',
    schema: obj({ kind: { enum: ['idea', 'rule', 'warn', 'answer'] }, title: str, text: str }, ['kind', 'title', 'text']) },
  table: { doc: 'Table; the first row is the header.', schema: obj({ rows: { type: 'array', minItems: 2, maxItems: 8, items: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string' } } } }, ['rows']) },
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
export const BLOCK_TYPES = [...Object.keys(BLOCKS), ...Object.keys(COMPONENTS)];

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

/** Structural schema (blocks checked per type afterwards, so errors stay local and readable). */
export const planSchema = obj({
  version: { const: 1 },
  style: { enum: Object.keys(STYLES) },
  label: str,
  topic: str,
  language: str,
  colors: { type: 'object', minProperties: 1, propertyNames: { enum: QUANTITY_COLORS }, additionalProperties: str },
  key_sentence: str,
  answer: obj({ option: { type: 'string', pattern: '^[A-H]$' }, text: str }, ['text']),
  // Provenance, filled in by the harness (not the model): the question as given, and the values the solver's code
  // computed. With facts present, every number in the lesson must trace back to them (numbers.mjs).
  source: obj({ text: str, options: { type: 'array', items: { type: 'string' } }, constants: { type: 'string' } }, ['text']),
  facts: { type: 'object', additionalProperties: obj({ value: { type: 'number' }, unit: { type: 'string' }, means: { type: 'string' } }, ['value']) },
  // Numbers the lesson needs beyond the facts, as expressions over facts ("1 + ratio"), so they are computed too.
  derived: { type: 'array', items: obj({ name: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]*$' }, expr: str, unit: { type: 'string' }, means: { type: 'string' } }, ['name', 'expr']) },
  boards: { type: 'array', minItems: 1, items: obj({
    role: { enum: Object.keys(ROLES) }, title: str, layout: { enum: ['wide', 'split', 'half', 'model'] },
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
  definitions.figure = withCommon('figure', obj({ items: { type: 'array', minItems: 2, maxItems: 3, items: { anyOf: Object.keys(COMPONENTS).map(ref) } } }, ['items']));
  const s = structuredClone(planSchema);
  s.properties.boards.items.properties.beats.items.properties.show = { type: 'array', items: { anyOf: Object.keys(definitions).map(ref) } };
  return { $schema: 'http://json-schema.org/draft-07/schema#', title: 'Explainer Studio lesson plan', ...s, definitions };
}

/** Plain-text catalogue of blocks, components and cues for the planner prompt. */
export function catalogue() {
  const lines = ['BLOCKS (every block may have id, side: "right", at: "phrase")'];
  for (const [t, b] of Object.entries(BLOCKS)) lines.push(`- ${t}: ${b.doc}`);
  lines.push('', 'COMPONENTS (drawings; need an id; cue a part with "<id>.<part>")');
  for (const [t, c] of Object.entries(COMPONENTS)) {
    lines.push(`- ${t}: ${c.doc}`, `  example: ${JSON.stringify({ type: t, id: t.slice(0, 3), ...c.example })}`);
  }
  lines.push('', 'CUES (fire when "at" is said; "at" must be words from this beat\'s narration)');
  for (const [k, d] of Object.entries(CUES)) lines.push(`- ${k}: ${d}`);
  lines.push('', MARKUP);
  return lines.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  writeFileSync(new URL('./plan.schema.json', import.meta.url), JSON.stringify(fullSchema(), null, 1) + '\n');
  console.log(catalogue());
}
