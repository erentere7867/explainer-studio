// Everything a student can choose, in one place, so an app can draw its settings screen from this list and the engine
// can apply it. Each setting says which stage it changes, which is what it costs to change it:
//   plan       the lesson is written again by the model (model calls, then a new narration)
//   narration  the narration is generated again (one TTS request); the plan is kept
//   build      the lesson is rebuilt from the saved plan and narration (free, seconds)
//   render     only the video changes (free, CPU)
// `node engine/cli.mjs settings` prints this list as JSON. Values come from: defaults < lesson.mjs `settings` <
// command line (--set key=value, or the shortcuts --explanation, --voice, --tone, --speed, --gaps).
import { QUESTION_STYLES } from './plan/schema.mjs';
import { KOKORO_VOICES, LIBRA_ALL_STYLES, LIBRA_STYLES, LIBRA_VOICES, VOICES, isKokoroModel, isLibraModel, libraStyle, libraVoice } from './tts.mjs';

/** Tone presets: for Gemini TTS, sent as speech_metadata.style; for Libra-TTS, mapped onto its fixed styles. */
export const TONES = {
  warm: 'warm, patient teacher explaining to a complete beginner; clear and natural pace; stresses the key words',
  lively: 'warm, lively teacher; conversational pace with short pauses; sounds interested in the problem; stresses the key words',
  calm: 'calm, steady tutor; unhurried but never slow; even tone; clear articulation of numbers and units',
  energetic: 'energetic, upbeat coach; brisk conversational pace; short pauses; enthusiastic about each step',
};

/** Silence between words (see build.mjs, applyPace): the longest gap kept after a sentence, a comma, other words. */
const GAPS = {
  natural: null, // as the voice read it
  tight: { sentence: 0.5, comma: 0.3, other: 0.2 },
  brisk: { sentence: 0.35, comma: 0.2, other: 0.12 },
};

export const DEFAULT_TTS_MODEL = process.env.APP_TTS_MODEL
  || (process.env.TTS_PROVIDER === 'modal' ? 'libra-tts' : 'gemini-3.8-flash-lite-tts');

const COMMON_START = [
  { key: 'explanation', group: 'Lesson', label: 'Explanation', stage: 'plan', type: 'choice', default: 'teach',
    choices: Object.fromEntries(Object.entries(QUESTION_STYLES).map(([k, s]) => [k, { label: s.name, hint: `${s.minutes[0]}–${s.minutes[1]} min. ${s.brief}` }])) },
  { key: 'recap', group: 'Lesson', label: 'Recap questions at the end', stage: 'plan', type: 'boolean', default: true, appliesTo: ['teach'] },
  { key: 'pauses', group: 'Lesson', label: 'Pause-and-try moments', stage: 'plan', type: 'boolean', default: true, appliesTo: ['teach', 'explain'] },
];

const COMMON_END = [
  { key: 'speed', group: 'Voice', label: 'Speed', stage: 'build', type: 'number', default: 1.1, min: 0.9, max: 1.25, step: 0.05 },
  { key: 'gaps', group: 'Voice', label: 'Silence between sentences', stage: 'build', type: 'choice', default: 'tight',
    choices: { natural: { label: 'natural', hint: 'as the voice read it' }, tight: { label: 'tight', hint: 'short breaths (default)' },
      brisk: { label: 'brisk', hint: 'very short breaths' } } },
  { key: 'subtitles', group: 'Video', label: 'Subtitles on the video', stage: 'render', type: 'boolean', default: true },
  { key: 'pauseLength', group: 'Lesson', label: 'Length of pause-and-try moments', stage: 'build', type: 'number', default: 1,
    min: 0.5, max: 2, step: 0.25, hint: '× the length the lesson asks for', appliesTo: ['teach', 'explain'] },
];

