import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { DAY, applySignal, boardConcepts, conceptsFromTopic, confidence, lessonConcepts, mastery, normalizeConcept, openLearner, profileText,
  statusOf, streakOf, tokens } from './learner.mjs';
import { createLearning } from './routes/learning.mjs';
import { verifyQuestions } from '../engine/ai/quiz.mjs';
import { userSettingsFor } from './jobs.mjs';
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

// A review question with its program and one computed mistake (used below, and by the server's review).
const sticks = { text: 'Sticks of 3.0 cm and 4.5 cm are laid end to end. How long are they together, in mm?',
  options: [], unit: 'mm', explain: 'Together they are 7.5 cm, and each cm is 10 mm: 75 mm.',
  python: 'a = fact("a", 3.0, "cm")\nb = fact("b", 4.5, "cm")\ns = fact("sum", a + b, "cm")\nt = fact("total", s * 10, "mm")\n' +
    'mistake("cm_not_mm", s, "the lengths are not converted from cm to mm")\nanswer(t, unit="mm")' };

// ── the learner model (app/learner.mjs) ──────────────────────────────────────────────────────────────────────────
{
  const t0 = 1e12, near = (a, b) => Math.abs(a - b) < 1e-3;
  let st = applySignal({}, { kind: 'finished' }, t0);
  assert.ok(near(mastery(st, t0), (0.7 * 0.3 + 0.5) / 1.3)); // the weighted share of successes, with the half-right prior
  assert.equal(statusOf(st, t0), 'learning');
  const right = applySignal(st, { kind: 'review', o: 1 }, t0 + DAY), wrong = applySignal(st, { kind: 'review', o: 0 }, t0 + DAY);
  assert.ok(mastery(right, t0 + DAY) > 0.7 && mastery(wrong, t0 + DAY) < 0.35);
  assert.equal(statusOf(wrong, t0 + DAY), 'shaky');
  assert.equal(statusOf(applySignal(right, { kind: 'quiz', o: 1 }, t0 + DAY), t0 + DAY), 'secure');
  assert.ok(confidence(right, t0 + DAY) > confidence(st, t0));
  // Old evidence fades back towards "not known" (0.5); what was practised with long gaps fades more slowly.
  const later = (s, days) => mastery(s, t0 + days * DAY);
  assert.ok(later(right, 10) > later(right, 60) && later(right, 60) > 0.5 && later(right, 400) - 0.5 < 0.01);
  assert.ok(later({ ...right, gap: 30 }, 60) > later(right, 60));
  assert.throws(() => applySignal({}, { kind: 'quiz' }, t0), /needs its outcome/);
  console.log('ok app: mastery is the weighted share of successes, with a prior, fading with time');

  // Due dates: the next day after a lesson; a right answer after a real gap stretches it 1.5–3 times, right again the
  // same day does not, a wrong one cuts it to a quarter (at least a day); a struggle brings it back within a day.
  assert.equal(st.due, t0 + DAY);
  const p = mastery(right, t0 + DAY);
  assert.ok(near(right.gap, 1.5 + 1.5 * p) && right.due === Math.round(t0 + DAY + right.gap * DAY));
  const again = applySignal(right, { kind: 'review', o: 1 }, t0 + DAY + 60e3);
  assert.equal(again.due, right.due);
  let long = { ...right };
  for (let i = 0; i < 12; i++) long = applySignal(long, { kind: 'review', o: 1 }, long.due);
  assert.ok(long.gap === 60, `the gap stops at 60 days (${long.gap})`);
  const lapse = applySignal(long, { kind: 'review', o: 0 }, long.due);
  assert.ok(lapse.gap === 15 && lapse.lapses === 1 && lapse.wrong === 1);
  assert.equal(applySignal(right, { kind: 'review', o: 0 }, t0 + 2 * DAY).gap, 1);
  const lost = applySignal(long, { kind: 'lost' }, t0 + 3 * DAY);
  assert.ok(lost.due === t0 + 4 * DAY && lost.gap === 1 && lost.lost === 1);
  assert.equal(applySignal({}, { kind: 'seen' }, t0).due, undefined);
  assert.equal(streakOf([10, 11, 12], 12), 3);
  assert.equal(streakOf([10, 11], 12), 2); // today's learning may still come
  assert.equal(streakOf([9, 11], 13), 0);
  console.log('ok app: review dates grow with mastery, shrink on errors, come forward on a struggle');

  assert.equal(normalizeConcept(' Limiting Reactants '), 'limiting reagent');
  assert.equal(normalizeConcept('The Ionisation Energies'), 'ionization energy');
  assert.equal(normalizeConcept('ΔH'), 'enthalpy change');
  for (const same of ['mass', 'gases', 'kinetics', 'analysis']) assert.equal(normalizeConcept(same), same === 'gases' ? 'gas' : same);
  assert.deepEqual(conceptsFromTopic('Titration of a mixture and mole fraction'), ['titration', 'mole fraction']);
  assert.deepEqual(conceptsFromTopic('Net ionic equations: carbonates and acids'), ['net ionic equation']);
  assert.deepEqual(conceptsFromTopic('Heat, work, ΔU and ΔH'), ['heat', 'work', 'internal energy change']);
  const plan = { topic: 'Titration and mole fraction', boards: [
    { role: 'step', title: 'Moles of NaOH from the titration', beats: [{ say: 'The [[NaOH|sodium hydroxide]] titration used 25.0 mL.' }] },
    { role: 'step', title: 'Mole fraction of NaCl', beats: [{ say: 'Divide by the total.' }] }, { role: 'answer', title: 'Answer', beats: [] }] };
  assert.deepEqual(lessonConcepts({ plan }), ['titration', 'mole fraction']);
  assert.deepEqual(lessonConcepts({ plan, question: { concepts: ['Limiting reactant', 'molar mass'] } }), ['limiting reagent', 'molar mass']);
  assert.deepEqual(lessonConcepts({ plan: { ...plan, concepts: ['Stoichiometry'] }, question: { concepts: ['molar mass'] } }), ['stoichiometry']);
  const both = lessonConcepts({ plan });
  assert.deepEqual(boardConcepts(plan, 0, both), ['titration']);
  assert.deepEqual(boardConcepts(plan, 1, both), ['mole fraction']);
  assert.deepEqual(boardConcepts(plan, 2, both), both); // the answer board is about all of them
  console.log('ok app: concepts are named one way, from the lesson, the question or the topic, and boards find theirs');

  const items = [{ concept: 'limiting reagent', status: 'shaky', lost: 2, mistake: 'the 25.0 mL is not converted to litres' },
    { concept: 'equilibrium constant', status: 'new' }, { concept: 'molar mass', status: 'secure' }, { concept: 'titration', status: 'learning' }];
  assert.equal(profileText(items), 'Secure: molar mass. Shaky: limiting reagent (lost twice, quiz: the 25.0 mL is not converted to litres). ' +
    'Learning: titration. New: equilibrium constant.');
  const many = Array.from({ length: 40 }, (_, i) => ({ concept: `a rather long concept name ${i}`, status: ['secure', 'shaky', 'learning'][i % 3], wrong: i % 4 }));
  const long2 = profileText(many);
  assert.ok(tokens(long2) <= 120 && long2.length > 300, `${tokens(long2)} tokens`);
  assert.match(long2, /concept name 0\b/); // the most relevant are the ones kept
  assert.equal(profileText([]), '');
  const slip = 'the moles of NaOH are taken as the moles of acid (the 1 : 2 ratio is left out)'; // one question, two concepts
  assert.equal(profileText([{ concept: 'titration', status: 'shaky', mistake: slip }, { concept: 'mole fraction', status: 'shaky', mistake: slip }]),
    'Shaky: titration (quiz: the moles of NaOH are taken as the moles of acid), mole fraction.');
  console.log('ok app: the profile is factual, grouped, and at most 120 tokens');

  const dir0 = mkdtempSync(join(tmpdir(), 'learner-'));
  const jobs = new Map([['j1', { id: 'j1', lessons: { q01: { qid: 'q01', explanation: 'teach' } }, questions: [{ id: 'q01', text: 'A titration…' }] }]]);
  const job1 = jobs.get('j1'), ctx = { plan };
  const logged = [];
  const learning = createLearning({ data: dir0, user: 'u', jobs, context: () => ctx, llm: `replay:${dir0}`, log: (m) => logged.push(m) });
  learning.watched(job1, 'q01', { resume: { t: 4 } });
  learning.watched(job1, 'q01', { resume: { t: 9 } }); // the same lesson again: counted once
  learning.tutorTurn(job1, 'q01', ctx, { intent: 'lost', where: 'board 1 "Moles of NaOH from the titration" at 0:12' });
  learning.tutorTurn(job1, 'q01', ctx, { intent: null, where: 'board 1' });
  learning.tutorTurn(job1, 'q01', ctx, { intent: 'check', where: 'board 2 "Mole fraction of NaCl" at 1:02',
    shown: [{ type: 'tag', name: 'tick' }, { type: 'tag', name: 'tick' }, { type: 'tag', name: 'cross' }, { type: 'text', text: 'ok' }] });
  const quizQ = { id: 'qa', tries: 1 };
  learning.quizAnswer(job1, 'q01', ctx, quizQ, { correct: false, why: 'mistake', mistake: { says: 'the 25.0 mL is not converted to litres' } }, false);
  learning.quizAnswer(job1, 'q01', ctx, { ...quizQ, tries: 2 }, { correct: true }, true);
  learning.quizAnswer(job1, 'q01', ctx, { ...quizQ, tries: 2 }, { correct: true }, true); // asked again: counted once
  learning.changed(job1, 'q01', ctx, 'slower', 0);
  learning.tutorTurn(job1, 'q01', ctx, { intent: 'nonsense' }); // a hook never fails its route: it logs
  assert.deepEqual(logged, ['learning: unknown signal "nonsense"']);
  const store = openLearner(join(dir0, 'app.sqlite'));
  const tit = store.state('u', 'Titration'), mf = store.state('u', 'mole fraction');
  assert.ok(tit.lost === 1 && tit.attempts === 1 && tit.correct === 1 && tit.mistake === 'the 25.0 mL is not converted to litres');
  assert.ok(mf.attempts === 2 && mf.lost === 0); // the check on board 2 and the quiz
  assert.ok(mastery(tit, Date.now()) < mastery(mf, Date.now()));
  const kinds = new DatabaseSync(join(dir0, 'app.sqlite')).prepare('SELECT kind, concepts FROM events ORDER BY id').all().map((e) => `${e.kind}:${JSON.parse(e.concepts).join('+')}`);
  assert.deepEqual(kinds, ['seen:titration+mole fraction', 'lost:titration', 'check:mole fraction', 'quiz:titration+mole fraction', 'slower:titration']);
  assert.deepEqual(store.sources('u', 'titration').map((s) => `${s.job}/${s.part}`), ['j1/q01']);
  // Handwritten photo check (<verdict>) records graded attempt + mistake for Mistake Radar.
  learning.tutorTurn(job1, 'q01', ctx, { intent: 'check', where: 'board 2 "Mole fraction of NaCl" at 1:05',
    shown: [{ type: 'tag', name: 'verdict', attrs: { status: 'wrong', mistake: 'forgot to divide by total moles' } }] });
  const mfAfter = store.state('u', 'mole fraction');
  assert.ok(mfAfter.attempts === 3 && mfAfter.wrong === 1 && mfAfter.mistake === 'forgot to divide by total moles');
  assert.ok(store.mistakeRadar('u').some((b) => b.example === 'forgot to divide by total moles'));
  // A practice round (nothing is due yet), through the route itself: one replayed call for the lesson that taught both
  // concepts, the weakest first; the question whose program fails is dropped.
  writeFileSync(join(dir0, 'review-1.txt'), JSON.stringify({ questions: [sticks, { text: 'Broken', options: [], python: 'answer(1/0)' }] }));
  const call = async (path, body) => {
    const req = Object.assign([Buffer.from(JSON.stringify(body))], { method: 'POST' });
    const res = { writeHead(code) { this.code = code; }, end(b) { this.body = JSON.parse(b); } };
    await learning.route(req, res, new URL(`http://x${path}`));
    return res;
  };
  const made = await call('/api/review/round', { practice: true });
  assert.equal(made.code, 200, JSON.stringify(made.body));
  assert.deepEqual(made.body.questions.map((x) => x.concepts), [['titration', 'mole fraction']]);
  assert.equal((await call('/api/review/answer', { round: made.body.round, id: made.body.questions[0].id, reply: '7.5 mm' })).body.mistake,
    'the lengths are not converted from cm to mm');
  const profile = learning.profile(job1, 'q01');
  assert.match(profile, /^.*shaky: titration \(lost once, quiz: the 25\.0 mL is not converted to litres\)/i);
  assert.ok(tokens(profile) <= 120);
  store.close();
  rmSync(dir0, { recursive: true, force: true });
  console.log('ok app: lessons, tutor turns, checks, quizzes and changes are signals, each counted once, on the right concept');

  // Two lessons finished two days ago: the home screen's overview writes each one's questions ahead (one call per
  // lesson), and the round takes them both, without another call.
  const dir2 = mkdtempSync(join(tmpdir(), 'learner-'));
  const two = new Map(['j1', 'j2'].map((id) => [id, { id, lessons: { q01: { qid: 'q01' } }, questions: [{ id: 'q01', text: `Question of ${id}` }] }]));
  const plans = { j1: { topic: 'Unit conversion', boards: [] }, j2: { topic: 'Mole fraction', boards: [] } };
  const pre = openLearner(join(dir2, 'app.sqlite'));
  const twoDaysAgo = Date.now() - 2 * DAY;
  ['j1', 'j2'].forEach((id, i) => pre.record('u', { kind: 'finished', at: twoDaysAgo + i, job: id, part: 'q01', concepts: [plans[id].topic], ref: id }));
  pre.close();
  for (const n of [1, 2]) writeFileSync(join(dir2, `review-${n}.txt`), JSON.stringify({ questions: [sticks, { ...sticks, text: `${sticks.text} Again.` }] }));
  const pair = createLearning({ data: dir2, user: 'u', jobs: two, context: (j) => ({ plan: plans[j.id] }), llm: `replay:${dir2}`, log: () => {} });
  const reply = { writeHead(code) { this.code = code; }, end(b) { this.body = JSON.parse(b); } };
  await pair.route({ method: 'GET' }, reply, new URL('http://x/api/review'));
  assert.deepEqual(reply.body.due.map((c) => c.concept), ['unit conversion', 'mole fraction']);
  const served = Object.create(reply);
  await pair.route(Object.assign([Buffer.from('{}')], { method: 'POST' }), served, new URL('http://x/api/review/round'));
  assert.deepEqual(served.body.questions.map((x) => x.concepts.join()), ['unit conversion', 'unit conversion', 'mole fraction', 'mole fraction']);
  rmSync(dir2, { recursive: true, force: true });
  console.log('ok app: each lesson due gets its own review questions written ahead; a round takes them all');
}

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
// The learner met "arithmetic" in this lesson two days ago, so it is due for review, and the lesson's review questions
// are written ahead (checked by their programs here, as the server would: `sticks`, above).
const seed = openLearner(join(data, 'app.sqlite'));
seed.record('owner', { kind: 'finished', at: Date.now() - 2 * DAY, job, part: qid, concepts: ['Arithmetic'], ref: 'seed' });
const ahead = { id: 'set1', at: Date.now(), concepts: ['arithmetic'], usage: {},
  questions: (await verifyQuestions([sticks])).kept.map((x) => ({ ...x, concepts: ['arithmetic'], job, part: qid })) };
