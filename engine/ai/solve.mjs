// Question -> verified solution, the part of a lesson that may never be wrong:
//   1. the model analyses the question and writes Python, trying it with the run_python tool; the harness runs the
//      final program and keeps the facts it records (the only numbers a lesson may show);
//   2. the computed answer must match an option, and the answer key when there is one (the key is never shown to a
//      solver);
//   3. agreement instead of brute effort: two independent low-effort solves run side by side and are accepted when
//      their verified answers agree. A disagreement, a solve that fails twice, or an answer the key refutes goes to one
//      high-effort solve (then $SOLVER_FALLBACK), which decides. With a key, one low solve and the key check suffice.
//      Two derivations that agree are stronger evidence than one long one, and take the time of one quick solve.
// A practice ("twin") problem is solved only for lessons that have a "your turn" board; a solution kept without one
// gets it from a small twin-only call when such a lesson asks for it. Solutions are kept per upload (cacheDir) and
// shared by every upload (sharedDir), found by a fingerprint that survives OCR noise (questionFingerprint).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import { emit } from '../events.mjs';
import { effectiveStyle } from '../plan/schema.mjs';
import { dollars } from './prices.mjs';
import { capHit, complete, filesFor, mergeUsage, parseJsonAnswer } from './provider.mjs';
import { RUN_PYTHON, SOLVER_SYSTEM, SOLVER_TOOLS, TWIN_SYSTEM, solverPrompt, twinPrompt, wrapSolver } from './prompts.mjs';
import { runPythonAsync } from './python.mjs';

/**
 * Thinking effort per solver role, measured (docs/upgrade/reports/ws2-solver.md). A model spec's own "#effort" wins
 * for the first solves; escalation always thinks at its own level.
 *   pair      each of the two solves that must agree, and the one solve an answer key checks: low. DeepSeek at high
 *             effort spends 4.4k thinking tokens and 36 s on a midterm question; two such runs disagreed only where one
 *             was wrong or failed. Gemini 4 Hydrogen at low: 8–9 s and $0.017 a solve, against 18–40 s and $0.04–0.08.
 *   escalate  the solve that decides when the pair disagrees, a solve fails twice or the key refutes it: high.
 *   single    APP_SOLVER_MODE=single (one solve, as before agreement): high.
 *   twin      a practice problem added to a solution kept without one: low (the recipe is solved already).
 * APP_SOLVER_EFFORT overrides pair and single, APP_SOLVER_ESCALATE the escalation.
 */
export const SOLVER_EFFORT = { pair: 'low', escalate: 'high', single: 'high', twin: 'low' };

/** Output cap per solver call, thinking included; a call that hits it is asked again with twice the room. DeepSeek at
 * high effort can think past 8k on a hard question. */
const CAP = 16384;
/** Output tokens (thinking included) one question may use across all its solves, escalation included: a question no
 * solve can answer (Hydrogen once thought 18k tokens at high effort on one and still failed it) stops here instead of
 * costing more. About $0.05 with DeepSeek; APP_SOLVE_TOKEN_BUDGET overrides. */
const BUDGET = () => Number(process.env.APP_SOLVE_TOKEN_BUDGET || 80000);
/** The most programs a solve may run with the tool before it must answer. */
const TOOL_RUNS = 4;
/** What the solver writes for "python" when its final program is the one it ran last (so it is not written twice). */
const SAME_PROGRAM = /^\s*same as (the )?last run\.?\s*$/i;
const LETTERS = 'ABCDEFGH';

/** Numeric value of an option such as "86.9084 amu", "3.1 × 10^3 L", "36.4%"; null if it is not a number. */
export function optionValue(s) {
  const m = String(s).replace(/−/g, '-').match(/^\s*(-?\d+(?:[.,]\d+)?)(?:\s*(?:[eE]|[×x*]\s*10\^?)\s*\(?(-?\d+)\)?)?/);
  return m ? Number(m[1].replace(',', '.')) * 10 ** Number(m[2] || 0) : null;
}

/** Checks the solver's answer against the options and the key. Returns { option, value, problem? }. */
export function verifyAnswer(q, ans) {
  if (!ans || (!ans.option && ans.value == null)) return { problem: 'the program did not call answer()' };
  // An open question (no options): the computed value is the answer.
  if (!q.options?.length) return ans.value != null ? { option: null, value: ans.value, unit: ans.unit } : { problem: 'an open question needs answer(value)' };
  const vals = (q.options || []).map(optionValue);
  let option = ans.option;
  if (vals.length && vals.every((v) => v !== null) && ans.value == null) return { problem: 'numeric options need answer(value, option=...)' };
  if (ans.value != null && vals.length && vals.every((v) => v !== null)) {
    const rel = vals.map((v) => Math.abs(ans.value - v) / Math.max(Math.abs(v), 1e-12));
    const k = rel.indexOf(Math.min(...rel));
    if (rel[k] > 0.015) return { problem: `the computed answer ${ans.value} is more than 1.5% away from every option (closest ${LETTERS[k]}) ${q.options[k]}` };
    if (option && option !== LETTERS[k]) return { problem: `the program picked ${option}, but the closest option to ${ans.value} is ${LETTERS[k]}` };
    option = LETTERS[k];
  }
  if (!option || !LETTERS.slice(0, (q.options || []).length || 8).includes(option)) return { problem: `no valid option chosen (${option})` };
  return { option, value: ans.value, unit: ans.unit };
}

