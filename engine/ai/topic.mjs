// Topic lessons: one streamed call designs the lesson in its header line and then writes the boards. The header
// carries a program computing every number the lesson works out; the engine runs it the moment the header arrives.
// The design rules and the example live with the topic style in prompts.mjs (GUIDES.topic, examples/compact-topic.json).
import { createHash } from 'node:crypto';
import { effectiveStyle } from '../plan/schema.mjs';
import { studentSection } from './prompts.mjs';

const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const FORMULA = /[=∂∫∑√^]|\\frac|\$|\b[a-zA-Z]\s*\(\s*[a-z]\s*(,\s*[a-z]\s*)*\)/;

// How much the student already knows, as one of three levels. A lesson is designed for its level, so every student
// at that level can be given it: the level, not the wording of the request, is what a shared lesson is keyed by.
const FROM_ZERO = /\b(?:from (?:zero|scratch|the (?:start|beginning))|never (?:learn|seen|stud|met|done)\w*|no (?:background|prior|experience|idea)|beginner|new to|(?:does|do)(?: not|n't) know|has(?: not|n't) (?:met|seen|learn)\w*|nothing)\b/i;
const SOLID = /\b(?:only the hard|advanced|already (?:know|comfortable|familiar)|comfortable with|refresher|revis\w*|solid|strong)\b/i;
export const knowsLevel = (knows) => (FROM_ZERO.test(knows || '') ? 'zero' : SOLID.test(knows || '') ? 'solid' : 'basics');
const LEVELS = { zero: 'from zero: teach every prerequisite the topic needs', basics: 'knows the usual prerequisites', solid: 'solid: skip the basics, spend the time on the hard part' };

const FILLER = new Set('a an the of for to in on and with about how what is are does do intro introduction basics basic understanding'.split(' '));
/** The lesson cache key of a topic: its own words (filler and plurals folded), the level and the depth. */
export function topicKey({ topic, knows, depth }) {
  const words = String(topic || '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)?.filter((w) => !FILLER.has(w)).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w)) || [];
  const exact = createHash('sha256').update(JSON.stringify(['topic', words.join(' '), knowsLevel(knows), depth || 'standard'])).digest('hex').slice(0, 24);
  return { exact, loose: '', words };
}

/** The user message: the request, the student, and the order of the boards. */
export function topicRequest(topic, { learner = null, options = {} } = {}) {
  const st = effectiveStyle('topic', options);
  const depth = topic.depth === 'deep' ? 'thorough: three builds, reason behind each step' : topic.depth === 'short' ? 'short: one build, core idea only' : 'standard';
  return `Design and write the ${st.name} for this request.${options.pauses === false ? '\nThe student turned off pauses: leave them out.' : ''}
TOPIC: ${clip(topic.topic, 300)}${topic.course ? `\nCOURSE: ${clip(topic.course, 120)}` : ''}
LEVEL: ${LEVELS[knowsLevel(topic.knows)]}${topic.knows ? `\nIN THE STUDENT'S WORDS: ${clip(topic.knows, 400)}` : ''}
DEPTH: ${depth}

Length: ${st.words[0]}–${st.words[1]} spoken words (~60–110 per board, ≤160 on the example). Boards in order: hook (titled with the puzzle as a question), picture, 1–3 builds, example, mistake, try, recap.
Header first: title, topic, goal, knows, plan, hook, key_sentence, colors, concepts, example, answer ({"text": the example's one-line result}), next.${studentSection(learner)}`;
}

const DESIGN_KEYS = ['title', 'goal', 'knows', 'plan', 'hook', 'example', 'next'];

/** Splits the header line into the lesson header and the design it carries, and names what the design gets wrong. */
export function readTopicHeader(raw) {
  const header = { ...raw }, design = {};
  for (const k of DESIGN_KEYS) if (k in header) { design[k] = header[k]; delete header[k]; }
  design.title = clip(design.title, 60);
  design.knows = (Array.isArray(design.knows) ? design.knows : [design.knows]).map((x) => clip(x, 120)).filter(Boolean).slice(0, 4);
  const ex = design.example && typeof design.example === 'object' ? design.example : {};
  design.example = { question: typeof ex.question === 'string' ? ex.question.trim() : '', python: typeof ex.python === 'string' ? ex.python.trim() : '' };
  const faults = [];
  if (typeof design.hook === 'string' && FORMULA.test(design.hook)) faults.push(`the hook has a formula or symbol: "${clip(design.hook, 90)}"`);
  if (design.example.question && !/\d/.test(design.example.question)) faults.push('the worked example has no numbers');
  if (design.example.question && !design.example.python) faults.push('the worked example has no program');
  return { header, design, faults };
}

/** What the app shows of a design (its title, goal and the topic to learn next), for the live event and cached copies alike. */
export function designSummary(d) {
  const out = {};
  for (const [k, n] of [['title', 120], ['goal', 240], ['next', 160]]) if (typeof d?.[k] === 'string' && d[k].trim()) out[k] = d[k].trim().slice(0, n);
  return Object.keys(out).length ? out : null;
}

/** The design's words: the givens a board may type as digits (the hook's and the example's). */
export const topicSource = (design) => [design.hook, design.plan, design.example?.question, design.goal].filter((x) => typeof x === 'string').join('\n');

/** The boards of a topic lesson, for writing one the author left out. */
export function topicOutline(design, header = {}) {
  const j = (...parts) => parts.filter(Boolean).join(' ');
  return [
    { role: 'hook', title: null, note: j(design.hook && `Situation and puzzle: ${design.hook}`, 'No formula; the puzzle stays open; end with a prediction pause.') },
    { role: 'picture', title: 'Picture it: …', note: 'The hook\'s situation as one drawing built part by part; no formula, no answer yet.' },
    { role: 'build', title: null, note: j('One new idea in plain words, then its name, symbol and unit.', header.key_sentence && `End with the exact key sentence: ${header.key_sentence}`) },
    { role: 'example', title: 'Worked example', note: j(design.example?.question && `Question: ${design.example.question}`, 'Set it up from the picture, one visible step at a time, box the result.') },
    { role: 'mistake', title: 'The usual mistake', note: 'The slip students make when using the idea, why it tempts, the case that breaks it, the right idea.' },
    { role: 'try', title: 'Your turn', note: 'One new case, a pause of 5 s, then the answer and the one-line reason.' },
    { role: 'recap', title: 'Recap', note: j(header.key_sentence && `Exact key sentence: ${header.key_sentence}`, design.next && `Next: ${design.next}`) },
  ];
}
