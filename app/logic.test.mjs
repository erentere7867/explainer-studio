// What the app works out by itself: knowing, planning, remembering, the conversation. No server and no paid model.
import { runTurn } from '../engine/ai/agent.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { NO_CREDIT } from '../engine/ai/provider.mjs';
import { unmarked } from '../engine/shared/text.mjs';
import { TOOLS, cardUpdate, lessonMessage, localTime } from './agent.mjs';
import { openChat } from './chat.mjs';
import { openAppDb } from './db.mjs';
import { accountSummary } from './entitlements.mjs';
import { serveFile } from './http.mjs';
import { openIdeas, wording } from './ideas.mjs';
import { createCurriculum } from './curriculum.mjs';
import { downscale } from './jobs/media.mjs';
import { DAY, addDays, dayOf, mastery, nextSteps, openLearner, standing, statusOf, step } from './learner.mjs';
import { openLessons } from './lessons.mjs';
import { openKept } from './kept.mjs';
import { openNames, sentenceCase } from './names.mjs';
import { openMemory } from './memory.mjs';
import { openPractice } from './practice.mjs';
import { splitStroke, sweepTouchesPath } from './public/js/ink-erase.js';
import { slipText } from './public/js/judge.js';
import { shownItems } from './routes/agent.mjs';
import { LOOKS } from './public/js/first-looks.js';
import { matches } from './public/js/i18n.js';
import turkish from './public/js/words-tr.js';
import { startStubModel } from './stub-model.mjs';
import { createStudy } from './study.mjs';

const memoryDb = () => new DatabaseSync(':memory:'), quiet = () => {};

test('the eraser splits a stroke where it was swept and keeps the rest as it was drawn', () => {
  const line = [[0, 0, 0.25], [80, 0, 0.75]];
  const split = [[[0, 0, 0.25], [30, 0, 0.4375]], [[50, 0, 0.5625], [80, 0, 0.75]]];
  assert.deepEqual(splitStroke(line, [40, 0], [40, 0], 10), split);
  assert.deepEqual(splitStroke(line, [40, -20], [40, 20], 10), split);
  assert.equal(splitStroke(line, [40, 20], [50, 20], 10), null);
  assert.deepEqual(splitStroke([[40, 0, 0.5]], [40, -20], [40, 20], 10), []);
  const taper = [[0, 0, 0], [80, 0, 1]];
  for (const [from, to] of [[[40, 0], [40, 0]], [[40, -20], [40, 20]]]) {
    const [left, right] = splitStroke(taper, from, to, 5, (p) => 10 * p);
    assert.ok(Math.abs(left[1][0] - 80 * 35 / 90) < 1e-9);
    assert.ok(Math.abs(right[0][0] - 80 * 45 / 70) < 1e-9);
  }
  const raw = [[0, 0, 0.5], [5, 6, 0.5], [20, 10, 0.5], [40, 10, 0.5], [60, 10, 0.5]];
  const centers = [[0, 0, 0.5, 0], [20, 0, 0.5, 2], [40, 0, 0.5, 3], [60, 10, 0.5, 4]];
  assert.deepEqual(splitStroke(raw, [30, 0], [30, 0], 5, undefined, centers), [
    [...raw.slice(0, 3), [25, 0, 0.5]], [[35, 0, 0.5], ...raw.slice(3)],
  ]);
  const edge = { isPointInFill: () => false, getTotalLength: () => 20, getPointAtLength: (x) => ({ x, y: 0 }) };
  assert.equal(sweepTouchesPath(edge, [25, -24], [25, 24], 6), true);
  assert.equal(sweepTouchesPath(edge, [27, -24], [27, 24], 6), false);
});

test('what a wrong answer looks like: the slip that leads to it, else its shape', () => {
  assert.equal(slipText({ mistake: 'if you used °C instead of kelvin.' }), 'That is what you get if you used °C instead of kelvin.');
  assert.match(slipText({ why: 'unit', unit: 'N/C' }), /check the unit \(N\/C\)/);
  assert.match(slipText({ why: 'sign' }), /sign/);
  assert.equal(slipText({}), '');
});

