import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { endianness } from 'node:os';
import { join } from 'node:path';
import { words } from './dsl.mjs';
import { ffmpegPipe, readJsonSafeSync } from './shared/fs.mjs';
import { ELEMENT_NAMES, SUB, SUP, shownText, spokenText } from './shared/speech.mjs';
import { escapeHtml, escapeInlineJson } from './shared/text.mjs';
import { RATE, synthAll } from './tts.mjs';

const IS_LE = endianness() === 'LE';
const SCENE_IN = 0.7, SCENE_OUT = 0.5, SUB_MAX = 88;

function formulaSubscripts(s) {
  return s.replace(/\b[A-Z][A-Za-z0-9()]*\d[A-Za-z0-9()]*([+\-−]?)/g, (all, sign, at, str) => {
    const tok = sign ? all.slice(0, -1) : all, parts = tok.match(/[A-Z][a-z]?|\d+|[()]/g);
    if (!parts || parts.join('') !== tok || !parts.every((p) => /\d|[()]/.test(p) || Object.hasOwn(ELEMENT_NAMES, p))) return all;
    if (sign && !/[A-Za-z0-9]/.test(str[at + all.length] || '') && parts.length === 2) return parts[0] + [...parts[1]].map((c) => SUP[c]).join('') + (sign === '+' ? '⁺' : '⁻');
    return tok.replace(/([A-Za-z)])(\d+)/g, (_, a, d) => a + [...d].map((c) => SUB[c]).join('')) + sign;
  });
}
export const spoken = spokenText;
export const shown = (s) => formulaSubscripts(shownText(s));

function chunk(text) {
  if (text.length <= SUB_MAX) return [text];
  const mid = text.length / 2;
  let best = -1;
  for (const re of [/[.?!;:] /g, /, /g, / /g]) {
    for (const m of text.matchAll(re)) {
      const at = m.index + m[0].length - 1;
      if (at > 15 && at < text.length - 15 && (best < 0 || Math.abs(at - mid) < Math.abs(best - mid))) best = at;
    }
    if (best > 0 && Math.abs(best - mid) < text.length * 0.3) break;
  }
  return best < 0 ? [text] : [...chunk(text.slice(0, best).trim()), ...chunk(text.slice(best).trim())];
}

function shownToSpokenMap(say) {
  const re = /\[\[([^|\]]*)\|([^\]]*)\]\]/g, map = [];
  let at = 0, m, sh = '', sp = '';
  const copy = (x) => { for (let i = 0; i <= x.length; i++) map[sh.length + i] = sp.length + i; sh += x; sp += x; };
  while ((m = re.exec(say))) {
    copy(say.slice(at, m.index));
    for (let i = 0; i <= m[1].length; i++) map[sh.length + i] = sp.length + Math.round((i / Math.max(1, m[1].length)) * m[2].length);
    sh += m[1]; sp += m[2]; at = m.index + m[0].length;
  }
  copy(say.slice(at));
  return { shown: sh, spoken: sp, map };
}

const countUnits = (rev, html) => (rev === 'rows' ? (html.match(/class="(row|opt)"/g) || []).length || 1
  : rev === 'words' ? (html.match(/class="w[ "]/g) || []).length || 1 : 1);
const norm = (w) => w.toLowerCase().replace(/[^a-z0-9]/g, '');

function timeTokens(tokens, heardWords, total) {
  const a = tokens.map(norm), b = heardWords.map((w) => norm(w[0])), n = a.length, m = b.length, W = m + 1;
  const dp = new Uint16Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    dp[i * W + j] = a[i] && a[i] === b[j] ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
  }
  const s = new Array(n).fill(null), e = new Array(n).fill(null);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] && a[i] === b[j]) { s[i] = heardWords[j][1]; e[i] = heardWords[j][2]; i++; j++; }
    else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) i++; else j++;
  }
  const matched = s.filter((x) => x !== null).length;
  for (let i = 0; i < n;) {
    if (s[i] !== null) { i++; continue; }
    let k = i; while (k < n && s[k] === null) k++;
    const from = i ? e[i - 1] : 0, to = k < n ? s[k] : total;
    const len = tokens.slice(i, k).reduce((x, t) => x + t.length + 1, 0);
    for (let q = i, c = 0; q < k; q++) { s[q] = from + ((to - from) * c) / len; c += tokens[q].length + 1; e[q] = from + ((to - from) * c) / len; }
    i = k;
  }
  return { s, e, matched: matched / Math.max(1, n) };
}

