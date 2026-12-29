// Real per-scene ElevenLabs v4 turbo TTS + exact word-level timestamps & -16 LUFS broadcast mix.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spoken, soundtrack } from '../stage/voice.mjs';

const round3 = (n) => Math.round(n * 1000) / 1000;

// ElevenLabs v4 spoken text must contain only plain English words and punctuation (docs/agents/voice.md).
const BAD_SPOKEN = /[λμσθπΔΣΩ∞≈≠≤≥×÷±−→←⇒⇔²³⁴⁵⁶⁷⁸⁹⁰¹₀₁₂₃₄₅₆₇₈₉=\[\]\/\\<>^_{}]/;
// Catch accidental spoken-word leaks or raw LaTeX braces/carets in displayed subtitles.
const BAD_SHOWN_LATEX = /[\^{}\\]/;

export function checkSpokenText(text) {
  const spokenParts = [], shownParts = [];
  for (const piece of String(text || '').split(/(\[\[[^\]]*\]\])/)) {
    const m = /^\[\[([^|]*)\|([^\]]*)\]\]$/.exec(piece);
    if (m) {
      shownParts.push(m[1]);
      spokenParts.push(m[2]);
    } else {
      spokenParts.push(piece);
      shownParts.push(piece);
    }
  }
  const read = spokenParts.join('');
  const hit = BAD_SPOKEN.exec(read);
  if (hit) {
    return `Spoken text contains symbol "${hit[0]}" in "${read.slice(0, 90)}" — wrap with [[shown|spoken words]], e.g. [[λ = 2|lambda equals two]].`;
  }
  const shown = shownParts.join('');
  if (/\bcomma\b/i.test(shown)) {
    return `Displayed caption contains literal word "comma" in "${shown.slice(0, 90)}" — write clean notation inside [[(2, 1)|two, one]].`;
  }
  const latex = BAD_SHOWN_LATEX.exec(shown);
  if (latex) {
    return `Displayed caption contains raw LaTeX "${latex[0]}" in "${shown.slice(0, 90)}" — use clean Unicode or plain text in the shown side (e.g. e⁻ⁱ²ᵖᶠᵗ or x²), never ^{...}.`;
  }
  return '';
}

function extractWords(item, t0) {
  const shown = item.shown || '';
  const matches = [...shown.matchAll(/\S+/g)];
  const starts = matches.map((m) => t0 + item.at(m.index));
  return matches.map((m, i) => [
    m[0],
    round3(starts[i]),
    round3(i + 1 < starts.length ? Math.max(starts[i] + 0.04, starts[i + 1]) : t0 + item.dur),
  ]);
}

export async function synthSceneAudio(dir, { scene, lines, leadIn = 0.45, tailOut = 0.55, voice, log = console.log, onUse = () => {} }) {
  if (!/^[a-z0-9_-]+$/i.test(scene)) throw new Error(`Invalid scene id "${scene}"`);
  if (!Array.isArray(lines) || !lines.length) throw new Error('lines must be a non-empty array of { id, text, pauseAfter? }');

  const texts = lines.map((l) => String(l.text || '').trim());
  for (const [i, txt] of texts.entries()) {
    if (!txt) throw new Error(`Line ${i + 1} is empty`);
    const err = checkSpokenText(txt);
    if (err) throw Object.assign(new Error(`Line "${lines[i].id || i + 1}": ${err}`), { status: 400 });
  }

  const speech = await spoken(texts, voice, { log, onUse });
  let t = Number(leadIn) || 0.45;
  const timedLines = lines.map((line, i) => {
    const s = speech[i];
    const t0 = round3(t);
    const t1 = round3(t + s.dur);
    const pauseAfter = line.pauseAfter != null ? Math.max(0.2, Number(line.pauseAfter)) : 0.5;
    t = t1 + pauseAfter;
    return {
      id: String(line.id || `l${i + 1}`),
      text: texts[i],
      shown: s.shown,
      t0, t1,
      dur: round3(s.dur),
      pauseAfter: round3(pauseAfter),
      words: extractWords(s, t0),
    };
  });

  const dur = round3(Math.max(t - (timedLines.at(-1)?.pauseAfter || 0) + (Number(tailOut) || 0.55), 1));
  const data = { scene, dur, leadIn: round3(Number(leadIn) || 0.45), tailOut: round3(Number(tailOut) || 0.55), lines: timedLines };

  mkdirSync(join(dir, 'audio'), { recursive: true });
  writeFileSync(join(dir, 'audio', `${scene}.json`), JSON.stringify(data, null, 2));

  const summary = timedLines.map((l) => `  ${l.id} [${l.t0.toFixed(2)}s..${l.t1.toFixed(2)}s, pause ${l.pauseAfter.toFixed(2)}s]: "${l.shown}"\n      words: ${l.words.map(([w, a]) => `${w}@${a.toFixed(2)}`).join(' ')}`);
  return { data, speech, report: `Synthesized audio for "${scene}" (dur=${dur.toFixed(2)}s, ${timedLines.length} lines):\n${summary.join('\n')}` };
}

export async function stitchLessonAudio(dir, scenes, voice, { gapBetweenScenes = 0.65, speechByScene = null, log = console.log, onUse = () => {} } = {}) {
  const sceneMeta = [], allTexts = [], says = [], cachedSpeech = [];
  let cursor = 0, haveAllSpeech = Boolean(speechByScene);

  for (const s of scenes) {
    const audioPath = join(dir, 'audio', `${s.id}.json`);
    if (!existsSync(audioPath)) throw new Error(`Missing audio/${s.id}.json — call tts_scene for "${s.id}" first.`);
    const data = JSON.parse(readFileSync(audioPath, 'utf8'));
    const t0 = round3(cursor), t1 = round3(cursor + data.dur);
    sceneMeta.push({ id: s.id, title: s.title, t0, t1, dur: data.dur, lineCount: data.lines.length });
    const scSpeech = speechByScene?.get(s.id);
    if (!Array.isArray(scSpeech) || scSpeech.length !== data.lines.length) haveAllSpeech = false;
    else cachedSpeech.push(...scSpeech);
    for (const l of data.lines) {
      allTexts.push(l.text);
      says.push({ t0: round3(t0 + l.t0), t1: round3(t0 + l.t1), text: l.shown || l.text, scene: s.id, id: l.id });
    }
    cursor = t1 + gapBetweenScenes;
  }

  const totalDur = round3(Math.max(1, cursor - gapBetweenScenes + 0.4));
  const stitchKey = createHash('sha1').update(JSON.stringify({ voice, totalDur, says })).digest('hex');
  const voicePath = join(dir, 'voice.m4a'), stampPath = join(dir, 'audio', '.stitch-key');
  if (!existsSync(voicePath) || !existsSync(stampPath) || readFileSync(stampPath, 'utf8').trim() !== stitchKey) {
    const speech = haveAllSpeech ? cachedSpeech : await spoken(allTexts, voice, { log, onUse });
    await soundtrack({ dur: totalDur, says }, speech, voicePath);
    writeFileSync(stampPath, stitchKey);
  }
  return { dur: totalDur, scenes: sceneMeta, says };
}
