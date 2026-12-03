// A plausible two weeks of one student, backdated, for the browser check (not part of the app).
import { DAY, openLearner } from '../../../../../app/learner.mjs';
const L = openLearner('/tmp/ws4-data/learner.sqlite'), u = 'owner', now = Date.now();
const at = (d) => now - d * DAY;
const tit = { job: '376d4f8e9009', part: 'q01-quick', concepts: ['titration', 'mole fraction'] };
const net = { job: '522e73dc24ef', part: 'q01', concepts: ['net ionic equation'] };
const rie = { job: 'dc5cf9087b3f', part: 'q01-quick', concepts: ['left-endpoint riemann sum'] };
const red = { job: '36df9141724e', part: 'q05', concepts: ['redox titration', 'mass percent'] };
const ev = [
  [12, 'finished', net, {}], [11, 'quiz', net, { o: 1 }], [8, 'review', net, { o: 1 }], [2, 'review', net, { o: 1 }],
  [9, 'finished', rie, {}], [8, 'quiz', rie, { o: 1 }], [5, 'review', rie, { o: 0.6 }],
  [5, 'finished', tit, {}], [4.9, 'lost', { ...tit, concepts: ['titration'] }, {}], [4.8, 'quiz', tit, { o: 0, data: { mistake: 'the 29.58 mL is not converted to litres' } }],
  [3, 'lost', { ...tit, concepts: ['titration'] }, {}],
  [1, 'finished', red, {}], [0.9, 'check', red, { o: 1 }],
];
ev.forEach(([d, kind, src, extra], i) => L.record(u, { kind, at: at(d), ...src, ...extra, ref: `seed-${i}` }));
for (const s of L.states(u)) console.log(s.concept.padEnd(28), kindOf(s));
function kindOf(s) { return `due in ${((s.due - now) / DAY).toFixed(1)} d, gap ${s.gap.toFixed(1)}, lost ${s.lost}, wrong ${s.wrong}`; }
console.log(L.learnerProfile(u, ['titration', 'mole fraction']));
L.close();
