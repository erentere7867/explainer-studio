// Live lesson orchestrator. A lesson is a stream of boards: the deterministic question board first, then the
// writer's boards as they arrive. Each board is settled on its own (structure, in board order) and checked for
// content (checkBoard), and is published as soon as it and every board before it are ready: nothing holds the
// lesson as a whole. Narration starts as soon as a board is settled (the TTS cache keeps it); the playable segment is
// built when the board's turn to publish comes, so a board that fails its check never leaves a gap.
import { mkdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildSegment, livePage, warmNarration } from '../build.mjs';
import { emit } from '../events.mjs';
import { compileBoard } from '../plan/compile.mjs';
import { degradeBoard, prepareBoard, settleBoard } from '../plan/fix.mjs';
import { formatReport, isBlockingLessonError, lessonContext, liveBoardReport, validateBoard, validateLesson } from '../plan/validate.mjs';
import { readJsonSafe, readJsonSafeSync, writeAtomicSync } from '../shared/fs.mjs';
import { ttsUsage } from '../tts.mjs';
import { checkBoard, flushChecks, untracedNumbers } from './check.mjs';
import { SKIP_KEYS } from './prompts.mjs';
import { atEffort } from './provider.mjs';
import { drawBoard } from './pen.mjs';
import { totals } from './prices.mjs';
import { runProgram } from './program.mjs';
import { warmPython } from './python.mjs';
import { answerBoard, questionBoard } from './question-board.mjs';
import { addCheck, instantiate, readTemplate } from './questions.mjs';
import { solve, verifyAnswer } from './solve.mjs';
import { boardsRequest, designSummary, readTopicHeader, topicSource } from './topic.mjs';
import { callLine, lessonRequest, repairBoard, repairDrawing, writeLesson } from './writer.mjs';

const LOOSE_CUES = new Set(['UNKNOWN_ID', 'UNKNOWN_PART', 'NO_PARTS', 'REVEAL_NEEDS_PART']);
const isLooseCue = (e) => e.code === 'AT_NOT_IN_SAY' || (LOOSE_CUES.has(e.code) && /\.cues\[\d+\]/.test(e.path));
const isAnswerError = (e) => /^ANSWER_/.test(e.code || '');

function limiter(n) {
  let running = 0;
  const queue = [];
  const next = () => { if (running >= n || !queue.length) return; running++; queue.shift()(); };
  return (fn) => new Promise((ok, fail) => { queue.push(() => fn().then(ok, fail).finally(() => { running--; next(); })); next(); });
}

/** The waits a student would sit through: before the first board, and between boards while the lesson plays. */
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

const drawings = (board) => board.beats.flatMap((beat) => (beat.show || []).filter((b) => b.type === 'drawing'));

const estBoardDur = (board) => {
  const beats = Array.isArray(board?.beats) ? board.beats : [];
  const words = beats.reduce((a, b) => a + (typeof b?.say === 'string' ? b.say.trim().split(/\s+/).filter(Boolean).length : 0), 0);
  const pauses = beats.reduce((a, b) => a + (Number(b?.pause) || 0), 0);
  return Math.max(5, words / 2.5 + pauses + 1.5);
};

/** A copy of the board with the first exact occurrence of `find` replaced in its narration or shown text, or null. */
function replaceInBoard(board, find, replace) {
  const copy = structuredClone(board);
  let done = false;
  const swap = (s) => { if (done || typeof s !== 'string' || !s.includes(find)) return s; done = true; return s.replace(find, () => replace); };
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SKIP_KEYS.has(k) || k === 'panels' ? x : walk(x)]));
    return swap(v);
  };
  copy.beats = (copy.beats || []).map((beat) => (beat && typeof beat === 'object' ? { ...beat, say: swap(beat.say), ...(beat.show && { show: walk(beat.show) }) } : beat));
  return done ? copy : null;
}

/**
 * Makes one lesson: `topic` for a topic lesson, otherwise question `q` solved first. `check(plan, board, { facts, bi })`
 * is the content check every board passes before it is shown.
 */