/** A unit as its factors and powers, so "kJ/mol", "kJ mol^-1" and "kJ·mol⁻¹" are one unit. Single letters keep their
 * case (M molar, m metre); longer names do not (mL, ml). */
export function unitKey(u) {
  const s = String(u ?? '').normalize('NFKC').replace(/[−–]/g, '-').replace(/\s*\/\s*/g, ' /').replace(/[·*×]/g, ' ').trim();
  const f = {};
  for (const tok of s.split(/\s+/).filter(Boolean)) {
    const m = /^(\/?)(.+?)\^?(-?\d+)?$/.exec(tok);
    const name = m[2].length > 1 ? m[2].toLowerCase() : m[2];
    f[name] = (f[name] || 0) + (m[1] ? -1 : 1) * Number(m[3] ?? 1);
  }
  return Object.keys(f).sort().filter((k) => f[k]).map((k) => `${k}^${f[k]}`).join(' ');
}

/** Two verified answers agree: the same option (of the same options), or for an open question values within 0.5% in
 * the same unit. */
export function sameAnswer(a, b) {
  if (JSON.stringify(a.q.options || []) !== JSON.stringify(b.q.options || [])) return false;
  if (a.verified.option || b.verified.option) {
    if (a.verified.option !== b.verified.option) return false;
    const x = a.verified.value, y = b.verified.value;
    if (x == null && y == null) return unitKey(a.verified.unit) === unitKey(b.verified.unit);
    return typeof x === 'number' && typeof y === 'number' && Math.abs(x - y) <= 0.005 * Math.max(Math.abs(x), Math.abs(y)) &&
      unitKey(a.verified.unit) === unitKey(b.verified.unit);
  }
  const x = a.verified.value, y = b.verified.value;
  return typeof x === 'number' && typeof y === 'number' && Math.abs(x - y) <= 0.005 * Math.max(Math.abs(x), Math.abs(y)) &&
    unitKey(a.verified.unit) === unitKey(b.verified.unit);
}

/** Whether a lesson of this type and these settings has a "your turn" board, so its solution needs a twin problem. */
export const needsTwin = (style, options = {}) => Boolean(effectiveStyle(style, options)?.ranks.your_turn);

const isTwinAnswer = (name) => /^twin_?answer/i.test(name);
const hasTwin = (solved, facts) => Boolean(solved?.twin) && Object.keys(facts || {}).some(isTwinAnswer);
/** A spec at a given effort, whatever it had ("deepseek:deepseek-flash#low" -> "...#high"). */
const atEffort = (spec, effort) => `${spec.split('#')[0]}#${effort}`;

/**
 * One run_python call: the program's result and what the solver is told (printed lines, facts, answer, the option it
 * matches, and anything the later checks would refuse). The answer key is never shown. twin: the solve was asked for a
 * twin problem, so a missing twin_answer is pointed out.
 */
export async function runTool(q, code, { twin = true } = {}) {
  const run = await runPythonAsync(wrapSolver(code));
  if (!run.ok) return { text: `the program failed:\n${String(run.error).slice(0, 2000)}` };
  const lines = run.stdout.trim().split('\n');
  let out;
  try { out = JSON.parse(lines.pop()); } catch { return { text: 'the program printed no result (do not print after the last line)' }; }
  const names = Object.keys(out.facts || {});
  const facts = Object.entries(out.facts || {}).map(([k, f]) => `${k} = ${typeof f.value === 'number' ? +f.value.toPrecision(8) : JSON.stringify(f.value)}${f.unit ? ` ${f.unit}` : ''}`);
  const check = verifyAnswer({ options: q.options }, out.answer);
  // What the harness would refuse later, said now, while the program is in front of the solver.
  const missing = [!names.length && 'no facts recorded: call fact() for every number the lesson shows',
    twin && !names.some(isTwinAnswer) && 'no twin_answer fact: solve the twin problem too and record its answer'].filter(Boolean);
  return { run, ok: !check.problem && !missing.length, text: [lines.length ? `printed:\n${lines.join('\n').slice(0, 1500)}` : '',
    `facts (${facts.length}):\n${facts.join('\n').slice(0, 4000)}`, `answer: ${JSON.stringify(out.answer)}`,
    check.problem ? `check: ${check.problem}` : check.option ? `check: matches option ${check.option}. Wrong options are built from common mistakes, so a match ` +
      'does not show the method is right: make sure the program computes exactly the quantity the question asks for.' : 'check: an open question: the value is the answer',
    ...missing.map((m) => `missing: ${m}`)].filter(Boolean).join('\n\n') };
}
export const toolResult = async (q, code, opts) => (await runTool(q, code, opts)).text;

