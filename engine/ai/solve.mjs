// Question -> Python-verified solution with unified execute-and-reflect loop, adaptive verification, shared cache, and locking.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import { emit } from '../events.mjs';
import { readJsonSafeSync, writeAtomicSync } from '../shared/fs.mjs';
import { parseOptionQuantity, questionFingerprint, sameQuestion, sameQuestionText, solutionKey } from '../shared/question.mjs';
import { LETTERS } from '../shared/text.mjs';
import { inUnit, unitKey } from '../shared/units.mjs';
import { dollars } from './prices.mjs';
import { atEffort, completeWithCap, filesForAsync, parseJsonAnswer } from './provider.mjs';
import { runPythonAsync } from './python.mjs';
import { SOLVER_SYSTEM, VERIFIER_SYSTEM, solverPrompt, wrapSolver } from './solver-prompts.mjs';

export const SOLVER_EFFORT = { pair: 'low', escalate: 'high', single: 'low' };
const CAP = 16384, VERIFIER_CAP = 4096;
const BUDGET = () => Number(process.env.APP_SOLVE_TOKEN_BUDGET || 40000);

function deriveSteps(facts) {
  return Object.values(facts || {})
    .filter((f) => f && f.trap !== true && typeof f.means === 'string' && f.means.trim())
    .map((f) => f.means.trim())
    .slice(0, 5);
}

export function verifyAnswer(q, ans) {
  const exact = typeof ans?.exact === 'string' && ans.exact.trim() ? ans.exact.trim() : '';
  const val = typeof ans?.value === 'number' && Number.isFinite(ans.value) ? ans.value : null;
  let option = typeof ans?.option === 'string' && ans.option.trim() ? ans.option.trim().toUpperCase() : ans?.option;
  if (!ans || (!option && val == null && !exact)) {
    const bad = ans?.text ?? (ans?.value != null ? ans.value : null);
    return {
      problem: bad != null
        ? `the answer is not a finite number (${String(bad).slice(0, 80)}): call answer() with its numeric value`
        : 'the program did not call answer()',
      kind: 'mechanical',
    };
  }
  if (!q.options?.length) {
    return val != null || exact
      ? { option: null, value: val, unit: ans.unit, ...(exact && { exact }) }
      : { problem: 'an open question needs answer(value) or answer(exact=...)', kind: 'mechanical' };
  }
  const quantities = q.options.map(parseOptionQuantity);
  if (quantities.every(Boolean) && val == null) {
    return { problem: 'numeric options need answer(value, unit=...)', kind: 'mechanical' };
  }
  if (val != null && quantities.some(Boolean)) {
    const picked = typeof option === 'string' && option.length === 1 ? LETTERS.indexOf(option) : -1;
    if (!option || picked < 0 || quantities[picked]) {
      const pairs = quantities.map((o) => {
        if (!o) return null;
        const v = ans.unit && o.unit ? inUnit(o, ans.unit) : o.value;
        if (!Number.isFinite(v)) return null;
        const d = Math.abs(val - v);
        return { v, d, rel: d / Math.max(Math.abs(v), 1e-9), within: d <= Math.max(0.015 * Math.abs(v), 1e-9) };
      });
      const valid = pairs.filter(Boolean);
      if (!valid.length) return { problem: `no numeric option is compatible with the computed unit ${ans.unit}`, kind: 'mismatch' };
      const bestRel = Math.min(...valid.map((p) => p.rel));
      const bestIdx = pairs.findIndex((p) => p && p.rel === bestRel);
      const k = picked >= 0 && pairs[picked] && pairs[picked].rel <= bestRel + 1e-12 ? picked : bestIdx;
      if (!pairs[k].within) {
        return { problem: `the computed answer ${val} is more than 1.5% away from every option (closest ${LETTERS[k]}) ${q.options[k]}`, kind: 'mismatch' };
      }
      if (!option) {
        const close = pairs.map((p, i) => (p && (p.d <= Math.max(0.001 * Math.abs(p.v), 1e-9) || Math.abs(p.rel - bestRel) <= 1e-12) ? LETTERS[i] : null)).filter(Boolean);
        if (close.length > 1) {
          return { problem: `multiple numeric options (${close.join(', ')}) match ${val}; pick the exact option`, kind: 'mismatch' };
        }
      } else if (option !== LETTERS[k]) {
        return { problem: `the program picked ${option}, but the closest option to ${val} is ${LETTERS[k]}`, kind: 'mismatch' };
      }
      option = LETTERS[k];
    }
  }
  if (!option || !LETTERS.slice(0, q.options.length).includes(option)) {
    return { problem: `no valid option chosen (${option})`, kind: 'mechanical' };
  }
  return { option, value: val, unit: ans.unit, ...(exact && { exact }) };
}