const PACE = { sentence: 0.5, comma: 0.3, other: 0.2, tempo: 1 };
const FRAME_SAMPLES = Math.round(RATE * 0.01);
const QUIET_SQ_SUM = (32768 * 10 ** (-38 / 20)) ** 2 * FRAME_SAMPLES;
const SILENT_SQ_SUM = (32768 * 10 ** (-50 / 20)) ** 2 * FRAME_SAMPLES;
const pcmInt16View = (pcm) => (IS_LE && (pcm.byteOffset & 1) === 0 ? new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length >> 1) : null);

function frameSqSum(pcm, view, start, count) {
  let q = 0;
  if (view) for (let k = start, end = start + count; k < end; k++) q += view[k] * view[k];
  else for (let k = start, end = start + count; k < end; k++) { const v = pcm.readInt16LE(k << 1); q += v * v; }
  return q;
}

const cutsCumCache = new WeakMap();
function cumulativeRemoved(cuts) {
  let cum = cutsCumCache.get(cuts);
  if (cum && cum.length === cuts.length + 1) return cum;
  cum = new Float64Array(cuts.length + 1);
  for (let i = 0; i < cuts.length; i++) cum[i + 1] = cum[i] + (cuts[i][1] - cuts[i][0]);
  cutsCumCache.set(cuts, cum);
  return cum;
}

export function mapTime(cuts, t) {
  const n = cuts.length;
  if (!n) return t;
  const x = t * RATE;
  if (n < 8) {
    let removed = 0;
    for (let i = 0; i < n && cuts[i][0] < x; i++) removed += Math.min(x, cuts[i][1]) - cuts[i][0];
    return (x - removed) / RATE;
  }
  const cum = cumulativeRemoved(cuts);
  let lo = 0, hi = n;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (cuts[mid][0] < x) lo = mid + 1; else hi = mid; }
  if (lo === 0) return t;
  const idx = lo - 1;
  return (x - (cum[idx] + Math.min(x, cuts[idx][1]) - cuts[idx][0])) / RATE;
}

const tempoPcm = (pcm, tempo) => ffmpegPipe(['-v', 'error', '-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', 'pipe:0',
  '-af', `atempo=${tempo}`, '-f', 's16le', '-ar', String(RATE), '-ac', '1', 'pipe:1'], pcm, { stdout: true });

