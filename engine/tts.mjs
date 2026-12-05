// Text-to-speech with an on-disk cache, so rebuilding a lesson only pays for sentences that changed. Two providers,
// chosen by the narration model: "libra-tts" goes to the board worker (services/tts-worker: Libra-TTS on a Modal L4,
// which also returns the word times, so no local alignment is needed), anything else is a Gemini TTS model.
// Gemini 3.8 TTS reads the `text` field verbatim; tone goes in speech_metadata.style (an inline "Say cheerfully:"
// is spoken aloud). Unary responses are 24 kHz mono 16-bit WAV.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ttsCostOf } from './ai/prices.mjs';

export const RATE = 24000;

/** The 30 prebuilt Gemini TTS voices and the character Google gives each (the extended voice library has more:
 * GET /v1beta/voices). */
export const VOICES = { Zephyr: 'bright', Puck: 'upbeat', Charon: 'informative', Kore: 'firm', Fenrir: 'excitable',
  Leda: 'youthful', Orus: 'firm', Aoede: 'breezy', Callirrhoe: 'easy-going', Autonoe: 'bright', Enceladus: 'breathy',
  Iapetus: 'clear', Umbriel: 'easy-going', Algieba: 'smooth', Despina: 'smooth', Erinome: 'clear', Algenib: 'gravelly',
  Rasalgethi: 'informative', Laomedeia: 'upbeat', Achernar: 'soft', Alnilam: 'firm', Schedar: 'even', Gacrux: 'mature',
  Pulcherrima: 'forward', Achird: 'friendly', Zubenelgenubi: 'casual', Vindemiatrix: 'gentle', Sadachbia: 'lively',
  Sadaltager: 'knowledgeable', Sulafat: 'warm' };
const CACHE = new URL('../cache/tts/', import.meta.url).pathname;

function pcmOf(wav) {
  // Find the "data" chunk instead of assuming a 44-byte header.
  for (let i = 12; i < wav.length - 8;) {
    const id = wav.toString('ascii', i, i + 4);
    const size = wav.readUInt32LE(i + 4);
    if (id === 'data') return wav.subarray(i + 8, i + 8 + size);
    i += 8 + size + (size % 2);
  }
  throw new Error('TTS response has no WAV data chunk');
}

