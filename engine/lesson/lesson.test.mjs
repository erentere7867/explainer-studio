// How a lesson is made, with a model that answers from a script: the sketches, the work with its tools, the two readers, the handing in.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { call, startStubModel } from '../../app/stub-model.mjs';
import { work } from '../ai/agent.mjs';
import { briefText, knownText } from './brief.mjs';
import { makeLesson } from './make.mjs';
import { closeBrowser, openStudio } from '../stage/studio.mjs';
import { stills } from '../stage/timeline.mjs';
import { isThere } from './review.mjs';
import { plain } from './transcript.mjs';
import { filesIn, miswritten, openWorkshop, quizFault } from './workshop.mjs';

process.env.OPENAI_API_KEY = 'x';
const PART = `part('Doubling');\nconst f = math(tex\`\\blue{2} \\cdot 3 = 6\`, { at: [960, 400] });\nsay('Twice three is six.', { six: () => f.show() });`;
const quiz = (n = 4) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ question: `Twice ${i}?`, options: [`${2 * i}`, 'three'].sort(() => (i % 2 ? -1 : 1)), answer: i % 2, why: 'It is doubled.', part: 1 })));
const ABOUT = { title: 'Doubling', goal: 'Double any number', summary: 'Twice three.', takeaway: 'Double is twice.', formulas: ['$2x$'], needs: ['Counting'] };

/** What the maker does, step by step; what the readers say, in turn. */
function scripted(steps, checks) {
  const seen = { lesson: [], check: [], critic: [], student: [], sketch: 0 };
  const reply = ({ messages, tools }) => {
    const system = String(messages[0].content);
    if (system.startsWith('You are a private teacher')) { seen.sketch++; return { text: `Idea ${seen.sketch}` }; }
    if (/Choose the one you would learn most from/.test(system)) return { text: '{"best": 2, "why": "It shows why."}' };
    if (system.startsWith('You check a lesson')) { const quiz = /THE QUIZ AFTER IT|The quiz as it is now/.test(JSON.stringify(messages.at(-1))); if (!quiz) seen.check.push(messages); return { text: JSON.stringify({ found: (!quiz && checks.shift()) || [] }) }; }
    if (system.startsWith('You have made films')) { seen.critic.push(messages); return { text: '{"looked": [], "found": [{"at": "0:01", "quote": "Twice three", "problem": "The three is small.", "must": false}, {"at": "0:01", "quote": "Four times nine", "problem": "Never said.", "must": true}]}' }; }
    if (!tools) { seen.student.push(messages); return { text: '{"understood": "Two times.", "stuck": "", "notes": [{"part": 1, "at": "six", "what": "too fast"}]}' }; }
    seen.lesson.push(messages);
    const next = steps[seen.lesson.length - 1];
    return next === 'cut' ? { status: 400 } : { reasoning: 'I think.', tools: next.map((x, i) => call(x[0], x[1], i)) };
  };
  return { seen, reply };
}
const dirs = [], folder = () => { const d = mkdtempSync(join(tmpdir(), 'lesson-')); dirs.push(d); return d; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true })));
const make = async (dir, script, brief = { topic: 'Doubling', subject: 'Arithmetic' }) => { const m = await startStubModel({ reply: script.reply }); try { return await makeLesson({ dir, brief, model: m.model, voice: { model: 'fake' }, log: () => {} }); } finally { m.close(); } };
const told = (messages) => messages.filter((m) => m.role === 'tool').map((m) => (Array.isArray(m.content) ? m.content.map((c) => c.text || c.type).join(' ') : m.content));

