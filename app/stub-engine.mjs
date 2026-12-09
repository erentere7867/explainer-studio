// Offline stub CLI for app selftests (APP_ENGINE=app/stub-engine.mjs).
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { liveFeed } from '../engine/ai/live.mjs';
import { emit } from '../engine/events.mjs';
import { partId } from '../engine/settings.mjs';
import { writeAtomicSync } from '../engine/shared/fs.mjs';
import { escapeInlineJson } from '../engine/shared/text.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
if (process.argv[2] === 'snapshot') process.exit(0);
const [cmd, lessonArg, ...rest] = process.argv.slice(2);
const flag = (name) => { const i = rest.indexOf(`--${name}`); return i < 0 ? undefined : rest[i + 1]; };
const lessonDir = resolve(lessonArg);
const lesson = existsSync(join(lessonDir, 'lesson.mjs')) ? (await import(pathToFileURL(join(lessonDir, 'lesson.mjs')))).default : {};
const only = flag('only'), qid = only.replace(/-.*/, '');
const asked = typeof lesson.questions === 'string' && existsSync(lesson.questions) ? JSON.parse(readFileSync(lesson.questions, 'utf8')).questions?.find((x) => x.id === qid) : null;
const explanation = asked?.teach ? 'topic' : flag('explanation') || lesson.settings?.explanation || 'teach';
const part = cmd === 'live' ? partId(qid, explanation) : only;
const outOf = (id) => join(ROOT, 'out', `${(process.env.EXPLAINER_OUT_PREFIX || '').replace(/[^\w-]/g, '')}${basename(lessonDir)}`, id);
const step = Number(process.env.STUB_STEP_MS ?? 150), solveMs = Number(process.env.STUB_SOLVE_MS ?? step);
const trace = (what) => process.env.STUB_TRACE && appendFileSync(process.env.STUB_TRACE, `${what} ${cmd} ${qid} ${Date.now()}\n`);
const write = (file, text) => { mkdirSync(join(file, '..'), { recursive: true }); writeAtomicSync(file, text); };
const cost = (stage, usd) => emit('cost', { stage, model: 'stub', input: 1000, cached: 200, output: 100, thinking: 0, usd, ms: 5 });
trace('start');
process.on('exit', () => trace('end'));

function boards() {
  if (process.env.STUB_LESSON) return liveFeed(process.env.STUB_LESSON)?.segments || [];
  return Array.from({ length: Number(process.env.STUB_BOARDS || 4) }, (_, k) => ({
    k, id: `s${k}`, title: k ? `Step ${k}` : 'Question', dur: 2, audio: `seg/${k}.m4a`,
    html: `<section class="scene" id="s${k}"><div class="scene-title">${k ? `Step ${k}` : 'Question'}</div></section>`,
    tl: { scenes: [{ id: `s${k}`, t0: 0, t1: 2 }], blocks: [], ops: [], subs: [{ t0: 0, t1: 2, text: `Board ${k + 1}.` }], pauses: [] },
  }));
}

function writePage(dir, segs) {
  mkdirSync(dir, { recursive: true });
  if (process.env.STUB_LESSON) {
    for (const f of ['index.html', 'audio.m4a']) if (existsSync(join(process.env.STUB_LESSON, f))) copyFileSync(join(process.env.STUB_LESSON, f), join(dir, f));
    if (existsSync(join(process.env.STUB_LESSON, 'check'))) cpSync(join(process.env.STUB_LESSON, 'check'), join(dir, 'check'), { recursive: true });
    return;
  }
  let t = 0;
  const scenes = segs.map((s) => ({ id: s.id, t0: t, t1: (t += s.dur) }));
  write(join(dir, 'index.html'), `<!doctype html><html><body><main>${segs.map((s) => s.html).join('')}</main><script>window.TL = ${escapeInlineJson({ scenes, blocks: [], ops: [], subs: [], pauses: [], dur: t })};</script></body></html>`);
}

