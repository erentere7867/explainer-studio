// The paid check of the new quiz prompt (mistake programs) on Gemini 4 Hydrogen, at low thinking, in the docker sandbox.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { makeRound } from '../../../../../engine/ai/quiz.mjs';
const S = '/home/ubuntu/explainer-studio';
const load = (f) => JSON.parse(readFileSync(f, 'utf8'));
const solvedOf = (f) => load(f).solved;
const cases = [
  { name: 'titration-review', plan: load(`${S}/out/job-376d4f8e9009-q01-quick/q01-quick/ai/plan.json`), solved: solvedOf(`${S}/app-data/jobs/376d4f8e9009/solved/q01-a3c426ea40ce.json`), n: 2, level: 1, focus: ['titration', 'mole fraction'], stage: 'review' },
  { name: 'redox-review', plan: load(`${S}/app-data/lessons/job-36df9141724e/q05.json`), solved: null, n: 2, level: 3, focus: ['mass percent', 'redox titration'], stage: 'review' },
  { name: 'calorimetry-quiz', plan: load(`${S}/out/job-4524312668b2-q01/q01/ai/plan.json`), solved: null, n: 3, level: 1, focus: [], stage: 'quiz' },
];
const only = process.argv[2];
mkdirSync('/tmp/ws4-paid', { recursive: true });
let total = 0;
for (const c of cases.filter((x) => !only || x.name === only)) {
  const t0 = Date.now();
  const logs = [];
  const r = await makeRound({ plan: c.plan, solved: c.solved, llm: 'gemini:gemini-4-hydrogen#low', level: c.level, n: c.n, focus: c.focus, stage: c.stage, log: (m) => logs.push(m) });
  total += r.usage.cost || 0;
  writeFileSync(`/tmp/ws4-paid/${c.name}.json`, JSON.stringify({ usage: r.usage, ms: r.ms, dropped: r.dropped, logs, questions: r.questions }, null, 1));
  console.log(`${c.name}: ${r.questions.length} kept, ${r.dropped} dropped, ${r.mistakes} of ${r.proposed} mistakes kept; ${r.usage.input} in (${r.usage.cached} cached), ${r.usage.output} out, ${r.usage.thinking} thinking, ${((Date.now() - t0) / 1000).toFixed(1)} s, $${(r.usage.cost || 0).toFixed(4)}`);
  for (const q of r.questions) console.log(`  - ${q.options.length ? 'MC' : 'open'} ${q.answer.option || ''} ${q.answer.value} ${q.unit} | ${q.mistakes.map((m) => `${m.name}${m.option ? `:${m.option}` : ''}=${typeof m.value === 'number' ? +m.value.toPrecision(4) : m.value} "${m.says}"`).join(' ; ')}`);
  for (const l of logs) console.log(`  log: ${l}`);
}
console.log(`total $${total.toFixed(4)}`);
