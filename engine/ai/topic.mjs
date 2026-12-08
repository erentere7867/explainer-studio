// A lesson that teaches a topic nobody asked a question about. Before any board is written:
//   1. the designer decides what is taught and in which order (one JSON object: the goal, the hook, the picture, the
//      ideas one at a time, a worked example as a self-contained question, the usual mistake, a question for the student);
//   2. a second reading checks the design for wrong statements and corrects it, while
//   3. the worked example is solved with code like any pasted question (solve.mjs), so its numbers are computed.
// The lesson writer then writes the boards from the design and the computed facts (live.mjs).
import { TEACHING, factTable, studentSection, STREAM_FORMAT } from './prompts.mjs';
import { effectiveStyle } from '../plan/schema.mjs';
import { parseJsonAnswer } from './provider.mjs';

export const DESIGN_SYSTEM = `You design one short video lesson (3 to 6 minutes) that teaches one topic to one student. You do not write the lesson: you decide what it teaches, in which order, with which picture, example and mistake. A writer turns your design into boards; code computes the worked example's numbers.

Think like the best teacher of this subject, planning a lesson for a student sitting next to them.
${TEACHING}

HOW TO DESIGN
- Scope: one idea a student can leave with. If the topic is broad ("Maxwell's equations", "thermodynamics"), teach its first load-bearing idea and name the rest in "next". Never survey.
- Start where the student is. "knows" lists the two or three things the lesson leans on; if the request says the student lacks one of them, the first build teaches it, in one board, with a picture.
- The hook is a concrete situation with a real puzzle in it, one the student can have a wrong guess about. Not "have you ever wondered", not a definition, not history.
- The picture is the one drawing the whole lesson points at: three to six parts, named in the order they appear. Choose its kind by what it shows: a relationship between two quantities → graph; shapes, paths, forces, angles, anything in space → sketch; a quantity split into parts → bars; a process, cycle or chain of causes → diagram (never for geometry); a direction at every point → field.
- Builds: 1 to 3, each ONE idea, each needing the one before. For each: the plain-words version first, then the name, the symbol and the unit it earns.
- The worked example is a complete question a student could be set, with every value and unit it needs, small friendly numbers, and one numeric result. Write only the question: do not solve it and do not state its result anywhere in the design (code computes it). Only when its result is a number: if the natural example ends in a direction, a word, a list or a piece of code (which way a reaction shifts, what a program prints), set "example.question" to "" and put the whole worked case, with its outcome, in "example.setup" instead.
- Any state the example describes must be consistent with the numbers given (a system said to be at equilibrium must satisfy its own constant); when in doubt, give fewer numbers.
- The mistake is the wrong idea students really arrive with on this topic, written as the student would say or write it, with the one concrete case that breaks it.
- "try" uses the idea in a slightly new way and can be answered in the head in five seconds. Give its answer and one-line reason. Keep it free of arithmetic you cannot do exactly in your head.
- The key sentence is the idea in at most 16 plain words, sayable aloud, no symbols.
- Every statement must be true as written. Prefer the standard textbook convention and say which one when conventions differ. Do not use a number you are not certain of.

Reply with one JSON object and nothing else:
{"title":"at most 5 words","topic":"one line: the topic and the angle taken","goal":"After this lesson the student can ...","knows":["..."],
"hook":{"situation":"...","puzzle":"..."},
"picture":{"what":"what is drawn","parts":["in the order they appear"],"drawing":"graph | sketch | bars | diagram | field | number_line"},
"builds":[{"title":"at most 7 words","idea":"the one idea, in plain words","name":"its name, symbol and unit, if it gets one"}],
"example":{"title":"Worked example: ...","numeric":true if the result is one number with a unit and false if it is a direction, a word, a list or code,"question":"the full question, or \"\" when numeric is false","setup":"how the picture sets it up, without the result"},
"mistake":{"wrong":"as a student would put it","tempting":"why","breaks":"the one case that breaks it","right":"the right idea in one line"},
"try":{"question":"...","answer":"...","reason":"..."},
"key_sentence":"...","next":"the one topic to learn next","concepts":["2-5 lower-case concept names"],
"colors":{"blue":"the quantity blue stands for","orange":"...","green":"..."}}`;

