// HTTP server wiring: SQLite stores, auth, routes, background maintenance, and graceful shutdown.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { PYTHON_IMAGE, closePythonPool } from '../engine/ai/python.mjs';
import { pruneTtsCache } from '../engine/tts.mjs';
import { createAuth } from './auth.mjs';
import { createBilling } from './billing.mjs';
import { createPaddle } from './billing-paddle.mjs';
import { createRevenueCat } from './billing-revenuecat.mjs';
import { loadConfig } from './config.mjs';
import { openAppDb } from './db.mjs';
import { accountSummary } from './entitlements.mjs';
import { securityHeaders, send, serveFile } from './http.mjs';
import { createJobManager } from './jobs.mjs';
import { openLedger } from './ledger.mjs';
import { createMailer } from './mail.mjs';
import { openMemory } from './memory.mjs';
import { openPush } from './push.mjs';
import { openReminders } from './reminders.mjs';
import { createAccountRoutes } from './routes/account.mjs';
import { createAgentRoutes } from './routes/agent.mjs';
import { createAuthRoutes } from './routes/auth.mjs';
import { createJobsRoutes } from './routes/jobs.mjs';
import { createLearning } from './routes/learning.mjs';
import { createLessonsRoutes } from './routes/lessons.mjs';
import { createMediaRoutes } from './routes/media.mjs';
import { createMemoryRoutes } from './routes/memory.mjs';
import { createReminderRoutes } from './routes/reminders.mjs';
import { createTutorRoutes } from './routes/tutor.mjs';
import { createSseHub } from './sse.mjs';
import { openThreads } from './threads.mjs';

const config = loadConfig();
const mailer = createMailer({ mode: config.MAIL, dataDir: config.DATA, from: config.MAIL_FROM });
if (config.PUBLIC_URL.startsWith('https://') && !mailer.real) { console.error('A public server needs a mail sender for sign-in codes: set APP_MAIL.'); process.exit(2); }

process.env.EXPLAINER_PYTHON_SANDBOX ||= '1';
if (process.env.EXPLAINER_PYTHON_SANDBOX === 'docker') {
  try { execFileSync('docker', ['image', 'inspect', PYTHON_IMAGE], { stdio: 'ignore' }); }
  catch { console.error(`The Python sandbox image ${PYTHON_IMAGE} is missing: docker build -t ${PYTHON_IMAGE} services/python-sandbox`); process.exit(2); }
}

mkdirSync(join(config.DATA, 'jobs'), { recursive: true });
mkdirSync(join(config.DATA, 'lessons'), { recursive: true });

const appDb = openAppDb(join(config.DATA, 'app.sqlite'), { dailyUsdCap: config.DAILY_USD_CAP });
const ledger = openLedger(appDb.db);
const auth = createAuth({ db: appDb, ownerEmail: config.OWNER_EMAIL, mailer, publicUrl: config.PUBLIC_URL, trustProxy: config.TRUST_PROXY,
  clientIds: { google: config.GOOGLE_CLIENT_IDS, apple: config.APPLE_CLIENT_IDS }, googleIosClientId: config.GOOGLE_IOS_CLIENT_ID });
appDb.migrateLegacy({ dataDir: config.DATA });

const sse = createSseHub(), memory = openMemory(appDb.db), push = openPush(appDb.db);
const billing = createBilling({ db: appDb,
  adapters: { ...(config.PADDLE && { paddle: createPaddle(config.PADDLE) }), ...(config.REVENUECAT && { revenuecat: createRevenueCat(config.REVENUECAT) }) },
  onChange: (u) => sse.pushToUser(u.id, 'status', { account: accountSummary(appDb, u, { checkout: billing.web, storeKeys: config.REVENUECAT_KEYS }) }) });
// A reminder goes to the student's open pages and, as a notification, to their devices.
const reminders = openReminders(appDb.db, { deliver: (uid, r) => {
  sse.pushToUser(uid, 'reminder', r);
  push.notify(uid, { title: 'Study reminder', body: r.text, url: r.courseId ? `/#/c/${r.courseId}` : '/', tag: `reminder-${r.id}` })
    .catch((e) => console.error(`reminder ${r.id}: notification not sent: ${e.message}`));
} });
reminders.start();
const jobs = createJobManager({ config, db: appDb, ledger, sse, memory });
const learning = createLearning({ data: config.DATA, user: 'owner', jobs: jobs.map, context: jobs.tutorContext, llm: config.QUIZ_MODEL, db: appDb, memory, resolveUser: (req) => auth.userOf(req)?.id || null });
jobs.setLearning(learning);

