// The AI eval: real student messages and questions (evals/students.json) sent through the app's HTTP API, in order, by
// one free-plan student: Practice, Quiz me, the tutor, then the Assistant. Lessons are made by the stub engine, so only
// the AI paths call the model. Every answer key a student would see is re-solved by an independent judge (high
// effort, its own program); explanations and replies are screened for leaked reasoning.
//
//   node engine/ai/eval.mjs [--only practice,quiz,tutor,agent] [--json out.json] [--label name] [--keep]
//     replays recorded model answers (evals/cassette) at $0; a request never recorded fails its case
//   node --env-file=<.env> engine/ai/eval.mjs --live [--fresh] …
//     calls the model for requests not recorded yet (and records them); --fresh calls it for every request (real timings)
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { inUnit } from '../shared/units.mjs';
import { leaked } from './check.mjs';
import { parseReply } from './quiz.mjs';
import { dollars, isPeak } from './prices.mjs';
import { parseJsonAnswer, stream } from './provider.mjs';
import { closePythonPool, runPythonAsync } from './python.mjs';
import { verifyAnswer } from './solve.mjs';
import { wrapSolver } from './solver-prompts.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const argv = process.argv.slice(2), flag = (n, d = null) => { const i = argv.indexOf(`--${n}`); return i < 0 ? d : argv[i + 1]; };
const live = argv.includes('--live'), only = flag('only')?.split(',') || null, wants = (f) => !only || only.includes(f);
if (argv.includes('--compare')) {
  const [a, b] = argv.slice(argv.indexOf('--compare') + 1, argv.indexOf('--compare') + 3).map((f) => JSON.parse(readFileSync(f, 'utf8')));
  const cols = [['failed', 'failed'], ['costPer', '$/unit'], ['callsPer', 'calls/unit'], ['msMedian', 'median ms'], ['firstMedian', 'first ms'], ['wrongKeys', 'wrong keys'], ['leaks', 'flaws']];
  console.log(`${'feature'.padEnd(10)}${cols.map(([, l]) => l.padStart(22)).join('')}`);
  for (const name of Object.keys({ ...a.summary, ...b.summary })) {
    const cell = (k) => `${a.summary[name]?.[k] ?? '–'} → ${b.summary[name]?.[k] ?? '–'}`;
    console.log(`${name.padEnd(10)}${cols.map(([k]) => cell(k).padStart(22)).join('')}`);
  }
  process.exit(0);
}
const suite = JSON.parse(readFileSync(join(ROOT, 'evals/students.json'), 'utf8'));
const data = mkdtempSync(join(tmpdir(), 'eval-')), aiLog = join(data, 'ai-calls.jsonl');
Object.assign(process.env, { APP_AI_LOG: aiLog, APP_CASSETTE: join(ROOT, 'evals/cassette'), APP_CASSETTE_MODE: argv.includes('--fresh') ? 'record' : live ? 'auto' : 'replay',
  EXPLAINER_PYTHON_SANDBOX: process.env.EXPLAINER_PYTHON_SANDBOX || 'docker' });

// ── the app, as a student sees it ─────────────────────────────────────────────────────────────────
const server = spawn(process.execPath, ['app/server.mjs'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, APP_DATA: data, PORT: '', HOST: '127.0.0.1', APP_PASSWORD: randomBytes(9).toString('hex'), APP_ENGINE: 'app/stub-engine.mjs',
    STUB_STEP_MS: '20', STUB_SOLVE_MS: '20', APP_UPLOADS_PER_HOUR: '100', APP_LIVE_CHECK: '0', APP_ALLOW_PLAN_SWITCH: '1' } });
