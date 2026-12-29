// 4-layer local Playwright Chromium inspector + sandboxed stage.html verifier + cover/still capturer.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { chromium } from 'playwright';
import { browserOptions } from '../stage/studio.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.m4a': 'audio/mp4',
};

// Matches app/http.mjs CSP so we verify stage.html runs cleanly under Grademaxx's real production headers.
const APP_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; frame-src 'self'; object-src 'none'; base-uri 'self'";

function startStaticServer(rootDir) {
  const root = resolve(rootDir);
  return new Promise((ok, fail) => {
    const server = createServer((req, res) => {
      const clean = (req.url || '/').split('?')[0];
      if (clean === '/favicon.ico') { res.writeHead(204); res.end(); return; }
      if (clean === '/__sandbox-test.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': APP_CSP });
        res.end('<!doctype html><html><body style="margin:0;background:#000"><iframe id="f" sandbox="allow-scripts" src="/stage.html?embed=1" style="border:0;width:1920px;height:1080px"></iframe><script>window.__READY__=false;window.addEventListener("message",(e)=>{if(e.data?.type==="ready")window.__READY__=e.data;if(e.data?.type==="snapshot")window.__SNAP__=e.data;});</script></body></html>');
        return;
      }
      const rel = normalize(decodeURIComponent(clean)).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
      const file = join(root, rel || 'index.html');
      if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); res.end('404'); return; }
      const headers = { 'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' };
      if (rel === 'stage.html') headers['Content-Security-Policy'] = APP_CSP;
      res.writeHead(200, headers);
      res.end(readFileSync(file));
    });
    server.on('error', fail);
    server.listen(0, '127.0.0.1', () => ok({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

export async function openInspector(lessonDir, { poolSize = 4 } = {}) {
  const { server, url } = await startStaticServer(lessonDir);
  const browser = await chromium.launch({ headless: true, ...browserOptions(), args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const sheetPage = await context.newPage();
  await sheetPage.setViewportSize({ width: 1800, height: 1120 });

  // Thread-safe pool of Chromium tabs so parallel scene workers can call render_inspect concurrently.
  const freePages = [await context.newPage()];
  let createdPages = 1;
  const waiters = [];
  async function acquirePage() {
    if (freePages.length) return freePages.pop();
    if (createdPages < poolSize) { createdPages++; return context.newPage(); }
    return new Promise((ok) => waiters.push(ok));
  }
  function releasePage(p) {
    if (waiters.length) waiters.shift()(p);
    else freePages.push(p);
  }
  // Serialize sheetPage canvas stitching cleanly across concurrent workers.
  let sheetQueue = Promise.resolve();
  const runOnSheet = (fn) => { const next = sheetQueue.then(fn, fn); sheetQueue = next.catch(() => {}); return next; };

  let seq = 0;
  const cache = new Map();
  const loadedFileKey = new WeakMap();

  function sceneFileKey(scene) {
    if (!scene) return null;
    const h = createHash('sha1').update(String(scene));
    for (const rel of [join('scenes', `${scene}.js`), join('scenes', 'motifs.js'), join('scenes', 'lib.js'), join('audio', `${scene}.json`)]) {
      const p = join(lessonDir, rel);
      if (existsSync(p)) { const st = statSync(p); h.update(`|${rel}:${st.size}:${st.mtimeMs}`); }
    }
    return h.digest('hex');
  }

  function sceneFingerprint(fileKey, mode, times, panelCount) {
    if (!fileKey) return null;
    return createHash('sha1').update(`${fileKey}|${mode}|${JSON.stringify(times || null)}|${panelCount}`).digest('hex');
  }

  async function inspectOnPage(targetPage, { scene = null, times = null, mode = 'filmstrip', panelCount = 6 } = {}) {
    const fileKey = sceneFileKey(scene);
    const fp = sceneFingerprint(fileKey, mode, times, panelCount);
    if (fp && cache.has(fp)) return cache.get(fp);

    const consoleErrors = [], pageErrors = [], failedRequests = [];
    const onConsole = (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); };
    const onPageErr = (e) => pageErrors.push(e.message || String(e));
    const onReqFail = (r) => failedRequests.push(`${r.url()} (${r.failure()?.errorText || 'failed'})`);
    targetPage.on('console', onConsole); targetPage.on('pageerror', onPageErr); targetPage.on('requestfailed', onReqFail);

    try {
      const reused = Boolean(fileKey && loadedFileKey.get(targetPage) === fileKey);
      if (!reused) {
        loadedFileKey.delete(targetPage);
        const targetUrl = `${url}/index.html?headless=1${scene ? `&scene=${encodeURIComponent(scene)}` : ''}&_=${Date.now()}`;
        await targetPage.goto(targetUrl, { waitUntil: 'load', timeout: 30_000 });
        await targetPage.waitForFunction(() => window.__LESSON_READY__ === true, { timeout: 20_000 });
      } else {
        await targetPage.evaluate(() => { if (Array.isArray(window.__LESSON_WARNINGS__)) window.__LESSON_WARNINGS__.length = 0; });
      }

      const bootErr = await targetPage.evaluate(() => window.__LESSON_ERROR__ || null);
      if (bootErr) return { ok: false, report: `BOOT ERROR in ${scene || 'lesson'}:\n${bootErr}`, imageBase64: null, imagePath: null };

      const info = await targetPage.evaluate(() => ({ duration: window.__LESSON__.duration, title: window.__LESSON__.title }));
      const dur = Math.max(0.5, info.duration || 10);

      let sampleTimes = [];
      if (mode === 'motion') {
        const c = Math.max(0.2, Math.min(dur - 0.2, Number(times?.[0] ?? dur * 0.5)));
        sampleTimes = [Math.max(0, c - 0.2), c + 0.35, Math.min(dur - 0.05, c + 0.9)].map((x) => Number(x.toFixed(2)));
      } else if (mode === 'frame') {
        sampleTimes = [Number(Math.max(0, Math.min(dur - 0.05, Number(times?.[0] ?? dur * 0.5))).toFixed(2))];
      } else if (Array.isArray(times) && times.length) {
        sampleTimes = times.slice(0, 9).map((t) => Number(Math.max(0, Math.min(dur - 0.05, Number(t))).toFixed(2)));
      } else {
        const count = Math.max(3, Math.min(9, Number(panelCount) || 6));
        // Beat-synced sampling: align panels to actual spoken lines so animations are captured mid-action.
        const audioFile = scene && join(lessonDir, 'audio', `${scene}.json`);
        const linesData = audioFile && existsSync(audioFile) ? (JSON.parse(readFileSync(audioFile, 'utf8')).lines || []) : [];
        if (linesData.length >= count) {
          sampleTimes = Array.from({ length: count }, (_, i) => {
            const idx = Math.min(linesData.length - 1, Math.round((i * (linesData.length - 1)) / (count - 1)));
            const l = linesData[idx];
            return Number(Math.max(0.1, Math.min(dur - 0.15, l.t0 + l.dur * 0.55)).toFixed(2));
          });
        } else {
          const lo = Math.min(0.4, dur * 0.05), hi = Math.max(lo + 0.1, dur - 0.35);
          sampleTimes = Array.from({ length: count }, (_, i) => Number((lo + ((hi - lo) * i) / (count - 1)).toFixed(2)));
        }
      }

      // Fast full-timeline 0.5s runtime sweep (no screenshots) on every fresh load to catch crashes between sampled panels.
      if (!reused) {
        const sweepErrs = await targetPage.evaluate((totalDur) => {
          const errs = [];
          for (let s = 0; s <= totalDur; s += 0.5) {
            try { window.__LESSON__.seek(Math.min(s, totalDur)); }
            catch (e) { errs.push(`t=${s.toFixed(1)}s: ${e.message || e}`); if (errs.length >= 5) break; }
          }
          return errs;
        }, dur);
        for (const e of sweepErrs) pageErrors.push(e);
        if (fileKey && !sweepErrs.length && !pageErrors.length && !consoleErrors.length) loadedFileKey.set(targetPage, fileKey);
      }

      const frames = [];
      let totalTargets = 0;
      for (const t of sampleTimes) {
        const { caption, targetCount } = await targetPage.evaluate((sec) => {
          window.__LESSON__.seek(sec);
          return { caption: window.__LESSON__.captionAt(sec), targetCount: window.__LESSON__.auditFrame().targetCount || 0 };
        }, t);
        await targetPage.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
        const buf = await targetPage.screenshot({ type: 'jpeg', quality: mode === 'frame' ? 90 : 80, animations: 'disabled' });
        frames.push({ t, caption, b64: buf.toString('base64') });
        totalTargets = Math.max(totalTargets, targetCount);
      }
      const warnings = await targetPage.evaluate(() => window.__LESSON_WARNINGS__ || []);

      const { metrics, sheetB64 } = await runOnSheet(() => sheetPage.evaluate(async ({ framesData, modeName }) => {
        const loadImg = (b64) => new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = 'data:image/jpeg;base64,' + b64; });
        const imgs = await Promise.all(framesData.map((f) => loadImg(f.b64)));
        const probe = document.createElement('canvas'); probe.width = 64; probe.height = 36;
        const pctx = probe.getContext('2d', { willReadFrequently: true });
        const samples = imgs.map((im) => {
          pctx.drawImage(im, 0, 0, 64, 36);
          const d = pctx.getImageData(0, 0, 64, 36).data, lum = new Float32Array(64 * 36);
          let sum = 0;
          for (let i = 0; i < lum.length; i++) { lum[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]; sum += lum[i]; }
          const mean = sum / lum.length;
          let v = 0; for (let i = 0; i < lum.length; i++) v += (lum[i] - mean) ** 2;
          return { lum, std: Math.sqrt(v / lum.length) };
        });

        const blankAt = [], staticPairs = [];
        for (let i = 0; i < samples.length; i++) {
          if (samples[i].std < 2.6) blankAt.push(framesData[i].t);
          if (i > 0) {
            let diff = 0;
            for (let k = 0; k < samples[i].lum.length; k++) diff += Math.abs(samples[i].lum[k] - samples[i - 1].lum[k]);
            const meanDiff = diff / samples[i].lum.length, dt = framesData[i].t - framesData[i - 1].t;
            if (meanDiff < 0.85 && dt >= 8.0) staticPairs.push({ t0: framesData[i - 1].t, t1: framesData[i].t });
          }
        }

        const out = document.createElement('canvas'), ctx = out.getContext('2d');
        if (modeName === 'frame' || imgs.length === 1) {
          out.width = 1440; out.height = 850;
          ctx.fillStyle = '#000'; ctx.fillRect(0, 0, out.width, out.height);
          ctx.drawImage(imgs[0], 0, 0, 1440, 810);
          ctx.fillStyle = '#121211'; ctx.fillRect(0, 810, 1440, 40);
          ctx.fillStyle = '#4cb4ff'; ctx.font = '600 18px monospace'; ctx.fillText(`t = ${framesData[0].t.toFixed(2)}s`, 16, 836);
          ctx.fillStyle = '#f4f4f1'; ctx.font = '500 17px sans-serif'; ctx.fillText((framesData[0].caption || '(visual beat)').slice(0, 120), 150, 836);
        } else {
          const cols = modeName === 'motion' ? 3 : imgs.length <= 4 ? 2 : 3, rows = Math.ceil(imgs.length / cols);
          const pad = 12, labelH = 38, cellW = Math.floor((1600 - pad * (cols + 1)) / cols), cellH = Math.round(cellW * (9 / 16));
          out.width = pad + cols * (cellW + pad); out.height = pad + rows * (cellH + labelH + pad);
          ctx.fillStyle = '#070707'; ctx.fillRect(0, 0, out.width, out.height);
          imgs.forEach((im, idx) => {
            const x = pad + (idx % cols) * (cellW + pad), y = pad + Math.floor(idx / cols) * (cellH + labelH + pad);
            ctx.drawImage(im, x, y, cellW, cellH);
            ctx.strokeStyle = 'rgba(255,255,250,0.22)'; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, cellW - 1, cellH - 1);
            ctx.fillStyle = '#121211'; ctx.fillRect(x, y + cellH, cellW, labelH);
            ctx.fillStyle = '#4cb4ff'; ctx.font = '600 15px monospace'; ctx.fillText(`t=${framesData[idx].t.toFixed(1)}s`, x + 8, y + cellH + 24);
            ctx.fillStyle = '#f4f4f1'; ctx.font = '500 13px sans-serif'; ctx.fillText((framesData[idx].caption || '(visual beat)').slice(0, 52), x + 92, y + cellH + 24);
          });
        }
        return { metrics: { blankAt, staticPairs }, sheetB64: out.toDataURL('image/jpeg', 0.80).split(',')[1] };
      }, { framesData: frames, modeName: mode }));

      mkdirSync(join(lessonDir, 'inspect'), { recursive: true });
      const imagePath = join(lessonDir, 'inspect', `${String(++seq).padStart(2, '0')}-${scene || 'all'}-${mode}.jpg`);
      writeFileSync(imagePath, Buffer.from(sheetB64, 'base64'));

      const lines = [
        `Inspect [${scene || 'FULL LESSON'}] mode=${mode}, dur=${dur.toFixed(2)}s, beat-sampled=[${sampleTimes.join(', ')}]s`,
        `Runtime errors: console=${consoleErrors.length}, pageErrors=${pageErrors.length}, failedRequests=${failedRequests.length}`,
        `Interactive targets visible: ${totalTargets}`,
      ];
      if (consoleErrors.length) lines.push(`CONSOLE ERRORS:\n  - ${consoleErrors.slice(0, 8).join('\n  - ')}`);
      if (pageErrors.length) lines.push(`PAGE ERRORS:\n  - ${pageErrors.slice(0, 8).join('\n  - ')}`);
      if (failedRequests.length) lines.push(`FAILED REQUESTS:\n  - ${failedRequests.slice(0, 8).join('\n  - ')}`);
      if (warnings.length) lines.push(`TIMING / KATEX WARNINGS:\n  - ${warnings.slice(0, 10).join('\n  - ')}`);
      if (metrics.blankAt.length) lines.push(`BLANK FRAME WARNING: frames at [${metrics.blankAt.join(', ')}]s look nearly blank.`);
      if (metrics.staticPairs.length) lines.push(`STAGNATION NOTE (minimal visual change across >=8s): ${metrics.staticPairs.map((p) => `${p.t0}s..${p.t1}s`).join(', ')}`);
      lines.push('Inspect the rendered image with your own eyes for layout clarity, spacing, legibility, and visual polish.');

      const ok = !consoleErrors.length && !pageErrors.length && !failedRequests.length && !warnings.length && !metrics.blankAt.length;
      const result = { ok, report: lines.join('\n'), imageBase64: sheetB64, imagePath };
      if (fp) cache.set(fp, result);
      return result;
    } finally {
      targetPage.off('console', onConsole); targetPage.off('pageerror', onPageErr); targetPage.off('requestfailed', onReqFail);
    }
  }

  async function inspect(opts = {}) {
    const p = await acquirePage();
    try { return await inspectOnPage(p, opts); }
    finally { releasePage(p); }
  }

  /** Inspects multiple scenes concurrently (reusing cached unchanged filmstrips in 0ms). */
  async function inspectMany(sceneIds, { mode = 'filmstrip', panelCount = 6 } = {}) {
    return Promise.all(sceneIds.map((scene) => inspect({ scene, mode, panelCount })));
  }

  /** Measures bounding boxes of named SVG layers in assets/<name> in 1 shot so agents never probe SVGs via bash. */
  async function measureSvgLayers(relAssetPath) {
    try {
      const res = await runOnSheet(() => sheetPage.evaluate(async (assetUrl) => {
        const text = await fetch(assetUrl).then((r) => (r.ok ? r.text() : ''));
        if (!text) return null;
        const host = document.createElement('div');
        host.style.cssText = 'position:fixed;left:-9999px;top:0;width:1000px;height:1000px;visibility:hidden';
        host.innerHTML = text;
        document.body.appendChild(host);
        const svg = host.querySelector('svg');
        if (!svg) { host.remove(); return null; }
        const out = [];
        for (const el of svg.querySelectorAll('g[id], path[id], circle[id], rect[id], ellipse[id], polygon[id]')) {
          if (out.length >= 30) break;
          try {
            const b = el.getBBox();
            if (b.width > 0.5 || b.height > 0.5) out.push(`${el.id} (${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.width)}x${Math.round(b.height)})`);
          } catch {}
        }
        host.remove();
        return out;
      }, `${url}/${relAssetPath}`));
      return res;
    } catch { return null; }
  }

  /** Verifies bundled stage.html under real sandbox+CSP, writes cover.jpg (960x540), and captures one still per part. */
  async function verifyBundleAndStills(manifest) {
    const page = await acquirePage();
    const errors = [];
    const onConsole = (m) => { if (m.type() === 'error') errors.push(m.text()); };
    const onPageErr = (e) => errors.push(e.message || String(e));
    page.on('console', onConsole); page.on('pageerror', onPageErr);
    try {
      // 1. Verify bundled stage.html boots inside <iframe sandbox="allow-scripts"> under Grademaxx's real CSP
      await page.goto(`${url}/__sandbox-test.html`, { waitUntil: 'load', timeout: 30_000 });
      await page.waitForFunction(() => Boolean(window.__READY__), { timeout: 15_000 });
      const snapOk = await page.evaluate(async () => {
        document.getElementById('f').contentWindow.postMessage({ type: 'snapshot', id: 1 }, '*');
        for (let i = 0; i < 40; i++) { if (window.__SNAP__?.dataUrl?.startsWith('data:image/jpeg')) return true; await new Promise((r) => setTimeout(r, 50)); }
        return false;
      });
      if (!snapOk) errors.push('Sandboxed iframe snapshot() did not return a JPEG dataUrl');

      // 2. Full-timeline 0.5s crash sweep + crisp 960x540 cover.jpg and per-part study-sheet stills from bundled stage.html
      loadedFileKey.delete(page);
      await page.goto(`${url}/stage.html?headless=1&embed=1`, { waitUntil: 'load', timeout: 30_000 });
      await page.waitForFunction(() => window.__LESSON_READY__ === true, { timeout: 20_000 });
      const bundleSweep = await page.evaluate((totalDur) => {
        const errs = [];
        for (let s = 0; s <= totalDur; s += 0.5) {
          try { window.__LESSON__.seek(Math.min(s, totalDur)); }
          catch (e) { errs.push(`Bundled stage.html threw at t=${s.toFixed(1)}s: ${e.message || e}`); if (errs.length >= 6) break; }
        }
        return errs;
      }, Math.max(0.5, manifest.dur || 10));
      for (const e of bundleSweep) errors.push(e);

      const stills = [];
      let coverBuf = null, bestScore = -1;
      for (const sc of manifest.scenes) {
        const sampleT = Number((sc.t0 + sc.dur * 0.78).toFixed(2));
        await page.evaluate((t) => window.__LESSON__.seek(t), sampleT);
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
        const raw = await page.screenshot({ type: 'jpeg', quality: 84 });
        const { resizedB64, score } = await runOnSheet(() => sheetPage.evaluate(async (b64) => {
          const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = 'data:image/jpeg;base64,' + b64; });
          const c = document.createElement('canvas'); c.width = 960; c.height = 540;
          const g = c.getContext('2d', { willReadFrequently: true });
          g.drawImage(im, 0, 0, 960, 540);
          const d = g.getImageData(0, 0, 960, 540).data;
          let lit = 0; for (let k = 0; k < d.length; k += 16) if (d[k] + d[k + 1] + d[k + 2] > 60) lit++;
          return { resizedB64: c.toDataURL('image/jpeg', 0.82).split(',')[1], score: lit };
        }, raw.toString('base64')));
        stills.push(`data:image/jpeg;base64,${resizedB64}`);
        if (score > bestScore) { bestScore = score; coverBuf = Buffer.from(resizedB64, 'base64'); }
      }
      if (coverBuf) writeFileSync(join(lessonDir, 'cover.jpg'), coverBuf);
      return { ok: errors.length === 0, errors, stills };
    } finally {
      page.off('console', onConsole); page.off('pageerror', onPageErr);
      releasePage(page);
    }
  }

  async function close() {
    await browser.close().catch(() => {});
    await new Promise((r) => server.close(r));
  }

  return { inspect, inspectMany, measureSvgLayers, verifyBundleAndStills, close, url };
}
