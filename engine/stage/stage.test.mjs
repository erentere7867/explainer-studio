// The stage: lesson code run for real in its closed page, timed, looked at and drawn.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { closeBrowser, openStudio } from './studio.mjs';
import { fullest, layOut, movement, onStage, stills, valueAt } from './timeline.mjs';
import { RATE } from '../tts.mjs';
import { guessed, soundtrack } from './voice.mjs';

const studio = await openStudio();
after(async () => { await studio.close(); await closeBrowser(); });
const run = async (...codes) => { const r = await studio.run(codes.map((code, i) => ({ name: `0${i + 1}.js`, code }))); if (r.errors.length) throw new Error(r.errors.map((e) => `${e.file}:${e.line} ${e.message}`).join('\n')); return r; };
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
  const { raw, errors } = await studio.run([{ name: 'shared.js', code: 'const size = 90;' }, { name: '01-a.js', code: `part('A'); const size = 40, f = math(tex\`a + b + c + d + e + f + g = h\`, { size: 200, inside: [100, 100, 700, 300] }), l = text('x', { size, inside: [100, 400, 700, 500], align: 'left' });
say('Look.', () => { f.show(); l.show(); if (f.left < 99 || f.right > 701 || Math.abs(f.cx - 400) > 1 || Math.abs(l.left - 100) > 1 || Math.abs(l.cy - 450) > 1) throw new Error([f.left, f.right, l.left, l.cy].join()); });
keep({ both: [f, l] });` }, { name: '02-b.js', code: "part('B'); say('Still here.', () => kept.both[1].pulse());" }]);
  assert.deepEqual(errors, []);
  assert.equal(raw.things.length, 2);
});