// ── shared solutions: found by the question, whoever asked it and from whichever photo ───────────────────────────

const fold = (s) => String(s ?? '').normalize('NFKC').replace(/[−–—‐]/g, '-');

/** The key a solution is shared under across uploads and students: the question alone (spacing ignored), not who asked
 * it, from which photo, or with which model. */
export function solutionKey(q, constants) {
  const n = (x) => String(x || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  return createHash('sha256').update(JSON.stringify([n(q.text), (q.options || []).map(n), n(constants)])).digest('hex').slice(0, 24);
}

// Units a number in a question can carry, in one spelling each. Single letters keep their case (M molar, m metre);
// longer names are matched in any case (mL, ml), except where two would then be one (mM, mm).
const UNITS = ('g kg mg μg L mL dL μL M mM μM nM m cm mm nm pm km μm Å mol mmol μmol K °C °F J kJ MJ cal kcal eV keV MeV ' +
  'W kW Pa kPa MPa atm bar torr mmHg s ms min h Hz kHz MHz N kN V mV A mA amu Da ppm % T').split(' ');
const UNIT_OF = new Map();
for (const u of UNITS) {
  if (u.length === 1) { UNIT_OF.set(u, u); continue; }
  const low = u.toLowerCase();
  UNIT_OF.set(low, UNIT_OF.has(low) ? null : u); // null: two units differ only in case, so case decides
}
const unitOf = (tok) => (tok.length === 1 ? (UNITS.includes(tok) ? tok : null) : UNIT_OF.get(tok.toLowerCase()) ?? (UNITS.includes(tok) ? tok : null));

/** The numbers of a text as written (a sign kept where it is one: "-5 °C", "10^-3", not "Rb-85"), each with the unit
 * that follows it ("29.58 mL", "0.55 M" of "0.55 M NaOH"), and the text without them. */
function scan(text) {
  const quantities = [];
  const rest = fold(text).replace(/((?:(?<=^|[\s(=^,;:\[])-)?\d+(?:[.,]\d+)*)(?:(\s*)(°?[A-Za-zÅμ%]+))?/g, (all, n, space, word) => {
    const unit = word && unitOf(word);
    quantities.push(unit ? `${n} ${unit}` : n);
    return unit ? ' ' : ` ${space ?? ''}${word ?? ''}`;
  });
  return { quantities, rest };
}

const STOP = new Set(('a an the of in on at to for and or is are was were be been being by with as that this these those it its from ' +
  'into than then there their what which who whom when where how do does did has have had will would can could should ' +
  'shall may might must if so such also each per').split(' '));
/** Words that change what is asked: a near match never differs in one of these. */
const MEANING = new Set(('not no none never except only all false true incorrect correct least most maximum minimum max min ' +
  'increase increases increased decrease decreases decreased higher lower greater smaller larger largest smallest ' +
  'strongest weakest stronger weaker more less fewer before after initial final first last total net average molar molal').split(' '));
/** The content words of a text, without its numbers and units (those are compared as written). */
const wordsOf = (text) => (scan(text).rest.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
  .filter((w) => !/^\d+$/.test(w) && !STOP.has(w));

/**
 * A question's fingerprint for sharing solutions: { exact, loose, words }. exact is solutionKey; loose names the
 * questions with the same numbers as written, in order, with the same units, the same options and the same constants;
 * words are its content words. Two questions are one when exact matches, or when loose matches and the words are
 * near-identical (sameQuestion), so OCR noise ("mL"/"ml", spacing, punctuation, a dropped or misread word) still finds
 * the solution, and different numbers or options never do.
 */
export function questionFingerprint(q, constants) {
  const options = (q.options || []).map((o) => { const x = scan(o); return `${x.quantities.join('|')}#${x.rest.replace(/[\s.,]+/g, '')}`; });
  const loose = createHash('sha256').update(JSON.stringify([scan(q.text).quantities, options, fold(constants).replace(/[\s.,;:]+/g, '')]))
    .digest('hex').slice(0, 24);
  return { exact: solutionKey(q, constants), loose, words: wordsOf(q.text) };
}

/** One spelling for letters a reader confuses (l, i, 1, |; o, 0; rn, m; vv, w), so a misread word pairs with the word. */
const misread = (w) => w.replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/[i1|]/g, 'l').replace(/0/g, 'o');

/**
 * Near-identical content words, as two readings of one question differ: Jaccard at least 0.85 and at most 3 words
 * differing, each either dropped from one of the two (never words dropped from both, which is another word in its
 * place: "oxidized" for "reduced", "ethene" for "ethane") or a misreading of its partner ("dissoIved"), and none of
 * them a word that changes the question ("not", "least", "molar"...).
 */
function nearWords(a, b) {
  // Ordered LCS: a dropped OCR word may be missing, but reordered or replaced words never mean the same question.
  const same = (x, y) => x === y || misread(x) === misread(y);
  const W = b.length + 1, dp = new Uint16Array((a.length + 1) * W);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    dp[i * W + j] = same(a[i], b[j]) ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
  }
  const onlyA = [], onlyB = [];
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && same(a[i], b[j])) { i++; j++; }
    else if (j >= b.length || (i < a.length && dp[(i + 1) * W + j] >= dp[i * W + j + 1])) onlyA.push(a[i++]);
    else onlyB.push(b[j++]);
  }
  const matched = dp[0], changed = onlyA.length + onlyB.length;
  return a.length && b.length && matched / Math.max(a.length, b.length) >= 0.85 && changed <= 3 && !(onlyA.length && onlyB.length) &&
    ![...onlyA, ...onlyB].some((w) => MEANING.has(w));
}