const serverLog = [];
const base = await new Promise((ok, fail) => {
  server.stdout.on('data', (d) => { serverLog.push(String(d)); const m = /on port (\d+)/.exec(String(d)); if (m) ok(`http://127.0.0.1:${m[1]}`); });
  server.stderr.on('data', (d) => serverLog.push(String(d)));
  server.once('exit', (code) => fail(new Error(`the app exited (${code}): ${serverLog.join('').slice(-800)}`)));
});
let cookie = '';
async function request(method, path, body) {
  const form = body instanceof FormData;
  const res = await fetch(base + path, { method, body: body == null ? undefined : form ? body : JSON.stringify(body),
    headers: { Cookie: cookie, ...(body != null && !form && { 'Content-Type': 'application/json' }) } });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  return res;
}
async function api(method, path, body) {
  const res = await request(method, path, body), text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${json?.error || text.slice(0, 200)}`);
  return json;
}
async function ndjson(path, body, onEvent) {
  const res = await request('POST', path, body);
  if (!res.ok) throw new Error(`POST ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  const dec = new TextDecoder();
  let buf = '';
  const flush = (end) => { for (let i; (i = buf.indexOf('\n')) >= 0 || (end && buf.trim());) { const line = i >= 0 ? buf.slice(0, i) : buf; buf = i >= 0 ? buf.slice(i + 1) : ''; if (line.trim()) onEvent(JSON.parse(line)); } };
  for await (const chunk of res.body) { buf += dec.decode(chunk, { stream: true }); flush(false); }
  flush(true);
}