test('photos keep readable resolution and never grow', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'downscale-'));
  for (const [w, h, ew, eh] of [[4000, 3000, 1800, 1350], [1200, 900, 1200, 900], [1440, 4800, 1080, 3600]]) {
    const file = join(dir, `${w}.png`);
    spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=black:s=${w}x${h}`, '-frames:v', '1', file]);
    await downscale(file);
    const png = readFileSync(file);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [ew, eh], `${w}x${h}`);
  }
  rmSync(dir, { recursive: true });
});

test('ideas: a wording is found free, a new one is filed once for everyone, and nothing breaks without a model', async () => {
  assert.equal(wording('The Chain Rules'), wording('chain rule'));
  const model = await startStubModel({ reply: ({ messages }) => { const names = [...messages.at(-1).content.matchAll(/^(\d+)\. (.+)$/gm)], list = messages[0].content; return { text: JSON.stringify(Object.fromEntries(names.map(([, n, name]) => [n, /flux through/.test(name) ? /^(Electric flux)$/m.exec(list)?.[1] : /recipe/.test(name) ? 0 : { idea: 'Skin depth', subject: 'Electromagnetism', needs: [1] }]))) }; } });
  process.env.OPENAI_API_KEY = 'x';
  try {
    const spent = [], ideas = openIdeas(memoryDb(), { llm: model.model, onUsage: (u) => spent.push(u.kind) }), gauss = ideas.find("Gauss's law");
    assert.ok(gauss && ideas.needsOf(gauss).length);
    assert.deepEqual(await ideas.resolve(['gauss law', 'Gauss’s Law']), [gauss, gauss]);
    assert.equal(model.asked.length, 0);
    const [flux, skin, none] = await ideas.resolve(['flux through a closed surface', 'skin depth of copper', 'my recipe for soup']);
    assert.deepEqual([ideas.nameOf(flux), ideas.nameOf(skin), none], ['Electric flux', 'Skin depth', null]);
    assert.equal(model.asked.length, 1); // three new names, one call
    assert.deepEqual(await ideas.resolve(['Skin depth of copper']), [skin]);
    assert.deepEqual([model.asked.length, spent], [1, ['ideas']]);
    const alone = openIdeas(memoryDb(), { llm: 'openai:x@http://127.0.0.1:9/v1', log: quiet }), [own] = await alone.resolve(['Something new'], { subject: 'Linear Algebra' });
    assert.deepEqual([alone.nameOf(own), alone.get(own).subject], ['Something new', 'Linear algebra']); // one subject, however it is typed
  } finally { model.close(); }
});

test('ideas: every idea is on the list, wordings of one moment share an idea, and a name kept while the model was down is filed later', async () => {
  let hold = null, down = false;
  const model = await startStubModel({ reply: async ({ messages }) => {
    if (/dead call/.test(messages.at(-1).content)) await hold;
    if (down) return { text: '' };
    const names = [...messages.at(-1).content.matchAll(/^(\d+)\. (.+)$/gm)], list = messages[0].content.split('\nIDEAS\n')[1].split('\n');
    return { text: JSON.stringify(Object.fromEntries(names.map(([, n, name]) => { const topic = /topic \d+/.exec(name)?.[0] || name; return [n, list.find((x) => x.startsWith(topic)) || { idea: `${topic} ${name.split(' ')[0]}`, subject: 'S', needs: [] }]; }))) };
  } });
  process.env.OPENAI_API_KEY = 'x';
  try {
    const ideas = openIdeas(memoryDb(), { llm: model.model, log: quiet }), seeds = ideas.all().length;
    const made = await ideas.resolve(Array.from({ length: 300 }, (_, i) => `first topic ${1000 + i}`));
    assert.deepEqual(await ideas.resolve(['later topic 1299']), [made[299]]); // far past the seeds, still found
    assert.equal(new Set((await Promise.all(Array.from({ length: 8 }, (_, i) => ideas.resolve([`w${i} topic 5000`])))).flat()).size, 1);
    assert.equal(ideas.all().length, seeds + 301);

    down = true;
    const [own] = await ideas.resolve(['other topic 1000']);
    assert.equal(ideas.nameOf(own), 'other topic 1000');
    down = false;
    assert.deepEqual(await ideas.resolve(['other topic 1000', 'another topic 1000']), [made[0], made[0]]);
    assert.equal(ideas.nameOf(own), 'other topic 1000'); // what already points at it still works
    assert.ok(!model.asked.at(-1).messages[0].content.includes('other topic 1000'));

    let release; hold = new Promise((ok) => { release = ok; });
    const dead = ideas.resolve(['dead call']), t0 = Date.now();
    assert.deepEqual(await ideas.resolve(['patient topic 1001']), [made[1]]);
    assert.ok(Date.now() - t0 < 6000);
    release(); await dead;
  } finally { model.close(); }
});

test('a path from zero is made once, keeps its order, and no other name is filed under its steps', async () => {
  const model = await startStubModel();
  try {
    const db = memoryDb(), ideas = openIdeas(db, { llm: model.model }), memory = openMemory(db), kept = openKept(db, { llm: model.model }), paths = createCurriculum({ kept, ideas, memory, names: openNames(db, { kept, ideas }) });
    const mine = await paths.begin('u', 'Chess'), names = mine.ideas.map(ideas.nameOf);
    assert.deepEqual([mine.name, names[0], names[3], ideas.get(mine.ideas[0]).subject], ['Chess from zero', 'What chess is', 'Make it remember: variables', 'Chess from zero']);
    const theirs = await paths.begin('v', 'chess');
    assert.deepEqual([theirs.ideas, ideas.paths()], [mine.ideas, ['Chess from zero']]);
    await ideas.resolve(['Skin depth']);
    assert.ok(!model.asked.at(-1).messages[0].content.includes('Make it remember'));
    await assert.rejects(paths.begin('u', '???'), /other words/);
    assert.equal(memory.courses('u').length, 1);
  } finally { model.close(); }
});

test('the usual courses and what a course covers are asked for once and kept for everybody', async () => {
  const model = await startStubModel();
  try {
    const db = memoryDb(), ideas = openIdeas(db, { llm: model.model }), memory = openMemory(db), kept = openKept(db, { llm: model.model }), names = openNames(db, { kept, ideas }), c = createCurriculum({ kept, ideas, memory, names }), ee = { country: 'Türkiye', of: 'Electrical engineering', keys: ['1', '2'] };
    const [a, b] = await Promise.all([c.usual('u', ee), c.usual('v', ee)]);
    assert.deepEqual([a['1'][0], b, model.asked.length], ['Linear algebra', a, 1]);
    for (const who of ['u', 'v']) { memory.setProfile(who, { level: 'university' }); memory.addCourse(who, { name: 'Linear algebra' }); await c.outline(who, 'Türkiye'); }
    assert.equal(memory.courses('v')[0].ideas.map(ideas.nameOf)[1], 'Matrix multiplication');
    assert.equal(model.asked.filter((x) => x.messages[0].content.startsWith('You plan what a course covers')).length, 1);
    // A name is translated once, shown in the student's language, and found by the word they use for it.
    await c.name('v', 'tr');
    const asked = model.asked.length;
    await c.name('u', 'tr');
    assert.deepEqual([names.shown('Linear algebra', 'tr'), names.shown('linear ALGEBRA', 'tr'), names.shown('Linear algebra', 'en'), ideas.nameOf(ideas.find('determinantlar')), model.asked.length], ['Lineer cebir', 'Lineer cebir', 'Linear algebra', 'Determinants', asked]);
    assert.deepEqual([await names.search('u', 'course', 'Lineer  Ceb'), await names.search('u', 'course', 'lineer ceb'), model.asked.length], [['Linear algebra'], ['Linear algebra'], asked + 1]);
  } finally { model.close(); }
});

test('what a class has covered is checked first, and only what did not stick is taught again', () => {
  const at = Date.now(), order = ['a', 'b', 'c', 'd'], states = new Map(['a', 'b'].map((id) => [id, step(null, { kind: 'met', on: true, at })])), plan = (st) => nextSteps({ courses: [{ id: 'k', name: 'Physics', ideas: order }], states: st, nameOf: (id) => id, today: '2026-12-25', now: at, minutes: 60 }).days[0].steps;
  assert.deepEqual(plan(states).slice(0, 2).map((s) => [s.kind, s.check || false, s.ideas.join('')]), [['practice', true, 'ab'], ['lesson', false, 'c']]);
  const wrong = new Map([...states, ['a', step(states.get('a'), { kind: 'answer', o: 0, mc: true, at })], ['b', step(states.get('b'), { kind: 'answer', o: 1, at })]]);
  assert.deepEqual(plan(wrong).filter((s) => s.kind === 'lesson').map((s) => s.ideas[0])[0], 'a'); // and nothing on b
  assert.equal(statusOf(step(states.get('a'), { kind: 'met', on: false, at }), at), 'new'); // taken back
  // What they say they do not understand is taught before anything else, also when their class has had it.
  const lost = new Map([...states, ['b', step(states.get('b'), { kind: 'says', o: 0, at })]]);
  assert.deepEqual(plan(lost).slice(0, 3).map((s) => [s.kind, s.ideas.join('')]), [['lesson', 'b'], ['practice', 'b'], ['practice', 'a']]);
});

test('typing finds a name in any language, shortened or with a slip, and every word of the first run is there in Turkish', () => {
  assert.deepEqual([['lin alg', 'Linear algebra'], ['OZDEGER', 'Özdeğerler ve özvektörler'], ['calclus', 'Calculus'], ['istatistik', 'İstatistik'], ['chem', 'Physics']].map(([typed, name]) => matches(typed, name) != null), [true, true, true, true, false]);
  assert.deepEqual(['Electrical Engineering', 'Turkish Literature', 'AI'].map(sentenceCase), ['Electrical engineering', 'Turkish literature', 'AI']);
  const source = readFileSync(new URL('./public/js/onboarding.js', import.meta.url), 'utf8'), keys = new Set();
  for (const [, text] of source.matchAll(/\bt`((?:[^`$]|\$\{(?:[^{}]|\{[^}]*\})*\}|\$)*)`/g)) { let i = 0; keys.add(text.replace(/\$\{(?:[^{}]|\{[^}]*\})*\}/g, () => `{${i++}}`)); }
  for (const line of source.split('\n')) if (/^const (GOAL|SCHOOL|YEAR|WHY|QUESTION|OPEN|HINT) =/.test(line)) for (const [, text] of line.matchAll(/'((?:[^'\\]|\\.)*)'/g)) if (/ /.test(text) && !['Electrical engineering', 'Computer science'].includes(text)) keys.add(text);
  for (const { seen, is } of Object.values(LOOKS)) keys.add(seen).add(is);
  assert.ok(keys.size > 150);
  assert.deepEqual([...keys].filter((k) => !(k in turkish)), []);
});

