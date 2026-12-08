// Text-to-speech with an on-disk cache, so rebuilding a lesson only pays for sentences that changed. Three providers,
// chosen by the narration model: "libra-tts" goes to the board worker (services/tts-worker:
// Libra-TTS on a Modal L4, which also returns the word times, so no local alignment is needed), "kokoro" to the same
// protocol served by Kokoro on this machine's CPU (services/kokoro-worker), anything else is a Gemini TTS model.
// Gemini 3.8 TTS reads the `text` field verbatim; tone goes in speech_metadata.style (an inline "Say cheerfully:"
// is spoken aloud). Unary responses are 24 kHz mono 16-bit WAV.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ttsCostOf } from './ai/prices.mjs';
import { withHeartbeat } from './events.mjs';
import { ffmpegPipe, writeAtomicSync } from './shared/fs.mjs';

export const RATE = 24000;

/** The 30 prebuilt Gemini TTS voices and the character Google gives each (the extended voice library has more:
 * GET /v1beta/voices). */
export const VOICES = { Zephyr: 'bright', Puck: 'upbeat', Charon: 'informative', Kore: 'firm', Fenrir: 'excitable',
  Leda: 'youthful', Orus: 'firm', Aoede: 'breezy', Callirrhoe: 'easy-going', Autonoe: 'bright', Enceladus: 'breathy',
  Iapetus: 'clear', Umbriel: 'easy-going', Algieba: 'smooth', Despina: 'smooth', Erinome: 'clear', Algenib: 'gravelly',
  Rasalgethi: 'informative', Laomedeia: 'upbeat', Achernar: 'soft', Alnilam: 'firm', Schedar: 'even', Gacrux: 'mature',
  Pulcherrima: 'forward', Achird: 'friendly', Zubenelgenubi: 'casual', Vindemiatrix: 'gentle', Sadachbia: 'lively',
  Sadaltager: 'knowledgeable', Sulafat: 'warm' };
const CACHE = fileURLToPath(new URL('../cache/tts/', import.meta.url));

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

/** Libra-TTS built-in voices and styles (services/tts-worker /health). */
export const LIBRA_VOICES = {
  nina: 'warm female (default)',
  sofia: 'clear female',
  aliya: 'expressive female',
  maya: 'bright female',
  omar: 'steady male',
  jon: 'natural male',
  bob: 'deep male',
  sam: 'friendly male',
};
export const LIBRA_STYLES = {
  warm: 'warm, natural teacher (default)',
  documentary: 'clear, informative explainer',
  calm: 'calm, steady pace',
  cheerful: 'bright, upbeat delivery',
  serious: 'focused, direct tone',
  excited: 'energetic, enthusiastic',
  tender: 'gentle, patient',
  wry: 'dry, conversational wit',
};
export const LIBRA_ALL_STYLES = {
  ...LIBRA_STYLES,
  dramatic: 'dramatic emphasis',
  whispering: 'soft, quiet delivery',
  sad: 'somber tone',
  frightened: 'tense tone',
};
const LIBRA_VOICE_LIST = Object.keys(LIBRA_VOICES);
// Gemini's voice names mean nothing to Libra. Keep legacy choices meaningful by assigning each one a fixed Libra voice;
// a Libra voice name itself always wins, and LIBRA_VOICE remains an operator override.
const LIBRA_VOICE_MAP = Object.fromEntries(Object.keys(VOICES).map((name, i) => [name, LIBRA_VOICE_LIST[i % LIBRA_VOICE_LIST.length]]));
export const libraVoice = (name) => {
  const low = String(name || '').trim().toLowerCase();
  if (low in LIBRA_VOICES) return low;
  const ci = Object.keys(VOICES).find((k) => k.toLowerCase() === low);
  return LIBRA_VOICE_MAP[name] || (ci && LIBRA_VOICE_MAP[ci]) || 'nina';
};
const GEMINI_TO_LIBRA_STYLE = { lively: 'cheerful', energetic: 'excited' };
export function libraStyle(tone) {
  const raw = String(tone || '').trim().toLowerCase();
  if (raw in LIBRA_ALL_STYLES) return raw;
  if (raw in GEMINI_TO_LIBRA_STYLE) return GEMINI_TO_LIBRA_STYLE[raw];
  if (/calm|steady|unhurried/.test(raw)) return 'calm';
  if (/energetic|enthusiastic|excited/.test(raw)) return 'excited';
  if (/lively|cheerful|upbeat/.test(raw)) return 'cheerful';
  if (/documentary|informative/.test(raw)) return 'documentary';
  if (/serious|focused/.test(raw)) return 'serious';
  if (/tender|gentle/.test(raw)) return 'tender';
  if (/\bwry\b/.test(raw)) return 'wry';
  return 'warm';
}

