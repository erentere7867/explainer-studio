// The app end to end, without a paid call: the real server with a stub engine and a stub model, then its pages in a browser.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import test, { after, before } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { readJsonSafeSync } from '../engine/shared/fs.mjs';
import { browserOptions } from '../engine/stage/studio.mjs';
import { DAY } from './learner.mjs';
import { startStubModel } from './stub-model.mjs';
import { signIn } from './test-signin.mjs';

const data = mkdtempSync(join(tmpdir(), 'grademaxx-test-')), model = await startStubModel(), as = {};
const docker = spawnSync('docker', ['image', 'inspect', 'explainer-python:1'], { stdio: 'ignore' }).status === 0;
let app, base, output = '', gauss, course;
async function start(env = {}) {
  app = spawn(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url))], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, APP_DATA: data, APP_OWNER_EMAIL: 'owner@test.test', APP_MAIL: 'outbox', APP_PUBLIC_URL: '', PORT: '',
    APP_ENGINE: 'app/stub-engine.mjs', APP_MODEL: model.model, OPENAI_API_KEY: 'x', STUB_STEP_MS: '50', STUB_FAIL: 'What is 2 + 2?', ...(docker && { EXPLAINER_PYTHON_SANDBOX: 'docker' }), ...env } });
  app.stderr.on('data', (d) => { output += d; });
  for await (const line of createInterface({ input: app.stdout })) { const port = /on port (\d+)/.exec(line)?.[1]; if (port) { base = `http://127.0.0.1:${port}`; break; } }
  app.stdout.on('data', (d) => { output += d; }).resume();
  if (!base) throw new Error(output || 'the server did not start');
}
const stop = async () => { const gone = once(app, 'exit'); app.kill(); await gone; };
const call = (path, { method = 'GET', body, who = 'owner', headers = {} } = {}) => fetch(base + path, { method, headers: { Cookie: as[who] || '', ...(body && !(body instanceof FormData) && { 'Content-Type': 'application/json' }), ...headers }, body: body instanceof FormData ? body : body && JSON.stringify(body) });
const get = async (path, who) => (await call(path, { who })).json(), post = async (path, body = {}, who) => { const r = await call(path, { method: 'POST', body, who }), t = await r.text(); return /ndjson/.test(r.headers.get('content-type')) ? t.trim().split('\n').map((l) => JSON.parse(l)) : { status: r.status, ...JSON.parse(t) }; };
const until = async (f, ms = 30000) => { for (const end = Date.now() + ms; Date.now() < end; await delay(60)) { const v = await f(); if (v) return v; } throw new Error('timed out waiting'); };
const over = (id, who) => until(async () => { const { lesson } = await get(`/api/lessons/${id}`, who); return ['ready', 'failed'].includes(lesson.status) && lesson; });
const say = (message, extra = {}, who = 'student') => post('/api/agent', { message, tz: 0, ...extra }, who), text = (events) => events.filter((e) => e.type === 'text').map((e) => e.text).join('');
const upload = async (question, who = 'owner') => { const f = new FormData(); f.set('text', question); const r = await call('/api/jobs', { method: 'POST', body: f, who }); assert.equal(r.status, 200, await r.clone().text()); const { id } = await r.json();
  await until(async () => (await get('/api/jobs', who)).jobs.find((j) => j.id === id)?.status === 'ready'); return id; };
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

before(async () => { await start(); for (const who of ['owner', 'student', 'other', 'third', 'fresh']) as[who] = await signIn(base, `${who}@test.test`, data); });
after(async () => { if (app?.exitCode === null) await stop(); model.close(); rmSync(data, { recursive: true, force: true }); });
/** What the server said goes with the failure. */
const step = (name, fn) => test(name, async () => { try { await fn(); } catch (e) { console.error(output.slice(-3000)); throw e; } });

step('a topic has one lesson, made once for everyone; whoever waits for it is told', async () => {
  const lib = stream('/api/events', {}, as.student);
  await lib.wait((e) => e.event === 'library');
  const { lesson } = await post('/api/lessons', { topic: 'Gauss law' }, 'student');
  gauss = lesson.id;
  assert.ok(['waiting', 'making'].includes(lesson.status));
  await lib.wait((e) => e.event === 'lesson' && e.data.label === 'Writing the lesson');
  const { data: made } = await lib.wait((e) => e.event === 'lesson' && e.data.status === 'ready');
  lib.close();
  assert.deepEqual([made.id, made.title, made.dur > 300], [gauss, "Gauss's law", true]);
  const picture = async (name) => { const r = await call(`/lesson/${gauss}/${name}`); return [r.status, (await r.arrayBuffer()).byteLength]; }, [[, cover], ...thumbs] = await Promise.all([picture('cover.jpg'), picture('thumb.jpg'), picture('thumb.jpg')]);
  for (const [status, size] of thumbs) assert.ok(status === 200 && size > 500 && size < 0.8 * cover, `a list is sent ${size} of ${cover} bytes`);
  const same = await post('/api/lessons', { topic: "gauss's law" }, 'other');
  assert.deepEqual([same.lesson.id, same.lesson.status], [gauss, 'ready']);
  assert.equal((await get('/api/account', 'other')).usage.lessonsMonth, 0); // one that is there costs nothing
  for (const f of ['lesson.json', 'voice.m4a', 'cover.jpg']) assert.equal((await call(`/lesson/${gauss}/${f}`, { who: 'other' })).status, 200);
  assert.equal((await call(`/lesson/${gauss}/stage.html`, { who: 'nobody' })).status, 401);
  assert.match((await call(`/lesson/${gauss}/stage.html`, { who: 'other' })).headers.get('content-security-policy'), /; sandbox allow-scripts$/); // a model wrote its code
  assert.equal((await call(`/lesson/${gauss}/session.json`, { who: 'other' })).status, 404);
  assert.equal((await call(`/lesson/${gauss}/lesson.json`, { who: 'nobody' })).status, 401);
});

step('how far they watched, what they wrote on it and the quiz are the student\'s own', async () => {
  const at = `/api/lessons/${gauss}`, { lesson, quiz } = await get(at, 'student');
  assert.equal((await post(`${at}/progress`, { t: 30 }, 'student')).done, false);
  assert.equal((await post(`${at}/progress`, { t: lesson.dur - 5 }, 'student')).done, true);
  assert.equal((await post(`${at}/progress`, { t: 1 }, 'student')).done, true); // a second look does not undo it
  assert.deepEqual((await get('/api/study', 'student')).ideas.map((x) => [x.name, x.status]), [["Gauss's law", 'learning']]);
  assert.equal((await post(`${at}/quiz`, { q: 0, option: quiz[0].answer }, 'student')).right, true);
  // Two parts saved at once, one slowly: both stay.
  const stroke = { pts: [[1, 2, 0.5]] }, body = JSON.stringify({ part: 0, strokes: Array.from({ length: 401 }, (_, i) => ({ ...stroke, n: i + 1 })) });
  const slow = request(`${base}${at}/ink`, { method: 'PUT', headers: { Cookie: as.student, 'Content-Length': Buffer.byteLength(body) } }), answered = once(slow, 'response');
  slow.write(body.slice(0, 20));
  assert.equal((await call(`${at}/ink`, { method: 'PUT', body: { part: 1, strokes: [stroke] }, who: 'student' })).status, 200);
  slow.end(body.slice(20));
  assert.equal((await answered)[0].statusCode, 200);
  const saved = await get(`${at}/ink`, 'student');
  assert.deepEqual([Object.keys(saved), saved[0].length, await get(`${at}/ink`, 'other')], [['0', '1'], 401, {}]);
});