test('an account that goes takes what its courses covered along, and leaves everyone else’s', () => {
  const db = openAppDb(':memory:'), memory = openMemory(db.db), left = () => db.db.prepare('SELECT COUNT(*) AS n FROM course_ideas').get().n;
  for (const id of ['a', 'b']) { db.createUser({ id, email: `${id}@test.test` }); memory.setIdeas(id, memory.addCourse(id, { name: 'Physics' }).id, ['x', 'y']); }
  db.deleteUser('a');
  assert.deepEqual([left(), memory.courses('b')[0].ideas], [2, ['x', 'y']]);
});

test('a lesson that cannot be paid for waits instead of failing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lessons-')), db = memoryDb(), tried = [];
  const open = () => openLessons({ db: { db, recordUsage() {} }, config: { DATA: dir, PARALLEL: 1, LESSON_MODEL: 'openai:x@http://127.0.0.1:9/v1' }, ideas: { all: () => [], path: () => [], needsOf: () => [], nameOf: String, resolve: async () => [] }, learner: {}, sse: { clientCount: () => 0 }, log: quiet,
    runEngine: async ([d], { onEvent }) => { tried.push(d); onEvent({ type: 'failed', error: NO_CREDIT }); return { code: 1 }; } });
  open().close();
  db.exec("INSERT INTO lessons (id, title, created_at) VALUES ('abcabcabcabc', 'Entropy', 1)");
  const lessons = open();
  for (let i = 0; i < 100 && lessons.get('abcabcabcabc').label !== 'Waiting: the AI account is out of credit'; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual([tried.length, lessons.get('abcabcabcabc').status, lessons.stats()], [1, 'waiting', { running: 0, waiting: 1 }]);
  lessons.close(); rmSync(dir, { recursive: true });
});

test('knowing an idea moves only with evidence: watching is not knowing, waiting never helps, a slip stays until it is mended', () => {
  const at = Date.now() - 40 * DAY, watched = step(null, { kind: 'watched', at }), wrong = step(watched, { kind: 'answer', o: 0, at: at + 1, says: 'forgot the half' });
  assert.ok(watched.know < 0.4 && statusOf(watched, at) === 'learning');
  assert.ok(wrong.know < watched.know && statusOf(wrong, at) === 'weak');
  assert.ok(mastery(wrong, at + 30 * DAY) <= mastery(wrong, at));
  let s = wrong;
  for (let i = 1; i <= 4; i++) s = step(s, { kind: 'answer', o: 1, at: at + i * DAY });
  assert.equal(statusOf(s, at + 4 * DAY), 'secure');
  assert.equal(statusOf(s, at + 400 * DAY), 'fading');
  assert.ok(step(watched, { kind: 'answer', o: 1, mc: true, at }).know < step(watched, { kind: 'answer', o: 1, at }).know); // a choice can be a guess
  const l = openLearner(memoryDb()), now = Date.now(), say = (o, i, extra = {}) => l.record('u', { kind: 'answer', ideas: ['i1'], o, at: now - DAY + i, ref: `r${i}`, ...extra });
  assert.ok(say(0, 1, { says: 'forgot the half' }).after < 0.3);
  assert.equal(say(0, 1), null); // the same answer sent twice counts once
  assert.deepEqual(l.slips('u').map((x) => [x.says, x.count]), [['forgot the half', 1]]);
  say(1, 2); say(1, 3);
  assert.deepEqual(l.slips('u'), []);
  assert.equal(l.streak('u'), 1);
  assert.match(standing({ states: l.states('u'), slips: [{ idea: 'i1', says: 'forgot the half', count: 2 }], nameOf: () => 'Gauss' }), /Gauss.*forgot the half \(Gauss, 2 times\)/);
});

test('slips: newest first, counted over all their wordings, gone after two right answers; what is kept in memory is what the log says', () => {
  const db = memoryDb(), l = openLearner(db), now = Date.now(), did = (idea, o, at, extra = {}) => l.record('u', { kind: 'answer', ideas: [idea].flat(), o, at: now + at, ...extra });
  did('a', 0, 1, { says: 'sign' }); did('b', 0, 2, { says: 'unit' }); did('a', 1, 3); did('a', 0, 4, { says: 'sign' }); did('a', 0, 5, { says: 'half' }); did('b', 1, 6);
  const slips = () => l.slips('u').map((s) => [s.idea, s.says, s.count, s.at - now]);
  assert.deepEqual(slips(), [['a', 'half', 1, 5], ['a', 'sign', 2, 4], ['b', 'unit', 1, 2]]);
  did('b', 0.6, 7); did('a', 1, 8);
  assert.deepEqual(slips(), [['a', 'half', 1, 5], ['a', 'sign', 2, 4]]);
  did('a', 1, 2); // dated before the slips: it mends nothing
  assert.equal(slips().length, 2);
  did('c', 1, 9, { ref: 'r', job: 7 }); did(['c', 'd'], 1, 10, { ref: 'r' }); // the first was counted already, the second was not
  const again = openLearner(db);
  assert.deepEqual([l.events('u'), [...l.states('u')]], [again.events('u'), [...again.states('u')]]);
});

test('the study overview asks the database a few things per idea, however long the history', (t) => {
  const appDb = openAppDb(':memory:'), { db } = appDb, memory = openMemory(db), learner = openLearner(db), ideas = openIdeas(db), all = ideas.all().slice(0, 40).map((x) => x.id);
  const lessons = openLessons({ db: appDb, config: { DATA: '/nonexistent', PARALLEL: 0, LESSON_MODEL: '' }, ideas, learner, sse: { clientCount: () => 0 }, log: quiet });
  const study = createStudy({ learner, memory, ideas, names: { shown: (x) => x }, lessons, jobs: { listForUser: () => [] } }), user = { id: 'u', plan: 'free' };
  memory.setIdeas('u', memory.addCourse('u', { name: 'EM' }).id, all);
  for (let i = 0; i < 400; i++) learner.record('u', { kind: 'answer', ideas: [all[i % 40]], o: i % 2, says: 'sign' });
  study.overview(user);
  const calls = ['get', 'all', 'run'].map((k) => t.mock.method(StatementSync.prototype, k).mock);
  assert.equal(study.overview(user).ideas.length, 40);
  const asked = calls.reduce((n, c) => n + c.callCount(), 0);
  assert.ok(asked > 0 && asked <= 40 * 3 + 20, `${asked} statements`);
  lessons.close(); appDb.close();
});

