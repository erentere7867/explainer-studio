// Lesson part -> out/<lesson>/<part>/{index.html, audio.m4a, subs.srt}. Narration is generated first, and the board
// follows it: Whisper's word timestamps decide when each line is written.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { words } from './dsl.mjs';
import { RATE, synthAll } from './tts.mjs';
import { PYTHON } from './python-path.mjs';

const ENGINE = new URL('.', import.meta.url).pathname;
const SCENE_IN = 0.7; // board change before the first beat of a scene
const SCENE_OUT = 0.5; // pause at the end of a scene, so the last line can be read
const SUB_MAX = 88; // characters per subtitle line pair

const ELEMENTS = new Set(('H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se ' +
  'Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf ' +
  'Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra U Pu').split(' '));
const SUB = '₀₁₂₃₄₅₆₇₈₉', SUP = '⁰¹²³⁴⁵⁶⁷⁸⁹';

// Chemical formulas in subtitles get real subscripts: "K2Cr2O7" -> "K₂Cr₂O₇", and a single element's ion its charge as a
// superscript: "Mn2+" -> "Mn²⁺" (a polyatomic one, "SO42-", is ambiguous and keeps its digits). Only tokens made entirely
// of element symbols, digits and brackets qualify, so ordinary words and numbers are left alone. Every character is
// replaced by one character, so positions in the text do not move (cue phrases are found before this, build.layout).
function formulaSubscripts(s) {
  return s.replace(/\b[A-Z][A-Za-z0-9()]*\d[A-Za-z0-9()]*([+\-−]?)/g, (all, sign, at, str) => {
    const tok = sign ? all.slice(0, -1) : all;
    const parts = tok.match(/[A-Z][a-z]?|\d+|[()]/g);
    if (!parts || parts.join('') !== tok) return all;
    if (!parts.every((p) => /\d|[()]/.test(p) || ELEMENTS.has(p))) return all;
    // A charge ends the formula ("Mn2+ ion"); a hyphen inside a word does not ("O2-rich").
    const charge = sign && !/[A-Za-z0-9]/.test(str[at + all.length] || '');
    if (charge && parts.length === 2) return parts[0] + [...parts[1]].map((c) => SUP[c]).join('') + (sign === '+' ? '⁺' : '⁻');
    return tok.replace(/([A-Za-z)])(\d+)/g, (_, a, d) => a + [...d].map((c) => SUB[c]).join('')) + sign;
  });
}
const unwrap = (s) => s.replace(/\[\[([^|\]]*)\|([^\]]*)\]\]/g, '$1'); // what [[shown|spoken]] shows
export const spoken = (s) => s.replace(/\[\[([^|\]]*)\|([^\]]*)\]\]/g, '$2');
export const shown = (s) => formulaSubscripts(unwrap(s));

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
  if (best < 0) return [text];
  return [...chunk(text.slice(0, best).trim()), ...chunk(text.slice(best).trim())];
}


/** Character positions in the shown side of [[shown|spoken]] mapped onto the spoken side (both without markup). */
function shownToSpokenMap(say) {
  const re = /\[\[([^|\]]*)\|([^\]]*)\]\]/g;
  let at = 0, m, shown = '', spoken = '';
  const map = [];
  const copy = (x) => { for (let i = 0; i <= x.length; i++) map[shown.length + i] = spoken.length + i; shown += x; spoken += x; };
  while ((m = re.exec(say))) {
    copy(say.slice(at, m.index));
    const sh = m[1], sp = m[2];
    for (let i = 0; i <= sh.length; i++) map[shown.length + i] = spoken.length + Math.round((i / Math.max(1, sh.length)) * sp.length);
    shown += sh; spoken += sp;
    at = m.index + m[0].length;
  }
  copy(say.slice(at));
  return { shown, spoken, map };
}

function countUnits(rev, html) {
  if (rev === 'rows') return (html.match(/class="(row|opt)"/g) || []).length || 1;
  if (rev === 'words') return (html.match(/class="w[ "]/g) || []).length || 1;
  return 1;
}

