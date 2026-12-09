// Topic lesson design: design -> expert review -> code-verified worked example -> writer prompt.
import { STREAM_FORMAT, factTable, studentSection } from './prompts.mjs';
import { effectiveStyle } from '../plan/schema.mjs';
import { parseJsonAnswer } from './provider.mjs';

const DESIGN_SYSTEM = `Design one 3–6 min video lesson teaching one topic to one student (writer builds boards; code computes numeric example results).

DESIGN RULES
- Scope: ONE load-bearing idea. Broad or two-part topics ("dot and cross product") → teach the first, name the second in "next", reflect choice in title. Relationships ("force and acceleration") are one idea.
- Prerequisites & order: list 2–3 real student prerequisites in "knows". If the student lacks one or asks for it from scratch, teach it as build 1 and move overflow to "next". Example, mistake, try, and key_sentence may use ONLY "knows" and "builds" (no later rules/symbols/laws).
- One carrying situation: hook's specific, believable everyday situation and numbers recur in the picture and builds; the build that resolves the puzzle answers it once with those same numbers.
- Open hook, words+picture before formula: hook and picture contain NO formula, equation, or symbol (words and measured quantities only), and never give away the puzzle's answer. First formula enters in a build after the picture, with one sentence on why we want it and what each term means.
- General method, not special case: avoid cases where the idea collapses to a shortcut (straight line, right angle, 0). Example must require the real method needed for a first standard textbook exercise. Use believable numbers.
- Picture: ONE drawing of the hook's situation with 3–6 named parts in reveal order (no side-by-side pairs; out/into-page vectors are labelled circles). Kind: relationship → graph; spatial/forces/geometry → sketch; parts → bars; process/causes → diagram (never geometry); vectors → field; scale → number_line.
- Builds: 1–3 incremental ideas (plain words → name, symbol, unit).
- Worked example: matches "goal" and textbook exercise form in a new known setting (one step harder than builds, small friendly numbers, consistent state). If numeric (one number+unit), give a complete self-contained "question" WITHOUT solving or stating its result (code computes it). If non-numeric (direction/word/list/code), set "numeric":false, "question":"", and put the full case+outcome in "setup".
- Mistake: common slip when USING the idea (not the hook puzzle again), phrased as a student would, broken by one concrete case.
- Try: new active case matching "goal" (1–2 mental steps or reasoning decision, not trivial 0/90° or swapped numbers) with answer + 1-line reason.
- Key sentence: ≤16 plain words, sayable aloud, no symbols, one idea (no "and"/";"). Colours: 2–3 fixed quantity colours. Every statement must be true; note standard convention if conventions differ.
- Think first in "notes" (scratchpad, omitted for writer) and write "why" in 1–2 friendly plain sentences (no symbols).

Reply with one JSON object in this key order:
{"notes":{"hard":"what students find hard","exercise":"first textbook exercise as printed","situations":["3 candidates"],"chosen":"chosen situation and why it needs no formula","shortcut":"special case where idea collapses, and case example uses instead","formula":"which build first shows a formula and what student saw before"},"why":"...","title":"≤5 words","topic":"topic and angle","goal":"After this lesson the student can ...","knows":["..."],"hook":{"situation":"...","puzzle":"..."},"picture":{"what":"...","parts":["in reveal order"],"drawing":"graph | sketch | bars | diagram | field | number_line"},"builds":[{"title":"≤7 words","idea":"plain words","name":"name, symbol, unit if any"}],"example":{"title":"Worked example: ...","numeric":true,"question":"full question or \"\" if non-numeric","setup":"how picture sets it up without result (or full case+outcome if non-numeric)"},"mistake":{"wrong":"student wording","tempting":"why","breaks":"case breaking it","right":"1-line right idea"},"try":{"question":"...","answer":"...","reason":"..."},"key_sentence":"...","next":"next topic","concepts":["2-5 lower-case names"],"colors":{"blue":"quantity","orange":"...","green":"..."}}`;