test('what to do next: the whole course in its order, a lesson before its practice, and what cannot fit is named', () => {
  const now = Date.parse('2026-12-10T12:00:00Z'), today = '2026-12-10', nameOf = (id) => id.toUpperCase();
  const plan = (o) => nextSteps({ nameOf, today, now, ...o }), exam = (date) => ({ date, label: 'Midterm' });
  const weakA = step(step(null, { kind: 'watched', at: now - DAY }), { kind: 'answer', o: 0, at: now - DAY });
  const p = plan({ courses: [{ id: 'k', name: 'K', exam: exam('2026-12-17'), ideas: ['c', 'b', 'd'] }], states: new Map([['a', weakA]]) });
  const steps = p.days.flatMap((d) => d.steps.map((s) => ({ ...s, date: d.date })));
  assert.deepEqual(steps.filter((s) => s.kind === 'lesson').map((s) => s.ideas[0]), ['c', 'b', 'd']); // the syllabus says the order
  // A course without an exam is planned to its end too, past the two weeks that set the pace.
  const long = plan({ courses: [{ id: 'k', name: 'K', ideas: Array.from({ length: 60 }, (_, i) => `i${i}`) }] }), taught = long.days.flatMap((d) => d.steps).filter((s) => s.kind === 'lesson').map((s) => s.ideas[0]);
  assert.deepEqual([taught.length, taught[0], taught.at(-1), long.left.length], [60, 'i0', 'i59', 0]);
  assert.ok(long.days.length > 14 && long.days.every((d) => d.minutes <= 45));
  assert.ok(steps.findIndex((s) => s.kind === 'lesson' && s.ideas[0] === 'c') < steps.findIndex((s) => s.kind === 'practice' && s.ideas[0] === 'c'));
  assert.equal(steps.find((s) => s.kind === 'mock').date, '2026-12-15');
  assert.ok(steps.every((s) => s.date < '2026-12-17') && p.days.length > 1 && p.days[0].minutes <= 25);
  assert.equal(typeof p.ready.k, 'number');
  const lastDays = (date) => plan({ courses: [{ id: 'k', name: 'K', exam: exam(date), ideas: ['a', 'b'] }], states: new Map([['a', weakA]]) });
  assert.deepEqual(lastDays(today).days[0].steps.map((s) => [s.kind, s.ideas[0]]), [['sheet', undefined], ['practice', 'a']]); // nothing new on the day itself
  assert.deepEqual([lastDays(today).left.map((x) => x.idea), lastDays('2026-12-11').days[0].steps.at(-1).kind], [['b'], 'sheet']);
  const cram = plan({ courses: [{ id: 'k', name: 'K', exam: exam('2026-12-11'), ideas: Array.from({ length: 20 }, (_, i) => `i${i}`) }] });
  assert.ok(cram.days[0].minutes > 100 && cram.days[0].minutes <= 150 && cram.left.length >= 7); // what does not fit is said, not crammed
  let known = step(null, { kind: 'watched', at: now - 30 * DAY });
  for (let i = 0; i < 3; i++) known = step(known, { kind: 'answer', o: 1, at: now - (20 - i) * DAY });
  assert.equal(plan({ states: new Map([['z', known]]) }).days.flatMap((d) => d.steps).filter((s) => s.kind === 'review').length, 1);
  // The day before an exam is for that exam: what fades in another course is reviewed once it is over.
  const eve = plan({ states: new Map([['z', known]]), courses: [{ id: 'k', name: 'K', exam: exam('2026-12-11'), ideas: ['a', 'b'] }, { id: 'o', name: 'O', ideas: ['z'] }] });
  assert.deepEqual([eve.days[0].steps.some((s) => s.kind === 'review'), eve.days.find((d) => d.steps.some((s) => s.kind === 'review')).date], [false, '2026-12-12']);
  // Two hours a day, never on a Friday (2026-12-11) or Sunday: the time is used, never passed, and days off stay empty.
  const own = plan({ minutes: 120, rest: [5, 0], courses: [{ id: 'k', name: 'K', exam: exam('2026-12-20'), ideas: Array.from({ length: 12 }, (_, i) => `i${i}`) }] });
  assert.ok(own.days.every((d) => d.minutes <= 120 && ![5, 0].includes(new Date(`${d.date}T12:00Z`).getUTCDay())));
  assert.ok(own.days.some((d) => d.minutes >= 60) && own.days.flatMap((d) => d.steps).some((s) => s.title === 'Mixed practice') && !own.left.length);
});

test('memory: notes stay few and never say the same twice; a course keeps what it covers in order', () => {
  const m = openMemory(memoryDb()), c = m.addCourse('u', { name: 'EM', exam: '2999-01-10' });
  m.setProfile('u', { goal: 'exam', minutes: 120, rest: [5, 0] });
  const { goal, minutes, rest } = m.setProfile('u', { major: 'Medicine' }).profile;
  assert.deepEqual([goal, minutes, rest], ['exam', 120, [0, 5]]);
  for (const bad of [{ goal: 'x' }, { minutes: 5 }, { rest: [0, 1, 2, 3, 4, 5, 6] }, { rest: [9] }]) assert.throws(() => m.setProfile('u', bad), { status: 400 });
  assert.equal(c.exam, '2999-01-10');
  assert.throws(() => m.addCourse('u', { name: 'em' }), { status: 409 });
  assert.throws(() => m.addExam('u', c.id, { date: '2026-02-30' }), /real date/);
  assert.deepEqual(m.setIdeas('u', c.id, ['a', 'b']).ideas, ['a', 'b']);
  assert.deepEqual(m.setIdeas('u', c.id, ['b', 'c']).ideas, ['a', 'b', 'c']);
  assert.deepEqual(m.setIdeas('u', c.id, ['c', 'd', 'a'], { first: true }).ideas, ['c', 'd', 'a', 'b']); // a syllabus says the order
  assert.equal(m.setIdeas('other', c.id, ['x']), null);
  const { done: [added] } = m.curate('u', [{ action: 'add', text: 'Uses the Griffiths textbook' }]);
  assert.equal(added.text, 'Uses the Griffiths textbook');
  assert.throws(() => m.curate('u', [{ action: 'add', text: 'The textbook is Griffiths' }]), /much the same/);
  assert.throws(() => m.curate('u', [{ action: 'remove', id: 'nope' }]), /no note with the id/);
  assert.equal(m.get('u').preferences.length, 1);
});

test('beside a lesson the model reads the lesson once and an unchanged screen once', () => {
  const text = '# Flux: [0:00] "The field is 1350."';
  const place = { screen: 'SCREEN: board 1 "Flux"\n- b1 [text] 1,1 9×9: hi', time: '0:10' }, first = lessonMessage({ text, id: 'j/p', place, message: 'why?', window: [] });
  assert.match(first.content, /THE LESSON they are in[\s\S]*field is 1350[\s\S]*SCREEN: board 1[\s\S]*STUDENT: why\?/);
  const again = lessonMessage({ text, id: 'j/p', place, message: 'and?', guided: true, window: [first] });
  assert.ok(!again.content.includes('1350') && /SCREEN: as before[\s\S]*GUIDE ME/.test(again.content));
  assert.match(lessonMessage({ text, id: 'j/p', place: { ...place, screen: 'SCREEN: board 2' }, message: 'x', window: [first, again] }).content, /SCREEN: board 2/);
  assert.equal(cardUpdate('Today: Mon.\n- EM [1]: 10% ready\n- note [2]', 'Today: Tue.\n- EM [1]: 20% ready'), 'Today: Tue.\n- EM [1]: 20% ready\nNo longer: note [2]');
  assert.equal(new Date(localTime('2026-07-01T09:00', 'Europe/Berlin')).toISOString(), '2026-07-01T07:00:00.000Z');
  assert.equal(new Set(TOOLS.map((t) => t.name)).size, TOOLS.length);
});

