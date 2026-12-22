// The lesson writer's model calls: the request, the streamed
// lesson and its continuation when cut, and the one-board and one-drawing repairs. live.mjs orchestrates; nothing
// here decides when a board is shown.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMPONENTS } from '../plan/components.mjs';
import { fitTo } from '../plan/fit.mjs';
import { prepareBoard } from '../plan/fix.mjs';
import { formatReport, validateHeader } from '../plan/validate.mjs';
import { jsonLines } from './jsonl.mjs';
import { dollars } from './prices.mjs';
import { BOARD_SYSTEM, boardRepairPrompt, drawingRepairPrompt, lessonBudget, plannerPrompt, plannerSystem } from './prompts.mjs';
import { capHit, completeWithCap, parseJsonAnswer, stream } from './provider.mjs';
import { readTopicHeader, topicRequest } from './topic.mjs';

export const MAX_TOKENS = { planner: { quick: 4096, explain: 8192, teach: 16384, topic: 12288 }, board: 6144 };
// The writer does not reason out of sight: on a whole lesson even "low" runs past 12,000 tokens, over a minute, before its
// first word. A lesson on an idea is thought through in its header's "think" instead, a question's in its solution.
const EFFORT = { planner: { quick: 'none', explain: 'none', teach: 'none', topic: 'none' } };

/**
 * The calls of one lesson share a context: `{ id, llm, ai, record(stage, n, model, result), log }`. Every call's
 * prompt and answer are kept in `ai/` and its usage goes to `record`.
 */
export async function callStage(cx, stage, system, messages, opts = {}) {
  const count = (cx.count ||= {}), n = (count[stage] = (count[stage] || 0) + 1);
  writeFileSync(join(cx.ai, `${stage}-${n}.prompt.txt`), `${system}\n\n${messages.map((m) => `--- ${m.role}\n${m.content}`).join('\n\n')}`);
  cx.log(`${cx.id}: ${stage} call ${n} (${cx.llm})...`);
  const r = await completeWithCap(cx.llm, { stage, system, messages, json: true, log: cx.log, ...opts, retry: stage !== 'board-repair' },
    { allowCapRetry: stage !== 'board-repair', label: `${cx.id}: ${stage} call ${n}`, log: cx.log });
  writeFileSync(join(cx.ai, `${stage}-${n}.txt`), r.text);
  cx.record(stage, n, cx.llm, r);
  return r;
}

/**
 * What the writer is asked: a question lesson from its verified solution, sized by it (`budget`, kept in the plan
 * header), or a topic lesson designed from zero.
 */
export function lessonRequest({ q, solved, facts, verified, style, learner = null, topic = null, qb = null, corrected = null }) {
  if (topic) return { system: plannerSystem(style), prompt: topicRequest(topic, { learner }), budget: null };
  const budget = lessonBudget(style, solved);
  return {
    system: plannerSystem(style), budget,
    prompt: plannerPrompt(q, solved, facts, verified, style, learner,
      { stream: { qboard: qb?.board ?? null, colors: qb?.colors ?? {}, corrected }, budget }),
  };
}

// Reads the writer's stream into the lesson header and boards. Boards come out as written: the caller prepares them
// (fixes, numbers) once the facts they need exist.
export function lessonStream({ label, style, budget = null, qb = null, verified, source, facts, computed = {}, concepts = null, log = () => {}, id = '' }) {
  const boards = qb ? [qb.board] : [];
  const reader = jsonLines({
    onObject: (obj, { streamed, whole }) => {
      if ((streamed || whole) && !out.plan && !obj.role) log(`${id}: writer wrote one JSON object, not lines`);
      return take(obj);
    },
    onSkip: (why) => log(`${id}: ${why}`),
  });
  const out = { boards, plan: null, taken: 0, cut: false, push: reader.push, pushDelta: reader.pushDelta, get safeEnd() { return reader.safeEnd; } };
  function take(obj) {
    const events = [];
    if (!out.plan) {
      const header = { version: 1, topic: '', key_sentence: '', answer: { text: '' }, ...(obj.role ? {} : obj), ...(label && { label }), style, ...(budget && { budget }) };
      delete header.boards;
      header.colors = { ...(header.colors || {}), ...(qb?.colors || {}) };
      if (verified.option) header.answer = { ...header.answer, option: verified.option };
      if (concepts?.length) header.concepts = concepts;
      else if (Array.isArray(header.concepts)) header.concepts = header.concepts.map((c) => String(c).toLowerCase().trim()).filter(Boolean).slice(0, 5);
      const h = validateHeader(style === 'topic' ? readTopicHeader(header).header : header); // a design's own fields are not the plan's
      if (!h.ok) log(`${id}: header problems: ${formatReport(h)}`);
      if (Array.isArray(header.derived)) header.derived = header.derived.filter((d) => d && typeof d === 'object' && !Array.isArray(d));
      out.plan = { ...header, source, facts, ...(computed && Object.keys(computed).length ? { computed } : {}), boards };
      events.push({ header: true });
      if (!obj.role) return events;
    }
    if (!obj.role || !Array.isArray(obj.beats)) { log(`${id}: a line that is not a board was skipped`); return events; }
    if (qb && obj.role === qb.board.role) { log(`${id}: duplicate ${obj.role} board skipped`); return events; }
    out.taken++;
    events.push({ board: boards.push(obj) - 1 });
    return events;
  }
  out.end = () => {
    const { events, cut } = reader.end();
    out.cut ||= cut;
    return events;
  };
  return out;
}

