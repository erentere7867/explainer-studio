import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { PYTHON_IMAGE, closePythonPool } from '../engine/ai/python.mjs';
import { pruneTtsCache } from '../engine/tts.mjs';
import { createAuth } from './auth.mjs';
import { loadConfig } from './config.mjs';
import { openAppDb } from './db.mjs';
import { securityHeaders, send, sendHtml } from './http.mjs';
import { createJobManager } from './jobs.mjs';
import { openLedger } from './ledger.mjs';
import { openMemory } from './memory.mjs';
import { openThreads } from './threads.mjs';
import { createAccountRoutes } from './routes/account.mjs';
import { createAuthRoutes } from './routes/auth.mjs';
import { createJobsRoutes } from './routes/jobs.mjs';
import { createLearning } from './routes/learning.mjs';
import { createLessonsRoutes } from './routes/lessons.mjs';
import { createMediaRoutes } from './routes/media.mjs';
import { createAgentRoutes } from './routes/agent.mjs';
import { createMemoryRoutes } from './routes/memory.mjs';
import { createTutorRoutes } from './routes/tutor.mjs';
import { createSseHub } from './sse.mjs';

const config = loadConfig();

if (config.PASSWORD && config.PASSWORD.length < 8) {
  console.error('Set APP_PASSWORD (8 characters or more).');
  process.exit(2);
}

process.env.EXPLAINER_PYTHON_SANDBOX ||= '1';
if (process.env.EXPLAINER_PYTHON_SANDBOX === 'docker') {
  try {
    execFileSync('docker', ['image', 'inspect', PYTHON_IMAGE], { stdio: 'ignore' });
  } catch {
    console.error(`The Python sandbox image ${PYTHON_IMAGE} is missing: docker build -t ${PYTHON_IMAGE} services/python-sandbox`);
    process.exit(2);
  }
}

mkdirSync(join(config.DATA, 'jobs'), { recursive: true });
mkdirSync(join(config.DATA, 'lessons'), { recursive: true });

const appDb = openAppDb(join(config.DATA, 'app.sqlite'));
const ledger = openLedger(appDb.db, {
  startCredits: process.env.APP_START_CREDITS != null
    ? Number(process.env.APP_START_CREDITS)
    : (process.env.APP_CREDITS === '1' ? 100 : config.START_CREDITS),
  dailyCap: process.env.APP_DAILY_CREDITS != null
    ? Number(process.env.APP_DAILY_CREDITS)
    : (process.env.APP_DAILY_CAP != null ? config.DAILY_CAP : Infinity),
  enforce: process.env.APP_CREDITS === '1' || process.env.APP_LIMITS === '1' || process.env.APP_DAILY_CAP != null,
});

const auth = createAuth({
  db: appDb,
  password: config.PASSWORD,
  allowSignup: config.ALLOW_SIGNUP,
  trustProxy: config.TRUST_PROXY,
});

appDb.migrateLegacy({
  dataDir: config.DATA,
  ownerPasswordSig: auth.passwordSig,
  ownerPassword: config.PASSWORD,
});

const pruneTts = () => {
  const freed = pruneTtsCache(config.TTS_CACHE_DAYS, config.TTS_CACHE_MB * 1e6);
  if (freed) console.log(`narration cache: ${(freed / 1e6).toFixed(0)} MB of old clips deleted`);
};

const sse = createSseHub();
const memory = openMemory(appDb.db);
const jobs = createJobManager({ config, db: appDb, ledger, sse, memory });
const learning = createLearning({
  data: config.DATA,
  user: 'owner',
  jobs: jobs.map,
  context: jobs.tutorContext,
  llm: config.QUIZ_MODEL,
  db: appDb,
  resolveUser: (req) => auth.userOf(req)?.id || 'owner',
});
jobs.setLearning(learning);

