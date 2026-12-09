import { QUESTION_STYLES } from './plan/schema.mjs';
import { KOKORO_VOICES, LIBRA_ALL_STYLES, LIBRA_STYLES, LIBRA_VOICES, VOICES, isKokoroModel, isLibraModel, libraStyle, libraVoice } from './tts.mjs';

const TONES = {
  warm: 'warm, patient teacher explaining to a complete beginner; clear and natural pace; stresses the key words',
  lively: 'warm, lively teacher; conversational pace with short pauses; sounds interested in the problem; stresses the key words',
  calm: 'calm, steady tutor; unhurried but never slow; even tone; clear articulation of numbers and units',
  energetic: 'energetic, upbeat coach; brisk conversational pace; short pauses; enthusiastic about each step',
};
const GAPS = { natural: null, tight: { sentence: 0.5, comma: 0.3, other: 0.2 }, brisk: { sentence: 0.35, comma: 0.2, other: 0.12 } };
const DEFAULT_TTS_MODEL = process.env.APP_TTS_MODEL || (process.env.TTS_PROVIDER === 'modal' ? 'libra-tts' : 'gemini-3.8-flash-lite-tts');
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const choicesOf = (map, labelFn = (k) => k) => Object.fromEntries(Object.entries(map).map(([k, hint]) => [k, { label: labelFn(k), hint }]));

const COMMON_START = [
  { key: 'explanation', group: 'Lesson', label: 'Explanation', stage: 'plan', type: 'choice', default: 'teach',
    choices: Object.fromEntries(Object.entries(QUESTION_STYLES).map(([k, s]) => [k, { label: s.name, hint: `${s.minutes[0]}–${s.minutes[1]} min. ${s.brief}` }])) },
  { key: 'recap', group: 'Lesson', label: 'Recap questions at the end', stage: 'plan', type: 'boolean', default: true, appliesTo: ['teach'] },
  { key: 'pauses', group: 'Lesson', label: 'Pause-and-try moments', stage: 'plan', type: 'boolean', default: true, appliesTo: ['teach', 'explain'] },
];
const COMMON_END = [
  { key: 'speed', group: 'Voice', label: 'Speed', stage: 'build', type: 'number', default: 1.1, min: 0.9, max: 1.25, step: 0.05 },
  { key: 'gaps', group: 'Voice', label: 'Silence between sentences', stage: 'build', type: 'choice', default: 'tight',
    choices: { natural: { label: 'natural', hint: 'as the voice read it' }, tight: { label: 'tight', hint: 'short breaths (default)' }, brisk: { label: 'brisk', hint: 'very short breaths' } } },
  { key: 'subtitles', group: 'Video', label: 'Subtitles on the video', stage: 'render', type: 'boolean', default: true },
  { key: 'pauseLength', group: 'Lesson', label: 'Length of pause-and-try moments', stage: 'build', type: 'number', default: 1, min: 0.5, max: 2, step: 0.25, hint: '× the length the lesson asks for', appliesTo: ['teach', 'explain'] },
];

export function settingsFor(ttsModel = DEFAULT_TTS_MODEL) {
  const libra = isLibraModel(ttsModel), kokoro = isKokoroModel(ttsModel);
  const voiceSetting = kokoro
    ? { key: 'voice', group: 'Voice', label: 'Voice', stage: 'narration', type: 'choice', default: 'af_heart', fallback: 'af_heart', choices: choicesOf(KOKORO_VOICES, (k) => cap(k.slice(3))) }
    : libra
      ? { key: 'voice', group: 'Voice', label: 'Voice', stage: 'narration', type: 'choice', default: 'nina', choices: choicesOf(LIBRA_VOICES, cap) }
      : { key: 'voice', group: 'Voice', label: 'Voice', stage: 'narration', type: 'choice', default: 'Charon', choices: choicesOf(VOICES) };
  const toneSetting = libra
    ? { key: 'tone', group: 'Voice', label: 'Tone', stage: 'narration', type: 'choice', default: 'warm', choices: choicesOf(LIBRA_STYLES, cap), hint: 'Libra-TTS speaking style' }
    : { key: 'tone', group: 'Voice', label: 'Tone', stage: 'narration', type: 'choice', default: 'warm', allowText: true, choices: choicesOf(TONES), hint: 'a preset, or your own description (e.g. "friendly older student, relaxed")' };
  const models = [
    { key: 'ttsModel', group: 'Models', label: 'Narration model', stage: 'narration', type: 'text', default: ttsModel || (libra ? 'libra-tts' : 'gemini-3.8-flash-lite-tts') },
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
  if (s.type === 'choice' && !(raw in s.choices)) {
    if (s.fallback) return s.fallback;
    if (!s.allowText) throw new Error(`${s.key}: "${raw}" is not one of ${Object.keys(s.choices).join(', ')}`);
  }
  return String(raw);
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24).replace(/-$/, '');

export function resolveSettings(lesson = {}, overrides = {}) {
  const effectiveModel = [DEFAULT_TTS_MODEL, lesson.voice?.model, lesson.settings?.ttsModel, overrides?.ttsModel].filter((v) => v != null && v !== '').at(-1);
  const libra = isLibraModel(effectiveModel), active = settingsFor(effectiveModel), byKey = Object.fromEntries(active.map((s) => [s.key, s]));
  const legacy = lesson.voice ? { voice: lesson.voice.name, tone: lesson.voice.style, ttsModel: lesson.voice.model } : {};
  const values = Object.fromEntries(active.map((s) => [s.key, s.default]));
  const apply = (src, strict) => {
    for (const [k, v] of Object.entries(src || {})) {
      if (v == null || k === 'practice' || k === 'boardModel') continue;
      if (!byKey[k]) { if (strict) throw new Error(`unknown setting "${k}"`); continue; }
      values[k] = coerce(byKey[k], v, { libra });
    }
  };
  apply(legacy, true);
  apply(lesson.settings, true);
  const base = { ...values, ...(lesson.voice?.model != null && lesson.settings?.ttsModel == null ? { ttsModel: active.find((s) => s.key === 'ttsModel').default } : {}) };
  apply(overrides, true);
  const tone = libra ? libraStyle(values.tone) : (TONES[values.tone] ?? values.tone), gaps = GAPS[values.gaps];
  const pace = gaps || values.speed !== 1 ? { ...(gaps || { sentence: 99, comma: 99, other: 99 }), tempo: values.speed } : false;
  const suffix = [values.voice !== base.voice && values.voice.toLowerCase(), values.tone !== base.tone && `tone-${slug(values.tone)}`,
    values.speed !== base.speed && `x${values.speed}`, values.gaps !== base.gaps && `gaps-${values.gaps}`,
    values.pauseLength !== base.pauseLength && `pauses-x${values.pauseLength}`, values.subtitles !== base.subtitles && 'nosubs',
    values.ttsModel !== base.ttsModel && `tts-${slug(values.ttsModel)}`].filter(Boolean).map((x) => `-${x}`).join('');
  return { values, voice: { model: values.ttsModel, name: values.voice, style: tone, tone: values.tone }, pace,
    options: { recap: values.recap, pauses: values.pauses }, pauseScale: values.pauseLength, subtitles: values.subtitles, suffix };
}

export const partId = (qid, explanation) => (explanation === 'teach' ? qid : `${qid}-${explanation}`);
