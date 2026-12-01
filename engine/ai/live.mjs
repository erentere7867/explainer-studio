// A lesson that plays while it is being written:
//   1. the question board is written by a small, fast call (it needs no solution), narrated and published at once;
//   2. meanwhile the question is solved with code and the answer verified (pipeline.mjs, unchanged);
//   3. the lesson writer streams the rest as JSON Lines (a header, then one board per line); each board is checked on
//      its own as it arrives (validateBoard), repaired on its own if it fails (one small call, not the whole lesson),
//      narrated (one TTS request per board), timed and published as the next segment of the live page;
//   4. at the end the lesson-wide checks run (template, pauses, key sentence, length), the segments are joined into
//      the usual page (board check, thumbnails, MP4) and the plan is saved.
// Every prompt, answer, token count and timing is written to <outDir>/ai/ (live-summary.json), as for whole lessons.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { aligner, buildSegment, joinSegments, livePage } from '../build.mjs';
import { compileBoard } from '../plan/compile.mjs';
import { formatReport, lessonContext, validateBoard, validateHeader, validateLesson } from '../plan/validate.mjs';
import { autofix, generate, speakSymbols } from './pipeline.mjs';
import { BOARD_REPAIR, STREAM_FORMAT, plannerPrompt, plannerSystem, questionBoardPrompt, questionBoardSystem } from './prompts.mjs';
import { complete, lineSplitter, parseJsonAnswer, stream } from './provider.mjs';

/** A tiny semaphore: at most n tasks at once. */
function limiter(n) {
  let running = 0;
  const queue = [];
  const next = () => { if (running < n && queue.length) { running++; queue.shift()(); } };
  return (fn) => new Promise((ok, fail) => {
    queue.push(() => fn().then(ok, fail).finally(() => { running--; next(); }));
    next();
  });
}

/** Checks one board in the lesson so far; an answer board must pick the answer the code verified. */
function checkBoard(plan, bi, ctx, verified) {
  const r = validateBoard(plan, bi, ctx);
  const b = plan.boards[bi];
  if (b.role === 'answer' && verified?.option && r.answerCue?.letter !== verified.option) {
    r.errors.push({ path: `boards[${bi}]`, message: r.answerCue ? `the answer cue picks ${r.answerCue.letter}, but the verified answer is ${verified.option}`
      : `the answer board must pick the verified answer ${verified.option} with an "answer" cue`, fix: `{ "do": "answer", "target": "o.${verified.option}" } (with the options block's id)` });
  }
  return r;
}