const norm = (w) => w.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Word timestamps (forced alignment of the script, engine/align.py), cached next to the narration. */
function heard(pcmFile, text) {
  const cache = `${pcmFile}.words.json`;
  if (!existsSync(cache)) {
    const out = execFileSync(PYTHON, ['-I', join(ENGINE, 'align.py'), pcmFile], { input: text, maxBuffer: 1 << 26 });
    writeFileSync(`${cache}.${process.pid}.tmp`, out);
    renameSync(`${cache}.${process.pid}.tmp`, cache);
  }
  return JSON.parse(readFileSync(cache, 'utf8'));
}

// Gives every script word a start and end time: words Whisper heard as written take its times (longest common
// subsequence); the rest (numbers read out, formulas spelled letter by letter) share the time between their matched
// neighbours by length.
function timeTokens(tokens, heardWords, total) {
  const a = tokens.map(norm), b = heardWords.map((w) => norm(w[0]));
  const n = a.length, m = b.length, W = m + 1;
  const dp = new Uint16Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * W + j] = a[i] && a[i] === b[j] ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
    }
  }
  const s = new Array(n).fill(null), e = new Array(n).fill(null);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] && a[i] === b[j]) { s[i] = heardWords[j][1]; e[i] = heardWords[j][2]; i++; j++; }
    else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) i++;
    else j++;
  }
  const matched = s.filter((x) => x !== null).length;
  for (let i = 0; i < n;) {
    if (s[i] !== null) { i++; continue; }
    let k = i;
    while (k < n && s[k] === null) k++;
    const from = i ? e[i - 1] : 0, to = k < n ? s[k] : total;
    const len = tokens.slice(i, k).reduce((x, t) => x + t.length + 1, 0);
    let c = 0;
    for (let q = i; q < k; q++) {
      s[q] = from + ((to - from) * c) / len;
      c += tokens[q].length + 1;
      e[q] = from + ((to - from) * c) / len;
    }
    i = k;
  }
  return { s, e, matched: matched / Math.max(1, n) };
}

// Pace. The voice speaks at a normal rate (about 160 words a minute) but stops after almost every phrase: a fifth of
// a lesson was silence between words. Each gap is cut to a cap set by the punctuation before it, removing only audio
// that is actually quiet (so a word is never clipped, even where Whisper's times are a little off). An optional
// tempo then speeds the voice with its pitch kept. Word times move with the audio, so no new alignment is needed.
export const PACE = { sentence: 0.5, comma: 0.3, other: 0.2, tempo: 1 };
const QUIET = 32768 * 10 ** (-38 / 20); // -38 dBFS

/** Time t (seconds) in the original audio -> time after the sample ranges `cuts` ([from, to), sorted) are removed.
 * Every removed range is measured in the original's coordinates (an earlier version subtracted as it went and then
 * compared shifted times with unshifted ranges, so the boards drifted later than the voice through a lesson). */
export function mapTime(cuts, t) {
  const x = t * RATE;
  let removed = 0;
  for (const [a, b] of cuts) {
    if (a >= x) break;
    removed += Math.min(x, b) - a;
  }
  return (x - removed) / RATE;
}

