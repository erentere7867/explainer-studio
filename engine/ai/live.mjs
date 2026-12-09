// Live streaming lesson orchestrator: deterministic question board -> solve -> JSONL stream -> per-board fix/repair/TTS -> join.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildSegment, dropSegmentAudio, joinSegments, livePage } from '../build.mjs';
import { emit } from '../events.mjs';
import { coerceBoardText } from '../plan/coerce-text.mjs';
import { compileBoard } from '../plan/compile.mjs';
import { closeLists, normalize, settleBoard, speakSymbols } from '../plan/fix.mjs';
import { effectiveStyle } from '../plan/schema.mjs';
import { formatReport, isBlockingLessonError, isBoardWarning, isUntraced, lessonContext, liveBoardReport, validateBoard, validateHeader, validateLesson } from '../plan/validate.mjs';
import { readJsonSafe, readJsonSafeSync, writeAtomicSync } from '../shared/fs.mjs';
import { ttsUsage } from '../tts.mjs';
import { dollars, totals } from './prices.mjs';
import { BOARD_SYSTEM, boardRepairPrompt, boardWritePrompt, lessonOutline, plannerPrompt, plannerSystem } from './prompts.mjs';
import { capHit, completeWithCap, parseJsonAnswer, stream } from './provider.mjs';
import { questionBoard } from './question-board.mjs';
import { solve } from './solve.mjs';
import { designText, designTopic, topicOutline, topicPrompt } from './topic.mjs';

export const MAX_TOKENS = { planner: { quick: 4096, explain: 8192, teach: 16384, topic: 12288 }, board: 4096 };
export const EFFORT = { planner: { quick: 'none', explain: 'none', teach: 'none', topic: 'none' } };
export const isBlocking = isBlockingLessonError;
const CUE_CODES = new Set(['UNKNOWN_ID', 'UNKNOWN_PART', 'NO_PARTS', 'REVEAL_NEEDS_PART', 'OPTION_CUE_INVALID']);
const isLooseCue = (e) => e.code === 'AT_NOT_IN_SAY' || (CUE_CODES.has(e.code) && e.code !== 'OPTION_CUE_INVALID' && /\.cues\[\d+\]/.test(e.path));

export async function callStage({ qid, ai, stage, model, system, messages, opts = {}, count, onRecord, log = console.log }) {
  const n = (count[stage] = (count[stage] || 0) + 1);
  writeFileSync(join(ai, `${stage}-${n}.prompt.txt`), `${system}\n\n${messages.map((m) => `--- ${m.role}\n${m.content}`).join('\n\n')}`);
  log(`${qid}: ${stage} call ${n} (${model})...`);
  const r = await completeWithCap(model, { stage, system, messages, json: true, log, ...opts, retry: stage !== 'board-repair' },
    { allowCapRetry: stage !== 'board-repair', label: `${qid}: ${stage} call ${n}`, log });
  writeFileSync(join(ai, `${stage}-${n}.txt`), r.text);
  onRecord?.(stage, n, model, r);
  return r;
}

function limiter(n) {
  let running = 0;
  const queue = [];
  const next = () => { if (running >= n || !queue.length) return; queue.sort((a, b) => a.priority - b.priority); running++; queue.shift().run(); };
  return (fn, priority = 0) => new Promise((ok, fail) => { queue.push({ priority, run: () => fn().then(ok, fail).finally(() => { running--; next(); }) }); next(); });
}

export function computePlaybackStall(boards) {
  const list = (boards || []).filter(Boolean);
  if (!list.length) return { initial: 0, midLesson: 0, total: 0, gaps: [] };
  const initial = +(list[0].ready || 0), gaps = [];
  let cursor = initial + (list[0].dur || 0), midLesson = 0;
  for (let k = 1; k < list.length; k++) {
    const r = list[k].ready ?? cursor, wait = Math.max(0, r - cursor);
    if (wait > 0.05) { gaps.push({ board: k + 1, role: list[k].role, wait: +wait.toFixed(1) }); midLesson += wait; }
    cursor = Math.max(cursor, r) + (list[k].dur || 0);
  }
  return { initial: +initial.toFixed(1), midLesson: +midLesson.toFixed(1), total: +(initial + midLesson).toFixed(1), gaps };
}

