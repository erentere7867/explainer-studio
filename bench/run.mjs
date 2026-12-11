// Student-view benchmark. Starts an isolated app server (its own port, data folder and output prefix, fake narration)
// and drives it through the HTTP API the client uses. Lesson numbers come from what the browser receives: the time
// from "submit" to the first board whose segment and audio have arrived over the live stream, the waits a student
// would sit through while the lesson plays, and the time the lesson is complete. Costs come from the server's own
// usage ledger, per feature.
//
//   node --env-file=<.env with model keys> bench/run.mjs [--only id,id] [--features] [--engine stub] [--json out.json] [--label name]
//
// Every run starts with an empty data folder, so no lesson, solution or question bank is reused.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const argv = process.argv.slice(2);
const flag = (name, fallback = null) => { const i = argv.indexOf(`--${name}`); return i < 0 ? fallback : argv[i + 1]; };
const suite = JSON.parse(readFileSync(resolve(flag('cases', join(ROOT, 'bench/cases.json'))), 'utf8'));
const only = flag('only')?.split(',') || null;
const stub = flag('engine') === 'stub';
const round = (x, n = 2) => (x == null ? null : +x.toFixed(n));

// ---- the server ---------------------------------------------------------------------------------------------------
const DATA = mkdtempSync(join(tmpdir(), 'es-bench-'));
const server = spawn(process.execPath, ['app/server.mjs'], {
  cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: '', HOST: '127.0.0.1', APP_DATA: DATA, APP_PASSWORD: randomBytes(12).toString('hex'), APP_TTS_MODEL: 'fake',
    APP_LIVE_CHECK: '0', APP_UPLOADS_PER_HOUR: '1000', ...(stub && { APP_ENGINE: 'app/stub-engine.mjs' }) },
});
const serverLog = [];
server.stderr.on('data', (d) => serverLog.push(String(d)));
const base = await new Promise((ok, fail) => {
  server.stdout.on('data', (d) => { serverLog.push(String(d)); const m = /on port (\d+)/.exec(String(d)); if (m) ok(`http://127.0.0.1:${m[1]}`); });
  server.on('exit', (code) => fail(new Error(`the server stopped (exit ${code}):\n${serverLog.join('')}`)));
});
const stop = () => { server.kill('SIGTERM'); };
process.on('exit', stop);

// ---- HTTP as the browser does it ----------------------------------------------------------------------------------
let cookie = '';
async function api(path, { method = 'GET', body, form } = {}) {
  const res = await fetch(base + path, {
    method, headers: { cookie, ...(body !== undefined && { 'content-type': 'application/json' }) },
    body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const set = res.headers.getSetCookie().find((c) => c.startsWith('sid='));
  if (set) cookie = set.split(';')[0];
  return res;
}
const json = async (path, opts) => { const r = await api(path, opts); const data = await r.json().catch(() => ({})); return { status: r.status, ...data }; };

/** Reads a text/event-stream or NDJSON response; onItem returns false to stop. Resolves with the HTTP status. */
async function readStream(res, onItem, ndjson = false) {
  if (!res.ok) { await res.arrayBuffer().catch(() => {}); return res.status; }
  const dec = new TextDecoder(), sep = ndjson ? '\n' : '\n\n';
  let buf = '';
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true }).replace(/\r\n/g, '\n');
    for (let i; (i = buf.indexOf(sep)) >= 0;) {
      const raw = buf.slice(0, i);
      buf = buf.slice(i + sep.length);
      let item;
      if (ndjson) { if (!raw.trim()) continue; item = JSON.parse(raw); }
      else {
        item = { event: 'message', data: '' };
        for (const line of raw.split('\n')) {
          if (line.startsWith('event:')) item.event = line.slice(6).trim();
          else if (line.startsWith('data:')) item.data += line.slice(5).trim();
        }
        if (!item.data) continue;
        item.data = JSON.parse(item.data);
      }
      if (onItem(item) === false) { await res.body.cancel().catch(() => {}); return res.status; }
    }
  }
  return res.status;
}