test('a lesson is sketched, written, looked at, reviewed and handed in; cut short, it goes on where it was', async () => {
  const dir = folder(), wrong = [{ at: '0:01', quote: 'is six', problem: 'It is said as if it were seven.' }];
  const first = scripted([
    [['write_file', { path: 'parts/01-two.js', content: "part('Doubling');\nsay('Twice three is six.', { seven: () => {} });" }]],
    [['write_file', { path: 'parts/01-two.js', content: PART }], ['finish', ABOUT]],
    [['watch', { part: 1 }], ['review', {}], ['write_file', { path: '../out.js', content: '' }]], 'cut'], []);
  await assert.rejects(make(dir, first), /HTTP 400/);
  assert.equal(first.seen.sketch, 3);
  const said = told(first.seen.lesson.at(-1));
  assert.match(said[0], /It does not run yet:\n- parts\/01-two\.js, line 2: the cue "seven".*\n {4}say\('Twice/);
  assert.match(said[1], /^Written: parts\/01-two\.js\.\nPart 1 "Doubling" 0:0\d, 4 words; the lesson runs, 0:0\d in all/);
  assert.match(said[2], /^Error: quiz\.json: it is not written yet/);
  assert.match(said[3], /^Part 1, line by line.*"Twice three is six\.".*image_url/);
  assert.match(said[4], /^Error: quiz\.json comes first/);
  assert.match(said[5], /^Error: the files are/);
  assert.ok(first.seen.lesson.at(-1).filter((m) => m.role === 'assistant').every((m) => m.reasoning_content === 'I think.')); // DeepSeek refuses a tool turn without it

  const second = scripted([
    [['write_file', { path: 'quiz.json', content: quiz() }], ['review', {}], ['finish', ABOUT]],
    [['review', { reply: 'It says six.' }], ['finish', ABOUT]]], [wrong, []]);
  const done = await make(dir, second);
  assert.equal(second.seen.sketch, 0); // the idea was chosen already
  assert.match(told(second.seen.lesson.at(-1)).at(-1), /^Error: This is still to be put right;[^]*:\nPart 1:\n- 0:01, "is six": It is said as if it were seven\./);
  assert.match(told(second.seen.lesson.at(-1)).at(-2), /^TO BE PUT RIGHT\nPart 1:\n- 0:01, "is six": It is said as if it were seven\.\n\nWHAT WOULD MAKE IT BETTER\nPart 1:\n- 0:01, "Twice three": The three is small\.\n\nTHE STUDENT[\s\S]*too fast/); // what stands nowhere in the lesson was let go
  assert.equal(second.seen.student.length, 1);
  assert.match(second.seen.check[1].at(-1).content[0].text, /^PART 1 AS IT IS NOW[\s\S]*THE MAKER SAYS about what was reported: It says six/);
  for (const f of ['lesson.json', 'lesson.md', 'about.json', 'voice.m4a', 'cover.jpg']) assert.ok(existsSync(join(dir, f)), f);
  const about = JSON.parse(readFileSync(join(dir, 'about.json')));
  assert.deepEqual([about.title, about.parts.length, about.quiz.length, about.dur], ['Doubling', 1, 4, done.dur]);
  assert.match(readFileSync(join(dir, 'lesson.md'), 'utf8'), /"Twice three is six\."\n {4}\+ 2 \\cdot 3 = 6/);
  assert.ok(!readFileSync(join(dir, 'session.json'), 'utf8').includes('base64'));
});

test('tools that stand by themselves run side by side, one that does not waits for them, and a broken tool is not blamed on the work', async () => {
  const log = [], tool = (name, apart, ms) => ({ name, apart, run: async () => { log.push(`${name} begins`); await new Promise((ok) => setTimeout(ok, ms)); log.push(`${name} ends`); if (name === 'c') throw new Error('RangeError in our own code'); return name === 'd' ? { content: 'd', done: true } : name; } });
  let messages = [{ role: 'user', content: 'Go.' }];
  const m = await startStubModel({ reply: () => ({ reasoning: 'x', tools: ['a', 'b', 'c', 'd'].map((n, i) => call(n, {}, i)) }) });
  try { await work({ model: m.model, system: 'x', stage: 'x', messages, tools: [tool('a', true, 40), tool('b', true, 10), tool('c', true, 20), tool('d', false, 1)] }); } finally { m.close(); }
  assert.deepEqual(log, ['a begins', 'b begins', 'c begins', 'b ends', 'c ends', 'a ends', 'd begins', 'd ends']);
  const said = messages.filter((x) => x.role === 'tool').map((x) => x.content);
  assert.deepEqual([said[0], said[1], said[3]], ['a', 'b', 'd']); assert.match(said[2], /^Error: this tool itself is broken\. It is not a mistake in your work/);
});

test('a model that thought until it had no room to answer is told so, and what that cost is counted', async () => {
  let n = 0; const steps = [], messages = [{ role: 'user', content: 'Go.' }], m = await startStubModel({ reply: () => (n++ ? { text: 'Decided.' } : { reasoning: 'on and on: it is 7', finish: 'length' }) });
  try {
    assert.equal((await work({ model: m.model, system: 'x', stage: 'x', messages, tools: [], onStep: (s) => steps.push(s) })).text, 'Decided.');
  } finally { m.close(); }
  assert.match(messages[1].content, /My thoughts so far[^]*it is 7$/); assert.match(messages[2].content, /no room left for an answer/); assert.ok(steps.length === 2 && steps[0].usage.input > 0);
  const half = [{ role: 'user', content: 'Go.' }], other = await startStubModel({ reply: ({ messages: seen, max_tokens }) => { assert.equal(max_tokens, 40960); return seen.at(-1).role === 'tool' ? { text: 'Done.' } : { finish: 'length', tools: [call('a', {}), { ...call('a', {}, 1), function: { name: 'a', arguments: '{"path": "par' } }] }; } });
  try { await work({ model: other.model, system: 'x', stage: 'x', messages: half, tools: [{ name: 'a', run: () => 'a' }] }); } finally { other.close(); }
  assert.deepEqual(half.filter((x) => x.role === 'tool').map((x) => x.content.split(' and ')[0]), ['a', 'Error: your message was too long']);
});

test('what is written in one go is run once; only a part that looks or sounds different is gone through again, and finishing waits for all of it', async () => {
  const dir = folder(), studio = await openStudio(), asked = []; let runs = 0, wrong = { 2: 'Part 2:\n- it is wrong' };
  const move = (n) => `part('P${n}'); const b = rect(200, 200, { at: [600, 400] }); say('It stands here.', () => b.show()); say('Now it goes.', () => over(2, (t) => b.move({ dx: 300 * t })));`;
  try {
    const shop = openWorkshop({ dir, studio: { ...studio, run: (f) => { runs++; return studio.run(f); } }, reviewer: { plan: async (notes) => (/two/.test(notes) ? '' : '- part 1, "one": nothing happens there'), review: async (r) => { asked.push([r.parts.map((p) => p.n), Boolean(r.quiz), Boolean(r.whole), r.parts[0]?.film.map((c) => c.type === 'text' ? c.text : '#')]); return { report: 'x', wrong }; } }, publish: async () => ({ dur: 1 }) });
    const use = (name, args = {}) => shop.tools.find((t) => t.name === name).run(args).catch((e) => `Error: ${e.message}`);
    assert.match(await use('write_file', { path: 'notes.md', content: 'one' }), /A TEACHER[^]*nothing happens there[^]*Plan it again by that/); assert.equal(shop.planned(), false);
    assert.match(await use('write_file', { path: 'notes.md', content: 'two' }), /would teach it like that/); assert.equal(shop.planned(), true);
    const write = (n, code) => use('write_file', { path: `parts/0${n}-p.js`, content: code });
    await Promise.all([1, 2, 3].map((n) => write(n, move(n))).concat(use('write_file', { path: 'quiz.json', content: quiz() })));
    assert.equal(runs, 1);
    await use('review');
    assert.deepEqual(asked[0].slice(0, 3), [[1, 2, 3], true, true]);
    assert.match(asked[0][3].join(' '), /^0:00 "It stands here\." and at its end, 0:\d\d: # From 0:0\d to 0:0\d this moves, from left to right: # 0:0\d "Now it goes\." and at its end, 0:0\d: #$/);
    assert.match(await use('finish', ABOUT), /This is still to be put right;[^]*Part 2:\n- it is wrong$/);
    assert.match(await use('review'), /^Nothing changed since[^]*Part 2:\n- it is wrong$/);
    wrong = {}; await Promise.all([write(1, `${move(1)} say('And one more sentence, so that all the rest comes later.');`), write(2, move(2).replace('300', '500'))]);
    assert.match(await use('finish', ABOUT), /not reviewed as it is now: part 1, part 2$/);
    await use('review');
    assert.deepEqual(asked[1].slice(0, 3), [[1, 2], false, false]);
    const said = await use('edit_file', { path: 'parts', edits: [{ old: 'It stands here', new: 'Here it stands' }, { old: '{ at: [600, 400] }', new: "{ at: [600, 400], color: 'line' }" }] });
    assert.match(said, /^Changed: parts\/01-p\.js, parts\/02-p\.js, parts\/03-p\.js\.\nIt does not run yet:(?:\n- parts\/0\d-p\.js, line 1: "line" is not a colour here.*\n.*){3}\n1 "P1" 0:0\d/);
    assert.match(await use('edit_file', { path: 'parts', old: 'nowhere', new: 'x' }), /stands in no part; nothing was changed/);
    await use('edit_file', { path: 'parts/02-p.js', old: "say('Now it goes.'", new: "wait(700); say('Now it goes.'" });
    assert.match(await use('review'), /^Error: It does not run yet/); await use('edit_file', { path: 'parts', old: ", color: 'line'", new: '' });
    assert.match(await use('review'), /^Error: first put this right[^]*the lesson is 11:\d\d long, and students leave after 10 minutes/);
    await use('edit_file', { path: 'parts', edits: [{ old: 'wait(700); ', new: '' }, { old: 'Here it stands', new: 'It stands here' }] });
    assert.equal((await use('review')).trim(), 'Nothing changed since it was last gone through.');
    await use('edit_file', { path: 'parts/03-p.js', old: 'b.show()', new: "{ b.show(); text('one two', { at: [600, 200] }).show(); text('three', { at: [600, 210] }).show(); }" });
    assert.match(await use('review'), /^Error: first put this right[^]*part 3, 0:\d\d: "one two" and "three" touch/);
    await use('edit_file', { path: 'parts/03-p.js', old: "{ b.show(); text('one two', { at: [600, 200] }).show(); text('three', { at: [600, 210] }).show(); }", new: 'b.show()' });
    assert.match((await use('finish', ABOUT)).content || await use('finish', ABOUT), /^Handed in|still places/);
  } finally { await studio.close(); await closeBrowser(); }
});

test('a student\'s own version starts from the lesson that is there, and a problem from its text', async () => {
  const dir = folder();
  mkdirSync(join(dir, 'parts')); writeFileSync(join(dir, 'parts', '01-two.js'), PART); writeFileSync(join(dir, 'quiz.json'), quiz());
  const script = scripted([[['edit_file', { path: 'parts/01-two.js', old: 'Twice three', new: 'Three and three' }], ['edit_file', { path: 'parts/01-two.js', old: 'not there', new: '' }], ['review', {}], ['finish', ABOUT]]], []);
  await make(dir, script, { topic: 'Doubling', request: 'slower' });
  const [, start] = script.seen.lesson[0];
  assert.match(start.content[0].text, /THEIR OWN VERSION[\s\S]*"slower"[\s\S]*It runs/);
  assert.equal(script.seen.sketch, 0);
  assert.match(readFileSync(join(dir, 'lesson.md'), 'utf8'), /Three and three/);
  assert.match(briefText({ topic: 'x', zero: true }), /START FROM ZERO/);
  assert.match(knownText({ zero: true, subject: 'Chess from zero', lessons: [{ name: 'x', here: true }] }), /^nothing at all/);
  assert.match(briefText({ topic: 'x', question: { text: 'What is 2 + 2?', options: ['4', '5'], key: 'A' } }), /What is 2 \+ 2\?\nOptions: A\) 4[\s\S]*key says: A/);
});

test('the examples the maker learns from are what is asked of it', async () => {
  const studio = await openStudio();
  try {
    for (const name of ['determinants', 'two-blocks']) {
      const dir = join(dirs.at(-1), name); cpSync(new URL(`./examples/${name}`, import.meta.url), join(dir, 'parts'), { recursive: true });
      const { lesson, errors } = await studio.run(filesIn(dir));
      assert.deepEqual(errors, []);
      assert.deepEqual([(await studio.inspect(lesson)).problems, stills(lesson, 13)], [[], []], name);
    }
  } finally { await studio.close(); await closeBrowser(); }
});

test('a quiz that would not work says so; what is on the stage reads as plain TeX', () => {
  const list = JSON.parse(quiz()), but = (x) => quizFault(JSON.stringify([{ ...list[0], ...x }, ...list.slice(1)]), 1);
  assert.equal(quizFault(quiz(), 1), '');
  const long = list.map((q) => ({ ...q, options: q.options.map((o, i) => (i === q.answer ? `${o}, because that is what the lesson showed in its second part` : o)) }));
  assert.match(quizFault(JSON.stringify(long), 1), /the right answer is far longer than the others/);
  const wrote = (...said) => miswritten({ things: said.map((x, i) => ({ kind: 'text', said: x, b: i })) }).map((x) => x.t);
  assert.deepEqual(wrote('3^{10} = 59049', '(-1)^3 = -1', 'lambda = 1, twice', 'two arrows, one line', 'f = lambda x: x', 'area $3^{10}$', '2 + 2 = 5'), [0, 1, 2, 6]);
  assert.match(quizFault('[', 1), /not JSON/); assert.match(quizFault(quiz(2), 1), /4 to 8/); assert.match(but({ answer: 5 }), /index of the right option/); assert.match(but({ part: 3 }), /"part"/); assert.match(but({ options: ['a', 'a'] }), /the same/);
  assert.equal(plain('\\orange{S}\\blue{\\mathbf{v}} =  \\green{\\lambda}\\orange{I}'), 'S\\mathbf{v} = \\lambda I');
});

test('a finding counts when what it quotes stands in the lesson, copied from the picture or from the code', () => {
  const lesson = '[4:07] "So v is minus 1, 1."\n    + T-2I=\\begin{bmatrix}1&1\\\\0&0\\end{bmatrix}:\\; \\lambda \\Rightarrow v=(-1,1) ┃ A = [2 3; 3 2] ┃ 3^{10} \\to \\mathbf{x}\n    ~ P D P^{-1} = ┃ [2 1; 1 2] → [2 -1; -1 2] ┃ \\ne S';
  for (const quote of ['T−2I = [1 1; 0 0]', 'λ ⇒ v = (−1, 1)', 'So v is … 1, 1.', '\\begin{bmatrix}2&3\\\\3&2\\end{bmatrix}', '3¹⁰ → x', 'PDP⁻¹ = [2 −1; −1 2] ≠ S', undefined]) assert.ok(isThere(quote, lesson), quote);
  for (const quote of ['T-2I=\\begin{bmatrix}1&0\\\\0&0\\end{bmatrix}', 'So w is minus 1', 'PDP^{-1} = [2 1; 1 3]']) assert.ok(!isThere(quote, lesson), quote);
});