step('a problem gets a lesson of its own, and so does a student who wants one told differently', async () => {
  const id = await upload('What is 1 + 1?', 'student'), { lesson } = await post('/api/lessons', { job: id, qid: 'q01' }, 'student');
  assert.equal((await over(lesson.id, 'student')).status, 'ready');
  const again = await upload('What is 1 + 1?', 'other');
  assert.equal((await post('/api/lessons', { job: again, qid: 'q01' }, 'other')).lesson.id, lesson.id); // the same problem is explained once
  assert.equal((await call(`/api/lessons/${lesson.id}`, { who: 'third' })).status, 404);
  const bad = await post('/api/lessons', { job: await upload('What is 2 + 2?'), qid: 'q01' }), failed = await over(bad.lesson.id);
  assert.deepEqual([failed.status, failed.error], ['failed', 'the stub was told to fail']);
  const { lesson: mine } = await post(`/api/lessons/${gauss}/version`, { request: 'slower, with a cube' }, 'student');
  assert.equal((await until(() => readJsonSafeSync(join(data, 'lessons', mine.id, 'brief.json'), null))).of, gauss); // the maker is told which lesson to change
  assert.deepEqual([mine.of, mine.request, (await over(mine.id, 'student')).status], [gauss, 'slower, with a cube', 'ready']);
  assert.equal((await call(`/api/lessons/${mine.id}`, { who: 'other' })).status, 404);
  assert.equal((await post('/api/lessons', { topic: 'Gauss law' }, 'student')).lesson.id, gauss); // the topic's lesson is still everyone's
});

step('the next three lessons of a course are made ahead, and a server that stops goes on with them', async () => {
  const { course: c } = await post('/api/memory/courses', { name: 'Mechanics' }, 'third');
  await post(`/api/memory/courses/${c.id}/ideas`, { names: 'Vectors, Kinematics, Newton laws, Friction, Work and energy' }, 'third');
  await stop(); await start({ STUB_STEP_MS: '3000' });
  await until(async () => (await get('/api/study', 'third')).days.some((d) => d.steps.some((s) => s.lesson?.status === 'making')));
  await stop();
  assert.equal(spawnSync('pgrep', ['-f', data]).status, 1); // no engine is left behind
  await start();
  const steps = await until(async () => { const l = (await get('/api/study', 'third')).days.flatMap((d) => d.steps).filter((s) => s.kind === 'lesson'); return l.filter((s) => s.lesson?.status === 'ready').length >= 3 && l; });
  assert.deepEqual(steps.map((s) => s.lesson?.status || null), ['ready', 'ready', 'ready', null, null]);
  assert.equal((await get('/api/lessons', 'third')).lessons.length, 0); // theirs once they open them
});

step('the agent acts: it offers lessons for the student to open, and remembers what is missing', async () => {
  course = (await post('/api/memory/courses', { name: 'EM Theory' }, 'student')).course;
  const before = (await get('/api/lessons', 'student')).lessons.length, two = await say('Teach me skin depth and Gauss law', { place: { course: course.id } });
  assert.deepEqual(two.find((e) => e.type === 'cards').cards.map((x) => [x.type, x.name, x.course]), [['learn', 'skin depth', course.id], ['learn', "Gauss's law", course.id]]);
  assert.ok(!two.some((e) => ['learn', 'open'].includes(e.type)) && (await get('/api/lessons', 'student')).lessons.length === before); // nothing is made before it is opened
  await say('I never learned line integrals.');
  assert.equal((await get('/api/study', 'student')).ideas.find((x) => x.name === 'Line integrals').status, 'weak');
  await say('remember I use the Griffiths textbook');
  assert.match((await get('/api/memory', 'student')).preferences[0].text, /Griffiths/);
  assert.match(text(await say('hello')), /You said: hello.*42/);
  const last = model.asked.at(-1), card0 = last.messages[1].content;
  assert.ok(card0.startsWith('<student>') && !/student@test/.test(JSON.stringify(last.messages.slice(1)))); // no address leaves the server
  assert.equal(JSON.stringify(last.messages.slice(0, 3)), JSON.stringify(model.asked.at(-2).messages.slice(0, 3))); // the start stays the same, so it is cached
});


