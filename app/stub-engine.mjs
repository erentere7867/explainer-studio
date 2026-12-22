// Stands in for the engine in the app's tests and the free test server (APP_ENGINE=app/stub-engine.mjs): the same commands,
// files and events, with no model call. STUB_LESSON names a finished lesson folder whose boards it plays instead of blanks.
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { liveFeed } from '../engine/ai/live.mjs';
import { emit } from '../engine/events.mjs';
import { partId } from '../engine/settings.mjs';
import { writeAtomicSync } from '../engine/shared/fs.mjs';
import { escapeInlineJson } from '../engine/shared/text.mjs';

const [cmd, folderArg, id] = process.argv.slice(2), folder = resolve(folderArg), lesson = JSON.parse(readFileSync(join(folder, 'lesson.json'), 'utf8'));
const { STUB_LESSON: real, STUB_FAIL, STUB_HANG } = process.env, step = Number(process.env.STUB_STEP_MS ?? 150);
const q = cmd === 'live' ? JSON.parse(readFileSync(lesson.questions, 'utf8')).questions.find((x) => x.id === id) : null;
const part = q ? partId(id, q.teach ? 'topic' : lesson.explanation) : id, dir = join(process.env.EXPLAINER_OUT_DIR, basename(folder), part);
const write = (file, data) => { mkdirSync(join(file, '..'), { recursive: true }); writeAtomicSync(file, typeof data === 'string' ? data : JSON.stringify(data)); };
const from = (file) => (real && existsSync(join(real, file)) ? readFileSync(join(real, file), 'utf8') : null);
const cost = (stage, usd) => emit('cost', { stage, model: 'stub', input: 1000, cached: 200, output: 100, thinking: 0, usd, ms: 5 });

const boards = real ? liveFeed(real).segments : Array.from({ length: Number(process.env.STUB_BOARDS || 4) }, (_, k) => {
  const title = k ? `Step ${k}` : 'Question';
  return { k, id: `s${k}`, title, dur: 2, audio: `seg/${k}.m4a`, html: `<section class="scene" id="s${k}"><div class="scene-title">${title}</div></section>`,
    tl: { scenes: [{ id: `s${k}`, t0: 0, t1: 2 }], blocks: [], ops: [], subs: [{ t0: 0, t1: 2, text: `Board ${k + 1}.` }], pauses: [] } };
});
const seconds = +boards.reduce((a, s) => a + s.dur, 0).toFixed(1);
function writePage() {
  if (real) for (const f of ['index.html', 'audio.m4a', 'check']) if (existsSync(join(real, f))) cpSync(join(real, f), join(dir, f), { recursive: true });
  if (real) return;
  let t = 0;
  const scenes = boards.map((s) => ({ id: s.id, t0: t, t1: (t += s.dur) }));
  write(join(dir, 'index.html'), `<!doctype html><html><body><main>${boards.map((s) => s.html).join('')}</main><script>window.TL = ${escapeInlineJson({ scenes, blocks: [], ops: [], subs: [], pauses: [], dur: t })};</script></body></html>`);
}

