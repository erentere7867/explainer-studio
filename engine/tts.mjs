// The voice: text in, sound and the time of every word out, from ElevenLabs. Every clip is kept, so the same sentence is
// spoken (and paid for) once. How the voice is used, and why this way: docs/agents/voice.md.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withHeartbeat } from './events.mjs';
import { ffmpegPipe, writeAtomicSync } from './shared/fs.mjs';

export const RATE = 44100;
/** The voices by the name APP_VOICE gives them. Lauren and Mike are American, İrem and Hasan Yasin Turkish. */
const VOICES = { lauren: 'DODLEQrClDo8wCz460ld', mike: 'cBTYF7NiJbR8Bvmdeuse', irem: 'uvU9jrgGLWNPeNA4NgNT', 'hasan-yasin': 'tILIOdKERNNbBHVEXk7I' };
const MODEL = 'eleven_v4_turbo', SETTINGS = { stability: 0.5, similarity_boost: 0.75, clone_strength: 0 }, USD_PER_CHARACTER = 0.04 / 1000;
const CACHE = fileURLToPath(new URL('../cache/tts/', import.meta.url)), TRIES = 4, GLOBAL_AT_ONCE = 4;
/** Characters spoken in one go: sentences spoken together sound like one person talking. */
const TOGETHER = 1000;
// Module-level semaphore so parallel scene TTS calls never burst past ElevenLabs' concurrency comfort zone.
let activeTts = 0;
const ttsWaiters = [];
async function withTtsSlot(fn) {
  if (activeTts >= GLOBAL_AT_ONCE) await new Promise((r) => ttsWaiters.push(r));
  activeTts++;
  try { return await fn(); }
  finally { activeTts--; if (ttsWaiters.length) ttsWaiters.shift()(); }
}

/** Throws when this voice cannot speak: found out before a lesson is written, not after it is paid for. */
export function checkVoice({ model, name }) {
  if (model === 'fake') return;
  if (!Object.hasOwn(VOICES, name)) throw new Error(`there is no voice "${name}", only ${Object.keys(VOICES).join(', ')}`);
  if (!process.env.ELEVENLABS_API_KEY) throw new Error('Set ELEVENLABS_API_KEY to record the voice.');
}