export async function liveLesson({ q, constants, files = [], style = 'teach', learner = null, topic = null, lesson, label, llm,
  solverLlm = llm, outDir, maxBoardRepairs = 1, check = checkBoard, log = console.log }) {
  const ai = join(outDir, 'ai');
  mkdirSync(ai, { recursive: true });
  const t0 = Date.now(), tts0 = { ...ttsUsage }, since = () => +((Date.now() - t0) / 1000).toFixed(1);
  const summary = { id: q.id, style, llm, solverLlm, calls: [], started: new Date().toISOString(), timeline: {}, boards: [] };
  const mark = (what) => { summary.timeline[what] ??= since(); log(`${q.id}: ${what} at ${since()} s`); };
  const note = (key, ...items) => { if (items.length) (summary[key] ||= []).push(...items); };
  const cx = { id: q.id, llm, ai, log, record(stage, n, model, r) {
    summary.calls.push({ stage, n, model, ...r.usage, ms: r.ms, firstMs: r.firstMs, finish: r.finish });
    emit('cost', { stage, model, input: r.usage.input ?? null, cached: r.usage.cached ?? null, output: r.usage.output ?? null, thinking: r.usage.thinking ?? null, usd: r.usage.cost ?? null, ms: r.ms ?? null });
    log(callLine(q.id, stage, n, r));
  } };

  // What the student can play: the segments in order, and how many there will be once that is known.
  let plan = null;
  const segs = [], shown = [], status = { status: 'building', total: null, error: null };
  const publish = () => {
    writeAtomicSync(join(outDir, 'live.json'), JSON.stringify({ ...status, built: segs.length }));
    if (plan) writeAtomicSync(join(ai, 'plan.json'), JSON.stringify({ ...plan, boards: shown }, null, 1));
  };
  writeFileSync(join(outDir, 'live.html'), livePage(label));
  publish();

  // Boards publish in the order they were written, each as soon as it is ready (a board resolved to null is left out).
  let published = Promise.resolve(), firstBoardAt = 0, publishedDur = 0, buildingDur = 0;
  const reports = new WeakMap();
  const place = (bi, ready) => {
    published = published.then(async () => {
      const r = await ready;
      if (!r) return;
      const est = estBoardDur(r.board);
      buildingDur += est;
      let seg;
      try { seg = await buildSegment(lesson, compileBoard(r.board, bi, r.held), segs.length, outDir, { log }); }
      finally { buildingDur -= est; }
      const k = segs.length;
      segs.push(seg); shown.push(r.board);
      publishedDur += seg.dur;
      publish();
      emit('board', { k, role: r.board.role, title: r.board.title, dur: +seg.dur.toFixed(2), published: segs.length, total: status.total });
      summary.boards[k] = { bi, role: r.board.role, title: r.board.title, dur: seg.dur, written: r.written, ready: since() };
      if (!k) { firstBoardAt = Date.now(); mark('first board playable'); }
      log(`${q.id}: board ${k + 1} published (${r.board.role}, ${seg.dur.toFixed(1)} s)`);
    });
    published.catch(() => {}); // a failure is handled where the lesson waits for its boards, not as an unhandled rejection
  };
  const narrating = limiter(Math.max(1, Number(process.env.APP_TTS_PARALLEL) || (/^libra/i.test(lesson?.voice?.model || '') ? 2 : 3)));
  const narrate = (bi, a) => { narrating(() => warmNarration(lesson, compileBoard(a.board, bi, a.held), { log })).catch((e) => log(`${q.id}: narration of board ${bi + 1} failed early: ${e.message}`)); };

  const source = { text: q.text, options: q.options || [], constants: constants || '' };
  warmPython();
  try {
    // A question's opening board (the question read out) needs no model call: it plays while the rest is made.
    emit('stage', topic ? { stage: 'designing', label: 'Planning the lesson' } : { stage: 'solving', label: 'Solving it with code' });
    const solving = !topic && solve({ q, constants, files, llm: solverLlm, outDir, log });
    if (solving) solving.catch(() => {});
    const qb = topic ? null : questionBoard(q, { style, label });
    if (qb) { mark('opening board written'); place(0, { board: qb.board, held: qb.held, written: since() }); }
    const sol = topic ? { q: { id: q.id, text: '', options: [] }, solved: {}, run: { facts: {}, computed: {} }, verified: { option: null }, summary: {}, calls: [] } : await solving;
    if (!topic) mark('solved');
    summary.solver = sol.summary.solver;
    summary.calls.push(...sol.calls);
    if (sol.summary.corrected) summary.corrected = sol.summary.corrected;
    const { verified } = sol;
    source.text = sol.q.text;
    source.options = sol.q.options || [];
    const facts = sol.run.facts, computed = sol.run.computed || {};
    let checkPython = sol.solved?.python || '';

    // ── The practice a lesson leaves behind: "Your turn", its harder sister, or the twin of the question it solved ─────
    // Each gets its independent check while the boards are narrated, so it costs the student no wait.
    let practising = Promise.resolve([]);
    const practise = (raws) => {
      practising = Promise.all(raws.map(async (raw) => {
        const { template, why } = readTemplate(raw), made = template ? await addCheck(template, { llm, log }).catch((e) => ({ why: e.message })) : { why };
        if (made.usage) cx.record('check-question', 1, atEffort(llm, 'low'), { usage: made.usage, ms: 0 });
        if (made.ok) return template;
        log(`${q.id}: a practice question was left out: ${made.why}`);
        return null;
      })).then((list) => list.filter(Boolean));
    };
    if (sol.solved?.twin?.text) practise([{ ...sol.solved.twin, python: sol.solved.python, steps: sol.solved.steps, idea: q.concepts?.[0] }]);

    // ── Settling: structure first, in board order, so every board is checked against the ones before it ──────────
    const accepted = qb ? [qb.board] : [];
    let ctx = null, programRun = null, accepting = Promise.resolve();
    const contextOf = () => lessonContext({ ...plan, boards: accepted });
    const prepare = (board) => {
      const fixes = prepareBoard(plan, board);
      note('normalized', ...fixes);
      if (fixes.some((f) => f.startsWith('colors.'))) ctx = contextOf();
    };
    const settle = (bi, preserve = true) => {
      const { report, fixes, cueChanges } = settleBoard(plan, bi, ctx, verified, { streaming: true, acceptedBoards: accepted, ...(preserve && { preserve: true, cueRecovery: true }) });
      note('fixed', ...fixes);
      for (const { action, path, from, to } of cueChanges) {
        (summary.cueRecovery ||= { retargeted: 0, retimed: 0, removed: 0, cleared: 0 })[action]++;
        log(`${q.id}: board ${bi + 1} warning: ${path}: cue ${action}: ${JSON.stringify(from) ?? '(missing)'}${to === undefined ? '' : ` -> ${JSON.stringify(to)}`}`);
      }
      return liveBoardReport(report);
    };
    // What is still wrong is taken out of the board rather than the board out of the lesson.
    const degrade = (bi, r) => {
      for (let pass = 0; pass < 3 && r.errors.length; pass++) {
        const changes = degradeBoard(plan, bi, r);
        if (!changes.length) break;
        note('degraded', ...changes);
        for (const c of changes) log(`${q.id}: board ${bi + 1} degraded: ${c}`);
        r = settle(bi, false);
      }
      return r;
    };
    const draw = async (bi) => { await drawBoard(plan, plan.boards[bi], { log: (x) => log(`${q.id}: board ${bi + 1}: ${x}`), repair: (block, errors) => repairDrawing(cx, { plan, bi, block, errors }) }); };
    // A repair call is spent only where taking the fault out would cost the board its verified answer.
    const accept = async (bi) => {
      prepare(plan.boards[bi]);
      await draw(bi);
      let r = settle(bi);
      if (r.errors.length && r.errors.every(isLooseCue)) r = settle(bi, false);
      if (r.errors.length && !r.errors.some(isAnswerError)) r = degrade(bi, r);
      for (let n = 0; n < maxBoardRepairs && r.errors.length; n++) {
        log(`${q.id}: board ${bi + 1} has ${r.errors.length} error(s), repairing: ${r.errors.slice(0, 4).map((e) => `[${e.code || ''}] ${e.path.replace(/^boards\[\d+\]\.?/, '')}: ${e.message}`.slice(0, 160)).join(' ; ')}`);
        const fixed = await repairBoard(cx, { plan, bi, report: r, style });
        if (fixed) { plan.boards[bi] = fixed.board; note('normalized', ...fixed.fixes); if (fixed.fixes.some((f) => f.startsWith('colors.'))) ctx = contextOf(); await draw(bi); }
        r = settle(bi);
        if (r.errors.length) r = settle(bi, false);
      }
      r = degrade(bi, r);
      writeFileSync(join(ai, `board-${bi + 1}.report.txt`), formatReport(r));
      for (const w of r.warnings) log(`${q.id}: board ${bi + 1} warning: ${w.path}: ${w.message}`);
      if (r.errors.length) {
        log(`${q.id}: board ${bi + 1} dropped: ${r.errors[0].path}: ${r.errors[0].message}`);
        note('dropped', { bi, title: plan.boards[bi].title, errors: r.errors });
        return null;
      }
      accepted[bi] = plan.boards[bi];
      reports.set(plan.boards[bi], r);
      const ctxAt = ctx;
      if (plan.boards[bi].derived?.length) ctx = contextOf();
      return { board: plan.boards[bi], held: r.held, ctx: ctxAt };
    };
    // The verified answer with no model call, for a question lesson whose own answer board is missing or failed.
    const fallbackAnswer = (bi) => {
      const board = answerBoard(plan, verified);
      if (!board) return null;
      if (bi === undefined) bi = plan.boards.push(board) - 1; else plan.boards[bi] = board;
      prepare(board);
      const r = settle(bi);
      if (r.errors.length) { log(`${q.id}: the answer board could not be made: ${r.errors[0].message}`); return null; }
      accepted[bi] = board;
      reports.set(board, r);
      note('fallback', { bi, role: 'answer' });
      return { board, held: r.held, bi };
    };
    // ── Content: every settled board passes the check before it is shown; narration runs meanwhile ──────────────
    let checks = 0;
    const vet = async (bi, a, written) => {
      if (!a) return null;
      narrate(bi, a);
      const pendingCheck = check(plan, a.board, { facts, bi, llm, log, wait: 0, python: checkPython });
      // The first board is read alone and at once; later ones wait for company while there is enough to watch.
      if (!firstBoardAt || (publishedDur + buildingDur - (Date.now() - firstBoardAt) / 1000) < 5) flushChecks(plan, { end: false });
      const verdict = await pendingCheck;
      if (verdict.usage) cx.record('check', ++checks, verdict.model || llm, { usage: verdict.usage, ms: verdict.ms || 0 });
      if (verdict.confirm?.usage) cx.record('check-confirm', checks, verdict.confirm.model || atEffort(llm, 'low'), { usage: verdict.confirm.usage, ms: verdict.confirm.ms || 0 });
      if (verdict.untraced?.length) note('untraced', { board: bi + 1, numbers: verdict.untraced });
      for (const w of verdict.warnings || []) {
        note('pedagogy', { board: bi + 1, role: a.board.role, ...w });
        emit('warning', { board: bi + 1, role: a.board.role, code: w.code, message: w.message });
        log(`${q.id}: board ${bi + 1} pedagogy warning: ${w.message}`);
      }
      // Unread by the model: a question's answer resting on a number nothing computed gives way to the verified one;
      // any other board goes out, recorded as unchecked.
      if (verdict.unchecked) {
        note('unchecked', { board: bi + 1, role: a.board.role });
        if (!topic && a.board.role === 'answer' && verdict.untraced?.length) Object.assign(verdict, { ok: false, why: 'the check could not read it and it has numbers nothing computed' });
      }
      let { board } = a;
      for (const f of verdict.fixes || []) {
        const after = replaceInBoard(board, f.find, f.replace);
        if (!after) { log(`${q.id}: check: board ${bi + 1} has no "${String(f.find).slice(0, 60)}"`); continue; }
        plan.boards[bi] = after;
        const redrawn = drawings(after).filter((b, i) => b.code.join() !== drawings(board)[i].code.join());
        if (redrawn.length) { // its shapes, and the cues of its parts, are worked out again
          for (const b of redrawn) { delete b.panels; for (const beat of after.beats) if (beat.cues) beat.cues = beat.cues.filter((c) => !(c.do === 'reveal' && c.target.startsWith(`${b.id}.`))); }
          await drawBoard(plan, after, { log: (x) => log(`${q.id}: board ${bi + 1}: ${x}`) });
          if (drawings(after).length < drawings(board).length) { plan.boards[bi] = board; log(`${q.id}: check: a fix to a drawing of board ${bi + 1} was refused (it draws nothing)`); continue; }
        }
        // A fix is taken only if the board still passes its checks and the fix brings no number nothing computed.
        const before = new Set(untracedNumbers(plan, board, { facts, bi })), added = untracedNumbers(plan, after, { facts, bi }).filter((t) => !before.has(t));
        const fixedReport = liveBoardReport(validateBoard(plan, bi, a.ctx));
        if (added.length || fixedReport.errors.length) {
          plan.boards[bi] = board;
          log(`${q.id}: check: a fix to board ${bi + 1} was refused (${added.length ? `it brings ${added.join(', ')}, which nothing computed` : 'by the board check'})`);
          continue;
        }
        board = accepted[bi] = after;
        reports.set(after, fixedReport);
        note('checked', { board: bi + 1, find: f.find, replace: f.replace, why: String(f.why || '') });
        log(`${q.id}: check: board ${bi + 1}: "${f.find}" -> "${f.replace}" (${f.why || 'no reason given'})`);
      }
      if (!verdict.ok) {
        log(`${q.id}: board ${bi + 1} not shown: ${verdict.why || 'it failed its check'}`);
        note('held', { board: bi + 1, role: board.role, why: verdict.why || '' });
        accepted[bi] = undefined;
        if (topic || board.role !== 'answer') return null;
        const instead = fallbackAnswer(bi);
        return instead && { ...instead, written };
      }
      return { board, held: a.held, written };
    };

    // ── The topic's design: its header names the worked example and carries the program that computes every number.
    // programRun resolves to the second turn's request: the numbers, or why there are none, and the "try" question.
    const readDesign = () => {
      const raw = Object.fromEntries(Object.entries(plan).filter(([k]) => !['source', 'facts', 'computed', 'boards'].includes(k)));
      const { header, design, faults } = readTopicHeader(raw);
      for (const k of Object.keys(raw)) if (!(k in header)) delete plan[k];
      label = plan.label = design.title || label;
      source.text = topicSource(design);
      summary.design = { title: design.title, faults };
      for (const f of faults) log(`${q.id}: design check: ${f}`);
      writeFileSync(join(ai, 'design.json'), JSON.stringify(design, null, 1));
      mark('designed');
      emit('designed', designSummary(design) || {});
      emit('stage', { stage: 'writing', label: 'Writing the lesson' });
      checkPython = design.example.python || '';
      plan.program = [checkPython, design.scene].filter(Boolean).join('\n');
      const first = readTemplate(design.practice[0]).template;
      programRun = Promise.all([checkPython && runProgram(checkPython), first && instantiate(first, { seed: q.id })]).then(([run, made]) => {
        const turn = made?.question || null;
        if (run && !run.error) {
          Object.assign(facts, run.facts);
          Object.assign(computed, run.computed);
          const v = verifyAnswer({ options: [] }, run.answer);
          if (!v.problem) Object.assign(verified, { value: v.value, unit: v.unit, ...(v.exact && { exact: v.exact }) });
        } else if (run) log(`${q.id}: the lesson's program failed; its numbers are not computed: ${run.error}`);
        if (turn) {
          for (const [k, f] of Object.entries(turn.facts)) if (typeof f.value === 'number' && !f.trap) facts[`try_${k}`] = { value: f.value, unit: f.unit || '', means: f.means || '' };
          source.text += `\n${turn.text}`;
          emit('solved', { option: turn.answer.option, value: turn.answer.value, unit: turn.unit, agreement: 'try', mistakes: turn.mistakes }); // what "Your turn" asks for
        }
        if (Object.keys(computed).length) plan.computed = computed;
        writeFileSync(join(ai, 'facts.json'), JSON.stringify({ facts, computed }, null, 1));
        ctx = contextOf();
        mark('solved');
        return boardsRequest({ facts, error: run?.error ? run.error.trim().split('\n').pop() : '', turn });
      });
      practise(design.practice);
    };

    if (!topic) emit('stage', { stage: 'writing', label: 'Writing the lesson' });
    const readies = [];
    plan = await writeLesson(cx, {
      ...lessonRequest({ q: sol.q, solved: sol.solved, facts, verified, style, learner, topic, qb, corrected: qb && sol.summary.corrected }),
      style, label, qb, verified, source, facts, computed, concepts: q.concepts,
      ...(topic && { boardsTurn: () => programRun }),
      onHeader(p) { plan = p; if (topic) readDesign(); else { const { scene = [] } = plan; delete plan.scene; plan.program = [checkPython, [scene].flat().join('\n')].filter(Boolean).join('\n'); } ctx = contextOf(); publish(); mark('lesson header written'); },
      onBoard(bi) {
        if (bi === (qb ? 1 : 0)) mark('first lesson board written');
        const written = since(), settled = (accepting = accepting.then(() => accept(bi)));
        const ready = settled.then((a) => vet(bi, a, written));
        ready.catch(() => {}); // awaited with the others below; a failure ends the lesson there
        readies.push(ready);
        place(bi, ready);
      },
    });
    mark('lesson written');
    flushChecks(plan); // no board is coming after these: the last ones are checked at once
    emit('stage', { stage: 'recording', label: 'Recording the last boards' });
    const fates = await Promise.all(readies);
    if (!topic && !accepted.some((b) => b?.role === 'answer')) {
      const extra = fallbackAnswer();
      if (extra) { fates.push(extra); place(extra.bi, Promise.resolve({ ...extra, written: since() })); }
    }
    status.total = (qb ? 1 : 0) + fates.filter(Boolean).length;
    await published;
    publish();
    mark('all boards built');
    emit('stage', { stage: 'checking', label: 'Checking the boards' });

    const final = { ...plan, boards: shown }, fctx = lessonContext(final);
    const report = validateLesson(final, final.boards.map((b, i) => reports.get(b) || validateBoard(final, i, fctx)), fctx);
    const blocking = report.errors.filter(isBlockingLessonError), shape = report.errors.filter((e) => !isBlockingLessonError(e));
    summary.lesson = { errors: blocking, shape, warnings: report.warnings.length, stats: report.stats };
    if (shape.length) log(`${q.id}: kept with ${shape.length} shape problem(s): ${shape.map((e) => e.message).join('; ')}`);
    if (blocking.length) throw new Error(formatReport({ errors: blocking, warnings: [] }));
    Object.assign(status, { status: 'done', total: segs.length });
    publish();
    mark('done');
    writeFileSync(join(ai, 'practice.json'), JSON.stringify(await practising));
    summary.finished = new Date().toISOString();
    summary.totals = totals(summary.calls);
    const clips = ttsUsage.clips - tts0.clips;
    summary.tts = Object.fromEntries(Object.keys(ttsUsage).map((k) => [k, k === 'cost'
      ? (clips ? (ttsUsage.cost == null || tts0.cost == null ? null : +(ttsUsage.cost - tts0.cost).toFixed(5)) : 0) : +(ttsUsage[k] - tts0[k]).toFixed(1)]));
    summary.cost = { model: summary.totals.cost, tts: summary.tts.cost,
      total: summary.totals.cost == null || summary.tts.cost == null ? null : +(summary.totals.cost + summary.tts.cost).toFixed(5) };
    summary.ttsChars = segs.reduce((a, s) => a + s.tl.subs.reduce((x, y) => x + y.text.length + 1, 0), 0);
    summary.stall = computePlaybackStall(summary.boards);
    writeFileSync(join(ai, 'live-summary.json'), JSON.stringify(summary, null, 1));
    emit('cost', { stage: 'tts', model: lesson.voice?.model ?? null, input: summary.ttsChars, cached: null, output: null, thinking: null, usd: summary.tts.cost, ms: null, seconds: summary.tts.seconds });
    emit('done', { boards: segs.length, seconds: +segs.reduce((a, s) => a + s.dur, 0).toFixed(1), usd: summary.cost.total, took: since(), firstBoard: summary.stall.initial, stall: summary.stall.midLesson });
    return { plan: final, summary, report };
  } catch (e) {
    if (e.solve) { summary.calls.push(...e.solve.calls); Object.assign(summary, e.solve.summary); }
    await published.catch(() => {});
    Object.assign(status, { status: 'failed', error: e.message, total: segs.length });
    publish();
    summary.error = e.message;
    writeFileSync(join(ai, 'live-summary.json'), JSON.stringify(summary, null, 1));
    emit('failed', { error: e.message, published: segs.length });
    throw e;
  }
}

const segIndices = (feed, from) => {
  const start = Math.max(0, from), built = Number(feed.built) || 0;
  return start < built ? Array.from({ length: built - start }, (_, i) => start + i) : [];
};

export function liveFeed(outDir, from = 0) {
  const feed = readJsonSafeSync(join(outDir, 'live.json'));
  if (!feed) return null;
  return { ...feed, segments: segIndices(feed, from).map((k) => readJsonSafeSync(join(outDir, 'seg', `${k}.json`))).filter(Boolean) };
}

export async function liveFeedAsync(outDir, from = 0) {
  let raw;
  try { raw = await readFile(join(outDir, 'live.json'), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  const feed = JSON.parse(raw);
  return { ...feed, segments: (await Promise.all(segIndices(feed, from).map((k) => readJsonSafe(join(outDir, 'seg', `${k}.json`))))).filter(Boolean) };
}
