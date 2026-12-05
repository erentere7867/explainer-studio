// The tutor changes the lesson, on the student's request:
//   detour  1–3 new boards inserted after the board the student is on (another picture, a smaller step), after
//           which the lesson continues where it was;
//   slower  the board the student is on, written again more slowly (more, smaller steps; it may become two boards);
//           the original stays, and the student can switch between the versions.
// The new boards use the lesson plan's format, components and checks: each is validated on its own (numbers traced
// to the facts, the question or `derived`), fixed by the harness, repaired on its own if still refused (one small call
// per board), narrated and built as segments of the same page. One model call (plus those repairs). The system prompt is fixed for every change (cached); the request carries what
// this change needs: the question, the facts, the colour key and the board(s) around the student.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSegment } from '../build.mjs';
import { compileBoard } from '../plan/compile.mjs';
import { derivedEntries } from '../plan/numbers.mjs';
import { catalogue } from '../plan/schema.mjs';
import { formatReport, lessonContext } from '../plan/validate.mjs';
import { normalize, settleBoard, speakSymbols } from '../plan/fix.mjs';
import { MAX_TOKENS } from './pipeline.mjs';
import { BOARD_SYSTEM, FORMAT, PRINCIPLES, boardRepairPrompt, factTable } from './prompts.mjs';
import { capHit, complete, parseJsonAnswer } from './provider.mjs';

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
 * k = 1000 + 10n + i, so their scene ids never collide with the lesson's). One call writes the change; each of its
 * boards then gets the harness's own fixes and, if the checks still refuse it, its own small repairs (BOARD_SYSTEM:
 * that board, its errors and the lesson's brief), as boards of a lesson do. A board that cannot be accepted is left
 * out; a change with no board left fails.
 */
export async function makeChange({ plan, bi, kind, request, llm, lesson, outDir, n, log = console.log, align, maxRepairs = 2 }) {
  const ai = join(outDir, 'ai');
  mkdirSync(ai, { recursive: true });
  const calls = [];
  const ask = async (name, stage, system, messages, opts) => {
    writeFileSync(join(ai, `${name}.prompt.txt`), `${system}\n\n${messages.map((m) => `--- ${m.role}\n${m.content}`).join('\n\n')}`);
    const r = await complete(llm, { stage, system, messages, json: true, log, wait: 10 * 60e3, ...opts });
    if (capHit(r.finish)) throw new Error(`${stage}: capped, not using a cut answer`);
    writeFileSync(join(ai, `${name}.txt`), r.text);
    calls.push({ stage, ...r.usage, ms: r.ms });
    log(`change ${n}: ${stage}: ${r.usage.input ?? '?'} in (${r.usage.cached ?? 0} cached), ${r.usage.output ?? '?'} out, ${r.usage.thinking ?? 0} thinking, ${(r.ms / 1000).toFixed(1)} s`);
    return r.text;
  };
  const role = (b) => b.role || (kind === 'slower' ? plan.boards[bi].role : 'concept');
  const noPauses = (b) => { delete b.pause; for (const k of b.beats || []) if (k) delete k.pause; return b; };
  // 1. The change: asked again only when its answer has no boards at all.
  const messages = [{ role: 'user', content: changePrompt({ plan, bi, kind, request }) }];
  let boards = [];
  for (let attempt = 1; attempt <= 2 && !boards.length; attempt++) {
    const text = await ask(`change-${n}-${attempt}`, 'change', CHANGE_SYSTEM, messages, { maxTokens: 16384, effort: 'low' });
    try {
      const out = parseJsonAnswer(text);
      boards = (Array.isArray(out.boards) ? out.boards : []).filter((b) => b && Array.isArray(b.beats)).slice(0, kind === 'slower' ? 2 : 3);
      if (!boards.length) throw new Error('no boards');
      // Values the change defines go with its first board, so each board is checked (and repaired) on its own.
      if (Array.isArray(out.derived) && out.derived.length) boards[0].derived = [...out.derived, ...(boards[0].derived || [])];
    } catch (e) {
      log(`change ${n}: attempt ${attempt} not usable: ${e.message}`);
      messages.push({ role: 'assistant', content: text }, { role: 'user', content: `Not usable: ${e.message}\nReturn the complete JSON object.` });
    }
  }
  if (!boards.length) throw new Error('the change was not written');
  // 2. Each board in turn, checked where it will play (after the board the student is on, and the change's boards before it).
  const accepted = [], base = plan.boards.length, insertion = Math.min(bi + 1, plan.boards.length), after = plan.boards[bi]?.title;
  let repairs = 0;
  for (const first of boards) {
    const at = insertion + accepted.length;
    const work = { ...plan, colors: { ...plan.colors }, boards: [...plan.boards.slice(0, insertion), ...accepted.map((x) => x.board),
      noPauses({ ...first, role: role(first) }), ...plan.boards.slice(insertion)] };
    const ctx = lessonContext({ ...work, boards: work.boards.slice(0, at) });
    const prepare = (b) => { speakSymbols({ boards: [b] }); normalize({ boards: [b], colors: work.colors }); };
    prepare(work.boards[at]);
    let r = settleBoard(work, at, ctx, null).report;
    for (let attempt = 1; attempt <= maxRepairs && r.errors.length; attempt++) {
      const prompt = boardRepairPrompt(work, at, formatReport({ errors: r.errors, warnings: [] }), { style: plan.style, options: plan.options, after });
      const text = await ask(`change-${n}-repair-${++repairs}`, 'change-repair', BOARD_SYSTEM, [{ role: 'user', content: prompt }], { maxTokens: MAX_TOKENS.board, effort: 'none' });
      try {
        const fixed = parseJsonAnswer(text);
        if (Array.isArray(fixed?.beats)) { work.boards[at] = noPauses({ ...fixed, role: work.boards[at].role }); prepare(work.boards[at]); }
      } catch (e) { log(`change ${n}: a repair was not JSON: ${e.message}`); }
      r = settleBoard(work, at, ctx, null).report;
    }
    if (r.errors.length) { log(`change ${n}: a board was left out: ${r.errors[0].path}: ${r.errors[0].message}`); continue; }
    accepted.push({ board: work.boards[at], held: r.held });
  }
  if (!accepted.length) throw new Error('the new board did not pass the checks');
  const segs = [];
  for (const [i, { board, held }] of accepted.entries()) {
    const scene = compileBoard(board, insertion + i, held, `x${n}_${i}_`);
    segs.push(await buildSegment(lesson, scene, 1000 + 10 * n + i, outDir, { log, align }));
  }
  return { boards: accepted.map((x) => x.board), derived: accepted.flatMap((x) => x.board.derived || []), segs, calls };
}
