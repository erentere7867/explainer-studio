// The stage: lesson code run for real in its closed page, timed, looked at and drawn.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { closeBrowser, openStudio } from './studio.mjs';
import { fullest, layOut, onStage, stills, valueAt } from './timeline.mjs';
import { RATE } from '../tts.mjs';
import { guessed, soundtrack } from './voice.mjs';

const studio = await openStudio();
after(async () => { await studio.close(); await closeBrowser(); });
const run = async (...codes) => { const r = await studio.run(codes.map((code, i) => ({ name: `0${i + 1}.js`, code }))); if (r.error) throw new Error(`${r.error.file}:${r.error.line} ${r.error.message}`); return r; };
const said = (lesson, t) => onStage(lesson, t).map((x) => x.said);

test('what a lesson does happens with the words that speak of it, and stands there until it is taken away', async () => {
  const { lesson } = await run(`part('One');
const f = math(tex\`x + 1\`, { at: [960, 300] }), g = text('gone', { at: [400, 700] });
say('First comes the formula.', { 'the formula': () => f.show() });
g.show();
say('Now it changes.', { changes: () => f.become(tex\`x + 2\`) });
keep({ f });`, `part('Two');
say('It is still here.', () => kept.f.pulse());`), [one, two, three] = lesson.says;
  assert.deepEqual(said(lesson, one.t0), []);
  assert.deepEqual([said(lesson, one.rest), said(lesson, two.rest), said(lesson, three.rest)], [['x + 1', 'gone'], ['x + 2', 'gone'], ['x + 2']]); // what is not kept leaves with its part
  const born = lesson.things.find((x) => x.said === 'x + 1').b;
  assert.ok(born > one.t0 + 0.3 && born < one.t1);
  assert.deepEqual([lesson.parts.map((p) => p.title), said(lesson, lesson.dur), fullest(lesson)], [['One', 'Two'], ['x + 2'], one.rest]);
});

test('a region holds what is put inside it, made smaller when it has to be; lists are kept, and a part may reuse a shared name', async () => {
  const { raw, error } = await studio.run([{ name: 'shared.js', code: 'const size = 90;' }, { name: '01-a.js', code: `part('A'); const size = 40, f = math(tex\`a + b + c + d + e + f + g = h\`, { size: 200, inside: [100, 100, 700, 300] }), l = text('x', { size, inside: [100, 400, 700, 500], align: 'left' });
say('Look.', () => { f.show(); l.show(); if (f.left < 99 || f.right > 701 || Math.abs(f.cx - 400) > 1 || Math.abs(l.left - 100) > 1 || Math.abs(l.cy - 450) > 1) throw new Error([f.left, f.right, l.left, l.cy].join()); });
keep({ both: [f, l] });` }, { name: '02-b.js', code: "part('B'); say('Still here.', () => kept.both[1].pulse());" }]);
  assert.equal(error, undefined, error?.message);
  assert.equal(raw.things.length, 2);
});

test('a matrix computes its row steps exactly', async () => {
  const { lesson } = await run(`part('M'); const M = matrix([[2, 1], [1, 3]], { at: [960, 400] }); say('A matrix.', () => M.show()); say('Halve and add.', () => M.addRow(1, '-1/2', 0));`);
  assert.deepEqual(lesson.says.map((s) => said(lesson, s.rest)[0]), ['[2 1; 1 3]', '[2 1; 0 5/2]']);
});

