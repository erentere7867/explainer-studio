// What a student chooses about lessons: how a question is explained and the voice. Speed and subtitles are the player's.
import { QUESTION_STYLES } from './plan/schema.mjs';
import { KOKORO_VOICES, LIBRA_STYLES, LIBRA_VOICES, isLibraModel } from './tts.mjs';

export const NARRATOR = process.env.APP_TTS_MODEL || 'kokoro';
/** Pauses between words are held to these lengths (seconds) and the voice is quickened a little. */
export const PACE = { sentence: 0.5, comma: 0.3, other: 0.2, tempo: 1.1 };
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const choices = (map, label = cap) => Object.fromEntries(Object.entries(map).map(([k, hint]) => [k, { label: label(k), hint }]));

export function settingsFor(narrator = NARRATOR) {
  const libra = isLibraModel(narrator);
  return [
    { key: 'explanation', group: 'Lesson', label: 'Explanation', type: 'choice', default: 'teach',
      choices: Object.fromEntries(Object.entries(QUESTION_STYLES).map(([k, s]) => [k, { label: s.name, hint: `${s.minutes[0]}–${s.minutes[1]} min. ${s.brief}` }])) },
    libra ? { key: 'voice', group: 'Voice', label: 'Voice', type: 'choice', default: 'nina', choices: choices(LIBRA_VOICES) }
      : { key: 'voice', group: 'Voice', label: 'Voice', type: 'choice', default: 'af_heart', choices: choices(KOKORO_VOICES, (k) => cap(k.slice(3))) },
    ...(libra ? [{ key: 'tone', group: 'Voice', label: 'Tone', type: 'choice', default: 'warm', choices: choices(LIBRA_STYLES) }] : []),
  ];
}

/** A student's settings with every unknown key or value replaced by its default. */
export const cleanSettings = (raw = {}, narrator = NARRATOR) => Object.fromEntries(settingsFor(narrator).map((s) => [s.key, raw?.[s.key] in s.choices ? raw[s.key] : s.default]));
export function voiceOf(raw = {}, narrator = NARRATOR) {
  const s = cleanSettings(raw, narrator);
  return { model: narrator, name: s.voice, ...(s.tone && { tone: s.tone }) };
}

export const partId = (qid, explanation) => (explanation === 'teach' ? qid : `${qid}-${explanation}`);
