import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.mjs';
import { openAppDb } from './db.mjs';
import { signIn } from './test-signin.mjs';
import { DAY, applySignal, boardConcepts, conceptsFromTopic, confidence, lessonConcepts, mastery, normalizeConcept, openLearner, profileText,
  statusOf, streakOf, tokens } from './learner.mjs';
import { createLearning } from './routes/learning.mjs';
import { forModel, runTurn, toolSpecs } from '../engine/ai/agent.mjs';
import { SYSTEM, TOOLS, contextFor, localTime, standingLine, studentBlock } from './agent.mjs';
import { dayOf, openMemory, studyPlan } from './memory.mjs';
import { keepFrom, shownItems } from './routes/agent.mjs';
import { MAX_THREADS, openThreads } from './threads.mjs';
import { checkReply, instantiate, readTemplate, templateSeed, writeRound } from '../engine/ai/quiz.mjs';
import { diagnoseReply } from '../engine/shared/answer-check.mjs';
import { inUnit } from '../engine/shared/units.mjs';
import { clientQuestion, generateQuizSet, gradeQuizAnswer, makeTwin } from './quiz-service.mjs';
import { createJobManager, userSettingsFor } from './jobs.mjs';
import { splitStroke, sweepTouchesPath } from './public/js/ink-erase.js';
import { judge, judgeDetail, readAnswer } from './public/js/judge.js';
import { readTypedQuestion } from '../engine/ai/extract.mjs';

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

// ── answers checked without a model call; typed problems start without the reader or the assistant ─────────────
{
  assert.deepEqual(readAnswer(' c '), { option: 'C' });
  assert.deepEqual(readAnswer('1.09 × 10^-7 m'), { value: 1.09e-7 });
  assert.deepEqual(readAnswer('about 19,74 L'), { value: 19.74 });
  const mc = { option: 'C', value: 1.0853e-7, unit: 'm' }, open = { option: null, value: 19.738, unit: 'L' };
  assert.equal(judge('C', mc), true);
  assert.equal(judge('b', mc), false);
  assert.equal(judge('1.085e-7', mc), true);
  assert.equal(judge('19.74', open), true);
  assert.equal(judge('19.5', open), false);
  assert.equal(judge('A', open), null); // a letter cannot answer an open question
  assert.equal(judge('no idea', mc), null);

  // judgeDetail() returns { correct, why, value, unit } with 1% tolerance and $0 misconception diagnosis
  assert.deepEqual(judgeDetail('19.74 L', open), { correct: true, why: null, value: 19.74, unit: 'L' });
  assert.equal(judgeDetail('19.55 L', open).correct, true); // within 1%
  assert.equal(judgeDetail('19.45 L', open).correct, false); // outside 1% (lesson judge uses 1%, not 2%)
  assert.deepEqual(judgeDetail('19.74 kg', open), { correct: false, why: 'unit', value: 19.74, unit: 'kg' });
  assert.deepEqual(judgeDetail('-19.74 L', open), { correct: false, why: 'sign', value: -19.74, unit: 'L' });
  assert.equal(judgeDetail('0.0507', open).why, 'reciprocal');
  assert.equal(judgeDetail('1974 L', open).why, 'percent');
  assert.equal(judgeDetail('0.1974 L', open).why, 'percent');
  assert.equal(judgeDetail('197.4 L', open).why, 'power of ten');
  assert.equal(judgeDetail('no idea', mc), null);

  // diagnoseReply() / checkReply() detect all $0 misconceptions including intermediate steps (skipping givens & 0/1)
  const chemQ = {
    options: [], unit: 'mol', answer: { value: 2.0, unit: 'mol' }, givens: ['mass', 'zero_g', 'one_g'],
    facts: {
      mass: { value: 36.032, unit: 'g' },
      molar_mass: { value: 18.016, unit: 'g/mol' },
      zero_g: { value: 0, unit: '' },
      one_f: { value: 1, unit: '' },
      zero_f: { value: 0, unit: '' },
      answer: { value: 2.0, unit: 'mol' },
    },
    mistakes: [{ name: 'one_h', value: 2.118, says: 'used one hydrogen atom' }],
  };
  assert.equal(checkReply(chemQ, '2.03 mol').correct, true); // 2% quiz tolerance
  assert.equal(checkReply(chemQ, '2.12').why, 'mistake');
  assert.equal(checkReply(chemQ, '2.0 kg').why, 'unit');
  assert.equal(checkReply(chemQ, '-2.0').why, 'sign');
  assert.equal(checkReply(chemQ, '0.5').why, 'reciprocal');
  assert.equal(checkReply(chemQ, '200').why, 'percent');
  assert.equal(checkReply(chemQ, '0.02').why, 'percent');
  assert.deepEqual(checkReply(chemQ, '18.016'), { correct: false, why: 'intermediate', fact: 'molar_mass' });
  assert.equal(checkReply(chemQ, '36.032').why, undefined); // raw given is skipped
  assert.equal(checkReply(chemQ, '1').why, undefined); // trivial 1 is skipped
  assert.equal(checkReply(chemQ, '0').why, undefined); // trivial 0 is skipped
  assert.equal(checkReply(chemQ, '20').why, 'power of ten');
  assert.deepEqual(diagnoseReply(chemQ, '18.02 g/mol'), { correct: false, why: 'intermediate', fact: 'molar_mass', value: 18.02, unit: 'g/mol' });
  assert.equal(diagnoseReply({ options: [], unit: '', answer: { value: 2, unit: 'mol' } }, '2 kg').why, 'unit');
  assert.deepEqual(diagnoseReply(chemQ, '0 mol'), { correct: false, value: 0, unit: 'mol' });
  // Natural student unit typing (plurals, case, trailing punctuation, molarity) and unrecognised-unit fallback.
  const naturalCases = [
    ['3 moles', { options: [], unit: 'mol', answer: { value: 3, unit: 'mol' } }],
    ['4.2 kj', { options: [], unit: 'kJ', answer: { value: 4.2, unit: 'kJ' } }],
    ['4.2 kJ.', { options: [], unit: 'kJ', answer: { value: 4.2, unit: 'kJ' } }],
    ['0.5 M', { options: [], unit: 'mol/L', answer: { value: 0.5, unit: 'mol/L' } }],
    ['500 mM', { options: [], unit: 'mol/L', answer: { value: 0.5, unit: 'mol/L' } }],
    ['10 ohms', { options: [], unit: 'Ω', answer: { value: 10, unit: 'Ω' } }],
    ['4.2 kilojoules', { options: [], unit: 'kJ', answer: { value: 4.2, unit: 'kJ' } }],
    ['19.74 flurbles', { options: [], unit: 'L', answer: { value: 19.74, unit: 'L' } }],
    ['3 moles of gas', { options: [], unit: 'mol', answer: { value: 3, unit: 'mol' } }],
    ['60 mph', { options: [], unit: 'mi/h', answer: { value: 60, unit: 'mi/h' } }],
    ['60 kph', { options: [], unit: 'km/h', answer: { value: 60, unit: 'km/h' } }],
    ['60 kmh', { options: [], unit: 'km/h', answer: { value: 60, unit: 'km/h' } }],
    ['5 kgs', { options: [], unit: 'kg', answer: { value: 5, unit: 'kg' } }],
    ['2 mols', { options: [], unit: 'mol', answer: { value: 2, unit: 'mol' } }],
    ['3 lbs', { options: [], unit: 'lb', answer: { value: 3, unit: 'lb' } }],
    ['12 cms', { options: [], unit: 'cm', answer: { value: 12, unit: 'cm' } }],
    ['100 cms', { options: [], unit: 'm', answer: { value: 1, unit: 'm' } }],
  ];
  for (const [typed, q] of naturalCases) {
    assert.equal(judge(typed, q.answer), true, `judge(${typed})`);
    assert.equal(judgeDetail(typed, q.answer).correct, true, `judgeDetail(${typed})`);
    assert.equal(checkReply(q, typed).correct, true, `checkReply(${typed})`);
  }
  assert.equal(inUnit({ value: 5000, unit: 'g' }, 'kgs'), 5);
  assert.equal(inUnit({ value: 5, unit: 'ms' }, 's'), 0.005);
  // Megaohms must not trigger the molarity rewrite (M -> mol/L).
  assert.equal(inUnit({ value: 4.7, unit: 'MΩ' }, 'kΩ'), 4700);
  assert.equal(inUnit({ value: 4700, unit: 'kΩ' }, 'MΩ'), 4.7);
  assert.equal(inUnit({ value: 2, unit: 'megaohms' }, 'Ω'), 2e6);
  assert.equal(diagnoseReply({ answer: { value: 4700, unit: 'kΩ' }, unit: 'kΩ' }, '4.7 MΩ').correct, true);
  assert.equal(judge('4.7 MΩ', { value: 4700, unit: 'kΩ' }), true);
  // Recognised wrong/incompatible units (including trailing punctuation and m/M prefix mismatch) still fail with why: 'unit'.
  const wrongUnitCases = [
    ['19.74 kg', { options: [], unit: 'L', answer: { value: 19.74, unit: 'L' } }],
    ['19.74 kg.', { options: [], unit: 'L', answer: { value: 19.74, unit: 'L' } }],
    ['19.74 mL', { options: [], unit: 'L', answer: { value: 19.74, unit: 'L' } }],
    ['2 kg', { options: [], unit: 'mol', answer: { value: 2, unit: 'mol' } }],
    ['4.2 MJ', { options: [], unit: 'mJ', answer: { value: 4.2, unit: 'mJ' } }],
    ['4.2 mj', { options: [], unit: 'MJ', answer: { value: 4.2, unit: 'MJ' } }],
    ['3 mph', { options: [], unit: 'm/s', answer: { value: 3, unit: 'm/s' } }],
    ['19.74 kgs', { options: [], unit: 'J', answer: { value: 19.74, unit: 'J' } }],
    ['19.74 j', { options: [], unit: 'L', answer: { value: 19.74, unit: 'L' } }],
  ];
  for (const [typed, q] of wrongUnitCases) {
    assert.deepEqual(judgeDetail(typed, q.answer).why, 'unit', `judgeDetail(${typed})`);
    assert.equal(checkReply(q, typed).why, 'unit', `checkReply(${typed})`);
  }
  console.log('ok app: answer-check diagnoses unit, sign, reciprocal, percent, intermediate, and power of ten at $0');

  const typed = readTypedQuestion('3. Determine the wavelength of the He+ line from n = 5 to n = 2.\nA) 78.6 nm\nB) 91.5 nm\nC) 108.5 nm');
  assert.deepEqual([typed.number, typed.options], [3, ['78.6 nm', '91.5 nm', '108.5 nm']]);
  assert.deepEqual(readTypedQuestion('What is the pH of 0.01 M HCl? A) 1 B) 2 C) 3 D) 12').options, ['1', '2', '3', '12']);
  for (const ambiguous of ['1. Find x if 2x+3=7\n2. Find y if 3y=9', 'Why is the sky blue?', 'teach me thermodynamics',
    'Lecture 4 notes: entropy is a state function and the second law says it never decreases in an isolated system.']) {
    assert.equal(readTypedQuestion(ambiguous), null, ambiguous);
  }
}
console.log('ok app: typed answers are checked against the verified one; one typed problem is read without a model call');

// ── downscale geometry (app/jobs/media.mjs) ──────────────────────────────────────────────────────────────────────
{
  const { downscale, downscaleScaleFilter } = await import('./jobs/media.mjs');
  assert.match(downscaleScaleFilter(), /^scale=/);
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
  console.log('ok app: downscale preserves readable resolution on tall/wide screenshots and caps normal photos at 1800px');
}

// A review question as the model writes it (a template and its program, one computed slip), and the independent solve
// that agrees with it (used below, and by the server's review).
const sticks = { text: 'Sticks of 3.0 cm and 4.5 cm are laid end to end. How long are they together, in mm?', given: {},
  python: 's = fact("sum", 3.0 + 4.5, "cm")\nt = fact("total", s * 10, "mm")\nmistake("cm_not_mm", s, "did not convert the lengths from cm to mm")\nanswer(t, unit="mm")',
  steps: ['Together: 3.0 cm + 4.5 cm = {{sum}} cm.', 'Each cm is 10 mm: {{total}} mm.'], concepts: ['unit conversion'] };
const sticksSolved = JSON.stringify({ python: 'answer(75, unit="mm")' });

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
  assert.equal(profileText(items), 'Secure: molar mass. Shaky: limiting reagent (lost twice, quiz: the 25.0 mL is not converted to litres). ' +
    'Learning: titration. New: equilibrium constant.');
  const many = Array.from({ length: 40 }, (_, i) => ({ concept: `a rather long concept name ${i}`, status: ['secure', 'shaky', 'learning'][i % 3], wrong: i % 4 }));
  const long2 = profileText(many);
  assert.ok(tokens(long2) <= 120 && long2.length > 300, `${tokens(long2)} tokens`);
  assert.match(long2, /concept name 0\b/); // the most relevant are the ones kept
  assert.equal(profileText([]), '');
  const slip = 'the moles of NaOH are taken as the moles of acid (the 1 : 2 ratio is left out)'; // one question, two concepts
  assert.equal(profileText([{ concept: 'titration', status: 'shaky', mistake: slip }, { concept: 'mole fraction', status: 'shaky', mistake: slip }]),
    'Shaky: titration (quiz: the moles of NaOH are taken as the moles of acid), mole fraction.');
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
  const store = openLearner(join(dir0, 'app.sqlite'));
  const tit = store.state('u', 'Titration'), mf = store.state('u', 'mole fraction');
  assert.ok(tit.lost === 1 && tit.attempts === 1 && tit.correct === 1 && tit.mistake === 'the 25.0 mL is not converted to litres');
  assert.ok(mf.attempts === 2 && mf.lost === 0); // the check on board 2 and the quiz
  assert.ok(mastery(tit, Date.now()) < mastery(mf, Date.now()));
  const kinds = new DatabaseSync(join(dir0, 'app.sqlite')).prepare('SELECT kind, concepts FROM events ORDER BY id').all().map((e) => `${e.kind}:${JSON.parse(e.concepts).join('+')}`);
  assert.deepEqual(kinds, ['seen:titration+mole fraction', 'lost:titration', 'check:mole fraction', 'quiz:titration+mole fraction', 'slower:titration']);
  assert.deepEqual(store.sources('u', 'titration').map((s) => `${s.job}/${s.part}`), ['j1/q01']);
  // Handwritten photo check (<verdict>) records graded attempt + mistake for Mistake Radar.
  learning.tutorTurn(job1, 'q01', ctx, { intent: 'check', where: 'board 2 "Mole fraction of NaCl" at 1:05',
    shown: [{ type: 'tag', name: 'verdict', attrs: { status: 'wrong', mistake: 'forgot to divide by total moles' } }] });
  const mfAfter = store.state('u', 'mole fraction');
  assert.ok(mfAfter.attempts === 3 && mfAfter.wrong === 1 && mfAfter.mistake === 'forgot to divide by total moles');
  assert.ok(store.mistakeRadar('u').some((b) => b.example === 'forgot to divide by total moles'));
  // A practice round (nothing is due yet), through the route itself: one replayed call for the lesson that taught both
  // concepts, the weakest first; the question whose program fails is dropped.
  writeFileSync(join(dir0, 'review-1.txt'), [sticks, { ...sticks, text: 'Broken', python: 'answer(1/0)' }].map((x) => JSON.stringify(x)).join('\n'));
  writeFileSync(join(dir0, 'verify-1.txt'), sticksSolved);
  const call = async (path, body) => {
    const req = Object.assign([Buffer.from(JSON.stringify(body))], { method: 'POST' });
    const res = { writeHead(code) { this.code = code; }, end(b) { this.body = JSON.parse(b); } };
    await learning.route(req, res, new URL(`http://x${path}`));
    return res;
  };
  const made = await call('/api/review/round', { practice: true });
  assert.equal(made.code, 200, JSON.stringify(made.body));
  assert.ok(made.body.questions.length >= 1);
  assert.deepEqual(made.body.questions[0].concepts, ['titration']);
  assert.equal((await call('/api/review/answer', { round: made.body.round, id: made.body.questions[0].id, reply: '7.5 mm' })).body.mistake,
    'did not convert the lengths from cm to mm');
  const profile = learning.profile(job1, 'q01');
  assert.match(profile, /^.*shaky: titration \(lost once, quiz: the 25\.0 mL is not converted to litres\)/i);
  assert.ok(tokens(profile) <= 120);
  store.close();
  rmSync(dir0, { recursive: true, force: true });
  console.log('ok app: lessons, tutor turns, checks, quizzes and changes are signals, each counted once, on the right concept');

  // Two lessons finished two days ago: a concept-first review round requests questions per concept and interleaves them.
  const dir2 = mkdtempSync(join(tmpdir(), 'learner-'));
  const two = new Map(['j1', 'j2'].map((id) => [id, { id, lessons: { q01: { qid: 'q01' } }, questions: [{ id: 'q01', text: `Question of ${id}` }] }]));
  const plans = { j1: { topic: 'Unit conversion', boards: [] }, j2: { topic: 'Mole fraction', boards: [] } };
  const pre = openLearner(join(dir2, 'app.sqlite'));
  const twoDaysAgo = Date.now() - 2 * DAY;
  ['j1', 'j2'].forEach((id, i) => pre.record('u', { kind: 'finished', at: twoDaysAgo + i, job: id, part: 'q01', concepts: [plans[id].topic], ref: id }));
  pre.close();
  for (const n of [1]) writeFileSync(join(dir2, `review-${n}.txt`), [
    { ...sticks, text: `${sticks.text} (UC a)`, concepts: ['unit conversion'] },
    { ...sticks, text: `${sticks.text} (MF a)`, concepts: ['mole fraction'] },
    { ...sticks, text: `${sticks.text} (UC b)`, concepts: ['unit conversion'] },
    { ...sticks, text: `${sticks.text} (MF b)`, concepts: ['mole fraction'] },
  ].map((x) => JSON.stringify(x)).join('\n'));
  for (const n of [1, 2, 3, 4]) writeFileSync(join(dir2, `verify-${n}.txt`), sticksSolved);
  const pair = createLearning({ data: dir2, user: 'u', jobs: two, context: (j) => ({ plan: plans[j.id] }), llm: `replay:${dir2}`, log: () => {} });
  const reply = { writeHead(code) { this.code = code; }, end(b) { this.body = JSON.parse(b); } };
  await pair.route({ method: 'GET' }, reply, new URL('http://x/api/review'));
  assert.deepEqual(reply.body.due.map((c) => c.concept), ['unit conversion', 'mole fraction']);
  const served = Object.create(reply);
  await pair.route(Object.assign([Buffer.from('{}')], { method: 'POST' }), served, new URL('http://x/api/review/round'));
  assert.deepEqual(served.body.questions.map((x) => x.concepts.join()), ['unit conversion', 'mole fraction', 'unit conversion', 'mole fraction']);
  rmSync(dir2, { recursive: true, force: true });
  console.log('ok app: concept-first review interleaves questions across due concepts');

  // Mastery loop upgrades: in-place sources migration, diagnostic/exam SRS without lessons,
  // 3-target n=1 review with level fallback + slip scoring, time-decayed resolvable Mistake Radar,
  // struggle-due clearing, autoCompletePlan, unified mistakes(), personalFocus, and standingLine.
  const dir3 = mkdtempSync(join(tmpdir(), 'mastery-loop-'));
  try {
    const migPath = join(dir3, 'app.sqlite');
    const legacyDb = new DatabaseSync(migPath);
    legacyDb.exec(`CREATE TABLE sources (user TEXT NOT NULL, concept TEXT NOT NULL, job TEXT NOT NULL, part TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user, concept, job, part));
      INSERT INTO sources (user, concept, job, part, at) VALUES ('u1', 'stoichiometry', 'oldjob', 'q01', ${Date.now() - 5 * DAY});`);
    legacyDb.close();
    const mDb = openAppDb(migPath);
    const mMem = openMemory(mDb.db);
    const mLearner = openLearner(mDb.db);
    // In-place migration added nullable course_id and preserved existing rows without data loss.
    const srcCols = mDb.db.prepare('PRAGMA table_info(sources)').all();
    assert.ok(srcCols.some((c) => c.name === 'course_id' && c.notnull === 0));
    assert.deepEqual(mLearner.sources('u1', 'stoichiometry').map((s) => s.job), ['oldjob']);

    // Course + diagnostic/exam SRS entry with job: null, part: null, courseId.
    const course = mMem.addCourse('u1', { name: 'Chemistry 101' });
    const oldAt = Date.now() - 2 * DAY;
    mLearner.record('u1', { kind: 'review', at: oldAt, courseId: course.id, concepts: ['thermodynamics'], o: 0, ref: 'diag/1', data: { correct: false, mistake: 'wrong sign on exothermic heat' } });
    assert.equal(mLearner.sources('u1', 'thermodynamics')[0].courseId, course.id);
    assert.equal(mLearner.sources('u1', 'thermodynamics')[0].job, null);

    // Seed level-1 bank template for level-2 student to prove +/-1 fallbackLevel reuse at $0.
    const thermoTpl = { ...readTemplate(sticks).template, v: 2, concepts: ['thermodynamics'] };
    mDb.putQuestionTemplate({ sourceKey: `course:${course.id}`, concepts: ['thermodynamics'], level: 1, kind: 'open', template: thermoTpl });
    const mLearn = createLearning({ data: dir3, user: 'u1', jobs: new Map(), context: () => null, llm: 'replay:/nonexistent-should-not-run', db: mDb, memory: mMem, log: () => {} });
    const callM = async (method, path, body = null) => {
      const req = Object.assign(body ? [Buffer.from(JSON.stringify(body))] : [], { method });
      const res = { writeHead(code) { this.code = code; }, end(b) { this.body = JSON.parse(b); } };
      await mLearn.route(req, res, new URL(`http://x${path}`), 'u1');
      return res;
    };
    const ov = (await callM('GET', '/api/review?tz=0')).body;
    assert.ok(ov.due.some((c) => c.concept === 'thermodynamics' && c.lessons.length === 0 && c.courses.includes(course.id)));
    const diagRev = await callM('POST', '/api/review/round', {});
    assert.equal(diagRev.code, 200, JSON.stringify(diagRev.body));
    assert.equal(diagRev.body.fromBank, true);
    assert.equal(diagRev.body.questions[0].concepts[0], 'thermodynamics');

    // 3 due targets request n = 1 each (zero discarded paid questions) and interleave distinct concepts.
    const dir3b = mkdtempSync(join(tmpdir(), 'review-3-'));
    try {
      const l3Db = openAppDb(join(dir3b, 'app.sqlite'));
      const l3 = openLearner(l3Db.db);
      const tDue = Date.now() - 2 * DAY;
      for (const c of ['alpha', 'beta', 'gamma']) {
        l3.record('u1', { kind: 'review', at: tDue, concepts: [c], o: 0, ref: `seed/${c}`, data: { correct: false } });
      }
      // Batched cold review: 3 due targets trigger ONE generator call (review-1.txt) and interleave distinct concepts.
      writeFileSync(join(dir3b, 'review-1.txt'), ['alpha', 'beta', 'gamma'].map((c, i) => JSON.stringify({ ...sticks, text: `${sticks.text} #${i + 1}`, concepts: [c] })).join('\n'));
      for (const n of [1, 2, 3]) writeFileSync(join(dir3b, `verify-${n}.txt`), sticksSolved);
      const l3Learn = createLearning({ data: dir3b, user: 'u1', jobs: new Map(), context: () => null, llm: `replay:${dir3b}`, db: l3Db, log: () => {} });
      const req3 = Object.assign([Buffer.from('{}')], { method: 'POST' });
      const res3 = { writeHead(code) { this.code = code; }, end(b) { this.body = JSON.parse(b); } };
      await l3Learn.route(req3, res3, new URL('http://x/api/review/round'), 'u1');
      assert.equal(res3.code, 200, JSON.stringify(res3.body));
      assert.equal(res3.body.questions.length, 3);
      assert.deepEqual(res3.body.questions.map((q) => q.concepts[0]).sort(), ['alpha', 'beta', 'gamma']);
      assert.equal(existsSync(join(dir3b, 'review-2.prompt.md')), false); // single batched generator call!
      l3Db.close();
    } finally { rmSync(dir3b, { recursive: true, force: true }); }

    // Mistake Radar scoring in review rounds picks the template matching the drilled mistake category.
    const mmDb = openAppDb(join(dir3, 'mm.sqlite'));
    const mmLearner = openLearner(mmDb.db);
    const otherTpl = { ...readTemplate({ ...sticks, text: 'Plain mass? {{a}} cm', python: "x = a * 2\nmistake('wrong_sign', -x, 'flipped the sign')\nanswer(x, unit='mm')", steps: ['x = {{x}} mm.'] }).template, v: 2, concepts: ['conversion'] };
    const unitTpl = { ...readTemplate(sticks).template, v: 2, concepts: ['conversion'] };
    const otherId = mmDb.putQuestionTemplate({ sourceKey: 't/c', concepts: ['conversion'], level: 2, kind: 'open', template: otherTpl });
    const unitId = mmDb.putQuestionTemplate({ sourceKey: 't/c', concepts: ['conversion'], level: 2, kind: 'open', template: unitTpl });
    assert.notEqual(otherId, unitId);
    mmLearner.record('u1', { kind: 'review', at: Date.now() - 2000, concepts: ['conversion'], o: 0, ref: 'mm/1', data: { correct: false, mistake: 'left length in cm instead of mm' } });
    mmLearner.record('u1', { kind: 'review', at: Date.now() - 1000, concepts: ['conversion'], o: 0, ref: 'mm/2', data: { correct: false, mistake: 'forgot unit conversion from mL to L' } });
    const mmLearn = createLearning({ data: dir3, user: 'u1', jobs: new Map(), context: () => null, llm: 'replay:/nonexistent', db: mmDb, log: () => {} });
    const mmRes = { writeHead(code) { this.code = code; }, end(b) { this.body = JSON.parse(b); } };
    await mmLearn.route(Object.assign([Buffer.from(JSON.stringify({ mistakeCategory: 'Unit Conversion' }))], { method: 'POST' }), mmRes, new URL('http://x/api/review/round'), 'u1');
    assert.equal(mmRes.code, 200);
    assert.match(mmRes.body.questions[0].text, /stick/i); // matched unitTpl, not otherTpl
    mmDb.close();

    // Time-decayed & resolvable Mistake Radar + learnerProfile + personalFocus + struggle-due clearing.
    const decDb = openAppDb(join(dir3, 'decay.sqlite'));
    const dec = openLearner(decDb.db);
    const nowT = Date.now();
    // 45-day-old slips decay below active threshold.
    dec.record('u1', { kind: 'review', at: nowT - 45 * DAY, concepts: ['optics'], o: 0, ref: 'd/old1', data: { correct: false, mistake: 'wrong sign on lens distance' } });
    dec.record('u1', { kind: 'review', at: nowT - 44 * DAY, concepts: ['optics'], o: 0, ref: 'd/old2', data: { correct: false, mistake: 'reversed sign of focal length' } });
    assert.equal(dec.mistakeRadar('u1', 5, { now: nowT }).length, 0);
    // Fresh recurring slips appear in radar, recommendedNext, learnerProfile, and personalFocus.
    dec.record('u1', { kind: 'review', at: nowT - 3000, concepts: ['kinematics'], o: 0, ref: 'd/u1', data: { correct: false, mistake: 'did not convert km to m' } });
    dec.record('u1', { kind: 'review', at: nowT - 2000, concepts: ['kinematics'], o: 0, ref: 'd/u2', data: { correct: false, mistake: 'wrong unit conversion mL to L' } });
    assert.equal(dec.mistakeRadar('u1', 5, { now: nowT })[0].category, 'Unit Conversion');
    assert.match(dec.learnerProfile('u1', ['vectors'], nowT), /Recurring slips: Unit Conversion\./);
    assert.match(dec.personalFocus('u1', ['kinematics'], nowT).label, /kinematics|Unit Conversion/);
    // 2 consecutive clean graded passes resolve the category and advance recommendedNext.
    dec.record('u1', { kind: 'review', at: nowT - 1000, concepts: ['kinematics'], o: 1, ref: 'd/p1', data: { correct: true, tries: 1 } });
    dec.record('u1', { kind: 'review', at: nowT - 500, concepts: ['kinematics'], o: 1, ref: 'd/p2', data: { correct: true, tries: 1 } });
    assert.equal(dec.mistakeRadar('u1', 5, { now: nowT }).length, 0);
    assert.doesNotMatch(dec.recommendedNext('u1', [], nowT)?.title || '', /Unit Conversion/);
    // Struggle-triggered due advances after passing a graded check right away.
    const stLost = applySignal({}, { kind: 'lost' }, nowT);
    assert.ok(stLost.due === nowT + DAY);
    const stCleared = applySignal(stLost, { kind: 'quiz', o: 1 }, nowT + 60e3);
    assert.ok(stCleared.due > nowT + DAY);
    decDb.close();

    // autoCompletePlan on lesson watch, drill pass, and mock exam submission + unified mistakes() with mock-exam slip.
    const planCourse = mMem.addCourse('u1', { name: 'Physics Plan' });
    const otherPlanCourse = mMem.addCourse('u1', { name: 'Other Plan' });
    const todayStr = dayOf();
    const pJob = { id: 'pjob12345678', userId: 'u1', courseId: planCourse.id, lessons: { q01: { qid: 'q01', resume: { t: 100, done: true } } }, questions: [{ id: 'q01', text: 'Force', concepts: ['newtons second law'] }] };
    const pLesson = mMem.addPlanItem('u1', planCourse.id, { title: 'Watch force lesson', kind: 'lesson', jobId: pJob.id, part: 'q01' });
    const pUnwatched = mMem.addPlanItem('u1', planCourse.id, { title: 'Watch unwatched lesson', kind: 'lesson', jobId: pJob.id, part: 'q02' });
    const pDrill = mMem.addPlanItem('u1', planCourse.id, { title: 'Drill kinematics', kind: 'drill', concept: 'kinematics' });
    const pMock = mMem.addPlanItem('u1', planCourse.id, { title: 'Mock exam', kind: 'mock' });
    const pUnrel = mMem.addPlanItem('u1', planCourse.id, { title: 'Read unrelated chapter', kind: 'lesson', concept: 'entropy' });
    const pTodayRev = mMem.addPlanItem('u1', planCourse.id, { title: 'Daily review', kind: 'review', targetDate: todayStr });
    const pFutureRev = mMem.addPlanItem('u1', planCourse.id, { title: 'Exam-eve review', kind: 'review', targetDate: '2099-12-31' });
    const pOtherRev = mMem.addPlanItem('u1', otherPlanCourse.id, { title: 'Other course review', kind: 'review', targetDate: todayStr });
    const pLearn = createLearning({ data: dir3, user: 'u1', jobs: new Map([[pJob.id, pJob]]), context: () => ({ plan: { topic: 'Newtons second law', concepts: ['newtons second law'], boards: [] } }), llm: 'fake', db: mDb, memory: mMem, log: () => {} });
    pLearn.watched(pJob, 'q01', pJob.lessons.q01);
    assert.equal(mMem.plan('u1', planCourse.id).find((x) => x.id === pLesson.id).done, true);
    assert.equal(mMem.plan('u1', planCourse.id).find((x) => x.id === pUnrel.id).done, false);
    // Quiz pass on an unwatched lesson never marks its lesson plan step done.
    const qCopy = { id: 'qz1', tries: 1 };
    pLearn.quizAnswer(pJob, 'q02', { plan: { concepts: ['newtons second law'], boards: [] } }, qCopy, { correct: false, mistake: { says: 'used mass instead of weight' } }, false);
    pLearn.quizAnswer(pJob, 'q02', { plan: { concepts: ['newtons second law'], boards: [] } }, { ...qCopy, tries: 2 }, { correct: true }, true);
    assert.equal(mMem.plan('u1', planCourse.id).find((x) => x.id === pUnwatched.id).done, false);
    pLearn.tutorTurn(pJob, 'q01', { plan: { concepts: ['newtons second law'], boards: [] } }, { intent: 'check', where: 'board 1', shown: [{ type: 'tag', name: 'verdict', attrs: { status: 'wrong', mistake: 'sign error on friction' } }] });
    // 0-due practice round must NOT auto-complete even today's review step.
    const callP = async (path, body) => {
      const r = { writeHead(code) { this.code = code; }, end(b) { this.body = b ? JSON.parse(b) : null; } };
      await pLearn.route(Object.assign([Buffer.from(JSON.stringify(body))], { method: 'POST' }), r, new URL(`http://x${path}`), 'u1');
      return r;
    };
    mLearner.saveRound('u1', { id: 'dr1', at: Date.now(), mode: 'drill', courseId: planCourse.id, concepts: ['kinematics'], questions: [
      { id: 'qd', text: 'Q', options: [], unit: 'm', concepts: ['kinematics'], answer: { value: 5, unit: 'm' }, explain: '5 m' },
    ] }, 'served');
    await callP('/api/practice/answer', { round: 'dr1', id: 'qd', reply: '5' });
    assert.equal(mMem.plan('u1', planCourse.id).find((x) => x.id === pDrill.id).done, true);
    // Clearing an actual due concept completes today's same-course review step, never future or other-course steps.
    const clrDb = openAppDb(join(dir3, 'clear-due.sqlite'));
    const clrMem = openMemory(clrDb.db), clrLearner = openLearner(clrDb.db);
    const cA = clrMem.addCourse('u1', { name: 'Course A' }), cB = clrMem.addCourse('u1', { name: 'Course B' });
    const revTodayA = clrMem.addPlanItem('u1', cA.id, { title: 'Review A today', kind: 'review', targetDate: todayStr });
    const revFutureA = clrMem.addPlanItem('u1', cA.id, { title: 'Review A exam eve', kind: 'review', targetDate: '2099-12-31' });
    const revOtherB = clrMem.addPlanItem('u1', cB.id, { title: 'Review B today', kind: 'review', targetDate: todayStr });
    const clrLearn = createLearning({ data: dir3, user: 'u1', jobs: new Map(), context: () => null, llm: 'fake', db: clrDb, memory: clrMem, log: () => {} });
    // 0-due practice pass keeps revTodayA open.
    clrLearner.saveRound('u1', { id: 'zd1', at: Date.now(), mode: 'drill', courseId: cA.id, concepts: ['momentum'], questions: [
      { id: 'q0', text: 'Q', options: [], unit: 'N', concepts: ['momentum'], answer: { value: 3, unit: 'N' }, explain: '3' },
    ] }, 'served');
    await clrLearn.route(Object.assign([Buffer.from(JSON.stringify({ round: 'zd1', id: 'q0', reply: '3' }))], { method: 'POST' }),
      { writeHead() {}, end() {} }, new URL('http://x/api/practice/answer'), 'u1');
    assert.equal(clrMem.plan('u1', cA.id).find((x) => x.id === revTodayA.id).done, false);
    // Due concept cleared in Course A completes revTodayA, keeps revFutureA and revOtherB open.
    clrLearner.record('u1', { kind: 'finished', at: Date.now() - 3 * DAY, courseId: cA.id, concepts: ['impulse'], ref: 'clr/due' });
    clrLearner.saveRound('u1', { id: 'dr2', at: Date.now(), mode: 'drill', hadDue: true, courseId: cA.id, concepts: ['impulse'], questions: [
      { id: 'q1', text: 'Q', options: [], unit: 'N', concepts: ['impulse'], answer: { value: 4, unit: 'N' }, explain: '4' },
    ] }, 'served');
    await clrLearn.route(Object.assign([Buffer.from(JSON.stringify({ round: 'dr2', id: 'q1', reply: '4' }))], { method: 'POST' }),
      { writeHead() {}, end() {} }, new URL('http://x/api/practice/answer'), 'u1');
    assert.equal(clrMem.plan('u1', cA.id).find((x) => x.id === revTodayA.id).done, true);
    assert.equal(clrMem.plan('u1', cA.id).find((x) => x.id === revFutureA.id).done, false);
    assert.equal(clrMem.plan('u1', cB.id).find((x) => x.id === revOtherB.id).done, false);
    assert.equal(mMem.plan('u1', planCourse.id).find((x) => x.id === pTodayRev.id).done, false);
    assert.equal(mMem.plan('u1', planCourse.id).find((x) => x.id === pFutureRev.id).done, false);
    assert.equal(mMem.plan('u1', otherPlanCourse.id).find((x) => x.id === pOtherRev.id).done, false);
    clrDb.close();
    // Unsubmitted timed exam rejects /api/practice/answer, /api/review/answer, and /api/practice/twin with 400.
    const examQ = (await instantiate(readTemplate(sticks).template)).question;
    mLearner.saveRound('u1', { id: 'ex1', at: Date.now() + 1000, mode: 'exam', submitted: false, courseId: planCourse.id, concepts: ['unit conversion'], questions: [{ ...examQ, concepts: ['unit conversion'], courseId: planCourse.id }] }, 'served');
    assert.equal((await callP('/api/practice/answer', { round: 'ex1', id: examQ.id, hint: true })).code, 400);
    assert.equal((await callP('/api/review/answer', { round: 'ex1', id: examQ.id, reply: '7.5 mm' })).code, 400);
    assert.equal((await callP('/api/practice/twin', { round: 'ex1', id: examQ.id })).code, 400);
    // Twin in a review/drill round preserves q.courseId.
    const twinTplId = mDb.putQuestionTemplate({ sourceKey: 'tw/c', concepts: ['unit conversion'], level: 1, kind: 'open', template: { ...readTemplate(sticks).template, v: 2, concepts: ['unit conversion'] } });
    mLearner.saveRound('u1', { id: 'tw1', at: Date.now() + 500, mode: 'drill', concepts: ['unit conversion'], questions: [
      { ...examQ, id: 'qt1', templateId: twinTplId, courseId: planCourse.id, concepts: ['unit conversion'] },
    ] }, 'served');
    const twinOut = await callP('/api/practice/twin', { round: 'tw1', id: 'qt1' });
    assert.equal(twinOut.code, 200);
    assert.equal(mLearner.round('u1', 'tw1').questions.at(-1).courseId, planCourse.id);
    // Cap twins at 3 per source question (including chained twins); 4th returns 429.
    assert.equal((await callP('/api/practice/twin', { round: 'tw1', id: twinOut.body.question.id })).code, 200);
    assert.equal((await callP('/api/practice/twin', { round: 'tw1', id: 'qt1' })).code, 200);
    const twin4 = await callP('/api/practice/twin', { round: 'tw1', id: 'qt1' });
    assert.equal(twin4.code, 429);
    assert.match(twin4.body.error, /3 similar versions/);
    // Mock exam submission stores q.mistake (non-null slip in mistake()) and auto-completes mock plan row.
    await callP('/api/practice/submit', { round: 'ex1', answers: { [examQ.id]: '7.5 mm' }, elapsedSec: 30 });
    assert.equal(mMem.plan('u1', planCourse.id).find((x) => x.id === pMock.id).done, true);
    assert.equal(pLearn.mistake('u1', `ex1/${examQ.id}`).slip, 'did not convert the lengths from cm to mm');
    const allM = pLearn.mistakes('u1', 10);
    assert.ok(allM.some((m) => m.ref === `ex1/${examQ.id}` && m.slip === 'did not convert the lengths from cm to mm'));
    assert.ok(allM.some((m) => m.source === 'quiz' && m.slip === 'used mass instead of weight'));
    assert.ok(allM.some((m) => m.source === 'check' && m.slip === 'sign error on friction'));
    assert.equal(mMem.plan('u1', planCourse.id).find((x) => x.id === pUnrel.id).done, false);

    // standingLine includes only stable names (no volatile counts, todayPlan, or reminders).
    const line = standingLine({ counts: { due: 2 }, concepts: [{ concept: 'vectors', status: 'shaky' }], mistakeRadar: [{ category: 'Unit Conversion', count: 5 }], todayPlan: 'Review vectors' }, [{ id: 'r1' }]);
    assert.match(line, /shaky ideas: vectors/);
    assert.match(line, /top slip pattern: Unit Conversion/);
    assert.ok(!/due|today's plan|reminder|5x|\(5\)/i.test(line));
    mDb.close();
  } finally { rmSync(dir3, { recursive: true, force: true }); }
  console.log('ok app: mastery-review-loop migration, diagnostic SRS, 3-target n=1 interleaved review, level fallback, decaying Mistake Radar, autoCompletePlan, unified mistakes, personalFocus, standingLine');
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
// The learner met "arithmetic" in this lesson two days ago, so it is due for review, and the permanent question bank
// holds a checked template for it (served at $0 with no model call).
const seedDb = openAppDb(join(data, 'app.sqlite'));
const seed = openLearner(seedDb.db);
seed.record('owner', { kind: 'finished', at: Date.now() - 2 * DAY, job, part: qid, concepts: ['Arithmetic'], ref: 'seed' });
seedDb.putQuestionTemplate({ sourceKey: `${job}/${qid}`, concepts: ['arithmetic'], level: 2, kind: 'open', template: { ...readTemplate(sticks).template, v: 2, concepts: ['arithmetic'] } });
seed.close();
seedDb.close();

const lesson = `/api/jobs/${job}/lessons/${qid}`;
const tutor = `/api/tutor/${job}/${qid}`;
let app, base, stopped, cookie;
let output = '';
let appData;
const login = async (email) => (cookie = await signIn(base, email, appData));
const hasDocker = spawnSync('docker', ['image', 'inspect', 'explainer-python:1'], { stdio: 'ignore' }).status === 0;
async function start(ownerEmail, env = {}) {
  appData = env.APP_DATA || data;
  app = spawn(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url))], {
    env: { ...process.env, APP_DATA: data, APP_OWNER_EMAIL: ownerEmail, APP_TUTOR: `agent:${data}`, PORT: '',
      ...(hasDocker && { EXPLAINER_PYTHON_SANDBOX: 'docker' }), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  stopped = once(app, 'exit');
  output = '';
  app.stderr.on('data', (chunk) => { output += chunk; });
  const lines = createInterface({ input: app.stdout });
  for await (const line of lines) {
    const port = /Grademaxx on port (\d+)/.exec(line)?.[1];
    if (port) { base = `http://127.0.0.1:${port}`; app.stdout.on('data', (chunk) => { output += chunk; }).resume(); return; }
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
  await start('owner@selftest.test');
  await login('owner@selftest.test');
  assert.ok(cookie);

  assert.equal((await api(tutor)).status, 200);
  const partial = await slowSave({ board: 's0', strokes: [] });
  partial.req.destroy();
  await assert.rejects(partial.completed);
  assert.equal((await api('/api/settings')).status, 200);
  const libraSettings = userSettingsFor('libra-tts');
  assert.equal(libraSettings.find((s) => s.key === 'voice').default, 'nina');
  assert.ok('sam' in libraSettings.find((s) => s.key === 'voice').choices);
  assert.ok('documentary' in libraSettings.find((s) => s.key === 'tone').choices);
  assert.equal(libraSettings.find((s) => s.key === 'tone').allowText, undefined);
  console.log('ok app: legacy tutor context and request errors');

  const due = await (await api('/api/review?tz=0')).json();
  assert.deepEqual(due.due.map((c) => c.concept), ['arithmetic']);
  assert.deepEqual(due.due[0].lessons.map((l) => `${l.job}/${l.part}`), [`${job}/${qid}`]);
  assert.equal(due.counts.due, 1);
  const round = await (await json('/api/review/round', 'POST', {})).json();
  assert.ok(!existsSync(join(data, 'review-1.prompt.md'))); // served from question_bank: no model call
  assert.ok(round.fromBank && round.questions.length >= 1);
  const rq = round.questions[0];
  assert.ok(rq.concepts.join() === 'arithmetic' && rq.unit === 'mm' && !('answer' in rq) && !('mistakes' in rq));
  const answer1 = (reply) => json('/api/review/answer', 'POST', { round: round.round, id: rq.id, reply }).then((r) => r.json());
  assert.deepEqual(await answer1('7.5'), { correct: false, why: 'mistake', mistake: 'did not convert the lengths from cm to mm', done: false });
  const right = await answer1('75 mm');
  const [arith] = right.mastery;
  assert.ok(right.correct && right.done && right.answer === '75 mm' && arith.concept === 'arithmetic');
  assert.ok(arith.after > arith.before, JSON.stringify(arith));
  assert.deepEqual(await answer1('76 mm'), right); // a question that is done keeps its answer
  const after = await (await api('/api/review?tz=0')).json();
  assert.ok(after.due.length === 0 && after.streak === 1 && after.next > Date.now() + DAY);
  assert.equal(after.concepts[0].status, 'learning');
  console.log('ok app: review: what is due, bank served at $0, a computed mistake named, mastery moved');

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
  assert.match(readFileSync(prompt, 'utf8'), /=== USER ===\nABOUT THE STUDENT \(from earlier sessions\): Learning: arithmetic\.\n\n=== ASSISTANT ===\nNoted\.\n\n=== USER ===\nMODE: GUIDED STEP 1\/3[^\n]*\n\n\n\nSTUDENT: Please explain this\.\n\n=== YOUR TURN/); // profile anchored once in prefix, guided default
  const answer = await json(tutor + '/quiz/answer', 'POST', { round: 1, id: 'a', reply: '2' });
  assert.equal(answer.status, 200, await answer.text());
  writeFileSync(join(data, 'tutor-1.txt'), 'Here is an explanation.');
  const streamed = await (await turn).text();
  assert.match(streamed, /"type":"done"/);
  assert.equal(streamed.trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.type === 'text').map((e) => e.text).join(''), 'Here is an explanation.');
  const saved = await (await api(tutor)).json();
  assert.equal(saved.turns.length, 2);
  const persisted = JSON.parse(readFileSync(join(dir, 'tutor', `${qid}.json`), 'utf8'));
  assert.equal(persisted.quizzes[0].questions[0].result.correct, true);
  console.log('ok app: overlapping tutor reply and quiz answer both persist');
  assert.equal((await json(lesson + '/resume', 'POST', { t: 30, done: true })).status, 200);

  await stop();
  await start('owner@selftest.test');
  assert.equal((await api('/api/settings')).status, 200);
  await stop();
  await start('new-owner@selftest.test');
  assert.equal((await api('/api/settings')).status, 401);
  console.log('ok app: sessions survive a restart; a new owner email ends the old owner\'s sessions');
  const kinds = new DatabaseSync(join(data, 'app.sqlite')).prepare('SELECT kind, ref FROM events ORDER BY id').all().map((e) => `${e.kind} ${e.ref}`);
  assert.deepEqual(kinds, ['finished seed', `review ${round.round}/${rq.id}`, `quiz ${job}/${qid}/a`, `finished ${job}/${qid}`]);
  console.log('ok app: the server signals the learner model: lesson finished, quiz and review answers');
} finally {
  if (app) await stop();
  rmSync(data, { recursive: true, force: true });
}

// ── the platform: engine events -> lesson state, saves, streams, solving ahead, the watchdog, restarts ───────────
const { applyEvent, coalesce, writeAtomic } = await import('./state.mjs');
const { emit, parseEvent, setEventSink } = await import('../engine/events.mjs');
{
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
    { type: 'solved', option: 'B', value: 12.01, unit: 'L', agreement: 'agree' }, { type: 'stage', stage: 'writing' },
    { type: 'board', k: 1, published: 2, total: null }, { type: 'cost', stage: 'planner', input: 5000, cached: 4000, output: 800, usd: 0.0009 },
    { type: 'board', k: 2, published: 3, total: 4 }, { type: 'stage', stage: 'reading' /* late and lower: progress never goes back */ },
    { type: 'cost', stage: 'tts', usd: 0.0005 }, { type: 'done', boards: 3, seconds: 41.5, usd: 0.0035 },
  ];
  const progress = events.map((e, i) => applyEvent(l, e, 1000 + 500 * (i + 1)).progress);
  assert.deepEqual(progress, [10, 45, 45, 45, 45, 60, 60, 75, 75, 75, 75]);
  assert.equal(l.step, 'reading');
  assert.deepEqual([l.built, l.total, l.solved.agreement], [3, 4, 'agree']);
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
  console.log('ok app: engine events become the lesson state (stage, progress, boards, answer, cost, timeline, end); leaked reasoning stays out of the answer card');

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
  console.log('ok app: job saves are coalesced, never overlap, land the last state and leave no temp file');
}