/** The same question by fingerprint: the exact key, or the same numbers, units, options and constants and near-identical words. */
export const sameQuestion = (x, y) => x.exact === y.exact || (x.loose === y.loose && nearWords(x.words, y.words));

function writeAtomic(file, text) {
  writeFileSync(`${file}.${process.pid}.tmp`, text);
  renameSync(`${file}.${process.pid}.tmp`, file);
}
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

/** A shared solution of this question: by its exact key, else from the index of questions with its numbers and options
 * (one small file per such group, so a lookup reads two files whatever the number of solutions). */
function findShared(dir, fp) {
  const exact = readJson(join(dir, `${fp.exact}.json`));
  if (exact) return { record: exact, match: 'exact' };
  for (const e of readJson(join(dir, 'index', `${fp.loose}.json`)) || []) {
    if (e.v !== 2 || !nearWords(e.words, fp.words)) continue;
    const record = readJson(join(dir, `${e.key}.json`));
    if (record) return { record, match: 'fuzzy' };
  }
  return null;
}

/** Shares a solution under each of these fingerprints (the student's copy, and the solver's corrected text). */
function storeShared(dir, fps, text) {
  mkdirSync(join(dir, 'index'), { recursive: true });
  for (const fp of fps) {
    writeAtomic(join(dir, `${fp.exact}.json`), text);
    const file = join(dir, 'index', `${fp.loose}.json`), list = readJson(file) || [];
    if (!list.some((e) => e.key === fp.exact)) writeAtomic(file, JSON.stringify([...list, { v: 2, key: fp.exact, words: fp.words }]));
  }
}

/**
 * One solve of a question at a time, across processes: a lesson started while its question is being solved ahead (the
 * app's prefetch, another process) waits for that solve and uses its solution, instead of paying for a second one,
 * while its question board plays. The lock file names its process; one whose process has gone is taken over. Returns
 * the function that releases it; after `wait` it stops waiting and solves anyway.
 */
export async function solveLock(file, { log = () => {}, wait = 10 * 60e3 } = {}) {
  mkdirSync(join(file, '..'), { recursive: true });
  for (let told = false, end = Date.now() + wait; ;) {
    try {
      writeFileSync(file, String(process.pid), { flag: 'wx' });
      return () => rmSync(file, { force: true });
    } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const pid = Number(readJson(file)); // empty for the instant between its creation and its writing: still running
    let alive = true;
    if (pid) try { process.kill(pid, 0); } catch (e) { alive = e.code === 'EPERM'; }
    if (!alive) { rmSync(file, { force: true }); continue; }
    if (Date.now() > end) return () => {};
    if (!told) { log('this question is being solved already (solving ahead); waiting for that solution'); told = true; }
    await sleep(250);
  }
}

// ── solving ──────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Solves one question. llm: the solver model (its effort is set per role: SOLVER_EFFORT); fallbackLlm: a stronger model
 * for when escalation is not enough (high effort unless its spec says otherwise); tools:
 * the run_python tool (not with Gemini); mode: "agree" (two solves that must agree, the default) or "single" (one high
 * solve, as before); needTwin: the lesson has a "your turn" board (needsTwin); cacheDir: this upload's solutions;
 * sharedDir: every upload's; outDir: prompts and answers go to outDir/ai (one file per call, <track>-<n>.txt).
 * Returns { q (as solved, maybe corrected from the original), solved, run: { facts, answer }, verified, calls, summary:
 * { solver, corrected?, question } }. Throws when no answer passes (error.solve carries the calls and the summary):
 * a lesson is never written from an answer that failed its checks or that the key refutes.
 */