const REVIEW_SYSTEM = `Audit a short lesson design as a subject expert and teacher. Wrong statements are unacceptable.

Check in order:
1. Truth: every statement, definition, unit, sign, convention, "try" answer, and mistake/counterexample (work arithmetic in "checked").
2. Example: if numeric ("question" non-empty), is it complete, well-posed, single-answer, using the taught idea without stating its result? If non-numeric ("question" empty), is "setup" complete and right? If offering outcomes, is one actually the answer?
3. Order: does example/mistake/try/key_sentence use anything unearned (not in "builds" or "knows")? Does "knows" assume something the student lacks?
4. Scope: one 3–6 min idea (not two topics joined by "and")?
5. Teaching: any formula/equation/symbol in hook or picture? Does puzzle give away its answer? Shortcut-only cases? Matches first textbook exercise? Believable numbers? Example distinct from hook? Hook numbers carry through builds? Mistake distinct from hook puzzle? Active "try" step?

For multi-field scope/order/teaching faults, list them in "problems" and leave "changes" {}. For isolated factual fixes, put only corrected top-level fields in "changes". Fill "tests" first; every fault goes in "problems".

Reply with one JSON object:
{"tests":{"ideas":"things taught; >1 separate thing is a scope fault","exercise":"first textbook exercise vs example form (reading values off a table when textbook uses a formula is a fault)","example_method":"student steps ('read off' is a fault)","unearned":"rules/formulas used without being taught or known ('none' only after listing)","first_formula":"hook, picture, or build N","numbers":"physical numbers and plausibility"},"checked":["each factual claim/unit/answer in ≤12 words + ok or WRONG: why"],"problems":["1-line fault; empty if none"],"changes":{}}`;

const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const need = (o, k, where) => { if (typeof o?.[k] !== 'string' || !o[k].trim()) throw new Error(`the lesson design has no ${where}`); };
const FORMULA = /[=∂∫∑√^]|\\frac|\$|\b[a-zA-Z]\s*\(\s*[a-z]\s*(,\s*[a-z]\s*)*\)/;

function designPrompt(topic, { learner = null } = {}) {
  return `TOPIC: ${clip(topic.topic, 300)}${topic.course ? `\nCOURSE: ${clip(topic.course, 120)}` : ''}
${topic.knows ? `WHAT THE STUDENT SAID THEY KNOW: ${clip(topic.knows, 400)}` : 'Assume standard prerequisites only.'}
DEPTH: ${topic.depth === 'deep' ? 'thorough: three builds, reason behind each step' : topic.depth === 'short' ? 'short: one build, core idea only' : 'standard'}${studentSection(learner)}`;
}