step('the lesson switch makes the lesson; a photo is looked at, stays in view, and can be filed as the course\'s past exam', async () => {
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
  assert.deepEqual([read.title, read.courseId, read.paper.minutes, read.questions.length], ['Midterm 2023', course.id, 90, 2]);
  await say3('hello again');
  assert.match(model.asked.at(-1).messages.at(-1).content, /past exam "Midterm 2023"/); // the tutor learns of it by itself
  const round = async () => { const from = model.asked.length, r = (await post('/api/practice', { course: course.id, count: 1 }, 'third')).at(-1); return { r, wrote: model.asked.slice(from).filter((x) => x.messages[0].content.startsWith('You write practice questions')) }; };
  const one = await round();
  assert.match(one.wrote[0].messages[1].content, /LIKE THIS TEACHER'S EXAMS: Open-ended[\s\S]*\n- A sphere of radius/);
  assert.equal(one.r.questions[0].options.length, 0); // open-ended there, so open-ended here
  await post('/api/practice/answer', { round: one.r.id, id: one.r.questions[0].id, reveal: true }, 'third');
  assert.equal((await round()).wrote.length, 0); // kept, with new numbers
  const told = async (line) => { await say3(line); return model.asked.at(-1).messages.findLast((m) => m.role === 'tool').content; };
  await say3('!course {"name":"Kurul 2"}');
  assert.match(await told('!what_next {}'), /Kurul 2 \[\w+\] does not say what it covers.*Fill it in/);
  // Someone new to a field gets a path from zero: its steps are found by the names they have there, and its lessons know who watches.
  assert.match(await told('!course {"from_zero":"Chess"}'), /^Added Chess from zero \[\w+\]\. Its steps: 1\. What chess is; 2\. Give exact steps[\s\S]*Chess from zero: 0 of 7 steps done/);
  const path = (await get('/api/memory', 'third')).courses.find((c) => c.path);
  assert.deepEqual([path.name, path.covers.length], ['Chess from zero', 7]);
  assert.match(await told('!lesson {"ideas":["What chess is"]}'), /What chess is/);
  const { lesson: step1 } = await post('/api/lessons', { idea: path.covers[0].id, courseId: path.id }, 'third');
  assert.equal(step1.subject, 'Chess from zero');
  await until(() => existsSync(join(data, 'lessons', step1.id, 'brief.json')));
  assert.equal(JSON.parse(readFileSync(join(data, 'lessons', step1.id, 'brief.json'))).zero, true);
  assert.equal(await told('!compute {"python":"print(\\"E =\\", sqrt(16) * 2)"}'), 'E = 8.0');
  assert.match(await told('!compute {"python":"print(nope)"}'), /^Error: the program stopped: .*nope/);
});


step('every tool works, also when its call is written loosely; one that cannot be meant says what it takes', async () => {
  const use = async (name, args) => { const from = model.asked.length, events = await say(`!${name} ${typeof args === 'string' ? args : JSON.stringify(args)}`); return { events, said: model.asked.slice(from).at(-1).messages.findLast((m) => m.role === 'tool')?.content || '' }; };
  assert.match((await use('course', { name: 'Waves', covers: ["Coulomb's law", 'Gradient, divergence and curl', "Gauss's law"] })).said, /^Added Waves \[\w+\]\.\nIt covers: Electric charge and Coulomb's law, Gradient, Divergence, Curl, Gauss's law/);
  const waves = (await get('/api/memory', 'student')).courses.find((x) => x.name === 'Waves');
  // How much they study, and what their class has had, change the plan.
  const other = async (name, args, extra) => { await say(name ? `!${name} ${JSON.stringify(args)}` : 'something else', extra, 'third'); return model.asked.at(-1).messages; };
  assert.match((await other('remember', { minutes: 45, days_off: ['Sun'], covered: ['Divergence'] })).findLast((m) => m.role === 'tool').content, /^Covered in class: Divergence\..*They study 45 minutes a day, never on Sun;/);
  const told = await get('/api/memory', 'third'), known = (await get('/api/study', 'third')).ideas.find((x) => x.name === 'Divergence');
  assert.deepEqual([told.profile.minutes, told.profile.rest, known.met], [45, [0], true]);
  // A question of the tutor's is answered by the next message only where it was there to be seen.
  await other('ask_student', { question: 'Which exam?', options: ['Midterm', 'Final'] });
  assert.ok((await other(null, null, { fresh: true })).some((m) => /went on with something else instead of answering/.test(m.content)));
  assert.match((await use('exam', { action: 'create', course: waves.id })).said, /^Error: "action" is one of add, /);
  assert.match((await use('exam', { action: 'add', course: `[${waves.id}]`, date: '2999-01-10T09:00', kind: 'Final' })).said, /^Saved for Waves: final.* 2999-01-10/);
  const exam = (await get('/api/memory', 'student')).courses.find((x) => x.name === 'Waves').exams[0];
  assert.match((await use('exam', { action: 'change', exam_id: exam.id, date: '2999-01-12' })).said, /^Changed: .*2999-01-12/);
  assert.match((await use('what_next', {})).said, /Waves/);
  const set = await use('reminder', { action: 'set', text: 'Review waves', time: '2999-01-05T19:00:00', repeat: 'weekdays' }), id = /\[(\w+)\]/.exec(set.said)[1];
  assert.match((await use('reminder', { action: 'list' })).said, /Review waves.*every weekday/);
  assert.equal((await use('reminder', { action: 'cancel', reminder_id: id })).said, 'Reminder cancelled.');
  const asked = model.asked.length, round = (await use('practise', "```json\n{ideas: ['Gauss\\'s law'], count: '3', course: 'Waves',}\n```".replace(/```(?:json)?\n?|\n/g, ''))).events.find((e) => e.type === 'practice');
  assert.deepEqual([round.names, round.count, round.courseName, model.asked.length - asked], [["Gauss's law"], 3, 'Waves', 1]); // it ends the turn: one call
  assert.match((await use('look_up', { what: 'lessons', query: 'gauss' })).said, /found:\n- lesson \[/);
  assert.match((await use('look_up', { what: 'conversation', query: 'Griffiths textbook' })).said, /student: remember I use the Griffiths/);
  // The model may call for a drawing instead of writing the tag: it is the same drawing, and it is told what came of it.
  const pic = await use('draw', { lines: 'circle((0, 0), 1, "ball")\nnot_there()' });
  assert.match(pic.said, /^Drawn, and the student sees it: ball\. Left out: line 2: NameError/);
  assert.equal(pic.events.find((e) => e.name === 'draw').panels[0].shapes[0].label, 'ball');
  assert.match((await use('draw', { lines: ['not_there()'] })).said, /^Error: it drew nothing: line 1: NameError/);
  assert.ok((await use('show', { items: { type: 'course', id: waves.id } })).events.some((e) => e.type === 'cards' && e.cards[0].id === waves.id));
  assert.match((await use('exam', { action: 'remove', exam_id: exam.id })).said, /^Removed/);
  assert.match((await use('exam', { action: 'remove', exam_id: 'nope' })).said, /^Error: no exam with that id/);
  await call(`/api/memory/courses/${waves.id}`, { method: 'DELETE', who: 'student' });
});


step('a question it asks is answered by the next message', async () => {
  const ask = (await say('ask me')).find((e) => e.type === 'ask');
  assert.deepEqual(ask.options, ['Midterm', 'Final']);
  await say('Final');
  assert.match(model.asked.at(-1).messages.findLast((m) => m.role === 'tool').content, /The student answered: Final/);
});

step('an answer goes on when the connection drops: it is kept, counted, and not asked for twice; the student can stop it', async () => {
  const turns = async () => (await get('/api/account', 'third')).usage.turnsDay, before = await turns(), line = new AbortController();
  const last = () => until(async () => { const t = await get('/api/agent', 'third'); return !t.busy && t.items.slice(-2); }), steps = (item) => text(item.events).match(/One step/g).length;
  const sent = await fetch(`${base}/api/agent`, { method: 'POST', headers: { Cookie: as.third, 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'Go slowly', tz: 0 }), signal: line.signal });
  await sent.body.getReader().read();
  line.abort();
  assert.deepEqual(await say('Go slowly', {}, 'third'), [{ type: 'error', lost: true }]); // the same again joins the answer under way
  const next = say('remember tea', {}, 'third');
  await delay(50);
  assert.equal((await call('/api/agent', { method: 'POST', who: 'third', body: { message: 'And more', tz: 0 } })).status, 409); // one can wait, not a row of them
  assert.equal((await next).at(-1).type, 'done');
  const { items } = await get('/api/agent', 'third'), i = items.findIndex((x) => x.text === 'Go slowly');
  assert.deepEqual([steps(items[i + 1]), items[i + 2].text, await turns() - before], [12, 'remember tea', 2]);
  const cut = say('Go slowly now', {}, 'third');
  const sofar = model.asked.length;
  await until(async () => model.asked.length > sofar);
  await delay(150);
  await call('/api/agent/stop', { method: 'POST', who: 'third', body: {} });
  assert.equal((await cut).at(-1).type, 'done');
  const [, part] = await last();
  assert.ok(steps(part) >= 1 && steps(part) < 12); // what was said stays
  assert.equal(await turns() - before, 3); // and counts
  const both = [say('Go slowly, one', {}, 'third'), delay(60).then(() => say('Go slowly, two', {}, 'third'))];
  await delay(220);
  await call('/api/agent/stop', { method: 'POST', who: 'third', body: {} });
  assert.deepEqual([(await both[0]).at(-1).type, await both[1], (await last())[0].text], ['done', [{ type: 'error', unsent: true }], 'Go slowly, one']); // the one that waited goes back to them
});

step('beside a lesson the tutor points at the board, and checked work counts', async () => {
  const place = { lesson: { id: gauss, part: 1, t: 80, time: '1:20', screen: 'SCREEN: part 2\n- b1 [text] 1,1 9×9: V = nRT/P' } }, events = await say('why this?', { place });
  assert.deepEqual(events.filter((e) => e.type === 'tag').map((e) => e.name), ['circle', 'seek']);
  assert.ok(events.some((e) => e.flag === 'computed' && e.text === '24.02 L/mol'));
  assert.match(model.asked.at(-1).messages.at(-1).content, /THE LESSON they are in[\s\S]*## Part 1/);
  const check = await say('', { intent: 'check', place });
  assert.equal(check.find((e) => e.name === 'verdict').attrs.status, 'wrong');
  assert.ok((await get('/api/study', 'student')).slips.some((x) => x.says === 'forgot the factor 1/2'));
  assert.equal((await get(`/api/agent?lesson=${gauss}`, 'student')).items.length, 4);
  const drew = await say('draw it', { place }), pics = drew.filter((e) => e.name === 'draw');
  assert.deepEqual([pics.length, pics[0].panels[0].shapes.map((x) => x.label)], [1, ['new']]);
  assert.ok(drew.some((e) => e.text?.includes('did not come out'))); // the second one: said, not passed over
  assert.ok((await get('/api/agent', 'student')).items.at(-1).events.some((e) => e.panels)); // it is there when they come back
  // Asked for the lesson told differently, it has one made for this student alone.
  const { cards: [{ id }] } = (await say('!lesson {"change":"with a cube"}', { place }, 'third')).find((e) => e.type === 'cards');
  assert.deepEqual([(await over(id, 'third')).request, (await call(`/api/lessons/${id}`, { who: 'student' })).status], ['with a cube', 404]);
});

step('practice: a hint, a wrong try, new numbers, and what it says about the student', async () => {
  const one = (await post('/api/practice', { lesson: gauss, count: 1 }, 'student')).at(-1), q = one.questions[0];
  assert.ok(!('answer' in q) && !('explain' in q) && !('mistakes' in q));
  const answer = (body, id = q.id) => post('/api/practice/answer', { round: one.id, id, ...body }, 'student');
  assert.match((await answer({ hint: true })).hint, /F = ma/);
  assert.equal((await answer({ reply: '0.001' })).done, false);
  assert.ok((await answer({ reveal: true })).done);
  const { question } = await post('/api/practice/again', { round: one.id, id: q.id }, 'student'), [m, a] = question.text.match(/([\d.]+) (?=kg|m\/s)/g).map(Number);
  assert.equal((await answer({ reply: `${m * a} N` }, question.id)).correct, true);
  assert.equal((await post('/api/practice/answer', { round: one.id, id: q.id, reply: '1' }, 'other')).status, 404);
  // A round they leave is there when they come back, as it was, and nothing is written again. Once it is over, the next one is new.
  const practise = (more = {}) => post('/api/practice', { topic: 'Tidal force', count: 2, ...more }, 'student');
  const first = (await practise()).at(-1), reveal = (x) => post('/api/practice/answer', { round: first.id, id: x.id, reveal: true }, 'student');
  await post('/api/practice/answer', { round: first.id, id: first.questions[0].id, hint: true }, 'student'); await reveal(first.questions[0]);
  await post('/api/practice/again', { round: first.id, id: first.questions[0].id }, 'student');
  await post('/api/practice/answer', { round: first.id, id: first.questions[1].id, reply: '0.001' }, 'student');
  const written = () => model.asked.filter((x) => /level 1 of 3/.test(x.messages[1]?.content)).length, asked = written(), back = await practise(), [a1, b1] = back.map((e) => e.question);
  assert.deepEqual([back.at(-1).id, back.length, a1.text, a1.told.length, a1.done.correct, b1.text, b1.done, written()], [first.id, 3, first.questions[0].text, 1, false, first.questions[1].text, undefined, asked]);
  assert.equal(b1.tried.given, '0.001'); // a try they used is not forgotten
  assert.ok(asked > 0);
  assert.notEqual((await practise({ mode: 'exam' })).at(-1).id, first.id);
  await reveal(first.questions[1]);
  assert.notEqual((await practise()).at(-1).id, first.id);
});

step('a mock exam is spread over the course, marked at the end, and turns into what to study', async () => {
  const covers = (await post(`/api/memory/courses/${course.id}/ideas`, { names: "Coulomb's law, Gauss law\nelectric potential" }, 'student')).course.covers;
  assert.equal(covers.length, 3);
  await post(`/api/memory/courses/${course.id}/exams`, { kind: 'midterm', date: new Date(Date.now() + 6 * DAY).toISOString().slice(0, 10) }, 'student');
  const exam = (await post('/api/practice', { course: course.id, mode: 'exam', count: 3 }, 'student')).at(-1);
  assert.equal(new Set(exam.questions.map((q) => q.idea)).size, 3);
  assert.equal((await post('/api/practice/answer', { round: exam.id, id: exam.questions[0].id, reply: '1' }, 'student')).status, 400);
  assert.equal((await post('/api/agent', { message: 'help', place: { question: { round: exam.id, id: exam.questions[0].id } } }, 'student')).status, 400); // no help in an exam
  const report = await post('/api/practice/hand-in', { round: exam.id, answers: { [exam.questions[0].id]: '1' }, seconds: 20 }, 'student');
  assert.deepEqual([report.score, report.of, report.ideas.length], [0, 3, 3]);
  const study = await get('/api/study', 'student');
  assert.ok(study.days[0].steps.length && study.days.flatMap((d) => d.steps).some((s) => s.kind === 'mock') && study.ready[course.id] < 40);
  const sheet = await get(`/api/cheat/course/${course.id}`, 'student');
  assert.deepEqual([sheet.ideas.length, sheet.ideas.find((x) => x.name === "Gauss's law").formulas], [3, ['$ad - bc$']]);
});


step('limits: a used-up plan still opens what is made, and says so for the rest', async () => {
  const id = (await get('/api/account', 'other')).user.id, db = new DatabaseSync(join(data, 'app.sqlite'), { timeout: 5000 });
  for (let i = 0; i < 15; i++) db.prepare("INSERT INTO usage_events (user_id, kind, usd, at) VALUES (?, 'lesson', 0, ?)").run(id, Date.now());
  db.close();
  assert.equal((await post('/api/lessons', { topic: 'entropy' }, 'other')).status, 402);
  assert.equal((await post('/api/lessons', { topic: 'Gauss law' }, 'other')).status, 200);
});

step('the owner can look at the app as a new student and come back; nobody else has developer tools', async () => {
  assert.equal((await call('/api/dev', { who: 'student' })).status, 403);
  assert.equal((await call('/api/dev/student', { method: 'POST', body: {}, who: 'student' })).status, 403);
  assert.equal((await call('/api/dev/back', { method: 'POST', body: {}, who: 'student' })).status, 403);
  await call('/api/dev', { method: 'PATCH', body: { ahead: false } });
  assert.equal((await get('/api/dev')).ahead, false);
  await call('/api/dev', { method: 'PATCH', body: { ahead: true } });
  const cookies = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).filter((c) => !c.endsWith('='));
  as.tester = cookies(await call('/api/dev/student', { method: 'POST', body: {} })).join('; ');
  const { user } = await get('/api/account', 'tester');
  assert.equal(user.role, 'tester');
  assert.equal((await call('/api/dev', { who: 'tester' })).status, 403);
  as.returned = cookies(await call('/api/dev/back', { method: 'POST', body: {}, who: 'tester' })).join('; ');
  assert.equal((await get('/api/account', 'returned')).user.id, 'owner');
  assert.equal((await call('/api/account', { who: 'tester' })).status, 401); // it is gone, and its session with it
});

step('a student sees their courses and topics in their language, and the tutor finds them by those names', async () => {
  await call('/api/memory/courses', { method: 'POST', body: { name: 'Linear algebra' }, who: 'other' });
  await post('/api/setup/outline', { country: 'Türkiye', lang: 'tr' }, 'other');
  await call('/api/memory/profile', { method: 'PATCH', body: { language: 'tr' }, who: 'other' });
  const { courses } = await get('/api/memory', 'other'), c = courses.find((x) => x.en === 'Linear algebra');
  assert.deepEqual([c.name, c.covers.find((x) => x.en === 'Determinants').name], ['Lineer cebir', 'Determinantlar']);
  assert.ok((await get('/api/study', 'other')).ideas.some((x) => x.name === 'Determinantlar'));
  const from = model.asked.length;
  assert.deepEqual((await post('/api/setup/search', { kind: 'course', text: 'LINEER ceb', lang: 'tr' }, 'other')).names, { 'Linear algebra': 'Lineer cebir' });
  await post('/api/setup/search', { kind: 'course', text: 'lineer  ceb' }, 'student');
  assert.equal(model.asked.length, from + 1); // the same words, however they are written, are looked up once
  assert.equal((await post(`/api/memory/courses/${c.id}/met`, { ideas: c.covers.slice(0, 2).map((x) => x.id) }, 'other')).ok, true);
  assert.deepEqual((await get('/api/study', 'other')).days[0].steps.slice(0, 1).map((x) => [x.check, x.ideas.length]), [[true, 2]]);
});

step('an account goes with everything in it', async () => {
  assert.equal((await call('/api/account', { method: 'DELETE', who: 'other' })).status, 200);
  assert.equal((await call('/api/jobs', { who: 'other' })).status, 401);
  assert.equal((await call('/api/account', { method: 'DELETE' })).status, 400); // the owner stays
});

step('the first run asks who the student is, reads their syllabus and ends in a plan', async () => {
  const browser = await chromium.launch(browserOptions());
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: 'reduce', timezoneId: 'Europe/Istanbul' }), page = await ctx.newPage();
    const at = (step) => page.locator(`.onb[data-at=${step}]`).waitFor(), tap = async (text, to) => { await page.locator('.onb-opt', { hasText: text }).first().click(); await at(to); }, next = async (to) => { await page.locator('.onb-foot .btn.primary').click(); await at(to); };
    page.setDefaultTimeout(10000);
    await ctx.addCookies([{ name: 'sid', value: as.fresh.slice(4), url: base }]);
    await page.goto(`${base}/#/`);
    await at('goal'); await page.getByRole('button', { name: 'Skip' }).click(); // it can be left out
    await page.locator('.home-head h1').waitFor();
        await page.goto(`${base}/#/welcome`);
    // An answer can be typed: a choice in the student's own words, or anything where anything can be meant.
    await page.locator('.onb-box input').fill('my exams are close'); await page.keyboard.press('Enter'); await at('school');
    await tap('University', 'major');
    // One message can answer several questions: the next one asked is the first that is still open.
    await page.locator('.onb-box input').fill('medicine, 2nd year'); await page.keyboard.press('Enter'); await at('courses');
    await page.getByLabel('Understood: medicine, 2nd year.').waitFor();
    assert.match(await page.locator('.onb-note').innerText(), /You want to pass your exams\.\s*You’re at university,\s*in medicine,\s*2nd year\./);
    await page.locator('.onb-opt', { hasText: 'Calculus' }).click();
    await page.locator('.onb-foot input[type=file]').setInputFiles({ name: 'syllabus.txt', mimeType: 'text/plain', buffer: Buffer.from('PHYSIOLOGY 201\nMidterm 21 January\nWeek 1 Cell membranes\nWeek 2 Nerve signals\nWeek 3 Muscle contraction') });
    await page.getByLabel('I read Physiology: 3 topics, 1 exam date.').waitFor();
    await next('exams');
    assert.match(await page.locator('.onb-opt', { hasText: 'Physiology' }).innerText(), /January 21/);
    await page.locator('.onb-opt', { hasText: 'Calculus' }).click();
    await page.locator('.onb-cal header button').last().click(); await page.locator('.onb-cal .grid button', { hasText: /^15$/ }).click();
    await page.locator('.onb-line.dated').nth(1).waitFor();
    await next('seen');
    // Their class has covered the first two topics of physiology: those are checked, not taught from the start.
    await page.locator('.onb-opt', { hasText: 'Physiology' }).click();
    // Who is not sure asks: the tutor finds out with a question of its own, and ticks what the answer shows.
    await page.getByPlaceholder('Not sure? Ask me').fill('not sure if I had these'); await page.keyboard.press('Enter');
    await page.getByLabel('Could you say why a nerve fires?').waitFor();
    assert.match(model.asked.at(-1).messages[1].content, /ASKING: seen: How far are you in Physiology\?\nON THEIR SCREEN: Cell membranes; Nerve signals; /);
    await page.locator('.onb-answers button', { hasText: 'Yes' }).click();
    await page.getByRole('button', { name: 'I’ve covered these 2' }).click(); await page.locator('.onb-opt', { hasText: '2 of 3 topics' }).waitFor();
    await next('minutes');
    await tap('2 hours', 'plan');
    await page.locator('.onb-days li').first().waitFor();
    // What they say they do not understand is taught first, though it stays covered.
    await page.locator('.onb-box input').fill('i got lost at nerve signals'); await page.keyboard.press('Enter');
    await page.getByLabel('Understood: i got lost at nerve signals.').waitFor();
    assert.match(model.asked.at(-1).messages.at(-1).content, /^Physiology, exam 2999-01-21\. Covered: Cell membranes, Nerve signals\. Not understood: Nerve signals\. The plan teaches what is not understood first/);
    const lost = await get('/api/study', 'fresh'), nerve = lost.ideas.find((x) => x.name === 'Nerve signals');
    assert.deepEqual([nerve.met, nerve.lost, lost.days[0].steps.find((x) => x.course === nerve.courses[0]).kind], [true, true, 'lesson']);
    assert.ok((await get('/api/study', 'fresh')).days.some((d) => d.steps.some((x) => x.check && x.ideas.length === 1)));
    await page.goBack(); await at('minutes');
    const { courses, profile } = await get('/api/memory', 'fresh'), made = courses.find((c) => c.name === 'Physiology');
    assert.deepEqual([courses.length, made.covers.map((x) => x.name).join(), made.exams.map((e) => e.date), profile.minutes, profile.goal, profile.level, profile.year, profile.major, profile.onboarded], [2, 'Cell membranes,Nerve signals,muscle contraction', ['2999-01-21'], 120, 'exam', 'university', 2, 'Medicine', true]);
    assert.ok(courses.find((c) => c.name === 'Calculus').covers.length > 2); // what it covers was worked out meanwhile
    await tap('2 hours', 'plan');
    await page.getByRole('button', { name: 'Home' }).click();
    await page.locator('.path-item.now').waitFor();
    // The check they leave is the same one when they open it again.
    const cards = page.locator('.quiz-card'), check = async (again) => { await page.goto(`${base}/#/`); await page.locator('.home-head h1').waitFor(); if (again) await page.goto(again); else await page.locator('.path-item button', { hasText: /Check what you know|Cell membranes/ }).first().click(); await cards.nth(3).waitFor(); return (await cards.allInnerTexts()).map((x) => /push[\s\S]*?version \w+/.exec(x)[0]); };
    const before = await check(), there = page.url();
    for (const _ of [1, 2]) await cards.first().locator('.quiz-help .linkish').first().click();
    await cards.first().locator('.quiz-steps').waitFor();
    assert.deepEqual([await check(there), await cards.first().locator('.quiz-steps').isVisible(), await page.locator('.quiz-steps').count()], [before, true, 1]);
    // The tutor opens over the page, and knows the page and the question.
    await cards.first().getByRole('button', { name: 'Ask the tutor' }).click();
    await page.locator('.help .item', { hasText: 'Why was I wrong?' }).click();
    await page.locator('.help .msg.them', { hasText: 'You said: Why was I wrong?' }).waitFor();
    assert.match(model.asked.at(-1).messages.at(-1).content, /THE QUESTION THEY ASK ABOUT \(.+\): A crate[\s\S]*ITS SOLUTION[\s\S]* N\.\nSO FAR: it is over, and they did not get it[\s\S]*THE PAGE THEY ARE ON, "Practice"[\s\S]*Check what you know[\s\S]*\[Ask the tutor\][\s\S]*STUDENT: Why was I wrong\?$/);
    await page.locator('.help textarea').fill('and this?'); await page.locator('.help .send').click();
    await page.locator('.help .msg.them', { hasText: 'You said: and this?' }).waitFor();
    assert.match(model.asked.at(-1).messages.at(-1).content, /Still on the page "Practice", as before\.\]\nSTUDENT: and this\?$/);
    assert.match(page.url(), /#\/practice/);
    await page.locator('.help [aria-label=Close]').click();
    await page.goto(`${base}/#/`); await page.locator('.home-head h1').waitFor();
    // The setup can be done again from Settings, and left without changing anything.
    await page.getByRole('button', { name: 'Your account and settings' }).click();
    await page.getByRole('button', { name: 'Settings Brightness' }).click();
    await page.getByText('Redo the setup').click();
    await at('goal');
    await page.getByRole('button', { name: 'Close' }).click();
    await page.locator('.path-item.now').waitFor();
    assert.equal((await get('/api/memory', 'fresh')).profile.minutes, 120);
  } finally { await browser.close(); }
});

step('the app opens again from this device, and only for the student who is signed in', async () => {
  const browser = await chromium.launch(browserOptions());
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }), page = await ctx.newPage(), plan = page.locator('.home-head', { hasText: 'Calculus' });
    page.setDefaultTimeout(10000);
    const as_ = (who) => ctx.addCookies([{ name: 'sid', value: as[who].slice(4), url: base }]), kept = () => page.evaluate(() => localStorage.getItem('es-home'));
    const shell = () => page.evaluate(async () => (await (await caches.open('shell')).keys()).map((r) => r.url.slice(location.origin.length)));
    const openKept = async () => { await page.goto(`${base}/`); await plan.waitFor(); await until(async () => await kept() && (await shell()).includes('/')); };
    await as_('fresh');
    await openKept();
    // On the device: the page and its own files, and what Home shows; no answer of the API, no email.
    assert.deepEqual((await shell()).filter((u) => u !== '/' && !/^\/(js|css|engine|node_modules)\/[\w./@-]+\?v=[0-9a-f]{10}$/.test(u)), []);
    assert.ok((await shell()).some((u) => /katex\.min\.js/.test(u)) && (await shell()).some((u) => /perfect-freehand/.test(u))); // all it needs without a connection
    assert.doesNotMatch(await kept(), /test\.test/);
    // Without a connection it still opens, on Home; a page that needs more than was kept shows none of it.
    await ctx.setOffline(true);
    await page.goto(`${base}/`);
    await plan.waitFor();
    await page.getByRole('link', { name: 'Study' }).click();
    assert.equal(await page.evaluate(async () => { const { store } = await import('/js/store.js'); return store.memory || store.study || store.loaded; }), false);
    await ctx.setOffline(false);
    // Another student signed in: nothing of the first is ever drawn, and what was kept is gone.
    const { user } = await get('/api/account', 'third');
    await call('/api/memory/profile', { method: 'PATCH', body: { onboarded: true }, who: 'third' });
    await as_('third'); await ctx.addCookies([{ name: 'uid', value: user.id, url: base }]);
    await page.addInitScript(() => new MutationObserver(() => { window.leaked ||= /Calculus/.test(document.querySelector('.home-head, .side-courses')?.textContent); }).observe(document, { subtree: true, childList: true }));
    await page.goto(`${base}/`);
    await page.locator('.home-plan :is(.path-item, .list, .rest-day)').first().waitFor();
    assert.deepEqual([await page.evaluate(() => window.leaked), (await kept())?.includes('Calculus') || false], [false, false]);
    // A session that ended: one step to the sign-in page, and the device is empty.
    await as_('fresh'); await page.goto(`${base}/?in`); // the page itself says whose session it is
    await openKept();
    await ctx.clearCookies({ name: 'sid' });
    let opened = 0;
    page.on('framenavigated', () => { opened++; });
    await page.goto(`${base}/`);
    await page.locator('[data-step=start]').waitFor();
    assert.deepEqual([opened, await kept(), await shell()], [2, null, []]);
    // Signing out leaves nothing behind either.
    await as_('fresh');
    await openKept();
    await page.getByRole('button', { name: 'Your account and settings' }).click();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.locator('[data-step=start]').waitFor();
    assert.deepEqual([await kept(), await shell(), await page.evaluate(() => document.cookie)], [null, [], '']);
    as.fresh = await signIn(base, 'fresh@test.test', data);
  } finally { await browser.close(); }
});