export function missingRoles(placed, style, options = {}, next = null) {
  const st = effectiveStyle(style, options);
  if (next && !st.ranks[next]) return [];
  const before = next ? st.ranks[next][0] : Infinity;
  return Object.keys(st.required).filter((r) => st.ranks[r][1] < before && placed.filter((x) => x === r).length < st.required[r])
    .sort((a, b) => st.ranks[a][0] - st.ranks[b][0]);
}

function writeNote(role, { verified, entry, label }) {
  if (entry?.note) return `What the lesson's design puts on it: ${entry.note}`;
  if (role === 'answer') return verified?.option
    ? `Show the options (an "options" block, id "o", exact options) and pick option ${verified.option} with an "answer" cue; one sense check; the likely trap.`
    : 'Show the computed answer in an answer box (no options block); one sense check; the likely trap.';
  if (role === 'step') return entry?.answers ? `It answers: ${entry.answers}` : '';
  if (role === 'question') return `Start "${label}." and read the full question; show it as text and options in an "options" block (id "o"), not read out.`;
  if (role === 'recap') return 'Two or three questions, one pause of 6 s, short answers, and the key sentence word for word.';
  return '';
}

export function prepareBoard(plan, board) {
  const coerced = coerceBoardText(board);
  if (!Array.isArray(board.beats) || board.beats.some((beat) => !beat || typeof beat !== 'object'
    || (beat.show != null && !Array.isArray(beat.show)) || (beat.cues != null && !Array.isArray(beat.cues)))) return coerced;
  const derived = [...(plan.derived || []), ...(plan.boards || []).flatMap((b) => (b && b !== board ? b.derived || [] : []))];
  return [...coerced, ...speakSymbols({ boards: [board] }), ...normalize({ facts: plan.facts, computed: plan.computed, derived, boards: [board], colors: plan.colors }, { preserve: true })];
}

export const plannerRequest = ({ q, solved, facts, verified, style, options = {}, qb = null, corrected = null }) => ({
  system: plannerSystem(style),
  prompt: plannerPrompt(q, solved, facts, verified, style, options, { stream: { qboard: qb?.board ?? null, colors: qb?.colors ?? {}, corrected } }),
});

export const repairRequest = ({ plan, bi, report, style, options, next }) => ({
  system: BOARD_SYSTEM,
  messages: [{ role: 'user', content: boardRepairPrompt(plan, bi, formatReport({ errors: report.errors, warnings: [] }), { style, options, next }) }],
});

function depthOf(text) {
  let d = 0, str = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (str) { if (c === '\\') i++; else if (c === '"') str = false; } else if (c === '"') str = true;
    else if (c === '{' || c === '[') d++; else if (c === '}' || c === ']') d--;
  }
  return d;
}