/** Settings schema adapted to the active narrator (`libra-tts` vs Gemini TTS). */
export function settingsFor(ttsModel = DEFAULT_TTS_MODEL) {
  const libra = isLibraModel(ttsModel), kokoro = isKokoroModel(ttsModel);
  // Kokoro has its own voices and no tone: a voice saved for another narrator falls back to the default.
  const voiceSetting = kokoro
    ? { key: 'voice', group: 'Voice', label: 'Voice', stage: 'narration', type: 'choice', default: 'af_heart', fallback: 'af_heart',
      choices: Object.fromEntries(Object.entries(KOKORO_VOICES).map(([k, v]) => [k, { label: k.slice(3)[0].toUpperCase() + k.slice(4), hint: v }])) }
    : libra
    ? { key: 'voice', group: 'Voice', label: 'Voice', stage: 'narration', type: 'choice', default: 'nina',
      choices: Object.fromEntries(Object.entries(LIBRA_VOICES).map(([k, v]) => [k, { label: k[0].toUpperCase() + k.slice(1), hint: v }])) }
    : { key: 'voice', group: 'Voice', label: 'Voice', stage: 'narration', type: 'choice', default: 'Charon',
      choices: Object.fromEntries(Object.entries(VOICES).map(([k, v]) => [k, { label: k, hint: v }])) };
  const toneSetting = libra
    ? { key: 'tone', group: 'Voice', label: 'Tone', stage: 'narration', type: 'choice', default: 'warm',
      choices: Object.fromEntries(Object.entries(LIBRA_STYLES).map(([k, v]) => [k, { label: k[0].toUpperCase() + k.slice(1), hint: v }])),
      hint: 'Libra-TTS speaking style' }
    : { key: 'tone', group: 'Voice', label: 'Tone', stage: 'narration', type: 'choice', default: 'warm', allowText: true,
      choices: Object.fromEntries(Object.entries(TONES).map(([k, v]) => [k, { label: k, hint: v }])),
      hint: 'a preset, or your own description (e.g. "friendly older student, relaxed")' };
  const modelSetting = { key: 'ttsModel', group: 'Models', label: 'Narration model', stage: 'narration', type: 'text',
    default: ttsModel || (libra ? 'libra-tts' : 'gemini-3.8-flash-lite-tts') };
  const models = [
    modelSetting,
    { key: 'solver', group: 'Models', label: 'Model that solves the question', stage: 'plan', type: 'text', default: 'deepseek:deepseek-flash',
      hint: 'provider:model, e.g. deepseek:deepseek-flash, openrouter:deepseek/deepseek-v4.1-flash@<host>, gemini:gemini-4-hydrogen, agent:<dir>' },
    { key: 'planner', group: 'Models', label: 'Model that writes the lesson', stage: 'plan', type: 'text', default: 'deepseek:deepseek-flash',
      hint: 'without "#effort" the effort for each explanation type comes from engine/ai/live.mjs (EFFORT)' },
  ];
  return [...COMMON_START, voiceSetting, toneSetting, ...COMMON_END, ...models];
}

export const SETTINGS = settingsFor(DEFAULT_TTS_MODEL);

function coerce(s, raw, { libra = false } = {}) {
  if (s.type === 'boolean') {
    if (typeof raw === 'boolean') return raw;
    if (/^(true|on|yes|1)$/i.test(raw)) return true;
    if (/^(false|off|no|0)$/i.test(raw)) return false;
    throw new Error(`${s.key}: "${raw}" is not on/off`);
  }
  if (s.type === 'number') {
    const v = Number(raw);
    if (!Number.isFinite(v) || v < s.min || v > s.max) throw new Error(`${s.key}: ${raw} is outside ${s.min}–${s.max}`);
    return v;
  }
  if (libra && s.key === 'voice') {
    const str = String(raw).trim(), low = str.toLowerCase();
    if (low in LIBRA_VOICES) return low;
    if (str in VOICES || Object.keys(VOICES).some((k) => k.toLowerCase() === low)) return libraVoice(str);
    throw new Error(`${s.key}: "${raw}" is not one of ${Object.keys(s.choices).join(', ')}`);
  }
  if (libra && s.key === 'tone') {
    const str = String(raw).trim(), low = str.toLowerCase();
    if (low in LIBRA_ALL_STYLES || low in TONES || /\s/.test(str)) return libraStyle(str);
    throw new Error(`${s.key}: "${raw}" is not one of ${Object.keys(s.choices).join(', ')}`);
  }
  if (s.type === 'choice' && !(raw in s.choices) && s.fallback) return s.fallback;
  if (s.type === 'choice' && !(raw in s.choices) && !s.allowText) {
    throw new Error(`${s.key}: "${raw}" is not one of ${Object.keys(s.choices).join(', ')}`);
  }
  return String(raw);
}

