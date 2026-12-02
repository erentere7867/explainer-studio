// npm test: the plan harness must accept the reference plan, refuse the typical mistakes of a cheap model with a
// useful message, and draw every component's catalogue example.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COMPONENTS, composeFigure, evalExpr } from './components.mjs';
import { compilePlan } from './compile.mjs';
import { fullSchema } from './schema.mjs';
import { partId, resolveSettings } from '../settings.mjs';
import { checkNumbers, knownValues, matchNumber, numbersIn } from './numbers.mjs';
import { STAGE_DIRECTION, lessonContext, validateBoard, validatePlan } from './validate.mjs';

const ref = JSON.parse(readFileSync(new URL('../../lessons/kim101e-plan/q01.json', import.meta.url), 'utf8'));
let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok ${n} ${name}`); };

test('reference plan is valid and compiles', () => {
  const r = validatePlan(ref);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
  const { part } = compilePlan(ref);
  assert.equal(part.scenes.length, ref.boards.length);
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
refuses('symbols in the narration', (p) => { p.boards[4].beats[1].say = 'C is 4.12 kJ K⁻¹.'; }, /"⁻" outside \[\[shown\|spoken\]\]/);
refuses('markup in the narration', (p) => { p.boards[4].beats[1].say = 'C is $4.12$ kilojoules.'; }, /board markup/);
refuses('stage direction in the narration', (p) => { p.boards[0].beats[0].say = 'Say warmly: ' + p.boards[0].beats[0].say; }, /stage direction/);
refuses('broken TeX', (p) => { p.boards[4].beats[1].show[0].tex = '\\frac{1}{2'; }, /TeX error/);
refuses('colour outside the key', (p) => { delete p.colors.purple; }, /colour "purple", which the colour key does not define/);
refuses('answer cue disagrees with the key', (p) => { p.boards[9].beats[0].cues[0].target = 'c.D'; }, /picks D but answer.option is E/);
refuses('missing your-turn board', (p) => { p.boards.splice(11, 1); }, /needs a "your_turn" board/);
refuses('boards out of order', (p) => { const [b] = p.boards.splice(12, 1); p.boards.splice(2, 0, b); }, /cannot come after/);
refuses('too few pauses', (p) => { for (const b of p.boards) for (const k of b.beats) delete k.pause; }, /0 pauses/);
refuses('pause on the last beat', (p) => { p.boards.at(-1).beats.at(-1).pause = 5; }, /nothing reveals/);
refuses('key sentence never repeated', (p) => { p.key_sentence = 'Something never said.'; }, /key sentence is said word for word 0/);
refuses('unknown field', (p) => { p.boards[0].beats[0].show[1].letters = 'ABCDE'; }, /unknown field "letters"/);
refuses('component without its required parameter', (p) => { delete p.boards[8].beats[0].show[1].n; }, /missing the required field "n"/);
refuses('cue at another board', (p) => { p.boards[3].beats[0].cues[0].target = 'cyl.heat'; }, /no block, component .* "cyl" on this board/);

// The gold lesson with the facts its solver computes (engine/ai/fixtures/q01-2026-solver.py).
const withFacts = () => {
  const plan = structuredClone(ref);
  plan.facts = JSON.parse(readFileSync(new URL('../ai/fixtures/q01-2026-facts.json', import.meta.url), 'utf8')).facts;
  plan.source = { text: 'A reaction occurs in a bomb calorimeter with a heat capacity of 4.12 kJ K^-1, resulting in an observed temperature increase of 18 °C. The identical reaction is then performed in an expandable container under constant pressure of 1 atm, releasing 72.16 kJ of heat to the surroundings. Calculate the volume expansion in the cylinder.',
    options: ['48.35 L', '12.01 L', '6.18 L', '24.13 L', '19.74 L'], constants: '1 atm = 101325 Pa' };
  return plan;
};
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
test('number check: the practice problem\'s givens are known, as the question\'s are', () => {
  const plan = withFacts();
  const yourTurn = plan.boards.findIndex((b) => b.role === 'your_turn');
  plan.boards[yourTurn].beats[0].say = 'Now you: an element X has isotopes X-119 and X-121.';
  const untraced = () => validateBoard(plan, yourTurn, lessonContext(plan)).errors.filter((e) => /\b(119|121)\b/.test(e.message));
  assert.equal(untraced().length, 2);
  plan.source = { ...plan.source, twin: 'Element X has two isotopes, X-119 and X-121; find their abundances.' };
  assert.deepEqual(untraced(), []);
});
test('stage directions: an instruction to the voice is refused, a sentence to the student is not', () => {
  for (const t of ['Say warmly: hello.', 'Read slowly and clearly: the question.', 'Speak in a calm voice: now.']) assert.ok(STAGE_DIRECTION.test(t), t);
  for (const t of ['Read the coefficients aloud: two permanganate for five.', 'Say it with me: heat in, work out.', 'Speaking of energy: it is kept.']) {
    assert.ok(!STAGE_DIRECTION.test(t), t);
  }
});
test('twin problem: its own answer cue and distractor options are allowed', () => {
  const plan = withFacts();
  plan.facts.twin_answer = { value: 9.87, unit: 'L' };
  const turn = plan.boards.find((b) => b.role === 'your_turn');
  turn.beats[0].show.push({ type: 'options', id: 'tw', items: ['4.93 L', '9.87 L', '14.81 L'] });
  turn.beats[1].cues = [{ do: 'answer', target: 'tw.B' }];
  const r = validatePlan(plan);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
  turn.beats[0].show.at(-1).items = ['4.93 L', '9.12 L', '14.81 L'];
  assert.match(checkNumbers(plan).errors[0].message, /none of the twin options is the computed twin answer/);
});
// The explain and quick examples (the planner's examples for those types) are valid, traced and the right length.
const example = (style) => {
  const plan = withFacts();
  const ex = JSON.parse(readFileSync(new URL(`../ai/examples/q01-${style}.json`, import.meta.url), 'utf8'));
  return { ...ex, facts: plan.facts, source: plan.source };
};
test('explain and quick examples: valid, every number traced, within their word budgets', () => {
  for (const style of ['explain', 'quick']) {
    const r = validatePlan(example(style));
    assert.equal(r.ok, true, `${style}: ${JSON.stringify(r.errors, null, 1)}`);
    assert.equal(r.warnings.length, 0, `${style}: ${JSON.stringify(r.warnings, null, 1)}`);
    const [lo, hi] = { explain: [450, 780], quick: [220, 450] }[style];
    assert.ok(r.stats.words >= lo && r.stats.words <= hi, `${style}: ${r.stats.words} words`);
  }
});
test('types are enforced: quick has no pauses, a word budget, at most 3 steps', () => {
  const quick = example('quick');
  quick.boards[2].beats[0].pause = 5;
  assert.match(validatePlan(quick).errors.map((e) => e.message).join('\n'), /1 pauses; the Quick solve style uses 0–0/);
  const long = example('quick');
  long.boards[2].beats[0].say += ' This sentence repeats things the board already shows, again and again.'.repeat(25);
  assert.match(validatePlan(long).errors.map((e) => e.message).join('\n'), /spoken words .* allows about 220–450/);
  const steps = example('quick');
  steps.boards.splice(3, 0, ...[0, 1].map(() => structuredClone(steps.boards[3])));
  assert.match(validatePlan(steps).errors.map((e) => e.message).join('\n'), /4 "step" boards; the Quick solve style allows at most 3/);
  const teach = withFacts();
  teach.options = { practice: false };
  assert.match(validatePlan(teach).errors.map((e) => e.message).join('\n'), /role "your_turn" is not part of/);
  teach.boards = teach.boards.filter((b) => b.role !== 'your_turn');
  assert.equal(validatePlan(teach).ok, true);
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
  assert.deepEqual(numbersIn('101\\,325 Pa and 6.626\\times10^{-34}'), ['101325', '6.626']);
  assert.deepEqual(numbersIn('101 thousand 325 pascals', { spoken: true }), ['101325']);
  assert.deepEqual(numbersIn('$\\ce{C4H10}$ and CO2 from 2.5 g'), ['2.5']);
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

test('new components: their own checks, and drawn numbers traced', () => {
  const plan = structuredClone(ref);
  plan.facts = { c: { value: 0.1 }, v: { value: 25 } };
  plan.source = { text: 'Titrate 25 mL of 0.1 M acetic acid (pKa 4.76) with 0.1 M NaOH.', options: [] };
  const step = plan.boards.findIndex((b) => b.role === 'step');
  plan.boards[step].beats[0].show = [{ type: 'titration_curve', id: 'tc', kind: 'weak acid', analyte_conc: 0.1, analyte_ml: 25, titrant_conc: 0.1, pka: 4.76 }];
  let r = validatePlan(plan);
  assert.ok(!r.errors.some((e) => /tc|titration/.test(e.path)), JSON.stringify(r.errors.filter((e) => /titration/.test(e.path))));
  plan.boards[step].beats[0].show[0].analyte_ml = 27.3; // a typed number in a drawing
  r = validatePlan(plan);
  assert.ok(r.errors.some((e) => /titration_curve/.test(e.path) && /27\.3 is not a computed value/.test(e.message)));
  plan.boards[step].beats[0].show = [{ type: 'mole_map', id: 'mm', boxes: [{ label: 'g' }, { label: 'mol' }], steps: ['÷ M', 'extra'] },
    { type: 'energy_levels', id: 'el', top: 3, transitions: [{ id: 't', from: 5, to: 2 }] }];
  r = validatePlan(plan);
  assert.ok(r.errors.some((e) => /2 boxes need 1 steps/.test(e.message)));
  assert.ok(r.errors.some((e) => /levels must be different and at most top/.test(e.message)));
});

test('expression evaluator', () => {
  assert.equal(evalExpr('x^2 - 2*x - 3', 3), 0);
  assert.equal(evalExpr('2(x+1)', 1), 4);
  assert.ok(Math.abs(evalExpr('sin(pi/2) + exp(0)', 0) - 2) < 1e-12);
  assert.throws(() => evalExpr('process.exit()', 0));
  assert.equal(evalExpr('1 + ratio', { ratio: 2.591 }), 3.591);
  assert.throws(() => evalExpr('2 * missing', {}), /unknown name "missing"/);
});
test('number check: physical constants match at any power of ten, at the precision they are written', () => {
  const v = [{ name: 'hc', value: 1.9864748e-25 }, { name: 'h', value: 6.626e-34 }, { name: 'NA', value: 6.02214076e23 }];
  // Written in TeX as "1.986475 \times 10^{-25}": the exponent is notation, the mantissa is checked.
  assert.deepEqual(numbersIn('\\frac{1.986475\\times10^{-25}\\ \\text{J m}}{6.626 \\times 10^{-34}}'), ['1.986475', '6.626']);
  for (const t of ['1.986475', '1.9864748', '1.99', '6.626', '6.022', '6.63']) assert.ok(matchNumber(t, v).ok, t);
  for (const t of ['1.987', '1.975', '6.70', '6.03']) assert.ok(!matchNumber(t, v).ok, t);
});
console.log(`${n} passed`);
