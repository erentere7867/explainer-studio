// npm test: the plan harness must accept the reference plan, refuse the typical mistakes of a cheap model with a
// useful message, and draw every component's catalogue example.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPart, buildSegment, joinSegments } from '../build.mjs';
import { evalExpr as sharedEvalExpr, exprNames as sharedExprNames, parseExpr as sharedParseExpr } from '../shared/expr.mjs';
import { inUnit } from '../shared/units.mjs';
import {
  cleanQuestionText, normalizeQuestion, optionValue, parseOptionQuantity, plainMath,
  questionFingerprint, questionNumberOf as sharedQuestionNumberOf, readingFields, sameQuestion, sameQuestionText, solutionKey,
} from '../shared/question.mjs';
import { COMPONENTS, composeFigure, evalExpr } from './components.mjs';
import { compilePlan } from './compile.mjs';
import { effectiveStyle, fullSchema } from './schema.mjs';
import { tex, words } from '../dsl.mjs';
import { escapeHtml, escapeInlineJson } from '../shared/text.mjs';
import { partId, resolveSettings, settingsFor } from '../settings.mjs';
import { boardStrings, checkBoardNumbers, knownValues, matchNumber, numbersIn } from './numbers.mjs';
import { boardTex, closeLists, degradeBoard, findPhrase, normalize, resolveInlineCalc, settleBoard, spokenFormula } from './fix.mjs';
import { STAGE_DIRECTION, lessonContext, validateBoard, validatePlan } from './validate.mjs';
import { BOARD_SYSTEM, SHARED_CORE_SYSTEM, factTable, plannerSystem } from '../ai/prompts.mjs';
import { prepareBoard } from './fix.mjs';
import { CHANGE_SYSTEM } from '../ai/change.mjs';
import { answerBoard, questionBoard, synthesizeReading, topicBoard } from '../ai/question-board.mjs';

const checkNumbers = (plan) => {
  const { values, errors } = knownValues(plan);
  let checked = 0;
  plan.boards.forEach((board, bi) => {
    const r = checkBoardNumbers(board, bi, values);
    errors.push(...r.errors); checked += r.checked;
  });
  return { errors, checked, values: values.length };
};

const questionBoardOf = (t) => topicBoard(t).board;

