// The app without a paid call: its own logic first, then the server end to end with a stub engine and a stub model, then
// every page in a browser.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { closePythonPool } from '../engine/ai/python.mjs';
import { emit, parseEvent, setEventSink } from '../engine/events.mjs';
import { writeAtomic } from '../engine/shared/fs.mjs';
import { runner } from '../engine/shared/testing.mjs';
import { TOOLS, cardUpdate, lessonMessage, localTime } from './agent.mjs';
import { openChat } from './chat.mjs';
import { unmarked } from '../engine/shared/text.mjs';
import { isRule } from './cheat.mjs';
import { openAppDb } from './db.mjs';
import { openIdeas, wording } from './ideas.mjs';
import { createJobManager } from './jobs.mjs';
import { downscale } from './jobs/media.mjs';
import { DAY, mastery, nextSteps, openLearner, standing, statusOf, step } from './learner.mjs';
import { openMemory } from './memory.mjs';
import { openPractice } from './practice.mjs';
import { splitStroke, sweepTouchesPath } from './public/js/ink-erase.js';
import { judge, slipText } from './public/js/judge.js';
import { shownItems } from './routes/agent.mjs';
import { applyEvent, coalesce } from './state.mjs';
import { startStubModel } from './stub-model.mjs';
import { createStudy } from './study.mjs';
import { signIn } from './test-signin.mjs';

const { test, done } = runner(), memoryDb = () => new DatabaseSync(':memory:'), quiet = () => {};

