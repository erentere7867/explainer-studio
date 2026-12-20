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

export function downscaleTarget(w, h) {
  if (!(w > 0 && h > 0)) return { width: w, height: h };
  const long = Math.max(w, h), short = Math.min(w, h);
  const s = long / short <= 2 ? Math.min(1, 1800 / long) : Math.min(1, 1200 / short, 3600 / long);
  if (s >= 1) return { width: w, height: h };
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);
  return { width: even(w * s), height: even(h * s) };
}

export function downscaleScaleFilter() {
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

export function ensureCoverBackground(dataDir, job, runCmd) {
  if (!job?.file) return;
  const dir = join(dataDir, 'jobs', job.id), cover = join(dir, 'cover.jpg');
  if (!existsSync(cover)) makeCover(join(dir, job.file), cover, runCmd).catch(() => {});
}

export async function pruneOrphans({
  out, dataDir, hasJob, maxAgeMs = 2 * 3600e3,
  db = null, activeCacheKeys = null, cacheMaxAgeMs = 30 * 86400e3, maxLessons = 500, maxExtracts = 500,
}) {
  const cutoff = Date.now() - maxAgeMs;
  let removed = 0;
  for (const [dir, re] of [[out, /^job-([a-f0-9]{12})(?:-|$)/], [join(dataDir, 'jobs'), /^([a-f0-9]{12})$/], [join(dataDir, 'lessons'), /^job-([a-f0-9]{12})(?:-|$)/]]) {
    for (const name of await readdir(dir).catch(() => [])) {
      const m = re.exec(name);
      if (!m || hasJob(m[1])) continue;
      const full = join(dir, name), st = await stat(full).catch(() => null);
      if (st && st.mtimeMs < cutoff) { await rm(full, { recursive: true, force: true }).catch(() => {}); removed++; }
    }
  }
  if (db?.pruneCaches) db.pruneCaches({ maxLessons, maxExtracts, maxAgeMs: cacheMaxAgeMs });
  const keepKeys = db?.listLessonCacheKeys ? db.listLessonCacheKeys() : null;
  if (keepKeys) {
    const cacheDir = join(dataDir, 'cache', 'lessons');
    const active = activeCacheKeys instanceof Set ? activeCacheKeys : new Set(activeCacheKeys || []);
    for (const name of await readdir(cacheDir).catch(() => [])) {
      const full = join(cacheDir, name);
      if (/\.(tmp|old)$/.test(name)) {
        const st = await stat(full).catch(() => null);
        if (st && st.mtimeMs < cutoff) { await rm(full, { recursive: true, force: true }).catch(() => {}); removed++; }
        continue;
      }
      if (keepKeys.has(name) || active.has(name)) continue;
      await rm(full, { recursive: true, force: true }).catch(() => {});
      removed++;
    }
  }
  return removed;
}
