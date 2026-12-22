// Pictures of a finished lesson's boards, for thumbnails and the study sheet, taken in a headless browser.
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { liveFeed } from './ai/live.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.json': 'application/json' };

/**
 * The static server a headless browser opens lesson pages from: the lessons under `out` at /out, and the engine and
 * packages they load. Nothing else is served (the checkout holds .env).
 */
export function serve(out, port = 0) {
  const roots = { out, engine: join(ROOT, 'engine'), node_modules: join(ROOT, 'node_modules') };
  const server = createServer((req, res) => {
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { return res.writeHead(400).end(); }
    const [, top = '', ...rest] = pathname.split('/'), base = Object.hasOwn(roots, top) ? roots[top] : null;
    const path = base && resolve(base, rest.join('/')), rel = base && relative(base, path);
    if (!rel || rel.startsWith('..') || isAbsolute(rel) || !existsSync(path) || statSync(path).isDirectory()) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': TYPES[extname(path)] || 'application/octet-stream' });
    createReadStream(path).pipe(res);
  });
  server.pageOf = (dir) => `http://127.0.0.1:${server.address().port}/out/${relative(out, dir)}/live.html`;
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok(server)));
}

const shortName = (dir) => dir.split(/[\\/]/).slice(-2).join('/');

async function browser() {
  const { chromium } = createRequire(import.meta.url)('playwright');
  return chromium.launch({ ...(process.env.CHROMIUM_PATH && { executablePath: process.env.CHROMIUM_PATH }),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
}

async function openPart(b, server, dir) {
  const page = await b.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
  page.setDefaultTimeout(180e3);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(server.pageOf(dir));
  await page.evaluate(() => window.ready);
  for (const seg of liveFeed(dir).segments) await page.evaluate((s) => window.addSegment(s), seg);
  if (errors.length) throw new Error(`${dir}: page errors:\n${errors.join('\n')}`);
  return page;
}

async function snapshotPart(b, server, dir) {
  const page = await openPart(b, server, dir), scenes = await page.evaluate(() => window.TL.scenes), problems = [];
  mkdirSync(join(dir, 'check'), { recursive: true });
  for (const s of scenes) {
    await page.evaluate((t) => window.seek(t), s.t1 - 0.01);
    const over = await page.evaluate((id) => {
      const stage = document.querySelector('main').getBoundingClientRect();
      return [...document.querySelectorAll(`#${id} .blk`)].filter((e) => {
        const r = e.getBoundingClientRect();
        return r.bottom > stage.bottom + 2 || r.right > 1880 || r.left < 40 || e.scrollWidth > e.clientWidth + 2
          || [...e.querySelectorAll('.katex-display, .opts, .tbl, svg')].some((c) => c.scrollWidth > e.clientWidth + 2);
      }).map((e) => e.id);
    }, s.id);
    if (over.length) problems.push(`${shortName(dir)} ${s.id}: off the board: ${over.join(', ')}`);
    const early = await page.evaluate((id) => {
      const out = [];
      for (const o of window.TL.ops.filter((x) => x.op === 'show' && document.getElementById(id).contains(document.getElementById(x.id)))) {
        window.seek(o.t - 0.05);
        const el = document.getElementById(o.id);
        if ([el, ...el.querySelectorAll('.d, .f')].filter((e) => e.matches('.d, .f') && e.getBoundingClientRect().width > 0)
          .some((e) => parseFloat(getComputedStyle(e).opacity) > 0.05 && (!e.style.strokeDashoffset || parseFloat(e.style.strokeDashoffset) < 1))) out.push(o.id);
      }
      return out;
    }, s.id);
    if (early.length) problems.push(`${shortName(dir)} ${s.id}: visible before its reveal cue: ${early.join(', ')}`);
    await page.evaluate((t) => window.seek(t), s.t1 - 0.01);
    await page.screenshot({ path: join(dir, 'check', `${s.id}.jpg`), type: 'jpeg', quality: 80 });
  }
  await page.close();
  return problems;
}

export function createSnapshotPool({ out, idleMs = 45000 }) {
  let srv = null, br = null, launching = null, idleTimer = null, closing = false, chain = Promise.resolve();
  const clearIdle = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } };
  const release = async () => {
    clearIdle();
    const [curBr, curSrv] = [br, srv]; br = srv = null;
    if (curBr) await curBr.close().catch(() => {});
    curSrv?.close();
  };
  const scheduleIdle = () => {
    clearIdle();
    if (!closing && idleMs > 0) { idleTimer = setTimeout(() => { chain = chain.then(release).catch(() => {}); }, idleMs); idleTimer.unref?.(); }
  };
  const ensure = () => {
    if (br?.isConnected() && srv?.listening) return Promise.resolve({ b: br, server: srv });
    return (launching ||= (async () => {
      await release();
      [srv, br] = await Promise.all([serve(out), browser()]);
      const nextBr = br; br.once('disconnected', () => { if (br === nextBr) br = null; });
      return { b: br, server: srv };
    })().finally(() => { launching = null; }));
  };
  return {
    snapshot(dir) {
      const task = chain.then(async () => {
        if (closing) return [];
        clearIdle();
        const { b, server } = await ensure();
        try { return await snapshotPart(b, server, dir); } finally { scheduleIdle(); }
      });
      chain = task.catch(() => {});
      return task;
    },
    async close() { closing = true; clearIdle(); await chain.catch(() => {}); await release(); },
  };
}
