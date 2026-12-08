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
- Scope: one idea a student can leave with. If the topic is broad ("Maxwell's equations", "thermodynamics"), teach its first load-bearing idea and name the rest in "next". Never survey. A topic that names two separate things to learn ("dot and cross product", "mean and variance", "series and parallel") is two lessons: teach the first, name the second in "next", and let the title say which one this is. A topic that asks how two things relate ("how force and acceleration relate", "pressure and volume of a gas") is one idea, the relationship: teach that.
- Nothing is used before a build has taught it. The example, the mistake, the try question and the key sentence use only the ideas in "builds" and in "knows": no rule, formula, symbol, unit or law from later in the course, however natural the application looks.
- Start where the student is. "knows" lists the two or three things the lesson leans on, and each must be something this student really has. If the request says the student lacks a prerequisite, or asks for it to be built from the start, that prerequisite is what this lesson teaches first: give it the first build (a picture and one case with numbers), make the lesson's scope smaller to pay for it, and move what no longer fits to "next".
- One situation carries the lesson. The hook's situation and its numbers come back in the picture and in every build, and the build that makes the puzzle answerable answers it, once, with those same numbers. Never switch to other numbers to check a rule.
- The hook is a concrete situation with a real puzzle in it, one the student can have a wrong guess about. Not "have you ever wondered", not a definition, not history. Choose a situation worth remembering: something the student has seen, held or been surprised by, specific enough to picture (a named place, an object, a moment), not the textbook's stock case when a livelier one shows the same thing.
- Words and picture first, formula later. The hook and the picture hold no formula, no equation and no symbol: the situation is told in words and measured quantities ("the ground rises 30 centimetres over that one step"), never as "the height is given by h = ...". A formula first appears in a build, after the student has seen in the picture the thing it describes, and the build says in one sentence why we want a formula at all and what each term stands for. If the lesson needs a function, the picture shows its shape first and a build then introduces its formula as a description of that shape.
- The puzzle is left open. Its statement does not contain its own answer or the numbers that settle it; the student must be able to guess wrongly.
- Teach the general idea, not its easiest special case. The lesson's cases must not all be the one where the idea collapses into a shortcut (a straight line for a slope or a derivative, a right angle, a constant force, equal masses, a single element). Use the simple case once to meet the idea if it helps, then make the worked example a case where the shortcut would give the wrong result, so the student has to carry out the real method. Never state as the method a rule that holds only in the lesson's special case ("read off the number in front of x").
- After the lesson the student can do a first standard exercise on this topic. If the topic has a procedure (differentiate, balance, resolve into components), a build carries it out step by step on one case, and "knows" lists any earlier procedure it leans on.
- Numbers describe a believable world: a hill a person can walk up, a car at a road speed, a mass someone could lift. Check each against the situation.
- The picture is the hook's situation drawn, the one drawing the whole lesson points at: three to six parts, named in the order they appear, each a single thing one drawing of that kind can show (an arrow, a line, an angle, a curve, a box). One drawing, not two side by side. Something pointing out of or into the page is a small circle labelled "out of the page" or "into the page", never an arrow in the plane. Choose its kind by what it shows: a relationship between two quantities → graph; shapes, paths, forces, angles, anything in space → sketch; a quantity split into parts → bars; a process, cycle or chain of causes → diagram (never for geometry); a direction at every point → field.
- Builds: 1 to 3, each ONE idea, each needing the one before. For each: the plain-words version first, then the name, the symbol and the unit it earns.
- The worked example makes the student do exactly what "goal" says, with the builds' idea and nothing else, in a setting this student already knows (a second everyday or first-course situation, not the next chapter's physics). It is not the hook again with the nouns changed: it is a different kind of case, one step harder than the builds' case. It is a complete question a student could be set, with every value and unit it needs, small friendly numbers, and one numeric result. If its question has to quote a rule ("using A·B = ..."), no build taught that rule: change the example or add the build. If the student asked for something to be built from the start (components, say), the example may use it only when a build did build it. Ask for one thing. Never ask the student to choose between outcomes ("is it up or down") unless you are certain one of the offered outcomes is the answer. Write only the question: do not solve it and do not state its result anywhere in the design (code computes it). Only when its result is a number: if the natural example ends in a direction, a word, a list or a piece of code (which way a reaction shifts, what a program prints), set "example.question" to "" and put the whole worked case, with its outcome, in "example.setup" instead.
- Any state the example describes must be consistent with the numbers given (a system said to be at equilibrium must satisfy its own constant); when in doubt, give fewer numbers.
- The mistake is the wrong idea students really arrive with when they USE this idea, written as the student would say or write it, with the one concrete case that breaks it. It is not the hook's puzzle again, and not a wrong sum the hook already showed: the builds have answered that, so repeating it teaches nothing. Pick the next most common slip (a sign, a wrong angle, treating a number as a vector, the right rule on the wrong quantities).
- "try" makes the student do what "goal" says once more, on a new case: one or two steps of head arithmetic on new small numbers when the goal is to calculate, one step of reasoning on a new situation when the goal is to predict or explain. Not a special case that needs no work (an angle of 90 degrees, a value of zero), not the example with other numbers put in, and nothing the builds did not teach: the student has to decide something, not only repeat a step. Give its answer and one-line reason.
- The key sentence is the one idea in at most 16 plain words, sayable aloud, no symbols. One idea, so no "and" or semicolon joining two.
- Colours: two or three, each one quantity for the whole lesson (blue: the force), never a role that changes from board to board.
- Every statement must be true as written. Prefer the standard textbook convention and say which one when conventions differ. Do not use a number you are not certain of.