export const REVIEW_SYSTEM = `You check the design of a short lesson before it is recorded, as a subject expert who is also an experienced teacher. A student will believe every word, so a wrong statement is the one unacceptable fault.

Read every statement in the design and check, in this order:
1. Truth: is each statement, definition, unit, sign and convention correct as written? Is the "try" answer correct? Is the mistake really a mistake, and does the case given really break it?
2. The worked example. With a question (a numeric example, solved by code): is the question complete (every value and unit needed), well posed, with one answer, using exactly the idea taught? The design must not state its result. With an empty question (an example whose outcome is a direction, a word or code): that is intended, leave the question empty; its setup holds the whole case with its outcome, which must be right.
3. Order: does any step use a word, symbol or idea before it is introduced? Does it assume something the student was said not to know?
4. Scope: is it one idea, teachable in 3 to 6 minutes?

Change only what is wrong; keep everything that is right word for word. Reply with one JSON object and nothing else:
{"checked":["every factual statement, definition, unit and answer in the design, each restated in at most 12 words and marked ok or WRONG: why; work any arithmetic out here"],"problems":["each fault found, one line; empty when there are none"],"changes":{only the top-level fields of the design that you corrected, each given whole in its corrected form, e.g. "try":{...}; {} when nothing is wrong}}`;

const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** What the student asked to be taught, as the designer reads it. Everything about the student comes last. */
export function designPrompt(topic, { learner = null } = {}) {
  return `TOPIC: ${clip(topic.topic, 300)}${topic.course ? `\nCOURSE: ${clip(topic.course, 120)}` : ''}
${topic.knows ? `WHAT THE STUDENT SAID THEY KNOW: ${clip(topic.knows, 400)}` : 'The student did not say what they know: assume the usual prerequisites of this topic and nothing more.'}
DEPTH: ${topic.depth === 'deep' ? 'thorough: three builds, the reason behind each step' : topic.depth === 'short' ? 'short: one build, the core idea only' : 'standard'}${studentSection(learner)}`;
}

const need = (o, k, where) => { if (typeof o?.[k] !== 'string' || !o[k].trim()) throw new Error(`the lesson design has no ${where}`); };

/** A design the writer can work from, or an error saying what is missing. */
export function checkDesign(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('the lesson design is not an object');
  for (const k of ['title', 'topic', 'key_sentence']) need(d, k, k);
  need(d.hook, 'puzzle', 'hook');
  need(d.mistake, 'wrong', 'mistake');
  need(d.try, 'question', 'question for the student');
  need(d.try, 'answer', 'answer to the question for the student');
  if (!Array.isArray(d.builds) || !d.builds.length) throw new Error('the lesson design has no build');
  d.builds = d.builds.filter((b) => b && typeof b === 'object').slice(0, 3);
  d.example = d.example && typeof d.example === 'object' ? d.example : {};
  d.example.question = d.example.numeric !== false && typeof d.example.question === 'string' ? d.example.question.trim() : '';
  d.title = clip(d.title, 60);
  d.concepts = (Array.isArray(d.concepts) ? d.concepts : []).map((c) => String(c).toLowerCase().trim()).filter(Boolean).slice(0, 5);
  return d;
}

/** The boards of a topic lesson, in order, each with what the design says goes on it. */
export function topicOutline(design) {
  const j = (...parts) => parts.filter(Boolean).join(' ');
  return [
    { role: 'hook', title: null, note: j(design.hook.situation, `Puzzle: ${design.hook.puzzle}`) },
    { role: 'picture', title: 'Picture it: …', note: j('Ends by saying the key sentence, word for word.', design.picture?.what, design.picture?.parts?.length ? `Parts, in order: ${design.picture.parts.join('; ')}.` : '', design.picture?.drawing ? `Drawing: ${design.picture.drawing}.` : '') },
    ...design.builds.map((b) => ({ role: 'build', title: clip(b.title, 70) || null, note: j(b.idea, b.name ? `Then its name: ${b.name}` : '') })),
    { role: 'example', title: clip(design.example.title, 70) || 'Worked example', note: j(design.example.question ? `Question: ${design.example.question}` : '', design.example.setup) },
    { role: 'mistake', title: 'The usual mistake', note: j(`Wrong: ${design.mistake.wrong}`, design.mistake.tempting ? `Tempting because: ${design.mistake.tempting}` : '', design.mistake.breaks ? `Broken by: ${design.mistake.breaks}` : '', design.mistake.right ? `Right: ${design.mistake.right}` : '') },
    { role: 'try', title: 'Your turn', note: j(`Ask: ${design.try.question}`, `Then a pause of 5 s, and after it a beat that gives the answer: ${design.try.answer}`, design.try.reason ? `Because: ${design.try.reason}` : '') },
    { role: 'recap', title: 'Recap', note: j(`Say the key sentence, word for word: ${design.key_sentence}`, design.next ? `Next: ${design.next}` : '') },
  ];
}

