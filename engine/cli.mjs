#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { boardStarts, buildPart } from './build.mjs';
import { compilePlan } from './plan/compile.mjs';
import { formatReport, validatePlan } from './plan/validate.mjs';
import { ROOT, browser, renderPart, serve, snapshotPart } from './render.mjs';
import { ttsUsage } from './tts.mjs';
import { partId, resolveSettings } from './settings.mjs';
import { dollars, totals } from './ai/prices.mjs';
import { closePythonPool } from './ai/python.mjs';
import { emit } from './events.mjs';
import { loadLessonFile } from './shared/fs.mjs';

const argv = process.argv.slice(2), cmd = argv[0];
const flag = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i < 0 ? dflt : argv[i + 1]; };

async function withBrowser(out, fn) {
  const server = await serve(out), b = await browser();
  try { return await fn(b, server); } finally { await b.close(); server.close(); }
}

if (cmd === 'snapshot') {
  const dir = argv[1] && resolve(argv[1]);
  if (!dir || !existsSync(join(dir, 'index.html'))) { console.error('snapshot needs built directory containing index.html'); process.exit(2); }
  const problems = await withBrowser(resolve(dir, '..', '..'), (b, server) => snapshotPart(b, server, dir, { sheet: argv.includes('--sheet') }));
  if (problems.length) console.log(problems.join('\n'));
  process.exit(0);
}

const lessonArg = argv[1];
if (!['build', 'check', 'render', 'preview', 'validate', 'live', 'solve'].includes(cmd) || !lessonArg) {
  console.error('usage: node engine/cli.mjs <live|solve|check|render|build|validate|preview> lessons/<name> [--only q01] [--explanation teach|explain|quick]\n       node engine/cli.mjs snapshot <built-dir> [--sheet]');
  process.exit(2);
}

const lessonDir = resolve(lessonArg);
const lesson = await loadLessonFile(lessonDir);
if (!lesson) { console.error(`${lessonDir} has no lesson.json or lesson.mjs`); process.exit(2); }
const sets = Object.fromEntries(argv.flatMap((a, i) => (a === '--set' ? [argv[i + 1].split('=')] : [])).map(([k, ...v]) => [k, v.join('=')]));
const shortcuts = { explanation: flag('explanation') ?? flag('teaching'), voice: flag('voice'), tone: flag('tone') ?? flag('style'),
  speed: flag('speed'), gaps: flag('gaps'), ttsModel: flag('model'), planner: flag('llm'), solver: flag('solver-llm') ?? flag('llm') };
let settings;
try { settings = resolveSettings(lesson, { ...Object.fromEntries(Object.entries(shortcuts).filter(([, v]) => v !== undefined)), ...sets }); }
catch (e) { console.error(e.message); process.exit(2); }
Object.assign(lesson, { voice: settings.voice, pace: settings.pace, pauseScale: settings.pauseScale, subtitles: settings.subtitles });

const OUT = process.env.EXPLAINER_OUT_DIR || join(ROOT, 'out'), name = basename(lessonDir) + settings.suffix;
const only = flag('only')?.split(',');
const all = [...new Set(readdirSync(lessonDir).filter((f) => /^[^.]+\.(mjs|json)$/.test(f) && !['lesson.mjs', 'lesson.json', 'questions.json'].includes(f)).sort().map((f) => f.replace(/\.(mjs|json)$/, '')))];
const ids = only ? all.filter((p) => only.includes(p)) : all;
const outOf = (id) => join(OUT, name, id);

async function loadPart(id) {
  const json = join(lessonDir, `${id}.json`);
  if (!existsSync(json)) return (await import(pathToFileURL(join(lessonDir, `${id}.mjs`)))).default;
  const { part, report } = compilePlan(JSON.parse(readFileSync(json, 'utf8')), { live: argv.includes('--live-plan') });
  if (report.warnings.length) console.log(`${id}: ${formatReport({ errors: [], warnings: report.warnings })}`);
  return part;
}

async function pool(items, jobs, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(jobs, items.length) }, async () => { while (next < items.length) await fn(items[next++]); }));
}

