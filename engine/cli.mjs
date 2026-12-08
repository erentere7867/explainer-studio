#!/usr/bin/env node
// node engine/cli.mjs <live|solve|check|render|build|validate|preview> lessons/<name> [--only q01] [--explanation teach|explain|quick]
// node engine/cli.mjs snapshot <built-part-dir> [--sheet]
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { boardStarts, buildPart } from './build.mjs';
import { compilePlan } from './plan/compile.mjs';
import { formatReport, validatePlan } from './plan/validate.mjs';
import { ROOT, browser, renderPart, serve, snapshotPart } from './render.mjs';
import { isKokoroModel, isLibraModel, synthAll, ttsUsage } from './tts.mjs';
import { partId, resolveSettings } from './settings.mjs';
import { dollars, totals } from './ai/prices.mjs';
import { closePythonPool } from './ai/python.mjs';
import { emit, parseEvent, setEventSink } from './events.mjs';

const argv = process.argv.slice(2);
const cmd = argv[0];
const flag = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i < 0 ? dflt : argv[i + 1]; };

if (cmd === 'snapshot') {
  const dir = argv[1] && resolve(argv[1]);
  if (!dir || !existsSync(join(dir, 'index.html'))) { console.error('snapshot needs built directory containing index.html'); process.exit(2); }
  const server = await serve(), b = await browser();
  try {
    const problems = await snapshotPart(b, server, dir, { sheet: argv.includes('--sheet') });
    if (problems.length) console.log(problems.join('\n'));
  } finally { await b.close(); server.close(); }
  process.exit(0);
}

const lessonArg = argv[1];
if (!['build', 'check', 'render', 'preview', 'validate', 'live', 'solve'].includes(cmd) || !lessonArg) {
  console.error('usage: node engine/cli.mjs <live|solve|check|render|build|validate|preview> lessons/<name> [--only q01] [--explanation teach|explain|quick]\n' +
    '       node engine/cli.mjs snapshot <built-dir> [--sheet]');
  process.exit(2);
}

const lessonDir = resolve(lessonArg);
const lesson = (await import(pathToFileURL(join(lessonDir, 'lesson.mjs')))).default;
const sets = Object.fromEntries(argv.flatMap((a, i) => (a === '--set' ? [argv[i + 1].split('=')] : [])).map(([k, ...v]) => [k, v.join('=')]));
const shortcuts = {
  explanation: flag('explanation') ?? flag('teaching'), voice: flag('voice'), tone: flag('tone') ?? flag('style'),
  speed: flag('speed'), gaps: flag('gaps'), ttsModel: flag('model'), planner: flag('llm'), solver: flag('solver-llm') ?? flag('llm'),
};
let settings;
try { settings = resolveSettings(lesson, { ...Object.fromEntries(Object.entries(shortcuts).filter(([, v]) => v !== undefined)), ...sets }); }
catch (e) { console.error(e.message); process.exit(2); }
Object.assign(lesson, { voice: settings.voice, pace: settings.pace, pauseScale: settings.pauseScale, subtitles: settings.subtitles });

const name = (process.env.EXPLAINER_OUT_PREFIX || '').replace(/[^\w-]/g, '') + basename(lessonDir) + settings.suffix;
const only = flag('only')?.split(',');
const all = [...new Set(readdirSync(lessonDir).filter((f) => /^[^.]+\.(mjs|json)$/.test(f) && !['lesson.mjs', 'questions.json'].includes(f)).sort()
  .map((f) => f.replace(/\.(mjs|json)$/, '')))];
const ids = only ? all.filter((p) => only.includes(p)) : all;
const outOf = (id) => join(ROOT, 'out', name, id);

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

