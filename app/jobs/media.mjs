// Job media helpers: image downscaling, cover thumbnails, built page parsing, and orphan cleanup.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

export async function pageInfo(page) {
  const html = await readFile(page, 'utf8').catch(() => '');
  const tl = /window\.TL = (\{.*?\});<\/script>/s.exec(html);
  if (!tl) return { seconds: null, boards: [] };
  const TL = JSON.parse(tl[1]);
  const titles = Object.fromEntries([...html.matchAll(/<section class="scene[^"]*" id="(s\d+)"><div class="scene-title">(.*?)<\/div>/g)].map(([, id, t]) => [
    id, t.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'"),
  ]));
  return { seconds: TL.dur, boards: TL.scenes.map((s) => ({ id: s.id, t: s.t0, title: titles[s.id] || '' })) };
}

export const liveCount = (dir) => readFile(join(dir, 'live.json'), 'utf8').then((t) => JSON.parse(t).built, () => 0);

function downscaleScaleFilter() {
  return "scale='if(lte(max(iw,ih)/min(iw,ih),2),trunc(iw*min(1,1800/max(iw,ih))/2)*2,trunc(iw*min(1,min(1200/min(iw,ih),3600/max(iw,ih)))/2)*2)':'if(lte(max(iw,ih)/min(iw,ih),2),trunc(ih*min(1,1800/max(iw,ih))/2)*2,trunc(ih*min(1,min(1200/min(iw,ih),3600/max(iw,ih)))/2)*2)'";
}

export async function downscale(file) {
  if (!/\.(png|jpe?g|webp)$/i.test(file)) return;
  const out = file.replace(/(\.\w+)$/, '.small$1');
  try {
    await new Promise((ok, fail) => execFile('ffmpeg', ['-v', 'error', '-y', '-i', file, '-vf', downscaleScaleFilter(), '-q:v', '2', out], (e) => (e ? fail(e) : ok())));
    await rename(out, file);
  } catch (e) { console.log(`downscale ${file}: ${e.message.split('\n')[0]}`); await rm(out, { force: true }); }
}

export async function makeCover(src, out, runCmd) {
  if (src.endsWith('.pdf')) await runCmd('pdftoppm', ['-f', '1', '-l', '1', '-jpeg', '-scale-to', '480', '-singlefile', src, out.replace(/\.jpg$/, '')]);
  else if (/\.(jpe?g|png|webp|gif|heic)$/i.test(src)) await runCmd('ffmpeg', ['-v', 'error', '-y', '-i', src, '-vf', 'scale=480:-2', '-frames:v', '1', '-q:v', '5', out]);
}

/** Removes what no upload or shared lesson points to any more, once it is a couple of hours old. */
export async function pruneOrphans({ out, dataDir, hasJob, keep, maxAgeMs = 2 * 3600e3 }) {
  const old = Date.now() - maxAgeMs, shared = join(dataDir, 'cache', 'lessons');
  let removed = 0;
  for (const [dir, orphan] of [[out, (n) => { const m = /^job-([a-f0-9]{12})-/.exec(n); return m && !hasJob(m[1]); }], [join(dataDir, 'jobs'), (n) => !hasJob(n)],
    [join(dataDir, 'lessons'), (n) => { const m = /^job-([a-f0-9]{12})-/.exec(n); return m && !hasJob(m[1]); }], [shared, (n) => !keep.has(n)]]) {
    for (const name of (await readdir(dir).catch(() => [])).filter(orphan)) {
      const st = await stat(join(dir, name)).catch(() => null);
      if (st && st.mtimeMs < old) { await rm(join(dir, name), { recursive: true, force: true }).catch(() => {}); removed++; }
    }
  }
  return removed;
}
