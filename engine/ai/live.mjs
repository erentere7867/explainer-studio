// A lesson that plays while it is being written:
//   1. the question board is compiled deterministically from the question (question-board.mjs; no model call),
//      narrated and published at once;
//   2. meanwhile the question is solved with code and the answer verified (solve.mjs);
//   3. the lesson writer streams the rest as JSON Lines (a header, then one board per line), thinking off, from an
//      outline the harness built; boards are sanitized, validated, narrated and published as they arrive;
//   4. at the end the lesson-wide checks run (template, pauses, key sentence, length: warnings, except a missing or
//      wrong answer), the segments are joined into the usual page (board check, thumbnails, MP4) and the plan is saved.
// Files in outDir: live.html (the page), live.json (the boards that are ready, read by the page), seg/<k>.* (each
// board), ai/plan.json (the lesson so far, read by the tutor), ai/live-summary.json (calls, tokens, timings). Progress
// goes out as typed events (engine/events.mjs: stage, board, solved, cost, done, failed) next to the log lines.
import { mkdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { emit } from '../events.mjs';
import { buildSegment, dropSegmentAudio, joinSegments, livePage } from '../build.mjs';
import { ttsUsage } from '../tts.mjs';
import { compileBoard } from '../plan/compile.mjs';
import { formatReport, lessonContext, validateBoard, validateHeader, validateLesson } from '../plan/validate.mjs';
import { closeLists, normalize, speakSymbols } from '../plan/fix.mjs';
import { sanitizeBoard } from '../plan/sanitize.mjs';
import { readJsonSafe, readJsonSafeSync, writeAtomicSync } from '../shared/fs.mjs';
import { questionBoard } from './question-board.mjs';
import { plannerPrompt, plannerSystem } from './prompts.mjs';
import { dollars, totals } from './prices.mjs';
import { capHit, parseJsonAnswer, stream } from './provider.mjs';
import { solve } from './solve.mjs';

export const MAX_TOKENS = { planner: { quick: 4096, explain: 8192, teach: 16384 }, board: 4096 };
export const EFFORT = { planner: { quick: 'none', explain: 'none', teach: 'none' } };

/** At most n tasks at once; lower priority runs first (so Board k=0, 1, 2 never wait behind later boards on a single GPU). */
function limiter(n) {
  let running = 0;
  const queue = [];
  const next = () => {
    if (running >= n || !queue.length) return;
    queue.sort((a, b) => a.priority - b.priority);
    running++;
    queue.shift().run();
  };
  return (fn, priority = 0) => new Promise((ok, fail) => {
    queue.push({ priority, run: () => fn().then(ok, fail).finally(() => { running--; next(); }) });
    next();
  });
}

/** Computes initial wait and mid-lesson playback stalls (seconds) from a built lesson's board timings. */
export function computePlaybackStall(boards) {
  const list = (boards || []).filter(Boolean);
  if (!list.length) return { initial: 0, midLesson: 0, total: 0, gaps: [] };
  const initial = +(list[0].ready || 0);
  let cursor = initial + (list[0].dur || 0);
  let midLesson = 0;
  const gaps = [];
  for (let k = 1; k < list.length; k++) {
    const r = list[k].ready ?? cursor;
    const wait = Math.max(0, r - cursor);
    if (wait > 0.05) {
      gaps.push({ board: k + 1, role: list[k].role, wait: +wait.toFixed(1) });
      midLesson += wait;
    }
    cursor = Math.max(cursor, r) + (list[k].dur || 0);
  }
  return { initial: +initial.toFixed(1), midLesson: +midLesson.toFixed(1), total: +(initial + midLesson).toFixed(1), gaps };
}

/** The only lesson-wide errors that fail a streamed lesson after its boards were shown: the answer missing, or not the
 * verified one. The rest
 * (the template's order and counts, pauses, the key sentence) is the lesson's shape: kept, and reported. */
export const isBlocking = (e) => e.path === 'answer' || /needs (a|\d+) "answer"/.test(e.message);


/** The fixes the harness makes itself on every board as it arrives, as on whole lessons (engine/plan/fix.mjs): symbols
 * and formulas the voice would misread given a spoken form, markup and stage directions dropped from the narration, box
 * headings, maths markup put in maths, colours declared. */
export function prepareBoard(plan, board) {
  const derived = [...(plan.derived || []), ...(plan.boards || []).flatMap((b) => (b && b !== board ? b.derived || [] : []))];
  return [...speakSymbols({ boards: [board] }), ...normalize({ facts: plan.facts, computed: plan.computed, derived, boards: [board], colors: plan.colors })];
}

/** The planner's request for a streamed lesson: the style's fixed system prompt, and the lesson's own text. */
export function plannerRequest({ q, solved, facts, verified, style, options = {}, qb = null, corrected = null }) {
  return { system: plannerSystem(style), prompt: plannerPrompt(q, solved, facts, verified, style, options, { stream: { qboard: qb?.board ?? null, colors: qb?.colors ?? {}, corrected } }) };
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
 * the caller's preparation. push(line) returns what the line was:
 * [{ header: true }] and/or [{ board: bi, fixes }] (bi: the board's index in the plan), or [] for a line that was skipped.
 */
export function lessonStream({ label, style, options, qb = null, verified, source, facts, computed = {}, concepts = null, prepare = prepareBoard, log = () => {}, id = '' }) {
  const boards = qb ? [qb.board] : [];
  const out = { boards, plan: null, push, pushDelta };
  let held = null, heldDepth = 0; // push(line) compatibility for a writer that pretty-prints its JSON across lines
  let scanInStr = false, scanEsc = false, depth = 0, buf = '';
  let inBoards = false, boardDepth = 0, boardBuf = '', streamedOuter = false;
  const read = (text) => {
    try { return JSON.parse(text); } catch {}
    const closed = closeLists(text);
    if (closed) try { return JSON.parse(closed); } catch {}
    return parseJsonAnswer(text);
  };
  function push(line) {
    if (held !== null || line.trim() === '{') { // one object over many lines: kept until it closes
      held = held === null ? line : `${held}\n${line}`;
      heldDepth += depthOf(line);
      if (heldDepth > 0) return [];
      const text = held;
      held = null; heldDepth = 0;
      return whole(text);
    }
    let obj;
    try { obj = read(line); } catch (e) { log(`${id}: a line that is not JSON was skipped: ${e.message}`); return []; }
    return unpack(obj);
  }
  /** Incremental streaming scanner: emits header and each board the instant its closing brace arrives (both JSONL and single-object "boards":[...]). */
  function pushDelta(chunk) {
    const events = [];
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];
      const activeDepth = inBoards ? boardDepth : depth;
      if (activeDepth === 0) {
        if (ch === '{') {
          if (inBoards) { boardDepth = 1; boardBuf = '{'; }
          else { depth = 1; buf = '{'; streamedOuter = false; }
          scanInStr = false; scanEsc = false;
        } else if (inBoards && ch === ']') inBoards = false;
        continue;
      }
      if (inBoards) boardBuf += ch; else buf += ch;
      if (scanInStr) {
        if (scanEsc) scanEsc = false;
        else if (ch === '\\') scanEsc = true;
        else if (ch === '"') scanInStr = false;
        continue;
      }
      if (ch === '"') { scanInStr = true; continue; }
      if (inBoards) {
        if (ch === '{') boardDepth++;
        else if (ch === '}' && --boardDepth === 0) { const text = boardBuf; boardBuf = ''; events.push(...whole(text)); }
      } else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        const text = buf; buf = '';
        if (!streamedOuter) events.push(...whole(text));
        streamedOuter = false;
      } else if (ch === '[' && depth === 1 && !streamedOuter && /,?\s*"boards"\s*:\s*\[$/.test(buf)) {
        try {
          const hdr = read(`${buf.replace(/,?\s*"boards"\s*:\s*\[$/, '')}}`);
          if (hdr && typeof hdr === 'object' && !hdr.role) {
            inBoards = true; boardDepth = 0; boardBuf = ''; streamedOuter = true; buf = '';
            events.push(...take(hdr));
          }
        } catch {}
      }
    }
    return events;
  }
  /** A whole plan in one piece (one object with "boards"): its header, then each board, as if they had been lines. */
  function whole(text) {
    let obj;
    try { obj = read(text); } catch (e) { log(`${id}: a JSON object over several lines was skipped: ${e.message}`); return []; }
    return unpack(obj);
  }
  function unpack(obj) {
    if (!obj || typeof obj !== 'object' || !Array.isArray(obj.boards)) return take(obj);
    const { boards: list, ...header } = obj;
    log(`${id}: the writer wrote one JSON object, not lines: ${list.length} boards`);
    return [...take(header), ...list.flatMap((b) => (b && typeof b === 'object' ? take(b) : []))];
  }
  function take(obj) {
    const events = [];
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return events;
    if (!out.plan) { // the header (the first line), or a writer that went straight to the boards
      const header = { version: 1, topic: '', key_sentence: '', answer: { text: '' }, ...(obj.role ? {} : obj), ...(label && { label }), style, options };
      delete header.boards;
      header.colors = { ...(header.colors || {}), ...(qb?.colors || {}) }; // the question board's colours keep their meaning
      if (verified.option) header.answer = { ...header.answer, option: verified.option }; // the computed answer wins
      if (concepts?.length) header.concepts = concepts; // the reader's, when it named them
      else if (Array.isArray(header.concepts)) header.concepts = header.concepts.map((c) => String(c).toLowerCase().trim()).filter(Boolean).slice(0, 5);
      const h = validateHeader(header);
      if (!h.ok) log(`${id}: header problems: ${formatReport(h)}`);
      out.plan = { ...header, source, facts, ...(computed && Object.keys(computed).length ? { computed } : {}), boards };
      events.push({ header: true });
      if (!obj.role) return events;
    }
    if (!obj.role || !Array.isArray(obj.beats)) { log(`${id}: a line that is not a board was skipped`); return events; }
    if (qb && obj.role === 'question') { log(`${id}: the question board again was skipped (it is playing already)`); return events; }
    const fixes = prepare(out.plan, obj);
    events.push({ board: boards.push(obj) - 1, fixes });
    return events;
  }
  /** The end of the stream: an object still open is incomplete, whatever bracket repair could make of it. */
  out.end = () => {
    if (held === null && depth === 0 && boardDepth === 0) return [];
    held = null; heldDepth = 0; depth = 0; boardDepth = 0; inBoards = false; buf = ''; boardBuf = ''; streamedOuter = false;
    log(`${id}: an incomplete streamed object was skipped`);
    return [];
  };
  return out;
}

export async function liveLesson({ q, constants, files = [], style = 'teach', options = {}, learner = null, lesson, label, llm, solverLlm = llm,
  cacheDir, sharedDir = null, outDir, parallel = 3, check = null, log = console.log }) {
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
  // ── the feed: live.json keeps only lightweight metadata; segments live in seg/<k>.json (O(1) publish) ────────
  const segs = [], shown = [], meta = [];
  const status = { status: 'building', total: null, error: null };
  let plan = null, published = 0;
  const publish = () => {
    let n = 0;
    while (segs[n]) n++;
    writeAtomicSync(join(outDir, 'live.json'), JSON.stringify({ ...status, built: n }));
    if (plan) writeAtomicSync(join(ai, 'plan.json'), JSON.stringify({ ...plan, boards: shown.slice(0, n) }, null, 1));
    while (published < n) {
      const m = meta[published++];
      if (m) emit('board', { ...m, published: n, total: status.total });
    }
    return n;
  };
  writeFileSync(join(outDir, 'live.html'), livePage(lesson, { label, topic: '' }, 'live.json'));
  publish();

  // ── building: overlap 2 requests on Libra worker (GPU serializes via lock; HTTP/OGG/AAC run concurrently) ────
  const isSingleGpuWorker = /^libra/i.test(lesson?.voice?.model || '');
  const buildParallel = isSingleGpuWorker ? Math.max(1, Number(process.env.APP_TTS_PARALLEL) || 2) : parallel;
  const build = limiter(buildParallel);
  const building = [];
  let nextK = 0;
  function startBuild(board, bi, held) {
    const k = nextK++;
    shown[k] = board;
    const scene = compileBoard(board, bi, held);
    const task = build(async () => {
      segs[k] = await buildSegment(lesson, scene, k, outDir, { log, keepPcm: true });
      meta[k] = { k, role: board.role, title: board.title, dur: +segs[k].dur.toFixed(2) };
      const n = publish();
      if (k === 0) mark('first board playable');
      summary.boards[k] = { bi, role: board.role, title: board.title, dur: segs[k].dur, ready: since() };
      log(`${q.id}: board ${k + 1} ready (${board.role}, ${segs[k].dur.toFixed(1)} s); ${n} published`);
    }, k);
    task.catch(() => {}); // awaited with the others at the end, where a failure fails the lesson
    building.push(task);
  }

  const source = { text: q.text, options: q.options || [], constants: constants || '' };
  try {
    // 1. The question board and 2. the solution, at the same time.
    emit('stage', { stage: 'solving', label: 'Solving it with code' });
    const solving = solve({
      q, constants, files, llm: solverLlm, fallbackLlm: process.env.SOLVER_FALLBACK || null,
      tools: process.env.APP_SOLVER_TOOLS !== '0', cacheDir, sharedDir, outDir, log,
    });
    solving.catch(() => {}); // awaited below
    // The question board: compiled deterministically without a model call; if uncompilable, the writer writes it.
    const qb = questionBoard(q, { style, options, label });
    if (qb) { log(`${q.id}: question board compiled deterministically (no model call)`); mark('question board written'); startBuild(qb.board, 0, qb.held); }
    const sol = await solving;
    mark('solved');
    summary.solver = sol.summary.solver;
    summary.calls.push(...sol.calls); // solve.mjs emitted their cost events, and the solved event, as they happened
    if (sol.summary.corrected) summary.corrected = sol.summary.corrected;
    const verified = sol.verified;
    if (q.key && verified.option !== q.key) throw new Error(`solver answered ${verified.option}, key says ${q.key}; no lesson written`);
    source.text = sol.q.text;
    source.options = sol.q.options || [];

    // 3. The rest of the lesson, streamed board by board.
    // learner: the student's profile, for this prompt only (the plan, shared by students, never keeps it).
    const facts = sol.run.facts, computed = sol.run.computed || {};
    const { system, prompt } = plannerRequest({ q: sol.q, solved: sol.solved, facts, verified, style, options: learner ? { ...options, learner } : options,
      qb, corrected: qb && sol.summary.corrected });
    writeFileSync(join(ai, 'planner-1.prompt.txt'), `${system}\n\n--- user\n${prompt}`);
    emit('stage', { stage: 'writing', label: 'Writing the lesson' });
    const writer = lessonStream({ label, style, options, qb, verified, source, facts, computed, concepts: q.concepts, prepare: () => [], log, id: q.id });
    const { boards } = writer;
    const accepted = qb ? [qb.board] : [];
    let ctx;
    const handle = (ev) => {
      if (ev.header) {
        plan = writer.plan;
        ctx = lessonContext({ ...plan, boards: accepted });
        publish();
        mark('lesson header written');
        return;
      }
      const bi = ev.board, board = boards[bi];
      if (bi === (qb ? 1 : 0)) mark('first lesson board written');
      const answerCount = () => board.role === 'answer' ? board.beats.reduce((n, beat) => n +
        (Array.isArray(beat?.cues) ? beat.cues.filter((cue) => cue?.do === 'answer').length : 0), 0) : 0;
      const before = answerCount();
      const boardPlan = { ...plan, boards: accepted.slice() };
      boardPlan.boards[bi] = board;
      const r = sanitizeBoard(boardPlan, bi, ctx, {
        reportBoard: (p, i, context) => {
          const report = validateBoard(p, i, context);
          const warning = (e) => ['UNTRACED_NUMBER', 'UNTRACED_NUMBER_OVERFLOW', 'NARRATION_STYLE'].includes(e.code)
            || /^\d+ more numbers are not computed values$/.test(e.message);
          return { ...report, errors: report.errors.filter((e) => !warning(e)),
            warnings: [...report.warnings, ...report.errors.filter(warning)] };
        },
        warn: (path, message) => {
          (summary.sanitized ||= []).push({ bi, path, message });
          log(`${q.id}: board ${bi + 1} warning: ${path}: ${message}`);
        },
      });
      const after = r.errors.length ? 0 : answerCount();
      if (before > after) (summary.answerCueLoss ||= []).push({ bi, before, after });
      for (const w of r.warnings) log(`${q.id}: board ${bi + 1} warning: ${w.path}: ${w.message}`);
      writeFileSync(join(ai, `board-${bi + 1}.report.txt`), formatReport(r));
      if (r.errors.length) {
        log(`${q.id}: board ${bi + 1} dropped: ${r.errors[0].path}: ${r.errors[0].message}`);
        (summary.dropped ||= []).push({ bi, title: board.title, errors: r.errors });
        return;
      }
      accepted[bi] = board;
      if (board.derived?.length) ctx = lessonContext({ ...plan, boards: accepted });
      startBuild(board, bi, r.held);
    };
    // A stream cannot be asked again with more room, so it gets the retry's room (twice the stage cap) up front.
    const r = await stream(llm, { stage: 'planner', system, messages: [{ role: 'user', content: prompt }],
      maxTokens: 2 * (MAX_TOKENS.planner[style] ?? MAX_TOKENS.planner.teach), effort: EFFORT.planner[style] ?? EFFORT.planner.teach, log },
      (d) => writer.pushDelta(d).forEach(handle));
    writeFileSync(join(ai, 'planner-1.txt'), r.text);
    record('planner', 1, llm, r);
    if (capHit(r.finish)) throw new Error('the lesson writer hit its token cap; not publishing a cut lesson');
    for (const ev of writer.end()) handle(ev);
    mark('lesson written');
    if (!plan) throw new Error('the lesson writer returned no lesson');
    emit('stage', { stage: 'recording', label: 'Recording the last boards' });
    status.total = nextK; // every board is placed: the page and the events know how many there are
    publish();
    await Promise.all(building);
    mark('all boards built');
    emit('stage', { stage: 'checking', label: 'Checking the boards' });

    // 4. The lesson-wide checks on the boards that were shown, then the joined page.
    const final = { ...plan, boards: shown };
    const fctx = lessonContext(final);
    const report = validateLesson(final, final.boards.map((_, i) => validateBoard(final, i, fctx)), fctx);
    // By now the student has watched these boards, each checked on its own. What only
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
    // The board pictures (thumbnails, study sheets) come after the lesson is done: without them it is still done.
    if (check) {
      try { summary.check = await check(outDir, tl); } catch (e) { log(`${q.id}: the board check could not run: ${e.message.split('\n')[0]}`); }
    }
    summary.finished = new Date().toISOString();
    summary.totals = totals(summary.calls);
    // What the narration cost (clips taken from the cache are free), and the whole lesson.
    const clips = ttsUsage.clips - tts0.clips;
    summary.tts = Object.fromEntries(Object.keys(ttsUsage).map((k) => [k, k === 'cost'
      ? (clips ? (ttsUsage.cost == null || tts0.cost == null ? null : +(ttsUsage.cost - tts0.cost).toFixed(5)) : 0)
      : +(ttsUsage[k] - tts0[k]).toFixed(1)]));
    summary.cost = { model: summary.totals.cost, tts: summary.tts.cost,
      total: summary.totals.cost == null || summary.tts.cost == null ? null : +(summary.totals.cost + summary.tts.cost).toFixed(5) };
    summary.ttsChars = segs.reduce((a, s) => a + s.tl.subs.reduce((x, y) => x + y.text.length + 1, 0), 0);
    summary.stall = computePlaybackStall(summary.boards.filter(Boolean));
    saveSummary();
    emit('cost', { stage: 'tts', model: lesson.voice?.model ?? null, input: summary.ttsChars, cached: null, output: null, thinking: null,
      usd: summary.tts.cost, ms: null, seconds: summary.tts.seconds });
    emit('done', { boards: segs.length, seconds: +tl.dur.toFixed(1), usd: summary.cost.total, took: since(),
      firstBoard: summary.stall.initial, stall: summary.stall.midLesson });
    return { plan: final, summary, report };
  } catch (e) {
    if (e.solve) { summary.calls.push(...e.solve.calls); Object.assign(summary, e.solve.summary); }
    // What was published keeps playing; the page shows that the rest could not be made.
    await Promise.allSettled(building);
    let nBuilt = 0;
    while (segs[nBuilt]) nBuilt++;
    Object.assign(status, { status: 'failed', error: e.message, total: nBuilt });
    publish();
    summary.error = e.message;
    saveSummary();
    emit('failed', { error: e.message, published: status.total });
    throw e;
  } finally {
    dropSegmentAudio(outDir); // joined already, or never will be: what was published plays from its AAC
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
  const loaded = await Promise.all(segIndices(feed, from).map((k) => readJsonSafe(join(outDir, 'seg', `${k}.json`))));
  return { ...feed, segments: loaded.filter(Boolean) };
}
