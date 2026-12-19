// Question -> Python-verified solution with adaptive agreement/escalation, cross-upload fuzzy cache, and file locking.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import { emit } from '../events.mjs';
import { readJsonSafeSync, writeAtomicSync } from '../shared/fs.mjs';
import { LETTERS } from '../shared/text.mjs';
import { inUnit, unitKey } from '../shared/units.mjs';
import { dollars } from './prices.mjs';
import { atEffort, completeWithCap, filesForAsync, parseJsonAnswer, parseModel } from './provider.mjs';
import { runPythonAsync } from './python.mjs';
import { RUN_PYTHON, SOLVER_SYSTEM, SOLVER_TOOLS, VERIFIER_SYSTEM, solverPrompt, wrapSolver } from './solver-prompts.mjs';

export { unitKey };
export const SOLVER_EFFORT = { pair: 'low', escalate: 'high', single: 'low' };
const CAP = 16384, VERIFIER_CAP = 4096, TOOL_RUNS = 4;
const BUDGET = () => Number(process.env.APP_SOLVE_TOKEN_BUDGET || 40000);
const SAME_PROGRAM = /^\s*same as (the )?last run\.?\s*$/i;
const fold = (s) => String(s ?? '').normalize('NFKC').replace(/[−–—‐]/g, '-');

// Options read from a photo often come as LaTeX ($95.8\ \mathrm{g}$, $3.1 \times 10^{3}$ L): read them as plain text.
const plainMath = (s) => String(s).replace(/\$/g, '').replace(/\\(?:mathrm|text|textrm|rm)\{([^{}]*)\}/g, '$1').replace(/\\times/g, '×')
  .replace(/\\(?:cdot)/g, '·').replace(/\^\{([^{}]*)\}/g, '^$1').replace(/\^\\circ/g, '°').replace(/\\%/g, '%').replace(/\\mu\s*/g, 'µ')
  .replace(/\\[,;:! ]|~/g, ' ').replace(/\s+/g, ' ').trim();

function optionQuantity(s) {
  const text = plainMath(s).replace(/−/g, '-');
  const fraction = /^\s*([+-]?\d+)\s*\/\s*([+-]?\d+)(.*)$/s.exec(text);
  if (fraction) {
    const unit = fraction[3].trim();
    if (unit && (!/^[\p{L}(°%]/u.test(unit) || /\p{L}\s+\d/u.test(unit)
      || /^(?:e[+-]?\d|(?:x|times|plus|minus|ln|log|sin|cos|tan)\b)/i.test(unit) || unitKey(unit) === null)) return null;
    const value = Number(fraction[1]) / Number(fraction[2]);
    return Number.isFinite(value) ? { value, unit } : null;
  }
  const m = text.match(/^\s*(-?\d+(?:[.,]\d+)?)(?:\s*(?:[eE]|[×x*]\s*10\^?)\s*\(?(-?\d+)\)?)?/);
  if (!m) return null;
  const value = Number(m[1].replace(',', '.')) * 10 ** Number(m[2] || 0);
  return Number.isFinite(value) ? { value, unit: text.slice(m[0].length).trim() } : null;
}

export const optionValue = (s) => optionQuantity(s)?.value ?? null;

// Normalize LaTeX/Unicode formatting differences (subscripts, spacing, wrappers) without masking real math/number edits.
const SUBSCRIPTS = '₀₁₂₃₄₅₆₇₈₉';
const SUPERSCRIPTS = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const normQuestion = (s) => fold(plainMath(s))
  .replace(/\\(?:left|right|quad|qquad)\b/g, '')
  .replace(/\\ce\{([^{}]*)\}/g, '$1')
  .replace(/[₀-₉]/g, (c) => String(SUBSCRIPTS.indexOf(c)))
  .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (m) => `^${[...m].map((c) => SUPERSCRIPTS.indexOf(c)).join('')}`)
  .replace(/_\{([^{}]*)\}|_([A-Za-z0-9])/g, '$1$2')
  .replace(/\s+/g, '');

function deriveSteps(facts) {
  return Object.values(facts || {})
    .filter((f) => f && f.trap !== true && typeof f.means === 'string' && f.means.trim())
    .map((f) => f.means.trim())
    .slice(0, 5);
}

