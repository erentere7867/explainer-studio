#!/usr/bin/env node
// node engine/cli.mjs <build|check|render|preview> lessons/<name> [--only q03,q07] [--jobs 3]
//                     [--voice Kore] [--style "calm, friendly teacher"] [--model gemini-3.8-flash-tts]
// node engine/cli.mjs voices [--sample "text to read"] [--only Kore,Puck] [--style "..."]
// node engine/cli.mjs settings   every choice a student can make, as JSON (engine/settings.mjs)
// settings on the command line: --set key=value, --explanation teach|explain|quick, --voice, --tone, --speed, --gaps
//   voices   list the prebuilt voices; with --sample, record each one to out/voices/<Voice>.wav to compare them
//   build    narration + pages (cheap to repeat: narration is cached)
//   check    build, then a picture of every finished board in out/<lesson>/<part>/check/ and a list of overflows
//   render   [--boards 3 | 2-4] only those boards (a preview clip); otherwise build, then one MP4 per part and, when every part is rendered, <lesson>.mp4 with chapters and subtitles
//   preview  serve the built pages with sound at http://127.0.0.1:8123 for watching without rendering
//   join     join the already rendered parts into <lesson>.mp4 with chapters and subtitles (no rebuilding)
//   validate check the JSON lesson plans (qNN.json) without generating anything
//   generate write lesson plans with a model, one question at a time (engine/ai/pipeline.mjs):
//            --llm gemini:gemini-4-hydrogen [--solver-llm ...] [--explanation teach] [--check | --render] [--dry]
//            questions come from the file named by lesson.mjs `questions` (or --questions)
//   eval     write the lessons of a question set with one model and effort, and measure them against every earlier run:
//            --tag low --llm deepseek:deepseek-flash#low [--explanation teach] [--only q01,q02] [--jobs 4]
//            answers against the key, plans accepted at once, repair calls, errors, warnings, length, tokens, dollars
//            and time; the solutions are shared by every tag (the solver runs once per question). The plans go to
//            out/evals/<lesson>-<tag>/ as a lesson: `check` it with --model fake to compare boards side by side.
//            --live measures the app's way instead (live.mjs, silent narration): also boards dropped, and seconds from
//            solved to the first lesson board and to the end.
//   live     a lesson that plays while it is written (engine/ai/live.mjs): the question board first, then the
//            lesson streamed board by board into out/<lesson>/<part>/live.html; --check takes the board pictures
//            at the end. One question (--only q01); settings as for generate.
// A part is either a hand-written qNN.mjs or a lesson plan qNN.json (engine/plan/), compiled to the same scenes.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { boardStarts, buildPart, srt, wavHeader } from './build.mjs';
import { compilePlan } from './plan/compile.mjs';
import { formatReport, validatePlan } from './plan/validate.mjs';
import { ROOT, browser, renderPart, serve, snapshotPart } from './render.mjs';
import { VOICES, synthAll } from './tts.mjs';
import { SETTINGS, partId, resolveSettings } from './settings.mjs';
import { dollars } from './ai/prices.mjs';

const argv = process.argv.slice(2);
const cmd = argv[0];
const flag = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i < 0 ? dflt : argv[i + 1]; };

