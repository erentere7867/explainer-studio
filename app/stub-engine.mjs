// A stand-in for engine/cli.mjs, for testing the app without models, narration or a browser (APP_ENGINE=app/stub-engine.mjs).
// It takes the same commands and arguments, prints log lines and the engine's events (engine/events.mjs) in the order a
// real run sends them, and writes the files the app serves: live.html, live.json and seg/ while a lesson is written,
// index.html when it is done, the plan, and a solution in the upload's cache for `solve`.
//   STUB_LESSON=<a built live lesson's folder>  its boards and audio are published one by one (to try the app in a
//                                               browser); otherwise STUB_BOARDS (4) small boards without audio
//   STUB_STEP_MS (150) between boards; STUB_SOLVE_MS (the same) to solve
//   STUB_FAIL=<qid>   that question's lesson fails after its first board; STUB_HANG=<qid> goes silent (the watchdog's case)
//   STUB_TRACE=<file> each run appends "start|end <command> <question> <ms>", so a test can see what ran when
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { emit } from '../engine/events.mjs';
import { partId } from '../engine/settings.mjs';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const [cmd, lessonArg, ...rest] = process.argv.slice(2);
const flag = (name) => { const i = rest.indexOf(`--${name}`); return i < 0 ? undefined : rest[i + 1]; };
const lessonDir = resolve(lessonArg);
const lesson = existsSync(join(lessonDir, 'lesson.mjs')) ? (await import(pathToFileURL(join(lessonDir, 'lesson.mjs')))).default : {};
const only = flag('only'), explanation = flag('explanation') || lesson.settings?.explanation || 'teach';
const qid = only.replace(/-.*/, ''), part = cmd === 'live' || cmd === 'generate' ? partId(qid, explanation) : only;
const outOf = (id) => join(ROOT, 'out', `${(process.env.EXPLAINER_OUT_PREFIX || '').replace(/[^\w-]/g, '')}${basename(lessonDir)}`, id);
const step = Number(process.env.STUB_STEP_MS ?? 150), solveMs = Number(process.env.STUB_SOLVE_MS ?? step);
const trace = (what) => process.env.STUB_TRACE && appendFileSync(process.env.STUB_TRACE, `${what} ${cmd} ${qid} ${Date.now()}\n`);
const write = (file, text) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(`${file}.tmp`, text); renameSync(`${file}.tmp`, file); };
const cost = (stage, usd) => emit('cost', { stage, model: 'stub', input: 1000, cached: 200, output: 100, thinking: 0, usd, ms: 5 });
trace('start');
process.on('exit', () => trace('end'));

if (process.env.STUB_HANG === qid) {
  console.log(`${qid}: solver call 1 (stub)...`);
  setInterval(() => {}, 1e9); // nothing more is ever said
} else if (cmd === 'solve') {
  emit('stage', { stage: 'solving', label: 'Solving it with code' });
  console.log(`${qid}: solver call 1 (stub)...`);
  const solved = resolve(ROOT, lesson.solved || join(lessonDir, 'solved')), lock = join(solved, `${qid}-stub.lock`);
  write(lock, String(process.pid)); // as solve.mjs's solveLock: a lesson started meanwhile waits for this solve
  await sleep(solveMs);
  write(join(solved, `${qid}-stub.json`), JSON.stringify({ stub: true }));
  rmSync(lock, { force: true });
  cost('solver', 0.001);
  emit('solved', { option: 'B', value: 12.01, unit: 'L', agreement: 'single' });
  emit('done', { boards: 0, seconds: solveMs / 1000, usd: 0.001 });
} else if (cmd === 'live') {
  await live();
} else if (cmd === 'generate') {
  emit('stage', { stage: 'solving', label: 'Solving it with code' });
  await sleep(solveMs);
  cost('solver', 0.001);
  emit('solved', { option: 'B', value: 12.01, unit: 'L', agreement: 'single' });
  emit('stage', { stage: 'writing', label: 'Writing the lesson' });
  await sleep(step);
  write(join(lessonDir, `${part}.json`), JSON.stringify({ version: 1, label: 'Question', boards: [] }));
  cost('planner', 0.002);
  console.log(`${qid}: plan accepted`);
  emit('done', { boards: 3, seconds: null, usd: 0.003 });
} else if (cmd === 'check' || cmd === 'build') {
  emit('stage', { stage: 'recording', label: 'Recording the narration' });
  await sleep(step);
  const segs = boards();
  writePage(outOf(part), segs);
  emit('stage', { stage: 'checking', label: 'Checking the boards' });
  await sleep(step);
  console.log('check: every board fits');
  emit('done', { boards: segs.length, seconds: segs.reduce((a, s) => a + s.dur, 0), usd: 0 });
} else if (cmd === 'render') {
  await sleep(step);
  write(join(outOf(part), 'video.mp4'), 'not a video');
  emit('done', { boards: 0, seconds: 0, usd: 0 });
}

