// Question → solution proven by code. One solve; a second, independent one unless an answer key or a numeric option the
// program landed on already pins the answer; a disagreement goes to one high-effort solve.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit } from '../events.mjs';
import { parseOptionQuantity, sameQuestionText } from '../shared/question.mjs';
import { LETTERS } from '../shared/text.mjs';
import { inUnit, unitKey } from '../shared/units.mjs';
import { atEffort, completeWithCap, filesFor, parseJsonAnswer } from './provider.mjs';
import { programOf, runProgram } from './program.mjs';
import { SOLVER_SYSTEM, VERIFIER_SYSTEM, solverPrompt } from './solver-prompts.mjs';

export function verifyAnswer(q, ans) {
  const exact = typeof ans?.exact === 'string' && ans.exact.trim() ? ans.exact.trim() : '';
  const val = typeof ans?.value === 'number' && Number.isFinite(ans.value) ? ans.value : null;
  let option = typeof ans?.option === 'string' && ans.option.trim() ? ans.option.trim().toUpperCase() : LETTERS[(q.options || []).findIndex((o) => ans?.choice && sameQuestionText(o, ans.choice))] || null;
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

// Several results written as one text never match word for word: the numbers in them do (one may be in cm, the other in m).
const resultsIn = (text) => [...new Set((String(text).match(/\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi) || []).map(Number))].filter((v) => v && v.toExponential().split('e')[0].replace('.', '').length >= 3);
const alike = (x, y) => { const r = Math.abs(x / y); return Math.abs(r / 10 ** Math.round(Math.log10(r)) - 1) <= 0.005; };
function sameResults(a, b) {
  const [few, many] = [a, b].map((v) => (v.value != null ? [v.value] : resultsIn(v.exact))).sort((x, y) => x.length - y.length);
  return few.length >= (a.value != null || b.value != null ? 1 : 2) && few.every((x) => many.some((y) => alike(x, y)));
}

export function sameAnswer(a, b) {
  if (JSON.stringify(a.q.options || []) !== JSON.stringify(b.q.options || [])) return false;
  if ((a.verified.option || b.verified.option) && a.verified.option !== b.verified.option) return false;
  const x = a.verified.value, y = b.verified.value;
  if (x == null && y == null) {
    if (a.verified.option) return unitKey(a.verified.unit) === unitKey(b.verified.unit);
    return Boolean(a.verified.exact && b.verified.exact && (sameQuestionText(a.verified.exact, b.verified.exact) || sameResults(a.verified, b.verified)));
  }
  if (x == null || y == null) return !a.verified.option && sameResults(a.verified, b.verified);
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return false;
  const ua = String(a.verified.unit ?? '').trim(), ub = String(b.verified.unit ?? '').trim();
  if (Boolean(ua) !== Boolean(ub)) return false;
  const yInA = ua ? inUnit({ value: y, unit: ub }, ua) : y;
  if (yInA == null || !Number.isFinite(yInA)) return false;
  return Math.abs(x - yInA) <= Math.max(0.005 * Math.max(Math.abs(x), Math.abs(yInA)), 1e-9);
}

/** Runs a solution's program and judges its answer: { run, verified, problem, mismatch, feedback }. */
export async function executeSolverCode(q, code) {
  const out = await runProgram(code);
  if (out.error) return { problem: `your Python failed:\n${out.error.slice(0, 2000)}`, feedback: '' };
  // A program that named no result with fact() still computed them: its own variables are the facts.
  const facts = Object.keys(out.facts).length ? out.facts : Object.fromEntries(Object.entries(out.computed).map(([k, value]) => [k, { value, unit: '', means: '' }]));
  const v = verifyAnswer(q, out.answer);
  const shown = Object.entries(facts).map(([k, f]) => `${k} = ${typeof f.value === 'number' ? +f.value.toPrecision(8) : f.value}${f.unit ? ` ${f.unit}` : ''}`).join('\n').slice(0, 4000);
  return { run: { ...out, facts }, verified: v, problem: v.problem || null, mismatch: v.kind === 'mismatch', feedback: `facts:\n${shown}\n\nanswer: ${JSON.stringify(out.answer)}` };
}

async function solveOnce(cx, track, model, { q = cx.q, check = false } = {}) {
  const files = filesFor(model, cx.files), result = { track, model, q, problem: null };
  const messages = [{ role: 'user', content: solverPrompt(q, cx.constants, { attached: files.length > 0, second: check }), files }];
  for (let n = 1; n <= 2; n++) {
    const system = check ? VERIFIER_SYSTEM : SOLVER_SYSTEM;
    writeFileSync(join(cx.ai, `${track}-${n}.prompt.txt`), `${system}\n\n${messages.map((m) => `--- ${m.role}\n${m.content}`).join('\n\n')}`);
    const r = await completeWithCap(model, { stage: track, system, messages, json: true, maxTokens: check ? 4096 : 16384, log: cx.log }, { label: `${q.id}: ${track}`, log: cx.log });
    writeFileSync(join(cx.ai, `${track}-${n}.txt`), r.text);
    cx.calls.push({ stage: 'solver', track, n, model, ...r.usage, ms: r.ms, finish: r.finish });
    emit('cost', { stage: 'solver', model, input: r.usage.input ?? null, cached: r.usage.cached ?? 0, output: r.usage.output ?? null, thinking: r.usage.thinking ?? 0, usd: r.usage.cost ?? null, ms: r.ms });
    let feedback = '';
    try {
      const solved = parseJsonAnswer(r.text), fixed = solved.question;
      solved.python = programOf(solved);
      if (!solved.python) throw new Error('missing "python"');
      if (typeof solved.steps === 'string') solved.steps = solved.steps.split('\n').map((x) => x.trim()).filter(Boolean);
      if (files.length && fixed?.text && (!sameQuestionText(fixed.text, q.text) || (fixed.options || []).length !== (q.options || []).length
        || (fixed.options || []).some((o, i) => !sameQuestionText(o, q.options[i])))) {
        result.corrected = { before: { text: q.text, options: q.options }, after: { text: fixed.text, options: fixed.options || [] } };
        result.q = { ...q, text: fixed.text.trim(), options: Array.isArray(fixed.options) ? fixed.options.map(String) : q.options };
        cx.log(`${q.id}: ${track} corrected the question from the original`);
      }
      const ran = await executeSolverCode(result.q, solved.python);
      if (!Array.isArray(solved.steps) || !solved.steps.length) solved.steps = Object.values(ran.run?.facts || {}).filter((f) => !f.trap && f.means).map((f) => f.means).slice(0, 5);
      Object.assign(result, { solved, run: ran.run, verified: ran.verified, problem: ran.problem });
      result.mismatch ||= ran.mismatch;
      feedback = ran.feedback;
    } catch (e) { result.problem = `your answer could not be used: ${e.message}`; }
    if (!result.problem) break;
    cx.log(`${q.id}: ${track} problem: ${result.problem}`);
    messages.push({ role: 'assistant', content: r.text }, { role: 'user', content: `${result.problem}${feedback ? `\n\n${feedback}` : ''}\nReturn the complete corrected JSON.` });
  }
  return result;
}

/** Solves `q` and proves the answer. Throws (with the calls made, in e.solve) when no solve stands. */
export async function solve({ q, constants, files = [], llm, outDir, log = console.log }) {
  const cx = { q, constants, files, ai: join(outDir, 'ai'), calls: [], log }, tried = [];
  mkdirSync(cx.ai, { recursive: true });
  const attempt = async (track, effort, opts) => {
    const model = llm.includes('#') && effort === 'low' ? llm : atEffort(llm, effort);
    const r = await solveOnce(cx, track, model, opts).catch((e) => { return { track, model, q, problem: e.message }; });
    tried.push(r);
    return r;
  };
  const passes = (r) => !r.problem && (!q.key || r.verified.option === q.key);
  const said = (r) => (r.problem ? 'failed' : r.verified.option ?? (r.verified.value != null ? `${+r.verified.value.toPrecision(5)} ${r.verified.unit || ''}`.trim() : r.verified.exact));
  // An open question is always solved twice, side by side; a choice only when the first solve did not land on a number.
  const beside = !q.key && !q.options?.length ? attempt('solver-b', 'low', { check: true }) : null;
  beside?.catch(() => {});
  let best = await attempt('solver', 'low'), agreement = q.key ? 'key' : 'one-solve', why = passes(best) ? '' : best.problem ? 'the solve failed' : `solver answered ${best.verified.option}, key says ${q.key}`;
  if (!why && !q.key && (beside || best.verified.value == null || best.corrected || best.mismatch)) {
    const b = await (beside || attempt('solver-b', 'low', { check: true, q: best.q }));
    agreement = 'agree';
    if (!passes(b) || !sameAnswer(best, b)) why = passes(b) ? `the two solves disagree (${said(best)} and ${said(b)})` : 'the second solve failed';
  }
  if (why) {
    log(`${q.id}: ${why}; solving once more with high effort`);
    const first = best;
    agreement = 'escalated'; best = await attempt('solver-high', 'high');
    // A key can be wrong too (a misread sheet, a circled guess): two solves that agree against it are believed, and it is said.
    if (!best.problem && !passes(best) && !first.problem && sameAnswer(first, best)) agreement = 'against the key';
  }
  const summary = { solver: { agreement, tracks: tried.map((r) => ({ track: r.track, model: r.model, answer: said(r), problem: r.problem })) }, ...(best.corrected && { corrected: best.corrected }),
    question: { id: best.q.id, text: best.q.text, options: best.q.options || [] } };
  const fail = (message) => Object.assign(new Error(message), { solve: { calls: cx.calls, summary } });
  if (best.problem) throw fail(`${q.id}: the solver failed: ${best.problem}`);
  if (!passes(best) && agreement !== 'against the key') throw fail(`${q.id}: solver answered ${best.verified.option}, key says ${q.key}; no lesson written`);
  const { solved, run, verified: v } = best, brief = (x, n) => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim().slice(0, n) : '');
  const slips = (run.mistakes || []).filter((m) => m.value != null && m.says).slice(0, 4).map(({ name, value, says }) => ({ name, value, says }));
  writeFileSync(join(cx.ai, 'solution.json'), JSON.stringify({ solved, verified: v, facts: run.facts, computed: run.computed }, null, 1));
  emit('solved', { option: v.option ?? null, value: v.value ?? null, unit: v.unit || '', ...(v.exact && { exact: v.exact }), agreement, ...(agreement === 'against the key' && { key: q.key }), ...(slips.length && { mistakes: slips }),
    asked: brief(solved.asked, 200), idea: brief(solved.big_idea, 240), trap: brief(solved.trap, 240), steps: solved.steps.map((x) => brief(x, 160)).filter(Boolean).slice(0, 5) });
  log(`${q.id}: answer ${said(best)}; ${Object.keys(run.facts).length} facts; ${agreement}`);
  return { q: best.q, solved, run, verified: v, calls: cx.calls, summary };
}
