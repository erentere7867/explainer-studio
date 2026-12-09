// Mid-lesson changes (detour: 1–3 clarifying boards; slower: re-pacing current board into 1–2 boards).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSegment } from '../build.mjs';
import { compileBoard } from '../plan/compile.mjs';
import { derivedEntries } from '../plan/numbers.mjs';
import { formatReport, lessonContext } from '../plan/validate.mjs';
import { settleBoard } from '../plan/fix.mjs';
import { formatOptions } from '../shared/text.mjs';
import { MAX_TOKENS, prepareBoard } from './live.mjs';
import { BOARD_SYSTEM, SHARED_CORE_SYSTEM, boardRepairPrompt, factTable } from './prompts.mjs';
import { capHit, complete, parseJsonAnswer } from './provider.mjs';

export const CHANGE_SYSTEM = `${SHARED_CORE_SYSTEM}

YOUR TASK (the request says which):
- detour: 1–3 new boards clarifying the stuck point another way (picture/component, smaller step, everyday comparison). Roles: "concept" (idea/picture), "step" (calculation). Start from what the student saw; end connecting back ("Back to the lesson: ...").
- slower: rewrite the given board in more, smaller steps (each symbol/number introduced individually, calc built line by line). 1–2 boards, same role.
No pauses. No answer options and no answer cue. Every number must be a FACT, question value, or "derived".
Return one JSON object: { "derived": [ ...new derived values, if any ], "boards": [ ...boards ] }`;

function changePrompt({ plan, bi, kind, request }) {
  const b = plan.boards[bi], derived = derivedEntries(plan);
  return `QUESTION: ${plan.source?.text || ''}
${plan.source?.options?.length ? `Options: ${formatOptions(plan.source.options)}` : ''}
VERIFIED ANSWER: ${plan.answer?.option ? `option ${plan.answer.option}, ` : ''}${plan.answer?.text || ''}
KEY SENTENCE: ${plan.key_sentence}
COLOURS (keep): ${Object.entries(plan.colors || {}).map(([k, v]) => `${k}: ${v}`).join('; ')}
FACTS (computed by code):
${factTable(plan.facts)}
${derived.length ? `DERIVED (defined): ${derived.map((d) => `${d.name} = ${d.expr}`).join('; ')}\n` : ''}${bi > 0 ? `THE BOARD BEFORE: ${JSON.stringify(plan.boards[bi - 1])}\n` : ''}THE BOARD THE STUDENT IS ON (board ${bi + 1} of ${plan.boards.length}): ${JSON.stringify(b)}

REQUEST: ${kind === 'slower' ? 'slower: write this board again, more slowly.' : 'detour: new boards to insert after this board.'}
${request ? `What the student said or accepted: "${request}"` : ''}`;
}

export async function makeChange({ plan, bi, kind, request, llm, lesson, outDir, n, log = console.log, maxRepairs = 2 }) {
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
  const messages = [{ role: 'user', content: changePrompt({ plan, bi, kind, request }) }];
  let boards = [];
  for (let attempt = 1; attempt <= 2 && !boards.length; attempt++) {
    const text = await ask(`change-${n}-${attempt}`, 'change', CHANGE_SYSTEM, messages, { maxTokens: 16384, effort: 'low' });
    try {
      const out = parseJsonAnswer(text);
      boards = (Array.isArray(out.boards) ? out.boards : []).filter((b) => b && Array.isArray(b.beats)).slice(0, kind === 'slower' ? 2 : 3);
      if (!boards.length) throw new Error('no boards');
      if (Array.isArray(out.derived) && out.derived.length) boards[0].derived = [...out.derived, ...(boards[0].derived || [])];
    } catch (e) {
      log(`change ${n}: attempt ${attempt} not usable: ${e.message}`);
      messages.push({ role: 'assistant', content: text }, { role: 'user', content: `Not usable: ${e.message}\nReturn the complete JSON object.` });
    }
  }
  if (!boards.length) throw new Error('the change was not written');
  const accepted = [], insertion = Math.min(bi + 1, plan.boards.length), after = plan.boards[bi]?.title;
  let repairs = 0;
  for (const first of boards) {
    const at = insertion + accepted.length;
    const work = { ...plan, colors: { ...plan.colors }, boards: [...plan.boards.slice(0, insertion), ...accepted.map((x) => x.board),
      noPauses({ ...first, role: role(first) }), ...plan.boards.slice(insertion)] };
    const ctx = lessonContext({ ...work, boards: work.boards.slice(0, at) });
    const prep = (b) => prepareBoard({ ...work, boards: work.boards.slice(0, at) }, b);
    prep(work.boards[at]);
    let r = settleBoard(work, at, ctx, null).report;
    for (let attempt = 1; attempt <= maxRepairs && r.errors.length; attempt++) {
      const prompt = boardRepairPrompt(work, at, formatReport({ errors: r.errors, warnings: [] }), { style: plan.style, options: plan.options, after });
      const text = await ask(`change-${n}-repair-${++repairs}`, 'change-repair', BOARD_SYSTEM, [{ role: 'user', content: prompt }], { maxTokens: MAX_TOKENS.board, effort: 'none' });
      try {
        const fixed = parseJsonAnswer(text);
        if (Array.isArray(fixed?.beats)) { work.boards[at] = noPauses({ ...fixed, role: work.boards[at].role }); prep(work.boards[at]); }
      } catch (e) { log(`change ${n}: a repair was not JSON: ${e.message}`); }
      r = settleBoard(work, at, ctx, null).report;
    }
    if (r.errors.length) { log(`change ${n}: a board was left out: ${r.errors[0].path}: ${r.errors[0].message}`); continue; }
    accepted.push({ board: work.boards[at], held: r.held });
  }
  if (!accepted.length) throw new Error('the new board did not pass the checks');
  const segs = [];
  for (const [i, { board, held }] of accepted.entries()) {
    segs.push(await buildSegment(lesson, compileBoard(board, insertion + i, held, `x${n}_${i}_`), 1000 + 10 * n + i, outDir, { log }));
  }
  return { boards: accepted.map((x) => x.board), segs, calls };
}
