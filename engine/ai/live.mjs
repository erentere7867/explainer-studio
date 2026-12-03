// A lesson that plays while it is being written:
//   1. the question board is written by a small, fast call (it needs no solution), narrated and published at once;
//   2. meanwhile the question is solved with code and the answer verified (pipeline.mjs, unchanged);
//   3. the lesson writer streams the rest as JSON Lines (a header, then one board per line); each board gets the
//      harness's own fixes, is checked on its own as it arrives (validateBoard), repaired on its own if it fails (one
//      small call, not the whole lesson), narrated (one TTS request per board), timed and published as the next segment
//      of the live page;
//   4. at the end the lesson-wide checks run (template, pauses, key sentence, length), the segments are joined into
//      the usual page (board check, thumbnails, MP4) and the plan is saved.
// Files in outDir: live.html (the page), live.json (the boards that are ready, read by the page), seg/<k>.* (each
// board), ai/plan.json (the lesson so far, read by the tutor), ai/live-summary.json (calls, tokens, timings).
import { mkdirSync, renameSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { aligner, buildSegment, dropSegmentAudio, joinSegments, livePage } from '../build.mjs';
import { ttsUsage } from '../tts.mjs';
import { compileBoard } from '../plan/compile.mjs';
import { formatReport, lessonContext, validateBoard, validateHeader, validateLesson } from '../plan/validate.mjs';
import { closeLists, normalize, renameFields, settleBoard, speakSymbols } from '../plan/fix.mjs';
import { EFFORT, MAX_TOKENS, generate } from './pipeline.mjs';
import { BOARD_REPAIR, STREAM_FORMAT, plannerPrompt, plannerSystem, practiceProblem, questionBoardPrompt, questionBoardSystem } from './prompts.mjs';
import { dollars, totals } from './prices.mjs';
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

/** Lesson-wide errors that fail a streamed lesson even after its boards were shown: the answer (missing, or not the
 * verified one), a first board that is not the question, a pause nothing follows, derived values that do not compute. */
export const isBlocking = (e) => e.path === 'answer' || e.path === 'boards[0]' || /^derived/.test(e.path) ||
  /pause on the last beat/.test(e.message) || /needs (a|\d+) "answer"/.test(e.message);

/** The fixes the harness makes itself on every board as it arrives, as on whole lessons (engine/plan/fix.mjs): symbols
 * and formulas the voice would misread given a spoken form, markup and stage directions dropped from the narration, box
 * headings, maths markup put in maths, colours declared. What the board's check then finds is fixed by settleBoard. */
export function prepareBoard(plan, board) {
  return [...speakSymbols({ boards: [board] }), ...normalize({ boards: [board], colors: plan.colors })];
}

/** The planner's request for a streamed lesson: the style's fixed system prompt, and the lesson's own text. */
export function plannerRequest({ q, solved, facts, verified, style, options = {}, qb = null }) {
  return { system: plannerSystem(style), prompt: plannerPrompt(q, solved, facts, verified, style, options) + STREAM_FORMAT(qb?.board ?? null, qb?.colors ?? {}) };
}

/** A board's repair request: the writer's conversation so far, and the board's report. */
export function repairRequest({ system, prompt, written, history = [], bi, title, report }) {
  return { system, messages: [{ role: 'user', content: prompt }, { role: 'assistant', content: written }, ...history,
    { role: 'user', content: BOARD_REPAIR(bi + 1, title, report) }] };
}

/** How many brackets a piece of JSON leaves open (strings skipped). */
function depthOf(text) {
  let d = 0, str = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (str) { if (c === '\\') i++; else if (c === '"') str = false; } else if (c === '"') str = true;
    else if (c === '{' || c === '[') d++;
    else if (c === '}' || c === ']') d--;
  }
  return d;
}

/**
 * The writer's stream, line by line: the header (the first line) makes the plan, each later line is a board that gets
 * the harness's own fixes (prepareBoard). No model calls: the live lesson checks and repairs each board; the writer
 * benchmark (bench-writer.mjs) replays recorded streams through it. push(line) returns what the line was:
 * [{ header: true }] and/or [{ board: bi, fixes }] (bi: the board's index in the plan), or [] for a line that was skipped.
 */
