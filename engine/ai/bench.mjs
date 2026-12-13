// Lesson benchmark: runs fixed cases through the real lesson pipeline with real model calls and fake narration,
// and reports what a student feels (time to the first lesson board, gaps while playing) and what it costs.
//
//   node --env-file=.env engine/ai/bench.mjs [--cases evals/bench.json] [--only id,id] [--json out.json] [--label name]
//   node --env-file=.env engine/ai/bench.mjs --prepare     # fill the reader's fields of question cases once
//   Each case keeps its output folder (its path is in the JSON) unless --clean is given.
//
// Every run starts from empty solution caches, so nothing is reused between cases or between runs.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setEventSink } from '../events.mjs';
import { formatOptions } from '../shared/text.mjs';
import { extractQuestions } from './extract.mjs';
import { liveLesson } from './live.mjs';
import { dollars, isPeak } from './prices.mjs';
import { closePythonPool } from './python.mjs';

const argv = process.argv.slice(2);
const flag = (name, fallback = null) => { const i = argv.indexOf(`--${name}`); return i < 0 ? fallback : argv[i + 1]; };
const casesFile = resolve(flag('cases', 'evals/bench.json'));
const only = flag('only')?.split(',') || null;
const llm = flag('llm', process.env.APP_PLANNER || 'deepseek:deepseek-flash');
const solverLlm = flag('solver', process.env.APP_SOLVER || llm);
const suite = JSON.parse(readFileSync(casesFile, 'utf8'));
const cases = suite.cases.filter((c) => !only || only.includes(c.id));
const quiet = argv.includes('--quiet');

if (argv.includes('--compare')) {
  const [a, b] = argv.slice(argv.indexOf('--compare') + 1, argv.indexOf('--compare') + 3).map((f) => JSON.parse(readFileSync(f, 'utf8')));
  const metrics = [['firstLessonBoard', '1st board s'], ['written', 'written s'], ['calls', 'calls'], ['output', 'out tok'], ['thinking', 'think tok'],
    ['repairs', 'repairs'], ['rewrites', 'rewrites'], ['dropped', 'dropped'], ['boards', 'boards'], ['words', 'words'], ['cost', 'cost $']];
  const cell = (v) => (v == null ? '–' : typeof v === 'number' ? String(+v.toFixed(v < 1 ? 4 : 1)) : String(v));
  const W = 15;
  console.log(`${'case'.padEnd(22)}${metrics.map(([, l]) => l.padStart(W)).join('')}`);
  for (const x of a.results) {
    const y = b.results.find((r) => r.id === x.id);
    console.log(`${x.id.padEnd(22)}${metrics.map(([k]) => ` ${cell(x[k])}→${cell(y?.[k])}`.padStart(W)).join('')}`);
  }
  const sum = (set, k) => set.results.reduce((n, r) => n + (r[k] || 0), 0);
  console.log(`${'total'.padEnd(22)}${metrics.map(([k]) => (['firstLessonBoard', 'written'].includes(k) ? '' : ` ${cell(sum(a, k))}→${cell(sum(b, k))}`).padStart(W)).join('')}`);
  process.exit(0);
}

if (argv.includes('--prepare')) {
  for (const c of cases.filter((x) => x.kind === 'question' && !x.q.spoken)) {
    const text = `${c.q.text}${c.q.options?.length ? `\nOptions: ${formatOptions(c.q.options)}` : ''}`;
    const set = await extractQuestions({ text, llm: process.env.APP_EXTRACT || llm });
    const read = set.questions[0];
    for (const k of ['spoken', 'quantities', 'topic', 'concepts', 'number']) if (read?.[k] !== undefined) c.q[k] = read[k];
    console.log(`${c.id}: reader fields filled (${dollars(set.usage?.cost)})`);
  }
  writeFileSync(casesFile, `${JSON.stringify(suite, null, 1)}\n`);
  process.exit(0);
}

const STAGES = ['design', 'review', 'solver', 'author', 'verifier', 'planner', 'board-repair', 'board-write', 'continue'];