const checkPart = async (b, server, dir, timeline, id) => [...await snapshotPart(b, server, dir), ...boardStarts(timeline).map((x) => `${id} ${x}`)];

async function questionSet() {
  const set = JSON.parse(readFileSync(resolve(ROOT, flag('questions', lesson.questions || join(lessonDir, 'questions.json'))), 'utf8'));
  const { MIME } = await import('./ai/extract.mjs');
  const src = set.file && resolve(ROOT, set.file), mime = src && MIME[extname(src).toLowerCase()];
  const files = mime && mime !== 'text/plain' && existsSync(src) ? [{ mimeType: mime, data: readFileSync(src).toString('base64'), path: src }] : [];
  return { set, files };
}
const solvedDirs = () => ({ cacheDir: lesson.solved ? resolve(ROOT, lesson.solved) : join(lessonDir, 'solved'), sharedDir: lesson.sharedSolved ? resolve(ROOT, lesson.sharedSolved) : null });

// Progress events: the lesson pipeline and the solver send their own (stages, the answer, every call's cost, the end);
// the commands here add only what no library sends.
const ttsCost = () => ttsUsage.clips && emit('cost', { stage: 'tts', model: settings.voice.model, input: 0, cached: 0, output: 0, thinking: 0, usd: ttsUsage.cost ?? null, ms: null });

if (cmd === 'live') {
  const [{ liveLesson }, { questionNumberOf }, { set, files }] = await Promise.all([import('./ai/live.mjs'), import('./ai/question-board.mjs'), questionSet()]);
  const { values } = settings, q = set.questions.find((x) => !only || only.includes(x.id));
  if (!q) { console.error('no such question'); process.exit(2); }
  const explanation = q.teach ? 'topic' : values.explanation, id = partId(q.id, explanation), outDir = outOf(id);
  const snapshot = argv.includes('--check') ? (dir, timeline) => {
    emit('stage', { stage: 'checking', label: 'Checking the boards' });
    return withBrowser(OUT, async (b, server) => {
      const problems = await checkPart(b, server, dir, timeline, id);
      console.log(problems.length ? problems.join('\n') : 'check: every board fits');
      return problems;
    });
  } : null;
  let exitCode = 0;
  try {
    const r = await liveLesson({
      q, constants: set.constants, files, style: explanation, options: settings.options, learner: lesson.learner || null, topic: q.teach || null,
      lesson: { ...lesson, short: lesson.short || lesson.title }, label: q.teach ? String(q.teach.topic).slice(0, 60) : `Question ${questionNumberOf(q)}`,
      llm: values.planner, solverLlm: values.solver, ...solvedDirs(), outDir, snapshot,
    });
    writeFileSync(join(lessonDir, `${id}.json`), `${JSON.stringify(r.plan, null, 1)}\n`);
    const t = r.summary.totals;
    console.log(`${q.id}: live lesson done: ${r.plan.boards.length} boards, ${r.summary.calls.length} calls, ${t.input} in (${t.cached} cached) / ${t.output} out / ${t.thinking} thinking tokens; first board playable at ${r.summary.timeline['first board playable']} s, mid-lesson wait ${r.summary.stall?.midLesson ?? 0} s, done at ${r.summary.timeline.done} s; cost ${dollars(r.summary.cost.total)} (models ${dollars(r.summary.cost.model)}, narration ${dollars(r.summary.cost.tts)})`);
    console.log('plan accepted');
  } catch (e) { // the pipeline has already said it failed, and how far it got
    if (e.needResponse) { console.log(`${id}: waiting for a model answer: ${e.needResponse}`); exitCode = 3; }
    else { console.error(`${id}: error: ${e.message}`); exitCode = 1; }
  } finally { await closePythonPool(); }
  process.exit(exitCode);
}