export function lessonStream({ label, style, options, qb = null, verified, source, facts, log = () => {}, id = '' }) {
  const boards = qb ? [qb.board] : [];
  const out = { boards, plan: null, push };
  let held = null, depth = 0; // a writer that pretty-prints its JSON: the lines of one object, until it closes
  const read = (text) => {
    try { return JSON.parse(text); } catch {}
    const closed = closeLists(text);
    if (closed) try { return JSON.parse(closed); } catch {}
    return parseJsonAnswer(text);
  };
  function push(line) {
    if (held !== null || line.trim() === '{') { // one object over many lines: kept until it closes
      held = held === null ? line : `${held}\n${line}`;
      depth += depthOf(line);
      if (depth > 0) return [];
      const text = held;
      held = null; depth = 0;
      return whole(text);
    }
    let obj;
    try { obj = read(line); } catch (e) { log(`${id}: a line that is not JSON was skipped: ${e.message}`); return []; }
    return take(obj);
  }
  /** A whole plan in one piece (one object with "boards"): its header, then each board, as if they had been lines. */
  function whole(text) {
    let obj;
    try { obj = read(text); } catch (e) { log(`${id}: a JSON object over several lines was skipped: ${e.message}`); return []; }
    if (!Array.isArray(obj.boards)) return take(obj);
    const { boards: list, ...header } = obj;
    log(`${id}: the writer wrote one JSON object, not lines: ${list.length} boards`);
    return [...take(header), ...list.flatMap((b) => (b && typeof b === 'object' ? take(b) : []))];
  }
  function take(obj) {
    const events = [];
    if (!out.plan) { // the header (the first line), or a writer that went straight to the boards
      const header = { version: 1, label, topic: '', key_sentence: '', answer: { text: '' }, ...(obj.role ? {} : obj), style, options };
      delete header.boards;
      header.colors = { ...(header.colors || {}), ...(qb?.colors || {}) }; // the question board's colours keep their meaning
      if (verified.option) header.answer = { ...header.answer, option: verified.option }; // the computed answer wins
      const h = validateHeader(header);
      if (!h.ok) log(`${id}: header problems: ${formatReport(h)}`);
      out.plan = { ...header, source, facts, boards };
      events.push({ header: true });
      if (!obj.role) return events;
    }
    if (!obj.role || !Array.isArray(obj.beats)) { log(`${id}: a line that is not a board was skipped`); return events; }
    if (qb && obj.role === 'question') { log(`${id}: the question board again was skipped (it is playing already)`); return events; }
    const fixes = prepareBoard(out.plan, obj);
    events.push({ board: boards.push(obj) - 1, fixes });
    return events;
  }
  /** The end of the stream: an object still open is read as it is. */
  out.end = () => { if (held === null) return []; const text = held; held = null; return whole(text); };
  return out;
}