// Not cached: it takes milliseconds, and a cached copy of every clip at every pace doubled the narration cache.
function applyPace(pcmFile, pcm, words, pace) {
  const file = `${pcmFile}.pace-${process.pid}-${Date.now()}`;
  const F = Math.round(RATE * 0.01); // 10 ms frames
  const loud = (f) => { let q = 0; for (let k = f; k < f + F; k++) { const v = pcm.readInt16LE(k * 2); q += v * v; } return Math.sqrt(q / F) >= QUIET; };
  const cuts = []; // [from, to) in samples
  for (let i = 0; i + 1 < words.length; i++) {
    const a = words[i][2], b = words[i + 1][1], w = words[i][0].trim();
    const cap = /[.?!]["”’)]?$/.test(w) ? pace.sentence : /[,;:]$/.test(w) ? pace.comma : pace.other;
    if (b - a <= cap) continue;
    for (let f = Math.round((a + cap / 2) * RATE); f + F <= Math.round((b - cap / 2) * RATE) && (f + F) * 2 <= pcm.length; f += F) {
      // Only audio that is quiet for 60 ms on either side: a word's soft start or end is never cut.
      let near = false;
      for (let k = -6; k <= 6 && !near; k++) { const g = f + k * F; near = g >= 0 && (g + F) * 2 <= pcm.length && loud(g); }
      if (near) continue;
      if (cuts.length && cuts.at(-1)[1] === f) cuts.at(-1)[1] = f + F; else cuts.push([f, f + F]);
    }
  }
  const kept = [];
  let at = 0;
  for (const [a, b] of cuts) { kept.push(pcm.subarray(at * 2, a * 2)); at = b; }
  kept.push(pcm.subarray(at * 2));
  let out = Buffer.concat(kept);
  let moved = words.map(([w, s, e, ...r]) => [w, mapTime(cuts, s), mapTime(cuts, e), ...r]);
  if (pace.tempo && pace.tempo !== 1) {
    try {
      writeFileSync(`${file}.in.pcm`, out);
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', `${file}.in.pcm`,
        '-af', `atempo=${pace.tempo}`, '-f', 's16le', '-ar', String(RATE), '-ac', '1', `${file}.pcm`]);
      out = readFileSync(`${file}.pcm`);
    } finally { rmSync(`${file}.in.pcm`, { force: true }); rmSync(`${file}.pcm`, { force: true }); }
    moved = moved.map(([w, s, e, ...r]) => [w, s / pace.tempo, e / pace.tempo, ...r]);
  }
  return { pcm: out, words: moved };
}

const SILENT = 32768 * 10 ** (-50 / 20); // -50 dBFS: silence for choosing a cut, stricter than QUIET

/** Middle of the longest silent stretch between times a and b (seconds); before b's likely real start otherwise. */
function quietCut(pcm, a, b) {
  const F = Math.round(RATE * 0.01), n = pcm.length / 2;
  let best = null, run = null;
  for (let f = Math.round(a * RATE); f + F <= Math.min(Math.round(b * RATE), n); f += F) {
    let q = 0;
    for (let k = f; k < f + F; k++) { const v = pcm.readInt16LE(k * 2); q += v * v; }
    if (Math.sqrt(q / F) < SILENT) {
      run = run ? [run[0], f + F] : [f, f + F];
      if (!best || run[1] - run[0] > best[1] - best[0]) best = run;
    } else run = null;
  }
  return best ? (best[0] + best[1]) / 2 / RATE : Math.max(a, (a + b) / 2 - Math.min(0.15, (b - a) / 4));
}

/** Word timestamps from a process that keeps the aligner loaded (a streamed lesson aligns board by board). */
export function aligner() {
  let child = null, buf = '';
  const waiting = [];
  const start = () => {
    child = spawn(PYTHON, ['-I', join(ENGINE, 'align.py'), '--serve'], { stdio: ['pipe', 'pipe', 'inherit'] });
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); waiting.shift()?.(line); }
    });
  };
  return {
    async align(pcmFile, text) {
      const cache = `${pcmFile}.words.json`;
      if (existsSync(cache)) return JSON.parse(readFileSync(cache, 'utf8'));
      if (!child) start();
      const line = await new Promise((ok) => { waiting.push(ok); child.stdin.write(`${JSON.stringify({ pcm: pcmFile, text })}\n`); });
      writeFileSync(cache, line);
      return JSON.parse(line);
    },
    close() { child?.stdin.end(); child = null; },
  };
}