export const isLibraModel = (model) => /^libra/i.test(model || '');
/** Kokoro voices the local worker offers (services/kokoro-worker): a/b = American/British, f/m = female/male. */
export const KOKORO_VOICES = {
  af_heart: 'warm American female (default)', af_bella: 'bright American female', af_nicole: 'soft American female',
  am_michael: 'steady American male', am_fenrir: 'deep American male', am_puck: 'upbeat American male',
  bf_emma: 'clear British female', bm_george: 'calm British male', bm_fable: 'storytelling British male',
};
export const isKokoroModel = (model) => /^kokoro/i.test(model || '');
/** Models narrated by a worker that returns the audio with its word times. */
export const isWorkerModel = (model) => isLibraModel(model) || isKokoroModel(model);
const resolveLibra = (voice) => (isKokoroModel(voice.model)
  ? { voice: voice.name in KOKORO_VOICES ? voice.name : 'af_heart', style: 'plain', lang: voice.lang || 'en' }
  : {
    voice: process.env.LIBRA_VOICE ? libraVoice(process.env.LIBRA_VOICE) : libraVoice(voice.name),
    style: libraStyle(voice.tone || voice.style),
    lang: voice.lang || 'en',
  });

/** Decode compressed worker audio (e.g. ogg/flac) into raw 24 kHz 16-bit mono PCM via ffmpeg. */
export const decodeToPcm = (buf, format = '') => ffmpegPipe(
  ['-v', 'error', ...(format ? ['-f', String(format)] : []), '-i', 'pipe:0',
    '-f', 's16le', '-acodec', 'pcm_s16le', '-ar', String(RATE), '-ac', '1', 'pipe:1'],
  buf,
  { stdout: true },
);

function workerBody(text, voice) {
  const libra = resolveLibra(voice);
  return {
    libra,
    body: {
      boardId: createHash('sha1').update(text).digest('hex').slice(0, 12),
      beats: text.split(/\n\s*\n/).map((t, i) => ({ id: `b${i}`, text: t.trim() })).filter((b) => b.text),
      voice: libra.voice, style: libra.style, lang: libra.lang,
      format: process.env.TTS_WORKER_FORMAT || 'ogg',
    },
  };
}