test('the conversation: one per student, drawn as it was, searched by words, wrapped up only when it holds something', () => {
  const chat = openChat(memoryDb());
  chat.save('u', [{ role: 'user', content: 'long version', text: 'Teach me flux' }, { role: 'assistant', content: '', tool_calls: [{ id: '1' }] }, { role: 'tool', name: 'lesson', content: 'ok', ui: { cards: [{ type: 'lesson', job: 'j', part: 'p' }] } }, { role: 'assistant', content: 'Here.' }]);
  chat.save('u', [{ role: 'user', content: '…', text: 'why?', lesson: 'j/p', where: 'board 2' }, { role: 'assistant', content: 'x <circle target="a"/>', shown: [{ type: 'text', text: 'x' }, { type: 'tag', name: 'circle', attrs: { target: 'a' } }] }]);
  const all = shownItems(chat.recent('u'));
  assert.deepEqual(all.map((i) => i.text || (i.cards && 'cards') || i.events.length), ['Teach me flux', 'cards', 1, 'why?', 2]);
  assert.deepEqual(shownItems(chat.recent('u'), { lesson: 'j/p' }).length, 2);
  assert.deepEqual(chat.search('u', 'teach flux').map((m) => m.who), ['student']);
  assert.deepEqual([chat.idle(Date.now() + 1), chat.idle(0)], [['u'], []]);
  chat.setWindow('u', { start: 6, summary: 'flux', card: '' });
  assert.deepEqual([chat.window('u').messages.length, chat.window('u').summary, chat.idle(Date.now() + 1)], [0, 'flux', []]);
});

test('a question nearly everyone misses moves up a level, and at the top it goes; one student counts once', async () => {
  const db = memoryDb(), p = openPractice({ db, llm: '', ideas: { nameOf: (x) => x }, learner: { states: () => new Map(), slips: () => [], record: () => null }, memory: { get: () => ({ profile: { language: 'en' } }) } });
  const id = p.keep({ text: 'What is {{a}} + 1?', given: { a: [2, 900, 1] }, python: 'answer(a + 1)', steps: [], options: [], idea: 'sums' }, { idea: 'sums', level: 2 }), row = () => db.prepare('SELECT level, uses, wrong FROM questions WHERE id = ?').get(id);
  const miss = async (user) => { const { id: round, questions: [q] } = await p.start({ id: user }, { ideas: ['sums'], count: 1 }); for (let i = 0; i < 2; i++) p.answer(user, { round, id: q.id, reply: '1' }); };
  for (let i = 0; i < 3; i++) await miss('one');
  assert.deepEqual({ ...row() }, { level: 2, uses: 1, wrong: 1 });
  for (const u of 'bcdef') await miss(u);
  assert.deepEqual({ ...row() }, { level: 3, uses: 0, wrong: 0 });
  db.prepare('UPDATE questions SET level = 1').run(); // level 3 is not offered to beginners
  for (const u of 'ghijk') await miss(u);
  db.prepare('UPDATE questions SET level = 3, uses = 5, wrong = 5').run();
  db.prepare('UPDATE questions SET level = 2').run();
  await miss('l');
  assert.equal(row().level, 3);
});

test('the tutor reads what a lesson or an upload says, and nobody else\'s; the last picture stays until the window closes', async () => {
  const look = TOOLS.find((t) => t.name === 'look_up'), paper = { id: 'j1', title: 'Midterm 2023', status: 'ready', notes: { summary: 'Fields.', formulas: ['$E = kQ/r^2$'] }, questions: [{ text: 'Find $E$.' }, { text: 'Which is larger?', options: ['A sphere', 'A shell'] }] };
  const c = { uid: 'u', user: { id: 'u' }, lessons: { get: (id) => (id === 'l1' ? { id } : null), canSee: (_u, l) => Boolean(l), text: () => '## Part 1\nAreas.' }, jobs: { get: (id) => ({ j1: paper, j2: { ...paper, id: 'j2', status: 'reading' }, j3: paper })[id], canAccess: (_u, j) => Boolean(j) && !hidden } };
  let hidden = false;
  const read = (ref) => look.run({ what: 'lessons', ref }, c);
  assert.equal(read('l1'), '## Part 1\nAreas.');
  assert.equal(read('j1'), '"Midterm 2023"\nFields.\nFormulas: $E = kQ/r^2$\n1. Find $E$.\n2. Which is larger? (A) A sphere   B) A shell)');
  assert.match(read('j2'), /still being read/);
  hidden = true; assert.throws(() => read('j1'), /no lesson or upload/);
  const chat = openChat(memoryDb());
  chat.setPicture('u', 3, { data: 'abc' }); chat.setPicture('u', 7, { data: 'def' });
  assert.deepEqual(chat.picture('u'), { seq: 7, file: { data: 'def' } });
  chat.clear('u'); assert.equal(chat.picture('u'), null);
});

test('a round opened again while its questions are written gets them all; an exam handed in empty says nothing about the student', async (t) => {
  process.env.OPENAI_API_KEY ||= 'x';
  const stub = await startStubModel(), said = [], ideas = { nameOf: (x) => x, find: (x) => x }, user = { id: 'u' };
  t.after(() => stub.close());
  const p = openPractice({ db: memoryDb(), llm: stub.model, ideas, learner: { states: () => new Map(), slips: () => [], record: (_u, e) => { said.push(e.o); return null; } }, memory: { get: () => ({ profile: { language: 'en' } }) }, aheadOn: () => false, log: quiet });
  const got = [[], []], round = (i) => p.start(user, { ideas: ['sums'], count: 3, onQuestion: (x) => { got[i].push(x.id); } }), first = round(0);
  while (!got[0].length) await delay(5);
  const [a, b] = await Promise.all([first, round(1)]);
  assert.deepEqual([b.id, b.questions.length, got[1]], [a.id, 3, got[0]]);
  const [left, next] = await Promise.all(['one', 'two'].map((idea) => p.start(user, { ideas: [idea], count: 2 }))); // a round they left does not keep them from another
  assert.deepEqual([left.questions.length, next.questions.length, left.id !== next.id], [2, 2, true]);
  const exam = () => p.start(user, { ideas: ['sums'], mode: 'exam', count: 2 }), empty = await exam();
  assert.deepEqual([p.handIn('u', { round: empty.id }).score, said.length], [0, 0]);
  const some = await exam();
  p.handIn('u', { round: some.id, answers: { [some.questions[0].id]: '1' } });
  assert.deepEqual(said, [0, 0]); // with one answer in it, what was left out counts too
});

