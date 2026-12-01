// A lesson that plays while it is being written:
//   1. the question board is written by a small, fast call (it needs no solution), narrated and published at once;
//   2. meanwhile the question is solved with code and the answer verified (pipeline.mjs, unchanged);
//   3. the lesson writer streams the rest as JSON Lines (a header, then one board per line); each board is checked on
//      its own as it arrives (validateBoard), repaired on its own if it fails (one small call, not the whole lesson),
//      narrated (one TTS request per board), timed and published as the next segment of the live page;
//   4. at the end the lesson-wide checks run (template, pauses, key sentence, length), the segments are joined into
//      the usual page (board check, thumbnails, MP4) and the plan is saved.
// Files in outDir: live.html (the page), live.json (the boards that are ready, read by the page), seg/<k>.* (each
// board), ai/plan.json (the lesson so far, read by the tutor), ai/live-summary.json (calls, tokens, timings).
import { mkdirSync, renameSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { aligner, buildSegment, joinSegments, livePage } from '../build.mjs';
import { compileBoard } from '../plan/compile.mjs';
import { formatReport, lessonContext, validateBoard, validateHeader, validateLesson } from '../plan/validate.mjs';
import { EFFORT, MAX_TOKENS, autofix, generate, speakSymbols } from './pipeline.mjs';
import { BOARD_REPAIR, STREAM_FORMAT, plannerPrompt, plannerSystem, questionBoardPrompt, questionBoardSystem } from './prompts.mjs';
import { complete, lineSplitter, parseJsonAnswer, stream } from './provider.mjs';

/** At most n tasks at once. */
function limiter(n) {
  let running = 0;
  const queue = [];
  const next = () => { if (running < n && queue.length) { running++; queue.shift()(); } };
  return (fn) => new Promise((ok, fail) => {
    queue.push(() => fn().then(ok, fail).finally(() => { running--; next(); }));
    next();
  });
}

/** Writes a file so a reader never sees half of it. */
function writeAtomic(file, text) {
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

/** The board checks, plus one only a streamed lesson needs here: the answer board picks the verified answer. */
function checkBoard(plan, bi, ctx, verified) {
  const r = validateBoard(plan, bi, ctx);
  if (plan.boards[bi].role === 'answer' && verified?.option && r.answerCue?.letter !== verified.option) {
    r.errors.push({ path: `boards[${bi}]`, message: r.answerCue ? `the answer cue picks ${r.answerCue.letter}, but the verified answer is ${verified.option}`
      : `the answer board must pick the verified answer ${verified.option} with an "answer" cue`, fix: `{ "do": "answer", "target": "<options id>.${verified.option}" }` });
  }
  return r;
}

export async function liveLesson({ q, constants, files = [], style = 'teach', options = {}, lesson, label, llm, solverLlm = llm, boardLlm = llm,
  cacheDir, outDir, maxBoardRepairs = 2, parallel = 3, check = null, log = console.log }) {
  const ai = join(outDir, 'ai');
  mkdirSync(ai, { recursive: true });
  const t0 = Date.now();
  const since = () => +((Date.now() - t0) / 1000).toFixed(1);
  const summary = { id: q.id, style, options, llm, solverLlm, boardLlm, calls: [], started: new Date().toISOString(), timeline: {}, boards: [] };
  const saveSummary = () => writeFileSync(join(ai, 'live-summary.json'), JSON.stringify(summary, null, 1));
  const mark = (what) => { summary.timeline[what] ??= since(); log(`${q.id}: ${what} at ${since()} s`); };
  const record = (stage, n, model, r) => {
    summary.calls.push({ stage, n, model, ...r.usage, ms: r.ms, firstMs: r.firstMs, finish: r.finish });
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

  // ── the feed: the boards that are ready, in order, for the page; and the lesson so far, for the tutor ───────
  const segs = [], shown = []; // per segment: the built segment, and the board it shows
  const status = { status: 'building', total: null, error: null };
  let plan = null; // the lesson so far, once the writer's header is in
  const publish = () => {
    let n = 0;
    while (segs[n]) n++;
    writeAtomic(join(outDir, 'live.json'), JSON.stringify({ ...status, built: n, segments: segs.slice(0, n) }));
    if (plan) writeAtomic(join(ai, 'plan.json'), JSON.stringify({ ...plan, boards: shown.slice(0, n) }, null, 1));
    return n;
  };
  writeFileSync(join(outDir, 'live.html'), livePage(lesson, { label, topic: '' }, 'live.json'));
  publish();

  // ── building: boards are narrated a few at a time, and published strictly in order ──────────────────────────
  const align = aligner();
  const build = limiter(parallel);
  const building = [];
  let nextK = 0;
  function startBuild(board, bi, held) {
    const k = nextK++;
    shown[k] = board;
    const scene = compileBoard(board, bi, held);
    const task = build(async () => {
      segs[k] = await buildSegment(lesson, scene, k, outDir, { log, align: (f, t) => align.align(f, t) });
      const n = publish();
      if (k === 0) mark('first board playable');
      summary.boards[k] = { bi, role: board.role, title: board.title, dur: segs[k].dur, ready: since() };
      log(`${q.id}: board ${k + 1} ready (${board.role}, ${segs[k].dur.toFixed(1)} s); ${n} published`);
    });
    task.catch(() => {}); // awaited with the others at the end, where a failure fails the lesson
    building.push(task);
  }
  // Boards are accepted (checked, maybe repaired) in parallel, but each waits for the one before it to be placed.
  let order = Promise.resolve();
  const place = (bi, accepted) => { order = order.then(async () => { const a = await accepted; if (a) startBuild(a.board, bi, a.held); }); };

  const source = { text: q.text, options: q.options || [], constants: constants || '' };
  try {
    // 1. The question board and 2. the solution, at the same time.
    const solving = generate({ q, constants, llm, solverLlm, files, cacheDir, solveOnly: true, outDir, log });
    solving.catch(() => {}); // awaited below
    const qb = files.length ? null : await writeQuestionBoard().catch((e) => { log(`${q.id}: ${e.message}; the lesson writer writes it`); return null; });
    if (qb) place(0, qb);
    const sol = await solving;
    mark('solved');
    summary.solver = sol.summary.solver;
    summary.calls.push(...sol.calls);
    if (sol.summary.corrected) summary.corrected = sol.summary.corrected;
    const verified = sol.verified;
    if (q.key && verified.option !== q.key) throw new Error(`solver answered ${verified.option}, key says ${q.key}; no lesson written`);
    source.text = sol.q.text;
    source.options = sol.q.options || [];

    // 3. The rest of the lesson, streamed board by board.
    const system = plannerSystem(style);
    const prompt = plannerPrompt(sol.q, sol.solved, sol.facts, verified, style, options) +
      STREAM_FORMAT(qb?.board ?? null, qb?.colors ?? {});
    writeFileSync(join(ai, 'planner-1.prompt.txt'), `${system}\n\n--- user\n${prompt}`);
    const boards = qb ? [qb.board] : [];
    let ctx = null, written = '';
    const acceptBoard = async (bi) => {
      let r = checkBoard(plan, bi, ctx, verified);
      const msgs = [{ role: 'user', content: prompt }, { role: 'assistant', content: written }];
      for (let attempt = 1; attempt <= maxBoardRepairs && r.errors.length; attempt++) {
        log(`${q.id}: board ${bi + 1} has ${r.errors.length} error(s), repairing it on its own`);
        msgs.push({ role: 'user', content: BOARD_REPAIR(bi + 1, boards[bi].title, formatReport(r)) });
        const text = await call('board-repair', llm, system, msgs, { json: true, maxTokens: 16384 });
        msgs.push({ role: 'assistant', content: text });
        try { const fixed = parseJsonAnswer(text); speakSymbols({ boards: [fixed] }); boards[bi] = fixed; } catch (e) { log(`${q.id}: board ${bi + 1} repair was not JSON: ${e.message}`); }
        r = checkBoard(plan, bi, ctx, verified);
      }
      // Last resort for harmless problems (cue phrases), as for whole lessons.
      if (r.errors.length && autofix({ boards: [boards[bi]] }).length) r = checkBoard(plan, bi, ctx, verified);
      writeFileSync(join(ai, `board-${bi + 1}.report.txt`), formatReport(r));
      if (!r.errors.length) return { board: boards[bi], held: r.held };
      log(`${q.id}: board ${bi + 1} dropped: ${r.errors[0].path}: ${r.errors[0].message}`);
      (summary.dropped ||= []).push({ bi, title: boards[bi].title, errors: r.errors });
      return null;
    };
    const onLine = (line) => {
      written += `${line}\n`;
      let obj;
      try { obj = parseJsonAnswer(line); } catch (e) { log(`${q.id}: a line that is not JSON was skipped: ${e.message}`); return; }
      if (!ctx) { // the header (the first line), or a writer that went straight to the boards
        const header = { version: 1, label, topic: '', key_sentence: '', answer: { text: '' }, ...(obj.role ? {} : obj), style, options };
        delete header.boards;
        header.colors = { ...(header.colors || {}), ...(qb?.colors || {}) }; // the question board's colours keep their meaning
        if (verified.option) header.answer = { ...header.answer, option: verified.option }; // the computed answer wins
        const h = validateHeader(header);
        if (!h.ok) log(`${q.id}: header problems: ${formatReport(h)}`);
        plan = { ...header, source, facts: sol.facts, boards };
        ctx = lessonContext(plan);
        publish(); // the tutor can join now
        mark('lesson header written');
        if (!obj.role) return;
      }
      if (!obj.role || !Array.isArray(obj.beats)) { log(`${q.id}: a line that is not a board was skipped`); return; }
      const bi = boards.push(obj) - 1;
      if (bi === (qb ? 1 : 0)) mark('first lesson board written');
      place(bi, acceptBoard(bi));
    };
    const split = lineSplitter();
    // A stream cannot be asked again with more room, so it gets the retry's room (twice the stage cap) up front.
    const r = await stream(llm, { stage: 'planner', system, messages: [{ role: 'user', content: prompt }],
      maxTokens: 2 * (MAX_TOKENS.planner[style] ?? MAX_TOKENS.planner.teach), effort: EFFORT.planner[style] ?? EFFORT.planner.teach, log },
      (d) => split.push(d).forEach(onLine));
    split.end().forEach(onLine);
    writeFileSync(join(ai, 'planner-1.txt'), r.text);
    record('planner', 1, llm, r);
    mark('lesson written');
    if (!plan) throw new Error('the lesson writer returned no lesson');
    await order;
    await Promise.all(building);
    mark('all boards built');

    // 4. The lesson-wide checks on the boards that were shown, then the joined page.
    const final = { ...plan, boards: shown };
    const fctx = lessonContext(final);
    const report = validateLesson(final, final.boards.map((_, i) => validateBoard(final, i, fctx)), fctx);
    summary.lesson = { errors: report.errors, warnings: report.warnings.length, stats: report.stats };
    if (report.errors.length) throw new Error(formatReport({ errors: report.errors, warnings: [] }));
    const tl = joinSegments(lesson, { label, topic: plan.topic }, segs, outDir);
    Object.assign(status, { status: 'done', total: segs.length });
    publish();
    mark('done');
    if (check) summary.check = await check(outDir, tl);
    summary.finished = new Date().toISOString();
    summary.totals = summary.calls.reduce((t, c) => ({ input: t.input + (c.input || 0), cached: t.cached + (c.cached || 0), output: t.output + (c.output || 0),
      thinking: t.thinking + (c.thinking || 0) }), { input: 0, cached: 0, output: 0, thinking: 0 });
    summary.ttsChars = segs.reduce((a, s) => a + s.tl.subs.reduce((x, y) => x + y.text.length + 1, 0), 0);
    saveSummary();
    return { plan: final, summary, report };
  } catch (e) {
    // What was published keeps playing; the page shows that the rest could not be made.
    await Promise.allSettled(building);
    Object.assign(status, { status: 'failed', error: e.message });
    status.total = publish();
    publish();
    summary.error = e.message;
    saveSummary();
    throw e;
  } finally {
    align.close();
  }

  /** The question board: written, checked and repaired against the question alone (no solution needed). */
  async function writeQuestionBoard() {
    const system = questionBoardSystem(style, options);
    const msgs = [{ role: 'user', content: questionBoardPrompt(q) }];
    for (let attempt = 1; attempt <= 3; attempt++) {
      const text = await call('board', boardLlm, system, msgs, { json: true, maxTokens: 4096 });
      let report;
      try {
        const { colors = {}, board } = parseJsonAnswer(text);
        board.role = 'question';
        const draft = { version: 1, style, options, label, topic: '-', colors, key_sentence: '-', answer: { text: '-' }, source, facts: {}, boards: [board] };
        speakSymbols(draft);
        const r = validateBoard(draft, 0);
        if (!r.errors.length) { mark('question board written'); return { board, colors, held: r.held }; }
        report = formatReport(r);
      } catch (e) { report = `not valid JSON: ${e.message}`; }
      log(`${q.id}: question board attempt ${attempt} not accepted`);
      msgs.push({ role: 'assistant', content: text }, { role: 'user', content: BOARD_REPAIR(1, 'Question', report) });
    }
    throw new Error('the question board was not accepted after 3 attempts');
  }
}

/** The live feed from board `from` on (the app serves this, so a player only downloads boards it does not have). */
export function liveFeed(outDir, from = 0) {
  const file = join(outDir, 'live.json');
  if (!existsSync(file)) return null;
  const feed = JSON.parse(readFileSync(file, 'utf8'));
  return { ...feed, segments: feed.segments.filter((s) => s.k >= from) };
}