// Typed event tracking so events already emitted by libraries are never double-emitted.
const sentByLibraries = new Set(), sentCosts = new Set(), sentCostStages = new Set();
let ours = false;
const costKey = (c) => JSON.stringify([c.stage, c.model, c.input ?? null, c.cached ?? null, c.output ?? null, c.thinking ?? null, c.usd ?? c.cost ?? null, c.ms ?? null]);
const forward = setEventSink((line) => {
  if (!ours) {
    const e = parseEvent(line);
    sentByLibraries.add(e?.type);
    if (e?.type === 'cost') { sentCosts.add(costKey(e)); sentCostStages.add(e.stage); }
  }
  forward(line);
});
const say = (type, data) => { ours = true; try { emit(type, data); } finally { ours = false; } };
const sayUnlessSent = (type, data) => { if (!sentByLibraries.has(type)) say(type, data); };
function sayCosts(calls, tts = null, ttsModel = null) {
  for (const c of calls) {
    const ev = { stage: c.stage, model: c.model, input: c.input ?? 0, cached: c.cached ?? 0, output: c.output ?? 0, thinking: c.thinking ?? 0, usd: c.cost ?? null, ms: c.ms ?? null };
    if (!sentCosts.has(costKey(ev))) say('cost', ev);
  }
  if (tts?.clips && !sentCostStages.has('tts')) say('cost', { stage: 'tts', model: ttsModel, input: 0, cached: 0, output: 0, thinking: 0, usd: tts.cost ?? null, ms: null });
}
const saySolved = (q, verified, solver) => sayUnlessSent('solved', {
  option: verified?.option ?? null, value: verified?.value ?? null, unit: verified?.unit ?? null,
  agreement: solver?.cached ? 'cached' : q.key ? 'key' : 'single',
});

if (cmd === 'live') {
  const { liveFeed, liveLesson } = await import('./ai/live.mjs');
  const { questionNumberOf } = await import('./ai/question-board.mjs');
  const { set, files } = await questionSet();
  const { values } = settings;
  const q = set.questions.find((x) => !only || only.includes(x.id));
  if (!q) { console.error('no such question'); process.exit(2); }
  // A question that is a topic to teach ({ id, topic: { topic, knows, depth, course } }) gets the topic lesson.
  const explanation = q.teach ? 'topic' : values.explanation;
  const id = partId(q.id, explanation), outDir = outOf(id);
  const check = argv.includes('--check') ? async (dir, timeline) => {
    say('stage', { stage: 'checking', label: 'Checking the boards' });
    const server = await serve(), b = await browser();
    try { const problems = await checkPart(b, server, dir, timeline, id); console.log(problems.length ? problems.join('\n') : 'check: every board fits'); return problems; }
    finally { await b.close(); server.close(); }
  } : null;
  if (!q.teach) say('stage', { stage: 'solving', label: 'Solving it with code' });
  let exitCode = 0;
  try {
    const r = await liveLesson({
      q, constants: set.constants, files, style: explanation, options: settings.options, learner: lesson.learner || null,
      topic: q.teach || null,
      lesson: { ...lesson, short: lesson.short || lesson.title }, label: q.teach ? String(q.teach.topic).slice(0, 60) : `Question ${questionNumberOf(q)}`,
      llm: values.planner, solverLlm: values.solver, ...solvedDirs(), outDir, check,
    });
    writeFileSync(join(lessonDir, `${id}.json`), `${JSON.stringify(r.plan, null, 1)}\n`);
    const t = r.summary.totals;
    console.log(`${q.id}: live lesson done: ${r.plan.boards.length} boards, ${r.summary.calls.length} calls, ${t.input} in (${t.cached} cached) / ${t.output} out / ${t.thinking} thinking tokens; ` +
      `first board playable at ${r.summary.timeline['first board playable']} s, mid-lesson wait ${r.summary.stall?.midLesson ?? 0} s, done at ${r.summary.timeline.done} s; ` +
      `cost ${dollars(r.summary.cost.total)} (models ${dollars(r.summary.cost.model)}, narration ${dollars(r.summary.cost.tts)})`);
    console.log('plan accepted');
    const feed = liveFeed(outDir);
    sayCosts(r.summary.calls, r.summary.tts, settings.voice.model);
    saySolved(q, { ...r.summary.solver?.answer, option: r.plan.answer?.option ?? r.summary.solver?.answer?.option }, r.summary.solver);
    sayUnlessSent('done', { boards: feed.built, seconds: +feed.segments.reduce((a, x) => a + x.dur, 0).toFixed(1), usd: r.summary.cost.total });
  } catch (e) {
    sayUnlessSent('failed', { error: e.needResponse ? 'waiting for a model answer' : e.message, published: liveFeed(outDir)?.built ?? 0 });
    if (e.needResponse) { console.log(`${id}: waiting for a model answer: ${e.needResponse}`); exitCode = 3; }
    else { console.error(`${id}: error: ${e.message}`); exitCode = 1; }
  } finally { await closePythonPool(); }
  process.exit(exitCode);
}