step('every page opens on an iPad and a phone without an error, and a lesson plays, asks and lets the tutor answer', async () => {
  await call('/api/memory/profile', { method: 'PATCH', body: { level: 'university', onboarded: true }, who: 'student' });
  const browser = await chromium.launch({ ...browserOptions(), args: ['--autoplay-policy=no-user-gesture-required'] }), job = (await get('/api/jobs', 'student')).jobs[0].id;
  try {
    for (const viewport of [{ width: 1180, height: 820 }, { width: 390, height: 844 }]) {
      const ctx = await browser.newContext({ viewport, hasTouch: true }), page = await ctx.newPage(), problems = [], shown = (sign, what) => page.waitForSelector(sign, { timeout: 15000 }).catch(() => problems.push(what || `no ${sign}`));
      page.setDefaultTimeout(15000);
      await ctx.addCookies([{ name: 'sid', value: as.student.slice(4), url: base }]);
      page.on('pageerror', (e) => problems.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
      for (const [path, sign] of [['/', '.home-head h1'], ['/courses', '.page .pie'], ['/study', '.uploads'], ['/welcome', '.onb-opt'], [`/c/${course.id}`, '.topics .item'], ['/practice', '.practice-now'], [`/practice?mode=exam&course=${course.id}`, '.review-setup .opt'], ['/calendar', '.cal-cell'], ['/a', '.msg.them'], ['/memory', '.mem-sec'], [`/cheat/course/${course.id}`, '.cheat-card'], [`/u/${job}`, '.q'], [`/s/${gauss}`, '.study-card'], [`/l/${gauss}`, '.poster-play']]) {
        await page.goto(`${base}/#${path}`); await page.reload();
        await shown(sign, `${path}: no ${sign}`);
        if (!/^\/(l\/|welcome)/.test(path) && !await page.locator('.agent-foot textarea').isVisible()) problems.push(`${path}: nowhere to ask the tutor`);
        if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) problems.push(`${path} is wider than the screen (${viewport.width})`);
      }
      // An iPad has the sidebar with the courses, a phone has the tabs.
      await page.goto(`${base}/#/`); await page.locator('.home-head h1').waitFor();
      assert.deepEqual([await page.locator('.side-courses a').first().isVisible(), await page.locator('.nav .to-calendar').isVisible(), await page.locator('.topbar .account-btn').isVisible()], viewport.width > 500 ? [true, true, false] : [false, false, true]);
      await page.goto(`${base}/#/l/${gauss}`);
      // The lesson: it plays, its last part leads to the questions, and they say why.
      await page.locator('.controls .play').click(); // the card over it goes, whatever starts the lesson
      await page.locator('.poster').waitFor({ state: 'detached' });
      await shown('.film [data-id]', 'nothing on the stage');
      await page.locator('.chapter').last().click();
      await page.waitForFunction(() => document.querySelector('.chapter:last-of-type.now'));
      const bar = await page.locator('.scrub').boundingBox();
      await page.mouse.click(bar.x + bar.width - 1, bar.y + bar.height / 2);
      await page.keyboard.press('ArrowRight');
      await page.locator('.endcard .btn.primary').click();
      await page.locator('.recap .opt').first().click();
      await shown('.recap-why p');
      await page.locator('.recap-head .icon-btn').click();
      if (viewport.width > 500) { // beside it, the tutor marks what it talks about
        await page.locator('.topbar [aria-label=Tutor]').click();
        await page.locator('.tutor textarea').fill('why this?');
        await page.keyboard.press('Enter');
        await shown('.board-layer .mark', 'the tutor marked nothing');
      }
      // Ink on the board: an edit redraws only what it changed, and what stands there is what a fresh board would draw.
      assert.deepEqual(await page.evaluate(async () => {
        const { createBoard } = await import('/js/board.js'), kept = [];
        const open = (strokes) => {
          const host = document.createElement('div'); host.style.cssText = 'position:fixed;inset:0;width:960px;height:540px'; document.body.append(host);
          const board = createBoard({ host, stage: () => null, onInk: (_, list) => kept.push(list) }), { layer } = board;
          host.append(layer); layer.setPointerCapture = () => {}; board.setBoard(0); board.setInk({ 0: strokes });
          return { host, board, layer, ink: layer.firstChild };
        };
        const line = (n, y) => ({ n, tool: 'pen', color: '#ffffff', w: 3.2, pen: false, pts: [[200, y, 0.5], [400, y, 0.5], [600, y, 0.5]] });
        const { host, board, layer, ink } = open([line(1, 200), line(2, 600)]), before = ink.innerHTML, [first, second] = ink.children, { left, top } = layer.getBoundingClientRect();
        board.setTool('eraser'); board.setPrecise(true);
        for (const [type, y] of [['pointerdown', 180], ['pointermove', 220], ['pointerup', 220]]) layer.dispatchEvent(new PointerEvent(type, { pointerId: 9, pointerType: 'pen', clientX: left + 200, clientY: top + y / 2, bubbles: true }));
        const fresh = open(kept.at(-1)), out = [ink.children.length, ink.contains(first), ink.lastChild === second, ink.innerHTML === fresh.ink.innerHTML];
        board.undo(); out.push(ink.innerHTML === before);
        host.remove(); fresh.host.remove();
        return out;
      }), [3, false, true, true, true]);
      await page.goto(`${base}/#/a`);
      await page.locator('.ask textarea').fill('hello there $$\\det A = 2(4 \\cdot 1 - 1 \\cdot 2) - 1(0 \\cdot 1 - 1 \\cdot 5) + 3(0 \\cdot 2 - 4 \\cdot 5) = 4 + 5 - 60 = -51$$ and on');
      await page.locator('.ask .send').click();
      await page.waitForFunction(() => [...document.querySelectorAll('.msg.them')].some((m) => m.textContent.includes('You said: hello there')));
      assert.ok(await page.evaluate(() => [...document.querySelectorAll('.msg.them .msg-body')].at(-1).getBoundingClientRect().right <= innerWidth), 'a long formula makes the reply wider than the page');
      // An answer that streams in looks at every step as if it were rendered at once, and what already stands stays the same element.
      assert.deepEqual(await page.evaluate(async () => {
        const { createStreamRenderer } = await import('/js/reply.js');
        const text = '# Head\nSo $a^2$ is **bold**.\n\n1. First $x_1$ <b>\n2. Then $$\\frac{a}{b}$$\n   and `code`\n\n```python\nfor i in x:\n    print(i)\n\nend()\n```\nLast \\(z\\).', el = document.createElement('div'), stream = createStreamRenderer(el), wrong = [];
        let formula;
        for (let i = 1; i <= text.length; i++) {
          const whole = document.createElement('div');
          stream.flush([{ text: text.slice(0, i) }]);
          createStreamRenderer(whole).flush([{ text: text.slice(0, i) }]);
          if (!el.isEqualNode(whole)) wrong.push(i);
          formula ||= el.querySelector('li .tex');
        }
        return { wrong, kept: el.contains(formula), code: [...el.querySelectorAll('pre')].map((x) => x.textContent) };
      }), { wrong: [], kept: true, code: ['for i in x:\n    print(i)\n\nend()\n'] }, 'a reply that streams in');
      assert.deepEqual(await page.evaluate(async () => { // plain maths: an exponent without braces is one number or letter
        const { rich } = await import('/js/dom.js');
        return ['PD^kP⁻¹', 'x^2y', 'x^2-1', 'e^-x', '10^-19 C', 'x^{n+1}', 'Ca^2+', 'H2O'].map((s) => { const p = document.createElement('p'); p.append(...rich(s)); return p.innerHTML; });
      }), ['PD<sup>k</sup>P⁻¹', 'x<sup>2</sup>y', 'x<sup>2</sup>-1', 'e<sup>−x</sup>', '10<sup>−19</sup> C', 'x<sup>n+1</sup>', 'Ca<sup>2+</sup>', 'H<sub>2</sub>O']);
      // A lesson from the box opens on its page and says it is being made, or plays.
      await page.getByRole('button', { name: /make it a lesson/ }).click();
      await page.getByRole('menuitemradio').click();
      await page.locator('.ask textarea').fill(viewport.width > 500 ? 'Resonance' : 'Buoyancy');
      await page.locator('.ask .send').click();
      await page.waitForURL(/#\/l\//);
      await shown('.poster-play', 'the new lesson did not open');
      assert.deepEqual(problems, []);
      await ctx.close();
    }
  } finally { await browser.close(); }
});

step('a mock exam is as they left it when they come back, and is not handed in half empty by one tap', async () => {
  const browser = await chromium.launch(browserOptions()), idea = (await get('/api/study', 'student')).ideas[0].id;
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: 'reduce' }), page = await ctx.newPage(), open = (path) => page.evaluate((to) => { location.hash = to; }, path);
    page.setDefaultTimeout(15000);
    await ctx.addCookies([{ name: 'sid', value: as.owner.slice(4), url: base }]);
    await page.goto(`${base}/#/practice?mode=exam&ideas=${idea}`);
    await page.getByRole('button', { name: '4 questions' }).click();
    await page.getByRole('button', { name: 'Start the exam' }).click();
    const box = page.locator('.exam-bar ~ .review-cards input').first(), answered = () => page.locator('.exam-bar-left').innerText();
    await box.fill('12 N');
    await open('/study'); await page.locator('.uploads').waitFor();
    await page.reload(); await open('/practice');
    await page.getByRole('button', { name: /Go on with your mock exam/ }).click();
    assert.equal(await box.inputValue(), '12 N');
    assert.match(await answered(), /1 of 4 answered/);
    await page.getByRole('button', { name: 'Hand in' }).first().click();
    await page.getByRole('button', { name: 'Go on' }).click();
    assert.match(await answered(), /1 of 4 answered/); // still going
    await page.getByRole('button', { name: 'Hand in' }).first().click();
    await page.locator('.sheet').getByRole('button', { name: 'Hand in' }).click();
    await page.locator('.report-head').waitFor();
    await open('/study'); await page.locator('.uploads').waitFor(); await open('/practice'); await page.locator('.practice-now').waitFor();
    assert.equal(await page.getByRole('button', { name: /Go on with your mock exam/ }).count(), 0);
  } finally { await browser.close(); }
});