/** The boards to publish: a built lesson's (STUB_LESSON), or small ones of our own. */
function boards() {
  if (process.env.STUB_LESSON) return JSON.parse(readFileSync(join(process.env.STUB_LESSON, 'live.json'), 'utf8')).segments;
  return Array.from({ length: Number(process.env.STUB_BOARDS || 4) }, (_, k) => ({ k, id: `s${k}`, title: k ? `Step ${k}` : 'Question', dur: 2,
    audio: `seg/${k}.m4a`, html: `<section class="scene" id="s${k}"><div class="scene-title">${k ? `Step ${k}` : 'Question'}</div></section>`,
    tl: { scenes: [{ id: `s${k}`, t0: 0, t1: 2 }], blocks: [], ops: [], subs: [{ t0: 0, t1: 2, text: `Board ${k + 1}.` }], pauses: [] } }));
}

/** The joined page, with the timeline the app reads its boards and length from. */
function writePage(dir, segs) {
  mkdirSync(dir, { recursive: true });
  if (process.env.STUB_LESSON) {
    for (const f of ['index.html', 'audio.m4a']) if (existsSync(join(process.env.STUB_LESSON, f))) copyFileSync(join(process.env.STUB_LESSON, f), join(dir, f));
    if (existsSync(join(process.env.STUB_LESSON, 'check'))) cpSync(join(process.env.STUB_LESSON, 'check'), join(dir, 'check'), { recursive: true });
    return;
  }
  let t = 0;
  const scenes = segs.map((s) => ({ id: s.id, t0: t, t1: (t += s.dur) }));
  write(join(dir, 'index.html'), `<!doctype html><html><body><main>${segs.map((s) => s.html).join('')}</main>` +
    `<script>window.TL = ${JSON.stringify({ scenes, blocks: [], ops: [], subs: [], pauses: [], dur: t })};</script></body></html>`);
}

async function live() {
  const dir = outOf(part), all = boards(), segs = [];
  mkdirSync(dir, { recursive: true });
  const status = { status: 'building', total: null, error: null };
  const publish = () => write(join(dir, 'live.json'), JSON.stringify({ ...status, built: segs.length, segments: segs }));
  mkdirSync(join(dir, 'seg'), { recursive: true });
  const page = process.env.STUB_LESSON && join(process.env.STUB_LESSON, 'live.html');
  write(join(dir, 'live.html'), page ? readFileSync(page, 'utf8') : '<!doctype html><script>window.LIVE = {"src":"live.json"};</script>');
  publish();
  emit('stage', { stage: 'solving', label: 'Solving it with code' });
  const board = (k) => {
    if (process.env.STUB_LESSON) copyFileSync(join(process.env.STUB_LESSON, 'seg', `${k}.m4a`), join(dir, 'seg', `${k}.m4a`));
    segs.push({ ...all[k], readyAt: Date.now() }); // readyAt: when it was published, for measuring how late a player gets it
    publish();
    emit('board', { k, role: k ? 'step' : 'question', title: all[k].title, dur: all[k].dur, published: segs.length, total: status.total });
    console.log(`${qid}: board ${k + 1} ready (${all[k].dur.toFixed(1)} s); ${segs.length} published`);
  };
  console.log(`${qid}: board call 1 (stub)...`);
  await sleep(step);
  board(0);
  // A solution solved ahead (by `solve`) is reused, as the engine reuses its cache, waited for while it is being made.
  const solved = resolve(ROOT, lesson.solved || join(lessonDir, 'solved'));
  while (existsSync(join(solved, `${qid}-stub.lock`))) await sleep(20);
  const cached = existsSync(join(solved, `${qid}-stub.json`));
  if (!cached) { await sleep(solveMs); cost('solver', 0.001); }
  emit('solved', { option: 'B', value: 12.01, unit: 'L', agreement: cached ? 'cached' : 'single' });
  emit('stage', { stage: 'writing', label: 'Writing the lesson' });
  if (process.env.STUB_FAIL === qid) {
    Object.assign(status, { status: 'failed', error: 'the stub was told to fail', total: segs.length });
    publish();
    emit('failed', { error: 'the stub was told to fail', published: segs.length });
    console.error(`${qid}: error: the stub was told to fail`);
    process.exit(1);
  }
  for (let k = 1; k < all.length; k++) {
    await sleep(step);
    if (k === all.length - 1) status.total = all.length; // the writer has finished: the number of boards is known
    board(k);
  }
  cost('planner', 0.002);
  Object.assign(status, { status: 'done', total: segs.length });
  publish();
  writePage(dir, all);
  write(join(dir, 'ai', 'plan.json'), process.env.STUB_LESSON && existsSync(join(process.env.STUB_LESSON, 'ai', 'plan.json'))
    ? readFileSync(join(process.env.STUB_LESSON, 'ai', 'plan.json'), 'utf8') : JSON.stringify({ label: 'Question', boards: [] }));
  if (rest.includes('--check')) { emit('stage', { stage: 'checking', label: 'Checking the boards' }); await sleep(step); }
  cost('tts', 0.0005);
  console.log(`${qid}: live lesson done; plan accepted`);
  emit('done', { boards: segs.length, seconds: +segs.reduce((a, s) => a + s.dur, 0).toFixed(1), usd: 0.0035 });
}