export async function liveLesson({ q, constants, files = [], style = 'teach', options = {}, lesson, label, llm, solverLlm = llm, boardLlm = llm,
  cacheDir, outDir, maxBoardRepairs = 2, parallel = 3, check = null, log = console.log }) {
  const ai = join(outDir, 'ai');
  mkdirSync(ai, { recursive: true });
  const t0 = Date.now();
  const since = () => +((Date.now() - t0) / 1000).toFixed(1);
  const calls = [];
  const summary = { id: q.id, style, options, llm, solverLlm, boardLlm, calls, started: new Date().toISOString(), timeline: {}, boards: [] };
  const saveSummary = () => writeFileSync(join(ai, 'live-summary.json'), JSON.stringify(summary, null, 1));
  const mark = (what) => { summary.timeline[what] ??= since(); log(`${q.id}: ${what} at ${since()} s`); };
  const record = (stage, n, model, r) => {
    calls.push({ stage, n, model, ...r.usage, ms: r.ms, firstMs: r.firstMs, finish: r.finish });
    log(`${q.id}: ${stage} call ${n}: ${r.usage.input ?? '?'} in (${r.usage.cached ?? 0} cached), ${r.usage.output ?? '?'} out, ${r.usage.thinking ?? 0} thinking, ${(r.ms / 1000).toFixed(1)} s`);
  };
  const count = {};
  const call = async (stage, model, system, messages, opts = {}) => {
    const n = (count[stage] = (count[stage] || 0) + 1);
    writeFileSync(join(ai, `${stage}-${n}.prompt.txt`), `${system}\n\n${messages.map((m) => `--- ${m.role}\n${m.content}`).join('\n\n')}`);
    log(`${q.id}: ${stage} call ${n} (${model})...`);
    const r = await complete(model, { stage, system, messages, log, ...opts });
    writeFileSync(join(ai, `${stage}-${n}.txt`), r.text);
    record(stage, n, model, r);
    return r.text;
  };

  // The live page and its feed: live.json lists the boards that are ready, in order.
  const segs = [];
  const status = { status: 'building', total: null, error: null };
  const publish = () => {
    let n = 0;
    while (segs[n]) n++;
    const tmp = join(outDir, 'live.json.tmp');
    writeFileSync(tmp, JSON.stringify({ ...status, built: n, segments: segs.slice(0, n) }));
    renameSync(tmp, join(outDir, 'live.json'));
    return n;
  };
  writeFileSync(join(outDir, 'live.html'), livePage(lesson, { label, topic: '' }, 'live.json'));
  publish();

  const source = { text: q.text, options: q.options || [], constants: constants || '' };
  const align = aligner();
  const build = limiter(parallel);
  const building = [];
  let nextK = 0;
  const startBuild = (board, bi, held) => {
    const k = nextK++;
    const scene = compileBoard(board, bi, held);
    const p = build(async () => {
      const seg = await buildSegment(lesson, scene, k, outDir, { log, align: (f) => align.align(f) });
      segs[k] = seg;
      const n = publish();
      if (k === 0) mark('first board playable');
      summary.boards[k] = { k, bi, role: board.role, title: board.title, dur: seg.dur, ready: since() };
      log(`${q.id}: board ${k + 1} ready (${board.role}, ${seg.dur.toFixed(1)} s); ${n} published`);
      saveSummary();
      return seg;
    });
    p.catch(() => {}); // awaited at the end; a failure there fails the lesson
    building.push(p);
    return p;
  };

  try {
    // 1. The question board, and 2. the solution, at the same time.
    const qboardTask = (async () => {
      const system = questionBoardSystem(style, options);
      const msgs = [{ role: 'user', content: questionBoardPrompt(q) }];
      for (let attempt = 0; attempt <= 2; attempt++) {
        const text = await call('board', boardLlm, system, msgs, { json: true, maxTokens: 4096 });
        let report;
        try {
          const { colors = {}, board } = parseJsonAnswer(text);
          board.role = 'question';
          const plan = { version: 1, style, options, label, topic: 'question', colors, key_sentence: '-', answer: { text: '-' }, source, facts: {}, boards: [board] };
          speakSymbols(plan);
          const r = validateBoard(plan, 0);
          if (!r.errors.length) { mark('question board written'); return { board, colors, held: r.held }; }
          report = formatReport(r);
        } catch (e) { report = `not valid JSON: ${e.message}`; }
        log(`${q.id}: question board attempt ${attempt + 1} not accepted`);
        msgs.push({ role: 'assistant', content: text }, { role: 'user', content: BOARD_REPAIR(1, 'Question', report) });
      }
      throw new Error('the question board was not accepted after 3 attempts');
    })();
    const solvedTask = generate({ q, constants, llm, solverLlm, files, cacheDir, solveOnly: true, outDir, log });
    solvedTask.catch(() => {}); // awaited below
    const qb = await qboardTask.catch((e) => { log(`${q.id}: ${e.message}`); return null; });
    if (qb) startBuild(qb.board, 0, qb.held);
    const sol = await solvedTask;
    mark('solved');
    summary.solver = sol.summary.solver;
    calls.push(...sol.calls.map((c) => ({ ...c, stage: c.stage })));
    if (sol.summary.corrected) summary.corrected = sol.summary.corrected;
    const verified = sol.verified;
    if (q.key && verified.option !== q.key) throw new Error(`solver answered ${verified.option}, key says ${q.key}; no lesson written`);
    source.text = sol.q.text; source.options = sol.q.options || [];

    // 3. The lesson, streamed board by board.
    const system = plannerSystem(style, options);
    const prompt = plannerPrompt(sol.q, sol.solved, sol.facts, verified, style, options) +
      (qb ? STREAM_FORMAT(qb.board, qb.colors) : STREAM_FORMAT({ note: 'not written: write the question board first, as the first board line' }, {}));
    writeFileSync(join(ai, 'planner-1.prompt.txt'), `${system}\n\n--- user\n${prompt}`);
    const plan = { version: 1, style, options, label, source, facts: sol.facts, boards: qb ? [qb.board] : [] };
    let ctx = null, written = '';
    const results = qb ? [validateBoard({ ...plan, colors: qb.colors, key_sentence: '-', answer: { text: '-' }, topic: '-' }, 0)] : [];
    const settled = qb ? [Promise.resolve(qb.board)] : []; // per board index: the accepted board, or null (dropped)
    let streamDone = false;
    const order = (async () => { // publishes boards strictly in order as they settle
      for (let bi = qb ? 1 : 0; ; bi++) {
        while (!settled[bi]) { if (streamDone && bi >= plan.boards.length) return; await new Promise((r) => setTimeout(r, 50)); }
        const board = await settled[bi];
        if (board) startBuild(board, bi, results[bi].held);
      }
    })();
    const onBoard = (bi) => {
      settled[bi] = (async () => {
        let r = checkBoard(plan, bi, ctx, verified);
        const msgs = [{ role: 'user', content: prompt }, { role: 'assistant', content: written }];
        for (let attempt = 1; attempt <= maxBoardRepairs && r.errors.length; attempt++) {
          log(`${q.id}: board ${bi + 1} has ${r.errors.length} error(s), repairing it on its own`);
          msgs.push({ role: 'user', content: BOARD_REPAIR(bi + 1, plan.boards[bi].title, formatReport(r)) });
          const text = await call('board-repair', llm, system, msgs, { json: true, maxTokens: 16384 });
          msgs.push({ role: 'assistant', content: text });
          try {
            const fixed = parseJsonAnswer(text);
            speakSymbols({ boards: [fixed] });
            plan.boards[bi] = fixed;
          } catch (e) { log(`${q.id}: board ${bi + 1} repair was not JSON: ${e.message}`); }
          r = checkBoard(plan, bi, ctx, verified);
        }
        if (r.errors.length) { // last resort for harmless problems (cue phrases), as for whole lessons
          const fixes = autofix({ boards: [plan.boards[bi]] });
          if (fixes.length) r = checkBoard(plan, bi, ctx, verified);
        }
        results[bi] = r;
        writeFileSync(join(ai, `board-${bi + 1}.report.txt`), formatReport(r));
        if (r.errors.length) {
          log(`${q.id}: board ${bi + 1} dropped: ${r.errors[0].path}: ${r.errors[0].message}`);
          (summary.dropped ||= []).push({ bi, title: plan.boards[bi].title, errors: r.errors });
          return null;
        }
        return plan.boards[bi];
      })();
      settled[bi].catch(() => {});
    };
    const split = lineSplitter();
    const onLine = (line) => {
      written += `${line}\n`;
      let obj;
      try { obj = parseJsonAnswer(line); } catch (e) { log(`${q.id}: a line that is not JSON was skipped: ${e.message}`); return; }
      if (!ctx) {
        const head = obj.role ? {} : obj;
        if (obj.role) log(`${q.id}: no header line; using defaults`);
        const header = { version: 1, label, topic: '', key_sentence: '', answer: { text: '' }, ...head, style, options };
        delete header.boards;
        header.colors = { ...(header.colors || {}), ...(qb?.colors || {}) };
        if (verified.option && header.answer?.option !== verified.option) header.answer = { ...header.answer, option: verified.option };
        const h = validateHeader(header);
        if (!h.ok) log(`${q.id}: header problems: ${formatReport(h)}`);
        Object.assign(plan, header, { source, facts: sol.facts });
        ctx = lessonContext(plan);
        mark('lesson header written');
        if (results[0]) results[0] = validateBoard(plan, 0, ctx); // the key sentence count now applies to board 1
        if (!obj.role) return;
      }
      if (!obj.role || !obj.beats) { log(`${q.id}: a line that is not a board was skipped`); return; }
      const bi = plan.boards.length;
      plan.boards.push(obj);
      if (bi === (qb ? 1 : 0)) mark('first lesson board written');
      onBoard(bi);
    };
    const r = await stream(llm, { stage: 'planner', system, messages: [{ role: 'user', content: prompt }], maxTokens: 65536, log },
      (d) => split.push(d).forEach(onLine));
    split.end().forEach(onLine);
    streamDone = true;
    writeFileSync(join(ai, 'planner-1.txt'), r.text);
    record('planner', 1, llm, r);
    mark('lesson written');
    order.catch(() => {});
    await order;
    await Promise.all(settled);
    await Promise.all(building);
    mark('all boards built');

    // 4. Lesson-wide checks on the boards that were shown, then the joined page.
    const kept = plan.boards.filter((_, bi) => results[bi] && !results[bi].errors.length);
    const final = { ...plan, boards: kept };
    const lessonReport = validateLesson(final, plan.boards.map((_, bi) => results[bi]).filter((x) => x && !x.errors.length), lessonContext(final));
    summary.lesson = { errors: lessonReport.errors, warnings: lessonReport.warnings.length, stats: lessonReport.stats };
    if (lessonReport.errors.length) log(`${q.id}: lesson-wide checks (the boards were already shown):\n${formatReport({ errors: lessonReport.errors, warnings: [] })}`);
    writeFileSync(join(ai, 'plan.json'), JSON.stringify(final, null, 1));
    joinSegments(lesson, { label, topic: plan.topic }, segs, outDir);
    status.status = 'done';
    status.total = segs.length;
    publish();
    mark('done');
    if (check) summary.check = await check(outDir);
    summary.finished = new Date().toISOString();
    summary.totals = calls.reduce((t, c) => ({ input: t.input + (c.input || 0), cached: t.cached + (c.cached || 0), output: t.output + (c.output || 0), thinking: t.thinking + (c.thinking || 0) }),
      { input: 0, cached: 0, output: 0, thinking: 0 });
    summary.ttsChars = segs.reduce((a, s) => a + s.tl.subs.reduce((x, y) => x + y.text.length + 1, 0), 0);
    saveSummary();
    return { plan: final, summary, report: lessonReport };
  } catch (e) {
    // Whatever was published keeps playing; the page shows that the rest could not be made.
    await Promise.allSettled(building);
    status.status = 'failed';
    status.error = e.message;
    status.total = publish();
    publish();
    summary.error = e.message;
    saveSummary();
    throw e;
  } finally {
    align.close();
  }
}

/** The live feed from `from` on (the app serves this so a player only downloads boards it does not have). */
export function liveFeed(outDir, from = 0) {
  const file = join(outDir, 'live.json');
  if (!existsSync(file)) return null;
  const feed = JSON.parse(readFileSync(file, 'utf8'));
  return { ...feed, segments: feed.segments.filter((s) => s.k >= from) };
}