export async function solve(args) {
  const { q, constants, files = [], llm, cacheDir = null, log = console.log } = args;
  if (!cacheDir) return solveUnlocked(args);
  const release = await solveLock(join(cacheDir, `${q.id}-${cacheKey(q, constants, llm, files)}.lock`), { log: (m) => log(`${q.id}: ${m}`) });
  try { return await solveUnlocked(args); } finally { release(); }
}

/** The key of this upload's copy of a solution: the question as copied, its key, the model and the attached files. */
const cacheKey = (q, constants, llm, files) => createHash('sha1')
  .update(JSON.stringify([q.text, q.options, q.key, constants, llm,
    files.map((f) => [f.mimeType, createHash('sha256').update(f.data || '').digest('hex')])])).digest('hex').slice(0, 12);

async function solveUnlocked({ q, constants, files = [], llm, fallbackLlm = process.env.SOLVER_FALLBACK || null,
  tools = process.env.APP_SOLVER_TOOLS !== '0', mode = process.env.APP_SOLVER_MODE || 'agree', needTwin = true,
  cacheDir = null, sharedDir = null, outDir, log = console.log }) {
  const ai = join(outDir, 'ai');
  mkdirSync(ai, { recursive: true });
  const ctx = { q, constants, files, tools, ai, calls: [], count: {}, spent: 0, log };
  const summary = {};
  const fp = questionFingerprint(q, constants);
  const cacheFile = cacheDir && join(cacheDir, `${q.id}-${cacheKey(q, constants, llm, files)}.json`);
  // This upload's copy (the tutor reads it here) and the shared one, under each fingerprint in fps.
  const keep = (record, fps, sharedQ = record.q) => {
    if (cacheFile) { mkdirSync(cacheDir, { recursive: true }); writeAtomic(cacheFile, JSON.stringify(record)); } // read by other processes
    if (sharedDir && fps.length) storeShared(sharedDir, fps, JSON.stringify({ ...record, q: sharedQ }));
  };
  const finish = (r, agreement) => {
    summary.question = { id: r.q.id, text: r.q.text, options: r.q.options || [] };
    writeFileSync(join(ai, 'facts.json'), JSON.stringify({ facts: r.run.facts, answer: r.run.answer }, null, 1));
    const v = r.verified;
    emit('solved', { option: v.option ?? null, value: v.value ?? null, unit: v.unit || '', agreement });
    log(`${r.q.id}: answer ${v.option ?? ''}${v.value != null ? ` (${+v.value.toPrecision(7)})` : ''}${q.key ? ', matches the key' : ', no key to compare with'}; ` +
      `${Object.keys(r.run.facts).length} facts; ${agreement}`);
    return { q: r.q, solved: r.solved, run: r.run, verified: v, calls: ctx.calls, summary };
  };

  // 0. A solution kept from before: this upload's, or another upload's of the same question (unless this upload's
  // answer key disagrees with it). One without a twin gets one when this lesson needs it.
  let found = cacheFile && existsSync(cacheFile) ? { record: readJson(cacheFile), cached: true } : null;
  if (!found && sharedDir) {
    const s = findShared(sharedDir, fp);
    if (s && q.key && s.record.verified?.option && s.record.verified.option !== q.key) {
      log(`${q.id}: a shared solution answers ${s.record.verified.option}, this upload's key says ${q.key}; solving again`);
    } else if (s) found = { ...s, cached: 'shared' };
  }
  if (found?.record) {
    const c = found.record;
    const r = { q: found.cached === true ? c.q : { ...c.q, id: q.id, key: q.key }, solved: c.solved, run: c.run, verified: c.verified };
    const had = c.hasTwin ?? Boolean(c.solved?.twin); // solutions kept before this field always solved a twin
    const added = needTwin && !had && await addTwin(ctx, llm, r);
    if (!needTwin || had || added) {
      if (c.corrected) summary.corrected = c.corrected;
      summary.solver = { cached: found.cached, ...(found.match === 'fuzzy' && { match: 'fuzzy' }), agreement: 'cached', answer: r.run.answer,
        facts: Object.keys(r.run.facts).length, hasTwin: had || added };
      log(found.cached === true ? `${q.id}: reusing the solution from before (no solver call)`
        : `${q.id}: reusing a solution another upload of this question got${found.match === 'fuzzy' ? ' (the same numbers and options, near-identical words)' : ''} (no solver call)`);
      // A twin added is shared too; a near match is shared under this copy's own key as well, so the next is exact.
      if (found.cached !== true || added) keep({ ...c, ...r, hasTwin: had || added }, added || found.match === 'fuzzy' ? [fp] : [], c.q);
      return finish(r, 'cached');
    }
    log(`${q.id}: the kept solution has no practice problem and none could be added; solving again`);
  }

  // 1–3. Solve, verify, agree (or escalate).
  const first = process.env.APP_SOLVER_EFFORT || (mode === 'single' ? SOLVER_EFFORT.single : SOLVER_EFFORT.pair);
  const firstLlm = llm.includes('#') ? llm : atEffort(llm, first);
  const high = process.env.APP_SOLVER_ESCALATE || SOLVER_EFFORT.escalate, highLlm = atEffort(llm, high);
  const fallback = fallbackLlm && fallbackLlm.split('#')[0] !== llm.split('#')[0] ? (fallbackLlm.includes('#') ? fallbackLlm : atEffort(fallbackLlm, high)) : null;
  const tried = [];
  const attempt = async (track, model, opts = {}) => {
    // A call that fails (an API error, a runaway tool loop) fails this solve, not the question; an agent's request for
    // an answer stops the run.
    const slot = tried.push(null) - 1, t0 = Date.now(); // in the order they started, whichever ends first
    const r = await solveOnce(ctx, track, model, { twin: needTwin, ...opts })
      .catch((e) => { if (e.needResponse) throw e; return { track, model, q, problem: e.message }; });
    tried[slot] = Object.assign(r, { ms: Date.now() - t0 });
    if (r.problem) log(`${q.id}: ${track} failed: ${r.problem}`);
    return r;
  };
  const passes = (r) => r && !r.problem && (!q.key || r.verified.option === q.key);
  const escalate = async (why) => {
    log(`${q.id}: ${why}; escalating to ${highLlm}`);
    const h = await attempt('solver-high', highLlm);
    if (passes(h) || !fallback) return h;
    log(`${q.id}: escalating the solver to ${fallback}`);
    return attempt('solver-fallback', fallback);
  };
  const said = (r) => (r.problem ? 'failed' : r.verified.option ?? `${+r.verified.value.toPrecision(5)} ${r.verified.unit || ''}`.trim());
  let chosen, agreement;
  if (mode === 'single') {
    agreement = 'single';
    chosen = await attempt('solver', firstLlm);
    // A disagreement with the answer key goes straight to the fallback (the key is never shown to a solver).
    if (!passes(chosen) && fallback) {
      if (!chosen.problem) log(`${q.id}: solver answered ${chosen.verified.option}, key says ${q.key}`);
      log(`${q.id}: escalating the solver to ${fallback}`);
      chosen = await attempt('solver-fallback', fallback);
    }
  } else if (q.key) {
    chosen = await attempt('solver', firstLlm);
    agreement = 'key';
    if (!passes(chosen)) {
      agreement = 'escalated';
      chosen = await escalate(chosen.problem ? 'the solve failed' : `solver answered ${chosen.verified.option}, key says ${q.key}`);
    }
  } else {
    // The second opinion skips the twin problem: the first one's is kept, and it is a check, not a lesson.
    const [a, b] = await Promise.all([attempt('solver', firstLlm), attempt('solver-b', firstLlm, { second: true, twin: false })]);
    chosen = a;
    agreement = 'agree';
    if (a.problem || b.problem || !sameAnswer(a, b)) {
      agreement = 'escalated';
      chosen = await escalate(a.problem || b.problem ? 'a solve failed' : `the two solves disagree (${said(a)} and ${said(b)})`);
    }
  }
  summary.solver = { agreement, model: chosen.model, problem: chosen.problem, answer: chosen.run?.answer, facts: chosen.run?.facts && Object.keys(chosen.run.facts).length,
    tracks: tried.map((r) => ({ track: r.track, model: r.model, answer: said(r), problem: r.problem, calls: ctx.calls.filter((c) => c.track === r.track).length, ms: r.ms })) };
  const fail = (message) => {
    const e = new Error(message);
    e.solve = { calls: ctx.calls, summary };
    return e;
  };
  if (chosen.problem) throw fail(`${q.id}: the solver failed${tried.length > 1 ? ` (${tried.map((r) => `${r.track} ${said(r)}`).join(', ')})` : ' twice'}: ${chosen.problem}`);
  if (chosen.corrected) summary.corrected = chosen.corrected;
  summary.question = { id: chosen.q.id, text: chosen.q.text, options: chosen.q.options || [] };
  if (q.key && chosen.verified.option !== q.key) {
    // A wrong answer in a teaching video is the worst failure: stop here.
    summary.verdict = `solver answered ${chosen.verified.option}, key says ${q.key}`;
    throw fail(`${q.id}: ${summary.verdict}; no lesson written`);
  }
  let twinned = hasTwin(chosen.solved, chosen.run.facts);
  if (needTwin && !twinned) twinned = await addTwin(ctx, llm, chosen);
  summary.solver.hasTwin = Boolean(twinned);
  keep({ q: chosen.q, solved: chosen.solved, run: { facts: chosen.run.facts, answer: chosen.run.answer }, verified: chosen.verified, corrected: chosen.corrected,
    hasTwin: Boolean(twinned), agreement }, [fp, questionFingerprint(chosen.q, constants)].filter((x, i, all) => all.findIndex((y) => y.exact === x.exact) === i));
  return finish(chosen, agreement);
}