export function lessonStream({ label, style, options, qb = null, verified, source, facts, computed = {}, concepts = null, log = () => {}, id = '' }) {
  const boards = qb ? [qb.board] : [];
  const out = { boards, plan: null, push, pushDelta, taken: 0, skip: 0, cut: false };
  let held = null, heldDepth = 0, scanInStr = false, scanEsc = false, depth = 0, buf = '';
  let inBoards = false, boardDepth = 0, boardBuf = '', streamedOuter = false, firstLine = '', jsonLines = false, lineStart = true, candidate = null;
  const read = (text) => {
    try { return JSON.parse(text); } catch {}
    const closed = closeLists(text);
    if (closed) try { return JSON.parse(closed); } catch {}
    return parseJsonAnswer(text);
  };
  function push(line) {
    if (held !== null || line.trim() === '{') {
      held = held === null ? line : `${held}\n${line}`;
      heldDepth += depthOf(line);
      if (heldDepth > 0) return [];
      const text = held; held = null; heldDepth = 0;
      return whole(text);
    }
    try { return unpack(read(line)); } catch (e) { log(`${id}: a line that is not JSON was skipped: ${e.message}`); return []; }
  }
  function pushDelta(chunk) {
    const events = [];
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];
      if (firstLine !== null) {
        if (ch !== '\n') firstLine += ch;
        else if (firstLine.trim() && !/^```(?:jsonl?)?$/i.test(firstLine.trim())) {
          try { const hdr = JSON.parse(firstLine); jsonLines = Boolean(out.plan && hdr && !hdr.role && !Object.hasOwn(hdr, 'boards')); } catch {}
          firstLine = null;
        } else firstLine = '';
      }
      if (jsonLines && lineStart && ch === '{' && depth > 0 && !scanInStr) {
        const prev = buf.trimEnd().at(-1);
        if (prev && !'[:,'.includes(prev)) candidate = { offset: buf.length, depth };
      }
      if (ch === '\n') lineStart = true; else if (ch !== ' ' && ch !== '\t' && ch !== '\r') lineStart = false;
      if ((inBoards ? boardDepth : depth) === 0) {
        if (ch === '{') { if (inBoards) { boardDepth = 1; boardBuf = '{'; } else { depth = 1; buf = '{'; streamedOuter = false; } scanInStr = scanEsc = false; }
        else if (inBoards && ch === ']') inBoards = false;
        continue;
      }
      if (inBoards) boardBuf += ch; else buf += ch;
      if (scanInStr) { if (scanEsc) scanEsc = false; else if (ch === '\\') scanEsc = true; else if (ch === '"') scanInStr = false; continue; }
      if (ch === '"') { scanInStr = true; continue; }
      if (inBoards) {
        if (ch === '{') boardDepth++;
        else if (ch === '}' && --boardDepth === 0) { const text = boardBuf; boardBuf = ''; events.push(...whole(text)); }
      } else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (candidate && depth === candidate.depth) {
          const text = buf.slice(candidate.offset); candidate = null;
          let board; try { board = read(text); } catch {}
          if (typeof board?.role === 'string' && typeof board.title === 'string' && Array.isArray(board.beats)) {
            depth = 0; buf = ''; log(`${id}: an incomplete JSON Lines record was skipped`); events.push(...take(board)); continue;
          }
        }
        if (depth === 0) { const text = buf; buf = ''; if (!streamedOuter) events.push(...whole(text)); streamedOuter = false; }
      } else if (ch === '[' && depth === 1 && !jsonLines && !streamedOuter && /,?\s*"boards"\s*:\s*\[$/.test(buf)) {
        try {
          const hdr = read(`${buf.replace(/,?\s*"boards"\s*:\s*\[$/, '')}}`);
          if (hdr && typeof hdr === 'object' && !hdr.role) { inBoards = streamedOuter = true; boardDepth = 0; boardBuf = buf = ''; firstLine = null; events.push(...take(hdr)); }
        } catch {}
      }
    }
    return events;
  }
  const whole = (text) => { try { return unpack(read(text)); } catch (e) { log(`${id}: a JSON object over several lines was skipped: ${e.message}`); return []; } };
  function unpack(obj) {
    if (!obj || typeof obj !== 'object' || !Array.isArray(obj.boards)) return take(obj);
    const { boards: list, ...header } = obj;
    log(`${id}: writer wrote one JSON object, not lines: ${list.length} boards`);
    return [...take(header), ...list.flatMap((b) => (b && typeof b === 'object' ? take(b) : []))];
  }
  function take(obj) {
    const events = [];
    if (!out.plan) {
      const header = { version: 1, topic: '', key_sentence: '', answer: { text: '' }, ...(obj.role ? {} : obj), ...(label && { label }), style, options };
      delete header.boards;
      header.colors = { ...(header.colors || {}), ...(qb?.colors || {}) };
      if (verified.option) header.answer = { ...header.answer, option: verified.option };
      if (concepts?.length) header.concepts = concepts;
      else if (Array.isArray(header.concepts)) header.concepts = header.concepts.map((c) => String(c).toLowerCase().trim()).filter(Boolean).slice(0, 5);
      const h = validateHeader(header);
      if (!h.ok) log(`${id}: header problems: ${formatReport(h)}`);
      if (Array.isArray(header.derived)) header.derived = header.derived.filter((d) => d && typeof d === 'object' && !Array.isArray(d));
      out.plan = { ...header, source, facts, ...(computed && Object.keys(computed).length ? { computed } : {}), boards };
      events.push({ header: true });
      if (!obj.role) return events;
    }
    if (!obj.role || !Array.isArray(obj.beats)) { log(`${id}: a line that is not a board was skipped`); return events; }
    if (qb && obj.role === 'question') { log(`${id}: duplicate question board skipped`); return events; }
    if (out.skip > 0) { out.skip--; return events; }
    out.taken++;
    events.push({ board: boards.push(obj) - 1, fixes: prepareBoard(out.plan, obj) });
    return events;
  }
  out.end = () => {
    if (held === null && depth === 0 && boardDepth === 0) return [];
    held = candidate = null; heldDepth = depth = boardDepth = 0; inBoards = streamedOuter = false; buf = boardBuf = '';
    log(`${id}: an incomplete streamed object was skipped`);
    out.cut = true;
    return [];
  };
  return out;
}

export async function liveLesson({ q, constants, files = [], style = 'teach', options = {}, learner = null, topic = null, lesson, label, llm, solverLlm = llm,
  cacheDir, sharedDir = null, outDir, maxBoardRepairs = 1, parallel = 3, check = null, log = console.log }) {
  const ai = join(outDir, 'ai');
  mkdirSync(ai, { recursive: true });
  const t0 = Date.now(), tts0 = { ...ttsUsage };
  const since = () => +((Date.now() - t0) / 1000).toFixed(1);
  const summary = { id: q.id, style, options, llm, solverLlm, calls: [], started: new Date().toISOString(), timeline: {}, boards: [] };
  const saveSummary = () => writeFileSync(join(ai, 'live-summary.json'), JSON.stringify(summary, null, 1));
  const mark = (what) => { summary.timeline[what] ??= since(); log(`${q.id}: ${what} at ${since()} s`); };
  const costEvent = (stage, model, u, ms) => emit('cost', { stage, model, input: u.input ?? null, cached: u.cached ?? null, output: u.output ?? null,
    thinking: u.thinking ?? null, usd: u.cost ?? null, ms: ms ?? null });
  const record = (stage, n, model, r) => {
    summary.calls.push({ stage, n, model, ...r.usage, ms: r.ms, firstMs: r.firstMs, finish: r.finish });
    costEvent(stage, model, r.usage, r.ms);
    log(`${q.id}: ${stage} call ${n}: ${r.usage.input ?? '?'} in (${r.usage.cached ?? 0} cached), ${r.usage.output ?? '?'} out, ${r.usage.thinking ?? 0} thinking, ${(r.ms / 1000).toFixed(1)} s, ${dollars(r.usage.cost)}`);
  };
  const count = {};
  const call = async (stage, model, system, messages, opts = {}) => (await callStage({ qid: q.id, ai, stage, model, system, messages, opts, count, log, onRecord: record })).text;

  const segs = [], shown = [], meta = [], status = { status: 'building', total: null, error: null };
  let plan = null, published = 0;
  const publish = () => {
    let n = 0;
    while (segs[n]) n++;
    writeAtomicSync(join(outDir, 'live.json'), JSON.stringify({ ...status, built: n }));
    if (plan) writeAtomicSync(join(ai, 'plan.json'), JSON.stringify({ ...plan, boards: shown.slice(0, n) }, null, 1));
    while (published < n) { const m = meta[published++]; if (m) emit('board', { ...m, published: n, total: status.total }); }
    return n;
  };
  writeFileSync(join(outDir, 'live.html'), livePage(lesson, { label, topic: '' }, 'live.json'));
  publish();

  const build = limiter(/^libra/i.test(lesson?.voice?.model || '') ? Math.max(1, Number(process.env.APP_TTS_PARALLEL) || 2) : parallel);
  const building = [];
  let nextK = 0;
  function startBuild(board, bi, held) {
    const k = nextK++;
    shown[k] = board;
    const task = build(async () => {
      segs[k] = await buildSegment(lesson, compileBoard(board, bi, held), k, outDir, { log, keepPcm: true });
      meta[k] = { k, role: board.role, title: board.title, dur: +segs[k].dur.toFixed(2) };
      const n = publish();
      if (k === 0) mark('first board playable');
      summary.boards[k] = { bi, role: board.role, title: board.title, dur: segs[k].dur, ready: since() };
      log(`${q.id}: board ${k + 1} ready (${board.role}, ${segs[k].dur.toFixed(1)} s); ${n} published`);
    }, k);
    task.catch(() => {});
    building.push(task);
  }
  let order = Promise.resolve(), writeMissing = null;
  const placed = [];
  const place = (bi, accepted, role) => {
    order = order.then(async () => {
      const a = await accepted;
      if (writeMissing) for (const r of missingRoles(placed, style, options, role)) await writeMissing(r, null, a?.board.title);
      if (a) { startBuild(a.board, bi, a.held); placed.push(role); }
      else if (writeMissing && (role === 'step' || effectiveStyle(style, options).required[role])) await writeMissing(role, null, null, bi);
    });
  };

  const source = { text: q.text, options: q.options || [], constants: constants || '' };
  try {
    const solveArgs = { constants, files, llm: solverLlm, fallbackLlm: process.env.SOLVER_FALLBACK || null,
      tools: process.env.APP_SOLVER_TOOLS !== '0', cacheDir, sharedDir, outDir, log };
    let qb = null, sol, design = null;
    if (topic) {
      emit('stage', { stage: 'designing', label: 'Planning the lesson' });
      const d = await designTopic({
        topic, learner, log, id: q.id,
        call: (stage, system, prompt, opts) => call(stage, llm, system, [{ role: 'user', content: prompt }], { json: true, ...opts }),
        solveExample: async (text, again) => {
          emit('stage', { stage: 'solving', label: 'Checking the example' });
          if (again && cacheDir && existsSync(cacheDir)) for (const f of readdirSync(cacheDir)) if (f.startsWith(`${q.id}-`) && f.endsWith('.json')) rmSync(join(cacheDir, f), { force: true });
          return text ? solve({ q: { id: q.id, text, options: [] }, ...solveArgs, ...(again && { sharedDir: null }) }) : null;
        },
      });
      design = d.design;
      summary.design = { title: design.title, problems: d.problems };
      writeFileSync(join(ai, 'design.json'), JSON.stringify(design, null, 1));
      mark('designed');
      sol = d.sol || { q: { id: q.id, text: '', options: [] }, solved: {}, run: { facts: {} }, verified: { option: null }, summary: {}, calls: [] };
      label = design.title;
      q = { ...q, concepts: design.concepts.length ? design.concepts : q.concepts };
    } else {
      emit('stage', { stage: 'solving', label: 'Solving it with code' });
      const solving = solve({ q, ...solveArgs });
      solving.catch(() => {});
      qb = questionBoard(q, { style, options, label });
      if (qb) { log(`${q.id}: question board compiled deterministically`); mark('question board written'); place(0, qb, 'question'); }
      sol = await solving;
    }
    mark('solved');
    summary.solver = sol.summary.solver;
    summary.calls.push(...sol.calls);
    if (sol.summary.corrected) summary.corrected = sol.summary.corrected;
    const verified = sol.verified;
    if (q.key && verified.option !== q.key) throw new Error(`solver answered ${verified.option}, key says ${q.key}; no lesson written`);
    source.text = design ? designText(design) : sol.q.text;
    source.options = sol.q.options || [];

    const facts = sol.run.facts, computed = sol.run.computed || {}, promptOpts = learner ? { ...options, learner } : options;
    const { system, prompt } = design
      ? { system: plannerSystem(style), prompt: topicPrompt(design, facts, verified, style, promptOpts) }
      : plannerRequest({ q: sol.q, solved: sol.solved, facts, verified, style, options: promptOpts, qb, corrected: qb && sol.summary.corrected });
    writeFileSync(join(ai, 'planner-1.prompt.txt'), `${system}\n\n--- user\n${prompt}`);
    emit('stage', { stage: 'writing', label: 'Writing the lesson' });
    const writer = lessonStream({ label, style, options, qb, verified, source, facts, computed, concepts: q.concepts, log, id: q.id });
    const { boards } = writer, originalTitle = [], stepOrdOf = [], accepted = qb ? [qb.board] : [], settled = [];
    let seenSteps = 0, ctx = null;
    const contextOf = () => lessonContext({ ...plan, boards: accepted });
    const settle = (bi, preserve = true) => {
      const { report, fixes, cueChanges } = settleBoard(plan, bi, ctx, verified, {
        streaming: true, acceptedBoards: accepted, ...(preserve && { preserve: true, cueRecovery: true }),
      });
      if (fixes.length) (summary.fixed ||= []).push(...fixes);
      for (const { action, path, from, to } of cueChanges) {
        const counts = summary.cueRecovery ||= { retargeted: 0, retimed: 0, removed: 0, cleared: 0 };
        counts[action]++;
        log(`${q.id}: board ${bi + 1} warning: ${path}: cue ${action}: ${JSON.stringify(from) ?? '(missing)'}${to === undefined ? '' : ` -> ${JSON.stringify(to)}`}`);
      }
      return report;
    };
    const acceptBoard = async (bi) => {
      if (boards[bi]?.pause > 0) await Promise.allSettled(settled.slice(0, bi));
      let r = settle(bi);
      if (r.errors.some(isUntraced) && r.errors.every(isBoardWarning)) {
        const earlier = settled.slice(0, bi).filter(Boolean);
        if (earlier.length) { await Promise.allSettled(earlier); ctx = contextOf(); r = settle(bi); }
      }
      r = liveBoardReport(r);
      if (r.errors.length && r.errors.every(isLooseCue)) r = liveBoardReport(settle(bi, false));
      for (let attempt = 1; attempt <= maxBoardRepairs && r.errors.length; attempt++) {
        log(`${q.id}: board ${bi + 1} has ${r.errors.length} error(s), repairing: ${r.errors.slice(0, 4).map((e) => `[${e.code || ''}] ${e.path.replace(/^boards\[\d+\]\.?/, '')}: ${e.message}`.slice(0, 160)).join(' ; ')}`);
        const req = repairRequest({ plan, bi, report: r, style, options });
        let text;
        try { text = await call('board-repair', llm, req.system, req.messages, { json: true, maxTokens: MAX_TOKENS.board, effort: 'none' }); }
        catch (e) { if (e.needResponse) throw e; log(`${q.id}: board ${bi + 1} repair failed: ${e.message}`); break; }
        try {
          const fixed = parseJsonAnswer(text);
          fixed.role = boards[bi].role;
          if (!fixed.title || boards[bi].role === 'step') fixed.title = originalTitle[bi] || boards[bi].title;
          const fixes = prepareBoard(plan, fixed);
          if (fixes.length) (summary.normalized ||= []).push(...fixes);
          if (fixes.some((f) => f.startsWith('colors.'))) ctx = contextOf();
          boards[bi] = fixed;
        } catch (e) { log(`${q.id}: board ${bi + 1} repair was not JSON: ${e.message}`); }
        if (boards[bi]?.pause > 0) await Promise.allSettled(settled.slice(0, bi));
        r = liveBoardReport(settle(bi));
      }
      if (r.errors.length) r = liveBoardReport(settle(bi, false));
      writeFileSync(join(ai, `board-${bi + 1}.report.txt`), formatReport(r));
      for (const w of r.warnings) log(`${q.id}: board ${bi + 1} warning: ${w.path}: ${w.message}`);
      if (!r.errors.length) { accepted[bi] = boards[bi]; if (boards[bi].derived?.length) ctx = contextOf(); return { board: boards[bi], held: r.held }; }
      log(`${q.id}: board ${bi + 1} dropped: ${r.errors[0].path}: ${r.errors[0].message}`);
      (summary.dropped ||= []).push({ bi, title: boards[bi].title, errors: r.errors });
      return null;
    };
    const handle = (ev) => {
      if (ev.header) { plan = writer.plan; ctx = contextOf(); publish(); mark('lesson header written'); return; }
      if (ev.fixes.length) (summary.normalized ||= []).push(...ev.fixes);
      if (ev.fixes.some((f) => f.startsWith('colors.'))) ctx = contextOf();
      if (ev.board === (qb ? 1 : 0)) mark('first lesson board written');
      originalTitle[ev.board] = boards[ev.board]?.title || '';
      if (boards[ev.board]?.role === 'step') stepOrdOf[ev.board] = seenSteps++;
      const acc = acceptBoard(ev.board);
      settled[ev.board] = acc;
      place(ev.board, acc, boards[ev.board].role);
    };
    const outline = design ? topicOutline(design) : lessonOutline(style, options, sol.solved, { label });
    const stepEntries = outline.filter((e) => e.role === 'step');
    writeMissing = async (role, title, next, instead) => {
      if (!plan) return;
      const entry = (instead !== undefined
        ? (role === 'step' && stepOrdOf[instead] !== undefined ? stepEntries[stepOrdOf[instead]] : outline.find((e) => e.role === role))
        : outline.find((e) => e.role === role && !e.optional)) || {};
      const origName = instead !== undefined ? (originalTitle[instead] || boards[instead]?.title) : null;
      const name = title || origName || entry.title?.replace(' · …', ` · ${(entry.answers || '').split(' Then:')[0]}`) || role;
      const view = { ...plan, boards: shown.slice() };
      log(`${q.id}: writing missing ${role} board ("${name}")`);
      let a, bi, board, wrong = '';
      for (let attempt = 1; attempt <= (design ? 3 : 1) && !a; attempt++) {
        try {
          const text = await call('board-write', llm, BOARD_SYSTEM, [{ role: 'user', content: boardWritePrompt(view, view.boards.length,
            { role, title: name, style, options, next, note: writeNote(role, { verified, entry, label }) + wrong }) }], { json: true, maxTokens: MAX_TOKENS.board, effort: 'none' });
          board = parseJsonAnswer(text);
        } catch (e) { if (e.needResponse) throw e; log(`${q.id}: could not write ${role} board: ${e.message}`); return; }
        if (!board || !Array.isArray(board.beats)) { log(`${q.id}: written ${role} was not a board`); return; }
        Object.assign(board, { role, title: instead !== undefined ? (origName || board.title || name) : (board.title || name) });
        const fixes = prepareBoard(plan, board);
        if (fixes.length) (summary.normalized ||= []).push(...fixes);
        bi = boards.push(board) - 1;
        a = await acceptBoard(bi);
        if (!a) wrong = `\nLast attempt dropped for: ${summary.dropped.at(-1).errors.slice(0, 4).map((e) => e.message).join('; ')}. Write a simpler board (≤6 blocks, ≤1 drawing, unique ids).`;
      }
      if (!a) return;
      (summary.written ||= []).push({ bi, role, title: board.title, ...(instead !== undefined && { instead }) });
      startBuild(a.board, bi, a.held);
      placed.push(role);
    };
    const write = async (n) => {
      const r = await stream(llm, { stage: 'planner', system, messages: [{ role: 'user', content: prompt }],
        maxTokens: 2 * (MAX_TOKENS.planner[style] ?? MAX_TOKENS.planner.teach), effort: process.env.APP_WRITER_EFFORT || (EFFORT.planner[style] ?? EFFORT.planner.teach), log },
      (d) => writer.pushDelta(d).forEach(handle));
      writeFileSync(join(ai, `planner-${n}.txt`), r.text);
      record('planner', n, llm, r);
      if (capHit(r.finish)) throw new Error('the lesson writer hit its token cap; not publishing a cut lesson');
      for (const ev of writer.end()) handle(ev);
    };
    await write(1);
    if (writer.cut && plan) {
      log(`${q.id}: writer stopped mid-lesson after ${writer.taken} board(s); asking for the rest`);
      writer.cut = false; writer.skip = writer.taken;
      await write(2);
    }
    mark('lesson written');
    if (!plan) throw new Error('the lesson writer returned no lesson');
    emit('stage', { stage: 'recording', label: 'Recording the last boards' });
    order = order.then(async () => { for (const r of missingRoles(placed, style, options)) await writeMissing(r); });
    await order;
    status.total = nextK;
    publish();
    await Promise.all(building);
    mark('all boards built');
    emit('stage', { stage: 'checking', label: 'Checking the boards' });

    const final = { ...plan, boards: shown }, fctx = lessonContext(final);
    const report = validateLesson(final, final.boards.map((_, i) => validateBoard(final, i, fctx)), fctx);
    const blocks = (e) => isBlocking(e) || (Boolean(design) && /style needs (a|\d+) "/.test(e.message));
    const blocking = report.errors.filter(blocks), shape = report.errors.filter((e) => !blocks(e));
    summary.lesson = { errors: blocking, shape, warnings: report.warnings.length, stats: report.stats };
    if (shape.length) log(`${q.id}: kept with ${shape.length} shape problem(s): ${shape.map((e) => e.message).join('; ')}`);
    if (blocking.length) throw new Error(formatReport({ errors: blocking, warnings: [] }));
    const tl = joinSegments(lesson, { label, topic: plan.topic }, segs, outDir);
    Object.assign(status, { status: 'done', total: segs.length });
    publish();
    mark('done');
    if (check) try { summary.check = await check(outDir, tl); } catch (e) { log(`${q.id}: board check could not run: ${e.message.split('\n')[0]}`); }
    summary.finished = new Date().toISOString();
    summary.totals = totals(summary.calls);
    const clips = ttsUsage.clips - tts0.clips;
    summary.tts = Object.fromEntries(Object.keys(ttsUsage).map((k) => [k, k === 'cost'
      ? (clips ? (ttsUsage.cost == null || tts0.cost == null ? null : +(ttsUsage.cost - tts0.cost).toFixed(5)) : 0) : +(ttsUsage[k] - tts0[k]).toFixed(1)]));
    summary.cost = { model: summary.totals.cost, tts: summary.tts.cost,
      total: summary.totals.cost == null || summary.tts.cost == null ? null : +(summary.totals.cost + summary.tts.cost).toFixed(5) };
    summary.ttsChars = segs.reduce((a, s) => a + s.tl.subs.reduce((x, y) => x + y.text.length + 1, 0), 0);
    summary.stall = computePlaybackStall(summary.boards.filter(Boolean));
    saveSummary();
    emit('cost', { stage: 'tts', model: lesson.voice?.model ?? null, input: summary.ttsChars, cached: null, output: null, thinking: null, usd: summary.tts.cost, ms: null, seconds: summary.tts.seconds });
    emit('done', { boards: segs.length, seconds: +tl.dur.toFixed(1), usd: summary.cost.total, took: since(), firstBoard: summary.stall.initial, stall: summary.stall.midLesson });
    return { plan: final, summary, report };
  } catch (e) {
    if (e.solve) { summary.calls.push(...e.solve.calls); Object.assign(summary, e.solve.summary); }
    await Promise.allSettled(building);
    let nBuilt = 0; while (segs[nBuilt]) nBuilt++;
    Object.assign(status, { status: 'failed', error: e.message, total: nBuilt });
    publish();
    summary.error = e.message;
    saveSummary();
    emit('failed', { error: e.message, published: status.total });
    throw e;
  } finally {
    dropSegmentAudio(outDir);
  }
}

const segIndices = (feed, from) => {
  const start = Math.max(0, from), built = Number(feed.built) || 0;
  return start < built ? Array.from({ length: built - start }, (_, i) => start + i) : [];
};

export function liveFeed(outDir, from = 0) {
  const feed = readJsonSafeSync(join(outDir, 'live.json'));
  if (!feed) return null;
  if (Array.isArray(feed.segments)) return { ...feed, segments: feed.segments.filter((s) => s.k >= from) };
  return { ...feed, segments: segIndices(feed, from).map((k) => readJsonSafeSync(join(outDir, 'seg', `${k}.json`))).filter(Boolean) };
}

export async function liveFeedAsync(outDir, from = 0) {
  let raw;
  try { raw = await readFile(join(outDir, 'live.json'), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  const feed = JSON.parse(raw);
  if (Array.isArray(feed.segments)) return { ...feed, segments: feed.segments.filter((s) => s.k >= from) };
  return { ...feed, segments: (await Promise.all(segIndices(feed, from).map((k) => readJsonSafe(join(outDir, 'seg', `${k}.json`))))).filter(Boolean) };
}
