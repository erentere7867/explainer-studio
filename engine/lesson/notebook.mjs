// The one page every lesson of a subject shares: its notation, colours and the cases that come back. Written once, before the first lesson.
import { readFileSync } from 'node:fs';
import { stream } from '../ai/provider.mjs';

const SYSTEM = readFileSync(new URL('./prompts/notebook.md', import.meta.url), 'utf8').trim();

export async function writeNotebook({ model, subject, lessons, log }) {
  const r = await stream(model, { stage: 'notebook', system: SYSTEM, effort: 'high', log, messages: [{ role: 'user', content: `SUBJECT: ${subject}\nITS LESSONS, in order:\n${lessons.map((l) => `- ${l}`).join('\n')}` }] });
  return { text: r.text.trim(), usage: r.usage, ms: r.ms };
}
