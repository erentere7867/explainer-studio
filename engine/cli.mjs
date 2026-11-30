#!/usr/bin/env node
// node engine/cli.mjs <build|check|render|preview> lessons/<name> [--only q03,q07] [--jobs 3]
//   build    narration + pages (cheap to repeat: narration is cached)
//   check    build, then a picture of every finished board in out/<lesson>/<part>/check/ and a list of overflows
//   render   build, then one MP4 per part and, when every part is rendered, <lesson>.mp4 with chapters and subtitles
//   preview  serve the built pages with sound at http://127.0.0.1:8123 for watching without rendering
//   validate check the JSON lesson plans (qNN.json) without generating anything
// A part is either a hand-written qNN.mjs or a lesson plan qNN.json (engine/plan/), compiled to the same scenes.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildPart, srt } from './build.mjs';
import { compilePlan } from './plan/compile.mjs';
import { formatReport, validatePlan } from './plan/validate.mjs';
import { ROOT, browser, renderPart, serve, snapshotPart } from './render.mjs';

const [cmd, lessonArg, ...rest] = process.argv.slice(2);
const flag = (name, dflt) => { const i = rest.indexOf(`--${name}`); return i < 0 ? dflt : rest[i + 1]; };
if (!['build', 'check', 'render', 'preview', 'validate'].includes(cmd) || !lessonArg) {
  console.error('usage: node engine/cli.mjs <build|check|render|preview|validate> lessons/<name> [--only q01,q02] [--jobs 3]');
  process.exit(2);
}
const lessonDir = resolve(lessonArg);
const name = basename(lessonDir);
const lesson = (await import(pathToFileURL(join(lessonDir, 'lesson.mjs')))).default;
const only = flag('only')?.split(',');
const all = [...new Set(readdirSync(lessonDir).filter((f) => /\.(mjs|json)$/.test(f) && f !== 'lesson.mjs').sort()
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

if (cmd === 'validate') {
  let bad = 0;
  for (const id of ids.filter((i) => existsSync(join(lessonDir, `${i}.json`)))) {
    const r = validatePlan(JSON.parse(readFileSync(join(lessonDir, `${id}.json`), 'utf8')));
    if (!r.ok) bad++;
    console.log(`${id}: ${r.ok ? 'valid' : 'INVALID'}${r.stats ? ` (${r.stats.boards} boards, ${r.stats.pauses} pauses, about ${r.stats.minutes} min)` : ''}`);
    if (r.errors.length || r.warnings.length) console.log(formatReport(r));
  }
  process.exit(bad ? 1 : 0);
} else if (cmd === 'preview') {
  const server = await serve(8123);
  console.log(`Open http://127.0.0.1:${server.address().port}/out/${name}/<part>/index.html (parts: ${all.join(', ')})`);
} else {
  const timelines = {};
  for (const id of ids) {
    const part = await loadPart(id);
    timelines[id] = await buildPart(lesson, part, outOf(id));
    console.log(`built ${id}: ${timelines[id].dur.toFixed(1)} s`);
  }
  if (cmd !== 'build') {
    const server = await serve();
    const b = await browser();
    const problems = [];
    await pool(ids, cmd === 'render' ? Number(flag('jobs', 3)) : 4, async (id) => {
      if (cmd === 'check') problems.push(...await snapshotPart(b, server, outOf(id)));
      else await renderPart(b, server, outOf(id));
    });
    await b.close();
    server.close();
    if (cmd === 'check') console.log(problems.length ? problems.join('\n') : 'check: every board fits');
    if (cmd === 'render' && ids.length === all.length) joinParts(timelines);
  }
}

// One video for the whole lesson: parts share codec settings, so they join without re-encoding; chapters let a
// viewer jump straight to a question.
async function joinParts(timelines) {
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