// ---- costs from the server's ledger -------------------------------------------------------------------------------
const db = () => new DatabaseSync(join(DATA, 'app.sqlite'), { readOnly: true });
const lastUsageId = () => { const d = db(); try { return d.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM usage_events').get().n; } finally { d.close(); } };
function usageSince(id) {
  const d = db();
  try {
    const rows = d.prepare('SELECT kind, model, input_tokens AS input, cached_tokens AS cached, output_tokens AS output, thinking_tokens AS thinking, usd, from_cache AS fromCache FROM usage_events WHERE id > ?').all(id);
    const by = {};
    for (const r of rows) {
      const x = (by[r.kind] ||= { events: 0, input: 0, cached: 0, output: 0, thinking: 0, usd: 0 });
      x.events++;
      for (const k of ['input', 'cached', 'output', 'thinking', 'usd']) x[k] += r[k] || 0;
    }
    for (const x of Object.values(by)) x.usd = round(x.usd, 5);
    return { usd: round(rows.reduce((a, r) => a + (r.usd || 0), 0), 5), by };
  } finally { d.close(); }
}

// ---- one lesson, as the student sees it ---------------------------------------------------------------------------
async function waitForPart(jobId, t0, seen) {
  for (;;) {
    const { jobs = [] } = await json('/api/jobs');
    const job = jobs.find((j) => j.id === jobId);
    if (job?.status === 'failed') throw new Error(`reading failed: ${job.error}`);
    if (job?.status === 'ready') seen.read ??= round((performance.now() - t0) / 1000);
    const [part, lesson] = Object.entries(job?.lessons || {})[0] || [];
    if (lesson?.status === 'failed') throw new Error(`lesson failed: ${lesson.error}`);
    if (lesson?.live) return part;
    if (performance.now() - t0 > 10 * 60e3) throw new Error('no lesson started within 10 minutes');
    await sleep(50);
  }
}

async function lessonCase(c) {
  const t0 = performance.now(), at = () => round((performance.now() - t0) / 1000);
  const usage0 = lastUsageId();
  const form = new FormData(), seen = {};
  let jobId, part;
  if (c.topic) {
    const r = await json('/api/topics', { method: 'POST', body: { ...c.topic, settings: c.settings || {} } });
    if (r.status !== 200) throw new Error(`POST /api/topics: ${r.status} ${r.error}`);
    ({ id: jobId, part } = r);
  } else {
    if (c.file) form.set('file', new Blob([readFileSync(join(ROOT, c.file))], { type: 'image/jpeg' }), c.file.split('/').pop());
    else form.set('text', c.text);
    form.set('settings', JSON.stringify(c.settings || {}));
    const r = await json('/api/jobs', { method: 'POST', form });
    if (r.status !== 200) throw new Error(`POST /api/jobs: ${r.status} ${r.error}`);
    jobId = r.id;
    part = await waitForPart(jobId, t0, seen);
  }
  const lessonStarted = at();
  const segs = [];
  let status = null, first = null, error = null;
  for (;;) {
    const res = await api(`/lesson/${jobId}/${part}/live.events?from=${segs.length}`);
    const code = await readStream(res, ({ event, data }) => {
      if (event === 'segment') {
        segs.push({ k: data.k, dur: data.dur, at: at(), title: data.title });
        if (data.k === 0) first = api(`/lesson/${jobId}/${part}/${data.audio}`).then((r) => r.arrayBuffer()).then(() => at());
      } else if (event === 'status') { status = data.status; error = data.error; if (status !== 'building') return false; }
      return true;
    });
    if (status && status !== 'building') break;
    if (code === 404) { await sleep(50); continue; }
    if (performance.now() - t0 > 15 * 60e3) throw new Error('the lesson did not finish within 15 minutes');
  }
  const firstPlayable = first ? await first : null;
  // Playback as the student gets it: board k starts when board k-1 ends and board k has arrived.
  let clock = firstPlayable ?? 0, stall = 0;
  for (const [i, s] of segs.entries()) {
    const wait = i ? Math.max(0, s.at - clock) : 0;
    stall += wait; clock = Math.max(clock, s.at) + s.dur;
  }
  const done = segs.length ? at() : null;
  // The live stream ends a moment before the server has filed the lesson (and its usage); wait for that too.
  let lesson = {};
  for (let i = 0; i < 600; i++, await sleep(50)) {
    const { jobs = [] } = await json('/api/jobs');
    lesson = jobs.find((j) => j.id === jobId)?.lessons?.[part] || {};
    if (['done', 'failed'].includes(lesson.status)) break;
  }
  const dir = join(DATA, 'out', `job-${jobId}-${part}`, part);
  const summary = existsSync(join(dir, 'ai', 'live-summary.json')) ? JSON.parse(readFileSync(join(dir, 'ai', 'live-summary.json'), 'utf8')) : null;
  const plan = existsSync(join(dir, 'ai', 'plan.json')) ? JSON.parse(readFileSync(join(dir, 'ai', 'plan.json'), 'utf8')) : null;
  const stages = {};
  for (const call of summary?.calls || []) {
    const k = call.stage === 'solver' ? call.track || 'solver' : call.stage;
    const x = (stages[k] ||= { calls: 0, output: 0, thinking: 0, ms: 0 });
    x.calls++; x.output += call.output || 0; x.thinking += call.thinking || 0; x.ms += call.ms || 0;
  }
  const cost = usageSince(usage0);
  return {
    id: c.id, ok: status === 'done', error: status === 'done' ? null : error || lesson.error || status, jobId, part,
    read: seen.read ?? null, lessonStarted, firstPlayable, lastBoard: segs.at(-1)?.at ?? null, done, stall: round(stall, 1),
    boards: segs.length, seconds: round(segs.reduce((a, s) => a + s.dur, 0), 1),
    words: (plan?.boards || []).reduce((n, b) => n + (b.beats || []).reduce((m, x) => m + String(x.say || '').split(/\s+/).filter(Boolean).length, 0), 0),
    calls: summary?.calls?.length ?? lesson.usage?.calls ?? null, output: summary?.totals?.output ?? lesson.usage?.output ?? null,
    thinking: summary?.totals?.thinking ?? lesson.usage?.thinking ?? null, usd: cost.usd, by: cost.by, stages,
    engine: summary?.timeline || null,
  };
}

// ---- the other features, through the same API ---------------------------------------------------------------------
async function agentTurn(message) {
  const t0 = performance.now(), at = () => round((performance.now() - t0) / 1000);
  const usage0 = lastUsageId(), seen = [];
  let text = '', firstText = null;
  const res = await api('/api/agent/thread', { method: 'POST', body: { message, tz: 'Europe/Istanbul' } });
  const code = await readStream(res, (e) => {
    seen.push(e.type);
    if (e.type === 'text') { firstText ??= at(); text += e.delta || ''; }
    if (e.type === 'ask' || e.type === 'confirm') { firstText ??= at(); text += `[${e.type}: ${e.question || e.title || ''}${e.options ? ` (${e.options.join(' / ')})` : ''}]`; }
    if (e.type === 'open') seen.push(`open:${e.to}`);
    return true;
  }, true);
  return { status: code, firstText, ms: at(), events: [...new Set(seen)], text: text.slice(0, 400), ...usageSince(usage0) };
}

async function tutorTurn(jobId, part, message) {
  const t0 = performance.now(), at = () => round((performance.now() - t0) / 1000), usage0 = lastUsageId();
  let text = '', firstText = null;
  const res = await api(`/api/tutor/${jobId}/${part}`, { method: 'POST', body: { message, where: 'board 2', mode: 'direct', tz: 'Europe/Istanbul' } });
  const code = await readStream(res, (e) => { if (e.type === 'text') { firstText ??= at(); text += e.text || ''; } return true; }, true);
  return { status: code, firstText, ms: at(), text: text.slice(0, 400), ...usageSince(usage0) };
}

async function quizRound(path, body, answerPath) {
  const t0 = performance.now(), at = () => round((performance.now() - t0) / 1000), usage0 = lastUsageId();
  const r = await json(path, { method: 'POST', body });
  const questions = r.questions || [];
  const answered = questions[0] ? await json(answerPath, { method: 'POST', body: { round: r.round, id: questions[0].id, reply: questions[0].options?.length ? 'A' : '1' } }) : null;
  return { status: r.status, error: r.error || null, ms: at(), questions: questions.length, fromBank: Boolean(r.fromBank),
    sample: questions[0]?.text?.slice(0, 160) || null, graded: answered && { correct: answered.correct, done: answered.done }, ...usageSince(usage0) };
}

// Practice as the page reads it: streamed, each question as it passes its checks.
async function practiceRound(body) {
  const t0 = performance.now(), at = () => round((performance.now() - t0) / 1000), usage0 = lastUsageId(), questions = [];
  let roundId = null, firstQuestion = null, error = null;
  const status = await readStream(await api('/api/practice/round', { method: 'POST', body: { ...body, stream: true } }), (e) => {
    if (e.type === 'round') roundId = e.round;
    else if (e.type === 'question') { firstQuestion ??= at(); questions.push(e.question); }
    else if (e.type === 'error') error = e.error;
    return true;
  }, true);
  const answered = questions[0] ? await json('/api/practice/answer', { method: 'POST', body: { round: roundId, id: questions[0].id, reply: questions[0].options?.length ? 'A' : '1' } }) : null;
  return { status, error, firstQuestion, ms: at(), questions: questions.length, sample: questions[0]?.text?.slice(0, 160) || null,
    graded: answered && { correct: answered.correct, done: answered.done }, ...usageSince(usage0) };
}

// Every main flow, end to end, with a verdict: what a student does, and what must hold for it to count as working.
async function flows(host) {
  const { judge } = await import('../app/public/js/judge.js');
  const { leaked } = await import('../engine/ai/check.mjs');
  const jobCount = async () => ((await json('/api/jobs')).jobs || []).length;
  const out = {};
  const run = async (name, fn) => {
    process.stdout.write(`flow ${name} ... `);
    const r = await fn().catch((e) => ({ ok: false, why: e.message }));
    out[name] = r;
    console.log(r.ok ? `ok (${r.ms ?? 0} s, $${r.usd ?? 0})` : `FAILED: ${r.why}`);
  };
  const verdict = (r, why) => ({ ...r, ok: !why, why: why || null });
  await run('answer-check', async () => {
    const solved = ((await json('/api/jobs')).jobs || []).find((j) => j.id === host?.jobId)?.lessons?.[host?.part]?.solved;
    if (!solved) return verdict({}, 'the lesson has no verified answer for the answer card');
    const right = solved.option || String(solved.value), wrong = solved.option ? (solved.option === 'A' ? 'B' : 'A') : String(solved.value * 1.5);
    return verdict({ solved }, judge(right, solved) !== true ? `the right answer "${right}" was not accepted` : judge(wrong, solved) !== false ? `the wrong answer "${wrong}" was accepted` : null);
  });
  await run('tutor', async () => {
    const r = await tutorTurn(host.jobId, host.part, suite.features.tutor);
    return verdict(r, r.status !== 200 ? `HTTP ${r.status}` : !r.text.trim() ? 'no answer' : leaked(r.text) ? `leaked reasoning: ${leaked(r.text)}` : null);
  });
  const quizVerdict = (r) => verdict(r, r.status !== 200 ? `HTTP ${r.status} ${r.error || ''}` : r.questions < 3 ? `${r.questions} of 3 questions` : !r.graded ? 'the answer was not graded' : null);
  await run('quiz-me', async () => quizVerdict(await quizRound(`/api/tutor/${host.jobId}/${host.part}/quiz`, {}, `/api/tutor/${host.jobId}/${host.part}/quiz/answer`)));
  await run('practice', async () => quizVerdict(await practiceRound(suite.features.practice)));
  await run('assistant-plan', async () => {
    const before = await jobCount(), r = await agentTurn(suite.features.assistant.plan), after = await jobCount();
    return verdict(r, after !== before || r.events.some((e) => e.startsWith('open:')) ? 'a planning message started a lesson' : !r.text.trim() ? 'no answer' : null);
  });
  await run('reminder-api', async () => {
    const made = await json('/api/reminders', { method: 'POST', body: { text: 'Review molarity', at: Date.now() + 3600e3, tz: 'Europe/Istanbul' } });
    const listed = (await json('/api/reminders')).items || [], gone = await json(`/api/reminders/${made.id}`, { method: 'DELETE' });
    return verdict({}, made.status !== 201 ? `HTTP ${made.status} ${made.error || ''}` : !listed.some((x) => x.id === made.id) ? 'not listed' : !gone.ok ? 'not cancelled' : null);
  });
  await run('assistant-remind', async () => {
    const r = await agentTurn(suite.features.assistant.remind), items = (await json('/api/reminders')).items || [];
    return verdict({ ...r, reminders: items }, !items.some((x) => x.repeat === 'weekdays') ? 'no weekday reminder was set' : null);
  });
  return out;
}

// ---- run ------------------------------------------------------------------------------------------------------------
const results = { label: flag('label', ''), at: new Date().toISOString(), engine: stub ? 'stub' : 'real', lessons: [], flows: {} };
try {
  const signup = await json('/api/auth/register', { method: 'POST', body: { email: `bench-${Date.now()}@example.test`, password: randomBytes(9).toString('hex'), name: 'Bench' } });
  if (signup.status !== 201) throw new Error(`sign-up failed: ${signup.status} ${signup.error}`);
  for (const c of suite.lessons.filter((x) => !only || only.includes(x.id))) {
    process.stdout.write(`lesson ${c.id} ... `);
    const r = await lessonCase(c).catch((e) => ({ id: c.id, ok: false, error: e.message }));
    results.lessons.push(r);
    console.log(r.ok ? `first board ${r.firstPlayable} s, done ${r.done} s, ${r.boards} boards, $${r.usd}` : `FAILED: ${r.error}`);
  }
  const host = results.lessons.find((l) => l.ok && l.id === suite.features.lesson) || results.lessons.find((l) => l.ok);
  if (argv.includes('--features') && !stub && host) results.flows = await flows(host);
} finally {
  stop();
  if (argv.includes('--keep')) console.log(`kept: ${DATA}`); else rmSync(DATA, { recursive: true, force: true });
}

const col = (v, w = 9) => String(v ?? '–').padStart(w);
console.log(`\n${'lesson'.padEnd(20)}${col('read')}${col('started')}${col('1st play')}${col('stall')}${col('last bd')}${col('done')}${col('boards')}${col('secs')}${col('words')}${col('calls')}${col('out')}${col('think')}${col('usd', 10)}`);
for (const x of results.lessons) console.log(`${x.id.padEnd(20)}${col(x.read)}${col(x.lessonStarted)}${col(x.firstPlayable)}${col(x.stall)}${col(x.lastBoard)}${col(x.done)}${col(x.boards)}${col(x.seconds)}${col(x.words)}${col(x.calls)}${col(x.output)}${col(x.thinking)}${col(x.usd, 10)}${x.ok ? '' : `  FAILED: ${x.error}`}`);
for (const [name, f] of Object.entries(results.flows)) console.log(`${name.padEnd(20)}${f.ok ? 'ok' : `FAILED: ${f.why}`}${f.usd ? `  $${f.usd}` : ''}`);
const out = flag('json');
if (out) writeFileSync(out, `${JSON.stringify(results, null, 1)}\n`);
process.exit(results.lessons.every((l) => l.ok) && Object.values(results.flows).every((f) => f.ok) ? 0 : 1);