if (cmd === 'solve') {
  const { solve } = await import('./ai/solve.mjs');
  const { questionBoard, questionNumberOf } = await import('./ai/question-board.mjs');
  const { spoken } = await import('./build.mjs');
  const { set, files } = await questionSet();
  const q = set.questions.find((x) => !only || only.includes(x.id));
  if (!q) { console.error('no such question'); process.exit(2); }
  say('stage', { stage: 'solving', label: 'Solving it with code' });
  const t0 = Date.now();
  let exitCode = 0;
  const canTts = process.env.APP_PREWARM_TTS === '1' && settings.voice?.model && settings.voice.model !== 'fake'
    && (isKokoroModel(settings.voice.model) ? process.env.KOKORO_WORKER_TOKEN
      : isLibraModel(settings.voice.model) ? (process.env.TTS_WORKER_URL && process.env.TTS_WORKER_TOKEN) : process.env.GEMINI_API_KEY);
  let prewarm = Promise.resolve();
  if (canTts) {
    const qb = questionBoard(q, { style: settings.values.explanation, options: settings.options, label: `Question ${questionNumberOf(q)}` });
    const script = qb?.board?.beats?.map((b) => spoken(b.say)).join('\n\n');
    if (script) prewarm = synthAll([script], settings.voice, { log: () => {} }).catch(() => {});
  }
  try {
    const r = await solve({
      q, constants: set.constants, files, llm: settings.values.solver,
      fallbackLlm: process.env.SOLVER_FALLBACK || null, tools: process.env.APP_SOLVER_TOOLS !== '0',
      ...solvedDirs(), outDir: outOf(q.id),
    });
    const t = totals(r.calls);
    console.log(`${q.id}: solved${r.summary.solver?.cached ? ' (from the cache)' : ''} in ${((Date.now() - t0) / 1000).toFixed(1)} s, ${r.calls.length} calls, ` +
      `${t.input} in (${t.cached} cached) / ${t.output} out / ${t.thinking} thinking tokens, ${dollars(t.cost)}`);
    sayCosts(r.calls);
    saySolved(q, r.verified, r.summary.solver);
    sayUnlessSent('done', { boards: 0, seconds: +((Date.now() - t0) / 1000).toFixed(1), usd: t.cost ?? null });
  } catch (e) {
    sayUnlessSent('failed', { error: e.needResponse ? 'waiting for a model answer' : e.message, published: 0 });
    console.error(`${q.id}: ${e.needResponse ? `waiting for a model answer: ${e.needResponse}` : `error: ${e.message}`}`);
    exitCode = e.needResponse ? 3 : 1;
  } finally {
    let timer;
    await Promise.race([prewarm, new Promise((r) => { timer = setTimeout(r, 500); timer.unref?.(); })]);
    clearTimeout(timer);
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
  const server = await serve(8123);
  console.log(`Open http://127.0.0.1:${server.address().port}/out/${name}/<part>/index.html (parts: ${all.join(', ')})`);
} else {
  try {
    if (!ids.length) throw new Error(`no lesson part ${only ? only.join(', ') : ''} in ${lessonDir}`);
    say('stage', { stage: 'recording', label: 'Recording the narration' });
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
    if (cmd === 'check') say('stage', { stage: 'checking', label: 'Checking the boards' });
    if (cmd !== 'build') {
      const server = await serve(), b = await browser(), problems = [];
      const range = flag('boards')?.split('-').map(Number), boards = range && [range[0], range[1] ?? range[0]];
      await pool(ids, cmd === 'render' ? Number(flag('jobs', 3)) : 4, async (id) => {
        if (cmd === 'check') problems.push(...await checkPart(b, server, outOf(id), timelines[id], id));
        else await renderPart(b, server, outOf(id), { boards });
      });
      await b.close();
      server.close();
      if (cmd === 'check') console.log(problems.length ? problems.join('\n') : 'check: every board fits');
    }
    sayCosts([], ttsUsage, settings.voice.model);
    const tls = Object.values(timelines);
    say('done', { boards: tls.reduce((a, t) => a + t.scenes.length, 0), seconds: +tls.reduce((a, t) => a + t.dur, 0).toFixed(1), usd: ttsUsage.clips ? ttsUsage.cost : 0 });
  } catch (e) { say('failed', { error: e.message, published: 0 }); throw e; }
}
