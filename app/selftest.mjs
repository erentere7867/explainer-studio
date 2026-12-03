import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
let output = '';
async function start(password, env = {}) {
  app = spawn(process.execPath, [new URL('./server.mjs', import.meta.url).pathname], {
    env: { ...process.env, APP_DATA: data, APP_PASSWORD: password, APP_TUTOR: `agent:${data}`, PORT: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  stopped = once(app, 'exit');
  output = '';
  app.stderr.on('data', (chunk) => { output += chunk; });
  const lines = createInterface({ input: app.stdout });
  for await (const line of lines) {
    const port = /Explainer Studio on port (\d+)/.exec(line)?.[1];
    if (port) { base = `http://127.0.0.1:${port}`; app.stdout.on('data', (chunk) => { output += chunk; }).resume(); return; }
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

// ── the platform: engine events -> lesson state, saves, streams, solving ahead, the watchdog, restarts ───────────
const { applyEvent, coalesce, writeAtomic } = await import('./state.mjs');
const { emit, parseEvent, setEventSink } = await import('../engine/events.mjs');
const { openLedger } = await import('./ledger.mjs');
{
  const lines = [];
  const old = setEventSink((l) => lines.push(l));
  emit('board', { k: 0, published: 1 });
  setEventSink(old);
  assert.match(lines[0], /^@@event \{"type":"board","k":0,"published":1,"t":\d+\}$/);
  assert.deepEqual({ ...parseEvent(lines[0]), t: 0 }, { type: 'board', k: 0, published: 1, t: 0 });
  assert.equal(parseEvent('q01: board 1 ready; 1 published'), null);
  assert.equal(parseEvent('@@event {not json'), null);
  const l = { explanation: 'quick', started: 1000, progress: 0 };
  const events = [
    { type: 'stage', stage: 'solving', label: 'Solving it with code' }, { type: 'board', k: 0, published: 1, total: null },
    { type: 'cost', stage: 'solver', input: 900, cached: 100, output: 300, thinking: 50, usd: 0.0021 },
    { type: 'solved', option: 'B', value: 12.01, unit: 'L', agreement: 'agree' }, { type: 'stage', stage: 'writing' },
    { type: 'board', k: 1, published: 2, total: null }, { type: 'cost', stage: 'planner', input: 5000, cached: 4000, output: 800, usd: 0.0009 },
    { type: 'board', k: 2, published: 3, total: 4 }, { type: 'stage', stage: 'reading' /* late and lower: progress never goes back */ },
    { type: 'cost', stage: 'tts', usd: 0.0005 }, { type: 'done', boards: 3, seconds: 41.5, usd: 0.0035 },
  ];
  const progress = events.map((e, i) => applyEvent(l, e, 1000 + 500 * (i + 1)).progress);
  assert.deepEqual(progress, [10, 45, 45, 45, 45, 60, 60, 75, 75, 75, 75]);
  assert.equal(l.step, 'reading');
  assert.deepEqual([l.built, l.total, l.solved.agreement], [3, 4, 'agree']);
  assert.deepEqual(l.usage, { calls: 3, input: 5900, cached: 4100, output: 1100, thinking: 50, usd: 0.0035, stages: { solver: 0.0021, planner: 0.0009, tts: 0.0005 } });
  assert.deepEqual(l.timeline, { solving: 0.5, 'first board': 1, solved: 2, writing: 2.5, reading: 4.5, done: 5.5 });
  assert.deepEqual(l.end, { ok: true, boards: 3, seconds: 41.5, usd: 0.0035 });
  applyEvent(l, { type: 'failed', error: 'no answer', published: 4 });
  assert.deepEqual([l.end.ok, l.end.error, l.built], [false, 'no answer', 4]);
  console.log('ok app: engine events become the lesson state (stage, progress, boards, answer, cost, timeline, end)');

  const tmp = mkdtempSync(join(tmpdir(), 'explainer-saves-'));
  const writes = [];
  let state = 0;
  const saver = coalesce(async (key) => { const v = state; writes.push(v); await delay(40); await writeAtomic(join(tmp, `${key}.json`), String(v)); }, 30);
  for (let i = 1; i <= 50; i++) { state = i; saver.save('a'); }
  await delay(50); // the write of 50 is under way
  state = 51; saver.save('a'); saver.save('a');
  state = 52; saver.save('a');
  await saver.idle();
  assert.deepEqual(writes, [50, 52]);
  assert.equal(readFileSync(join(tmp, 'a.json'), 'utf8'), '52');
  saver.save('a', true);
  await saver.idle();
  assert.deepEqual(writes, [50, 52, 52]);
  assert.deepEqual(readdirSync(tmp), ['a.json']); // no temp file left
  rmSync(tmp, { recursive: true, force: true });
  console.log('ok app: job saves are coalesced, never overlap, land the last state and leave no temp file');

  const lf = join(mkdtempSync(join(tmpdir(), 'explainer-ledger-')), 'l.sqlite');
  const led = openLedger(lf, { startCredits: 10, dailyCap: 5, enforce: true });
  assert.ok(led.spend('prefetch:a', 3));
  assert.equal(led.balance('owner'), 10); // the student pays nothing for it
  assert.equal(led.debit('owner', 4, 'lesson:x').status, 503); // but it counts against the day
  assert.ok(led.refund('prefetch:a'));
  assert.ok(led.debit('owner', 4, 'lesson:x').ok);
  assert.equal(led.spend('prefetch:b', 2), false);
  led.close();
  rmSync(join(lf, '..'), { recursive: true, force: true });
  console.log("ok ledger: a server's own spend counts against the daily cap only, and can be undone");
}

// The engine's command line says how a command went in events: a solve from the shared cache, and failures.
{
  const { solutionKey } = await import('../engine/ai/pipeline.mjs');
  const tmp = mkdtempSync(join(tmpdir(), 'explainer-cli-'));
  const q = { id: 'q01', text: 'What is 6 times 7?', options: ['42', '24'] };
  writeFileSync(join(tmp, 'questions.json'), JSON.stringify({ questions: [q, { id: 'q02', text: 'What is 5 plus 5?', options: [] }] }));
  mkdirSync(join(tmp, 'shared'));
  writeFileSync(join(tmp, 'shared', `${solutionKey(q)}.json`), JSON.stringify({ q, solved: { asked: 'product', big_idea: '', steps: [], twin: '', python: '' },
    run: { facts: { p: { value: 42 } }, answer: { value: 42, option: 'A' } }, verified: { option: 'A', value: 42 } }));
  writeFileSync(join(tmp, 'lesson.mjs'), `export default ${JSON.stringify({ title: 'T', questions: join(tmp, 'questions.json'), solved: join(tmp, 'solved'),
    sharedSolved: join(tmp, 'shared'), settings: { solver: `replay:${join(tmp, 'none')}`, planner: `replay:${join(tmp, 'none')}` } })};\n`);
  const cli = async (...args) => {
    const child = spawn(process.execPath, [new URL('../engine/cli.mjs', import.meta.url).pathname, ...args], { stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, EXPLAINER_OUT_PREFIX: 'selftest-' } });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    const [code] = await once(child, 'exit');
    return { code, events: out.split('\n').map(parseEvent).filter(Boolean) };
  };
  const solved = await cli('solve', tmp, '--only', 'q01');
  assert.equal(solved.code, 0);
  assert.deepEqual(solved.events.map((e) => e.type), ['stage', 'solved', 'done']);
  assert.deepEqual([solved.events[0].stage, solved.events[1].option, solved.events[1].agreement], ['solving', 'A', 'cached']);
  assert.ok(existsSync(join(tmp, 'solved')), 'the solution is kept where the lesson looks for it');
  const unsolved = await cli('solve', tmp, '--only', 'q02');
  assert.equal(unsolved.code, 1);
  assert.equal(unsolved.events.at(-1).type, 'failed');
  assert.match(unsolved.events.at(-1).error, /replay: no recorded response/);
  const nothing = await cli('check', tmp, '--only', 'q09');
  assert.notEqual(nothing.code, 0);
  assert.deepEqual(nothing.events.map((e) => e.type), ['failed']);
  rmSync(tmp, { recursive: true, force: true });
  rmSync(new URL(`../out/selftest-${tmp.split('/').pop()}`, import.meta.url).pathname, { recursive: true, force: true });
  console.log('ok cli: solve and check say how they went in events (stage, solved, done; failed with the exit status)');
}

/** A Server-Sent Events reader: wait(f) resolves with the first event (so far or to come) for which f(event) holds. */
function stream(path, headers = {}) {
  const got = [], waiting = new Set();
  let ended = false, res = null;
  const check = () => {
    for (const w of waiting) {
      const e = got.find(w.f);
      if (e || ended) { waiting.delete(w); clearTimeout(w.timer); e ? w.ok(e) : w.fail(new Error(`${path}: ended without it`)); }
    }
  };
  const req = request(base + path, { headers: { Cookie: cookie, ...headers } }, (r) => {
    res = r;
    let buf = '';
    r.setEncoding('utf8');
    r.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n\n')) >= 0; buf = buf.slice(i + 2)) {
        const e = { at: Date.now() };
        for (const l of buf.slice(0, i).split('\n')) { const m = /^(id|event|data): ?(.*)$/.exec(l); if (m) e[m[1]] = m[2]; }
        if (e.event) { e.data = JSON.parse(e.data); got.push(e); }
      }
      check();
    });
    r.on('end', () => { ended = true; check(); });
  });
  req.on('error', () => { ended = true; check(); });
  req.end();
  return { got, headers: () => res?.headers, ended: () => ended, close: () => req.destroy(),
    wait: (f, ms = 15000) => new Promise((ok, fail) => {
      const w = { f, ok, fail, timer: setTimeout(() => { waiting.delete(w); fail(new Error(`${path}: timed out waiting`)); }, ms) };
      waiting.add(w);
      check();
    }) };
}

const pdata = mkdtempSync(join(tmpdir(), 'explainer-platform-test-'));
const trace = join(pdata, 'trace.txt');
const pjob = 'feed00000001', pdir = join(pdata, 'jobs', pjob);
const questions = ['1 + 1', '2 + 2', '3 + 3'].map((x, i) => ({ id: `q0${i + 1}`, text: `What is ${x}?`, options: ['1', '2', '4', '6'] }));
mkdirSync(pdir, { recursive: true });
writeFileSync(join(pdir, 'questions.json'), JSON.stringify({ name: 'Sums', questions }));
writeFileSync(join(pdir, 'job.json'), JSON.stringify({ id: pjob, created: Date.now(), name: 'Sums', status: 'ready', settings: {}, questions, lessons: {} }));
const stub = { APP_DATA: pdata, APP_ENGINE: 'app/stub-engine.mjs', STUB_STEP_MS: '150', STUB_SOLVE_MS: '700', STUB_TRACE: trace, STUB_HANG: 'q03',
  STUB_FAIL: 'q02', APP_SAVE_MS: '100' };
const runs = () => (existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').map((l) => l.split(' ')) : []);
const credits = async () => (await (await api('/api/jobs')).json()).credits;
const lessonIn = (e, part) => e.event === 'job' && e.data.id === pjob && e.data.lessons?.[part];
try {
  await start('selftest-platform', { ...stub, APP_WATCHDOG_MINUTES: '0.03' });
  cookie = (await api('/login', { method: 'POST', body: new URLSearchParams({ password: 'selftest-platform' }) })).headers.get('set-cookie')?.split(';')[0];
  const lib = stream('/api/events');
  const snap = await lib.wait((e) => e.event === 'library');
  assert.match(lib.headers()['content-type'], /^text\/event-stream/);
  assert.equal(lib.headers()['x-accel-buffering'], 'no');
  assert.deepEqual([snap.data.jobs[0].id, snap.data.credits], [pjob, 100]);

  // Opening a question solves it ahead, once; the lesson asked for meanwhile waits for it instead of solving again.
  const pre = (qid) => api(`/api/jobs/${pjob}/questions/${qid}/prefetch`, { method: 'POST' }).then((r) => r.json());
  const states = await Promise.all([pre('q01'), pre('q01'), pre('q01')]);
  assert.deepEqual(states.map((s) => s.state).sort(), ['running', 'running', 'started']);
  await lib.wait((e) => e.event === 'job' && e.data.prefetch?.q01 === 'running');
  const started = await json(`/api/jobs/${pjob}/lessons`, 'POST', { qid: 'q01', settings: { explanation: 'quick' } });
  assert.equal(started.status, 200);
  const { part, job: after } = await started.json();
  assert.equal(part, 'q01-quick');
  assert.ok(['queued', 'running'].includes(after.lessons[part].status));
  assert.equal(after.lessons[part].ref, undefined); // no ledger references on the page
  await lib.wait((e) => lessonIn(e, part)?.step === 'solving' && e.data.prefetch?.q01 === 'running');
  // The page playing it gets each board over its own stream the moment it is published.
  await lib.wait((e) => lessonIn(e, part)?.built >= 1);
  const live = stream(`/lesson/${pjob}/${part}/live.events?from=0`);
  const last = await live.wait((e) => e.event === 'status' && e.data.status === 'done');
  const segs = live.got.filter((e) => e.event === 'segment');
  assert.deepEqual(segs.map((e) => [e.id, e.data.k]), [['0', 0], ['1', 1], ['2', 2], ['3', 3]]);
  assert.deepEqual([last.data.built, last.data.total], [4, 4]);
  const late = segs.slice(1).map((e) => e.at - e.data.readyAt);
  assert.ok(Math.max(...late) < 1000, `boards reached the page ${late} ms after they were published`);
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(live.ended(), 'a finished lesson ends its stream');
  const solves = runs().filter(([w, c]) => c === 'solve'), lives = runs().filter(([w, c]) => c === 'live');
  assert.deepEqual(solves.map(([w, , q]) => `${w} ${q}`), ['start q01', 'end q01']);
  assert.ok(Number(lives[0][3]) >= Number(solves[1][3]), 'the lesson started after the solution was ready');
  const done = await lib.wait((e) => lessonIn(e, part)?.status === 'done');
  const l = done.data.lessons[part];
  const steps = lib.got.filter((e) => lessonIn(e, part)).map((e) => e.data.lessons[part].step);
  assert.deepEqual([...new Set(steps)].filter(Boolean), ['solving', 'writing', 'checking']);
  assert.deepEqual([l.progress, l.built, l.total, l.boards.map((b) => b.title), l.seconds], [100, 4, 4, ['Question', 'Step 1', 'Step 2', 'Step 3'], 8]);
  // Its solution came from the solve ahead: no solver call of its own (planner and narration only).
  assert.deepEqual([l.usage.calls, l.usage.usd, l.usage.stages, l.solved.agreement], [2, 0.0025, { planner: 0.002, tts: 0.0005 }, 'cached']);
  assert.ok(l.timeline['solved ahead'] >= 0 && l.timeline['first board'] >= l.timeline['solved ahead']);
  assert.equal(l.log, undefined);
  assert.match(readFileSync(join(pdir, 'logs', `${part}.log`), 'utf8'), /board 4 ready/);
  console.log('ok app: a question opened is solved ahead once, and its lesson waits for that solution');
  console.log(`ok app: lesson state from events only, pushed to the library stream; boards reach the page ${Math.max(...late)} ms after publishing`);

  // Reconnecting: the board it got last (Last-Event-ID) or from= says where to go on.
  const again = stream(`/lesson/${pjob}/${part}/live.events?from=0`, { 'Last-Event-ID': '1' });
  await again.wait((e) => e.event === 'status');
  assert.deepEqual(again.got.filter((e) => e.event === 'segment').map((e) => e.data.k), [2, 3]);
  const from3 = stream(`/lesson/${pjob}/${part}/live.events?from=3`);
  await from3.wait((e) => e.event === 'status');
  assert.deepEqual(from3.got.filter((e) => e.event === 'segment').map((e) => e.data.k), [3]);
  // A second tab gets the library too, and one that left does not stop the others' updates.
  const tab2 = stream('/api/events');
  await tab2.wait((e) => e.event === 'library');
  tab2.close();
  assert.equal((await json(`/api/jobs/${pjob}`, 'PATCH', { title: 'Renamed' })).status, 200);
  await lib.wait((e) => e.event === 'job' && e.data.title === 'Renamed');
  console.log('ok app: streams resume where they left off (Last-Event-ID, from=), and many tabs come and go');

  // Asked again: nothing new runs. Another question: its own solve.
  assert.equal((await pre('q01')).state, 'done');
  assert.equal((await pre('q02')).state, 'started');
  await lib.wait((e) => e.event === 'job' && e.data.prefetch?.q02 === 'done');
  assert.equal((await pre('q02')).state, 'done');
  assert.equal(runs().filter(([w, c]) => w === 'start' && c === 'solve').length, 2);

  // A lesson the engine could not finish: what was published stays playable, the rest is refunded.
  const before2 = await credits();
  const broken = await (await json(`/api/jobs/${pjob}/lessons`, 'POST', { qid: 'q02', settings: { explanation: 'quick' } })).json();
  await lib.wait((e) => lessonIn(e, broken.part)?.built >= 1);
  const brokenFeed = stream(`/lesson/${pjob}/${broken.part}/live.events`);
  const gone = await lib.wait((e) => lessonIn(e, broken.part)?.status === 'failed');
  assert.deepEqual([gone.data.lessons[broken.part].error, gone.data.lessons[broken.part].built], ['the stub was told to fail', 1]);
  assert.equal((await brokenFeed.wait((e) => e.event === 'status' && e.data.status !== 'building')).data.status, 'failed');
  assert.equal(await credits(), before2);
  console.log('ok app: a lesson the engine could not finish keeps its boards, says why, and is refunded');

  // The watchdog: a lesson whose engine goes silent is stopped, failed and refunded.
  const before = await credits();
  const hung = await (await json(`/api/jobs/${pjob}/lessons`, 'POST', { qid: 'q03', settings: { explanation: 'quick' } })).json();
  assert.equal(await credits(), before - 1);
  const failed = await lib.wait((e) => lessonIn(e, hung.part)?.status === 'failed', 20000);
  assert.match(failed.data.lessons[hung.part].error, /nothing happened for/);
  assert.equal(await credits(), before);
  await lib.wait((e) => e.event === 'status' && e.data.credits === before);
  console.log('ok app: a silent engine process is stopped by the watchdog, its lesson failed and refunded');

  // Saves land: job.json holds what the page was shown, written whole.
  await delay(300);
  const disk = JSON.parse(readFileSync(join(pdir, 'job.json'), 'utf8'));
  const shown = (await (await api('/api/jobs')).json()).jobs[0];
  assert.deepEqual([disk.title, disk.rev, disk.lessons[part].status, disk.lessons[hung.part].status], [shown.title, shown.rev, 'done', 'failed']);
  console.log('ok app: job.json holds what the page was shown, written whole');
  assert.deepEqual(readdirSync(pdir).filter((n) => n.endsWith('.tmp')), []);
  lib.close();
  await stop();

  // A restart: a lesson and a solve that were running are failed, the lesson refunded, a solution cut off halfway removed.
  await start('selftest-platform', stub);
  const balance = await credits();
  assert.equal((await pre('q03')).state, 'started'); // its lesson failed, so it may be solved ahead (and hangs: STUB_HANG)
  const waiting = await (await json(`/api/jobs/${pjob}/lessons`, 'POST', { qid: 'q03', settings: { explanation: 'explain' } })).json();
  for (let i = 0; i < 100 && (await (await api('/api/jobs')).json()).jobs[0].lessons[waiting.part].step !== 'solving'; i++) await delay(50);
  assert.equal(await credits(), balance - 2);
  writeFileSync(join(pdir, 'solved', 'q03-cut.json'), '{"q": {"id": "q0');
  await stop();
  for (let i = 0; i < 20 && spawnSync('pgrep', ['-f', pdata]).status !== 1; i++) await delay(50);
  assert.equal(spawnSync('pgrep', ['-f', pdata]).status, 1, 'the engine processes stop with the server');
  await start('selftest-platform', stub);
  const restarted = (await (await api('/api/jobs')).json()).jobs[0];
  assert.deepEqual([restarted.lessons[waiting.part].status, restarted.lessons[waiting.part].error, restarted.prefetch.q03],
    ['failed', 'interrupted by a server restart', 'failed']);
  assert.equal(await credits(), balance);
  assert.deepEqual(readdirSync(join(pdir, 'solved')).sort(), ['q01-stub.json', 'q02-stub.json']);
  console.log('ok app: a restart fails and refunds the lesson being made, stops its engine, and clears the solve cut off');
} catch (e) {
  console.error(output);
  throw e;
} finally {
  if (app) await stop();
  for (const d of readdirSync(new URL('../out', import.meta.url).pathname)) {
    if (d.includes(pjob)) rmSync(new URL(`../out/${d}`, import.meta.url).pathname, { recursive: true, force: true });
  }
  rmSync(pdata, { recursive: true, force: true });
}
