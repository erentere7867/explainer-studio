// The files of an upload: pictures made smaller, covers, and folders nothing points to any more.
import { execFile } from 'node:child_process';
import { readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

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

/** Removes the folders of uploads that are gone, once they are a couple of hours old. */
export async function pruneOrphans(dir, known, maxAgeMs = 2 * 3600e3) {
  let n = 0;
  for (const name of (await readdir(dir).catch(() => [])).filter((x) => !known(x))) {
    const st = await stat(join(dir, name)).catch(() => null);
    if (st && Date.now() - st.mtimeMs > maxAgeMs) { await rm(join(dir, name), { recursive: true, force: true }).catch(() => {}); n++; }
  }
  return n;
}
