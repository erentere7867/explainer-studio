import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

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
  base = await Promise.race([
    (async () => {
      for await (const chunk of app.stdout.iterator({ destroyOnReturn: false })) {
        output += chunk;
        const port = /Explainer Studio on port (\d+)/.exec(output)?.[1];
        if (port) return `http://127.0.0.1:${port}`;
      }
      throw new Error(output);
    })(),
    stopped.then(() => { throw new Error(output); }),
  ]);
  app.stdout.resume();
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
  assert.equal(login.status, 303);
  cookie = login.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie);

  assert.equal((await api(tutor)).status, 200);
  const partial = await slowSave({ board: 's0', strokes: [] });
  partial.req.destroy();
  await assert.rejects(partial.completed);
  assert.equal((await api('/api/settings')).status, 200);
  const bad = await api(tutor, { method: 'POST', body: '{' });
  assert.equal(bad.status, 500);
  console.log('ok app: legacy tutor context and request errors');

  const stroke = { pts: [[1, 2, 0.5]] };
  const older = await slowSave({ board: 's0', strokes: [stroke] });
  assert.equal((await json(lesson + '/ink', 'PUT', { board: 's1', strokes: [stroke] })).status, 200);
  older.end();
  assert.equal(await older.completed, 200);
  assert.deepEqual(Object.keys(await (await api(lesson + '/ink')).json()).sort(), ['s0', 's1']);
  console.log('ok app: overlapping board saves retain both boards');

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