function checkDesign(d) {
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

export function topicOutline(design) {
  const j = (...parts) => parts.filter(Boolean).join(' ');
  return [
    { role: 'hook', title: null, note: j(design.why ? `Open with what this lesson is about and why it matters: ${clip(design.why, 300)} Situation:` : '', design.hook.situation, `Puzzle: ${design.hook.puzzle}`) },
    { role: 'picture', title: 'Picture it: …', note: j('Situation drawn, puzzle still open, no formula/answer.', design.picture?.what, design.picture?.parts?.length ? `Parts in order: ${design.picture.parts.join('; ')}.` : '', design.picture?.drawing ? `Drawing: ${design.picture.drawing}.` : '') },
    ...design.builds.map((b, i, all) => ({ role: 'build', title: clip(b.title, 70) || null, note: j(b.idea, b.name ? `Name: ${b.name}` : '',
      i === all.length - 1 ? `End with exact key sentence: ${design.key_sentence}` : '') })),
    { role: 'example', title: clip(design.example.title, 70) || 'Worked example', note: j(design.example.question ? `Question: ${design.example.question}` : '', design.example.setup) },
    { role: 'mistake', title: 'The usual mistake', note: j(`Wrong: ${design.mistake.wrong}`, design.mistake.tempting ? `Tempting: ${design.mistake.tempting}` : '', design.mistake.breaks ? `Breaks: ${design.mistake.breaks}` : '', design.mistake.right ? `Right: ${design.mistake.right}` : '') },
    { role: 'try', title: 'Your turn', note: j(`Ask: ${design.try.question}`, `Pause 5 s, then answer: ${design.try.answer}`, design.try.reason ? `Reason: ${design.try.reason}` : '') },
    { role: 'recap', title: 'Recap', note: j(`Exact key sentence: ${design.key_sentence}`, design.next ? `Next: ${design.next}` : '') },
  ];
}

export function topicPrompt(design, facts, verified, style, options = {}) {
  const st = effectiveStyle(style, options);
  const result = verified?.value != null ? `${+Number(verified.value).toPrecision(7)}${verified.unit ? ` ${verified.unit}` : ''}` : null;
  return `Write the ${st.name} for this design.${options.pauses === false ? '\nThe student turned off pauses: leave them out.' : ''}

LESSON DESIGN (teach exactly this in order)
Topic: ${design.topic}
Goal: ${design.goal || ''}
Knows: ${(design.knows || []).join('; ') || 'standard prerequisites'}
Key sentence (header "key_sentence", verbatim): ${design.key_sentence}
Colours (header "colors", fixed across boards): ${Object.entries(design.colors || {}).map(([k, v]) => `${k}: ${v}`).join('; ') || 'one per quantity'}

BOARDS:
${topicOutline(design).map((e, i) => `${i + 1}. ${e.role}${e.title ? ` "${e.title}"` : ' (title = puzzle as a question)'}\n   ${e.note}`).join('\n')}

${result ? `WORKED EXAMPLE RESULT (computed): ${result}. Box it on the example board.\n` : ''}FACTS (computed; besides design numbers, small integers and round estimates, the only numbers allowed):
${factTable(facts) || '(none: conceptual lesson; do not invent numbers)'}

LESSON RULES
- Carry hook's situation & numbers through builds; resolve puzzle once in the build that earns it (not on hook or picture). Never introduce extra numbers for checks.
- No formula/equation/symbol on hook or picture (blocks or labels); first formula enters in a build with why + term meanings.
- Voice names only drawn/revealed shapes; use only rules taught in builds; keep the design's exact mistake; state claims only if established by design/facts.
- Connect each board's first sentence to the previous board; give reasons with claims; show the line producing every result.

Length: ${st.words[0]}–${st.words[1]} spoken words (~60–110/board, ≤160 example). Header: "topic", "key_sentence", "colors", "concepts", "answer": {"text": one-line result}.${STREAM_FORMAT(null, {}, null, 'hook')}${studentSection(options.learner)}`;
}

function designFaults(d) {
  const early = [d.hook?.situation, d.hook?.puzzle, d.picture?.what, ...(Array.isArray(d.picture?.parts) ? d.picture.parts : Object.values(d.picture?.parts || {}))]
    .filter((t) => typeof t === 'string' && FORMULA.test(t));
  return early.length ? [`Hook/picture contains a formula, equation or symbol ("${clip(early[0], 90)}"): use words and measured quantities only; first formula belongs to a build.`] : [];
}

export const designText = (design) => {
  const out = [];
  const walk = (v) => { if (typeof v === 'string') out.push(v); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  walk(design);
  return out.join('\n');
};

export async function designTopic({ topic, learner = null, call, solveExample, log = () => {}, id = 'topic' }) {
  const prompt = designPrompt(topic, { learner }), effort = process.env.APP_TOPIC_EFFORT || 'none';
  const write = async (extra = '') => checkDesign(parseJsonAnswer(await call('design', DESIGN_SYSTEM, prompt + extra, { maxTokens: 16384, effort })));
  let design;
  try { design = await write(); }
  catch (e) { if (e.needResponse) throw e; log(`${id}: the design was unusable (${e.message.split('\n')[0]}); designing again`); design = await write(); }
  const solving = (question, again = false) => (question || again ? solveExample(question, again).catch((e) => {
    if (e.needResponse) throw e;
    log(`${id}: the worked example could not be computed (${e.message.split('\n')[0]}); the lesson is written without computed facts`);
    return null;
  }) : Promise.resolve(null));
  let asked = design.example.question, sol = solving(asked), problems = [];
  try {
    const r = parseJsonAnswer(await call('review', REVIEW_SYSTEM, `THE REQUEST\n${prompt}\n\nTHE DESIGN\n${JSON.stringify(design)}`, { maxTokens: 4096, effort: 'none' }));
    problems = (Array.isArray(r.problems) ? r.problems : []).map((p) => clip(p, 300)).filter(Boolean);
    const changes = r.changes && typeof r.changes === 'object' && !Array.isArray(r.changes) ? r.changes : {};
    if (problems.length && !Object.keys(changes).length) {
      design = await write(`\n\nYOUR FIRST DESIGN\n${JSON.stringify(design)}\n\nFix these reviewer faults while keeping everything else (drop a second topic to "next" for scope faults; replace shortcut cases for shortcut faults):\n${problems.map((p) => `- ${p}`).join('\n')}`);
    } else if (Object.keys(changes).length) {
      design = checkDesign({ ...design, ...Object.fromEntries(Object.entries(changes).filter(([k]) => k in design)) });
    }
  } catch (e) {
    if (e.needResponse) throw e;
    log(`${id}: the design could not be reviewed (${e.message.split('\n')[0]}); using it as designed`);
  }
  for (const p of problems) log(`${id}: design review: ${p}`);
  const seen = designFaults(design);
  if (seen.length) {
    for (const p of seen) log(`${id}: design check: ${p}`);
    try { design = await write(`\n\nYOUR DESIGN SO FAR\n${JSON.stringify(design)}\n\nFix these remaining faults while keeping everything else:\n${seen.map((p) => `- ${p}`).join('\n')}`); }
    catch (e) { if (e.needResponse) throw e; log(`${id}: the design could not be written again (${e.message.split('\n')[0]}); using it as it is`); }
  }
  if (!asked) design.example.question = '';
  if (design.example.question !== asked) { await sol; asked = design.example.question; sol = solving(asked, true); }
  return { design, problems, sol: await sol };
}
