// Student-view benchmark. Starts an isolated app server (its own port and data folder, fake narration) and drives it
// through the HTTP API the page uses. A lesson's times are what the browser sees: the first board whose segment and audio
// have arrived, the waits while it plays, and the end. Costs come from the server's own ledger.
//
//   node --env-file=<.env with model keys> bench/run.mjs [--only id,id] [--engine stub] [--json out.json] [--label name] [--keep]
//
// `--only` picks from all of bench/cases.json: lessons, practice rounds and conversations. Every run starts with an empty
// data folder, so nothing is reused from an earlier one.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { signIn } from '../app/test-signin.mjs';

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
  env: { ...process.env, PORT: '', HOST: '127.0.0.1', APP_DATA: DATA, APP_PUBLIC_URL: '', APP_MAIL: 'outbox', APP_TTS_MODEL: 'fake',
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
async function openQuestion(jobId, style, t0, seen) {
  for (;;) {
    const job = (await json('/api/jobs')).jobs?.find((j) => j.id === jobId);
    if (job?.status === 'failed') throw new Error(`reading failed: ${job.error}`);
    if (job?.status === 'ready') {
      seen.read = round((performance.now() - t0) / 1000);
      const r = await json(`/api/jobs/${jobId}/lessons`, { method: 'POST', body: { qid: job.questions[0].id, style, start: true } });
      if (r.status !== 200) throw new Error(`the lesson did not start: ${r.status} ${r.error}`);
      return r.part;
    }
    if (performance.now() - t0 > 10 * 60e3) throw new Error('nothing was read within 10 minutes');
    await sleep(50);
  }
}

async function lessonCase(c) {
  const t0 = performance.now(), at = () => round((performance.now() - t0) / 1000);
  const usage0 = lastUsageId();
  const form = new FormData(), seen = {};
  let jobId, part;
  if (c.topic) {
    const r = await json('/api/lessons', { method: 'POST', body: { topic: c.topic, settings: c.settings || {}, style: c.settings?.explanation || 'teach', start: true } });
    if (r.status !== 200) throw new Error(`POST /api/lessons: ${r.status} ${r.error}`);
    ({ id: jobId, part } = r);
  } else {
    if (c.file) form.set('file', new Blob([readFileSync(join(ROOT, c.file))], { type: 'image/jpeg' }), c.file.split('/').pop());
    else form.set('text', c.text);
    form.set('settings', JSON.stringify(c.settings || {}));
    const r = await json('/api/jobs', { method: 'POST', form });
    if (r.status !== 200) throw new Error(`POST /api/jobs: ${r.status} ${r.error}`);
    jobId = r.id;
    part = await openQuestion(jobId, c.settings?.explanation || 'teach', t0, seen);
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

// ---- practice and the agent, through the same API -------------------------------------------------------------------
async function streamed(path, body, onItem) {
  const t0 = performance.now(), usage0 = lastUsageId(), at = () => round((performance.now() - t0) / 1000);
  const status = await readStream(await api(path, { method: 'POST', body }), (e) => { onItem(e, at()); return true; }, true);
  return { status, seconds: at(), ...usageSince(usage0) };
}

/** A round of practice, its first question answered. */
async function practiceCase({ id, topic, count }) {
  const questions = [];
  let round = null, first = null, error = null;
  const r = await streamed('/api/practice', { topic, count }, (e, at) => {
    if (e.type === 'question') { first ??= at; round = e.round; questions.push(e.question); }
    if (e.type === 'error') error = e.error;
  });
  const graded = questions[0] && await json('/api/practice/answer', { method: 'POST', body: { round, id: questions[0].id, reply: questions[0].options?.length ? 'A' : '1' } });
  if (!error && questions.length < count) error = `${questions.length} of ${count} questions`;
  return { id, ok: !error && graded?.status === 200, error, first, questions: questions.map((q) => q.text), ...r };
}

/** One conversation, turn by turn. A turn may say which events must come (`expect`) and which must not (`never`). */
async function chatCase({ id, turns }) {
  const out = [];
  for (const { say, expect = [], never = [] } of turns) {
    const seen = new Set();
    let text = '', first = null, error = null;
    const r = await streamed('/api/agent', { message: say, zone: 'Europe/Istanbul', tz: -180 }, (e, at) => {
      seen.add(e.type);
      if (e.type === 'text') { first ??= at; text += e.text; }
      if (e.type === 'ask' || e.type === 'confirm') { first ??= at; text += `[${e.type}: ${e.question || e.title}]`; }
      if (e.type === 'cards') text += `[${e.cards.map((x) => x.type).join(', ')}]`;
      if (e.type === 'error') error = e.error;
    });
    error ||= !text.trim() ? 'no answer' : expect.some((x) => !seen.has(x)) ? `expected ${expect}, got ${[...seen]}` : never.some((x) => seen.has(x)) ? `got ${never}` : null;
    out.push({ say, ok: !error, error, first, text, ...r });
  }
  return { id, ok: out.every((t) => t.ok), usd: round(out.reduce((n, t) => n + t.usd, 0), 5), turns: out };
}

// ---- run ------------------------------------------------------------------------------------------------------------
const results = { label: flag('label', ''), at: new Date().toISOString(), engine: stub ? 'stub' : 'real', lessons: [], practice: [], chats: [] };
const KINDS = [['lessons', lessonCase, (r) => `first board ${r.firstPlayable} s, done ${r.done} s, ${r.boards} boards`], ['practice', practiceCase, (r) => `first question ${r.first} s, all ${r.seconds} s`], ['chats', chatCase, (r) => `${r.turns.length} turns`]];
try {
  cookie = await signIn(base, `bench-${Date.now()}@example.test`, DATA);
  for (const [kind, run, say] of KINDS) for (const c of suite[kind].filter((x) => !only || only.includes(x.id))) {
    process.stdout.write(`${c.id} ... `);
    const r = await run(c).catch((e) => ({ id: c.id, ok: false, error: e.message }));
    results[kind].push(r);
    console.log(r.ok ? `${say(r)}, $${r.usd}` : `FAILED: ${r.error || r.turns.find((t) => !t.ok).error}`);
  }
} finally {
  stop();
  if (argv.includes('--keep')) { writeFileSync(join(DATA, 'server.log'), serverLog.join('')); console.log(`kept: ${DATA}`); } else rmSync(DATA, { recursive: true, force: true });
}

const col = (v, w = 9) => String(v ?? '–').padStart(w);
if (results.lessons.length) console.log(`\n${'lesson'.padEnd(20)}${['read', 'started', '1st play', 'stall', 'last bd', 'done', 'boards', 'secs', 'words', 'calls', 'out', 'think'].map((x) => col(x)).join('')}${col('usd', 10)}`);
for (const x of results.lessons) console.log(`${x.id.padEnd(20)}${[x.read, x.lessonStarted, x.firstPlayable, x.stall, x.lastBoard, x.done, x.boards, x.seconds, x.words, x.calls, x.output, x.thinking].map((v) => col(v)).join('')}${col(x.usd, 10)}`);
for (const c of results.chats) for (const t of c.turns || []) console.log(`\n> ${t.say}\n  ${t.text.replace(/\s+/g, ' ').slice(0, 300)}\n  first words ${t.first} s, done ${t.seconds} s, $${t.usd}${t.ok ? '' : `, FAILED: ${t.error}`}`);
if (flag('json')) writeFileSync(flag('json'), `${JSON.stringify(results, null, 1)}\n`);
process.exit(KINDS.every(([kind]) => results[kind].every((r) => r.ok)) ? 0 : 1);