if (process.env.STUB_HANG === qid) {
  console.log(`${qid}: solver call 1 (stub)...`);
  setInterval(() => {}, 1e9);
} else if (cmd === 'solve') {
  emit('stage', { stage: 'solving', label: 'Solving it with code' });
  const solved = resolve(ROOT, lesson.solved || join(lessonDir, 'solved')), lock = join(solved, `${qid}-stub.lock`);
  write(lock, String(process.pid));
  await sleep(solveMs);
  write(join(solved, `${qid}-stub.json`), JSON.stringify({ stub: true }));
  rmSync(lock, { force: true });
  cost('solver', 0.001);
  emit('solved', { option: 'B', value: 12.01, unit: 'L', agreement: 'single' });
  emit('done', { boards: 0, seconds: solveMs / 1000, usd: 0.001 });
} else if (cmd === 'live') {
  const dir = outOf(part), all = boards(), segs = [], status = { status: 'building', total: null, error: null };
  const publish = () => write(join(dir, 'live.json'), JSON.stringify({ ...status, built: segs.length }));
  mkdirSync(join(dir, 'seg'), { recursive: true });
  const page = process.env.STUB_LESSON && join(process.env.STUB_LESSON, 'live.html');
  write(join(dir, 'live.html'), page ? readFileSync(page, 'utf8') : '<!doctype html><script>window.LIVE = {"src":"live.json"};</script>');
  publish();
  emit('stage', { stage: 'solving', label: 'Solving it with code' });
  const board = (k) => {
    if (process.env.STUB_LESSON) copyFileSync(join(process.env.STUB_LESSON, 'seg', `${k}.m4a`), join(dir, 'seg', `${k}.m4a`));
    const seg = { ...all[k], readyAt: Date.now() };
    write(join(dir, 'seg', `${k}.json`), JSON.stringify(seg));
    segs.push(seg); publish();
    emit('board', { k, role: k ? 'step' : 'question', title: all[k].title, dur: all[k].dur, published: segs.length, total: status.total });
    console.log(`${qid}: board ${k + 1} ready (${all[k].dur.toFixed(1)} s); ${segs.length} published`);
  };
  await sleep(step);
  board(0);
  const solved = resolve(ROOT, lesson.solved || join(lessonDir, 'solved'));
  while (existsSync(join(solved, `${qid}-stub.lock`))) await sleep(20);
  const cached = existsSync(join(solved, `${qid}-stub.json`));
  if (!cached) { await sleep(solveMs); cost('solver', 0.001); }
  emit('solved', { option: 'B', value: 12.01, unit: 'L', agreement: cached ? 'cached' : 'single' });
  emit('stage', { stage: 'writing', label: 'Writing the lesson' });
  if (process.env.STUB_FAIL === qid) {
    Object.assign(status, { status: 'failed', error: 'the stub was told to fail', total: segs.length });
    publish(); emit('failed', { error: 'the stub was told to fail', published: segs.length });
    console.error(`${qid}: error: the stub was told to fail`);
    process.exit(1);
  }
  for (let k = 1; k < all.length; k++) { await sleep(step); if (k === all.length - 1) status.total = all.length; board(k); }
  cost('planner', 0.002);
  Object.assign(status, { status: 'done', total: segs.length }); publish();
  writePage(dir, all);
  write(join(dir, 'ai', 'plan.json'), process.env.STUB_LESSON && existsSync(join(process.env.STUB_LESSON, 'ai', 'plan.json'))
    ? readFileSync(join(process.env.STUB_LESSON, 'ai', 'plan.json'), 'utf8') : JSON.stringify({ label: 'Question', boards: [] }));
  emit('stage', { stage: 'checking', label: 'Checking the boards' });
  await sleep(step);
  cost('tts', 0.0005);
  console.log(`${qid}: live lesson done; plan accepted`);
  emit('done', { boards: segs.length, seconds: +segs.reduce((a, s) => a + s.dur, 0).toFixed(1), usd: 0.0035 });
} else if (cmd === 'check' || cmd === 'build') {
  emit('stage', { stage: 'recording', label: 'Recording the narration' });
  await sleep(step);
  const segs = boards(); writePage(outOf(part), segs);
  emit('stage', { stage: 'checking', label: 'Checking the boards' });
  await sleep(step);
  console.log('check: every board fits');
  emit('done', { boards: segs.length, seconds: segs.reduce((a, s) => a + s.dur, 0), usd: 0 });
} else if (cmd === 'render') {
  await sleep(step);
  write(join(outOf(part), 'video.mp4'), 'not a video');
  emit('done', { boards: 0, seconds: 0, usd: 0 });
}
