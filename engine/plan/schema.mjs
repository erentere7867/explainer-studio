import { COMPONENTS } from './components.mjs';

export const QUANTITY_COLORS = ['blue', 'orange', 'green', 'purple', 'grey'];
export const EMPHASIS_COLORS = ['yellow', 'pink', 'ink', 'muted'];

const ROLES = {
  question: 'The full question and its options on the board; the narration reads the question itself in full, but not the options (they are on the board). Key data highlighted in its future colour, and a one-line summary "[situation] · [given] · want: [quantity]". No solving.',
  picture: 'The question as a drawing built part by part; the unknown is something you can point at. Ends with a prediction pause on the central puzzle.',
  concept: 'One fundamental the lesson needs, introduced just in time: picture → plain words → symbol → unit → value.',
  idea: 'The answer to the prediction: the single principle in plain words (the key sentence) and a picture, then the plan as numbered steps.',
  step: 'One step of the plan: re-show what it uses, introduce at most two new symbols, calculate with units, box the result.',
  formula: 'Where the textbook equation comes from: the concrete case → signed or symbolic form → words under each term.',
  answer: 'Pick the option and strike the rest; sense checks (sign, estimate, everyday comparison) and the most likely trap.',
  spot: 'How to recognise this type next time: the clues and the recipe in 3–5 coloured steps, and one variant.',
  recap: 'Say it back: 2–3 questions, a pause, short answers, and the key sentence word for word.',
  hook: 'One concrete situation the student can picture, and the puzzle in it that this topic answers. Told in words: no definitions, no symbols, no formula or equation, and not the answer or the numbers that settle it: the puzzle is left open. Ends with a prediction pause.',
  build: 'One new idea, and only one: start from the picture, say it in plain words, and only then give it its name, its symbol and its unit. Each build board leans on the one before.',
  example: 'The idea used on real numbers: say what is asked, set it up from the picture, calculate one visible step at a time with units, box the result, and say whether its size makes sense.',
  mistake: 'The wrong idea most students arrive with: show it as a student would write it, say why it is tempting, show the one thing that breaks it, and put the right idea next to it.',
  try: 'The student\'s turn: one short question that uses the idea in a slightly new way, a pause, then the answer and the one-line reason.',
};

export const STYLES = {
  teach: {
    name: 'Teach from zero', minutes: [5, 10], words: [800, 1500], pauses: [2, 6], keyRepeats: 2,
    brief: 'For a student starting from nothing: the full template, with fundamentals just in time, prediction and try-it pauses, how to spot the type, and a recap.',
    required: { question: 1, picture: 1, idea: 1, step: 1, answer: 1, spot: 1, recap: 1 },
    ranks: { question: [0, 0], picture: [1, 1], concept: [1, 3], idea: [2, 2], step: [3, 3], formula: [3, 3], answer: [4, 4], spot: [5, 5], recap: [6, 6] },
    roles: {},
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
  topic: { // its boards are chosen for the idea: no order, no fixed set
    name: 'Lesson', minutes: [4, 10], words: [500, 1500], pauses: [1, 4], keyRepeats: 0, asks: 'topic', free: true,
    brief: 'Teaches one idea the way it needs: a situation, drawings, every step worked out, and a question for the student.',
    required: { build: 1, try: 1 }, ranks: Object.fromEntries(['hook', 'picture', 'build', 'example', 'mistake', 'try', 'recap'].map((r) => [r, [0, 0]])),
    roles: {
      picture: 'The situation as a drawing, built part by part while it is described.',
      recap: 'One drawing or one line that holds the whole idea.',
    },
  },
};

export const QUESTION_STYLES = Object.fromEntries(Object.entries(STYLES).filter(([, s]) => !s.asks));

const effective = Object.fromEntries(Object.entries(STYLES).map(([name, st]) => [name, Object.freeze({ ...st, roleText: (r) => st.roles[r] || ROLES[r] })]));
export const effectiveStyle = (name) => effective[name] || null;

const str = { type: 'string', minLength: 1 };
const id = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_]*$' };
const obj = (properties, required) => ({ type: 'object', properties, ...(required?.length ? { required } : {}), additionalProperties: false });
export const defaultBoardLayout = (board) => (board.beats.some((beat) => (beat.show || []).some((b) => b.side === 'right')) ? 'split' : 'wide');

