// How a lesson is made, with a model that answers from a script: the sketches, the work with its tools, the two readers, the handing in.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { call, startStubModel } from '../../app/stub-model.mjs';
import { briefText, knownText } from './brief.mjs';
import { makeLesson } from './make.mjs';
import { closeBrowser, openStudio } from '../stage/studio.mjs';
import { stills } from '../stage/timeline.mjs';
import { plain } from './transcript.mjs';
import { filesIn, miswritten, quizFault } from './workshop.mjs';

process.env.OPENAI_API_KEY = 'x';
const PART = `part('Doubling');\nconst f = math(tex\`\\blue{2} \\cdot 3 = 6\`, { at: [960, 400] });\nsay('Twice three is six.', { six: () => f.show() });`;
const quiz = (n = 4) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ question: `Twice ${i}?`, options: [`${2 * i}`, 'three'].sort(() => (i % 2 ? -1 : 1)), answer: i % 2, why: 'It is doubled.', part: 1 })));
const ABOUT = { title: 'Doubling', goal: 'Double any number', summary: 'Twice three.', takeaway: 'Double is twice.', formulas: ['$2x$'], needs: ['Counting'] };

/** What the maker does, step by step; what the readers say, in turn. */
function scripted(steps, checks) {
  const seen = { lesson: [], check: [], student: [], sketch: 0 };
  const reply = ({ messages, tools }) => {
    const system = String(messages[0].content);
    if (system.startsWith('You are a private teacher')) { seen.sketch++; return { text: `Idea ${seen.sketch}` }; }
    if (/Choose the one you would learn most from/.test(system)) return { text: '{"best": 2, "why": "It shows why."}' };
    if (system.startsWith('You check a lesson')) { seen.check.push(messages); return { text: JSON.stringify({ wrong: checks.shift() || [] }) }; }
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
  const dir = folder(), wrong = [{ part: 1, quote: 'six', problem: 'It is said as if it were seven.' }];
  const first = scripted([
    [['write_file', { path: 'parts/01-two.js', content: "part('Doubling');\nsay('Twice three is six.', { seven: () => {} });" }]],
    [['write_file', { path: 'parts/01-two.js', content: PART }], ['finish', ABOUT]],
    [['watch', { part: 1 }], ['review', {}], ['write_file', { path: '../out.js', content: '' }]], 'cut'], []);
  await assert.rejects(make(dir, first), /HTTP 400/);
  assert.equal(first.seen.sketch, 3);
  const said = told(first.seen.lesson.at(-1));
  assert.match(said[0], /It does not run\. parts\/01-two\.js, line 2: the cue "seven"/);
  assert.match(said[1], /^Written: parts\/01-two\.js\.\nIt runs: 0:0\d in all/);
  assert.match(said[2], /^Error: it has not been reviewed/);
  assert.match(said[3], /Part 1: 1 sentences.*image_url/);
  assert.match(said[4], /^Error: quiz\.json comes first/);
  assert.match(said[5], /^Error: the files are/);
  assert.ok(first.seen.lesson.at(-1).filter((m) => m.role === 'assistant').every((m) => m.reasoning_content === 'I think.')); // DeepSeek refuses a tool turn without it

  const second = scripted([
    [['write_file', { path: 'quiz.json', content: quiz() }], ['review', {}], ['finish', ABOUT]],
    [['review', { reply: 'It says six.' }], ['finish', ABOUT]]], [wrong, []]);
  const done = await make(dir, second);
  assert.equal(second.seen.sketch, 0); // the idea was chosen already
  assert.match(told(second.seen.lesson.at(-1)).at(-1), /^Error: the last review found something wrong/);
  assert.match(told(second.seen.lesson.at(-1)).at(-2), /THE CHECKER found 1 thing wrong[\s\S]*seven[\s\S]*THE STUDENT[\s\S]*too fast/);
  assert.equal(second.seen.student.length, 1);
  const again = second.seen.check[1].at(-1).content; // the second time only what is new
  assert.ok(!again.some((c) => c.type === 'image_url') && /No part was changed[\s\S]*It says six/.test(again[0].text));
  for (const f of ['lesson.json', 'lesson.md', 'about.json', 'voice.m4a', 'cover.jpg']) assert.ok(existsSync(join(dir, f)), f);
  const about = JSON.parse(readFileSync(join(dir, 'about.json')));
  assert.deepEqual([about.title, about.parts.length, about.quiz.length, about.dur], ['Doubling', 1, 4, done.dur]);
  assert.match(readFileSync(join(dir, 'lesson.md'), 'utf8'), /"Twice three is six\."\n {4}\+ 2 \\cdot 3 = 6/);
  assert.ok(!readFileSync(join(dir, 'session.json'), 'utf8').includes('base64'));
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
      const { lesson, error } = await studio.run(filesIn(dir));
      assert.equal(error, undefined, error?.message);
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