// Narration for development and tests without credits (ttsModel "fake"): silence as long as the words would take,
// and the word times that go with it, so everything after the voice (timing, pages, players) runs as usual.
function fakeNarration(script) {
  const words = [];
  let t = 0.1;
  for (const [i, line] of script.entries()) {
    for (const w of line.split(/\s+/).filter(Boolean)) { const d = 0.12 + w.length * 0.055; words.push([w, +t.toFixed(3), +(t + d).toFixed(3)]); t += d + 0.06; }
    if (i < script.length - 1) t += 0.5;
  }
  return { pcm: Buffer.alloc(Math.ceil((t + 0.3) * RATE) * 2), words };
}

/** The voice for some beats: one TTS request, word times, pacing. Sets each beat's word times; returns the audio. */
async function narrate(lesson, beats, { log, align }) {
  const script = beats.map((b) => spoken(b.say));
  let pcm, heardWords;
  if (lesson.voice?.model === 'fake') ({ pcm, words: heardWords } = fakeNarration(script));
  else {
    // One request for the beats together: one voice performance, natural flow between sentences, and one request
    // instead of one per sentence (the per-minute quota stopped a sentence-per-request build after 10).
    const [pcmFile] = await synthAll([script.join('\n\n')], lesson.voice, { log });
    pcm = readFileSync(pcmFile);
    const text = script.join('\n\n');
    heardWords = align ? await align(pcmFile, text) : heard(pcmFile, text);
    const pace = lesson.pace === false ? null : { ...PACE, ...lesson.pace };
    if (pace) {
      const before = pcm.length / 2 / RATE;
      ({ pcm, words: heardWords } = applyPace(pcmFile, pcm, heardWords, pace));
      log(`pace: narration ${before.toFixed(0)} s -> ${(pcm.length / 2 / RATE).toFixed(0)} s (gaps capped at ${pace.sentence}/${pace.comma}/${pace.other} s, tempo ${pace.tempo})`);
    }
  }
  const total = pcm.length / 2 / RATE;
  const tokens = script.map((x) => x.split(/\s+/).filter(Boolean));
  const timed = timeTokens(tokens.flat(), heardWords, total);
  if (timed.matched < 0.8) log(`warning: only ${(timed.matched * 100).toFixed(0)}% of the script was heard in the narration`);
  let k = 0;
  for (const [bi, beat] of beats.entries()) {
    const n = tokens[bi].length;
    beat.ts = timed.s.slice(k, k + n);
    beat.te = timed.e.slice(k, k + n);
    beat.s = beat.ts[0];
    beat.e = beat.te[n - 1];
    beat.chars = tokens[bi].reduce((acc, t) => [...acc, acc.at(-1) + t.length + 1], [0]);
    k += n;
  }
  // The narration is cut in the natural gap after each beat. Beats are cut in the quietest stretch of the gap between
  // them, found in the audio itself: Whisper often marks a word's start late (it gave "Picture" zero length, 0.2 s
  // after its "P"), and a cut at the midpoint of its times sent the start of that word to the end of the previous board.
  const cut = beats.map((b, i) => (i + 1 < beats.length ? quietCut(pcm, b.e, beats[i + 1].s) : total));
  return { pcm, total, cut, matched: timed.matched };
}

/**
 * The board timeline for scenes whose beats are narrated (narrate()): when every block, op, subtitle and pause
 * happens, and each scene's HTML. Silence is inserted for a board change between scenes and for "pause and try"
 * holds, and everything later shifts by the inserted time. `first` numbers the scenes (s<first>, ...) and `offset`
 * is where the first beat's audio starts.
 */