test('covering an entry lights up its minor, a number counts, and words find a free place beside their point', async () => {
  const { lesson } = await run(`part('A'); const M = matrix([[3, 2, 1], [0, 4, -1], [2, 1, 0]], { at: [400, 300] }), n = counter(5, { at: [1600, 200], decimals: 1 });
say('One.', () => { M.show(); n.show(); if (M.cover(0, 1).pieces.length !== 4) throw new Error('the minor'); });
say('Two.', () => { M.uncover(); over(1, (t) => n.to(5 - 5 * t)); });
clear(); const seen = []; say('Three.', () => { cascade([0, 1, 2], (i) => { seen.push(i); dot([100 * i + 100, 900]).show(); }); if (seen.join() !== '0,1,2') throw new Error(seen.join());
  const ax = axes({ x: [0, 4], y: [0, 4], at: [960, 480] }); ax.show(); ax.grid().show(); ax.line([0, 0], [4, 4]).show(); ax.line([0, 4], [4, 0]).show(); ax.label('crossing', [2, 2]).show(); });`), [one, two] = lesson.says, counts = (t) => valueAt(5, lesson.things.find((x) => x.dec === 1).tr.n || [], t);
  assert.deepEqual([counts(one.rest), Math.round(counts(two.rest))], [5, 0]);
  assert.deepEqual((await studio.inspect(lesson)).problems, []);
});

test('what cannot work is said with its file and line', async () => {
  const fault = async (code) => { const { error } = await studio.run([{ name: 'shared.js', code: 'const size = 60;\n' }, { name: '01-a.js', code }]); return `${error.file}:${error.line} ${error.message}`; };
  assert.match(await fault("part('A');\nmath('x', { sise: 3 });"), /^01-a\.js:2 math\(\) does not know the option "sise": it takes size, /);
  assert.match(await fault("part('A');\n\nsay('Hello there.', { 'good bye': () => {} });"), /^01-a\.js:3 the cue "good bye" is not in what is said/);
  assert.match(await fault("part('A');\nsay('So x² = 4.');"), /^01-a\.js:2 the voice reads words, not "²"/);
  assert.match(await fault("say('No part yet.');"), /begin the file with part/);
});

test('a calculation grows downwards, each step with its reason, and makes room for the next', async () => {
  const { lesson } = await run(`part('A'); const w = working({ inside: [100, 100, 900, 460] });
say('One.', () => w.add('a = 1', 'given')); say('Two.', () => w.add('b = 2', 'twice as much')); say('Three.', () => { const f = w.add('c = 3'); if (f.bottom > 460 || w.lines.length !== 2) throw new Error([f.bottom, w.lines.length].join()); });`);
  assert.deepEqual(lesson.says.map((s) => said(lesson, s.rest)), [['a = 1', 'given'], ['a = 1', 'given', 'b = 2', 'twice as much'], ['b = 2', 'twice as much', 'c = 3']]);
});

test('what a student could not read is found: on top of each other, off the stage, too small, crossed by a line, behind a shape', async () => {
  const { lesson } = await run(`part('A'); say('Look.', () => { text('one two three', { at: [900, 400] }).show(); text('four five six', { at: [920, 410] }).show(); text('off the edge', { at: [1900, 700] }).show(); text('tiny', { at: [300, 200], size: 14 }).show(); text('fine', { at: [300, 800] }).show(); });`);
  const { problems, roomy } = await studio.inspect(lesson), found = problems.map((p) => p.what).join('\n');
  assert.match(found, /one two three.*four five six.*lie on top of each other/); assert.match(found, /off the edge.*runs off the stage/); assert.match(found, /tiny.*too small/); assert.doesNotMatch(found, /fine/);
  const lines = `arrow([100, 100], [900, 700]).show(); text('crossed', { at: [500, 400] }).show(); text('clear', { at: [300, 700] }).show(); text('buried', { at: [1400, 400] }).show(); rect(400, 200, { fill: 'blue', at: [1400, 400] }).show(); text('on it', { at: [1400, 450] }).show();`;
  const drawn = (await studio.inspect((await run(`part('A'); say('Look.', () => { ${lines} });`)).lesson)).problems.map((p) => p.what);
  assert.equal(drawn.length, 2, drawn.join('\n')); assert.match(drawn[0], /a line runs through "crossed"/); assert.match(drawn[1], /"buried" is hidden behind a shape/);
  assert.deepEqual([roomy, (await studio.inspect((await run("part('A'); say('Look.', () => circle(200, { at: [400, 300] }).show());")).lesson)).roomy.map((r) => r.across)], [[], [true, false]]);
  const [picture] = await studio.pictures(lesson, [{ t: lesson.says[0].rest, label: 'Look.' }], { across: 1, down: 1, width: 640 });
  assert.equal(picture.subarray(0, 3).toString('hex'), 'ffd8ff');
});