async function applyPace(pcm, words, pace) {
  const F = FRAME_SAMPLES, nFrames = Math.floor((pcm.length >> 1) / F), loudPrefix = new Int32Array(nFrames + 1), view = pcmInt16View(pcm);
  for (let fi = 0; fi < nFrames; fi++) loudPrefix[fi + 1] = loudPrefix[fi] + (frameSqSum(pcm, view, fi * F, F) >= QUIET_SQ_SUM ? 1 : 0);
  const cuts = [];
  for (let i = 0; i + 1 < words.length; i++) {
    const a = words[i][2], b = words[i + 1][1], w = words[i][0].trim();
    const cap = /[.?!]["”’)]?$/.test(w) ? pace.sentence : /[,;:]$/.test(w) ? pace.comma : pace.other;
    if (b - a <= cap) continue;
    for (let fi = Math.max(0, Math.ceil(((a + cap / 2) * RATE) / F)), fiEnd = Math.min(nFrames, Math.floor(((b - cap / 2) * RATE) / F)); fi < fiEnd; fi++) {
      if (loudPrefix[Math.min(nFrames, fi + 7)] - loudPrefix[Math.max(0, fi - 6)] > 0) continue;
      const f = fi * F;
      if (cuts.length && cuts.at(-1)[1] === f) cuts.at(-1)[1] = f + F; else cuts.push([f, f + F]);
    }
  }
  const kept = [];
  let at = 0;
  for (const [a, b] of cuts) { kept.push(pcm.subarray(at * 2, a * 2)); at = b; }
  kept.push(pcm.subarray(at * 2));
  let out = cuts.length ? Buffer.concat(kept) : pcm;
  let moved = words.map(([w, s, e, ...r]) => [w, mapTime(cuts, s), mapTime(cuts, e), ...r]);
  if (pace.tempo && pace.tempo !== 1 && out.length) {
    out = await tempoPcm(out, pace.tempo);
    moved = moved.map(([w, s, e, ...r]) => [w, s / pace.tempo, e / pace.tempo, ...r]);
  }
  return { pcm: out, words: moved };
}

function quietCut(pcm, a, b) {
  const F = FRAME_SAMPLES, n = pcm.length >> 1, view = pcmInt16View(pcm);
  let best = null, run = null;
  for (let f = Math.round(a * RATE), lim = Math.min(Math.round(b * RATE), n); f + F <= lim; f += F) {
    if (frameSqSum(pcm, view, f, F) < SILENT_SQ_SUM) {
      run = run ? [run[0], f + F] : [f, f + F];
      if (!best || run[1] - run[0] > best[1] - best[0]) best = run;
    } else run = null;
  }
  return best ? (best[0] + best[1]) / 2 / RATE : Math.max(a, (a + b) / 2 - Math.min(0.15, (b - a) / 4));
}

function fakeNarration(script) {
  const ws = [];
  let t = 0.1;
  for (const [i, line] of script.entries()) {
    for (const w of line.split(/\s+/).filter(Boolean)) { const d = 0.12 + w.length * 0.055; ws.push([w, +t.toFixed(3), +(t + d).toFixed(3)]); t += d + 0.06; }
    if (i < script.length - 1) t += 0.5;
  }
  return { pcm: Buffer.alloc(Math.ceil((t + 0.3) * RATE) * 2), words: ws };
}

async function narrate(lesson, beats, { log }) {
  const script = beats.map((b) => spoken(b.say));
  let pcm, heardWords;
  if (lesson.voice?.model === 'fake') ({ pcm, words: heardWords } = fakeNarration(script));
  else {
    const [pcmFile] = await synthAll([script.join('\n\n')], lesson.voice, { log });
    pcm = readFileSync(pcmFile);
    heardWords = readJsonSafeSync(`${pcmFile}.words.json`, []);
    const pace = lesson.pace === false ? null : { ...PACE, ...lesson.pace };
    if (pace && heardWords.length) {
      const before = pcm.length / 2 / RATE;
      ({ pcm, words: heardWords } = await applyPace(pcm, heardWords, pace));
      log(`pace: narration ${before.toFixed(0)} s -> ${(pcm.length / 2 / RATE).toFixed(0)} s (gaps capped at ${pace.sentence}/${pace.comma}/${pace.other} s, tempo ${pace.tempo})`);
    } else if (pace?.tempo && pace.tempo !== 1 && pcm.length) pcm = await tempoPcm(pcm, pace.tempo);
  }
  const total = pcm.length / 2 / RATE, tokens = script.map((x) => x.split(/\s+/).filter(Boolean));
  const timed = timeTokens(tokens.flat(), heardWords, total);
  if (timed.matched < 0.8) log(`warning: only ${(timed.matched * 100).toFixed(0)}% of the script was heard in the narration`);
  let k = 0;
  for (const [bi, beat] of beats.entries()) {
    const n = tokens[bi].length;
    beat.ts = timed.s.slice(k, k + n); beat.te = timed.e.slice(k, k + n);
    beat.s = beat.ts[0]; beat.e = beat.te[n - 1];
    const chars = new Array(n + 1);
    chars[0] = 0;
    for (let j = 0; j < n; j++) chars[j + 1] = chars[j] + tokens[bi][j].length + 1;
    beat.chars = chars;
    k += n;
  }
  const cut = beats.map((b, i) => (i + 1 < beats.length ? quietCut(pcm, b.e, beats[i + 1].s) : total));
  return { pcm, total, cut, matched: timed.matched };
}

function layout(lesson, scenes, cut, { first = 0, offset = 0.2 } = {}) {
  const tl = { scenes: [], blocks: [], ops: [], subs: [], pauses: [] }, sceneHtml = [], audio = [];
  let sceneStart = 0, bi = 0;
  for (const [si, scene] of scenes.entries()) {
    const cols = { L: [], R: [] }, id = `s${first + si}`;
    const optId = scene.optId ?? scene.beats.flatMap((bt) => bt.items).find((x) => x.kind === 'block' && x.html.includes('class="opts"'))?.id;
    for (const beat of scene.beats) {
      const from = bi ? cut[bi - 1] : 0, to = cut[bi], shift = offset;
      audio.push({ at: from + offset, from, to });
      const text = shownText(beat.say), speech = shownToSpokenMap(beat.say);
      const when = (f) => {
        const c = f * beat.chars.at(-1);
        let i = beat.chars.findIndex((x) => x > c) - 1;
        i = Math.min(i < 0 ? beat.ts.length - 1 : i, beat.ts.length - 1);
        return shift + beat.ts[i] + Math.min(1, (c - beat.chars[i]) / (beat.chars[i + 1] - beat.chars[i])) * (beat.te[i] - beat.ts[i]);
      };
      const t0 = shift + beat.s, D = beat.e - beat.s;
      const at = (a, fallback) => {
        if (a === undefined) return fallback;
        if (typeof a === 'number') return when(a);
        const i = text.toLowerCase().indexOf(a.toLowerCase());
        if (i < 0) throw new Error(`at: "${a}" is not in the narration "${text}"`);
        return when((speech.map[i] ?? speech.spoken.length) / speech.spoken.length);
      };
      const blocks = beat.items.filter((x) => x.kind === 'block');
      blocks.forEach((b, i) => {
        const slot = D / blocks.length, start = at(b.at, when(i / blocks.length)), n = countUnits(b.rev, b.html);
        const auto = { words: 0.3, wipe: 0.45, rows: Math.min(1.2, n * 0.2), fade: 0.3, mol: 0.5, draw: Math.min(2.2, Math.max(0.6, slot * 0.6)) }[b.rev];
        tl.blocks.push({ id: b.id, rev: b.rev, t0: +start.toFixed(3), t1: +(start + (b.dur ?? auto)).toFixed(3) });
        (cols[b.to] || cols.L).push(`<div class="blk rev-${b.rev} ${b.cls}" id="${b.id}" style="${b.style}">${b.html}</div>`);
      });
      for (const o of beat.items.filter((x) => x.kind === 'op')) tl.ops.push({ id: o.id, op: o.op, t: +at(o.at, t0).toFixed(3), dur: o.dur ?? (o.op === 'show' ? 0.8 : 0.3), hold: o.hold });
      const pieces = shown(beat.say).split(/(?<=[.?!])\s+/).flatMap(chunk), len = pieces.reduce((x, p) => x + p.length + 1, 0);
      for (let c = 0, pi = 0; pi < pieces.length; pi++) {
        const p = pieces[pi], a = c ? when((speech.map[c] ?? speech.spoken.length) / speech.spoken.length) : t0;
        c += p.length + 1;
        tl.subs.push({ t0: +a.toFixed(3), t1: +(c >= len ? t0 + D + 0.25 : when((speech.map[c] ?? speech.spoken.length) / speech.spoken.length)).toFixed(3), text: p });
      }
      const hold = beat.items.filter((x) => x.kind === 'pause').reduce((x, p) => x + p.secs, 0) * (lesson.pauseScale ?? 1);
      if (hold) {
        const entry = { t0: +(to + offset).toFixed(3), t1: +(to + offset + hold).toFixed(3), sceneId: id };
        if (scene.role) entry.role = scene.role;
        if (optId) entry.optId = optId;
        tl.pauses.push(entry);
        offset += hold;
      }
      bi++;
    }
    const sceneEnd = cut[bi - 1] + offset + SCENE_OUT;
    const sceneEntry = { id, t0: +sceneStart.toFixed(3), t1: +sceneEnd.toFixed(3) };
    if (scene.role) sceneEntry.role = scene.role;
    tl.scenes.push(sceneEntry);
    offset += SCENE_OUT + SCENE_IN; sceneStart = sceneEnd;
    sceneHtml.push(`<section class="scene layout-${scene.layout}" id="${id}"><div class="scene-title">${words(scene.title)}</div><div class="cols"><div class="col L">${cols.L.join('')}</div>${cols.R.length ? `<div class="col R">${cols.R.join('')}</div>` : ''}</div></section>`);
  }
  tl.dur = +sceneStart.toFixed(3);
  return { tl, sceneHtml, audio };
}

function assemble(pcm, audio, dur) {
  const out = Buffer.alloc(Math.ceil(dur * RATE) * 2);
  for (const a of audio) pcm.copy(out, Math.round(a.at * RATE) * 2, Math.round(a.from * RATE) * 2, Math.round(a.to * RATE) * 2);
  return out;
}

const aacArgs = (outFile) => ['-v', 'error', '-y', '-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', 'pipe:0', '-c:a', 'aac', '-b:a', '64k', '-ac', '1', '-movflags', '+faststart', outFile];
const stamp = (s) => new Date(Math.max(0, s) * 1000).toISOString().slice(11, 23).replace('.', ',');
const srt = (subs, offset = 0) => subs.map((s, i) => `${i + 1}\n${stamp(s.t0 + offset)} --> ${stamp(s.t1 + offset)}\n${s.text}\n`).join('\n');

function finishLessonFiles(lesson, part, outDir, tl, sceneHtml) {
  rmSync(join(outDir, 'audio.wav'), { force: true });
  tl.audio = 'audio.m4a';
  writeFileSync(join(outDir, 'subs.srt'), srt(tl.subs));
  writeFileSync(join(outDir, 'index.html'), page(lesson, part, sceneHtml.join('\n'), tl));
}

/** Starts a board's narration ahead of its segment: the TTS cache keeps the clip for buildSegment. */
export async function warmNarration(lesson, scene, { log = console.log } = {}) {
  if (lesson.voice?.model !== 'fake') await synthAll([scene.beats.map((b) => spoken(b.say)).join('\n\n')], lesson.voice, { log });
}

export async function buildPart(lesson, part, outDir, { log = console.log } = {}) {
  const { pcm, cut, matched } = await narrate(lesson, part.scenes.flatMap((s) => s.beats), { log });
  const { tl, sceneHtml, audio } = layout(lesson, part.scenes, cut);
  tl.heard = +matched.toFixed(3);
  mkdirSync(outDir, { recursive: true });
  await ffmpegPipe(aacArgs(join(outDir, 'audio.m4a')), assemble(pcm, audio, tl.dur));
  finishLessonFiles(lesson, part, outDir, tl, sceneHtml);
  return tl;
}

export async function buildSegment(lesson, scene, k, outDir, { log = console.log, keepPcm = false } = {}) {
  const { pcm, cut, matched } = await narrate(lesson, scene.beats, { log });
  const { tl, sceneHtml, audio } = layout(lesson, [scene], cut, { first: k, offset: k ? SCENE_IN : 0.2 });
  tl.heard = +matched.toFixed(3);
  const out = assemble(pcm, audio, tl.dur), dir = join(outDir, 'seg');
  mkdirSync(dir, { recursive: true });
  const enc = ffmpegPipe(aacArgs(join(dir, `${k}.m4a`)), out);
  await (keepPcm ? Promise.all([writeFile(join(dir, `${k}.pcm`), out), enc]) : enc);
  const seg = { k, id: `s${k}`, title: shown(scene.title).replace(/\*\*|==|\$/g, ''), html: sceneHtml[0], tl, dur: tl.dur, audio: `seg/${k}.m4a` };
  await writeFile(join(dir, `${k}.json`), JSON.stringify(seg));
  return seg;
}

function mergeSegmentTimelines(segs) {
  const tl = { scenes: [], blocks: [], ops: [], subs: [], pauses: [] }, spans = [];
  let at = 0;
  for (const seg of segs) {
    const sh = (x, keys) => ({ ...x, ...Object.fromEntries(keys.map((k) => [k, +(x[k] + at).toFixed(3)])) });
    tl.scenes.push(...seg.tl.scenes.map((x) => sh(x, ['t0', 't1'])));
    tl.blocks.push(...seg.tl.blocks.map((x) => sh(x, ['t0', 't1'])));
    tl.ops.push(...seg.tl.ops.map((x) => sh(x, ['t'])));
    tl.subs.push(...seg.tl.subs.map((x) => sh(x, ['t0', 't1'])));
    tl.pauses.push(...seg.tl.pauses.map((x) => sh(x, ['t0', 't1'])));
    spans.push({ k: seg.k, wantBytes: (Math.round((at + seg.dur) * RATE) - Math.round(at * RATE)) * 2 });
    at += seg.dur;
  }
  tl.dur = +at.toFixed(3);
  tl.heard = +(segs.reduce((a, s) => a + (s.tl.heard || 1), 0) / Math.max(1, segs.length)).toFixed(3);
  return { tl, spans };
}

const ZERO_CHUNK = Buffer.alloc(65536);

async function writeChunk(stream, buf) {
  if (!stream.write(buf)) await once(stream, 'drain');
}

export async function joinSegmentsAsync(lesson, part, segs, outDir) {
  const { tl, spans } = mergeSegmentTimelines(segs);
  mkdirSync(outDir, { recursive: true });
  const proc = spawn('ffmpeg', aacArgs(join(outDir, 'audio.m4a')), { stdio: ['pipe', 'ignore', 'pipe'] });
  const err = [];
  proc.stderr.on('data', (c) => err.push(c));
  const done = new Promise((ok, fail) => {
    proc.on('error', fail);
    proc.on('close', (code) => (code === 0 ? ok() : fail(new Error(`ffmpeg exited ${code}: ${Buffer.concat(err).toString().trim().slice(0, 300)}`))));
  });
  proc.stdin.on('error', () => {});
  try {
    for (const { k, wantBytes } of spans) {
      let sent = 0;
      const rs = createReadStream(join(outDir, 'seg', `${k}.pcm`));
      for await (const chunk of rs) {
        const remain = wantBytes - sent;
        if (remain <= 0) { rs.destroy(); break; }
        const slice = chunk.length > remain ? chunk.subarray(0, remain) : chunk;
        await writeChunk(proc.stdin, slice);
        sent += slice.length;
      }
      while (sent < wantBytes) {
        const pad = Math.min(ZERO_CHUNK.length, wantBytes - sent);
        await writeChunk(proc.stdin, pad === ZERO_CHUNK.length ? ZERO_CHUNK : ZERO_CHUNK.subarray(0, pad));
        sent += pad;
      }
    }
    proc.stdin.end();
    await done;
  } catch (e) {
    proc.stdin.destroy();
    proc.kill();
    await done.catch(() => {});
    throw e;
  }
  finishLessonFiles(lesson, part, outDir, tl, segs.map((s) => s.html));
  dropSegmentAudio(outDir);
  return tl;
}

// shortcut: kept sync for engine/ai/live.mjs until Track 4 switches to joinSegmentsAsync.
export function joinSegments(lesson, part, segs, outDir) {
  const { tl, spans } = mergeSegmentTimelines(segs), pcms = [];
  for (const { k, wantBytes } of spans) {
    const pcm = readFileSync(join(outDir, 'seg', `${k}.pcm`));
    pcms.push(pcm.length >= wantBytes ? pcm.subarray(0, wantBytes) : Buffer.concat([pcm, Buffer.alloc(wantBytes - pcm.length)]));
  }
  mkdirSync(outDir, { recursive: true });
  execFileSync('ffmpeg', aacArgs(join(outDir, 'audio.m4a')), { input: Buffer.concat(pcms), maxBuffer: 1024 * 1024 });
  finishLessonFiles(lesson, part, outDir, tl, segs.map((s) => s.html));
  dropSegmentAudio(outDir);
  return tl;
}

export function dropSegmentAudio(outDir) {
  const dir = join(outDir, 'seg');
  if (existsSync(dir)) for (const f of readdirSync(dir)) if (f.endsWith('.pcm')) rmSync(join(dir, f), { force: true });
}

export const livePage = (lesson, part, src) => page(lesson, part, '', null, src);

export function boardStarts(tl, { late = 2.0, spill = 0.3 } = {}) {
  const bad = [];
  for (const s of tl.scenes) {
    const subs = tl.subs.filter((x) => x.t0 >= s.t0 - 1e-6 && x.t0 < s.t1);
    if (!subs.length) { bad.push(`${s.id}: no narration on this board`); continue; }
    if (subs[0].t0 - s.t0 > late) bad.push(`${s.id}: the first word comes ${(subs[0].t0 - s.t0).toFixed(2)} s after the board opens`);
    const over = tl.subs.find((x) => x.t0 < s.t0 - 1e-6 && x.t1 > s.t0 + spill);
    if (over) bad.push(`${s.id}: "${over.text.slice(0, 40)}" is still being said when this board opens`);
  }
  return bad;
}

function page(lesson, part, scenes, tl, live = null) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(part.label)}</title>
<link rel="stylesheet" href="/node_modules/katex/dist/katex.min.css">
<link rel="stylesheet" href="/node_modules/@fontsource/inter/400.css">
<link rel="stylesheet" href="/node_modules/@fontsource/inter/600.css">
<link rel="stylesheet" href="/node_modules/@fontsource/inter/800.css">
<link rel="stylesheet" href="/node_modules/@fontsource/caveat/600.css">
<link rel="stylesheet" href="/engine/style.css">
<script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.min.js"}}</script>
</head><body>
<header><div class="hd-l">${words(lesson.short)}</div><div class="hd-r"><b>${words(part.label)}</b> · ${words(part.topic)}</div>
<div class="progress"><i id="bar"></i></div></header>
<main>${scenes}</main>
<div id="pause"><b>❚❚</b> <span>Pause and try</span><i></i></div>
<div id="sub"${lesson.subtitles === false ? ' style="display:none"' : ''}><span></span></div>
${tl ? `<script>window.TL = ${escapeInlineJson(tl)};</script>` : `<script>window.LIVE = ${escapeInlineJson({ src: live })};</script>`}
<script type="module" src="/engine/runtime.js"></script>
</body></html>`;
}