function layout(lesson, scenes, cut, { first = 0, offset = 0.2 } = {}) {
  const tl = { scenes: [], blocks: [], ops: [], subs: [], pauses: [] };
  const sceneHtml = [];
  const audio = [];
  let sceneStart = 0, bi = 0;
  for (const [si, scene] of scenes.entries()) {
    const cols = { L: [], R: [] };
    for (const beat of scene.beats) {
      const from = bi ? cut[bi - 1] : 0, to = cut[bi];
      audio.push({ at: from + offset, from, to });
      const shift = offset;
      // Cue phrases are found in the narration as the validator finds them (before formulas get their sub- and
      // superscripts, which keep every position), so a phrase it accepted is always found here.
      const text = unwrap(beat.say), speech = shownToSpokenMap(beat.say);
      // Time at a fraction of the spoken text, following the narrator's actual pace word by word.
      const when = (f) => {
        const c = f * beat.chars.at(-1);
        let i = beat.chars.findIndex((x) => x > c) - 1;
        if (i < 0) i = beat.ts.length - 1;
        i = Math.min(i, beat.ts.length - 1);
        const into = (c - beat.chars[i]) / (beat.chars[i + 1] - beat.chars[i]);
        return shift + beat.ts[i] + Math.min(1, into) * (beat.te[i] - beat.ts[i]);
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
        const slot = D / blocks.length;
        const start = at(b.at, when(i / blocks.length));
        const n = countUnits(b.rev, b.html);
        // Text appears at once as its sentence starts (a viewer complained that word-by-word writing made them wait
        // to read); only drawings take a moment, so the eye can follow how they are built.
        const auto = { words: 0.3, wipe: 0.45, rows: Math.min(1.2, n * 0.2), fade: 0.3, mol: 0.5,
          draw: Math.min(2.2, Math.max(0.6, slot * 0.6)) }[b.rev];
        const end = start + (b.dur ?? auto);
        tl.blocks.push({ id: b.id, rev: b.rev, t0: +start.toFixed(3), t1: +end.toFixed(3) });
        (cols[b.to] || cols.L).push(`<div class="blk rev-${b.rev} ${b.cls}" id="${b.id}" style="${b.style}">${b.html}</div>`);
      });
      for (const o of beat.items.filter((x) => x.kind === 'op')) {
        tl.ops.push({ id: o.id, op: o.op, t: +at(o.at, t0).toFixed(3), dur: o.dur ?? (o.op === 'show' ? 0.8 : 0.3), hold: o.hold });
      }
      const pieces = shown(beat.say).split(/(?<=[.?!])\s+/).flatMap(chunk); // subtitles show formulas as formulas
      const len = pieces.reduce((x, p) => x + p.length + 1, 0);
      let c = 0;
      for (const p of pieces) {
        const a = c ? when((speech.map[c] ?? speech.spoken.length) / speech.spoken.length) : t0;
        c += p.length + 1;
        tl.subs.push({ t0: +a.toFixed(3), t1: +(c >= len ? t0 + D + 0.25 : when((speech.map[c] ?? speech.spoken.length) / speech.spoken.length)).toFixed(3), text: p });
      }
      const hold = beat.items.filter((x) => x.kind === 'pause').reduce((x, p) => x + p.secs, 0) * (lesson.pauseScale ?? 1);
      if (hold) {
        tl.pauses.push({ t0: +(to + offset).toFixed(3), t1: +(to + offset + hold).toFixed(3) });
        offset += hold;
      }
      bi++;
    }
    const sceneEnd = cut[bi - 1] + offset + SCENE_OUT;
    const id = `s${first + si}`;
    tl.scenes.push({ id, t0: +sceneStart.toFixed(3), t1: +sceneEnd.toFixed(3) });
    offset += SCENE_OUT + SCENE_IN;
    sceneStart = sceneEnd;
    sceneHtml.push(`<section class="scene layout-${scene.layout}" id="${id}"><div class="scene-title">${words(scene.title)}</div>` +
      `<div class="cols"><div class="col L">${cols.L.join('')}</div>` +
      (cols.R.length ? `<div class="col R">${cols.R.join('')}</div>` : '') + '</div></section>');
  }
  tl.dur = +sceneStart.toFixed(3);
  return { tl, sceneHtml, audio };
}