test('a long stretch in which nothing happens on the stage is found', async () => {
  const { lesson } = await run(`part('A'); const a = dot([300, 300]); say('Here.', () => a.show()); wait(20); say('There.', () => a.pulse());`), found = stills(lesson, 12);
  assert.deepEqual([found.length, Math.round(found[0].to - found[0].from), stills(lesson, 30)], [1, 20, []]);
});

test('the lesson takes the voice\'s own time; a word is shown one way and read another', async () => {
  const text = 'It starts at [[v₀|v zero]] and falls.', { raw } = await run(`part('A'); const a = dot([300, 300]), b = dot([600, 300]); say('${text}', { 'v₀': () => a.show(), falls: () => b.show() }); say('Then it stops.');`);
  const [speech, last] = guessed(raw.says.map((s) => s.text)), slow = { ...speech, dur: speech.dur * 2, at: (i) => speech.at(i) * 2 };
  assert.equal(speech.shown, 'It starts at v₀ and falls.');
  const fast = layOut(raw, [speech, last]), late = layOut(raw, [slow, last]), born = (l) => l.things.map((t) => t.b - l.says[0].t0);
  assert.ok(born(late).every((b, i) => Math.abs(b - 2 * born(fast)[i]) < 0.15), JSON.stringify([born(fast), born(late)]));
  assert.ok(late.says[1].t0 - fast.says[1].t0 > speech.dur - 0.1);
  assert.equal(valueAt(0, [[1, 2, 10, 1]], 1.5), 5);
});

test('a recorded lesson is as loud as speech should be, whatever the voice, and in time with its picture', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loud-')), file = join(dir, 'voice.m4a'), dur = 3.5, t0s = [0.5, 4.5], lesson = { dur: 8.3, says: t0s.map((t0) => ({ t0 })) };
  try {
    for (const level of [0.55, 0.12]) { // syllables that start hard and fade, five a second: peaks far over their average, as speech has
      const pcm = Buffer.alloc(dur * RATE * 2);
      for (let i = 0; i < dur * RATE; i++) pcm.writeInt16LE(Math.round(32767 * level * Math.exp(-(i % (RATE / 5)) / (RATE / 16)) * Math.sin((2 * Math.PI * 400 * i) / RATE)), i * 2);
      await soundtrack(lesson, t0s.map(() => ({ pcm })), file);
      const [, length, lufs, peak] = /Duration: (\S+),[^]*Summary:[^]*I:\s+(\S+) LUFS[^]*Peak:\s+(\S+) dBFS/.exec(spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-'], { encoding: 'utf8' }).stderr);
      assert.ok(lufs > -17 && lufs < -15 && peak < -1, `${lufs} LUFS, true peak ${peak}`);
      const raw = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 's16le', 'pipe:1'], { maxBuffer: 1e7 }).stdout, sound = new Int16Array(raw.buffer, raw.byteOffset, raw.length / 2);
      assert.equal(length, '00:00:08.30');
      const peakAt = (t) => { const from = Math.round((t - 0.05) * RATE), part = sound.subarray(from, from + RATE / 10).map(Math.abs); return (from + part.indexOf(Math.max(...part))) / RATE; };
      for (const t of t0s) assert.ok(Math.abs(peakAt(t) - t - 0.0006) < 0.0015, `${t}: ${peakAt(t)}`); // the first crest of 400 Hz comes 0.6 ms in
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