test('courses are planned beside each other: none waits until another is over, and mixed practice takes only what they leave', () => {
  const now = Date.now(), today = dayOf(0, now), ids = (c, n) => Array.from({ length: n }, (_, i) => `${c}${i}`), plan = (args) => nextSteps({ states: new Map(), nameOf: (x) => x, today, now, ...args });
  const lessons = (p, c) => p.days.flatMap((d) => d.steps.filter((s) => s.course === c && s.kind === 'lesson').map(() => Math.round((Date.parse(d.date) - Date.parse(today)) / DAY)));
  const exams = plan({ minutes: 120, courses: [['a', 10], ['b', 12]].map(([id, n]) => ({ id, exam: { date: addDays(today, n), label: 'Midterm' }, ideas: ids(id, 8) })) });
  for (const c of ['a', 'b']) { const on = lessons(exams, c); assert.deepEqual([on.length, on[0]], [8, 0]); assert.ok(on.at(-1) <= 8, `${c} ends on day ${on.at(-1)}`); }
  assert.ok(exams.days.every((d) => d.minutes <= 120) && exams.days.some((d) => d.steps.some((s) => s.title === 'Mixed practice')));
  const free = plan({ minutes: 60, courses: ['a', 'b', 'c', 'd'].map((id) => ({ id, ideas: ids(id, 10) })) });
  assert.deepEqual(['a', 'b', 'c', 'd'].map((c) => [lessons(free, c).length, lessons(free, c)[0]]), Array(4).fill([10, 0]));
  assert.ok(plan({ minutes: 10, courses: [{ id: 'a', ideas: ids('a', 6) }] }).days.every((d) => d.steps.length <= 1));
});

test('what a student does not understand is taught before it is practised, or named when there is no time', () => {
  const now = Date.now(), today = dayOf(0, now), ids = Array.from({ length: 8 }, (_, i) => `x${i}`), states = new Map(ids.map((id) => [id, step(null, { kind: 'says', o: 0, at: now })]));
  const p = nextSteps({ states, nameOf: (x) => x, today, now, minutes: 25, courses: [{ id: 'c', exam: { date: addDays(today, 3), label: 'Quiz' }, ideas: ids }] }), day = (kind, id) => p.days.findIndex((d) => d.steps.some((s) => s.kind === kind && s.ideas.includes(id) && s.ideas.length === 1));
  for (const id of ids) assert.ok(day('lesson', id) < 0 ? p.left.some((x) => x.idea === id) : day('practice', id) < 0 || day('practice', id) >= day('lesson', id), id);
});

test('questions are written ahead once per idea and level, a limited number of times, and never when they should not be', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-22T07:00:00Z') }); // a peak hour
  process.env.OPENAI_API_KEY ||= 'x';
  const stub = await startStubModel(), db = memoryDb(), used = [], ideas = { nameOf: (x) => x };
  t.after(() => stub.close());
  let budget = false, on = true, goal = '';
  const open = (llm = stub.model) => openPractice({ db, llm, ideas, learner: { states: () => new Map(), slips: () => [], record: () => null }, memory: { get: () => ({ profile: { language: 'en', goal } }) }, usage: (u) => used.push(u), overBudget: () => budget, aheadOn: () => on, log: quiet });
  const lesson = { key: 'l1', idea: 'sums', method: 'Add them.' }, wrote = () => stub.asked.filter((x) => x.messages[0].content.startsWith('You write practice questions'));
  const counts = () => db.prepare('SELECT level, COUNT(*) AS n FROM questions GROUP BY level').all().map((r) => [r.level, r.n]), tick = () => new Promise((ok) => setTimeout(ok, 30));
  const settled = async (n) => { while (used.length < n) await tick(); await tick(); };

  let p = open('deepseek:deepseek-flash');
  p.opened('u', lesson); // costs double now
  p = open(); budget = true;
  p.opened('u', lesson); // today's money is spent
  await tick();
  budget = false; on = false;
  p.opened('u', lesson); // the owner has switched it off
  await tick();
  assert.deepEqual([wrote().length, db.prepare('SELECT COUNT(*) AS n FROM question_fills').get().n], [0, 0]);

  on = true;
  for (const u of 'uvw') p.opened(u, lesson);
  await settled(1);
  assert.equal(wrote().length, 1);
  assert.match(wrote()[0].messages[1].content, /IDEAS[^\n]*: sums\n[\s\S]*Add them\.[\s\S]*level 1 of 3/);
  assert.deepEqual([used[0].userId, counts()[0][0], counts()[0][1] >= 4], ['app', 1, true]);

  t.mock.timers.setTime(Date.now() + 5000); // the stub names its questions by the time
  const round = await p.start({ id: 'u' }, { ideas: ['sums'], count: 4, lesson }); // all from the bank; the next level is written behind it
  assert.equal(round.questions.length, 4);
  await settled(2);
  assert.deepEqual([wrote().length, counts().map(([level]) => level)], [2, [1, 2]]);
  assert.match(wrote()[1].messages[1].content, /level 2 of 3/);

  for (let i = 0; i < 4; i++) { db.exec('DELETE FROM questions'); p = open(); p.opened('u', lesson); await tick(); while (counts().length === 0 && i === 0) await tick(); } // questions that keep going, and restarts
  await settled(3);
  assert.equal(wrote().length, 3);

  db.exec('DELETE FROM questions; DELETE FROM question_fills');
  goal = 'top'; // harder from the start, and no choices
  p.opened('u', { ...lesson, taught: 'Only sums.' });
  await settled(4);
  assert.match(wrote()[3].messages[1].content, /they did not use: Only sums\.[\s\S]*level 2 of 3/);
  const top = await p.start({ id: 't' }, { ideas: ['sums'], count: 4, lesson, taught: 'Only sums.' });
  assert.deepEqual([top.questions.length, top.questions.some((x) => x.options.length)], [4, false]);
  await settled(5);
  assert.match(wrote()[4].messages[1].content, /they did not use: Only sums\.[\s\S]*level 3 of 3/);
});

test('a course finds the questions written like its own exams, however many others there are', async () => {
  const db = memoryDb(), p = openPractice({ db, llm: '', ideas: { nameOf: (x) => x }, learner: { states: () => new Map(), slips: () => [] }, memory: { get: () => ({ profile: { language: 'en' } }) } });
  const add = (n, lesson, level = 1) => p.keep({ text: `What is {{a}} + ${n}?`, given: { a: [2, 900, 1] }, python: `answer(a + ${n})`, steps: [], options: [], idea: 'sums' }, { idea: 'sums', level, lesson });
  const own = add(1000, 'like:mine', 2);
  db.prepare('UPDATE questions SET uses = 9').run();
  for (let n = 0; n < 60; n++) add(n, 'like:other');
  assert.equal(add(1000, 'like:mine', 2), own); // the same question is found again
  const from = (id) => JSON.parse(db.prepare('SELECT body FROM practice WHERE id = ?').get(id).body).questions[0].from;
  assert.equal(from((await p.start({ id: 'u' }, { ideas: ['sums'], count: 1, like: { key: 'like:mine', choices: false } })).id), own);
  assert.equal(from((await p.start({ id: 'v' }, { ideas: ['sums'], count: 1, lesson: { key: 'like:mine' } })).id), own);
});

