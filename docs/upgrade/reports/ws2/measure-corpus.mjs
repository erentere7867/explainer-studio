// The recorded DeepSeek V4.1 Flash solver runs on the 2023 midterm (20 keyed questions), per configuration: answers
// right (a solve whose answer failed its checks counts as failed), calls, tokens, thinking, seconds, dollars; how often
// two independent runs agree and what their disagreements caught; how much of the written output is the twin problem
// and the echoed question; and the output speed (seconds per call against output tokens). Free: it only reads files.
//   node docs/upgrade/reports/ws2/measure-corpus.mjs [--corpus /home/ubuntu/explainer-studio]
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2), i = argv.indexOf('--corpus');
const MAIN = i < 0 ? '/home/ubuntu/explainer-studio' : argv[i + 1];
const keys = Object.fromEntries(JSON.parse(readFileSync(join(MAIN, 'evals/kim101e-2023-mt1.json'), 'utf8')).questions.map((q) => [q.id, q.key]));
const base = join(MAIN, 'out/kim101e-2023-mt1-deepseek');
const qs = readdirSync(base).filter((d) => /^q\d+$/.test(d)).sort();
const byTag = {}, calls = [];
for (const q of qs) for (const tag of readdirSync(join(base, q))) {
  const ai = join(base, q, tag, 'ai');
  if (!existsSync(join(ai, 'summary.json'))) continue;
  const s = JSON.parse(readFileSync(join(ai, 'summary.json'), 'utf8')), cs = s.calls.filter((c) => c.stage === 'solver');
  const sum = (k) => cs.reduce((a, c) => a + (c[k] || 0), 0);
  calls.push(...cs.filter((c) => c.ms));
  (byTag[tag] ||= []).push({ q, calls: cs.length, input: sum('input'), cached: sum('cached'), out: sum('output'), think: sum('thinking'), s: sum('ms') / 1000,
    cost: sum('cost'), answer: s.solver?.problem ? 'failed' : s.solver?.answer?.option, key: keys[q],
    tools: cs.some((c) => 'toolCalls' in c) });
}
console.log('configuration (all at high effort, DeepSeek\'s default)   n  right  calls  in  cached  out  thinking  s mean/median/max  $/question');
for (const [tag, rows] of Object.entries(byTag).filter(([, r]) => r.length >= 10)) {
  const n = rows.length, avg = (k) => rows.reduce((a, r) => a + r[k], 0) / n, sorted = rows.map((r) => r.s).sort((a, b) => a - b);
  const wrong = rows.filter((r) => r.answer !== r.key).map((r) => `${r.q}:${r.answer}`);
  console.log(`${tag}${rows.some((r) => r.tools) ? ' (run_python)' : ''}`.padEnd(58), n, `${n - wrong.length}/${n}${wrong.length ? ` [${wrong.join(' ')}]` : ''}`,
    avg('calls').toFixed(1), avg('input').toFixed(0), avg('cached').toFixed(0), avg('out').toFixed(0), avg('think').toFixed(0),
    `${avg('s').toFixed(1)}/${sorted[n >> 1].toFixed(1)}/${sorted[n - 1].toFixed(1)}`, `$${avg('cost').toFixed(5)}`);
}
console.log('\ntwo independent runs as an agreeing pair (wall time = the slower of the two):');
for (const [x, y] of [['solve-v3a', 'solve-v3b'], ['solve-v3a', 'solve-high-tools-v2'], ['solve-v3b', 'solve-high-tools-v2'], ['solve', 'solve-high']]) {
  const A = Object.fromEntries(byTag[x].map((r) => [r.q, r])), B = Object.fromEntries(byTag[y].map((r) => [r.q, r]));
  let agree = 0, wrongAgreed = 0, caught = 0, n = 0, wall = 0;
  for (const q of qs.filter((k) => A[k] && B[k])) {
    n++;
    const same = A[q].answer !== 'failed' && A[q].answer === B[q].answer;
    agree += same; wrongAgreed += same && A[q].answer !== A[q].key; caught += !same && (A[q].answer !== A[q].key || B[q].answer !== B[q].key);
    wall += Math.max(A[q].s, B[q].s);
  }
  console.log(`  ${x} + ${y}: ${agree}/${n} agree, ${wrongAgreed} wrong answers agreed on, ${caught} wrong or failed solves caught by a disagreement; wall ${(wall / n).toFixed(1)} s`);
}
// The written output (programs, tool calls and the final JSON; not thinking): the twin's share and the echoed question's.
let twin = 0, total = 0, question = 0, solves = 0;
for (const tag of ['solve-v3a', 'solve-v3b']) for (const q of qs) {
  const ai = join(base, q, tag, 'ai');
  if (!existsSync(ai)) continue;
  solves++;
  for (const f of readdirSync(ai).filter((n) => /^solver-\d+\.txt$/.test(n))) {
    const text = readFileSync(join(ai, f), 'utf8');
    let parts;
    if (/^\s*\{\s*"tool_calls"/.test(text)) parts = JSON.parse(text).tool_calls.map((t) => ({ code: JSON.parse(t.function.arguments).code }));
    else {
      try { const j = JSON.parse(text); parts = [{ code: j.python || '', twin: j.twin || '', question: JSON.stringify(j.question || ''), rest: JSON.stringify({ ...j, python: '', twin: '', question: '' }) }]; }
      catch { parts = [{ rest: text }]; }
    }
    for (const p of parts) {
      twin += (p.code || '').split('\n').filter((l) => /twin/i.test(l)).join('\n').length + (p.twin || '').length;
      question += (p.question || '').length;
      total += (p.code || '').length + (p.twin || '').length + (p.rest || '').length + (p.question || '').length;
    }
  }
}
console.log(`\nwritten output of ${solves} solves (v3a, v3b): ${Math.round(total / solves)} chars a solve; the twin problem ${(100 * twin / total).toFixed(0)}%, the echoed question ${(100 * question / total).toFixed(0)}%`);
const n = calls.length, mx = calls.reduce((s, c) => s + c.output, 0) / n, my = calls.reduce((s, c) => s + c.ms / 1000, 0) / n;
const b = calls.reduce((s, c) => s + (c.output - mx) * (c.ms / 1000 - my), 0) / calls.reduce((s, c) => s + (c.output - mx) ** 2, 0);
console.log(`output speed over ${n} solver calls: seconds = ${(my - b * mx).toFixed(2)} + output tokens / ${(1 / b).toFixed(0)}`);