step('a student who is out of credits sees what Plus is, and the terms are there for everyone', async () => {
  const db = new DatabaseSync(join(data, 'app.sqlite'), { timeout: 5000 }), { user, plan } = await get('/api/account', 'student');
  for (let i = 0; i < plan.monthlyCredits; i++) db.prepare("INSERT INTO usage_events (user_id, kind, at) VALUES (?, 'lesson', ?)").run(user.id, Date.now());
  db.prepare("DELETE FROM usage_events WHERE user_id = ? AND kind = 'agent'").run(user.id);
  db.close();
  const browser = await chromium.launch(browserOptions());
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }), page = await ctx.newPage();
    page.setDefaultTimeout(10000);
    await ctx.addCookies([{ name: 'sid', value: as.student.slice(4), url: base }]);
    await page.goto(`${base}/#/a`);
    await page.getByRole('button', { name: /make it a lesson/ }).click();
    await page.getByRole('menuitemradio').click();
    await page.locator('.ask textarea').fill('Something nobody asked for before');
    await page.locator('.ask .send').click();
    assert.match(await page.locator('.plus').innerText(), /all 5 of your credits[^]*Plus is not on sale yet/);
  } finally { await browser.close(); }
  for (const p of ['terms', 'privacy', 'refunds']) { const r = await fetch(`${base}/${p}`); assert.equal(r.status, 200); assert.doesNotMatch(await r.text(), /\{\{/); }
});