await test('the eraser splits a stroke where it was swept and keeps the rest as it was drawn', () => {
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

await test('a typed answer: right, a named slip, or the shape of the mistake; never a guess', () => {
  const solved = { value: 1350, unit: 'N/C', mistakes: [{ name: 'a', value: 2700, says: 'if you forgot the half.' }] };
  assert.equal(judge('1350', solved).correct, true);
  assert.equal(judge('1.35 kN/C', solved).correct, true);
  assert.equal(slipText(judge('2700', solved)), 'That is what you get if you forgot the half.');
  assert.match(slipText(judge('-1350', solved)), /sign/);
  assert.match(slipText(judge('135', solved)), /power of ten/);
  assert.equal(judge('about right', solved), null);
  assert.equal(judge('b', { option: 'B' }).correct, true);
});

await test('photos keep readable resolution and never grow', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'downscale-'));
  try {
    const cases = [
      [4000, 3000, 1800, 1350],
      [3000, 4000, 1350, 1800],
      [1200, 900, 1200, 900],
      [1170, 3600, 1170, 3600],
      [1440, 4800, 1080, 3600],
      [2000, 5000, 1200, 3000],
      [4800, 1600, 3600, 1200],
    ];
    for (const [w, h, ew, eh] of cases) {
      const file = join(dir, `${w}x${h}.png`);
      const gen = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=black:s=${w}x${h}`, '-frames:v', '1', file]);
      assert.equal(gen.status, 0, gen.stderr?.toString());
      await downscale(file);
      const buf = readFileSync(file);
      assert.deepEqual([buf.readUInt32BE(16), buf.readUInt32BE(20)], [ew, eh], `${w}x${h}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test('ideas: a wording is found free, a new one is filed once for everyone, and nothing breaks without a model', async () => {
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
    const alone = openIdeas(memoryDb(), { llm: 'openai:x@http://127.0.0.1:9/v1', log: quiet }), [own] = await alone.resolve(['Something new']);
    assert.equal(alone.nameOf(own), 'Something new');
  } finally { model.close(); }
});

await test('knowing an idea moves only with evidence: watching is not knowing, waiting never helps, a slip stays until it is mended', () => {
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

await test('what to do next: the whole course in its order, a lesson before its practice, and what cannot fit is named', () => {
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
  // Two hours a day, never on a Friday (2026-12-11) or Sunday: the time is used, never passed, and days off stay empty.
  const own = plan({ minutes: 120, rest: [5, 0], courses: [{ id: 'k', name: 'K', exam: exam('2026-12-20'), ideas: Array.from({ length: 12 }, (_, i) => `i${i}`) }] });
  assert.ok(own.days.every((d) => d.minutes <= 120 && ![5, 0].includes(new Date(`${d.date}T12:00Z`).getUTCDay())));
  assert.ok(own.days.some((d) => d.minutes >= 60) && own.days.flatMap((d) => d.steps).some((s) => s.title === 'Mixed practice') && !own.left.length);
});

await test('where a lesson starts: from what they did, what they said, what it builds on; else it is a guess', () => {
  const at = Date.now() - DAY, seen = step(null, { kind: 'watched', at }), right = (n) => { let x = seen; for (let i = 0; i < n; i++) x = step(x, { kind: 'answer', o: 1, at }); return x; };
  const level = (states, notes = []) => createStudy({ learner: { states: () => new Map(Object.entries(states)) }, memory: { get: () => ({ preferences: notes.map((text) => ({ text })) }) }, ideas: { nameOf: (x) => x, needsOf: (x) => (x === 'c' ? ['a', 'b'] : []) }, jobs: null }).levelFor('u', 'c');
  const said = (l) => step(null, { kind: 'level', level: l, at });
  for (const [states, notes, want] of [[{}, [], ['zero', false]], [{ a: seen }, [], ['zero', false]], [{ a: seen, b: seen }, [], ['basics', true]], [{ a: said('zero'), b: seen }, [], ['zero', true]], [{ a: step(said('zero'), { kind: 'watched', at }), b: seen }, [], ['basics', true]],
    [{ c: seen }, [], ['basics', true]], [{ c: right(3) }, [], ['solid', true]], [{ c: said('solid') }, [], ['solid', true]], [{ c: said('basics') }, [], ['basics', true]], [{}, ['Start from zero'], ['zero', true]],
    [{ c: step(step(said('solid'), { kind: 'answer', o: 0, at }), { kind: 'answer', o: 0, at }) }, [], ['zero', true]]]) assert.deepEqual(Object.values(level(states, notes)), want, JSON.stringify([states, notes]));
  assert.equal(statusOf(said('zero'), at), 'weak');
  assert.equal(statusOf(said('solid'), at), 'new'); // saying is not showing
});

await test('memory: notes stay few and never say the same twice; a course keeps what it covers in order', () => {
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

await test('engine events become the lesson the page shows; the model talking to itself stays out', () => {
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
    { type: 'solved', option: 'B', value: 12.01, unit: 'L', agreement: 'agree', mistakes: [{ name: 'm', value: 1, says: 'x' }] }, { type: 'stage', stage: 'writing' },
    { type: 'board', k: 1, published: 2, total: null }, { type: 'cost', stage: 'planner', input: 5000, cached: 4000, output: 800, usd: 0.0009 },
    { type: 'board', k: 2, published: 3, total: 4 }, { type: 'stage', stage: 'reading' /* late and lower: progress never goes back */ },
    { type: 'cost', stage: 'tts', usd: 0.0005 }, { type: 'done', boards: 3, seconds: 41.5, usd: 0.0035 },
  ];
  const progress = events.map((e, i) => applyEvent(l, e, 1000 + 500 * (i + 1)).progress);
  assert.deepEqual(progress, [10, 45, 45, 45, 45, 60, 60, 75, 75, 75, 75]);
  assert.equal(l.step, 'reading');
  assert.deepEqual([l.built, l.total, l.solved.agreement, l.solved.mistakes.length], [3, 4, 'agree', 1]);
  assert.deepEqual(l.usage, { calls: 3, input: 5900, cached: 4100, output: 1100, thinking: 50, usd: 0.0035, stages: { solver: 0.0021, planner: 0.0009, tts: 0.0005 } });
  assert.deepEqual(l.timeline, { solving: 0.5, 'first board': 1, solved: 2, writing: 2.5, reading: 4.5, done: 5.5 });
  assert.deepEqual(l.end, { ok: true, boards: 3, seconds: 41.5, usd: 0.0035 });
  applyEvent(l, { type: 'done', boards: 3, seconds: 41.5, usd: 0.0035, firstBoard: 6.2, stall: 4.5 }, 7000);
  assert.deepEqual([l.end.firstBoard, l.end.stall, l.timeline['mid-lesson stall']], [6.2, 4.5, 4.5]);
  applyEvent(l, { type: 'failed', error: 'no answer', published: 4 });
  assert.deepEqual([l.end.ok, l.end.error, l.built], [false, 'no answer', 4]);
  // The solver's analysis reaches the answer card only where it reads as teaching, not as the model correcting itself.
  applyEvent(l, { type: 'solved', option: 'B', value: 12.01, unit: 'L', agreement: 'agree', asked: 'the volume of gas', idea: 'Wait, check: that is wrong',
    trap: 'using °C instead of kelvin', steps: ['How many moles?', 'Actually, no: recompute the moles', 'What volume?'] });
  assert.deepEqual([l.solved.asked, l.solved.idea, l.solved.trap, l.solved.steps], ['the volume of gas', undefined, 'using °C instead of kelvin', ['How many moles?', 'What volume?']]);
});

await test('saves are coalesced, never overlap, land the last state and leave no temp file', async () => {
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
});

await test('beside a lesson the model reads the lesson once and an unchanged screen once', () => {
  const lesson = { plan: { style: 'topic', topic: 'Gauss', source: { text: 'Gauss\'s law' }, facts: { E: { value: 1350, unit: 'N/C' } }, boards: [{ role: 'concept', title: 'Flux', beats: [] }] }, solved: null, verified: null };
  const place = { screen: 'SCREEN: board 1 "Flux"\n- b1 [text] 1,1 9×9: hi', time: '0:10' }, first = lessonMessage({ lesson, id: 'j/p', place, message: 'why?', window: [] });
  assert.match(first.content, /THE LESSON they are in[\s\S]*E = 1350 N\/C[\s\S]*SCREEN: board 1[\s\S]*STUDENT: why\?/);
  const again = lessonMessage({ lesson, id: 'j/p', place, message: 'and?', guided: true, window: [first] });
  assert.ok(!again.content.includes('1350') && /SCREEN: as before[\s\S]*GUIDE ME/.test(again.content));
  assert.match(lessonMessage({ lesson, id: 'j/p', place: { ...place, screen: 'SCREEN: board 2' }, message: 'x', window: [first, again] }).content, /SCREEN: board 2/);
  assert.equal(cardUpdate('Today: Mon.\n- EM [1]: 10% ready\n- note [2]', 'Today: Tue.\n- EM [1]: 20% ready'), 'Today: Tue.\n- EM [1]: 20% ready\nNo longer: note [2]');
  assert.equal(new Date(localTime('2026-07-01T09:00', 'Europe/Berlin')).toISOString(), '2026-07-01T07:00:00.000Z');
  assert.equal(new Set(TOOLS.map((t) => t.name)).size, TOOLS.length);
});

await test('the conversation: one per student, drawn as it was, searched by words, wrapped up only when it holds something', () => {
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

await test('a question nearly everyone misses moves up a level, and at the top it goes; one student counts once', async () => {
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

await test('a board where many students get lost is written again, once, for those who come after', async () => {
  const root = mkdtempSync(join(tmpdir(), 'improve-')), key = 'abc', dir = join(root, 'cache', 'lessons', key), replay = join(root, 'replay'), at = (f) => fileURLToPath(new URL(f, import.meta.url));
  const facts = JSON.parse(readFileSync(at('../engine/ai/fixtures/q01-2026-facts.json'), 'utf8')).facts;
  for (const d of [join(dir, 'ai'), replay]) mkdirSync(d, { recursive: true });
  writeFileSync(join(dir, 'ai', 'plan.json'), JSON.stringify({ ...JSON.parse(readFileSync(at('../engine/plan/fixtures/lesson.json'), 'utf8')), facts, source: { text: 'How much heat?', options: [] } }));
  writeFileSync(join(replay, 'change-1.txt'), JSON.stringify({ derived: [{ name: 'q_two', expr: 'C * 2', unit: 'kJ' }], boards: [{ role: 'step', title: 'In smaller steps', beats: [{ say: 'Each degree takes 4.12 kilojoules, so two degrees take {{q_two}} kilojoules.', show: [{ type: 'math', tex: 'q = {{q_two}}\\text{ kJ}' }] }] }] }));
  const db = openAppDb(join(root, 'app.sqlite')), learner = openLearner(db.db);
  const jobs = createJobManager({ config: { ROOT: root, DATA: root, OUT: join(root, 'out'), ENGINE: 'x', PARALLEL: 1, SAVE_MS: 1, WATCHDOG_MS: 1e4, AGENT_MODEL: `replay:${replay}` }, db, ledger: null, sse: { clientCount: () => 0, closeAll: quiet }, memory: null, ideas: null, lostAt: learner.lostAt });
  db.share({ key, fp: { exact: 'x', loose: '', words: [] }, style: '', voice: '{"model":"fake"}', title: '', job: '', isPrivate: false });
  const lost = (user) => { learner.record(user, { kind: 'stuck', ideas: ['heat'], lesson: key, board: 4, heard: `words of ${user}`, ref: user }); jobs.improve(key, 4); };
  const made = () => { try { return JSON.parse(readFileSync(join(dir, 'changes.json'), 'utf8')); } catch { return []; } };
  lost('a'); lost('a'); lost('b');
  await delay(100);
  assert.equal(made().length, 0);
  lost('c');
  for (let i = 0; i < 100 && !made().length; i++) await delay(50);
  assert.deepEqual(made().map((c) => [c.kind, c.after, c.title, c.segs.length]), [['edit', 's4', 'In smaller steps', 1]]);
  assert.ok(readdirSync(join(dir, 'seg')).some((f) => f === `${made()[0].segs[0]}.json`));
  assert.match(readFileSync(join(dir, 'ai', 'change-1004-1.prompt.txt'), 'utf8'), /words of a/);
  lost('d');
  await delay(100);
  assert.equal(made().length, 1);
  await jobs.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

await test('a cheat sheet keeps rules, not one problem\'s arithmetic, and undoes the board\'s colours', () => {
  assert.equal(unmarked('E = \\blue{\\frac{Q}{\\orange{4\\pi r^2}}}'), 'E = \\frac{Q}{4\\pi r^2}');
  assert.equal(unmarked('{green#w|$\\dfrac{\\partial h}{\\partial x}$} is **the** ==slope==, $\\frac{|x|}{2}$'), '$\\dfrac{\\partial h}{\\partial x}$ is the slope, $\\frac{|x|}{2}$');
  assert.deepEqual(['E = \\frac{Q}{4\\pi r^2}', 'E = 1350', 'r = 0.5', '\\text{C} / \\text{m} = \\text{N}', '{{E}} = k', '\\frac{\\partial h}{\\partial x} = 2$', '\\oint B dA = 0'].map(isRule), [true, false, false, false, false, false, true]);
});

// ── The server, end to end ──────────────────────────────────────────────────────────────────────
const data = mkdtempSync(join(tmpdir(), 'grademaxx-test-')), model = await startStubModel(), as = {};
const docker = spawnSync('docker', ['image', 'inspect', 'explainer-python:1'], { stdio: 'ignore' }).status === 0;
let app, base, output = '';
async function start(env = {}) {
  app = spawn(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url))], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, APP_DATA: data, APP_OWNER_EMAIL: 'owner@test.test', APP_MAIL: 'outbox', APP_PUBLIC_URL: '', PORT: '',
    APP_ENGINE: 'app/stub-engine.mjs', APP_MODEL: model.model, OPENAI_API_KEY: 'x', APP_LIVE_CHECK: '0', APP_SAVE_MS: '100', STUB_STEP_MS: '120', STUB_FAIL: 'What is 2 + 2?', STUB_HANG: 'What is 3 + 3?', ...(docker && { EXPLAINER_PYTHON_SANDBOX: 'docker' }), ...env } });
  app.stderr.on('data', (d) => { output += d; });
  for await (const line of createInterface({ input: app.stdout })) { const port = /on port (\d+)/.exec(line)?.[1]; if (port) { base = `http://127.0.0.1:${port}`; break; } }
  app.stdout.on('data', (d) => { output += d; }).resume();
  if (!base) throw new Error(output || 'the server did not start');
}
const stop = async () => { const gone = once(app, 'exit'); app.kill(); await gone; };
const call = (path, { method = 'GET', body, who = 'owner', headers = {} } = {}) => fetch(base + path, { method, headers: { Cookie: as[who] || '', ...(body && !(body instanceof FormData) && { 'Content-Type': 'application/json' }), ...headers }, body: body instanceof FormData ? body : body && JSON.stringify(body) });
const get = async (path, who) => (await call(path, { who })).json(), post = async (path, body = {}, who) => { const r = await call(path, { method: 'POST', body, who }), t = await r.text(); return /ndjson/.test(r.headers.get('content-type')) ? t.trim().split('\n').map((l) => JSON.parse(l)) : { status: r.status, ...JSON.parse(t) }; };
const until = async (f, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; await delay(60)) { const v = await f(); if (v) return v; } throw new Error('timed out waiting'); };
const lessonOf = async (id, part, who) => (await get('/api/jobs', who)).jobs.find((j) => j.id === id)?.lessons[part];
const say = (message, extra = {}, who = 'student') => post('/api/agent', { message, tz: 0, ...extra }, who), text = (events) => events.filter((e) => e.type === 'text').map((e) => e.text).join('');
const upload = async (question, who = 'owner') => { const f = new FormData(); f.set('text', question); const r = await call('/api/jobs', { method: 'POST', body: f, who }); assert.equal(r.status, 200, await r.clone().text()); const { id } = await r.json();
  await until(async () => (await get('/api/jobs', who)).jobs.find((j) => j.id === id)?.status === 'ready'); assert.equal((await post(`/api/jobs/${id}/lessons`, { qid: 'q01', style: 'quick' }, who)).part, 'q01-quick'); return id; };
/** A Server-Sent Events reader: wait(f) resolves with the first event (so far or to come) for which f(event) holds. */
function stream(path, headers = {}, cookie = as.owner) {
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

let first, course;
try {
  await start();
  as.owner = await signIn(base, 'owner@test.test', data);
  as.student = await signIn(base, 'student@test.test', data);
  as.other = await signIn(base, 'other@test.test', data);

  await test('a lesson on an idea plays board by board as it is made, and is made once for everyone at its level', async () => {
    const lib = stream('/api/events', {}, as.student);
    await lib.wait((e) => e.event === 'library');
    first = await post('/api/lessons', { topic: 'Gauss law', start: true }, 'student');
    assert.equal(first.cached, false);
    const live = await until(async () => (await call(`/lesson/${first.id}/${first.part}/live.json`, { who: 'student' })).status === 200 && stream(`/lesson/${first.id}/${first.part}/live.events?from=0`, {}, as.student));
    const last = await live.wait((e) => e.event === 'status' && e.data.status === 'done');
    assert.deepEqual([live.got.filter((e) => e.event === 'segment').map((e) => e.data.k), last.data.built], [[0, 1, 2, 3], 4]);
    const again = stream(`/lesson/${first.id}/${first.part}/live.events?from=0`, { 'Last-Event-ID': '1' }, as.student);
    await again.wait((e) => e.event === 'status');
    assert.deepEqual(again.got.filter((e) => e.event === 'segment').map((e) => e.data.k), [2, 3]);
    const made = await lib.wait((e) => e.event === 'job' && e.data.lessons?.[first.part]?.status === 'done'), l = made.data.lessons[first.part];
    assert.deepEqual([l.progress, l.boards.length, l.design.next, l.solved.agreement, l.ref], [100, 4, 'Partial pressures', 'try', undefined]);
    lib.close();
    const shared = await post('/api/lessons', { topic: "gauss's law", start: true }, 'other');
    assert.deepEqual([shared.cached, shared.job.lessons[shared.part].status, shared.job.lessons[shared.part].design.next], [true, 'done', 'Partial pressures']);
    const { usage } = await get('/api/account', 'other');
    assert.deepEqual([usage.lessonsMonth, usage.sharedMonth], [0, 1]); // one someone else made costs nothing
    assert.equal((await call(`/lesson/${first.id}/${first.part}/`, { who: 'other' })).status, 404);
  });

  await test('watching most of a lesson counts, and a second look does not undo it', async () => {
    const url = `/api/jobs/${first.id}/lessons/${first.part}/resume`;
    assert.equal((await post(url, { t: 3 }, 'student')).done, false);
    assert.equal((await post(url, { t: 7 }, 'student')).done, true);
    assert.equal((await post(url, { t: 1 }, 'student')).done, true);
    assert.deepEqual((await get('/api/study', 'student')).ideas.map((x) => [x.name, x.status]), [["Gauss's law", 'learning']]);
  });

  await test('a typed problem is solved without a reader; one the engine cannot finish says why, one that goes silent is stopped', async () => {
    const asked = model.asked.length, id = await upload('What is 1 + 1?');
    await until(async () => (await lessonOf(id, 'q01-quick'))?.status === 'done');
    assert.equal((await lessonOf(id, 'q01-quick')).solved.value, 12.01);
    assert.ok(model.asked.slice(asked).every((r) => r.messages[0].content.startsWith('You keep the list of ideas'))); // only its idea was filed
    const bad = await upload('What is 2 + 2?');
    assert.match((await until(async () => { const l = await lessonOf(bad, 'q01-quick'); return l?.status === 'failed' && l; })).error, /told to fail/);
    await stop();
    await start({ APP_WATCHDOG_MINUTES: '0.02' });
    const silent = await upload('What is 3 + 3?');
    assert.match((await until(async () => { const l = await lessonOf(silent, 'q01-quick'); return l?.status === 'failed' && l; })).error, /nothing happened for/);
    await stop();
    await start();
  });

  await test('a restart fails the lesson being made and stops its engine', async () => {
    const id = await upload('What is 3 + 3?');
    await until(async () => (await lessonOf(id, 'q01-quick'))?.status === 'running');
    await stop();
    await until(() => spawnSync('pgrep', ['-f', data]).status === 1);
    await start();
    assert.deepEqual([(await lessonOf(id, 'q01-quick')).status, (await lessonOf(id, 'q01-quick')).error], ['failed', 'interrupted by a server restart']);
  });

  await test('before a lesson: only what is not known is asked, once, and every answer is one of three levels and three styles', async () => {
    as.third = await signIn(base, 'third@test.test', data);
    const open = (body, who = 'third') => post('/api/lessons', body, who), kinds = async () => (await get('/api/jobs', 'third')).jobs.length, level = (r) => r.job.questions[0].teach.level, how = (r) => r.job.lessons[r.part].style;
    const { ask, title } = await open({ topic: 'Curl' });
    assert.deepEqual([title, ask.style, ask.level.question, ask.level.options.length, 'right' in ask.level, await kinds()], ['Curl', true, 'What does Curl say?', 3, false, 0]);
    const curl = await open({ topic: 'Curl', answer: 'none', style: 'quick' });
    assert.deepEqual([level(curl), how(curl)], ['zero', 'quick']);
    assert.equal((await get('/api/study', 'third')).ideas.find((x) => x.name === 'Curl').status, 'weak');
    assert.equal((await open({ topic: 'curl' })).id, curl.id); // opened again it asks nothing
    // The style is remembered, so only the level is left to ask; the right choice skips the basics, a wrong one does not.
    const second = await open({ topic: 'Entropy' }), pick = (r, right) => r.ask.level.options.findIndex((o) => (o === 'The right one') === right);
    assert.deepEqual(Object.keys(second.ask), ['level']);
    const solid = await open({ topic: 'Entropy', answer: pick(second, true) }), third = await open({ topic: 'Torque' }), basics = await open({ topic: 'Torque', answer: pick(third, false) });
    assert.deepEqual([level(solid), how(solid), level(basics)], ['solid', 'quick', 'basics']);
    const asked = model.asked.length, started = await open({ topic: 'Entropy', start: true }, 'owner'), again = await open({ topic: 'Curl' }, 'owner');
    assert.deepEqual([level(started), how(started), Object.keys(again.ask), model.asked.length], ['zero', 'quick', ['level'], asked]); // "Just start", in the style they chose for a problem before; the question was written once for everyone
    // Another way to be taught: one tap, remembered from then on. A problem is asked for its style alone.
    const slower = await open({ topic: 'Curl', style: 'explain', start: true });
    assert.deepEqual([slower.id !== curl.id, level(slower), how(slower)], [true, 'zero', 'explain']);
    const f = new FormData(); f.set('text', 'What is 5 + 5?');
    const { id } = await (await call('/api/jobs', { method: 'POST', body: f, who: 'third' })).json(), ready = await until(async () => { const x = (await get('/api/jobs', 'third')).jobs.find((x) => x.id === id); return x.status === 'ready' && x; });
    assert.deepEqual(ready.lessons, {}); // read, and nothing made before it is opened
    assert.equal((await post(`/api/jobs/${id}/lessons`, { qid: 'q01' }, 'third')).part, 'q01-explain');
  });

  await test('the agent acts: it offers lessons for the student to open, and remembers what is missing', async () => {
    course = (await post('/api/memory/courses', { name: 'EM Theory' }, 'student')).course;
    const before = (await get('/api/jobs', 'student')).jobs.length, two = await say('Teach me skin depth and Gauss law', { place: { course: course.id } });
    assert.deepEqual(two.find((e) => e.type === 'cards').cards.map((x) => [x.type, x.name, x.course]), [['learn', 'skin depth', course.id], ['learn', "Gauss's law", course.id]]);
    assert.ok(!two.some((e) => ['learn', 'open'].includes(e.type)) && (await get('/api/jobs', 'student')).jobs.length === before); // nothing is made before it is opened
    await say('I never learned line integrals.');
    assert.equal((await get('/api/study', 'student')).ideas.find((x) => x.name === 'Line integrals').status, 'weak');
    await say('remember I use the Griffiths textbook');
    assert.match((await get('/api/memory', 'student')).preferences[0].text, /Griffiths/);
    assert.match(text(await say('hello')), /You said: hello.*42/);
    const last = model.asked.at(-1), card0 = last.messages[1].content;
    assert.ok(card0.startsWith('<student>') && !/student@test/.test(JSON.stringify(last.messages.slice(1)))); // no address leaves the server
    assert.equal(JSON.stringify(last.messages.slice(0, 3)), JSON.stringify(model.asked.at(-2).messages.slice(0, 3))); // the start stays the same, so it is cached
  });

  await test('the lesson switch makes the lesson; a photo is looked at, stays in view, and can be filed as the course\'s past exam', async () => {
    const course = (await post('/api/memory/courses', { name: 'Physics' }, 'third')).course, say3 = (message, extra = {}) => say(message, extra, 'third');
    const on = await say3('skin effect', { lesson: true });
    assert.deepEqual(on.filter((e) => e.type === 'learn').map((e) => e.name), ['skin effect']);
    const problem = await say3('!lesson {"question":"A 2 kg block slides down a 30 degree incline. Find a."}');
    assert.match(problem.find((e) => e.type === 'open').to, /^\/u\/\w+$/);
    const pictures = () => model.asked.findLast((x) => x.tools).messages.filter((m) => Array.isArray(m.content)).length, image = 'A'.repeat(400);
    const work = await say3('', { image, source: 'photo' });
    assert.deepEqual([work.find((e) => e.name === 'verdict').attrs.status, pictures()], ['wrong', 1]);
    assert.ok((await get('/api/study', 'third')).slips.some((s) => /outer radius/.test(s.says)));
    await say3('and the next line?');
    assert.equal(pictures(), 1);
    const filed = await say3('!material {"what":"midterm 2023"}', { place: { course: course.id } }), { job } = filed.find((e) => e.type === 'cards').cards[0];
    const read = await until(async () => { const j = (await get('/api/jobs', 'third')).jobs.find((x) => x.id === job); return j.status === 'ready' && j; });
    assert.deepEqual([read.title, read.courseId, read.paper.minutes, read.questions.length, Object.keys(read.lessons)], ['Midterm 2023', course.id, 90, 2, []]);
    await say3('hello again');
    assert.match(model.asked.at(-1).messages.at(-1).content, /past exam "Midterm 2023"/); // the tutor learns of it by itself
    const round = async () => { const from = model.asked.length, r = (await post('/api/practice', { course: course.id, count: 1 }, 'third')).at(-1); return { r, wrote: model.asked.slice(from).filter((x) => x.messages[0].content.startsWith('You write practice questions')) }; };
    const one = await round();
    assert.match(one.wrote[0].messages[1].content, /LIKE THIS TEACHER'S EXAMS: Open-ended[\s\S]*\n- A sphere of radius/);
    assert.equal(one.r.questions[0].options.length, 0); // open-ended there, so open-ended here
    assert.equal((await round()).wrote.length, 0); // kept, with new numbers
    const told = async (line) => { await say3(line); return model.asked.at(-1).messages.findLast((m) => m.role === 'tool').content; };
    await say3('!course {"name":"Kurul 2"}');
    assert.match(await told('!what_next {}'), /Kurul 2 \[\w+\] does not say what it covers.*Fill it in/);
    assert.equal(await told('!compute {"python":"print(\\"E =\\", sqrt(16) * 2)"}'), 'E = 8.0');
    assert.match(await told('!compute {"python":"print(nope)"}'), /^Error: the program stopped: .*nope/);
  });

  await test('every tool works, also when its call is written loosely', async () => {
    const use = async (name, args) => { const from = model.asked.length, events = await say(`!${name} ${typeof args === 'string' ? args : JSON.stringify(args)}`); return { events, said: model.asked.slice(from).at(-1).messages.findLast((m) => m.role === 'tool')?.content || '' }; };
    assert.match((await use('course', { name: 'Waves', covers: ["Coulomb's law", 'Gradient, divergence and curl', "Gauss's law"] })).said, /^Added Waves \[\w+\]\.\nIt covers: Electric charge and Coulomb's law, Gradient, Divergence, Curl, Gauss's law/);
    const waves = (await get('/api/memory', 'student')).courses.find((x) => x.name === 'Waves');
    assert.match((await use('exam', { action: 'create', course: `[${waves.id}]`, date: '2999-01-10T09:00', kind: 'Final' })).said, /^Saved for Waves: final.* 2999-01-10/);
    const exam = (await get('/api/memory', 'student')).courses.find((x) => x.name === 'Waves').exams[0];
    assert.match((await use('exam', { action: 'update', exam_id: exam.id, date: '2999-01-12' })).said, /^Changed: .*2999-01-12/);
    assert.match((await use('what_next', {})).said, /Waves/);
    const set = await use('reminder', { action: 'add', text: 'Review waves', time: '2999-01-05T19:00:00', repeat: 'weekdays' }), id = /\[(\w+)\]/.exec(set.said)[1];
    assert.match((await use('reminder', { action: 'list' })).said, /Review waves.*every weekday/);
    assert.equal((await use('reminder', { action: 'delete', reminder_id: id })).said, 'Reminder cancelled.');
    const asked = model.asked.length, round = (await use('practise', "```json\n{ideas: ['Gauss\\'s law'], count: '3', course: 'Waves',}\n```".replace(/```(?:json)?\n?|\n/g, ''))).events.find((e) => e.type === 'practice');
    assert.deepEqual([round.names, round.count, round.courseName, model.asked.length - asked], [["Gauss's law"], 3, 'Waves', 1]); // it ends the turn: one call
    assert.match((await use('look_up', { what: 'lessons', query: 'gauss' })).said, /1 found:\n- lesson \[/);
    assert.match((await use('look_up', { what: 'conversation', query: 'Griffiths textbook' })).said, /student: remember I use the Griffiths/);
    // The model may call for a drawing instead of writing the tag: it is the same drawing, and it is told what came of it.
    const pic = await use('draw', { code: 'circle((0, 0), 1, "ball")\nnot_there()' });
    assert.match(pic.said, /^Drawn, and the student sees it: ball\. Left out: line 2: NameError/);
    assert.equal(pic.events.find((e) => e.name === 'draw').panels[0].shapes[0].label, 'ball');
    assert.match((await use('draw', { lines: ['not_there()'] })).said, /^Error: it drew nothing: line 1: NameError/);
    assert.ok((await use('show', { items: { type: 'course', id: waves.id } })).events.some((e) => e.type === 'cards' && e.cards[0].id === waves.id));
    assert.match((await use('exam', { action: 'remove', exam_id: exam.id })).said, /^Removed/);
    assert.match((await use('exam', { action: 'remove', exam_id: 'nope' })).said, /^Error: no exam with that id/);
    await call(`/api/memory/courses/${waves.id}`, { method: 'DELETE', who: 'student' });
  });

  await test('a question it asks is answered by the next message', async () => {
    const ask = (await say('ask me')).find((e) => e.type === 'ask');
    assert.deepEqual(ask.options, ['Midterm', 'Final']);
    await say('Final');
    assert.match(model.asked.at(-1).messages.findLast((m) => m.role === 'tool').content, /The student answered: Final/);
  });

  await test('beside a lesson the tutor points at the board, and checked work counts', async () => {
    const place = { lesson: { job: first.id, part: first.part, board: 1, screen: 'SCREEN: board 2 "Step 1"\n- b1 [text] 1,1 9×9: V = nRT/P' } };
    const events = await say('why this?', { place });
    assert.deepEqual(events.filter((e) => e.type === 'tag').map((e) => e.name), ['circle', 'seek']);
    assert.ok(events.some((e) => e.flag === 'computed' && e.text === '24.02 L/mol'));
    const check = await say('', { intent: 'check', place });
    assert.equal(check.find((e) => e.name === 'verdict').attrs.status, 'wrong');
    assert.deepEqual((await get('/api/study', 'student')).slips.map((x) => x.says), ['forgot the factor 1/2']);
    assert.equal((await get(`/api/agent?lesson=${first.id}/${first.part}`, 'student')).items.length, 4);
    // It draws on the drawing that is there, from that drawing's own lines and the lesson's numbers; what draws nothing is not shown.
    const drew = await say('draw it', { place: { lesson: { ...place.lesson, screen: `${place.lesson.screen}\n- s [drawing] 1,1 9×9\n   | circle((0, 0), 2, "ball")` } } }), [pic, ...more] = drew.filter((e) => e.name === 'draw');
    assert.ok(drew.some((e) => e.text?.includes('did not come out'))); // the second one: said, not passed over
    assert.deepEqual([more.length, pic.attrs, pic.fresh, pic.panels[0].shapes.map((x) => x.label)], [0, { on: 's' }, ['new'], ['ball', 'new']]);
    assert.deepEqual(drew.filter((e) => e.type !== 'text' && e.type !== 'done').map((e) => e.name), ['draw', 'circle']); // in the order they were written
    const chat = await say('draw a ball');
    assert.deepEqual(chat.filter((e) => e.name === 'draw').map((e) => [e.attrs, e.panels[0].shapes[0].label]), [[{}, 'ball']]);
    assert.ok((await get('/api/agent', 'student')).items.at(-1).events.some((e) => e.panels)); // it is there when they come back
    assert.equal((await say('hi', { place }, 'other')).status, 404); // another student's lesson
  });

  await test('practice: the lesson\'s own question first and free, a hint, a wrong try, new numbers, and what it says about the student', async () => {
    const asked = model.asked.length, one = (await post('/api/practice', { lesson: { job: first.id, part: first.part }, count: 1 }, 'student')).at(-1), q = one.questions[0];
    assert.match(q.text, /gas sample/);
    assert.equal(model.asked.length, asked);
    assert.ok(!('answer' in q) && !('explain' in q) && !('mistakes' in q));
    const answer = (body, id = q.id) => post('/api/practice/answer', { round: one.id, id, ...body }, 'student');
    assert.match((await answer({ hint: true })).hint, /PV = nRT/);
    assert.equal((await answer({ reply: '0.001' })).done, false);
    const over = await answer({ reveal: true });
    assert.ok(over.done && /^[\d.]+ L$/.test(over.answer) && over.mastery.after < 0.5);
    const { question } = await post('/api/practice/again', { round: one.id, id: q.id }, 'student');
    const [n, T, P] = question.text.match(/= ([\d.]+)\$/g).map((x) => Number(x.slice(2, -1)));
    assert.equal((await answer({ reply: String((n * 0.08206 * T) / P) }, question.id)).correct, true);
    assert.equal((await post('/api/practice/answer', { round: one.id, id: q.id, reply: '1' }, 'other')).status, 404);
  });

  await test('a mock exam is spread over the course, marked at the end, and turns into what to study', async () => {
    const covers = (await post(`/api/memory/courses/${course.id}/ideas`, { names: "Coulomb's law, Gauss law\nelectric potential" }, 'student')).course.covers;
    assert.equal(covers.length, 3);
    await post(`/api/memory/courses/${course.id}/exams`, { kind: 'midterm', date: new Date(Date.now() + 6 * DAY).toISOString().slice(0, 10) }, 'student');
    const exam = (await post('/api/practice', { course: course.id, mode: 'exam', count: 3 }, 'student')).at(-1);
    assert.equal(new Set(exam.questions.map((q) => q.idea)).size, 3);
    assert.equal((await post('/api/practice/answer', { round: exam.id, id: exam.questions[0].id, reply: '1' }, 'student')).status, 400);
    const report = await post('/api/practice/hand-in', { round: exam.id, answers: {}, seconds: 20 }, 'student');
    assert.deepEqual([report.score, report.of, report.ideas.length], [0, 3, 3]);
    const study = await get('/api/study', 'student');
    assert.ok(study.days[0].steps.length && study.days.flatMap((d) => d.steps).some((s) => s.kind === 'mock') && study.ready[course.id] < 40);
    const sheet = await get(`/api/cheat/course/${course.id}`, 'student');
    assert.deepEqual([sheet.ideas.length, sheet.ideas.find((x) => x.name === "Gauss's law").formulas], [3, ['$V = \\frac{nRT}{P}$']]);
  });

  await test('writing on the boards: saves that overlap keep every board', async () => {
    const url = `/api/jobs/${first.id}/lessons/${first.part}/ink`, stroke = { pts: [[1, 2, 0.5]] };
    const body = JSON.stringify({ board: 's0', strokes: Array.from({ length: 401 }, (_, i) => ({ ...stroke, n: i + 1 })) });
    const slow = request(base + url, { method: 'PUT', headers: { Cookie: as.student, 'Content-Length': Buffer.byteLength(body) } }), answered = once(slow, 'response');
    slow.write(body.slice(0, 20));
    assert.equal((await call(url, { method: 'PUT', body: { board: 's1', strokes: [stroke] }, who: 'student' })).status, 200);
    slow.end(body.slice(20));
    assert.equal((await answered)[0].statusCode, 200);
    const saved = await get(url, 'student');
    assert.deepEqual([Object.keys(saved).sort(), saved.s0.length], [['s0', 's1'], 401]);
  });

  await test('limits: a used-up plan still opens what is made, and says so for the rest', async () => {
    const id = (await get('/api/account', 'other')).user.id, db = new DatabaseSync(join(data, 'app.sqlite'));
    for (let i = 0; i < 15; i++) db.prepare("INSERT INTO usage_events (user_id, kind, usd, from_cache, at) VALUES (?, 'lesson', 0.001, 0, ?)").run(id, Date.now());
    db.close();
    assert.equal((await post('/api/lessons', { topic: 'entropy', start: true }, 'other')).status, 402);
    assert.equal((await get('/api/jobs', 'other')).jobs.length, 1); // nothing half-made is left behind
    assert.equal((await post('/api/lessons', { topic: 'Gauss law' }, 'other')).status, 200);
    assert.equal((await call('/api/jobs', { who: 'nobody' })).status, 401);
  });

  await test('an account goes with everything in it', async () => {
    assert.equal((await call('/api/account', { method: 'DELETE', who: 'other' })).status, 200);
    assert.equal((await call('/api/jobs', { who: 'other' })).status, 401);
    assert.equal((await call('/api/account', { method: 'DELETE' })).status, 400); // the owner stays
  });

  await test('the first run turns a syllabus into a course with its exam, topics and a plan', async () => {
    as.fresh = await signIn(base, 'fresh@test.test', data);
    const { chromium } = await import('playwright'), browser = await chromium.launch();
    try {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }), page = await ctx.newPage(), next = () => page.locator('.onb-foot .btn').click();
      page.setDefaultTimeout(10000);
      await ctx.addCookies([{ name: 'sid', value: as.fresh.slice(4), url: base }]);
      await page.goto(`${base}/#/`);
      await next();
      await page.getByText('Pass an exam').click();
      await page.getByText('University').click();
      await page.getByText('Medicine').click();
      await next();
      await page.locator('input[type=file]').first().setInputFiles({ name: 'syllabus.txt', mimeType: 'text/plain', buffer: Buffer.from('PHYSIOLOGY 201\nMidterm 21 January\nWeek 1 Cell membranes\nWeek 2 Nerve signals\nWeek 3 Muscle contraction') });
      await page.getByText('3 topics and 1 exam found').waitFor();
      await next();
      await page.getByText('We found these').waitFor();
      await next();
      await page.getByText('2 hours').click();
      await next();
      await page.getByText('5 questions. Two tries each.').waitFor(); // never one more than asked for
      await page.goBack();
      await page.getByText('How much can you study?').waitFor();
      await next();
      await next();
      await page.locator('.onb-week li').first().waitFor();
      const { courses: [made], profile } = await get('/api/memory', 'fresh');
      assert.deepEqual([made.name, made.covers.map((x) => x.name).join(), made.exams.map((e) => e.date), profile.minutes, profile.goal, profile.major, profile.onboarded], ['Physiology', 'Cell membranes,Nerve signals,muscle contraction', ['2999-01-21'], 120, 'exam', 'Medicine', true]);
      await page.getByText('Look around first').click();
      await page.locator('.path-item.now').waitFor();
      assert.match(await page.locator('.today-head h1').innerText(), /days to your\s+Physiology midterm/);
      // Turning back from what a lesson asks first leaves Home as it was: the button works again.
      const start = page.locator('.path-item.now .btn');
      if (/Start/.test(await start.innerText())) for (let i = 0; i < 2; i++) { await start.click(); await page.locator('.start-ask').waitFor(); await page.getByRole('button', { name: 'Close' }).click(); await page.locator('.start-ask').waitFor({ state: 'detached' }); }
      // The setup can be done again from Settings, and left without changing anything.
      await page.getByRole('button', { name: 'Settings' }).click();
      await page.getByText('Redo the setup').click();
      await page.locator('.onb-board svg').waitFor();
      await page.getByRole('button', { name: 'Close' }).click();
      await page.locator('.path-item.now').waitFor();
      assert.equal((await get('/api/memory', 'fresh')).profile.minutes, 120);
    } finally { await browser.close(); }
  });

  await test('every page opens on an iPad and a phone without an error, and a question beside a lesson is answered there', async () => {
    await call('/api/memory/profile', { method: 'PATCH', body: { level: 'university', onboarded: true }, who: 'student' });
    const { chromium } = await import('playwright'), browser = await chromium.launch({ args: ['--disable-blink-features=AutomationControlled'] });
    try {
      for (const viewport of [{ width: 1180, height: 820 }, { width: 390, height: 844 }]) {
        const ctx = await browser.newContext({ viewport, hasTouch: true }), page = await ctx.newPage(), problems = [];
        await ctx.addCookies([{ name: 'sid', value: as.student.slice(4), url: base }]);
        page.on('pageerror', (e) => problems.push(e.message)); page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) problems.push(m.text()); });
        for (const [path, sign] of [['/', '.today-head h1'], ['/courses', '.course'], ['/study', '.week'], ['/welcome', '.onb-board svg'], [`/c/${course.id}`, '.cover-row'], ['/practice', '.review-intro'], [`/practice?mode=exam&course=${course.id}`, '.setup-grid'], ['/calendar', '.cal-cell'], ['/a', '.msg.them'], ['/memory', '.mem-sec'], [`/cheat/course/${course.id}`, '.cheat-card'], [`/u/${first.id}`, '.q'], [`/s/${first.id}/${first.part}`, '.study-card'], [`/l/${first.id}/${first.part}`, '.lesson-main iframe']]) {
          await page.goto(`${base}/#${path}`); await page.reload();
          await page.waitForSelector(sign, { timeout: 10000 }).catch(() => problems.push(`${path}: no ${sign}`));
          if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) problems.push(`${path} is wider than the screen (${viewport.width})`);
        }
        await page.goto(`${base}/#/practice?ideas=${(await get('/api/study', 'student')).ideas[0].id}&count=1`);
        await page.locator('.quiz-card .linkish').click();
        await page.waitForSelector('.quiz-hints .quiz-why', { timeout: 10000 }).catch(() => problems.push('no hint'));
        await page.goto(`${base}/#/a`);
        await page.locator('.ask textarea').fill('hello there');
        await page.locator('.ask-send').click();
        await page.waitForFunction(() => [...document.querySelectorAll('.msg.them')].at(-1)?.textContent.includes('You said: hello there'), null, { timeout: 10000 }).catch(() => problems.push('no answer in the chat'));
        // A lesson from the box: what is not known is asked, then it opens; one tap there and it is taught another way.
        await page.locator('.ask-lesson').click();
        await page.locator('.ask textarea').fill(viewport.width > 500 ? 'Resonance' : 'Buoyancy');
        await page.locator('.ask-send').click();
        await page.getByText('I haven’t learned this').click();
        await page.waitForURL(/#\/l\//, { timeout: 10000 }).catch(() => problems.push('the lesson did not open'));
        const before = page.url();
        if (viewport.width > 500) { await page.locator('.tutor .style-switch button', { hasText: 'Quick' }).click(); await page.waitForURL((u) => u.href !== before, { timeout: 10000 }).catch(() => problems.push('the style did not change')); }
        assert.deepEqual(problems, []);
        await ctx.close();
      }
    } finally { await browser.close(); }
  });
} catch (e) { console.error(output.slice(-4000)); throw e; } finally {
  if (process.exitCode) console.error(output.slice(-3000));
  if (app?.exitCode === null) await stop();
  model.close();
  rmSync(data, { recursive: true, force: true });
}
await closePythonPool();
done();
