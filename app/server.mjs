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
import { openChat } from './chat.mjs';
import { createCurriculum } from './curriculum.mjs';
import { openAppDb } from './db.mjs';
import { accountSummary, quotaCheck } from './entitlements.mjs';
import { securityHeaders, send, serveFile } from './http.mjs';
import { openIdeas } from './ideas.mjs';
import { createJobManager } from './jobs.mjs';
import { openKept } from './kept.mjs';
import { openLearner } from './learner.mjs';
import { openLessons } from './lessons.mjs';
import { openLedger } from './ledger.mjs';
import { createMailer } from './mail.mjs';
import { openMemory } from './memory.mjs';
import { createPracticeRoutes, openPractice } from './practice.mjs';
import { openNames } from './names.mjs';
import { openPush } from './push.mjs';
import { openReminders } from './reminders.mjs';
import { createAccountRoutes } from './routes/account.mjs';
import { createAgentRoutes } from './routes/agent.mjs';
import { createAuthRoutes } from './routes/auth.mjs';
import { createDevRoutes } from './routes/dev.mjs';
import { createJobsRoutes } from './routes/jobs.mjs';
import { createLessonsRoutes } from './routes/lessons.mjs';
import { createMediaRoutes } from './routes/media.mjs';
import { createReminderRoutes } from './routes/reminders.mjs';
import { createSetupRoutes } from './routes/setup.mjs';
import { createStudyRoutes } from './routes/study.mjs';
import { createSseHub } from './sse.mjs';
import { createStudy } from './study.mjs';

const config = loadConfig();
const mailer = createMailer({ mode: config.MAIL, dataDir: config.DATA, from: config.MAIL_FROM });
if (config.PUBLIC_URL.startsWith('https://') && !mailer.real) { console.error('A public server needs a mail sender for sign-in codes: set APP_MAIL.'); process.exit(2); }

process.env.EXPLAINER_PYTHON_SANDBOX ||= '1';
if (process.env.EXPLAINER_PYTHON_SANDBOX === 'docker') {
  try { execFileSync('docker', ['image', 'inspect', PYTHON_IMAGE], { stdio: 'ignore' }); }
  catch { console.error(`The Python sandbox image ${PYTHON_IMAGE} is missing: docker build -t ${PYTHON_IMAGE} services/python-sandbox`); process.exit(2); }
}

mkdirSync(config.DATA, { recursive: true });

const appDb = openAppDb(join(config.DATA, 'app.sqlite'), { dailyUsdCap: config.DAILY_USD_CAP });
const ledger = openLedger(appDb.db);
const auth = createAuth({ db: appDb, ownerEmail: config.OWNER_EMAIL, mailer, publicUrl: config.PUBLIC_URL, trustProxy: config.TRUST_PROXY,
  clientIds: { google: config.GOOGLE_CLIENT_IDS, apple: config.APPLE_CLIENT_IDS }, googleIosClientId: config.GOOGLE_IOS_CLIENT_ID });

const sse = createSseHub(), push = openPush(appDb.db, { vapid: config.VAPID, subject: config.PUSH_SUBJECT }), memory = openMemory(appDb.db), learner = openLearner(appDb.db);
if (config.PUBLIC_URL.startsWith('https://') && !config.VAPID) console.warn('warning: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are not set; push keys are stored in SQLite (generate with: npx web-push generate-vapid-keys)');
const ideas = openIdeas(appDb.db, { llm: config.AGENT_MODEL, onUsage: (u) => appDb.recordUsage(u) });
const kept = openKept(appDb.db, { llm: config.AGENT_MODEL, onUsage: (u) => appDb.recordUsage(u) }), names = openNames(appDb.db, { kept, ideas }), curriculum = createCurriculum({ kept, ideas, names, memory });
const billing = createBilling({ db: appDb, web: config.PADDLE && createPaddle(config.PADDLE), stores: config.REVENUECAT && createRevenueCat(config.REVENUECAT),
  onChange: (u) => sse.pushToUser(u.id, 'status', { account: accountSummary(appDb, u) }) });
