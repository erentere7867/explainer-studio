// A lesson that plays while it is being written:
//   1. the question board is compiled deterministically from the question (question-board.mjs; no model call),
//      narrated and published at once;
//   2. meanwhile the question is solved with code and the answer verified (solve.mjs);
//   3. the lesson writer streams the rest as JSON Lines (a header, then one board per line), thinking off, from an
//      outline the harness built (lessonOutline); each board gets the harness's own fixes (engine/plan/fix.mjs), is
//      checked on its own as it arrives (validateBoard), repaired on its own if it still fails (one small call with
//      that board alone), narrated (one TTS request per board), timed and published as the next segment of the page;
//   4. a required board the writer left out, or one that had to be dropped, is written by the harness with the same
//      small call, in its place, so a lesson that played is never failed for its shape;
//   5. at the end the lesson-wide checks run (template, pauses, key sentence, length: warnings, except a missing or
//      wrong answer), the segments are joined into the usual page (board check, thumbnails, MP4) and the plan is saved.
// Files in outDir: live.html (the page), live.json (the boards that are ready, read by the page), seg/<k>.* (each
// board), ai/plan.json (the lesson so far, read by the tutor), ai/live-summary.json (calls, tokens, timings). Progress
// goes out as typed events (engine/events.mjs: stage, board, solved, cost, done, failed) next to the log lines.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { emit } from '../events.mjs';
import { buildSegment, dropSegmentAudio, joinSegments, livePage } from '../build.mjs';
import { ttsUsage } from '../tts.mjs';
import { compileBoard } from '../plan/compile.mjs';
import { effectiveStyle } from '../plan/schema.mjs';
import { formatReport, isBlockingLessonError, isBoardWarning, isUntraced, lessonContext, liveBoardReport, validateBoard, validateHeader, validateLesson } from '../plan/validate.mjs';
import { coerceBoardText } from '../plan/coerce-text.mjs';
import { closeLists, normalize, settleBoard, speakSymbols } from '../plan/fix.mjs';
import { readJsonSafe, readJsonSafeSync, writeAtomicSync } from '../shared/fs.mjs';
import { questionBoard } from './question-board.mjs';
import { BOARD_SYSTEM, boardRepairPrompt, boardWritePrompt, lessonOutline, plannerPrompt, plannerSystem } from './prompts.mjs';
import { dollars, totals } from './prices.mjs';
import { capHit, complete, mergeUsage, parseJsonAnswer, stream } from './provider.mjs';
import { solve } from './solve.mjs';
import { designText, designTopic, topicOutline, topicPrompt } from './topic.mjs';

export const MAX_TOKENS = { planner: { quick: 4096, explain: 8192, teach: 16384, topic: 12288 }, board: 4096 };
export const EFFORT = { planner: { quick: 'none', explain: 'none', teach: 'none', topic: 'none' } };