async function postWorker(endpoint, payload, { maxAttempts = 4, allowNotFound = false, label = endpoint, kokoro = false } = {}) {
  const url = kokoro ? process.env.KOKORO_WORKER_URL || 'http://127.0.0.1:8791' : process.env.TTS_WORKER_URL;
  const token = kokoro ? process.env.KOKORO_WORKER_TOKEN : process.env.TTS_WORKER_TOKEN;
  if (!url || !token) {
    throw new Error(kokoro ? 'Set KOKORO_WORKER_TOKEN to narrate with kokoro (services/kokoro-worker).'
      : 'Set TTS_WORKER_URL and TTS_WORKER_TOKEN to narrate with libra-tts (services/tts-worker).');
  }
  return withHeartbeat(async () => {
    for (let attempt = 1; ; attempt++) {
      let res, err;
      try {
        res = await fetch(`${url.replace(/\/$/, '')}${endpoint}`, {
          method: 'POST', body: JSON.stringify(payload),
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(300_000),
        });
        if (res.ok) return await res.json();
        if (allowNotFound && (res.status === 404 || res.status === 405)) return null;
        err = `HTTP ${res.status} ${(await res.text()).slice(0, 400)}`;
      } catch (e) { err = e.message; }
      if (attempt >= maxAttempts || (res && res.status < 500 && res.status !== 429)) {
        throw new Error(`TTS worker failed (${label}): ${err}`);
      }
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }, { stage: 'tts' });
}

async function decodeWorkerResult(r, voiceModel, libra, log) {
  const raw = Buffer.from(r.audioBase64, 'base64');
  const fmt = r.audioFormat && r.audioFormat !== 'pcm' ? String(r.audioFormat).toLowerCase() : '';
  const pcm = fmt ? await decodeToPcm(raw, fmt) : raw;
  if (log && r.ms) {
    const s = (k) => ((r.ms[k] || 0) / 1000).toFixed(2);
    log(`TTS: ${voiceModel}/${libra.voice} (${libra.style}) -> ${(pcm.length / 2 / RATE).toFixed(1)}s in ${s('total')}s (synth ${s('synth')}s, align ${s('align')}s ${r.ms.aligner || '?'}, ${r.audioFormat || 'pcm'} ${Math.round(raw.length / 1024)}KB)`);
  }
  return { pcm, words: r.words, gpuMs: r.ms?.total || 0 };
}

// Kokoro on a CPU takes about as long as the audio lasts, and answers only when a request is finished: a whole lesson
// in one request would outlast the request timeout. Beats go a few at a time, joined with the gap the worker leaves.
const KOKORO_CHUNK = 700, BEAT_GAP = 0.3;
async function requestKokoro(text, voice, { log } = {}) {
  const chunks = [];
  for (const beat of text.split(/\n\s*\n/).filter((t) => t.trim())) {
    if (chunks.length && chunks.at(-1).length + beat.length <= KOKORO_CHUNK) chunks[chunks.length - 1] += `\n\n${beat}`;
    else chunks.push(beat);
  }
  const gap = Buffer.alloc(Math.round(BEAT_GAP * RATE) * 2), pcm = [], words = [];
  let at = 0, gpuMs = 0;
  for (const [i, chunk] of chunks.entries()) {
    const { libra, body } = workerBody(chunk, voice);
    const r = await decodeWorkerResult(await postWorker('/synth-board', body, { label: chunk.slice(0, 60), kokoro: true }), voice.model, libra, log);
    if (i) { pcm.push(gap); at += gap.length / 2 / RATE; }
    words.push(...r.words.map(([w, s, e]) => [w, +(s + at).toFixed(3), +(e + at).toFixed(3)]));
    pcm.push(r.pcm);
    at += r.pcm.length / 2 / RATE;
    gpuMs += r.gpuMs;
  }
  return { pcm: Buffer.concat(pcm), words, gpuMs };
}

async function requestWorker(text, voice, { log } = {}) {
  if (isKokoroModel(voice.model)) return requestKokoro(text, voice, { log });
  const { libra, body } = workerBody(text, voice);
  const res = await postWorker('/synth-board', body, { maxAttempts: 4, label: text.slice(0, 60) });
  return decodeWorkerResult(res, voice.model, libra, log);
}

async function requestWorkerBatch(texts, voice, { log, chunkSize = 6 } = {}) {
  const out = [];
  for (let off = 0; off < texts.length; off += chunkSize) {
    const slice = texts.slice(off, off + chunkSize);
    const prepared = slice.map((t) => workerBody(t, voice));
    const batchRes = await postWorker('/synth-batch', { boards: prepared.map((p) => p.body) }, { maxAttempts: 3, allowNotFound: true, label: 'batch' });
    if (!batchRes) {
      for (const t of slice) out.push(await requestWorker(t, voice, { log }));
      continue;
    }
    const items = batchRes.boards || [];
    if (items.length !== slice.length) throw new Error(`TTS worker batch returned ${items.length}/${slice.length} boards`);
    out.push(...await Promise.all(items.map((item, i) => decodeWorkerResult(item, voice.model, prepared[i].libra, log))));
  }
  return out;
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
  const libra = isWorkerModel(voice.model) ? resolveLibra(voice) : null;
  const file = (t) => join(CACHE, createHash('sha1').update(JSON.stringify([voice.model,
    libra ? libra.voice : voice.name,
    libra ? libra.style : voice.style, libra ? libra.lang : (voice.lang || 'en'), t]))
    .digest('hex') + '.pcm');
  const todo = [...new Set(texts)].filter((t) => !existsSync(file(t)));
  // A clip in use stays in the cache (pruneTtsCache removes clips by age).
  const now = new Date();
  for (const t of new Set(texts)) if (existsSync(file(t))) for (const f of [file(t), `${file(t)}.words.json`]) if (existsSync(f)) utimesSync(f, now, now);
  const who = libra ? `${voice.model}/${libra.voice} (${libra.style})` : `${voice.model}/${voice.name}`;
  if (todo.length) log(`TTS: generating ${todo.length} of ${new Set(texts).size} clips with ${who}`);
  const saveClip = (t, { pcm, words, gpuMs = 0 }) => {
    if (words) writeAtomicSync(`${file(t)}.words.json`, JSON.stringify(words));
    writeAtomicSync(file(t), pcm);
    count(voice, t, pcm, gpuMs);
  };
  if (libra && todo.length > 1 && !isKokoroModel(voice.model)) {
    const res = await requestWorkerBatch(todo, voice, { log });
    todo.forEach((t, i) => saveClip(t, res[i]));
    return texts.map(file);
  }
  let next = 0, done = 0;
  await Promise.all(Array.from({ length: parallel }, async () => {
    while (next < todo.length) {
      const t = todo[next++];
      saveClip(t, libra ? await requestWorker(t, voice, { log }) : { pcm: await request(t, voice) });
      if (++done % 10 === 0) log(`TTS: ${done}/${todo.length}`);
    }
  }));
  return texts.map(file);
}

/**
 * Deletes narration clips not used for `days` (and their word times), then enforces `maxBytes` LRU cap.
 * The cache only saves paying again for a lesson rebuilt soon after it was made (another speed or gap setting);
 * finished lessons keep their own compressed audio. A clip is "used" when it is read, so its time is refreshed on
 * every build (synthAll touches it). Returns the bytes freed.
 */
export function pruneTtsCache(days = 14, maxBytes = Infinity) {
  if (!existsSync(CACHE)) return 0;
  const before = Date.now() - days * 86400e3;
  let freed = 0;
  const kept = new Map();
  let total = 0;
  for (const f of readdirSync(CACHE)) {
    const file = join(CACHE, f);
    let st;
    try { st = statSync(file); } catch (e) { if (e.code === 'ENOENT') continue; throw e; } // another build may prune it first
    // Paced copies are no longer cached at all (build.mjs applyPace): left over from before, they go now.
    if (st.mtimeMs < before || f.includes('.pace-')) {
      freed += st.size;
      rmSync(file, { force: true });
    } else if (Number.isFinite(maxBytes) && maxBytes > 0) {
      kept.set(f, { file, size: st.size, mtimeMs: st.mtimeMs });
      total += st.size;
    }
  }
  if (Number.isFinite(maxBytes) && maxBytes > 0 && total > maxBytes) {
    const pcms = [...kept.entries()]
      .filter(([name]) => name.endsWith('.pcm'))
      .sort((a, b) => a[1].mtimeMs - b[1].mtimeMs);
    for (const [name, entry] of pcms) {
      if (total <= maxBytes) break;
      rmSync(entry.file, { force: true });
      freed += entry.size;
      total -= entry.size;
      const words = kept.get(`${name}.words.json`);
      if (words) {
        rmSync(words.file, { force: true });
        freed += words.size;
        total -= words.size;
      }
    }
  }
  return freed;
}