/** The voice's pieces placed on the timeline, with silence where boards change and where the lesson waits. */
function assemble(pcm, audio, dur) {
  const out = Buffer.alloc(Math.ceil(dur * RATE) * 2);
  for (const a of audio) pcm.copy(out, Math.round(a.at * RATE) * 2, Math.round(a.from * RATE) * 2, Math.round(a.to * RATE) * 2);
  return out;
}

function writeLesson(lesson, part, outDir, tl, sceneHtml, out) {
  mkdirSync(outDir, { recursive: true });
  // Only the compressed audio is kept: the player streams it and the MP4 renderer muxes it (a 10-minute WAV is about
  // 29 MB; this is about 5). A WAV left by an earlier build would go stale, so it goes too.
  const wav = join(outDir, `audio.${process.pid}.wav`);
  try {
    writeFileSync(wav, Buffer.concat([wavHeader(out.length), out]));
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', wav, '-c:a', 'aac', '-b:a', '64k', '-ac', '1',
      '-movflags', '+faststart', join(outDir, 'audio.m4a')]);
  } finally { rmSync(wav, { force: true }); rmSync(join(outDir, 'audio.wav'), { force: true }); }
  tl.audio = 'audio.m4a';
  writeFileSync(join(outDir, 'subs.srt'), srt(tl.subs));
  writeFileSync(join(outDir, 'index.html'), page(lesson, part, sceneHtml.join('\n'), tl));
}

export async function buildPart(lesson, part, outDir, { log = console.log } = {}) {
  const beats = part.scenes.flatMap((s) => s.beats);
  // The whole part is read in one request: one voice performance, natural flow between sentences.
  const { pcm, cut, matched } = await narrate(lesson, beats, { log });
  const { tl, sceneHtml, audio } = layout(lesson, part.scenes, cut);
  tl.heard = +matched.toFixed(3);
  writeLesson(lesson, part, outDir, tl, sceneHtml, assemble(pcm, audio, tl.dur));
  return tl;
}

/**
 * One board of a streamed lesson, built on its own as soon as it is written: its narration (one TTS request), word
 * times, timeline (starting at 0) and HTML, in <outDir>/seg/<k>.{json,m4a,pcm}. The player appends it; joinSegments
 * makes the usual single page at the end.
 */
export async function buildSegment(lesson, scene, k, outDir, { log = console.log, align, keepPcm = false } = {}) {
  const { pcm, cut, matched } = await narrate(lesson, scene.beats, { log, align });
  const { tl, sceneHtml, audio } = layout(lesson, [scene], cut, { first: k, offset: k ? SCENE_IN : 0.2 });
  tl.heard = +matched.toFixed(3);
  const out = assemble(pcm, audio, tl.dur);
  const dir = join(outDir, 'seg');
  mkdirSync(dir, { recursive: true });
  // The raw audio is kept only until joinSegments needs it (keepPcm, a streamed lesson); the player streams the AAC.
  writeFileSync(join(dir, `${k}.pcm`), out);
  try {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', join(dir, `${k}.pcm`),
      '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', join(dir, `${k}.m4a`)]);
  } finally { if (!keepPcm) rmSync(join(dir, `${k}.pcm`), { force: true }); }
  const seg = { k, id: `s${k}`, title: shown(scene.title).replace(/\*\*|==|\$/g, ''), html: sceneHtml[0], tl, dur: tl.dur, audio: `seg/${k}.m4a` };
  writeFileSync(join(dir, `${k}.json`), JSON.stringify(seg));
  return seg;
}