export async function liveLesson({ q, constants, files = [], style = 'teach', options = {}, lesson, label, llm, solverLlm = llm, boardLlm = llm,
  cacheDir, sharedDir = null, outDir, maxBoardRepairs = 2, parallel = 3, check = null, log = console.log }) {
  const ai = join(outDir, 'ai');
  mkdirSync(ai, { recursive: true });
  const t0 = Date.now(), tts0 = { ...ttsUsage };
  const since = () => +((Date.now() - t0) / 1000).toFixed(1);
  const summary = { id: q.id, style, options, llm, solverLlm, boardLlm, calls: [], started: new Date().toISOString(), timeline: {}, boards: [] };
  const saveSummary = () => writeFileSync(join(ai, 'live-summary.json'), JSON.stringify(summary, null, 1));
  const mark = (what) => { summary.timeline[what] ??= since(); log(`${q.id}: ${what} at ${since()} s`); };
  const record = (stage, n, model, r) => {
    summary.calls.push({ stage, n, model, ...r.usage, ms: r.ms, firstMs: r.firstMs, finish: r.finish });
    log(`${q.id}: ${stage} call ${n}: ${r.usage.input ?? '?'} in (${r.usage.cached ?? 0} cached), ${r.usage.output ?? '?'} out, ${r.usage.thinking ?? 0} thinking, ${(r.ms / 1000).toFixed(1)} s, ${dollars(r.usage.cost)}`);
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
      segs[k] = await buildSegment(lesson, scene, k, outDir, { log, align: (f, t) => align.align(f, t), keepPcm: true });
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
    const solving = generate({ q, constants, llm, solverLlm, files, cacheDir, sharedDir, solveOnly: true, outDir, log });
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
    const twin = practiceProblem(sol.solved, style, options);
    if (twin) source.twin = twin; // its givens are numbers the lesson may show

    // 3. The rest of the lesson, streamed board by board.
    const { system, prompt } = plannerRequest({ q: sol.q, solved: sol.solved, facts: sol.facts, verified, style, options, qb });
    writeFileSync(join(ai, 'planner-1.prompt.txt'), `${system}\n\n--- user\n${prompt}`);
    const writer = lessonStream({ label, style, options, qb, verified, source, facts: sol.facts, log, id: q.id });
    const { boards } = writer;
    // What every board check sees: the header, and the derived values of the boards accepted so far (a dropped board's
    // never count, so the finished lesson knows every value its boards show).
    const accepted = qb ? [qb.board] : [];
    const contextOf = () => lessonContext({ ...plan, boards: accepted });
    let ctx = null, written = '';
    const settle = (bi) => {
      const { report, fixes } = settleBoard(plan, bi, ctx, verified);
      if (fixes.length) (summary.fixed ||= []).push(...fixes);
      return report;
    };
    const acceptBoard = async (bi) => {
      let r = settle(bi);
      const seen = written, history = []; // the conversation as it was when this board arrived
      for (let attempt = 1; attempt <= maxBoardRepairs && r.errors.length; attempt++) {
        log(`${q.id}: board ${bi + 1} has ${r.errors.length} error(s), repairing it on its own`);
        const req = repairRequest({ system, prompt, written: seen, history, bi, title: boards[bi].title, report: formatReport(r) });
        const text = await call('board-repair', llm, req.system, req.messages, { json: true, maxTokens: 16384, effort: EFFORT.planner[style] ?? EFFORT.planner.teach });
        history.push(req.messages.at(-1), { role: 'assistant', content: text });
        try {
          const fixed = parseJsonAnswer(text);
          fixed.role = boards[bi].role; // a repair fixes the board; it does not make it another kind of board
          const fixes = prepareBoard(plan, fixed);
          if (fixes.length) (summary.normalized ||= []).push(...fixes);
          if (fixes.some((f) => f.startsWith('colors.'))) ctx = contextOf(); // a colour it declared is in the key now
          boards[bi] = fixed;
        } catch (e) { log(`${q.id}: board ${bi + 1} repair was not JSON: ${e.message}`); }
        r = settle(bi);
      }
      writeFileSync(join(ai, `board-${bi + 1}.report.txt`), formatReport(r));
      if (!r.errors.length) {
        accepted[bi] = boards[bi];
        if (boards[bi].derived?.length) ctx = contextOf();
        return { board: boards[bi], held: r.held };
      }
      log(`${q.id}: board ${bi + 1} dropped: ${r.errors[0].path}: ${r.errors[0].message}`);
      (summary.dropped ||= []).push({ bi, title: boards[bi].title, errors: r.errors });
      return null;
    };
    const handle = (ev) => {
      if (ev.header) {
        plan = writer.plan;
        ctx = contextOf();
        publish(); // the tutor can join now
        mark('lesson header written');
        return;
      }
      if (ev.fixes.length) (summary.normalized ||= []).push(...ev.fixes);
      if (ev.fixes.some((f) => f.startsWith('colors.'))) ctx = contextOf(); // a colour the board declared is in the key now
      if (ev.board === (qb ? 1 : 0)) mark('first lesson board written');
      place(ev.board, acceptBoard(ev.board));
    };
    const onLine = (line) => {
      written += `${line}\n`;
      writer.push(line).forEach(handle);
    };
    const split = lineSplitter();
    // A stream cannot be asked again with more room, so it gets the retry's room (twice the stage cap) up front.
    const r = await stream(llm, { stage: 'planner', system, messages: [{ role: 'user', content: prompt }],
      maxTokens: 2 * (MAX_TOKENS.planner[style] ?? MAX_TOKENS.planner.teach), effort: EFFORT.planner[style] ?? EFFORT.planner.teach, log },
      (d) => split.push(d).forEach(onLine));
    split.end().forEach(onLine);
    for (const ev of writer.end()) handle(ev);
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
    // By now the student has watched these boards, each checked on its own (numbers traced, answer verified). What only
    // the whole lesson shows splits two ways: a wrong or missing answer still fails it; its shape (a dropped "spot"
    // board, the number of steps or pauses, how often the key sentence is said) is kept as a warning, so a correct lesson
    // that is a board short is not thrown away after it played.
    const blocking = report.errors.filter(isBlocking), shape = report.errors.filter((e) => !isBlocking(e));
    summary.lesson = { errors: blocking, shape, warnings: report.warnings.length, stats: report.stats };
    if (shape.length) log(`${q.id}: kept with ${shape.length} shape problem(s): ${shape.map((e) => e.message).join('; ')}`);
    if (blocking.length) throw new Error(formatReport({ errors: blocking, warnings: [] }));
    const tl = joinSegments(lesson, { label, topic: plan.topic }, segs, outDir);
    Object.assign(status, { status: 'done', total: segs.length });
    publish();
    mark('done');
    if (check) summary.check = await check(outDir, tl);
    summary.finished = new Date().toISOString();
    summary.totals = totals(summary.calls);
    // What the narration cost (clips taken from the cache are free), and the whole lesson.
    summary.tts = Object.fromEntries(Object.keys(ttsUsage).map((k) => [k, +(ttsUsage[k] - tts0[k]).toFixed(k === 'cost' ? 5 : 1)]));
    summary.cost = { model: summary.totals.cost, tts: summary.tts.cost,
      total: summary.totals.cost == null ? null : +(summary.totals.cost + summary.tts.cost).toFixed(5) };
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
    dropSegmentAudio(outDir); // joined already, or never will be: what was published plays from its AAC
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
        normalize(draft); // the harness's own fixes, as on every other board
        let r = validateBoard(draft, 0);
        if (renameFields(draft, r).length) r = validateBoard(draft, 0);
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
