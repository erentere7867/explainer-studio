// npm test: the plan harness must accept the reference plan, refuse the typical mistakes of a cheap model with a
// useful message, and draw every component's catalogue example.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COMPONENTS, composeFigure, evalExpr } from './components.mjs';
import { compilePlan } from './compile.mjs';
import { fullSchema } from './schema.mjs';
import { checkNumbers, numbersIn } from './numbers.mjs';
import { validatePlan } from './validate.mjs';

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

test('expression evaluator', () => {
  assert.equal(evalExpr('x^2 - 2*x - 3', 3), 0);
  assert.equal(evalExpr('2(x+1)', 1), 4);
  assert.ok(Math.abs(evalExpr('sin(pi/2) + exp(0)', 0) - 2) < 1e-12);
  assert.throws(() => evalExpr('process.exit()', 0));
  assert.equal(evalExpr('1 + ratio', { ratio: 2.591 }), 3.591);
  assert.throws(() => evalExpr('2 * missing', {}), /unknown name "missing"/);
});
console.log(`${n} passed`);