step('health check works signed out, and idea-resolving routes enforce budget caps', async () => {
  const h = await fetch(`${base}/health`);
  assert.deepEqual([h.status, await h.json()], [200, { ok: true }]);
  const { course: c } = await post('/api/memory/courses', { name: 'Linear Algebra' }, 'third');
  const db = new DatabaseSync(join(data, 'app.sqlite'), { timeout: 5000 }), { user } = await get('/api/account', 'third');
  db.prepare("INSERT INTO usage_events (user_id, kind, usd, at) VALUES (?, 'agent', 10, ?)").run(user.id, Date.now());
  db.close();
  // Novel topic / course idea names require a model call and are blocked once monthly USD budget is exhausted.
  assert.equal((await post(`/api/memory/courses/${c.id}/ideas`, { names: 'Completely novel topic xyz123' }, 'third')).status, 402);
  assert.equal((await post('/api/lessons', { topic: 'Completely novel lesson xyz456' }, 'third')).status, 402);
  assert.equal((await post('/api/practice', { topic: 'Completely novel practice xyz789' }, 'third')).status, 402);
  // Already-known topics (no model call) still resolve and open existing lessons for free.
  assert.equal((await post('/api/lessons', { topic: "Gauss's law" }, 'third')).lesson.id, gauss);
});
