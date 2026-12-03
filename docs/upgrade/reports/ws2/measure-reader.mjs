// Measures the reader on one upload: tokens, thinking, seconds and dollars, and how many questions came with a spoken
// form and quantities that pass the checks. --old reads with the prompt before the question-board fields (from git).
//   node --env-file=.env docs/upgrade/reports/ws2/measure-reader.mjs --llm gemini:gemini-4-hydrogen#low --file <photo|pdf> [--old]
//   node --env-file=.env docs/upgrade/reports/ws2/measure-reader.mjs --llm gemini:gemini-4-hydrogen#none --text-from evals/kim101e-2023-mt1.json --only q01,q02,q03,q04
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dollars } from '../../../../engine/ai/prices.mjs';

const argv = process.argv.slice(2);
const flag = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i < 0 ? dflt : argv[i + 1]; };
const root = new URL('../../../../', import.meta.url).pathname;
let mod;
if (argv.includes('--old')) {
  // The reader as it was (f9b4861), importing this checkout's provider.
  const dir = mkdtempSync(join(tmpdir(), 'reader-old-'));
  const src = execFileSync('git', ['-C', root, 'show', 'f9b4861:engine/ai/extract.mjs'], { encoding: 'utf8' }).replace("'./provider.mjs'", `'${join(root, 'engine/ai/provider.mjs')}'`);
  writeFileSync(join(dir, 'extract.mjs'), src);
  mod = await import(join(dir, 'extract.mjs'));
} else mod = await import(join(root, 'engine/ai/extract.mjs'));
let text = null;
if (flag('text-from')) {
  // An exam typed out: the keyed questions as a student would paste them.
  const set = JSON.parse(readFileSync(join(root, flag('text-from')), 'utf8')), only = flag('only')?.split(',');
  text = set.questions.filter((q) => !only || only.includes(q.id)).map((q, i) => `${i + 1}) ${q.text}\n${q.options.map((o, k) => `${'ABCDE'[k]}) ${o}`).join('   ')}`).join('\n\n');
}
const t0 = Date.now();
const set = await mod.extractQuestions({ file: flag('file') || null, text, llm: flag('llm') });
const u = set.usage, qs = set.questions;
console.log(JSON.stringify(qs, null, 1));
console.log(`\n${flag('llm')}${argv.includes('--old') ? ' (old prompt)' : ''}: ${qs.length} questions, ${u.input} in, ${u.output} out, ${u.thinking} thinking, ` +
  `${((Date.now() - t0) / 1000).toFixed(1)} s, ${dollars(u.cost)}; spoken ${qs.filter((q) => q.spoken).length}/${qs.length}, ` +
  `quantities ${qs.reduce((a, q) => a + (q.quantities?.length || 0), 0)} kept, concepts ${qs.filter((q) => q.concepts?.length >= 2).length}/${qs.length} with 2+`);
