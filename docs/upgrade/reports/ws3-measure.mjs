// The measurements in ws3-platform.md: a student's path in Chromium against a running app (sign in, upload a text
// question, open q01, start it, watch it build, then see an upload renamed elsewhere appear at home), counting requests
// while the lesson builds and how late each board reaches the player (seg.readyAt, written by app/stub-engine.mjs).
//   BASE=http://127.0.0.1:8813 PW=<password> UPLOAD=<a text file with two questions> node docs/upgrade/reports/ws3-measure.mjs
//   BOARDS (7) boards to wait for; READ_MS (0) the question stays open before "Start"; OPEN=0 starts without opening
//   it (no solving ahead); FALLBACK=404|abort refuses the streams (the polling fallback); OUT (/tmp) for screenshots.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const env = process.env, base = env.BASE || 'http://127.0.0.1:8813', label = env.LABEL || 'run', out = env.OUT || '/tmp';
const b = await chromium.launch({ ...(env.CHROMIUM_PATH && { executablePath: env.CHROMIUM_PATH }),
  // Not marked as automated: the lesson page's player only runs where navigator.webdriver is false.
  args: ['--disable-blink-features=AutomationControlled', '--autoplay-policy=no-user-gesture-required'] });
const ctx = await b.newContext({ viewport: { width: 1366, height: 1024 } });
await ctx.addInitScript(() => {
  let add = null; // each board as the live page puts it in, and how long after it was published
  Object.defineProperty(window, 'addSegment', { configurable: true, set: (f) => { add = f; }, get: () => add && ((seg) => {
    (window.__boards ||= []).push({ k: seg.k, late: Date.now() - (seg.readyAt || Date.now()), at: Date.now() });
    return add(seg);
  }) });
});
const page = await ctx.newPage();
if (env.FALLBACK) await page.route(/\/(api\/events|live\.events)/, (r) => (env.FALLBACK === '404' ? r.fulfill({ status: 404, body: '{}' }) : r.abort()));
const reqs = [];
page.on('request', (r) => reqs.push({ t: Date.now(), url: r.url().replace(base, ''), method: r.method() }));
await page.goto(`${base}/`);
await page.fill('input[name=password]', env.PW);
await page.click('button[type=submit]');
await page.click('button.start');
await page.fill('textarea', readFileSync(env.UPLOAD, 'utf8'));
await page.getByRole('button', { name: 'Read the questions' }).click();
const card = page.locator('article.card.q').first();
await card.waitFor();
const opened = Date.now();
if (env.OPEN !== '0') await card.locator('.q-text').click(); // reading it in full: the question is solved ahead
await page.waitForTimeout(Number(env.READ_MS || 0));
await card.getByRole('button', { name: /Start/ }).click();
const explain = Date.now();
let frame = null;
for (let i = 0; i < 1200 && !frame; i++) { frame = page.frames().find((f) => /\/live$/.test(f.url())); if (!frame) await page.waitForTimeout(100); }
let got = [];
for (let i = 0; i < 1200 && got.length < Number(env.BOARDS || 7); i++) { got = await frame.evaluate(() => window.__boards || []).catch(() => []); await page.waitForTimeout(100); }
const built = Date.now();
await page.screenshot({ path: `${out}/${label}-lesson.png` });
const during = reqs.filter((r) => r.t >= explain && r.t <= built), count = (re) => during.filter((r) => re.test(r.url)).length;
const result = { label, openToStartMs: explain - opened, buildSeconds: +((built - explain) / 1000).toFixed(1),
  firstBoardS: +((got[0]?.at - explain) / 1000).toFixed(1), firstLessonBoardS: +((got[1]?.at - explain) / 1000).toFixed(1),
  requests: during.length, perMinute: +(during.length / ((built - explain) / 60e3)).toFixed(1),
  polls: { 'GET /api/jobs': count(/^\/api\/jobs$/), 'live.json': count(/live\.json/) }, streams: { library: count(/\/api\/events/), lesson: count(/live\.events/) },
  boardLateMs: got.map((x) => x.late), playing: await frame.evaluate(() => window.player.state().playing) };
// The library by itself: an upload renamed by another client shows at home without a reload.
await page.evaluate(() => { location.hash = '#/'; });
await page.locator('.uploads .upload').first().waitFor();
const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
const id = (await (await fetch(`${base}/api/jobs`, { headers: { cookie } })).json()).jobs[0].id;
const renamed = Date.now(), title = `Renamed elsewhere ${renamed}`;
await fetch(`${base}/api/jobs/${id}`, { method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ title }) });
await page.getByText(title).waitFor({ timeout: 20000 });
Object.assign(result, { renameShownMs: Date.now() - renamed, renameRequests: reqs.filter((r) => r.t >= renamed).map((r) => `${r.method} ${r.url}`) });
console.log(JSON.stringify(result));
writeFileSync(`${out}/${label}.json`, JSON.stringify({ ...result, requestsLog: during }, null, 1));
await b.close();