/** One model call of a solve: prompt and answer written to ai/<track>-<n>, usage recorded, a cost event emitted; a call
 * that used its whole cap (often all of it thinking) is asked again with twice the room. */
async function ask(ctx, track, model, system, messages, extra = {}) {
  if (ctx.spent >= BUDGET()) throw new Error(`the question used its budget of ${BUDGET()} output tokens`);
  const n = (ctx.count[track] = (ctx.count[track] || 0) + 1);
  writeFileSync(join(ctx.ai, `${track}-${n}.prompt.txt`), `${system}\n\n${messages.map((m) => `--- ${m.role}\n${m.content || ''}${m.tool_calls ? `\n${JSON.stringify(m.tool_calls)}` : ''}`).join('\n\n')}`);
  ctx.log(`${ctx.q.id}: solver call ${n} (${track}, ${model}${extra.tools ? ', with run_python' : ''})...`);
  const req = { stage: track, system, messages, json: true, maxTokens: CAP, log: ctx.log, ...extra };
  const capped = (finish) => finish && /length|max_tokens/i.test(finish);
  let r = await complete(model, req).catch((e) => { if (capped(e.finish)) return { finish: e.finish, empty: true }; throw e; });
  if (capped(r.finish)) {
    ctx.log(`${ctx.q.id}: solver call ${n} (${track}) hit its ${CAP}-token cap${r.empty ? ' with no answer' : ''}, asking again with ${CAP * 2}`);
    const first = r;
    r = mergeUsage(await complete(model, { ...req, maxTokens: CAP * 2 }), first);
    if (capHit(r.finish)) throw new Error(`${ctx.q.id}: solver capped twice, not using a cut answer`);
  }
  writeFileSync(join(ctx.ai, `${track}-${n}.txt`), r.toolCalls?.length ? JSON.stringify({ tool_calls: r.toolCalls }, null, 1) : r.text);
  const c = { stage: 'solver', track, n, model, ...r.usage, ms: r.ms, finish: r.finish, ...(extra.tools && { toolCalls: r.toolCalls?.length || 0 }) };
  ctx.calls.push(c);
  ctx.spent += (c.output || 0) + (/^gemini:/.test(model) ? c.thinking || 0 : 0); // Gemini counts thinking apart
  emit('cost', { stage: 'solver', model, input: c.input ?? null, cached: c.cached ?? 0, output: c.output ?? null, thinking: c.thinking ?? 0, usd: c.cost ?? null, ms: c.ms });
  ctx.log(`${ctx.q.id}: solver call ${n} (${track}): ${c.input ?? '?'} in (${c.cached ?? 0} cached), ${c.output ?? '?'} out, ${c.thinking ?? 0} thinking, ` +
    `${(r.ms / 1000).toFixed(0)} s, ${dollars(c.cost)}${r.toolCalls?.length ? `, ran ${r.toolCalls.length} program(s)` : ''}`);
  return r;
}