test('a cue is found whatever stands between its words, and only where a word begins', async () => {
  const { lesson } = await run("part('A'); const a = dot([300, 300]), b = dot([600, 300]); say('It is bone, zero no more: multiples of one, zero. Then P, D.', { 'one zero': () => a.show(), 'p D': () => b.show() });"), [one] = lesson.says, [a, b] = lesson.things.map((t) => (t.b - one.t0) / (one.t1 - one.t0));
  assert.ok(a > 0.55 && a < 0.75 && b > 0.8, `${a} ${b}`);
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

test('everything that cannot work is said at once, with its file and line, and the rest can be looked at', async () => {
  const faults = async (...codes) => { const r = await studio.run([{ name: 'shared.js', code: 'const size = 60;\nconst odd = () => math("x", { colour: "blue" });' }, ...codes.map((code, i) => ({ name: `0${i + 1}-a.js`, code }))]); return { ...r, said: r.errors.map((e) => `${e.file}:${e.line}${e.by ? ` by ${e.by}` : ''} ${e.message}`) }; };
  const fault = async (code) => (await faults(code)).said[0];
  assert.match(await fault("part('A');\nmath('x', { sise: 3 });"), /^01-a\.js:2 math\(\) does not know the option "sise": it takes size, /);
  assert.match(await fault("part('A');\n\nsay('Hello there.', { 'good bye': () => {} });"), /^01-a\.js:3 the cue "good bye" is not in what is said/);
  assert.match(await fault("part('A');\nsay('So x² = 4.');"), /^01-a\.js:2 the voice reads words, not "²"/);
  assert.match(await fault("say('No part yet.');"), /begin the file with part/);
  assert.match(await fault("part('A');\nsay('One.';"), /^01-a\.js:2 missing \) after argument list/);
  const many = await faults("part('A');\nsay('One two.', { three: () => {}, four: () => {} });\nodd().pulse();\nsay('x² is it.');", "part('B');\nnothing.show();\nkeep({ a: 1 });", "part('C'); kept.a.show();", "part('D');\nsay('Fine.', () => text('fine').show());");
  assert.equal(many.said.length, 6, many.said.join('\n')); // what goes on with something that was never made is not blamed for it
  assert.match(many.said.join('\n'), /01-a\.js:2 the cue "three"[\s\S]*01-a\.js:2 the cue "four"[\s\S]*shared\.js:2 by 01-a\.js, line 3 math\(\) does not know the option "colour"[\s\S]*01-a\.js:3 pulse\(\) is for[\s\S]*01-a\.js:4 the voice reads words[\s\S]*02-a\.js:2 nothing is not defined/);
  assert.deepEqual([many.lesson.parts.length, said(many.lesson, many.lesson.dur)], [4, ['fine']]);
});

test('a calculation grows downwards, each step with its reason, and makes room for the next', async () => {
  const { lesson } = await run(`part('A'); const w = working({ inside: [100, 100, 900, 460] });
say('One.', () => w.add('a = 1', 'given')); say('Two.', () => w.add('b = 2', 'twice as much')); say('Three.', () => { const f = w.add('c = 3'); if (f.bottom > 460 || w.lines.length !== 2) throw new Error([f.bottom, w.lines.length].join()); });`);
  assert.deepEqual(lesson.says.map((s) => said(lesson, s.rest)), [['a = 1', 'given'], ['a = 1', 'given', 'b = 2', 'twice as much'], ['b = 2', 'twice as much', 'c = 3']]);
});

test('what a student could not read is found: on top of each other, off the stage, too small, crossed by a line, behind a shape', async () => {
  const { lesson } = await run(`part('A'); say('Look.', () => { text('one two three', { at: [900, 400] }).show(); text('four five six', { at: [920, 410] }).show(); text('off the edge', { at: [1900, 700] }).show(); text('tiny', { at: [300, 200], size: 14 }).show(); text('fine', { at: [300, 800] }).show(); });`);
  const { problems, remarks } = await studio.inspect(lesson), found = problems.map((p) => p.what).join('\n');
  assert.match(found, /one two three.*four five six.*lie on top of each other/); assert.match(found, /off the edge.*runs off the stage/); assert.match(found, /tiny.*too small/); assert.doesNotMatch(found, /fine/);
  const lines = `arrow([100, 100], [900, 700]).show(); text('crossed', { at: [500, 400] }).show(); text('clear', { at: [300, 700] }).show(); text('buried', { at: [1400, 400] }).show(); rect(400, 200, { fill: 'blue', at: [1400, 400] }).show(); text('on it', { at: [1400, 450] }).show();`;
  const drawn = (await studio.inspect((await run(`part('A'); say('Look.', () => { ${lines} });`)).lesson)).problems.map((p) => p.what);
  assert.equal(drawn.length, 2, drawn.join('\n')); assert.match(drawn[0], /a line runs through "crossed"/); assert.match(drawn[1], /"buried" is hidden behind a shape/);
  const roomy = (await studio.inspect((await run("part('A'); say('Look.', () => circle(200, { at: [400, 300] }).show());")).lesson)).remarks.map((r) => /never leaves (.)/.exec(r.what)[1]);
  assert.deepEqual([remarks, roomy], [[], ['x', 'y']]);
  const [picture] = await studio.pictures(lesson, [{ t: lesson.says[0].rest, label: 'Look.' }], { across: 1, down: 1, width: 640 });
  assert.equal(picture.subarray(0, 3).toString('hex'), 'ffd8ff');
});

test('brackets run into words as words do, and it is said which way it would be free; a matrix among others needs a name, axes numbers', async () => {
  const see = async (code) => studio.inspect((await run(`part('A'); ${code}`)).lesson), one = "const A = matrix([[2, 3], [3, 2]], { at: [1400, 300] }), t = text('Find the powers.', { cx: 1400, bottom: A.top - 2 }); say('Look.', () => { A.show(); t.show(); });";
  const { problems: [p, ...more] } = await see(one);
  assert.equal(more.length, 0); assert.match(p.what, /"\[2 3; 3 2\]" and "Find the powers\." touch.*would be free \d+ px (higher|lower)$/);
  assert.match((await see("const M = matrix([[1, 2], [3, 4], [5, 6]], { cx: 600, top: 2 }); say('Look.', () => M.show());")).problems[0].what, /brackets of .* are cut off at the edge/);
  const rows = (gap) => see(`const a = math(tex\`\\lambda = 5: A = \\begin{bmatrix} -1 & 1 \\\\ 2 & -2 \\end{bmatrix}\`, { at: [900, 400] }), b = math(tex\`\\lambda = 2: A = \\begin{bmatrix} 2 & 1 \\\\ 2 & 1 \\end{bmatrix}\`, { left: a.left, top: a.top + ${gap} }); say('Look.', () => { a.show(); b.show(); });`);
  assert.match((await rows(120)).problems[0].what, /touch or lie on top of each other/); assert.deepEqual((await rows(220)).problems, []); // interlocked, though no bracket meets another
  const two = (label) => `const A = matrix([[2, 3], [3, 2]], { at: [500, 300]${label} }), B = matrix([[1, 0], [0, 1]], { at: [1400, 700], label: 'B' }), ax = axes({ x: [0, 4], y: [0, 4], ticks: ${Boolean(label)}, at: [1400, 300], width: 500, height: 420 }), v = ax.vector([${label ? 1 : 6}, 1]); say('Look.', () => { A.show(); B.show(); ax.show(); v.show(); });`;
  const bad = await see(two('')), good = await see(two(", label: 'A'"));
  assert.match(bad.problems.map((x) => x.what).join('\n'), /an arrow goes beyond its axes \(x 0 to 4, y 0 to 4\)/); assert.match(bad.remarks.map((r) => r.what).join('\n'), /\[2 3; 3 2\].*without a name[\s\S]*the axes have no numbers/);
  assert.deepEqual([good.problems, good.remarks], [[], []]);
});

test('a piece of something larger stays in its place while it is pointed at, and in over() a change counts from its beginning', async () => {
  const { lesson } = await run(`part('A'); const M = matrix([[3, 1], [1, 2]], { at: [1400, 300], label: 'A' }), f = math(tex\`x^2 + 3 = 7\`, { at: [500, 700] }); say('One.', () => { M.show(); f.show(); }); M.col(0).pulse(); f.find('3').pulse();
const near = (a, b, what) => { if (Math.abs(a - b) > 1.5) throw new Error(\`\${what}: \${a}, not \${b}\`); };
f.set({ scale: 0.5 }); const three = f.find('3'), x = three.cx, w = three.width; three.set({ scale: 2 }); near(three.cx, x, 'a piece grows where it is'); near(three.width, 2 * w, 'twice as wide');
const box = rect(100, 100, { at: [300, 300] }); say('Two.', () => box.show()); over(1, (t) => box.move({ dx: 200 * t })); near(box.cx, 500, 'moved in over'); box.move({ dx: 10 }); near(box.cx, 510, 'moved after it');
const ax = axes({ x: [-9, 9], y: [-9, 9], equal: true, at: [960, 480] }), v = ax.vector([1, 0]), g = ax.grid(); ax.show(); g.show(); v.show();
over(1, (t) => ax.transform([[1 + 2 * t, 0], [0, 1]])); near(v.data[1][0], 3, 'a sweep ends where it says'); ax.transform([[2, 0], [0, 1]]); near(v.data[1][0], 6, 'one after the other'); over(1, (t) => ax.transform((a, b) => [a, b + t * a * a / 40]));`);
  const wander = lesson.things.flatMap((t) => (t.k || []).flatMap((k) => (k.tr?.x || []).map((key) => Math.abs(key[2] - (k.p.x ?? 0)))));
  assert.ok(Math.max(0, ...wander) < 12, `${Math.max(...wander)} px`);
  assert.deepEqual((await studio.inspect(lesson)).problems, []);
});

test('one shape goes over into another one, and a movement that lasts is found', async () => {
  const { lesson } = await run(`part('A'); const r = rect(300, 200, { fill: 'blue' }), v = arrow([100, 500], [500, 500]); say('One.', () => { r.show(); v.show(); }); say('Two.', () => { together(() => { r.become(circle(200, { at: [1400, 300] }), { dur: 2 }); v.become(arrow([100, 500], [300, 800], { bend: 0.3 }), { dur: 2 }); }); });
if (Math.abs(r.cx - 1400) + Math.abs(r.cy - 300) > 2) throw new Error(\`it stands at \${r.cx}, \${r.cy}\`);`), [one, two] = lesson.says;
  for (const [x, prop] of [[lesson.things.find((t) => t.kind === 'shape'), 'd'], [lesson.things.find((t) => t.kind === 'arrow'), 'pts']]) {
    const [from, to] = x.tr[prop].at(-2), at = (t) => JSON.stringify(valueAt(x[prop] ?? x.p[prop], x.tr[prop], t));
    assert.equal(new Set([from, (from + to) / 2, to].map(at)).size, 3, prop);
  }
  const moved = movement(lesson, two);
  assert.equal(movement(lesson, one), null); assert.ok(Math.abs(moved.to - moved.from - 2) < 0.01);
});

test('nothing shares its number with another thing, also after one became another; a line off the stage and a bend in pixels are told', async () => {
  const { lesson } = await run("part('A'); const a = arrow([100, 100], [300, 300]), b = arrow([100, 100], [500, 100]), c = dot([900, 300]); say('One.', () => a.show()); say('Two.', () => a.become(b)); const d = dot([900, 600]), e = dot([900, 700]); say('Three.', () => { c.show(); d.show(); }); say('Four.', () => e.show()); line([200, 900], [200, 1300]).show();"), four = lesson.says[3];
  assert.equal(new Set(lesson.things.map((t) => t.id)).size, lesson.things.length); assert.ok(lesson.things.filter((t) => t.kind === 'dot').some((t) => t.b >= four.t0));
  assert.match((await studio.inspect(lesson)).problems.map((p) => p.what).join(), /a line runs off the stage \(x 200 to 200, y 900 to 1300\)/);
  const { errors } = await studio.run([{ name: '01-a.js', code: "part('A'); arrow([100, 100], [900, 100], { bend: 80 }).show(); say('One.');" }]); assert.match(errors[0].message, /bend is a share of the arrow's length/);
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
