import { createHash } from 'node:crypto';
import { watch } from 'node:fs';
import { access, readFile, readdir, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { reply, sendHtml, serveFile, warmFiles } from '../http.mjs';

const exists = (file) => access(file).then(() => true, () => false);
const PUBLIC_FILE = /^\/(manifest\.webmanifest|favicon\.svg|sw\.js|signin\.js|js\/welcome-boards\.js|css\/[\w.-]+\.css|icons\/[\w.-]+\.(?:png|svg))$/;
const FONT = /^\/fonts\/(host-grotesk)-(latin|latin-ext)-([4-7]00)\.woff2$/;
const APP_FILE = /^\/(js\/[\w.-]+\.js)$/;
const ASSET_FILE = /^\/node_modules\/(?:katex\/dist|@fontsource\/(?:inter|caveat|jetbrains-mono)|perfect-freehand\/dist\/esm)\/[\w./@-]+$/;
const ENGINE = ['stage/player.js', 'stage/timeline.mjs', 'stage/space.mjs', 'shared/pen.mjs', 'shared/text.mjs'].map((f) => `/engine/${f}`); // the engine's modules that the app runs too
const PEN = '/node_modules/perfect-freehand/dist/esm/index.mjs';

export function createMediaRoutes({ config, jobs, auth }) {
  const { ROOT, DATA } = config;

  // The app ships as plain ES modules under content-versioned URLs: the import map lists every module, and what the first
  // page is made of (all that main.js imports, one through the other) is asked for at once instead of file after file.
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
    if (watchOk && known?.v && file.startsWith(PUBLIC)) return known.v;
    const st = await stat(file);
    if (known?.mtimeMs === st.mtimeMs && known.size === st.size) return known.v;
    const v = createHash('sha256').update(await readFile(file)).digest('hex').slice(0, 10);
    versions.set(file, { mtimeMs: st.mtimeMs, size: st.size, v });
    return v;
  };
  const fileOf = (path) => join(/^\/(engine|node_modules)\//.test(path) ? ROOT : PUBLIC, path), versioned = async (path) => `${path}?v=${await versionOf(fileOf(path))}`;
  /** The modules this one needs before it runs, and theirs. */
  async function needs(path, seen = new Set()) {
    if (seen.has(path)) return seen;
    seen.add(path);
    for (const [, to] of (await readFile(fileOf(path), 'utf8')).matchAll(/^(?:import|export)\s[^'"]*?from '([./][^']+)'/gm)) await needs(new URL(to, `http://x${path}`).pathname, seen);
    return seen;
  }
  const buildShell = async () => {
    const modules = (await readdir(join(PUBLIC, 'js'))).filter((f) => f.endsWith('.js')).sort().map((f) => `/js/${f}`);
    const map = Object.fromEntries(await Promise.all([...modules, ...ENGINE, PEN].map(async (m) => [m, await versioned(m)])));
    const head = [`<script type="importmap">${JSON.stringify({ imports: map })}</script>`,
      ...[...await needs('/js/main.js')].map((m) => `<link rel="modulepreload" href="${map[m]}">`)].join('\n');
    const page = await readFile(join(PUBLIC, 'index.html'), 'utf8'), named = /(?<=(?:href|src)=")\/(?:js|css|node_modules)\/[^"]+/g;
    const at = Object.fromEntries(await Promise.all(page.match(named).map(async (f) => [f, await versioned(f)])));
    return page.replace(named, (f) => at[f]).replace('</head>', `${head}\n</head>`);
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
    ...['katex/dist/katex.min.js', 'katex/dist/contrib/mhchem.min.js', 'katex/dist/katex.min.css', 'perfect-freehand/dist/esm/index.mjs']
      .map((f) => join(ROOT, 'node_modules', f)),
    ...ENGINE.map((f) => join(ROOT, f)),
  ])).catch(() => {});

  // Avoid a redundant stat(file) when the cached version already matches (watch invalidates on change).
  const appCache = async (url, file) => {
    const reqV = url.searchParams.get('v');
    if (reqV && watchOk && file.startsWith(PUBLIC) && versions.get(file)?.v === reqV) return 'public, max-age=31536000, immutable';
    return reqV && reqV === await versionOf(file) ? 'public, max-age=31536000, immutable' : 'no-cache';
  };

  async function publicRoute(req, res, url) {
    const legal = /^\/(terms|privacy|refunds)$/.exec(url.pathname);
    if (legal && req.method === 'GET') {
      const page = await readFile(join(PUBLIC, `${legal[1]}.html`), 'utf8'), to = config.CONTACT_EMAIL;
      sendHtml(res, 200, page.replaceAll('{{contact}}', to ? `<a href="mailto:${to}">${to}</a>` : 'us'), { 'Cache-Control': 'no-cache' });
      return true;
    }
    const pub = PUBLIC_FILE.exec(url.pathname);
    if (pub) {
      const file = join(PUBLIC, pub[1]);
      // The service worker is checked on every visit, so a deploy reaches it at once.
      await serveFile(req, res, file, /^(css|js)\//.test(pub[1]) ? { cacheControl: await appCache(url, file) } : pub[1] === 'sw.js' ? { cacheControl: 'no-cache' } : {});
      return true;
    }
    const font = FONT.exec(url.pathname);
    if (font) { await serveFile(req, res, join(ROOT, 'node_modules', '@fontsource', font[1], 'files', `${font[1]}-${font[2]}-${font[3]}-normal.woff2`), { cacheControl: 'public, max-age=604800, immutable' }); return true; }
    return false;
  }

  async function route(req, res, url, user) {
    const p = url.pathname;
    // X-Shell tells sw.js this is the app and not the sign-in page, which has the same address.
    if (p === '/') { auth.tellPage(req, res, user); sendHtml(res, 200, await appShell(), { 'Cache-Control': 'no-store', 'X-Shell': '1' }); return true; }
    const app = APP_FILE.exec(p);
    if (app) { const file = join(PUBLIC, app[1]); await serveFile(req, res, file, { cacheControl: await appCache(url, file) }); return true; }
    const asset = ASSET_FILE.test(p) && !p.includes('..');
    if (asset || ENGINE.includes(p)) {
      const file = join(ROOT, p);
      await serveFile(req, res, file, { cacheControl: asset ? 'public, max-age=604800, immutable' : await appCache(url, file) });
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

    return false;
  }

  return { publicRoute, route };
}