/**
 * One solve: a conversation with the solver (programs tried with the tool, the final JSON, one repair turn), checked by
 * the harness. Returns { track, model, q, solved, run, verified, corrected, problem }; problem is null when the answer
 * passed every check, else what failed the second time.
 */
async function solveOnce(ctx, track, model, { twin = true, second = false } = {}) {
  const sent = filesFor(model, ctx.files); // the files this model can read (a PDF may need to be page images)
  const msgs = [{ role: 'user', content: solverPrompt(ctx.q, ctx.constants, { attached: sent.length > 0, twin, second }), files: sent }];
  const withTools = ctx.tools && !/^gemini:/.test(model);
  let lastRun = null; // the last program run with the tool, and its result: the final answer may point at it
  const result = { track, model, q: ctx.q, problem: null };
  for (let round = 1; round <= 2; round++) {
    let text;
    if (withTools) {
      // The tool stays offered throughout: told it may not call tools, DeepSeek writes the call as markup in its answer
      // instead. Runs past the limit are refused with a reason, and the model then answers.
      const convo = [...msgs];
      for (let runs = 0; ;) {
        const r = await ask(ctx, track, model, SOLVER_SYSTEM + SOLVER_TOOLS, convo, { tools: [RUN_PYTHON] });
        if (!r.toolCalls?.length) { text = r.text; break; }
        if (runs >= TOOL_RUNS + 2) throw new Error(`the solver kept running programs after ${TOOL_RUNS} runs and was told to answer`);
        convo.push({ role: 'assistant', content: r.text || '', tool_calls: r.toolCalls, ...(r.reasoning && { reasoning_content: r.reasoning }) });
        for (const tc of r.toolCalls) {
          runs++;
          let code = '';
          try { code = JSON.parse(tc.function?.arguments || '{}').code || ''; } catch {}
          let content;
          if (runs > TOOL_RUNS) content = `not run: all ${TOOL_RUNS} runs are used. Reply now with the final JSON object.`;
          else if (!code) content = 'run_python needs {"code": "..."}';
          else {
            const t = await runTool(result.q, code, { twin });
            if (t.run) lastRun = { code, run: t.run };
            content = t.text;
          }
          convo.push({ role: 'tool', tool_call_id: tc.id, content });
        }
      }
    } else text = (await ask(ctx, track, model, SOLVER_SYSTEM, msgs)).text;
    let problem = null;
    try {
      const solved = parseJsonAnswer(text);
      for (const k of ['asked', 'big_idea', 'steps', 'python']) if (!solved[k]) throw new Error(`missing "${k}"`);
      // The solver read the original: its version of the question wins over the quick copy.
      const fixed = solved.question, q = ctx.q;
      if (sent.length && fixed?.text && (fixed.text.trim() !== q.text.trim() || JSON.stringify(fixed.options || []) !== JSON.stringify(q.options || []))) {
        result.corrected = { before: { text: q.text, options: q.options }, after: { text: fixed.text, options: fixed.options || [] } };
        result.q = { ...q, text: fixed.text.trim(), options: Array.isArray(fixed.options) ? fixed.options.map(String) : q.options };
        ctx.log(`${q.id}: ${track} corrected the question from the original`);
      }
      // A program already run with the tool is not run again (it is deterministic); "same as last run" stands for it.
      let run;
      if (lastRun && (SAME_PROGRAM.test(String(solved.python)) || solved.python === lastRun.code)) {
        solved.python = lastRun.code;
        run = { ...lastRun.run };
      } else run = await runPythonAsync(wrapSolver(solved.python));
      if (!run.ok) problem = `your Python failed:\n${run.error}`;
      else {
        const out = JSON.parse(run.stdout.trim().split('\n').pop());
        run.facts = out.facts; run.answer = out.answer;
        if (!Object.keys(run.facts).length) problem = 'your Python recorded no facts';
        else { result.verified = verifyAnswer(result.q, run.answer); problem = result.verified.problem ?? null; }
      }
      Object.assign(result, { solved, run });
    } catch (e) { problem = `your answer could not be used: ${e.message}`; }
    result.problem = problem;
    if (!problem) break;
    if (round === 1) {
      ctx.log(`${ctx.q.id}: ${track} problem: ${problem}`);
      msgs.push({ role: 'assistant', content: text }, { role: 'user', content: `${problem}\nReturn the complete corrected JSON.` });
    }
  }
  return result;
}

