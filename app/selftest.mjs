import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { splitStroke, sweepTouchesPath } from './public/js/ink-erase.js';

const line = [[0, 0, 0.25], [80, 0, 0.75]];
const split = [[[0, 0, 0.25], [30, 0, 0.4375]], [[50, 0, 0.5625], [80, 0, 0.75]]];
assert.deepEqual(splitStroke(line, [40, 0], [40, 0], 10), split);
assert.deepEqual(splitStroke(line, [40, -20], [40, 20], 10), split);
assert.equal(splitStroke(line, [40, 20], [50, 20], 10), null);
assert.deepEqual(splitStroke([[40, 0, 0.5]], [40, -20], [40, 20], 10), []);
console.log('ok app: precise eraser splits swept strokes and preserves pressure');
const taper = [[0, 0, 0], [80, 0, 1]];
for (const [from, to] of [[[40, 0], [40, 0]], [[40, -20], [40, 20]]]) {
  const [left, right] = splitStroke(taper, from, to, 5, (p) => 10 * p);
  assert.ok(Math.abs(left[1][0] - 80 * 35 / 90) < 1e-9);
  assert.ok(Math.abs(right[0][0] - 80 * 45 / 70) < 1e-9);
}
console.log('ok app: precise eraser clips at the radius interpolated along the stroke');
const raw = [[0, 0, 0.5], [5, 6, 0.5], [20, 10, 0.5], [40, 10, 0.5], [60, 10, 0.5]];
const centers = [[0, 0, 0.5, 0], [20, 0, 0.5, 2], [40, 0, 0.5, 3], [60, 10, 0.5, 4]];
assert.deepEqual(splitStroke(raw, [30, 0], [30, 0], 5, undefined, centers), [
  [...raw.slice(0, 3), [25, 0, 0.5]], [[35, 0, 0.5], ...raw.slice(3)],
]);
console.log('ok app: precise eraser keeps original samples outside a cut in smoothed geometry');
const edge = { isPointInFill: () => false, getTotalLength: () => 20, getPointAtLength: (x) => ({ x, y: 0 }) };
assert.equal(sweepTouchesPath(edge, [25, -24], [25, 24], 6), true);
assert.equal(sweepTouchesPath(edge, [27, -24], [27, 24], 6), false);
console.log('ok app: precise eraser checks the complete sweep against the painted edge');

const data = mkdtempSync(join(tmpdir(), 'explainer-app-test-'));
const job = 'abcdef123456', qid = 'q01';
const dir = join(data, 'jobs', job);
const legacy = join(data, 'lessons', `job-${job}`);
mkdirSync(join(dir, 'tutor'), { recursive: true });
mkdirSync(legacy, { recursive: true });
writeFileSync(join(legacy, `${qid}.json`), JSON.stringify({ label: 'Test', topic: 'Arithmetic', answer: { text: '2' }, boards: [] }));
writeFileSync(join(dir, 'job.json'), JSON.stringify({ id: job, lessons: { [qid]: { qid, status: 'done' } } }));
writeFileSync(join(dir, 'tutor', `${qid}.json`), JSON.stringify({ qid, turns: [], quizzes: [{ id: 1, level: 1,
  questions: [{ id: 'a', text: 'How many sides does a line segment have?', options: [], unit: '', facts: {},
    explain: 'Count its two ends.', answer: { value: 2 } }] }] }));