seed.saveRound('owner', ahead, 'ready', `${job}/${qid}`);
seed.close();

const lesson = `/api/jobs/${job}/lessons/${qid}`;
const tutor = `/api/tutor/${job}/${qid}`;
let app, base, stopped, cookie;
let output = '';
async function start(password, env = {}) {
  app = spawn(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url))], {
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
  const libraSettings = userSettingsFor('libra-tts');
  assert.equal(libraSettings.find((s) => s.key === 'voice').default, 'nina');
  assert.ok('sam' in libraSettings.find((s) => s.key === 'voice').choices);
  assert.ok('documentary' in libraSettings.find((s) => s.key === 'tone').choices);
  assert.equal(libraSettings.find((s) => s.key === 'tone').allowText, undefined);
  console.log('ok app: legacy tutor context and request errors');

  const due = await (await api('/api/review?tz=0')).json();
  assert.deepEqual(due.due.map((c) => c.concept), ['arithmetic']);
  assert.deepEqual(due.due[0].lessons.map((l) => `${l.job}/${l.part}`), [`${job}/${qid}`]);
  assert.equal(due.counts.due, 1);
  const round = await (await json('/api/review/round', 'POST', {})).json();
  assert.ok(!existsSync(join(data, 'review-1.prompt.md'))); // the questions written ahead: no model call
  assert.equal(round.questions.length, 1);
  const rq = round.questions[0];
  assert.ok(rq.concepts.join() === 'arithmetic' && rq.unit === 'mm' && !('answer' in rq) && !('mistakes' in rq));
  const answer1 = (reply) => json('/api/review/answer', 'POST', { round: round.round, id: rq.id, reply }).then((r) => r.json());
  assert.deepEqual(await answer1('7.5'), { correct: false, why: 'mistake', mistake: 'the lengths are not converted from cm to mm', done: false });
  const right = await answer1('75 mm');
  const [arith] = right.mastery;
  assert.ok(right.correct && right.done && right.answer === '75 mm' && arith.concept === 'arithmetic');
  assert.ok(arith.after > arith.before, JSON.stringify(arith));
  assert.deepEqual(await answer1('76 mm'), right); // a question that is done keeps its answer
  const after = await (await api('/api/review?tz=0')).json();
  assert.ok(after.due.length === 0 && after.streak === 1 && after.next > Date.now() + DAY);
  assert.equal(after.concepts[0].status, 'learning');
  console.log('ok app: review: what is due, a round written ahead, a computed mistake named, mastery moved');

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
  assert.match(readFileSync(prompt, 'utf8'), /=== USER ===\nABOUT THE STUDENT \(from earlier sessions\): Learning: arithmetic\.\n\n\n\nSTUDENT: Please explain this\.\n\n=== YOUR TURN/); // the profile, on this turn only
  const answer = await json(tutor + '/quiz/answer', 'POST', { round: 1, id: 'a', reply: '2' });
  assert.equal(answer.status, 200, await answer.text());
  writeFileSync(join(data, 'tutor-1.txt'), 'Here is an explanation.');
  assert.match(await (await turn).text(), /"type":"done"/);
  const saved = await (await api(tutor)).json();
  assert.equal(saved.turns.length, 2);
  const persisted = JSON.parse(readFileSync(join(dir, 'tutor', `${qid}.json`), 'utf8'));
  assert.equal(persisted.quizzes[0].questions[0].result.correct, true);
  console.log('ok app: overlapping tutor reply and quiz answer both persist');
  assert.equal((await json(lesson + '/resume', 'POST', { t: 30, done: true })).status, 200);

  await stop();
  await start('selftest-old-password');
  assert.equal((await api('/api/settings')).status, 200);
  await stop();
  await start('selftest-new-password');
  assert.equal((await api('/api/settings')).status, 401);
  console.log('ok app: password rotation revokes persisted sessions');
  const kinds = new DatabaseSync(join(data, 'app.sqlite')).prepare('SELECT kind, ref FROM events ORDER BY id').all().map((e) => `${e.kind} ${e.ref}`);
  assert.deepEqual(kinds, ['finished seed', `review ${round.round}/${rq.id}`, `quiz ${job}/${qid}/a`, `finished ${job}/${qid}`]);
  console.log('ok app: the server signals the learner model: lesson finished, quiz and review answers');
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
  applyEvent(l, { type: 'done', boards: 3, seconds: 41.5, usd: 0.0035, firstBoard: 6.2, stall: 4.5 }, 7000);
  assert.deepEqual([l.end.firstBoard, l.end.stall, l.timeline['mid-lesson stall']], [6.2, 4.5, 4.5]);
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
  assert.ok(led.refund('prefetch:a')); // a student-facing refund never pretends the spend did not happen
  assert.equal(led.debit('owner', 4, 'lesson:x').status, 503);
  assert.equal(led.spend('prefetch:b', 3), false);
  led.close();
  rmSync(join(lf, '..'), { recursive: true, force: true });
  console.log("ok ledger: a server's own spend counts against the daily cap; refunds do not unspend it");
}