- Work it out in "notes" before you fill anything else. It is your scratch paper: the writer never sees it. Name what students find hard here, put down three different situations and pick the one that shows the idea with nothing but words and a drawing, write the first exercise a textbook sets on this topic as it would print it (the example must have that form, so the student can do their homework after this lesson; if it starts from a formula, a build teaches the rule for it from the situation's numbers), name the special case in which the idea collapses into a shortcut and the case your example uses instead, and say which build first shows a formula and what the student has seen by then.
- "why" is what the student gets from this idea, in one or two plain sentences a friend would say: what it lets them work out and where they will meet it (in this course, or in something they already care about). No symbols, no "is defined as".

Reply with one JSON object and nothing else, its fields in this order:
{"notes":{"hard":"what students find hard about this topic","exercise":"the first exercise a textbook sets on this topic, as printed","situations":["three candidate situations, one line each"],"chosen":"the one you take, and why it shows the idea without a formula","shortcut":"the special case where the idea collapses, and the case the example uses instead","formula":"the build that first shows a formula, and what the student has seen by then"},
"why":"...","title":"at most 5 words","topic":"one line: the topic and the angle taken","goal":"After this lesson the student can ...","knows":["..."],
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
   Can it be answered as posed: if it asks to choose between outcomes, is one of them really the answer? Work it out in "checked" before judging.
3. Order: does the example, the mistake, the try question or the key sentence use a rule, formula, symbol, unit or law that no build teaches and "knows" does not list? Does "knows" list something the student was said not to know, or asked to have built from the start?
4. Scope: is it one idea, teachable in 3 to 6 minutes? Two separate things to learn joined by "and" are two lessons; a relationship between two quantities is one.
5. Teaching: does the hook or the picture hold a formula, an equation or a symbol, or tell the situation as a formula (a fault: they are words and a drawing only)? Does the puzzle's statement give away its answer? Are the lesson's cases all the special case where the idea reduces to a shortcut, or is a rule stated as the method that is false outside that case (a fault: the example must need the real method)? Could the student do a first standard exercise on the topic afterwards? Are the numbers believable for the situation? Is the example the hook with the nouns changed? Does the hook's situation, with its numbers, carry through the builds? Is the mistake a different slip from the hook's puzzle (the same wrong sum with the same numbers is a fault)? Does the example quote or need a rule no build teaches? Does "try" need a step of work, of the kind the goal names?

A fault of order, scope or teaching usually reaches several fields: name it in "problems" and leave "changes" empty, and the designer will write the design again.

Fill "tests" first, answering each from the design as written; every fault a test shows goes into "problems".
Change only what is wrong; keep everything that is right word for word. Reply with one JSON object and nothing else:
{"tests":{"ideas":"the things this lesson sets out to teach, listed; more than one separate thing is a scope fault","exercise":"the first exercise a textbook sets on this topic, as it would print it (given what, find what); then whether the example has that same form. An example that only reads values off a table or a drawing when the textbook exercise starts from a formula is a teaching fault: a build must teach the rule and the example must use it","example_method":"the steps a student must carry out to get the example's result; 'read off' when the result can be read from the question without the method (a teaching fault)","unearned":"each rule, formula or result the example, mistake or try uses that no build derives and the student was not said to know (say 'none' only after naming what each uses)","first_formula":"the first place a formula, equation or symbol appears: hook, picture or build N","numbers":"each physical number with whether it is believable for the situation"},
"checked":["every factual statement, definition, unit and answer in the design, each restated in at most 12 words and marked ok or WRONG: why; work any arithmetic out here"],"problems":["each fault found, one line; empty when there are none"],"changes":{only the top-level fields of the design that you corrected, each given whole in its corrected form, e.g. "try":{...}; {} when nothing is wrong}}`;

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
  delete d.notes;
  d.title = clip(d.title, 60);
  d.concepts = (Array.isArray(d.concepts) ? d.concepts : []).map((c) => String(c).toLowerCase().trim()).filter(Boolean).slice(0, 5);
  return d;
}

/** The boards of a topic lesson, in order, each with what the design says goes on it. */
export function topicOutline(design) {
  const j = (...parts) => parts.filter(Boolean).join(' ');
  return [
    { role: 'hook', title: null, note: j(design.why ? `Open with what this lesson is about and why it is worth knowing, in the student's words: ${clip(design.why, 300)} Then the situation:` : '', design.hook.situation, `Puzzle: ${design.hook.puzzle}`) },
    { role: 'picture', title: 'Picture it: …', note: j('The situation drawn, the puzzle still open: no formula and no answer on this board.', design.picture?.what, design.picture?.parts?.length ? `Parts, in order: ${design.picture.parts.join('; ')}.` : '', design.picture?.drawing ? `Drawing: ${design.picture.drawing}.` : '') },
    ...design.builds.map((b, i, all) => ({ role: 'build', title: clip(b.title, 70) || null, note: j(b.idea, b.name ? `Then its name: ${b.name}` : '',
      i === all.length - 1 ? `Ends by saying the key sentence, word for word, now that it is earned: ${design.key_sentence}` : '') })),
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

RULES FOR THIS LESSON
- The hook's situation and numbers carry the lesson: the build that makes the puzzle answerable answers it, once, with those numbers. The picture board leaves it open, and no later board asks it again.
- Every check and every "for instance" uses numbers already on the boards. Never bring in new numbers to try a rule out. A second way to get the same result is run on those same numbers, step by step, and shown to give the same number.
- The voice names only what is drawn. If you describe an arrow, a dashed line or a grid, it is a shape in that board's drawing, revealed at that moment.
- Use only what the design's builds teach. If a step needs a rule the builds did not give, leave the step out.
- The hook and the picture board show no formula, equation or symbol, in a block or in a drawing's label: the situation in words and the drawing only. The first formula belongs to a build, introduced with one sentence on why it is wanted and what each term stands for.
- The hook's board does not state the puzzle's answer, in the voice or in a box.
- The lesson starts teaching with its first sentence. The hook says what today's idea is about and why the student wants it before the situation; nothing is left for a later board to make sense of.
- Explain, do not announce. Every claim comes with its reason in the same breath ("because ..."), every step says what it is for before it is done, and every new word is said in plain words first. No result appears without the line that produced it.
- Each board's first sentence picks up where the board before stopped ("we saw ..., so now ..."), so the lesson is one line of thought and not separate cards.
- The mistake board teaches the design's mistake, as designed. Do not replace it with another.
- A remark added to a result ("the steepest way", "the largest possible") is a claim like any other: say it only if the design or the facts establish it.

Length: about ${st.words[0]}–${st.words[1]} spoken words in total, at most ${st.words[1]}: about 60–110 on each board, up to 160 on the example. Header: "topic", "key_sentence", "colors", "concepts", and "answer": {"text": the worked example's result in one short line}.${STREAM_FORMAT(null, {})}${studentSection(options.learner)}`;
}

/** How hard the designer thinks. Not at all: it works its choices out in the design's "notes" instead, as the
 * design's reader does in its "checked" list. Low thinking gave better designs for 1.5 to 3 minutes more before the
 * first board. APP_TOPIC_EFFORT overrides it. */
export const topicEffort = () => process.env.APP_TOPIC_EFFORT || 'none';

const FORMULA = /[=∂∫∑√^]|\\frac|\$|\b[a-zA-Z]\s*\(\s*[a-z]\s*(,\s*[a-z]\s*)*\)/;
/** Faults of a design that need no judgement: a formula before the builds. */
export function designFaults(d) {
  const out = [];
  const early = [d.hook?.situation, d.hook?.puzzle, d.picture?.what, ...(Array.isArray(d.picture?.parts) ? d.picture.parts : Object.values(d.picture?.parts || {}))].filter((t) => typeof t === 'string' && FORMULA.test(t));
  if (early.length) out.push(`The hook or the picture holds a formula, an equation or a symbol ("${clip(early[0], 90)}"): tell it in words and measured quantities only; the first formula belongs to a build.`);
  return out;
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
  const prompt = designPrompt(topic, { learner }), effort = topicEffort();
  const write = async () => checkDesign(parseJsonAnswer(await call('design', DESIGN_SYSTEM, prompt, { maxTokens: 16384, effort })));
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
      design = checkDesign(parseJsonAnswer(await call('design', DESIGN_SYSTEM, `${prompt}\n\nYOUR FIRST DESIGN\n${JSON.stringify(design)}\n\nA reviewer found these faults in it. Write the whole design again with each one fixed and everything else kept. A scope fault is fixed by dropping the second thing from the title, the hook, every build, the try question and the key sentence, and naming it in \"next\"; a shortcut fault by changing the example to a case where the shortcut gives the wrong result, with a build that teaches the method it needs:\n${problems.map((p) => `- ${p}`).join('\n')}`, { maxTokens: 16384, effort })));
    } else if (Object.keys(changes).length) design = checkDesign({ ...design, ...Object.fromEntries(Object.entries(changes).filter(([k]) => k in design)) });
  } catch (e) {
    if (e.needResponse) throw e;
    log(`${id}: the design could not be reviewed (${e.message.split('\n')[0]}); using it as designed`);
  }
  for (const p of problems) log(`${id}: design review: ${p}`);
  // What code can see in the final design, whoever wrote it last: one more writing with those faults named.
  const seen = designFaults(design);
  if (seen.length) {
    for (const p of seen) log(`${id}: design check: ${p}`);
    try {
      design = checkDesign(parseJsonAnswer(await call('design', DESIGN_SYSTEM, `${prompt}\n\nYOUR DESIGN SO FAR\n${JSON.stringify(design)}\n\nIt still has these faults. Write the whole design again with each one fixed and everything else kept:\n${seen.map((p) => `- ${p}`).join('\n')}`, { maxTokens: 16384, effort })));
    } catch (e) { if (e.needResponse) throw e; log(`${id}: the design could not be written again (${e.message.split('\n')[0]}); using it as it is`); }
  }
  if (!asked) design.example.question = ''; // a conceptual example stays one: the solver computes numbers, not directions
  if (design.example.question !== asked) {
    await sol; // the first example's solution is put away before the corrected one is solved
    asked = design.example.question; sol = solving(asked, true);
  }
  return { design, problems, sol: await sol };
}