// The engine's command line says how a command went in events: a solve from the shared cache, and failures.
{
  const { solutionKey } = await import('../engine/shared/question.mjs');
  const tmp = mkdtempSync(join(tmpdir(), 'explainer-cli-'));
  const q = { id: 'q01', text: 'What is 6 times 7?', options: ['42', '24'] };
  writeFileSync(join(tmp, 'questions.json'), JSON.stringify({ questions: [q, { id: 'q02', text: 'What is 5 plus 5?', options: [] }] }));
  mkdirSync(join(tmp, 'shared'));
  writeFileSync(join(tmp, 'shared', `${solutionKey(q)}.json`), JSON.stringify({ q, solved: { asked: 'product', big_idea: '', steps: [], twin: '', python: '' },
    run: { facts: { p: { value: 42 } }, answer: { value: 42, option: 'A' } }, verified: { option: 'A', value: 42 } }));
  writeFileSync(join(tmp, 'lesson.mjs'), `export default ${JSON.stringify({ title: 'T', questions: join(tmp, 'questions.json'), solved: join(tmp, 'solved'),
    sharedSolved: join(tmp, 'shared'), settings: { solver: `replay:${join(tmp, 'none')}`, planner: `replay:${join(tmp, 'none')}` } })};\n`);
  const cli = async (...args) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../engine/cli.mjs', import.meta.url)), ...args], { stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, EXPLAINER_OUT_DIR: join(tmp, 'out') } });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    const [code] = await once(child, 'exit');
    return { code, events: out.split('\n').map(parseEvent).filter(Boolean) };
  };
  const solved = await cli('solve', tmp, '--only', 'q01');
  assert.equal(solved.code, 0);
  assert.deepEqual(solved.events.map((e) => e.type), ['stage', 'solved', 'done']);
  assert.deepEqual([solved.events[0].stage, solved.events[1].option, solved.events[1].agreement], ['solving', 'A', 'cached']);
  assert.ok(existsSync(join(tmp, 'solved')), 'the solution is kept where the lesson looks for it');
  const unsolved = await cli('solve', tmp, '--only', 'q02');
  assert.equal(unsolved.code, 1);
  assert.equal(unsolved.events.at(-1).type, 'failed');
  assert.match(unsolved.events.at(-1).error, /replay: no recorded response/);
  const nothing = await cli('check', tmp, '--only', 'q09');
  assert.notEqual(nothing.code, 0);
  assert.deepEqual(nothing.events.map((e) => e.type), ['failed']);
  // The app writes plain JSON settings; a hand-written lesson keeps its module; JSON wins when both are there.
  const { loadLessonFile } = await import('../engine/shared/fs.mjs');
  assert.equal((await loadLessonFile(tmp)).title, 'T');
  writeFileSync(join(tmp, 'lesson.json'), JSON.stringify({ title: 'from the app' }));
  assert.equal((await loadLessonFile(tmp)).title, 'from the app');
  assert.equal(await loadLessonFile(join(tmp, 'shared')), null);
  rmSync(tmp, { recursive: true, force: true });
  console.log('ok cli: solve and check say how they went in events (stage, solved, done; failed with the exit status)');
}