const runDiskCleanup = () => {
  pruneTts();
  jobs.pruneOrphans().then((n) => { if (n) console.log(`orphaned outputs: ${n} removed`); }).catch(() => {});
};
runDiskCleanup();
setInterval(runDiskCleanup, 6 * 3600e3).unref();
setInterval(() => {
  try { appDb.pruneSessions(); } catch {}
  appDb.checkpoint();
}, 3600e3).unref();

const handleAuth = createAuthRoutes({ auth, db: appDb });
const handleAccount = createAccountRoutes({ db: appDb, ledger, config, sse });
const handleJobs = createJobsRoutes({ config, db: appDb, ledger, sse, jobs, learning });
const handleLessons = createLessonsRoutes({ config, db: appDb, jobs, learning });
const handleTutor = createTutorRoutes({ config, db: appDb, ledger, jobs, learning, memory });
const handleMemory = createMemoryRoutes({ memory, jobs });
const handleAgent = createAgentRoutes({ config, db: appDb, ledger, jobs, learning, memory, threads: openThreads(appDb.db) });
const handleMedia = createMediaRoutes({ config, jobs });

const server = createServer(async (req, res) => {
  try {
    securityHeaders(req, res);
    const url = new URL(req.url, 'http://local');
    const p = url.pathname;

    if (await handleMedia.publicRoute(req, res, url)) return;
    if (await handleAuth(req, res, url)) return;

    const user = auth.userOf(req);
    if (!user) {
      if (p === '/') {
        sendHtml(res, 200, auth.loginPageHtml({
          wrong: url.searchParams.has('wrong'),
          allowSignup: auth.allowSignup,
        }));
        return;
      }
      send(res, 401, { error: 'sign in first' });
      return;
    }

    if (await handleAccount(req, res, url, user)) return;
    if (await handleMemory(req, res, url, user)) return;
    if (await handleAgent(req, res, url, user)) return;
    if (p.startsWith('/api/review') || p.startsWith('/api/learning/')) {
      await learning.route(req, res, url, user);
      return;
    }
    if (await handleJobs(req, res, url, user)) return;
    if (await handleLessons(req, res, url, user)) return;
    if (await handleTutor(req, res, url, user)) return;
    if (await handleMedia.route(req, res, url, user)) return;

    send(res, 404, { error: 'not found' });
  } catch (e) {
    if (req.aborted || res.destroyed || res.writableEnded) return;
    const status = e?.status || 500;
    if (status >= 500) console.error(e);
    if (res.headersSent) res.destroy();
    else send(res, status, { error: e?.message || 'internal error' });
  }
});
server.keepAliveTimeout = 65e3;
server.headersTimeout = 66e3;
server.requestTimeout = 300e3;

function freePort(from, host) {
  return new Promise((ok) => {
    const s = netServer()
      .once('error', () => ok(freePort(from + 1, host)))
      .once('listening', () => s.close(() => ok(from)));
    s.listen(from, host);
  });
}

let shutDown = false;
function shutdown() {
  if (shutDown) return;
  shutDown = true;
  jobs.shutdown();
  try { server.close(); } catch {}
  try { appDb.close(); } catch {}
  Promise.allSettled([closePythonPool(), jobs.closeAsync()]).finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

const listenPort = process.env.PORT === undefined ? await freePort(config.PORT, config.HOST) : config.PORT;
server.listen(listenPort, config.HOST, () => {
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : listenPort;
  const ips = Object.values(networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address);
  console.log(`Explainer Studio on port ${actualPort}: ${ips.map((ip) => `http://${ip}:${actualPort}`).join('  ') || `http://localhost:${actualPort}`}`);
  console.log(`models: ${config.SOLVER_MODEL} (solve), ${config.PLANNER_MODEL} (write), ${config.EXTRACT_MODEL} (list questions), ${config.NARRATOR} (narrate)`);
});

jobs.backfillBoards().catch((e) => console.error(`backfillBoards: ${e.message}`));