if (cmd === 'settings') {
  // Everything a student can choose, for an app's settings screen (and the stage each choice re-runs).
  console.log(JSON.stringify(SETTINGS, null, 1));
  process.exit(0);
}
if (cmd === 'voices') {
  const names = flag('only')?.split(',') ?? Object.keys(VOICES);
  const text = flag('sample');
  if (!text) {
    for (const v of names) console.log(`${v.padEnd(14)} ${VOICES[v] ?? '(not a prebuilt voice)'}`);
    process.exit(0);
  }
  const dir = join(ROOT, 'out', 'voices');
  const voice = (v) => ({ model: flag('model', 'gemini-3.8-flash-lite-tts'), name: v, style: flag('style', '') });
  for (const v of names) {
    const [file] = await synthAll([text], voice(v));
    const pcm = readFileSync(file);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${v}.wav`), Buffer.concat([wavHeader(pcm.length), pcm]));
    console.log(`${v}: out/voices/${v}.wav`);
  }
  process.exit(0);
}

const lessonArg = argv[1];
if (!['build', 'check', 'render', 'preview', 'join', 'validate', 'generate', 'live', 'eval'].includes(cmd) || !lessonArg) {
  console.error('usage: node engine/cli.mjs <build|check|render|preview|join|validate|generate> lessons/<name> [--only q01,q02] [--jobs 3] [--voice Kore] [--style "..."]\n' +
    '       node engine/cli.mjs voices [--sample "text"] [--only Kore,Puck]');
  process.exit(2);
}
const lessonDir = resolve(lessonArg);
const lesson = (await import(pathToFileURL(join(lessonDir, 'lesson.mjs')))).default;
// Settings (engine/settings.mjs): defaults < lesson.mjs < command line. Narration and build choices that differ from
// the lesson's own get their own output folder, so variants never overwrite each other.
const sets = Object.fromEntries(argv.flatMap((a, i) => (a === '--set' ? [argv[i + 1].split('=')] : [])).map(([k, ...v]) => [k, v.join('=')]));
const shortcuts = { explanation: flag('explanation') ?? flag('teaching'), voice: flag('voice'), tone: flag('tone') ?? flag('style'),
  speed: flag('speed'), gaps: flag('gaps'), ttsModel: flag('model'), planner: flag('llm'), solver: flag('solver-llm') ?? flag('llm') };
let settings;
try { settings = resolveSettings(lesson, { ...Object.fromEntries(Object.entries(shortcuts).filter(([, v]) => v !== undefined)), ...sets }); }
catch (e) { console.error(e.message); process.exit(2); }
Object.assign(lesson, { voice: settings.voice, pace: settings.pace, pauseScale: settings.pauseScale, subtitles: settings.subtitles });
const name = basename(lessonDir) + settings.suffix;
const only = flag('only')?.split(',');
const all = [...new Set(readdirSync(lessonDir).filter((f) => /^[^.]+\.(mjs|json)$/.test(f) && !['lesson.mjs', 'questions.json'].includes(f)).sort()
  .map((f) => f.replace(/\.(mjs|json)$/, '')))];
const ids = only ? all.filter((p) => only.includes(p)) : all;
const outOf = (id) => join(ROOT, 'out', name, id);
async function loadPart(id) {
  const json = join(lessonDir, `${id}.json`);
  if (!existsSync(json)) return (await import(pathToFileURL(join(lessonDir, `${id}.mjs`)))).default;
  const { part, report } = compilePlan(JSON.parse(readFileSync(json, 'utf8')));
  if (report.warnings.length) console.log(`${id}: ${formatReport({ errors: [], warnings: report.warnings })}`);
  return part;
}

async function pool(items, jobs, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(jobs, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

async function checkPart(b, server, dir, timeline, id) {
  return [...await snapshotPart(b, server, dir), ...boardStarts(timeline).map((x) => `${id} ${x}`)];
}

if (cmd === 'live') {
  const { liveLesson } = await import('./ai/live.mjs');
  const set = JSON.parse(readFileSync(resolve(ROOT, flag('questions', lesson.questions || join(lessonDir, 'questions.json'))), 'utf8'));
  const { values } = settings, explanation = values.explanation;
  const { MIME } = await import('./ai/extract.mjs');
  const src = set.file && resolve(ROOT, set.file), mime = src && MIME[extname(src).toLowerCase()];
  const files = mime && mime !== 'text/plain' && existsSync(src) ? [{ mimeType: mime, data: readFileSync(src).toString('base64'), path: src }] : [];
  const q = set.questions.find((x) => !only || only.includes(x.id));
  if (!q) { console.error('no such question'); process.exit(2); }
  const id = partId(q.id, explanation), outDir = outOf(id);
  const check = argv.includes('--check') ? async (dir, timeline) => {
    const server = await serve(), b = await browser();
    try { const problems = await checkPart(b, server, dir, timeline, id); console.log(problems.length ? problems.join('\n') : 'check: every board fits'); return problems; }
    finally { await b.close(); server.close(); }
  } : null;
  try {
    const r = await liveLesson({ q, constants: set.constants, files, style: explanation, options: settings.options, lesson: { ...lesson, short: lesson.short || lesson.title },
      label: `Question ${Number(q.id.replace(/\D/g, ''))}`, llm: values.planner, solverLlm: values.solver, boardLlm: values.boardModel,
      cacheDir: lesson.solved ? resolve(ROOT, lesson.solved) : join(lessonDir, 'solved'), sharedDir: lesson.sharedSolved ? resolve(ROOT, lesson.sharedSolved) : null, outDir, check });
    writeFileSync(join(lessonDir, `${id}.json`), JSON.stringify(r.plan, null, 1) + '\n');
    const t = r.summary.totals;
    console.log(`${q.id}: live lesson done: ${r.plan.boards.length} boards, ${r.summary.calls.length} calls, ${t.input} in (${t.cached} cached) / ${t.output} out / ${t.thinking} thinking tokens; ` +
      `first board playable at ${r.summary.timeline['first board playable']} s, done at ${r.summary.timeline.done} s; ` +
      `cost ${dollars(r.summary.cost.total)} (models ${dollars(r.summary.cost.model)}, narration ${dollars(r.summary.cost.tts)})`);
    console.log('plan accepted');
  } catch (e) {
    if (e.needResponse) { console.log(`${id}: waiting for a model answer: ${e.needResponse}`); process.exit(3); }
    console.error(`${id}: error: ${e.message}`);
    process.exit(1);
  }
  process.exit(0);
}

if (cmd === 'eval') {
  const { generate } = await import('./ai/pipeline.mjs');
  const set = JSON.parse(readFileSync(resolve(ROOT, flag('questions', lesson.questions || join(lessonDir, 'questions.json'))), 'utf8'));
  const { values } = settings, explanation = values.explanation, tag = flag('tag', 'run');
  if (!/^[\w.-]+$/.test(tag)) { console.error('--tag: letters, digits, . _ -'); process.exit(2); }
  const live = argv.includes('--live');
  const prefix = `${live ? 'live-' : ''}${explanation}-`; // runs are compared with runs of the same kind
  const base = join(ROOT, 'out', 'evals', basename(lessonDir)), runDir = join(base, `${prefix}${tag}`);
  const lessonOut = join(ROOT, 'out', 'evals', `${basename(lessonDir)}-${explanation}-${tag}`);
  mkdirSync(lessonOut, { recursive: true });
  writeFileSync(join(lessonOut, 'lesson.mjs'), `export default ${JSON.stringify({ title: `${lesson.title} (${explanation}, ${tag})`, short: lesson.short,
    settings: { ...lesson.settings, explanation, ttsModel: 'fake' } }, null, 1)};\n`);
  const todo = set.questions.filter((q) => !only || only.includes(q.id));
  const rows = [];
  await pool(todo, Number(flag('jobs', 4)), async (q) => {
    const t0 = Date.now(), id = partId(q.id, explanation);
    const sum = (cs, k) => cs.reduce((a, c) => (a === null || c[k] == null ? null : a + c[k]), 0);
    if (live) {
      try {
        const { liveLesson } = await import('./ai/live.mjs');
        const r = await liveLesson({ q, constants: set.constants, style: explanation, options: settings.options, label: `Question ${Number(q.id.replace(/\D/g, ''))}`,
          lesson: { ...lesson, voice: { model: 'fake' } }, llm: values.planner, solverLlm: values.solver, boardLlm: values.boardModel,
          cacheDir: join(base, 'solved'), outDir: join(runDir, id), log: () => {} });
        const s = r.summary, writing = s.calls.filter((c) => ['planner', 'board-repair'].includes(c.stage));
        const firstBoard = s.boards.find((b) => b && b.role !== 'question')?.ready;
        rows.push({ id: q.id, accepted: true, repairs: writing.filter((c) => c.stage === 'board-repair').length, dropped: s.dropped?.length || 0,
          warnings: s.lesson.shape.length, boards: r.plan.boards.length, minutes: s.lesson.stats?.minutes,
          out: sum(writing, 'output'), thinking: sum(writing, 'thinking'), planCost: sum(writing, 'cost'),
          firstBoard: firstBoard == null ? null : +(firstBoard - s.timeline.solved).toFixed(1), done: +(s.timeline.done - s.timeline.solved).toFixed(1),
          seconds: Math.round((Date.now() - t0) / 1000) });
        rows.at(-1).firstTry = !rows.at(-1).repairs && !rows.at(-1).dropped;
        writeFileSync(join(lessonOut, `${id}.json`), JSON.stringify(r.plan, null, 1) + '\n');
      } catch (e) {
        rows.push({ id: q.id, error: e.message.slice(0, 120), accepted: false, seconds: Math.round((Date.now() - t0) / 1000) });
      }
      const x = rows.at(-1);
      console.log(x.error ? `${x.id}: ERROR ${x.error}` : `${x.id}: done, ${x.repairs} repair(s), ${x.dropped} dropped, ${x.boards} boards, ${x.minutes} min, ` +
        `${x.warnings} shape warnings, ${x.out} out (${x.thinking} thinking), ${dollars(x.planCost)}, first board ${x.firstBoard} s, done ${x.done} s after solving`);
      return;
    }
    try {
      const r = await generate({ q, constants: set.constants, llm: values.planner, solverLlm: values.solver, style: explanation, options: settings.options,
        cacheDir: join(base, 'solved'), outDir: join(runDir, id), maxRepairs: Number(flag('repairs', 2)), log: () => {} });
      const planner = r.summary.calls.filter((c) => c.stage === 'planner'), solver = r.summary.calls.filter((c) => c.stage === 'solver');
      const first = existsSync(join(runDir, id, 'ai', 'planner-1.report.txt')) ? readFileSync(join(runDir, id, 'ai', 'planner-1.report.txt'), 'utf8') : '';
      rows.push({ id: q.id, answer: q.key ? (r.summary.solver?.answer?.option ?? 'ok') : '-', key: q.key || '-', accepted: r.report.ok,
        firstTry: /plan accepted/.test(first), repairs: planner.length - 1, firstErrors: Number(/^(\d+) error/m.exec(first)?.[1] || 0),
        warnings: r.report.warnings.length, boards: r.report.stats?.boards, minutes: r.report.stats?.minutes,
        out: sum(planner, 'output'), thinking: sum(planner, 'thinking'), planCost: sum(planner, 'cost'), solveCost: sum(solver, 'cost'),
        seconds: Math.round((Date.now() - t0) / 1000) });
      writeFileSync(join(lessonOut, `${id}.json`), JSON.stringify(r.plan, null, 1) + '\n');
    } catch (e) {
      rows.push({ id: q.id, error: e.message.slice(0, 120), accepted: false, seconds: Math.round((Date.now() - t0) / 1000) });
    }
    const x = rows.at(-1);
    console.log(x.error ? `${x.id}: ERROR ${x.error}` : `${x.id}: ${x.accepted ? 'accepted' : 'REJECTED'}${x.firstTry ? ' at once' : ` after ${x.repairs} repair(s)`}, ` +
      `${x.boards} boards, ${x.minutes} min, ${x.warnings} warnings, ${x.out} out (${x.thinking} thinking), ${dollars(x.planCost)} + solve ${dollars(x.solveCost)}, ${x.seconds} s`);
  });
  rows.sort((a, b) => a.id.localeCompare(b.id));
  writeFileSync(join(runDir, 'report.json'), JSON.stringify({ tag, explanation, live, planner: values.planner, solver: values.solver, at: new Date().toISOString(), rows }, null, 1));
  // Every run of this lesson and explanation type, of the same kind, side by side ("warn": shape warnings when live).
  const n = (xs) => xs.length || 1, avg = (xs, k) => xs.reduce((a, x) => a + (x[k] || 0), 0) / n(xs);
  console.log(`\n${'run'.padEnd(18)} ${'planner'.padEnd(44)} ok   at once  repairs  warn  boards  min   out tok  think   $/lesson  s/lesson${live ? '  1st board s  done s' : ''}`);
  for (const d of readdirSync(base).filter((d) => d.startsWith(prefix) && existsSync(join(base, d, 'report.json'))).sort()) {
    const rep = JSON.parse(readFileSync(join(base, d, 'report.json'), 'utf8')), ok = rep.rows.filter((x) => !x.error);
    console.log(`${rep.tag.padEnd(18)} ${rep.planner.padEnd(44)} ${`${rep.rows.filter((x) => x.accepted).length}/${rep.rows.length}`.padEnd(4)} ` +
      `${`${ok.filter((x) => x.firstTry).length}/${ok.length}`.padEnd(8)} ${avg(ok, 'repairs').toFixed(2).padStart(7)}  ${avg(ok, 'warnings').toFixed(1).padStart(4)}  ` +
      `${avg(ok, 'boards').toFixed(1).padStart(6)}  ${avg(ok, 'minutes').toFixed(1).padStart(4)}  ${Math.round(avg(ok, 'out')).toString().padStart(7)}  ` +
      `${Math.round(avg(ok, 'thinking')).toString().padStart(5)}  ${dollars(avg(ok, 'planCost')).padStart(8)}  ${Math.round(avg(ok, 'seconds')).toString().padStart(8)}` +
      (live ? `  ${avg(ok, 'firstBoard').toFixed(1).padStart(11)}  ${avg(ok, 'done').toFixed(1).padStart(6)}` : ''));
  }
  console.log(`\nboards to compare by eye: node engine/cli.mjs check ${relative(ROOT, lessonOut)}   (silent narration; sheets in out/${basename(lessonOut)}/<part>/check/sheet.jpg)`);
  process.exit(0);
}

if (cmd === 'generate') {
  const { generate } = await import('./ai/pipeline.mjs');
  const set = JSON.parse(readFileSync(resolve(ROOT, flag('questions', lesson.questions || join(lessonDir, 'questions.json'))), 'utf8'));
  const { values } = settings, explanation = values.explanation;
  // The original upload (a photo, scan or PDF), when the questions were read from one: the solver checks against it.
  const { MIME } = await import('./ai/extract.mjs');
  const src = set.file && resolve(ROOT, set.file), mime = src && MIME[extname(src).toLowerCase()];
  const files = mime && mime !== 'text/plain' && existsSync(src) ? [{ mimeType: mime, data: readFileSync(src).toString('base64'), path: src }] : [];
  const todo = set.questions.filter((q) => !only || only.includes(q.id));
  // One question at a time: each lesson is written, checked and (with --render) rendered before the next starts.
  // --solve-only: solve and check each answer against the key, no lesson (an accuracy run over a question set).
  if (argv.includes('--solve-only')) {
    // --tag keeps this run's solutions apart (another effort or setup is solved afresh); --no-solver-tools takes the
    // run_python tool away (the solver writes its program blind, as before).
    const rows = [], all = [], tag = flag('tag'), solverTools = argv.includes('--no-solver-tools') ? false : undefined;
    console.log(`question\tanswer\tkey\tright\tcalls\tin\tout\tthinking\ts\tcost`);
    for (const q of todo) {
      const t0 = Date.now();
      try {
        const r = await generate({ q, constants: set.constants, llm: values.planner, solverLlm: values.solver, files, solveOnly: true, solverTools,
          cacheDir: join(ROOT, 'out', name, tag ? `solved-${tag}` : 'solved'), outDir: join(outOf(q.id), tag ? `solve-${tag}` : 'solve'), log: () => {} });
        const t = r.summary.totals;
        rows.push([q.id, r.verified.option ?? +r.verified.value.toPrecision(5), q.key ?? '-', q.key ? 'yes' : '?', r.summary.calls.length, t.input, t.output, t.thinking, ((Date.now() - t0) / 1000).toFixed(0), dollars(t.cost)]);
        all.push(t);
      } catch (e) {
        const m = /solver answered (\w+), key says (\w)/.exec(e.message);
        rows.push([q.id, m ? m[1] : 'error', q.key ?? '-', 'NO', '', '', '', '', ((Date.now() - t0) / 1000).toFixed(0), m ? '' : e.message.slice(0, 80)]);
      }
      console.log(rows.at(-1).join('\t'));
    }
    const right = rows.filter((r) => r[3] === 'yes').length;
    const sum = (k) => all.reduce((a, t) => a + (t[k] || 0), 0), solved = all.length || 1;
    console.log(`\n${right}/${rows.length} answers match the key with ${values.solver}${solverTools === false ? ', without run_python' : ''}; per question: ` +
      `${Math.round(sum('output') / solved)} out (${Math.round(sum('thinking') / solved)} thinking), ${(sum('ms') / solved / 1000).toFixed(0)} s in calls, ` +
      `${dollars(sum('cost') / solved)}; ${rows.filter((r) => r[4] > 1).length} needed more than one call`);
    process.exit(0);
  }
  for (const q of todo) {
    const id = partId(q.id, explanation), outDir = outOf(id);
    try {
      const r = await generate({ q, constants: set.constants, llm: values.planner, solverLlm: values.solver, style: explanation,
        options: settings.options, files, cacheDir: lesson.solved ? resolve(ROOT, lesson.solved) : join(lessonDir, 'solved'), sharedDir: lesson.sharedSolved ? resolve(ROOT, lesson.sharedSolved) : null, maxRepairs: Number(flag('repairs', 2)), outDir, dry: argv.includes('--dry') });
      if (r.dry) { console.log(`${q.id}: dry run, prompt tokens:`, r.tokens, `(planner system prompt in ${relative(ROOT, outDir)}/ai/)`); continue; }
      const t = r.summary.totals;
      console.log(`${q.id}: ${r.report.ok ? 'plan accepted' : 'plan REJECTED'} after ${r.summary.calls.length} calls, ` +
        `${t.input} in / ${t.output} out / ${t.thinking} thinking tokens, ${(t.ms / 1000).toFixed(0)} s, ${dollars(t.cost)}`);
      console.log(formatReport(r.report));
      writeFileSync(join(lessonDir, `${id}${r.report.ok ? '' : '.rejected'}.json`), JSON.stringify(r.plan, null, 1) + '\n');
      // --check: narration, page and board check (enough for the web player); --render: also the MP4.
      const steps = argv.includes('--render') ? ['check', 'render'] : argv.includes('--check') ? ['check'] : [];
      if (r.report.ok && steps.length) {
        const pass = argv.slice(2).filter((a, i, l) => !['--only', '--llm', '--solver-llm', '--render', '--check', '--dry', '--repairs'].includes(a) &&
          !['--only', '--llm', '--solver-llm', '--repairs'].includes(l[i - 1]));
        for (const step of steps) execFileSync(process.execPath, [join(ROOT, 'engine', 'cli.mjs'), step, lessonDir, '--only', id, ...pass], { stdio: 'inherit' });
      }
    } catch (e) {
      if (e.needResponse) { console.log(`${id}: waiting for a model answer: ${e.needResponse}`); process.exit(3); }
      console.error(`${id}: ${e.message}`);
    }
  }
  process.exit(0);
} else if (cmd === 'validate') {
  let bad = 0;
  for (const id of ids.filter((i) => existsSync(join(lessonDir, `${i}.json`)))) {
    const r = validatePlan(JSON.parse(readFileSync(join(lessonDir, `${id}.json`), 'utf8')));
    if (!r.ok) bad++;
    console.log(`${id}: ${r.ok ? 'valid' : 'INVALID'}${r.stats ? ` (${r.stats.boards} boards, ${r.stats.pauses} pauses, about ${r.stats.minutes} min)` : ''}`);
    if (r.errors.length || r.warnings.length) console.log(formatReport(r));
  }
  process.exit(bad ? 1 : 0);
} else if (cmd === 'join') {
  await joinParts();
} else if (cmd === 'preview') {
  const server = await serve(8123);
  console.log(`Open http://127.0.0.1:${server.address().port}/out/${name}/<part>/index.html (parts: ${all.join(', ')})`);
} else {
  const timelines = {};
  for (const id of ids) {
    // A streamed lesson is already built (board by board, joined at the end): its pictures and video use that page,
    // so nothing is narrated again. --rebuild narrates it again as one piece.
    const page = join(outOf(id), 'index.html'), live = join(outOf(id), 'live.json');
    if (existsSync(live) && existsSync(page) && JSON.parse(readFileSync(live, 'utf8')).status === 'done' && !argv.includes('--rebuild')) {
      timelines[id] = JSON.parse(/window\.TL = (\{.*?\});<\/script>/s.exec(readFileSync(page, 'utf8'))[1]);
      console.log(`built ${id}: ${timelines[id].dur.toFixed(1)} s (streamed lesson, reused)`);
      continue;
    }
    const part = await loadPart(id);
    timelines[id] = await buildPart(lesson, part, outOf(id));
    console.log(`built ${id}: ${timelines[id].dur.toFixed(1)} s`);
  }
  if (cmd !== 'build') {
    const server = await serve();
    const b = await browser();
    const problems = [];
    // --boards 3 or --boards 2-4: render only those boards (a preview clip, no joined lesson video).
    const range = flag('boards')?.split('-').map(Number), boards = range && [range[0], range[1] ?? range[0]];
    await pool(ids, cmd === 'render' ? Number(flag('jobs', 3)) : 4, async (id) => {
      if (cmd === 'check') problems.push(...await checkPart(b, server, outOf(id), timelines[id], id));
      else await renderPart(b, server, outOf(id), { boards });
    });
    await b.close();
    server.close();
    if (cmd === 'check') console.log(problems.length ? problems.join('\n') : 'check: every board fits');
    if (cmd === 'render' && ids.length === all.length && !boards) await joinParts();
  }
}

// One video for the whole lesson: parts share codec settings, so they join without re-encoding; chapters let a
// viewer jump straight to a question.
async function joinParts() {
  // Each part's timeline (duration and subtitles) is stored in its built page.
  const timelines = Object.fromEntries(all.map((id) => [id,
    JSON.parse(/window\.TL = (.*?);<\/script>/s.exec(readFileSync(join(outOf(id), 'index.html'), 'utf8'))[1])]));
  let offset = 0, meta = ';FFMETADATA1\n', subs = '';
  const parts = await Promise.all(all.map(loadPart));
  all.forEach((id, i) => {
    const tl = timelines[id];
    meta += `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${Math.round(offset * 1000)}\nEND=${Math.round((offset + tl.dur) * 1000)}\n` +
      `title=${parts[i].label}: ${parts[i].topic}\n`;
    subs += (subs ? '\n' : '') + srt(tl.subs, offset);
    offset += tl.dur;
  });
  const out = join(ROOT, 'out', name);
  writeFileSync(join(out, 'parts.txt'), all.map((id) => `file '${id}/video.mp4'`).join('\n'));
  writeFileSync(join(out, 'chapters.txt'), meta);
  // Renumber the joined subtitles.
  let n = 0;
  writeFileSync(join(out, `${name}.srt`), subs.replace(/^\d+$/gm, () => String(++n)));
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', join(out, 'parts.txt'),
    '-i', join(out, 'chapters.txt'), '-i', join(out, `${name}.srt`), '-map', '0', '-map', '2', '-map_metadata', '1',
    '-c', 'copy', '-c:s', 'mov_text', '-metadata:s:s:0', 'language=eng', '-movflags', '+faststart', join(out, `${name}.mp4`)]);
  console.log(`joined ${join(out, `${name}.mp4`)} (${(offset / 60).toFixed(1)} min)`);
}
