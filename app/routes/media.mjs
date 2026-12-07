import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { liveFeedAsync } from '../../engine/ai/live.mjs';
import { send, serveFile } from '../http.mjs';

const fileExists = (file) => access(file).then(() => true, () => false);
const PUBLIC_FILE = /^\/(manifest\.webmanifest|favicon\.svg|css\/[\w.-]+\.css|icons\/[\w.-]+\.(?:png|svg))$/;
const FONT = /^\/fonts\/(host-grotesk|jetbrains-mono)-(latin|latin-ext)-([4-7]00)\.woff2$/;
const APP_FILE = /^\/(js\/[\w.-]+\.js)$/;
const ASSET_FILE = /^\/(engine\/(?:runtime\.js|style\.css)|node_modules\/(?:katex\/dist|@fontsource\/(?:inter|caveat)|three\/build|perfect-freehand\/dist\/esm)\/[\w./@-]+)$/;

export function createMediaRoutes({ config, jobs }) {
  const { ROOT, DATA } = config;
  const getJob = (id, res, user, msg = 'not found') => {
    const job = jobs.get(id);
    if (jobs.canAccess(user, job)) return job;
    send(res, 404, { error: msg });
    return null;
  };

  async function publicRoute(req, res, url) {
    const pub = PUBLIC_FILE.exec(url.pathname);
    if (pub) { await serveFile(req, res, join(ROOT, 'app', 'public', pub[1])); return true; }
    const font = FONT.exec(url.pathname);
    if (font) {
      await serveFile(req, res, join(ROOT, 'node_modules', '@fontsource', font[1], 'files', `${font[1]}-${font[2]}-${font[3]}-normal.woff2`), { cacheControl: 'public, max-age=604800, immutable' });
      return true;
    }
    return false;
  }

  async function route(req, res, url, user) {
    const p = url.pathname;
    if (p === '/') { await serveFile(req, res, join(ROOT, 'app', 'public', 'index.html'), { cacheControl: 'no-store' }); return true; }
    const app = APP_FILE.exec(p);
    if (app) { await serveFile(req, res, join(ROOT, 'app', 'public', app[1]), { cacheControl: 'no-cache' }); return true; }
    const asset = ASSET_FILE.exec(p);
    if (asset && !p.includes('..')) {
      await serveFile(req, res, join(ROOT, asset[1]), { cacheControl: asset[1].startsWith('node_modules/') ? 'public, max-age=604800, immutable' : 'no-cache' });
      return true;
    }

    const cv = /^\/api\/jobs\/([a-f0-9]{12})\/cover\.jpg$/.exec(p);
    if (cv) {
      const job = getJob(cv[1], res, user, 'no file');
      if (!job) return true;
      if (!job.file) { send(res, 404, { error: 'no file' }); return true; }
      const dir = join(DATA, 'jobs', job.id), cover = join(dir, 'cover.jpg');
      if (!(await fileExists(cover))) await jobs.makeCover(join(dir, job.file), cover);
      await serveFile(req, res, cover, { maxAge: 86400 });
      return true;
    }

    const th = /^\/lesson\/([a-f0-9]{12})\/([a-z0-9-]+)\/thumb\/(s\d+)\.jpg$/.exec(p);
    if (th) {
      if (!getJob(th[1], res, user)) return true;
      const dir = jobs.partDir(th[1], th[2]), full = join(dir, 'check', `${th[3]}.jpg`), small = join(dir, 'check', `thumb-${th[3]}.jpg`);
      if (!(await fileExists(full))) { send(res, 404, { error: 'not found' }); return true; }
      if (!(await fileExists(small))) await jobs.runCmd('ffmpeg', ['-v', 'error', '-y', '-i', full, '-vf', 'scale=480:-2', '-q:v', '5', small]);
      await serveFile(req, res, (await fileExists(small)) ? small : full, { maxAge: 86400 });
      return true;
    }

    const bp = /^\/lesson\/([a-f0-9]{12})\/([a-z0-9-]+)\/board\/(s\d+)\.jpg$/.exec(p);
    if (bp) {
      if (!getJob(bp[1], res, user)) return true;
      await serveFile(req, res, join(jobs.partDir(bp[1], bp[2]), 'check', `${bp[3]}.jpg`), { maxAge: 3600 });
      return true;
    }

    const lv = /^\/lesson\/([a-f0-9]{12})\/([a-z0-9-]+)\/(live|live\.json|live\.events|seg\/(\d+)\.m4a)$/.exec(p);
    if (lv) {
      const job = getJob(lv[1], res, user, 'no such lesson');
      if (!job) return true;
      const dir = jobs.partDir(lv[1], lv[2]);
      if (lv[3] === 'live') { await serveFile(req, res, join(dir, 'live.html'), { cacheControl: 'no-store' }); return true; }
      if (lv[3] === 'live.events') {
        if (!job.lessons?.[lv[2]]) { send(res, 404, { error: 'no such lesson' }); return true; }
        const last = Number(req.headers['last-event-id']);
        const from = Number.isInteger(last) && last >= 0 ? last + 1 : Math.max(0, Number(url.searchParams.get('from')) || 0);
        if (!jobs.watchLive(req, res, job, lv[2], from)) send(res, 404, { error: 'not found' });
        return true;
      }
      if (lv[3] === 'live.json') {
        const feed = await liveFeedAsync(dir, Number(url.searchParams.get('from')) || 0);
        send(res, feed ? 200 : 404, feed || { error: 'not found' });
        return true;
      }
      await serveFile(req, res, join(dir, 'seg', `${lv[4]}.m4a`));
      return true;
    }

    const l = /^\/lesson\/([a-f0-9]{12})\/([a-z0-9-]+)\/(index\.html|audio\.m4a|audio\.wav)?$/.exec(p);
    if (l) {
      if (!getJob(l[1], res, user)) return true;
      await serveFile(req, res, join(jobs.partDir(l[1], l[2]), l[3] || 'index.html'), !l[3] || l[3] === 'index.html' ? { cacheControl: 'no-store' } : {});
      return true;
    }

    const f = /^\/files\/([a-f0-9]{12})\/([a-z0-9-]+)\/(video\.mp4|subs\.srt)$/.exec(p);
    if (f) {
      if (!getJob(f[1], res, user)) return true;
      await serveFile(req, res, join(jobs.partDir(f[1], f[2]), f[3]));
      return true;
    }

    return false;
  }

  return { publicRoute, route };
}