async function request(text, voice) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('Set GEMINI_API_KEY to generate narration.');
  const part = { text };
  if (voice.style) part.speech_metadata = { style: voice.style };
  const body = {
    contents: [{ parts: [part] }],
    generationConfig: { responseModalities: ['AUDIO'],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice.name } } } },
  };
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${voice.model}:generateContent`;
  for (let attempt = 1; ; attempt++) {
    let res, net;
    try {
      res = await fetch(url, { method: 'POST', body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key } });
    } catch (e) { net = e.message; }
    if (res?.ok) {
      const data = (await res.json()).candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (data) {
        const buf = Buffer.from(data, 'base64');
        return buf.toString('ascii', 0, 4) === 'RIFF' ? pcmOf(buf) : buf;
      }
    }
    const err = net || (res.ok ? 'no audio in response' : await res.text());
    // Network failures, 429 (per-minute quota) and 5xx are transient; 402 (no credit) and 400 are not. A per-minute
    // quota needs a wait of up to a minute, which the API states in RetryInfo.retryDelay ("37s").
    if (attempt >= 12 || (res && !res.ok && ![429, 500, 502, 503, 504].includes(res.status))) {
      throw new Error(`TTS failed for "${text.slice(0, 60)}...": ${res ? `HTTP ${res.status} ` : ''}${err.slice(0, 400)}`);
    }
    const hinted = Number(/"retryDelay":\s*"(\d+)/.exec(err)?.[1]);
    await new Promise((r) => setTimeout(r, 1000 * (hinted ? hinted + 1 : res?.status === 429 ? 20 : 3 * attempt)));
  }
}

/** Libra-TTS styles for the tone presets (settings.mjs TONES). */
const LIBRA_STYLES = { warm: 'warm', lively: 'cheerful', calm: 'calm', energetic: 'excited' };
const LIBRA_VOICES = ['nina', 'sofia', 'aliya', 'maya', 'omar', 'jon', 'bob', 'sam'];
// Gemini's voice names mean nothing to Libra. Keep the user's choice meaningful by assigning each one a fixed Libra voice;
// a Libra voice name itself always wins, and LIBRA_VOICE remains an operator override.
const LIBRA_VOICE_MAP = Object.fromEntries(Object.keys(VOICES).map((name, i) => [name, LIBRA_VOICES[i % LIBRA_VOICES.length]]));
export const libraVoice = (name) => LIBRA_VOICES.includes(String(name || '').toLowerCase()) ? String(name).toLowerCase() : LIBRA_VOICE_MAP[name] || 'nina';

export const isWorkerModel = (model) => /^libra/i.test(model || '');

/** One board from the TTS worker: { pcm, words }. TTS_WORKER_URL is the deployed base URL, TTS_WORKER_TOKEN its key. */
async function requestWorker(text, voice) {
  const url = process.env.TTS_WORKER_URL, token = process.env.TTS_WORKER_TOKEN;
  if (!url || !token) throw new Error('Set TTS_WORKER_URL and TTS_WORKER_TOKEN to narrate with libra-tts (services/tts-worker).');
  const body = { boardId: createHash('sha1').update(text).digest('hex').slice(0, 12),
    beats: text.split(/\n\s*\n/).map((t, i) => ({ id: `b${i}`, text: t.trim() })).filter((b) => b.text),
    voice: process.env.LIBRA_VOICE || libraVoice(voice.name), style: LIBRA_STYLES[voice.tone] || voice.tone, lang: voice.lang || 'en' };
  for (let attempt = 1; ; attempt++) {
    let res, err;
    try {
      res = await fetch(`${url.replace(/\/$/, '')}/synth-board`, { method: 'POST', body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(300_000) });
      if (res.ok) {
        const r = await res.json();
        return { pcm: Buffer.from(r.audioBase64, 'base64'), words: r.words, gpuMs: r.ms?.total || 0 };
      }
      err = `HTTP ${res.status} ${(await res.text()).slice(0, 400)}`;
    } catch (e) { err = e.message; }
    // A cold container or a busy GPU answers 5xx/timeouts for a moment; 4xx (bad token, unsupported language) is final.
    if (attempt >= 4 || (res && res.status < 500 && res.status !== 429)) throw new Error(`TTS worker failed for "${text.slice(0, 60)}...": ${err}`);
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
}

/** What this process has paid for narration: clips generated (cache hits are free), seconds of audio, characters
 * read, GPU time on the worker, and dollars (prices.mjs). Read a difference before and after to price one lesson. */
export const ttsUsage = { clips: 0, seconds: 0, chars: 0, gpuMs: 0, cost: 0 };
function count(voice, text, pcm, gpuMs = 0) {
  const seconds = pcm.length / 2 / RATE;
  Object.assign(ttsUsage, { clips: ttsUsage.clips + 1, seconds: ttsUsage.seconds + seconds, chars: ttsUsage.chars + text.length,
    gpuMs: ttsUsage.gpuMs + gpuMs });
  const usd = ttsCostOf(voice.model, { seconds, chars: text.length, gpuMs });
  ttsUsage.cost = usd == null || ttsUsage.cost === null ? null : ttsUsage.cost + usd;
}

/** Returns the cached raw PCM file (16-bit, 24 kHz, mono) for each text, generating missing ones `parallel` at a time. */
export async function synthAll(texts, voice, { parallel = 3, log = console.log } = {}) {
  mkdirSync(CACHE, { recursive: true });
  const file = (t) => join(CACHE, createHash('sha1').update(JSON.stringify([voice.model,
    isWorkerModel(voice.model) ? process.env.LIBRA_VOICE || libraVoice(voice.name) : voice.name,
    isWorkerModel(voice.model) ? LIBRA_STYLES[voice.tone] || voice.tone : voice.style, voice.lang || 'en', t]))
    .digest('hex') + '.pcm');
  const todo = [...new Set(texts)].filter((t) => !existsSync(file(t)));
  // A clip in use stays in the cache (pruneTtsCache removes clips by age).
  const now = new Date();
  for (const t of new Set(texts)) if (existsSync(file(t))) for (const f of [file(t), `${file(t)}.words.json`]) if (existsSync(f)) utimesSync(f, now, now);
  if (todo.length) log(`TTS: generating ${todo.length} of ${new Set(texts).size} clips with ${voice.model}/${voice.name}`);
  // Written whole (a temp file renamed over it): lessons made at the same time share clips, and must never read half of one.
  const put = (f, data) => { writeFileSync(`${f}.${process.pid}.tmp`, data); renameSync(`${f}.${process.pid}.tmp`, f); };
  let next = 0, done = 0;
  await Promise.all(Array.from({ length: parallel }, async () => {
    while (next < todo.length) {
      const t = todo[next++];
      if (isWorkerModel(voice.model)) {
        const { pcm, words, gpuMs } = await requestWorker(t, voice);
        put(`${file(t)}.words.json`, JSON.stringify(words));
        put(file(t), pcm);
        count(voice, t, pcm, gpuMs);
      } else {
        const pcm = await request(t, voice);
        put(file(t), pcm);
        count(voice, t, pcm);
      }
      if (++done % 10 === 0) log(`TTS: ${done}/${todo.length}`);
    }
  }));
  return texts.map(file);
}

/**
 * Deletes narration clips not used for `days` (and their word times). The cache only saves paying again for a lesson
 * rebuilt soon after it was made (another speed or gap setting); finished lessons keep their own compressed audio.
 * A clip is "used" when it is read, so its time is refreshed on every build (synthAll touches it). Returns the bytes freed.
 */
export function pruneTtsCache(days = 14) {
  if (!existsSync(CACHE)) return 0;
  const before = Date.now() - days * 86400e3;
  let freed = 0;
  for (const f of readdirSync(CACHE)) {
    const file = join(CACHE, f);
    let st;
    try { st = statSync(file); } catch (e) { if (e.code === 'ENOENT') continue; throw e; } // another build may prune it first
    // Paced copies are no longer cached at all (build.mjs applyPace): left over from before, they go now.
    if (st.mtimeMs < before || f.includes('.pace-')) { freed += st.size; rmSync(file, { force: true }); }
  }
  return freed;
}
