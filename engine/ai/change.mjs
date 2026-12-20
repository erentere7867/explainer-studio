// Mid-lesson live changes (edit: modify current board in place; slower: gentler step-by-step; detour: clarifying boards; example: fresh worked example).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSegment } from '../build.mjs';
import { compileBoard } from '../plan/compile.mjs';
import { derivedEntries } from '../plan/numbers.mjs';
import { formatReport, isUntraced, lessonContext } from '../plan/validate.mjs';
import { degradeBoard, degradeCost, prepareBoard, settleBoard } from '../plan/fix.mjs';
import { formatOptions } from '../shared/text.mjs';
import { MAX_TOKENS, repairDrawing } from './writer.mjs';
import { BOARD_SYSTEM, SHARED_CORE_SYSTEM, boardRepairPrompt, factTable, studentSection } from './prompts.mjs';
import { completeWithCap, parseJsonAnswer } from './provider.mjs';

export const CHANGE_KINDS = new Set(['edit', 'detour', 'slower', 'example']);

export const CHANGE_SYSTEM = `${SHARED_CORE_SYSTEM}

YOUR TASK (the request says which):
- edit: rewrite/modify the given board in place to match the student's exact request (simpler analogy, visual diagram, more algebra steps, tighter focus, etc.). 1 board (or 2 if splitting a dense step), same role. Keep verified facts/colours.
- slower: rewrite the given board in more, smaller steps (each symbol/number introduced individually, calc built line by line). 1–2 boards, same role.
- detour: 1–2 new boards clarifying the stuck point another way (picture/component, smaller step, everyday comparison). Roles: "concept" (idea/picture), "step" (calculation). Start from what the student saw; end connecting back ("Back to the lesson: ...").
- example: 1 new concrete worked-example board right after the current board applying the same principle with fresh friendly numbers (computed via "derived" expressions over small literals or FACTS). Role: "step" or "example".
No pauses. No answer options and no answer cue. Every number must be a FACT, question value, or "derived".
Return one valid JSON object: { "derived": [ ...new derived values, if any ], "boards": [ ...boards ] }`;

const REQUEST_LABEL = {
  edit: 'edit: modify and replace this board according to the student request below.',
  slower: 'slower: write this board again, more slowly and step by step.',
  detour: 'detour: write 1–2 clarifying boards to insert right after this board.',
  example: 'example: write 1 concrete worked-example board (verified via "derived") to insert after this board.',
};

function changePrompt({ plan, bi, kind, request, learner = null }) {
  const b = plan.boards[bi], derived = derivedEntries(plan);
  return `QUESTION: ${plan.source?.text || ''}
${plan.source?.options?.length ? `Options: ${formatOptions(plan.source.options)}` : ''}
VERIFIED ANSWER: ${plan.answer?.option ? `option ${plan.answer.option}, ` : ''}${plan.answer?.text || ''}
KEY SENTENCE: ${plan.key_sentence}
COLOURS (keep): ${Object.entries(plan.colors || {}).map(([k, v]) => `${k}: ${v}`).join('; ')}
FACTS (computed by code):
${factTable(plan.facts)}
${derived.length ? `DERIVED (defined): ${derived.map((d) => `${d.name} = ${d.expr}`).join('; ')}\n` : ''}${bi > 0 ? `THE BOARD BEFORE: ${JSON.stringify(plan.boards[bi - 1])}\n` : ''}THE BOARD THE STUDENT IS ON (board ${bi + 1} of ${plan.boards.length}): ${JSON.stringify(b)}

REQUEST: ${REQUEST_LABEL[kind] || REQUEST_LABEL.detour}
${request ? `Student instruction: "${request}"` : ''}${studentSection(learner)}`;
}