/**
 * A practice problem for a solution that has none (it was solved for a lesson without a "your turn" board): one small
 * call writes the twin and its program, the harness runs it and adds its twin_... facts to the solution (r, changed in
 * place). Returns true, or false when no usable twin came back (the caller solves the question again or goes without).
 */
async function addTwin(ctx, llm, r) {
  const model = atEffort(llm, SOLVER_EFFORT.twin);
  const msgs = [{ role: 'user', content: twinPrompt(r.q, ctx.constants, r.solved) }];
  for (let round = 1; round <= 2; round++) {
    let text, problem;
    try {
      text = (await ask(ctx, 'twin', model, TWIN_SYSTEM, msgs)).text;
      const t = parseJsonAnswer(text);
      if (!t.twin || !t.python) throw new Error('missing "twin" or "python"');
      const run = await runPythonAsync(wrapSolver(t.python));
      if (!run.ok) problem = `your Python failed:\n${run.error}`;
      else {
        const twinFacts = Object.entries(JSON.parse(run.stdout.trim().split('\n').pop()).facts).filter(([k]) => /^twin_/i.test(k));
        if (!twinFacts.some(([k]) => isTwinAnswer(k))) problem = 'your Python recorded no twin_answer fact';
        else {
          const own = Object.entries(r.run.facts).filter(([k]) => !/^twin_/i.test(k));
          r.run = { ...r.run, facts: Object.fromEntries([...own, ...twinFacts]) };
          r.solved = { ...r.solved, twin: String(t.twin), twin_python: t.python };
          ctx.log(`${r.q.id}: added a practice problem (${twinFacts.length} twin facts)`);
          return true;
        }
      }
    } catch (e) {
      if (!text) { ctx.log(`${r.q.id}: no practice problem: ${e.message}`); return false; } // the call itself failed
      problem = `your answer could not be used: ${e.message}`;
    }
    ctx.log(`${r.q.id}: practice problem: ${problem}`);
    msgs.push({ role: 'assistant', content: text }, { role: 'user', content: `${problem}\nReturn the complete corrected JSON.` });
  }
  return false;
}