// The engine's command line says how a command went in events: a solve from the shared cache, and failures.
{
  const { solutionKey } = await import('../engine/ai/solve.mjs');
  const tmp = mkdtempSync(join(tmpdir(), 'explainer-cli-'));
  const q = { id: 'q01', text: 'What is 6 times 7?', options: ['42', '24'] };
  writeFileSync(join(tmp, 'questions.json'), JSON.stringify({ questions: [q, { id: 'q02', text: 'What is 5 plus 5?', options: [] }] }));
  mkdirSync(join(tmp, 'shared'));
  writeFileSync(join(tmp, 'shared', `${solutionKey(q)}.json`), JSON.stringify({ q, solved: { asked: 'product', big_idea: '', steps: [], twin: '', python: '' },
    run: { facts: { p: { value: 42 } }, answer: { value: 42, option: 'A' } }, verified: { option: 'A', value: 42 } }));
  writeFileSync(join(tmp, 'lesson.mjs'), `export default ${JSON.stringify({ title: 'T', questions: join(tmp, 'questions.json'), solved: join(tmp, 'solved'),
    sharedSolved: join(tmp, 'shared'), settings: { solver: `replay:${join(tmp, 'none')}`, planner: `replay:${join(tmp, 'none')}` } })};\n`);
  const cli = async (...args) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../engine/cli.mjs', import.meta.url)), ...args], { stdio: ['ignore', 'pipe', 'pipe'],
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
  rmSync(fileURLToPath(new URL(`../out/selftest-${tmp.split('/').pop()}`, import.meta.url)), { recursive: true, force: true });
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
  assert.ok(Number(lives[0][3]) < Number(solves[1][3]), 'the lesson started while the question was being solved ahead');
  assert.ok(segs[0].data.readyAt < Number(solves[1][3]), 'its question board was published before the solve ahead ended');
  const done = await lib.wait((e) => lessonIn(e, part)?.status === 'done');
  const l = done.data.lessons[part];
  const steps = lib.got.filter((e) => lessonIn(e, part)).map((e) => e.data.lessons[part].step);
  assert.deepEqual([...new Set(steps)].filter(Boolean), ['solving', 'writing', 'checking']);
  assert.deepEqual([l.progress, l.built, l.total, l.boards.map((b) => b.title), l.seconds], [100, 4, 4, ['Question', 'Step 1', 'Step 2', 'Step 3'], 8]);
  // Its solution came from the solve ahead: no solver call of its own (planner and narration only).
  assert.deepEqual([l.usage.calls, l.usage.usd, l.usage.stages, l.solved.agreement], [2, 0.0025, { planner: 0.002, tts: 0.0005 }, 'cached']);
  assert.ok(l.timeline['solved ahead'] >= 0 && l.timeline['first board'] <= l.timeline['solved ahead']);
  assert.equal(l.log, undefined);
  assert.match(readFileSync(join(pdir, 'logs', `${part}.log`), 'utf8'), /board 4 ready/);
  console.log('ok app: a question opened is solved ahead once; its lesson plays its question board at once and waits for that solution');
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
  for (const d of readdirSync(fileURLToPath(new URL('../out', import.meta.url)))) {
    if (d.includes(pjob)) rmSync(fileURLToPath(new URL(`../out/${d}`, import.meta.url)), { recursive: true, force: true });
  }
  rmSync(pdata, { recursive: true, force: true });
}