// ── what each case cost: the model calls it caused (the judge's own calls are kept apart) ──────────────────
const calls = () => (existsSync(aiLog) ? readFileSync(aiLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
function costOf(list) {
  const t = { calls: list.length, input: 0, cached: 0, output: 0, thinking: 0, cost: 0, modelMs: 0, replayed: 0, failedCalls: 0 };
  for (const c of list) {
    for (const k of ['input', 'cached', 'output', 'thinking', 'cost']) t[k] += c[k] || 0;
    t.modelMs += c.ms || 0; t.replayed += c.replayed ? 1 : 0; t.failedCalls += c.error ? 1 : 0;
  }
  t.cost = +t.cost.toFixed(6);
  return t;
}
async function measured(fn) {
  const from = calls().length, t0 = Date.now(), out = await fn();
  return { ...out, ms: Date.now() - t0, ...costOf(calls().slice(from).filter((c) => c.stage !== 'judge')) };
}

// ── the judge: an independent solve of every question a student is asked ──────────────────────────────
const JUDGE = `You check the answer key of a practice question. Solve it yourself from first principles and prove the answer with one Python program. Reply with JSON {"python": "..."}.
Python: compute every number; for a numeric answer call answer(value, unit="..."); for multiple choice with numeric options call answer(value, unit="...") too (the closest option is matched), and decide a conceptual one in code: answer(option="B"). Allowed imports: math, fractions, decimal, statistics, itertools, collections, sympy, numpy. Do not print.`;
const letters = 'ABCDEFGH';
async function judge(q) {
  const messages = [{ role: 'user', content: `${q.text}\n${q.options?.length ? `Options: ${q.options.map((o, i) => `${letters[i]}) ${o}`).join('   ')}` : `(open question${q.unit ? `; answer in ${q.unit}` : ''})`}` }];
  for (let attempt = 1; attempt <= 2; attempt++) {
    let r;
    try { r = await stream('deepseek:deepseek-flash#high', { stage: 'judge', system: JUDGE, messages, json: true, maxTokens: 16384 }); } catch (e) { return { error: e.message.slice(0, 120) }; }
    let problem;
    try {
      const run = await runPythonAsync(wrapSolver(String(parseJsonAnswer(r.text).python || '')));
      if (!run.ok) problem = `the program failed: ${String(run.error).split('\n').slice(-2).join(' ')}`;
      else {
        const v = verifyAnswer({ options: q.options || [] }, JSON.parse(run.stdout.trim().split('\n').pop()).answer);
        if (!v.problem) return v;
        problem = v.problem;
      }
    } catch (e) { problem = e.message; }
    messages.push({ role: 'assistant', content: r.text }, { role: 'user', content: `${problem}. Reply with the corrected JSON.` });
  }
  return { error: 'the judge found no answer' };
}
/** The key a student is shown ("B) 2.78 mol" or "2.775 mol"), read back. */
function shownKey(text) {
  const opt = /^([A-H])\)/.exec(String(text || ''));
  return opt ? { option: opt[1] } : parseReply(text); // "2.78 mol", "1.2 × 10^24", …
}
function agrees(key, j) {
  if (!key || !j || j.error) return null;
  if (key.option) return j.option === key.option;
  if (j.value == null || key.value == null) return false;
  const v = (j.unit && key.unit ? inUnit({ value: j.value, unit: j.unit }, key.unit) : null) ?? j.value;
  return Math.abs(v - key.value) <= 0.02 * Math.max(Math.abs(key.value), 1e-12);
}
const textOf = (pieces) => (Array.isArray(pieces) ? pieces.map((p) => p.text || '').join('') : String(pieces || ''));
/** Something a student must never see in text: leaked reasoning, a placeholder left unfilled, or raw markup. */
const flawOf = (text) => {
  const t = String(text || ''), plain = t.replace(/\$\$[\s\S]*?\$\$|\$[^$\n]*\$/g, ''); // math may hold braces and < signs
  return leaked(t) || /\{\{[^{}]*\}\}/.exec(t)?.[0] || /\{[A-Za-z_][\w*+\-/ ]*\}/.exec(plain)?.[0] || /<\/?[a-z]+(?:\s[^>]*)?\/?>/i.exec(plain)?.[0] || null;
};

/** One question as a student meets it: its key and explanation (asked for, or after wrong tries), judged. */
async function checkQuestion(q, reveal) {
  const shown = await reveal(), explain = textOf(shown.explain), key = shownKey(shown.answer);
  return { text: q.text, options: q.options, key: shown.answer, explain, leak: flawOf(`${q.text}\n${(q.options || []).join('\n')}\n${explain}`), shown };
}
async function judgeAll(qs) {
  for (const x of qs) { x.judge = await judge(x); x.right = agrees(shownKey(x.key), x.judge); }
  return qs;
}
const questionFails = (qs) => qs.filter((x) => x.right === false || x.leak).length;

// ── the suites ──────────────────────────────────────────────────────────────────────────────────
const results = { practice: [], quiz: [], tutor: [], agent: [] };

async function practice(c, i) {
  // Streamed, as the page will read it: the first question's time is what a student waits for.
  let first = null;
  const r = await measured(async () => {
    const t0 = Date.now(), round = { questions: [] };
    let error = null;
    try {
      await ndjson('/api/practice/round', { ...c.body, stream: true }, (e) => {
        if (e.type === 'round') round.round = e.round;
        else if (e.type === 'question') { first ??= Date.now() - t0; round.questions.push(e.question); }
        else if (e.type === 'error') error = e.error;
      });
    } catch (e) { error = e.message; }
    return error ? { error, round } : { round };
  });
  const qs = [];
  for (const [k, q] of (r.round?.questions || []).entries()) {
    const answer = (body) => api('POST', '/api/practice/answer', { round: r.round.round, id: q.id, ...body });
    qs.push(await checkQuestion(q, async () => (c.answerWrong === k + 1 ? (await answer({ reply: q.options.length ? 'H' : '-999' }), answer({ reply: q.options.length ? 'H' : '-999' })) : answer({ reveal: true }))));
  }
  await judgeAll(qs);
  return { id: c.id, asked: Number(c.body.count) || 4, got: qs.length, first, ...pick(r), questions: qs, ...(r.error && { error: r.error }), ok: !r.error && qs.length > 0 && !questionFails(qs) };
}

const lessons = {};
async function lessonFor(name, spec) {
  if (lessons[name]) return lessons[name];
  const plan = JSON.parse(readFileSync(join(ROOT, spec.plan), 'utf8')), topic = plan.style === 'topic';
  let job, part;
  if (topic) ({ id: job, part } = await api('POST', '/api/topics', { topic: plan.topic || plan.label || name }));
  else {
    const form = new FormData();
    form.set('text', plan.source.text);
    form.set('settings', JSON.stringify({ explanation: plan.style || 'teach' }));
    job = (await api('POST', '/api/jobs', form)).id;
  }
  for (let t = 0; t < 200; t++) {
    const j = (await api('GET', '/api/jobs')).jobs.find((x) => x.id === job), done = Object.entries(j?.lessons || {}).find(([, l]) => l.status === 'done');
    if (done) { part = done[0]; break; }
    await new Promise((ok) => setTimeout(ok, 100));
  }
  if (!part) throw new Error(`the stub lesson for ${name} was not made`);
  // The stub plays any lesson: give it this one's plan (and its solution), where the tutor looks for them.
  const outDir = join(data, 'out', `job-${job}-${part}`, part); // the app keeps its lessons in its data folder
  writeFileSync(join(outDir, 'ai', 'plan.json'), JSON.stringify(plan));
  if (spec.solved) {
    const dir = join(data, 'jobs', job, 'solved');
    for (const f of readdirSync(dir)) writeFileSync(join(dir, f), readFileSync(join(ROOT, spec.solved), 'utf8'));
  }
  return (lessons[name] = { job, part, plan });
}

async function quiz(c) {
  const { job, part } = await lessonFor(c.id, c), rounds = [];
  for (let n = 1; n <= (c.rounds || 1); n++) {
    const r = await measured(async () => {
      try { return { round: await api('POST', `/api/tutor/${job}/${part}/quiz`, {}) }; } catch (e) { return { error: e.message }; }
    });
    const qs = [];
    for (const q of r.round?.questions || []) qs.push(await checkQuestion(q, () => api('POST', `/api/tutor/${job}/${part}/quiz/answer`, { round: r.round.round, id: q.id, reveal: true })));
    await judgeAll(qs);
    rounds.push({ n, fromBank: Boolean(r.round?.fromBank), error: r.error || null, got: qs.length, ...pick(r), questions: qs, ok: !r.error && qs.length > 0 && !questionFails(qs) });
  }
  return { id: c.id, rounds, ok: rounds.every((r) => r.ok) };
}

function screenOf(plan, n) {
  const b = plan.boards[n - 1] || plan.boards.at(-1), said = b.beats?.[0]?.say || '';
  const items = (b.beats || []).flatMap((beat) => beat.show || []).filter((s) => s?.id).slice(0, 8)
    .map((s, k) => `- ${s.id} [${s.type}] 960,${200 + 140 * k} 600×120: ${String(s.text || s.tex || s.title || '').slice(0, 120)}`);
  return [`SCREEN: board ${n} of ${plan.boards.length} "${b.title}", at 0:12 of 0:40, paused`, `Being said: "${said}"`, 'On the board (id [kind] x,y w×h: content):', ...items].join('\n');
}

async function tutor(c) {
  const spec = suite.quiz.find((x) => x.id === c.lesson), { job, part, plan } = await lessonFor(c.lesson, spec);
  const events = [];
  let first = null, sentence = null, sofar = '';
  const r = await measured(async () => {
    const t0 = Date.now();
    try {
      // first: the first words on screen; sentence: the first whole sentence a student can read.
      await ndjson(`/api/tutor/${job}/${part}`, { message: c.message || '', intent: c.intent || null, screen: screenOf(plan, c.board), where: `board ${c.board}`, tz: 0 },
        (e) => { events.push(e); if (e.type !== 'text') return; first ??= Date.now() - t0; sofar += e.text; if (sentence == null && /[.!?:](?:\s|$)/.test(sofar.trim().slice(3))) sentence = Date.now() - t0; });
    } catch (e) { events.push({ type: 'error', error: e.message }); }
    return {};
  });
  const text = events.filter((e) => e.type === 'text').map((e) => e.text).join('');
  const unverified = events.filter((e) => e.flag === 'unverified').map((e) => e.text);
  const praise = /^\W*(?:great|nice|good|excellent|awesome|fantastic)\b/i.test(text) ? text.slice(0, 30) : null;
  const error = events.find((e) => e.type === 'error')?.error || null;
  return { id: c.id, first, sentence: sentence ?? (text ? r.ms : null), ...pick(r), text, leak: flawOf(text), praise, unverified, error, ok: !error && !flawOf(text) && !praise && !unverified.length };
}

function agentMessages() {
  if (!existsSync(join(data, 'app.sqlite'))) return [];
  const db = new DatabaseSync(join(data, 'app.sqlite'), { readOnly: true });
  try { return db.prepare("SELECT body FROM agent_messages ORDER BY rowid").all().map((x) => JSON.parse(x.body)); } catch { return []; } finally { db.close(); }
}

async function agent(c) {
  const seen = agentMessages().length, jobsBefore = (await api('GET', '/api/jobs')).jobs.length, turns = [];
  const r = await measured(async () => {
    const queue = c.say.map((message) => ({ message, tz: 0 })), answers = [...(c.answers || [])];
    let thread = null; // every case is its own conversation, so one case's answers do not change the next one's requests
    while (queue.length && turns.length < 5) {
      const body = queue.shift(), t0 = Date.now(), events = [];
      let first = null;
      try {
        await ndjson(thread ? `/api/agent/threads/${thread}` : '/api/agent/threads', body, (e) => {
          events.push(e);
          if (e.type === 'thread') thread = e.id;
          if (first == null && ['text', 'cards', 'ask', 'confirm'].includes(e.type)) first = Date.now() - t0;
        });
      } catch (e) { events.push({ type: 'error', error: e.message }); }
      turns.push({ sent: body.message ?? `(${body.action})`, first, ms: Date.now() - t0, events });
      const ask = events.find((e) => e.type === 'ask'), confirm = events.find((e) => e.type === 'confirm');
      if (confirm) queue.unshift({ confirm: confirm.id, action: c.decline ? confirm.actions.at(-1).id : confirm.actions[0].id, tz: 0 });
      else if (ask && turns.length < 4) queue.unshift({ message: answers.shift() || ask.options[0], tz: 0 });
    }
    return {};
  });
  // A tool with an action counts by its name and as name.action ("reminder.cancel").
  const used = agentMessages().slice(seen).flatMap((m) => (m.tool_calls || []).flatMap((tc) => {
    let action; try { action = JSON.parse(tc.function?.arguments || '{}').action; } catch {}
    return [tc.function?.name, ...(action ? [`${tc.function?.name}.${action}`] : [])];
  }));
  const made = (await api('GET', '/api/jobs')).jobs.length - jobsBefore;
  const said = turns.flatMap((t) => t.events.filter((e) => e.type === 'text').map((e) => e.delta)).join('');
  const why = [
    ...(c.tools || []).filter((t) => !used.includes(t)).map((t) => `did not call ${t}`),
    ...(c.not || []).filter((t) => used.includes(t)).map((t) => `called ${t}`),
    ...(c.any || []).filter((g) => !g.some((t) => used.includes(t))).map((g) => `called none of ${g.join('/')}`),
    ...(c.lesson && !made ? ['no lesson was started'] : []), ...(c.noLesson && made ? ['a lesson was started'] : []),
    ...turns.flatMap((t) => t.events.filter((e) => e.type === 'error').map((e) => `error: ${e.error}`)),
    ...(flawOf(said) ? [`showed "${flawOf(said)}"`] : []),
  ];
  return { id: c.id, used, lessons: made, first: turns[0]?.first ?? null, turns: turns.length, ...pick(r), said: said.slice(0, 600), why, ok: !why.length };
}

const pick = (r) => Object.fromEntries(['ms', 'calls', 'input', 'cached', 'output', 'thinking', 'cost', 'modelMs', 'replayed', 'failedCalls'].map((k) => [k, r[k]]));

// ── run ─────────────────────────────────────────────────────────────────────────────────────────
let exitCode = 0;
try {
  await api('POST', '/api/auth/register', { email: 'student@eval.test', password: randomBytes(9).toString('hex'), name: 'Eval Student' });
  await api('PATCH', '/api/account/plan', { plan: 'pro' }); // the eval's ~40 turns a day are more than the free plan's 30
  console.log(`eval ${live ? 'LIVE (model calls for unrecorded requests)' : 'replay ($0)'}${live && isPeak() ? ' — PEAK PRICING' : ''}; app at ${base}`);
  const suites = [['practice', practice], ['quiz', quiz], ['tutor', tutor], ['agent', agent]];
  for (const [name, run] of suites) {
    if (!wants(name)) continue;
    for (const c of suite[name]) {
      let r;
      try { r = await run(c); } catch (e) { r = { id: c.id, ok: false, error: e.message.split('\n')[0] }; }
      results[name].push(r);
      const cost = r.rounds ? r.rounds.reduce((a, x) => a + (x.cost || 0), 0) : r.cost;
      console.log(`${r.ok ? 'pass' : 'FAIL'} ${name}/${r.id}${r.error ? `: ${r.error}` : ''}${r.why?.length ? `: ${r.why.join('; ')}` : ''}  ${dollars(cost)}`);
    }
  }
} catch (e) { console.error(e); exitCode = 1; }
finally {
  server.kill('SIGTERM');
  await new Promise((ok) => { server.once('exit', ok); setTimeout(ok, 5000); });
  await closePythonPool();
}

// ── report ──────────────────────────────────────────────────────────────────────────────────────
const judgeCalls = costOf(calls().filter((c) => c.stage === 'judge'));
const flat = (name) => results[name].flatMap((r) => r.rounds || [r]);
const summary = {};
for (const name of Object.keys(results)) {
  const rows = flat(name);
  if (!rows.length) continue;
  const qs = rows.flatMap((r) => r.questions || []);
  const sum = (k) => rows.reduce((a, r) => a + (r[k] || 0), 0), mid = (k) => { const v = rows.map((r) => r[k]).filter((x) => x != null).sort((a, b) => a - b); return v.length ? v[v.length >> 1] : null; };
  summary[name] = {
    cases: results[name].length, failed: results[name].filter((r) => !r.ok).length, units: rows.length,
    calls: sum('calls'), output: sum('output'), thinking: sum('thinking'), input: sum('input'), cached: sum('cached'), cost: +sum('cost').toFixed(5),
    costPer: +(sum('cost') / rows.length).toFixed(6), callsPer: +(sum('calls') / rows.length).toFixed(2), msMedian: mid('ms'), firstMedian: mid('first'), sentenceMedian: mid('sentence'),
    ...(qs.length && { questions: qs.length, wrongKeys: qs.filter((x) => x.right === false).length, unjudged: qs.filter((x) => x.right == null).length, leaks: qs.filter((x) => x.leak).length }),
    replayed: sum('replayed'), failedCalls: sum('failedCalls'),
  };
}
console.log('\nfeature    cases fail  calls/unit  $/unit    median ms  first ms  questions wrong leaks');
for (const [name, s] of Object.entries(summary)) {
  console.log(`${name.padEnd(10)} ${String(s.cases).padStart(5)} ${String(s.failed).padStart(4)}  ${String(s.callsPer).padStart(10)}  ${dollars(s.costPer).padStart(8)}  ${String(s.msMedian ?? '–').padStart(9)}  ${String(s.firstMedian ?? '–').padStart(8)}  ${String(s.questions ?? '–').padStart(9)} ${String(s.wrongKeys ?? '–').padStart(5)} ${String(s.leaks ?? '–').padStart(5)}`);
}
if (summary.tutor?.sentenceMedian != null) console.log(`tutor: first sentence readable at ${summary.tutor.sentenceMedian} ms (median)`);
console.log(`judge: ${judgeCalls.calls} calls, ${dollars(judgeCalls.cost)}${judgeCalls.replayed ? ` (${judgeCalls.replayed} replayed)` : ''}`);
// Why the generator's templates were refused (the server's log), for low-yield rounds.
const refusals = serverLog.join('').split('\n').filter((l) => /refused:/.test(l)).map((l) => l.trim());
for (const l of refusals) console.log(`  ${l.slice(0, 400)}`);
const out = flag('json');
if (out) writeFileSync(out, `${JSON.stringify({ label: flag('label', ''), at: new Date().toISOString(), live, peak: isPeak(), summary, judge: judgeCalls, refusals, results }, null, 1)}\n`);
if (!argv.includes('--keep')) {
  rmSync(data, { recursive: true, force: true });
} else console.log(`kept: ${data}`);
process.exit(exitCode || (Object.values(summary).some((s) => s.failed) ? 1 : 0));
