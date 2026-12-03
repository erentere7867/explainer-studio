// Measures the solver on a keyed question set, with the key hidden from it (so the agreement path runs) and compared
// afterwards: the deciding path, the answer, right or wrong, calls, tokens, wall seconds and dollars per question.
//   node docs/upgrade/reports/ws2/measure-solver.mjs --replay solve-v3a,solve-v3b,solve [--only q01,q20]
//        replays recorded DeepSeek runs (out/kim101e-2023-mt1-deepseek/qNN/<tag>/ai/solver-*.txt of the main checkout)
//        as the first solve, the second opinion and the escalation: free, and the real programs run again
//   node --env-file=.env docs/upgrade/reports/ws2/measure-solver.mjs --llm gemini:gemini-4-hydrogen --only q08,q20 [--mode single] [--twin]
//        real calls (paid): --mode single is one high-effort solve, as before agreement; --twin asks for the practice problem
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setEventSink } from '../../../../engine/events.mjs';
import { dollars, totals } from '../../../../engine/ai/prices.mjs';
import { solve } from '../../../../engine/ai/solve.mjs';

const argv = process.argv.slice(2);
const flag = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i < 0 ? dflt : argv[i + 1]; };
const MAIN = flag('corpus', '/home/ubuntu/explainer-studio');
const set = JSON.parse(readFileSync(join(MAIN, 'evals/kim101e-2023-mt1.json'), 'utf8'));
const only = flag('only')?.split(',');
const replay = flag('replay')?.split(','), llm = flag('llm'), mode = flag('mode', 'agree'), needTwin = argv.includes('--twin');
if (!replay && !llm) { console.error('--replay <tag,tag,tag> or --llm <spec>'); process.exit(2); }
setEventSink(() => {});
const out = mkdtempSync(join(tmpdir(), 'measure-solver-'));
const rows = [];
console.log('question\tpath\tanswer\tkey\tright\tcalls\tin\tcached\tout\tthinking\ts\tcost\ttracks');
for (const q0 of set.questions.filter((x) => !only || only.includes(x.id))) {
  let spec = llm;
  if (replay) {
    // One replay folder per question: the recorded calls of each tag, renamed to the track that replays them.
    const dir = join(out, q0.id, 'replay');
    mkdirSync(dir, { recursive: true });
    replay.forEach((tag, i) => {
      const src = join(MAIN, 'out/kim101e-2023-mt1-deepseek', q0.id, tag, 'ai');
      if (!existsSync(src)) return;
      for (const f of readdirSync(src).filter((n) => /^solver-\d+\.txt$/.test(n))) cpSync(join(src, f), join(dir, f.replace('solver', ['solver', 'solver-b', 'solver-high'][i])));
    });
    spec = `replay:${dir}`;
  }
  const t0 = Date.now();
  try {
    const r = await solve({ q: { ...q0, key: null }, constants: set.constants, llm: spec, mode, needTwin, outDir: join(out, q0.id), log: () => {} });
    const t = totals(r.calls), s = r.summary.solver;
    writeFileSync(join(out, q0.id, 'calls.json'), JSON.stringify(r.calls, null, 1));
    rows.push({ id: q0.id, path: s.agreement, answer: r.verified.option, key: q0.key, right: r.verified.option === q0.key, calls: r.calls.length, ...t, s: (Date.now() - t0) / 1000,
      tracks: s.tracks.map((x) => `${x.track}:${x.answer} ${(x.ms / 1000).toFixed(1)}s`).join(' ') });
  } catch (e) {
    writeFileSync(join(out, q0.id, 'calls.json'), JSON.stringify(e.solve?.calls || [], null, 1));
    rows.push({ id: q0.id, path: 'error', answer: '-', key: q0.key, right: false, calls: e.solve?.calls.length ?? 0, ...totals(e.solve?.calls || []), s: (Date.now() - t0) / 1000, tracks: e.message.slice(0, 120) });
  }
  const x = rows.at(-1);
  console.log([x.id, x.path, x.answer, x.key, x.right ? 'yes' : 'NO', x.calls, x.input, x.cached, x.output, x.thinking, x.s.toFixed(1), dollars(x.cost), x.tracks].join('\t'));
}
const n = rows.length || 1, sum = (k) => rows.reduce((a, x) => a + (x[k] || 0), 0);
const paths = rows.reduce((m, x) => ({ ...m, [x.path]: (m[x.path] || 0) + 1 }), {});
console.log(`\n${rows.filter((x) => x.right).length}/${rows.length} right; paths ${JSON.stringify(paths)}; per question: ${(sum('calls') / n).toFixed(1)} calls, ` +
  `${Math.round(sum('output') / n)} out (${Math.round(sum('thinking') / n)} thinking), ${(sum('s') / n).toFixed(1)} s wall, ${dollars(sum('cost') / n)}; total ${dollars(sum('cost'))}`);
console.log(`prompts and answers: ${out}`);