/**
 * Streams the lesson: `onHeader(plan)` once the header line is read, `onBoard(bi)` for each board line (an index into
 * `plan.boards`). With `boardsTurn` (a lesson whose header carries its own program) the header is asked for alone, and
 * what boardsTurn() resolves to, the program's numbers, is the request for the boards: the writer never describes a
 * number it has not seen. A stream cut by the token cap or a broken last record is continued word for word from its
 * last complete line, so nothing written is paid for twice. Resolves with the plan.
 */
export async function writeLesson(cx, { system, prompt, style, boardsTurn = null, onHeader, onBoard, ...read }) {
  const writer = lessonStream({ style, ...read, log: cx.log, id: cx.id });
  const handle = (ev) => (ev.header ? onHeader(writer.plan) : onBoard(ev.board));
  const turns = [{ role: 'user', content: prompt }];
  if (boardsTurn) {
    const r = await callStage(cx, 'design', system, turns, { json: false, maxTokens: MAX_TOKENS.board, effort: 'none', stop: ['{"role"'] });
    const header = r.text.trim().split(/\n(?=\s*\{\s*"role")/)[0]; // `stop` ends it there; a provider without stop may write on
    writer.pushDelta(`${header}\n`).forEach(handle);
    if (!writer.plan) throw new Error('the lesson writer returned no lesson');
    turns.push({ role: 'assistant', content: header }, { role: 'user', content: await boardsTurn() });
  }
  writeFileSync(join(cx.ai, 'planner-1.prompt.txt'), `${system}\n\n${turns.map((m) => `--- ${m.role}\n${m.content}`).join('\n\n')}`);
  const from = writer.safeEnd;
  let written = '';
  for (let n = 1; ; n++) {
    const messages = [...turns, ...(n > 1 ? [{ role: 'assistant', content: written, prefix: true }] : [])];
    const stage = n > 1 ? 'continue' : 'planner';
    // A stream that stalls part way is continued like a cut one: what it sent is kept, not asked for again.
    const r = await stream(cx.llm, { stage, system, messages, maxTokens: 2 * (MAX_TOKENS.planner[style] ?? MAX_TOKENS.planner.teach),
      effort: n > 1 ? 'none' : process.env.APP_WRITER_EFFORT || (EFFORT.planner[style] ?? EFFORT.planner.teach), log: cx.log },
    (d) => writer.pushDelta(d).forEach(handle)).catch((e) => {
      if (!e.stalled || !writer.plan) throw e;
      writer.cut = true;
      return { text: e.text, finish: 'stalled', usage: e.usage, ms: e.ms, firstMs: null };
    });
    writeFileSync(join(cx.ai, `planner-${n}.txt`), r.text);
    cx.record(stage, n, cx.llm, r);
    for (const ev of writer.end()) handle(ev);
    written = (written + r.text).slice(0, writer.safeEnd - from);
    if (!writer.plan) throw new Error('the lesson writer returned no lesson');
    if (!writer.cut && !capHit(r.finish)) return writer.plan;
    if (n >= 2) throw new Error('the lesson writer was cut off twice; not publishing a cut lesson');
    cx.log(`${cx.id}: writer stopped mid-lesson after ${writer.taken} board(s) (${capHit(r.finish) ? 'token cap' : r.finish === 'stalled' ? 'the stream stalled' : 'a cut record'}); continuing from the last complete line`);
    writer.cut = false;
  }
}

/** One board written again from its errors. Returns the new board (role and step title kept), or null. */
export async function repairBoard(cx, { plan, bi, report, style }) {
  const board = plan.boards[bi];
  let text;
  try {
    text = (await callStage(cx, 'board-repair', BOARD_SYSTEM, [{ role: 'user', content: boardRepairPrompt(plan, bi, formatReport({ errors: report.errors, warnings: [] }), { style }) }],
      { json: true, maxTokens: MAX_TOKENS.board, effort: 'none' })).text;
  } catch (e) { cx.log(`${cx.id}: board ${bi + 1} repair failed: ${e.message}`); return null; }
  try {
    const answer = parseJsonAnswer(text), fixed = answer.board ?? answer.boards?.[0] ?? answer;
    fixed.role = board.role;
    if (!fixed.title || board.role === 'step') fixed.title = board.title;
    return { board: fixed, fixes: prepareBoard(plan, fixed) };
  } catch (e) { cx.log(`${cx.id}: board ${bi + 1} repair was not JSON: ${e.message}`); return null; }
}

/** A drawing that came out empty, sent back on its own. Returns its new lines or null. */
export async function repairDrawing(cx, { plan, bi, block, errors }) {
  try {
    const { code } = fitTo(parseJsonAnswer((await callStage(cx, 'drawing-repair', BOARD_SYSTEM, [{ role: 'user', content: drawingRepairPrompt(plan, bi, block, errors) }],
      { json: true, maxTokens: 2048, effort: 'none' })).text), COMPONENTS.drawing.params);
    return code?.length ? code : null;
  } catch (e) { cx.log(`${cx.id}: board ${bi + 1} drawing repair failed: ${e.message}`); return null; }
}

/** The log line of a finished call (the orchestrator's `record` uses it). */
export const callLine = (id, stage, n, r) => `${id}: ${stage} call ${n}: ${r.usage.input ?? '?'} in (${r.usage.cached ?? 0} cached), ${r.usage.output ?? '?'} out, ${r.usage.thinking ?? 0} thinking, ${(r.ms / 1000).toFixed(1)} s, ${dollars(r.usage.cost)}`;