async function runCase(c) {
  const work = mkdtempSync(join(tmpdir(), `bench-${c.id}-`));
  const events = [];
  const restore = setEventSink((line) => { try { events.push(JSON.parse(line.slice(line.indexOf('{')))); } catch {} });
  const t0 = Date.now(), logs = [];
  const q = c.kind === 'topic'
    ? { id: 't01', text: [c.topic.topic, c.topic.knows && `Starting point: ${c.topic.knows}`].filter(Boolean).join('\n'), options: [], teach: c.topic }
    : c.q;
  let r = null, error = null;
  try {
    r = await liveLesson({
      q, constants: suite.constants || '', style: c.style, options: c.options || {}, topic: c.kind === 'topic' ? c.topic : null,
      lesson: { short: 'Bench', title: c.id, voice: { model: 'fake' }, pace: false },
      label: c.kind === 'topic' ? c.topic.topic.slice(0, 60) : 'Question 1', llm, solverLlm,
      cacheDir: join(work, 'cache'), sharedDir: join(work, 'shared'), outDir: join(work, 'out'),
      log: (m) => { logs.push(`${((Date.now() - t0) / 1000).toFixed(1)} ${m}`); if (!quiet) console.log(`  ${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s ${m}`); },
    });
  } catch (e) { error = e.message.split('\n')[0]; }
  finally { setEventSink(restore); }
  const s = r?.summary || JSON.parse(readFileSync(join(work, 'out', 'ai', 'live-summary.json'), 'utf8'));
  const by = {};
  for (const call of s.calls || []) {
    const k = call.stage === 'solver' ? (call.track === 'solver-b' ? 'verifier' : 'solver') : call.stage;
    const x = (by[k] ||= { calls: 0, input: 0, cached: 0, output: 0, thinking: 0, cost: 0, ms: 0 });
    x.calls++;
    for (const f of ['input', 'cached', 'output', 'thinking', 'cost', 'ms']) x[f] += call[f] || 0;
  }
  const tl = s.timeline || {};
  const words = (r?.plan?.boards || []).reduce((n, b) => n + (b.beats || []).reduce((m, beat) => m + String(beat.say || '').split(/\s+/).filter(Boolean).length, 0), 0);
  if (argv.includes('--clean')) rmSync(work, { recursive: true, force: true });
  return {
    id: c.id, kind: c.kind, style: c.style, ok: !error, error, ...(!argv.includes('--clean') && { dir: work }),
    wall: +((Date.now() - t0) / 1000).toFixed(1),
    firstLessonBoard: tl['first lesson board written'] ?? null, firstPlayable: tl['first board playable'] ?? null,
    solved: tl.solved ?? null, written: tl['lesson written'] ?? null, done: tl.done ?? null,
    stall: s.stall?.midLesson ?? null,
    boards: r?.plan?.boards?.length ?? 0, words,
    calls: (s.calls || []).length, by,
    output: s.totals?.output ?? null, thinking: s.totals?.thinking ?? null, input: s.totals?.input ?? null, cached: s.totals?.cached ?? null,
    cost: s.totals?.cost ?? null,
    repairs: by['board-repair']?.calls || 0, rewrites: by['board-write']?.calls || 0, dropped: s.dropped?.length || 0,
    agreement: s.solver?.agreement ?? null,
  };
}

console.log(`bench: ${cases.length} case(s), writer ${llm}, solver ${solverLlm}${isPeak() ? ' — PEAK PRICING (2x) right now' : ''}`);
const results = [];
for (const c of cases) {
  console.log(`\n== ${c.id} (${c.kind}, ${c.style})`);
  results.push(await runCase(c));
}
await closePythonPool();

const col = (v, w = 7) => String(v ?? '–').padStart(w);
console.log(`\n${'case'.padEnd(22)}${col('1st bd')}${col('solved')}${col('written')}${col('stall')}${col('boards')}${col('words')}${col('calls')}${col('out')}${col('think')}${col('repair')}${col('rewrite')}${col('drop')}${col('cost', 9)}`);
for (const x of results) {
  console.log(`${x.id.padEnd(22)}${col(x.firstLessonBoard)}${col(x.solved)}${col(x.written)}${col(x.stall)}${col(x.boards)}${col(x.words)}${col(x.calls)}${col(x.output)}${col(x.thinking)}${col(x.repairs)}${col(x.rewrites)}${col(x.dropped)}${col(dollars(x.cost), 9)}${x.ok ? '' : `  FAILED: ${x.error}`}`);
}
const sum = (k) => results.reduce((a, x) => a + (x[k] || 0), 0);
console.log(`${'total'.padEnd(22)}${col('')}${col('')}${col('')}${col('')}${col(sum('boards'))}${col(sum('words'))}${col(sum('calls'))}${col(sum('output'))}${col(sum('thinking'))}${col(sum('repairs'))}${col(sum('rewrites'))}${col(sum('dropped'))}${col(dollars(sum('cost')), 9)}`);
for (const x of results) console.log(`  ${x.id}: ${Object.entries(x.by).map(([k, v]) => `${k} ×${v.calls} (${v.output}+${v.thinking}t out, ${(v.ms / 1000).toFixed(1)} s)`).join(', ')}`);
const out = flag('json');
if (out) writeFileSync(out, `${JSON.stringify({ label: flag('label', ''), at: new Date().toISOString(), llm, solverLlm, peak: isPeak(), results }, null, 1)}\n`);