export function sameAnswer(a, b) {
  if (JSON.stringify(a.q.options || []) !== JSON.stringify(b.q.options || [])) return false;
  if ((a.verified.option || b.verified.option) && a.verified.option !== b.verified.option) return false;
  const x = a.verified.value, y = b.verified.value;
  if (x == null && y == null) {
    if (a.verified.exact || b.verified.exact) {
      return Boolean(a.verified.exact && b.verified.exact && sameQuestionText(a.verified.exact, b.verified.exact));
    }
    return Boolean(a.verified.option && unitKey(a.verified.unit) === unitKey(b.verified.unit));
  }
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return false;
  const ua = String(a.verified.unit ?? '').trim(), ub = String(b.verified.unit ?? '').trim();
  if (Boolean(ua) !== Boolean(ub)) return false;
  const yInA = ua ? inUnit({ value: y, unit: ub }, ua) : y;
  if (yInA == null || !Number.isFinite(yInA)) return false;
  return Math.abs(x - yInA) <= Math.max(0.005 * Math.max(Math.abs(x), Math.abs(yInA)), 1e-9);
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

export async function executeSolverCode(q, code, { requireFacts = true } = {}) {
  const run = await runPythonAsync(wrapSolver(code));
  if (!run.ok) return { ok: false, run, kind: 'mechanical', problem: `your Python failed:\n${String(run.error).slice(0, 2000)}`, feedback: '' };
  let out;
  try { out = JSON.parse(run.stdout.trim().split('\n').pop()); }
  catch { return { ok: false, run, kind: 'mechanical', problem: 'the program printed no result (do not print after the last line)', feedback: '' }; }
  Object.assign(run, { facts: out.facts || {}, computed: out.computed || {}, answer: out.answer });
  const verified = verifyAnswer(q, run.answer);
  const { missing, text } = formatRunFeedback(run.stdout, out, verified, { requireFacts });
  const problem = missing.length ? 'your Python recorded no facts' : verified.problem ?? null;
  const kind = missing.length ? 'mechanical' : verified.kind ?? null;
  return { ok: !problem, run, out, verified, problem, kind, feedback: text };
}

function findShared(dir, fp) {
  const exact = readJsonSafeSync(join(dir, `${fp.exact}.json`));
  if (exact) return { record: exact, match: 'exact' };
  for (const e of readJsonSafeSync(join(dir, 'index', `${fp.loose}.json`)) || []) {
    if (e.v !== 2 || !sameQuestion({ exact: '', loose: fp.loose, words: e.words }, fp)) continue;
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

export async function solve(args) {
  const { q, constants, files = [], llm, cacheDir = null, log = console.log } = args;
  if (!cacheDir) return solveUnlocked(args);
  const release = await solveLock(join(cacheDir, `${q.id}-${cacheKey(q, constants, llm, files)}.lock`), { log: (m) => log(`${q.id}: ${m}`) });
  try { return await solveUnlocked(args); } finally { release(); }
}

async function solveUnlocked({ q, constants, files = [], llm, fallbackLlm = process.env.SOLVER_FALLBACK || null,
  mode = process.env.APP_SOLVER_MODE || 'adaptive', cacheDir = null, sharedDir = null, outDir, log = console.log, replayState = null }) {
  const ai = join(outDir, 'ai');
  mkdirSync(ai, { recursive: true });
  const ctx = { q, constants, files, ai, calls: [], count: {}, spent: 0, log, replayState }, summary = {};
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
    emit('solved', { option: v.option ?? null, value: v.value ?? null, unit: v.unit || '', ...(v.exact && { exact: v.exact }), agreement,
      asked: brief(r.solved?.asked, 200), idea: brief(r.solved?.big_idea, 240), trap: brief(r.solved?.trap, 240),
      steps: (Array.isArray(r.solved?.steps) ? r.solved.steps : []).map((x) => brief(x, 160)).filter(Boolean).slice(0, 5) });
    const shown = v.value != null ? ` (${+v.value.toPrecision(7)})` : v.exact ? ` (${v.exact})` : '';
    log(`${r.q.id}: answer ${v.option ?? ''}${shown}${q.key ? ', matches the key' : ', no key to compare with'}; ${Object.keys(r.run.facts).length} facts; ${agreement}`);
    return { q: r.q, solved: r.solved, run: { facts: r.run.facts, computed: r.run.computed || {}, answer: r.run.answer }, verified: v, calls: ctx.calls, summary };
  };

  let found = cacheFile && existsSync(cacheFile) ? { record: readJsonSafeSync(cacheFile), cached: true } : null;
  if (!found && sharedDir) {
    const s = findShared(sharedDir, fp);
    if (s && q.key && s.record.verified?.option && s.record.verified.option !== q.key) log(`${q.id}: shared solution answers ${s.record.verified.option}, key says ${q.key}; solving again`);
    else if (s) found = { ...s, cached: 'shared' };
  }
  if (found?.record) {
    const c = found.record, r = { q: found.cached === true ? c.q : { ...c.q, id: q.id, key: q.key }, solved: c.solved, run: c.run, verified: c.verified };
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
    const r = await solveOnce(ctx, track, model, opts).catch((e) => { if (e.needResponse) throw e; return { track, model, q: opts.qOverride || q, problem: e.message }; });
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
  const said = (r) => (r.problem ? 'failed' : r.verified.option ?? (r.verified.value != null ? `${+r.verified.value.toPrecision(5)} ${r.verified.unit || ''}`.trim() : r.verified.exact || 'answer'));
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
    const second = !q.options?.length ? attempt('solver-b', firstLlm, { second: true }) : null;
    second?.catch(() => {});
    chosen = await attempt('solver', firstLlm);
    if (second && !passes(chosen)) { await second.catch(() => {}); agreement = 'escalated'; chosen = await escalate('the solve failed'); }
    else if (second) {
      const b = await second;
      agreement = 'agree';
      if (!passes(b) || !sameAnswer(chosen, b)) { agreement = 'escalated'; chosen = await escalate(!passes(b) ? 'the verification solve failed' : `the two solves disagree (${said(chosen)} and ${said(b)})`); }
    } else if (passes(chosen) && chosen.verified.option != null && chosen.verified.value != null && !chosen.corrected && !chosen.hadMismatch) {
      agreement = 'verified-single';
    } else if (!passes(chosen)) {
      agreement = 'escalated'; chosen = await escalate('the solve failed');
    } else {
      const b = await attempt('solver-b', firstLlm, { second: true, qOverride: chosen.q });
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
  await keep({ q: chosen.q, solved: chosen.solved, run: { facts: chosen.run.facts, computed: chosen.run.computed || {}, answer: chosen.run.answer },
    verified: chosen.verified, corrected: chosen.corrected, agreement },
  [fp, questionFingerprint(chosen.q, constants)].filter((x, i, all) => all.findIndex((y) => y.exact === x.exact) === i));
  return finish(chosen, agreement);
}

async function ask(ctx, track, model, system, messages, extra = {}) {
  if (ctx.spent >= BUDGET()) throw new Error(`the question used its budget of ${BUDGET()} output tokens`);
  const n = (ctx.count[track] = (ctx.count[track] || 0) + 1);
  writeFileSync(join(ctx.ai, `${track}-${n}.prompt.txt`), `${system}\n\n${messages.map((m) => `--- ${m.role}\n${m.content || ''}`).join('\n\n')}`);
  ctx.log(`${ctx.q.id}: solver call ${n} (${track}, ${model})...`);
  const req = { stage: track, system, messages, json: true, maxTokens: CAP, log: ctx.log, ...(ctx.replayState && { replayState: ctx.replayState }), ...extra };
  const r = await completeWithCap(model, req, { label: `${ctx.q.id}: solver call ${n} (${track})`, log: ctx.log });
  writeFileSync(join(ctx.ai, `${track}-${n}.txt`), r.text);
  const c = { stage: 'solver', track, n, model, ...r.usage, ms: r.ms, finish: r.finish };
  ctx.calls.push(c);
  ctx.spent += (c.output || 0) + (/^gemini:/.test(model) ? c.thinking || 0 : 0);
  emit('cost', { stage: 'solver', model, input: c.input ?? null, cached: c.cached ?? 0, output: c.output ?? null, thinking: c.thinking ?? 0, usd: c.cost ?? null, ms: c.ms });
  ctx.log(`${ctx.q.id}: solver call ${n} (${track}): ${c.input ?? '?'} in (${c.cached ?? 0} cached), ${c.output ?? '?'} out, ${c.thinking ?? 0} thinking, ${(r.ms / 1000).toFixed(0)} s, ${dollars(c.cost)}`);
  return r;
}

async function solveOnce(ctx, track, model, { second = false, qOverride = null } = {}) {
  const targetQ = qOverride || ctx.q, isVerifier = second;
  const sys = isVerifier ? VERIFIER_SYSTEM : SOLVER_SYSTEM;
  const maxTurns = track === 'solver-high' || track === 'solver-fallback' ? 3 : 2;
  const sent = await filesForAsync(model, ctx.files);
  const msgs = [{ role: 'user', content: solverPrompt(targetQ, ctx.constants, { attached: sent.length > 0, second }), files: sent }];
  const result = { track, model, q: targetQ, problem: null, rounds: 0, hadMismatch: false };
  for (let round = 1; round <= maxTurns; round++) {
    result.rounds = round;
    const text = (await ask(ctx, track, model, sys, msgs, isVerifier ? { maxTokens: VERIFIER_CAP } : {})).text;
    let problem = null, feedback = '';
    try {
      const solved = parseJsonAnswer(text);
      if (isVerifier) { if (!solved?.python) throw new Error('missing "python"'); }
      else for (const k of ['big_idea', 'python']) if (!solved[k]) throw new Error(`missing "${k}"`);
      const fixed = solved.question;
      if (sent.length && fixed?.text && (!sameQuestionText(fixed.text, targetQ.text) || (fixed.options || []).length !== (targetQ.options || []).length
        || (fixed.options || []).some((o, i) => !sameQuestionText(o, targetQ.options[i])))) {
        result.corrected = { before: { text: targetQ.text, options: targetQ.options }, after: { text: fixed.text, options: fixed.options || [] } };
        result.q = { ...targetQ, text: fixed.text.trim(), options: Array.isArray(fixed.options) ? fixed.options.map(String) : targetQ.options };
        ctx.log(`${targetQ.id}: ${track} corrected the question from the original`);
      }
      const exec = await executeSolverCode(result.q, solved.python, { requireFacts: !isVerifier });
      if (!isVerifier && exec.run?.facts && (!Array.isArray(solved.steps) || !solved.steps.length)) {
        const steps = deriveSteps(exec.run.facts);
        if (steps.length) solved.steps = steps;
      }
      Object.assign(result, { solved, run: exec.run, ...(exec.verified && { verified: exec.verified }) });
      problem = exec.problem;
      feedback = exec.feedback;
      if (exec.kind === 'mismatch') result.hadMismatch = true;
    } catch (e) { problem = `your answer could not be used: ${e.message}`; }
    result.problem = problem;
    if (!problem) break;
    if (round < maxTurns) {
      ctx.log(`${targetQ.id}: ${track} problem: ${problem}`);
      msgs.push({ role: 'assistant', content: text }, { role: 'user', content: `${problem}${feedback ? `\n\n${feedback}` : ''}\nReturn the complete corrected JSON.` });
    }
  }
  return result;
}
