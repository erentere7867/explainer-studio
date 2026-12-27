import assert from 'node:assert/strict';
import test from 'node:test';
import { checkVoice, cut, RATE } from './tts.mjs';

/** Sound at these moments ([from, to] in seconds), silence elsewhere, and a time for every character as ElevenLabs gives them. */
const sound = (dur, spans) => { const pcm = Buffer.alloc(dur * RATE * 2); for (const [a, b] of spans) for (let i = Math.round(a * RATE); i < b * RATE; i++) pcm.writeInt16LE(Math.round(9000 * Math.sin(i / 20)), i * 2); return pcm; };
const timing = (text, starts) => { let n = -1, at = 0; const character_start_times_seconds = [...text].map((c, i) => { if (/\S/.test(c) && !/\S/.test(text[i - 1] || ' ')) at = starts[++n]; return at; }); return { characters: [...text], character_start_times_seconds }; };

test('what was spoken in one go is cut in the pauses, however the given times run into them', () => {
  // The second sentence is said to start 0.1 s after it is heard and starts where it is heard; a stop inside "x squared" is no end of a sentence.
  const texts = ['So x squared.', 'It grows.'], pcm = sound(4, [[0.2, 0.9], [1.05, 1.5], [2.1, 2.5], [2.55, 3]]);
  const [a, b] = cut(texts, pcm, timing(texts.join('\n\n'), [0.2, 0.6, 1.05, 2.2, 2.55])), seconds = (c) => c.pcm.length / 2 / RATE;
  assert.deepEqual(a.words.map((w) => w[0]), ['So', 'x', 'squared.']);
  assert.deepEqual(b.words.map((w) => w[0]), ['It', 'grows.']);
  assert.ok(Math.abs(seconds(a) - 1.46) < 0.03, `${seconds(a)}`); // 0.2 to 1.5, with 0.04 before it and 0.12 after
  assert.ok(Math.abs(seconds(b) - 1.06) < 0.03, `${seconds(b)}`);
  assert.ok(Math.abs(a.words[2][1] - 0.89) < 0.02 && Math.abs(b.words[0][1] - 0.04) < 0.02 && Math.abs(b.words[1][1] - 0.49) < 0.02, JSON.stringify([a.words, b.words]));
});

test('a sentence that was left out, or a voice that is not there, is an error and not a silent lesson', () => {
  const texts = ['One.', 'Two.'], times = timing(texts.join('\n\n'), [0.2, 1.5]);
  assert.throws(() => cut(texts, sound(2, [[0.2, 0.9]]), times), /left out "Two\."/);
  assert.throws(() => cut(['One.', 'Two more.'], sound(2, [[0.2, 0.9]]), times), /timed 2 words/);
  assert.throws(() => checkVoice({ model: 'kokoro', name: 'af_heart' }), /no voice "af_heart", only lauren, mike/);
  checkVoice({ model: 'fake' });
});
