#!/usr/bin/env node
// The writer's benchmark, free: real recorded lesson streams (ai/planner-1.txt of earlier runs) replayed through the
// live harness's own per-board path (lessonStream -> settleBoard), with no model call. For every lesson: the boards,
// the boards that would still need a repair call and why (by error class), the required boards the harness would write
// itself, the lesson-wide errors (blocking vs shape), and the size in tokens of the planner's request and of a repair.
//
//   node engine/ai/bench-writer.mjs [--corpus <dir>]... [--all-models] [--json <file>] [--verbose]
//
// The corpus defaults to out/ of this checkout ($WRITER_CORPUS to override): every <dir>/ai/planner-1.txt with its
// facts.json and summary.json (the solve) and live-summary.json (a streamed lesson) or summary.json (a whole plan).
// Only DeepSeek's lessons count unless --all-models. Tokens are estimated at 3.5 characters each: measured on 169
// recorded DeepSeek calls of these prompts (planner, question board, board repairs; 3.45–3.51).
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { lessonContext, validateBoard, validateLesson } from '../plan/validate.mjs';
import { settleBoard } from '../plan/fix.mjs';
import { verifyAnswer } from './pipeline.mjs';
import * as live from './live.mjs';
import { practiceProblem } from './prompts.mjs';

const ROOT = resolve(new URL('../..', import.meta.url).pathname);
const argv = process.argv.slice(2);
const many = (name) => argv.flatMap((a, i) => (a === `--${name}` ? [argv[i + 1]] : []));
const corpus = many('corpus').length ? many('corpus') : [process.env.WRITER_CORPUS || join(ROOT, 'out')];
const allModels = argv.includes('--all-models'), verbose = argv.includes('--verbose');
const CHARS_PER_TOKEN = 3.5;
const tokens = (s) => Math.round(s.length / CHARS_PER_TOKEN);
const requestTokens = ({ system, messages }) => tokens(system + messages.map((m) => m.content).join(''));
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
const exam = readJson(join(ROOT, 'evals', 'kim101e-2023-mt1.json'));