/** The writer's request for a topic lesson: the design, board by board, and the computed facts of its example. */
export function topicPrompt(design, facts, verified, style, options = {}) {
  const st = effectiveStyle(style, options);
  const off = [options.pauses === false && 'pauses'].filter(Boolean);
  const result = verified?.value != null ? `${+Number(verified.value).toPrecision(7)}${verified.unit ? ` ${verified.unit}` : ''}` : null;
  return `Write the ${st.name} for this design.
${off.length ? `The student turned off ${off.join(' and ')}: leave them out.\n` : ''}
LESSON DESIGN (checked; teach exactly this, in this order)
Topic: ${design.topic}
Goal: ${design.goal || ''}
The student already knows: ${(design.knows || []).join('; ') || 'the usual prerequisites'}
Key sentence (header "key_sentence", word for word): ${design.key_sentence}
Colours (header "colors"; keep these meanings on every board): ${Object.entries(design.colors || {}).map(([k, v]) => `${k}: ${v}`).join('; ') || 'choose one per quantity'}

BOARDS (write exactly these, in this order, each as the guide for its role says):
${topicOutline(design).map((e, i) => `${i + 1}. ${e.role}${e.title ? ` "${e.title}"` : ' (give it a title that is the puzzle as a question)'}\n   ${e.note}`).join('\n')}

${result ? `THE WORKED EXAMPLE'S RESULT, computed by code: ${result}. Box it on the example board.\n` : ''}FACTS (computed by code for the worked example; besides the numbers in the design, small integers and round estimates, the only numbers you may use):
${factTable(facts) || '(none: this lesson calculates nothing; do not invent numbers)'}

Length: about ${st.words[0]}–${st.words[1]} spoken words in total. Header: "topic", "key_sentence", "colors", "concepts", and "answer": {"text": the worked example's result in one short line}.${STREAM_FORMAT(null, {})}${studentSection(options.learner)}`;
}

/** Every text of the design, as the source the boards' numbers may come from. */
export const designText = (design) => {
  const out = [];
  const walk = (v) => { if (typeof v === 'string') out.push(v); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  walk(design);
  return out.join('\n');
};

/**
 * Designs a topic lesson, has the design checked, and has its worked example solved.
 * call(stage, system, prompt, opts) → text; solveExample(question, again) → what solve() returns; again: an earlier example was solved and is now discarded.
 */
export async function designTopic({ topic, learner = null, call, solveExample, log = () => {}, id = 'topic' }) {
  const prompt = designPrompt(topic, { learner });
  const write = async () => checkDesign(parseJsonAnswer(await call('design', DESIGN_SYSTEM, prompt, { maxTokens: 4096, effort: 'none' })));
  let design;
  try { design = await write(); }
  catch (e) { if (e.needResponse) throw e; log(`${id}: the design was unusable (${e.message.split('\n')[0]}); designing again`); design = await write(); }
  // The example is solved while the design is read again; a corrected example is solved again.
  // An example the solver cannot compute is taught without computed numbers rather than not taught at all.
  const solving = (question, again = false) => (question || again ? solveExample(question, again).catch((e) => {
    if (e.needResponse) throw e;
    log(`${id}: the worked example could not be computed (${e.message.split('\n')[0]}); the lesson is written without computed facts`);
    return null;
  }) : Promise.resolve(null));
  let asked = design.example.question, sol = solving(asked);
  let problems = [];
  try {
    const r = parseJsonAnswer(await call('review', REVIEW_SYSTEM, `THE REQUEST\n${prompt}\n\nTHE DESIGN\n${JSON.stringify(design)}`, { maxTokens: 4096, effort: 'none' }));
    problems = (Array.isArray(r.problems) ? r.problems : []).map((p) => clip(p, 300)).filter(Boolean);
    const changes = r.changes && typeof r.changes === 'object' && !Array.isArray(r.changes) ? r.changes : {};
    if (problems.length && !Object.keys(changes).length) {
      // Faults named with no correction: the designer writes it again knowing them.
      design = checkDesign(parseJsonAnswer(await call('design', DESIGN_SYSTEM, `${prompt}\n\nYOUR FIRST DESIGN\n${JSON.stringify(design)}\n\nA reviewer found these faults in it. Write the whole design again with each one fixed and everything else kept:\n${problems.map((p) => `- ${p}`).join('\n')}`, { maxTokens: 4096, effort: 'none' })));
    } else if (Object.keys(changes).length) design = checkDesign({ ...design, ...Object.fromEntries(Object.entries(changes).filter(([k]) => k in design)) });
  } catch (e) {
    if (e.needResponse) throw e;
    log(`${id}: the design could not be reviewed (${e.message.split('\n')[0]}); using it as designed`);
  }
  for (const p of problems) log(`${id}: design review: ${p}`);
  if (!asked) design.example.question = ''; // a conceptual example stays one: the solver computes numbers, not directions
  if (design.example.question !== asked) {
    await sol; // the first example's solution is put away before the corrected one is solved
    asked = design.example.question; sol = solving(asked, true);
  }
  return { design, problems, sol: await sol };
}
