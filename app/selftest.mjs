import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { DAY, applySignal, boardConcepts, conceptsFromTopic, confidence, lessonConcepts, mastery, normalizeConcept, openLearner, profileText,
  statusOf, streakOf, tokens } from './learner.mjs';
import { createLearning } from './routes/learning.mjs';
import { verifyQuestions } from '../engine/ai/quiz.mjs';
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
  assert.equal(profileText(items), 'STUDENT: secure: molar mass. Shaky: limiting reagent (lost twice, quiz: the 25.0 mL is not converted to litres). ' +
    'Learning: titration. New: equilibrium constant.');
  const many = Array.from({ length: 40 }, (_, i) => ({ concept: `a rather long concept name ${i}`, status: ['secure', 'shaky', 'learning'][i % 3], wrong: i % 4 }));
  const long2 = profileText(many);
  assert.ok(tokens(long2) <= 120 && long2.length > 300, `${tokens(long2)} tokens`);
  assert.match(long2, /concept name 0\b/); // the most relevant are the ones kept
  assert.equal(profileText([]), '');
  const slip = 'the moles of NaOH are taken as the moles of acid (the 1 : 2 ratio is left out)'; // one question, two concepts
  assert.equal(profileText([{ concept: 'titration', status: 'shaky', mistake: slip }, { concept: 'mole fraction', status: 'shaky', mistake: slip }]),
    'STUDENT: shaky: titration (quiz: the moles of NaOH are taken as the moles of acid), mole fraction.');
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
  const store = openLearner(join(dir0, 'learner.sqlite'));
  const tit = store.state('u', 'Titration'), mf = store.state('u', 'mole fraction');
  assert.ok(tit.lost === 1 && tit.attempts === 1 && tit.correct === 1 && tit.mistake === 'the 25.0 mL is not converted to litres');
  assert.ok(mf.attempts === 2 && mf.lost === 0); // the check on board 2 and the quiz
  assert.ok(mastery(tit, Date.now()) < mastery(mf, Date.now()));
  const kinds = new DatabaseSync(join(dir0, 'learner.sqlite')).prepare('SELECT kind, concepts FROM events ORDER BY id').all().map((e) => `${e.kind}:${JSON.parse(e.concepts).join('+')}`);
  assert.deepEqual(kinds, ['seen:titration+mole fraction', 'lost:titration', 'check:mole fraction', 'quiz:titration+mole fraction', 'slower:titration']);
  assert.deepEqual(store.sources('u', 'titration').map((s) => `${s.job}/${s.part}`), ['j1/q01']);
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
  assert.match(profile, /^STUDENT: .*shaky: titration \(lost once, quiz: the 25\.0 mL is not converted to litres\)/i);
  assert.ok(tokens(profile) <= 120);
  store.close();
  rmSync(dir0, { recursive: true, force: true });
  console.log('ok app: lessons, tutor turns, checks, quizzes and changes are signals, each counted once, on the right concept');

  // Two lessons finished two days ago: the home screen's overview writes each one's questions ahead (one call per
  // lesson), and the round takes them both, without another call.
  const dir2 = mkdtempSync(join(tmpdir(), 'learner-'));
  const two = new Map(['j1', 'j2'].map((id) => [id, { id, lessons: { q01: { qid: 'q01' } }, questions: [{ id: 'q01', text: `Question of ${id}` }] }]));
  const plans = { j1: { topic: 'Unit conversion', boards: [] }, j2: { topic: 'Mole fraction', boards: [] } };
  const pre = openLearner(join(dir2, 'learner.sqlite'));
  for (const id of ['j1', 'j2']) pre.record('u', { kind: 'finished', at: Date.now() - 2 * DAY, job: id, part: 'q01', concepts: [plans[id].topic], ref: id });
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
const seed = openLearner(join(data, 'learner.sqlite'));
seed.record('owner', { kind: 'finished', at: Date.now() - 2 * DAY, job, part: qid, concepts: ['Arithmetic'], ref: 'seed' });
const ahead = { id: 'set1', at: Date.now(), concepts: ['arithmetic'], usage: {},
  questions: (await verifyQuestions([sticks])).kept.map((x) => ({ ...x, concepts: ['arithmetic'], job, part: qid })) };
seed.saveRound('owner', ahead, 'ready', `${job}/${qid}`);
seed.close();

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
  assert.match(readFileSync(prompt, 'utf8'), /=== USER ===\nSTUDENT: learning: arithmetic\.\n\n\n\nSTUDENT: Please explain this\.\n\n=== YOUR TURN/); // the profile, on this turn only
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
  const kinds = new DatabaseSync(join(data, 'learner.sqlite')).prepare('SELECT kind, ref FROM events ORDER BY id').all().map((e) => `${e.kind} ${e.ref}`);
  assert.deepEqual(kinds, ['finished seed', `review ${round.round}/${rq.id}`, `quiz ${job}/${qid}/a`, `finished ${job}/${qid}`]);
  console.log('ok app: the server signals the learner model: lesson finished, quiz and review answers');
} finally {
  if (app) await stop();
  rmSync(data, { recursive: true, force: true });
}