async function request(text, voice) {
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${VOICES[voice.name]}/with-timestamps?output_format=mp3_44100_128`;
  const body = JSON.stringify({ text, model_id: MODEL, voice_settings: SETTINGS });
  for (let n = 1; ; n++) {
    let why;
    try {
      const res = await fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/json', 'xi-api-key': process.env.ELEVENLABS_API_KEY }, signal: AbortSignal.timeout(300_000) });
      if (res.ok) return await res.json();
      why = `HTTP ${res.status} ${(await res.text()).slice(0, 300)}`;
      if (res.status < 500 && res.status !== 429) n = TRIES;
    } catch (e) { why = e.message; }
    if (n >= TRIES) throw new Error(`ElevenLabs failed on "${text.slice(0, 60)}": ${why}`);
    await new Promise((r) => setTimeout(r, 4000 * n)); // too many at once, mostly: another lesson is being recorded
  }
}

/**
 * Cuts what was spoken in one go into a clip for each text: { pcm, words: [[word, start], …] }, its silence taken off.
 * ElevenLabs says when each character starts, up to 0.3 s late in a long sentence: a word after a pause starts where the sound does.
 * When one ends it does not know (the pause after a sentence counts as its last letter), so that is looked up in the sound too.
 */
export function cut(texts, pcm, { characters, character_start_times_seconds: starts }) {
  const words = [], STEP = RATE / 100, sound = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length >> 1);
  let inWord = false;
  characters.forEach((c, i) => { if (/\s/.test(c)) inWord = false; else if (inWord) words.at(-1)[0] += c; else { words.push([c, starts[i]]); inWord = true; } });
  const counts = texts.map((t) => t.match(/\S+/g).length);
  if (words.length !== counts.reduce((a, b) => a + b, 0)) throw new Error(`ElevenLabs timed ${words.length} words of "${texts[0].slice(0, 60)}", not the ones it was sent`);
  const level = Array.from({ length: Math.floor(sound.length / STEP) }, (_, k) => Math.hypot(...sound.subarray(k * STEP, (k + 1) * STEP)));
  const floor = level.toSorted((a, b) => b - a)[Math.floor(level.length / 10)] / 40, loud = level.map((x) => x > floor); // 32 dB under the voice
  /** The middle of the longest silence between two moments. */
  const pause = (from, to) => {
    let best = [to, to];
    for (let a = from, b; a < to; a = b + 1) { for (b = a; b < to && !loud[b]; b++); if (b - a > best[1] - best[0]) best = [a, b]; }
    return Math.round((best[0] + best[1]) / 2);
  };
  for (const [i, w] of words.entries()) {
    const at = Math.round(w[1] * 100), after = Math.max(12, at - 35, i ? Math.round(words[i - 1][1] * 100) + 1 : 0);
    for (let k = Math.min(at, loud.length - 1); k >= after; k--) if (loud[k] && !loud.slice(k - 12, k).includes(true)) { w[1] = k / 100; break; }
  }
  let n = 0, from = 0;
  return texts.map((t, i) => {
    const mine = words.slice(n, n += counts[i]), to = n < words.length ? pause(Math.round(mine.at(-1)[1] * 100), Math.round(words[n][1] * 100) + 15) : loud.length;
    const first = loud.indexOf(true, from), last = loud.lastIndexOf(true, to - 1);
    if (first < 0 || last < first) throw new Error(`ElevenLabs left out "${t.slice(0, 60)}"`);
    const a = Math.max(from, first - 4), b = Math.min(to, last + 13); // a breath of air on both sides
    from = to;
    return { pcm: pcm.subarray(a * STEP * 2, b * STEP * 2), words: mine.map(([w, s]) => [w, Math.max(0, s - a / 100)]) };
  });
}

/** Speaks each text. Resolves with a file of samples (16 bit, one channel, RATE) for each, beside it <file>.words.json: [[word, start], …]. `onUse` hears what each request cost. */
export async function synthAll(texts, voice, { log = console.log, onUse = () => {} } = {}) {
  checkVoice(voice);
  mkdirSync(CACHE, { recursive: true });
  const file = (t) => join(CACHE, `${createHash('sha1').update(JSON.stringify([MODEL, SETTINGS, RATE, voice.name, t])).digest('hex')}.pcm`), now = new Date(), todo = [];
  for (const t of new Set(texts)) {
    if (existsSync(file(t))) for (const f of [file(t), `${file(t)}.words.json`]) { if (existsSync(f)) utimesSync(f, now, now); }
    else if (todo.length && todo.at(-1).join('').length + t.length <= TOGETHER) todo.at(-1).push(t);
    else todo.push([t]);
  }
  if (todo.length) log(`voice: speaking ${todo.flat().length} of ${texts.length} sentences`);
  await withHeartbeat(() => Promise.all(todo.map((group) => withTtsSlot(async () => {
    const text = group.join('\n\n'), t0 = Date.now(), r = await request(text, voice);
    onUse({ model: `elevenlabs:${MODEL}`, usage: { cost: text.length * USD_PER_CHARACTER }, ms: Date.now() - t0 });
    const pcm = await ffmpegPipe(['-v', 'error', '-f', 'mp3', '-i', 'pipe:0', '-f', 's16le', '-ar', String(RATE), '-ac', '1', 'pipe:1'], Buffer.from(r.audio_base64, 'base64'), { stdout: true });
    cut(group, pcm, r.alignment).forEach((clip, i) => { writeAtomicSync(`${file(group[i])}.words.json`, JSON.stringify(clip.words)); writeAtomicSync(file(group[i]), clip.pcm); });
  }))), { stage: 'voice' });
  return texts.map(file);
}

/** Deletes clips nobody used for `days`, and the oldest ones over `maxBytes`. Returns the bytes freed. */
export function pruneTtsCache(days, maxBytes) {
  if (!existsSync(CACHE)) return 0;
  const before = Date.now() - days * 86400e3, clips = readdirSync(CACHE).flatMap((f) => { try { const { size, mtimeMs } = statSync(join(CACHE, f)); return [{ f, size, mtimeMs }]; } catch { return []; } }).sort((a, b) => b.mtimeMs - a.mtimeMs);
  let kept = 0, freed = 0;
  for (const { f, size, mtimeMs } of clips) if (mtimeMs < before || (kept += size) > maxBytes) { rmSync(join(CACHE, f), { force: true }); freed += size; }
  return freed;
}
