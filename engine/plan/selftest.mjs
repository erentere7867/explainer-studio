// npm test: the plan harness must accept the reference plan, refuse the typical mistakes of a cheap model with a
// useful message, and draw every component's catalogue example.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COMPONENTS, composeFigure, evalExpr } from './components.mjs';
import { compilePlan } from './compile.mjs';
import { fullSchema } from './schema.mjs';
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
});
console.log(`${n} passed`);