/** JSON-stage model caller with prompt/response logging and automatic 2x maxTokens retry on cap hit. */
export async function callStage({ qid, ai, stage, model, system, messages, opts = {}, count, onRecord, log = console.log }) {
  const n = (count[stage] = (count[stage] || 0) + 1);
  writeFileSync(join(ai, `${stage}-${n}.prompt.txt`), `${system}\n\n${messages.map((m) => `--- ${m.role}\n${m.content}`).join('\n\n')}`);
  log(`${qid}: ${stage} call ${n} (${model})...`);
  const capped = (finish) => Boolean(capHit(finish) && opts.maxTokens);
  let r = await complete(model, { stage, system, messages, json: true, log, ...opts, retry: stage !== 'board-repair' })
    .catch((e) => { if (capped(e.finish)) return { finish: e.finish, empty: true }; throw e; });
  if (capped(r.finish)) {
    if (stage === 'board-repair') throw new Error(`${qid}: ${stage} capped, not using a cut answer`);
    log(`${qid}: ${stage} call ${n} hit its ${opts.maxTokens}-token cap${r.empty ? ' with no answer' : ''}, asking again with ${opts.maxTokens * 2}`);
    const first = r;
    r = mergeUsage(await complete(model, { stage, system, messages, json: true, log, ...opts, maxTokens: opts.maxTokens * 2 }), first);
    if (capped(r.finish)) throw new Error(`${qid}: ${stage} capped twice, not using a cut answer`);
  }
  writeFileSync(join(ai, `${stage}-${n}.txt`), r.text);
  onRecord?.(stage, n, model, r);
  return r;
}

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
 * verified one (the harness has written a missing answer board by then, so this is one it could not write). The rest
 * (the template's order and counts, pauses, the key sentence) is the lesson's shape: kept, and reported. */
export const isBlocking = isBlockingLessonError;
const CUE_CODES = new Set(['UNKNOWN_ID', 'UNKNOWN_PART', 'NO_PARTS', 'REVEAL_NEEDS_PART', 'OPTION_CUE_INVALID']);
const isLooseCue = (e) => e.code === 'AT_NOT_IN_SAY' || (CUE_CODES.has(e.code) && e.code !== 'OPTION_CUE_INVALID' && /\.cues\[\d+\]/.test(e.path));

/** The required boards missing before a board of role `next` (all of them when next is null): the style's required
 * roles ranked before it that were not placed often enough, in the template's order. */
export function missingRoles(placed, style, options = {}, next = null) {
  const st = effectiveStyle(style, options);
  if (next && !st.ranks[next]) return []; // a role the style does not have: the lesson check reports it
  const before = next ? st.ranks[next][0] : Infinity;
  return Object.keys(st.required).filter((r) => st.ranks[r][1] < before && placed.filter((x) => x === r).length < st.required[r])
    .sort((a, b) => st.ranks[a][0] - st.ranks[b][0]);
}

/** What a board the harness writes itself must do, beyond its role (boardWritePrompt's note). */
function writeNote(role, { verified, entry, label }) {
  if (entry?.note) return `What the lesson's design puts on it: ${entry.note}`;
  if (role === 'answer') return verified?.option ? `Show the options (an "options" block, id "o", the options exactly as given) and pick option ${verified.option} with an "answer" cue; one sense check; the likely trap.`
    : 'Show the computed answer in an answer box (no options block); one sense check; the likely trap.';
  if (role === 'step') return entry?.answers ? `It answers: ${entry.answers}` : '';
  if (role === 'question') return `Start "${label}." and read the question itself in full; show it as text and the options in an "options" block (id "o"), not read out.`;
  if (role === 'recap') return 'Two or three questions, one pause of 6 s, short answers, and the key sentence word for word.';
  return '';
}

/** The fixes the harness makes itself on every board as it arrives, as on whole lessons (engine/plan/fix.mjs): symbols
 * and formulas the voice would misread given a spoken form, markup and stage directions dropped from the narration, box
 * headings, maths markup put in maths, colours declared. What the board's check then finds is fixed by settleBoard. */
export function prepareBoard(plan, board) {
  const coerced = coerceBoardText(board);
  if (!Array.isArray(board.beats) || board.beats.some((beat) => !beat || typeof beat !== 'object' ||
      (beat.show != null && !Array.isArray(beat.show)) || (beat.cues != null && !Array.isArray(beat.cues)))) return coerced;
  const derived = [...(plan.derived || []), ...(plan.boards || []).flatMap((b) => (b && b !== board ? b.derived || [] : []))];
  return [...coerced, ...speakSymbols({ boards: [board] }), ...normalize({ facts: plan.facts, computed: plan.computed, derived, boards: [board], colors: plan.colors }, { preserve: true })];
}

/** The planner's request for a streamed lesson: the style's fixed system prompt, and the lesson's own text. */
export function plannerRequest({ q, solved, facts, verified, style, options = {}, qb = null, corrected = null }) {
  return { system: plannerSystem(style), prompt: plannerPrompt(q, solved, facts, verified, style, options, { stream: { qboard: qb?.board ?? null, colors: qb?.colors ?? {}, corrected } }) };
}

/** A board's repair request: the one-board system prompt (fixed, cached), the lesson's brief, the board and what is
 * still wrong with it. No conversation: about 2–3k tokens, where resending the planner's prompt and stream was 10–19k. */
export function repairRequest({ plan, bi, report, style, options, next }) {
  return { system: BOARD_SYSTEM, messages: [{ role: 'user', content: boardRepairPrompt(plan, bi, formatReport({ errors: report.errors, warnings: [] }), { style, options, next }) }] };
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
 * the harness's own fixes (prepareBoard). No model calls: the live lesson checks and repairs each board. push(line) returns what the line was:
 * [{ header: true }] and/or [{ board: bi, fixes }] (bi: the board's index in the plan), or [] for a line that was skipped.
 */
export function lessonStream({ label, style, options, qb = null, verified, source, facts, computed = {}, concepts = null, log = () => {}, id = '' }) {
  const boards = qb ? [qb.board] : [];
  const out = { boards, plan: null, push, pushDelta, taken: 0, skip: 0, cut: false };
  let held = null, heldDepth = 0; // push(line) compatibility for a writer that pretty-prints its JSON across lines
  let scanInStr = false, scanEsc = false, depth = 0, buf = '';
  let inBoards = false, boardDepth = 0, boardBuf = '', streamedOuter = false;
  let firstLine = '', jsonLines = false, lineStart = true, candidate = null;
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
      if (firstLine !== null) {
        if (ch !== '\n') firstLine += ch;
        else if (firstLine.trim() && !/^```(?:jsonl?)?$/i.test(firstLine.trim())) {
          try {
            const hdr = JSON.parse(firstLine);
            jsonLines = Boolean(out.plan && hdr && !hdr.role && !Object.hasOwn(hdr, 'boards'));
          } catch {}
          firstLine = null;
        } else firstLine = '';
      }
      if (jsonLines && lineStart && ch === '{' && depth > 0 && !scanInStr) {
        // Do not split off an object where the preceding JSON can legally contain one.
        const prev = buf.trimEnd().at(-1);
        if (prev && !'[:,'.includes(prev)) candidate = { offset: buf.length, depth };
      }
      if (ch === '\n') lineStart = true;
      else if (ch !== ' ' && ch !== '\t' && ch !== '\r') lineStart = false;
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
      else if (ch === '}') {
        depth--;
        if (candidate && depth === candidate.depth) {
          const text = buf.slice(candidate.offset);
          candidate = null;
          let board;
          try { board = read(text); } catch {}
          if (typeof board?.role === 'string' && typeof board.title === 'string' && Array.isArray(board.beats)) {
            depth = 0;
            buf = '';
            log(`${id}: an incomplete JSON Lines record was skipped`);
            events.push(...take(board));
            continue;
          }
        }
        if (depth === 0) {
          const text = buf; buf = '';
          if (!streamedOuter) events.push(...whole(text));
          streamedOuter = false;
        }
      } else if (ch === '[' && depth === 1 && !jsonLines && !streamedOuter && /,?\s*"boards"\s*:\s*\[$/.test(buf)) {
        try {
          const hdr = read(`${buf.replace(/,?\s*"boards"\s*:\s*\[$/, '')}}`);
          if (hdr && typeof hdr === 'object' && !hdr.role) {
            inBoards = true; boardDepth = 0; boardBuf = ''; streamedOuter = true; buf = '';
            firstLine = null;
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
    if (!out.plan) { // the header (the first line), or a writer that went straight to the boards
      const header = { version: 1, topic: '', key_sentence: '', answer: { text: '' }, ...(obj.role ? {} : obj), ...(label && { label }), style, options };
      delete header.boards;
      header.colors = { ...(header.colors || {}), ...(qb?.colors || {}) }; // the question board's colours keep their meaning
      if (verified.option) header.answer = { ...header.answer, option: verified.option }; // the computed answer wins
      if (concepts?.length) header.concepts = concepts; // the reader's, when it named them
      else if (Array.isArray(header.concepts)) header.concepts = header.concepts.map((c) => String(c).toLowerCase().trim()).filter(Boolean).slice(0, 5);
      const h = validateHeader(header);
      if (!h.ok) log(`${id}: header problems: ${formatReport(h)}`);
      if (Array.isArray(header.derived)) {
        header.derived = header.derived.filter((d) => d && typeof d === 'object' && !Array.isArray(d));
      }
      out.plan = { ...header, source, facts, ...(computed && Object.keys(computed).length ? { computed } : {}), boards };
      events.push({ header: true });
      if (!obj.role) return events;
    }
    if (!obj.role || !Array.isArray(obj.beats)) { log(`${id}: a line that is not a board was skipped`); return events; }
    if (qb && obj.role === 'question') { log(`${id}: the question board again was skipped (it is playing already)`); return events; }
    if (out.skip > 0) { out.skip--; return events; } // a second stream: the boards the first one already gave
    out.taken++;
    const fixes = prepareBoard(out.plan, obj);
    events.push({ board: boards.push(obj) - 1, fixes });
    return events;
  }
  /** The end of the stream: an object still open is incomplete, whatever bracket repair could make of it. */
  out.end = () => {
    if (held === null && depth === 0 && boardDepth === 0) return [];
    held = null; heldDepth = 0; depth = 0; boardDepth = 0; inBoards = false; buf = ''; boardBuf = ''; streamedOuter = false; candidate = null;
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
  const call = async (stage, model, system, messages, opts = {}) => (await callStage({
    qid: q.id, ai, stage, model, system, messages, opts, count, log, onRecord: record,
  })).text;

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
  // Boards are accepted (checked, maybe repaired) in parallel, but each waits for the one before it to be placed.
  // Placing is also where the lesson is completed: once the writer is running (writeMissing), a required board that
  // should have come before this one, or a dropped one that must be there, is written by the harness first, so the
  // student never meets a gap and a lesson that played is never failed for its shape.
  let order = Promise.resolve(), writeMissing = null;
  const placed = []; // the roles of the boards placed, in order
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
      // A topic lesson: designed, the design read again for wrong statements, and its worked example solved with code.
      emit('stage', { stage: 'designing', label: 'Planning the lesson' });
      const d = await designTopic({ topic, learner, log, id: q.id,
        call: (stage, system, prompt, opts) => call(stage, llm, system, [{ role: 'user', content: prompt }], { json: true, ...opts }),
        solveExample: async (text, again) => {
          emit('stage', { stage: 'solving', label: 'Checking the example' });
          // Only the example the lesson teaches stays in this upload's solutions (the tutor reads the one it finds).
          if (again && cacheDir && existsSync(cacheDir)) for (const f of readdirSync(cacheDir)) if (f.startsWith(`${q.id}-`) && f.endsWith('.json')) rmSync(join(cacheDir, f), { force: true });
          if (!text) return null; // the corrected example is not a calculation
          // A corrected example is solved afresh: sharing by near-identical wording would hand it the discarded one's answer.
          return solve({ q: { id: q.id, text, options: [] }, ...solveArgs, ...(again && { sharedDir: null }) }); } });
      design = d.design;
      summary.design = { title: design.title, problems: d.problems };
      writeFileSync(join(ai, 'design.json'), JSON.stringify(design, null, 1));
      mark('designed');
      sol = d.sol || { q: { id: q.id, text: '', options: [] }, solved: {}, run: { facts: {} }, verified: { option: null }, summary: {}, calls: [] };
      label = design.title;
      q = { ...q, concepts: design.concepts.length ? design.concepts : q.concepts };
    } else {
      // 1. The question board and 2. the solution, at the same time.
      emit('stage', { stage: 'solving', label: 'Solving it with code' });
      const solving = solve({ q, ...solveArgs });
      solving.catch(() => {}); // awaited below
      // The question board: compiled deterministically without a model call; if uncompilable, the writer writes it.
      qb = questionBoard(q, { style, options, label });
      if (qb) { log(`${q.id}: question board compiled deterministically (no model call)`); mark('question board written'); place(0, qb, 'question'); }
      sol = await solving;
    }
    mark('solved');
    summary.solver = sol.summary.solver;
    summary.calls.push(...sol.calls); // solve.mjs emitted their cost events, and the solved event, as they happened
    if (sol.summary.corrected) summary.corrected = sol.summary.corrected;
    const verified = sol.verified;
    if (q.key && verified.option !== q.key) throw new Error(`solver answered ${verified.option}, key says ${q.key}; no lesson written`);
    source.text = design ? designText(design) : sol.q.text;
    source.options = sol.q.options || [];

    // 3. The rest of the lesson, streamed board by board.
    // learner: the student's profile, for this prompt only (the plan, shared by students, never keeps it).
    const facts = sol.run.facts, computed = sol.run.computed || {};
    const { system, prompt } = design
      ? { system: plannerSystem(style), prompt: topicPrompt(design, facts, verified, style, learner ? { ...options, learner } : options) }
      : plannerRequest({ q: sol.q, solved: sol.solved, facts, verified, style, options: learner ? { ...options, learner } : options,
        qb, corrected: qb && sol.summary.corrected });
    writeFileSync(join(ai, 'planner-1.prompt.txt'), `${system}\n\n--- user\n${prompt}`);
    emit('stage', { stage: 'writing', label: 'Writing the lesson' });
    const writer = lessonStream({ label, style, options, qb, verified, source, facts, computed, concepts: q.concepts, log, id: q.id });
    const { boards } = writer;
    const originalTitle = [];
    const stepOrdOf = [];
    let seenSteps = 0;
    // What every board check sees: the header, and the derived values of the boards accepted so far (a dropped board's
    // never count, so the finished lesson knows every value its boards show).
    const accepted = qb ? [qb.board] : [];
    const settled = [];
    const contextOf = () => lessonContext({ ...plan, boards: accepted });
    let ctx = null;
    const settle = (bi) => {
      const { report, fixes, cueChanges } = settleBoard(plan, bi, ctx, verified, {
        streaming: true, acceptedBoards: accepted, preserve: true, cueRecovery: true,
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
        if (earlier.length) {
          await Promise.allSettled(earlier);
          ctx = contextOf();
          r = settle(bi);
        }
      }
      r = liveBoardReport(r);
      // A cue that points at nothing is the harness's to fix (retargeted, or taken out): the board is right without it.
      const settleCues = () => {
        const { report, fixes } = settleBoard(plan, bi, ctx, verified, { streaming: true, acceptedBoards: accepted });
        if (fixes.length) (summary.fixed ||= []).push(...fixes);
        return liveBoardReport(report);
      };
      // A cue that points at something this board does not have, or is timed on words the voice does not say, needs no model call.
      if (r.errors.length && r.errors.every(isLooseCue)) r = settleCues();
      for (let attempt = 1; attempt <= maxBoardRepairs && r.errors.length; attempt++) {
        log(`${q.id}: board ${bi + 1} has ${r.errors.length} error(s), repairing it on its own: ${r.errors.slice(0, 4).map((e) => `[${e.code || ''}] ${e.path.replace(/^boards\[\d+\]\.?/, '')}: ${e.message}`.slice(0, 160)).join(' ; ')}`);
        const req = repairRequest({ plan, bi, report: r, style, options });
        let text;
        try { text = await call('board-repair', llm, req.system, req.messages, { json: true, maxTokens: MAX_TOKENS.board, effort: 'none' }); }
        catch (e) { if (e.needResponse) throw e; log(`${q.id}: board ${bi + 1} repair failed: ${e.message}`); break; } // dropped (and written again if needed)
        try {
          const fixed = parseJsonAnswer(text);
          fixed.role = boards[bi].role; // a repair fixes the board; it does not make it another kind of board
          if (!fixed.title || boards[bi].role === 'step') fixed.title = originalTitle[bi] || boards[bi].title;
          const fixes = prepareBoard(plan, fixed);
          if (fixes.length) (summary.normalized ||= []).push(...fixes);
          if (fixes.some((f) => f.startsWith('colors.'))) ctx = contextOf(); // a colour it declared is in the key now
          boards[bi] = fixed;
        } catch (e) { log(`${q.id}: board ${bi + 1} repair was not JSON: ${e.message}`); }
        if (boards[bi]?.pause > 0) await Promise.allSettled(settled.slice(0, bi));
        r = liveBoardReport(settle(bi));
      }
      if (r.errors.length) r = settleCues(); // before a board is dropped: what the harness can still put right itself
      writeFileSync(join(ai, `board-${bi + 1}.report.txt`), formatReport(r));
      for (const w of r.warnings) log(`${q.id}: board ${bi + 1} warning: ${w.path}: ${w.message}`);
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
      originalTitle[ev.board] = boards[ev.board]?.title || '';
      if (boards[ev.board]?.role === 'step') stepOrdOf[ev.board] = seenSteps++;
      const acc = acceptBoard(ev.board);
      settled[ev.board] = acc;
      place(ev.board, acc, boards[ev.board].role);
    };
    // The completion guarantee: a board the lesson needs, written on its own (BOARD_SYSTEM, thinking off) where it goes,
    // then checked, fixed and repaired like any other. `instead`: the dropped board it replaces.
    const outline = design ? topicOutline(design) : lessonOutline(style, options, sol.solved, { label });
    const stepEntries = outline.filter((e) => e.role === 'step');
    writeMissing = async (role, title, next, instead) => {
      if (!plan) return;
      const entry = (instead !== undefined
        ? (role === 'step' && stepOrdOf[instead] !== undefined ? stepEntries[stepOrdOf[instead]] : outline.find((e) => e.role === role))
        : outline.find((e) => e.role === role && !e.optional)) || {};
      const origName = instead !== undefined ? (originalTitle[instead] || boards[instead]?.title) : null;
      const name = title || origName || entry.title?.replace(' · …', ` · ${(entry.answers || '').split(' Then:')[0]}`) || role;
      const view = { ...plan, boards: shown.slice() }; // the boards placed so far, in their order
      log(`${q.id}: writing the missing ${role} board ("${name}")`);
      // A topic lesson is its template: a board it needs is tried again, told what was wrong with the last try.
      let a, bi, board, wrong = '';
      for (let attempt = 1; attempt <= (design ? 3 : 1) && !a; attempt++) {
        try {
          const text = await call('board-write', llm, BOARD_SYSTEM, [{ role: 'user', content: boardWritePrompt(view, view.boards.length,
            { role, title: name, style, options, next, note: writeNote(role, { verified, entry, label }) + wrong }) }], { json: true, maxTokens: MAX_TOKENS.board, effort: 'none' });
          board = parseJsonAnswer(text);
        } catch (e) { if (e.needResponse) throw e; log(`${q.id}: the ${role} board could not be written: ${e.message}`); return; } // agent: wait for it
        if (!board || !Array.isArray(board.beats)) { log(`${q.id}: the ${role} board written was not a board`); return; }
        Object.assign(board, { role, title: instead !== undefined ? (origName || board.title || name) : (board.title || name) });
        const fixes = prepareBoard(plan, board);
        if (fixes.length) (summary.normalized ||= []).push(...fixes);
        bi = boards.push(board) - 1;
        a = await acceptBoard(bi);
        if (!a) wrong = `\nThe last attempt at this board was thrown away for: ${summary.dropped.at(-1).errors.slice(0, 4).map((e) => e.message).join('; ')}. Write a simpler board: at most six blocks, at most one drawing, every id used once.`;
      }
      if (!a) return;
      (summary.written ||= []).push({ bi, role, title: board.title, ...(instead !== undefined && { instead }) });
      startBuild(a.board, bi, a.held);
      placed.push(role);
    };
    // A stream cannot be asked again with more room, so it gets the retry's room (twice the stage cap) up front.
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
    // A stream that stopped in the middle of a board (the connection, or the model) is asked once more; the boards it
    // already gave are playing and are passed over, so the rest is written as one lesson rather than board by board.
    if (writer.cut && plan) {
      log(`${q.id}: the lesson writer stopped mid-lesson after ${writer.taken} board(s); asking for the rest`);
      writer.cut = false; writer.skip = writer.taken;
      await write(2);
    }
    mark('lesson written');
    if (!plan) throw new Error('the lesson writer returned no lesson');
    emit('stage', { stage: 'recording', label: 'Recording the last boards' });
    // The required boards the writer never wrote (often the last ones), at the end, in the template's order.
    order = order.then(async () => { for (const r of missingRoles(placed, style, options)) await writeMissing(r); });
    await order;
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
    // A topic lesson short of a board it needs (no picture, no build) does not teach the topic: that fails it too.
    const blocks = (e) => isBlocking(e) || (Boolean(design) && /style needs (a|\d+) "/.test(e.message));
    const blocking = report.errors.filter(blocks), shape = report.errors.filter((e) => !blocks(e));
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