const isMechanicalFailure = (msg) => /^(?:your answer could not be used:|your Python failed:|your Python recorded no facts$|the program did not call answer\(\)|numeric options need answer\(value, unit=)/.test(String(msg || ''));

export function verifyAnswer(q, ans) {
  if (!ans || (!ans.option && ans.value == null)) return { problem: ans?.text ? `the answer is not a finite number (${String(ans.text).slice(0, 80)}): call answer() with its numeric value` : 'the program did not call answer()' };
  if (!q.options?.length) return ans.value != null ? { option: null, value: ans.value, unit: ans.unit } : { problem: 'an open question needs answer(value)' };
  const quantities = q.options.map(optionQuantity);
  let option = ans.option;
  if (quantities.every(Boolean) && ans.value == null) return { problem: 'numeric options need answer(value, unit=...)' };
  if (ans.value != null && quantities.some(Boolean)) {
    const picked = option?.length === 1 ? LETTERS.indexOf(option) : -1;
    const rel = quantities.map((o) => {
      if (!o) return Infinity;
      const v = ans.unit && o.unit ? inUnit(o, ans.unit) : o.value;
      return Number.isFinite(v) ? Math.abs(ans.value - v) / Math.max(Math.abs(v), 1e-12) : Infinity;
    });
    const closest = Math.min(...rel);
    if (!option || quantities[picked]) {
      if (closest === Infinity) return { problem: `no numeric option is compatible with the computed unit ${ans.unit}` };
      const k = rel[picked] === closest ? picked : rel.indexOf(closest);
      if (closest > 0.015) return { problem: `the computed answer ${ans.value} is more than 1.5% away from every option (closest ${LETTERS[k]}) ${q.options[k]}` };
      if (option && option !== LETTERS[k]) return { problem: `the program picked ${option}, but the closest option to ${ans.value} is ${LETTERS[k]}` };
      option = LETTERS[k];
    }
  }
  if (!option || !LETTERS.slice(0, q.options.length || 8).includes(option)) return { problem: `no valid option chosen (${option})` };
  return { option, value: ans.value, unit: ans.unit };
}

export function sameAnswer(a, b) {
  const sameOptions = JSON.stringify(a.q.options || []) === JSON.stringify(b.q.options || []);
  const verifierOnly = (a.track === 'solver-b' && !a.corrected) || (b.track === 'solver-b' && !b.corrected);
  if (!sameOptions && !(verifierOnly && (a.q.options || []).length === (b.q.options || []).length)) return false;
  if ((a.verified.option || b.verified.option) && a.verified.option !== b.verified.option) return false;
  const x = a.verified.value, y = b.verified.value;
  if (a.verified.option && x == null && y == null) return unitKey(a.verified.unit) === unitKey(b.verified.unit);
  return typeof x === 'number' && typeof y === 'number' && Math.abs(x - y) <= 0.005 * Math.max(Math.abs(x), Math.abs(y))
    && unitKey(a.verified.unit) === unitKey(b.verified.unit);
}

function formatRunFeedback(stdout, out, check, { requireFacts = true } = {}) {
  const lines = stdout.trim().split('\n');
  lines.pop();
  const facts = Object.entries(out.facts || {}).map(([k, f]) => `${k} = ${typeof f.value === 'number' ? +f.value.toPrecision(8) : JSON.stringify(f.value)}${f.unit ? ` ${f.unit}` : ''}`);
  const missing = requireFacts && !facts.length ? ['no facts recorded: call fact() for every number the lesson shows'] : [];
  return {
    missing,
    text: [
      lines.length ? `printed:\n${lines.join('\n').slice(0, 1500)}` : '',
      `facts (${facts.length}):\n${facts.join('\n').slice(0, 4000)}`, `answer: ${JSON.stringify(out.answer)}`,
      check.problem ? `check: ${check.problem}` : check.option
        ? `check: matches option ${check.option}. Wrong options are built from common mistakes, so confirm your program computes the asked quantity.`
        : 'check: an open question: the value is the answer',
      ...missing.map((m) => `missing: ${m}`),
    ].filter(Boolean).join('\n\n'),
  };
}

export async function runTool(q, code) {
  const run = await runPythonAsync(wrapSolver(code));
  if (!run.ok) return { text: `the program failed:\n${String(run.error).slice(0, 2000)}` };
  let out;
  try { out = JSON.parse(run.stdout.trim().split('\n').pop()); } catch { return { text: 'the program printed no result (do not print after the last line)' }; }
  Object.assign(run, { facts: out.facts || {}, computed: out.computed || {}, answer: out.answer });
  const check = verifyAnswer({ options: q.options }, out.answer);
  const { missing, text } = formatRunFeedback(run.stdout, out, check);
  return { run, ok: !check.problem && !missing.length, text };
}
export const toolResult = async (q, code, opts) => (await runTool(q, code, opts)).text;

export function solutionKey(q, constants) {
  const n = (x) => String(x || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  return createHash('sha256').update(JSON.stringify([n(q.text), (q.options || []).map(n), n(constants)])).digest('hex').slice(0, 24);
}

const UNITS = ('g kg mg μg L mL dL μL M mM μM nM m cm mm nm pm km μm Å mol mmol μmol K °C °F J kJ MJ cal kcal eV keV MeV ' +
  'W kW Pa kPa MPa atm bar torr mmHg s ms min h Hz kHz MHz N kN V mV A mA amu Da ppm % T').split(' ');
const UNIT_OF = new Map();
for (const u of UNITS) UNIT_OF.set(u.length === 1 ? u : u.toLowerCase(), u.length === 1 ? u : UNIT_OF.has(u.toLowerCase()) ? null : u);
const unitOf = (tok) => (tok.length === 1 ? (UNITS.includes(tok) ? tok : null) : UNIT_OF.get(tok.toLowerCase()) ?? (UNITS.includes(tok) ? tok : null));

function scan(text) {
  const quantities = [];
  const rest = fold(text).replace(/((?:(?<=^|[\s(=^,;:\[])-)?\d+(?:[.,]\d+)*)(?:(\s*)(°?[A-Za-zÅμ%]+))?/g, (_, n, space, word) => {
    const unit = word && unitOf(word);
    quantities.push(unit ? `${n} ${unit}` : n);
    return unit ? ' ' : ` ${space ?? ''}${word ?? ''}`;
  });
  return { quantities, rest };
}

const STOP = new Set('a an the of in on at to for and or is are was were be been being by with as that this these those it its from into than then there their what which who whom when where how do does did has have had will would can could should shall may might must if so such also each per'.split(' '));
const MEANING = new Set('not no none never except only all false true incorrect correct least most maximum minimum max min increase increases increased decrease decreases decreased higher lower greater smaller larger largest smallest strongest weakest stronger weaker more less fewer before after initial final first last total net average molar molal'.split(' '));
const wordsOf = (text) => (scan(text).rest.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((w) => !/^\d+$/.test(w) && !STOP.has(w));
const misread = (w) => w.replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/[i1|]/g, 'l').replace(/0/g, 'o');

export function questionFingerprint(q, constants) {
  const options = (q.options || []).map((o) => { const x = scan(o); return `${x.quantities.join('|')}#${x.rest.replace(/[\s.,]+/g, '')}`; });
  const loose = createHash('sha256').update(JSON.stringify([scan(q.text).quantities, options, fold(constants).replace(/[\s.,;:]+/g, '')])).digest('hex').slice(0, 24);
  return { exact: solutionKey(q, constants), loose, words: wordsOf(q.text) };
}

function nearWords(a, b) {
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
  return a.length && b.length && dp[0] / Math.max(a.length, b.length) >= 0.85 && onlyA.length + onlyB.length <= 3
    && !(onlyA.length && onlyB.length) && ![...onlyA, ...onlyB].some((w) => MEANING.has(w));
}

export const sameQuestion = (x, y) => x.exact === y.exact || (x.loose === y.loose && nearWords(x.words, y.words));

function findShared(dir, fp) {
  const exact = readJsonSafeSync(join(dir, `${fp.exact}.json`));
  if (exact) return { record: exact, match: 'exact' };
  for (const e of readJsonSafeSync(join(dir, 'index', `${fp.loose}.json`)) || []) {
    if (e.v !== 2 || !nearWords(e.words, fp.words)) continue;
    const record = readJsonSafeSync(join(dir, `${e.key}.json`));
    if (record) return { record, match: 'fuzzy' };
  }
  return null;
}

async function storeShared(dir, fps, text) {
  mkdirSync(join(dir, 'index'), { recursive: true });
  for (const fp of fps) {
    writeAtomicSync(join(dir, `${fp.exact}.json`), text);
    const file = join(dir, 'index', `${fp.loose}.json`), release = await solveLock(`${file}.lock`, { poll: 20 });
    try {
      const list = readJsonSafeSync(file) || [];
      if (!list.some((e) => e.key === fp.exact)) writeAtomicSync(file, JSON.stringify([...list, { v: 2, key: fp.exact, words: fp.words }]));
    } finally { release(); }
  }
}

export async function solveLock(file, { log = () => {}, wait = 10 * 60e3, poll = 250 } = {}) {
  mkdirSync(join(file, '..'), { recursive: true });
  for (let told = false, end = Date.now() + wait; ;) {
    try { writeFileSync(file, String(process.pid), { flag: 'wx' }); return () => rmSync(file, { force: true }); }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
    const pid = Number(readJsonSafeSync(file));
    let alive = true;
    if (pid) try { process.kill(pid, 0); } catch (e) { alive = e.code === 'EPERM'; }
    if (!alive) { rmSync(file, { force: true }); continue; }
    if (Date.now() > end) return () => {};
    if (!told) { log('this question is being solved already (solving ahead); waiting for that solution'); told = true; }
    await sleep(poll);
  }
}

const cacheKey = (q, constants, llm, files) => createHash('sha1')
  .update(JSON.stringify([q.text, q.options, q.key, constants, llm,
    files.map((f) => [f.mimeType, createHash('sha256').update(f.data || '').digest('hex')])])).digest('hex').slice(0, 12);

function stripTwin(r) {
  if (!r?.run) return r;
  const { twin, twin_python, ...solved } = r.solved || {};
  const drop = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => !/^twin_?/i.test(k)));
  return { ...r, solved, run: { ...r.run, facts: drop(r.run.facts), ...(r.run.computed && { computed: drop(r.run.computed) }) } };
}

export async function solve(args) {
  const { q, constants, files = [], llm, cacheDir = null, log = console.log } = args;
  if (!cacheDir) return solveUnlocked(args);
  const release = await solveLock(join(cacheDir, `${q.id}-${cacheKey(q, constants, llm, files)}.lock`), { log: (m) => log(`${q.id}: ${m}`) });
  try { return await solveUnlocked(args); } finally { release(); }
}

async function solveUnlocked({ q, constants, files = [], llm, fallbackLlm = process.env.SOLVER_FALLBACK || null,
  tools = process.env.APP_SOLVER_TOOLS !== '0', mode = process.env.APP_SOLVER_MODE || 'adaptive',
  cacheDir = null, sharedDir = null, outDir, log = console.log, replayState = null }) {
  const ai = join(outDir, 'ai');
  mkdirSync(ai, { recursive: true });
  const ctx = { q, constants, files, tools, ai, calls: [], count: {}, spent: 0, log, replayState }, summary = {};
  const fp = questionFingerprint(q, constants);
  const cacheFile = cacheDir && join(cacheDir, `${q.id}-${cacheKey(q, constants, llm, files)}.json`);
  const keep = async (record, fps, sharedQ = record.q) => {
    if (cacheFile) { mkdirSync(cacheDir, { recursive: true }); writeAtomicSync(cacheFile, JSON.stringify(record)); }
    if (sharedDir && fps.length) await storeShared(sharedDir, fps, JSON.stringify({ ...record, q: sharedQ }));
  };
  const finish = (r, agreement) => {
    summary.question = { id: r.q.id, text: r.q.text, options: r.q.options || [] };
    writeFileSync(join(ai, 'facts.json'), JSON.stringify({ facts: r.run.facts, computed: r.run.computed || {}, answer: r.run.answer }, null, 1));
    const v = r.verified;
    const brief = (x, n) => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim().slice(0, n) : '');
    emit('solved', { option: v.option ?? null, value: v.value ?? null, unit: v.unit || '', agreement,
      asked: brief(r.solved?.asked, 200), idea: brief(r.solved?.big_idea, 240), trap: brief(r.solved?.trap, 240),
      steps: (Array.isArray(r.solved?.steps) ? r.solved.steps : []).map((x) => brief(x, 160)).filter(Boolean).slice(0, 5) });
    log(`${r.q.id}: answer ${v.option ?? ''}${v.value != null ? ` (${+v.value.toPrecision(7)})` : ''}${q.key ? ', matches the key' : ', no key to compare with'}; ${Object.keys(r.run.facts).length} facts; ${agreement}`);
    return { q: r.q, solved: r.solved, run: { facts: r.run.facts, computed: r.run.computed || {}, answer: r.run.answer }, verified: v, calls: ctx.calls, summary };
  };

  let found = cacheFile && existsSync(cacheFile) ? { record: readJsonSafeSync(cacheFile), cached: true } : null;
  if (!found && sharedDir) {
    const s = findShared(sharedDir, fp);
    if (s && q.key && s.record.verified?.option && s.record.verified.option !== q.key) log(`${q.id}: shared solution answers ${s.record.verified.option}, key says ${q.key}; solving again`);
    else if (s) found = { ...s, cached: 'shared' };
  }
  if (found?.record) {
    const c = found.record, r = stripTwin({ q: found.cached === true ? c.q : { ...c.q, id: q.id, key: q.key }, solved: c.solved, run: c.run, verified: c.verified });
    if (c.corrected) summary.corrected = c.corrected;
    summary.solver = { cached: found.cached, ...(found.match === 'fuzzy' && { match: 'fuzzy' }), agreement: 'cached', answer: r.run.answer, facts: Object.keys(r.run.facts).length };
    log(found.cached === true ? `${q.id}: reusing cached solution` : `${q.id}: reusing shared solution${found.match === 'fuzzy' ? ' (fuzzy)' : ''}`);
    if (found.cached !== true) await keep({ ...c, ...r }, found.match === 'fuzzy' ? [fp] : [], c.q);
    return finish(r, 'cached');
  }

  const first = process.env.APP_SOLVER_EFFORT || (mode === 'single' ? SOLVER_EFFORT.single : SOLVER_EFFORT.pair);
  const firstLlm = llm.includes('#') ? llm : atEffort(llm, first);
  const high = process.env.APP_SOLVER_ESCALATE || SOLVER_EFFORT.escalate, highLlm = atEffort(llm, high);
  const fallback = fallbackLlm && fallbackLlm.split('#')[0] !== llm.split('#')[0] ? (fallbackLlm.includes('#') ? fallbackLlm : atEffort(fallbackLlm, high)) : null;
  const tried = [];
  const attempt = async (track, model, opts = {}) => {
    const slot = tried.push(null) - 1, t0 = Date.now();
    const r = await solveOnce(ctx, track, model, opts).catch((e) => { if (e.needResponse) throw e; return { track, model, q, problem: e.message }; });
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
    if (!passes(chosen)) { agreement = 'escalated'; chosen = await escalate('the single solve failed'); }
  } else if (q.key) {
    chosen = await attempt('solver', firstLlm);
    agreement = 'key';
    if (!passes(chosen)) { agreement = 'escalated'; chosen = await escalate(chosen.problem ? 'the solve failed' : `solver answered ${chosen.verified.option}, key says ${q.key}`); }
  } else if (mode === 'adaptive') {
    // An open question always needs a second, independent solve: start it with the first instead of after it.
    const second = !q.options?.length ? attempt('solver-b', firstLlm, { second: true }) : null;
    second?.catch(() => {});
    chosen = await attempt('solver', firstLlm);
    if (second && !passes(chosen)) { await second.catch(() => {}); agreement = 'escalated'; chosen = await escalate('the solve failed'); }
    else if (second) {
      const b = await second;
      agreement = 'agree';
      if (!passes(b) || !sameAnswer(chosen, b)) { agreement = 'escalated'; chosen = await escalate(!passes(b) ? 'the verification solve failed' : `the two solves disagree (${said(chosen)} and ${said(b)})`); }
    } else if (passes(chosen) && chosen.verified.option != null && !chosen.corrected && (chosen.rounds === 1 || chosen.mechanicalRetry)) agreement = 'verified-single';
    else if (!passes(chosen)) { agreement = 'escalated'; chosen = await escalate('the solve failed'); }
    else {
      const b = await attempt('solver-b', firstLlm, { second: true });
      agreement = 'agree';
      if (!passes(b) || !sameAnswer(chosen, b)) { agreement = 'escalated'; chosen = await escalate(!passes(b) ? 'the verification solve failed' : `the two solves disagree (${said(chosen)} and ${said(b)})`); }
    }
  } else {
    const [a, b] = await Promise.all([attempt('solver', firstLlm), attempt('solver-b', firstLlm, { second: true })]);
    chosen = a; agreement = 'agree';
    if (a.problem || b.problem || !sameAnswer(a, b)) { agreement = 'escalated'; chosen = await escalate(a.problem || b.problem ? 'a solve failed' : `the two solves disagree (${said(a)} and ${said(b)})`); }
  }
  summary.solver = { agreement, model: chosen.model, problem: chosen.problem, answer: chosen.run?.answer, facts: chosen.run?.facts && Object.keys(chosen.run.facts).length,
    tracks: tried.map((r) => ({ track: r.track, model: r.model, answer: said(r), problem: r.problem, calls: ctx.calls.filter((c) => c.track === r.track).length, ms: r.ms })) };
  const fail = (message) => Object.assign(new Error(message), { solve: { calls: ctx.calls, summary } });
  if (chosen.problem) throw fail(`${q.id}: the solver failed${tried.length > 1 ? ` (${tried.map((r) => `${r.track} ${said(r)}`).join(', ')})` : ' twice'}: ${chosen.problem}`);
  if (chosen.corrected) summary.corrected = chosen.corrected;
  summary.question = { id: chosen.q.id, text: chosen.q.text, options: chosen.q.options || [] };
  if (q.key && chosen.verified.option !== q.key) { summary.verdict = `solver answered ${chosen.verified.option}, key says ${q.key}`; throw fail(`${q.id}: ${summary.verdict}; no lesson written`); }
  const clean = stripTwin(chosen);
  await keep({ q: clean.q, solved: clean.solved, run: { facts: clean.run.facts, computed: clean.run.computed || {}, answer: clean.run.answer },
    verified: clean.verified, corrected: clean.corrected, agreement },
  [fp, questionFingerprint(clean.q, constants)].filter((x, i, all) => all.findIndex((y) => y.exact === x.exact) === i));
  return finish(clean, agreement);
}

async function ask(ctx, track, model, system, messages, extra = {}) {
  if (ctx.spent >= BUDGET()) throw new Error(`the question used its budget of ${BUDGET()} output tokens`);
  const n = (ctx.count[track] = (ctx.count[track] || 0) + 1);
  writeFileSync(join(ctx.ai, `${track}-${n}.prompt.txt`), `${system}\n\n${messages.map((m) => `--- ${m.role}\n${m.content || ''}${m.tool_calls ? `\n${JSON.stringify(m.tool_calls)}` : ''}`).join('\n\n')}`);
  ctx.log(`${ctx.q.id}: solver call ${n} (${track}, ${model}${extra.tools ? ', with run_python' : ''})...`);
  const req = { stage: track, system, messages, json: true, maxTokens: CAP, log: ctx.log, ...(ctx.replayState && { replayState: ctx.replayState }), ...extra };
  const r = await completeWithCap(model, req, { label: `${ctx.q.id}: solver call ${n} (${track})`, log: ctx.log });
  writeFileSync(join(ctx.ai, `${track}-${n}.txt`), r.toolCalls?.length ? JSON.stringify({ tool_calls: r.toolCalls }, null, 1) : r.text);
  const c = { stage: 'solver', track, n, model, ...r.usage, ms: r.ms, finish: r.finish, ...(extra.tools && { toolCalls: r.toolCalls?.length || 0 }) };
  ctx.calls.push(c);
  ctx.spent += (c.output || 0) + (/^gemini:/.test(model) ? c.thinking || 0 : 0);
  emit('cost', { stage: 'solver', model, input: c.input ?? null, cached: c.cached ?? 0, output: c.output ?? null, thinking: c.thinking ?? 0, usd: c.cost ?? null, ms: c.ms });
  ctx.log(`${ctx.q.id}: solver call ${n} (${track}): ${c.input ?? '?'} in (${c.cached ?? 0} cached), ${c.output ?? '?'} out, ${c.thinking ?? 0} thinking, ${(r.ms / 1000).toFixed(0)} s, ${dollars(c.cost)}${r.toolCalls?.length ? `, ran ${r.toolCalls.length} program(s)` : ''}`);
  return r;
}

async function solveOnce(ctx, track, model, { second = false } = {}) {
  const sent = await filesForAsync(model, ctx.files);
  const msgs = [{ role: 'user', content: solverPrompt(ctx.q, ctx.constants, { attached: sent.length > 0, second }), files: sent }];
  const isVerifier = second, alwaysTools = process.env.APP_SOLVER_TOOLS === 'always';
  const isLowPrimary = track === 'solver' && !['high', 'max'].includes(parseModel(model).effort || 'low');
  let lastRun = null;
  const result = { track, model, q: ctx.q, problem: null, rounds: 0 };
  for (let round = 1; round <= 2; round++) {
    result.rounds = round;
    const useTools = !isVerifier && ctx.tools && (track === 'solver-high' || track === 'solver-fallback' || alwaysTools || !isLowPrimary);
    const sys = isVerifier ? VERIFIER_SYSTEM : (useTools ? SOLVER_SYSTEM + SOLVER_TOOLS : SOLVER_SYSTEM);
    let text;
    if (useTools) {
      const convo = [...msgs];
      for (let runs = 0; ;) {
        const r = await ask(ctx, track, model, sys, convo, { tools: [RUN_PYTHON] });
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
          else { const t = await runTool(result.q, code); if (t.run) lastRun = { code, run: t.run }; content = t.text; }
          convo.push({ role: 'tool', tool_call_id: tc.id, name: tc.function?.name, content });
        }
      }
    } else text = (await ask(ctx, track, model, sys, msgs, isVerifier ? { maxTokens: VERIFIER_CAP } : {})).text;
    let problem = null, feedback = '';
    try {
      const solved = parseJsonAnswer(text);
      if (isVerifier) { if (!solved?.python) throw new Error('missing "python"'); }
      else for (const k of ['big_idea', 'python']) if (!solved[k]) throw new Error(`missing "${k}"`);
      const fixed = solved.question, q = ctx.q;
      // A copy that differs only in how it is written (LaTeX, subscripts, spacing) is the same question, not a correction.
      const same = (a, b) => normQuestion(a) === normQuestion(b);
      if (sent.length && fixed?.text && (!same(fixed.text, q.text) || (fixed.options || []).length !== (q.options || []).length
        || (fixed.options || []).some((o, i) => !same(o, q.options[i])))) {
        result.corrected = { before: { text: q.text, options: q.options }, after: { text: fixed.text, options: fixed.options || [] } };
        result.q = { ...q, text: fixed.text.trim(), options: Array.isArray(fixed.options) ? fixed.options.map(String) : q.options };
        ctx.log(`${q.id}: ${track} corrected the question from the original`);
      }
      const run = lastRun && (SAME_PROGRAM.test(String(solved.python)) || solved.python === lastRun.code)
        ? (solved.python = lastRun.code, { ...lastRun.run }) : await runPythonAsync(wrapSolver(solved.python));
      if (!run.ok) problem = `your Python failed:\n${run.error}`;
      else {
        const out = JSON.parse(run.stdout.trim().split('\n').pop());
        Object.assign(run, { facts: out.facts || {}, computed: out.computed || {}, answer: out.answer });
        if (!isVerifier && (!Array.isArray(solved.steps) || !solved.steps.length)) {
          const steps = deriveSteps(run.facts);
          if (steps.length) solved.steps = steps;
        }
        if (!isVerifier && !Object.keys(run.facts).length) problem = 'your Python recorded no facts';
        else { result.verified = verifyAnswer(result.q, run.answer); problem = result.verified.problem ?? null; }
        if (problem) feedback = formatRunFeedback(run.stdout, out, result.verified || verifyAnswer({ options: result.q.options }, run.answer), { requireFacts: !isVerifier }).text;
      }
      Object.assign(result, { solved, run });
    } catch (e) { problem = `your answer could not be used: ${e.message}`; }
    result.problem = problem;
    if (!problem) break;
    if (round === 1) {
      result.mechanicalRetry = isMechanicalFailure(problem);
      ctx.log(`${ctx.q.id}: ${track} problem: ${problem}`);
      msgs.push({ role: 'assistant', content: text }, { role: 'user', content: `${problem}${feedback ? `\n\n${feedback}` : ''}\nReturn the complete corrected JSON.` });
    }
  }
  return result;
}