// ── which course an upload belongs to (engine/ai/course.mjs) ─────────────────────────────────────────────────────
{
  const { pickCourse } = await import('../engine/ai/course.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'course-'));
  const courses = [{ id: 'a', name: 'MAK 203' }, { id: 'b', name: 'Calc II' }], questions = [{ text: 'Evaluate $\\int_0^1 x e^x\\,dx$.' }];
  ['{"course": 2}', 'Sure: {"course":1}', '{"course": 0}', '{"course": 7}', 'no idea'].forEach((t, i) => writeFileSync(join(dir, `course-${i + 1}.txt`), t));
  const pick = async () => (await pickCourse({ subject: 'maths', questions, courses, llm: `replay:${dir}` })).course?.id ?? null;
  assert.deepEqual([await pick(), await pick(), await pick(), await pick(), await pick()], ['b', 'a', null, null, null]);
  assert.equal((await pickCourse({ questions, courses: [], llm: `replay:${dir}` })).course, null); // no courses: no model call
  await assert.rejects(pick(), /no recorded response/);
  console.log('ok app: an upload is filed under the course the reader names, or under none');
}

// ── the student's memory (app/memory.mjs) ────────────────────────────────────────────────────────────────────────
{
  const { openMemory, lessonVariant, lessonText, tutorText } = await import('./memory.mjs');
  const { lessonKeys } = await import('./ledger.mjs');
  const mem = openMemory(new DatabaseSync(':memory:'));
  assert.deepEqual(mem.get('a'), { profile: { level: '', year: null, major: '', pace: 'normal', order: '', language: 'en', onboarded: false }, courses: [], preferences: [] });
  assert.equal(mem.lessonVariant('a'), '');
  assert.equal(lessonText(''), '');
  assert.equal(mem.tutorText('a'), '');
  mem.setProfile('a', { level: 'university', year: 2, major: '  Mechanical   engineering ', pace: 'slower', order: 'examples', language: 'tr', onboarded: true });
  assert.equal(mem.get('a').profile.major, 'Mechanical engineering');
  assert.equal(mem.setProfile('a', { year: 3 }).profile.onboarded, true); // a later change keeps the rest
  assert.equal(mem.get('a').profile.pace, 'slower');
  assert.equal(mem.setProfile('b', { level: 'high-school', year: 11 }).profile.year, 11);
  assert.equal(mem.setProfile('b', { level: 'university' }).profile.year, null); // the year belongs to the level it was given for
  assert.equal(mem.setProfile('b', { level: '' }).profile.level, '');
  for (const bad of [{ level: 'phd' }, { year: 0 }, { year: 2.5 }, { pace: 'warp' }, { language: 'xx' }]) assert.throws(() => mem.setProfile('a', bad), (e) => e.status === 400);
  const calc = mem.addCourse('a', { name: 'Calculus II', exam: '2026-12-16' }), phys = mem.addCourse('a', { name: 'Physics I' });
  assert.throws(() => mem.addCourse('a', { name: 'calculus ii' }), (e) => e.status === 409);
  assert.throws(() => mem.addCourse('a', { name: 'Chem', exam: '2026-02-30' }), (e) => e.status === 400);
  assert.throws(() => mem.updateCourse('a', phys.id, { name: 'Calculus II' }), (e) => e.status === 409);
  assert.equal(mem.updateCourse('a', phys.id, { exam: '2026-12-14' }).exam, '2026-12-14');
  assert.equal(mem.updateCourse('b', phys.id, { exam: '' }), null); // another student's course
  assert.equal(mem.removeCourse('b', calc.id), false);
  const pref = mem.addPreference('a', 'More worked examples');
  assert.equal(mem.lessonVariant('a'), 'university|slower|examples');
  assert.equal(lessonText(mem.lessonVariant('a')), 'University student. Go slower: smaller steps, nothing skipped. Start from a worked example, then the idea behind it.');
  assert.equal(tutorText(mem.get('a'), '2026-12-07'), 'University student, year 3; field: Mechanical engineering. Courses: Calculus II (exam 2026-12-16), Physics I (exam 2026-12-14). ' +
    'Today is 2026-12-07. Go slower: smaller steps, nothing skipped. Start from a worked example, then the idea behind it. ' +
    'Answer in Turkish, keeping technical terms in English as well. They asked: More worked examples.');
  // "Today" is the student's day: a clock 14 hours ahead of UTC and one 12 hours behind are never on the same date.
  const todayAt = (tz) => /Today is (\d{4}-\d{2}-\d{2})/.exec(mem.tutorText('a', tz))[1];
  assert.ok(todayAt(-840) > todayAt(720));
  {
    // A folder that is written again (the student changed how they are taught) stops answering for the old lesson.
    const led = openLedger(':memory:', {});
    led.remember('plan:old', '/x/part'); led.remember('plan:other', '/x/elsewhere');
    led.forget('/x/part');
    assert.equal(led.cached('plan:old'), null);
    assert.equal(led.cached('plan:other'), '/x/elsewhere');
    led.close();
  }
  assert.equal(mem.removePreference('a', pref.id), true);
  assert.equal(mem.removeCourse('a', calc.id), true);
  assert.equal(mem.get('a').courses.length, 1);
  assert.equal(mem.get('b').courses.length, 0);
  // Written lessons are shared: the lesson's cache key holds the part of the profile the writer is told, and nothing else.
  const q = { text: 'What is 2 + 2?', options: ['3', '4'] };
  assert.equal(lessonKeys(q, {}, '').plan, lessonKeys(q, {}, '', null, '').plan);
  assert.notEqual(lessonKeys(q, {}, '').plan, lessonKeys(q, {}, '', null, 'university|slower').plan);
  assert.equal(lessonVariant({ level: 'self', pace: 'normal', order: '', major: 'Law', language: 'tr' }), 'self');
  console.log('ok app: student memory validates, stays per student, and keys shared lessons by what the writer is told');
}

// ── v2 platform: SQLite WAL, legacy migration, multi-user isolation, fuzzy cache, question bank, smart learning ─
{
  const { createHash } = await import('node:crypto');
  const { openAppDb } = await import('./db.mjs');
  const { CACHE_VERSION } = await import('./ledger.mjs');
  const { questionFingerprint } = await import('../engine/ai/solve.mjs');
  const v2Data = mkdtempSync(join(tmpdir(), 'explainer-v2-test-'));
  const legId = '111122223333';
  const outPrefix = `${createHash('sha256').update(v2Data).digest('hex').slice(0, 8)}-`;
  const legDir = join(v2Data, 'jobs', legId);
  const legOut = fileURLToPath(new URL(`../out/${outPrefix}job-${legId}-q01-quick/q01-quick`, import.meta.url));
  const legPlanDir = join(v2Data, 'lessons', `job-${legId}`);
  const tplDir = join(v2Data, 'replay');
  mkdirSync(legDir, { recursive: true });
  mkdirSync(join(legDir, 'solved'), { recursive: true });
  mkdirSync(join(legOut, 'ai'), { recursive: true });
  mkdirSync(legPlanDir, { recursive: true });
  mkdirSync(tplDir, { recursive: true });

  const origQuestion = {
    id: 'q01',
    text: 'A 2.00 mol sample of an ideal gas is dissolved at 300 K in a 2.00 L rigid flask. Calculate the pressure.',
    options: ['12.31 atm', '24.62 atm', '6.15 atm', '1.00 atm'],
    topic: 'ideal gas law',
    concepts: ['ideal gas law', 'stoichiometry'],
  };
  const planObj = {
    version: 1,
    style: 'quick',
    label: 'Q1',
    topic: 'ideal gas law',
    concepts: ['ideal gas law', 'stoichiometry'],
    source: origQuestion,
    facts: { n: { value: 2, unit: 'mol', means: 'moles' }, P: { value: 24.62, unit: 'atm', means: 'pressure' } },
    answer: { option: 'B', text: '24.62 atm' },
    key_sentence: 'PV equals nRT for any ideal gas.',
    boards: [{ role: 'answer', title: 'Result', beats: [{ say: 'PV equals nRT.', show: [{ type: 'box', kind: 'answer', title: 'Result', text: 'P = 24.62 atm' }] }] }],
  };
  writeFileSync(join(legPlanDir, 'q01-quick.json'), JSON.stringify(planObj));
  writeFileSync(join(legOut, 'ai', 'plan.json'), JSON.stringify(planObj));
  writeFileSync(join(legOut, 'index.html'), '<!doctype html><title>Lesson</title>');
  writeFileSync(join(legOut, 'ai', 'summary.json'), JSON.stringify({ question: origQuestion, solved: { big_idea: 'Use PV=nRT', trap: 'Convert mL to L and °C to K' } }));
  writeFileSync(join(legDir, 'solved', 'q01-seed.json'), JSON.stringify({
    solved: { big_idea: 'Use PV = nRT', trap: 'Forgot Kelvin conversion' },
    verified: { option: 'B', value: 24.62, unit: 'atm' },
  }));
  writeFileSync(join(legDir, 'job.json'), JSON.stringify({
    id: legId,
    created: Date.now() - 1000,
    name: 'Gas Midterm',
    subject: 'chemistry',
    constants: 'R = 0.08206 L atm mol^-1 K^-1',
    status: 'ready',
    settings: { explanation: 'quick' },
    questions: [origQuestion],
    lessons: {
      'q01-quick': { qid: 'q01', explanation: 'quick', status: 'done', progress: 100, seconds: 25, boards: 3, page: `/lesson/${legId}/q01-quick/` },
    },
  }));

  // Seed a lesson cache entry and parameterized question template in app.sqlite + legacy learner mistakes
  const seedDb = openAppDb(join(v2Data, 'app.sqlite'));
  const journalMode = new DatabaseSync(join(v2Data, 'app.sqlite')).prepare('PRAGMA journal_mode').get().journal_mode;
  assert.equal(journalMode.toLowerCase(), 'wal');
  seedDb.putLessonCache({
    key: 'cache-gas-q01-quick',
    fp: questionFingerprint(origQuestion, 'R = 0.08206 L atm mol^-1 K^-1'),
    style: 'quick',
    cacheVersion: CACHE_VERSION,
    sourceJob: legId,
    sourcePart: 'q01-quick',
    planPath: join(legOut, 'ai', 'plan.json'),
  });
  const tpl = {
    text_tpl: 'A {n} mol sample of ideal gas at {T} K occupies 2.00 L. Find P.',
    explain_tpl: 'Use PV=nRT with n={n} mol and T={T} K.',
    sample_options: ['12.31 atm', '24.62 atm', '6.15 atm', '1.00 atm'],
    unit: 'atm',
    kind: 'mc',
    params: { n: { choices: [1.0, 2.0, 3.0, 4.0] }, T: { min: 250, max: 350, decimals: 0 } },
    python: [
      'n = fact("n", P["n"], "mol", "moles")',
      'T = fact("T", P["T"], "K", "temperature")',
      'ans = fact("pressure", n * 0.08206 * T / 2.0, "atm", "pressure")',
      'mistake("forgot_V", n * 0.08206 * T, "forgot to divide by 2.00 L")',
      'answer(ans, unit="atm")',
    ].join('\n'),
  };
  seedDb.putQuestionTemplate({
    id: 'tpl-gas-1',
    sourceKey: `${legId}/q01-quick`,
    concepts: ['ideal gas law', 'stoichiometry'],
    level: 1,
    kind: 'mc',
    template: tpl,
  });
  seedDb.close();

  const seedLearn = openLearner(join(v2Data, 'app.sqlite'));
  seedLearn.record('owner', { kind: 'finished', job: legId, part: 'q01-quick', concepts: ['ideal gas law', 'stoichiometry'], ref: 'v2-fin' });
  seedLearn.record('owner', { kind: 'quiz', job: legId, part: 'q01-quick', concepts: ['ideal gas law'], o: 0, ref: 'v2-q1', data: { mistake: 'Forgot to convert 25 °C to Kelvin' } });
  seedLearn.record('owner', { kind: 'quiz', job: legId, part: 'q01-quick', concepts: ['stoichiometry'], o: 0, ref: 'v2-q2', data: { mistake: 'Forgot to convert C to Kelvin' } });
  seedLearn.close();

  let v2Proc, v2Base, v2Stop;
  let v2Out = '';
  const hasDocker = spawnSync('docker', ['image', 'inspect', 'explainer-python:1'], { stdio: 'ignore' }).status === 0;
  const startV2 = async () => {
    v2Proc = spawn(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url))], {
      env: { ...process.env, APP_DATA: v2Data, APP_PASSWORD: 'v2-owner-pw', APP_ALLOW_PLAN_SWITCH: '1', APP_TUTOR: `replay:${tplDir}`, PORT: '',
        ...(hasDocker && { EXPLAINER_PYTHON_SANDBOX: 'docker' }) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    v2Stop = once(v2Proc, 'exit');
    v2Out = '';
    v2Proc.stderr.on('data', (d) => { v2Out += d; });
    const rl = createInterface({ input: v2Proc.stdout });
    for await (const line of rl) {
      const port = /Explainer Studio on port (\d+)/.exec(line)?.[1];
      if (port) { v2Base = `http://127.0.0.1:${port}`; v2Proc.stdout.on('data', (d) => { v2Out += d; }).resume(); return; }
    }
    throw new Error(v2Out || 'v2 server exited before listening');
  };
  const stopV2 = async () => { if (v2Proc) { v2Proc.kill(); await v2Stop; v2Proc = null; } };

  try {
    await startV2();
    const callAs = (ck, path, opts = {}) => fetch(v2Base + path, { ...opts, headers: { Cookie: ck, ...opts.headers }, redirect: 'manual' });

    // Owner login sees migrated legacy job + readiness + mistakeRadar + cheatsheet + concept detail without any LLM call
    const ownerLogin = await fetch(v2Base + '/login', { method: 'POST', body: new URLSearchParams({ password: 'v2-owner-pw' }), redirect: 'manual' });
    const ownerCk = ownerLogin.headers.get('set-cookie')?.split(';')[0];
    assert.ok(ownerCk);
    const ownerJobs = await (await callAs(ownerCk, '/api/jobs')).json();
    assert.ok(ownerJobs.jobs.some((j) => j.id === legId));

    const rev = await (await callAs(ownerCk, '/api/review?tz=0')).json();
    assert.ok(rev.readiness && typeof rev.readiness.pct === 'number');
    assert.ok(Array.isArray(rev.mistakeRadar) && rev.mistakeRadar.length >= 1);
    assert.ok(rev.recommendedNext && rev.recommendedNext.title);

    const conceptRes = await (await callAs(ownerCk, '/api/learning/concepts/' + encodeURIComponent('ideal gas law'))).json();
    assert.equal(conceptRes.concept, 'ideal gas law');
    assert.ok(conceptRes.mistakes.some((m) => /Kelvin/i.test(m.mistake || m)));

    const cheatRes = await (await callAs(ownerCk, `/api/jobs/${legId}/cheatsheet`)).json();
    assert.equal(cheatRes.jobId, legId);
    assert.equal(cheatRes.questions.length, 1);
    assert.match(cheatRes.questions[0].keySentence, /PV equals nRT/);
    assert.match(cheatRes.questions[0].trap, /Kelvin/);

    // Multi-user signup, plan switching, owner escalation block, and cross-user isolation
    const regA = await fetch(v2Base + '/api/auth/register', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', name: 'Alice', password: 'password123' }),
    });
    assert.equal(regA.status, 201);
    const aliceCk = regA.headers.get('set-cookie')?.split(';')[0];
    assert.ok(aliceCk);

    const regB = await fetch(v2Base + '/api/auth/register', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bob@example.com', name: 'Bob', password: 'password123' }),
    });
    assert.equal(regB.status, 201);
    const bobCk = regB.headers.get('set-cookie')?.split(';')[0];

    const aliceAcc = await (await callAs(aliceCk, '/api/account')).json();
    assert.equal(aliceAcc.plan.id, 'free');
    const esc = await callAs(aliceCk, '/api/account/plan', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plan: 'owner' }),
    });
    assert.equal(esc.status, 403);
    const upgraded = await callAs(aliceCk, '/api/account/plan', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plan: 'plus' }),
    });
    assert.equal(upgraded.status, 200);
    assert.equal((await upgraded.json()).plan.id, 'plus');

    // Bob cannot access Owner's legacy job, tutor, lesson, or cheatsheet
    assert.equal((await callAs(bobCk, `/api/jobs/${legId}/cheatsheet`)).status, 404);
    assert.equal((await callAs(bobCk, `/api/tutor/${legId}/q01-quick`)).status, 404);
    assert.equal((await callAs(bobCk, `/lesson/${legId}/q01-quick/index.html`)).status, 404);

    // The student's memory over HTTP: each student's own, validated, and not readable signed out
    const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await fetch(v2Base + '/api/memory')).status, 401);
    const empty = await (await callAs(aliceCk, '/api/memory')).json();
    assert.equal(empty.profile.onboarded, false);
    assert.deepEqual(Object.keys(empty.choices.levels), ['high-school', 'university', 'self']);
    const setP = await (await callAs(aliceCk, '/api/memory/profile', json('PATCH', { level: 'university', year: 2, major: 'Mechanical engineering', pace: 'slower', onboarded: true }))).json();
    assert.equal(setP.profile.onboarded, true);
    assert.equal((await callAs(aliceCk, '/api/memory/profile', json('PATCH', { pace: 'warp' }))).status, 400);
    const made = await callAs(aliceCk, '/api/memory/courses', json('POST', { name: 'Thermodynamics', exam: '2026-12-21' }));
    assert.equal(made.status, 201);
    const thermo = (await made.json()).course;
    assert.equal((await callAs(aliceCk, '/api/memory/courses', json('POST', { name: 'thermodynamics' }))).status, 409);
    assert.equal((await callAs(bobCk, `/api/memory/courses/${thermo.id}`, json('PATCH', { exam: '' }))).status, 404);
    assert.equal((await callAs(bobCk, `/api/memory/courses/${thermo.id}`, { method: 'DELETE' })).status, 404);
    assert.equal((await (await callAs(aliceCk, `/api/memory/courses/${thermo.id}`, json('PATCH', { exam: '2026-12-14' }))).json()).course.exam, '2026-12-14');
    const prefMade = (await (await callAs(aliceCk, '/api/memory/preferences', json('POST', { text: 'More worked examples' }))).json()).preference;
    assert.equal((await callAs(aliceCk, '/api/memory/preferences', json('POST', { text: '  ' }))).status, 400);
    const aliceMem = await (await callAs(aliceCk, '/api/memory')).json();
    assert.deepEqual(aliceMem.courses, [{ id: thermo.id, name: 'Thermodynamics', exam: '2026-12-14' }]);
    assert.deepEqual(aliceMem.preferences, [prefMade]);
    assert.equal(aliceMem.profile.pace, 'slower');
    const bobMem = await (await callAs(bobCk, '/api/memory')).json();
    assert.deepEqual([bobMem.profile.level, bobMem.courses, bobMem.preferences], ['', [], []]);
    assert.equal((await callAs(aliceCk, `/api/memory/preferences/${prefMade.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await callAs(aliceCk, `/api/memory/preferences/${prefMade.id}`, { method: 'DELETE' })).status, 404);
    assert.equal((await callAs(bobCk, '/api/jobs')).json ? (await (await callAs(bobCk, '/api/jobs')).json()).jobs.length : -1, 0);

    // An upload is filed under one of its owner's courses, moved, and unfiled again when the course is removed.
    const chem = (await (await callAs(ownerCk, '/api/memory/courses', json('POST', { name: 'CHEM 101' }))).json()).course;
    const courseOf = async () => (await (await callAs(ownerCk, '/api/jobs')).json()).jobs.find((j) => j.id === legId).courseId;
    assert.equal(await courseOf(), undefined);
    assert.equal((await callAs(ownerCk, `/api/jobs/${legId}`, json('PATCH', { courseId: thermo.id }))).status, 400); // Alice's course
    assert.equal((await callAs(aliceCk, `/api/jobs/${legId}`, json('PATCH', { courseId: thermo.id }))).status, 404); // the owner's upload
    await callAs(ownerCk, `/api/jobs/${legId}`, json('PATCH', { title: 'Legacy Chemistry' }));
    const filed = await (await callAs(ownerCk, `/api/jobs/${legId}`, json('PATCH', { courseId: chem.id }))).json();
    assert.equal(filed.job.courseId, chem.id);
    assert.equal(filed.job.title, 'Legacy Chemistry'); // moving it does not rename it
    assert.equal((await (await callAs(ownerCk, `/api/jobs/${legId}`, json('PATCH', { courseId: '' }))).json()).job.courseId, '');
    await callAs(ownerCk, `/api/jobs/${legId}`, json('PATCH', { courseId: chem.id }));
    assert.equal((await callAs(ownerCk, `/api/memory/courses/${chem.id}`, { method: 'DELETE' })).status, 200);
    assert.equal(await courseOf(), undefined);

    // Owner quiz instant instantiation from question_bank ($0.00, 0 LLM calls)
    const bankQuiz = await callAs(ownerCk, `/api/tutor/${legId}/q01-quick/quiz`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fresh: true }),
    });
    assert.equal(bankQuiz.status, 200);
    const qzData = await bankQuiz.json();
    assert.equal(qzData.fromBank, true);
    assert.ok(qzData.questions.length >= 1 && qzData.questions[0].text && Array.isArray(qzData.questions[0].options));
    assert.ok(!existsSync(join(tplDir, 'quiz-1.txt')));

    // Bob seeds a job with an OCR-typo variant of origQuestion ("dissoIved" instead of "dissolved") and starts a lesson -> hits Owner's fuzzy lesson cache!
    const bobJobId = '222233334444';
    const ocrQuestion = {
      ...origQuestion,
      text: 'A 2.00 mol sample of an ideal gas is dissoIved at 300 K in a 2.00 L rigid flask. Calculate the pressure.',
    };
    const bobJobDir = join(v2Data, 'jobs', bobJobId);
    mkdirSync(bobJobDir, { recursive: true });
    writeFileSync(join(bobJobDir, 'job.json'), JSON.stringify({
      id: bobJobId, userId: (await (await callAs(bobCk, '/api/account')).json()).user.id,
      created: Date.now(), name: 'OCR Copy', constants: 'R = 0.08206 L atm mol^-1 K^-1',
      status: 'ready', settings: { explanation: 'quick' }, questions: [ocrQuestion], lessons: {},
    }));
    await stopV2();
    // Restart so Bob's new job.json is loaded into memory cleanly, or wait: register Bob's job via SQLite migration!
    // Remove bobJobId from disk migration? No, server migrates jobs/*/job.json on startup — wait: upsert sets owner for legacy disk jobs unless userId is already set! Let's check:
    const fixDb = openAppDb(join(v2Data, 'app.sqlite'));
    const bobUser = fixDb.getUserByEmail('bob@example.com');
    fixDb.upsertJob(bobUser.id, JSON.parse(readFileSync(join(bobJobDir, 'job.json'), 'utf8')));
    fixDb.close();
    await startV2();

    const bobLogin2 = await fetch(v2Base + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bob@example.com', password: 'password123' }),
    });
    const bobCk2 = bobLogin2.headers.get('set-cookie')?.split(';')[0];
    const startCached = await callAs(bobCk2, `/api/jobs/${bobJobId}/lessons`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ qid: 'q01', settings: { explanation: 'quick' } }),
    });
    assert.equal(startCached.status, 200);
    const cachedBody = await startCached.json();
    assert.equal(cachedBody.job.lessons['q01-quick'].status, 'done');
    assert.equal(cachedBody.job.lessons['q01-quick'].fromCache, true);
    const bobUsage = await (await callAs(bobCk2, '/api/account/usage')).json();
    assert.ok(bobUsage.events.some((e) => e.from_cache === 1 && e.kind === 'lesson'));

    // Also test instant $0.00 review round from question_bank for owner
    const ownerLogin2 = await fetch(v2Base + '/login', { method: 'POST', body: new URLSearchParams({ password: 'v2-owner-pw' }), redirect: 'manual' });
    const ownerCk2 = ownerLogin2.headers.get('set-cookie')?.split(';')[0];
    const bankRev = await callAs(ownerCk2, '/api/review/round', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ practice: true, focus: ['ideal gas law'] }),
    });
    assert.equal(bankRev.status, 200);
    const revData = await bankRev.json();
    assert.equal(revData.fromBank, true);
    assert.ok(revData.questions.length >= 1);

    console.log('ok v2: SQLite WAL, multi-user auth/plans, isolation, fuzzy lesson cache, $0.00 question_bank, readiness/radar/cheatsheet');

    // Audit security, data lifecycle, and performance regressions
    // H1: CSP header present on responses
    const cspRes = await callAs(ownerCk2, '/api/settings');
    assert.ok(cspRes.headers.get('content-security-policy')?.includes("default-src 'self'"));
    const settingsPayload = await cspRes.json();
    assert.ok(settingsPayload.steps && settingsPayload.expectedBoards);

    // M8: invalid upload extension returns 400 without consuming upload quota or creating job dir
    const jobsDirBefore = readdirSync(join(v2Data, 'jobs')).length;
    const badForm = new FormData();
    badForm.append('file', new Blob(['hello'], { type: 'application/octet-stream' }), 'evil.exe');
    const badUpload = await callAs(bobCk2, '/api/jobs', { method: 'POST', body: badForm });
    assert.equal(badUpload.status, 400);
    assert.equal(readdirSync(join(v2Data, 'jobs')).length, jobsDirBefore);

    // P7: resume writes directly to lesson_resume table
    const resPost = await callAs(bobCk2, `/api/jobs/${bobJobId}/lessons/q01-quick/resume`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: 12.4, done: false }),
    });
    assert.equal(resPost.status, 200);
    const dbCheck = openAppDb(join(v2Data, 'app.sqlite'));
    assert.equal(dbCheck.getAllResumes().get(bobJobId)?.['q01-quick']?.t, 12.4);

    // C4: question_bank deduplicates identical templates deterministically
    const tpl1 = dbCheck.putQuestionTemplate({ sourceKey: 'dup/1', concepts: ['enthalpy'], level: 1, kind: 'mc', template: { text_tpl: 'Find {x}', python: 'answer(1)' } });
    const tpl2 = dbCheck.putQuestionTemplate({ sourceKey: 'dup/2', concepts: ['enthalpy'], level: 1, kind: 'mc', template: { text_tpl: 'Find {x}', python: 'answer(1)' } });
    assert.equal(tpl1, tpl2);
    assert.equal(dbCheck.findQuestionTemplates({ concepts: ['enthalpy'], level: 1 }).length, 1);

    // M3: lesson_cache stores audio_sig and prefers matching voice/speed signatures
    const m3Fp = { exact: 'ex-m3', loose: 'lo-m3', words: ['ideal', 'gas'] };
    dbCheck.putLessonCache({ key: 'm3:nina', fp: m3Fp, style: 'quick', cacheVersion: 1, sourceJob: 'j1', sourcePart: 'q01-quick', planPath: '/tmp/p.json', audioSig: 'sig-nina' });
    dbCheck.putLessonCache({ key: 'm3:omar', fp: m3Fp, style: 'quick', cacheVersion: 1, sourceJob: 'j2', sourcePart: 'q01-quick', planPath: '/tmp/p.json', audioSig: 'sig-omar' });
    assert.equal(dbCheck.findLessonCache({ fp: m3Fp, style: 'quick', cacheVersion: 1, audioSig: 'sig-nina' })?.audio_sig, 'sig-nina');
    assert.equal(dbCheck.findLessonCache({ fp: m3Fp, style: 'quick', cacheVersion: 1, audioSig: 'sig-omar' })?.audio_sig, 'sig-omar');
    assert.notEqual(dbCheck.findLessonCache({ fp: m3Fp, style: 'quick', cacheVersion: 1, audioSig: 'sig-other' })?.audio_sig, 'sig-other');
    dbCheck.close();

    // H2 + single unified DB: deleting a job purges jobs, lesson_resume, lesson_cache, question_bank, learner tables, and anonymizes usage_events
    assert.equal(existsSync(join(v2Data, 'ledger.sqlite')), false);
    assert.equal(existsSync(join(v2Data, 'learner.sqlite')), false);
    const delOwnerJob = await callAs(ownerCk2, `/api/jobs/${legId}`, { method: 'DELETE' });
    assert.equal(delOwnerJob.status, 200);
    const dbAfter = openAppDb(join(v2Data, 'app.sqlite'));
    assert.equal(dbAfter.getJob(legId), null);
    assert.equal(dbAfter.db.prepare('SELECT COUNT(*) AS n FROM lesson_cache WHERE source_job = ?').get(legId).n, 0);
    assert.equal(dbAfter.db.prepare('SELECT COUNT(*) AS n FROM usage_events WHERE job_id = ?').get(legId).n, 0);
    const learnerAfter = openLearner(dbAfter.db);
    assert.equal(learnerAfter.sources('owner', 'ideal gas law').length, 0);
    dbAfter.close();

    // M2 + M7: default config disables plan switching (403) and ignores spoofed X-Forwarded-For without TRUST_PROXY=1
    const { loadConfig } = await import('./config.mjs');
    const { createAuth } = await import('./auth.mjs');
    const defCfg = loadConfig({});
    assert.equal(defCfg.ALLOW_PLAN_SWITCH, false);
    assert.equal(defCfg.TRUST_PROXY, false);
    assert.equal(defCfg.WATCHDOG_MS, 10 * 60e3);

    const authDb = openAppDb(join(v2Data, 'auth-test.sqlite'));
    const strictAuth = createAuth({ db: authDb, password: 'secret-password', trustProxy: false });
    const fakeReq = (fwd) => ({ headers: { 'x-forwarded-for': fwd }, socket: { remoteAddress: '127.0.0.1' } });
    for (let i = 0; i < 25; i++) assert.equal(strictAuth.checkRateLimit(fakeReq(`10.0.0.${i}`)).ok, true);
    assert.equal(strictAuth.checkRateLimit(fakeReq('10.0.0.99')).ok, false); // spoofed header didn't bypass limit!
    authDb.close();

    // M4 + M10 + C5: server-wide dailyCap enforced for non-owners across lesson, narrate, and video
    const { openLedger } = await import('./ledger.mjs');
    const { quotaCheck } = await import('./plans.mjs');
    const capDb = openAppDb(join(v2Data, 'cap-test.sqlite'));
    const capLedger = openLedger(':memory:', { startCredits: 100, dailyCap: 2, enforce: true });
    capLedger.spend('prior', 2);
    const student = { id: 'u1', role: 'student', plan: 'pro' };
    assert.equal(quotaCheck(capDb, capLedger, student, 'lesson', 1).status, 503);
    assert.equal(quotaCheck(capDb, capLedger, student, 'narrate', 1).status, 503);
    assert.equal(quotaCheck(capDb, capLedger, student, 'video', 2).status, 503);
    capLedger.close();
    capDb.close();

    // M1: corrupt tutor session JSON releases tutorBusy instead of wedging in 409
    const bobTutorDir = join(v2Data, 'jobs', bobJobId, 'tutor');
    mkdirSync(bobTutorDir, { recursive: true });
    writeFileSync(join(bobTutorDir, 'q01.json'), '{corrupt json');
    const badTutor1 = await callAs(bobCk2, `/api/tutor/${bobJobId}/q01-quick`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'hi', screen: 'B1' }),
    });
    assert.equal(badTutor1.status, 500);
    const badTutor2 = await callAs(bobCk2, `/api/tutor/${bobJobId}/q01-quick`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'hi again', screen: 'B1' }),
    });
    assert.equal(badTutor2.status, 500); // NOT 409: tutorBusy was cleanly released!

    console.log('ok audit: CSP, M1 tutorBusy, M2 plan switch default off, M4/M10/C5 dailyCap, M7 trustProxy, M8 ext validation, H2 full deletion, C4 bank dedup, P7 resume table');
  } catch (e) {
    console.error(v2Out);
    throw e;
  } finally {
    await stopV2();
    for (const d of readdirSync(fileURLToPath(new URL('../out', import.meta.url)))) {
      if (d.startsWith(outPrefix)) rmSync(fileURLToPath(new URL(`../out/${d}`, import.meta.url)), { recursive: true, force: true });
    }
    rmSync(v2Data, { recursive: true, force: true });
  }
}