/** What a validator message is about, so repairs can be counted by cause. */
export function errorClass(e) {
  const m = `${e.path} ${e.message}`;
  const classes = [
    ['number', /is not a computed value|more numbers are not computed/], ['twin-options', /twin options/],
    ['cue-at', /"at": .* is not in this beat's narration/], ['cue-id', /no block, component or \{colour#id\|phrase\} with id/],
    ['cue-part', /has no part|has no parts|needs a component part|needs an option|has no option/],
    ['answer-cue', /answer cue picks|must pick the verified answer|"answer" cue/],
    ['narration-symbol', /narration contains ".*" outside/], ['narration-markup', /narration contains board markup/],
    ['stage-direction', /stage direction/], ['tex', /TeX error|is shown as typed|drawing labels are plain text/],
    ['colour', /colour key does not define/], ['derived', /^\S*derived|uses unknown name/], ['id', /id ".*" (is used twice|must be)/],
    ['schema', /unknown field|missing the required field|must be|must NOT|unknown block type|needs an id|cannot draw|figure can only|must have/],
  ];
  return classes.find(([, re]) => re.test(m))?.[0] ?? 'other';
}

/** What a harness fix (fix.mjs) was about, so fixes can be counted by kind. */
export function fixClass(f) {
  const kinds = [['formula-spoken', /formulas spoken/], ['narration-markup', /markup or direction dropped/], ['symbol-spoken', /say: "/],
    ['colour-declared', /^colors\./], ['box-title', /: title "/], ['maths-markup', /maths markup|colour markup as TeX/],
    ['cue-at', /: at "/], ['cue-target', /target "|cue at "|reveal of|reveal of a block/], ['answer-cue', /answer cue/],
    ['cues-moved', /moved into the beats/], ['field', /unknown field|text block under it|" -> "/], ['number-snap', /written as the computed/]];
  return kinds.find(([, re]) => re.test(f))?.[0] ?? (/^Rb-|^[A-Z][a-z]?-\d/.test(f) ? 'isotope-spoken' : 'other');
}

/** Every lesson run under a corpus folder: a folder whose ai/ holds a recorded planner answer. */
function findRuns(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (!statSync(p).isDirectory()) continue;
    if (name === 'ai' && existsSync(join(p, 'planner-1.txt')) && existsSync(join(p, 'facts.json'))) out.push(dirname(p));
    else if (!['seg', 'check', 'solve', 'solved'].includes(name)) findRuns(p, out);
  }
  return out;
}

/** The solver's analysis as the planner saw it (its prompt), so a run needs no solver files of its own. */
function analysisFrom(prompt) {
  const sec = /THE SOLVER'S ANALYSIS[^\n]*\n([\s\S]*?)\n\n/.exec(prompt)?.[1] || '';
  const field = (k) => new RegExp(`^  ${k}: (.*)$`, 'm').exec(sec)?.[1]?.trim() || '';
  const steps = field('steps').split(/\s*(?:^|\s{2})\d+\.\s+/).map((s) => s.trim()).filter(Boolean);
  return { asked: field('asked'), big_idea: field('big idea'), steps, trap: field('trap'), twin: field('twin problem for "your turn"') || 'none' };
}

/** One recorded run, as the harness would have seen it. */
function loadRun(dir) {
  const ai = join(dir, 'ai');
  const liveRun = existsSync(join(ai, 'live-summary.json'));
  const meta = readJson(join(ai, liveRun ? 'live-summary.json' : 'summary.json'));
  const solve = existsSync(join(ai, 'summary.json')) ? readJson(join(ai, 'summary.json')) : {};
  const promptText = existsSync(join(ai, 'planner-1.prompt.txt')) ? readFileSync(join(ai, 'planner-1.prompt.txt'), 'utf8') : '';
  const known = exam.questions.find((x) => x.id === meta.id?.replace(/-.*/, ''));
  const question = solve.question || meta.question || known;
  if (!question?.text) return null;
  const q = { id: question.id || meta.id, text: question.text, options: question.options || [], key: known?.key };
  // The exam's constants, when this is one of its questions (the eval set and the app's uploads of it).
  const constants = known && known.text.slice(0, 40) === q.text.slice(0, 40) ? exam.constants : '';
  const { facts, answer } = readJson(join(ai, 'facts.json'));
  const verified = verifyAnswer(q, answer);
  const solved = analysisFrom(promptText);
  // The question board the writer was given (it played while the lesson was written): the last board call's answer.
  let qb = null;
  if (/THE QUESTION BOARD \(already written/.test(promptText)) {
    const n = readdirSync(ai).map((f) => /^board-(\d+)\.txt$/.exec(f)?.[1]).filter(Boolean).map(Number).sort((a, b) => b - a)[0];
    if (n) {
      try {
        const { colors = {}, board } = JSON.parse(readFileSync(join(ai, `board-${n}.txt`), 'utf8'));
        board.role = 'question';
        live.prepareBoard({ colors }, board);
        qb = { board, colors };
      } catch { qb = null; }
    }
  }
  const repairs = (meta.calls || []).filter((c) => c.stage === 'board-repair');
  return { dir, run: liveRun ? 'live' : 'whole', style: meta.style, options: meta.options || {}, llm: meta.llm || '', q, constants, facts, verified,
    solved, qb, text: readFileSync(join(ai, 'planner-1.txt'), 'utf8'),
    recorded: { repairs: repairs.length, repairInput: repairs.map((c) => c.input).filter(Boolean), failed: meta.error || (liveRun ? null : meta.accepted === false ? 'not accepted' : null) } };
}

/** A whole plan (one JSON object, maybe pretty-printed) is replayed as the stream it would have been. */
function asLines(text) {
  const t = text.trim();
  if (t.split('\n').length > 1 && t.split('\n').every((l) => { try { JSON.parse(l); return true; } catch { return false; } })) return t.split('\n');
  try {
    const plan = JSON.parse(t);
    if (Array.isArray(plan.boards)) { const { boards, ...header } = plan; return [header, ...boards].map((x) => JSON.stringify(x)); }
  } catch {}
  return t.split('\n');
}

/** Replays one run through the harness. */
function bench(run) {
  const { q, style, options, facts, verified, qb } = run;
  const label = `Question ${Number(q.id.replace(/\D/g, ''))}`;
  const source = { text: q.text, options: q.options, constants: run.constants };
  const twin = practiceProblem(run.solved, style, options);
  if (twin && twin !== 'none') source.twin = twin;
  const result = { boards: 0, repairBoards: 0, classes: {}, fixes: {}, repairTokens: [], skipped: 0, notes: [] };
  const writer = live.lessonStream({ label, style, options, qb, verified, source, facts, log: (m) => { if (/skipped/.test(m)) result.skipped++; } });
  const req = live.plannerRequest({ q, solved: run.solved, facts, verified, style, options, qb });
  const accepted = qb ? [qb.board] : [];
  const lines = run.run === 'whole' ? asLines(run.text) : run.text.split('\n');
  let ctx = null;
  let prepared = [];
  const onBoard = (bi) => {
    // A whole plan brought its own question board; with one already playing the writer starts after it.
    if (qb && bi > 0 && writer.plan.boards[bi].role === 'question') { writer.plan.boards.splice(bi, 1); return; }
    result.boards++;
    const { report, fixes } = settleBoard(writer.plan, bi, ctx, verified);
    for (const f of [...prepared, ...fixes]) { const k = fixClass(f); result.fixes[k] = (result.fixes[k] || 0) + 1; }
    if (report.errors.length) {
      result.repairBoards++;
      const seen = new Set(report.errors.map(errorClass));
      for (const c of seen) result.classes[c] = (result.classes[c] || 0) + 1;
      const r = live.repairRequest({ plan: writer.plan, bi, report, style, options });
      result.repairTokens.push(requestTokens(r));
      if (verbose) result.notes.push(`board ${bi + 1} (${writer.plan.boards[bi].role}): ${report.errors.map((e) => `[${errorClass(e)}] ${e.path}: ${e.message}`).join(' | ')}`);
    }
    // As if every repair succeeds: later boards see this one's derived values.
    accepted[bi] = writer.plan.boards[bi];
    ctx = lessonContext({ ...writer.plan, boards: accepted });
  };
  for (const line of lines) {
    if (!line.trim()) continue;
    for (const ev of writer.push(line)) {
      if (ev.header) ctx = lessonContext({ ...writer.plan, boards: accepted });
      else { if (ev.fixes.some((f) => f.startsWith('colors.'))) ctx = lessonContext({ ...writer.plan, boards: accepted }); prepared = ev.fixes; onBoard(ev.board); }
    }
  }
  for (const ev of writer.end()) {
    if (ev.header) ctx = lessonContext({ ...writer.plan, boards: accepted });
    else { prepared = ev.fixes; onBoard(ev.board); }
  }
  const plan = writer.plan;
  result.missing = [];
  if (plan) {
    // Boards the harness writes itself once the stream ends (the completion guarantee): each one is a small call.
    result.missing = live.missingRoles(plan.boards.map((b) => b.role), style, options);
    const fctx = lessonContext(plan);
    const report = validateLesson(plan, plan.boards.map((_, i) => validateBoard(plan, i, fctx)), fctx);
    // What the harness's own boards resolve is not an error of the lesson any more.
    const filled = (e) => result.missing.some((r) => e.message.includes(`"${r}" board`));
    result.blocking = report.errors.filter((e) => live.isBlocking(e) && !filled(e)).map((e) => e.message);
    result.shape = report.errors.filter((e) => !live.isBlocking(e) && !filled(e)).map((e) => e.message);
  } else {
    result.blocking = ['the lesson writer returned no lesson'];
    result.shape = [];
  }
  result.plannerTokens = { system: tokens(req.system), prompt: tokens(req.prompt) };
  return result;
}

const runs = corpus.flatMap((c) => findRuns(resolve(c))).sort().map(loadRun).filter(Boolean)
  .filter((r) => allModels || /^deepseek:/.test(r.llm));
const rows = runs.map((run) => ({ run, r: bench(run) }));

// ── the tables ──────────────────────────────────────────────────────────────────────────────────────────────
const pad = (s, n) => String(s).padEnd(n), lpad = (s, n) => String(s).padStart(n);
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const name = (run) => relative(corpus.length === 1 ? resolve(corpus[0]) : '/', run.dir);
const classesText = (c) => Object.entries(c).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ') || '-';
console.log(`${pad('run', 58)} ${pad('style', 7)} boards  repair  fill  block  shape  rec.rep  classes`);
for (const { run, r } of rows) {
  console.log(`${pad(name(run), 58)} ${pad(run.style, 7)} ${lpad(r.boards, 6)}  ${lpad(r.repairBoards, 6)}  ${lpad(r.missing.length, 4)}  ${lpad(r.blocking.length, 5)}  ${lpad(r.shape.length, 5)}  ${lpad(run.recorded.repairs, 7)}  ${classesText(r.classes)}`);
  if (verbose) for (const x of [...r.notes, ...r.blocking.map((m) => `BLOCKING: ${m}`), ...r.shape.map((m) => `shape: ${m}`), ...r.missing.map((m) => `fill: ${m}`)]) console.log(`    ${x}`);
}
const total = { lessons: rows.length, boards: 0, repairBoards: 0, classes: {}, fixes: {}, blocking: 0, shape: 0, missing: 0, atOnce: 0, skipped: 0 };
for (const { r } of rows) {
  total.boards += r.boards; total.repairBoards += r.repairBoards; total.skipped += r.skipped;
  total.blocking += r.blocking.length ? 1 : 0; total.shape += r.shape.length; total.missing += r.missing.length;
  total.atOnce += r.repairBoards === 0 && !r.blocking.length ? 1 : 0;
  for (const [k, v] of Object.entries(r.classes)) total.classes[k] = (total.classes[k] || 0) + v;
  for (const [k, v] of Object.entries(r.fixes)) total.fixes[k] = (total.fixes[k] || 0) + v;
}
const byStyle = {};
for (const { run, r } of rows) (byStyle[run.style] ||= []).push({ run, r });
console.log(`\n${pad('style', 8)} lessons  boards  repairs/lesson  fills/lesson  at once  blocked  system tok  prompt tok  tok/repair (max)  recorded repairs/lesson (tok/repair)`);
for (const [style, xs] of Object.entries(byStyle)) {
  const reps = xs.flatMap((x) => x.r.repairTokens), rec = xs.flatMap((x) => x.run.recorded.repairInput);
  console.log(`${pad(style, 8)} ${lpad(xs.length, 7)}  ${lpad(xs.reduce((a, x) => a + x.r.boards, 0), 6)}  ${lpad(avg(xs.map((x) => x.r.repairBoards)).toFixed(2), 14)}  ${lpad(avg(xs.map((x) => x.r.missing.length)).toFixed(2), 12)}` +
    `  ${lpad(xs.filter((x) => !x.r.repairBoards && !x.r.blocking.length).length, 7)}  ${lpad(xs.filter((x) => x.r.blocking.length).length, 7)}` +
    `  ${lpad(Math.round(avg(xs.map((x) => x.r.plannerTokens.system))), 10)}  ${lpad(Math.round(avg(xs.map((x) => x.r.plannerTokens.prompt))), 10)}  ${lpad(`${Math.round(avg(reps))} (${reps.length ? Math.max(...reps) : 0})`, 16)}` +
    `  ${avg(xs.map((x) => x.run.recorded.repairs)).toFixed(2)} (${Math.round(avg(rec))})`);
}
const reps = rows.flatMap((x) => x.r.repairTokens);
console.log(`\ntotal: ${total.lessons} lessons, ${total.boards} boards; ${total.repairBoards} boards need a repair (${(100 * total.repairBoards / Math.max(1, total.boards)).toFixed(1)}%, ` +
  `${(total.repairBoards / Math.max(1, total.lessons)).toFixed(2)} per lesson, ~${Math.round(avg(reps))} input tokens each); ${total.missing} boards written by the harness; ` +
  `${total.atOnce} lessons need no call; ${total.blocking} lessons blocked; ${total.shape} shape problems; ${total.skipped} lines skipped`);
console.log(`repairs by class (boards): ${classesText(total.classes)}`);
console.log(`harness fixes: ${classesText(total.fixes)}`);
const out = many('json')[0];
if (out) writeFileSync(out, JSON.stringify({ total, rows: rows.map(({ run, r }) => ({ dir: name(run), style: run.style, llm: run.llm, run: run.run, recorded: run.recorded, ...r })) }, null, 1));