const ref = JSON.parse(readFileSync(new URL('../../lessons/kim101e-plan/q01.json', import.meta.url), 'utf8'));
let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok ${n} ${name}`); };

test('reference plan is valid and compiles', () => {
  const r = validatePlan(ref);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
  const { part } = compilePlan(ref);
  assert.equal(part.scenes.length, ref.boards.length);
});

test('compiled boards: eight options keep their letters, molecule JSON keeps apostrophes inside its attribute', () => {
  const plan = structuredClone(ref);
  const items = ['1', '2', '3', '4', '5', '6', '7', '8'];
  plan.boards[0].beats[0].show.push({ type: 'options', id: 'opts', items },
    { type: 'molecule', id: 'mol', atoms: [{ el: 'O', p: [0, 0, 0], label: "water's oxygen" }] });
  const { part } = compilePlan(plan);
  const html = part.scenes[0].beats[0].items.find((x) => x.id === 'p0_opts').html;
  assert.match(html, /id="p0_opts-H"/);
  const mol = part.scenes[0].beats[0].items.find((x) => x.id === 'p0_mol').html;
  assert.match(mol, /water&#39;s oxygen/);
  assert.doesNotMatch(mol, /water's oxygen/);
});

test('exported schema is current', () => {
  const file = JSON.parse(readFileSync(new URL('./plan.schema.json', import.meta.url), 'utf8'));
  assert.deepEqual(file, JSON.parse(JSON.stringify(fullSchema())), 'run: node engine/plan/schema.mjs');
});

test('numbers inside question givens do not count as read-aloud answer options', () => {
  const plan = structuredClone(ref);
  plan.source = { options: ['4 L', '12 L', '1 L'] };
  plan.boards[0].beats[0].say = 'Use 4.12 kilojoules and 101 pascals.';
  assert.ok(!validateBoard(plan, 0).errors.some((e) => /reads the answer options aloud/.test(e.message)));
  plan.boards[0].beats[0].say = 'Pick four liters: 4 liters, 12 liters, or 1 liter.';
  assert.ok(validateBoard(plan, 0).errors.some((e) => /reads the answer options aloud/.test(e.message)));
});

test('shared digit across fractional/signed options does not trigger read-aloud check', () => {
  const plan = structuredClone(ref);
  plan.source = {
    text: '$\\lim_{x\\to\\infty}[x^2(\\ln(x+1)-\\ln(x-\\frac{1}{x}))]=?$',
    options: ['$-1$', '$-\\frac{1}{2}$', '$\\frac{1}{2}$', '$1$', '$\\infty$'],
  };
  plan.boards[0].beats[0].say = 'Question 11. The limit as x approaches infinity of x squared times the natural log of x plus 1 minus the natural log of x minus 1 over x equals what?';
  assert.ok(!validateBoard(plan, 0).errors.some((e) => /reads the answer options aloud/.test(e.message)));
  plan.boards[0].beats[0].say = 'The options are minus 1, minus one half, one half, 1, or infinity.';
  assert.ok(validateBoard(plan, 0).errors.some((e) => /reads the answer options aloud/.test(e.message)));
});

/** Breaks a copy of the reference plan and expects an error whose text matches `expect`. */
const refuses = (name, mutate, expect) => test(`refuses: ${name}`, () => {
  const plan = structuredClone(ref);
  mutate(plan);
  const r = validatePlan(plan);
  assert.equal(r.ok, false, `${name} was accepted`);
  const text = r.errors.map((e) => `${e.path}: ${e.message} ${e.fix || ''}`).join('\n');
  assert.match(text, expect);
});
refuses('cue phrase not in the narration', (p) => { p.boards[1].beats[1].cues[3].at = 'air pushes'; }, /"air pushes" is not in this beat's narration/);
refuses('unknown component part', (p) => { p.boards[1].beats[2].cues[0].target = 'cyl.volume'; }, /has no part "volume".*its parts: cylinder/s);
refuses('extra component cue path', (p) => {
  p.boards[1].beats[2].cues[0].target = 'cyl.expansion.extra';
}, /invalid cue target "cyl\.expansion\.extra"/);
refuses('symbols in the narration', (p) => { p.boards[4].beats[1].say = 'C is 4.12 kJ K⁻¹.'; }, /"⁻" outside \[\[shown\|spoken\]\]/);
refuses('markup in the narration', (p) => { p.boards[4].beats[1].say = 'C is $4.12$ kilojoules.'; }, /board markup/);
refuses('stage direction in the narration', (p) => { p.boards[0].beats[0].say = 'Say warmly: ' + p.boards[0].beats[0].say; }, /stage direction/);
refuses('broken TeX', (p) => { p.boards[4].beats[1].show[0].tex = '\\frac{1}{2'; }, /TeX error/);
refuses('colour outside the key', (p) => { delete p.colors.purple; }, /colour "purple", which the colour key does not define/);
refuses('answer cue disagrees with the key', (p) => { p.boards[9].beats[0].cues[0].target = 'c.D'; }, /picks D but answer.option is E/);
refuses('boards out of order', (p) => { const [b] = p.boards.splice(11, 1); p.boards.splice(2, 0, b); }, /cannot come after/);
refuses('too few pauses', (p) => { for (const b of p.boards) for (const k of b.beats) delete k.pause; }, /0 pauses/);
refuses('pause on the last beat', (p) => { p.boards.at(-1).beats.at(-1).pause = 5; }, /nothing reveals/);
refuses('key sentence never repeated', (p) => { p.key_sentence = 'Something never said.'; }, /key sentence is said word for word 0/);
refuses('unknown field', (p) => { p.boards[0].beats[0].show[1].letters = 'ABCDE'; }, /unknown field "letters"/);
refuses('component without its required parameter', (p) => { delete p.boards[8].beats[0].show[1].shapes; }, /missing the required field "shapes"/);
refuses('cue at another board', (p) => { p.boards[3].beats[0].cues[0].target = 'cyl.heat'; }, /no block, component .* "cyl" on this board/);

// The gold lesson with the facts its solver computes (engine/ai/fixtures/q01-2026-solver.py).
const withFacts = () => {
  const plan = structuredClone(ref);
  plan.facts = JSON.parse(readFileSync(new URL('../ai/fixtures/q01-2026-facts.json', import.meta.url), 'utf8')).facts;
  plan.source = { text: 'A reaction occurs in a bomb calorimeter with a heat capacity of 4.12 kJ K^-1, resulting in an observed temperature increase of 18 °C. The identical reaction is then performed in an expandable container under constant pressure of 1 atm, releasing 72.16 kJ of heat to the surroundings. Calculate the volume expansion in the cylinder.',
    options: ['48.35 L', '12.01 L', '6.18 L', '24.13 L', '19.74 L'], constants: '1 atm = 101325 Pa' };
  return plan;
};
test('live rebuild accepts provenance warnings but still rejects broken cues', () => {
  const plan = withFacts();
  plan.boards[4].beats[4].show[0].tex = 'q = 74.61';
  assert.throws(() => compilePlan(plan), /74\.61 is not a computed value/);
  const { part, report } = compilePlan(plan, { live: true });
  assert.equal(part.scenes.length, plan.boards.length);
  assert.ok(report.warnings.some((w) => /74\.61 is not a computed value/.test(w.message)));
  plan.boards[1].beats[2].cues[0].target = 'missing.expansion';
  assert.throws(() => compilePlan(plan, { live: true }), /with id "missing"/);
});
test('number check: every number of the gold lesson traces to a fact or the question', () => {
  const r = checkNumbers(withFacts());
  assert.equal(r.errors.length, 0, JSON.stringify(r.errors, null, 1));
  assert.ok(r.checked > 100);
  assert.equal(validatePlan(withFacts()).ok, true);
});
test('number check: catches typed numbers, accepts derived ones', () => {
  const plan = withFacts();
  plan.boards[4].beats[4].show[0].tex = 'q = 74.61\\ \\text{kJ}'; // digits swapped on the board
  plan.boards[8].beats[2].say = plan.boards[8].beats[2].say.replace('19.74', '19.47'); // and in the narration
  const r = checkNumbers(plan);
  assert.deepEqual(r.errors.map((e) => e.message), ['74.61 is not a computed value', '19.47 is not a computed value']);
  assert.match(r.errors[0].fix, /nearest known value is q_bomb = 74.16/);
  plan.boards[4].beats[4].show[0].tex = 'q = 3.591';
  plan.boards[8].beats[2].say = plan.boards[8].beats[2].say.replace('19.47', '19.74');
  assert.equal(checkNumbers(plan).errors.length, 1);
  plan.derived = [{ name: 'parts', expr: '1 + 2.591' }];
  assert.equal(checkNumbers(plan).errors.length, 0);
  plan.derived = [{ name: 'parts', expr: '1 + nonsense' }];
  assert.match(checkNumbers(plan).errors[0].message, /unknown name/);
});
test('number check: a board may bring its own derived values; they count for the whole lesson', () => {
  const plan = withFacts();
  plan.boards[4].beats[4].show[0].tex = 'q = 3.591'; // a number the facts do not have
  const ctx = () => lessonContext(plan);
  assert.match(validateBoard(plan, 4, ctx()).errors[0].fix, /this board's "derived"/);
  plan.boards[4].derived = [{ name: 'parts', expr: '1 + 2.591' }];
  assert.deepEqual(validateBoard(plan, 4, ctx()).errors, []);
  plan.boards[6].beats[0].say += ' That is 3.591 parts.'; // a later board shows the same value
  assert.deepEqual(validateBoard(plan, 6, ctx()).errors.filter((e) => /3\.591/.test(e.message)), []);
  assert.deepEqual(validatePlan(plan).errors.filter((e) => /3\.591/.test(e.message)), []);
  // A broken entry is the board's error (so that board alone is repaired), not the lesson's.
  plan.boards[4].derived = [{ name: 'parts', expr: '1 + nonsense' }];
  const r = validateBoard(plan, 4, ctx());
  assert.equal(r.errors[0].path, 'boards[4].derived[0] (parts)');
  assert.match(r.errors[0].message, /unknown name/);
  assert.deepEqual(knownValues(plan).errors, []);
});
test('stage directions: an instruction to the voice is refused, a sentence to the student is not', () => {
  for (const t of ['Say warmly: hello.', 'Read slowly and clearly: the question.', 'Speak in a calm voice: now.']) assert.ok(STAGE_DIRECTION.test(t), t);
  for (const t of ['Read the coefficients aloud: two permanganate for five.', 'Say it with me: heat in, work out.', 'Speaking of energy: it is kept.']) {
    assert.ok(!STAGE_DIRECTION.test(t), t);
  }
});
test('number check: distractors trace only inside their options block; quantitative component parameters are checked', () => {
  const plan = withFacts();
  plan.boards[8].beats[2].say += ' The wrong option was 48.35 litres.';
  assert.ok(checkNumbers(plan).errors.some((e) => /48\.35 is not a computed value/.test(e.message)));
  const board = { role: 'step', beats: [{ say: 'Look.', show: [
    { type: 'bars', id: 'bars', rows: [{ label: 'x', segments: [{ value: 74.61, label: 'heat' }] }] },
    { type: 'graph', id: 'g', x: [0, 10], y: [0, 10], points: [{ id: 'p', x: 4.2, y: 5.1, label: 'point' }] },
    { type: 'number_line', id: 'nl', min: 0, max: 10, step: 1, points: [{ id: 'a', value: 7.7, label: 'mark' }] }] }] };
  const errors = checkBoardNumbers(board, 0, [{ name: 'q', value: 74.16 }]).errors.map((e) => e.message);
  for (const t of ['74.61', '4.2', '5.1', '7.7']) assert.ok(errors.includes(`${t} is not a computed value`), `${t}: ${errors.join('; ')}`);
});
// The compact explain and quick examples are valid, traced and well within their word budgets.
const example = (style) => {
  const plan = withFacts();
  const ex = JSON.parse(readFileSync(new URL(`../ai/examples/compact-${style}.json`, import.meta.url), 'utf8'));
  const out = { ...ex, facts: plan.facts, source: plan.source };
  for (const b of out.boards) prepareBoard(out, b);
  return out;
};
test('explain and quick examples: valid, every number traced, within their word budgets', () => {
  for (const style of ['explain', 'quick']) {
    const r = validatePlan(example(style));
    assert.equal(r.ok, true, `${style}: ${JSON.stringify(r.errors, null, 1)}`);
    const otherWarnings = r.warnings.filter((w) => !/spoken words/.test(w.message));
    assert.equal(otherWarnings.length, 0, `${style}: ${JSON.stringify(otherWarnings, null, 1)}`);
    assert.ok(r.stats.words > 0 && r.stats.words <= { explain: 780, quick: 450 }[style], `${style}: ${r.stats.words} words`);
  }
});
test('types are enforced: quick has no pauses, a word budget, at most 3 steps', () => {
  const quick = example('quick');
  quick.boards[2].beats[0].pause = 5;
  assert.match(validatePlan(quick).errors.map((e) => e.message).join('\n'), /1 pauses; the Quick solve style uses 0–0/);
  const long = example('quick');
  long.boards[2].beats[0].say += ' This sentence repeats things the board already shows, again and again.'.repeat(35);
  assert.match(validatePlan(long).errors.map((e) => e.message).join('\n'), /spoken words .* allows about 220–450/);
  const steps = example('quick');
  steps.boards.splice(3, 0, ...[0, 1, 2].map(() => structuredClone(steps.boards[2])));
  assert.match(validatePlan(steps).errors.map((e) => e.message).join('\n'), /4 "step" boards; the Quick solve style allows at most 3/);
});
test('settings: defaults, lesson, command line, output folder, bad values', () => {
  const lesson = { voice: { model: 'gemini-3.8-flash-lite-tts', name: 'Charon', style: 'warm, patient teacher' } };
  const d = resolveSettings(lesson);
  assert.equal(d.values.explanation, 'teach');
  assert.equal(d.voice.name, 'Charon');
  assert.equal(d.suffix, '');
  assert.deepEqual(d.pace, { sentence: 0.5, comma: 0.3, other: 0.2, tempo: 1.1 });
  const o = resolveSettings(lesson, { voice: 'Kore', speed: '1', gaps: 'natural', tone: 'lively' });
  assert.equal(o.suffix, '-kore-tone-lively-x1-gaps-natural');
  assert.match(o.voice.style, /lively teacher/);
  assert.equal(o.pace, false); // natural silences at normal speed: the narration as generated
  assert.equal(resolveSettings(lesson, { gaps: 'natural', speed: '1' }).pace, false);
  assert.throws(() => resolveSettings(lesson, { speed: '2' }), /outside 0.9–1.25/);
  assert.throws(() => resolveSettings(lesson, { explanation: 'lecture' }), /not one of teach, explain, quick/);
  assert.throws(() => resolveSettings(lesson, { colour: 'red' }), /unknown setting/);
  assert.equal(partId('q01', 'teach'), 'q01');
  assert.equal(partId('q01', 'quick'), 'q01-quick');
});
test('number reading: separators, spoken thousands, formulas and exponents', () => {
  assert.deepEqual(numbersIn('101\\,325 Pa and 6.626\\times10^{-34}'), ['101325', '6.626e-34']);
  assert.deepEqual(numbersIn('101 thousand 325 pascals', { spoken: true }), ['101325']);
  assert.deepEqual(numbersIn('$\\ce{C4H10}$ and CO2 from 2.5 g'), ['2.5']);
});
test('number reading: signs are part of the value, binary subtraction is not a sign', () => {
  assert.deepEqual(numbersIn('x = -2; is -2; x-2; 5-2; 5 - 2'), ['-2', '-2', '2', '5', '2', '5', '2']);
  assert.deepEqual(numbersIn('Delta U is minus 45.00; five minus 2 is subtraction.', { spoken: true }), ['-45.00', '2']);
  const v = [{ name: 'dU', value: -45 }];
  assert.ok(matchNumber('-45.00', v).ok);
  assert.ok(!matchNumber('45.00', v).ok);
});

test('every component draws its example, with unique part names', () => {
  for (const [name, c] of Object.entries(COMPONENTS)) {
    const r = c.render(c.example);
    assert.ok(r.w > 0 && r.h > 0 && r.parts.length, name);
    assert.equal(new Set(r.parts.map(([k]) => k)).size, r.parts.length, `${name}: duplicate part names`);
    const f = composeFigure([{ component: name, id: 'x', params: c.example }], new Set());
    assert.ok(!/NaN|undefined/.test(f.inner), `${name}: NaN or undefined in the drawing`);
  }
});

test('universal components: their own checks, and drawn numbers traced', () => {
  const plan = structuredClone(ref);
  plan.facts = { c: { value: 0.1 }, v: { value: 25 } };
  plan.source = { text: 'Titrate 25 mL of 0.1 M acetic acid with 0.1 M NaOH.', options: [] };
  const step = plan.boards.findIndex((b) => b.role === 'step');
  plan.boards[step].beats[0].show = [{ type: 'number_line', id: 'nl', min: 0, max: 30, step: 5, points: [{ id: 'eq', value: 25, label: '25 mL' }] }];
  let r = validatePlan(plan);
  assert.ok(!r.errors.some((e) => /nl|number_line/.test(e.path)), JSON.stringify(r.errors.filter((e) => /number_line/.test(e.path))));
  plan.boards[step].beats[0].show[0].points[0].value = 27.3; // a typed number in a drawing
  r = validatePlan(plan);
  assert.ok(r.errors.some((e) => /number_line/.test(e.path) && /27\.3 is not a computed value/.test(e.message)));
  plan.boards[step].beats[0].show = [
    { type: 'diagram', id: 'dg', nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], arrows: [{ from: 'a', to: 'missing' }] },
    { type: 'number_line', id: 'nl2', min: 0, max: 10, step: 1, points: [{ id: 'out', value: 15 }] },
  ];
  r = validatePlan(plan);
  assert.ok(r.errors.some((e) => /names the node "missing"/.test(e.message)));
  assert.ok(r.errors.some((e) => /values outside min–max/.test(e.message)));
});

test('expression evaluator', () => {
  assert.equal(evalExpr('x^2 - 2*x - 3', 3), 0);
  assert.equal(evalExpr('2(x+1)', 1), 4);
  assert.ok(Math.abs(evalExpr('sin(pi/2) + exp(0)', 0) - 2) < 1e-12);
  assert.throws(() => evalExpr('process.exit()', 0));
  assert.equal(evalExpr('1 + ratio', { ratio: 2.591 }), 3.591);
  assert.throws(() => evalExpr('2 * missing', {}), /unknown name "missing"/);
});
test('number check: TeX multiplication preserves the decimal and scientific values', () => {
  assert.deepEqual(numbersIn(String.raw`\xrightarrow{\times0.825} \cdot1.085`), ['0.825', '1.085']);
  assert.deepEqual(numbersIn(String.raw`2\times10^{-3}\cdot0.825`), ['2e-3', '0.825']);
});
test('number check: TeX multipliers cannot act as thousands separators', () => {
  assert.deepEqual(numbersIn(String.raw`2\times825`), ['2', '825']);
  assert.deepEqual(numbersIn(String.raw`2\times10^{-3}\cdot825`), ['2e-3', '825']);
  assert.deepEqual(numbersIn(String.raw`2\cdot-825`), ['2', '-825']);
  assert.deepEqual(numbersIn('2 825'), ['2825']);
});
test('number check: physical constants match at the precision they are written; a written exponent is exact', () => {
  const v = [{ name: 'hc', value: 1.9864748e-25 }, { name: 'h', value: 6.626e-34 }, { name: 'NA', value: 6.02214076e23 }];
  assert.deepEqual(numbersIn('\\frac{1.986475\\times10^{-25}\\ \\text{J m}}{6.626 \\times 10^{-34}}'), ['1.986475e-25', '6.626e-34']);
  for (const t of ['1.986475', '1.9864748', '1.99', '6.626', '6.022', '6.63', '1.986475e-25', '1.986e-25', '6.626e-34']) assert.ok(matchNumber(t, v).ok, t);
  for (const t of ['1.987', '1.975', '6.70', '6.03', '1.986475e-22', '6.626e-32']) assert.ok(!matchNumber(t, v).ok, t);
});
// ── the harness's own fixes (fix.mjs): what a cheap writer gets wrong, fixed without a repair call ──────────────
const settled = (plan, bi, verified = { option: 'E' }) => settleBoard(plan, bi, lessonContext(plan), verified);
test('fixes: the recorded elevator repair with figures missing items returns structural errors', () => {
  const raw = JSON.parse(readFileSync(new URL('./figure-without-items.fixture.json', import.meta.url), 'utf8'));
  for (const items of [undefined, null, { type: 'graph' }]) {
    const board = structuredClone(raw);
    if (items !== undefined) board.beats[1].show[0].items = items;
    const plan = { ...structuredClone(ref), boards: [board] };
    prepareBoard(plan, board);
    const { report } = settleBoard(plan, 0, lessonContext(plan), { option: 'B' }, { streaming: true, preserve: true });
    assert.ok(report.errors.some((e) => e.path.startsWith('boards[0].beats[1].show[0] (figure)') &&
      (e.field === 'items' || e.message === 'must be array')));
  }
});

test('fixes: malformed array fields stay repairable after preparation and settlement', () => {
  const invalid = [
    { beats: null },
    { beats: [{ say: 'Start here.', show: null }] },
    { beats: [{ say: 'Start here.', cues: {}, show: [] }], cues: [{ do: 'highlight', target: 'missing' }] },
    { beats: [{ say: 'Start here.' }], derived: {} },
    { beats: [{ say: 'Start here.' }], derived: [null] },
    { beats: [{ say: 'Start here.', show: [{ type: 'number_line', id: 'nl', min: 0, max: 2, step: 1, points: {} }] }] },
    { beats: [{ say: 'Start here.', show: [{ type: 'table', rows: {} }] }] },
  ];
  for (const fields of invalid) {
    const board = { role: 'idea', title: 'The idea', ...fields };
    const plan = { ...structuredClone(ref), boards: [board] };
    prepareBoard(plan, board);
    assert.ok(settled(plan, 0, null).report.errors.length, JSON.stringify(fields));
  }
});
test('fixes: do not relocate a pause onto the closing narration', () => {
  for (const [style, options, role, streaming] of [['teach', {}, 'recap', true], ['teach', { recap: false }, 'spot', true],
    ['explain', {}, 'spot', true], ['teach', {}, 'answer', false]]) {
    const board = { role, title: 'Remember the method', pause: 5, beats: [{ say: 'That is how you solve it.' }] };
    const plan = { ...ref, style, options, boards: [board] };
    const { report } = settleBoard(plan, 0, lessonContext(plan), null, { streaming });
    assert.ok(report.errors.some((e) => e.code === 'UNKNOWN_FIELD' && e.field === 'pause'), `${style} ${role}`);
    assert.equal(board.beats[0].pause, undefined);
  }
});
test('fixes: do not relocate a pause that exceeds the lesson pause budget', () => {
  for (const [style, options, priorPauses, expected] of [
    ['quick', {}, 0, undefined], ['teach', { pauses: false }, 0, undefined], ['explain', {}, 2, undefined], ['explain', {}, 1, 5],
  ]) {
    const board = { role: 'step', title: 'Step 1 · Find the result', pause: 5, beats: [{ say: 'Think about what comes next.' }] };
    const earlier = { role: 'idea', title: 'The idea', beats: Array.from({ length: priorPauses }, () => ({ say: 'Try it first.', pause: 4 })) };
    const plan = { ...ref, style, options, boards: [earlier, board] };
    const { report } = settleBoard(plan, 1, lessonContext(plan), null, { streaming: true });
    assert.equal(report.errors.some((e) => e.code === 'UNKNOWN_FIELD' && e.field === 'pause'), expected === undefined, style);
    assert.equal(board.beats[0].pause, expected);
  }
});
test('fixes: dropped streamed boards do not spend the pause budget', () => {
  const dropped = { role: 'idea', title: 'A broken board', beats: [{ say: 'Think.', pause: 4, show: [null] }] };
  const earlier = { role: 'step', title: 'Step 1 · Find the first result', beats: [{ say: 'Try it first.', pause: 4 }] };
  const board = { role: 'step', title: 'Step 2 · Find the result', pause: 5, beats: [{ say: 'Think about what comes next.' }] };
  const plan = { ...ref, style: 'explain', boards: [dropped, earlier, board] };
  assert.ok(validateBoard(plan, 0).errors.length);
  const { report } = settleBoard(plan, 2, lessonContext(plan), null, { streaming: true, acceptedBoards: [earlier] });
  assert.deepEqual(report.errors, []);
  assert.equal(board.beats[0].pause, 5);
});
test('fixes: a board-level pause belongs at the end of the last beat', () => {
  const board = {"role":"picture","title":"Picture it: one source, a bottleneck, then a fork","beats":[{"say":"Picture the path. The 24-volt source pushes charge through the 4-ohm resistor first. Then the path forks: 6 ohms along the top, 12 ohms along the bottom. Both halves rejoin and return to the source.","show":[{"type":"sketch","id":"circ","x":[0,10],"y":[0,6],"shapes":[{"id":"r4","kind":"rect","from":[1,2.5],"to":[3,3.5],"color":"blue","label":"4 Ω"},{"id":"r6","kind":"rect","from":[5,4],"to":[8,5],"color":"purple","label":"6 Ω"},{"id":"r12","kind":"rect","from":[5,1],"to":[8,2],"color":"green","label":"12 Ω"}]}],"cues":[{"do":"highlight","target":"r6","at":"6 ohms along the top"}]},{"say":"The clock says 2.5 minutes. That is 150 seconds of steady flow. We want the energy burned inside the 6-ohm resistor alone. Which current do we put in its power formula, the source current or the branch current? Pause and decide.","show":[{"type":"box","kind":"rule","title":"Want","text":"{pink|Energy in **6 Ω only**} · 2.5 minutes = 150 s"}]}],"pause":5};
  const plan = { ...ref, boards: [board, ...ref.boards.slice(-1)] };
  const { report } = settled(plan, 0);
  assert.deepEqual(report.errors, []);
  assert.equal(board.pause, undefined);
  assert.equal(board.beats[0].pause, undefined);
  assert.equal(board.beats[1].pause, 5);
  assert.equal(board.beats[0].cues[0].target, 'circ.r6');

  board.pause = 3;
  const conflict = settled(plan, 0);
  assert.ok(conflict.report.errors.some((e) => e.code === 'UNKNOWN_FIELD' && e.field === 'pause'));
  assert.equal(board.beats[1].pause, 5);
});
test('fixes: an escaped dollar is never a display math delimiter', () => {
  const equation = String.raw`\cos x \$ total`;
  for (const [raw, expected] of [
    ['$' + equation, equation],
    ['$' + equation + '$', equation],
    ['$' + equation + '$ amount', equation + String.raw`\ \text{amount}`],
  ]) {
    const block = { type: 'math', tex: raw };
    const plan = { ...ref, boards: [{ role: 'step', title: 'Step 1 · Show the result', beats: [{ say: 'Here is the result.', show: [block] }] }] };
    normalize(plan);
    assert.equal(block.tex, expected);
    assert.deepEqual(validateBoard(plan, 0).errors, []);
  }
});
test('fixes: normalize the recorded display math wrappers without changing the equations', () => {
  const beats = [{"say":"Easier to count the pairs we throw out: no gold at all. Four silver plus three bronze is seven tokens, and seven choose two is seven times six halved, twenty-one.","show":[{"type":"math","tex":"$\\binom{7}{2}=\\dfrac{7\\times 6}{2}=21\\ \\text{no-gold pairs}"}]},{"say":"Same-colour inside the blue world means both gold, since both silver or both bronze pair would carry no gold and was thrown away. Five choose two is ten.","show":[{"type":"math","tex":"$\\orange{\\binom{5}{2}}=\\dfrac{5\\times 4}{2}=\\orange{10}$ both-gold pairs"}],"cues":[]}];
  const equations = beats.map((b) => b.show[0].tex);
  const board = { role: 'step', title: 'Step 1 · Count the pairs', beats };
  const plan = { ...ref, boards: [board] };
  normalize(plan);
  assert.deepEqual(validateBoard(plan, 0).errors, []);
  assert.equal(beats[0].show[0].tex, equations[0].slice(1));
  assert.equal(beats[1].show[0].tex, equations[1].slice(1).replace('$ both-gold pairs', String.raw`\ \text{both-gold pairs}`));
});
test('fixes: a null show entry stays a repairable validation error', () => {
  const board = { role: 'picture', title: 'An incomplete picture', beats: [{ say: 'Picture the problem.', show: [null] }] };
  const plan = { ...ref, boards: [board] };
  const { report } = settled(plan, 0);
  assert.ok(report.errors.some((e) => e.path.endsWith('.show[0]') && e.message === 'must be object'));
  assert.equal(board.beats[0].show[0], null);
});
test('fixes: a figure holding only writing is lifted out, even with malformed reveal timing (no repair call)', () => {
  const figure = { type: 'figure', at: 42, items: [{ type: 'text', text: 'Show a label.' }] };
  const board = { role: 'picture', title: 'An incomplete picture', beats: [{ say: 'Picture the problem.', show: [figure] }] };
  const plan = { ...ref, boards: [board] };
  const { report } = settled(plan, 0);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(board.beats[0].show, [{ type: 'text', text: 'Show a label.' }]);
});
test('fixes: a figure filled with sketch shapes, writing and component aliases is salvaged into valid drawings', () => {
  const figure = { type: 'figure', side: 'right', items: [
    { type: 'point', id: 'tip', at: [3, 2], label: 'tip' }, { type: 'segment', id: 'floor', from: [0, 0], to: [6, 0], label: 'floor' },
    { type: 'note', text: 'drop a line down' }] };
  const board = { role: 'picture', title: 'Split the pull', beats: [{ say: 'Picture the rope and the floor.', show: [figure] }] };
  const plan = { ...ref, boards: [board] };
  const { report } = settled(plan, 0);
  assert.deepEqual(report.errors, []);
  const [sketch, note] = board.beats[0].show;
  assert.equal(sketch.type, 'sketch');
  assert.deepEqual(sketch.shapes.map((x) => [x.id, x.kind]), [['tip', 'point'], ['floor', 'segment']]);
  assert.deepEqual(sketch.shapes[0].at, [3, 2]);
  assert.deepEqual([sketch.side, note.type, note.side], ['right', 'note', 'right']);
});
test('fixes: lifted inline calculations retain their TeX exponent', () => {
  const blocks = [{ type: 'math', tex: '{{1e-6}}' }, { type: 'figure', items: [{ type: 'math', tex: '{{1e-6}}' }] }];
  const board = { role: 'picture', title: 'Compare the values', beats: [{ say: 'These values match.', show: blocks }] };
  const plan = { ...ref, boards: [board] };
  normalize(plan);
  assert.deepEqual(settled(plan, 0).report.errors, []);
  for (const block of board.beats[0].show) assert.equal(block.tex, String.raw`1 \times 10^{-6}`);
});
test('fixes: lift valid display blocks out of an incompatible figure wrapper', () => {
  const wrappers = [{"type":"figure","items":[{"type":"text","text":"Cross-section: bottom {grey|2 m}, height {grey|1.2 m}, sides lean {grey|0.75 m} out per {grey|1 m} up. Length {grey|8 m}."},{"type":"math","tex":"\\text{bottom } 2\\ \\text{m},\\quad \\text{rise } 1.2\\ \\text{m},\\quad \\text{length } 8\\ \\text{m}"}]},{"type":"figure","items":[{"type":"text","text":"Drone →    {grey|←←← wind}    target"}]}];
  for (const figure of wrappers) {
    figure.side = 'right';
    const beats = [{ say: 'Picture the problem.', show: [figure] }];
    const plan = { ...ref, boards: [{ role: 'picture', title: 'Picture the problem', beats }] };
    const { report } = settled(plan, 0);
    assert.deepEqual(report.errors, []);
    assert.deepEqual(beats[0].show, figure.items.map((block) => ({ ...block, side: 'right' })));
  }
  const child = { type: 'sketch', id: 'cyl', ...COMPONENTS.sketch.example };
  const beats = [{ say: 'Watch the step.', show: [{ type: 'figure', items: [child] }],
    cues: [{ do: 'reveal', target: 'cyl.step', at: 'step' }] }];
  const plan = { ...ref, boards: [{ role: 'picture', title: 'One component', beats }] };
  const { report } = settled(plan, 0);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(beats[0].show, [child]);
  assert.equal(beats[0].cues[0].target, 'cyl.step');
});
test('fixes: move beat-derived entries to the board without rewriting them', () => {
  const first = { name: 'r_parallel', expr: '6*12/(6+12)' };
  const second = { name: 'rp_calc', expr: 'r_parallel', unit: 'ohm', means: 'equivalent resistance of the pair' };
  const third = { name: 'two_branches', expr: '2*rp_calc' };
  const board = { role: 'concept', title: 'A parallel fork', derived: [first], beats: [
    { say: 'Start at the fork.', derived: [second] },
    { say: 'Then combine the two branches.', derived: [third] },
  ] };
  const plan = { ...ref, facts: {}, boards: [board] };
  const { report, fixes } = settled(plan, 0);
  assert.deepEqual(report.errors, []);
  assert.equal(fixes.length, 2);
  assert.deepEqual(board.derived, [first, second, third]);
  assert.ok(board.beats.every((beat) => !Object.hasOwn(beat, 'derived')));

  board.beats[0].derived = [{ ...second, expr: '10' }];
  const conflict = settled(plan, 0);
  assert.ok(conflict.report.errors.some((e) => e.code === 'UNKNOWN_FIELD' && e.field === 'derived'));
  assert.deepEqual(board.derived, [first, second, third]);
  assert.equal(board.beats[0].derived[0].expr, '10');

  board.beats[0].derived = [{ ...second, expr: 'r_parallel' }];
  const dup = settled(plan, 0);
  assert.deepEqual(dup.report.errors, []);
  assert.equal(board.beats[0].derived, undefined);
  assert.deepEqual(board.derived, [first, second, third]);
});
test('fixes: hoisted beat declarations resolve inline calculations before publication', () => {
  const board = { role: 'concept', title: 'Inline calculation', beats: [{
    say: 'The branch value is {{branch}}.',
    show: [{ type: 'text', text: 'Branch value: {{branch}}' }],
    derived: [{ name: 'branch', expr: '4+2' }],
  }] };
  const plan = { ...ref, facts: {}, boards: [board] };
  normalize(plan);
  const { report } = settled(plan, 0);
  assert.equal(board.beats[0].show[0].text, 'Branch value: 6');
  assert.equal(board.beats[0].say, 'The branch value is 6.');
  assert.deepEqual(report.errors, []);
});
test('validation rejects an unresolved inline calculation in board text', () => {
  const board = { role: 'concept', title: 'Inline calculation', beats: [
    { say: 'Read the branch value.', show: [{ type: 'text', text: 'Branch value: {{missing}}' }] },
  ] };
  assert.match(validateBoard({ ...ref, boards: [board] }, 0).errors[0]?.message ?? '', /unresolved inline calculation/);
});
test('fixes: inline calculations keep reveal timing phrases in sync with narration', () => {
  const piston = structuredClone(ref.boards[1].beats.flatMap((b) => b.show ?? [])
    .flatMap((block) => block.type === 'figure' ? block.items : [block]).find((block) => block.id === 'cyl'));
  for (const hoisted of [true, false]) {
    const derived = [{ name: 'branch', expr: '4+2' }];
    const beat = {
      say: 'The branch value is {{branch}}.',
      show: [{ type: 'text', id: 'value', text: 'Branch value: {{branch}}', at: 'branch value is {{branch}}' }, piston],
      cues: [{ do: 'reveal', target: 'cyl.expansion', at: 'branch value is {{branch}}' }],
      ...(hoisted && { derived }),
    };
    const board = { role: 'concept', title: 'Timed reveal', beats: [beat], ...(!hoisted && { derived }) };
    const plan = { ...ref, boards: [board] };
    normalize(plan);
    const { report } = settled(plan, 0);
    assert.deepEqual(report.errors, []);
    assert.equal(beat.cues[0].at, 'branch value is 6');
    assert.equal(beat.show[0].at, 'branch value is 6');
  }
});
test('fixes: timing-only calculations do not establish number provenance', () => {
  for (const timingField of ['block', 'cue']) {
    const at = 'the value is {{1400+39}}';
    const block = { type: 'text', id: 'value', text: 'The value is 1439.' };
    const cue = { do: 'highlight', target: 'value' };
    const timed = timingField === 'block' ? block : cue;
    timed.at = at;
    const board = { role: 'concept', title: 'Timed value', beats: [
      { say: 'Notice that the value is 1439.', show: [block], cues: [cue] },
    ] };
    const plan = { ...ref, facts: {}, boards: [board] };
    normalize(plan);
    assert.equal(timed.at, 'the value is 1439');
    const { errors } = validateBoard(plan, 0);
    assert.ok(errors.some((e) => e.code === 'UNTRACED_NUMBER' && e.number === '1439'), JSON.stringify(errors));
    assert.equal(board.derived, undefined);
  }
});
test('fixes: a null display block stays a repairable validation error', () => {
  const board = { role: 'picture', title: 'An incomplete picture', beats: [{ say: 'Picture the problem.', show: [null] }] };
  const plan = { ...ref, boards: [board] };
  const { report } = settled(plan, 0);
  assert.ok(report.errors.some((e) => e.path.endsWith('.show[0]') && e.message === 'must be object'));
  assert.equal(board.beats[0].show[0], null);
});
test('fixes: uncued bars get distinct stable IDs without changing their data', () => {
  const beats = [{"say":"Picture a rooftop tank. It is partly full to start, and it needs to reach three quarters full. For the first stretch, the pump pushes water in while the leak pulls water out. After that, the leak is sealed, and only the pump is running.","show":[{"type":"bars","rows":[{"label":"Tank volume","segments":[{"id":"startseg","value":210,"label":"start 210 L","color":"orange"},{"id":"gap","value":150,"label":"need 150 L","color":"grey"}]}],"total":{"label":"75% = 360 L","color":"grey"}}],"cues":[]},{"say":"Three piles: five gold, four silver, three bronze. Twelve tokens in all. We scoop out two with one hand, so order never matters.","show":[{"type":"bars","rows":[{"label":"gold","segments":[{"value":5,"label":"5","color":"orange"}]},{"label":"silver","segments":[{"value":4,"label":"4"}]},{"label":"bronze","segments":[{"value":3,"label":"3","color":"purple"}]}],"total":{"label":"12 tokens","color":"green"}}],"cues":[]}];
  const original = beats.map((b) => structuredClone(b.show[0]));
  beats[0].show.push({ type: 'text', id: 'bars1', text: 'Compare the bars.' });
  const plan = { ...ref, boards: [{ role: 'picture', title: 'Compare the bars', beats }] };
  const { report } = settled(plan, 0);
  assert.deepEqual(report.errors, []);
  const ids = beats.map((b) => b.show[0].id);
  assert.equal(new Set([...ids, 'bars1']).size, 3);
  assert.deepEqual(beats.map(({ show: [{ id, ...block }] }) => block), original);
});
test('fixes: a cue phrase is found in the narration\'s own words, or the cue fires when its beat starts', () => {
  assert.equal(findPhrase('AIR PRESSES,', 'The air presses down.'), 'air presses');
  assert.equal(findPhrase('rubidium 85', 'The lighter [[Rb-85|rubidium 85]] atoms.'), 'Rb-85'); // the spoken side of a pair
  assert.equal(findPhrase('sodium chloride', 'Some [[NaCl|sodium chloride]], dissolved.'), 'NaCl');
  assert.equal(findPhrase('never said', 'The air presses down.'), null);
  const plan = withFacts();
  plan.boards[1].beats[1].cues[3].at = 'AIR PRESSES,';
  plan.boards[1].beats[1].cues[4].at = 'never said';
  const { report, fixes } = settled(plan, 1);
  assert.deepEqual(report.errors, []);
  assert.equal(fixes.length, 2);
  assert.equal(plan.boards[1].beats[1].cues[3].at.toLowerCase(), 'air presses');
  assert.equal(plan.boards[1].beats[1].cues[4].at, undefined);
});
test('fixes: cues at ids or parts the board does not have are retargeted when unambiguous, else dropped', () => {
  const plan = withFacts();
  const cues = plan.boards[1].beats[1].cues;
  cues.push({ do: 'highlight', target: 'CYL' }, { do: 'highlight', target: 'nowhere' }, { do: 'highlight', target: 'cyl.nope' },
    { do: 'reveal', target: 'cyl.nope' }, { do: 'highlight', target: 'expansion' });
  const { report } = settled(plan, 1);
  assert.deepEqual(report.errors, []);
  // Other case; dropped; the whole component for a highlight; a reveal of nothing dropped; the one component with that part.
  assert.deepEqual(plan.boards[1].beats[1].cues.slice(5).map((c) => c.target), ['cyl', 'cyl', 'cyl.expansion']);
});
test('live cue recovery uses only unique targets and narration spans, without editing the board content', () => {
  const say = 'Use the result, now. Repeat this phrase. Repeat this phrase.';
  const show = [
    { type: 'text', id: 'result_box', text: 'The result is 5.' },
    { type: 'text', id: 'panel', text: 'First panel.' },
    { type: 'text', id: 'penal', text: 'Second panel.' },
    { type: 'number_line', id: 'line', min: 0, max: 5, step: 1, points: [{ id: 'start', value: 0 }] },
    { type: 'options', id: 'choices', items: ['2', '5'] },
  ];
  const cues = [
    { do: 'highlight', target: 'Result-Box', at: 'USE the result now' },
    { do: 'dim', target: 'resut_box', at: 'we use the result today' },
    { do: 'highlight', target: 'line.nothing', at: 'repeat, this phrase' },
    { do: 'highlight', target: 'penel' },
    { do: 'reveal', target: 'LINE.START' },
    { do: 'strike', target: 'CHOICES.A' },
    { do: 'strike', target: 'choices.C' },
    { do: 'highlight', target: 'panel', at: 'unrelated result' },
    { do: 'highlight', target: 'panel', at: 'use the result this phrase' },
  ];
  const board = { role: 'idea', title: 'The idea', beats: [{ say, show, cues }] };
  const originalShow = structuredClone(show);
  const plan = { ...structuredClone(ref), boards: [board] };
  const { report, cueChanges } = settleBoard(plan, 0, lessonContext(plan), null, { preserve: true, cueRecovery: true });
  assert.deepEqual(report.errors, []);
  assert.equal(board.beats[0].say, say);
  assert.deepEqual(board.beats[0].show, originalShow);
  assert.deepEqual(board.beats[0].cues, [
    { do: 'highlight', target: 'result_box', at: 'Use the result, now' },
    { do: 'dim', target: 'result_box', at: 'Use the result' },
    { do: 'highlight', target: 'line' },
    { do: 'reveal', target: 'line.start' },
    { do: 'strike', target: 'choices.A' },
    { do: 'highlight', target: 'panel' },
    { do: 'highlight', target: 'panel', at: 'Use the result' },
  ]);
  assert.deepEqual(cueChanges.map((c) => c.action), ['retargeted', 'retimed', 'retargeted', 'retimed', 'retargeted', 'cleared',
    'removed', 'retargeted', 'retargeted', 'removed', 'cleared', 'retimed']);
});
test('live cue recovery preserves a reveal when a single-item figure unwraps', () => {
  const line = { type: 'number_line', id: 'line', min: 0, max: 5, step: 1, points: [{ id: 'start', value: 0 }] };
  const cue = { do: 'reveal', target: 'line.start', at: 'starting point' };
  const beat = { say: 'Show our starting point.', show: [{ type: 'figure', items: [line] }], cues: [cue] };
  const plan = { ...structuredClone(ref), boards: [{ role: 'idea', title: 'The idea', beats: [beat] }] };
  const { report, cueChanges } = settleBoard(plan, 0, lessonContext(plan), null, { preserve: true, streaming: true, cueRecovery: true });
  assert.deepEqual(report.errors, []);
  assert.deepEqual(beat.show, [line]);
  assert.deepEqual(beat.cues, [cue]);
  assert.deepEqual([...report.held], ['0:line.start']);
  assert.deepEqual(cueChanges, []);
});
test('live cue recovery skips a retimed phrase that also matches inside an earlier word', () => {
  const show = [{ type: 'text', id: 'result', text: 'A result.' }];
  const say = 'First restart, here right away. Later start, here right away. Finish this segment.';
  const beats = ['start here right away', 'start here right away then finish this segment'].map((at) => ({
    say, show, cues: [{ do: 'highlight', target: 'result', at }],
  }));
  beats[1].show = [];
  const plan = { ...structuredClone(ref), boards: [{ role: 'idea', title: 'The idea', beats }] };
  const { report, cueChanges } = settleBoard(plan, 0, lessonContext(plan), null, { preserve: true, cueRecovery: true });
  assert.deepEqual(report.errors, []);
  assert.equal(beats[0].cues[0].at, undefined);
  assert.equal(beats[1].cues[0].at, 'Finish this segment');
  assert.deepEqual(cueChanges.map((c) => c.action), ['cleared', 'retimed']);
});
test('live cue recovery removes a malformed target before it can mask structural fixes', () => {
  const line = { type: 'number_line', id: 'line', min: 0, max: 5, step: 1, points: [{ id: 'start', value: 0 }] };
  const reveal = { do: 'reveal', target: 'line.start', at: 'starting point' };
  const beat = { say: 'Show our starting point.', show: [{ type: 'figure', items: [line] }],
    cues: [{ do: 'highlight' }, { do: 'dim', target: null }, reveal] };
  const plan = { ...structuredClone(ref), boards: [{ role: 'idea', title: 'The idea', beats: [beat] }] };
  const { report, cueChanges } = settleBoard(plan, 0, lessonContext(plan), null, { preserve: true, streaming: true, cueRecovery: true });
  assert.deepEqual(report.errors, []);
  assert.deepEqual(beat.show, [line]);
  assert.deepEqual(beat.cues, [reveal]);
  assert.deepEqual([...report.held], ['0:line.start']);
  assert.deepEqual(cueChanges.map((c) => c.action), ['removed', 'removed']);
});
test('live cue recovery clears a normalized timing tie even when only one raw phrase is unique', () => {
  const beat = { say: 'First restart, here. Then start, here. Finally start—here.',
    show: [{ type: 'text', id: 'result', text: 'A result.' }],
    cues: [{ do: 'highlight', target: 'result', at: 'start here' }] };
  const plan = { ...structuredClone(ref), boards: [{ role: 'idea', title: 'The idea', beats: [beat] }] };
  const { report, cueChanges } = settleBoard(plan, 0, lessonContext(plan), null, { preserve: true, streaming: true, cueRecovery: true });
  assert.deepEqual(report.errors, []);
  assert.equal(beat.cues[0].at, undefined);
  assert.deepEqual(cueChanges.map((c) => c.action), ['cleared']);
});
test('live cue recovery keeps an unresolved answer cue for repair and does not change its option', () => {
  const plan = withFacts();
  const beat = plan.boards[9].beats[0];
  beat.cues[0].target = 'nowhere.E';
  const { report, cueChanges } = settleBoard(plan, 9, lessonContext(plan), { option: 'E' }, { preserve: true, cueRecovery: true });
  assert.deepEqual(cueChanges, []);
  assert.equal(beat.cues[0].target, 'nowhere.E');
  assert.ok(report.errors.some((e) => e.code === 'UNKNOWN_ID'));
  assert.ok(report.errors.some((e) => e.code === 'ANSWER_CUE_WRONG'));
});
test('fixes: the answer board gets the verified answer\'s cue, unless its narration names another option', () => {
  const plan = withFacts();
  delete plan.boards[9].beats[0].cues;
  assert.deepEqual(settled(plan, 9).report.errors, []);
  assert.deepEqual(plan.boards[9].beats[0].cues, [{ do: 'answer', target: 'c.E', at: 'option E' }]);
  // No options on the board: they are shown, as given, and picked.
  const bare = withFacts();
  bare.boards[9].beats[0].show = [];
  delete bare.boards[9].beats[0].cues;
  assert.deepEqual(settled(bare, 9).report.errors, []);
  assert.deepEqual(bare.boards[9].beats[0].show[0].items, bare.source.options);
  // The cue picks D: fixed; but a narration that says "option D" is the writer's mistake, not the cue's.
  const wrong = withFacts();
  wrong.boards[9].beats[0].cues[0] = { do: 'answer', target: 'c.D' };
  wrong.boards[9].beats[0].say = '19.74 litres.';
  assert.deepEqual(settled(wrong, 9).report.errors, []);
  assert.equal(wrong.boards[9].beats[0].cues[0].target, 'c.E');
  const said = withFacts();
  said.boards[9].beats[0].cues[0] = { do: 'answer', target: 'c.D', at: 'option D' };
  said.boards[9].beats[0].say = '19.74 litres: option D.';
  assert.match(settled(said, 9).report.errors.map((e) => e.message).join(), /picks D, but the verified answer is E/);
});
test('fixes: cues written on the board go into their beats; unknown block fields are dropped', () => {
  const plan = withFacts();
  const b = plan.boards[3];
  b.cues = b.beats[1].cues;
  delete b.beats[1].cues;
  b.beats[0].show[0].caption = 'where the energy went';
  const { report } = settled(plan, 3);
  assert.deepEqual(report.errors, []);
  assert.equal(b.cues, undefined);
  assert.deepEqual(b.beats[1].cues.map((c) => c.target), ['bars.work', 'bars.guide']);
  assert.equal(b.beats[0].show[0].caption, undefined);
});
test('fixes: numbers with extra or swapped digits are reported, not rewritten', () => {
  const plan = withFacts();
  plan.boards[4].beats[4].say = plan.boards[4].beats[4].say.replace(/74\.16/, '74.1616'); // q_bomb = 74.16 exactly
  plan.boards[4].beats[4].show[0].tex = 'q = 74.61\\ \\text{kJ}'; // a typed number: still refused
  const { report } = settled(plan, 4);
  assert.match(plan.boards[4].beats[4].say, /74\.1616/);
  assert.deepEqual(report.errors.map((e) => e.message), ['74.1616 is not a computed value', '74.61 is not a computed value']);
});
test('fixes: leave a literal tax multiplier unchanged even if it could be rounded to a known value', () => {
  const plan = withFacts();
  plan.facts.one = { value: 1 };
  const beat = plan.boards[4].beats[4];
  beat.say = 'Multiply by 1.085.';
  beat.show[0].tex = 'x = 1.085';
  const { report } = settled(plan, 4);
  assert.equal(beat.say, 'Multiply by 1.085.');
  assert.equal(beat.show[0].tex, 'x = 1.085');
  assert.ok(report.errors.some((e) => e.number === '1.085'));
});
test('numbers: a spoken power of ten is part of the value; an integer\'s trailing zeros are its rounding', () => {
  assert.deepEqual(numbersIn('6.626 times 10 to the minus 34, ten to the minus 25 and 10 to the 8 metres', { spoken: true }), ['6.626e-34']);
  const v = [{ name: 'ie', value: 737.7 }];
  assert.ok(matchNumber('740', v).ok); // 737.7 at two significant digits
  assert.ok(!matchNumber('730', v).ok && !matchNumber('738.1', v).ok);
});
test('fixes: formulas in narration get the words a chemist says; words and plain symbols are left alone', () => {
  assert.equal(spokenFormula('CO2', 'CO2'), 'carbon dioxide');
  assert.equal(spokenFormula('Mn2+', 'Mn2', '+'), 'manganese two plus');
  assert.equal(spokenFormula('MnO₄⁻', 'MnO₄', '⁻'), 'permanganate');
  assert.equal(spokenFormula('SO42-', 'SO42', '-'), 'sulfate');
  assert.equal(spokenFormula('C4H5O2Cl', 'C4H5O2Cl'), 'C four H five O two C L');
  assert.equal(spokenFormula('C4', 'C4'), null);
  const plan = { boards: [{ beats: [{ say: 'Say warmly: In {orange#mn|Mn2+} and Ca²⁺, CO2-rich air and **C4H5O2Cl**; NaCl, Step 2, OK, X-121 and [[H2O|water]].' }] }] };
  normalize(plan);
  assert.equal(plan.boards[0].beats[0].say, 'In [[Mn2+|manganese two plus]] and [[Ca²⁺|calcium ion]], [[CO2|carbon dioxide]]-rich air and ' +
    '[[C4H5O2Cl|C four H five O two C L]]; [[NaCl|sodium chloride]], Step 2, OK, X-121 and [[H2O|water]].');
  const board = { role: 'concept', title: 'Ions', beats: [{ say: plan.boards[0].beats[0].say }] };
  assert.deepEqual(validateBoard({ ...ref, boards: [board] }, 0).errors, []);
  assert.deepEqual(validateBoard({ ...ref, boards: [board] }, 0).warnings.filter((w) => /symbol/.test(w.message)).map((w) => w.message), ['narration contains the symbol "X-121"; the voice may spell it out letter by letter']);
});
test('fixes: maths markup the board would show as typed goes into $...$', () => {
  assert.equal(boardTex('so \\(6 \\div 2 = 3\\) and \\[x^2\\]'), 'so $6 \\div 2 = 3$ and $x^2$');
  assert.equal(boardTex('weight \\times share, \\green{fast}, $\\green{x}$'), 'weight $\\times$ share, {green|fast}, $\\green{x}$');
  assert.equal(boardTex('\\green{m_{87}} = 3.591 \\times (\\blue{85.4678} - 61.266)'), '$\\green{m_{87}} = 3.591 \\times (\\blue{85.4678} - 61.266)$');
  assert.equal(boardTex('Use \\ce{CO2} = gas'), 'Use \\ce{CO2} = gas'); // words: not an equation (chemistry is chemInMaths's)
});
test('currency dollar signs survive normalization, validation and rendering', () => {
  for (const text of [
    '{purple|$214.83} ÷ {green|1.085} = {orange|$198.00}',
    '{orange|$198} ÷ {orange|0.825} = {blue|$240.00}',
  ]) {
    const box = { type: 'box', kind: 'answer', title: 'Price', text };
    const plan = { ...ref, boards: [{ role: 'concept', title: 'Price', beats: [{ say: 'Work backwards.', show: [box] }] }] };
    normalize(plan);
    assert.equal(box.text, text);
    assert.deepEqual(validateBoard(plan, 0).errors, []);
    const html = words(box.text);
    for (const price of text.match(/\$[\d.]+/g)) assert.ok(html.includes(price), html);
    assert.ok(!html.includes('katex'));
  }
  const mixed = words('From $198 to $240, with $6 \\times 40$ as a check.');
  assert.ok(mixed.includes('$198') && mixed.includes('$240') && mixed.includes('class="katex"'), mixed);
});
test('board math recognizes spaced, attached and adjacent spans from boardTex', () => {
  for (const [source, spans] of [
    ['\\( \\frac{a}{b} \\)', 1],
    ['2\\times3', 1],
    ['\\(x^{2}\\)\\(y^{2}\\)', 2],
  ]) {
    const text = boardTex(source);
    const board = { role: 'concept', title: 'Inline math', beats: [
      { say: 'Read the equation.', show: [{ type: 'text', text }] },
    ] };
    assert.deepEqual(validateBoard({ ...ref, boards: [board] }, 0).errors, [], text);
    assert.equal([...words(text).matchAll(/class="katex"/g)].length, spans, text);
  }
});
test('price markers do not pair with padded or display math or other prices', () => {
  for (const equation of ['$$x^2$$', '$ \\frac{a}{b} $']) {
    const html = words(boardTex('Pay $20, then read ' + equation));
    assert.ok(html.includes('$20'), html);
    assert.equal([...html.matchAll(/class="katex"/g)].length, 1, html);
  }
  for (const [text, prices] of [['$.50 or $1.25', ['$.50', '$1.25']], ['$ 20 or $30', ['$', '20', '$30']]]) {
    const html = words(boardTex(text));
    assert.ok(!html.includes('katex'), html);
    for (const price of prices) assert.ok(html.includes('>' + price + '</span>'), html);
  }
});
test('explicit math pairs take precedence; escaped and legacy prices stay literal', () => {
  for (const [text, count, price] of [
    ['Compare $2 - 1 $ and $x$.', 2],
    ['Solve $2x=6$ 3 different ways.', 1],
    ['Pay $20 for tax/fees + shipping, then $x$.', 1, '$20'],
    ['Pay $20 $x$.', 1, '$20'],
    ['Pay \\$12.50 for tax/fees + shipping or \\$20, then $x$.', 1, '$12.50'],
  ]) {
    const normalized = boardTex(text);
    const board = { role: 'concept', title: 'Prices and math', beats: [
      { say: 'Read this example.', show: [{ type: 'text', text: normalized }] },
    ] };
    assert.deepEqual(validateBoard({ ...ref, boards: [board] }, 0).errors, [], text);
    const html = words(normalized);
    assert.equal([...html.matchAll(/class="katex"/g)].length, count, text);
    if (price) assert.ok(html.includes('>' + price + '</span>'), text);
  }
});

await test('live coercion preserves authored values and leaves malformed blocks for repair', async () => {
  const { coerceBoardText } = await import('./fix.mjs');
  const board = { role: 'picture', title: 'Recorded Teach regression', beats: [{ say: 'See the bars.', show: [
    { type: 'bars', id: 'tank', rows: [{ label: 210, segments: [{ value: 210, label: 360 }] }] },
    { type: 'list', items: 'invalid array' },
  ], side: 'right' }] };
  const expected = structuredClone(board);
  expected.beats[0].show[0].rows[0].label = '210';
  expected.beats[0].show[0].rows[0].segments[0].label = '360';
  assert.equal(coerceBoardText(board).length, 2);
  assert.deepEqual(board, expected);
});
test('fixes: a list left open before the next key is closed', () => {
  const line = '{"role":"step","title":"S","beats":[{"say":"A.","show":[{"type":"text","text":"x"},"cues":[]}]}]}';
  assert.throws(() => JSON.parse(line));
  assert.deepEqual(JSON.parse(closeLists(line)).beats[0], { say: 'A.', show: [{ type: 'text', text: 'x' }], cues: [] });
  assert.equal(closeLists('{"a":[1,2],"b":"c"}'), null);
});

test('v2 prompts: shared prefix across styles and changes, compact exemplars valid, token targets met', () => {
  const tok = (s) => s.length / 3.5;
  assert.ok(tok(SHARED_CORE_SYSTEM) >= 850 && tok(SHARED_CORE_SYSTEM) <= 1300, `SHARED_CORE_SYSTEM: ${Math.round(tok(SHARED_CORE_SYSTEM))} tok`);
  assert.ok(BOARD_SYSTEM.startsWith(SHARED_CORE_SYSTEM), 'BOARD_SYSTEM must start with SHARED_CORE_SYSTEM for KV prefix cache reuse');
  assert.ok(tok(BOARD_SYSTEM) - tok(SHARED_CORE_SYSTEM) <= 250, `BOARD_SYSTEM suffix: ${Math.round(tok(BOARD_SYSTEM) - tok(SHARED_CORE_SYSTEM))} tok`);
  assert.ok(CHANGE_SYSTEM.startsWith(SHARED_CORE_SYSTEM), 'CHANGE_SYSTEM must start with SHARED_CORE_SYSTEM');
  for (const [style, maxTok] of [['quick', 2500], ['explain', 2900], ['teach', 3200], ['topic', 4500]]) {
    const sys = plannerSystem(style);
    assert.ok(sys.startsWith(SHARED_CORE_SYSTEM), `${style} plannerSystem must start with SHARED_CORE_SYSTEM`);
    assert.ok(tok(sys) <= maxTok, `${style} plannerSystem: ${Math.round(tok(sys))} > ${maxTok} tok`);
    const raw = JSON.parse(readFileSync(new URL(`../ai/examples/compact-${style}.json`, import.meta.url), 'utf8'));
    const ex = style === 'topic' ? (({ title, goal, knows, plan: _, hook, example, next, ...rest }) => rest)(raw) : { ...raw, source: withFacts().source };
    for (const b of ex.boards) prepareBoard(ex, b);
    const ctx1 = lessonContext(ex);
    for (const [bi] of ex.boards.entries()) {
      const { report } = settleBoard(ex, bi, ctx1, null, { preserve: true });
      assert.equal(report.errors.length, 0, `compact-${style}[${bi}] settle: ${JSON.stringify(report.errors)}`);
    }
    const r1 = validatePlan(ex);
    assert.equal(r1.ok, true, `compact-${style}: ${JSON.stringify(r1.errors)}`);
    if (style !== 'topic') {
      const ex2 = JSON.parse(readFileSync(new URL(`../ai/examples/compact-${style}.json`, import.meta.url), 'utf8'));
      ex2.facts = withFacts().facts; ex2.source = withFacts().source;
      for (const b of ex2.boards) prepareBoard(ex2, b);
      const r2 = validatePlan(ex2);
      assert.equal(r2.ok, true, `compact-${style} withFacts: ${JSON.stringify(r2.errors)}`);
    }
  }
});

test('planner format uses compact wire shorthands, beat and cue fields, and demonstrates JSON Lines', () => {
  for (const style of ['quick', 'explain', 'teach']) {
    const system = plannerSystem(style);
    assert.match(system, /Beat keys only: "say", "show", "cues", "pause"/);
    assert.match(system, /"side" on show entries only/);
    assert.match(system, /\["rev","s\.step","tiny step"\]/);
    assert.match(system, /\["ans","o\.B"\]/);
    assert.match(system, /"options":true,"id":"o"/);
    assert.match(system, /"derived":\{"x":\["expr","unit\?","means\?"\]\}/);
    assert.match(system, /hl\|dim\(<id>\|<id>\.<part>\), rev\(<component>\.<part>\), ans\|pk\|str\(<options>\.<letter>\)/);
    assert.match(system, /exact FACTS names or earlier "derived" names/);
    const [header, ...boards] = system.split(/\nEXAMPLE \([^\n]+\):\n/)[1].split('\n').map((line) => JSON.parse(line));
    assert.ok(!Object.hasOwn(header, 'boards'));
    assert.ok(!boards.some((b) => b.role === 'question'), `${style} plannerSystem must omit the question board`);
    const original = JSON.parse(readFileSync(new URL(`../ai/examples/compact-${style}.json`, import.meta.url), 'utf8'));
    assert.equal(original.boards[0].role, 'question');
    for (const key of ['version', 'style', 'label', 'facts']) assert.ok(!Object.hasOwn(header, key), key);
    assert.ok(!Object.hasOwn(header.answer, 'option'));
    const restored = { ...header, version: 1, style, label: original.label, source: withFacts().source, answer: { ...header.answer, option: original.answer.option }, boards: [structuredClone(original.boards[0]), ...boards] };
    original.source = withFacts().source;
    for (const b of original.boards) prepareBoard(original, b);
    for (const b of restored.boards) prepareBoard(restored, b);
    assert.equal(validatePlan(restored).ok, true, JSON.stringify(validatePlan(restored).errors));
    assert.deepEqual(compilePlan(restored).part, compilePlan(original).part);
    for (const board of boards.filter((b) => b.derived)) {
      assert.ok(Object.keys(board).indexOf('derived') > Object.keys(board).indexOf('beats'));
    }
  }
});

test('omitting default layouts compiles identically to explicit wide and split layouts', () => {
  const plan = structuredClone(ref);
  plan.boards = plan.boards.map(({ layout, ...board }) => board);
  const split = plan.boards.find((board) => board.beats.some((beat) => beat.show?.some((block) => block.side === 'right')));
  assert.ok(split);
  const explicit = structuredClone(plan);
  explicit.boards.forEach((board, i) => { board.layout = plan.boards[i] === split ? 'split' : undefined; });
  const wide = explicit.boards.find((board) => !board.beats.some((beat) => beat.show?.some((block) => block.side === 'right')));
  assert.ok(wide);
  wide.layout = 'wide';
  assert.deepEqual(compilePlan(plan).part, compilePlan(explicit).part);
});

test('v2 numbers: plan.computed is traced in knownValues but never printed in factTable', () => {
  const plan = withFacts();
  plan.computed = { secret_intermediate: 42.375, nan_val: NaN };
  const kv = knownValues(plan);
  assert.equal(kv.scope.secret_intermediate, 42.375);
  assert.ok(kv.values.some((v) => v.name === 'secret_intermediate' && v.value === 42.375 && v.computed === true));
  assert.ok(!kv.values.some((v) => v.name === 'nan_val'));
  assert.ok(matchNumber('42.38', kv.values).ok);
  assert.ok(!factTable(plan.facts).includes('secret_intermediate'));
});

test('v2 numbers: unit-gated conversion constants only apply when matching unit/term appears', () => {
  const bare = { facts: { m: { value: 12.5, unit: 'g' } }, source: { text: 'Find moles in 12.5 g.' } };
  assert.ok(!matchNumber('273.15', knownValues(bare).values).ok);
  assert.ok(!matchNumber('760', knownValues(bare).values).ok);
  assert.ok(!matchNumber('101.325', knownValues(bare).values).ok);
  assert.ok(!matchNumber('22.414', knownValues(bare).values).ok);
  assert.ok(!matchNumber('180', knownValues(bare).values).ok);
  const temp = { facts: { t: { value: 25, unit: '°C' } }, source: { text: 'Gas at 25 °C.' } };
  assert.ok(matchNumber('273.15', knownValues(temp).values).ok);
  assert.ok(matchNumber('273', knownValues(temp).values).ok);
  const press = { facts: { p: { value: 1.5, unit: 'atm' } }, source: { text: 'Pressure 1.5 atm.' } };
  assert.ok(matchNumber('760', knownValues(press).values).ok);
  assert.ok(matchNumber('101.325', knownValues(press).values).ok);
  assert.ok(matchNumber('101325', knownValues(press).values).ok);
  const geom = { facts: { a: { value: 35, unit: '°' } }, source: { text: 'A triangle has angle 35°.' } };
  assert.ok(matchNumber('180', knownValues(geom).values).ok);
  const stp = { facts: {}, source: { text: 'Volume at STP.' } };
  assert.ok(matchNumber('22.4', knownValues(stp).values).ok);
  assert.ok(matchNumber('22.414', knownValues(stp).values).ok);
});

test('v2 fixes: inline {{expr}} and {{expr:sf}} evaluate strictly and format scientific notation for TTS', () => {
  const plan = withFacts();
  plan.computed = { hc: 1.9864748e-25 };
  plan.boards[2].beats[0].say = 'The work is {{dH - dU:3}} kilojoules and energy is {{hc:4}} joules.';
  plan.boards[2].beats[0].show = [
    { type: 'math', tex: 'W = {{dH - dU:3}}\\ \\text{kJ},\\quad E = {{hc:4}}\\ \\text{J}' },
    { type: 'text', text: 'Ratio {{work / C:3}} and bad {{missing_var + 1}}.' },
  ];
  const fixes = normalize(plan);
  assert.ok(fixes.some((f) => f.includes('inline calc')), fixes.join('\n'));
  assert.equal(plan.boards[2].beats[0].say, 'The work is 2 kilojoules and energy is 1.986 times 10 to the minus 25 joules.');
  assert.equal(plan.boards[2].beats[0].show[0].tex, 'W = 2\\ \\text{kJ},\\quad E = 1.986 \\times 10^{-25}\\ \\text{J}');
  assert.match(plan.boards[2].beats[0].show[1].text, /Ratio 0\.485 and bad \{\{missing_var \+ 1\}\}\./);
  assert.ok(plan.boards[2].derived.some((d) => d.name.startsWith('_c') && d.expr === 'dH - dU'));
  // Invalid {{...}} was left untouched, so validateBoard rejects it rather than passing.
  const b2 = { role: 'step', title: 'Step 1 of 1 · Calc', beats: [{ say: 'Value is {{unknown_x}}.', show: [{ type: 'text', text: 'x' }] }] };
  const p2 = { ...withFacts(), boards: [plan.boards[0], b2] };
  normalize(p2);
  assert.match(p2.boards[1].beats[0].say, /\{\{unknown_x\}\}/);
  const unknown = validateBoard(p2, 1);
  assert.ok(unknown.errors.some((e) => /narration uses \{\{unknown_x\}\}, which nothing computed/.test(e.message)));
  // Taking faults out of a board never turns a missing value into its spoken name ("Value is unknown_x"): it stays for a repair.
  degradeBoard(p2, 1, unknown);
  assert.match(p2.boards[1].beats[0].say, /\{\{unknown_x\}\}/);
  // Direct resolveInlineCalc call test with positive exponent.
  const b3 = { beats: [{ say: 'Big {{1.5e7:2}}, plain {{out:0}}.', show: [] }] }; // ":0" is read as the default precision
  resolveInlineCalc(b3, { out: 20.0855 });
  assert.equal(b3.beats[0].say, 'Big 1.5 times 10 to the 7, plain 20.09.');
});

test('v2 fixes: strict LHS equation verification accepts traced arithmetic and rejects wrong math', () => {
  const base = {
    version: 1, style: 'quick', label: 'Q1', topic: 'Test', colors: { blue: 'mass' },
    key_sentence: 'Check.', answer: { text: '32.00' },
    source: { text: 'Oxygen is 16.00 g/mol; water pressure 645.5 mmHg and 15.0 mmHg; 32 °C; 35.4% Cl.', options: ['35.00', '999.9'] },
    facts: { mO: { value: 16.0, unit: 'g/mol' }, p1: { value: 645.5, unit: 'mmHg' }, p2: { value: 15.0, unit: 'mmHg' }, tC: { value: 32, unit: '°C' }, cl: { value: 35.4, unit: '%' } },
  };
  const goodBoard = {
    role: 'step', title: 'Step 1 of 1 · Check',
    beats: [{
      say: 'We get 32.00, 660.5, 305, and 64.6.',
      show: [
        { type: 'math', tex: 'M = 16.00 \\times 2 = 32.00' },
        { type: 'math', tex: 'P = 645.5 + 15.0 = 660.5' },
        { type: 'math', tex: 'T = 32 + 273 = 305' },
        { type: 'text', text: 'Remainder: $100 - 35.4 = 64.6$%' },
      ],
    }],
  };
  const goodPlan = { ...structuredClone(base), boards: [ref.boards[0], goodBoard] };
  const rGood = settleBoard(goodPlan, 1, lessonContext(goodPlan), null);
  assert.deepEqual(rGood.report.errors, []);
  assert.ok(rGood.fixes.some((f) => f.includes('verified from')));

  // Wrong math (2 * 16.00 = 35.00) and untraced LHS literal (21.5 * 2 = 43.0) MUST be rejected!
  const badBoard = {
    role: 'step', title: 'Step 1 of 1 · Bad',
    beats: [{
      say: 'Wrong 35.00 and untraced 43.0.',
      show: [
        { type: 'math', tex: 'M = 2 \\times 16.00 = 35.00' },
        { type: 'math', tex: 'X = 21.5 \\times 2 = 43.0' },
      ],
    }],
  };
  const badPlan = { ...structuredClone(base), boards: [ref.boards[0], badBoard] };
  const rBad = settleBoard(badPlan, 1, lessonContext(badPlan), null);
  const errs = rBad.report.errors.map((e) => e.message);
  assert.ok(errs.some((m) => m.includes('35.00 is not a computed value')), errs.join('\n'));
  assert.ok(errs.some((m) => m.includes('43.0 is not a computed value')), errs.join('\n'));
});

test('v2 question-board: deterministic synthesis succeeds across all 20 kim101e questions and all 3 styles', () => {
  const exam = JSON.parse(readFileSync(new URL('../../evals/kim101e-2023-mt1.json', import.meta.url), 'utf8'));
  for (const q of exam.questions) {
    for (const style of ['teach', 'explain', 'quick']) {
      const qb = questionBoard(q, { style });
      assert.ok(qb && qb.board?.beats?.length >= 1, `${q.id} (${style}) returned null`);
    }
  }
});

test('universal components: all 6 primitives render cleanly, enforce checks, and trace numbers', () => {
  assert.deepEqual(Object.keys(COMPONENTS).sort(), ['bars', 'diagram', 'field', 'graph', 'number_line', 'sketch']);
  const gSmooth = COMPONENTS.graph.render({ x: [0, 4], y: [0, 10], curves: [{ id: 'f', expr: 'x^2', color: 'blue' }], shade: { from: 1, to: 3, label: 'Area' } });
  assert.ok(gSmooth.parts.some(([k]) => k === 'shade'));
  const gRect = COMPONENTS.graph.render({ x: [0, 4], y: [0, 10], curves: [{ id: 'f', expr: 'x^2', color: 'blue' }], shade: { from: 1, to: 3, rectangles: 5 } });
  assert.ok(gRect.parts.find(([k]) => k === 'shade')[1].includes('<rect'));
  assert.ok(COMPONENTS.graph.check({ x: [0, 4], y: [0, 10], shade: { from: 3, to: 1 } }).length > 0);
  for (const [name, c] of Object.entries(COMPONENTS)) {
    const f = composeFigure([{ component: name, id: 'c1', params: c.example }], new Set());
    assert.ok(f.w > 0 && f.h > 0 && !/NaN|undefined/.test(f.inner), `${name} composeFigure failed`);
  }
  for (const direction of ['right', 'down', 'cycle']) {
    const r = COMPONENTS.diagram.render({ ...COMPONENTS.diagram.example, direction });
    assert.deepEqual(r.parts.map(([k]) => k), ['q', 'E', 'F', 'q_E', 'E_F', 'caption']);
    assert.ok(!/NaN|undefined/.test(JSON.stringify(r)), `diagram ${direction}`);
  }
  assert.match(COMPONENTS.diagram.check({ nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], arrows: [{ from: 'a', to: 'c' }] })[0].message, /"c"/);
  assert.deepEqual(COMPONENTS.sketch.render(COMPONENTS.sketch.example).parts.map(([k]) => k), ['path', 'step', 'F', 'th', 'caption']);
  assert.match(COMPONENTS.sketch.check({ x: [0, 4], y: [0, 4], shapes: [{ id: 'p', kind: 'point', at: [9, 1] }] })[0].message, /outside the window/);
  assert.match(COMPONENTS.sketch.check({ x: [0, 4], y: [0, 4], shapes: [{ id: 'c', kind: 'circle', at: [1, 1] }] })[0].message, /needs r/);
  assert.match(COMPONENTS.sketch.check({ x: [0, 4], y: [0, 4], shapes: [{ id: 'c', kind: 'curve', expr: 'foo(x)' }] })[0].message, /curve "c"/);
  const fld = COMPONENTS.field.render(COMPONENTS.field.example);
  assert.deepEqual(fld.parts.map(([k]) => k), ['axes', 'arrows', 'loop', 'caption']);
  assert.ok(!/NaN|undefined/.test(JSON.stringify(fld)));
  assert.ok(COMPONENTS.field.check({ x: [0, 1], y: [0, 1], fx: 'z', fy: 'x' }).length > 0);
  const b = { role: 'step', beats: [{ say: 'Look.', show: [{ type: 'number_line', id: 'nl', min: 0, max: 20, step: 2, points: [{ id: 'p', value: 13.5 }] }] }] };
  assert.ok(checkBoardNumbers(b, 0, []).errors.some((e) => e.number === '13.5'));
});

test('fixes: spoken minus fractions, derived :sf suffixes, text-fact derived, and cues missing "do"', () => {
  assert.deepEqual(numbersIn('minus ln x over 2 gives minus 1 over 2x and x minus 2', { spoken: true }), ['2', '1', '2', '2']);
  assert.deepEqual(numbersIn('Delta U is minus 45.00', { spoken: true }), ['-45.00']);

  const plan = {
    facts: { arc_length_exact: { value: 'log(2)/2 + 3/4' }, arc_length_decimal: { value: 1.09657359 } },
    boards: [{
      role: 'step',
      title: 'Step',
      beats: [{
        say: 'The top is a perfect square, giving 1.097.',
        show: [{ type: 'math', id: 'sqrtline', tex: 'L = 1.097' }],
        cues: [{ at: 'perfect square', target: 'sqrtline' }],
      }],
      derived: [
        { name: 'L_total', expr: 'arc_length_exact', unit: '' },
        { name: 'L_value', expr: 'arc_length_decimal:4', unit: '' },
        { name: 'bad_ref', expr: 'made_up_name + 1', unit: '' },
      ],
    }],
  };
  const fixes = normalize(plan);
  assert.ok(fixes.some((f) => f.includes('dropped non-numeric fact reference')), fixes.join('\n'));
  assert.ok(fixes.some((f) => f.includes('precision suffix stripped')), fixes.join('\n'));
  assert.ok(fixes.some((f) => f.includes('missing "do" defaulted to "highlight"')), fixes.join('\n'));
  assert.equal(plan.boards[0].beats[0].cues[0].do, 'highlight');
  assert.deepEqual(plan.boards[0].derived.map((d) => [d.name, d.expr]), [['L_value', 'arc_length_decimal'], ['bad_ref', 'made_up_name + 1']]);
});

test('question-board: preserves printed question number, keeps $...$ KaTeX intact, and reads calculus naturally', () => {
  const qCalc = {
    id: 'q01',
    text: '3. If $F(x) = \\int_1^{\\sin(x^2)} \\sqrt{1 + t^4}\\,dt$, then $F\'(x) = ?$',
    options: ['(a) $2\\sin^3(x^2)$', '(b) $2x\\cos(x^2)\\sqrt{1 + \\sin^4(x^2)}$'],
  };
  assert.equal(sharedQuestionNumberOf(qCalc), 3);
  const qb = questionBoard(qCalc, { style: 'quick' });
  assert.ok(qb && qb.board.title === 'Question 3');
  assert.match(qb.board.beats[0].say, /^Question three\./);
  assert.doesNotMatch(qb.board.beats[0].say, /sqrt|integral_|lim_/i);
  assert.ok(!/^3\./.test(qb.board.beats[0].show[0].text), qb.board.beats[0].show[0].text);
  assert.match(qb.board.beats[0].show[0].text, /\\int_1\^\{\\sin\(x\^2\)\}/);
  assert.deepEqual(qb.board.beats[0].show[1].items, ['$2\\sin^3(x^2)$', '$2x\\cos(x^2)\\sqrt{1 + \\sin^4(x^2)}$']);

  const riemann = synthesizeReading({ text: '2. \\lim_{n\\to\\infty} \\sum_{k=1}^{n} \\frac{n}{n^2+k^2} = ?' });
  assert.match(riemann.spoken, /limit as n approaches infinity/);
  assert.match(riemann.spoken, /sum from k equals 1 to n/);
  assert.doesNotMatch(riemann.spoken, /[_^\\{}]/);
});

test('question-board: synthesizeReading handles compound integral limits, trig powers, ions; answerBoard handles exact', () => {
  const ftc = synthesizeReading({ text: "3. If $F(x) = \\int_1^{\\sin(x^2)} \\sqrt{1 + t^4}\\,dt$, then $F'(x) = ?$" });
  assert.match(ftc.spoken, /the integral from 1 to sine of x squared of/);
  assert.doesNotMatch(ftc.spoken, /[_^\\{}]/);

  const trig = synthesizeReading({ text: 'Evaluate $\\sin^4(x^2) + \\cos^2(\\theta)$.' });
  assert.match(trig.spoken, /sine to the fourth of x squared/i);
  assert.match(trig.spoken, /cosine squared of theta/i);
  assert.doesNotMatch(trig.spoken, /[_^\\{}]/);

  const ions = synthesizeReading({ text: 'Compare $Li^{2+}$, $Fe^{3+}$, and $SO_4^{2-}$.' });
  assert.doesNotMatch(ions.spoken, /[_^\\{}]/);
  assert.match(ions.spoken, /lithium two plus|Li 2 plus/i);
  assert.match(ions.spoken, /iron three plus|Fe 3 plus/i);
  assert.match(ions.spoken, /sulfate|SO 4 2 minus/i);

  const symBoard = answerBoard({ source: { options: [] } }, { option: null, value: null, exact: '2x cos(x^2)' });
  assert.ok(symBoard && symBoard.role === 'answer');
  assert.equal(symBoard.beats[0].show[0].kind, 'answer');
  assert.equal(symBoard.beats[0].show[0].text, '$2x cos(x^2)$');
  assert.match(symBoard.beats[0].say, /^The answer is 2x cosine of x squared\.$/);

  const proseBoard = answerBoard({ source: { options: [] } }, { option: null, value: null, exact: 'converges by the ratio test' });
  assert.equal(proseBoard.beats[0].show[0].text, 'converges by the ratio test');
  assert.equal(proseBoard.beats[0].say, 'The answer is converges by the ratio test.');

  assert.equal(answerBoard({ source: { options: [] } }, { option: null, value: null }), null);
});

test('libra-tts settings expose Libra voices/tones cleanly and normalize legacy Gemini choices', () => {
  const libraList = settingsFor('libra-tts');
  const voice = libraList.find((s) => s.key === 'voice');
  const tone = libraList.find((s) => s.key === 'tone');
  assert.equal(voice.default, 'nina');
  assert.deepEqual(Object.keys(voice.choices), ['nina', 'sofia', 'aliya', 'maya', 'omar', 'jon', 'bob', 'sam']);
  assert.equal(tone.default, 'warm');
  assert.equal(tone.allowText, undefined);
  assert.ok('documentary' in tone.choices && !('lively' in tone.choices));

  const s1 = resolveSettings({ settings: { ttsModel: 'libra-tts' } }, { voice: 'Omar', tone: 'documentary' });
  assert.deepEqual(s1.voice, { model: 'libra-tts', name: 'omar', style: 'documentary', tone: 'documentary' });

  const s2 = resolveSettings({ voice: { model: 'libra-tts', name: 'Charon', style: 'warm, lively teacher' } });
  assert.equal(s2.voice.name, 'aliya');
  assert.equal(s2.voice.style, 'cheerful');
  assert.equal(s2.suffix, '');

  const s3 = resolveSettings({ settings: { ttsModel: 'libra-tts' } }, { tone: 'lively' });
  assert.equal(s3.voice.style, 'cheerful');

  assert.throws(() => resolveSettings({ settings: { ttsModel: 'libra-tts' } }, { voice: 'invalid-voice' }), /not one of/);
});

test('kokoro settings offer Kokoro voices, and a voice saved for another narrator becomes the default', () => {
  const voice = settingsFor('kokoro').find((s) => s.key === 'voice');
  assert.equal(voice.default, 'af_heart');
  assert.ok('bm_george' in voice.choices && !('Charon' in voice.choices));
  assert.equal(resolveSettings({ settings: { ttsModel: 'kokoro' } }, { voice: 'am_michael' }).voice.name, 'am_michael');
  const legacy = resolveSettings({ voice: { model: 'kokoro', name: 'Charon', style: 'warm' } });
  assert.equal(legacy.voice.name, 'af_heart');
  assert.equal(legacy.voice.model, 'kokoro');
});

test('fixes: strips math delimiters, speaks π/∞/≤, fixes cue action, colours inside math, and hoists stray/empty beats', () => {
  const plan = structuredClone(ref);
  plan.colors.green = 'result';
  plan.boards[1] = {
    role: 'idea',
    title: 'Key trick',
    beats: [
      { say: 'Use π and ∞ when x ≤ 3.' },
      { say: '' , show: [{ type: 'text', text: '$\\dfrac{{green|2}}{{blue|3}}$ and \\green{f = $\\ln 3$}' }] },
      { type: 'math', tex: '$$\\green{y} = x^2$$' },
      { say: 'Highlight the heat.', show: [{ type: 'math', tex: '$a = 1$' }], cues: [{ action: 'highlight', target: 'id', at: 'heat' }] },
    ],
  };
  const fixes = normalize(plan);
  const b = plan.boards[1];
  assert.equal(b.beats.length, 2);
  assert.equal(b.beats[0].say, 'Use [[π|pi]] and [[∞|infinity]] when x [[≤|less than or equal to]] 3.');
  assert.equal(b.beats[0].show.length, 2);
  assert.equal(b.beats[0].show[0].text, '$\\dfrac{\\green{2}}{\\blue{3}}$ and {green|f = $\\ln 3$}');
  assert.equal(b.beats[0].show[1].tex, '\\green{y} = x^2');
  assert.equal(b.beats[1].show[0].tex, 'a = 1');
  assert.equal(b.beats[1].cues[0].do, 'highlight');
  assert.equal(b.beats[1].cues[0].action, undefined);
  assert.ok(fixes.some((f) => f.includes('hoisted stray "math"')), fixes.join('\n'));
  assert.ok(fixes.some((f) => f.includes('folded empty-narration beat')), fixes.join('\n'));
  assert.ok(fixes.some((f) => f.includes('"action" -> "do"')), fixes.join('\n'));
});

test('security & caches: KaTeX trust:false blocks javascript hrefs, escapeInlineJson neutralizes </script>, effectiveStyle memoized, validator emits structured codes', () => {
  // H1: KaTeX trust:false blocks \href / \htmlClass links while allowing \textcolor / \ce macros.
  assert.doesNotMatch(tex('\\href{javascript:alert(1)}{click}'), /<a\b|\bhref=/i);
  assert.doesNotMatch(tex('\\htmlClass{evil}{x}'), /class="[^"]*\bevil\b/);
  assert.match(tex('\\blue{x} + \\ce{H2O}'), /#4cb4ff/);
  assert.equal(escapeHtml('<script>"x"</script>'), '&lt;script&gt;&quot;x&quot;&lt;/script&gt;');
  const inline = escapeInlineJson({ text: '</script><img onerror=alert(1)>' });
  assert.doesNotMatch(inline, /<\/script>/i);
  assert.deepEqual(JSON.parse(inline), { text: '</script><img onerror=alert(1)>' });

  // P4: effectiveStyle memoizes & freezes its return value.
  const s1 = effectiveStyle('quick', { recap: false });
  const s2 = effectiveStyle('quick', { recap: false });
  assert.equal(s1, s2);
  assert.ok(Object.isFrozen(s1));

  // R9: validator attaches stable error codes for deterministic fixing.
  const bad = structuredClone(ref);
  bad.boards[1].beats[0].cues = [{ do: 'highlight', target: 'no_such_id', at: 'phrase not spoken' }];
  const rep = validateBoard(bad, 1);
  assert.ok(rep.errors.some((e) => e.code === 'AT_NOT_IN_SAY'));
  assert.ok(rep.errors.some((e) => e.code === 'UNKNOWN_ID' && e.head === 'no_such_id'));
});
await test('live coercion: code given as "code" and a sketch angle given by its arms are put in the schema form', async () => {
  const { coerceBoardText } = await import('./fix.mjs');
  const board = { role: 'build', title: 'T', beats: [{ say: 'x', show: [
    { type: 'code', code: 'def f(n):\n    return n\n' },
    { type: 'sketch', id: 's', x: [0, 10], y: [0, 6], shapes: [
      { id: 'a', kind: 'angle', at: [0, 0], from: [1, 1], to: [1, 0] },
      { id: 'b', kind: 'angle', at: [0, 0], start: 0, end: 30 },
      { id: 'r', kind: 'rect', points: [[1, 1], [2, 3]] },
      { id: 'p', kind: 'point', at: [4, 7.2], color: 'red' }] },
    { type: 'math', tex: 'Q = \\frac{\\text{orange|[HI]}^2}{2}' },
  ] }] };
  board.beats[0].show.push({ type: 'math', tex: '150\\ \\text{N·m}' });
  board.beats[0].cues = [{ do: 'highlight', target: null }];
  assert.equal(coerceBoardText(board).length, 8);
  assert.equal(board.beats[0].show[3].tex, '150\\ \\text{N}\\cdot\\text{m}');
  assert.deepEqual(board.beats[0].cues, []);
  assert.deepEqual(board.beats[0].show[1].y, [0, 8]);
  assert.equal(board.beats[0].show[1].shapes[3].color, 'pink');
  assert.deepEqual(board.beats[0].show[1].shapes[2], { id: 'r', kind: 'rect', from: [1, 1], to: [2, 3] });
  assert.equal(board.beats[0].show[2].tex, 'Q = \\frac{\\orange{\\text{[HI]}}^2}{2}');
  assert.deepEqual(board.beats[0].show[0], { type: 'code', lines: ['def f(n):', '    return n'] });
  assert.deepEqual(board.beats[0].show[1].shapes[0], { id: 'a', kind: 'angle', at: [0, 0], start: 0, end: 45 });
  assert.deepEqual(board.beats[0].show[1].shapes[1], { id: 'b', kind: 'angle', at: [0, 0], start: 0, end: 30 });
});
await test('a full column is split over the two columns without a model call', async () => {
  const { fixBoard } = await import('./fix.mjs');
  const mk = (n) => ({ boards: [{ role: 'build', title: 'T', beats: [{ say: 'x', show: Array.from({ length: n }, () => ({ type: 'math', tex: 'a' })) }] }] });
  const report = { errors: [{ path: 'boards[0]', code: 'COLUMN_FULL', message: 'too much in one column to fit the board' }] };
  const plan = mk(9);
  assert.equal(fixBoard(plan, 0, report).length, 1);
  assert.deepEqual(plan.boards[0].beats[0].show.map((b) => b.side || 'left'), [...Array(5).fill('left'), ...Array(4).fill('right')]);
  const tooMuch = mk(16);
  assert.equal(fixBoard(tooMuch, 0, report).length, 0); // does not fit in two columns either: left for the writer
  assert.ok(tooMuch.boards[0].beats[0].show.every((b) => !b.side));
});
test('a lesson\'s length is judged by its own budget; the engine\'s opening card is outside the template', () => {
  const words = (plan) => validatePlan(plan).warnings.concat(validatePlan(plan).errors).filter((e) => /spoken words/.test(e.message)).map((e) => e.message);
  // The reference lesson is long for a teach lesson's lower bound only when its budget says it should be short.
  assert.deepEqual(words(ref), []);
  const short = { ...structuredClone(ref), budget: { boards: [3, 5], words: [120, 260] } };
  assert.match(words(short)[0], /this lesson's budget is about 120–260/);
  // A topic lesson may open with the engine's card; the template's own first board (the hook) comes right after it.
  const { title, goal, knows, plan: _, hook, example, next, ...topic } = JSON.parse(readFileSync(new URL('../ai/examples/compact-topic.json', import.meta.url), 'utf8'));
  for (const b of topic.boards) prepareBoard(topic, b);
  const card = questionBoardOf({ topic: 'Derivatives', knows: '' });
  const order = (plan) => { const r = validatePlan(plan); assert.ok(r.stats, JSON.stringify(r.errors.slice(0, 3))); return r.errors.filter((e) => /first board|cannot come after|not part of/.test(e.message)).map((e) => e.message); };
  assert.deepEqual(order({ ...topic, boards: [card, ...topic.boards] }), []);
  assert.deepEqual(order(topic), []);
  assert.match(order({ ...topic, boards: [topic.boards[1], card, ...topic.boards] })[0] || '', /title/);
});
test('shared expr evaluator: zero-dependency parsing, caching, prototype safety, and components re-export', () => {
  assert.equal(sharedEvalExpr, evalExpr);
  assert.equal(sharedEvalExpr('x^2 + 2(x - 1)', 3), 13);
  assert.equal(typeof sharedParseExpr('sin(x) + cos(x)'), 'function');
  assert.deepEqual(sharedExprNames('a*sin(x) + b + pi + e'), ['a', 'x', 'b']);
  assert.throws(() => sharedEvalExpr('toString(1)', {}), /cannot read|unknown name|unexpected|needs/);
  assert.throws(() => sharedEvalExpr('constructor', {}), /unknown name/);
  assert.throws(() => sharedEvalExpr('__proto__', {}), /unknown name/);
  assert.throws(() => sharedEvalExpr('2 * k', Object.create({ k: 5 })), /unknown name "k"/);
});

test('bars: renders Not to scale only when a segment is clamped to minimum width', () => {
  const clamped = COMPONENTS.bars.render({
    rows: [
      { label: 'Total', segments: [{ value: 100, label: '100', color: 'blue' }] },
      { label: 'Split', segments: [{ value: 98, label: '98', color: 'orange' }, { value: 2, label: '2', color: 'green' }] },
    ],
    guide: true,
  });
  assert.ok(clamped.parts.some(([k, svg]) => k === 'scale_note' && svg.includes('Not to scale')));

  const proportional = COMPONENTS.bars.render({
    rows: [
      { label: 'Total', segments: [{ value: 100, label: '100', color: 'blue' }] },
      { label: 'Split', segments: [{ value: 98, label: '98', color: 'orange' }, { value: 2, label: '2', color: 'green' }] },
    ],
    proportional: true,
  });
  assert.ok(!proportional.parts.some(([k, svg]) => k === 'scale_note' || svg.includes('Not to scale')));

  const unclamped = COMPONENTS.bars.render({
    rows: [{ label: 'Even', segments: [{ value: 60, label: '60' }, { value: 40, label: '40' }] }],
  });
  assert.ok(!unclamped.parts.some(([k, svg]) => k === 'scale_note' || svg.includes('Not to scale')));
});

test('compile: graph, field, number_line, bars, and multi-component figure carry valid data-fig JSON', () => {
  const blocks = [
    { type: 'graph', id: 'g', ...COMPONENTS.graph.example },
    { type: 'field', id: 'fld', ...COMPONENTS.field.example },
    { type: 'number_line', id: 'nl', ...COMPONENTS.number_line.example },
    { type: 'bars', id: 'b', ...COMPONENTS.bars.example },
    { type: 'figure', id: 'fig', items: [
      { type: 'bars', id: 'fb', ...COMPONENTS.bars.example },
      { type: 'number_line', id: 'fnl', ...COMPONENTS.number_line.example },
    ] },
  ];
  const plan = structuredClone(ref);
  plan.boards[0].beats[0].show.push(...blocks);
  const { part } = compilePlan(plan);
  const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const getFig = (id) => {
    const html = part.scenes[0].beats[0].items.find((x) => x.id === `p0_${id}`).html;
    const m = /data-fig='([^']*)'/.exec(html);
    assert.ok(m, `${id} missing data-fig`);
    return JSON.parse(decode(m[1]));
  };
  for (const kind of ['graph', 'field', 'number_line', 'bars']) {
    const entry = blocks.find((x) => x.type === kind);
    const { type, id, ...params } = entry;
    assert.deepEqual(getFig(id), { component: kind, id, params });
  }
  const fig = getFig('fig');
  assert.ok(Array.isArray(fig) && fig.length === 2);
  assert.deepEqual(fig.map((x) => [x.component, x.id]), [['bars', 'fb'], ['number_line', 'fnl']]);
  assert.deepEqual(fig[0].params, COMPONENTS.bars.example);
  assert.deepEqual(fig[1].params, COMPONENTS.number_line.example);
});

await test('build: tl.scenes carries role and tl.pauses carries sceneId, role, and optId when options exist', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tl-meta-'));
  try {
    const plan = structuredClone(ref);
    // Ensure one board with options has a pause and one without options has a pause.
    const scenes = compilePlan(plan).part.scenes;
    const lesson = { voice: { model: 'fake' }, pace: false, short: 'Test' };
    const tl = await buildPart(lesson, { label: 'Q1', topic: 'Test', scenes }, dir, { log: () => {} });
    assert.deepEqual(tl.scenes.map((s) => s.role), plan.boards.map((b) => b.role));
    assert.ok(tl.pauses.length >= 1);
    for (const p of tl.pauses) {
      const sc = tl.scenes.find((s) => s.id === p.sceneId);
      assert.ok(sc, `pause references missing scene ${p.sceneId}`);
      assert.equal(p.role, sc.role);
      const bi = Number(p.sceneId.slice(1));
      const hasOpts = plan.boards[bi].beats.some((bt) => (bt.show || []).some((b) => b.type === 'options'));
      if (hasOpts) assert.ok(typeof p.optId === 'string' && p.optId.length > 0);
      else assert.equal(p.optId, undefined);
    }
    // Verify async streaming joinSegments preserves role, sceneId, and optId across segments.
    const b0 = scenes[0];
    b0.beats[0].items.push({ kind: 'pause', secs: 3 });
    const s0 = await buildSegment(lesson, b0, 0, dir, { log: () => {}, keepPcm: true });
    const s1 = await buildSegment(lesson, scenes[1], 1, dir, { log: () => {}, keepPcm: true });
    const joined = await joinSegments(lesson, { label: 'Q1', topic: 'Test', scenes: [b0, scenes[1]] }, [s0, s1], dir);
    assert.equal(joined.scenes[0].role, plan.boards[0].role);
    assert.equal(joined.pauses[0].sceneId, 's0');
    assert.equal(joined.pauses[0].role, plan.boards[0].role);
    assert.ok(joined.pauses[0].optId, 'options board pause must preserve optId');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test('runtime: skips hidden scenes, tracks activeBlock, handles .dim-soft focus rules, orbit deltas, embed mode, and keeps webdriver clean', async () => {
  const src = readFileSync(new URL('../runtime.js', import.meta.url), 'utf8');
  const makeClassList = (initial = []) => {
    const set = new Set(initial);
    return {
      add: (...cs) => cs.forEach((c) => set.add(c)),
      remove: (...cs) => cs.forEach((c) => set.delete(c)),
      toggle: (c, force) => { const on = force === undefined ? !set.has(c) : !!force; if (on) set.add(c); else set.delete(c); return on; },
      contains: (c) => set.has(c),
      has: (c) => set.has(c),
    };
  };
  const makeEl = (id, { rev = '', cls = [], parent = null, match = '' } = {}) => {
    const children = [];
    const el = {
      id, children, parentElement: parent, classList: makeClassList(cls),
      style: { setProperty(k, v) { this[k] = v; } },
      dataset: {},
      clientWidth: 400, clientHeight: 400, scrollWidth: 100, scrollHeight: 100,
      firstElementChild: null, lastElementChild: null,
      append(...nodes) { for (const x of nodes) { x.parentElement = el; children.push(x); } el.firstElementChild = children[0] || null; el.lastElementChild = children.at(-1) || null; },
      contains(target) { let cur = target; while (cur) { if (cur === el) return true; cur = cur.parentElement; } return false; },
      closest(sel) {
        let cur = el;
        while (cur) { if (sel === '.blk' && cur.classList.contains('blk')) return cur; cur = cur.parentElement; }
        return null;
      },
      matches(sel) { return sel.split(',').some((s) => s.trim() === match || (s.trim().startsWith('.') && el.classList.contains(s.trim().slice(1)))); },
      querySelector(sel) {
        if (sel === 'i') return this._i ||= makeEl(`${id}-i`);
        if (sel === 'span') return this._span ||= makeEl(`${id}-span`);
        if (sel === '.mol') return children.find((c) => c.classList.contains('mol')) || null;
        if (sel === '.txt, .list, .note') return children.some((c) => ['txt', 'list', 'note'].some((k) => c.classList.contains(k))) ? children[0] : null;
        if (sel === 'svg, .mol, .box.answer, .picked, .struck') {
          return children.some((c) => c.tag === 'svg' || c.classList.contains('mol') || (c.classList.contains('box') && c.classList.contains('answer')) || c.classList.contains('picked') || c.classList.contains('struck')) ? children[0] : null;
        }
        return null;
      },
      querySelectorAll(sel) {
        if (sel === '.w') return rev === 'words' ? [makeEl(`${id}-w`)] : [];
        if (sel === '.row, .opt') return [];
        if (sel === '.d, .f') return [];
        return [];
      },
      getBoundingClientRect: () => ({ top: 0, bottom: 100 }),
    };
    if (parent) parent.append(el);
    return el;
  };
  const runRuntime = async ({ webdriver = false, embedded = false } = {}) => {
    const els = new Map();
    const reg = (e) => { els.set(e.id, e); return e; };
    const main = reg(makeEl('main'));
    const s0 = reg(makeEl('s0', { parent: main }));
    const col0 = reg(makeEl('col0', { parent: s0, cls: ['col'] }));
    const bTxt1 = reg(makeEl('bTxt1', { rev: 'words', cls: ['blk'], parent: col0 }));
    makeEl('bTxt1-p', { cls: ['txt'], parent: bTxt1 });
    const bMath1 = reg(makeEl('bMath1', { rev: 'wipe', cls: ['blk'], parent: col0 }));
    const bSvg = reg(makeEl('bSvg', { rev: 'draw', cls: ['blk'], parent: col0 }));
    bSvg.append(Object.assign(makeEl('bSvg-svg'), { tag: 'svg' }));
    const bAns = reg(makeEl('bAns', { rev: 'words', cls: ['blk'], parent: col0 }));
    makeEl('bAns-box', { cls: ['box', 'answer'], parent: bAns });
    const bTxt2 = reg(makeEl('bTxt2', { rev: 'words', cls: ['blk'], parent: col0 }));
    makeEl('bTxt2-p', { cls: ['txt'], parent: bTxt2 });

    const s1 = reg(makeEl('s1', { parent: main }));
    const col1 = reg(makeEl('col1', { parent: s1, cls: ['col'] }));
    const bS1 = reg(makeEl('bS1', { rev: 'words', cls: ['blk'], parent: col1 }));
    makeEl('bS1-p', { cls: ['txt'], parent: bS1 });
    const bS1b = reg(makeEl('bS1b', { rev: 'wipe', cls: ['blk'], parent: col1 }));

    const subEl = reg(makeEl('sub'));
    const subSpan = makeEl('sub-span', { parent: subEl });
    const pauseEl = reg(makeEl('pause'));
    const barEl = reg(makeEl('bar'));
    const body = { classList: makeClassList(), addEventListener() {} };
    const document = {
      body, fonts: { ready: Promise.resolve() }, addEventListener() {},
      getElementById: (id) => els.get(id) || makeEl(id),
      querySelector: (sel) => (sel === '#sub span' ? subSpan : sel === 'main' ? main : null),
      querySelectorAll: () => [],
      createElement: () => makeEl('tmp'),
    };
    const tl = {
      dur: 20, audio: 'a.m4a',
      scenes: [
        { id: 's0', role: 'step', t0: 0, t1: 10 },
        { id: 's1', role: 'step', t0: 10, t1: 20 },
      ],
      blocks: [
        { id: 'bTxt1', rev: 'words', t0: 1, t1: 2 },
        { id: 'bMath1', rev: 'wipe', t0: 3, t1: 4 },
        { id: 'bSvg', rev: 'draw', t0: 4, t1: 5 },
        { id: 'bAns', rev: 'words', t0: 4.5, t1: 5 },
        { id: 'bTxt2', rev: 'words', t0: 6, t1: 7 },
        { id: 'bS1', rev: 'words', t0: 11, t1: 12 },
        { id: 'bS1b', rev: 'wipe', t0: 13, t1: 14 },
      ],
      ops: [{ id: 'bTxt1', op: 'hl', t: 2, dur: 0.3, hold: 3 }],
      subs: [],
      pauses: [{ t0: 9, t1: 10, sceneId: 's0', role: 'step', optId: 'p0_opts' }, { t0: 15, t1: 16, sceneId: 's1', role: 'step' }],
    };
    class Audio extends EventTarget { constructor() { super(); this.currentTime = 0; } play() { return Promise.resolve(); } pause() {} }
    const win = { TL: tl };
    win.parent = embedded ? {} : win;
    const AsyncFunction = (async () => {}).constructor;
    await new AsyncFunction('window', 'document', 'navigator', 'Audio', 'requestAnimationFrame', src)(win, document, { webdriver }, Audio, () => {});
    return { win, body, els, bTxt1, bMath1, bSvg, bAns, bTxt2, bS1, bS1b, s0, s1 };
  };

  // Interactive mode checks
  const inter = await runRuntime({ webdriver: false, embedded: true });
  assert.ok(inter.body.classList.contains('player-embed'), 'embedded iframe auto-enables player-embed');
  inter.win.player.setEmbed(false);
  assert.ok(!inter.body.classList.contains('player-embed'));
  inter.win.player.setEmbed(true);
  assert.ok(inter.body.classList.contains('player-embed'));

  // Hidden scene skipped on seek(4.8): s1 block visibility stays unset.
  inter.win.seek(4.8);
  assert.equal(inter.bS1.style.visibility, undefined, 'hidden scene block must not be updated');
  assert.equal(inter.win.player.state().activeBlock, 'bAns');
  // bTxt1 has active hl (t=4.8, o.t=2, hold=3 -> active until 5.5), so it must NOT dim.
  assert.ok(!inter.bTxt1.classList.contains('dim-soft'), 'active hl prevents dim-soft');
  assert.ok(!inter.bMath1.classList.contains('dim-soft'), 'latest math stays bright');
  assert.ok(!inter.bSvg.classList.contains('dim-soft'), 'svg never dims');
  assert.ok(!inter.bAns.classList.contains('dim-soft'), 'box.answer never dims');

  // At t=6.5, bTxt2 is latest and bTxt1 hl has expired (5.5), so both bTxt1 and bMath1 gently dim.
  inter.win.seek(6.5);
  assert.equal(inter.win.player.state().activeBlock, 'bTxt2');
  assert.ok(inter.bTxt1.classList.contains('dim-soft'));
  assert.ok(inter.bMath1.classList.contains('dim-soft'));
  assert.ok(!inter.bSvg.classList.contains('dim-soft'));
  assert.ok(!inter.bAns.classList.contains('dim-soft'));
  assert.ok(!inter.bTxt2.classList.contains('dim-soft'));

  // Opt-out class removes dim-soft.
  inter.body.classList.add('no-focus-dim');
  inter.win.seek(6.5);
  assert.ok(!inter.bTxt1.classList.contains('dim-soft'));
  assert.ok(!inter.bMath1.classList.contains('dim-soft'));
  inter.body.classList.remove('no-focus-dim');

  // Transitioning out of s0 resets dim-soft & hl classes on s0.
  inter.win.seek(14);
  assert.ok(!inter.bTxt1.classList.contains('dim-soft'));
  assert.ok(!inter.bTxt1.classList.contains('hl'));
  assert.ok(inter.bS1.classList.contains('dim-soft'));
  assert.equal(inter.win.player.state().activeBlock, 'bS1b');

  // orbitMolecule & resetOrbit exist and do not throw.
  inter.win.player.orbitMolecule(100, -50);
  inter.win.player.resetOrbit();

  // cutRange preserves role/sceneId/optId on surviving shifted pauses & scenes.
  inter.win.cutRange(0, 10);
  assert.equal(inter.win.TL.scenes.length, 1);
  assert.equal(inter.win.TL.scenes[0].role, 'step');
  assert.equal(inter.win.TL.scenes[0].t0, 0);
  assert.equal(inter.win.TL.pauses.length, 1);
  assert.deepEqual(inter.win.TL.pauses[0], { t0: 5, t1: 6, sceneId: 's1', role: 'step' });

  // Headless webdriver mode: no player-embed, no dim-soft, no player API.
  const head = await runRuntime({ webdriver: true, embedded: true });
  assert.ok(!head.body.classList.contains('player-embed'), 'webdriver must not enable player-embed');
  assert.equal(head.win.player, undefined, 'webdriver must not attach player API');
  head.win.seek(6.5);
  assert.ok(!head.bTxt1.classList.contains('dim-soft'), 'webdriver must not dim blocks');
  assert.ok(!head.bMath1.classList.contains('dim-soft'), 'webdriver must not dim blocks');
});

test('compact wire format: prepareBoard expands shorthands, options, box.title, cue tuples, flat derived, single-object wrap, and aliases', () => {
  const plan = {
    ...structuredClone(ref),
    source: { text: 'Find v.', options: ['1 m/s', '2 m/s', '3 m/s'] },
    facts: { t0: { value: 2.1, unit: 's' }, v0: { value: 5.42, unit: 'm/s' } },
  };
  const board = {
    role: 'step',
    title: 'Step 1 of 1 · Compact',
    derived: { try_t: '2.1', v_f: ['5.42', 'm/s'] },
    beats: [
      {
        narration: 'Look at the formula and options, then pick option B.',
        blocks: { math: 'x = 2.1', id: 'm1', side: 'right', at: 'formula' },
        cues: { do: 'hl', target: 'm1', at: 'formula', hold: 4 },
      },
      {
        script: 'Check the list, code, box, and nested items.',
        show: [
          { text: 'Note here', id: 't1' },
          { list: ['one', 'two'], id: 'l1' },
          { code: ['x = 1', 'y = 2'], id: 'cd1' },
          { options: true, id: 'opt1' },
          { type: 'options', id: 'opt2', items: [] },
          { type: 'box', kind: 'answer', text: 'Done.', items: [{ text: 'nested' }] },
          { type: 'math', latex: 'a = 1' },
          { type: 'math', equation: 'b = 2' },
          { type: 'list', choices: ['c1', 'c2'] },
        ],
        cues: [
          ['foc', 't1', 'list', true],
          ['pt', 'l1', 'code', 'ignored-color'],
          ['sh', 'cd1'],
          ['dim', 't1'],
          ['ans', 'opt1.B', 'option B'],
          ['pk', 'opt2.B'],
          ['str', 'opt2.A'],
        ],
      },
    ],
  };
  prepareBoard(plan, board);
  assert.deepEqual(board.derived, [
    { name: 'try_t', expr: '2.1' },
    { name: 'v_f', expr: '5.42', unit: 'm/s' },
  ]);
  assert.deepEqual(board.beats[0].show, [{ type: 'math', tex: 'x = 2.1', id: 'm1', side: 'right', at: 'formula' }]);
  assert.deepEqual(board.beats[0].cues, [{ do: 'highlight', target: 'm1', at: 'formula', hold: 4 }]);
  const s = board.beats[1].show;
  assert.deepEqual(s[0], { type: 'text', text: 'Note here', id: 't1' });
  assert.deepEqual(s[1], { type: 'list', items: ['one', 'two'], id: 'l1' });
  assert.deepEqual(s[2], { type: 'code', lines: ['x = 1', 'y = 2'], id: 'cd1' });
  assert.deepEqual(s[3], { type: 'options', id: 'opt1', items: ['1 m/s', '2 m/s', '3 m/s'] });
  assert.deepEqual(s[4], { type: 'options', id: 'opt2', items: ['1 m/s', '2 m/s', '3 m/s'] });
  assert.equal(s[5].title, 'Result');
  assert.deepEqual(s[5].items, [{ type: 'text', text: 'nested' }]);
  assert.equal(s[6].tex, 'a = 1');
  assert.equal(s[7].tex, 'b = 2');
  assert.deepEqual(s[8].items, ['c1', 'c2']);
  assert.deepEqual(board.beats[1].cues, [
    { do: 'highlight', target: 't1', at: 'list', hold: 'forever' },
    { do: 'highlight', target: 'l1', at: 'code' },
    { do: 'reveal', target: 'cd1' },
    { do: 'dim', target: 't1' },
    { do: 'answer', target: 'opt1.B', at: 'option B' },
    { do: 'pick', target: 'opt2.B' },
    { do: 'strike', target: 'opt2.A' },
  ]);
  // Ambiguous 'hi' is no longer aliased to 'dim'.
  const hiCueBoard = { role: 'idea', title: 'Hi', beats: [{ say: 'Look here.', show: [{ text: 'A', id: 't1' }], cues: [['hi', 't1']] }] };
  prepareBoard(plan, hiCueBoard);
  assert.deepEqual(hiCueBoard.beats[0].cues, [{ do: 'hi', target: 't1' }]);
  // Optional box.title validates even without prepareBoard hydrating it.
  // Flat derived map placed inside a beat expands and settles onto board.derived with inline calc resolved.
  const beatDerivedPlan = { ...plan, boards: [{
    role: 'step', title: 'Step 1 of 1 · Beat derived',
    beats: [{ say: 'Multiply two by three.', show: [{ math: 'x = {{my_x}}' }], derived: { my_x: ['2 * 3', 'm'] } }],
  }] };
  prepareBoard(beatDerivedPlan, beatDerivedPlan.boards[0]);
  const bdRes = settleBoard(beatDerivedPlan, 0, lessonContext(beatDerivedPlan), null, { preserve: true });
  assert.equal(bdRes.report.errors.length, 0, JSON.stringify(bdRes.report.errors));
  assert.deepEqual(beatDerivedPlan.boards[0].derived[0], { name: 'my_x', expr: '2 * 3', unit: 'm' });
  assert.equal(beatDerivedPlan.boards[0].beats[0].show[0].tex, 'x = 6');
  assert.equal(beatDerivedPlan.boards[0].beats[0].derived, undefined);
  // Optional box.title validates even without prepareBoard hydrating it.
  const bareBox = { role: 'idea', title: 'Idea', beats: [{ say: 'Look.', show: [{ type: 'box', kind: 'idea', text: 'Plain.' }] }] };
  assert.deepEqual(validateBoard({ ...ref, boards: [bareBox] }, 0).errors, []);
});

test('column balancing: greedy bin-packer handles a middle drawing and fixBoard does not mutate caller values', async () => {
  const { fixBoard } = await import('./fix.mjs');
  const plan = {
    boards: [{
      role: 'build', title: 'Middle drawing',
      beats: [{
        say: 'Look.',
        show: [
          { type: 'math', tex: '1' },
          { type: 'math', tex: '2' },
          { type: 'math', tex: '3' },
          { type: 'sketch', id: 'sk', x: [0, 4], y: [0, 4], shapes: [{ id: 'p', kind: 'point', at: [1, 1] }] },
          { type: 'math', tex: '4' },
          { type: 'math', tex: '5' },
          { type: 'math', tex: '6' },
        ],
      }],
    }],
  };
  const report = { errors: [{ path: 'boards[0]', code: 'COLUMN_FULL', message: 'too much in one column' }] };
  assert.equal(fixBoard(plan, 0, report).length, 1);
  const sum = (side) => plan.boards[0].beats[0].show
    .filter((b) => (b.side === 'right' ? 'R' : 'L') === side)
    .reduce((a, b) => a + (b.type === 'sketch' ? 4 : 1), 0);
  assert.ok(sum('L') <= 7 && sum('R') <= 7, `loads L=${sum('L')} R=${sum('R')}`);

  const callerValues = [{ name: 'a', value: 16 }];
  const lhsPlan = {
    facts: { a: { value: 16 } },
    boards: [{ role: 'step', title: 'Step', beats: [{ say: 'Result 32.', show: [{ type: 'math', tex: '2 \\times 16 = 32' }] }] }],
  };
  fixBoard(lhsPlan, 0, { errors: [{ path: 'boards[0].beats[0] show[0]', number: '32', message: '32 is not a computed value' }] }, { values: callerValues });
  assert.equal(callerValues.length, 1);
});

test('components & validator: field batches arrows into 1 path, sketch curve checks exprNames, validateBoard walks labels', () => {
  const fld = COMPONENTS.field.render(COMPONENTS.field.example);
  const arrowsSvg = fld.parts.find(([k]) => k === 'arrows')[1];
  assert.equal((arrowsSvg.match(/<path\b/g) || []).length, 1, 'field arrows should be batched into 1 <path>');
  assert.match(COMPONENTS.sketch.check({ x: [0, 4], y: [0, 4], shapes: [{ id: 'c', kind: 'curve', expr: 'a*x' }] })[0].message, /uses a; a curve is a function of x only/);
  assert.ok(boardStrings({ type: 'text', text: 'hi 42', color: 'blue' }).includes('hi 42'));

  const badLabel = structuredClone(ref);
  badLabel.boards[1].beats[0].show.push({ type: 'sketch', id: 'lbltest', x: [0, 4], y: [0, 4], shapes: [{ id: 'p', kind: 'point', at: [1, 1], label: '$x$' }] });
  assert.ok(validateBoard(badLabel, 1).errors.some((e) => /drawing labels are plain text: "label":"\$x\$"/.test(e.message)));
});

test('question-board: synthesizeReading numbers repeated quantity categories sequentially', () => {
  const syn = synthesizeReading({ text: 'A 10 g sample reacts with 20 g of water.' });
  assert.deepEqual(syn.quantities.map((q) => q.means), ['first mass', 'second mass']);
});

await test('runtime: idle loop skips redundant seek, ops stay cached, and fit binary-searches font size', async () => {
  const src = readFileSync(new URL('../runtime.js', import.meta.url), 'utf8');
  let rafCb = null;
  const makeClassList = (initial = []) => {
    const set = new Set(initial);
    return {
      adds: 0, removes: 0,
      add(...cs) { this.adds++; cs.forEach((c) => set.add(c)); },
      remove(...cs) { this.removes++; cs.forEach((c) => set.delete(c)); },
      toggle(c, f) { const on = f === undefined ? !set.has(c) : !!f; if (on) set.add(c); else set.delete(c); return on; },
      contains: (c) => set.has(c),
    };
  };
  const makeEl = (id, { cls = [], parent = null, wideAt = () => false, tallAt = () => false } = {}) => {
    const children = [];
    const el = {
      id, children, parentElement: parent, classList: makeClassList(cls),
      style: { fontSize: '', setProperty(k, v) { this[k] = v; } },
      dataset: {}, clientWidth: 100, clientHeight: 100,
      get scrollWidth() { return wideAt(this.style.fontSize) ? 200 : 80; },
      get scrollHeight() { return tallAt(this.style.fontSize) ? 200 : 80; },
      firstElementChild: null, lastElementChild: null,
      append(...ns) { for (const x of ns) { x.parentElement = el; children.push(x); } el.firstElementChild = children[0] || null; el.lastElementChild = children.at(-1) || null; },
      contains(t) { let cur = t; while (cur) { if (cur === el) return true; cur = cur.parentElement; } return false; },
      closest() { return null; },
      matches() { return false; },
      querySelector(sel) { return sel === 'i' ? (this._i ||= makeEl(`${id}-i`)) : sel === 'span' ? (this._span ||= makeEl(`${id}-s`)) : null; },
      querySelectorAll(sel) {
        if (sel === '.blk') return id === 'doc' ? [b1] : children;
        if (sel === '.scene .col, .col') return id === 'doc' ? [col] : [];
        return [];
      },
      getBoundingClientRect: () => ({ top: 0, bottom: 50 }),
    };
    if (parent) parent.append(el);
    return el;
  };
  const main = makeEl('main'), s0 = makeEl('s0', { parent: main });
  const col = makeEl('col', { parent: s0, cls: ['col'], tallAt: (fs) => parseFloat(fs || '16') > 13.6 });
  const b1 = makeEl('b1', { parent: col, cls: ['blk', 'rev-wipe'], wideAt: (fs) => parseFloat(fs || '1') > 0.75 });
  const subEl = makeEl('sub'), subSpan = makeEl('sub-span', { parent: subEl });
  const pauseEl = makeEl('pause'), barEl = makeEl('bar');
  const els = new Map([['main', main], ['s0', s0], ['col', col], ['b1', b1], ['sub', subEl], ['pause', pauseEl], ['bar', barEl]]);
  const document = {
    body: { classList: makeClassList(), addEventListener() {} },
    fonts: { ready: Promise.resolve() }, addEventListener() {},
    getElementById: (id) => els.get(id) || makeEl(id),
    querySelector: (sel) => (sel === '#sub span' ? subSpan : sel === 'main' ? main : null),
    querySelectorAll: (sel) => makeEl('doc').querySelectorAll(sel),
    createElement: () => makeEl('tmp'),
  };
  const tl = {
    dur: 10, audio: 'a.m4a',
    scenes: [{ id: 's0', role: 'idea', t0: 0, t1: 10 }],
    blocks: [{ id: 'b1', rev: 'wipe', t0: 0, t1: 1 }],
    ops: [{ id: 'b1', op: 'hl', t: 2, dur: 0.3, hold: 5 }],
    subs: [{ t0: 0, t1: 5, text: 'hello' }],
    pauses: [],
  };
  class Audio extends EventTarget { constructor() { super(); this.currentTime = 0; } play() { return Promise.resolve(); } pause() {} }
  const win = { TL: tl, parent: null };
  win.parent = win;
  const origGetComputedStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ fontSize: '16px', lineHeight: '20px' });
  try {
    const AsyncFunction = (async () => {}).constructor;
    await new AsyncFunction('window', 'document', 'navigator', 'Audio', 'requestAnimationFrame', src)(
      win, document, { webdriver: false }, Audio, (cb) => { rafCb = cb; },
    );
  } finally {
    globalThis.getComputedStyle = origGetComputedStyle;
  }
  assert.equal(b1.style.fontSize, '0.75em', 'fit binary-searches .blk fontSize');
  assert.equal(col.style.fontSize, '13.6px', 'fit binary-searches .col fontSize');

  // Verify idle loop skips redundant seek().
  let seeks = 0;
  const origSeek = win.seek;
  win.seek = (t) => { seeks++; origSeek(t); };
  rafCb(); // t=0 already rendered by initial loop() call
  assert.equal(seeks, 0, 'idle loop must skip seek when paused at unchanged t/rev');

  // Verify unchanged op classList is not stripped and re-added on repeated seek.
  win.seek(3);
  const addsAfterFirst = b1.classList.adds, removesAfterFirst = b1.classList.removes;
  assert.ok(b1.classList.contains('hl'));
  win.seek(3.1);
  assert.equal(b1.classList.adds, addsAfterFirst, 'unchanged active op must not re-add class');
  assert.equal(b1.classList.removes, removesAfterFirst, 'unchanged active op must not strip class');
});

await test('runtime: trailing words fade past t1 and scrubbing back resets show op when an earlier op stays active', async () => {
  const src = readFileSync(new URL('../runtime.js', import.meta.url), 'utf8');
  const makeClassList = (initial = []) => {
    const set = new Set(initial);
    return {
      add: (...cs) => cs.forEach((c) => set.add(c)),
      remove: (...cs) => cs.forEach((c) => set.delete(c)),
      toggle: (c, f) => { const on = f === undefined ? !set.has(c) : !!f; if (on) set.add(c); else set.delete(c); return on; },
      contains: (c) => set.has(c),
    };
  };
  const makeEl = (id, { cls = [], parent = null, words = [], showUnits = [] } = {}) => {
    const children = [];
    const el = {
      id, children, parentElement: parent, classList: makeClassList(cls),
      style: { fontSize: '', setProperty(k, v) { this[k] = v; } },
      dataset: {}, clientWidth: 100, clientHeight: 100, scrollWidth: 80, scrollHeight: 80,
      firstElementChild: null, lastElementChild: null,
      append(...ns) { for (const x of ns) { x.parentElement = el; children.push(x); } el.firstElementChild = children[0] || null; el.lastElementChild = children.at(-1) || null; },
      contains(t) { let cur = t; while (cur) { if (cur === el) return true; cur = cur.parentElement; } return false; },
      closest() { return null; },
      matches(sel) { return sel.split(',').some((s) => s.trim().startsWith('.') && el.classList.contains(s.trim().slice(1))); },
      querySelector(sel) { return sel === 'i' ? (this._i ||= makeEl(`${id}-i`)) : sel === 'span' ? (this._span ||= makeEl(`${id}-s`)) : null; },
      querySelectorAll(sel) {
        if (sel === '.w') return words;
        if (sel === '.d, .f') return showUnits;
        return [];
      },
      getBoundingClientRect: () => ({ top: 0, bottom: 50 }),
    };
    if (parent) parent.append(el);
    return el;
  };
  const main = makeEl('main'), s0 = makeEl('s0', { parent: main });
  const w0 = makeEl('w0', { cls: ['w'] }), w1 = makeEl('w1', { cls: ['w'] });
  const bWords = makeEl('bWords', { parent: s0, cls: ['blk'], words: [w0, w1] });
  const laterUnit = makeEl('laterUnit', { cls: ['f'] });
  const target = makeEl('target', { parent: s0, cls: ['blk'], showUnits: [laterUnit] });
  laterUnit.parentElement = target;
  const subEl = makeEl('sub'), subSpan = makeEl('sub-span', { parent: subEl });
  const pauseEl = makeEl('pause'), barEl = makeEl('bar');
  const els = new Map([['main', main], ['s0', s0], ['bWords', bWords], ['target', target], ['sub', subEl], ['pause', pauseEl], ['bar', barEl]]);
  const document = {
    body: { classList: makeClassList(), addEventListener() {} },
    fonts: { ready: Promise.resolve() }, addEventListener() {},
    getElementById: (id) => els.get(id) || makeEl(id),
    querySelector: (sel) => (sel === '#sub span' ? subSpan : sel === 'main' ? main : null),
    querySelectorAll: () => [],
    createElement: () => makeEl('tmp'),
  };
  const tl = {
    dur: 10, audio: 'a.m4a',
    scenes: [{ id: 's0', role: 'idea', t0: 0, t1: 10 }],
    blocks: [
      { id: 'bWords', rev: 'words', t0: 0, t1: 0.2 },
      { id: 'target', rev: 'fade', t0: 0, t1: 1 },
    ],
    ops: [
      { id: 'target', op: 'hl', t: 2, dur: 0.3, hold: 5 },
      { id: 'target', op: 'show', t: 5, dur: 0.5 },
    ],
    subs: [], pauses: [],
  };
  class Audio extends EventTarget { constructor() { super(); this.currentTime = 0; } play() { return Promise.resolve(); } pause() {} }
  const win = { TL: tl }; win.parent = win;
  const AsyncFunction = (async () => {}).constructor;
  await new AsyncFunction('window', 'document', 'navigator', 'Audio', 'requestAnimationFrame', src)(
    win, document, { webdriver: true }, Audio, () => {},
  );

  // Trailing word continues fading past t1 = 0.2 until t1 + WORD_FADE (0.32).
  win.seek(0.15);
  win.seek(0.2);
  const atT1 = w1.style.opacity;
  win.seek(0.21);
  const midFade = w1.style.opacity;
  assert.ok(midFade > atT1 && midFade < 1, `expected trailing word to keep fading past t1 (${atT1} -> ${midFade})`);
  win.seek(0.32);
  assert.equal(w1.style.opacity, 1, 'trailing word must finish fading to opacity 1 at t1 + WORD_FADE');

  // Scrubbing backward resets a later show op even when an earlier hl op keeps the element in next.
  win.seek(6);
  assert.equal(laterUnit.style.opacity, 1, 'show op visible at t=6');
  assert.ok(target.classList.contains('hl'));
  win.seek(3);
  assert.ok(target.classList.contains('hl'), 'earlier hl op stays active at t=3');
  assert.equal(laterUnit.style.opacity, 0, 'later show op unit must reset to 0 on scrub-back');
});

test('units: linear cross-unit dimensional conversions and affine temperature guards', () => {
  const approx = (actual, expected, rel = 1e-9, label = '') => {
    assert.ok(actual != null && Math.abs(actual - expected) <= rel * Math.max(1, Math.abs(expected)),
      `${label}: expected ~${expected}, got ${actual}`);
  };
  // Acceptance checks and core cross-unit families
  approx(inUnit({ value: 36, unit: 'km/h' }, 'm/s'), 10, 1e-9, 'km/h->m/s');
  approx(inUnit({ value: 250, unit: 'cm^3' }, 'L'), 0.25, 1e-9, 'cm^3->L');
  approx(inUnit({ value: 50, unit: 'mL' }, 'cm^3'), 50, 1e-9, 'mL->cm^3');
  approx(inUnit({ value: 2, unit: 'L' }, 'm^3'), 0.002, 1e-9, 'L->m^3');
  assert.equal(inUnit({ value: 2, unit: 'min' }, 's'), 120);
  approx(inUnit({ value: 1.5, unit: 'h' }, 'min'), 90, 1e-9, 'h->min');
  approx(inUnit({ value: 1, unit: 'd' }, 'h'), 24, 1e-9, 'd->h');
  approx(inUnit({ value: 1, unit: 'atm' }, 'kPa'), 101.325, 1e-9, 'atm->kPa');
  approx(inUnit({ value: 1, unit: 'bar' }, 'Pa'), 1e5, 1e-9, 'bar->Pa');
  approx(inUnit({ value: 760, unit: 'mmHg' }, 'atm'), 1, 1e-9, 'mmHg->atm');
  approx(inUnit({ value: 760, unit: 'torr' }, 'atm'), 1, 1e-9, 'torr->atm');
  approx(inUnit({ value: 1, unit: 'psi' }, 'Pa'), 6894.757293168361, 1e-9, 'psi->Pa');
  approx(inUnit({ value: 1, unit: 'kcal' }, 'kJ'), 4.184, 1e-9, 'kcal->kJ');
  approx(inUnit({ value: 1, unit: 'cal' }, 'J'), 4.184, 1e-9, 'cal->J');
  approx(inUnit({ value: 1, unit: 'eV' }, 'J'), 1.602176634e-19, 1e-9, 'eV->J');
  approx(inUnit({ value: 5, unit: 'J' }, 'N·m'), 5, 1e-9, 'J->N·m');
  approx(inUnit({ value: 440, unit: 'Hz' }, 's^-1'), 440, 1e-9, 'Hz->s^-1');
  approx(inUnit({ value: 1, unit: 'Å' }, 'm'), 1e-10, 1e-9, 'Å->m');
  approx(inUnit({ value: 1, unit: 'amu' }, 'g'), 1.66053906660e-24, 1e-9, 'amu->g');
  approx(inUnit({ value: 1, unit: 'Da' }, 'u'), 1, 1e-9, 'Da->u');
  // SI compound units: N, W, V, Ω, C, F, T
  approx(inUnit({ value: 10, unit: 'N' }, 'kg·m/s^2'), 10, 1e-9, 'N');
  approx(inUnit({ value: 2, unit: 'W' }, 'J/s'), 2, 1e-9, 'W');
  approx(inUnit({ value: 12, unit: 'V' }, 'J/C'), 12, 1e-9, 'V');
  approx(inUnit({ value: 4, unit: 'Ω' }, 'V/A'), 4, 1e-9, 'Ω');
  approx(inUnit({ value: 3, unit: 'C' }, 'A·s'), 3, 1e-9, 'C');
  approx(inUnit({ value: 2, unit: 'F' }, 'C/V'), 2, 1e-9, 'F');
  approx(inUnit({ value: 0.5, unit: 'T' }, 'N/(A·m)'), 0.5, 1e-9, 'T');
  // Imperial units: in, ft, yd, mi, lb, oz
  approx(inUnit({ value: 1, unit: 'in' }, 'cm'), 2.54, 1e-9, 'in->cm');
  approx(inUnit({ value: 1, unit: 'ft' }, 'm'), 0.3048, 1e-9, 'ft->m');
  approx(inUnit({ value: 1, unit: 'yd' }, 'ft'), 3, 1e-9, 'yd->ft');
  approx(inUnit({ value: 1, unit: 'mi' }, 'km'), 1.609344, 1e-9, 'mi->km');
  approx(inUnit({ value: 1, unit: 'lb' }, 'g'), 453.59237, 1e-9, 'lb->g');
  approx(inUnit({ value: 16, unit: 'oz' }, 'lb'), 1, 1e-9, 'oz->lb');
  // Compound density / molarity
  approx(inUnit({ value: 1, unit: 'g/cm^3' }, 'kg/m^3'), 1000, 1e-9, 'density');
  approx(inUnit({ value: 1, unit: 'M' }, 'mol/m^3'), 1000, 1e-9, 'molarity');
  // Angle units and dimensionless rejection
  approx(inUnit({ value: 180, unit: '°' }, 'rad'), Math.PI, 1e-9, '°->rad');
  approx(inUnit({ value: Math.PI / 4, unit: 'rad' }, '°'), 45, 1e-9, 'rad->°');
  approx(inUnit({ value: 90, unit: 'deg' }, '°'), 90, 1e-9, 'deg->°');
  approx(inUnit({ value: 45, unit: 'degrees' }, 'rad'), Math.PI / 4, 1e-9, 'degrees->rad');
  assert.equal(inUnit({ value: 45, unit: '°' }, '%'), null);
  assert.equal(inUnit({ value: 1, unit: 'rad' }, 'ppm'), null);
  // Scale equivalence in compound units vs standalone affine temperature rejection
  approx(inUnit({ value: 4.184, unit: 'J/(g·°C)' }, 'J/(g·K)'), 4.184, 1e-9, 'J/(g·°C)->J/(g·K)');
  approx(inUnit({ value: 4.184, unit: 'kJ/(kg·°C)' }, 'J/(g·K)'), 4.184, 1e-9, 'kJ/(kg·°C)->J/(g·K)');
  assert.equal(inUnit({ value: 18, unit: 'C' }, '°C'), 18);
  assert.equal(inUnit({ value: 25, unit: '°C' }, 'K'), null);
  assert.equal(inUnit({ value: 300, unit: 'K' }, '°C'), null);
  assert.equal(inUnit({ value: 77, unit: '°F' }, '°C'), null);
  assert.equal(inUnit({ value: 77, unit: '°F' }, 'K'), null);
  assert.equal(inUnit({ value: 1, unit: 'm/s' }, 'kg'), null);
  assert.equal(inUnit({ value: 1, unit: 'lb/in^2' }, 'psi'), null);
});

test('question primitives: cleanup, reading fields, normalization, and text equality', () => {
  assert.equal(cleanQuestionText('Question 4: Calculate the pH.'), 'Calculate the pH.');
  assert.equal(cleanQuestionText('12. Find x.'), 'Find x.');
  assert.equal(cleanQuestionText('No prefix'), 'No prefix');
  assert.equal(sharedQuestionNumberOf({ number: 7, text: '12. Find x.', id: 'q02' }), 7);
  assert.equal(sharedQuestionNumberOf({ text: 'Problem 3: Find x.', id: 'q09' }), 3);
  assert.equal(sharedQuestionNumberOf({ text: 'Find x.', id: 'q05' }), 5);
  assert.equal(sharedQuestionNumberOf({}), 1);

  const qText = 'A 2.16 g sample needs 29.58 mL of 0.55 M NaOH.';
  const spoken = 'A 2.16 gram sample needs 29.58 millilitres of 0.55 molar sodium hydroxide.';
  assert.deepEqual(readingFields(qText, {
    spoken: `Question 1: ${spoken}`,
    topic: '  Acid-base   titration  ',
    concepts: ['Titration', 'titration', 'mole fraction', 'this concept name is much longer than forty characters', 7],
  }), { spoken, topic: 'Acid-base titration', concepts: ['titration', 'mole fraction'] });
  assert.deepEqual(readingFields(qText, { spoken: spoken.replace('29.58', '29.85'), topic: 'Ok' }), { topic: 'Ok' });
  assert.equal(normalizeQuestion({ text: '   ' }, 0), null);
  assert.deepEqual(normalizeQuestion({ text: '3) Find x.', options: ['A) 1', '(b) 2'], key: 'B', topic: 'Algebra' }, 0), {
    id: 'q01', number: 3, text: 'Find x.', options: ['1', '2'], key: 'B', topic: 'Algebra',
  });
  assert.equal(normalizeQuestion({ text: 'Find x.', key: 'Z' }, 1).key, null);

  assert.equal(plainMath('$3.1 \\times 10^{3}\\,\\mathrm{L}$'), '3.1 × 10^3 L');
  assert.equal(plainMath('$2.5 \\cdot 10^{3}$ J'), '2.5 · 10^3 J');
  assert.ok(sameQuestionText('The formula is \\ce{H2SO4} at 25^\\circ C', 'The formula is H₂SO₄ at 25°C'));
  assert.ok(sameQuestionText('$\\left(x_{1}\\right)^2$', '(x1)^2'));
  assert.ok(!sameQuestionText('Calculate 2.16 g', 'Calculate 2.61 g'));
});

test('question primitives: parseOptionQuantity and optionValue handle LaTeX, sci notation, commas, and symbolic constants', () => {
  const approxVal = (s, expected, tol = 1e-12) => {
    const v = optionValue(s);
    assert.ok(v != null && Math.abs(v - expected) <= tol, `${s}: expected ~${expected}, got ${v}`);
  };
  assert.deepEqual(parseOptionQuantity('$\\frac{3}{4}$ m/s'), { value: 0.75, unit: 'm/s' });
  assert.equal(optionValue('$\\dfrac{5}{8}$'), 0.625);
  assert.equal(optionValue('$\\tfrac{1}{4}$ min'), 0.25);
  assert.deepEqual(parseOptionQuantity('$2.5 \\cdot 10^{3}$ J'), { value: 2500, unit: 'J' });
  assert.equal(optionValue('$3.1 \\times 10^{3}\\,\\text{L}$'), 3100);
  assert.equal(optionValue('$95.8\\ \\mathrm{g}$'), 95.8);
  assert.equal(optionValue('1,250 J'), 1250);
  assert.equal(optionValue('1,250.5 J'), 1250.5);
  assert.equal(optionValue('1.250,5 J'), 1250.5);
  assert.equal(optionValue('3,1e3 L'), 3100);
  assert.equal(optionValue('0,500 L'), 0.5);
  assert.equal(optionValue('198/17 minutes'), 198 / 17);
  assert.equal(optionValue('−2 / 9'), -2 / 9);
  assert.equal(optionValue('1/2 kg/m²'), 0.5);
  assert.equal(optionValue('1/2 (m/s)'), 0.5);
  assert.equal(optionValue('86.9084 amu'), 86.9084);
  approxVal('$\\pi$', Math.PI);
  approxVal('$\\frac{\\pi}{4}$ rad', Math.PI / 4);
  assert.equal(parseOptionQuantity('$\\frac{\\pi}{4}$ rad').unit, 'rad');
  approxVal('$2\\pi$', 2 * Math.PI);
  approxVal('$\\sqrt{2}$', Math.SQRT2);
  approxVal('$\\frac{\\sqrt{3}}{2}$', Math.sqrt(3) / 2);
  approxVal('$-\\frac{\\sqrt{2}}{2}$', -Math.SQRT2 / 2);
  approxVal('$\\sqrt{2}/2$', Math.SQRT2 / 2);
  approxVal('$\\frac{1}{2}\\sqrt{3}$', Math.sqrt(3) / 2);
  // Angles and space-separated STEM count nouns
  assert.deepEqual(parseOptionQuantity('30°'), { value: 30, unit: '°' });
  assert.deepEqual(parseOptionQuantity('$30^\\circ$'), { value: 30, unit: '°' });
  assert.deepEqual(parseOptionQuantity('45 degrees'), { value: 45, unit: 'degrees' });
  assert.deepEqual(parseOptionQuantity('1.2 × 10^23 molecules'), { value: 1.2e23, unit: 'molecules' });
  assert.deepEqual(parseOptionQuantity('3.0 × 10^18 photons'), { value: 3e18, unit: 'photons' });
  assert.deepEqual(parseOptionQuantity('4 atoms'), { value: 4, unit: 'atoms' });

  // Rejected expressions, malformed numbers, variables, and non-numeric text
  for (const bad of [
    '1/2 + ln 2', '$\\frac{1}{2} + \\ln 2$', '1/2e3', '1/0', '$\\frac{1}{0}$',
    '$\\sqrt{-1}$', '2x', '$\\pi + 1$', 'Silver', 'I, III', '1,2,3', '1/2/3', '',
    '2atoms', '2 molecules of water',
  ]) assert.equal(optionValue(bad), null, `must reject: ${bad}`);
});

test('question primitives: solutionKey hash format, questionFingerprint, and fuzzy sameQuestion', () => {
  const q = {
    text: 'A mixture is composed of oxalic acid (H2C2O4) and NaCl. A 2.16 g sample is dissolved completely in water. Resulting solution requires 29.58 mL 0.55 M NaOH(aq). Calculate the mole fraction of NaCl.',
    options: ['0.52', '0.64', '0.75', '0.18'],
  };
  const constants = 'R = 0.08206 L atm mol^-1 K^-1';
  const expectedHash = createHash('sha256')
    .update(JSON.stringify([q.text, q.options, constants]))
    .digest('hex').slice(0, 24);
  assert.equal(solutionKey(q, constants), expectedHash);
  assert.equal(solutionKey({ text: `  ${q.text.replace(/ /g, '  ')} `, options: q.options.map((o) => ` ${o} `) }, ` ${constants} `), expectedHash);

  const fp = (text, options = q.options, c = constants) => questionFingerprint({ text, options }, c);
  const base = fp(q.text);
  assert.ok(sameQuestion(base, fp(q.text.replace('29.58 mL', '29.58ml').replace('Calculate', 'calculate'))));
  assert.ok(sameQuestion(base, fp(q.text.replace('H2C2O4', 'H₂C₂O₄').replace('Resulting solution', 'Solution'))));
  assert.ok(sameQuestion(base, fp(q.text.replace('dissolved', 'dissoIved'))));
  assert.ok(!sameQuestion(base, fp(q.text.replace('2.16 g', '2.61 g'))));
  assert.ok(!sameQuestion(base, fp(q.text.replace('0.55 M', '0.55 m'))));
  assert.ok(!sameQuestion(base, fp(q.text.replace('2.16 g', '2.16 mg'))));
  assert.ok(!sameQuestion(base, fp(q.text.replace('2.16 g', '-2.16 g'))));
  assert.ok(!sameQuestion(base, fp(q.text.replace('Calculate', 'Calculate not'))));
  assert.ok(!sameQuestion(fp(`${q.text} Most likely?`), fp(`${q.text} Least likely?`)));
  assert.ok(!sameQuestion(fp(q.text.replace('g sample', 'g')), fp(q.text.replace('Resulting', ''))));
  assert.ok(!sameQuestion(base, fp(q.text, ['0.52', '0.64', '0.57', '0.18'])));
  assert.ok(!sameQuestion(base, fp(q.text, q.options, '1 atm = 101.325 kPa')));
  // Chemical formulas must not lose element letters like C to the Coulomb unit.
  assert.ok(base.words.includes('h2c2o4'));
});

console.log(`${n} passed`);