/** The segments of a streamed lesson joined into the usual page and audio (for the board check, thumbnails, MP4). */
export function joinSegments(lesson, part, segs, outDir) {
  const tl = { scenes: [], blocks: [], ops: [], subs: [], pauses: [] };
  let at = 0;
  const pcms = [];
  for (const seg of segs) {
    const sh = (x, keys) => ({ ...x, ...Object.fromEntries(keys.map((k) => [k, +(x[k] + at).toFixed(3)])) });
    tl.scenes.push(...seg.tl.scenes.map((x) => sh(x, ['t0', 't1'])));
    tl.blocks.push(...seg.tl.blocks.map((x) => sh(x, ['t0', 't1'])));
    tl.ops.push(...seg.tl.ops.map((x) => sh(x, ['t'])));
    tl.subs.push(...seg.tl.subs.map((x) => sh(x, ['t0', 't1'])));
    tl.pauses.push(...seg.tl.pauses.map((x) => sh(x, ['t0', 't1'])));
    const pcm = readFileSync(join(outDir, 'seg', `${seg.k}.pcm`));
    // Each segment's audio is exactly its timeline's length, so the next one starts where this one ends.
    const want = Math.round((at + seg.dur) * RATE) - Math.round(at * RATE);
    pcms.push(pcm.length >= want * 2 ? pcm.subarray(0, want * 2) : Buffer.concat([pcm, Buffer.alloc(want * 2 - pcm.length)]));
    at += seg.dur;
  }
  tl.dur = +at.toFixed(3);
  tl.heard = +(segs.reduce((a, s) => a + (s.tl.heard || 1), 0) / Math.max(1, segs.length)).toFixed(3);
  writeLesson(lesson, part, outDir, tl, segs.map((s) => s.html), Buffer.concat(pcms));
  dropSegmentAudio(outDir);
  return tl;
}

/** Removes the raw audio of a streamed lesson's segments (the AAC of each stays; the joined lesson has its own). */
export function dropSegmentAudio(outDir) {
  const dir = join(outDir, 'seg');
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) if (f.endsWith('.pcm')) rmSync(join(dir, f), { force: true });
}

/** The page a streamed lesson plays in while it is being written: empty, and it fetches boards as they are ready. */
export function livePage(lesson, part, src) {
  return page(lesson, part, '', null, src);
}

/**
 * Every board opens on its own first words: the narration starts soon after the board appears, and nothing from the
 * board before is still being said when it does (a drift between voice and boards once broke this; streamed
 * lessons and detours join segments, so this is checked on every joined timeline). Returns the problems found.
 */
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

export function wavHeader(n) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + n, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(n, 40);
  return h;
}

const stamp = (s) => new Date(Math.max(0, s) * 1000).toISOString().slice(11, 23).replace('.', ',');
export const srt = (subs, offset = 0) =>
  subs.map((s, i) => `${i + 1}\n${stamp(s.t0 + offset)} --> ${stamp(s.t1 + offset)}\n${s.text}\n`).join('\n');

function page(lesson, part, scenes, tl, live = null) {
  // Paths are relative to the project root, which the renderer serves over HTTP (ES modules do not load from file://).
  return `<!doctype html><html><head><meta charset="utf-8"><title>${part.label}</title>
<link rel="stylesheet" href="/node_modules/katex/dist/katex.min.css">
<link rel="stylesheet" href="/node_modules/@fontsource/inter/400.css">
<link rel="stylesheet" href="/node_modules/@fontsource/inter/600.css">
<link rel="stylesheet" href="/node_modules/@fontsource/inter/800.css">
<link rel="stylesheet" href="/node_modules/@fontsource/caveat/600.css">
<link rel="stylesheet" href="/engine/style.css">
<script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
</head><body>
<header><div class="hd-l">${words(lesson.short)}</div><div class="hd-r"><b>${words(part.label)}</b> · ${words(part.topic)}</div>
<div class="progress"><i id="bar"></i></div></header>
<main>${scenes}</main>
<div id="pause"><b>❚❚</b> <span>Pause and try</span><i></i></div>
<div id="sub"${lesson.subtitles === false ? ' style="display:none"' : ''}><span></span></div>
${tl ? `<script>window.TL = ${JSON.stringify(tl)};</script>` : `<script>window.LIVE = ${JSON.stringify({ src: live })};</script>`}
<script type="module" src="/engine/runtime.js"></script>
</body></html>`;
}