test('what was written for a board reads as plain text elsewhere', () => {
  assert.equal(unmarked('E = \\blue{\\frac{Q}{\\orange{4\\pi r^2}}}'), 'E = \\frac{Q}{4\\pi r^2}');
  assert.equal(unmarked('{green#w|$\\dfrac{\\partial h}{\\partial x}$} is **the** ==slope==, $\\frac{|x|}{2}$'), '$\\dfrac{\\partial h}{\\partial x}$ is the slope, $\\frac{|x|}{2}$');
});

test('a lesson made ahead waits out the hours the model costs double; one a student opened does not', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-22T07:00:00Z') });
  const db = openAppDb(':memory:'), made = [], dir = mkdtempSync(join(tmpdir(), 'ahead-')), user = { id: 'owner', role: 'owner', plan: 'owner' }, course = { ideas: ['a', 'b'] };
  const ideas = { get: (id) => ({ id, subject: 'Test' }), nameOf: (id) => `Idea ${id}`, path: () => [], needsOf: () => [], all: () => [], resolve: async () => [] };
  const lessons = openLessons({ db, ideas, config: { DATA: dir, LESSON_MODEL: 'deepseek:deepseek-flash', PARALLEL: 2 }, learner: null, sse: { clientCount: () => 0 }, log: quiet, runEngine: async ([folder]) => { made.push(folder.split('/').at(-1)); return { code: 1, lastError: 'stopped here' }; } });
  db.db.prepare('INSERT INTO notebooks (subject, body, at) VALUES (?, ?, 0)').run('Test', 'notes');
  assert.equal(lessons.ahead(user, course.ideas.map((idea) => ({ idea, course }))), 2);
  assert.equal(lessons.stats().waiting, 2);
  const { id } = lessons.open(user, { idea: 'b', course });
  assert.deepEqual([lessons.stats().waiting, lessons.stats().running], [1, 1]);
  t.mock.timers.setTime(new Date('2026-12-22T12:00:00Z').getTime());
  while (lessons.stats().running) await new Promise((ok) => setImmediate(ok));
  assert.deepEqual([made.includes(id), made.length], [true, 2]); // the next one starts by itself once the hours are over
  lessons.close(); rmSync(dir, { recursive: true });
});

test('students who wait go first in the order they asked, work made ahead leaves them half of the slots, and a full machine makes one at a time', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date('2026-12-22T12:00:00Z') });
  let free = 64 * 2 ** 30; t.mock.method(process, 'availableMemory', () => free);
  const db = openAppDb(':memory:'), dir = mkdtempSync(join(tmpdir(), 'slots-')), user = { id: 'owner', role: 'owner', plan: 'owner' }, started = [], stop = [];
  const ideas = { get: (id) => ({ id, subject: 'Test' }), nameOf: (id) => id, needsOf: () => [], path: () => [], all: () => [], resolve: async () => [] }, course = { ideas: [...'abcdefgh'] };
  const start = () => openLessons({ db, ideas, config: { DATA: dir, LESSON_MODEL: 'x', PARALLEL: 4 }, learner: null, sse: { clientCount: () => 0 }, log: quiet,
    runEngine: ([folder]) => new Promise((done) => { started.push(folder.split('/').at(-1)); stop.push(() => done({ code: 1, lastError: 'stopped here' })); }) });
  let lessons = start();
  db.db.prepare('INSERT INTO notebooks (subject, body, at) VALUES (?, ?, 0)').run('Test', 'notes');
  const until = async (ok) => { while (!ok()) await new Promise((go) => setImmediate(go)); }, title = (id) => lessons.get(id).title, stats = () => { const { running, waiting } = lessons.stats(); return [running, waiting]; };
  lessons.ahead(user, ['a', 'b', 'c'].map((idea) => ({ idea, course })));
  assert.deepEqual(stats(), [1, 2]);                                   // the next one starts when the last one's memory shows
  for (const n of [1, 2]) { await until(() => started.length === n); t.mock.timers.tick(10e3); }
  assert.deepEqual(stats(), [2, 1]);                                   // half of the slots stay free for students
  free = 2 ** 30;
  const [d, e, c] = ['d', 'e', 'c'].map((idea) => lessons.open(user, { idea, course })); lessons.open(user, { idea: 'e', course });
  assert.deepEqual([d, e, c].map((l) => lessons.shown(user.id, lessons.get(l.id)).position), [0, 1, 2]); // asking again changes nothing
  t.mock.timers.tick(10e3); assert.deepEqual(stats(), [2, 3]);         // no memory, no start
  free = 64 * 2 ** 30;
  for (const n of [3, 4]) { t.mock.timers.tick(10e3); await until(() => started.length === n); }
  assert.deepEqual(stats(), [4, 1]); assert.deepEqual(started.map(title), ['a', 'b', 'd', 'e']);
  lessons.close(); started.length = 0;
  lessons = start(); free = 0;                                         // a full machine still makes one at a time; after a restart 'b', made ahead, is behind 'c' and 'd'
  for (let i = 1; i <= 3; i++) { await until(() => started.length === i); assert.equal(lessons.stats().running, 1); stop.at(-1)(); await until(() => lessons.get(started[i - 1]).status === 'failed'); }
  await until(() => started.length === 4); assert.deepEqual(started.map(title), ['a', 'c', 'd', 'e']);
  lessons.close(); rmSync(dir, { recursive: true });
});

test('a lesson made ahead for a course costs a credit, and none is made once they are gone', () => {
  const db = openAppDb(':memory:'), dir = mkdtempSync(join(tmpdir(), 'credits-')), user = db.createUser({ email: 'c@x.test' }), course = { ideas: ['a', 'b', 'c'] };
  const ideas = { get: (id) => ({ id, subject: 'Test' }), nameOf: (id) => id, path: () => [], needsOf: () => [], all: () => [], resolve: async () => [] };
  const lessons = openLessons({ db, ideas, config: { DATA: dir, LESSON_MODEL: 'x', PARALLEL: 0 }, learner: null, sse: { clientCount: () => 0 }, log: quiet, runEngine: null });
  for (let i = 0; i < 3; i++) db.recordUsage({ userId: user.id, kind: 'lesson', model: 'made' });
  assert.equal(lessons.ahead(user, course.ideas.map((idea) => ({ idea, course }))), 2);
  assert.equal(accountSummary(db, user).credits, 0);
  assert.throws(() => lessons.open(user, { idea: 'c', course }), { status: 402 });
  assert.ok(lessons.open(user, { idea: 'a', course }).id);  // one that is there costs nothing
  lessons.close(); rmSync(dir, { recursive: true });
});

