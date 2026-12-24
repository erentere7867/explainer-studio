// The voice: text in, sound and the time of every word out, from the Kokoro worker (services/kokoro-worker, or the same on a
// GPU). Every clip is kept, so the same sentence is spoken once.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withHeartbeat } from './events.mjs';
import { ffmpegPipe, writeAtomicSync } from './shared/fs.mjs';

export const RATE = 24000;
const CACHE = fileURLToPath(new URL('../cache/tts/', import.meta.url)), TRIES = 4, AT_ONCE = 4;

async function speak(text, voice) {
  const url = process.env.KOKORO_WORKER_URL || 'http://127.0.0.1:8791', token = process.env.KOKORO_WORKER_TOKEN;
  if (!token) throw new Error('Set KOKORO_WORKER_TOKEN to record the voice (services/kokoro-worker).');
  const body = JSON.stringify({ beats: [{ id: 'b0', text }], voice: voice.name, lang: 'en', format: 'ogg' });
  for (let n = 1; ; n++) {
    let why;
    try {
      const res = await fetch(`${url.replace(/\/$/, '')}/synth-board`, { method: 'POST', body, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(300_000) });
      if (res.ok) { const r = await res.json(), raw = Buffer.from(r.audioBase64, 'base64'); return { words: r.words, pcm: r.audioFormat && r.audioFormat !== 'pcm' ? await ffmpegPipe(['-v', 'error', '-f', r.audioFormat, '-i', 'pipe:0', '-f', 's16le', '-ar', String(RATE), '-ac', '1', 'pipe:1'], raw, { stdout: true }) : raw }; }
      why = `HTTP ${res.status} ${(await res.text()).slice(0, 300)}`;
      if (res.status < 500 && res.status !== 429) n = TRIES;
    } catch (e) { why = e.message; }
    if (n >= TRIES) throw new Error(`the voice worker failed on "${text.slice(0, 60)}": ${why}`);
    await new Promise((r) => setTimeout(r, 2000 * n)); // a worker that sleeps needs a moment to wake
  }
}

/** Speaks each text. Resolves with a file of samples (16 bit, one channel, RATE) for each, beside it <file>.words.json: [[word, start, end], …]. */
export async function synthAll(texts, voice, { log = console.log } = {}) {
  mkdirSync(CACHE, { recursive: true });
  const file = (t) => join(CACHE, `${createHash('sha1').update(JSON.stringify([voice.model, voice.name, t])).digest('hex')}.pcm`), now = new Date(), todo = [];
  for (const t of new Set(texts)) if (existsSync(file(t))) for (const f of [file(t), `${file(t)}.words.json`]) { if (existsSync(f)) utimesSync(f, now, now); } else todo.push(t);
  if (todo.length) log(`voice: speaking ${todo.length} of ${texts.length} sentences`);
  await withHeartbeat(() => Promise.all(Array.from({ length: AT_ONCE }, async () => { for (let t; (t = todo.shift());) { const { pcm, words } = await speak(t, voice); writeAtomicSync(`${file(t)}.words.json`, JSON.stringify(words)); writeAtomicSync(file(t), pcm); } })), { stage: 'voice' });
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