const runDiskCleanup = () => {
  const freed = pruneTtsCache(config.TTS_CACHE_DAYS, config.TTS_CACHE_MB * 1e6);
  if (freed) console.log(`narration cache: ${(freed / 1e6).toFixed(0)} MB of old clips deleted`);
  jobs.pruneOrphans().then((n) => { if (n) console.log(`orphaned outputs: ${n} removed`); }).catch(() => {});
};
runDiskCleanup();
const cleanupTimer = setInterval(runDiskCleanup, 6 * 3600e3);
cleanupTimer.unref();
const sessionTimer = setInterval(() => { try { appDb.pruneSessions(); } catch {} appDb.checkpoint(); }, 3600e3);
sessionTimer.unref();

const handleAuth = createAuthRoutes({ auth });
const handleMedia = createMediaRoutes({ config, jobs });
const authedHandlers = [
  createAccountRoutes({ db: appDb, jobs, auth, billing, storeKeys: config.REVENUECAT_KEYS }),
  createMemoryRoutes({ memory, jobs, learning }),
  createAgentRoutes({ config, db: appDb, ledger, jobs, learning, memory, reminders, threads: openThreads(appDb.db) }),
  createReminderRoutes({ reminders, push }),
  async (req, res, url, user) => ((url.pathname.startsWith('/api/review') || url.pathname.startsWith('/api/practice') || url.pathname.startsWith('/api/learning/')) ? (await learning.route(req, res, url, user), true) : false),
  createJobsRoutes({ config, db: appDb, ledger, sse, jobs, learning, memory }),
  createLessonsRoutes({ config, db: appDb, jobs, learning }),
  createTutorRoutes({ config, db: appDb, jobs, learning, memory }),
  handleMedia.route,
];

const server = createServer(async (req, res) => {
  try {
    securityHeaders(req, res);
    const url = new URL(req.url, 'http://local');
    if (await handleMedia.publicRoute(req, res, url) || await handleAuth(req, res, url) || await billing.route(req, res, url)) return;
    const user = auth.userOf(req);
    if (!user) {
      if (url.pathname === '/' && req.method === 'GET') return serveFile(req, res, join(config.ROOT, 'app', 'public', 'signin.html'));
      return send(res, 401, { error: 'sign in first' });
    }
    for (const h of authedHandlers) if (await h(req, res, url, user)) return;
    send(res, 404, { error: 'not found' });
  } catch (e) {
    if (req.aborted || res.destroyed || res.writableEnded) return;
    const status = e?.status || 500;
    if (status >= 500) console.error(e);
    if (res.headersSent) res.destroy();
    else send(res, status, { error: e?.message || 'internal error' });
  }
});
server.keepAliveTimeout = 65e3; server.headersTimeout = 66e3; server.requestTimeout = 300e3;

const freePort = (from, host) => new Promise((ok) => {
  const s = netServer().once('error', () => ok(freePort(from + 1, host))).once('listening', () => s.close(() => ok(from)));
  s.listen(from, host);
});

let shutDown = false;
async function shutdown() {
  if (shutDown) return;
  shutDown = true;
  clearInterval(cleanupTimer);
  clearInterval(sessionTimer);
  jobs.shutdown();
  reminders.stop();
  try { server.close(); } catch {}
  const forceExit = setTimeout(() => process.exit(0), 1500);
  forceExit.unref?.();
  await Promise.allSettled([closePythonPool(), jobs.closeAsync()]);
  try { appDb.close(); } catch {}
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

const listenPort = process.env.PORT === undefined ? await freePort(config.PORT, config.HOST) : config.PORT;
server.listen(listenPort, config.HOST, () => {
  const addr = server.address(), actualPort = typeof addr === 'object' && addr ? addr.port : listenPort;
  const ips = Object.values(networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address);
  console.log(`Explainer Studio on port ${actualPort}: ${ips.map((ip) => `http://${ip}:${actualPort}`).join('  ') || `http://localhost:${actualPort}`}`);
  console.log(`models: ${config.SOLVER_MODEL} (solve), ${config.PLANNER_MODEL} (write), ${config.EXTRACT_MODEL} (list questions), ${config.NARRATOR} (narrate)`);
});
jobs.backfillBoards().catch((e) => console.error(`backfillBoards: ${e.message}`));
