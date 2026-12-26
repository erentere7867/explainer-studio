// The room lesson code runs in: a browser page that can load the stage's own files and nothing else. It runs the code, looks
// for what a student could not read, and takes pictures.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { chromium } from 'playwright';
import { layOut } from './timeline.mjs';
import { guessed } from './voice.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url)), ORIGIN = 'http://stage.invalid', STUCK = 30e3;
const MIME = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
const OPEN = /^\/(?:engine\/stage\/[\w.-]+|engine\/shared\/[\w.-]+|node_modules\/(?:katex\/dist|@fontsource\/(?:inter|caveat|jetbrains-mono))\/[\w./-]+)$/;
export const FONT_CSS = ['katex/dist/katex.min.css', ...['inter/400', 'inter/600', 'inter/700', 'caveat/600', 'caveat/400', 'jetbrains-mono/400', 'jetbrains-mono/700'].map((f) => `@fontsource/${f}.css`)];
const FACES = ['400 1em Inter', '600 1em Inter', '700 1em Inter', '400 1em Caveat', '600 1em Caveat', '400 1em "JetBrains Mono"', '700 1em "JetBrains Mono"', '1em KaTeX_Main', 'bold 1em KaTeX_Main', 'italic 1em KaTeX_Math', 'italic 1em KaTeX_Main', 'bold italic 1em KaTeX_Math', '1em KaTeX_AMS', '1em KaTeX_Caligraphic', '1em KaTeX_Fraktur', '1em KaTeX_SansSerif', '1em KaTeX_Script', '1em KaTeX_Typewriter', '1em KaTeX_Size1', '1em KaTeX_Size2', '1em KaTeX_Size3', '1em KaTeX_Size4'];
const PAGE = `<!doctype html><meta charset="utf-8">${FONT_CSS.map((f) => `<link rel="stylesheet" href="/node_modules/${f}">`).join('')}
<style>body{margin:0;background:#000;color:#f2f2ee}.sheet{position:absolute;left:0;top:0;display:grid;gap:8px;background:#3a3a38;padding:8px;font:600 19px Inter}.sheet figure{margin:0;background:#000}.sheet figcaption{background:#d8d8d2;color:#111;padding:3px 10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.sheet svg{display:block;width:100%;aspect-ratio:16/9}</style>
<script src="/node_modules/katex/dist/katex.min.js"></script><script src="/node_modules/katex/dist/contrib/mhchem.min.js"></script>
<script type="module">import '/engine/stage/author.js'; import '/engine/stage/kit.js'; import { inspect, sheet } from '/engine/stage/inspect.js'; Object.assign(window, { inspect, sheet });
await Promise.all(${JSON.stringify(FACES)}.map((f) => document.fonts.load(f))); window.ready = true;</script>`;

let browser = null;
/** Which browser to start: the one that is named, Playwright's own, or, when that was cleaned away, the Chrome on this machine. */
export const browserOptions = () => (process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' });
const launch = () => (browser ||= chromium.launch(browserOptions()).catch((e) => { browser = null; throw e; }));

async function newPage() {
  const context = await (await launch()).newContext({ viewport: { width: 1920, height: 1080 } }), page = await context.newPage();
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url()), path = normalize(decodeURIComponent(url.pathname));
    if (url.origin === ORIGIN && path === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
    const file = join(ROOT, path);
    if (url.origin !== ORIGIN || !OPEN.test(path) || !existsSync(file)) return route.abort();
    return route.fulfill({ contentType: MIME[extname(file)] || 'application/octet-stream', body: await readFile(file) });
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => window.ready, null, { timeout: STUCK });
  return page;
}

/** What cannot be read as JavaScript at all, with its line, which the page does not say. */
function unreadable({ name, code }) {
  try { new Script(`(function (kept) { 'use strict'; {\n${code}\n}})`, { filename: name }); return []; } catch (e) { return [{ file: name, line: Number(/:(\d+)\n/.exec(e.stack)?.[1]) - 1 || null, message: e.message }]; }
}

/** One lesson's page. Close it when the lesson is done. */
export async function openStudio() {
  let page = await newPage(), loaded = null, queue = Promise.resolve();
  /** One thing at a time: the page has one stage. */
  const turn = (work) => { const mine = queue.then(work); queue = mine.catch(() => {}); return mine; };
  /** The lesson goes over to the page once, not with every picture of it. */
  const load = async (lesson) => { if (loaded !== lesson) { await page.evaluate((l) => { window.lesson = JSON.parse(l); }, JSON.stringify(lesson)); loaded = lesson; } };
  /** Lesson code that never ends takes its page with it, not the lesson. */
  const guarded = async (work) => {
    let timer;
    try { return await Promise.race([work(page), new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error('the code did not finish: is there a loop without an end?'), { stuck: true })), STUCK); })]); }
    catch (e) { if (e.stuck) { await page.context().close().catch(() => {}); page = await newPage(); loaded = null; } throw e; } finally { clearTimeout(timer); }
  };
  return {
    /** Runs the files ([{ name, code }]) in order. Resolves with { errors: [{ file, line, by, message }], raw, lesson }: the lesson (its
     *  timing guessed) as far as it could be made, or without one when nothing could. */
    run: (files, { title = '' } = {}) => turn(async () => {
      const bad = files.flatMap(unreadable), broken = (name) => bad.some((e) => e.file === name);
      if (broken('shared.js')) return { errors: bad };
      let raw;
      try { raw = JSON.parse(await guarded((p) => p.evaluate((f) => JSON.stringify(window.record(f)), files.map((f) => (broken(f.name) ? { ...f, code: '' } : f))))); } catch (e) { return { errors: [{ file: files.at(-1).name, line: null, message: e.message.split('\n')[0] }] }; }
      return { errors: [...bad, ...raw.errors.filter((e) => !broken(e.file))], raw, lesson: layOut(raw, guessed(raw.says.map((s) => s.text)), { title }) };
    }),
    /** What is wrong with it for the eye (inspect.js): { problems, remarks }. */
    inspect: (lesson) => turn(async () => { await load(lesson); return page.evaluate(() => window.inspect(window.lesson)); }),
    /** Pictures of these moments ([{ t, label }]) as JPEGs, `across` in a row. */
    pictures: (lesson, moments, { across = 3, down = 2, width = 1900 } = {}) => turn(async () => {
      const out = [];
      await load(lesson);
      for (let i = 0; i < moments.length; i += across * down) {
        const box = await page.evaluate(([m, n, w]) => window.sheet(window.lesson, m, n, w), [moments.slice(i, i + across * down), Math.min(across, moments.length - i), width]);
        out.push(await page.screenshot({ type: 'jpeg', quality: 80, clip: { x: 0, y: 0, ...box }, fullPage: true }));
      }
      await page.evaluate(() => document.querySelector('.sheet')?.remove());
      return out;
    }),
    close: () => page.context().close().catch(() => {}),
  };
}
export const closeBrowser = async () => { const b = await browser?.catch(() => null); browser = null; await b?.close(); };
