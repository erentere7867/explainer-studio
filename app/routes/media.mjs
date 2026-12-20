import { createHash } from 'node:crypto';
import { watch } from 'node:fs';
import { access, readFile, readdir, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { liveFeedAsync } from '../../engine/ai/live.mjs';
import { reply, send, sendHtml, serveFile, warmFiles } from '../http.mjs';

const exists = (file) => access(file).then(() => true, () => false);
const PUBLIC_FILE = /^\/(manifest\.webmanifest|favicon\.svg|sw\.js|signin\.js|css\/[\w.-]+\.css|icons\/[\w.-]+\.(?:png|svg))$/;
const FONT = /^\/fonts\/(host-grotesk)-(latin|latin-ext)-([4-7]00)\.woff2$/;
const APP_FILE = /^\/(js\/[\w.-]+\.js)$/;
const ASSET_FILE = /^\/(engine\/(?:runtime\.js|style\.css|shared\/(?:answer-check|expr|speech|units)\.mjs)|node_modules\/(?:katex\/dist|@fontsource\/(?:inter|caveat|jetbrains-mono)|three\/build|perfect-freehand\/dist\/esm)\/[\w./@-]+)$/;
const PRELOAD_CORE = ['/js/main.js', '/js/store.js', '/js/dom.js', '/js/top.js', '/js/home.js', '/js/today.js', '/js/ask.js', '/js/sheets.js'];

export function createMediaRoutes({ config, jobs }) {
  const { ROOT, DATA } = config;

  // The app ships as plain ES modules under content-versioned URLs: the import map lists every module, while
  // modulepreload fetches only the core shell so heavy lesson-only modules load on demand.
  const PUBLIC = join(ROOT, 'app', 'public'), versions = new Map();
  const inflightMedia = new Map();
  const singleflight = (key, fn) => {
    if (inflightMedia.has(key)) return inflightMedia.get(key);
    const p = Promise.resolve().then(fn).finally(() => inflightMedia.delete(key));
    inflightMedia.set(key, p);
    return p;
  };
  let shellHtml = null, shellFlight = null, watchOk = false;
  const invalidate = (rel) => {
    shellHtml = null;
    if (!rel) return versions.clear();
    const target = join(PUBLIC, rel);
    if (!versions.delete(target)) versions.clear();
  };
  try {
    watch(PUBLIC, { recursive: true }, (_ev, rel) => invalidate(rel || '')).unref?.();
    watchOk = true;
  } catch {
    try {
      for (const dir of [PUBLIC, join(PUBLIC, 'js'), join(PUBLIC, 'css')]) watch(dir, (_ev, name) => invalidate(name && dir !== PUBLIC ? join(dir.slice(PUBLIC.length + 1), name) : name || '')).unref?.();
      watchOk = true;
    } catch {}
  }

  const versionOf = async (file) => {
    const known = versions.get(file);
    if (watchOk && known?.v) return known.v;
    const st = await stat(file);
    if (known?.mtimeMs === st.mtimeMs && known.size === st.size) return known.v;
    const v = createHash('sha256').update(await readFile(file)).digest('hex').slice(0, 10);
    versions.set(file, { mtimeMs: st.mtimeMs, size: st.size, v });
    return v;
  };
  const versioned = async (path) => `${path}?v=${await versionOf(join(PUBLIC, path))}`;
  const buildShell = async () => {
    const modules = (await readdir(join(PUBLIC, 'js'))).filter((f) => f.endsWith('.js')).sort().map((f) => `/js/${f}`);
    const map = Object.fromEntries(await Promise.all(modules.map(async (m) => [m, await versioned(m)])));
    const preload = PRELOAD_CORE.map((m) => map[m]).filter(Boolean);
    const head = [`<script type="importmap">${JSON.stringify({ imports: map })}</script>`,
      ...preload.map((m) => `<link rel="modulepreload" href="${m}">`)].join('\n');
    return (await readFile(join(PUBLIC, 'index.html'), 'utf8'))
      .replace('href="/css/app.css"', `href="${await versioned('/css/app.css')}"`)
      .replace('src="/js/main.js"', `src="${map['/js/main.js']}"`)
      .replace('</head>', `${head}\n</head>`);
  };
  const appShell = async () => {
    if (watchOk && shellHtml) return shellHtml;
    if (!shellFlight) {
      shellFlight = buildShell().then((html) => { if (watchOk) shellHtml = html; return html; }).finally(() => { shellFlight = null; });
    }
    return shellFlight;
  };
  // Compress the shell's files and the lesson page's shared assets before the first visitor asks for them.
  readdir(join(PUBLIC, 'js')).then((names) => warmFiles([
    ...names.filter((f) => f.endsWith('.js')).map((f) => join(PUBLIC, 'js', f)), join(PUBLIC, 'css', 'app.css'),
    ...['katex/dist/katex.min.js', 'katex/dist/contrib/mhchem.min.js', 'katex/dist/katex.min.css', 'perfect-freehand/dist/esm/index.mjs', 'three/build/three.module.min.js']
      .map((f) => join(ROOT, 'node_modules', f)),
    join(ROOT, 'engine', 'runtime.js'), join(ROOT, 'engine', 'style.css'),
  ])).catch(() => {});

  // Avoid a redundant stat(file) when the cached version already matches (watch invalidates on change).
  const appCache = async (url, file) => {
    const reqV = url.searchParams.get('v');
    if (reqV && watchOk && versions.get(file)?.v === reqV) return 'public, max-age=31536000, immutable';
    return reqV && reqV === await versionOf(file) ? 'public, max-age=31536000, immutable' : 'no-cache';
  };

  async function publicRoute(req, res, url) {
    const pub = PUBLIC_FILE.exec(url.pathname);
    if (pub) {
      const file = join(PUBLIC, pub[1]);
      // The service worker is checked on every visit, so a deploy reaches it at once.
      await serveFile(req, res, file, pub[1].startsWith('css/') ? { cacheControl: await appCache(url, file) } : pub[1] === 'sw.js' ? { cacheControl: 'no-cache' } : {});
      return true;
    }
    const font = FONT.exec(url.pathname);
    if (font) { await serveFile(req, res, join(ROOT, 'node_modules', '@fontsource', font[1], 'files', `${font[1]}-${font[2]}-${font[3]}-normal.woff2`), { cacheControl: 'public, max-age=604800, immutable' }); return true; }
    return false;
  }

  async function route(req, res, url, user) {
    const p = url.pathname;
    if (p === '/') { sendHtml(res, 200, await appShell(), { 'Cache-Control': 'no-store' }); return true; }
    const app = APP_FILE.exec(p);
    if (app) { const file = join(PUBLIC, app[1]); await serveFile(req, res, file, { cacheControl: await appCache(url, file) }); return true; }
    const asset = ASSET_FILE.exec(p);
    if (asset && !p.includes('..')) {
      // Lessons built before three.js loaded minified still name the full build: send them the minified one.
      const path = asset[1] === 'node_modules/three/build/three.module.js' ? 'node_modules/three/build/three.module.min.js' : asset[1];
      await serveFile(req, res, join(ROOT, path), { cacheControl: asset[1].startsWith('node_modules/') ? 'public, max-age=604800, immutable' : 'no-cache' });
      return true;
    }

    const cv = /^\/api\/jobs\/([a-f0-9]{12})\/cover\.jpg$/.exec(p);
    if (cv) {
      const job = jobs.requireJob(user, cv[1], res, 'no file');
      if (!job) return true;
      if (!job.file) return reply(res, 404, { error: 'no file' });
      const dir = join(DATA, 'jobs', job.id), cover = join(dir, 'cover.jpg');
      if (!(await exists(cover))) {
        await singleflight(cover, async () => {
          if (await exists(cover)) return;
          const tmp = `${cover}.${process.pid}.${Date.now()}.tmp.jpg`;
          try { await jobs.makeCover(join(dir, job.file), tmp); if (await exists(tmp)) await rename(tmp, cover); }
          finally { await unlink(tmp).catch(() => {}); }
        });
      }
      await serveFile(req, res, cover, { maxAge: 86400 });
      return true;
    }

    const th = /^\/lesson\/([a-f0-9]{12})\/([a-z0-9-]+)\/thumb\/(s\d+)\.jpg$/.exec(p);
    if (th) {
      if (!jobs.requireJob(user, th[1], res)) return true;
      const dir = jobs.partDir(th[1], th[2]), full = join(dir, 'check', `${th[3]}.jpg`), small = join(dir, 'check', `thumb-${th[3]}.jpg`);
      if (!(await exists(full))) return reply(res, 404, { error: 'not found' });
      if (!(await exists(small))) {
        await singleflight(small, async () => {
          if (await exists(small)) return;
          const tmp = `${small}.${process.pid}.${Date.now()}.tmp.jpg`;
          try {
            await jobs.runCmd('ffmpeg', ['-v', 'error', '-y', '-i', full, '-vf', 'scale=480:-2', '-q:v', '5', tmp]);
            if (await exists(tmp)) await rename(tmp, small);
          } finally { await unlink(tmp).catch(() => {}); }
        });
      }
      await serveFile(req, res, (await exists(small)) ? small : full, { maxAge: 86400 });
      return true;
    }

    const bp = /^\/lesson\/([a-f0-9]{12})\/([a-z0-9-]+)\/board\/(s\d+)\.jpg$/.exec(p);
    if (bp) {
      if (!jobs.requireJob(user, bp[1], res)) return true;
      await serveFile(req, res, join(jobs.partDir(bp[1], bp[2]), 'check', `${bp[3]}.jpg`), { maxAge: 3600 });
      return true;
    }

    const lv = /^\/lesson\/([a-f0-9]{12})\/([a-z0-9-]+)\/(live|live\.json|live\.events|seg\/(\d+)\.m4a)$/.exec(p);
    if (lv) {
      const job = jobs.requireJob(user, lv[1], res, 'no such lesson');
      if (!job) return true;
      const dir = jobs.partDir(lv[1], lv[2]);
      if (lv[3] === 'live') { await serveFile(req, res, join(dir, 'live.html'), { cacheControl: 'no-store' }); return true; }
      if (lv[3] === 'live.events') {
        if (!job.lessons?.[lv[2]]) return reply(res, 404, { error: 'no such lesson' });
        const last = Number(req.headers['last-event-id']);
        const from = Number.isInteger(last) && last >= 0 ? last + 1 : Math.max(0, Number(url.searchParams.get('from')) || 0);
        if (!jobs.watchLive(req, res, job, lv[2], from)) send(res, 404, { error: 'not found' });
        return true;
      }
      if (lv[3] === 'live.json') {
        const feed = await liveFeedAsync(dir, Number(url.searchParams.get('from')) || 0);
        return reply(res, feed ? 200 : 404, feed || { error: 'not found' });
      }
      await serveFile(req, res, join(dir, 'seg', `${lv[4]}.m4a`));
      return true;
    }

    const l = /^\/lesson\/([a-f0-9]{12})\/([a-z0-9-]+)\/(index\.html|audio\.m4a)?$/.exec(p);
    if (l) {
      if (!jobs.requireJob(user, l[1], res)) return true;
      await serveFile(req, res, join(jobs.partDir(l[1], l[2]), l[3] || 'index.html'), !l[3] || l[3] === 'index.html' ? { cacheControl: 'no-store' } : {});
      return true;
    }

    const f = /^\/files\/([a-f0-9]{12})\/([a-z0-9-]+)\/(video\.mp4|subs\.srt)$/.exec(p);
    if (f) {
      if (!jobs.requireJob(user, f[1], res)) return true;
      await serveFile(req, res, join(jobs.partDir(f[1], f[2]), f[3]));
      return true;
    }
    return false;
  }

  return { publicRoute, route };
}
