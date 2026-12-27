// Subprocess CLI for Grademaxx's open web-stage lesson engine.
// Works both as APP_ENGINE=engine/open/cli.mjs (reading <dir>/brief.json) and directly from the command line.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { emit } from '../events.mjs';
import { makeOpenLesson } from './make.mjs';

const args = process.argv.slice(2);
const noMedia = args.includes('--no-media');
const positional = args.filter((a) => !a.startsWith('--'));
const dir = resolve(positional[0] || '/tmp/es-open-lesson');
const briefPath = join(dir, 'brief.json');
const brief = existsSync(briefPath) ? JSON.parse(readFileSync(briefPath, 'utf8')) : {};

const topic = positional[1] || brief.topic || brief.question?.text?.slice(0, 120) || 'Eigenvalues and Eigenvectors';
const subject = positional[2] || brief.subject || '';
const goal = positional[3] || '';
const model = brief.model || process.env.APP_LESSON || process.env.APP_MODEL || 'deepseek:deepseek-flash';
const voice = brief.voice || { model: process.env.APP_TTS_MODEL === 'fake' ? 'fake' : 'elevenlabs', name: process.env.APP_VOICE || 'lauren' };

try {
  const res = await makeOpenLesson({ dir, topic, subject, goal, request: brief.request || '', model, voice, allowMedia: !noMedia });
  console.log('SUMMARY:', JSON.stringify({
    title: res.title, dur: res.dur, steps: res.steps,
    llmCost: res.usage?.cost, ttsCost: res.usage?.voiceCost,
    scenes: res.scenes.map((s) => `${s.id} (${s.dur.toFixed(1)}s)`),
  }));
  process.exit(0);
} catch (e) {
  emit('failed', { error: e.message || String(e) });
  console.error(e.stack || e.message);
  process.exit(1);
}
