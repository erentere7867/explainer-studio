// node engine/plan/gallery.mjs: draws every component's catalogue example, fully revealed, into out/gallery.jpg, to
// review a new or changed component at a glance.
import { writeFileSync } from 'node:fs';
import { COMPONENTS, composeFigure } from './components.mjs';
import { ROOT, browser, serve } from '../render.mjs';
let html = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/node_modules/@fontsource/inter/400.css"><link rel="stylesheet" href="/node_modules/@fontsource/inter/700.css"><link rel="stylesheet" href="/engine/style.css">
<style>html,body{height:auto;overflow:visible;width:1920px} .grid{display:grid;grid-template-columns:1fr 1fr;gap:30px;padding:30px} .cell{border:1px solid var(--line);padding:16px} .cell h3{margin:0 0 8px;color:var(--cyan);font-size:26px}</style></head><body><div class="grid">`;
for (const [name, c] of Object.entries(COMPONENTS)) {
  const f = composeFigure([{ component: name, id: 'x', params: c.example }], new Set());
  const s = Math.min(1.2, 880 / f.w, 520 / f.h);
  html += `<div class="cell"><h3>${name}</h3><svg class="svg" viewBox="0 0 ${f.w} ${f.h}" style="width:${f.w * s}px;max-height:none">${f.inner}</svg></div>`;
}
writeFileSync(`${ROOT}/out/gallery.html`, html + '</div></body></html>');
const server = await serve(), b = await browser(), page = await b.newPage({ viewport: { width: 1920, height: 1080 } });
await page.goto(`http://127.0.0.1:${server.address().port}/out/gallery.html`);
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: `${ROOT}/out/gallery.jpg`, type: 'jpeg', quality: 85, fullPage: true });
await b.close(); server.close();
console.log('out/gallery.jpg');
