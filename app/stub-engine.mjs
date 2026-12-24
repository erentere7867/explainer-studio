// Stands in for the lesson engine in the app's tests and the free test server (APP_ENGINE=app/stub-engine.mjs): the same
// folder, files and events, with no model call and no voice. Every topic gets the same lesson: the finished one in the folder
// STUB_LESSON, or the example lesson of the engine, silent. STUB_FAIL names a topic that cannot be made.
import { cpSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { emit } from '../engine/events.mjs';
import { recordAgain } from '../engine/lesson/make.mjs';
import { readJsonSafeSync } from '../engine/shared/fs.mjs';

const dir = resolve(process.argv[2]), brief = readJsonSafeSync(join(dir, 'brief.json')), topic = brief.topic, step = Number(process.env.STUB_STEP_MS ?? 400);
const QUIZ = [{ part: 1, question: 'What does a determinant measure?', options: ['How many times bigger areas become', 'How many rows there are', 'The largest entry'], answer: 0, why: 'The unit square has area $1$; afterwards its area is the determinant.' },
  { part: 3, question: 'What does $\\det A = 0$ mean?', options: ['$A$ is the zero matrix', 'The plane is pressed flat, so there is no inverse', 'Every system has one answer'], answer: 1, why: 'Many points land on the same spot.' }];

/** The example lesson, recorded once on this computer. */
async function example() {
  const made = join(tmpdir(), `grademaxx-stub-determinants-${userInfo().uid}`);
  if (existsSync(join(made, 'lesson.json'))) return made;
  cpSync(fileURLToPath(new URL('../engine/lesson/examples/determinants', import.meta.url)), join(made, 'parts'), { recursive: true });
  writeFileSync(join(made, 'about.json'), JSON.stringify({ title: 'Determinants', goal: 'Say what a determinant measures, and compute it', summary: 'Area, ad − bc, row steps, along a row.', takeaway: 'It is how many times bigger areas become.', formulas: ['$ad - bc$'], needs: ['Gaussian elimination'], quiz: QUIZ }));
  await recordAgain({ dir: made, voice: { model: 'fake' } });
  return made;
}

for (const [stage, label] of [['sketching', 'Trying three ways to explain it'], ['writing', 'Writing the lesson'], ['watch', 'Watching it']]) { emit('stage', { stage, label }); await sleep(step); }
emit('cost', { stage: 'lesson', model: 'stub', input: 1000, cached: 200, output: 100, thinking: 0, usd: 0.001, ms: 5 });
if (process.env.STUB_FAIL === topic) { emit('failed', { error: 'the stub was told to fail' }); process.exit(1); }
const from = process.env.STUB_LESSON || await example(), about = readJsonSafeSync(join(from, 'about.json'));
for (const f of ['lesson.json', 'lesson.md', 'voice.m4a', 'cover.jpg']) cpSync(join(from, f), join(dir, f));
writeFileSync(join(dir, 'about.json'), JSON.stringify({ ...about, title: topic || about.title }));
emit('done', { seconds: about.dur, usd: 0.001 });