const list = (items, minItems, maxItems) => ({ type: 'array', items, minItems, ...(maxItems && { maxItems }) }), number = { type: 'number' };
/** What a board can show besides the drawings (components.mjs). The writer is told of both in ai/prompts.mjs. */
export const BLOCKS = {
  text: obj({ text: str }, ['text']),
  heading: obj({ text: str }, ['text']),
  note: obj({ text: str }, ['text']),
  math: obj({ tex: str }, ['tex']),
  list: obj({ items: list(str, 1, 12) }, ['items']),
  box: obj({ kind: { enum: ['idea', 'rule', 'warn', 'answer'] }, title: str, text: str }, ['kind', 'text']),
  table: obj({ rows: list(list({ type: 'string' }, 1, 8), 1, 12) }, ['rows']),
  code: obj({ lines: list({ type: 'string', maxLength: 160 }, 1, 20) }, ['lines']),
  options: obj({ items: list(str, 2, 8), cols: { type: 'integer', minimum: 1, maximum: 5 } }, ['items']),
  molecule: obj({ atoms: list(obj({ el: str, p: list(number, 3, 3), label: { type: ['string', 'boolean'] } }, ['el', 'p']), 1), bonds: { type: 'array', items: list({ type: 'integer' }, 2, 3) },
    lonePairs: { type: 'array', items: obj({ on: { type: 'integer' }, dir: list(number, 3, 3) }, ['on', 'dir']) }, height: number, spin: number, tilt: number }, ['atoms']),
};
const BLOCK_TYPES = [...Object.keys(BLOCKS), ...Object.keys(COMPONENTS)];

export const blockFieldSchema = (type) => (BLOCKS[type] || COMPONENTS[type].params);

/** What a cue does at its words: a glow, a part drawn, an option chosen or struck out, something faded. */
export const CUES = ['highlight', 'reveal', 'answer', 'pick', 'strike', 'dim'];

const cue = obj({ do: { enum: CUES }, target: str, at: str,
  hold: { anyOf: [{ type: 'number', exclusiveMinimum: 0 }, { const: 'forever' }] } }, ['do', 'target']);
const derived = { type: 'array', items: obj({ name: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]*$' }, expr: str, unit: { type: 'string' }, means: { type: 'string' } }, ['name', 'expr']) };

const span = { type: 'array', items: { type: 'integer', minimum: 0 }, minItems: 2, maxItems: 2 };

export const planSchema = obj({
  version: { const: 1 },
  style: { enum: Object.keys(STYLES) },
  label: str, topic: str, language: str,
  colors: { type: 'object', minProperties: 1, propertyNames: { enum: QUANTITY_COLORS }, additionalProperties: str },
  key_sentence: str,
  concepts: { type: 'array', maxItems: 8, items: str },
  answer: obj({ option: { type: 'string', pattern: '^[A-H]$' }, text: str }, ['text']),
  budget: obj({ roles: { type: 'array', items: { enum: Object.keys(ROLES) } }, boards: span, words: span, pauses: span }), // sized to the problem (prompts.mjs lessonBudget)
  source: obj({ text: str, options: { type: 'array', items: { type: 'string' } }, constants: { type: 'string' } }, ['text']),
  facts: { type: 'object', additionalProperties: obj({ value: { type: ['number', 'string'] }, unit: { type: 'string' }, means: { type: 'string' }, trap: { type: 'boolean' } }, ['value']) },
  computed: { type: 'object', additionalProperties: { type: 'number' } },
  derived,
  scene: {}, // the header's drawings that come back, on their way into the program
  program: { type: 'string' }, // what the lesson's drawings can use: its functions, and the pictures that come back
  boards: { type: 'array', minItems: 1, items: obj({
    role: { enum: Object.keys(ROLES) }, title: str, layout: { enum: ['wide', 'split', 'half', 'model'] },
    derived,
    beats: { type: 'array', minItems: 1, items: obj({
      say: str,
      show: { type: 'array', items: { type: 'object', required: ['type'], properties: { type: { enum: BLOCK_TYPES } } } },
      cues: { type: 'array', items: cue },
      pause: { type: 'number', minimum: 0, maximum: 15 },
    }, ['say']) },
  }, ['role', 'title', 'beats']) },
}, ['version', 'style', 'label', 'topic', 'colors', 'key_sentence', 'answer', 'boards']);