/**
 * Resolves the settings for a lesson. `lesson.voice` (older lessons) still works: its name, style and model become
 * voice, tone and ttsModel. Returns { values, voice, pace, options, pauseScale, subtitles, suffix }.
 */
export function resolveSettings(lesson = {}, overrides = {}) {
  const effectiveModel = [DEFAULT_TTS_MODEL, lesson.voice?.model, lesson.settings?.ttsModel, overrides?.ttsModel]
    .filter((v) => v != null && v !== '').at(-1);
  const libra = isLibraModel(effectiveModel);
  const active = settingsFor(effectiveModel);
  const byKey = Object.fromEntries(active.map((s) => [s.key, s]));
  const legacy = lesson.voice ? { voice: lesson.voice.name, tone: lesson.voice.style, ttsModel: lesson.voice.model } : {};
  const values = Object.fromEntries(active.map((s) => [s.key, s.default]));
  for (const src of [legacy, lesson.settings || {}, overrides]) {
    for (const [k, v] of Object.entries(src)) {
      if (v === undefined || v === null) continue;
      if (k === 'practice' || k === 'boardModel') continue; // removed lesson setting: harmless in saved older jobs
      if (!byKey[k]) throw new Error(`unknown setting "${k}"`);
      values[k] = coerce(byKey[k], v, { libra });
    }
  }
  const tone = libra ? libraStyle(values.tone) : (TONES[values.tone] ?? values.tone);
  const gaps = GAPS[values.gaps];
  const pace = gaps || values.speed !== 1 ? { ...(gaps || { sentence: 99, comma: 99, other: 99 }), tempo: values.speed } : false;
  // Narration and build choices that differ from the lesson's own get their own output folder, so variants never mix.
  const base = resolveBase(lesson, active, byKey, libra);
  const suffix = [values.voice !== base.voice && values.voice.toLowerCase(), values.tone !== base.tone && `tone-${slug(values.tone)}`,
    values.speed !== base.speed && `x${values.speed}`, values.gaps !== base.gaps && `gaps-${values.gaps}`,
    values.pauseLength !== base.pauseLength && `pauses-x${values.pauseLength}`, values.subtitles !== base.subtitles && 'nosubs',
    values.ttsModel !== base.ttsModel && `tts-${slug(values.ttsModel)}`]
    .filter(Boolean).map((x) => `-${x}`).join('');
  return { values, voice: { model: values.ttsModel, name: values.voice, style: tone, tone: values.tone }, pace,
    options: { recap: values.recap, pauses: values.pauses },
    pauseScale: values.pauseLength, subtitles: values.subtitles, suffix };
}
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24).replace(/-$/, '');
function resolveBase(lesson, active = SETTINGS, byKey = Object.fromEntries(active.map((s) => [s.key, s])), libra = false) {
  const v = Object.fromEntries(active.map((s) => [s.key, s.default]));
  if (lesson.voice) {
    if (lesson.voice.name != null) v.voice = libra ? coerce(byKey.voice, lesson.voice.name, { libra }) : lesson.voice.name;
    if (lesson.voice.style != null) v.tone = libra ? coerce(byKey.tone, lesson.voice.style, { libra }) : lesson.voice.style;
  }
  for (const [k, x] of Object.entries(lesson.settings || {})) if (byKey[k] && x != null) v[k] = coerce(byKey[k], x, { libra });
  return v;
}

/** Part id for a question and an explanation type: q01 (teach), q01-explain, q01-quick. */
export const partId = (qid, explanation) => (explanation === 'teach' ? qid : `${qid}-${explanation}`);
