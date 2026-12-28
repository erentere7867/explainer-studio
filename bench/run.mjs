// Measures the app with the real model: starts a server of its own (its own port and an empty data folder) and uses it
// through the HTTP API the page uses. Costs come from the server's own ledger.
//
//   node --env-file=<.env with model keys> bench/run.mjs [--only id,id] [--engine stub] [--json out.json] [--label name] [--keep]
//
// `--only` picks from all of bench/cases.json: lessons, practice rounds and conversations. A lesson takes long and costs the
// most by far; `--keep` leaves its folder (lesson, log.txt, session.json) to look at.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  env: { ...process.env, PORT: '', HOST: '127.0.0.1', APP_DATA: DATA, APP_PUBLIC_URL: '', APP_MAIL: 'outbox', APP_UPLOADS_PER_HOUR: '1000', ...(stub && { APP_ENGINE: 'app/stub-engine.mjs' }) },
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

/** Reads an answer that comes line by line, as JSON. */
async function readLines(res, onItem) {
  const dec = new TextDecoder();
  let buf = '';
  if (res.ok) for await (const chunk of res.body) { const lines = (buf += dec.decode(chunk, { stream: true })).split('\n'); buf = lines.pop(); for (const l of lines) if (l.trim()) onItem(JSON.parse(l)); }
  return res.status;
}

// ---- costs from the server's ledger -------------------------------------------------------------------------------
const db = () => new DatabaseSync(join(DATA, 'app.sqlite'), { readOnly: true });
const lastUsageId = () => { const d = db(); try { return d.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM usage_events').get().n; } finally { d.close(); } };
/** What was spent since, in all and by what it was for (a lesson by its stages). */
function usageSince(id) {
  const d = db();
  try {
    const rows = d.prepare('SELECT kind, part, input_tokens AS input, cached_tokens AS cached, output_tokens AS output, thinking_tokens AS thinking, usd FROM usage_events WHERE id > ?').all(id), by = {};
    for (const r of rows) { const x = (by[r.part || r.kind] ||= { calls: 0, input: 0, cached: 0, output: 0, thinking: 0, usd: 0 }); x.calls++; for (const k of ['input', 'cached', 'output', 'thinking', 'usd']) x[k] += r[k] || 0; }
    return { usd: round(rows.reduce((n, r) => n + (r.usd || 0), 0), 5), by };
  } finally { d.close(); }
}

/** Sends in a text or a file and waits until it is read. Its id. */
async function sendIn({ text, file }) {
  const form = new FormData();
  if (file) form.set('file', new Blob([readFileSync(join(ROOT, file))], { type: 'image/jpeg' }), file.split('/').pop()); else form.set('text', text);
  const { id } = await json('/api/jobs', { method: 'POST', form });
  for (let j; j?.status !== 'ready'; await sleep(200)) { j = (await json('/api/jobs')).jobs.find((x) => x.id === id); if (j.status === 'failed') throw new Error(`reading failed: ${j.error}`); }
  return id;
}

// ---- a lesson, from being asked for to being ready ------------------------------------------------------------------
async function lessonCase({ id, topic, text, file }) {
  const t0 = performance.now(), usage0 = lastUsageId(), mins = () => round((performance.now() - t0) / 60e3, 1);
  const ask = topic ? { topic } : { job: await sendIn({ text, file }), qid: 'q01' };
  let { lesson } = await json('/api/lessons', { method: 'POST', body: ask });
  while (!['ready', 'failed'].includes(lesson.status)) { await sleep(500); ({ lesson } = await json(`/api/lessons/${lesson.id}`)); }
  const parts = lesson.parts?.length ?? (lesson.status === 'ready' ? (await json(`/lesson/${lesson.id}/lesson.json`)).parts?.length : 0);
  return { id, ok: lesson.status === 'ready', error: lesson.error, lesson: lesson.id, title: lesson.title, took: mins(), long: round((lesson.dur || 0) / 60, 1), parts, ...usageSince(usage0) };
}

// ---- practice and the agent, through the same API -------------------------------------------------------------------
async function streamed(path, body, onItem) {
  const t0 = performance.now(), usage0 = lastUsageId(), at = () => round((performance.now() - t0) / 1000);
  const status = await readLines(await api(path, { method: 'POST', body }), (e) => onItem(e, at()));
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

/** One conversation, turn by turn, after they sent in `upload`. A turn may say which events must come (`expect`) and which must not
 *  (`never`), and what the answer has to hold (`match`). */
async function chatCase({ id, upload, turns }) {
  const out = [];
  if (upload) await sendIn({ text: upload });
  for (const { say, expect = [], never = [], match } of turns) {
    const seen = new Set();
    let text = '', first = null, error = null;
    const r = await streamed('/api/agent', { message: say, zone: 'Europe/Istanbul', tz: -180 }, (e, at) => {
      seen.add(e.type);
      if (e.type === 'text') { first ??= at; text += e.text; }
      if (e.type === 'ask' || e.type === 'confirm') { first ??= at; text += `[${e.type}: ${e.question || e.title}]`; }
      if (e.type === 'cards') text += `[${e.cards.map((x) => x.type).join(', ')}]`;
      if (e.type === 'error') error = e.error;
    });
    error ||= !text.trim() ? 'no answer' : expect.some((x) => !seen.has(x)) ? `expected ${expect}, got ${[...seen]}` : never.some((x) => seen.has(x)) ? `got ${never}` : match && !new RegExp(match, 'i').test(text) ? `the answer does not hold ${match}` : null;
    out.push({ say, ok: !error, error, first, text, ...r });
  }
  return { id, ok: out.every((t) => t.ok), usd: round(out.reduce((n, t) => n + t.usd, 0), 5), turns: out };
}

// ---- run ------------------------------------------------------------------------------------------------------------
const results = { label: flag('label', ''), at: new Date().toISOString(), engine: stub ? 'stub' : 'real', lessons: [], practice: [], chats: [] };
const KINDS = [['lessons', lessonCase, (r) => `made in ${r.took} min, ${r.long} min long, ${r.parts} parts`], ['practice', practiceCase, (r) => `first question ${r.first} s, all ${r.seconds} s`], ['chats', chatCase, (r) => `${r.turns.length} turns`]];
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

for (const x of results.lessons) for (const [stage, u] of Object.entries(x.by || {})) console.log(`  ${x.id} ${stage}: ${u.calls} calls, ${u.input - u.cached} new and ${u.cached} cached tokens in, ${u.output} out (${u.thinking} thinking), $${round(u.usd, 4)}`);
for (const c of results.chats) for (const t of c.turns || []) console.log(`\n> ${t.say}\n  ${t.text.replace(/\s+/g, ' ').slice(0, 300)}\n  first words ${t.first} s, done ${t.seconds} s, $${t.usd}${t.ok ? '' : `, FAILED: ${t.error}`}`);
if (flag('json')) writeFileSync(flag('json'), `${JSON.stringify(results, null, 1)}\n`);
process.exit(KINDS.every(([kind]) => results[kind].every((r) => r.ok)) ? 0 : 1);