export async function makeChange({ plan, bi, kind = 'detour', request, learner = null, llm, lesson, outDir, n, log = console.log, maxRepairs = 1, signal = null }) {
  const mode = CHANGE_KINDS.has(kind) ? kind : 'detour';
  const ai = join(outDir, 'ai');
  mkdirSync(ai, { recursive: true });
  const calls = [];
  const logCall = (stage, r) => {
    calls.push({ stage, ...r.usage, ms: r.ms });
    log(`change ${n}: ${stage}: ${r.usage.input ?? '?'} in (${r.usage.cached ?? 0} cached), ${r.usage.output ?? '?'} out, ${r.usage.thinking ?? 0} thinking, ${(r.ms / 1000).toFixed(1)} s`);
  };
  const cx = { id: `change-${n}`, llm, ai, log, record: (stage, _k, _model, r) => logCall(stage, r) };
  const ask = async (name, stage, system, messages, opts) => {
    signal?.throwIfAborted?.();
    writeFileSync(join(ai, `${name}.prompt.txt`), `${system}\n\n${messages.map((m) => `--- ${m.role}\n${m.content}`).join('\n\n')}`);
    const r = await completeWithCap(llm, { stage, system, messages, json: true, log, wait: 10 * 60e3, retry: stage !== 'change-repair', ...(signal && { signal }), ...opts },
      { allowCapRetry: stage !== 'change-repair', label: `change ${n}: ${stage}`, log });
    writeFileSync(join(ai, `${name}.txt`), r.text);
    logCall(stage, r);
    return r.text;
  };
  const role = (b) => b.role || (mode === 'slower' || mode === 'edit' ? plan.boards[bi].role : mode === 'example' ? 'step' : 'concept');
  const maxBoards = mode === 'example' ? 1 : mode === 'detour' ? 3 : 2;
  const noPauses = (b) => { delete b.pause; for (const k of b.beats || []) if (k) delete k.pause; return b; };
  const messages = [{ role: 'user', content: changePrompt({ plan, bi, kind: mode, request, learner }) }];
  let boards = [];
  for (let attempt = 1; attempt <= 2 && !boards.length; attempt++) {
    const text = await ask(`change-${n}-${attempt}`, 'change', CHANGE_SYSTEM, messages, { maxTokens: 6144, effort: 'none' });
    try {
      const out = parseJsonAnswer(text);
      boards = (Array.isArray(out.boards) ? out.boards : []).filter((b) => b && Array.isArray(b.beats)).slice(0, maxBoards);
      if (!boards.length) throw new Error('no boards');
      if (Array.isArray(out.derived) && out.derived.length) boards[0].derived = [...out.derived, ...(boards[0].derived || [])];
    } catch (e) {
      log(`change ${n}: attempt ${attempt} not usable: ${e.message}`);
      messages.push({ role: 'assistant', content: text }, { role: 'user', content: `Not usable: ${e.message}\nReturn the complete valid JSON object.` });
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
    // Try targeted drawing repair and $0 structural degradation before a full change-repair call (leave untraced numbers for repair).
    const structural = (rep) => rep.errors.filter((e) => !isUntraced(e));
    let sErrs = structural(r);
    if (sErrs.length) {
      const drawings = degradeCost(work.boards[at], { errors: sErrs }).drawings;
      if (drawings.length) {
        signal?.throwIfAborted?.();
        await Promise.all(drawings.map(async (block) => {
          const ki = work.boards[at].beats.findIndex((beat) => Array.isArray(beat?.show) && beat.show.includes(block));
          const si = work.boards[at].beats[ki].show.indexOf(block);
          const fixed = await repairDrawing(cx, { plan: work, bi: at, ki, block, errors: sErrs.filter((e) => e.path.startsWith(`boards[${at}].beats[${ki}].show[${si}]`)) });
          if (fixed && work.boards[at].beats[ki].show[si] === block) work.boards[at].beats[ki].show[si] = fixed;
        }));
        r = settleBoard(work, at, ctx, null).report;
        sErrs = structural(r);
      }
      for (let pass = 0; pass < 3 && sErrs.length; pass++) {
        const changes = degradeBoard(work, at, { errors: sErrs });
        if (!changes.length) break;
        for (const c of changes) log(`change ${n}: degraded: ${c}`);
        r = settleBoard(work, at, ctx, null).report;
        sErrs = structural(r);
      }
    }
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
  signal?.throwIfAborted?.();
  // Build modified segments in parallel for fast on-the-go updates.
  const segs = await Promise.all(accepted.map(({ board, held }, i) =>
    buildSegment(lesson, compileBoard(board, insertion + i, held, `x${n}_${i}_`), 1000 + 10 * n + i, outDir, { log })));
  return { boards: accepted.map((x) => x.board), segs, calls };
}