if (cmd === 'voice') {
  emit('stage', { stage: 'recording', label: 'Recording the narration' });
  await sleep(step);
  writePage();
  emit('done', { boards: boards.length, seconds, usd: 0 });
} else if (STUB_HANG && STUB_HANG === q.text) setInterval(() => {}, 1e9);
else {
  const topic = q.teach?.topic || 'Moles of a gas', segs = [], status = { status: 'building', total: null, error: null };
  const publish = () => write(join(dir, 'live.json'), { ...status, built: segs.length });
  write(join(dir, 'live.html'), from('live.html') || '<!doctype html><script>window.LIVE = {"src":"live.json"};</script>');
  publish();
  emit('stage', { stage: 'solving', label: 'Solving it with code' });
  if (q.teach) {
    const design = { title: topic, goal: `Use ${topic} on a worked example.`, next: 'Partial pressures' };
    write(join(dir, 'ai', 'design.json'), design);
    emit('designed', design);
  }
  const board = (k) => {
    if (real) { mkdirSync(join(dir, 'seg'), { recursive: true }); copyFileSync(join(real, 'seg', `${k}.m4a`), join(dir, 'seg', `${k}.m4a`)); }
    write(join(dir, 'seg', `${k}.json`), segs[segs.push({ ...boards[k], readyAt: Date.now() }) - 1]);
    publish();
    emit('board', { k, role: k ? 'step' : 'question', title: boards[k].title, dur: boards[k].dur, published: segs.length, total: status.total });
  };
  await sleep(step);
  board(0);
  cost('solver', 0.001);
  emit('solved', { value: 12.01, unit: 'L', ...(q.teach ? { agreement: 'try' } : { option: q.options?.length ? 'B' : null, agreement: 'single', idea: 'Moles of gas fix the volume at a given temperature and pressure.', steps: ['How many moles are there?', 'What volume do they fill?'], trap: 'Using the temperature in °C instead of kelvin.' }), mistakes: [{ name: 'celsius', value: 1.1, says: 'use °C instead of kelvin' }] });
  emit('stage', { stage: 'writing', label: 'Writing the lesson' });
  if (STUB_FAIL && STUB_FAIL === q.text) {
    Object.assign(status, { status: 'failed', error: 'the stub was told to fail', total: segs.length });
    publish();
    emit('failed', { error: 'the stub was told to fail', published: segs.length });
    process.exit(1);
  }
  const plan = JSON.parse(from('ai/plan.json') || JSON.stringify({ label: 'Question', topic, style: q.teach ? 'topic' : lesson.explanation, source: { text: q.text, options: q.options }, key_sentence: 'Gas volume follows from **moles**, temperature and pressure.', facts: { n: { value: 0.5, unit: 'mol', means: 'moles of gas' }, V: { value: 12.01, unit: 'L', means: 'volume' } }, answer: { text: '12.01 L' },
    boards: boards.map((b, k) => ({ id: b.id, role: k ? 'step' : 'question', title: b.title, beats: [{ say: `Board ${k + 1}.`, show: k ? [{ type: 'math', tex: 'V = \\blue{\\frac{nRT}{P}}' }] : [] }] })) }));
  for (let k = 1; k < boards.length; k++) { await sleep(step); if (k === boards.length - 1) status.total = boards.length; write(join(dir, 'ai', 'plan.json'), plan); board(k); }
  cost('planner', 0.002);
  Object.assign(status, { status: 'done', total: segs.length });
  publish();
  writePage();
  const python = 'V = n * 0.08206 * T / P\nmistake("celsius", n * 0.08206 * (T - 273.15) / P, "use °C instead of kelvin")\nanswer(V, unit="L")';
  write(join(folder, `${part}.json`), plan);
  write(join(dir, 'ai', 'solution.json'), { solved: { asked: 'the volume', big_idea: 'Moles fix the volume.', steps: ['Use PV = nRT.'], trap: 'Celsius.', python }, verified: { value: 12.01, unit: 'L', option: q.options?.length ? 'B' : null }, facts: {}, computed: {} });
  write(join(dir, 'ai', 'practice.json'), [{ text: 'A gas sample has $n = {{n}}$ mol at $T = {{T}}$ K and $P = {{P}}$ atm. What is its volume in L?', given: { n: [0.2, 0.9, 0.1], T: [290, 330, 10], P: [1, 2, 0.5] }, python, steps: ['Solve $PV = nRT$ for $V$.', 'Put in the numbers.'], options: [], idea: topic, check: 'answer(n * 0.08206 * T / P, unit="L")' }]);
  emit('stage', { stage: 'checking', label: 'Checking the boards' });
  cost('tts', 0.0005);
  emit('done', { boards: segs.length, seconds, usd: 0.0035 });
}
