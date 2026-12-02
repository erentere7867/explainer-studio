// Built page -> MP4. Chromium seeks the page to each frame that differs from the one before and screenshots it;
// ffmpeg holds each picture until the next and lays the narration under it.
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, relative, resolve } from 'node:path';

export const ROOT = resolve(new URL('..', import.meta.url).pathname);
export const FPS = 30;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.wav': 'audio/wav', '.json': 'application/json' };

/** Serves the project root (ES modules and fonts do not load from file://). */
export function serve(port = 0) {
  const server = createServer((req, res) => {
    const path = join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!path.startsWith(ROOT) || !existsSync(path) || statSync(path).isDirectory()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[extname(path)] || 'application/octet-stream' });
    createReadStream(path).pipe(res);
  });
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok(server)));
}

export async function browser() {
  const { chromium } = createRequire(import.meta.url)('playwright');
  // SwiftShader gives headless Chromium WebGL for the 3D models without a GPU. CHROMIUM_PATH uses an installed Chromium
  // or Chrome instead of Playwright's own (npx playwright install chromium).
  return chromium.launch({ ...(process.env.CHROMIUM_PATH && { executablePath: process.env.CHROMIUM_PATH }),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
}

export async function openPart(b, server, dir) {
  const page = await b.newPage({ viewport: { width: 1920, height: 1080 } });
  page.setDefaultTimeout(180e3); // parallel renders share the CPU; the 30 s default timed out a screenshot
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`http://127.0.0.1:${server.address().port}/${relative(ROOT, dir)}/index.html`);
  await page.evaluate(() => window.ready);
  if (errors.length) throw new Error(`${dir}: page errors:\n${errors.join('\n')}`);
  return page;
}

/** boards: [first, last] (1-based) renders only those boards, to video-boards-<first>-<last>.mp4 (previews, samples). */
export async function renderPart(b, server, dir, { log = console.log, boards } = {}) {
  const page = await openPart(b, server, dir);
  const tl = await page.evaluate(() => window.TL);
  const [t0, t1] = boards ? [tl.scenes[boards[0] - 1].t0, tl.scenes[Math.min(boards[1], tl.scenes.length) - 1].t1] : [0, tl.dur];
  const [f0, f1] = [Math.ceil(t0 * FPS), Math.floor(t1 * FPS)];
  const frames = [...new Set([f0, ...(await page.evaluate((fps) => window.keyFrames(fps), FPS)).filter((f) => f >= f0 && f <= f1)])].sort((x, y) => x - y);
  const dur = t1 - t0;
  const out = boards ? `video-boards-${boards[0]}-${boards[1]}.mp4` : 'video.mp4';
  const fdir = join(dir, 'frames');
  rmSync(fdir, { recursive: true, force: true });
  mkdirSync(fdir);
  const started = Date.now();
  let list = '';
  for (const [i, f] of frames.entries()) {
    await page.evaluate((t) => window.seek(t), f / FPS);
    const name = `${String(f).padStart(6, '0')}.jpg`;
    await page.screenshot({ path: join(fdir, name), type: 'jpeg', quality: 93 });
    const next = frames[i + 1] ?? f1 + 1;
    list += `file 'frames/${name}'\nduration ${((next - f) / FPS).toFixed(4)}\n`;
    if (i % 500 === 0) log(`${relative(ROOT, dir)}: frame ${i}/${frames.length}`);
  }
  list += `file 'frames/${String(frames.at(-1)).padStart(6, '0')}.jpg'\n`;
  writeFileSync(join(dir, 'frames.txt'), list);
  await page.close();
  log(`${relative(ROOT, dir)}: ${frames.length} distinct frames for ${dur.toFixed(1)} s in ${((Date.now() - started) / 1000).toFixed(0)} s; encoding`);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', join(dir, 'frames.txt'),
    '-ss', String(t0), '-i', join(dir, existsSync(join(dir, 'audio.wav')) ? 'audio.wav' : 'audio.m4a'), '-map', '0:v', '-map', '1:a', '-vf', `fps=${FPS},format=yuv420p`,
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000',
    '-t', String(dur), '-movflags', '+faststart', join(dir, out)]);
  rmSync(fdir, { recursive: true, force: true });
  return join(dir, out);
}

/** Screenshot of every scene's finished board, for checking layout without rendering the video. */
export async function snapshotPart(b, server, dir) {
  const page = await openPart(b, server, dir);
  const scenes = await page.evaluate(() => window.TL.scenes);
  const problems = [];
  mkdirSync(join(dir, 'check'), { recursive: true });
  for (const s of scenes) {
    await page.evaluate((t) => window.seek(t), s.t1 - 0.01);
    // Anything drawn outside the board (below the stage or past the right edge) would be cut off in the video.
    const over = await page.evaluate((id) => {
      const stage = document.querySelector('main').getBoundingClientRect();
      return [...document.querySelectorAll(`#${id} .blk`)].filter((e) => {
        const r = e.getBoundingClientRect();
        const spill = [...e.querySelectorAll('.katex-display, .opts, .tbl, svg')].some((c) => c.scrollWidth > e.clientWidth + 2);
        return r.bottom > stage.bottom + 2 || r.right > 1920 - 40 || r.left < 40 || spill || e.scrollWidth > e.clientWidth + 2;
      }).map((e) => e.id);
    }, s.id);
    if (over.length) problems.push(`${relative(ROOT, dir)} ${s.id}: off the board: ${over.join(', ')}`);
    // Anything held for a reveal must still be invisible just before its cue (a finished board cannot show this).
    const early = await page.evaluate((id) => {
      const out = [];
      for (const o of window.TL.ops.filter((x) => x.op === 'show' && document.getElementById(id).contains(document.getElementById(x.id)))) {
        window.seek(o.t - 0.05);
        const el = document.getElementById(o.id);
        const shown = [el, ...el.querySelectorAll('.d, .f')].filter((e) => e.matches('.d, .f') && e.getBoundingClientRect().width > 0)
          .some((e) => parseFloat(getComputedStyle(e).opacity) > 0.05 && (!e.style.strokeDashoffset || parseFloat(e.style.strokeDashoffset) < 1));
        if (shown) out.push(o.id);
      }
      return out;
    }, s.id);
    if (early.length) problems.push(`${relative(ROOT, dir)} ${s.id}: visible before its reveal cue: ${early.join(', ')}`);
    await page.evaluate((t) => window.seek(t), s.t1 - 0.01);
    await page.screenshot({ path: join(dir, 'check', `${s.id}.jpg`), type: 'jpeg', quality: 80 });
  }
  await page.close();
  // One picture of every board (3 per row) so a whole part can be reviewed at a glance: out/.../check/sheet.jpg.
  const inputs = scenes.flatMap((s) => ['-i', join(dir, 'check', `${s.id}.jpg`)]);
  const layout = scenes.map((_, i) => `${(i % 3) * 1920}_${Math.floor(i / 3) * 1080}`).join('|');
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...inputs, '-filter_complex',
    scenes.length > 1 ? `xstack=inputs=${scenes.length}:layout=${layout}:fill=black,scale=2400:-1` : 'scale=2400:-1',
    join(dir, 'check', 'sheet.jpg')]);
  return problems;
}
