// The tutor changes the lesson, on the student's request:
//   detour  1–3 new boards inserted after the board the student is on (another picture, a smaller step), after
//           which the lesson continues where it was;
//   slower  the board the student is on, written again more slowly (more, smaller steps; it may become two boards);
//           the original stays, and the student can switch between the versions.
// The new boards use the lesson plan's format, components and checks: each is validated on its own (numbers traced
// to the facts, the question or `derived`), repaired on its own, narrated and built as segments of the same page.
// One model call (plus repairs). The system prompt is fixed for every change (cached); the request carries what
// this change needs: the question, the facts, the colour key and the board(s) around the student.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSegment } from '../build.mjs';
import { compileBoard } from '../plan/compile.mjs';
import { derivedEntries } from '../plan/numbers.mjs';
import { catalogue } from '../plan/schema.mjs';
import { formatReport, lessonContext, validateBoard } from '../plan/validate.mjs';
import { autofix, normalize, renameFields, speakSymbols } from '../plan/fix.mjs';
import { FORMAT, PRINCIPLES, factTable } from './prompts.mjs';
import { complete, parseJsonAnswer } from './provider.mjs';

const CHANGE_SYSTEM = `You add to a narrated lesson that a student is watching: boards that build up on a screen while a voice
explains. The student asked for something the lesson does not give them yet; you write it in the lesson's own format,
colours and voice, so it fits in seamlessly.
${PRINCIPLES}
${FORMAT}

CATALOGUE
${catalogue()}

YOUR TASK (the request says which):
- detour: 1–3 new boards that make the point the student is stuck on clear another way: a concrete picture or
  component, a smaller step, an everyday comparison. Roles: "concept" for an idea or picture, "step" for a
  calculation. Start from what the student already saw; end by connecting back ("Back to the lesson: ...").
- slower: the given board written again for a student who found it too fast: the same content in more, smaller
  steps, each symbol and number introduced on its own, the calculation built line by line. One or two boards, same
  role as the original.
No pauses. No answer options and no answer cue. Every number must be a FACT, from the question, or a "derived" entry.
Return one JSON object: { "derived": [ ...new derived values, if any ], "boards": [ ...boards ] }`;

function changePrompt({ plan, bi, kind, request }) {
  const b = plan.boards[bi];
  return `QUESTION: ${plan.source?.text || ''}
${plan.source?.options?.length ? `Options: ${plan.source.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('   ')}` : ''}
VERIFIED ANSWER: ${plan.answer?.option ? `option ${plan.answer.option}, ` : ''}${plan.answer?.text || ''}
KEY SENTENCE: ${plan.key_sentence}
COLOURS (keep them): ${Object.entries(plan.colors || {}).map(([k, v]) => `${k}: ${v}`).join('; ')}
FACTS (computed by code; the only numbers you may use besides the question's, small integers and round estimates):
${factTable(plan.facts)}
${derivedEntries(plan).length ? `DERIVED (already defined): ${derivedEntries(plan).map((d) => `${d.name} = ${d.expr}`).join('; ')}\n` : ''}
${bi > 0 ? `THE BOARD BEFORE: ${JSON.stringify(plan.boards[bi - 1])}\n` : ''}THE BOARD THE STUDENT IS ON (board ${bi + 1} of ${plan.boards.length}): ${JSON.stringify(b)}

REQUEST: ${kind === 'slower' ? 'slower: write this board again, more slowly.' : 'detour: new boards to insert after this board.'}
${request ? `What the student said or accepted: "${request}"` : ''}`;
}

/**
 * Writes, checks and builds a change. Returns { boards, segs, calls }. `n` numbers the change (its segments are
 * k = 1000 + 10n + i, so their scene ids never collide with the lesson's).
 */
export async function makeChange({ plan, bi, kind, request, llm, lesson, outDir, n, log = console.log, align, maxRepairs = 2 }) {
  const ai = join(outDir, 'ai');
  mkdirSync(ai, { recursive: true });
  const calls = [];
  const messages = [{ role: 'user', content: changePrompt({ plan, bi, kind, request }) }];
  const work = structuredClone(plan);
  let accepted = null;
  for (let attempt = 0; attempt <= maxRepairs && !accepted; attempt++) {
    writeFileSync(join(ai, `change-${n}-${attempt + 1}.prompt.txt`), `${CHANGE_SYSTEM}\n\n${messages.map((m) => `--- ${m.role}\n${m.content}`).join('\n\n')}`);
    const r = await complete(llm, { stage: 'change', system: CHANGE_SYSTEM, messages, json: true, maxTokens: 16384, log, wait: 10 * 60e3 });
    writeFileSync(join(ai, `change-${n}-${attempt + 1}.txt`), r.text);
    calls.push({ stage: 'change', ...r.usage, ms: r.ms });
    log(`change ${n}: ${r.usage.input ?? '?'} in (${r.usage.cached ?? 0} cached), ${r.usage.output ?? '?'} out, ${r.usage.thinking ?? 0} thinking, ${(r.ms / 1000).toFixed(1)} s`);
    let report;
    try {
      const out = parseJsonAnswer(r.text);
      const boards = (Array.isArray(out.boards) ? out.boards : []).slice(0, kind === 'slower' ? 2 : 3);
      if (!boards.length) throw new Error('no boards');
      for (const b of boards) { b.role ||= kind === 'slower' ? plan.boards[bi].role : 'concept'; delete b.pause; for (const k of b.beats || []) delete k.pause; }
      work.derived = [...(plan.derived || []), ...(Array.isArray(out.derived) ? out.derived : [])];
      work.boards = [...plan.boards, ...boards];
      speakSymbols({ boards });
      normalize({ boards }); // the harness's own fixes (markup, box headings), as on every other board
      const ctx = lessonContext(work);
      const base = plan.boards.length;
      let results = boards.map((_, i) => validateBoard(work, base + i, ctx));
      if (results.reduce((a, x) => a + renameFields(work, x).length, 0)) results = boards.map((_, i) => validateBoard(work, base + i, ctx));
      if (results.some((x) => x.errors.length) && attempt === maxRepairs) { autofix({ boards }); results = boards.map((_, i) => validateBoard(work, base + i, ctx)); }
      const errors = [...results.flatMap((x) => x.errors), ...ctx.known.errors];
      if (!errors.length) accepted = { boards, results, base };
      else report = formatReport({ errors, warnings: [] });
    } catch (e) { report = `not valid JSON: ${e.message}`; }
    if (!accepted) {
      log(`change ${n}: attempt ${attempt + 1} not accepted`);
      messages.push({ role: 'assistant', content: r.text }, { role: 'user', content: `Not accepted:\n${report}\nReturn the complete corrected JSON object.` });
    }
  }
  if (!accepted) throw new Error('the new board did not pass the checks');
  const segs = [];
  for (const [i, b] of accepted.boards.entries()) {
    const scene = compileBoard(b, accepted.base + i, accepted.results[i].held, `x${n}_${i}_`);
    segs.push(await buildSegment(lesson, scene, 1000 + 10 * n + i, outDir, { log, align }));
  }
  return { boards: accepted.boards, derived: work.derived, segs, calls };
}