const lesson = `/api/jobs/${job}/lessons/${qid}`;
const tutor = `/api/tutor/${job}/${qid}`;
let app, base, stopped, cookie;
async function start(password) {
  app = spawn(process.execPath, [new URL('./server.mjs', import.meta.url).pathname], {
    env: { ...process.env, APP_DATA: data, APP_PASSWORD: password, APP_TUTOR: `agent:${data}`, PORT: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  stopped = once(app, 'exit');
  let output = '';
  app.stderr.on('data', (chunk) => { output += chunk; });
  for await (const line of createInterface({ input: app.stdout })) {
    const port = /Explainer Studio on port (\d+)/.exec(line)?.[1];
    if (port) { base = `http://127.0.0.1:${port}`; return; }
  }
  throw new Error(output || 'App exited before listening');
}
async function stop() {
  app.kill();
  await stopped;
}
const api = (path, opts = {}) => fetch(base + path, { ...opts, headers: { Cookie: cookie, ...opts.headers }, redirect: 'manual' });
const json = (path, method, body) => api(path, { method, body: JSON.stringify(body) });
async function slowSave(stroke) {
  const body = JSON.stringify(stroke);
  let req;
  const completed = new Promise((resolve, reject) => {
    req = request(base + lesson + '/ink', { method: 'PUT', headers: { Cookie: cookie, 'Content-Length': Buffer.byteLength(body) } },
      (res) => { res.resume(); resolve(res.statusCode); });
    req.once('error', reject);
  });
  completed.catch(() => {});
  await new Promise((resolve) => req.write(body.slice(0, 10), resolve));
  return { req, completed, end: () => req.end(body.slice(10)) };
}

try {
  await start('selftest-old-password');
  const login = await api('/login', { method: 'POST', body: new URLSearchParams({ password: 'selftest-old-password' }) });
  cookie = login.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie);

  assert.equal((await api(tutor)).status, 200);
  const partial = await slowSave({ board: 's0', strokes: [] });
  partial.req.destroy();
  await assert.rejects(partial.completed);
  assert.equal((await api('/api/settings')).status, 200);
  console.log('ok app: legacy tutor context and request errors');

  const stroke = { pts: [[1, 2, 0.5]] };
  const older = await slowSave({ board: 's0', strokes: [stroke] });
  assert.equal((await json(lesson + '/ink', 'PUT', { board: 's1', strokes: [stroke] })).status, 200);
  older.end();
  assert.equal(await older.completed, 200);
  assert.deepEqual(Object.keys(await (await api(lesson + '/ink')).json()).sort(), ['s0', 's1']);
  console.log('ok app: overlapping board saves retain both boards');

  const pieces = Array.from({ length: 401 }, (_, i) => ({ n: i + 1, pts: split[i % 2] }));
  assert.equal((await json(lesson + '/ink', 'PUT', { board: 's2', strokes: pieces })).status, 200);
  const savedPieces = (await (await api(lesson + '/ink')).json()).s2;
  assert.deepEqual(savedPieces.map((s) => s.n), pieces.map((s) => s.n));
  console.log('ok app: splitting ink past 400 pieces keeps all pieces on reload');

  const turn = json(tutor, 'POST', { message: 'Please explain this.' });
  const prompt = join(data, 'tutor-1.prompt.md');
  for (let i = 0; i < 100 && !existsSync(prompt); i++) await delay(20);
  assert.ok(existsSync(prompt));
  const answer = await json(tutor + '/quiz/answer', 'POST', { round: 1, id: 'a', reply: '2' });
  assert.equal(answer.status, 200, await answer.text());
  writeFileSync(join(data, 'tutor-1.txt'), 'Here is an explanation.');
  assert.match(await (await turn).text(), /"type":"done"/);
  const saved = await (await api(tutor)).json();
  assert.equal(saved.turns.length, 2);
  const persisted = JSON.parse(readFileSync(join(dir, 'tutor', `${qid}.json`), 'utf8'));
  assert.equal(persisted.quizzes[0].questions[0].result.correct, true);
  console.log('ok app: overlapping tutor reply and quiz answer both persist');

  await stop();
  await start('selftest-old-password');
  assert.equal((await api('/api/settings')).status, 200);
  await stop();
  await start('selftest-new-password');
  assert.equal((await api('/api/settings')).status, 401);
  console.log('ok app: password rotation revokes persisted sessions');
} finally {
  if (app) await stop();
  rmSync(data, { recursive: true, force: true });
}