/** A Server-Sent Events reader: wait(f) resolves with the first event (so far or to come) for which f(event) holds. */
function stream(path, headers = {}) {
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

const pdata = mkdtempSync(join(tmpdir(), 'explainer-platform-test-'));
const pjob = 'feed00000001', pdir = join(pdata, 'jobs', pjob);
const questions = ['1 + 1', '2 + 2', '3 + 3'].map((x, i) => ({ id: `q0${i + 1}`, text: `What is ${x}?`, options: ['1', '2', '4', '6'] }));
mkdirSync(pdir, { recursive: true });
writeFileSync(join(pdir, 'questions.json'), JSON.stringify({ name: 'Sums', questions }));
writeFileSync(join(pdir, 'job.json'), JSON.stringify({ id: pjob, created: Date.now(), name: 'Sums', status: 'ready', settings: {}, questions, lessons: {} }));
const stub = { APP_DATA: pdata, APP_ENGINE: 'app/stub-engine.mjs', STUB_STEP_MS: '150', STUB_SOLVE_MS: '700', STUB_HANG: 'q03',
  STUB_FAIL: 'q02', APP_SAVE_MS: '100' };
const lessonIn = (e, part) => e.event === 'job' && e.data.id === pjob && e.data.lessons?.[part];
try {
  await start('owner@platform.test', { ...stub, APP_WATCHDOG_MINUTES: '0.03' });
  await login('owner@platform.test');
  const lib = stream('/api/events');
  const snap = await lib.wait((e) => e.event === 'library');
  assert.match(lib.headers()['content-type'], /^text\/event-stream/);
  assert.equal(lib.headers()['x-accel-buffering'], 'no');
  assert.deepEqual([snap.data.jobs[0].id, snap.data.credits], [pjob, null]);  // the owner has no lesson count

  // A lesson plays its question board at once, while its question is solved.
  const started = await json(`/api/jobs/${pjob}/lessons`, 'POST', { qid: 'q01', settings: { explanation: 'quick' } });
  assert.equal(started.status, 200);
  const { part, job: after } = await started.json();
  assert.equal(part, 'q01-quick');
  assert.ok(['queued', 'running'].includes(after.lessons[part].status));
  assert.equal(after.lessons[part].ref, undefined); // no ledger references on the page
  await lib.wait((e) => lessonIn(e, part)?.step === 'solving');
  // The page playing it gets each board over its own stream the moment it is published.
  await lib.wait((e) => lessonIn(e, part)?.built >= 1);
  const live = stream(`/lesson/${pjob}/${part}/live.events?from=0`);
  const last = await live.wait((e) => e.event === 'status' && e.data.status === 'done');
  const segs = live.got.filter((e) => e.event === 'segment');
  assert.deepEqual(segs.map((e) => [e.id, e.data.k]), [['0', 0], ['1', 1], ['2', 2], ['3', 3]]);
  assert.deepEqual([last.data.built, last.data.total], [4, 4]);
  const late = segs.slice(1).map((e) => e.at - e.data.readyAt);
  assert.ok(Math.max(...late) < 1000, `boards reached the page ${late} ms after they were published`);
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(live.ended(), 'a finished lesson ends its stream');
  const done = await lib.wait((e) => lessonIn(e, part)?.status === 'done');
  const l = done.data.lessons[part];
  const steps = lib.got.filter((e) => lessonIn(e, part)).map((e) => e.data.lessons[part].step);
  assert.deepEqual([...new Set(steps)].filter(Boolean), ['solving', 'writing', 'checking']);
  assert.deepEqual([l.progress, l.built, l.total, l.boards.map((b) => b.title), l.seconds], [100, 4, 4, ['Question', 'Step 1', 'Step 2', 'Step 3'], 8]);
  assert.deepEqual([l.usage.calls, l.usage.usd, l.usage.stages, l.solved.agreement], [3, 0.0035, { solver: 0.001, planner: 0.002, tts: 0.0005 }, 'single']);
  assert.ok(l.timeline['first board'] <= l.timeline.solved, 'the question board played before the question was solved');
  assert.equal(l.log, undefined);
  assert.match(readFileSync(join(pdir, 'logs', `${part}.log`), 'utf8'), /board 4 ready/);
  console.log('ok app: a lesson plays its question board at once, while its question is solved');
  console.log(`ok app: lesson state from events only, pushed to the library stream; boards reach the page ${Math.max(...late)} ms after publishing`);

  // Reconnecting: the board it got last (Last-Event-ID) or from= says where to go on.
  const again = stream(`/lesson/${pjob}/${part}/live.events?from=0`, { 'Last-Event-ID': '1' });
  await again.wait((e) => e.event === 'status');
  assert.deepEqual(again.got.filter((e) => e.event === 'segment').map((e) => e.data.k), [2, 3]);
  const from3 = stream(`/lesson/${pjob}/${part}/live.events?from=3`);
  await from3.wait((e) => e.event === 'status');
  assert.deepEqual(from3.got.filter((e) => e.event === 'segment').map((e) => e.data.k), [3]);
  // A second tab gets the library too, and one that left does not stop the others' updates.
  const tab2 = stream('/api/events');
  await tab2.wait((e) => e.event === 'library');
  tab2.close();
  assert.equal((await json(`/api/jobs/${pjob}`, 'PATCH', { title: 'Renamed' })).status, 200);
  await lib.wait((e) => e.event === 'job' && e.data.title === 'Renamed');
  console.log('ok app: streams resume where they left off (Last-Event-ID, from=), and many tabs come and go');

  // A lesson the engine could not finish: what was published stays playable.
  const broken = await (await json(`/api/jobs/${pjob}/lessons`, 'POST', { qid: 'q02', settings: { explanation: 'quick' } })).json();
  await lib.wait((e) => lessonIn(e, broken.part)?.built >= 1);
  const brokenFeed = stream(`/lesson/${pjob}/${broken.part}/live.events`);
  const gone = await lib.wait((e) => lessonIn(e, broken.part)?.status === 'failed');
  assert.deepEqual([gone.data.lessons[broken.part].error, gone.data.lessons[broken.part].built], ['the stub was told to fail', 1]);
  assert.equal((await brokenFeed.wait((e) => e.event === 'status' && e.data.status !== 'building')).data.status, 'failed');
  console.log('ok app: a lesson the engine could not finish keeps its boards and says why');

  // The watchdog: a lesson whose engine goes silent is stopped and failed.
  const hung = await (await json(`/api/jobs/${pjob}/lessons`, 'POST', { qid: 'q03', settings: { explanation: 'quick' } })).json();
  const failed = await lib.wait((e) => lessonIn(e, hung.part)?.status === 'failed', 20000);
  assert.match(failed.data.lessons[hung.part].error, /nothing happened for/);
  console.log('ok app: a silent engine process is stopped by the watchdog and its lesson failed');

  // A topic lesson is shared by what shapes it (the topic's words, the level, the depth), not by how it was asked.
  const topic = (body) => json('/api/topics', 'POST', body).then((r) => r.json());
  const first = await topic({ topic: 'The chain rule for derivatives', knows: 'I know the basics of derivatives', course: 'Calculus I' });
  assert.equal(first.cached, false);
  const made = await lib.wait((e) => e.event === 'job' && e.data.id === first.id && e.data.lessons?.['t01-topic']?.status === 'done');
  const design = { title: 'The chain rule for derivatives', goal: 'Use The chain rule for derivatives on a worked example.', next: 'Partial pressures in gas mixtures' };
  assert.deepEqual(made.data.lessons['t01-topic'].design, design); // the end screen offers what to learn next
  const reworded = await topic({ topic: 'chain rule derivative', knows: 'knows the power rule', course: 'MATH 101' });
  assert.deepEqual([reworded.cached, reworded.job.lessons['t01-topic'].status, reworded.job.lessons['t01-topic'].fromCache], [true, 'done', true]);
  assert.deepEqual(reworded.job.lessons['t01-topic'].solved, { option: null, value: 12.01, unit: 'L', agreement: 'try' }); // "Your turn" is still checked in a shared copy
  assert.deepEqual(reworded.job.lessons['t01-topic'].design, design); // a shared copy keeps its goal and next topic
  assert.equal((await topic({ topic: 'chain rule derivative', knows: 'from zero' })).cached, false); // another level, another lesson
  console.log('ok app: a topic lesson is made once per topic, level and depth, shared however it is asked, and keeps its goal and next topic');

  // Saves land: SQLite holds what the page was shown, single source of truth.
  await delay(300);
  const savedDb = openAppDb(join(pdata, 'app.sqlite'));
  const saved = savedDb.getJob(pjob);
  savedDb.close();
  const shown = (await (await api('/api/jobs')).json()).jobs.find((j) => j.id === pjob);
  assert.deepEqual([saved.title, saved.rev, saved.lessons[part].status, saved.lessons[hung.part].status], [shown.title, shown.rev, 'done', 'failed']);
  console.log('ok app: SQLite holds what the page was shown as the single source of truth');
  assert.deepEqual(readdirSync(pdir).filter((n) => n.endsWith('.tmp')), []);
  lib.close();
  await stop();

  // A restart: a lesson that was running is failed, and a solution cut off halfway removed.
  await start('owner@platform.test', stub);
  const waiting = await (await json(`/api/jobs/${pjob}/lessons`, 'POST', { qid: 'q03', settings: { explanation: 'explain' } })).json();
  const upload = async () => (await (await api('/api/jobs')).json()).jobs.find((j) => j.id === pjob);
  for (let i = 0; i < 100 && (await upload()).lessons[waiting.part].step !== 'solving'; i++) await delay(50);
  writeFileSync(join(pdir, 'solved', 'q03-cut.json'), '{"q": {"id": "q0');
  await stop();
  for (let i = 0; i < 20 && spawnSync('pgrep', ['-f', pdata]).status !== 1; i++) await delay(50);
  assert.equal(spawnSync('pgrep', ['-f', pdata]).status, 1, 'the engine processes stop with the server');
  await start('owner@platform.test', stub);
  const restarted = await upload();
  assert.deepEqual([restarted.lessons[waiting.part].status, restarted.lessons[waiting.part].error],
    ['failed', 'interrupted by a server restart']);
  assert.deepEqual(readdirSync(join(pdir, 'solved')).sort(), ['q01-stub.json', 'q02-stub.json']);
  console.log('ok app: a restart fails the lesson being made, stops its engine, and clears the solve cut off');
} catch (e) {
  console.error(output);
  throw e;
} finally {
  if (app) await stop();
  rmSync(pdata, { recursive: true, force: true });
}

// ── which course an upload belongs to (engine/ai/course.mjs) ─────────────────────────────────────────────────────
{
  const { pickCourse } = await import('../engine/ai/course.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'course-'));
  const courses = [{ id: 'a', name: 'MAK 203' }, { id: 'b', name: 'Calc II' }], questions = [{ text: 'Evaluate $\\int_0^1 x e^x\\,dx$.' }];
  ['{"course": 2}', 'Sure: {"course":1}', '{"course": 0}', '{"course": 7}', 'no idea'].forEach((t, i) => writeFileSync(join(dir, `course-${i + 1}.txt`), t));
  const pick = async () => (await pickCourse({ subject: 'maths', questions, courses, llm: `replay:${dir}` })).course?.id ?? null;
  assert.deepEqual([await pick(), await pick(), await pick(), await pick(), await pick()], ['b', 'a', null, null, null]);
  assert.equal((await pickCourse({ questions, courses: [], llm: `replay:${dir}` })).course, null); // no courses: no model call
  await assert.rejects(pick(), /no recorded response/);
  console.log('ok app: an upload is filed under the course the reader names, or under none');
}

// ── the student's memory (app/memory.mjs) ────────────────────────────────────────────────────────────────────────
{
  const { openMemory, lessonVariant, lessonText, tutorText } = await import('./memory.mjs');
  const { planStyleKey } = await import('./ledger.mjs');
  const mem = openMemory(new DatabaseSync(':memory:'));
  assert.deepEqual(mem.get('a'), { profile: { level: '', year: null, major: '', pace: 'normal', order: '', language: 'en', onboarded: false }, courses: [], preferences: [] });
  assert.equal(mem.lessonVariant('a'), '');
  assert.equal(lessonText(''), '');
  assert.equal(mem.tutorText('a'), '');
  mem.setProfile('a', { level: 'university', year: 2, major: '  Mechanical   engineering ', pace: 'slower', order: 'examples', language: 'tr', onboarded: true });
  assert.equal(mem.get('a').profile.major, 'Mechanical engineering');
  assert.equal(mem.setProfile('a', { year: 3 }).profile.onboarded, true); // a later change keeps the rest
  assert.equal(mem.get('a').profile.pace, 'slower');
  assert.equal(mem.setProfile('b', { level: 'high-school', year: 11 }).profile.year, 11);
  assert.equal(mem.setProfile('b', { level: 'university' }).profile.year, null); // the year belongs to the level it was given for
  assert.equal(mem.setProfile('b', { level: '' }).profile.level, '');
  for (const bad of [{ level: 'phd' }, { year: 0 }, { year: 2.5 }, { pace: 'warp' }, { language: 'xx' }]) assert.throws(() => mem.setProfile('a', bad), (e) => e.status === 400);
  const calc = mem.addCourse('a', { name: 'Calculus II', exam: '2099-12-16' }), phys = mem.addCourse('a', { name: 'Physics I' });
  assert.throws(() => mem.addCourse('a', { name: 'calculus ii' }), (e) => e.status === 409);
  assert.throws(() => mem.addCourse('a', { name: 'Chem', exam: '2026-02-30' }), (e) => e.status === 400);
  assert.throws(() => mem.updateCourse('a', phys.id, { name: 'Calculus II' }), (e) => e.status === 409);
  assert.equal(mem.updateCourse('a', phys.id, { exam: '2099-12-14' }).exam, '2099-12-14');
  assert.equal(mem.updateCourse('b', phys.id, { exam: '' }), null); // another student's course
  assert.equal(mem.removeCourse('b', calc.id), false);
  // A course holds any number of exams; `exam` is the next one still ahead, and the old one-date call moves that one.
  const fin = mem.addExam('a', calc.id, { kind: 'final', date: '2100-01-20' }), old = mem.addExam('a', calc.id, { kind: 'midterm', title: 'Midterm 1', date: '2020-03-01' });
  assert.deepEqual(mem.course('a', calc.id).exams.map((e) => e.date), ['2020-03-01', '2099-12-16', '2100-01-20']);
  assert.equal(mem.course('a', calc.id).exam, '2099-12-16');
  assert.equal(mem.updateCourse('a', calc.id, { exam: '2099-12-17' }).exams.length, 3);
  assert.equal(mem.setExam('a', fin.id, { title: 'Final exam' }).date, '2100-01-20');
  assert.equal(mem.setExam('a', mem.course('a', calc.id).exams[1].id, { date: '2099-12-16' }).kind, 'exam');
  assert.throws(() => mem.addExam('a', calc.id, { kind: 'final' }), (e) => e.status === 400);
  assert.throws(() => mem.addExam('a', calc.id, { kind: 'viva', date: '2100-01-01' }), (e) => e.status === 400);
  assert.throws(() => mem.setExam('a', fin.id, { date: '' }), (e) => e.status === 400);
  assert.equal(mem.addExam('b', calc.id, { date: '2100-01-01' }), null); // another student's course
  assert.equal(mem.setExam('b', fin.id, { date: '2100-01-02' }), null);
  assert.equal(mem.removeExam('b', fin.id), false);
  assert.equal(mem.setExam('a', fin.id, { title: '' }).title, '');
  assert.equal(mem.removeExam('a', old.id), true);
  assert.deepEqual(mem.exams('b'), []);
  const pref = mem.addPreference('a', 'More worked examples');
  assert.equal(mem.lessonVariant('a'), 'university|slower|examples');
  assert.equal(lessonText(mem.lessonVariant('a')), 'University student. Go slower: smaller steps, nothing skipped. Start from a worked example, then the idea behind it.');
  assert.equal(tutorText(mem.get('a'), '2099-12-07'), 'University student, year 3; field: Mechanical engineering. Courses: Calculus II (exam 2099-12-16, final 2100-01-20), Physics I (exam 2099-12-14). ' +
    'Today is 2099-12-07. Go slower: smaller steps, nothing skipped. Start from a worked example, then the idea behind it. ' +
    'Answer in Turkish, keeping technical terms in English as well. Remembered about them: More worked examples.');
  // "Today" is the student's day: a clock 14 hours ahead of UTC and one 12 hours behind are never on the same date.
  const todayAt = (tz) => /Today is (\d{4}-\d{2}-\d{2})/.exec(mem.tutorText('a', tz))[1];
  assert.ok(todayAt(-840) > todayAt(720));
  {
    // A rebuilt lesson clears its old cache row in SQLite cleanly.
    const cdb = openAppDb(':memory:');
    const fp = { exact: 'e1', loose: 'l1', words: ['w'] };
    cdb.putLessonCache({ key: 'j1:q01', fp, style: 'teach', cacheVersion: 3, sourceJob: 'j1', sourcePart: 'q01', planPath: '/x/a.json' });
    cdb.putLessonCache({ key: 'j2:q01', fp: { exact: 'e2', loose: 'l2', words: ['z'] }, style: 'teach', cacheVersion: 3, sourceJob: 'j2', sourcePart: 'q01', planPath: '/x/b.json' });
    cdb.deleteLessonCache('j1:q01');
    assert.equal(cdb.findLessonCache({ fp, style: 'teach', cacheVersion: 3 }), null);
    assert.equal(cdb.findLessonCache({ fp: { exact: 'e2', loose: 'l2', words: ['z'] }, style: 'teach', cacheVersion: 3 })?.plan_path, '/x/b.json');
    cdb.close();
  }
  assert.equal(mem.removePreference('a', pref.id), true);
  assert.equal(mem.removeCourse('a', calc.id), true);
  assert.deepEqual(mem.exams('a').map((e) => e.courseId), [phys.id]); // a removed course takes its exams with it
  assert.equal(mem.get('a').courses.length, 1);
  {
    // A database from before exams had their own table: the one date a course held becomes its exam.
    const legacy = new DatabaseSync(':memory:');
    legacy.exec(`CREATE TABLE courses (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL COLLATE NOCASE, exam TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, UNIQUE (user_id, name));
      INSERT INTO courses VALUES ('aaaaaaaaaaaa', 'a', 'Statics', '2099-05-01', 1), ('bbbbbbbbbbbb', 'a', 'Dynamics', '', 2);`);
    for (let i = 0; i < 2; i++) assert.deepEqual(openMemory(legacy).courses('a').map((c) => [c.name, c.exam, c.exams.length]), [['Statics', '2099-05-01', 1], ['Dynamics', '', 0]]);
  }
  assert.equal(mem.get('b').courses.length, 0);
  // Written lessons are shared: the lesson's cache style holds the part of the profile the writer is told, and nothing else.
  assert.equal(planStyleKey('teach', {}, null, ''), planStyleKey('teach', {}, null, ''));
  assert.notEqual(planStyleKey('teach', {}, null, ''), planStyleKey('teach', {}, null, 'university|slower'));
  assert.equal(lessonVariant({ level: 'self', pace: 'normal', order: '', major: 'Law', language: 'tr' }), 'self');
  console.log('ok app: student memory validates, stays per student, and keys shared lessons by what the writer is told');

  // ── the study agent: the tool loop, its tools, and the threads it is kept in ──
  {
    const dir = mkdtempSync(join(tmpdir(), 'agent-loop-'));
    const rec = (n, body) => writeFileSync(join(dir, `agent-${n}.txt`), typeof body === 'string' ? body : JSON.stringify(body));
    const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } });
    const ran = [];
    const tools = [
      { name: 'add', description: 'adds', parameters: { type: 'object', properties: { a: { type: 'number' } } }, run: ({ a }, c) => { ran.push(['add', a, c.who]); return `sum ${a + 1}`; } },
      { name: 'boom', description: 'fails', run: () => { throw new Error('secret stack detail'); } },
      { name: 'refuse', description: 'refuses', run: () => { throw Object.assign(new Error('no such course'), { status: 400 }); } },
      { name: 'ask', description: 'asks', run: () => ({ content: '', ui: { ask: { question: 'Which?', options: ['A', 'B'] } }, wait: true }) },
      { name: 'show', description: 'shows', closes: true, run: () => ({ content: 'Shown.', ui: { cards: [{ type: 'memory' }] } }) },
    ];
    assert.deepEqual(toolSpecs(tools)[1], { type: 'function', function: { name: 'boom', description: 'fails', parameters: { type: 'object', properties: {} } } });
    const run = (extra = {}) => { const events = []; return runTurn({ model: `replay:${dir}`, system: 'S', messages: [{ role: 'user', content: 'hi' }], tools, ctx: { who: 'u1' },
      replayState: state, onEvent: (e) => events.push(e), log: () => {}, ...extra }).then((r) => ({ ...r, events })); };
    let state = new Map();
    // No tool: the words are the answer.
    rec(1, 'Hello there.');
    let r = await run();
    assert.deepEqual([r.stopped, r.text, r.steps, r.added], ['done', 'Hello there.', 1, [{ role: 'assistant', content: 'Hello there.' }]]);
    assert.equal(r.events.filter((e) => e.type === 'text').map((e) => e.delta).join(''), 'Hello there.');
    // Two calls in one step, one unknown, one with broken arguments, one that throws: each gets a result, the turn goes on.
    state = new Map();
    rec(1, { tool_calls: [call('c1', 'add', { a: 2 }), call('c2', 'nope', {}), call('c3', 'add', '{"a":'), call('c4', 'boom', {}), call('c5', 'refuse', {})] });
    rec(2, 'Done: 3.');
    r = await run();
    assert.deepEqual([r.stopped, r.text, r.steps], ['done', 'Done: 3.', 2]);
    assert.deepEqual(ran, [['add', 2, 'u1']]);
    assert.deepEqual(r.added.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, m.content]), [['c1', 'sum 3'], ['c2', 'Error: there is no tool "nope".'],
      ['c3', 'Error: the arguments were not a JSON object.'], ['c4', 'Error: the tool failed; tell the student it did not work and do not retry'], ['c5', 'Error: no such course']]);
    assert.ok(!JSON.stringify(r.added).includes('secret stack'));
    assert.deepEqual(r.added.map((m) => m.role), ['assistant', 'tool', 'tool', 'tool', 'tool', 'tool', 'assistant']);
    // A question ends the turn, unanswered; a call after it in the same step is not run.
    state = new Map(); ran.length = 0;
    rec(1, { tool_calls: [call('q1', 'ask', {}), call('q2', 'add', { a: 1 })] });
    r = await run();
    assert.deepEqual([r.stopped, r.steps, ran.length], ['wait', 1, 0]);
    assert.deepEqual([r.added[1].pending, r.added[1].ui.ask.options, r.added[2].pending], [true, ['A', 'B'], undefined]);
    assert.match(r.added[2].content, /^Not done/);
    assert.deepEqual(forModel(r.added)[1], { role: 'tool', content: '', tool_call_id: 'q1', name: 'ask' }); // what is kept for the screen is not sent
    // Words with a tool that only shows something: the turn ends there, without another request.
    state = new Map();
    rec(1, { tool_calls: [call('s1', 'show', {})], content: 'Here it is.' });
    r = await run();
    assert.deepEqual([r.stopped, r.text, r.steps, r.events.some((e) => e.type === 'ui')], ['done', 'Here it is.', 1, true]);
    // The step limit: the last request is made without tools, so the turn always ends in words.
    state = new Map();
    for (const n of [1, 2]) rec(n, { tool_calls: [call(`l${n}`, 'add', { a: n })] });
    rec(3, 'That is all I could do.');
    r = await run({ maxSteps: 3 });
    assert.deepEqual([r.stopped, r.steps, r.text], ['done', 3, 'That is all I could do.']);
    rec(3, { tool_calls: [call('l3', 'add', { a: 3 })] }); // a model that still calls a tool on the last step
    state = new Map();
    r = await run({ maxSteps: 3 });
    assert.deepEqual([r.stopped, r.steps], ['limit', 3]);
    assert.ok(r.added.every((m) => m.role !== 'assistant' || !m.tool_calls || r.added.some((t) => t.role === 'tool' && t.tool_call_id === m.tool_calls[0].id)));
    // The model cannot be reached: what was done so far is returned with the error; an abort is its own ending.
    state = new Map();
    rmSync(join(dir, 'agent-2.txt'));
    r = await run();
    assert.deepEqual([r.stopped, r.added.length, /no recorded response/.test(r.error.message)], ['error', 2, true]);
    const gone = new AbortController(); gone.abort();
    state = new Map();
    assert.equal((await run({ signal: gone.signal })).stopped, 'aborted');
    rmSync(dir, { recursive: true, force: true });

    // The agent's own tools, run for a student against their memory.
    const mem = openMemory(new DatabaseSync(':memory:'));
    const phys = mem.addCourse('a', { name: 'Physics I' }), otherCourse = mem.addCourse('b', { name: 'History' });
    const made = [], taught = [], jobsOf = { a: [{ id: 'aaaaaaaaaaaa', userId: 'a', created: 1, status: 'ready', courseId: phys.id, questions: [{ id: 'q01', text: 'A block slides' }],
      lessons: { 'q01-teach': { qid: 'q01', explanation: 'teach', status: 'done', resume: { t: 30 } } } }], b: [{ id: 'bbbbbbbbbbbb', userId: 'b', created: 2, status: 'ready', questions: [], lessons: {} }] };
    const all = [...jobsOf.a, ...jobsOf.b];
    const ctxFor = (uid, uploads = true) => contextFor({ user: { id: uid }, tz: 0, settings: { explanation: 'quick' }, memory: mem, config: { UPLOADS_PER_HOUR: 5 },
      ledger: { upload: () => uploads },
      learning: { overview: () => ({ concepts: [], due: [], counts: {} }) },
      jobs: { listForUser: (u) => jobsOf[u.id], get: (id) => all.find((j) => j.id === id), canAccess: (u, j) => !!j && j.userId === u.id,
        createText: async (u, o) => { made.push([u.id, o]); return { id: 'cccccccccccc' }; },
        createTopic: async (u, o) => { taught.push([u.id, o]); return o.topic === 'Full' ? { ok: false, error: '10 lessons are already waiting' } : { ok: true, job: { id: 'dddddddddddd' }, part: 't01-topic' }; } } });
    const A = ctxFor('a'), tool = (name) => TOOLS.find((t) => t.name === name), today = A.today;
    assert.deepEqual(TOOLS.map((t) => t.name), ['ask_student', 'show', 'list_lessons', 'study_status', 'exam', 'course',
      'set_teaching', 'remember', 'explain_question', 'search_conversation', 'teach_topic', 'plan_study', 'start_practice', 'reminder', 'mistakes']); // the order is part of the cached prefix: new tools go at the end
    assert.deepEqual(TOOLS.filter((t) => t.confirm).map((t) => t.name), ['explain_question', 'teach_topic']); // only what spends the student's lessons waits for a yes
    for (const t of TOOLS) assert.ok(t.description && t.parameters.type === 'object' && typeof t.run === 'function', t.name);
    const added = tool('exam').run({ action: 'add', course_id: phys.id, kind: 'midterm', date: '2099-03-01' }, A);
    assert.match(added.content, /^Saved for Physics I: Midterm on 2099-03-01 \(in \d+ days\) \[[a-f0-9]+\]\.$/);
    assert.deepEqual(added.ui, { cards: [{ type: 'course', id: phys.id }], refresh: 'memory' });
    assert.match(tool('exam').run({ action: 'add', course_id: 'physics i', kind: 'final', date: '2099-06-01' }, A).content, /Final on 2099-06-01/); // a name where the id belongs still finds it
    const examId = mem.exams('a')[0].id;
    assert.throws(() => tool('exam').run({ action: 'add', course_id: otherCourse.id, kind: 'final', date: '2099-06-01' }, A), /no course .* the student's courses are: Physics I/);
    assert.throws(() => tool('exam').run({ action: 'add', course_id: phys.id, kind: 'final', date: 'next week' }, A), (e) => e.status === 400);
    assert.match(tool('exam').run({ action: 'change', exam_id: examId, date: '2099-03-08' }, A).content, /Physics I, Midterm on 2099-03-08/);
    assert.throws(() => tool('exam').run({ action: 'change', exam_id: examId, date: '2099-03-09' }, ctxFor('b')), /no exam with that id/);
    assert.throws(() => tool('exam').run({ action: 'change', exam_id: examId }, A), /say what changes/);
    assert.throws(() => tool('exam').run({ action: 'remove', exam_id: examId }, ctxFor('b')), /no exam with that id/);
    assert.equal(mem.exams('a')[0].date, '2099-03-08');
    assert.match(tool('exam').run({ action: 'list' }, A), /Physics I: Midterm on 2099-03-08.*\n- Physics I: Final on 2099-06-01/);
    assert.equal(tool('exam').run({ action: 'list' }, ctxFor('b')), 'No exams saved.');
    assert.match(tool('exam').run({ action: 'remove', exam_id: mem.exams('a')[1].id }, A).content, /^Removed: Final on 2099-06-01/);
    assert.match(tool('set_teaching').run({ pace: 'slower' }, A).content, /pace slower/);
    assert.match(tool('set_teaching').run({ language: 'tr' }, A).content, /cached lessons stay in their original language/);
    tool('set_teaching').run({ language: 'en' }, A);
    assert.throws(() => tool('set_teaching').run({ pace: 'warp' }, A), (e) => e.status === 400);
    // Notes: one call changes several, a repeat is refused, the room is checked on the result, and nobody reaches another student's.
    const note = (changes, c = A) => tool('remember').run({ changes }, c);
    const saved = note([{ action: 'add', text: 'Use SI units in every answer' }]);
    assert.match(saved.content, /^Saved "Use SI units in every answer"\. Notes now take 28 of 1200 characters\.$/);
    assert.deepEqual(saved.ui, { cards: [{ type: 'memory', changes: [{ action: 'add', text: 'Use SI units in every answer' }] }], refresh: 'memory' });
    const prefId = mem.get('a').preferences[0].id;
    assert.throws(() => note([{ action: 'add', text: 'Always use SI units in answers' }]), new RegExp(`much the same as the note \\[${prefId}\\]`));
    assert.throws(() => note([{ action: 'add', text: 'x'.repeat(201) }]), /at most 200 characters/);
    assert.throws(() => note([{ action: 'remove', note_id: prefId }], ctxFor('b')), /no note with the id/);
    assert.throws(() => note([{ action: 'add', text: 'Studies two hours each evening' }, { action: 'remove', note_id: 'nope' }]), /no note with the id/);
    assert.equal(mem.get('a').preferences.length, 1); // a call that fails part-way saves none of it
    assert.match(note([{ action: 'rewrite', note_id: prefId, text: 'Use SI units; has not taken Calculus 2, so build gradient and curl before using them', course_id: phys.id }]).content, /^Changed "Use SI units in every answer" to "Use SI units; has not/);
    assert.deepEqual(mem.get('a').preferences.map((x) => [x.id, x.course]), [[prefId, phys.id]]);
    assert.match(studentBlock(mem.get('a'), today), /Notes \(84 of 1200 characters used\):\n- Use SI units; .* \(only for Physics I\) \[[a-f0-9]{12}\]/);
    assert.match(mem.tutorText('a', 0, phys.id), /Remembered about them: Use SI units; [^(]*\.$/);
    assert.doesNotMatch(mem.tutorText('a', 0, 'ffffffffffff'), /SI units/); // a note for one course stays out of another's lesson
    assert.match(mem.tutorText('a'), /\(for Physics I\)/);
    const filler = [1, 2, 3, 4, 5, 6].map((i) => ({ action: 'add', text: `${'abcdefghij'[i]}${i} `.repeat(60).trim() }));
    assert.throws(() => note([...filler, { action: 'add', text: 'qq9 '.repeat(45).trim() }]), /no room: the notes would take \d+ of 1200 characters\. Nothing was saved.*The notes now: \[/);
    assert.equal(mem.get('a').preferences.length, 1);
    assert.match(note([{ action: 'remove', note_id: prefId }, { action: 'add', text: 'Use SI units in every answer' }]).content, /^Removed ".*"\. Saved "Use SI units in every answer"\./);
    note([{ action: 'remove', note_id: mem.get('a').preferences[0].id }]);
    assert.deepEqual(mem.get('a').preferences, []);
    const { alike } = await import('./memory.mjs');
    // Review fixes: a rewrite without a course is general, the same note may stand for two courses, and a removed course takes its notes.
    const tmp = mem.addCourse('a', { name: 'Optics' }), nid = () => mem.get('a').preferences.at(-1).id;
    note([{ action: 'add', text: 'Formula sheet allowed in the exam', course_id: tmp.id }]);
    note([{ action: 'add', text: 'Formula sheet allowed in the exam', course_id: phys.id }]);
    note([{ action: 'rewrite', note_id: nid(), text: 'Formula sheets are allowed in every exam of this school' }]);
    assert.equal(mem.get('a').preferences.at(-1).course, '');
    mem.removeCourse('a', tmp.id);
    assert.deepEqual(mem.get('a').preferences.map((x) => x.text), ['Formula sheets are allowed in every exam of this school']);
    note([{ action: 'remove', note_id: nid() }]);
    assert.equal(alike('Starts from zero in electromagnetics', 'Electromagnetics: starts from zero, no vector calculus'), true);
    assert.equal(alike('Use SI units', 'Studies two hours each evening'), false);
    // Looking back: only the student's own conversation, the messages that hold the words.
    const said = { list: (u) => (u === 'a' ? [{ id: 't1' }] : []), get: () => ({ messages: [{ role: 'user', content: 'I am stuck on problem 7.12 of Griffiths', at: 86400e3 },
      { role: 'assistant', content: 'Which step?', at: 86400e3 }, { role: 'tool', said: 'the Griffiths problem on induction', content: 'The student typed their own answer', at: 86400e3 }, { role: 'tool', content: 'problem 7.12 Griffiths', at: 86400e3 }] }) };
    assert.equal(tool('search_conversation').run({ query: 'Griffiths problem' }, { ...A, threads: said }).content, '1970-01-02 00:00 student: I am stuck on problem 7.12 of Griffiths\n1970-01-02 00:00 student: the Griffiths problem on induction');
    assert.equal(tool('search_conversation').run({ query: 'Griffiths problem' }, { ...ctxFor('b'), threads: said }).content, 'Nothing was said with those words.');
    assert.match(tool('course').run({ name: 'Calculus II' }, A).content, /^Added the course Calculus II \[[a-f0-9]{12}\]\.$/);
    assert.throws(() => tool('course').run({ name: 'calculus ii' }, A), (e) => e.status === 409 || e.status === 400);
    assert.match(tool('course').run({ course_id: 'Calculus II', name: 'Calc 2' }, A).content, /now called Calc 2/);
    // Lessons: only the student's own, and a card is made only for what is theirs.
    const listed = tool('list_lessons').run({}, A);
    assert.match(listed, /lesson \[aaaaaaaaaaaa\/q01-teach\] "A block slides", Physics I, Teach from zero: started, not finished/);
    assert.ok(!listed.includes('bbbbbbbbbbbb'));
    assert.match(tool('list_lessons').run({ state: 'watched' }, A), /^None match/);
    const shown = tool('show').run({ items: [{ type: 'lesson', id: 'aaaaaaaaaaaa/q01-teach' }, { type: 'upload', id: 'bbbbbbbbbbbb' }, { type: 'course', id: otherCourse.id }, { type: 'review' }] }, A);
    assert.deepEqual(shown.ui.cards, [{ type: 'lesson', job: 'aaaaaaaaaaaa', part: 'q01-teach' }, { type: 'review' }]);
    assert.match(shown.content, /Not found, not shown: bbbbbbbbbbbb, /);
    assert.equal(tool('study_status').run({}, A), 'Nothing learned yet: no lesson has been finished and nothing practised, so there is nothing to review.');
    // A question becomes an upload of the student's, in their usual style unless one is named, and counts against the hourly limit.
    const started = await tool('explain_question').run({ question: 'A car accelerates from rest at 3 m/s^2 for 6 s. How far?', style: 'explain', course_id: phys.id }, A);
    assert.deepEqual(started.ui, { cards: [{ type: 'upload', job: 'cccccccccccc', fresh: true }], refresh: 'jobs', open: '/u/cccccccccccc?new=1' });
    const args = { from_message: true }, asks = tool('explain_question').confirm(args, { ...A, message: 'A ball is thrown up at 12 m/s. How high does it go?\n(g = 9.8)', lessonsLeft: () => 12 });
    assert.deepEqual(asks, { title: 'A ball is thrown up at 12 m/s. How high does it go?', detail: 'Video lesson · Quick solve · as long as the problem needs · the answer is checked by code',
      cost: 'Uses 1 of your lessons this month (12 left)', yes: 'Start the lesson', no: 'Not now' });
    assert.deepEqual(args, { from_message: false, question: 'A ball is thrown up at 12 m/s. How high does it go?\n(g = 9.8)' }); // what runs once the student says yes
    assert.throws(() => tool('explain_question').confirm({ question: 'Find x if 2x = 4, then 3x.' }, { ...A, lessonsLeft: () => 0 }), /no lessons left this month.*free practice/);
    assert.equal(tool('teach_topic').confirm({ topic: 'Entropy', knows: 'Knows heat and temperature.' }, A).cost, null); // the owner: no allowance to count
    assert.deepEqual(made[0], ['a', { text: 'A car accelerates from rest at 3 m/s^2 for 6 s. How far?', settings: { explanation: 'explain' }, courseId: phys.id }]);
    await tool('explain_question').run({ question: 'Find the derivative of x^2 sin x', style: 'made-up' }, A);
    assert.deepEqual(made[1][1], { text: 'Find the derivative of x^2 sin x', settings: { explanation: 'quick' }, courseId: null });
    await assert.rejects(tool('explain_question').run({ question: 'Find the derivative of x^2 sin x' }, ctxFor('a', false)), /limited to 5 an hour/);
    await assert.rejects(tool('explain_question').run({ question: 'hi' }, A), /whole problem/);
    assert.equal(made.length, 2);
    // A topic becomes a lesson of the student's with what they know and how deep, filed under their own course only.
    const topic = await tool('teach_topic').run({ topic: '  Line integrals of a\nvector field ', knows: 'Knows single integrals; no vectors.', depth: 'deep', course_id: phys.id }, ctxFor('a'));
    assert.deepEqual(topic.ui, { cards: [{ type: 'lesson', job: 'dddddddddddd', part: 't01-topic', fresh: true }], refresh: 'jobs', open: '/l/dddddddddddd/t01-topic' });
    assert.deepEqual(taught[0], ['a', { topic: 'Line integrals of a vector field', knows: 'Knows single integrals; no vectors.', depth: 'deep', course: phys.name, courseId: phys.id, settings: { explanation: 'quick' } }]);
    await assert.rejects(tool('teach_topic').run({ topic: 'x', knows: '' }, ctxFor('a')), /name the topic/);
    await assert.rejects(tool('teach_topic').run({ topic: 'Curl', knows: '', course_id: otherCourse.id }, ctxFor('a')), /no course/);
    await assert.rejects(tool('teach_topic').run({ topic: 'Full', knows: '' }, ctxFor('a')), /already waiting/);
    assert.equal(taught.length, 2);
    const asked = tool('ask_student').run({ question: 'Which?', options: ['One', 'One', 'Two', 'Three', 'Four', 'Five'] }, A);
    assert.deepEqual([asked.wait, asked.ui.ask.options], [true, ['One', 'Two', 'Three', 'Four']]);
    // Persistent study plan and standalone practice tools act only on the student's own courses.
    const planned = tool('plan_study').run({ course_id: phys.id, topics: ['Kinematics', "Newton's laws", 'Energy', 'Momentum'] }, A);
    assert.match(planned.content, /^Saved 11 dated steps to Physics I \(11 in its plan now\), Fri 20 Feb to Sat 7 Mar, before the midterm on Sun 8 Mar\. First: Fri 20 Feb: Learn: Kinematics; /);
    assert.deepEqual(planned.ui, { cards: [{ type: 'course', id: phys.id }], refresh: 'memory' });
    const plan = mem.plan('a', phys.id);
    assert.deepEqual(plan.map((x) => x.kind), ['lesson', 'drill', 'lesson', 'drill', 'review', 'lesson', 'drill', 'lesson', 'drill', 'mock', 'review'].slice(0, plan.length));
    assert.ok(plan.every((x, i) => !i || x.targetDate >= plan[i - 1].targetDate) && plan.at(-2).kind === 'mock' && plan.at(-2).targetDate === '2099-03-06');
    assert.throws(() => tool('plan_study').run({ course_id: otherCourse.id, topics: ['Sneak'] }, A), /no course/);
    // Without an exam: two weeks from today; a weak idea is practised twice; rest days are kept free.
    const weekPlan = studyPlan({ topics: [{ title: 'Vectors' }, { title: 'Forces', weak: true }], today: '2099-01-05', restDays: [0] });
    assert.deepEqual(weekPlan.map((x) => [x.kind, x.title, x.targetDate]), [['lesson', 'Learn: Vectors', '2099-01-05'], ['drill', 'Practise: Vectors', '2099-01-06'],
      ['lesson', 'Learn: Forces', '2099-01-12'], ['drill', 'Practise: Forces', '2099-01-13'], ['drill', 'Practise again: Forces', '2099-01-15']]);
    assert.ok(weekPlan.every((x) => new Date(`${x.targetDate}T00:00:00Z`).getUTCDay() !== 0));
    // Course-driven plan starts from today even when the exam is 60 days away (capped to <=14 days).
    const farPlan = studyPlan({
      course: { id: 'c-far', name: 'Physics I', exams: [{ id: 'e1', date: '2099-03-06' }] },
      today: '2099-01-05',
      userJobs: [{ id: 'jf1', courseId: 'c-far', status: 'ready', lessons: { q01: { qid: 'q01', status: 'done', resume: { t: 10, done: false } } }, questions: [{ id: 'q01', text: 'Kinematics' }] }],
      overview: { due: [{ concept: 'vectors', courses: ['c-far'] }], concepts: [{ concept: 'vectors', status: 'shaky', mastery: 0.3, courses: ['c-far'] }], mistakeRadar: [] },
    });
    assert.equal(farPlan[0].targetDate, '2099-01-05');
    assert.ok(farPlan.every((x) => x.targetDate >= '2099-01-05' && x.targetDate <= '2099-01-18'));
    const prac = tool('start_practice').run({ mode: 'exam', course_id: phys.id, topic: 'Kinematics' }, A);
    assert.match(prac.content, /timed mock exam/);
    assert.deepEqual(prac.ui, { cards: [{ type: 'practice', mode: 'exam', topic: 'Kinematics', courseId: phys.id, courseName: 'Physics I' }] });
    assert.throws(() => tool('start_practice').run({ mode: 'diagnostic' }, A), /topic or a course_id/);
    assert.throws(() => tool('start_practice').run({ mode: 'drill', weak: true }, A), /no weak ideas yet/);
    const shaky = { overview: () => ({ concepts: [{ concept: 'friction', status: 'shaky', mastery: 0.2 }, { concept: 'vectors', status: 'secure', mastery: 0.9 }, { concept: 'torque', status: 'learning', mastery: 0.5 }] }) };
    assert.deepEqual(tool('start_practice').run({ mode: 'drill', weak: true }, { ...A, learning: shaky }).ui.cards, [{ type: 'review', concepts: ['friction', 'torque'], label: 'Your weakest ideas' }]);
    // Reminders: the student's local time (here Istanbul, UTC+3) becomes an instant; repeats are named back.
    const set = [], fakeReminders = { add: (uid, r) => { set.push([uid, r]); return { id: 'r1', at: r.at }; }, list: () => [{ id: 'r1', text: 'Chemistry practice', at: Date.UTC(2099, 2, 2, 16), repeat: 'weekdays' }], cancel: (uid, id) => id === 'r1' };
    const R = { ...A, zone: 'Europe/Istanbul', reminders: fakeReminders };
    const reminded = tool('reminder').run({ action: 'set', text: 'Chemistry practice', time: '2099-03-02T19:00', repeat: 'weekdays' }, R);
    assert.deepEqual(set[0], ['a', { text: 'Chemistry practice', at: Date.UTC(2099, 2, 2, 16), repeat: 'weekdays', tz: 'Europe/Istanbul', courseId: null }]);
    assert.equal(reminded.content, 'Reminder set [r1]: "Chemistry practice", Mon 2 Mar, 19:00, then every weekday.');
    assert.deepEqual(reminded.ui.cards, [{ type: 'reminder', id: 'r1', text: 'Chemistry practice', when: 'Mon 2 Mar, 19:00, then every weekday' }]);
    assert.throws(() => tool('reminder').run({ action: 'set', text: 'x', time: 'tomorrow evening' }, R), /YYYY-MM-DDTHH:MM/);
    assert.equal(localTime('2099-07-01T19:00', 'Europe/Berlin'), Date.UTC(2099, 6, 1, 17)); // summer time: the offset at that moment
    assert.equal(tool('reminder').run({ action: 'list' }, R), '- [r1] "Chemistry practice": next Mon 2 Mar, 19:00, every weekday');
    assert.equal(tool('reminder').run({ action: 'cancel', reminder_id: 'r1' }, R), 'Reminder cancelled.');
    assert.throws(() => tool('reminder').run({ action: 'cancel', reminder_id: 'nope' }, R), /no reminder with that id/);
    // Mistakes: listed with their refs, and one explained from its checked solution only.
    const wrong = { mistakes: () => [{ ref: 'rnd/q1', at: Date.UTC(2099, 2, 1), text: 'How many moles in 54 g of water?', slip: 'used one hydrogen atom', concepts: ['moles'] }],
      mistake: (uid, ref) => (ref === 'rnd/q1' ? { text: 'How many moles in 54 g of water?', options: [], answer: '2.997 mol', steps: 'Moles = 54 g ÷ 18.02 g/mol = 2.997 mol.', slip: 'used one hydrogen atom', concepts: ['moles'] } : null) };
    assert.equal(tool('mistakes').run({}, { ...A, learning: wrong }), '- [rnd/q1] Sun 1 Mar: "How many moles in 54 g of water?"; their slip: used one hydrogen atom (moles)');
    const why = tool('mistakes').run({ ref: 'rnd/q1' }, { ...A, learning: wrong });
    assert.match(why.content, /RIGHT ANSWER \(computed by code\): 2\.997 mol\nWORKED STEPS:\nMoles = 54 g ÷ 18\.02 g\/mol = 2\.997 mol\.\nTHEIR SLIP: that is what you get if you used one hydrogen atom/);
    assert.deepEqual(why.ui.cards, [{ type: 'review', concept: 'moles' }]);
    assert.throws(() => tool('mistakes').run({ ref: 'other/q9' }, { ...A, learning: wrong }), /no question with that ref/);
    // What the agent is told about the student: today, the courses with ids and upcoming exams, never another student's.
    const block = studentBlock(mem.get('a'), today, 'They asked about exams.');
    assert.match(block, new RegExp(`^<student>\\nToday: \\w+ ${today}\\.\\nProfile: not given\\. Pace: slower\\.`));
    assert.match(block, new RegExp(`- Physics I \\[${phys.id}\\]: Midterm on 2099-03-08 \\(in \\d+ days\\) \\[${examId}\\]`));
    assert.match(block, /- Calc 2 \[[a-f0-9]+\]: no upcoming exam\nNotes \(0 of 1200 characters used\): none yet\.\nEarlier in this conversation: They asked about exams\.\n<\/student>$/);
    assert.ok(!block.includes('History'));
    assert.ok(SYSTEM.length < 8000 && !/\d{4}-\d{2}-\d{2}/.test(SYSTEM)); // nothing in the shared prefix changes from day to day

    // Threads: per student, in order, with a question answered in place; the oldest go past the limit.
    const th = openThreads(new DatabaseSync(':memory:'));
    const t1 = th.create('a', '  When is\nmy   exam? ');
    assert.equal(t1.title, 'When is my exam?');
    th.save(t1.id, [{ role: 'user', content: 'hi' }, { role: 'assistant', content: '', tool_calls: [call('q', 'ask_student', {})] }, { role: 'tool', tool_call_id: 'q', name: 'ask_student', content: '', pending: true, ui: { ask: { question: 'Which?', options: ['A'] } } }]);
    th.setContext(t1.id, '<student>\nToday: Mon 2099-01-01.\n</student>');
    assert.equal(th.get('a', t1.id).contextSnapshot, '<student>\nToday: Mon 2099-01-01.\n</student>');
    const open = th.get('a', t1.id).messages.at(-1);
    assert.deepEqual([open.seq, open.pending], [2, true]);
    th.save(t1.id, [{ ...open, pending: undefined, said: 'A', content: 'The student chose: A' }, { role: 'assistant', content: 'Fine.' }]);
    assert.deepEqual(th.get('a', t1.id).messages.map((m) => [m.seq, m.role, m.pending]), [[0, 'user', undefined], [1, 'assistant', undefined], [2, 'tool', undefined], [3, 'assistant', undefined]]);
    assert.deepEqual(shownItems(th.get('a', t1.id).messages), [{ role: 'user', text: 'hi' }, { role: 'agent', ask: { question: 'Which?', options: ['A'], open: false } }, { role: 'user', text: 'A' }, { role: 'agent', text: 'Fine.' }]);
    const conf = { id: 'c1', title: 'Find x', detail: 'Video lesson', cost: null, yes: 'Start the lesson', no: 'Not now' };
    assert.deepEqual(shownItems([{ role: 'tool', name: 'explain_question', pending: true, ui: { confirm: conf } }]), [{ role: 'agent', confirm: { ...conf, open: true } }]);
    assert.deepEqual(shownItems([{ role: 'tool', name: 'explain_question', said: 'Start the lesson', ui: { confirm: conf, cards: [{ type: 'upload', job: 'j' }] } }]),
      [{ role: 'agent', confirm: { ...conf, open: false } }, { role: 'user', text: 'Start the lesson' }, { role: 'agent', cards: [{ type: 'upload', job: 'j' }] }]);
    // A message the model never answered is taken back; where the student came back after a long while is marked.
    th.save(t1.id, [{ role: 'user', content: 'lost' }]);
    th.cut(t1.id, 4);
    assert.equal(th.get('a', t1.id).messages.length, 4);
    const timed = [{ role: 'user', content: 'a', at: 1000 }, { role: 'assistant', content: 'b', at: 2000 }, { role: 'user', content: 'c', at: 9e6 }];
    assert.deepEqual(shownItems(timed, 60e3).map((i) => i.role), ['user', 'agent', 'gap', 'user']);
    // What the model is sent: everything, the last turns of a long thread from a student's message on, or nothing
    // of a conversation left alone (it goes on from notes).
    const long = Array.from({ length: 60 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `${i}` }));
    assert.deepEqual([keepFrom(long.slice(0, 48)), keepFrom(long), keepFrom(long.slice(0, 6), true)], [0, 40, 6]);
    assert.equal(th.get('b', t1.id), null);
    assert.equal(th.remove('b', t1.id), false);
    assert.deepEqual(th.list('b'), []);
    for (let i = 0; i < MAX_THREADS; i++) th.create('a', `t${i}`);
    assert.ok(th.get('a', t1.id)); // a thread that may yet fail to start costs no older one
    th.prune('a');
    assert.equal(th.list('a', 100).length, MAX_THREADS);
    assert.equal(th.get('a', t1.id), null); // the oldest one went, with its messages
    assert.equal(th.remove('a', th.list('a')[0].id), true);
    console.log('ok app: the study agent loops over tools within its limits, acts only for its student, and keeps its threads');
  }
}

// ── study reminders (app/reminders.mjs) ─────────────────────────────────────────────────────────────────────────
{
  const { openReminders, nextFire, zoneOffset } = await import('./reminders.mjs');
  // Repeats keep their local time of day: across a daylight-saving change for a named zone, fixed for an offset.
  assert.deepEqual([zoneOffset('Europe/Istanbul', Date.UTC(2026, 11, 10)), zoneOffset('Europe/Berlin', Date.UTC(2026, 0, 15)),
    zoneOffset('Europe/Berlin', Date.UTC(2026, 6, 15)), zoneOffset(-180, 0)], [-180, -60, -120, -180]);
  const friday7pm = Date.UTC(2026, 2, 27, 18); // 19:00 in Berlin; the clocks go forward on Sunday 29 March
  const fires = [];
  for (let t = friday7pm, i = 0; i < 3; i++) fires.push(t = nextFire(t, 'weekdays', 'Europe/Berlin', t));
  assert.deepEqual(fires.map((t) => new Date(t).getUTCDay()), [1, 2, 3]);
  assert.deepEqual(fires.map((t) => new Date(t - zoneOffset('Europe/Berlin', t) * 6e4).getUTCHours()), [19, 19, 19]);
  assert.equal(nextFire(friday7pm, 'weekly', -60, friday7pm), friday7pm + 7 * 864e5);
  assert.equal(nextFire(Date.UTC(2020, 0, 1, 9), 'daily', 0, Date.UTC(2026, 0, 1, 10)), Date.UTC(2026, 0, 2, 9)); // after a long outage

  // Per student, sorted by the next fire; sent once when due; a repeat moves on; what fired stays a day in `recent`;
  // one missed by more than 12 hours (the server was down) is not sent late.
  let now = Date.UTC(2026, 11, 10, 12);
  const sent = [], rm = openReminders(new DatabaseSync(':memory:'), { deliver: (uid, r) => sent.push([uid, 'reminder', r.text]), now: () => now });
  rm.add('s1', { text: 'Review molarity', at: now + 3600e3 });
  const drill = rm.add('s1', { text: 'Weekday drill', at: now + 600e3, repeat: 'weekdays', tz: 'Europe/Istanbul', courseId: 'c1' });
  rm.add('s2', { text: 'Not yours', at: now + 60e3 });
  assert.deepEqual(rm.list('s1').map((r) => [r.text, r.repeat, r.courseId]), [['Weekday drill', 'weekdays', 'c1'], ['Review molarity', null, null]]);
  assert.throws(() => rm.add('s1', { text: 'Too late', at: now - 3600e3 }), /already passed/);
  assert.throws(() => rm.add('s1', { text: 'x', at: now, repeat: 'hourly' }), /repeat/);
  assert.throws(() => rm.add('s1', { text: 'x', at: now, tz: 'Mars/Olympus' }), /time zone/);
  now += 700e3; rm.start();
  assert.deepEqual(sent, [['s2', 'reminder', 'Not yours'], ['s1', 'reminder', 'Weekday drill']]);
  assert.equal(rm.list('s1').find((r) => r.id === drill.id).at, drill.at + 864e5);
  now += 3600e3; rm.start();
  assert.deepEqual([rm.recent('s1').map((r) => r.text), rm.list('s1').map((r) => r.id)], [['Review molarity', 'Weekday drill'], [drill.id]]);
  assert.deepEqual([rm.cancel('s2', drill.id), rm.cancel('s1', drill.id), rm.list('s1')], [false, true, []]);
  rm.add('s1', { text: 'Missed', at: now + 60e3 });
  now += 13 * 3600e3; sent.length = 0; rm.start();
  assert.deepEqual([sent, rm.list('s1'), rm.recent('s1').map((r) => r.text)], [[], [], ['Review molarity']]);
  rm.stop();
  console.log('ok app: study reminders fire once when due, repeat at the same local time across a clock change, and skip what an outage missed');
}

// ── notifications for reminders (app/push.mjs) ──────────────────────────────────────────────────────────────────
{
  const { openPush } = await import('./push.mjs');
  const { createECDH, randomBytes: rb } = await import('node:crypto');
  const webpush = await import('web-push');
  const device = (n) => ({ endpoint: `https://push.example.test/${n}`, keys: { p256dh: (() => { const e = createECDH('prime256v1'); e.generateKeys(); return e.getPublicKey('base64url'); })(), auth: rb(16).toString('base64url') } });
  const db = new DatabaseSync(':memory:'), sent = [];
  let answer = () => Promise.resolve();
  const push = openPush(db, { send: (sub, body, opts) => { sent.push({ sub, body: JSON.parse(body), opts }); return answer(sub); }, log: () => {} });
  assert.equal(openPush(db).publicKey, push.publicKey); // one key pair, kept
  assert.throws(() => push.subscribe('s1', { endpoint: 'http://insecure.test/x', keys: {} }), /not a push subscription/);
  const [a, b] = [device('a'), device('b')];
  push.subscribe('s1', a); push.subscribe('s1', b); push.subscribe('s2', device('c'));
  assert.equal(await push.notify('s1', { title: 'Study reminder', body: 'Review molarity', url: '/' }), 2);
  assert.deepEqual(sent.map((x) => [x.sub.endpoint, x.body.body]), [[a.endpoint, 'Review molarity'], [b.endpoint, 'Review molarity']]);
  // The request the push service gets: the payload encrypted for the device, signed with the server's key.
  const req = webpush.generateRequestDetails(a, JSON.stringify(sent[0].body), sent[0].opts);
  assert.equal(req.headers['Content-Encoding'], 'aes128gcm');
  assert.match(req.headers.Authorization, new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${push.publicKey}$`));
  // A device the push service no longer knows is dropped; another failure keeps it.
  answer = (sub) => (sub.endpoint === a.endpoint ? Promise.reject(Object.assign(new Error('gone'), { statusCode: 410 })) : Promise.reject(Object.assign(new Error('busy'), { statusCode: 503 })));
  assert.equal(await push.notify('s1', { title: 't', body: 'b' }), 0);
  sent.length = 0; answer = () => Promise.resolve();
  assert.equal(await push.notify('s1', { title: 't', body: 'b' }), 1);
  assert.deepEqual(sent.map((x) => x.sub.endpoint), [b.endpoint]);
  assert.deepEqual([push.unsubscribe('s2', b.endpoint), push.unsubscribe('s1', b.endpoint), await push.notify('s1', {})], [false, true, 0]);
  for (let i = 0; i < 12; i++) push.subscribe('s3', device(`d${i}`));
  assert.equal(await push.notify('s3', {}), 10); // the oldest devices go past the limit
  console.log('ok app: reminders reach the student\'s devices as notifications; a device the push service forgot is dropped');
}

// ── lesson health for the owner (app/db.mjs) ────────────────────────────────────────────────────────────────────
{
  const hdb = openAppDb(join(mkdtempSync(join(tmpdir(), 'explainer-health-')), 'app.sqlite'));
  const summary = (last, stall, extra = {}) => ({ boards: [{ ready: 0.3 }, null, { ready: last }], stall: { midLesson: stall },
    calls: [{ stage: 'solver' }, { stage: 'planner' }, { stage: 'check' }, { stage: 'board-repair' }], cost: { total: 0.002 }, ...extra });
  hdb.recordLessonRun({ jobId: 'a00000000001', part: 'q01', userId: 'u', style: 'teach', firstBoard: 0.6, summary: summary(12, 0) });
  hdb.recordLessonRun({ jobId: 'a00000000002', part: 't01-topic', userId: 'u', style: 'topic', firstBoard: 0.7, summary: summary(66, 3, { held: [{}], fallback: [{}] }) });
  const h = hdb.harnessMetrics(0).lessons;
  assert.deepEqual([h.lessons, h.stalled, h.held, h.fallbacks, h.repairs, h.checks, h.usd.p50], [2, 1, 1, 1, 2, 2, 0.002]);
  assert.deepEqual([h.firstBoard.p50, h.lastBoard.p90, h.byStyle.topic.lastBoard.p50, h.byStyle.teach.stalled], [0.7, 66, 66, 0]);
  hdb.close();
  console.log('ok app: each finished lesson leaves its health (first and last board, waits, held boards, fallbacks, cost) for the owner\'s metrics');
}

// ── v2 platform: SQLite WAL, legacy migration, multi-user isolation, fuzzy cache, question bank, smart learning ─
{
  const { CACHE_VERSION } = await import('./ledger.mjs');
  const { questionFingerprint } = await import('../engine/shared/question.mjs');
  const v2Data = mkdtempSync(join(tmpdir(), 'explainer-v2-test-'));
  const legId = '111122223333';
  const legDir = join(v2Data, 'jobs', legId);
  const legOut = join(loadConfig({ APP_DATA: v2Data }).OUT, `job-${legId}-q01-quick`, 'q01-quick');
  const legPlanDir = join(v2Data, 'lessons', `job-${legId}`);
  const tplDir = join(v2Data, 'replay');
  mkdirSync(legDir, { recursive: true });
  mkdirSync(join(legDir, 'solved'), { recursive: true });
  mkdirSync(join(legOut, 'ai'), { recursive: true });
  mkdirSync(legPlanDir, { recursive: true });
  mkdirSync(tplDir, { recursive: true });

  const origQuestion = {
    id: 'q01',
    text: 'A 2.00 mol sample of an ideal gas is dissolved at 300 K in a 2.00 L rigid flask. Calculate the pressure.',
    options: ['12.31 atm', '24.62 atm', '6.15 atm', '1.00 atm'],
    topic: 'ideal gas law',
    concepts: ['ideal gas law', 'stoichiometry'],
  };
  const planObj = {
    version: 1,
    style: 'quick',
    label: 'Q1',
    topic: 'ideal gas law',
    concepts: ['ideal gas law', 'stoichiometry'],
    source: origQuestion,
    facts: { n: { value: 2, unit: 'mol', means: 'moles' }, P: { value: 24.62, unit: 'atm', means: 'pressure' } },
    answer: { option: 'B', text: '24.62 atm' },
    key_sentence: 'PV equals nRT for any ideal gas.',
    boards: [{ role: 'answer', title: 'Result', beats: [{ say: 'PV equals nRT.', show: [{ type: 'box', kind: 'answer', title: 'Result', text: 'P = 24.62 atm' }] }] }],
  };
  writeFileSync(join(legPlanDir, 'q01-quick.json'), JSON.stringify(planObj));
  writeFileSync(join(legOut, 'ai', 'plan.json'), JSON.stringify(planObj));
  writeFileSync(join(legOut, 'index.html'), '<!doctype html><title>Lesson</title>');
  writeFileSync(join(legOut, 'ai', 'summary.json'), JSON.stringify({ question: origQuestion, solved: { big_idea: 'Use PV=nRT', trap: 'Convert mL to L and °C to K' } }));
  writeFileSync(join(legDir, 'solved', 'q01-seed.json'), JSON.stringify({
    solved: { big_idea: 'Use PV = nRT', trap: 'Forgot Kelvin conversion' },
    verified: { option: 'B', value: 24.62, unit: 'atm' },
  }));
  writeFileSync(join(legDir, 'job.json'), JSON.stringify({
    id: legId,
    created: Date.now() - 1000,
    name: 'Gas Midterm',
    subject: 'chemistry',
    constants: 'R = 0.08206 L atm mol^-1 K^-1',
    status: 'ready',
    settings: { explanation: 'quick' },
    questions: [origQuestion],
    lessons: {
      'q01-quick': { qid: 'q01', explanation: 'quick', status: 'done', progress: 100, seconds: 25, boards: 3, page: `/lesson/${legId}/q01-quick/` },
    },
  }));

  // Seed a lesson cache entry and parameterized question template in app.sqlite + legacy learner mistakes
  const seedDb = openAppDb(join(v2Data, 'app.sqlite'));
  const journalMode = new DatabaseSync(join(v2Data, 'app.sqlite')).prepare('PRAGMA journal_mode').get().journal_mode;
  assert.equal(journalMode.toLowerCase(), 'wal');
  seedDb.putLessonCache({
    key: 'cache-gas-q01-quick',
    fp: questionFingerprint(origQuestion, 'R = 0.08206 L atm mol^-1 K^-1'),
    style: 'quick',
    cacheVersion: CACHE_VERSION,
    sourceJob: legId,
    sourcePart: 'q01-quick',
    planPath: join(legOut, 'ai', 'plan.json'),
  });
  const tpl = { v: 2, text: 'A {{n}} mol sample of ideal gas at {{T}} K occupies 2.00 L. Find P (R = 0.08206 L atm/(mol K)).', given: { n: [1, 4, 1], T: [250, 350, 1] },
    python: 'p = fact("pressure", n * 0.08206 * T / 2.0, "atm")\nmistake("forgot_V", n * 0.08206 * T, "forgot to divide by the 2.00 L")\nanswer(p, unit="atm")',
    steps: ['P = nRT/V = {{n}} × 0.08206 × {{T}} ÷ 2.00 = {{pressure}} atm.'], options: [], concepts: ['ideal gas law'], kind: 'open', unit: 'atm' };
  seedDb.putQuestionTemplate({
    id: 'tpl-gas-1',
    sourceKey: `${legId}/q01-quick`,
    concepts: ['ideal gas law', 'stoichiometry'],
    level: 1,
    kind: 'mc',
    template: tpl,
  });
  seedDb.close();

  const seedLearn = openLearner(join(v2Data, 'app.sqlite'));
  seedLearn.record('owner', { kind: 'finished', job: legId, part: 'q01-quick', concepts: ['ideal gas law', 'stoichiometry'], ref: 'v2-fin' });
  seedLearn.record('owner', { kind: 'quiz', job: legId, part: 'q01-quick', concepts: ['ideal gas law'], o: 0, ref: 'v2-q1', data: { mistake: 'Forgot to convert 25 °C to Kelvin' } });
  seedLearn.record('owner', { kind: 'quiz', job: legId, part: 'q01-quick', concepts: ['stoichiometry'], o: 0, ref: 'v2-q2', data: { mistake: 'Forgot to convert C to Kelvin' } });
  seedLearn.close();

  let v2Proc, v2Base, v2Stop;
  let v2Out = '';
  const startV2 = async () => {
    v2Proc = spawn(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url))], {
      env: { ...process.env, APP_DATA: v2Data, APP_OWNER_EMAIL: 'owner@v2.test', APP_TUTOR: `replay:${tplDir}`, APP_AGENT: `replay:${join(v2Data, 'agent')}`, PORT: '',
        ...(hasDocker && { EXPLAINER_PYTHON_SANDBOX: 'docker' }) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    v2Stop = once(v2Proc, 'exit');
    v2Out = '';
    v2Proc.stderr.on('data', (d) => { v2Out += d; });
    const rl = createInterface({ input: v2Proc.stdout });
    for await (const line of rl) {
      const port = /Grademaxx on port (\d+)/.exec(line)?.[1];
      if (port) { v2Base = `http://127.0.0.1:${port}`; v2Proc.stdout.on('data', (d) => { v2Out += d; }).resume(); return; }
    }
    throw new Error(v2Out || 'v2 server exited before listening');
  };
  const stopV2 = async () => { if (v2Proc) { v2Proc.kill(); await v2Stop; v2Proc = null; } };

  try {
    await startV2();
    const callAs = (ck, path, opts = {}) => fetch(v2Base + path, { ...opts, headers: { Cookie: ck, ...opts.headers }, redirect: 'manual' });

    // Owner login sees migrated legacy job + readiness + mistakeRadar + cheatsheet + concept detail without any LLM call
    const ownerCk = await signIn(v2Base, 'owner@v2.test', v2Data);
    assert.ok(ownerCk);
    const ownerJobs = await (await callAs(ownerCk, '/api/jobs')).json();
    assert.ok(ownerJobs.jobs.some((j) => j.id === legId));

    const rev = await (await callAs(ownerCk, '/api/review?tz=0')).json();
    assert.ok(rev.readiness && typeof rev.readiness.pct === 'number');
    assert.ok(Array.isArray(rev.mistakeRadar) && rev.mistakeRadar.length >= 1);
    assert.ok(rev.recommendedNext && rev.recommendedNext.title);

    const conceptRes = await (await callAs(ownerCk, '/api/learning/concepts/' + encodeURIComponent('ideal gas law'))).json();
    assert.equal(conceptRes.concept, 'ideal gas law');
    assert.ok(conceptRes.mistakes.some((m) => /Kelvin/i.test(m.mistake || m)));

    const cheatRes = await (await callAs(ownerCk, `/api/jobs/${legId}/cheatsheet`)).json();
    assert.equal(cheatRes.jobId, legId);
    assert.equal(cheatRes.questions.length, 1);
    assert.match(cheatRes.questions[0].keySentence, /PV equals nRT/);
    assert.match(cheatRes.questions[0].trap, /Kelvin/);

    // Multi-user signup, plan switching, owner escalation block, and cross-user isolation
    const aliceCk = await signIn(v2Base, 'alice@example.com', v2Data);
    const bobCk = await signIn(v2Base, 'Bob@Example.com', v2Data);
    assert.equal((await (await callAs(bobCk, '/api/account')).json()).user.email, 'bob@example.com');
    const aliceAcc = await (await callAs(aliceCk, '/api/account')).json();
    assert.equal(aliceAcc.plan.id, 'free');
    // A student can rename themselves but never pick a plan: plans come only from a paid subscription
    assert.equal((await callAs(aliceCk, '/api/account/plan', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plan: 'pro' }),
    })).status, 404);
    const renamed = await callAs(aliceCk, '/api/account', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '  Alice   K ' }),
    });
    assert.equal((await renamed.json()).user.name, 'Alice K');
    assert.equal((await callAs(aliceCk, '/api/account', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: ' ' }),
    })).status, 400);
    assert.equal((await (await callAs(aliceCk, '/api/account')).json()).plan.id, 'free');

    // Signed out, the app opens on the sign-in page; a student can sign up with a password, download their data, and delete their account
    const signedOut = await fetch(v2Base + '/');
    const signInHtml = await signedOut.text();
    assert.match(signInHtml, /id="si-email"/);
    assert.match(signInHtml, /id="si-signup"/);
    assert.match(signInHtml, /id="si-password"/);
    assert.equal((await fetch(v2Base + '/signin.js')).status, 200);
    assert.deepEqual(await (await fetch(v2Base + '/api/auth/options')).json(), { providers: [], native: { google: null, apple: false } });
    const postAuth = (path, body) => fetch(v2Base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.deepEqual(await (await postAuth('/api/auth/email/continue', { email: 'dana@example.com' })).json(), { next: 'signup' });
    assert.equal((await (await postAuth('/api/auth/email/continue', { email: 'alice@example.com' })).json()).next, 'code');
    const regBad = await postAuth('/api/auth/password/register', { email: 'dana@example.com', password: 'short' });
    assert.equal(regBad.status, 400);
    const regExistsCode = await postAuth('/api/auth/password/register', { email: 'alice@example.com', password: 'pass1234' });
    assert.equal(regExistsCode.status, 409);
    assert.equal((await regExistsCode.json()).code, 'exists_code');
    const regStart = await postAuth('/api/auth/password/register', { email: 'dana@example.com', password: 'pass1234' });
    assert.deepEqual(await regStart.json(), { next: 'code', resendIn: 30 });
    assert.equal(regStart.headers.getSetCookie().length, 0);  // no session and no account until the email is proven
    assert.deepEqual(await (await postAuth('/api/auth/email/continue', { email: 'dana@example.com' })).json(), { next: 'signup' });
    const danaCode = readFileSync(join(v2Data, 'outbox.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).findLast((m) => m.to === 'dana@example.com').code;
    const regOk = await postAuth('/api/auth/password/register', { email: 'dana@example.com', password: 'pass1234', code: danaCode });
    assert.equal(regOk.status, 200);
    const danaCk = regOk.headers.getSetCookie().find((c) => c.startsWith('sid=')).split(';')[0];
    assert.equal((await (await callAs(danaCk, '/api/account')).json()).user.hasPassword, true);
    assert.deepEqual(await (await postAuth('/api/auth/email/continue', { email: 'dana@example.com' })).json(), { next: 'password' });
    const regDup = await postAuth('/api/auth/password/register', { email: 'dana@example.com', password: 'pass1234' });
    assert.equal(regDup.status, 409);
    assert.equal((await regDup.json()).code, 'exists_password');
    assert.equal((await postAuth('/api/auth/password/login', { email: 'dana@example.com', password: 'wrong123' })).status, 401);
    const loginOk = await postAuth('/api/auth/password/login', { email: 'DANA@example.com', password: 'pass1234' });
    assert.equal(loginOk.status, 200);
    const danaCk2 = loginOk.headers.getSetCookie().find((c) => c.startsWith('sid=')).split(';')[0];
    // Changing password requires current password and revokes other sessions while keeping the current one
    assert.equal((await callAs(danaCk2, '/api/account/password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ currentPassword: 'wrong123', newPassword: 'newpass99' }) })).status, 400);
    assert.equal((await callAs(danaCk2, '/api/account/password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ currentPassword: 'pass1234', newPassword: 'newpass99' }) })).status, 200);
    assert.equal((await callAs(danaCk, '/api/account')).status, 401);
    assert.equal((await callAs(danaCk2, '/api/account')).status, 200);
    // A password account can still sign in with a one-time code fallback
    const danaCodeCk = await signIn(v2Base, 'dana@example.com', v2Data);
    assert.equal((await (await callAs(danaCodeCk, '/api/account')).json()).user.email, 'dana@example.com');
    // An existing passwordless account can add a password while signed in
    assert.equal((await (await callAs(aliceCk, '/api/account')).json()).user.hasPassword, false);
    assert.equal((await callAs(aliceCk, '/api/account/password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ newPassword: 'alice999' }) })).status, 200);
    assert.equal((await (await callAs(aliceCk, '/api/account')).json()).user.hasPassword, true);
    assert.equal((await postAuth('/api/auth/password/login', { email: 'alice@example.com', password: 'alice999' })).status, 200);
    assert.equal((await callAs(danaCodeCk, '/api/account', { method: 'DELETE' })).status, 200);
    const { nonce: liveNonce } = await (await fetch(v2Base + '/api/auth/native/nonce', { method: 'POST' })).json();
    assert.match(liveNonce, /^[\w-]{22}$/);
    assert.equal((await fetch(v2Base + '/api/auth/native/apple', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken: 'x.y.z', nonce: liveNonce }) })).status, 404);  // Apple isn't set up here
    const carolCk = await signIn(v2Base, 'carol@example.com', v2Data);
    assert.equal((await callAs(carolCk, '/api/memory/courses', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Statics' }) })).status, 201);
    const carolExport = await callAs(carolCk, '/api/account/export');
    assert.match(carolExport.headers.get('content-disposition'), /attachment/);
    const carolData = await carolExport.json();
    assert.equal(carolData.user.email, 'carol@example.com');
    assert.equal(carolData.courses[0].name, 'Statics');
    assert.equal((await callAs(carolCk, '/api/account', { method: 'DELETE' })).status, 200);
    assert.equal((await callAs(carolCk, '/api/account')).status, 401);
    assert.equal((await callAs(ownerCk, '/api/account', { method: 'DELETE' })).status, 400);

    // Bob cannot access Owner's legacy job, tutor, lesson, or cheatsheet
    assert.equal((await callAs(bobCk, `/api/jobs/${legId}/cheatsheet`)).status, 404);
    assert.equal((await callAs(bobCk, `/api/tutor/${legId}/q01-quick`)).status, 404);
    assert.equal((await callAs(bobCk, `/lesson/${legId}/q01-quick/index.html`)).status, 404);

    // The student's memory over HTTP: each student's own, validated, and not readable signed out
    const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await fetch(v2Base + '/api/memory')).status, 401);
    const empty = await (await callAs(aliceCk, '/api/memory')).json();
    assert.equal(empty.profile.onboarded, false);
    assert.deepEqual(Object.keys(empty.choices.levels), ['high-school', 'university', 'self']);
    const setP = await (await callAs(aliceCk, '/api/memory/profile', json('PATCH', { level: 'university', year: 2, major: 'Mechanical engineering', pace: 'slower', onboarded: true }))).json();
    assert.equal(setP.profile.onboarded, true);
    assert.equal((await callAs(aliceCk, '/api/memory/profile', json('PATCH', { pace: 'warp' }))).status, 400);
    const made = await callAs(aliceCk, '/api/memory/courses', json('POST', { name: 'Thermodynamics', exam: '2099-12-21' }));
    assert.equal(made.status, 201);
    const thermo = (await made.json()).course;
    assert.equal((await callAs(aliceCk, '/api/memory/courses', json('POST', { name: 'thermodynamics' }))).status, 409);
    assert.equal((await callAs(bobCk, `/api/memory/courses/${thermo.id}`, json('PATCH', { exam: '' }))).status, 404);
    assert.equal((await callAs(bobCk, `/api/memory/courses/${thermo.id}`, { method: 'DELETE' })).status, 404);
    assert.equal((await (await callAs(aliceCk, `/api/memory/courses/${thermo.id}`, json('PATCH', { exam: '2099-12-14' }))).json()).course.exam, '2099-12-14');
    const withFinal = await callAs(aliceCk, `/api/memory/courses/${thermo.id}/exams`, json('POST', { kind: 'final', date: '2100-01-10' }));
    assert.equal(withFinal.status, 201);
    const finalId = (await withFinal.json()).course.exams[1].id;
    assert.equal((await callAs(bobCk, `/api/memory/courses/${thermo.id}/exams`, json('POST', { date: '2100-01-10' }))).status, 404);
    assert.equal((await callAs(bobCk, `/api/memory/exams/${finalId}`, json('PATCH', { date: '2100-01-11' }))).status, 404);
    assert.equal((await callAs(bobCk, `/api/memory/exams/${finalId}`, { method: 'DELETE' })).status, 404);
    assert.equal((await callAs(aliceCk, `/api/memory/exams/${finalId}`, json('PATCH', { date: 'soon' }))).status, 400);
    assert.equal((await (await callAs(aliceCk, `/api/memory/exams/${finalId}`, json('PATCH', { date: '2100-01-20' }))).json()).course.exams[1].date, '2100-01-20');
    const prefMade = (await (await callAs(aliceCk, '/api/memory/preferences', json('POST', { text: 'More worked examples' }))).json()).preference;
    assert.equal((await callAs(aliceCk, '/api/memory/preferences', json('POST', { text: '  ' }))).status, 400);
    const aliceMem = await (await callAs(aliceCk, '/api/memory')).json();
    assert.deepEqual(aliceMem.courses.map((c) => [c.id, c.name, c.exam, c.exams.map((e) => `${e.kind} ${e.date}`)]), [[thermo.id, 'Thermodynamics', '2099-12-14', ['exam 2099-12-14', 'final 2100-01-20']]]);
    assert.deepEqual(aliceMem.preferences, [prefMade]);
    assert.equal(aliceMem.profile.pace, 'slower');
    const bobMem = await (await callAs(bobCk, '/api/memory')).json();
    assert.deepEqual([bobMem.profile.level, bobMem.courses, bobMem.preferences], ['', [], []]);
    assert.equal((await callAs(aliceCk, `/api/memory/preferences/${prefMade.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await callAs(aliceCk, `/api/memory/preferences/${prefMade.id}`, { method: 'DELETE' })).status, 404);

    // The study agent over HTTP: a message streams back what it did, the thread is kept, and it is the student's alone.
    {
      const dir = join(v2Data, 'agent');
      mkdirSync(dir, { recursive: true });
      const rec = (n, body) => writeFileSync(join(dir, `agent-${n}.txt`), typeof body === 'string' ? body : JSON.stringify(body));
      const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
      const say = async (ck, message, thread = '') => {
        const r = await callAs(ck, `/api/agent/threads${thread && `/${thread}`}`, json('POST', { message, tz: 0 }));
        return { status: r.status, events: r.headers.get('content-type')?.includes('ndjson') ? (await r.text()).trim().split('\n').map((l) => JSON.parse(l)) : [], body: r };
      };
      const types = (x) => x.events.map((e) => e.type), words = (x) => x.events.filter((e) => e.type === 'text').map((e) => e.delta).join('');
      assert.equal((await say(aliceCk, '   ')).status, 400);
      assert.equal((await fetch(`${v2Base}/api/agent/threads`, { redirect: 'manual' })).status, 401);
      assert.deepEqual(await (await callAs(aliceCk, '/api/agent/thread')).json(), { id: null, busy: false, items: [] });
      rec(1, { tool_calls: [call('a1', 'exam', { action: 'add', course_id: thermo.id, kind: 'quiz', date: '2100-02-02' })] });
      rec(2, 'Saved: the quiz is on 2 Feb.');
      const one = await say(aliceCk, 'Add a thermo quiz on 2 Feb 2100');
      assert.deepEqual(types(one), ['thread', 'doing', 'cards', 'refresh', ...types(one).filter((t) => t === 'text'), 'done']);
      assert.deepEqual([words(one), one.events[2].cards, one.events.at(-1).stopped], ['Saved: the quiz is on 2 Feb.', [{ type: 'course', id: thermo.id }], 'done']);
      const tid = one.events[0].id;
      assert.ok((await (await callAs(aliceCk, '/api/memory')).json()).courses[0].exams.some((e) => e.kind === 'quiz' && e.date === '2100-02-02'));
      // The agent asks; the answer goes back as that call's result, and the question is closed.
      rec(3, { tool_calls: [call('a2', 'ask_student', { question: 'Which style?', options: ['Video', 'Chat'] })] });
      const two = await say(aliceCk, 'Explain entropy', tid);
      assert.deepEqual([types(two), two.events[0].options, two.events.at(-1).stopped], [['ask', 'done'], ['Video', 'Chat'], 'wait']);
      let seen = await (await callAs(aliceCk, `/api/agent/threads/${tid}`)).json();
      assert.deepEqual(seen.items.at(-1), { role: 'agent', ask: { question: 'Which style?', options: ['Video', 'Chat'], open: true } });
      // The ongoing conversation is the thread last used: read and continued without naming it.
      const now = await (await callAs(aliceCk, '/api/agent/thread')).json();
      assert.deepEqual([now.id, now.busy, now.items.at(-1).ask.open], [tid, false, true]);
      rec(4, 'Entropy counts the ways energy can be spread.');
      const r4 = await callAs(aliceCk, '/api/agent/thread', json('POST', { message: 'Chat', tz: 0 }));
      assert.equal((await r4.text()).trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.type === 'text').map((e) => e.delta).join(''), 'Entropy counts the ways energy can be spread.');
      seen = await (await callAs(aliceCk, `/api/agent/threads/${tid}`)).json();
      assert.deepEqual(seen.items.map((i) => i.text || (i.cards ? 'cards' : `ask:${i.ask.open}`)),
        ['Add a thermo quiz on 2 Feb 2100', 'cards', 'Saved: the quiz is on 2 Feb.', 'Explain entropy', 'ask:false', 'Chat', 'Entropy counts the ways energy can be spread.']);
      assert.deepEqual((await (await callAs(aliceCk, '/api/agent/threads')).json()).threads.map((t) => [t.id, t.title]), [[tid, 'Add a thermo quiz on 2 Feb 2100']]);
      // A lesson waits for the student's yes: the model's call becomes a card; "Not now" starts nothing and "Start the lesson"
      // starts and opens it, neither with another model call; a choice already made is refused.
      const lessonCall = (id) => ({ tool_calls: [call(id, 'explain_question', { from_message: true })] });
      const problem = 'A ball is thrown straight up at 12 m/s. How high does it rise? (g = 9.8 m/s^2)';
      const choose = async (id, action) => {
        const r = await callAs(aliceCk, `/api/agent/threads/${tid}`, json('POST', { confirm: id, action, tz: 0 }));
        return { status: r.status, events: r.status === 200 ? (await r.text()).trim().split('\n').map((l) => JSON.parse(l)) : [] };
      };
      const lessonsOf = async () => (await (await callAs(aliceCk, '/api/jobs')).json()).jobs.length;
      rec(5, lessonCall('c1'));
      const offered = await say(aliceCk, problem, tid);
      assert.deepEqual([types(offered), offered.events.at(-1).stopped], [['doing', 'confirm', 'done'], 'wait']);
      assert.deepEqual([offered.events[1].title, offered.events[1].actions.map((a) => a.id)], [problem, ['yes', 'no']]);
      assert.match(offered.events[1].cost, /^Uses 1 of your lessons this month \(\d+ left\)$/);
      const before0 = await lessonsOf(), declined = await choose('c1', 'no');
      assert.deepEqual([declined.events.map((e) => e.type), await lessonsOf()], [['text', 'done'], before0]);
      assert.equal((await choose('c1', 'yes')).status, 409);
      rec(6, lessonCall('c2'));
      await say(aliceCk, problem, tid);
      const accepted = await choose('c2', 'yes');
      assert.deepEqual(accepted.events.map((e) => e.type), ['cards', 'refresh', 'text', 'open', 'done']);
      assert.match(accepted.events.find((e) => e.type === 'open').to, /^\/u\/[a-f0-9]{12}\?new=1$/);
      assert.equal(await lessonsOf(), before0 + 1);
      assert.ok((await (await callAs(aliceCk, `/api/agent/threads/${tid}`)).json()).items.filter((i) => i.confirm).every((i) => !i.confirm.open));
      // Another student: cannot read, continue or delete the thread, and a tool given this student's course id refuses.
      assert.deepEqual((await (await callAs(bobCk, '/api/agent/threads')).json()).threads, []);
      assert.equal((await callAs(bobCk, `/api/agent/threads/${tid}`)).status, 404);
      assert.equal((await say(bobCk, 'hello', tid)).status, 404);
      assert.equal((await callAs(bobCk, `/api/agent/threads/${tid}`, { method: 'DELETE' })).status, 404);
      rec(7, { tool_calls: [call('b1', 'exam', { action: 'add', course_id: thermo.id, kind: 'final', date: '2100-03-03' }), call('b2', 'exam', { action: 'change', exam_id: finalId, date: '2100-03-03' })] });
      rec(8, 'You have no such course.');
      const bob = await say(bobCk, 'Add a final to Thermodynamics');
      assert.deepEqual([types(bob).filter((t) => t !== 'text'), words(bob)], [['thread', 'doing', 'doing', 'done'], 'You have no such course.']);
      const after = await (await callAs(aliceCk, '/api/memory')).json();
      assert.ok(!after.courses[0].exams.some((e) => e.date === '2100-03-03'));
      assert.deepEqual((await (await callAs(bobCk, '/api/memory')).json()).courses, []);
      // The model cannot be reached on a first message: an error, and no thread is left behind.
      const lost = await say(bobCk, 'Second thread');
      assert.deepEqual([types(lost), lost.events.at(-1).unsent], [['thread', 'error'], true]);
      assert.equal((await (await callAs(bobCk, '/api/agent/threads')).json()).threads.length, 1);
      // Nor on a later one: what the student said is taken back, and the thread is as it was.
      const before = (await (await callAs(bobCk, '/api/agent/thread')).json()).items;
      const lost2 = await callAs(bobCk, '/api/agent/thread', json('POST', { message: 'Still there?', tz: 0 }));
      assert.ok((await lost2.text()).includes('"unsent":true'));
      assert.deepEqual((await (await callAs(bobCk, '/api/agent/thread')).json()).items, before);
      // Clearing the conversation removes what was said and nothing else, and only for the student who asked.
      assert.equal((await callAs(bobCk, '/api/agent/thread', { method: 'DELETE' })).status, 200);
      assert.deepEqual(await (await callAs(bobCk, '/api/agent/thread')).json(), { id: null, busy: false, items: [] });
      assert.equal((await (await callAs(aliceCk, '/api/agent/thread')).json()).id, tid);
      assert.equal((await callAs(aliceCk, `/api/agent/threads/${tid}`, { method: 'DELETE' })).status, 200);
      assert.equal((await callAs(aliceCk, `/api/agent/threads/${tid}`)).status, 404);
      // Each turn is recorded as usage of the student's own.
      const usageDb = new DatabaseSync(join(v2Data, 'app.sqlite'), { readOnly: true });
      assert.equal(usageDb.prepare("SELECT COUNT(*) AS n FROM usage_events WHERE kind = 'agent'").get().n, 6); // the two answers to cards made no model call
      usageDb.close();
    }
    assert.equal((await callAs(bobCk, '/api/jobs')).json ? (await (await callAs(bobCk, '/api/jobs')).json()).jobs.length : -1, 0);

    // An upload is filed under one of its owner's courses, moved, and unfiled again when the course is removed.
    const chem = (await (await callAs(ownerCk, '/api/memory/courses', json('POST', { name: 'CHEM 101' }))).json()).course;
    const courseOf = async () => (await (await callAs(ownerCk, '/api/jobs')).json()).jobs.find((j) => j.id === legId).courseId;
    assert.equal(await courseOf(), undefined);
    assert.equal((await callAs(ownerCk, `/api/jobs/${legId}`, json('PATCH', { courseId: thermo.id }))).status, 400); // Alice's course
    assert.equal((await callAs(aliceCk, `/api/jobs/${legId}`, json('PATCH', { courseId: thermo.id }))).status, 404); // the owner's upload
    await callAs(ownerCk, `/api/jobs/${legId}`, json('PATCH', { title: 'Legacy Chemistry' }));
    const filed = await (await callAs(ownerCk, `/api/jobs/${legId}`, json('PATCH', { courseId: chem.id }))).json();
    assert.equal(filed.job.courseId, chem.id);
    assert.equal(filed.job.title, 'Legacy Chemistry'); // moving it does not rename it
    assert.equal((await (await callAs(ownerCk, `/api/jobs/${legId}`, json('PATCH', { courseId: '' }))).json()).job.courseId, '');
    await callAs(ownerCk, `/api/jobs/${legId}`, json('PATCH', { courseId: chem.id }));
    assert.equal((await callAs(ownerCk, `/api/memory/courses/${chem.id}`, { method: 'DELETE' })).status, 200);
    assert.equal(await courseOf(), undefined);

    // Owner quiz instant instantiation from question_bank ($0.00, 0 LLM calls)
    const bankQuiz = await callAs(ownerCk, `/api/tutor/${legId}/q01-quick/quiz`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fresh: true }),
    });
    assert.equal(bankQuiz.status, 200);
    const qzData = await bankQuiz.json();
    assert.equal(qzData.fromBank, true);
    assert.ok(qzData.questions.length >= 1 && qzData.questions[0].text && Array.isArray(qzData.questions[0].options));
    assert.ok(!existsSync(join(tplDir, 'quiz-1.txt')));
    // Safe keys only (no steps/facts/mistakes/template/templateId), progressive hint forwarding, and user-scoped $0 twin
    const firstOq = qzData.questions[0];
    assert.deepEqual(Object.keys(firstOq), ['id', 'text', 'options', 'unit', 'hintsLeft', 'hasTwin']);
    assert.equal(firstOq.hasTwin, true);
    const oqHintRes = await callAs(ownerCk, `/api/tutor/${legId}/q01-quick/quiz/answer`, json('POST', { round: qzData.round, id: firstOq.id, hint: true }));
    assert.equal(oqHintRes.status, 200);
    const oqHint = await oqHintRes.json();
    assert.equal(oqHint.done, false);
    assert.equal(typeof oqHint.hintsLeft, 'number');
    // Bob cannot mint a twin from owner's lesson quiz
    const bobTutorTwin = await callAs(bobCk, `/api/tutor/${legId}/q01-quick/quiz/twin`, json('POST', { round: qzData.round, id: firstOq.id }));
    assert.equal(bobTutorTwin.status, 404);
    const ownerTutorTwinRes = await callAs(ownerCk, `/api/tutor/${legId}/q01-quick/quiz/twin`, json('POST', { round: qzData.round, id: firstOq.id }));
    assert.equal(ownerTutorTwinRes.status, 200);
    const ownerTutorTwin = await ownerTutorTwinRes.json();
    assert.equal(ownerTutorTwin.round, qzData.round);
    assert.equal(ownerTutorTwin.question.hasTwin, true);
    assert.notEqual(ownerTutorTwin.question.id, firstOq.id);
    // Cap tutor quiz twins at 3 per source question (including chained twins); 4th returns 429.
    assert.equal((await callAs(ownerCk, `/api/tutor/${legId}/q01-quick/quiz/twin`, json('POST', { round: qzData.round, id: ownerTutorTwin.question.id }))).status, 200);
    assert.equal((await callAs(ownerCk, `/api/tutor/${legId}/q01-quick/quiz/twin`, json('POST', { round: qzData.round, id: firstOq.id }))).status, 200);
    const tutorTwin4 = await callAs(ownerCk, `/api/tutor/${legId}/q01-quick/quiz/twin`, json('POST', { round: qzData.round, id: firstOq.id }));
    assert.equal(tutorTwin4.status, 429);
    assert.match((await tutorTwin4.json()).error, /3 similar versions/);

    // Bob seeds a job with an OCR-typo variant of origQuestion ("dissoIved" instead of "dissolved") and starts a lesson -> hits Owner's fuzzy lesson cache!
    const bobJobId = '222233334444';
    const ocrQuestion = {
      ...origQuestion,
      text: 'A 2.00 mol sample of an ideal gas is dissoIved at 300 K in a 2.00 L rigid flask. Calculate the pressure.',
    };
    const bobJobDir = join(v2Data, 'jobs', bobJobId);
    mkdirSync(bobJobDir, { recursive: true });
    writeFileSync(join(bobJobDir, 'job.json'), JSON.stringify({
      id: bobJobId, userId: (await (await callAs(bobCk, '/api/account')).json()).user.id,
      created: Date.now(), name: 'OCR Copy', constants: 'R = 0.08206 L atm mol^-1 K^-1',
      status: 'ready', settings: { explanation: 'quick' }, questions: [ocrQuestion], lessons: {},
    }));
    await stopV2();
    // Restart so Bob's new job.json is loaded into memory cleanly, or wait: register Bob's job via SQLite migration!
    // Remove bobJobId from disk migration? No, server migrates jobs/*/job.json on startup — wait: upsert sets owner for legacy disk jobs unless userId is already set! Let's check:
    const fixDb = openAppDb(join(v2Data, 'app.sqlite'));
    const bobUser = fixDb.getUserByEmail('bob@example.com');
    fixDb.upsertJob(bobUser.id, JSON.parse(readFileSync(join(bobJobDir, 'job.json'), 'utf8')));
    fixDb.close();
    await startV2();

    const bobCk2 = await signIn(v2Base, 'bob@example.com', v2Data);
    const startCached = await callAs(bobCk2, `/api/jobs/${bobJobId}/lessons`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ qid: 'q01', settings: { explanation: 'quick' } }),
    });
    assert.equal(startCached.status, 200);
    const cachedBody = await startCached.json();
    assert.equal(cachedBody.job.lessons['q01-quick'].status, 'done');
    assert.equal(cachedBody.job.lessons['q01-quick'].fromCache, true);
    const bobUsage = await (await callAs(bobCk2, '/api/account/usage')).json();
    assert.ok(bobUsage.events.some((e) => e.from_cache === 1 && e.kind === 'lesson'));


    // Also test instant $0.00 review round from question_bank for owner
    const ownerCk2 = await signIn(v2Base, 'owner@v2.test', v2Data);
    const bankRev = await callAs(ownerCk2, '/api/review/round', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ practice: true, focus: ['ideal gas law'] }),
    });
    assert.equal(bankRev.status, 200);
    const revData = await bankRev.json();
    assert.equal(revData.fromBank, true);
    assert.ok(revData.questions.length >= 1);

    console.log('ok v2: SQLite WAL, multi-user auth/plans, isolation, fuzzy lesson cache, $0.00 question_bank, readiness/radar/cheatsheet');

    // Audit security, data lifecycle, and performance regressions
    // H1: CSP header present on responses
    const cspRes = await callAs(ownerCk2, '/api/settings');
    assert.ok(cspRes.headers.get('content-security-policy')?.includes("default-src 'self'"));
    const settingsPayload = await cspRes.json();
    assert.ok(settingsPayload.steps && settingsPayload.expectedBoards);

    // M8: invalid upload extension returns 400 without consuming upload quota or creating job dir
    const jobsDirBefore = readdirSync(join(v2Data, 'jobs')).length;
    const badForm = new FormData();
    badForm.append('file', new Blob(['hello'], { type: 'application/octet-stream' }), 'evil.exe');
    const badUpload = await callAs(bobCk2, '/api/jobs', { method: 'POST', body: badForm });
    assert.equal(badUpload.status, 400);
    assert.equal(readdirSync(join(v2Data, 'jobs')).length, jobsDirBefore);

    // P7: resume writes directly to lesson_resume table
    const resPost = await callAs(bobCk2, `/api/jobs/${bobJobId}/lessons/q01-quick/resume`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: 12.4, done: false }),
    });
    assert.equal(resPost.status, 200);
    const dbCheck = openAppDb(join(v2Data, 'app.sqlite'));
    assert.equal(dbCheck.getAllResumes().get(bobJobId)?.['q01-quick']?.t, 12.4);

    // C4: question_bank deduplicates identical templates deterministically
    const tpl1 = dbCheck.putQuestionTemplate({ sourceKey: 'dup/1', concepts: ['enthalpy'], level: 1, kind: 'mc', template: { text_tpl: 'Find {x}', python: 'answer(1)' } });
    const tpl2 = dbCheck.putQuestionTemplate({ sourceKey: 'dup/2', concepts: ['enthalpy'], level: 1, kind: 'mc', template: { text_tpl: 'Find {x}', python: 'answer(1)' } });
    assert.equal(tpl1, tpl2);
    assert.equal(dbCheck.findQuestionTemplates({ concepts: ['enthalpy'], level: 1 }).length, 1);
    assert.equal(dbCheck.getQuestionTemplate(tpl1)?.id, tpl1);
    assert.equal(dbCheck.getQuestionTemplate('missing'), null);
    // fallbackLevel orders by ABS(level - target) while keeping exact-level default intact
    const tplL3 = dbCheck.putQuestionTemplate({ sourceKey: 'dup/3', concepts: ['enthalpy'], level: 3, kind: 'open', template: { text_tpl: 'Hard {x}', python: 'answer(3)' } });
    assert.equal(dbCheck.findQuestionTemplates({ concepts: ['enthalpy'], level: 2 }).length, 0);
    assert.deepEqual(dbCheck.findQuestionTemplates({ concepts: ['enthalpy'], level: 2, fallbackLevel: true }).map((x) => x.id).sort(), [tpl1, tplL3].sort());
    assert.equal(dbCheck.findQuestionTemplates({ concepts: ['enthalpy'], level: 1, fallbackLevel: true })[0].id, tpl1);
    assert.equal(dbCheck.findQuestionTemplates({ concepts: ['enthalpy'], level: 3, fallbackLevel: true })[0].id, tplL3);

    // M3: lesson_cache stores audio_sig and prefers matching voice/speed signatures
    const m3Fp = { exact: 'ex-m3', loose: 'lo-m3', words: ['ideal', 'gas'] };
    dbCheck.putLessonCache({ key: 'm3:nina', fp: m3Fp, style: 'quick', cacheVersion: 1, sourceJob: 'j1', sourcePart: 'q01-quick', planPath: '/tmp/p.json', audioSig: 'sig-nina' });
    dbCheck.putLessonCache({ key: 'm3:omar', fp: m3Fp, style: 'quick', cacheVersion: 1, sourceJob: 'j2', sourcePart: 'q01-quick', planPath: '/tmp/p.json', audioSig: 'sig-omar' });
    assert.equal(dbCheck.findLessonCache({ fp: m3Fp, style: 'quick', cacheVersion: 1, audioSig: 'sig-nina' })?.audio_sig, 'sig-nina');
    assert.equal(dbCheck.findLessonCache({ fp: m3Fp, style: 'quick', cacheVersion: 1, audioSig: 'sig-omar' })?.audio_sig, 'sig-omar');
    assert.notEqual(dbCheck.findLessonCache({ fp: m3Fp, style: 'quick', cacheVersion: 1, audioSig: 'sig-other' })?.audio_sig, 'sig-other');
    dbCheck.close();

    // H2 + single unified DB: deleting a job purges jobs, lesson_resume, learner tables, and anonymizes usage_events while preserving shared caches
    assert.equal(existsSync(join(v2Data, 'ledger.sqlite')), false);
    assert.equal(existsSync(join(v2Data, 'learner.sqlite')), false);
    const delOwnerJob = await callAs(ownerCk2, `/api/jobs/${legId}`, { method: 'DELETE' });
    assert.equal(delOwnerJob.status, 200);
    const dbAfter = openAppDb(join(v2Data, 'app.sqlite'));
    assert.equal(dbAfter.getJob(legId), null);
    assert.equal(dbAfter.db.prepare('SELECT COUNT(*) AS n FROM lesson_cache WHERE source_job = ?').get(legId).n, 1);
    assert.equal(dbAfter.db.prepare('SELECT COUNT(*) AS n FROM question_bank WHERE source_key LIKE ?').get(`${legId}/%`).n, 1);
    assert.equal(dbAfter.db.prepare('SELECT COUNT(*) AS n FROM usage_events WHERE job_id = ?').get(legId).n, 0);
    const learnerAfter = openLearner(dbAfter.db);
    assert.equal(learnerAfter.sources('owner', 'ideal gas law').length, 0);
    dbAfter.close();

    // M7: default config ignores spoofed X-Forwarded-For without TRUST_PROXY=1
    const { createAuth } = await import('./auth.mjs');
    const defCfg = loadConfig({});
    assert.equal(defCfg.TRUST_PROXY, false);
    assert.equal(defCfg.WATCHDOG_MS, 10 * 60e3);

    {
      // Sign-in: codes are rate limited per address (a spoofed X-Forwarded-For doesn't help), wrong codes run out,
      // sessions are stored hashed, and Google / Apple tokens are checked before an identity is linked by its email.
      const { generateKeyPairSync, sign } = await import('node:crypto');
      const authDb = openAppDb(join(v2Data, 'auth-test.sqlite')), mailed = [];
      const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
      const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1' };
      const auth = createAuth({ db: authDb, ownerEmail: 'boss@x.test', mailer: { sendCode: (to, code) => mailed.push({ to, code }) },
        publicUrl: 'https://app.test', clientIds: { google: ['web-id'] }, jwks: async () => [jwk] });
      assert.deepEqual(auth.enabled, ['google']);
      const fakeReq = (fwd) => ({ headers: { 'x-forwarded-for': fwd }, socket: { remoteAddress: '127.0.0.1' } });
      for (let i = 0; i < 20; i++) await auth.startEmail(fakeReq(`10.0.0.${i}`), `s${i}@x.test`);
      await assert.rejects(auth.startEmail(fakeReq('10.0.0.99'), 's99@x.test'), { status: 429 });
      assert.equal(mailed.length, 20);
      await assert.rejects(auth.startEmail(fakeReq('1.1.1.1'), 'not-an-email'), { status: 400 });
      const code = mailed[0].code, wrong = code === '000000' ? '111111' : '000000';
      for (let i = 0; i < 4; i++) assert.throws(() => auth.verifyEmail('s0@x.test', wrong), { status: 400 });
      assert.throws(() => auth.verifyEmail('s0@x.test', wrong), { status: 429 });
      assert.throws(() => auth.verifyEmail('s0@x.test', code), /expired/);  // five wrong tries spent the code
      const s1 = auth.verifyEmail('S1@x.test ', mailed[1].code);
      assert.equal(s1.email, 's1@x.test');
      assert.equal(auth.verifyEmail('boss@x.test', (await auth.startEmail({ headers: {}, socket: { remoteAddress: '10.9.9.9' } }, 'boss@x.test'), mailed.at(-1).code)).id, 'owner');
      const headers = {}, res = { appendHeader: (k, v) => { (headers[k] ||= []).push(v); } };
      auth.startSession({ headers: {}, socket: {} }, res, s1);
      const sid = headers['Set-Cookie'][0].match(/^sid=([^;]+)/)[1];
      assert.equal(auth.userOf({ headers: { cookie: `sid=${sid}` } }).id, s1.id);
      assert.equal(authDb.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE token_hash = ?').get(sid).n, 0);

      const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const token = (claims) => { const hp = `${b64({ alg: 'RS256', kid: 'k1' })}.${b64(claims)}`; return `${hp}.${sign('RSA-SHA256', Buffer.from(hp), privateKey).toString('base64url')}`; };
      const good = { iss: 'https://accounts.google.com', aud: 'web-id', sub: 'g-1', email: 'S1@x.test', email_verified: true, nonce: 'n1', exp: Date.now() / 1000 + 600 };
      assert.deepEqual(await auth.verifyIdToken('google', token(good), 'n1'), { subject: 'g-1', email: 's1@x.test', name: undefined });
      for (const [bad, why] of [[{ aud: 'other-app' }, /another app/], [{ nonce: 'n2' }, /nonce/], [{ exp: 1 }, /expired/], [{ iss: 'https://evil.test' }, /issuer/], [{ email_verified: false }, /verified/]]) {
        await assert.rejects(auth.verifyIdToken('google', token({ ...good, ...bad }), 'n1'), why);
      }
      await assert.rejects(auth.verifyIdToken('google', token(good).replace(/\.(.)([^.]+)$/, (_, c, rest) => `.${c === 'A' ? 'B' : 'A'}${rest}`), 'n1'), /signature/);
      await assert.rejects(auth.verifyIdToken('apple', token(good), 'n1'), { status: 404 });
      assert.equal(auth.userForIdentity('google', { subject: 'g-1', email: 's1@x.test' }).id, s1.id);  // linked by verified email
      assert.equal(auth.userForIdentity('google', { subject: 'g-1', email: 'changed@x.test' }).id, s1.id);  // then by identity
      assert.notEqual(auth.userForIdentity('google', { subject: 'g-2', email: 'new@x.test', name: 'New' }).id, s1.id);
      // Phone apps: the nonce is ours and works once, so a copied token signs nobody in; the name Apple gives once is kept
      assert.deepEqual(auth.native, { google: { webClientId: 'web-id', iOSClientId: undefined }, apple: false });
      const n3 = auth.nativeNonce(fakeReq('2.2.2.2'));
      const native3 = await auth.nativeSignIn('google', { idToken: token({ ...good, sub: 'g-3', email: 'n3@x.test', nonce: n3 }), nonce: n3, name: '  Ada   Lovelace ' });
      assert.equal(native3.email, 'n3@x.test');
      assert.equal(authDb.db.prepare('SELECT name FROM users WHERE id = ?').get(native3.id).name, 'Ada Lovelace');
      await assert.rejects(auth.nativeSignIn('google', { idToken: token({ ...good, sub: 'g-3', nonce: n3 }), nonce: n3 }), /expired/);
      await assert.rejects(auth.nativeSignIn('google', { idToken: token(good), nonce: 'n1' }), /expired/);  // a nonce we never issued
      const n4 = auth.nativeNonce(fakeReq('2.2.2.2'));
      await assert.rejects(auth.nativeSignIn('google', { idToken: token({ ...good, nonce: 'other' }), nonce: n4 }), /nonce/);
      await assert.rejects(auth.nativeSignIn('google', { idToken: token({ ...good, nonce: n4 }), nonce: n4 }), /expired/);  // a failed try spends it too
      assert.throws(() => createAuth({ db: authDb, ownerEmail: 's1@x.test', mailer: {} }), /already belongs/);

      // Password accounts: continueEmail routes new -> signup, code-only -> code, password -> password;
      // scrypt hashes never leak through sessionUser or exportUser; login is rate-limited and resets on success.
      const mailedBefore = mailed.length;
      const pwReq = (ip = '10.8.8.8') => ({ headers: {}, socket: { remoteAddress: ip } });
      assert.deepEqual(await auth.continueEmail(pwReq(), 'fresh@x.test'), { next: 'signup' });
      assert.equal(mailed.length, mailedBefore);  // new email does not send a code automatically
      const existingCode = await auth.continueEmail(pwReq('10.8.8.7'), 's1@x.test');
      assert.equal(existingCode.next, 'code');
      assert.equal(mailed.length, mailedBefore + 1);
      await assert.rejects(auth.registerPassword(pwReq(), 'fresh@x.test', '1234567'), { status: 400 });
      await assert.rejects(auth.registerPassword(pwReq(), 's1@x.test', 'pass1234'), (e) => e.status === 409 && e.code === 'exists_code');
      // Sign-up proves the email first: without its code there is no account, so nobody can set a password on an
      // address they don't own and keep it once the owner signs in by code, Google or Apple.
      assert.deepEqual(await auth.registerPassword(pwReq(), 'Fresh@x.test', 'pass1234'), { next: 'code', resendIn: 30 });
      assert.equal(mailed.length, mailedBefore + 2);
      assert.equal(authDb.getUserByEmail('fresh@x.test'), null);
      const freshCode = mailed.at(-1).code, wrongCode = String((Number(freshCode) + 1) % 1e6).padStart(6, '0');
      await assert.rejects(auth.registerPassword(pwReq(), 'fresh@x.test', 'pass1234', wrongCode), { status: 400 });
      const pwUser = await auth.registerPassword(pwReq(), 'Fresh@x.test', 'pass1234', freshCode);
      assert.equal(pwUser.email, 'fresh@x.test');
      assert.ok(pwUser.password_hash && pwUser.salt && pwUser.password_hash !== 'pass1234');
      assert.deepEqual(await auth.continueEmail(pwReq(), 'fresh@x.test'), { next: 'password' });
      assert.equal(mailed.length, mailedBefore + 2);  // password account does not send a code automatically
      await assert.rejects(auth.registerPassword(pwReq(), 'fresh@x.test', 'other999'), (e) => e.status === 409 && e.code === 'exists_password');
      await assert.rejects(auth.loginPassword(pwReq(), 'fresh@x.test', 'wrong123'), { status: 401 });
      await assert.rejects(auth.loginPassword(pwReq(), 'nobody@x.test', 'pass1234'), { status: 401 });
      await assert.rejects(auth.loginPassword(pwReq(), 's1@x.test', 'pass1234'), { status: 401 });
      assert.equal((await auth.loginPassword(pwReq(), 'FRESH@x.test', 'pass1234')).id, pwUser.id);
      const pwHeaders = {}, pwRes = { appendHeader: (k, v) => { (pwHeaders[k] ||= []).push(v); } };
      auth.startSession({ headers: {}, socket: {} }, pwRes, pwUser);
      const pwSid = pwHeaders['Set-Cookie'][0].match(/^sid=([^;]+)/)[1];
      const sessUser = auth.userOf({ headers: { cookie: `sid=${pwSid}` } });
      assert.equal(sessUser.has_password, 1);
      assert.equal('password_hash' in sessUser, false);
      assert.equal('salt' in sessUser, false);
      const expPw = authDb.exportUser(pwUser.id);
      assert.equal('password_hash' in expPw.user, false);
      assert.equal('salt' in expPw.user, false);
      for (let i = 0; i < 10; i++) await assert.rejects(auth.loginPassword(pwReq(`10.7.0.${i}`), 'fresh@x.test', 'wrong123'), { status: 401 });
      await assert.rejects(auth.loginPassword(pwReq('10.7.0.99'), 'fresh@x.test', 'pass1234'), { status: 429 });
      console.log('ok app: password accounts register, route email/code/password, hash with scrypt, and rate-limit logins');

      // Billing: events from any provider set the plan; an older event never undoes a newer one
      const { createBilling } = await import('./billing.mjs');
      const billing = createBilling({ db: authDb }), day = 864e5, t0 = Date.now();
      const ev = (status, at, periodEnd = t0 + 30 * day) => ({ provider: 'paddle', ref: 'sub_1', userId: s1.id, plan: 'plus', status, periodEnd, at });
      assert.deepEqual(billing.applyEvent(ev('active', t0)), { plan: 'plus', until: t0 + 30 * day });
      billing.applyEvent(ev('expired', t0 + 2000, t0 - 1));
      assert.equal(billing.applyEvent(ev('active', t0 + 1000)).plan, 'free');  // late duplicate of an older event
      assert.equal(authDb.getUserById(s1.id).plan, 'free');
      assert.deepEqual(billing.applyEvent({ ...ev('active', t0), userId: 'nobody' }), { ignored: 'no such student' });

      // Paddle: signed webhooks only; the server opens checkouts, changes plans and links to Paddle's portal
      const { createPaddle, verifyPaddleSignature } = await import('./billing-paddle.mjs');
      const { createHmac } = await import('node:crypto');
      const { Readable } = await import('node:stream');
      const paddleSign = (body, ts = Math.floor(Date.now() / 1000), key = 'whsec') => `ts=${ts};h1=${createHmac('sha256', key).update(`${ts}:${body}`).digest('hex')}`;
      assert.ok(verifyPaddleSignature(Buffer.from('{}'), paddleSign('{}'), 'whsec'));
      assert.ok(verifyPaddleSignature(Buffer.from('{}'), `${paddleSign('{}', undefined, 'old')};${paddleSign('{}').split(';')[1]}`, 'whsec'));  // secret rotation
      assert.ok(!verifyPaddleSignature(Buffer.from('{}'), paddleSign('{}', undefined, 'other'), 'whsec'));
      assert.ok(!verifyPaddleSignature(Buffer.from('{}'), paddleSign('{}', Math.floor(Date.now() / 1000) - 3600), 'whsec'));
      assert.ok(!verifyPaddleSignature(Buffer.from('{"x":1}'), paddleSign('{}'), 'whsec'));
      const calls = [];
      const paddleFetch = async (u, o) => {
        calls.push([o.method, u.replace('https://sandbox-api.paddle.com', ''), o.body && JSON.parse(o.body)]);
        const data = u.endsWith('/transactions') ? { id: 'txn_1' } : o.method === 'GET' ? { customer_id: 'ctm_1' } : { urls: { general: { overview: 'https://portal.test/x' } } };
        return { ok: true, json: async () => ({ data }) };
      };
      const paddle = createPaddle({ secret: 'whsec', apiKey: 'k', clientToken: 'ct', prices: 'pri_p:plus,pri_q:pro', fetch: paddleFetch });
      const s2 = authDb.createUser({ id: 'u-paddle', email: 'pay@x.test', name: 'Pay' });
      const hook = (event_type, status, price = 'pri_p', userId = s2.id, at = new Date().toISOString()) => {
        const body = JSON.stringify({ event_type, occurred_at: at, data: { id: 'sub_9', status, custom_data: { userId }, items: [{ price: { id: price } }], current_billing_period: { ends_at: new Date(t0 + 30 * day).toISOString() } } });
        return Object.assign(Readable.from([Buffer.from(body)]), { headers: { 'paddle-signature': paddleSign(body) } });
      };
      const at = '2026-12-01T10:00:00.000Z';
      assert.deepEqual(await paddle.parseWebhook(hook('subscription.created', 'active', 'pri_p', s2.id, at)),
        [{ ref: 'sub_9', userId: s2.id, plan: 'plus', status: 'active', periodEnd: new Date(new Date(t0 + 30 * day).toISOString()).getTime(), at: Date.parse(at) }]);
      assert.equal((await paddle.parseWebhook(hook('subscription.paused', 'paused', 'pri_q')))[0].status, 'expired');
      assert.deepEqual(await paddle.parseWebhook(hook('transaction.completed', 'completed')), []);
      await assert.rejects(paddle.parseWebhook(hook('subscription.updated', 'active', 'pri_unknown')), /no known price/);
      const forged = hook('subscription.created', 'active'); forged.headers['paddle-signature'] = paddleSign('{}');
      await assert.rejects(paddle.parseWebhook(forged), (e) => e.status === 401);

      const shop = createBilling({ db: authDb, adapters: { paddle } });
      assert.equal(shop.web, 'paddle');
      const opened = await shop.checkout(s2, 'plus');
      assert.equal(opened.transactionId, 'txn_1');
      assert.deepEqual(calls.at(-1), ['POST', '/transactions', { items: [{ price_id: 'pri_p', quantity: 1 }], custom_data: { userId: s2.id } }]);
      for (const e of await paddle.parseWebhook(hook('subscription.created', 'active'))) shop.applyEvent({ ...e, provider: 'paddle' });
      assert.equal(authDb.getUserById(s2.id).plan, 'plus');
      await assert.rejects(shop.checkout(s2, 'plus'), (e) => e.status === 409);
      assert.deepEqual(await shop.checkout(s2, 'pro'), { changed: true });
      assert.deepEqual(calls.at(-1), ['PATCH', '/subscriptions/sub_9', { items: [{ price_id: 'pri_q', quantity: 1 }], proration_billing_mode: 'prorated_immediately' }]);
      assert.deepEqual(await shop.manage(s2), { url: 'https://portal.test/x' });
      assert.deepEqual(calls.at(-1), ['POST', '/customers/ctm_1/portal-sessions', { subscription_ids: ['sub_9'] }]);
      await assert.rejects(shop.checkout(s2, 'free'), (e) => e.status === 400);
      // a plan bought in an app store is changed there, never doubled on the web
      const s3 = authDb.createUser({ id: 'u-store', email: 'store@x.test', name: 'Store' });
      shop.applyEvent({ provider: 'apple', ref: 'otx_1', userId: s3.id, plan: 'pro', status: 'active', periodEnd: t0 + 30 * day, at: t0 });
      await assert.rejects(shop.checkout(s3, 'plus'), /store where you subscribed/);
      await assert.rejects(shop.manage(s3), /store where you subscribed/);
      // RevenueCat: the phone apps' store subscriptions, signed, reported under the store's own name
      const { createRevenueCat, verifyRevenueCatSignature } = await import('./billing-revenuecat.mjs');
      const rcSign = (body, t = Math.floor(Date.now() / 1000), key = 'rcsec') => `t=${t},v1=${createHmac('sha256', key).update(`${t}.${body}`).digest('hex')}`;
      assert.ok(verifyRevenueCatSignature(Buffer.from('{}'), rcSign('{}'), 'rcsec'));
      assert.ok(!verifyRevenueCatSignature(Buffer.from('{}'), rcSign('{}', undefined, 'x'), 'rcsec'));
      assert.ok(!verifyRevenueCatSignature(Buffer.from('{}'), rcSign('{}', Math.floor(Date.now() / 1000) - 3600), 'rcsec'));
      const rc = createRevenueCat({ secret: 'rcsec' });
      const rcHook = (event) => { const body = JSON.stringify({ api_version: '1.0', event });
        return Object.assign(Readable.from([Buffer.from(body)]), { headers: { 'x-revenuecat-webhook-signature': rcSign(body) } }); };
      const s4 = authDb.createUser({ id: 'u-rc', email: 'rc@x.test', name: 'Rc' });
      const rcEv = (type, extra = {}) => ({ type, app_user_id: s4.id, store: 'PLAY_STORE', entitlement_ids: ['pro'], original_transaction_id: 'GPA.1',
        expiration_at_ms: t0 + 30 * day, event_timestamp_ms: t0, period_type: 'NORMAL', ...extra });
      const rcApply = async (ev) => { for (const e of await rc.parseWebhook(rcHook(ev))) shop.applyEvent({ provider: 'revenuecat', ...e }); return authDb.getUserById(s4.id).plan; };
      assert.deepEqual(await rc.parseWebhook(rcHook(rcEv('INITIAL_PURCHASE'))),
        [{ provider: 'google', ref: 'GPA.1', userId: s4.id, plan: 'pro', status: 'active', periodEnd: t0 + 30 * day, at: t0 }]);
      assert.equal(await rcApply(rcEv('INITIAL_PURCHASE')), 'pro');
      assert.equal(await rcApply(rcEv('CANCELLATION', { cancel_reason: 'UNSUBSCRIBE', event_timestamp_ms: t0 + 1 })), 'pro');  // kept until it expires
      assert.equal((await rc.parseWebhook(rcHook(rcEv('BILLING_ISSUE', { grace_period_expiration_at_ms: t0 + 3 * day }))))[0].periodEnd, t0 + 3 * day);
      assert.equal((await rc.parseWebhook(rcHook(rcEv('INITIAL_PURCHASE', { period_type: 'TRIAL', store: 'APP_STORE' }))))[0].provider, 'apple');
      assert.deepEqual(await rc.parseWebhook(rcHook(rcEv('TEST'))), []);
      assert.deepEqual(await rc.parseWebhook(rcHook(rcEv('INITIAL_PURCHASE', { app_user_id: '$RCAnonymousID:abc' }))), []);
      await assert.rejects(rc.parseWebhook(rcHook(rcEv('RENEWAL', { entitlement_ids: null }))), /entitlement/);
      await assert.rejects(shop.checkout(authDb.getUserById(s4.id), 'plus'), /store where you subscribed/);  // no second plan on the web
      assert.equal(await rcApply(rcEv('CANCELLATION', { cancel_reason: 'CUSTOMER_SUPPORT', event_timestamp_ms: t0 + 2 })), 'free');  // refunded
      const forgedRc = rcHook(rcEv('INITIAL_PURCHASE')); forgedRc.headers['x-revenuecat-webhook-signature'] = rcSign('{}');
      await assert.rejects(rc.parseWebhook(forgedRc), (e) => e.status === 401);
      const { accountSummary } = await import('./entitlements.mjs');
      assert.deepEqual(accountSummary(authDb, authDb.getUserById(s3.id), { checkout: 'paddle' }).subscription, { provider: 'apple', status: 'active' });
      assert.deepEqual(accountSummary(authDb, authDb.getUserById(s3.id), { storeKeys: { ios: 'appl_pub' } }).storeKeys, { ios: 'appl_pub' });  // public RevenueCat keys reach the app

      // Deleting a student removes every row of theirs, wherever it is kept; the owner cannot be deleted
      authDb.recordUsage({ userId: s1.id, kind: 'lesson', usd: 0.01 });
      assert.ok(authDb.userTables().some((t) => t.name === 'subscriptions'));
      assert.equal(authDb.exportUser(s1.id).subscriptions.length, 1);
      authDb.deleteUser(s1.id);
      assert.equal(authDb.getUserById(s1.id), null);
      for (const t of authDb.userTables()) assert.equal(authDb.db.prepare(`SELECT COUNT(*) AS n FROM ${t.name} WHERE ${t.col} = ?`).get(s1.id).n, 0, t.name);
      assert.throws(() => authDb.deleteUser('owner'), /owner/);
      authDb.close();

      // Sign-in codes by Cloudflare Email Service: refused without its settings, one POST per code
      const { createMailer } = await import('./mail.mjs');
      assert.throws(() => createMailer({ mode: 'cloudflare', env: {} }), /CF_ACCOUNT_ID/);
      const realFetch = globalThis.fetch, sent = [];
      globalThis.fetch = async (u, o) => { sent.push([u, JSON.parse(o.body)]); return { ok: sent.length === 1, text: async () => 'nope' }; };
      try {
        const cf = createMailer({ mode: 'cloudflare', from: 'codes@ex.test', env: { CF_ACCOUNT_ID: 'acc', CF_EMAIL_TOKEN: 'tok' } });
        await cf.sendCode('s@x.test', '123456');
        assert.equal(sent[0][0], 'https://api.cloudflare.com/client/v4/accounts/acc/email/sending/send');
        assert.match(sent[0][1].text, /123456/);
        await assert.rejects(cf.sendCode('s@x.test', '654321'), { status: 502 });
      } finally { globalThis.fetch = realFetch; }
    }

    // The server's daily dollar cap stops new AI work for students across lesson, narrate, video and tutor; a shared
    // lesson that costs nothing still opens, and the owner is never stopped
    const { quotaCheck } = await import('./entitlements.mjs');
    const capDb = openAppDb(join(v2Data, 'cap-test.sqlite'), { dailyUsdCap: 0.01 });
    capDb.recordUsage({ userId: 'u0', kind: 'lesson', usd: 0.02 });
    const student = { id: 'u1', role: 'student', plan: 'pro' };
    for (const kind of ['lesson', 'narrate', 'video', 'tutor', 'quiz']) assert.equal(quotaCheck(capDb, student, kind).status, 503);
    assert.equal(quotaCheck(capDb, student, 'lesson', { cached: true }).ok, true);
    assert.equal(quotaCheck(capDb, { id: 'owner', role: 'owner', plan: 'owner' }, 'lesson').ok, true);
    capDb.close();

    // Entitlements: a paid plan lasts until its period ends, the best paid-up subscription wins, a dollar cap backs the counts
    {
      const { planOf, grantOf, normalizeEvent, allows, PLANS } = await import('./entitlements.mjs');
      const now = Date.now(), day = 864e5;
      assert.equal(planOf({ id: 'u', plan: 'pro', plan_until: now + day }).id, 'pro');
      assert.equal(planOf({ id: 'u', plan: 'pro', plan_until: now - 1 }).id, 'free');
      assert.equal(planOf({ id: 'u', plan: 'pro' }).id, 'free');
      assert.equal(planOf({ id: 'u', plan: 'owner' }).id, 'free');
      assert.equal(planOf({ id: 'owner', role: 'owner' }).id, 'owner');
      assert.deepEqual(grantOf([
        { plan: 'plus', status: 'active', periodEnd: now + 30 * day },
        { plan: 'pro', status: 'canceled', periodEnd: now + 30 * day },
        { plan: 'pro', status: 'past_due', periodEnd: now + 3 * day, provider: 'paddle', ref: 'sub_2' },
        { plan: 'pro', status: 'active', periodEnd: now - day },
      ], now), { plan: 'pro', until: now + 3 * day, provider: 'paddle', ref: 'sub_2', status: 'past_due' });
      assert.deepEqual(grantOf([], now), { plan: 'free', until: null });
      assert.throws(() => normalizeEvent({ provider: 'paddle', ref: 's1', userId: 'u', plan: 'owner', status: 'active' }), /unknown plan/);
      assert.throws(() => normalizeEvent({ provider: 'paddle', ref: 's1', userId: 'u', plan: 'pro', status: 'paid' }), /unknown status/);
      assert.equal(normalizeEvent({ provider: 'paddle', ref: 's1', userId: 'u', plan: 'pro', status: 'active', periodEnd: '5' }).periodEnd, 5);
      const quiet = { lessonsMonth: 0, videosMonth: 0, tutorDay: 0, usdMonth: 0 };
      assert.equal(allows(PLANS.free, quiet, 'lesson').ok, true);
      const spent = allows(PLANS.free, { ...quiet, usdMonth: PLANS.free.monthlyUsd }, 'tutor');
      assert.equal(spent.status, 402);
      assert.equal(spent.upgrade, true);
      assert.equal(allows(PLANS.free, { ...quiet, usdMonth: PLANS.free.monthlyUsd }, 'quiz').status, 402);
      assert.equal(allows(PLANS.free, { ...quiet, tutorDay: PLANS.free.dailyTutorTurns }, 'quiz').ok, true);
      assert.equal(allows(PLANS.pro, { ...quiet, lessonsMonth: PLANS.pro.monthlyLessons }, 'lesson').upgrade, false);
    }

    // M1: corrupt tutor session JSON releases tutorBusy instead of wedging in 409
    const bobTutorDir = join(v2Data, 'jobs', bobJobId, 'tutor');
    mkdirSync(bobTutorDir, { recursive: true });
    writeFileSync(join(bobTutorDir, 'q01.json'), '{corrupt json');
    const badTutor1 = await callAs(bobCk2, `/api/tutor/${bobJobId}/q01-quick`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'hi', screen: 'B1' }),
    });
    assert.equal(badTutor1.status, 500);
    const badTutor2 = await callAs(bobCk2, `/api/tutor/${bobJobId}/q01-quick`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'hi again', screen: 'B1' }),
    });
    assert.equal(badTutor2.status, 500); // NOT 409: tutorBusy was cleanly released!

    console.log('ok audit: CSP, M1 tutorBusy, M2 no plan switch, M4/M10/C5 dailyCap, M7 trustProxy, M8 ext validation, H2 full deletion, C4 bank dedup, P7 resume table');

    // ── Platform upgrades: $0 pickCourse fast-path, multi-STEM Mistake Radar, lecture notes extraction, persistent study plan, standalone exam/diagnostic, course cheatsheet, owner metrics ─
    {
      const { pickCourse } = await import('../engine/ai/course.mjs');
      const { extractQuestions } = await import('../engine/ai/extract.mjs');
      const { classifyMistake } = await import('./learner.mjs');

      // $0.00 deterministic course matching (zero LLM calls even with nonexistent replay model)
      const matched = await pickCourse({
        name: 'KIM101E Week 6 Slides.pdf', subject: 'Chemistry', topics: [{ title: 'Calorimetry' }],
        courses: [{ id: 'c-chem', name: 'KIM101E · General Chemistry' }, { id: 'c-calc', name: 'MAT103E · Calculus I' }],
        llm: 'replay:/nonexistent-must-not-call',
      });
      assert.equal(matched.course?.id, 'c-chem');
      assert.equal(matched.direct, true);
      assert.equal(matched.usage, null);

      // Multi-STEM Mistake Radar rules (Calculus, Physics, Linear Algebra, Circuits, Probability, Chemistry)
      assert.equal(classifyMistake('Forgot the chain rule inner derivative'), 'Calculus / Differentiation & Integration');
      assert.equal(classifyMistake('Mixed up sin and cos when resolving vector components'), 'Vector / Trig / Components');
      assert.equal(classifyMistake('Computed the wrong determinant for the 2x2 matrix'), 'Algebra / Rearranging');
      assert.equal(classifyMistake('Used series instead of parallel resistor in Ohm law'), 'Circuits / Kirchhoff / Resistance');
      assert.equal(classifyMistake('Confused independent and conditional probability'), 'Probability / Statistics');
      assert.equal(classifyMistake('Forgot to convert Celsius to Kelvin'), 'Unit Conversion');

      // Lecture notes + syllabus extraction via replay fixture
      const notesReplay = join(v2Data, 'notes-replay');
      mkdirSync(notesReplay, { recursive: true });
      writeFileSync(join(notesReplay, 'extract-1.txt'), [
        JSON.stringify({
          is_study_question: true, material_type: 'notes', title: 'Week 4 · Chain Rule & Implicit Differentiation', subject: 'Calculus',
          summary: 'Composite derivatives and implicit curves.',
          formulas: ['$\\frac{d}{dx}f(g(x)) = f\'(g(x))g\'(x)$'], traps: ['Dropping the inner derivative $g\'(x)$'],
          exams: [{ kind: 'midterm', title: 'Midterm 1', date: '2099-11-10' }],
        }),
        JSON.stringify({ id: 't01', type: 'topic', title: 'The Chain Rule', summary: 'Differentiating nested functions.', knows: 'Power and trig derivatives', concepts: ['chain rule'], depth: 'standard' }),
      ].join('\n'));
      const extNotes = await extractQuestions({ text: 'Lecture 4 Chain Rule Notes', llm: `replay:${notesReplay}` });
      assert.equal(extNotes.kind, 'notes');
      assert.equal(extNotes.topics.length, 1);
      assert.equal(extNotes.formulas.length, 1);
      assert.equal(extNotes.traps.length, 1);
      assert.equal(extNotes.exams[0].date, '2099-11-10');

      // Persistent Study Plan CRUD + $0.00 auto-plan generator + cross-user isolation
      const addedStep = await callAs(aliceCk, `/api/memory/courses/${thermo.id}/plan`, json('POST', { title: 'Memorize 1st Law signs', kind: 'notes', targetDate: '2099-12-10' }));
      assert.equal(addedStep.status, 201);
      const stepId = (await addedStep.json()).item.id;
      assert.equal((await callAs(bobCk2, `/api/memory/plan/${stepId}`, json('PATCH', { done: true }))).status, 404);
      assert.equal((await (await callAs(aliceCk, `/api/memory/plan/${stepId}`, json('PATCH', { done: true }))).json()).item.done, true);
      const genPlan = await callAs(aliceCk, `/api/memory/courses/${thermo.id}/plan/generate`, json('POST', {}));
      assert.equal(genPlan.status, 200);
      const genBody = await genPlan.json();
      assert.ok(genBody.items.length >= 2 && genBody.items.some((x) => x.id === stepId && x.done)); // kept completed step
      const allPlansRes = await (await callAs(aliceCk, '/api/memory/plans')).json();
      assert.ok(allPlansRes.items.filter((x) => x.courseId === thermo.id).length >= 2);

      // Standalone Timed Mock Exam (verified via Python + saves templates to $0.00 question_bank) + Post-Mortem report + 2nd round $0.00 bank hit
      // The model's two templates, and two independent solves that agree with them for the numbers shown first.
      const gas = { text: 'A {{n}} mol sample of ideal gas at {{T}} K occupies 2.00 L. Find P in atm (R = 0.08206 L atm/(mol K)).', given: { n: [1, 4, 1], T: [250, 350, 1] },
        python: 'p = fact("P", n * 0.08206 * T / 2.0, "atm")\nmistake("forgot_V", n * 0.08206 * T, "forgot to divide by the volume")\nanswer(p, unit="atm")',
        steps: ['P = nRT/V = {{n}} × 0.08206 × {{T}} ÷ 2.00 = {{P}} atm.'], concepts: ['ideal gas law'] };
      const molar = { text: 'Find the volume in L of {{n}} mol ideal gas at 273 K and 1.00 atm (R = 0.08206 L atm/(mol K)).', given: { n: [1, 4, 0.1] },
        python: 'v = fact("V", n * 0.08206 * 273.0, "L")\nmistake("div_R", n / 0.08206, "divided by R instead of multiplying")\nanswer(v, unit="L")',
        steps: ['V = nRT/P = {{n}} × 0.08206 × 273 ÷ 1.00 = {{V}} L.'], concepts: ['ideal gas law'] };
      writeFileSync(join(tplDir, 'exam-1.txt'), `${JSON.stringify(gas)}\n${JSON.stringify(molar)}`);
      const first = async (t) => (await instantiate(readTemplate(t).template, { seed: templateSeed(readTemplate(t).template) })).values;
      const g = await first(gas), m = await first(molar);
      writeFileSync(join(tplDir, 'verify-1.txt'), JSON.stringify({ python: `answer(${g.n} * 0.08206 * ${g.T} / 2.0, unit="atm")` }));
      writeFileSync(join(tplDir, 'verify-2.txt'), JSON.stringify({ python: `answer(${m.n} * 0.08206 * 273 / 1.0, unit="L")` }));
      const aliceChem = (await (await callAs(aliceCk, '/api/memory/courses', json('POST', { name: 'Ideal Gas Lab', exam: '2099-12-20' }))).json()).course;
      const examRoundRes = await callAs(aliceCk, '/api/practice/round', json('POST', { mode: 'exam', courseId: aliceChem.id, concepts: ['ideal gas law'], count: 2, level: 1 }));
      assert.equal(examRoundRes.status, 200);
      const examRound = await examRoundRes.json();
      assert.ok(examRound.round && examRound.mode === 'exam' && examRound.durationSec > 0 && examRound.questions.length === 2);
      const submitRes = await callAs(aliceCk, '/api/practice/submit', json('POST', { round: examRound.round, answers: { [examRound.questions[0].id]: 'B' }, elapsedSec: 45 }));
      assert.equal(submitRes.status, 200);
      const report = await submitRes.json();
      assert.equal(report.total, 2);
      assert.equal(report.score, 0);
      assert.ok(Array.isArray(report.conceptBreakdown) && report.conceptBreakdown.length >= 1);
      assert.ok(Array.isArray(report.teachGaps) && report.teachGaps.length >= 1);
      // Second standalone exam round on same concept hits $0.00 question_bank (no exam-2.txt exists!)
      const examRound2Res = await callAs(aliceCk, '/api/practice/round', json('POST', { mode: 'exam', courseId: aliceChem.id, concepts: ['ideal gas law'], count: 2, level: 1 }));
      assert.equal(examRound2Res.status, 200);
      const examRound2 = await examRound2Res.json();
      assert.equal(examRound2.fromBank, true);
      assert.equal(examRound2.questions.length, 2);
      // A streamed practice round: its id comes with the first question, each question as it passes, then the totals;
      // the first question can be answered before the round is done.
      const streamed = await callAs(aliceCk, '/api/practice/round', json('POST', { mode: 'drill', topic: 'Ideal gas', concepts: ['ideal gas law'], count: 2, level: 1, stream: true }));
      const evs = (await streamed.text()).trim().split('\n').map((l) => JSON.parse(l));
      assert.deepEqual(evs.map((e) => e.type), ['round', 'question', 'question', 'done']);
      assert.deepEqual(Object.keys(evs[1].question), ['id', 'text', 'options', 'unit', 'hintsLeft', 'hasTwin', 'concepts']); // no answer, no mistakes, no templateId
      assert.equal(evs[1].question.hasTwin, true);
      const firstAnswer = await callAs(aliceCk, '/api/practice/answer', json('POST', { round: evs[0].round, id: evs[1].question.id, reveal: true }));
      assert.equal(firstAnswer.status, 200);
      assert.ok((await firstAnswer.json()).answer);

      // Progressive hint ladder on a multi-step question & outcome penalty (1.0 clean, 0.7 hinted, 0.6 second try)
      const multi = { id: 'mh', text: 'Find moles.', options: [], unit: 'mol', templateId: 'tid1',
        steps: ['Step 1: molar mass is 18.02 g/mol.', 'Step 2: divide mass by 18.02.', 'Answer: 2 mol.'],
        answer: { value: 2, unit: 'mol' }, explain: 'Step 1\nStep 2\nAnswer: 2 mol.' };
      assert.deepEqual(Object.keys(clientQuestion(multi)), ['id', 'text', 'options', 'unit', 'hintsLeft', 'hasTwin']);
      assert.equal(clientQuestion(multi).hintsLeft, 2);
      assert.equal(clientQuestion(multi).hasTwin, true);
      const h1 = gradeQuizAnswer(multi, { hint: true });
      assert.deepEqual([h1.isHint, h1.done, h1.reply.hint, h1.reply.hintsLeft, multi.tries], [true, false, 'Step 1: molar mass is 18.02 g/mol.', 1, undefined]);
      const h2 = gradeQuizAnswer(multi, { hint: true });
      assert.deepEqual([h2.reply.hint, h2.reply.hintsLeft], ['Step 2: divide mass by 18.02.', 0]);
      const h3 = gradeQuizAnswer(multi, { hint: true });
      assert.deepEqual([h3.reply.hint, h3.reply.hintsLeft], [null, 0]); // never leaks final step
      // 1-step question masks final answer when hinted (including earlier =, MC with =, repeats, TeX scientific notation)
      const oneStep = { id: 'os', text: 'Heat?', options: [], unit: 'kJ',
        steps: ['q = C × ΔT = 2 kJ/K × 10 K = 20 kJ.'], answer: { value: 20, unit: 'kJ' }, explain: 'q = 20 kJ.' };
      const oh = gradeQuizAnswer(oneStep, { hint: true });
      assert.equal(oh.reply.hintsLeft, 0);
      assert.ok(!oh.reply.hint.includes('20'), `single-step hint leaked answer: ${oh.reply.hint}`);
      assert.ok(oh.reply.hint.includes('___'));
      const oneStepCases = [
        { q: { id: 'os2', options: [], unit: 'kJ', steps: ['Since m = 10 g, the heat released is 20 kJ.'], answer: { value: 20, unit: 'kJ' } }, bad: ['20'] },
        { q: { id: 'os3', options: ['NaCl', 'HCl', 'KOH'], unit: '', steps: ['Since Ka = 1.8e-5, the limiting reagent is HCl.'], answer: { option: 'B' } }, bad: ['HCl'] },
        { q: { id: 'os4', options: [], unit: 'kJ', steps: ['q = 20 kJ, so the heat released is 20 kJ.'], answer: { value: 20, unit: 'kJ' } }, bad: ['20'] },
        { q: { id: 'os5', options: ['NaCl', 'HCl', 'KOH'], unit: '', steps: ['HCl reacts completely; HCl is the limiting reagent.'], answer: { option: 'B' } }, bad: ['HCl'] },
        { q: { id: 'os6', options: [], unit: 'J', steps: ['$E = mc^2 = 3.0 \\times 10^{8}$ J'], answer: { value: 3e8, unit: 'J' } }, bad: ['3.0', '10^{8}'] },
        { q: { id: 'os7', options: [], unit: 'M', steps: ['Using Ka = 1.8e-5, we get 1.8e-5 M.'], answer: { value: 1.8e-5, unit: 'M' } }, bad: ['1.8e-5'] },
      ];
      for (const { q: oq, bad } of oneStepCases) {
        const res = gradeQuizAnswer(oq, { hint: true }).reply.hint;
        assert.ok(res.includes('___'), `expected mask in: ${res}`);
        for (const b of bad) assert.ok(!res.includes(b), `single-step hint leaked ${b}: ${res}`);
      }

      // Twin endpoints: scoped strictly to user.id, $0 LLM calls, fresh variant from templateId
      const bobTwinDenied = await callAs(bobCk2, '/api/practice/twin', json('POST', { round: evs[0].round, id: evs[1].question.id }));
      assert.equal(bobTwinDenied.status, 404);
      const pracTwinRes = await callAs(aliceCk, '/api/practice/twin', json('POST', { round: evs[0].round, id: evs[1].question.id }));
      assert.equal(pracTwinRes.status, 200);
      const pracTwin = await pracTwinRes.json();
      assert.equal(pracTwin.round, evs[0].round);
      assert.deepEqual(Object.keys(pracTwin.question), ['id', 'text', 'options', 'unit', 'hintsLeft', 'hasTwin', 'concepts']);
      assert.equal(pracTwin.question.hasTwin, true);
      assert.notEqual(pracTwin.question.id, evs[1].question.id);
      assert.notEqual(pracTwin.question.text, evs[1].question.text);

      // writeRound keeps extra passing templates beyond n; generateQuizSet saves them and attaches templateId
      const extraDir = mkdtempSync(join(tmpdir(), 'quiz-extra-'));
      try {
        const g1 = { ...gas, text: 'Extra gas A: {{n}} mol at {{T}} K in 2.00 L. Find P (R = 0.08206).' };
        const g2 = { ...gas, text: 'Extra gas B: {{n}} mol at {{T}} K in 2.00 L. Find P (R = 0.08206).' };
        const f1 = await first(g1), f2 = await first(g2);
        writeFileSync(join(extraDir, 'quiz-1.txt'), `${JSON.stringify(g1)}\n${JSON.stringify(g2)}`);
        writeFileSync(join(extraDir, 'verify-1.txt'), JSON.stringify({ python: `answer(${f1.n} * 0.08206 * ${f1.T} / 2.0, unit="atm")` }));
        writeFileSync(join(extraDir, 'verify-2.txt'), JSON.stringify({ python: `answer(${f2.n} * 0.08206 * ${f2.T} / 2.0, unit="atm")` }));
        const wr = await writeRound({ request: 'TOPIC: gas', llm: `replay:${extraDir}`, n: 1, stage: 'quiz', log: () => {} });
        assert.equal(wr.questions.length, 1);
        await wr.spareDone;
        assert.equal(wr.templates.length, 2); // extra passing template kept in background!
        // partialBank: 1 unique banked template (given: {}) reused + 2 generated (instead of 3 fresh LLM templates)
        const pbDb = openAppDb(join(extraDir, 'pb.sqlite'));
        const fixedTpl = readTemplate({ ...sticks, concepts: ['pb gas'] }).template;
        const fixedId = pbDb.putQuestionTemplate({ sourceKey: 'pb/1', concepts: ['pb gas'], level: 1, kind: 'open', template: { ...fixedTpl, v: 2, options: [] } });
        const pbReplay = mkdtempSync(join(tmpdir(), 'quiz-pb-'));
        try {
          const g1b = { ...g1, concepts: ['pb gas'] }, g2b = { ...g2, concepts: ['pb gas'] };
          const f1b = await first(g1b), f2b = await first(g2b);
          writeFileSync(join(pbReplay, 'quiz-1.txt'), `${JSON.stringify(g1b)}\n${JSON.stringify(g2b)}`);
          writeFileSync(join(pbReplay, 'verify-1.txt'), JSON.stringify({ python: `answer(${f1b.n} * 0.08206 * ${f1b.T} / 2.0, unit="atm")` }));
          writeFileSync(join(pbReplay, 'verify-2.txt'), JSON.stringify({ python: `answer(${f2b.n} * 0.08206 * ${f2b.T} / 2.0, unit="atm")` }));
          const pbLogs = [];
          const pbSet = await generateQuizSet({ db: pbDb, userId: 'u', sourceKey: 'pb/1', concepts: ['pb gas'], topic: 'gas', llm: `replay:${pbReplay}`, level: 1, n: 3, partialBank: true, log: (m) => pbLogs.push(m) });
          assert.equal(pbSet.questions.length, 3, pbLogs.join('\n'));
          assert.equal(pbSet.fromBank, false);
          assert.equal(pbSet.questions[0].templateId, fixedId); // reused the 1 banked question
          assert.ok(pbSet.questions.every((x) => Boolean(x.templateId)));
          assert.equal(pbDb.findQuestionTemplates({ concepts: ['pb gas'], level: 1 }).length, 3);
          // partialBank: true with min: 1 returns fromBank: true without invoking the LLM
          const pbMin1 = await generateQuizSet({ db: pbDb, userId: 'u2', sourceKey: 'pb/1', concepts: ['pb gas'], topic: 'gas', llm: 'replay:/nonexistent-should-not-run', level: 1, n: 3, min: 1, partialBank: true, log: () => {} });
          assert.equal(pbMin1.fromBank, true);
          assert.ok(pbMin1.questions.length >= 1);
          assert.equal(pbMin1.usage.cost, 0);
          // Adaptive scaffolding in makeTwin: MC miss -> open; 2 open misses -> MC (both q.result and q.final)
          const tplWithMistakes = { text: 'Moles in {{mass}} g water? (H=1.008, O=16.00)', given: { mass: [20, 80, 1] },
            python: "m=2*1.008+16.0\nans=mass/m\nmistake('one_h',mass/17.008,'used one H')\nmistake('flip',m/mass,'flipped ratio')\nanswer(ans,unit='mol')",
            steps: ['M = 18.016 g/mol.', 'n = {{mass}}/18.016 = {{ans}} mol.'], concepts: ['scaffolding'] };
          const sId = pbDb.putQuestionTemplate({ sourceKey: 'sc/1', concepts: ['scaffolding'], level: 1, kind: 'mc', template: { ...readTemplate(tplWithMistakes).template, v: 2 } });
          const mcMissed = { templateId: sId, text: 'old', options: ['A', 'B', 'C'], result: { correct: false }, tries: 1 };
          const openTwin = await makeTwin(pbDb, mcMissed);
          assert.equal(openTwin.options.length, 0);
          const openMissed2 = { templateId: sId, text: 'old', options: [], result: { correct: false }, tries: 2 };
          const mcTwin = await makeTwin(pbDb, openMissed2);
          assert.ok(mcTwin.options.length >= 2);
          const mcMissedFinal = { templateId: sId, text: 'old', options: ['A', 'B', 'C'], final: { correct: false }, tries: 1 };
          assert.equal((await makeTwin(pbDb, mcMissedFinal)).options.length, 0);
          const openMissedFinal = { templateId: sId, text: 'old', options: [], final: { correct: false }, tries: 2 };
          assert.ok((await makeTwin(pbDb, openMissedFinal)).options.length >= 2);
          // Invalid kind and malformed templates return null instead of throwing
          assert.equal(await makeTwin(pbDb, mcMissed, { kind: 'bogus' }), null);
          const noPyId = pbDb.putQuestionTemplate({ sourceKey: 'sc/bad1', concepts: ['scaffolding'], level: 1, kind: 'open', template: { v: 2, text: 'bad', given: {} } });
          assert.equal(await makeTwin(pbDb, { templateId: noPyId, text: 'bad', options: [] }), null);
          const badPyId = pbDb.putQuestionTemplate({ sourceKey: 'sc/bad2', concepts: ['scaffolding'], level: 1, kind: 'open', template: { v: 2, text: 'bad', given: {}, python: 'raise RuntimeError("boom")' } });
          assert.equal(await makeTwin(pbDb, { templateId: badPyId, text: 'bad', options: [] }), null);
          rmSync(pbReplay, { recursive: true, force: true });
        } finally { pbDb.close(); }
      } finally { rmSync(extraDir, { recursive: true, force: true }); }

      // Outcome penalty when hintsUsed > 0 recorded in learner model
      const hintLearnDir = mkdtempSync(join(tmpdir(), 'hint-learn-'));
      try {
        const hlDb = openAppDb(join(hintLearnDir, 'app.sqlite'));
        const hlLearn = createLearning({ data: hintLearnDir, user: 'u1', jobs: {}, context: () => null, llm: 'fake', db: hlDb, log: () => {} });
        const hlRound = { id: 'hr1', at: Date.now(), mode: 'drill', concepts: ['stoich'], questions: [
          { id: 'qclean', text: 'Q1', options: [], unit: 'mol', concepts: ['stoich-clean'], steps: ['s1', 's2'], answer: { value: 2, unit: 'mol' }, explain: 's1\ns2\nAnswer: 2 mol.' },
          { id: 'qhint', text: 'Q2', options: [], unit: 'mol', concepts: ['stoich-hint'], steps: ['s1', 's2'], answer: { value: 2, unit: 'mol' }, explain: 's1\ns2\nAnswer: 2 mol.' },
          { id: 'qtwo', text: 'Q3', options: [], unit: 'mol', concepts: ['stoich-two'], steps: ['s1', 's2'], answer: { value: 2, unit: 'mol' }, explain: 's1\ns2\nAnswer: 2 mol.' },
        ] };
        const hlStore = openLearner(hlDb.db);
        hlStore.saveRound('u1', hlRound, 'served');
        const callHl = async (path, body) => {
          let code, payload;
          await hlLearn.route({ method: 'POST', headers: { 'content-type': 'application/json' }, async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); } },
            { statusCode: 200, setHeader() {}, writeHead(c) { code = c; }, end(b) { payload = JSON.parse(b); } }, new URL(`http://x${path}`), 'u1');
          return { code, payload };
        };
        const rClean = await callHl('/api/practice/answer', { round: 'hr1', id: 'qclean', reply: '2' });
        await callHl('/api/practice/answer', { round: 'hr1', id: 'qhint', hint: true });
        const rHint = await callHl('/api/practice/answer', { round: 'hr1', id: 'qhint', reply: '2' });
        await callHl('/api/practice/answer', { round: 'hr1', id: 'qtwo', reply: '99' });
        const rTwo = await callHl('/api/practice/answer', { round: 'hr1', id: 'qtwo', reply: '2' });
        assert.ok(rClean.payload.mastery[0].after > rHint.payload.mastery[0].after);
        assert.ok(rHint.payload.mastery[0].after > rTwo.payload.mastery[0].after);
        const hintEv = hlDb.db.prepare("SELECT data FROM events WHERE user = 'u1' AND ref = 'hr1/qhint'").get();
        assert.equal(JSON.parse(hintEv.data).hintsUsed, 1);
        // End-to-end /api/practice/twin uses q.final.correct for adaptive MC <-> open scaffolding
        const scTpl = readTemplate({ text: 'Moles in {{mass}} g water? (H=1.008, O=16.00)', given: { mass: [20, 80, 1] },
          python: "m=2*1.008+16.0\nans=mass/m\nmistake('one_h',mass/17.008,'used one H')\nmistake('flip',m/mass,'flipped ratio')\nanswer(ans,unit='mol')",
          steps: ['M = 18.016 g/mol.', 'n = {{mass}}/18.016 = {{ans}} mol.'], concepts: ['stoich'] }).template;
        const scId = hlDb.putQuestionTemplate({ sourceKey: 'hl/1', concepts: ['stoich'], level: 1, kind: 'mc', template: { ...scTpl, v: 2 } });
        hlStore.saveRound('u1', { id: 'hr2', at: Date.now(), mode: 'drill', concepts: ['stoich'], questions: [
          { id: 'qmc', text: 'old mc', templateId: scId, options: ['1', '2', '3'], unit: 'mol', concepts: ['stoich'], steps: ['s1', 's2'], answer: { option: 'B' }, explain: 'B' },
          { id: 'qop', text: 'old open', templateId: scId, options: [], unit: 'mol', concepts: ['stoich'], steps: ['s1', 's2'], answer: { value: 2, unit: 'mol' }, explain: '2' },
        ] }, 'served');
        await callHl('/api/practice/answer', { round: 'hr2', id: 'qmc', reveal: true });
        const tOpen = await callHl('/api/practice/twin', { round: 'hr2', id: 'qmc' });
        assert.equal(tOpen.code, 200);
        assert.equal(tOpen.payload.question.options.length, 0);
        await callHl('/api/practice/answer', { round: 'hr2', id: 'qop', reply: '99' });
        await callHl('/api/practice/answer', { round: 'hr2', id: 'qop', reply: '99' });
        const tMc = await callHl('/api/practice/twin', { round: 'hr2', id: 'qop' });
        assert.equal(tMc.code, 200);
        assert.ok(tMc.payload.question.options.length >= 2);
        hlDb.close();
      } finally { rmSync(hintLearnDir, { recursive: true, force: true }); }

      // Media route serves only allow-listed browser modules under /engine/shared/ plus every transitive relative import,
      // and blocks server-only fs.mjs and traversal.
      const mediaSrc = readFileSync(fileURLToPath(new URL('./routes/media.mjs', import.meta.url)), 'utf8');
      const allowMatch = /shared\\\/\(\?:([a-z0-9|-]+)\)\\\.mjs/.exec(mediaSrc);
      assert.ok(allowMatch, 'could not read /engine/shared allowlist from media.mjs');
      const seenShared = new Set();
      const checkSharedModule = async (modPath) => {
        if (seenShared.has(modPath)) return;
        seenShared.add(modPath);
        const modRes = await callAs(aliceCk, modPath);
        assert.equal(modRes.status, 200, `${modPath} must return 200`);
        assert.match(modRes.headers.get('content-type') || '', /javascript/);
        const src = await modRes.text();
        for (const m of src.matchAll(/\bfrom\s+['"](\.\/[\w.-]+\.mjs)['"]|\bimport\s*\(\s*['"](\.\/[\w.-]+\.mjs)['"]\s*\)/g)) {
          const rel = (m[1] || m[2]).slice(2);
          await checkSharedModule(`/engine/shared/${rel}`);
        }
      };
      for (const name of allowMatch[1].split('|')) await checkSharedModule(`/engine/shared/${name}.mjs`);
      assert.ok(seenShared.has('/engine/shared/speech.mjs'), 'units.mjs imports speech.mjs which must be allow-listed');
      assert.equal((await callAs(aliceCk, '/engine/shared/fs.mjs')).status, 404);
      assert.notEqual((await callAs(aliceCk, '/engine/shared/../ai/provider.mjs')).status, 200);
      assert.notEqual((await callAs(aliceCk, '/engine/shared/bad..file.mjs')).status, 200);
      console.log('ok quiz-hints-twins: hints ladder, outcome penalty, $0 twins (user-scoped), partialBank, extra templates, shared asset route');

      // Course Living Cheat Sheet (200 for owner of course, 404 for Bob)
      const ccsRes = await callAs(aliceCk, `/api/courses/${aliceChem.id}/cheatsheet`);
      assert.equal(ccsRes.status, 200);
      const ccs = await ccsRes.json();
      assert.equal(ccs.courseId, aliceChem.id);
      assert.equal(ccs.title, 'Ideal Gas Lab');
      assert.ok(Array.isArray(ccs.formulas) && Array.isArray(ccs.personalTraps));
      assert.equal((await callAs(bobCk2, `/api/courses/${aliceChem.id}/cheatsheet`)).status, 404);

      // Shared lesson_cache stays free of per-student mastery profile while libraryPayload / SSE / GET /api/jobs attach $0 personalFocus once per user without mutating pubCache.
      const jobsSrc = readFileSync(fileURLToPath(new URL('./jobs.mjs', import.meta.url)), 'utf8');
      assert.ok(!/writeLessonFile\([^)]*learning\?\.profile/.test(jobsSrc), 'writeLessonFile must not pass per-student mastery profile into shared lesson cache');
      const focusRes = await (await callAs(aliceCk, '/api/jobs')).json();
      assert.ok(Array.isArray(focusRes.jobs));
      const { createJobsRoutes } = await import('./routes/jobs.mjs');
      const pfData = mkdtempSync(join(tmpdir(), 'es-pf-'));
      try {
        const pfUser = { id: 'u1', role: 'student', plan: 'free' };
        const pfDbJobs = [
          { id: 'f1a2b3c4d5e6', userId: 'u1', created: 2, rev: 1, lessons: { q01: { qid: 'q01', status: 'done' } }, questions: [{ id: 'q01', text: 'Ideal gas law', concepts: ['ideal gas law'] }] },
          { id: 'f2a2b3c4d5e6', userId: 'u1', created: 1, rev: 1, lessons: { q01: { qid: 'q01', status: 'done' } }, questions: [{ id: 'q01', text: 'Kinematics', concepts: ['kinematics'] }] },
        ];
        let ctxCalls = 0;
        const sseEvents = [];
        const pfJm = createJobManager({
          config: { ROOT: fileURLToPath(new URL('..', import.meta.url)), DATA: pfData, OUT: join(pfData, 'out'), SHARED_SOLVED: join(pfData, 'shared'), ENGINE: 'engine/cli.mjs', WATCHDOG_MS: 60e3, PARALLEL: 1, SAVE_MS: 10, NARRATOR: 'fake' },
          db: { listAllJobs: () => pfDbJobs, getUserById: () => pfUser, usageSummary: () => ({ usdMonth: 0, lessonsMonth: 0 }), upsertJob() {} },
          ledger: { finish() {} },
          sse: { clientCount: () => 1, pushToUser: (_u, ev, data) => sseEvents.push({ ev, data }), pushAll() {}, addClient: (_u, _req, _res, init) => sseEvents.push(...init), closeAll() {} },
        });
        pfJm.setLearning({
          personalFocusContext: (uid) => { ctxCalls++; return { uid, states: [], radar: [] }; },
          personalFocus: (uid, concepts, cached) => {
            assert.equal(cached?.uid, 'u1');
            return uid === 'u1' && concepts.includes('ideal gas law') ? { label: 'Focus: ideal gas law', tip: 'Watch units', concept: 'ideal gas law' } : null;
          },
        });
        const lib = pfJm.libraryPayload(pfUser);
        assert.equal(ctxCalls, 1); // single context load per libraryPayload (no N+1)
        assert.deepEqual(lib.jobs[0].lessons.q01.personalFocus, { label: 'Focus: ideal gas law', tip: 'Watch units', concept: 'ideal gas law' });
        assert.equal(lib.jobs[1].lessons.q01.personalFocus, undefined);
        assert.equal(pfJm.publicJob(pfJm.get('f1a2b3c4d5e6')).lessons.q01.personalFocus, undefined); // cached publicJob stays clean
        assert.equal(pfJm.get('f1a2b3c4d5e6').lessons.q01.personalFocus, undefined); // raw job stays clean
        const pfRoute = createJobsRoutes({
          config: { DATA: pfData, NARRATOR: 'fake', FREE_TEXT_SETTINGS: false, UPLOADS_PER_HOUR: 5, PLANNER_MODEL: 'fake' },
          ledger: { upload: () => true }, sse: { addClient: (_u, _req, _res, init) => sseEvents.push(...init) },
          jobs: pfJm, learning: null,
        });
        await pfRoute({ method: 'GET' }, { writeHead() {}, end() {} }, new URL('http://x/api/events'), pfUser);
        const sseLib = sseEvents.find((e) => e.event === 'library')?.data;
        assert.deepEqual(sseLib.jobs[0].lessons.q01.personalFocus, { label: 'Focus: ideal gas law', tip: 'Watch units', concept: 'ideal gas law' });
        assert.equal(pfJm.publicJob(pfJm.get('f1a2b3c4d5e6')).lessons.q01.personalFocus, undefined);
        // SSE announce pushes personalFocus for the owning user without mutating cached publicJob.
        sseEvents.length = 0;
        pfJm.changed(pfJm.get('f1a2b3c4d5e6'));
        await delay(90);
        const sseJob = sseEvents.find((e) => e.ev === 'job')?.data;
        assert.deepEqual(sseJob?.lessons.q01.personalFocus, { label: 'Focus: ideal gas law', tip: 'Watch units', concept: 'ideal gas law' });
        assert.equal(pfJm.publicJob(pfJm.get('f1a2b3c4d5e6')).lessons.q01.personalFocus, undefined);
        pfJm.shutdown();
        await pfJm.closeAsync();
      } finally { rmSync(pfData, { recursive: true, force: true }); }

      // Direct topic launch validation
      assert.equal((await callAs(aliceCk, '/api/topics', json('POST', { topic: 'x' }))).status, 400);

      // Owner-only Harness & Cache Metrics endpoint (200 for owner, 403 for student)
      assert.equal((await callAs(aliceCk, '/api/dev/metrics')).status, 403);
      const devRes = await callAs(ownerCk2, '/api/dev/metrics?days=30');
      assert.equal(devRes.status, 200);
      const metrics = await devRes.json();
      assert.ok(typeof metrics.promptCachePct === 'number' && Array.isArray(metrics.stages) && metrics.bank && metrics.lessonCache);

      console.log('ok platform: $0 pickCourse fast-path, multi-STEM Mistake Radar, lecture notes guide, persistent study plan, standalone mock exam + post-mortem, course cheatsheet, owner metrics');
    }

    // ── interactive-ai-smart: KV-cache exact replay, screen volatility/window dedup, non-sticky deltas,
    //    <note> oneStep, quiz spare/repair/uniqueTemplates, bank language migration, purgeJob hintsUsed,
    //    quotas/busy lock, decide() pre-quota, idle summary skip, dangling tool trim, course directMatch ─
    {
      const { SCREEN_UNCHANGED_STUB, canReuseScreen, effectiveLearnerSent, hashScreen, questionRecord, tutorMessages, vetEvents } = await import('../engine/ai/tutor.mjs');
      const { drawFromBank } = await import('../engine/ai/quiz.mjs');
      const { directMatch } = await import('../engine/ai/course.mjs');
      const { runTurn } = await import('../engine/ai/agent.mjs');
      const { createAgentRoutes } = await import('./routes/agent.mjs');
      const { openThreads } = await import('./threads.mjs');
      const { periodBounds } = await import('./entitlements.mjs');

      // 1. Tutor exact modelContent replay (byte-for-byte identical) + volatile screen stripping + window-wide dedup + non-sticky learner delta + <note> oneStep + cached questionRecord
      const b1Play = 'SCREEN: board 1 of 4+ (more being written) "Moles", at 0:12 of 2:30, playing\nOn the board:\n- eq1 [equation] 10,10 100×40: $n=m/M$\nbuilding board 2...';
      const b1Pause = 'SCREEN: board 1 of 4 "Moles", at 1:05 of 2:30, paused\nOn the board:\n- eq1 [equation] 10,10 100×40: $n=m/M$';
      const b2 = 'SCREEN: board 2 of 4 "Ratio", at 0:20 of 2:30, paused\nOn the board:\n- eq2 [equation] 20,20 100×40: $2:1$';
      assert.equal(hashScreen(b1Play), hashScreen(b1Pause));
      assert.notEqual(hashScreen(b1Play), hashScreen(b2));
      const turnsHist = [
        { role: 'user', text: 'q1', modelContent: 'EXACT USER 1', screen: b1Play },
        { role: 'assistant', text: '<circle target="eq1"/>Look at eq1.', modelContent: '<circle target="eq1"/>Look at eq1.' },
        { role: 'user', text: 'q2', modelContent: 'EXACT USER 2', screen: b2 },
        { role: 'assistant', text: 'Now ratio.', modelContent: 'Now ratio.' },
      ];
      assert.equal(canReuseScreen({ turns: turnsHist, screen: b1Pause }), true); // Board 1 -> Board 2 -> Board 1 reuses Board 1!
      const tmExact = tutorMessages({
        record: 'REC', turns: turnsHist, screen: b1Pause, message: 'back to b1',
        learner: 'Language: Turkish.', learnerAnchor: '', learnerSent: '',
      });
      assert.equal(tmExact[2].content, 'EXACT USER 1');
      assert.equal(tmExact[3].content, '<circle target="eq1"/>Look at eq1.');
      assert.ok(tmExact.at(-1).content.includes(SCREEN_UNCHANGED_STUB));
      assert.ok(tmExact.at(-1).content.includes('board 1 of 4 "Moles", at 1:05 of 2:30, paused')); // identifies returned-to earlier board
      assert.match(tmExact.at(-1).content, /STUDENT PROFILE: Language: Turkish\./);
      assert.doesNotMatch(tmExact.at(-1).content, /from earlier sessions/);
      // Staying on the same immediately preceding board omits the redundant board header.
      const tmSameBoard = tutorMessages({
        record: 'REC', turns: turnsHist, screen: b2, message: 'stay on b2',
        lastScreenHash: hashScreen(b2), lastScreenTurnIdx: 2,
      });
      assert.ok(tmSameBoard.at(-1).content.includes(`${SCREEN_UNCHANGED_STUB} (at 0:20 of 2:30, paused)`));
      // Next turn with learnerSent updated does NOT repeat the student profile delta!
      const tmNoRepeat = tutorMessages({
        record: 'REC', turns: [...turnsHist, { role: 'user', text: 'back to b1', modelContent: tmExact.at(-1).content }, { role: 'assistant', text: 'ok', modelContent: 'ok' }],
        screen: b1Pause, message: 'next', learner: 'Language: Turkish.', learnerAnchor: '', learnerSent: 'Language: Turkish.', learnerSentTurnIdx: 4,
      });
      assert.doesNotMatch(tmNoRepeat.at(-1).content, /STUDENT PROFILE:/);
      // After history window slides past learnerSentTurnIdx, effectiveLearnerSent falls back to anchor so tutor route refreshes learnerSentTurnIdx once.
      const slidTurns = Array.from({ length: 14 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `m${i}` }));
      assert.equal(effectiveLearnerSent({ turns: slidTurns, learnerAnchor: '', learnerSent: 'Language: Turkish.', learnerSentTurnIdx: 0, keep: 12, chunk: 6 }), '');
      assert.equal(effectiveLearnerSent({ turns: slidTurns, learnerAnchor: '', learnerSent: 'Language: Turkish.', learnerSentTurnIdx: 14, keep: 12, chunk: 6 }), 'Language: Turkish.');
      // questionRecord caches repeated calls on the same plan object reference
      const pObj = { label: 'Q1', source: { text: 'Find mass' }, facts: { m: { value: 2, unit: 'mol' } }, boards: [{ role: 'concept', title: 'T', beats: [] }] };
      const rA = questionRecord({ plan: pObj, solved: null, verified: null });
      const rB = questionRecord({ plan: pObj, solved: null, verified: null });
      assert.equal(rA, rB);
      // <note> allows oneStep arithmetic (2 * 1.008 = 2.016)
      const noteOut = vetEvents([{ type: 'tag', name: 'note', attrs: { at: '100,100' }, body: '2.016 g' }], { scope: {}, values: [{ name: 'H', value: 1.008 }] });
      assert.equal(noteOut[0]?.type, 'tag');
      assert.equal(noteOut[0]?.name, 'note');

      // 2. writeRound: n=1 sets spare=0; repair keeps exact initial user message; uniqueTemplates on drawFromBank
      const qDir = mkdtempSync(join(tmpdir(), 'smart-quiz-'));
      try {
        const gTpl = { text: 'Gas P for {{n}} mol at 300 K in 2.00 L? (R = 0.08206)', given: { n: [1, 4, 1] },
          python: "P = n * 0.08206 * 300 / 2.0\nanswer(P, unit='atm')", steps: ['P = {{n}} * 0.08206 * 300 / 2 = {{P}} atm.'], concepts: ['gas'] };
        const nVal = (await instantiate(readTemplate(gTpl).template, { seed: templateSeed(readTemplate(gTpl).template) })).values.n;
        // agent: writes quiz-1.prompt.md when reply file is absent (spare=0 for n=1)
        await writeRound({ request: 'TOPIC: gas', llm: `agent:${qDir}`, n: 1, stage: 'quiz', log: () => {} }).catch((e) => { if (!e.needResponse) throw e; });
        assert.match(readFileSync(join(qDir, 'quiz-1.prompt.md'), 'utf8'), /Write 1 question\./);
        // Repair preserves exact initial "Write 3 questions." prompt text
        const rDir = mkdtempSync(join(tmpdir(), 'smart-repair-'));
        try {
          writeFileSync(join(rDir, 'quiz-1.txt'), JSON.stringify({ ...gTpl, steps: ['P = {{missing_var}} atm.'] }));
          writeFileSync(join(rDir, 'verify-1.txt'), JSON.stringify({ python: `answer(${nVal} * 0.08206 * 300 / 2.0, unit='atm')` }));
          let repairNeed = null;
          await writeRound({ request: 'TOPIC: gas', llm: `agent:${rDir}`, n: 2, stage: 'quiz', log: () => {} }).catch((e) => { if (!e.needResponse) throw e; repairNeed = e; });
          assert.ok(repairNeed?.needResponse); // Promise.allSettled must not swallow e.needResponse
          assert.match(readFileSync(join(rDir, 'quiz-repair-1.prompt.md'), 'utf8'), /Write 3 questions\./);
        } finally { rmSync(rDir, { recursive: true, force: true }); }
        // drawFromBank uniqueTemplates: true caps at 1 per template; default false allows multi-variant draws
        const usedIds = [], fakeBank = {
          findQuestionTemplates: () => [{ id: 't1', template: { ...gTpl, v: 2, options: [] } }],
          bumpTemplateUse: (id) => usedIds.push(id), recordUsage: () => {},
        };
        const uniq = await drawFromBank(fakeBank, { userId: 'u', sourceKey: 'k', concepts: [], level: 1, n: 3, min: 1, uniqueTemplates: true });
        assert.equal(uniq.questions.length, 1);
        assert.deepEqual(usedIds, ['t1']);
        usedIds.length = 0;
        const multi = await drawFromBank(fakeBank, { userId: 'u', sourceKey: 'k', concepts: [], level: 1, n: 2, min: 2 });
        assert.equal(multi.questions.length, 2);
        assert.deepEqual(usedIds, ['t1', 't1']);
        // Background spare triggers onSpare and resolves via spareDone without rejecting
        const spDir = mkdtempSync(join(tmpdir(), 'smart-spare-'));
        try {
          const g2Tpl = { ...gTpl, text: 'Gas B P for {{n}} mol at 300 K in 2.00 L? (R = 0.08206)' };
          const n2Val = (await instantiate(readTemplate(g2Tpl).template, { seed: templateSeed(readTemplate(g2Tpl).template) })).values.n;
          writeFileSync(join(spDir, 'quiz-1.txt'), `${JSON.stringify(gTpl)}\n${JSON.stringify(g2Tpl)}`);
          writeFileSync(join(spDir, 'verify-1.txt'), JSON.stringify({ python: `answer(${nVal} * 0.08206 * 300 / 2.0, unit='atm')` }));
          writeFileSync(join(spDir, 'verify-2.txt'), JSON.stringify({ python: `answer(${n2Val} * 0.08206 * 300 / 2.0, unit='atm')` }));
          const spared = [];
          let onQFinished = false;
          const wrSp = await writeRound({
            request: 'TOPIC: gas', llm: `replay:${spDir}`, n: 1, stage: 'quiz', log: () => {},
            onQuestion: async () => { await delay(25); onQFinished = true; },
            onSpare: (tpl) => spared.push(tpl),
          });
          assert.equal(onQFinished, true); // writeRound waits for async onQuestion before resolving
          assert.equal(wrSp.questions.length, 1);
          await wrSp.spareDone;
          assert.equal(spared.length, 1);
        } finally { rmSync(spDir, { recursive: true, force: true }); }
        // Batched review spare for target 2 is saved under target 2's concept (not misfiled under missing[0])
        const spRevDir = mkdtempSync(join(tmpdir(), 'smart-rev-spare-'));
        try {
          const spDb = openAppDb(join(spRevDir, 'app.sqlite'));
          const spLearner = openLearner(spDb.db);
          const dueAt = Date.now() - 2 * DAY;
          spLearner.record('u1', { kind: 'review', at: dueAt, concepts: ['alpha'], o: 0, ref: 'sp/a', data: { correct: false } });
          spLearner.record('u1', { kind: 'review', at: dueAt + 1, concepts: ['beta'], o: 0, ref: 'sp/b', data: { correct: false } });
          const revLines = [
            { ...sticks, text: `${sticks.text} (A1)`, concepts: ['alpha'] },
            { ...sticks, text: `${sticks.text} (A2)`, concepts: ['alpha'] },
            { ...sticks, text: `${sticks.text} (B1)`, concepts: ['beta'] },
            { ...sticks, text: `${sticks.text} (B2)`, concepts: ['beta'] },
            { ...sticks, text: `${sticks.text} (B3 spare)`, concepts: ['beta'] },
          ];
          writeFileSync(join(spRevDir, 'review-1.txt'), revLines.map((x) => JSON.stringify(x)).join('\n'));
          for (const k of [1, 2, 3, 4, 5]) writeFileSync(join(spRevDir, `verify-${k}.txt`), sticksSolved);
          const spLearn = createLearning({ data: spRevDir, user: 'u1', jobs: new Map(), context: () => null, llm: `replay:${spRevDir}`, db: spDb, log: () => {} });
          const spReq = Object.assign([Buffer.from('{}')], { method: 'POST' });
          const spRes = { writeHead(code) { this.code = code; }, end(b) { this.body = JSON.parse(b); } };
          await spLearn.route(spReq, spRes, new URL('http://x/api/review/round'), 'u1');
          assert.equal(spRes.code, 200);
          for (let tries = 0; tries < 20 && spDb.findQuestionTemplates({ concepts: ['beta'] }).length < 3; tries++) await delay(25);
          assert.equal(spDb.findQuestionTemplates({ concepts: ['beta'] }).length, 3);
          assert.equal(spDb.findQuestionTemplates({ concepts: ['alpha'] }).length, 2);
          for (let tries = 0; tries < 20 && !spDb.listUsageEvents('u1').some((e) => e.kind === 'review_spare'); tries++) await delay(25);
          assert.ok(spDb.listUsageEvents('u1').some((e) => e.kind === 'review_spare' && e.input_tokens > 0 && e.output_tokens > 0));
          spDb.close();
        } finally { rmSync(spRevDir, { recursive: true, force: true }); }
        // Background spare cross-check usage delta hits usage_events and usageSummary().usdMonth without mutating r.usage or double-counting quiz_paid_count
        const spCostDir = mkdtempSync(join(tmpdir(), 'smart-spare-cost-'));
        const httpMod = await import('node:http');
        let releaseSpare;
        const spareGate = new Promise((res) => { releaseSpare = res; });
        const g2CostTpl = { ...gTpl, text: 'Gas C P for {{n}} mol at 300 K in 2.00 L? (R = 0.08206)' };
        const n2CostVal = (await instantiate(readTemplate(g2CostTpl).template, { seed: templateSeed(readTemplate(g2CostTpl).template) })).values.n;
        const sse = (content, usage) => `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }], usage })}\n\ndata: [DONE]\n\n`;
        const spareSrv = httpMod.createServer(async (req, res) => {
          const chunks = [];
          for await (const c of req) chunks.push(c);
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const userMsg = String(body.messages?.find((m) => m.role === 'user')?.content || '');
          const isVerify = userMsg.startsWith('Gas ');
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          if (!isVerify) {
            res.end(sse(`${JSON.stringify(gTpl)}\n${JSON.stringify(g2CostTpl)}`, { prompt_tokens: 100, completion_tokens: 50, cost: 0.003 }));
            return;
          }
          if (userMsg.startsWith('Gas P')) {
            res.end(sse(JSON.stringify({ python: `answer(${nVal} * 0.08206 * 300 / 2.0, unit='atm')` }), { prompt_tokens: 40, completion_tokens: 20, cost: 0.002 }));
          } else {
            await spareGate;
            res.end(sse(JSON.stringify({ python: `answer(${n2CostVal} * 0.08206 * 300 / 2.0, unit='atm')` }), { prompt_tokens: 45, completion_tokens: 25, cost: 0.004 }));
          }
        });
        await new Promise((res) => spareSrv.listen(0, '127.0.0.1', res));
        const prevOpenAiKey = process.env.OPENAI_API_KEY;
        process.env.OPENAI_API_KEY = 'stub-test-key';
        try {
          const spCostDb = openAppDb(join(spCostDir, 'app.sqlite'));
          const port = spareSrv.address().port;
          const gen = await generateQuizSet({
            db: spCostDb, userId: 'u-sp', sourceKey: 'sp/cost', concepts: ['gas-cost'], topic: 'gas',
            llm: `openai:stub@http://127.0.0.1:${port}/v1`, level: 1, n: 1, log: () => {},
          });
          assert.equal(gen.usage.cost, 0.005);
          assert.ok(Math.abs(spCostDb.usageSummary('u-sp', periodBounds()).usdMonth - 0.005) < 1e-9);
          assert.equal(spCostDb.listUsageEvents('u-sp').some((e) => e.kind === 'quiz_spare'), false);
          releaseSpare();
          await gen.spareDone;
          await delay(20);
          assert.equal(gen.usage.cost, 0.005); // foreground usage snapshot is immutable
          const spEvents = spCostDb.listUsageEvents('u-sp');
          const spareEv = spEvents.find((e) => e.kind === 'quiz_spare');
          assert.ok(spareEv && Math.abs(spareEv.usd - 0.004) < 1e-9 && spareEv.input_tokens === 45 && spareEv.output_tokens === 25);
          assert.ok(Math.abs(spCostDb.usageSummary('u-sp', periodBounds()).usdMonth - 0.009) < 1e-9);
          assert.equal(spCostDb.db.prepare("SELECT quiz_paid_count FROM usage_rollups WHERE user_id = 'u-sp'").get().quiz_paid_count, 1);
          spCostDb.close();
        } finally {
          if (prevOpenAiKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prevOpenAiKey;
          spareSrv.close(); rmSync(spCostDir, { recursive: true, force: true });
        }
      } finally { rmSync(qDir, { recursive: true, force: true }); }

      // 3. question_bank in-place language migration + scoping + usageWindowCounts + purgeJob hintsUsed replay
      const lDir = mkdtempSync(join(tmpdir(), 'smart-db-'));
      try {
        const dbPath = join(lDir, 'app.sqlite');
        const oldDb = new DatabaseSync(dbPath);
        oldDb.exec(`CREATE TABLE question_bank (id TEXT PRIMARY KEY, source_key TEXT NOT NULL, concepts_json TEXT NOT NULL, level INTEGER NOT NULL, kind TEXT NOT NULL, template_json TEXT NOT NULL, uses INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
          INSERT INTO question_bank VALUES ('legacy1', 'k1', '["moles"]', 1, 'open', '{"v":2}', 0, 1000);`);
        oldDb.close();
        const migDb = openAppDb(dbPath);
        assert.ok(migDb.db.prepare('PRAGMA table_info(question_bank)').all().some((c) => c.name === 'language'));
        migDb.putQuestionTemplate({ sourceKey: 'k1', concepts: ['moles'], level: 1, kind: 'open', language: 'en', template: { text: 'English Q', python: 'answer(1)' } });
        migDb.putQuestionTemplate({ sourceKey: 'k1', concepts: ['moles'], level: 1, kind: 'open', language: 'tr', template: { text: 'Turkce S', python: 'answer(1)' } });
        assert.equal(migDb.findQuestionTemplates({ concepts: ['moles'], language: 'en' }).length, 2); // includes legacy '' + 'en'
        assert.deepEqual(migDb.findQuestionTemplates({ concepts: ['moles'], language: 'tr' }).map((x) => x.template.text), ['Turkce S']);
        // usageWindowCounts counts only tutor/agent toward tutorDay (never quiz/review/practice/exam) and ignores from_cache=1 hits
        for (const k of ['tutor', 'agent', 'quiz', 'review', 'practice', 'exam']) migDb.recordUsage({ userId: 'u-cap', kind: k, usd: 0.001 });
        migDb.recordUsage({ userId: 'u-cap', kind: 'tutor', fromCache: 1, usd: 0 });
        migDb.recordUsage({ userId: 'u-cap', kind: 'agent', fromCache: 1, usd: 0 });
        migDb.recordUsage({ userId: 'u-cap', kind: 'quiz', fromCache: 1, usd: 0 });
        migDb.recordUsage({ userId: 'u-cap', kind: 'review', fromCache: 1, usd: 0 });
        assert.equal(migDb.usageSummary('u-cap', periodBounds()).tutorDay, 2);
        // monthlyUsd and overDailyBudget still block paid /review/round and /practice/round with 402/503 while $0 bank hits remain allowed
        const qCapDir = mkdtempSync(join(tmpdir(), 'smart-quiz-quota-'));
        try {
          const capLearnDb = openAppDb(join(qCapDir, 'month.sqlite'));
          const capL = openLearner(capLearnDb.db);
          capL.record('u-month', { kind: 'review', at: Date.now() - 2 * DAY, concepts: ['alpha-q'], o: 0, ref: 'm/a', data: { correct: false } });
          capLearnDb.recordUsage({ userId: 'u-month', kind: 'lesson', usd: 1 }); // exceeds free monthlyUsd ($0.75)
          const monthLearn = createLearning({ data: qCapDir, user: 'u-month', jobs: new Map(), context: () => null, llm: 'replay:/nonexistent', db: capLearnDb, log: () => {} });
          const post = async (url, body, uid) => {
            const rq = Object.assign([Buffer.from(JSON.stringify(body))], { method: 'POST' });
            const rs = { writeHead(code) { this.code = code; }, end(b) { this.body = JSON.parse(b); } };
            await monthLearn.route(rq, rs, new URL(`http://x${url}`), { id: uid, role: 'student', plan: 'free' });
            return rs;
          };
          assert.equal((await post('/api/review/round', {}, 'u-month')).code, 402);
          assert.equal((await post('/api/practice/round', { mode: 'drill', topic: 'alpha-q', concepts: ['alpha-q'], count: 2 }, 'u-month')).code, 402);
          // $0 bank hit stays allowed even when monthlyUsd is exhausted
          capLearnDb.putQuestionTemplate({ sourceKey: 'topic:alpha-q', concepts: ['alpha-q'], level: 1, kind: 'open', template: readTemplate(sticks).template });
          const bankRev = await post('/api/review/round', {}, 'u-month');
          assert.equal(bankRev.code, 200);
          assert.equal(bankRev.body.fromBank, true);
          capLearnDb.close();

          const dayCapDb = openAppDb(join(qCapDir, 'day.sqlite'), { dailyUsdCap: 0.01 });
          openLearner(dayCapDb.db).record('u-day', { kind: 'review', at: Date.now() - 2 * DAY, concepts: ['beta-q'], o: 0, ref: 'd/b', data: { correct: false } });
          dayCapDb.recordUsage({ userId: 'other', kind: 'lesson', usd: 0.02 });
          const dayLearn = createLearning({ data: qCapDir, user: 'u-day', jobs: new Map(), context: () => null, llm: 'replay:/nonexistent', db: dayCapDb, log: () => {} });
          const postDay = async (url, body) => {
            const rq = Object.assign([Buffer.from(JSON.stringify(body))], { method: 'POST' });
            const rs = { writeHead(code) { this.code = code; }, end(b) { this.body = JSON.parse(b); } };
            await dayLearn.route(rq, rs, new URL(`http://x${url}`), { id: 'u-day', role: 'student', plan: 'pro', plan_until: Date.now() + DAY });
            return rs;
          };
          assert.equal((await postDay('/api/review/round', {})).code, 503);
          assert.equal((await postDay('/api/practice/round', { mode: 'drill', topic: 'beta-q', concepts: ['beta-q'], count: 2 })).code, 503);
          dayCapDb.putQuestionTemplate({ sourceKey: 'topic:beta-q', concepts: ['beta-q'], level: 1, kind: 'open', template: readTemplate(sticks).template });
          const dayBankRev = await postDay('/api/review/round', {});
          assert.equal(dayBankRev.code, 200);
          assert.equal(dayBankRev.body.fromBank, true);
          dayCapDb.close();
        } finally { rmSync(qCapDir, { recursive: true, force: true }); }
        // purgeJob replay preserves hintsUsed = 0.7 outcome weight
        const lr = openLearner(migDb.db);
        lr.record('u-p', { kind: 'quiz', job: 'j-keep', part: 'q01', concepts: ['kinematics'], o: 0.7, ref: 'k1', data: { correct: true, tries: 1, hintsUsed: 1 } });
        lr.record('u-p', { kind: 'quiz', job: 'j-drop', part: 'q01', concepts: ['kinematics'], o: 1, ref: 'k2', data: { correct: true, tries: 1 } });
        lr.purgeJob('u-p', 'j-drop');
        const kin = lr.state('u-p', 'kinematics');
        assert.ok(Math.abs(kin.s - 0.7) < 1e-6 && Math.abs(kin.w - 1) < 1e-6);
        migDb.close();
      } finally { rmSync(lDir, { recursive: true, force: true }); }

      // 4. course.mjs directMatch aligns slice sizes (4/6) and recognizes STEM/bilingual abbreviations
      const cList = [
        { id: 'c1', name: 'Calculus I' }, { id: 'c2', name: 'Chemistry 101' },
        { id: 'c3', name: 'Physics I' }, { id: 'c4', name: 'Biology I' },
        { id: 'c5', name: 'Algebra' }, { id: 'c6', name: 'Statistics' },
      ];
      assert.equal(directMatch({ name: 'calc midterm', courses: cList })?.id, 'c1');
      assert.equal(directMatch({ name: 'kim sınavı', courses: cList })?.id, 'c2');
      assert.equal(directMatch({ name: 'fiz notes', courses: cList })?.id, 'c3');
      assert.equal(directMatch({ topics: [{ title: '1' }, { title: '2' }, { title: '3' }, { title: '4' }, { title: '5' }, { title: 'bio cell' }], courses: cList })?.id, 'c4');
      assert.equal(directMatch({ questions: [{ text: '1' }, { text: '2' }, { text: '3' }, { text: 'alg review' }], courses: cList })?.id, 'c5');
      assert.equal(directMatch({ name: 'stat homework', courses: cList })?.id, 'c6');
      // Multi-level courses: exact match wins over base-subject match; ambiguous base match returns null.
      const multiCalc = [{ id: 'c1', name: 'Calculus I' }, { id: 'c2', name: 'Calculus II' }];
      assert.equal(directMatch({ name: 'Calculus II Midterm', courses: multiCalc })?.id, 'c2');
      assert.equal(directMatch({ name: 'calc midterm', courses: multiCalc }), null);

      // 5. Agent: decide() bypasses quotaCheck for capped users; idle summary skipped for <4 msgs/<400 chars;
      //    no dangling tool history on error; AbortSignal stops runTurn cleanly
      const aDir = mkdtempSync(join(tmpdir(), 'smart-agent-'));
      try {
        const aDb = openAppDb(join(aDir, 'app.sqlite'));
        const aUser = aDb.createUser({ email: 'cap@example.com', name: 'Cap' });
        for (let i = 0; i < 30; i++) aDb.recordUsage({ userId: aUser.id, kind: 'tutor', usd: 0.0001 });
        const aThreads = openThreads(aDb.db);
        const aMem = openMemory(aDb.db);
        const aLearn = createLearning({ data: aDir, user: aUser.id, jobs: new Map(), context: () => null, llm: 'replay:/nonexistent', db: aDb, memory: aMem, log: () => {} });
        const aRoute = createAgentRoutes({
          config: { AGENT_MODEL: 'replay:/nonexistent', AGENT_STEPS: 4, AGENT_IDLE_MS: 0, UPLOADS_PER_HOUR: 5 },
          db: aDb, ledger: { upload: () => true }, jobs: { listForUser: () => [], get: () => null, canAccess: () => false },
          learning: aLearn, memory: aMem, threads: aThreads,
        });
        // Seed a thread with a pending confirmation card for a capped user
        const th = aThreads.create(aUser.id, 'Start');
        aThreads.save(th.id, [
          { role: 'user', content: 'hi' },
          { role: 'assistant', content: '', tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'teach_topic', arguments: '{}' } }] },
          { role: 'tool', tool_call_id: 'tc1', name: 'teach_topic', content: '', pending: true, args: { topic: 'Vectors' }, ui: { confirm: { id: 'tc1', title: 'Vectors', yes: 'Start', no: 'Not now' } } },
        ]);
        const sendA = async (urlPath, body) => {
          const req = Object.assign([Buffer.from(JSON.stringify(body))], { method: 'POST' });
          let raw = '', status = 200;
          const res = { headersSent: false, writableEnded: false, destroyed: false, writableFinished: false, on() {},
            writeHead(code) { status = code; this.headersSent = true; }, write(c) { raw += c; }, end(c) { if (c) raw += c; this.writableEnded = true; this.writableFinished = true; } };
          await aRoute(req, res, new URL(`http://x${urlPath}`), aUser);
          return { status, raw };
        };
        const confirmRes = await sendA(`/api/agent/threads/${th.id}`, { confirm: 'tc1', action: 'no' });
        assert.equal(confirmRes.status, 200);
        assert.match(confirmRes.raw, /No lesson started\./);
        // Normal message by capped user IS blocked with 402
        const blockedRes = await sendA('/api/agent/threads', { message: 'hello' });
        assert.equal(blockedRes.status, 402);
        // Monthly-USD-capped user: LLM-needing /api/practice/round returns 402; $0 bank hit returns 200.
        // Tutor-turn-capped user (30 tutor turns, under monthlyUsd) is NOT blocked on practice/quiz quotaCheck.
        const usdUser = aDb.createUser({ email: 'usdcap@example.com', name: 'UsdCap' });
        aDb.recordUsage({ userId: usdUser.id, kind: 'lesson', usd: 0.75 });
        const callL = async (path, body, userArg) => {
          const req = Object.assign([Buffer.from(JSON.stringify(body))], { method: 'POST' });
          const res = { writeHead(code) { this.code = code; }, end(b) { this.body = JSON.parse(b); } };
          await aLearn.route(req, res, new URL(`http://x${path}`), userArg);
          return res;
        };
        const capPrac = await callL('/api/practice/round', { topic: 'uncached-quantum', count: 2 }, usdUser);
        assert.equal(capPrac.code, 402);
        const bankTpl = { ...readTemplate({ ...sticks, concepts: ['banked-cap'] }).template, v: 2, options: [] };
        aDb.putQuestionTemplate({ sourceKey: 'topic:banked-cap', concepts: ['banked-cap'], level: 2, kind: 'open', language: 'en', template: bankTpl });
        // Capped user with 1 banked question out of count: 2 gets 402/error WITHOUT emitting the partial banked question.
        const partialStreamReq = Object.assign([Buffer.from(JSON.stringify({ topic: 'banked-cap', concepts: ['banked-cap'], count: 2, stream: true }))], { method: 'POST' });
        let partialRaw = '';
        const partialStreamRes = { headersSent: false, writableEnded: false, destroyed: false, writableFinished: false, on() {},
          writeHead() { this.headersSent = true; }, write(c) { partialRaw += c; }, end(c) { if (c) partialRaw += c; this.writableEnded = true; this.writableFinished = true; } };
        await aLearn.route(partialStreamReq, partialStreamRes, new URL('http://x/api/practice/round'), usdUser);
        const partialEvs = partialRaw.trim().split('\n').map((l) => JSON.parse(l));
        assert.deepEqual(partialEvs.map((e) => e.type), ['error']);
        aDb.putQuestionTemplate({ sourceKey: 'topic:banked-cap', concepts: ['banked-cap'], level: 2, kind: 'open', language: 'en', template: { ...bankTpl, text: 'Second pair of sticks of 3.0 cm and 4.5 cm laid end to end. Total length in mm?' } });
        const bankPrac = await callL('/api/practice/round', { topic: 'banked-cap', concepts: ['banked-cap'], count: 2 }, usdUser);
        assert.equal(bankPrac.code, 200, JSON.stringify(bankPrac.body));
        assert.equal(bankPrac.body.fromBank, true);
        const tutorCappedBank = await callL('/api/practice/round', { topic: 'banked-cap', concepts: ['banked-cap'], count: 2 }, aUser);
        assert.equal(tutorCappedBank.code, 200);
        // Unbanked practice for tutor-capped user passes quotaCheck (reaches replay:/nonexistent -> 502, not 402).
        assert.equal((await callL('/api/practice/round', { topic: 'uncached-tutor-cap', count: 2 }, aUser)).code, 502);
        // AbortSignal stops runTurn cleanly
        const ac = new AbortController();
        ac.abort();
        const ab = await runTurn({ model: 'replay:/nonexistent', system: 's', messages: [{ role: 'user', content: 'hi' }], tools: [], signal: ac.signal });
        assert.equal(ab.stopped, 'aborted');
        // Dangling tool-call history is NOT persisted when runTurn fails mid-tool-loop
        const eDir = mkdtempSync(join(tmpdir(), 'smart-dangle-'));
        try {
          const oUser = aDb.ensureOwner('owner@example.com');
          writeFileSync(join(eDir, 'agent-1.txt'), JSON.stringify({ tool_calls: [{ id: 't1', type: 'function', function: { name: 'study_status', arguments: '{}' } }] }));
          // No agent-2.txt -> step 2 fails with error!
          const eRoute = createAgentRoutes({
            config: { AGENT_MODEL: `replay:${eDir}`, AGENT_STEPS: 4, AGENT_IDLE_MS: 0, UPLOADS_PER_HOUR: 5 },
            db: aDb, ledger: { upload: () => true }, jobs: { listForUser: () => [], get: () => null, canAccess: () => false },
            learning: aLearn, memory: aMem, threads: aThreads,
          });
          const req = Object.assign([Buffer.from(JSON.stringify({ message: 'status?' }))], { method: 'POST' });
          let raw = '';
          const res = { headersSent: false, writableEnded: false, destroyed: false, writableFinished: false, on() {},
            writeHead() { this.headersSent = true; }, write(c) { raw += c; }, end(c) { if (c) raw += c; this.writableEnded = true; this.writableFinished = true; } };
          await eRoute(req, res, new URL('http://x/api/agent/threads'), oUser);
          assert.match(raw, /"type":"error"/);
          assert.equal(aThreads.list(oUser.id).length, 0); // failed dangling tool turn was rolled back cleanly!
        } finally { rmSync(eDir, { recursive: true, force: true }); }
        // Idle thread with < 4 msgs / < 400 chars skips agent-summary LLM call
        const sDir = mkdtempSync(join(tmpdir(), 'smart-summary-'));
        try {
          const oUser = aDb.ensureOwner('owner@example.com');
          const tiny = aThreads.create(oUser.id, 'Tiny');
          aThreads.save(tiny.id, [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }]);
          writeFileSync(join(sDir, 'agent-1.txt'), 'Hi again.');
          const sRoute = createAgentRoutes({
            config: { AGENT_MODEL: `replay:${sDir}`, AGENT_STEPS: 4, AGENT_IDLE_MS: 0, UPLOADS_PER_HOUR: 5 },
            db: aDb, ledger: { upload: () => true }, jobs: { listForUser: () => [], get: () => null, canAccess: () => false },
            learning: aLearn, memory: aMem, threads: aThreads,
          });
          const req = Object.assign([Buffer.from(JSON.stringify({ message: 'back' }))], { method: 'POST' });
          let raw = '';
          const res = { headersSent: false, writableEnded: false, destroyed: false, writableFinished: false, on() {},
            writeHead() { this.headersSent = true; }, write(c) { raw += c; }, end(c) { if (c) raw += c; this.writableEnded = true; this.writableFinished = true; } };
          await sRoute(req, res, new URL(`http://x/api/agent/threads/${tiny.id}`), oUser);
          assert.equal(existsSync(join(sDir, 'agent-summary-1.prompt.md')), false);
        } finally { rmSync(sDir, { recursive: true, force: true }); }
        aDb.close();
      } finally { rmSync(aDir, { recursive: true, force: true }); }

      console.log('ok interactive-ai-smart: KV prefix replay, screen volatility/window dedup, non-sticky deltas, <note> oneStep, batched review, repair cache, uniqueTemplates, bank language migration, purgeJob hintsUsed, quotas/decide bypass/abort/dangling trim/idle summary skip, course directMatch');
    }

    // ── server-cache-jobs: shared bundles, hardlinks, singleflight, extract_cache, topicKey, covering indexes, daily budget cache, SSE isolation, live/orphan/runner fixes ──
    {
      const { statSync } = await import('node:fs');
      const { topicKey } = await import('../engine/ai/topic.mjs');
      const { createLiveWatcher } = await import('./jobs/live.mjs');
      const { pruneOrphans } = await import('./jobs/media.mjs');
      const { createRunner } = await import('./jobs/runner.mjs');
      const { openLedger } = await import('./ledger.mjs');

      // 1. topicKey preserves word order and semantic words while stripping safe request filler words
      const baseTopic = topicKey({ topic: 'chain rule' });
      assert.equal(topicKey({ topic: 'explain the chain rule please' }).exact, baseTopic.exact);
      assert.equal(topicKey({ topic: 'Explain the chain rule please' }).exact, baseTopic.exact);
      assert.notEqual(topicKey({ topic: 'binary to decimal' }).exact, topicKey({ topic: 'decimal to binary' }).exact);
      assert.notEqual(topicKey({ topic: 'convert celsius to fahrenheit' }).exact, topicKey({ topic: 'convert fahrenheit to celsius' }).exact);
      assert.notEqual(topicKey({ topic: 'derive the quadratic formula' }).exact, topicKey({ topic: 'quadratic formula' }).exact);
      assert.notEqual(topicKey({ topic: 'review of limits' }).exact, topicKey({ topic: 'limits' }).exact);
      assert.notEqual(topicKey({ topic: 'why chain rule' }).exact, baseTopic.exact);
      assert.notEqual(topicKey({ topic: 'show chain rule' }).exact, baseTopic.exact);
      assert.notEqual(topicKey({ topic: 'work and energy' }).exact, topicKey({ topic: 'energy' }).exact);
      assert.notEqual(topicKey({ topic: 'how virtual work works' }).exact, topicKey({ topic: 'virtual' }).exact);

      // 2. Covering indexes, extract_cache, legacy missing-file skip, migrateLegacy skip, quiz_spare rollup, O(1) overDailyBudget cache + UTC rollover
      const scDir = mkdtempSync(join(tmpdir(), 'sc-db-'));
      try {
        const scDb = openAppDb(join(scDir, 'app.sqlite'), { dailyUsdCap: 0.05 });
        const idxNames = scDb.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name);
        for (const req of ['idx_usage_events_daily', 'idx_usage_events_user_at_id', 'idx_lesson_cache_exact_audio', 'idx_lesson_cache_loose_audio']) {
          assert.ok(idxNames.includes(req), `missing index ${req}`);
        }
        // findLessonCache skips missing-file rows across all exact rows
        const fFp = { exact: 'ex-skip', loose: 'lo-skip', words: ['chain', 'rule'] };
        const validFile = join(scDir, 'good-plan.json');
        writeFileSync(validFile, '{}');
        scDb.putLessonCache({ key: 'old-good', fp: fFp, style: 'teach', cacheVersion: 3, sourceJob: 'j1', sourcePart: 'q01', planPath: validFile, audioSig: 's1' });
        scDb.db.prepare('UPDATE lesson_cache SET created_at = 100 WHERE key = ?').run('old-good');
        scDb.putLessonCache({ key: 'new-dead', fp: fFp, style: 'teach', cacheVersion: 3, sourceJob: 'j2', sourcePart: 'q01', planPath: join(scDir, 'missing.json'), audioSig: 's1' });
        scDb.db.prepare('UPDATE lesson_cache SET created_at = 200 WHERE key = ?').run('new-dead');
        assert.equal(scDb.findLessonCache({ fp: fFp, style: 'teach', cacheVersion: 3, audioSig: 's1', accept: (r) => existsSync(r.plan_path) })?.key, 'old-good');

        // migrateLegacy runs once and skips subsequent rescans
        const legacyJobsDir = join(scDir, 'jobs', 'abcdef012345');
        mkdirSync(legacyJobsDir, { recursive: true });
        writeFileSync(join(legacyJobsDir, 'job.json'), JSON.stringify({ name: 'Leg 1', userId: 'owner', created: 1 }));
        assert.equal(scDb.migrateLegacy({ dataDir: scDir }).jobsImported, 1);
        const lateJobsDir = join(scDir, 'jobs', '123456abcdef');
        mkdirSync(lateJobsDir, { recursive: true });
        writeFileSync(join(lateJobsDir, 'job.json'), JSON.stringify({ name: 'Leg 2', userId: 'owner', created: 2 }));
        assert.equal(scDb.migrateLegacy({ dataDir: scDir }).jobsImported, 0);

        // quiz_spare and review_spare count toward quiz_usd_sum without incrementing quiz_paid_count
        scDb.recordUsage({ userId: 'u-roll', kind: 'quiz', usd: 0.004 });
        scDb.recordUsage({ userId: 'u-roll', kind: 'quiz_spare', usd: 0.003 });
        scDb.recordUsage({ userId: 'u-roll', kind: 'review_spare', usd: 0.002 });
        const roll = scDb.db.prepare("SELECT quiz_usd_sum, quiz_paid_count FROM usage_rollups WHERE user_id = 'u-roll'").get();
        assert.ok(Math.abs(roll.quiz_usd_sum - 0.009) < 1e-9);
        assert.equal(roll.quiz_paid_count, 1);

        // overDailyBudget uses O(1) cached total updated by recordUsage and reset at UTC midnight
        assert.equal(scDb.overDailyBudget(), false);
        // Directly inserting a SQL row after priming the cache must not change the cached reading for today
        scDb.db.prepare("INSERT INTO usage_events (user_id, kind, usd, from_cache, at) VALUES ('u-sql', 'lesson', 1.0, 0, ?)").run(Date.now());
        assert.equal(scDb.overDailyBudget(), false);
        // recordUsage updates the in-memory running daily total immediately
        scDb.recordUsage({ userId: 'u-b', kind: 'lesson', usd: 0.06 });
        assert.equal(scDb.overDailyBudget(), true);
        // Advancing UTC day resets the cached daily total
        const realDateNow = Date.now;
        try {
          Date.now = () => realDateNow() + 2 * 86400e3;
          assert.equal(scDb.overDailyBudget(), false);
        } finally { Date.now = realDateNow; }

        // pruneCaches: evicts by maxAgeMs and maxLessons/maxExtracts, returning removed lesson keys
        const prDir = mkdtempSync(join(tmpdir(), 'sc-prune-'));
        try {
          const prDb = openAppDb(join(prDir, 'app.sqlite'));
          const prData = join(prDir, 'data'), prOut = join(prDir, 'out'), prCache = join(prData, 'cache', 'lessons');
          for (const d of [prOut, prCache]) mkdirSync(d, { recursive: true });
          const nowTs = Date.now(), oldTs = nowTs - 40 * 86400e3;
          const mkBundle = (k, at) => {
            const d = join(prCache, k);
            mkdirSync(d, { recursive: true });
            prDb.putLessonCache({ key: k, fp: { exact: `ex-${k}`, loose: '', words: [] }, style: 'teach', cacheVersion: 3, sourceJob: 'j1', sourcePart: 'q01', planPath: d, audioSig: 's1' });
            prDb.db.prepare('UPDATE lesson_cache SET created_at = ? WHERE key = ?').run(at, k);
          };
          mkBundle('expired1', oldTs);
          mkBundle('excess01', nowTs - 3000);
          mkBundle('keep0001', nowTs - 2000);
          mkBundle('keep0002', nowTs - 1000);
          const unrefDir = join(prCache, 'orphan00');
          const activeDir = join(prCache, 'inflight');
          const freshTmp = join(prCache, 'save.tmp');
          const staleOld = join(prCache, 'save.old');
          for (const d of [unrefDir, activeDir, freshTmp, staleOld]) mkdirSync(d, { recursive: true });
          const { utimesSync: ut } = await import('node:fs');
          ut(staleOld, new Date(nowTs - 5 * 3600e3), new Date(nowTs - 5 * 3600e3));

          prDb.putExtractCache('sha-exp', { kind: 'questions', questions: [] });
          prDb.putExtractCache('sha-ex1', { kind: 'questions', questions: [] });
          prDb.putExtractCache('sha-kp1', { kind: 'questions', questions: [] });
          prDb.putExtractCache('sha-kp2', { kind: 'questions', questions: [] });
          prDb.db.prepare('UPDATE extract_cache SET created_at = ? WHERE sha256 = ?').run(oldTs, 'sha-exp');
          prDb.db.prepare('UPDATE extract_cache SET created_at = ? WHERE sha256 = ?').run(nowTs - 3000, 'sha-ex1');
          prDb.db.prepare('UPDATE extract_cache SET created_at = ? WHERE sha256 = ?').run(nowTs - 2000, 'sha-kp1');
          prDb.db.prepare('UPDATE extract_cache SET created_at = ? WHERE sha256 = ?').run(nowTs - 1000, 'sha-kp2');

          await pruneOrphans({ out: prOut, dataDir: prData, hasJob: () => false, maxAgeMs: 2 * 3600e3, db: prDb, activeCacheKeys: new Set(['inflight']), cacheMaxAgeMs: 30 * 86400e3, maxLessons: 2, maxExtracts: 2 });
          assert.deepEqual([...prDb.listLessonCacheKeys()].sort(), ['keep0001', 'keep0002']);
          assert.equal(existsSync(join(prCache, 'expired1')), false);
          assert.equal(existsSync(join(prCache, 'excess01')), false);
          assert.equal(existsSync(unrefDir), false);
          assert.equal(existsSync(staleOld), false);
          assert.equal(existsSync(join(prCache, 'keep0001')), true);
          assert.equal(existsSync(join(prCache, 'keep0002')), true);
          assert.equal(existsSync(activeDir), true);
          assert.equal(existsSync(freshTmp), true);
          const remExtracts = prDb.db.prepare('SELECT sha256 FROM extract_cache ORDER BY sha256').all().map((r) => r.sha256);
          assert.deepEqual(remExtracts, ['sha-kp1', 'sha-kp2']);
          // Direct pruneCaches returns removed keys
          const prRes = prDb.pruneCaches({ maxLessons: 1, maxExtracts: 1, maxAgeMs: 30 * 86400e3 });
          assert.deepEqual(prRes.removedKeys, ['keep0001']);
          assert.equal(prRes.lessonsRemoved, 1);
          assert.equal(prRes.extractsRemoved, 1);
          prDb.close();
        } finally { rmSync(prDir, { recursive: true, force: true }); }

        // ledger uploads_at index + throttled pruning
        const scLedger = openLedger(scDb.db);
        const ledIdx = scDb.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'uploads'").all().map((r) => r.name);
        assert.ok(ledIdx.includes('uploads_at'));
        assert.equal(scLedger.upload('u-th', 5), true);
        scDb.db.prepare("INSERT INTO uploads (user, at) VALUES ('old-u', ?)").run(Date.now() - 48 * 3600e3);
        assert.equal(scLedger.upload('u-th', 5), true); // throttled: old row not pruned immediately
        assert.equal(scDb.db.prepare("SELECT COUNT(*) AS n FROM uploads WHERE user = 'old-u'").get().n, 1);
        scDb.close();
      } finally { rmSync(scDir, { recursive: true, force: true }); }

      // 3. pruneOrphans cleans orphaned dataDir/lessons dirs while leaving cache/ and active jobs alone
      const opDir = mkdtempSync(join(tmpdir(), 'sc-orphan-'));
      try {
        const outDir = join(opDir, 'out'), dataDir = join(opDir, 'data');
        const oldTime = new Date(Date.now() - 10 * 3600e3);
        const orphanLesson = join(dataDir, 'lessons', 'job-aaaaaaaaaaaa-q01');
        const activeLesson = join(dataDir, 'lessons', 'job-bbbbbbbbbbbb-q01');
        const cacheLesson = join(dataDir, 'cache', 'lessons', 'deadbeef0123');
        for (const d of [outDir, orphanLesson, activeLesson, cacheLesson]) mkdirSync(d, { recursive: true });
        const { utimesSync } = await import('node:fs');
        for (const d of [orphanLesson, activeLesson, cacheLesson]) utimesSync(d, oldTime, oldTime);
        const nRemoved = await pruneOrphans({ out: outDir, dataDir, hasJob: (id) => id === 'bbbbbbbbbbbb', maxAgeMs: 3600e3 });
        assert.equal(nRemoved, 1);
        assert.equal(existsSync(orphanLesson), false);
        assert.equal(existsSync(activeLesson), true);
        assert.equal(existsSync(cacheLesson), true);
      } finally { rmSync(opDir, { recursive: true, force: true }); }

      // 4. pushLive returns immediately after scheduling its 100 ms retry instead of broadcasting premature empty status
      const lvDir = mkdtempSync(join(tmpdir(), 'sc-live-'));
      try {
        writeFileSync(join(lvDir, 'live.json'), JSON.stringify({ status: 'building', built: 0, total: 1, error: null }));
        const { pushLive, watchLive } = createLiveWatcher({ partDir: () => lvDir });
        const writes = [], listeners = {};
        const req = {};
        const res = {
          writableEnded: false, destroyed: false, writableLength: 0,
          writeHead() {}, write(chunk) { writes.push(chunk); }, end() { this.writableEnded = true; },
          on(ev, fn) { listeners[ev] = fn; },
        };
        watchLive(req, res, { id: 'j1', lessons: { q01: { status: 'running' } } }, 'q01', 0);
        await delay(20);
        const before = writes.length;
        await pushLive(lvDir, { status: 'running' }, 1, 0);
        assert.equal(writes.length, before, 'pushLive must return immediately when scheduling retry');
        listeners.close?.();
      } finally { rmSync(lvDir, { recursive: true, force: true }); }

      // 5. runner extract lane isolation + process-group kill on abort
      const rnDir = mkdtempSync(join(tmpdir(), 'sc-runner-'));
      try {
        const counterScript = join(rnDir, 'grandchild.mjs');
        const pidFile = join(rnDir, 'gc.pid');
        writeFileSync(counterScript, `
          import { spawn } from 'node:child_process';
          import { writeFileSync } from 'node:fs';
          const gc = spawn(process.execPath, ['-e', 'setInterval(()=>{},1e6)'], { stdio: 'ignore' });
          writeFileSync(${JSON.stringify(pidFile)}, String(gc.pid));
          setInterval(() => {}, 1e6);
        `);
        const runner = createRunner({ root: rnDir, dataDir: rnDir, engine: counterScript, outDir: rnDir, watchdogMs: 30e3, parallel: 1 });
        // Fill the single model slot and prove extract lane still executes immediately
        let releaseModel;
        const modelStarted = new Promise((r) => runner.enqueue(Object.assign(() => new Promise((res) => { releaseModel = res; r(); }), { job: 'm1', part: 'q01' }), 'model'));
        await modelStarted;
        let extractRan = false;
        await new Promise((r) => runner.enqueue(Object.assign(() => { extractRan = true; r(); }, { job: 'e1', part: 'read' }), 'extract'));
        assert.equal(extractRan, true);
        releaseModel();

        const ac = new AbortController();
        const runP = runner.runCli([], { signal: ac.signal });
        for (let i = 0; i < 40 && !existsSync(pidFile); i++) await delay(25);
        assert.ok(existsSync(pidFile));
        const gcPid = Number(readFileSync(pidFile, 'utf8'));
        ac.abort();
        await runP;
        await delay(100);
        let gcAlive = true;
        try { process.kill(gcPid, 0); } catch { gcAlive = false; }
        if (gcAlive) try { process.kill(gcPid, 'SIGKILL'); } catch {}
        assert.equal(gcAlive, false, 'aborting runCli must kill the entire process group including grandchildren');
      } finally { rmSync(rnDir, { recursive: true, force: true }); }

      // 6. Full job manager integration: shared cache survives A's deletion, B gets $0 hardlinked hit,
      //    answer-key presence shares cache, singleflight coalesces concurrent identical requests (engine runs ONCE) + leader failure fallback,
      //    extract_cache deduplicates identical upload SHA-256, and DELETE pushes 'removed' SSE ONLY to owning user.
      const jmDir = mkdtempSync(join(tmpdir(), 'sc-jm-'));
      const prevStubMs = process.env.STUB_STEP_MS;
      const prevLiveCheck = process.env.APP_LIVE_CHECK;
      try {
        const countFile = join(jmDir, 'engine-runs.log');
        const failFlag = join(jmDir, 'fail-next');
        const wrapEngine = join(jmDir, 'wrap-engine.mjs');
        const stubPath = fileURLToPath(new URL('./stub-engine.mjs', import.meta.url));
        writeFileSync(wrapEngine, `
          import { appendFileSync, existsSync, rmSync } from 'node:fs';
          appendFileSync(${JSON.stringify(countFile)}, process.argv.slice(2).join(' ') + '\\n');
          if (existsSync(${JSON.stringify(failFlag)})) { rmSync(${JSON.stringify(failFlag)}, { force: true }); process.env.STUB_FAIL = process.argv[process.argv.indexOf('--only') + 1]; }
          await import(${JSON.stringify(`file://${stubPath}`)});
        `);
        const replayDir = join(jmDir, 'replay');
        mkdirSync(replayDir, { recursive: true });
        writeFileSync(join(replayDir, 'extract-1.txt'), JSON.stringify({ subject: 'Physics', constants: '', questions: [{ text: 'Find the force for 2 kg at 3 m/s^2.', options: ['6 N', '5 N'] }] }));
        const jmDb = openAppDb(join(jmDir, 'app.sqlite'));
        const userA = jmDb.createUser({ id: 'uA', email: 'a@sc.test', name: 'Alice' });
        const userB = jmDb.createUser({ id: 'uB', email: 'b@sc.test', name: 'Bob' });
        jmDb.setUserPlan('uA', 'pro'); jmDb.setUserPlan('uB', 'pro');
        const jmLedger = openLedger(jmDb.db);
        const pushed = [];
        const jmSse = {
          clientCount: () => 2,
          pushToUser: (uid, ev, data) => pushed.push({ uid, ev, data }),
          pushAll: (ev, data) => pushed.push({ uid: '*', ev, data }),
          closeAll() {},
        };
        process.env.STUB_STEP_MS = '40';
        process.env.APP_LIVE_CHECK = '0';
        const jm = createJobManager({
          config: {
            ROOT: fileURLToPath(new URL('..', import.meta.url)), DATA: jmDir, OUT: join(jmDir, 'out'),
            SHARED_SOLVED: join(jmDir, 'shared'), ENGINE: wrapEngine, EXTRACT_MODEL: `replay:${replayDir}`,
            PLANNER_MODEL: 'stub', SOLVER_MODEL: 'stub', NARRATOR: 'fake', WATCHDOG_MS: 30e3, PARALLEL: 2, SAVE_MS: 10, ACTIVE_LESSONS: 10,
          },
          db: jmDb, ledger: jmLedger, sse: jmSse,
        });

        // 6a. Upload SHA-256 extract_cache dedup: only extract-1.txt exists, so 2nd upload must hit cache without calling extractQuestions
        const mkFile = () => ({ name: 'hw.txt', arrayBuffer: async () => Buffer.from('Sheet: Find the force for 2 kg at 3 m/s^2. Extra notes.') });
        const upA = await jm.createUpload(userA, { file: mkFile(), ext: '.txt' });
        for (let i = 0; i < 100 && upA.lessons?.q01?.status !== 'done'; i++) await delay(30);
        assert.equal(upA.lessons?.q01?.status, 'done');
        const upB = await jm.createUpload(userB, { file: mkFile(), ext: '.txt' });
        for (let i = 0; i < 100 && upB.lessons?.q01?.status !== 'done'; i++) await delay(30);
        assert.equal(upB.lessons?.q01?.status, 'done');
        assert.equal(upB.lessons.q01.fromCache, true);
        assert.equal(upB.lessons.q01.solved?.option, 'B'); // the shared copy keeps its answer card
        assert.ok(jmDb.listUsageEvents('uB').some((e) => e.kind === 'extract' && e.from_cache === 1 && e.usd === 0));
        // Versioned v2: extract_cache keys for both file uploads and non-typed text uploads
        const fileHash = createHash('sha256').update(Buffer.from('Sheet: Find the force for 2 kg at 3 m/s^2. Extra notes.')).digest('hex');
        assert.ok(jmDb.getExtractCache(`v2:${fileHash}`), 'file extract_cache key must use v2: prefix');
        const multiText = '1. Find x if 2x + 3 = 7.\n2. Find y if 3y = 9.';
        const txtHash = createHash('sha256').update(multiText).digest('hex');
        // Pre-populate v2:<sha256> cache to prove createText hits extract_cache cleanly without calling the model
        jmDb.putExtractCache(`v2:${txtHash}`, {
          kind: 'questions', subject: 'maths', constants: '',
          questions: [
            { id: 'q01', number: 1, text: 'Find x if 2x + 3 = 7.', options: [], key: null },
            { id: 'q02', number: 2, text: 'Find y if 3y = 9.', options: [], key: null },
          ],
        });
        const txtJob = await jm.createText(userB, { text: multiText });
        for (let i = 0; i < 100 && txtJob.status !== 'ready'; i++) await delay(30);
        assert.equal(txtJob.status, 'ready');
        assert.equal(txtJob.questions.length, 2);
        assert.ok(jmDb.listUsageEvents('uB').some((e) => e.kind === 'extract' && e.job_id === txtJob.id && e.from_cache === 1));
        // Verify hardlinked bundle (same inode between user B's out and shared cache dir)
        const cacheRows = jmDb.db.prepare('SELECT plan_path FROM lesson_cache').all();
        assert.ok(cacheRows.length >= 1 && cacheRows[0].plan_path.includes(join('cache', 'lessons')));
        assert.equal(statSync(join(jm.partDir(upB.id, 'q01'), 'index.html')).ino, statSync(join(cacheRows[0].plan_path, 'index.html')).ino);

        // 6b. Deleting user A's job preserves shared bundle & pushes 'removed' SSE ONLY to uA
        pushed.length = 0;
        const delRes = await jm.deleteJob(upA);
        assert.equal(delRes.ok, true);
        await delay(90);
        const remEvs = pushed.filter((e) => e.ev === 'removed');
        assert.deepEqual(remEvs.map((e) => [e.uid, e.data.id]), [['uA', upA.id]]);
        assert.equal(pushed.some((e) => e.uid === '*'), false);
        assert.equal(existsSync(join(cacheRows[0].plan_path, 'index.html')), true);
        assert.equal(existsSync(join(cacheRows[0].plan_path, 'ai', 'plan.json')), true);
        // User C with answer key B must NOT hit the unkeyed cached lesson, nor may key C hit key B
        const userC = jmDb.createUser({ id: 'uC', email: 'c@sc.test', name: 'Cara' });
        jmDb.setUserPlan('uC', 'pro');
        const jc = { id: 'c00000000001', userId: 'uC', created: Date.now(), status: 'ready', settings: {}, lessons: {}, questions: [{ id: 'q01', text: 'Find the force for 2 kg at 3 m/s^2.', options: ['6 N', '5 N'], key: 'B' }] };
        jm.map.set(jc.id, jc);
        const hc = await jm.startLesson(jc, 'q01', {}, { user: userC });
        assert.notEqual(hc.cached, true, 'key:B must not hit unkeyed cached lesson');
        for (let i = 0; i < 100 && jc.lessons?.q01?.status !== 'done'; i++) await delay(30);
        assert.equal(jc.lessons.q01.status, 'done');
        const jcDiff = { id: 'c00000000002', userId: 'uC', created: Date.now(), status: 'ready', settings: {}, lessons: {}, questions: [{ id: 'q01', text: 'Find the force for 2 kg at 3 m/s^2.', options: ['6 N', '5 N'], key: 'C' }] };
        jm.map.set(jcDiff.id, jcDiff);
        const hcDiff = await jm.startLesson(jcDiff, 'q01', {}, { user: userC });
        assert.notEqual(hcDiff.cached, true, 'key:C must not hit key:B or unkeyed cached lesson');
        for (let i = 0; i < 100 && jcDiff.lessons?.q01?.status !== 'done'; i++) await delay(30);
        assert.equal(jcDiff.lessons.q01.status, 'done');
        // Different audio signature after creator deletion reuses the shared bundle's ai/plan.json via narrateAgain
        const jd = { id: 'd00000000001', userId: 'uC', created: Date.now(), status: 'ready', settings: { speed: 1.25 }, lessons: {}, questions: [{ id: 'q01', text: 'Find the force for 2 kg at 3 m/s^2.', options: ['6 N', '5 N'] }] };
        jm.map.set(jd.id, jd);
        const hd = await jm.startLesson(jd, 'q01', { speed: 1.25 }, { user: userC });
        assert.equal(hd.ok, true);
        assert.equal(jd.lessons.q01.reused, true);
        for (let i = 0; i < 100 && jd.lessons?.q01?.status !== 'done'; i++) await delay(30);
        assert.equal(jd.lessons.q01.status, 'done');

        // 6b2. Account deletion purges upload-derived lesson_cache rows/bundles while preserving generic topic lessons
        const topicKeep = await jm.createTopic(userC, { topic: 'Snell law refraction' });
        for (let i = 0; i < 100 && topicKeep.job.lessons?.[topicKeep.part]?.status !== 'done'; i++) await delay(30);
        const uploadKeysBefore = jmDb.db.prepare('SELECT key, plan_path FROM lesson_cache WHERE source_job IN (?, ?)').all(jc.id, jcDiff.id);
        const topicKeysBefore = jmDb.db.prepare('SELECT key, plan_path FROM lesson_cache WHERE source_job = ?').all(topicKeep.job.id);
        assert.equal(uploadKeysBefore.length, 2);
        assert.equal(topicKeysBefore.length, 1);
        await jm.purgeAccountCaches([jc, jcDiff, topicKeep.job]);
        for (const r of uploadKeysBefore) {
          assert.equal(jmDb.db.prepare('SELECT COUNT(*) AS n FROM lesson_cache WHERE key = ?').get(r.key).n, 0);
          assert.equal(existsSync(r.plan_path), false);
        }
        assert.equal(jmDb.db.prepare('SELECT COUNT(*) AS n FROM lesson_cache WHERE key = ?').get(topicKeysBefore[0].key).n, 1);
        assert.equal(existsSync(topicKeysBefore[0].plan_path), true);

        // 6c. Singleflight coalescing: two concurrent identical requests run the engine ONCE and both finish cleanly
        const beforeRuns = readFileSync(countFile, 'utf8').trim().split('\n').filter(Boolean).length;
        const sf1 = await jm.createTopic(userA, { topic: 'Lorentz factor derivation' });
        const sf2 = await jm.createTopic(userB, { topic: 'Explain the Lorentz factor derivation please' });
        assert.equal(sf2.coalesced, true);
        for (let i = 0; i < 120 && (sf1.job.lessons?.[sf1.part]?.status !== 'done' || sf2.job.lessons?.[sf2.part]?.status !== 'done'); i++) await delay(30);
        assert.equal(sf1.job.lessons[sf1.part].status, 'done');
        assert.equal(sf2.job.lessons[sf2.part].status, 'done');
        assert.equal(sf2.job.lessons[sf2.part].fromCache, true);
        const afterRuns = readFileSync(countFile, 'utf8').trim().split('\n').filter(Boolean).length;
        assert.equal(afterRuns - beforeRuns, 1, 'singleflight must invoke engine exactly once');

        // 6d. Singleflight failure fallback: if leader fails, waiter runs normally and succeeds
        writeFileSync(failFlag, '1');
        const fl1 = await jm.createTopic(userA, { topic: 'Bernoulli equation intuition' });
        const fl2 = await jm.createTopic(userB, { topic: 'Bernoulli equation intuition' });
        assert.equal(fl2.coalesced, true);
        for (let i = 0; i < 160 && (fl1.job.lessons?.[fl1.part]?.status !== 'failed' || fl2.job.lessons?.[fl2.part]?.status !== 'done'); i++) await delay(30);
        assert.equal(fl1.job.lessons[fl1.part].status, 'failed');
        assert.equal(fl2.job.lessons[fl2.part].status, 'done');

        jm.shutdown();
        await jm.closeAsync();
        jmDb.close();
      } finally {
        if (prevStubMs === undefined) delete process.env.STUB_STEP_MS; else process.env.STUB_STEP_MS = prevStubMs;
        if (prevLiveCheck === undefined) delete process.env.APP_LIVE_CHECK; else process.env.APP_LIVE_CHECK = prevLiveCheck;
        rmSync(jmDir, { recursive: true, force: true });
      }

      console.log('ok server-cache-jobs: shared bundles, hardlinks, key isolation, singleflight + failure fallback, extract_cache SHA-256 dedup, topicKey order/semantics, pruneCaches + orphan/account cache GC, covering indexes, O(1) daily budget cache, quiz_spare rollup, owner-only removed SSE, pushLive retry return, extract lane & process-group kill');
    }

    // ── routes-security-hardening: quotas, pre-multipart rate limit, cached topic bucket, auth hardening, atomic delete, robust lessons/cheatsheet, SSE backpressure, idempotent headers, change signal ──
    {
      const { Readable } = await import('node:stream');
      const { createAccountRoutes } = await import('./routes/account.mjs');
      const { createAuthRoutes } = await import('./routes/auth.mjs');
      const { createJobsRoutes } = await import('./routes/jobs.mjs');
      const { createLessonsRoutes } = await import('./routes/lessons.mjs');
      const { securityHeaders } = await import('./http.mjs');
      const { createSseHub } = await import('./sse.mjs');
      const { openLedger } = await import('./ledger.mjs');
      const { makeChange } = await import('../engine/ai/change.mjs');

      const invoke = async (handler, method, rawUrl, user, { body = null, headers = {}, onBodyRead = null, closeAfter = false } = {}) => {
        const resHeaders = new Map();
        let status = 0, payload = '', ended = false, closeCb = null;
        const chunks = body == null ? [] : [Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))];
        const req = new Readable({
          read() {
            if (onBodyRead) onBodyRead();
            for (const c of chunks) this.push(c);
            this.push(null);
          },
        });
        req.method = method;
        req.headers = { 'content-type': 'application/json', ...(body != null && !headers['content-length'] && { 'content-length': String(chunks.reduce((n, c) => n + c.length, 0)) }), ...headers };
        req.socket = { remoteAddress: headers['x-test-ip'] || '10.2.3.4' };
        const res = {
          req, headersSent: false, writableEnded: false, writableFinished: false, destroyed: false,
          setHeader: (k, v) => resHeaders.set(String(k).toLowerCase(), v),
          getHeader: (k) => resHeaders.get(String(k).toLowerCase()),
          hasHeader: (k) => resHeaders.has(String(k).toLowerCase()),
          appendHeader: (k, v) => { const key = String(k).toLowerCase(); const prev = resHeaders.get(key); resHeaders.set(key, prev ? [].concat(prev, v) : [v]); },
          writeHead: (code, h = {}) => { status = code; res.headersSent = true; for (const [k, v] of Object.entries(h)) resHeaders.set(k.toLowerCase(), v); },
          end: (data) => { if (data) payload += data.toString(); ended = true; res.writableEnded = true; res.writableFinished = true; if (closeAfter && closeCb) closeCb(); },
          on: (ev, cb) => { if (ev === 'close') closeCb = cb; },
          off: () => {},
          destroy: () => { res.destroyed = true; },
        };
        let handled = false;
        try {
          handled = await handler(req, res, new URL(`http://local${rawUrl}`), user);
        } catch (e) {
          handled = true;
          status = e?.status || 500;
          payload = JSON.stringify({ error: e?.message || 'internal error' });
          ended = true;
        }
        for (let i = 0; i < 40 && handled && !ended && !res.destroyed; i++) await delay(5);
        let jsonBody = null;
        try { jsonBody = payload ? JSON.parse(payload) : null; } catch {}
        return { handled, status, text: payload, json: jsonBody, headers: resHeaders };
      };

      const rhDir = mkdtempSync(join(tmpdir(), 'rh-test-'));
      try {
        // 1. securityHeaders is idempotent once x-content-type-options is set
        let hdrSets = 0;
        const mockHdrs = new Map();
        const mockRes = {
          hasHeader: (k) => mockHdrs.has(k.toLowerCase()),
          setHeader: (k, v) => { hdrSets++; mockHdrs.set(k.toLowerCase(), v); },
        };
        securityHeaders(null, mockRes);
        const firstCount = hdrSets;
        securityHeaders(null, mockRes);
        assert.ok(firstCount > 0 && hdrSets === firstCount, 'securityHeaders must skip duplicate calls');

        // 2. SSE hub keeps 300 KB clients and drops slow clients above 2 MB backpressure
        const hub = createSseHub({ heartbeatMs: 60e3 });
        let destroyed = false;
        const slowReq = { socket: {} };
        const slowRes = {
          headersSent: false, writableEnded: false, destroyed: false, writableLength: 0,
          writeHead() { this.headersSent = true; },
          flushHeaders() {},
          on() {},
          write() {},
          end() { this.writableEnded = true; },
          destroy() { destroyed = true; this.destroyed = true; },
        };
        hub.addClient('slow-u', slowReq, slowRes);
        slowRes.writableLength = 300 * 1024;
        hub.pushToUser('slow-u', 'job', { id: 'ok' });
        assert.equal(destroyed, false, 'SSE client at 300 KB must not be evicted');
        slowRes.writableLength = 2 * 1024 * 1024 + 1;
        hub.pushToUser('slow-u', 'job', { id: 'x' });
        assert.equal(destroyed, true, 'SSE client above 2 MB backpressure must be evicted');
        assert.equal(hub.clientCount('slow-u'), 0);
        hub.closeAll();

        // 3. Auth hardening: send failure rolls back code + rate limits; concurrent startEmail honors cooldown; native google/apple IP rate-limited
        const aDb = openAppDb(join(rhDir, 'auth.sqlite'));
        let failMail = true, fakeNow = 1_700_000_000_000, holdMail = null;
        const sentCodes = [];
        const aAuth = createAuth({
          db: aDb, ownerEmail: 'owner@rh.test', now: () => fakeNow,
          mailer: { sendCode: async (to, code) => { if (holdMail) await holdMail; if (failMail) throw new Error('smtp down'); sentCodes.push({ to, code }); } },
        });
        await assert.rejects(aAuth.startEmail({ headers: {}, socket: { remoteAddress: '9.9.9.9' } }, 'fail@rh.test'), /smtp down/);
        assert.throws(() => aAuth.verifyEmail('fail@rh.test', '123456'), /expired/, 'failed mail must not persist code');
        failMail = false;
        // Concurrent startEmail for the same email hits resend cooldown instead of double-sending
        let releaseMail;
        holdMail = new Promise((r) => { releaseMail = r; });
        const pFirst = aAuth.startEmail({ headers: {}, socket: { remoteAddress: '7.7.7.7' } }, 'race@rh.test');
        const pSecond = await aAuth.startEmail({ headers: {}, socket: { remoteAddress: '7.7.7.7' } }, 'race@rh.test');
        assert.equal(pSecond.resendIn, 30);
        releaseMail(); holdMail = null;
        await pFirst;
        assert.equal(sentCodes.filter((x) => x.to === 'race@rh.test').length, 1, 'concurrent startEmail must send only once');
        // Same IP & email can immediately retry without hitting resend cooldown or losing a rate-limit slot
        for (let i = 0; i < 20; i++) await aAuth.startEmail({ headers: {}, socket: { remoteAddress: '9.9.9.9' } }, `ok${i}@rh.test`);
        await assert.rejects(aAuth.startEmail({ headers: {}, socket: { remoteAddress: '9.9.9.9' } }, 'ok20@rh.test'), { status: 429 });
        const authHandler = createAuthRoutes({ auth: aAuth });
        for (let i = 0; i < 30; i++) {
          const r = await invoke(authHandler, 'POST', '/api/auth/native/google', null, { body: { idToken: 'a.b.c', nonce: 'n' }, headers: { 'x-test-ip': '8.8.8.8' } });
          assert.notEqual(r.status, 429);
        }
        assert.equal((await invoke(authHandler, 'POST', '/api/auth/native/google', null, { body: { idToken: 'a.b.c', nonce: 'n' }, headers: { 'x-test-ip': '8.8.8.8' } })).status, 429);
        assert.equal((await invoke(authHandler, 'POST', '/api/auth/native/apple', null, { body: { idToken: 'a.b.c', nonce: 'n' }, headers: { 'x-test-ip': '8.8.8.8' } })).status, 429);
        aDb.close();

        // 4. DELETE /api/account pre-checks ALL jobs before deleting job #1, and purges upload caches when idle
        const { isJobBusy } = await import('./jobs.mjs');
        const delCalls = [];
        const busyUser = { id: 'u-del', role: 'student', plan: 'free' };
        const accHandler = createAccountRoutes({
          db: { deleteUser: () => delCalls.push('deleteUser') },
          auth: { endSession: () => delCalls.push('endSession') },
          billing: null,
          jobs: {
            isJobBusy,
            listForUser: () => [
              { id: '111111111111', status: 'ready', lessons: {} },
              { id: '222222222222', status: 'ready', lessons: { q01: { status: 'running' } } },
            ],
            deleteJob: async (j) => { delCalls.push(`del:${j.id}`); return { ok: true }; },
            purgeAccountCaches: async (js) => { delCalls.push(`purge:${js.map((j) => j.id).join(',')}`); },
          },
        });
        const delRes = await invoke(accHandler, 'DELETE', '/api/account', busyUser);
        assert.equal(delRes.status, 409);
        assert.deepEqual(delCalls, [], 'DELETE /api/account must not delete job #1 when job #2 is busy');
        const idleAccHandler = createAccountRoutes({
          db: { deleteUser: () => delCalls.push('deleteUser') },
          auth: { endSession: () => delCalls.push('endSession') },
          billing: null,
          jobs: {
            isJobBusy,
            listForUser: () => [{ id: '111111111111', status: 'ready', lessons: {} }],
            deleteJob: async (j) => { delCalls.push(`del:${j.id}`); return { ok: true }; },
            purgeAccountCaches: async (js) => { delCalls.push(`purge:${js.map((j) => j.id).join(',')}`); },
          },
        });
        assert.equal((await invoke(idleAccHandler, 'DELETE', '/api/account', busyUser)).status, 200);
        assert.deepEqual(delCalls, ['del:111111111111', 'purge:111111111111', 'deleteUser', 'endSession']);

        // 5. Jobs routes: quotaCheck on POST /api/jobs & uncached POST /api/topics, pre-multipart rate check, cached topics skip upload bucket, compileCourseCheatsheet honors tz + caches 15s
        const jDb = openAppDb(join(rhDir, 'jobs.sqlite'), { dailyUsdCap: 0.01 });
        const jLed = openLedger(jDb.db);
        const okUser = jDb.createUser({ id: 'u-ok', email: 'ok@rh.test', name: 'Ok' });
        jDb.recordUsage({ userId: 'other-u', kind: 'lesson', model: 'm', usd: 0.5, fromCache: 0 });
        const freshDb = openAppDb(join(rhDir, 'jobs2.sqlite'), { dailyUsdCap: 100 });
        const freshLed = openLedger(freshDb.db);
        const poorUser = freshDb.createUser({ id: 'u-poor', email: 'poor@rh.test', name: 'Poor' });
        const uLim = freshDb.createUser({ id: 'u-lim', email: 'lim@rh.test', name: 'Lim' });
        freshDb.recordUsage({ userId: poorUser.id, kind: 'lesson', model: 'm', usd: 1.0, fromCache: 0 });
        const jCreated = [];
        const seenTz = [];
        const jobsCfg = { DATA: rhDir, UPLOADS_PER_HOUR: 2, ACTIVE_LESSONS: 1, NARRATOR: 'fake', PLANNER_MODEL: 'stub' };
        const jMock = {
          map: new Map(), get: (id) => jMock.map.get(id) || null,
          canAccess: () => true, listForUser: () => [], libraryPayload: () => ({ jobs: [] }),
          publicJob: (j) => j, publicJobFor: (_u, j) => j, tutorContext: () => null,
          isTopicCached: (_u, o) => o.topic === 'Cached Topic',
          createTopic: async (u, o) => { jCreated.push(o.topic); return { ok: true, cached: o.topic === 'Cached Topic', part: 't01-topic', job: { id: 'aaaaaaaaaaaa', userId: u.id, lessons: {} } }; },
          createText: async (u) => ({ id: 'bbbbbbbbbbbb', userId: u.id, lessons: {} }),
          createUpload: async (u) => ({ id: 'cccccccccccc', userId: u.id, lessons: {} }),
        };
        const memMock = { course: (uid, cid) => (cid === '123456123456' ? { id: cid, name: 'Physics', exam: '', exams: [] } : null) };
        const learnMock = {
          overview: (tz) => { seenTz.push(tz); return { concepts: [], mistakeRadar: [] }; },
          readinessFor: () => null,
        };
        const jobsHandler = createJobsRoutes({ config: jobsCfg, db: jDb, ledger: jLed, sse: { addClient() {} }, jobs: jMock, learning: learnMock, memory: memMock });
        const limHandler = createJobsRoutes({ config: jobsCfg, db: freshDb, ledger: freshLed, sse: { addClient() {} }, jobs: jMock, learning: learnMock, memory: memMock });

        // Over monthlyUsd (server under daily cap) -> 402 on POST /api/jobs (without parsing body) & uncached POST /api/topics (no orphan created)
        let bodyReadPoor = false;
        assert.equal((await invoke(limHandler, 'POST', '/api/jobs', poorUser, { body: 'x', headers: { 'content-type': 'multipart/form-data; boundary=x' }, onBodyRead: () => { bodyReadPoor = true; } })).status, 402);
        assert.equal(bodyReadPoor, false);
        assert.equal((await invoke(limHandler, 'POST', '/api/topics', poorUser, { body: { topic: 'Uncached Topic' } })).status, 402);
        assert.deepEqual(jCreated, []);

        // Over daily budget -> 503 on uncached POST /api/topics, while $0 cached topic still succeeds without burning upload bucket
        assert.equal((await invoke(jobsHandler, 'POST', '/api/topics', okUser, { body: { topic: 'Uncached Topic' } })).status, 503);
        assert.equal((await invoke(jobsHandler, 'POST', '/api/topics', okUser, { body: { topic: 'Cached Topic' } })).status, 200);
        assert.equal(jLed.canUpload(okUser.id, 2), true);
        assert.equal(jDb.db.prepare('SELECT COUNT(*) AS n FROM uploads WHERE user = ?').get(okUser.id).n, 0, 'cached topic must not consume upload bucket');

        // Pre-multipart rate check rejects POST /api/jobs before reading body
        let bodyReadLimited = false;
        freshLed.upload(uLim.id, 2); freshLed.upload(uLim.id, 2);
        assert.equal((await invoke(limHandler, 'POST', '/api/jobs', uLim, { body: 'big-body', headers: { 'content-type': 'multipart/form-data; boundary=x' }, onBodyRead: () => { bodyReadLimited = true; } })).status, 429);
        assert.equal(bodyReadLimited, false, 'rate-limited POST /api/jobs must reject before parsing body');

        // compileCourseCheatsheet honors tz and caches for 15s
        const c1 = await invoke(jobsHandler, 'GET', '/api/courses/123456123456/cheatsheet?tz=-180', okUser);
        const c2 = await invoke(jobsHandler, 'GET', '/api/courses/123456123456/cheatsheet?tz=-180', okUser);
        assert.equal(c1.status, 200);
        assert.equal(c2.status, 200);
        assert.deepEqual(seenTz, [-180], 'compileCourseCheatsheet must pass clamped tz and reuse 15s cache');

        // 6. Real createTopic orphan rollback when active-lesson limit rejects startLesson (including courseId DB persistence)
        const otDb = openAppDb(join(rhDir, 'ot.sqlite'), { dailyUsdCap: 100 });
        const otLed = openLedger(otDb.db);
        const otUser = otDb.createUser({ id: 'u-ot', email: 'ot@rh.test', name: 'Ot' });
        otLed.start(otUser.id, 'busy-1', 1);
        const otMem = { get: () => ({ courses: [{ id: 'c1', name: 'Physics' }] }), lessonVariant: () => '' };
        const otJobs = createJobManager({
          config: { ROOT: fileURLToPath(new URL('..', import.meta.url)), DATA: join(rhDir, 'ot-data'), OUT: join(rhDir, 'ot-out'), SHARED_SOLVED: join(rhDir, 'ot-shared'), ENGINE: 'app/stub-engine.mjs', EXTRACT_MODEL: 'stub', PLANNER_MODEL: 'stub', SOLVER_MODEL: 'stub', NARRATOR: 'fake', WATCHDOG_MS: 30e3, PARALLEL: 1, SAVE_MS: 10, ACTIVE_LESSONS: 1 },
          db: otDb, ledger: otLed, memory: otMem, sse: { clientCount: () => 0, pushToUser() {}, pushAll() {}, closeAll() {} },
        });
        const otRes = await otJobs.createTopic(otUser, { topic: 'Orphan prevention test', courseId: 'c1' });
        assert.equal(otRes.ok, false);
        assert.equal(otRes.status, 429);
        assert.equal(otJobs.listForUser(otUser).length, 0, 'failed createTopic must not leave an orphan job');
        assert.equal(otDb.listAllJobs().length, 0, 'failed createTopic with courseId must purge SQLite job row');
        assert.equal(readdirSync(join(rhDir, 'ot-data', 'jobs')).length, 0, 'failed createTopic must remove its temp job dir');
        otJobs.shutdown(); await otJobs.closeAsync(); otDb.close();

        // 7. Lessons routes: quotaCheck on POST /changes, GET /changes skips corrupt/missing seg, POST /resume skips <1s unchanged writes
        const lsJobId = 'eeeeeeeeeeee', lsPart = 'q01-quick';
        const lsDir = join(rhDir, 'ls-part'), lsSeg = join(lsDir, 'seg');
        mkdirSync(lsSeg, { recursive: true });
        writeFileSync(join(lsDir, 'changes.json'), JSON.stringify([
          { id: 1, kind: 'detour', after: 's0', title: 'Bad seg', segs: [1011] },
          { id: 2, kind: 'detour', after: 's0', title: 'Good seg', segs: [1021, 9999] },
        ]));
        writeFileSync(join(lsSeg, '1011.json'), '{not-json');
        writeFileSync(join(lsSeg, '1021.json'), JSON.stringify({ k: 1021, title: 'Ok' }));
        const resumeWrites = [];
        const lsJob = { id: lsJobId, userId: poorUser.id, status: 'ready', lessons: { [lsPart]: { status: 'done', resume: { t: 10, at: 1, done: false } } } };
        const lsJobs = {
          get: (id) => (id === lsJobId ? lsJob : null),
          canAccess: () => true,
          partDir: () => lsDir,
          tutorContext: () => ({ plan: { boards: [{ title: 'B0' }] } }),
          updateResume: (_j, _p, r) => { resumeWrites.push(r); lsJob.lessons[lsPart].resume = r; },
        };
        const lsHandler = createLessonsRoutes({ config: { DATA: rhDir, TUTOR_MODEL: 'stub' }, db: freshDb, jobs: lsJobs, learning: { watched() {}, changed() {} } });
        assert.equal((await invoke(lsHandler, 'POST', `/api/jobs/${lsJobId}/lessons/${lsPart}/changes`, poorUser, { body: { board: 's0', kind: 'detour' } })).status, 402);
        const chGet = await invoke(lsHandler, 'GET', `/api/jobs/${lsJobId}/lessons/${lsPart}/changes`, poorUser);
        assert.equal(chGet.status, 200);
        assert.equal(chGet.json.changes.length, 1);
        assert.deepEqual(chGet.json.changes[0].segs.map((s) => s.k), [1021]);
        assert.equal((await invoke(lsHandler, 'POST', `/api/jobs/${lsJobId}/lessons/${lsPart}/resume`, poorUser, { body: { t: 10.6, done: false } })).status, 200);
        assert.equal(resumeWrites.length, 0, '<1s unchanged resume must skip DB write');
        assert.equal(lsJob.lessons[lsPart].resume.t, 10.6);
        assert.equal((await invoke(lsHandler, 'POST', `/api/jobs/${lsJobId}/lessons/${lsPart}/resume`, poorUser, { body: { t: 11.2, done: false } })).status, 200);
        assert.equal(resumeWrites.length, 1, 'cumulative >=1s drift from last saved resume must persist');
        assert.equal((await invoke(lsHandler, 'POST', `/api/jobs/${lsJobId}/lessons/${lsPart}/resume`, poorUser, { body: { t: 11.5, done: true } })).status, 200);
        assert.equal(resumeWrites.length, 2, 'done state change must persist even when |dt| < 1s');
        lsJob.lessons[lsPart] = { status: 'done' };
        assert.equal((await invoke(lsHandler, 'POST', `/api/jobs/${lsJobId}/lessons/${lsPart}/resume`, poorUser, { body: { t: 0.2, done: false } })).status, 200);
        assert.equal(resumeWrites.length, 3, 'first-ever resume save must persist');

        // 8. makeChange honors an aborted AbortSignal before writing prompt files
        const ac = new AbortController();
        ac.abort(new Error('client disconnected'));
        const mcOut = join(rhDir, 'mc-abort');
        await assert.rejects(makeChange({ plan: { boards: [{ title: 'B', role: 'concept', beats: [] }], facts: {}, colors: {}, key_sentence: 'k' }, bi: 0, kind: 'detour', request: 'x', llm: 'stub', lesson: {}, outDir: mcOut, n: 1, signal: ac.signal, log: () => {} }), /client disconnected/);
        assert.equal(existsSync(join(mcOut, 'ai', 'change-1-1.prompt.txt')), false);

        freshDb.close(); jDb.close();
      } finally {
        rmSync(rhDir, { recursive: true, force: true });
      }
      console.log('ok routes-security-hardening: media speech allowlist + transitive imports, quotas & pre-multipart rate limit, cached topic skips upload bucket, orphan createTopic rollback, auth rollback & native IP limit, atomic account DELETE + cache purge, corrupt seg skip, <1s resume dedup, cheatsheet tz + cache, SSE 2 MB cap, idempotent securityHeaders, change abort signal');
    }
  } catch (e) {
    console.error(v2Out);
    throw e;
  } finally {
    await stopV2();
    rmSync(v2Data, { recursive: true, force: true });
  }
}