// A reminder goes to the student's open pages and, as a notification, to their devices.
const reminders = openReminders(appDb.db, { deliver: (uid, r) => {
  sse.pushToUser(uid, 'reminder', r);
  push.notify(uid, { title: 'Study reminder', body: r.text, url: r.courseId ? `/#/c/${r.courseId}` : '/', tag: `reminder-${r.id}` })
    .catch((e) => console.error(`reminder ${r.id}: notification not sent: ${e.message}`));
} });
reminders.start();
const jobs = createJobManager({ config, db: appDb, sse, memory, ideas, stats: () => lessons.stats() });
const practice = openPractice({ db: appDb.db, llm: config.AGENT_MODEL, ideas, learner, memory, usage: (u) => appDb.recordUsage(u), allow: (user) => quotaCheck(appDb, user, 'practice'), overBudget: () => appDb.overDailyBudget(), aheadOn: () => appDb.setting('ahead') !== 'off' });
const lessons = openLessons({ db: appDb, config, ideas, learner, sse, runEngine: jobs.runEngine, aheadOn: () => appDb.setting('ahead') !== 'off', titlesFor: (uid) => { const lang = memory.languageOf(uid); return (title) => names.shown(title, lang); },
  // A student who asked for a lesson and left is told when it is there.
  onReady: (l, waiting) => { for (const uid of waiting) push.notify(uid, { title: 'Your lesson is ready', body: l.title, url: `/#/l/${l.id}`, tag: `lesson-${l.id}` }).catch((e) => console.error(`lesson ${l.id}: notification not sent: ${e.message}`)); } });
const study = createStudy({ learner, memory, ideas, names, jobs, lessons });

const runDiskCleanup = () => {
  const freed = pruneTtsCache(config.TTS_CACHE_DAYS, config.TTS_CACHE_MB * 1e6);
  if (freed) console.log(`narration cache: ${(freed / 1e6).toFixed(0)} MB of old clips deleted`);
  Promise.all([jobs.prune(), lessons.prune()]).then(([a, b]) => { const n = a + b; if (n) console.log(`orphaned outputs: ${n} removed`); }).catch(() => {});
};
runDiskCleanup();
const cleanupTimer = setInterval(runDiskCleanup, 6 * 3600e3);
cleanupTimer.unref();
const sessionTimer = setInterval(() => { try { appDb.pruneSessions(); } catch {} appDb.checkpoint(); }, 3600e3);
sessionTimer.unref();

const handleAuth = createAuthRoutes({ auth });
const handleMedia = createMediaRoutes({ config, jobs, auth });
const agent = createAgentRoutes({ config, db: appDb, ledger, jobs, lessons, memory, learner, study, ideas, names, curriculum, practice, reminders, chat: openChat(appDb.db) });
const authedHandlers = [
  createAccountRoutes({ db: appDb, jobs, auth, billing }),
  createDevRoutes({ db: appDb, jobs, auth }),
  createStudyRoutes({ db: appDb, auth, memory, study, ideas, names, curriculum, jobs, lessons }),
  createSetupRoutes({ db: appDb, auth, tutor: { llm: config.AGENT_MODEL, onUsage: (u) => appDb.recordUsage(u) }, names, curriculum, memory }),
  agent.route,
  createPracticeRoutes({ db: appDb, auth, practice, ideas, names, memory, learner, study, lessons }),
  createReminderRoutes({ reminders, push }),
  createJobsRoutes({ config, db: appDb, ledger, sse, jobs, lessons }),
  createLessonsRoutes({ db: appDb, auth, lessons, jobs, learner, ideas, names, memory, practice }),
  handleMedia.route,
];

const hsts = config.PUBLIC_URL.startsWith('https://');
const server = createServer(async (req, res) => {
  try {
    securityHeaders(req, res, { hsts });
    const url = new URL(req.url, 'http://local');
    if (url.pathname === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
      try { appDb.db.prepare('SELECT 1').get(); return send(res, 200, { ok: true }); }
      catch { return send(res, 503, { ok: false }); }
    }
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
  agent.close();
  reminders.stop();
  try { server.close(); } catch {}
  const forceExit = setTimeout(() => process.exit(0), 5000);
  forceExit.unref?.();
  lessons.close(); jobs.close();
  await closePythonPool().catch(() => {});
  try { appDb.close(); } catch {}
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

const listenPort = process.env.PORT === undefined ? await freePort(config.PORT, config.HOST) : config.PORT;
server.listen(listenPort, config.HOST, () => {
  const addr = server.address(), actualPort = typeof addr === 'object' && addr ? addr.port : listenPort;
  const ips = Object.values(networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address);
  console.log(`Grademaxx on port ${actualPort}: ${ips.map((ip) => `http://${ip}:${actualPort}`).join('  ') || `http://localhost:${actualPort}`}`);
  console.log(`models: ${config.LESSON_MODEL} (lessons), ${config.AGENT_MODEL} (tutor, practice), ${config.EXTRACT_MODEL} (read uploads), ${config.VOICE.model}/${config.VOICE.name} (voice)`);
});
agent.sweep().catch(() => {});
