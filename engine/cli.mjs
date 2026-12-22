#!/usr/bin/env node
// What the server runs in a process of its own: `live` makes a lesson, `voice` records a finished plan with another voice.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dollars } from './ai/prices.mjs';
import { closePythonPool } from './ai/python.mjs';
import { buildSegment, livePage, warmNarration } from './build.mjs';
import { emit } from './events.mjs';
import { compileBoard } from './plan/compile.mjs';
import { lessonContext, validateBoard } from './plan/validate.mjs';
import { PACE, partId } from './settings.mjs';
import { writeAtomicSync } from './shared/fs.mjs';
import { ttsUsage } from './tts.mjs';

const [cmd, dir, id] = process.argv.slice(2);
if (!['live', 'voice'].includes(cmd) || !dir || !id) { console.error('usage: node engine/cli.mjs <live|voice> <lesson folder> <question or part id>'); process.exit(2); }
const folder = resolve(dir), lesson = { ...JSON.parse(readFileSync(join(folder, 'lesson.json'), 'utf8')), pace: PACE };
const out = join(process.env.EXPLAINER_OUT_DIR || fileURLToPath(new URL('../out', import.meta.url)), basename(folder));
let exitCode = 0;
try {
  if (cmd === 'live') {
    const [{ liveLesson }, { questionNumberOf }, { MIME }] = await Promise.all([import('./ai/live.mjs'), import('./shared/question.mjs'), import('./ai/extract.mjs')]);
    const set = JSON.parse(readFileSync(lesson.questions, 'utf8')), q = set.questions.find((x) => x.id === id);
    if (!q) throw new Error('no such question');
    const mime = set.file && MIME[extname(set.file).toLowerCase()];
    const files = mime && mime !== 'text/plain' && existsSync(set.file) ? [{ mimeType: mime, data: readFileSync(set.file).toString('base64'), path: set.file }] : [];
    const style = q.teach ? 'topic' : lesson.explanation, part = partId(id, style);
    const { plan, summary: s } = await liveLesson({ q, constants: set.constants, files, style, learner: lesson.learner || null, topic: q.teach || null, lesson,
      label: q.teach ? String(q.teach.topic).slice(0, 60) : `Question ${questionNumberOf(q)}`, llm: lesson.planner, solverLlm: lesson.solver, outDir: join(out, part) });
    writeFileSync(join(folder, `${part}.json`), `${JSON.stringify(plan, null, 1)}\n`);
    console.log(`${id}: lesson done: ${plan.boards.length} boards, ${s.calls.length} calls, first board at ${s.timeline['first board playable']} s, waits ${s.stall.midLesson} s, done at ${s.timeline.done} s, ${dollars(s.cost.total)}`);
  } else {
    emit('stage', { stage: 'recording', label: 'Recording the narration' });
    const plan = JSON.parse(readFileSync(join(folder, `${id}.json`), 'utf8')), ctx = lessonContext(plan), dir = join(out, id), total = plan.boards.length;
    const scenes = plan.boards.map((b, k) => compileBoard(b, k, validateBoard(plan, k, ctx).held));
    const publish = (built) => writeAtomicSync(join(dir, 'live.json'), JSON.stringify({ status: built < total ? 'building' : 'done', total, error: null, built }));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'live.html'), livePage(plan.label));
    publish(0);
    const clips = scenes.map((s) => warmNarration(lesson, s).catch(() => {})); // all at once; a clip that failed is asked for again with its board
    let seconds = 0;
    for (const [k, scene] of scenes.entries()) {
      await clips[k];
      const seg = await buildSegment(lesson, scene, k, dir);
      seconds += seg.dur; publish(k + 1);
      emit('board', { k, role: scene.role, title: seg.title, dur: seg.dur, published: k + 1, total });
    }
    const usd = ttsUsage.clips ? ttsUsage.cost : 0;
    emit('cost', { stage: 'tts', model: lesson.voice.model, input: 0, cached: 0, output: 0, thinking: 0, usd, ms: null });
    emit('done', { boards: total, seconds: +seconds.toFixed(1), usd });
  }
} catch (e) {
  if (cmd === 'voice') emit('failed', { error: e.message, published: 0 }); // the lesson pipeline has already said how far it got
  console.error(`${id}: error: ${e.message}`);
  exitCode = 1;
} finally { await closePythonPool(); }
process.exit(exitCode);
