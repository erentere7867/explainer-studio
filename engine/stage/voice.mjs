// The lesson's voice: each say() is one clip, so a changed sentence is the only one spoken again.
import { readFile } from 'node:fs/promises';
import { ffmpegPipe, readJsonSafe } from '../shared/fs.mjs';
import { RATE, synthAll } from '../tts.mjs';

const TAIL = 0.12, PAUSE = 0.2;
/** The voice speaks at 190 words a minute; someone who explains, at about 160. */
const PACE = 0.87;
/** How loud a lesson is, in LUFS: what speech on a phone or tablet usually is. The voices themselves are about 9 dB quieter. */
const LOUDNESS = -16;
const plain = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** What is read and what is shown, and for every word read the place in the shown text it belongs to. */
function script(text) {
  const words = [];
  let shown = '';
  for (const piece of text.split(/(\[\[[^\]]*\]\])/)) {
    const [, s, read] = /^\[\[([^|]*)\|([^\]]*)\]\]$/.exec(piece) || [null, piece, piece];
    for (const m of read.matchAll(/\S+/g)) {
      const at = shown.length + (read === s ? m.index : Math.round((m.index / read.length) * s.length)), glued = !m.index && words.length && /\S$/.test(shown);
      if (glued) words.at(-1).w += m[0]; else words.push({ w: m[0], at });
    }
    shown += s;
  }
  return { shown, read: words.map((x) => x.w).join(' '), words };
}

/** When each word starts, from the words the voice says it spoke (in order; one it names differently is placed between). */
function starts(words, heard, end) {
  const out = [];
  let j = 0;
  for (const { w } of words) { const k = heard.findIndex((h, i) => i >= j && i < j + 6 && plain(h[0]) === plain(w)); out.push(k < 0 ? null : heard[k][1]); if (k >= 0) j = k + 1; }
  for (const [i, t] of out.entries()) {
    if (t != null) continue;
    const a = i - 1, b = out.findIndex((x, k) => k > i && x != null), from = a < 0 ? 0 : out[a], to = b < 0 ? end : out[b];
    out[i] = from + (to - from) / ((b < 0 ? words.length : b) - a);
  }
  return out;
}
const timed = ({ shown, words }, at, dur, pcm = null) => ({ shown, dur, pcm, at: (i) => at[Math.max(0, words.findLastIndex((w) => w.at <= i))] || 0 });

/** How long the voice takes for a word, by a thousand sentences it spoke: a number takes its time by its digits. */
const long = (w) => { const digits = w.replace(/\D/g, '').length; return (digits ? digits * 0.5 - 0.1 : 0.13 + w.length * 0.058) + (/[.?!]$/.test(w) ? 0.09 : /[,;:]$/.test(w) ? 0.07 : 0); };
/** A guess at the timing with no voice: enough to look at the lesson while it is being written. */
export const guessed = (texts) => texts.map((x) => { const s = script(x); let t = 0; const at = s.words.map(({ w }) => { const from = t; t += long(w); return from; }); return timed(s, at, t); });

/** Every clip slowed to a teacher's pace, its pitch kept: in one go, with a little silence between them to cut in. */
async function slowed(clips) {
  const pad = Buffer.alloc(Math.round(PAUSE * RATE) * 2), cuts = [];
  let at = 0;
  const joined = Buffer.concat(clips.flatMap((c) => { cuts.push([at + pad.length, at + pad.length + c.length]); at += pad.length + c.length; return [pad, c]; }).concat(pad));
  const out = await ffmpegPipe(['-v', 'error', '-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', 'pipe:0', '-af', `atempo=${PACE}`, '-f', 's16le', 'pipe:1'], joined, { stdout: true });
  return cuts.map(([a, b]) => out.subarray(Math.round(a / 2 / PACE) * 2, Math.round(b / 2 / PACE) * 2));
}

/** The real voice: for every text { shown, dur, at(i), pcm }. */
export async function spoken(texts, voice, { log } = {}) {
  if (voice.model === 'fake') return guessed(texts).map((x) => ({ ...x, pcm: Buffer.alloc(Math.round(x.dur * RATE) * 2) }));
  const scripts = texts.map(script), files = await synthAll(scripts.map((s) => s.read), voice, { log });
  const clips = await Promise.all(files.map(async (f) => {
    const [pcm, heard] = await Promise.all([readFile(f), readJsonSafe(`${f}.words.json`, [])]), all = pcm.length / 2 / RATE;
    const from = Math.max(0, (heard[0]?.[1] ?? 0) - 0.04), to = Math.min(all, (heard.at(-1)?.[2] ?? all) + TAIL); // the clip without the silence around it
    return { pcm: pcm.subarray(Math.round(from * RATE) * 2, Math.round(to * RATE) * 2), heard: heard.map(([w, a]) => [w, (a - from) / PACE]), dur: (to - from) / PACE };
  }));
  const pcm = await slowed(clips.map((c) => c.pcm));
  return scripts.map((s, i) => timed(s, starts(s.words, clips[i].heard, clips[i].dur), clips[i].dur, pcm[i]));
}

/** The whole lesson's sound: every clip at its moment, one gain for all of it, and only the peaks that gain would clip held down. */
export async function soundtrack(lesson, speech, file) {
  const out = Buffer.alloc(Math.ceil(lesson.dur * RATE) * 2), input = ['-v', 'error', '-y', '-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', 'pipe:0'];
  lesson.says.forEach((s, i) => speech[i].pcm.copy(out, Math.round(s.t0 * RATE) * 2));
  const heard = await ffmpegPipe([...input, '-af', 'ebur128=metadata=1,ametadata=mode=print:key=lavfi.r128.I:file=-', '-f', 'null', '-'], out, { stdout: true });
  const gain = LOUDNESS - Number(heard.toString().trim().split('=').at(-1)); // the last line is the loudness of the whole
  // latency=true: without it the limiter hands the sound on late, and the picture would run ahead of it.
  await ffmpegPipe([...input, '-af', `volume=${gain}dB,alimiter=limit=0.75:level=false:latency=true`, '-c:a', 'aac', '-aac_coder', 'fast', '-b:a', '64k', '-movflags', '+faststart', file], out);
}
