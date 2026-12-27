#!/usr/bin/env node
// node engine/lesson/cli.mjs <folder>            makes the lesson its brief.json asks for, in that folder
// node engine/lesson/cli.mjs <folder> <voice>    records a finished lesson again with another voice (lauren, mike, irem, hasan-yasin)
// Progress goes to stdout as events.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { emit } from '../events.mjs';
import { readJsonSafeSync } from '../shared/fs.mjs';
import { makeLesson, recordAgain } from './make.mjs';

const dir = resolve(process.argv[2] || '.'), job = readJsonSafeSync(join(dir, 'brief.json'));
if (!job) { console.error(`no brief.json in ${dir}`); process.exit(2); }
const { model, voice, library, ...brief } = job;
try {
  if (process.argv[3]) await recordAgain({ dir, voice: { model: 'elevenlabs', name: process.argv[3] } });
  else await makeLesson({ dir, brief, model, voice, library: (id) => { const p = library && join(library, id); return p && existsSync(p) ? p : null; } });
  process.exit(0);
} catch (e) { emit('failed', { error: e.message }); console.error(e.stack); process.exit(1); }
