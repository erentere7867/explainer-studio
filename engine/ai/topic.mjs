// Topic lessons, written in two turns of one conversation: the header line designs the lesson and carries a program
// computing every number it works out; the engine runs it and the boards are written from its results (boardsRequest).
// The design rules and the example live with the topic style in prompts.mjs (GUIDES.topic, examples/compact-topic.json).
import { questionText } from '../shared/question.mjs';
import { factTable, studentSection } from './prompts.mjs';
import { programOf } from './program.mjs';
import { answerText } from './questions.mjs';

const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// How much the student already knows, as one of three levels. A lesson is written for its level and never for one
// student, so everyone at that level can be given it.
const LEVELS = { zero: 'from zero: has not learned this or what it builds on; teach every prerequisite the topic needs before using it', basics: 'knows the usual prerequisites', solid: 'solid: skip the basics, spend the time on the hard part' };

// How the student likes to be taught. Like the level, one of a few, so a lesson suits everyone who chose the same.
const STYLES = { teach: 'step by step: one thing at a time, every step and symbol explained, nothing skipped', explain: 'explained as it goes: one example carries the lesson, and each idea comes when the example needs it',
  quick: 'quick: only the idea, one example and the usual mistake, in 4–5 boards' };

/** The user message: the request, the student, and the order of the boards. */
export function topicRequest(topic, { learner = null } = {}) {
  return `Plan and write a lesson for this request.
TOPIC: ${clip(topic.topic, 300)}${topic.course ? `\nCOURSE: ${clip(topic.course, 120)}` : ''}
LEVEL: ${LEVELS[topic.level] || LEVELS.basics}
HOW THEY LIKE TO BE TAUGHT: ${STYLES[topic.style] || STYLES.teach}

Write the header line only. Its programs run, and you write the boards from their numbers.${studentSection(learner)}`;
}

/** The second turn: what the header's programs computed (or why nothing), "Your turn" as the student gets it, and the
 * request for the boards. */
export function boardsRequest({ facts = {}, error = '', turn = null }) {
  const failed = error && `THE PROGRAM OF YOUR WORKED EXAMPLE FAILED (${clip(error, 200)}), so nothing is computed for it: work out each number a board needs in that board's "derived".`;
  const ran = Object.keys(facts).length && `YOUR PROGRAM RAN. ITS NUMBERS:\n${factTable(facts)}\nAnything a board says about them (half, three times, bigger, negative, close to) must be true of these values.`;
  const numbers = [failed, ran].filter(Boolean).join('\n\n') || 'This lesson has no computed numbers.';
  const asked = turn ? `\n\nTHE "TRY" BOARD ASKS EXACTLY THIS: ${turn.text}${turn.options.length ? `\nChoices: ${turn.options.join(' / ')}` : ''}\nWorked: ${turn.steps.join(' ')} Answer: ${answerText(turn)}.` : '';
  return `${numbers}${asked}\n\nNow write the boards of your outline, one per line. Change the outline where you see a better way.`;
}

const DESIGN_KEYS = ['think', 'title', 'goal', 'knows', 'outline', 'hook', 'example', 'scene', 'practice', 'next'];

/** Splits the header line into the lesson header and the design it carries, and names what the design gets wrong. */
export function readTopicHeader(raw) {
  const header = { ...raw }, design = {};
  for (const k of DESIGN_KEYS) if (k in header) { design[k] = header[k]; delete header[k]; }
  design.title = clip(design.title, 60);
  design.knows = (Array.isArray(design.knows) ? design.knows : [design.knows]).map((x) => clip(x, 120)).filter(Boolean).slice(0, 4);
  const ex = [design.example].flat()[0];
  design.example = { question: ex && typeof ex === 'object' ? questionText(ex) : '', python: programOf(ex) };
  design.scene = [design.scene ?? []].flat().join('\n');
  design.practice = [design.practice ?? []].flat().slice(0, 3);
  const faults = [];
  if (design.example.question && !/\d/.test(design.example.question)) faults.push('the worked example has no numbers');
  if (design.example.question && !design.example.python) faults.push('the worked example has no program');
  return { header, design, faults };
}

/** What the app shows of a design: its title, its goal, the question it opens with and the topic to learn next. */
export function designSummary(d) {
  const out = {};
  for (const [k, n] of [['title', 120], ['goal', 240], ['hook', 320], ['next', 160]]) if (typeof d?.[k] === 'string' && d[k].trim()) out[k] = d[k].trim().slice(0, n);
  return Object.keys(out).length ? out : null;
}

/** The design's words: the givens a board may type as digits (the hook's and the example's). */
export const topicSource = (design) => [design.hook, design.example?.question, design.goal].filter((x) => typeof x === 'string').join('\n');