test('a lesson is made once however many ask for it, and one that failed is made again twice at most, for one credit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'once-')), file = join(dir, 'app.sqlite'), made = [], next = [{ idea: 'a', course: { ideas: ['a'] } }];
  const ideas = { get: (id) => ({ id, subject: 'Test' }), nameOf: (id) => id, needsOf: () => [], all: () => [], path: () => [], resolve: async () => [] };
  const runEngine = async ([folder], { onEvent }) => {
    const { topic, question } = JSON.parse(readFileSync(join(folder, 'brief.json')));
    made.push(question?.text || topic);
    if (topic === 'a') return { code: 1, lastError: 'stopped here' };
    writeFileSync(join(folder, 'about.json'), JSON.stringify({ title: 't', dur: 60, parts: [] })); onEvent({ type: 'done' }); return { code: 0 };
  };
  let db, lessons;
  const start = () => { db = openAppDb(file); lessons = openLessons({ db, ideas, config: { DATA: dir, LESSON_MODEL: 'stub', PARALLEL: 3 }, learner: null, sse: { clientCount: () => 0 }, log: quiet, runEngine }); };
  const idle = async () => { while (lessons.stats().running) await new Promise((ok) => setImmediate(ok)); };
  const credits = () => db.db.prepare("SELECT COUNT(*) n FROM usage_events WHERE kind = 'lesson'").get().n;
  start();
  db.db.prepare('INSERT INTO notebooks (subject, body, at) VALUES (?, ?, 0)').run('Test', 'notes');
  const [one, two] = ['one', 'two'].map((name) => db.createUser({ email: `${name}@x.test` }));
  for (const user of [one, two]) lessons.open(user, { idea: 'b' });
  const [mine, theirs] = [one, two].map((user) => lessons.explain(user, { id: `job-${user.id}` }, { id: 'q1', text: 'Find x.' }));
  await idle();
  assert.deepEqual([made.sort(), mine.id === theirs.id, credits()], [['Find x.', 'b'], true, 2]);
  await lessons.remove(one.id, mine.id);
  assert.ok(lessons.canSee(two.id, lessons.get(mine.id))); // the other student keeps it
  await lessons.remove(two.id, mine.id);

  const tries = async (n) => { for (let i = 0; i < n; i++) { lessons.ahead(one, next); await idle(); } return made.filter((x) => x === 'a').length; };
  assert.equal(await tries(2), 2);
  lessons.close(); start();
  assert.deepEqual([await tries(5), credits()], [3, 3]); // the limit outlives a restart
  lessons.open(one, { idea: 'a' }); await idle();
  assert.deepEqual([made.filter((x) => x === 'a').length, credits()], [4, 3]);
  lessons.close(); rmSync(dir, { recursive: true });
});

test('a course on another subject has its own lesson made, out of the one that is there', async () => {
  const db = openAppDb(':memory:'), dir = mkdtempSync(join(tmpdir(), 'subjects-')), user = { id: 'owner', role: 'owner', plan: 'owner' };
  const subjects = { grad: 'Calculus', flux: 'Electromagnetics', field: 'Electromagnetics' }, maths = { ideas: ['grad'] }, em = { ideas: ['flux', 'grad', 'field'] };
  const ideas = { get: (id) => ({ id, subject: subjects[id] }), nameOf: (id) => id, path: () => [], needsOf: () => [], all: () => [], resolve: async () => [] };
  const runEngine = async ([folder], { onEvent }) => {
    if (!existsSync(join(folder, 'parts'))) mkdirSync(join(folder, 'parts'));
    writeFileSync(join(folder, 'parts', '01.js'), 'part'); writeFileSync(join(folder, 'about.json'), JSON.stringify({ dur: 60, parts: [], summary: 'slopes' }));
    onEvent({ type: 'done' }); return { code: 0 };
  };
  const lessons = openLessons({ db, ideas, config: { DATA: dir, LESSON_MODEL: 'stub', PARALLEL: 1 }, learner: null, sse: { clientCount: () => 0 }, log: quiet, runEngine });
  for (const subject of ['Calculus', 'Electromagnetics']) db.db.prepare('INSERT INTO notebooks (subject, body, at) VALUES (?, ?, 0)').run(subject, 'notes');
  const made = async (l) => { while (lessons.stats().running) await new Promise((ok) => setImmediate(ok)); return lessons.get(l.id); };
  const first = await made(lessons.open(user, { idea: 'grad', course: maths })), own = await made(lessons.open(user, { idea: 'grad', course: em })), brief = JSON.parse(readFileSync(join(dir, 'lessons', own.id, 'brief.json')));
  assert.deepEqual([first.subject, own.subject, own.status, brief.source], ['Calculus', 'Electromagnetics', 'ready', { id: first.id, subject: 'Calculus' }]);
  assert.equal(lessons.topic('grad', maths).id, first.id);
  lessons.close(); rmSync(dir, { recursive: true });
});

test('a name that means one thing in one subject and another elsewhere is asked about once in each', async () => {
  const replies = [{ 1: { idea: 'Functions in Python', subject: 'Python Programming', needs: [] } }, { 1: 'Functions and graphs' }], model = await startStubModel({ reply: () => ({ text: JSON.stringify(replies.shift()) }) });
  try {
    const ideas = openIdeas(memoryDb(), { llm: model.model }), named = async (subject) => ideas.nameOf((await ideas.resolve(['Functions'], { subject }))[0]);
    assert.deepEqual([await named('Python Programming'), await named('Mathematics'), await named('Mathematics'), await named('Python Programming'), model.asked.length], ['Functions in Python', 'Functions and graphs', 'Functions and graphs', 'Functions in Python', 2]);
  } finally { model.close(); }
});

test('a tool call that a model writes into its answer is not shown, and on its last step it is told to answer', async () => {
  const model = await startStubModel({ reply: ({ tool_choice: choice }) => (choice === 'none' ? { text: 'It is 6, unchecked. <\uFF5C\uFF5CDSML\uFF5C\uFF5C calls> <\uFF5C\uFF5CDSML\uFF5C\uFF5C invoke name="compute">print(6)' } : { tools: [{ id: 'c', type: 'function', index: 0, function: { name: 'again', arguments: '{}' } }] }) }), seen = [];
  try {
    const r = await runTurn({ model: model.model, system: 's', tools: [{ name: 'again', run: () => 'no' }], messages: [{ role: 'user', content: '2 times 3?' }], maxSteps: 3, onEvent: (e) => { if (e.type === 'text') seen.push(e.delta); } });
    assert.deepEqual([r.stopped, r.text, seen.join('').trim(), r.steps], ['done', 'It is 6, unchecked.', 'It is 6, unchecked.', 3]);
    assert.match(model.asked.at(-1).messages.at(-1).content, /no tool can be used any more/);
  } finally { model.close(); }
});

test('a download that is dropped closes its file', { skip: process.platform !== 'linux' }, async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'grademaxx-file-')), 'voice.m4a'), server = createServer((req, res) => serveFile(req, res, file));
  writeFileSync(file, Buffer.alloc(3e6));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  for (const headers of [{}, { range: 'bytes=9-' }]) await new Promise((ok) => { const q = get({ port: server.address().port, host: '127.0.0.1', agent: false, headers }, () => { q.destroy(); ok(); }); q.on('error', () => {}); });
  const open = () => readdirSync('/proc/self/fd').filter((f) => { try { return readlinkSync(`/proc/self/fd/${f}`) === file; } catch { return false; } }).length;
  for (let i = 0; open() && i < 100; i++) await delay(20);
  assert.equal(open(), 0);
  server.close();
});