if (cmd === 'solve') {
  const [{ solve }, { set, files }] = await Promise.all([import('./ai/solve.mjs'), questionSet()]);
  const q = set.questions.find((x) => !only || only.includes(x.id));
  if (!q) { console.error('no such question'); process.exit(2); }
  emit('stage', { stage: 'solving', label: 'Solving it with code' });
  const t0 = Date.now();
  let exitCode = 0;
  try {
    const r = await solve({ q, constants: set.constants, files, llm: settings.values.solver, fallbackLlm: process.env.SOLVER_FALLBACK || null, tools: process.env.APP_SOLVER_TOOLS !== '0', ...solvedDirs(), outDir: outOf(q.id) });
    const t = totals(r.calls);
    console.log(`${q.id}: solved${r.summary.solver?.cached ? ' (from the cache)' : ''} in ${((Date.now() - t0) / 1000).toFixed(1)} s, ${r.calls.length} calls, ${t.input} in (${t.cached} cached) / ${t.output} out / ${t.thinking} thinking tokens, ${dollars(t.cost)}`);
    emit('done', { boards: 0, seconds: +((Date.now() - t0) / 1000).toFixed(1), usd: t.cost ?? null });
  } catch (e) {
    emit('failed', { error: e.needResponse ? 'waiting for a model answer' : e.message, published: 0 });
    console.error(`${q.id}: ${e.needResponse ? `waiting for a model answer: ${e.needResponse}` : `error: ${e.message}`}`);
    exitCode = e.needResponse ? 3 : 1;
  } finally {
    await closePythonPool();
  }
  process.exit(exitCode);
}

if (cmd === 'validate') {
  let bad = 0;
  for (const id of ids.filter((i) => existsSync(join(lessonDir, `${i}.json`)))) {
    const r = validatePlan(JSON.parse(readFileSync(join(lessonDir, `${id}.json`), 'utf8')));
    if (!r.ok) bad++;
    console.log(`${id}: ${r.ok ? 'valid' : 'INVALID'}${r.stats ? ` (${r.stats.boards} boards, ${r.stats.pauses} pauses, about ${r.stats.minutes} min)` : ''}`);
    if (r.errors.length || r.warnings.length) console.log(formatReport(r));
  }
  process.exit(bad ? 1 : 0);
}

if (cmd === 'preview') {
  const server = await serve(OUT, 8123);
  console.log(`Open http://127.0.0.1:${server.address().port}/out/${name}/<part>/index.html (parts: ${all.join(', ')})`);
} else {
  try {
    if (!ids.length) throw new Error(`no lesson part ${only ? only.join(', ') : ''} in ${lessonDir}`);
    emit('stage', { stage: 'recording', label: 'Recording the narration' });
    const timelines = {};
    for (const id of ids) {
      const page = join(outOf(id), 'index.html'), live = join(outOf(id), 'live.json');
      if (existsSync(live) && existsSync(page) && JSON.parse(readFileSync(live, 'utf8')).status === 'done' && !argv.includes('--rebuild')) {
        timelines[id] = JSON.parse(/window\.TL = (\{.*?\});<\/script>/s.exec(readFileSync(page, 'utf8'))[1]);
        console.log(`built ${id}: ${timelines[id].dur.toFixed(1)} s (streamed lesson, reused)`);
        continue;
      }
      timelines[id] = await buildPart(lesson, await loadPart(id), outOf(id));
      console.log(`built ${id}: ${timelines[id].dur.toFixed(1)} s`);
    }
    if (cmd === 'check') emit('stage', { stage: 'checking', label: 'Checking the boards' });
    if (cmd !== 'build') {
      const problems = [], range = flag('boards')?.split('-').map(Number), boards = range && [range[0], range[1] ?? range[0]];
      await withBrowser(OUT, (b, server) => pool(ids, cmd === 'render' ? Number(flag('jobs', 3)) : 4, async (id) => {
        if (cmd === 'check') problems.push(...await checkPart(b, server, outOf(id), timelines[id], id));
        else await renderPart(b, server, outOf(id), { boards });
      }));
      if (cmd === 'check') console.log(problems.length ? problems.join('\n') : 'check: every board fits');
    }
    ttsCost();
    const tls = Object.values(timelines);
    emit('done', { boards: tls.reduce((a, t) => a + t.scenes.length, 0), seconds: +tls.reduce((a, t) => a + t.dur, 0).toFixed(1), usd: ttsUsage.clips ? ttsUsage.cost : 0 });
  } catch (e) { emit('failed', { error: e.message, published: 0 }); throw e; }
}
