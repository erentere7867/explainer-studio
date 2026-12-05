// Explainer Studio web app (prototype): sign in with a password, upload a photo, scan, PDF or text of a question,
// choose how it should be explained, and get a narrated video. One job runs at a time (rendering is CPU bound).
//
//   APP_PASSWORD=... DEEPSEEK_API_KEY=... node app/server.mjs      (PORT: default the first free port from 8787)
//   APP_SOLVER / APP_PLANNER (or APP_LLM for both): the models that solve and write the lesson (default: DeepSeek V4.1
//   Flash, DEEPSEEK_API_KEY)
//   APP_READ_LLM: the model that lists the questions of an upload (default the same, without thinking)
//
// Jobs live in app-data/jobs/<id>/ (upload, extracted questions, job.json, logs/) and their lessons in
// app-data/lessons/job-<id>-<part>/; pages and videos come out in out/job-<id>-<part>/<part>/. Nothing here is committed.
// Each lesson is made by the engine's command line in a process of its own; what the student sees of its progress
// comes from the engine's events (engine/events.mjs, app/state.mjs) and reaches the page over Server-Sent Events.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { extractQuestions, MIME } from '../engine/ai/extract.mjs';
import { liveFeed } from '../engine/ai/live.mjs';
import { PYTHON_IMAGE } from '../engine/ai/python.mjs';
import { stream } from '../engine/ai/provider.mjs';
import { makeChange } from '../engine/ai/change.mjs';
import { checkReply, makeRound, publicQuestion, questionValues } from '../engine/ai/quiz.mjs';
import { aligner } from '../engine/build.mjs';
import { pruneTtsCache } from '../engine/tts.mjs';
import { resolveSettings } from '../engine/settings.mjs';
import { COSTS, lessonKeys, openLedger } from './ledger.mjs';
import { solutionKey } from '../engine/ai/pipeline.mjs';
import { dollars, totals } from '../engine/ai/prices.mjs';
import { TUTOR_SYSTEM, calcScope, lessonContextFiles, loadSession, questionRecord, saveSession, tagStream, turnValues, tutorEffort, tutorMessages, vetEvents } from '../engine/ai/tutor.mjs';
import { createLearning } from './routes/learning.mjs';
import { STYLES } from '../engine/plan/schema.mjs';
import { SETTINGS, partId } from '../engine/settings.mjs';
import { parseEvent } from '../engine/events.mjs';
import { applyEvent, coalesce, writeAtomic, writeAtomicSync } from './state.mjs';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const DATA = process.env.APP_DATA ? resolve(process.env.APP_DATA) : join(ROOT, 'app-data');
const PASSWORD = process.env.APP_PASSWORD;
// Models: DeepSeek V4.1 Flash for every stage by default (about a tenth of Gemini 4 Hydrogen's price, engine/ai/prices.mjs).
// Thinking: high effort for solving; low for explain and teach lessons, the tutor and reading uploads; none for quick
// lessons and the question board (pipeline.mjs EFFORT, measured with `eval --live`). The solver runs its program with a run_python tool before it answers (pipeline.mjs;
// APP_SOLVER_TOOLS=0 turns it off): on the 2023 midterm at high effort, 20/20, 26 s and $0.0035 a question, against
// 47 s and $0.0059 writing the program blind.
// The solver and the lesson writer take their effort per stage from pipeline.mjs (EFFORT) unless a spec has its own
// "#effort". APP_SOLVER / APP_PLANNER (or APP_LLM for both) and the variables below override any stage, e.g.
// openrouter:deepseek/deepseek-v4.1-flash@<host> or gemini:gemini-4-hydrogen.
const DEFAULT_LLM = 'deepseek:deepseek-flash';
const SOLVER = process.env.APP_SOLVER || process.env.APP_LLM || DEFAULT_LLM;
const PLANNER = process.env.APP_PLANNER || process.env.APP_LLM || DEFAULT_LLM;
const LLM = PLANNER;
// Listing the questions of an upload (the solver checks the copy against the original anyway). Its effort is
// READ_EFFORT in extract.mjs (none for typed text, low for a photo or PDF) unless the spec names one.
const READ_LLM = process.env.APP_READ_LLM || process.env.APP_EXTRACT_LLM || DEFAULT_LLM;
// A streamed lesson's question board is written by a fast call while the question is being solved: it copies the
// question onto the board, so without thinking (3 s instead of 10-13 s at low effort, a third of the cost).
const BOARD_LLM = process.env.APP_BOARD_LLM || `${DEFAULT_LLM}#none`;
// Lessons play while they are written (APP_STREAM=0: the whole lesson is written, then built, as before).
const STREAM = process.env.APP_STREAM !== '0';
// APP_TTS_MODEL=fake: silent narration with the right timing (development without credits).
const TTS_MODEL = process.env.APP_TTS_MODEL;
// The narration model, as the lesson cache sees it (a lesson narrated by another model is narrated again, not copied).
const NARRATOR = TTS_MODEL || SETTINGS.find((x) => x.key === 'ttsModel').default;
// Solutions shared by every upload, by question (pipeline.mjs solutionKey).
const SHARED_SOLVED = join(DATA, 'solved');
// The tutor (also changes, quizzes and reviews): low thinking, streamed; its own turns think only where it pays
// (tutorEffort in tutor.mjs). APP_TUTOR overrides; agent:<dir> waits for answers written by hand.
const TUTOR = process.env.APP_TUTOR || `${DEFAULT_LLM}#low`;
// The engine's command line (APP_ENGINE: another program with the same commands and events, for tests).
const ENGINE = resolve(ROOT, process.env.APP_ENGINE || 'engine/cli.mjs');
// An engine process that says nothing at all (no event, no log line) for APP_WATCHDOG_MINUTES (10) is stopped; its
// lesson fails and is refunded.
const WATCHDOG_MS = Number(process.env.APP_WATCHDOG_MINUTES || 10) * 60e3;
// Instances of the app on other data folders than app-data name their output folders with a prefix of their own (see
// partDir), so they never touch each other's lessons in out/.
const OUT_PREFIX = DATA === join(ROOT, 'app-data') ? '' : `${createHash('sha256').update(DATA).digest('hex').slice(0, 8)}-`;
if (!PASSWORD || PASSWORD.length < 8) { console.error('Set APP_PASSWORD (8 characters or more).'); process.exit(2); }
process.env.EXPLAINER_PYTHON_SANDBOX ||= '1'; // "docker" (services/python-sandbox) for the container boundary
// The solver's programs run in that sandbox: without its image every new question would fail at solving, so the
// server does not start without it.
if (process.env.EXPLAINER_PYTHON_SANDBOX === 'docker') {
  try { execFileSync('docker', ['image', 'inspect', PYTHON_IMAGE], { stdio: 'ignore' }); }
  catch { console.error(`The Python sandbox image ${PYTHON_IMAGE} is missing: docker build -t ${PYTHON_IMAGE} services/python-sandbox`); process.exit(2); }
}
mkdirSync(join(DATA, 'jobs'), { recursive: true });
mkdirSync(join(DATA, 'lessons'), { recursive: true });

// ── sessions ───────────────────────────────────────────────────────────────────────────────────────────────────
// Sign-ins are kept on disk, so an installed app stays signed in across server restarts.
const SESSIONS = join(DATA, 'sessions.json');
let savedSessions = null;
if (existsSync(SESSIONS)) {
  try { savedSessions = JSON.parse(readFileSync(SESSIONS, 'utf8')); }
  catch (e) { renameSync(SESSIONS, `${SESSIONS}.broken-${Date.now()}`); console.error(`sessions.json was unreadable; moved aside: ${e.message}`); }
}
const salt = savedSessions?.salt || randomBytes(16).toString('hex');
const passwordVersion = scryptSync(PASSWORD, salt, 32).toString('hex');
const samePassword = savedSessions?.passwordVersion === passwordVersion;
const sessions = new Set(samePassword ? savedSessions.ids : []);
const saveSessions = () => writeAtomicSync(SESSIONS, JSON.stringify({ salt, passwordVersion, ids: [...sessions].slice(-200) }), { mode: 0o600 });
if (savedSessions && !samePassword) saveSessions();
const sha = (s) => createHash('sha256').update(String(s)).digest();
const passwordOk = (p) => timingSafeEqual(sha(p), sha(PASSWORD));
const cookie = (req, name) => (req.headers.cookie || '').split(/;\s*/).map((c) => c.split('=')).find(([k]) => k === name)?.[1];
const signedIn = (req) => sessions.has(cookie(req, 'sid'));
let lastFail = 0;

// One account (the password): credits and limits are kept for it as user "owner". APP_CREDITS=1 enforces the
// balance (APP_START_CREDITS to begin with); APP_DAILY_CREDITS caps what the whole server makes in a day.
const USER = 'owner';
const ledger = openLedger(join(DATA, 'ledger.sqlite'), { startCredits: Number(process.env.APP_START_CREDITS || 100),
  dailyCap: Number(process.env.APP_DAILY_CREDITS || Infinity), enforce: process.env.APP_CREDITS === '1' });
// Narration clips not used for APP_TTS_CACHE_DAYS (14) are deleted, at start and then daily: finished lessons keep
// their own compressed audio, so the cache only saves paying again for a lesson rebuilt soon after it was made.
const pruneTts = () => { const freed = pruneTtsCache(Number(process.env.APP_TTS_CACHE_DAYS || 14)); if (freed) console.log(`narration cache: ${(freed / 1e6).toFixed(0)} MB of old clips deleted`); };
pruneTts();
setInterval(pruneTts, 86400e3).unref();

// ── jobs ───────────────────────────────────────────────────────────────────────────────────────────────────────
// job: { id, created, name, settings, status, error, questions, constants, rev, lessons: { [part]: lesson }, prefetch: { [qid]: … } }
// lesson: { qid, explanation, status: queued|running|done|failed, step (the engine's stage), stage (what the student
// sees), progress, built, total, solved, usage, timeline, error, page, boards, seconds } (app/state.mjs applyEvent).
// Each lesson's engine log (the lines meant for people) is in jobs/<id>/logs/<part>.log.
const RESTARTED = 'interrupted by a server restart';
const jobFile = (id) => join(DATA, 'jobs', id, 'job.json');
const logFile = (id, name) => join(DATA, 'jobs', id, 'logs', `${name}.log`);
/** A solution cut off halfway by a restart would fail every later lesson of its question: such files are removed. */
function dropBrokenSolutions(job, qid) {
  const q = job.questions?.find((x) => x.id === qid), dir = join(DATA, 'jobs', job.id, 'solved');
  const files = [...(existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith(`${qid}-`)).map((n) => join(dir, n)) : []),
    ...(q ? [join(SHARED_SOLVED, `${solutionKey(q, job.constants)}.json`)] : [])];
  for (const f of files.filter((x) => existsSync(x))) {
    try { JSON.parse(readFileSync(f, 'utf8')); } catch { rmSync(f, { force: true }); console.log(`removed a solution cut off by a restart: ${f}`); }
  }
}
const jobs = new Map();
for (const id of readdirSync(join(DATA, 'jobs'))) {
  const f = jobFile(id);
  if (!existsSync(f)) continue;
  let job;
  try { job = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { console.error(`${f}: ${e.message}`); continue; }
  for (const tmp of readdirSync(join(DATA, 'jobs', id)).filter((n) => n.endsWith('.tmp'))) rmSync(join(DATA, 'jobs', id, tmp), { force: true });
  let fixed = false;
  // A job interrupted by a restart is shown as failed, not left spinning; its lessons are refunded.
  if (['queued', 'reading'].includes(job.status)) { Object.assign(job, { status: 'failed', error: RESTARTED }); fixed = true; }
  for (const [part, l] of Object.entries(job.lessons || {})) {
    if (Array.isArray(l.log)) { // kept in job.json before the logs folder
      if (!existsSync(logFile(id, part))) { mkdirSync(join(DATA, 'jobs', id, 'logs'), { recursive: true }); writeFileSync(logFile(id, part), `${l.log.join('\n')}\n`); }
      delete l.log;
      fixed = true;
    }
    if (['queued', 'running'].includes(l.status)) {
      Object.assign(l, { status: 'failed', stage: 'Failed', error: RESTARTED });
      if (l.ref) ledger.refund(l.ref);
      dropBrokenSolutions(job, l.qid);
      fixed = true;
    }
    if (l.mp4 && ['queued', 'running'].includes(l.mp4.status)) {
      if (l.mp4.ref) ledger.refund(l.mp4.ref);
      l.mp4 = { status: 'failed' };
      fixed = true;
    }
  }
  // A question that was being solved ahead: its solve stopped with the server.
  for (const [qid, pf] of Object.entries(job.prefetch || {})) {
    if (pf.status !== 'running') continue;
    job.prefetch[qid] = { ...pf, status: 'failed', error: RESTARTED };
    dropBrokenSolutions(job, qid);
    fixed = true;
  }
  if (fixed) writeAtomicSync(f, JSON.stringify(job, null, 1));
  jobs.set(id, job);
}

// Saving: job.json is written soon after a change (APP_SAVE_MS, 300; coalesced, so a lesson's many events make a few
// writes) and atomically (a temp file renamed over it); at once when credits or a lesson's status change.
const saves = coalesce(async (id) => {
  const job = jobs.get(id);
  try { if (job) await writeAtomic(jobFile(id), JSON.stringify(job, null, 1)); } catch (e) { if (jobs.has(id)) throw e; } // removed meanwhile
}, Number(process.env.APP_SAVE_MS || 300));
let revClock = 0;
/** A job changed: the library streams hear of it (announce) and job.json is written. now: written at once. quiet:
 * saved without telling the streams (where the student is in a lesson, sent every few seconds while it plays). */
function changed(job, { now = false, quiet = false } = {}) {
  if (quiet) pubCache.delete(job.id);
  else {
    job.rev = revClock = Math.max(revClock + 1, Date.now()); // the page keeps the newest of two copies of a job
    announce(job.id);
  }
  saves.save(job.id, now);
}
// On a stop (Ctrl-C, systemd): what is not written yet is written now, and the engine's processes stop with the
// server; the lessons they were making are failed and refunded at the next start.
const children = new Set();
function shutdown() {
  for (const id of saves.pending()) {
    saves.cancel(id);
    const job = jobs.get(id);
    try { if (job) writeAtomicSync(jobFile(id), JSON.stringify(job, null, 1)); } catch (e) { console.error(`save ${id}: ${e.message}`); }
  }
  for (const c of children) c.kill('SIGTERM');
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// What the student knows, from what they do (app/learner.mjs), and the daily review (app/routes/learning.mjs).
const learning = createLearning({ data: DATA, user: USER, jobs, context: tutorContext, llm: TUTOR });

/** A built lesson page's length and boards (id, start time and title, for thumbnails and chapters): read once, when the
 * lesson is finished, not on every request. */
async function pageInfo(page) {
  const html = await readFile(page, 'utf8').catch(() => '');
  const tl = /window\.TL = (\{.*?\});<\/script>/s.exec(html);
  if (!tl) return { seconds: null, boards: [] };
  const TL = JSON.parse(tl[1]);
  const titles = Object.fromEntries([...html.matchAll(/<section class="scene[^"]*" id="(s\d+)"><div class="scene-title">(.*?)<\/div>/g)]
    .map(([, id, t]) => [id, t.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")]));
  return { seconds: TL.dur, boards: TL.scenes.map((s) => ({ id: s.id, t: s.t0, title: titles[s.id] || '' })) };
}
const liveCount = (dir) => readFile(join(dir, 'live.json'), 'utf8').then((t) => JSON.parse(t).built, () => 0);

// Two lines of work. Model calls (reading an upload, solving, writing a lesson) mostly wait on the network: up to
// three run at once. CPU work (narration timing, layout and the board check, MP4s) runs one at a time.
const lines = { model: { items: [], running: 0, limit: Number(process.env.APP_PARALLEL || 3) }, cpu: { items: [], running: 0, limit: 1 } };
function enqueue(task, line = 'model') { lines[line].items.push(task); pump(line); }
function pump(line) {
  const q = lines[line];
  while (q.running < q.limit && q.items.length) {
    const task = q.items.shift();
    q.running++;
    for (const t of q.items) if (jobs.has(t.job)) announce(t.job); // the lessons still waiting moved up the line
    Promise.resolve().then(task).catch((e) => {
      console.error(e);
      const job = jobs.get(task.job), part = String(task.part || '').split(':')[0], lesson = part && job?.lessons?.[part];
      if (lesson && ['queued', 'running'].includes(lesson.status)) {
        Object.assign(lesson, { status: 'failed', stage: 'Failed', error: e.message });
        if (lesson.ref) { ledger.refund(lesson.ref); ledger.finish(lesson.ref); }
        changed(job, { now: true });
      }
    }).finally(() => { q.running--; pump(line); });
  }
}
const position = (job, part) => {
  for (const q of Object.values(lines)) {
    const i = q.items.findIndex((t) => t.job === job.id && t.part === part);
    if (i >= 0) return i + 1;
  }
  return 0;
};

/** The settings a student may set from the page (models are chosen by the server). */
const USER_SETTINGS = SETTINGS.filter((s) => s.group !== 'Models');
const FREE_TEXT = process.env.APP_FREE_TEXT_SETTINGS === '1';
function cleanSettings(raw = {}) {
  const out = {};
  for (const s of USER_SETTINGS) {
    const v = raw[s.key];
    if (v === undefined || v === '') continue;
    if (s.type === 'boolean') out[s.key] = v === true || v === 'true' || v === 'on';
    else if (s.type === 'number') { const n = Number(v); if (Number.isFinite(n)) out[s.key] = Math.min(s.max, Math.max(s.min, n)); }
    // Free text (a tone written by the student goes to the TTS) only where APP_FREE_TEXT_SETTINGS=1; presets otherwise.
    else if (s.type === 'choice') { if (v in s.choices || (s.allowText && FREE_TEXT && String(v).length <= 200)) out[s.key] = String(v); }
  }
  return out;
}

function readJob(job) {
  job.status = 'reading';
  changed(job, { now: true });
  return async () => {
    try {
      const dir = join(DATA, 'jobs', job.id);
      const set = await extractQuestions({ file: job.file ? join(dir, job.file) : null, text: job.file ? null : await readFile(join(dir, 'text.txt'), 'utf8'), llm: READ_LLM });
      Object.assign(job, { status: 'ready', subject: set.subject, constants: set.constants, questions: set.questions });
      // The original file goes with the questions: the solver reads each question from it, not only from this copy.
      await writeAtomic(join(dir, 'questions.json'), JSON.stringify({ name: job.name, file: job.file ? join(dir, job.file) : undefined,
        constants: set.constants, questions: set.questions }, null, 1));
      changed(job, { now: true });
      // One question: start its lesson straight away.
      if (set.questions.length === 1) await startLesson(job, set.questions[0].id, job.settings);
    } catch (e) {
      Object.assign(job, { status: 'failed', error: e.message });
      changed(job, { now: true });
    }
  };
}

/**
 * Runs the engine's command line (APP_ENGINE: another program with the same commands and events, app/stub-engine.mjs
 * in tests). Its events (engine/events.mjs) go to onEvent, and are the only thing a lesson's state comes from; every
 * other line goes to the log file, for people. A run that says nothing at all for APP_WATCHDOG_MINUTES is stopped.
 * Resolves with { code, stalled, lastError } (lastError: its last line on stderr, for a run that ended without a
 * failed event).
 */
function runCli(args, { onEvent = () => {}, log = null, signal } = {}) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [ENGINE, ...args], { cwd: ROOT, env: { ...process.env, EXPLAINER_OUT_PREFIX: OUT_PREFIX }, signal });
    children.add(child);
    log?.write(`--- ${new Date().toISOString()} ${args.join(' ')}\n`);
    let last = Date.now(), stalled = false, lastError = null;
    const watchdog = setInterval(() => {
      if (Date.now() - last < WATCHDOG_MS) return;
      stalled = true;
      clearInterval(watchdog);
      log?.write(`--- nothing for ${WATCHDOG_MS / 60e3} min: stopped by the server\n`);
      child.kill('SIGTERM');
      setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 5000).unref();
    }, Math.min(30e3, Math.max(50, WATCHDOG_MS / 4)));
    const read = (from, isErr) => {
      let buf = '';
      const line = (l) => {
        if (!l.trim()) return;
        const e = !isErr && parseEvent(l);
        if (e) return onEvent(e);
        if (isErr) lastError = l.trim().slice(0, 300);
        log?.write(`${l}\n`);
      };
      from.setEncoding('utf8');
      from.on('data', (d) => { last = Date.now(); buf += d; const ls = buf.split('\n'); buf = ls.pop(); ls.forEach(line); });
      from.on('end', () => { line(buf); buf = ''; });
    };
    read(child.stdout, false);
    read(child.stderr, true);
    child.on('error', (e) => { lastError = e.message; });
    child.on('close', (code) => { clearInterval(watchdog); children.delete(child); done({ code: code ?? -1, stalled, lastError }); });
  });
}
const openLog = async (id, name) => {
  await mkdir(join(DATA, 'jobs', id, 'logs'), { recursive: true });
  return createWriteStream(logFile(id, name), { flags: 'a' });
};
/** Why a run failed, in the words the student sees. */
const failure = (r, state) => (r.stalled ? `stopped: nothing happened for ${WATCHDOG_MS / 60e3} minutes`
  : state.end?.ok === false ? state.end.error : r.lastError || `stopped (exit ${r.code})`);
const MAX_UPLOAD = 5 * 1024 * 1024;
/** Photos larger than 1500 px on the longest side are scaled down in place (smaller model input, same legibility). */
async function downscale(file) {
  if (!/\.(png|jpe?g|webp)$/i.test(file)) return;
  const out = file.replace(/(\.\w+)$/, '.small$1');
  try {
    await new Promise((ok, fail) => execFile('ffmpeg', ['-v', 'error', '-y', '-i', file, '-vf',
      "scale='if(gt(iw,ih),min(1500,iw),-2)':'if(gt(iw,ih),-2,min(1500,ih))'", '-q:v', '3', out], (e) => (e ? fail(e) : ok())));
    await rename(out, file);
  } catch (e) { console.log(`downscale ${file}: ${e.message.split('\n')[0]}`); await rm(out, { force: true }); }
}
const lessonFolder = (jobId, part) => `job-${jobId}-${part}`;
/** The lesson.mjs the engine reads: the upload's questions, its solutions (its own and the shared ones), the models. */
/** extra: top-level fields of the lesson file, such as learner (the student's profile for the lesson writer). */
async function writeLessonFile(dir, job, settings, extra = {}) {
  await mkdir(dir, { recursive: true });
  const { explanation: _, ...rest } = settings;
  await writeFile(join(dir, 'lesson.mjs'), `export default ${JSON.stringify({
    title: job.name, short: job.subject ? `Explainer Studio · ${job.subject}` : 'Explainer Studio', questions: join(DATA, 'jobs', job.id, 'questions.json'),
    settings: { ...rest, solver: SOLVER, planner: PLANNER, boardModel: BOARD_LLM, ...(TTS_MODEL && { ttsModel: TTS_MODEL }) },
    solved: join(DATA, 'jobs', job.id, 'solved'), sharedSolved: SHARED_SOLVED, ...extra,
  }, null, 1)};\n`);
}

async function startLesson(job, qid, settings) {
  const s = cleanSettings(settings);
  const explanation = s.explanation || 'teach';
  const part = partId(qid, explanation);
  // One folder per lesson (lessons of an upload run at the same time, each with its own settings); the solutions are
  // kept per upload, so every explanation type of a question reuses the same one, and shared (DATA/solved), so the
  // same question from another upload is not solved again.
  const lessonDir = join(DATA, 'lessons', lessonFolder(job.id, part));
  job.lessons ||= {};
  // The same lesson asked for again while it is being made is that lesson.
  if (['queued', 'running'].includes(job.lessons[part]?.status)) return { ok: true, part };
  const q0 = job.questions.find((x) => x.id === qid);
  const keys = q0 && lessonKeys(q0, s, job.constants, NARRATOR);
  const remember = (dir) => { if (keys) { ledger.remember(`full:${keys.full}`, dir); ledger.remember(`plan:${keys.plan}`, dir); } };
  const hit = keys && ledger.cached(`full:${keys.full}`);
  if (hit && existsSync(join(hit, 'index.html'))) {
    // The same question with the same settings was taught before: the verified lesson is copied, at no cost.
    const dir = partDir(job.id, part);
    job.lessons[part] = { qid, explanation, settings: s, status: 'running', stage: 'Copying the lesson', progress: 50 };
    try {
      if (resolve(hit) !== resolve(dir)) { // the same lesson asked for again in this upload is already in place
        await rm(dir, { recursive: true, force: true });
        await cp(hit, dir, { recursive: true });
      }
    } catch (e) { delete job.lessons[part]; throw e; }
    const live = existsSync(join(dir, 'live.json')), info = await pageInfo(join(dir, 'index.html'));
    job.lessons[part] = { qid, explanation, settings: s, status: 'done', stage: 'Ready', progress: 100, cached: true,
      page: live ? `/lesson/${job.id}/${part}/live` : `/lesson/${job.id}/${part}/`, live: live || undefined, built: live ? await liveCount(dir) : undefined,
      seconds: info.seconds, boards: info.boards };
    changed(job, { now: true });
    return { ok: true, cached: true, part };
  }
  // The same lesson was written before with other voice or pace settings: it is narrated again, no model is called.
  const planHit = keys && ledger.cached(`plan:${keys.plan}`);
  const reusePlan = planHit && existsSync(join(planHit, 'ai', 'plan.json')) ? join(planHit, 'ai', 'plan.json') : null;
  const ref = reusePlan ? null : `lesson:${job.id}:${part}:${Date.now()}`;
  if (ref) {
    // Lessons wait in line rather than being refused: up to APP_ACTIVE_LESSONS (10) per account queued or being made,
    // APP_PARALLEL (3) made at the same time across the server.
    const most = Number(process.env.APP_ACTIVE_LESSONS || 10);
    if (!ledger.start(USER, ref, most)) return { ok: false, status: 429, error: `${most} lessons are already waiting or being made; wait for one to finish` };
    const debit = ledger.debit(USER, COSTS[explanation] ?? COSTS.teach, ref);
    if (!debit.ok) { ledger.finish(ref); return debit; }
  }
  job.lessons[part] = { qid, explanation, settings: s, status: 'queued', stage: reusePlan ? 'Waiting to record the narration' : 'Waiting for the previous lesson',
    progress: 0, ...(ref ? { ref } : { reused: true }) };
  changed(job, { now: true });
  /** One run of the engine for this lesson: its events are the lesson's state, a board event goes out to the pages
   * playing it at once, and its log goes to the lesson's log file. */
  const engine = async (lesson, args) => {
    lesson.end = null;
    const log = await openLog(job.id, part);
    const r = await runCli(args, { log, onEvent: (e) => {
      applyEvent(lesson, e);
      if (e.type === 'board') pushLive(partDir(job.id, part), lesson, e.published);
      changed(job);
    } });
    log.end();
    return r;
  };
  const succeeded = (r, lesson) => r.code === 0 && !r.stalled && lesson.end?.ok === true;
  const fail = (lesson, r) => {
    Object.assign(lesson, { status: 'failed', stage: 'Failed', error: failure(r, lesson) });
    // A lesson the server could not make costs nothing.
    if (lesson.ref) { ledger.refund(lesson.ref); ledger.finish(lesson.ref); }
    changed(job, { now: true });
    if (lesson.live) pushLive(partDir(job.id, part), lesson);
  };
  /** A question being solved ahead (prefetch) is waited for, not solved a second time: its answer is cached then. */
  // A solve ahead still running for this question is not waited for here: the engine waits for it (solveLock in
  // solve.mjs) while the lesson's question board already plays, and then uses its solution.
  const solvedAhead = (lesson) => {
    const ahead = prefetching.get(`${job.id}:${qid}`);
    if (ahead) ahead.done.then(() => { lesson.timeline['solved ahead'] = +((Date.now() - lesson.started) / 1000).toFixed(1); });
  };
  // Model stage: solve (or reuse the solution) and write the lesson plan.
  const write = async () => {
    const lesson = job.lessons[part];
    Object.assign(lesson, { status: 'running', stage: 'Starting', started: Date.now() });
    changed(job, { now: true });
    solvedAhead(lesson);
    await writeLessonFile(lessonDir, job, s, { learner: learning.profile(job, part) || undefined });
    const r = await engine(lesson, ['generate', lessonDir, '--only', qid, '--explanation', explanation]);
    if (!succeeded(r, lesson)) return fail(lesson, r);
    lesson.stage = 'Waiting to record the narration';
    changed(job);
    enqueue(build, 'cpu');
  };
  // CPU stage: narration, timing, page and board check. The lesson is played as the web page it is: no video render
  // (an MP4 is made only when asked for).
  const build = async () => {
    const lesson = job.lessons[part], dir = partDir(job.id, part);
    const r = await engine(lesson, ['check', lessonDir, '--only', part, '--rebuild']);
    const page = join(dir, 'index.html');
    if (!succeeded(r, lesson) || !await stat(page).then((st) => st.mtimeMs >= lesson.started, () => false)) return fail(lesson, r);
    ledger.finish(lesson.ref);
    // The plan goes with the cached pages (ai/plan.json), so a lesson copied from the cache has its tutor and quizzes.
    const plan = join(lessonDir, `${part}.json`), copy = join(dir, 'ai', 'plan.json');
    if (existsSync(plan)) { await mkdir(join(copy, '..'), { recursive: true }); await cp(plan, copy); }
    remember(dir);
    const info = await pageInfo(page);
    Object.assign(lesson, { status: 'done', stage: 'Ready', progress: 100, page: `/lesson/${job.id}/${part}/`, video: null, mp4: null,
      seconds: info.seconds, boards: info.boards, took: Math.round((Date.now() - lesson.started) / 1000) });
    // If the solver, reading the original, corrected the listed question, show the corrected text from now on.
    const summary = await readFile(join(dir, 'ai', 'summary.json'), 'utf8').then(JSON.parse, () => null);
    const q = job.questions.find((x) => x.id === qid);
    if (summary?.corrected && summary.question && q) Object.assign(q, { text: summary.question.text, options: summary.question.options, corrected: true });
    changed(job, { now: true });
  };
  // A streamed lesson: one task does it all (question board, solving, the lesson board by board, the board check).
  // The page plays from the first board; lesson.built counts the boards that are ready.
  const live = async () => {
    const lesson = job.lessons[part], dir = partDir(job.id, part);
    Object.assign(lesson, { status: 'running', stage: 'Starting', started: Date.now(), live: true, built: 0, page: `/lesson/${job.id}/${part}/live` });
    changed(job, { now: true });
    solvedAhead(lesson);
    // The student's profile goes to the lesson writer (last in its prompt; never stored with the shared plan).
    await writeLessonFile(lessonDir, job, s, { learner: learning.profile(job, part) || undefined });
    // The board check runs after the last board is published, so playback never waits for it; its pictures are the
    // board thumbnails, study sheets and tutor crops. APP_LIVE_CHECK=0 skips it (faster "Ready", no pictures).
    const r = await engine(lesson, ['live', lessonDir, '--only', qid, '--explanation', explanation, ...(process.env.APP_LIVE_CHECK === '0' ? [] : ['--check'])]);
    // What was published keeps playing; when the rest could not be made, the student sees that.
    lesson.built = Math.max(lesson.built || 0, await liveCount(dir));
    if (!succeeded(r, lesson)) return fail(lesson, r);
    const info = await pageInfo(join(dir, 'index.html'));
    Object.assign(lesson, { status: 'done', stage: 'Ready', progress: 100, seconds: info.seconds, boards: info.boards,
      took: Math.round((Date.now() - lesson.started) / 1000) });
    ledger.finish(lesson.ref);
    remember(dir);
    const summary = await readFile(join(dir, 'ai', 'live-summary.json'), 'utf8').then(JSON.parse, () => null);
    const q = job.questions.find((x) => x.id === qid);
    if (summary?.corrected?.after && q) Object.assign(q, { text: summary.corrected.after.text, options: summary.corrected.after.options, corrected: true });
    changed(job, { now: true });
    pushLive(dir, lesson);
  };
  // A lesson written before (reusePlan): its plan, and the solution the tutor reads, are copied; only the CPU stage runs.
  const narrateAgain = async () => {
    const lesson = job.lessons[part];
    Object.assign(lesson, { status: 'running', step: 'recording', stage: 'Recording the narration', started: Date.now() });
    changed(job, { now: true });
    await writeLessonFile(lessonDir, job, s);
    await rm(partDir(job.id, part), { recursive: true, force: true }); // an earlier build of this part (maybe streamed)
    await cp(reusePlan, join(lessonDir, `${part}.json`));
    const solution = join(SHARED_SOLVED, `${solutionKey(q0, job.constants)}.json`), mine = join(DATA, 'jobs', job.id, 'solved');
    if (existsSync(solution) && !(await readdir(mine).catch(() => [])).some((n) => n.startsWith(`${qid}-`))) {
      await mkdir(mine, { recursive: true });
      await cp(solution, join(mine, `${qid}-shared.json`));
    }
    await build();
  };
  for (const t of [write, build, live, narrateAgain]) Object.assign(t, { job: job.id, part });
  if (reusePlan) enqueue(narrateAgain, 'cpu');
  else enqueue(STREAM ? live : write, 'model');
  return { ok: true, part };
}

// ── solving ahead ──────────────────────────────────────────────────────────────────────────────────────────────
// Solving is the longest wait (20–75 s), so a question is solved in the background as soon as the student opens it
// (engine `solve`, the same caches as a lesson), and the lesson asked for then starts with its answer verified. Free
// for the student (it counts against the server's daily total only); once per question, APP_PREFETCH_PARALLEL (3)
// at a time and APP_PREFETCH_PER_UPLOAD (15) in all per upload, and twice that many at a time across the server.
const PREFETCH_PARALLEL = Number(process.env.APP_PREFETCH_PARALLEL || 3), PREFETCH_TOTAL = Number(process.env.APP_PREFETCH_PER_UPLOAD || 15);
const prefetching = new Map(); // `${job}:${qid}` -> { done, stop } while it runs
/** Whether the engine will find a question's solution already: this upload's own, or (without an answer key, which a
 * shared one might disagree with) the one shared by every upload. */
async function solutionKept(job, q) {
  if ((await readdir(join(DATA, 'jobs', job.id, 'solved')).catch(() => [])).some((n) => n.startsWith(`${q.id}-`))) return true;
  return !q.key && stat(join(SHARED_SOLVED, `${solutionKey(q, job.constants)}.json`)).then(() => true, () => false);
}
/** Starts solving a question ahead, unless there is no need or no room; says which: started, running, done, failed,
 * lesson (one is made or being made), cached, busy (enough at once), limit (enough for this upload, or for today). */
async function prefetch(job, qid) {
  const key = `${job.id}:${qid}`, q = job.questions.find((x) => x.id === qid);
  job.prefetch ||= {};
  const state = () => (prefetching.has(key) ? 'running' : job.prefetch[qid]?.status
    ?? (Object.values(job.lessons || {}).some((l) => l.qid === qid && l.status !== 'failed') ? 'lesson' : null));
  if (state()) return state();
  if (await solutionKept(job, q)) return 'cached';
  if (state()) return state(); // asked for twice at once
  if ([...prefetching.keys()].filter((k) => k.startsWith(`${job.id}:`)).length >= PREFETCH_PARALLEL || prefetching.size >= 2 * PREFETCH_PARALLEL) return 'busy';
  if (Object.keys(job.prefetch).length >= PREFETCH_TOTAL) return 'limit';
  const ref = `prefetch:${job.id}:${qid}:${Date.now()}`;
  if (!ledger.spend(ref, COSTS.prefetch)) return 'limit';
  const entry = job.prefetch[qid] = { status: 'running', started: Date.now() };
  changed(job, { now: true });
  const stop = new AbortController();
  const done = (async () => {
    const dir = join(DATA, 'lessons', lessonFolder(job.id, 'solve'));
    await writeLessonFile(dir, job, {});
    const log = await openLog(job.id, `solve-${qid}`), run = { started: entry.started };
    // The student's usual explanation type decides whether a twin problem is solved now (only for a "your turn" board).
    const type = cleanSettings(job.settings).explanation;
    const r = await runCli(['solve', dir, '--only', qid, ...(type ? ['--explanation', type] : [])], { log, signal: stop.signal, onEvent: (e) => applyEvent(run, e) });
    log.end();
    const ok = r.code === 0 && run.end?.ok === true;
    Object.assign(entry, { status: ok ? 'done' : 'failed', took: +((Date.now() - entry.started) / 1000).toFixed(1), solved: run.solved, usage: run.usage,
      ...(!ok && { error: failure(r, run) }) });
    if (!ok || run.solved?.agreement === 'cached') ledger.refund(ref); // failed, or nothing was spent after all
    console.log(`solved ahead ${job.id}/${qid}: ${entry.status} in ${entry.took} s${entry.error ? ` (${entry.error})` : ''}`);
  })().catch((e) => Object.assign(entry, { status: 'failed', error: e.message })).finally(() => { prefetching.delete(key); if (jobs.has(job.id)) changed(job); });
  prefetching.set(key, { done, stop: () => stop.abort() });
  return 'started';
}

/** An MP4 of a finished lesson, on request (CPU heavy: a few minutes for a 10-minute lesson). */
function startVideo(job, part) {
  const lesson = job.lessons[part];
  const ref = `mp4:${job.id}:${part}:${Date.now()}`;
  const debit = ledger.debit(USER, COSTS.mp4, ref);
  if (!debit.ok) return debit;
  lesson.mp4 = { status: 'queued', ref };
  changed(job, { now: true });
  const task = async () => {
    const started = Date.now();
    lesson.mp4.status = 'running';
    changed(job);
    const log = await openLog(job.id, `${part}-mp4`), run = {};
    const r = await runCli(['render', join(DATA, 'lessons', lessonFolder(job.id, part)), '--only', part], { log, onEvent: (e) => applyEvent(run, e) });
    log.end();
    const fresh = await stat(join(partDir(job.id, part), 'video.mp4')).then((st) => st.mtimeMs > started, () => false);
    lesson.mp4 = r.code === 0 && run.end?.ok && fresh ? { status: 'done', url: `/files/${job.id}/${part}/video.mp4` } : { status: 'failed' };
    if (lesson.mp4.status === 'failed') ledger.refund(ref);
    changed(job, { now: true });
  };
  task.job = job.id;
  task.part = `${part}:mp4`;
  enqueue(task, 'cpu');
}

// ── live updates (Server-Sent Events) ──────────────────────────────────────────────────────────────────────────
// The library: one stream per open app (GET /api/events) gets every change to a job (its public JSON, never the log)
// and the credits, so nothing polls. A lesson being written: its page's stream (live.events) gets each board the
// moment the engine says it is published. Both send a ping every 20 s: proxies keep the stream open, and the page
// can tell a stream that stopped (one a proxy holds back) and fall back to polling.
const HEARTBEAT = 20e3;
const sse = (event, data, id = null) => `${id === null ? '' : `id: ${id}\n`}event: ${event}\ndata: ${data}\n\n`;
function openStream(req, res, onClose) {
  req.socket.setNoDelay(true);
  req.socket.setTimeout(0);
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff' });
  const stream = {
    // A page that stopped reading (asleep, gone without closing) is let go rather than buffered for.
    write(msg) { if (res.writableEnded || res.destroyed) return; if (res.writableLength > 8e6) res.destroy(); else res.write(msg); },
    end() { clearInterval(ping); res.end(); },
  };
  stream.write('retry: 3000\n\n');
  const ping = setInterval(() => stream.write(sse('ping', String(Date.now()))), HEARTBEAT);
  res.on('close', () => { clearInterval(ping); onClose(); });
  return stream;
}

const library = new Set(); // open library streams
const pubCache = new Map(); // job id -> its public JSON, until it changes
/** A job as the page sees it: no ledger references, the place in line of a lesson that waits. */
function publicJson(job) {
  let json = pubCache.get(job.id);
  if (!json) {
    const lessons = Object.fromEntries(Object.entries(job.lessons || {}).map(([part, { ref, end, ...l }]) =>
      [part, l.status === 'queued' ? { ...l, position: position(job, part) } : l]));
    const prefetch = job.prefetch && Object.fromEntries(Object.entries(job.prefetch).map(([q, x]) => [q, x.status]));
    pubCache.set(job.id, json = JSON.stringify({ ...job, lessons, prefetch }));
  }
  return json;
}
const statusJson = () => JSON.stringify({ running: lines.model.running + lines.cpu.running, queued: lines.model.items.length + lines.cpu.items.length,
  credits: ledger.balance(USER) });
const libraryJson = () => {
  const list = [...jobs.values()].sort((a, b) => b.created - a.created).map(publicJson).join(',');
  return `{"jobs":[${list}],${statusJson().slice(1)}`;
};
// Changes within 50 ms go out together, each job once.
const toAnnounce = new Set();
let announceTimer = null, lastStatus = '';
function announce(id) {
  pubCache.delete(id);
  toAnnounce.add(id);
  announceTimer ||= setTimeout(() => {
    announceTimer = null;
    const ids = [...toAnnounce];
    toAnnounce.clear();
    if (!library.size) return;
    const msgs = ids.map((x) => (jobs.has(x) ? sse('job', publicJson(jobs.get(x))) : sse('removed', JSON.stringify({ id: x })))).join('');
    const status = statusJson();
    for (const s of library) s.write(msgs + (status === lastStatus ? '' : sse('status', status)));
    lastStatus = status;
  }, 50);
}

const watching = new Map(); // a lesson's output folder -> its pages' streams { stream, next board }
/** Sends a lesson's watchers the boards they do not have yet (read once for all of them), then where the lesson
 * stands; a finished lesson's streams end there. published: the boards the engine said are ready (a file still
 * behind that is read again shortly). */
function pushLive(dir, lesson, published = 0, tries = 0) {
  const ws = watching.get(dir);
  if (!ws?.size) return;
  let feed;
  try { feed = liveFeed(dir, Math.min(...[...ws].map((w) => w.next))); } catch { feed = null; }
  if (!feed) return;
  if (feed.built < published && tries < 20) setTimeout(() => pushLive(dir, lesson, published, tries + 1), 100);
  // The engine may have stopped without saying so in the feed (a crash, the watchdog): the lesson's own status counts.
  const status = feed.status === 'building' && lesson?.status === 'failed' ? 'failed' : feed.status;
  const msg = sse('status', JSON.stringify({ status, built: feed.built, total: feed.total, error: feed.error ?? lesson?.error ?? null }));
  for (const w of ws) {
    for (const seg of feed.segments) if (seg.k === w.next) { w.stream.write(sse('segment', JSON.stringify(seg), seg.k)); w.next++; }
    w.stream.write(msg);
    if (status !== 'building') w.stream.end();
  }
}
function watchLive(req, res, job, part, from) {
  const dir = partDir(job.id, part);
  if (!existsSync(join(dir, 'live.json'))) return send(res, 404, { error: 'not found' });
  const w = { next: from };
  if (!watching.has(dir)) watching.set(dir, new Set());
  const ws = watching.get(dir);
  w.stream = openStream(req, res, () => { ws.delete(w); if (!ws.size && watching.get(dir) === ws) watching.delete(dir); });
  ws.add(w);
  pushLive(dir, job.lessons?.[part]);
}

// ── http ───────────────────────────────────────────────────────────────────────────────────────────────────────
const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
// The app's own files (app/public). Styles, icons, fonts and the manifest are public (a Home Screen install fetches
// them before signing in); the scripts and the page need a sign-in.
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
  '.jpg': 'image/jpeg', '.html': 'text/html; charset=utf-8' };
const PUBLIC_FILE = /^\/(manifest\.webmanifest|favicon\.svg|css\/[\w.-]+\.css|icons\/[\w.-]+\.(?:png|svg))$/;
const APP_FILE = /^\/(js\/[\w.-]+\.js|vendor\/[\w.-]+\.(?:js|css))$/;
const FONT = /^\/fonts\/inter-([1-9]00)\.woff2$/;
/** A file, streamed (pages are not cached: a lesson's page changes when it is rebuilt). */
async function sendFile(res, file, maxAge = 300) {
  const st = await stat(file).catch(() => null);
  if (!st || st.isDirectory()) return send(res, 404, { error: 'not found' });
  const type = TYPES[extname(file)] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': type.startsWith('text/html') ? 'no-store' : `max-age=${maxAge}`, 'X-Content-Type-Options': 'nosniff' });
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

async function formData(req, max = MAX_UPLOAD + 64 * 1024) {
  let seen = 0;
  const guard = (chunk) => { seen += chunk.length; if (seen > max) req.destroy(new Error('request too large')); };
  req.on('data', guard);
  try { return await new Request('http://local/', { method: 'POST', headers: req.headers, body: Readable.toWeb(req), duplex: 'half' }).formData(); }
  finally { req.off('data', guard); }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://local');
    const p = url.pathname;
    const pub = PUBLIC_FILE.exec(p), font = FONT.exec(p);
    if (pub) return await sendFile(res, join(ROOT, 'app', 'public', pub[1]));
    if (font) return await sendFile(res, join(ROOT, 'node_modules', '@fontsource/inter/files', `inter-latin-${font[1]}-normal.woff2`), 86400);
    if (p === '/login' && req.method === 'POST') {
      return await serially('login', async () => {
        const form = await formData(req, 64 * 1024);
        // One attempt per second at most, and concurrent attempts do not share a slot: enough for a person, slow for guessing.
        const wait = Math.max(0, lastFail + 1000 - Date.now());
        if (wait) await new Promise((r) => setTimeout(r, wait));
        lastFail = Date.now();
        if (!passwordOk(form.get('password') || '')) { res.writeHead(303, { Location: '/?wrong=1' }); return res.end(); }
        const sid = randomBytes(24).toString('hex');
        sessions.add(sid);
        saveSessions();
        res.writeHead(303, { Location: '/', 'Set-Cookie': `sid=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=15552000` });
        return res.end();
      });
    }
    if (p === '/logout' && req.method === 'POST') {
      sessions.delete(cookie(req, 'sid'));
      saveSessions();
      res.writeHead(303, { Location: '/', 'Set-Cookie': 'sid=; Path=/; Max-Age=0' });
      return res.end();
    }
    if (!signedIn(req)) {
      if (p === '/') return send(res, 200, await loginPage(url.searchParams.has('wrong')), 'text/html; charset=utf-8');
      return send(res, 401, { error: 'sign in first' });
    }
    if (p === '/') return await sendFile(res, join(ROOT, 'app', 'public', 'index.html'));
    const app = APP_FILE.exec(p);
    if (app) return await sendFile(res, join(ROOT, 'app', 'public', app[1]), 0);
    if (p.startsWith('/api/review')) return await learning.route(req, res, url);
    if (p === '/api/settings') return send(res, 200, { settings: FREE_TEXT ? USER_SETTINGS : USER_SETTINGS.map(({ allowText, ...s }) => s), styles: STYLES, model: LLM });
    // The library as it is now (the app polls this only where its stream does not get through).
    if (p === '/api/jobs' && req.method === 'GET') return send(res, 200, libraryJson());
    // The library as it changes: all of it at once, then each change (GET /api/jobs's shapes: library, job, removed, status).
    if (p === '/api/events') {
      const stream = openStream(req, res, () => library.delete(stream));
      library.add(stream);
      return stream.write(sse('library', libraryJson()));
    }
    if (p === '/api/jobs' && req.method === 'POST') {
      // The body is read into memory, so its size is checked before reading it.
      const length = Number(req.headers['content-length']);
      if (!Number.isFinite(length)) return send(res, 411, { error: 'the upload needs a Content-Length' });
      if (length > MAX_UPLOAD + 64 * 1024) return send(res, 413, { error: `the file is larger than ${MAX_UPLOAD >> 20} MB` });
      const form = await formData(req);
      const file = form.get('file'), text = (form.get('text') || '').trim();
      if ((!file || !file.size) && !text) return send(res, 400, { error: 'add a file or paste the question' });
      if (file && file.size > MAX_UPLOAD) return send(res, 400, { error: `the file is larger than ${MAX_UPLOAD >> 20} MB` });
      if (!ledger.upload(USER, Number(process.env.APP_UPLOADS_PER_HOUR || 5))) return send(res, 429, { error: 'five uploads an hour at most; try again later' });
      const id = randomBytes(6).toString('hex'), dir = join(DATA, 'jobs', id);
      await mkdir(dir, { recursive: true });
      const job = { id, created: Date.now(), settings: cleanSettings(JSON.parse(form.get('settings') || '{}')), lessons: {} };
      if (file && file.size) {
        const ext = extname(file.name || '').toLowerCase();
        if (!MIME[ext]) return send(res, 400, { error: `unsupported file type "${ext}": use an image, a PDF or a text file` });
        await writeFile(join(dir, `upload${ext}`), Buffer.from(await file.arrayBuffer()));
        await downscale(join(dir, `upload${ext}`));
        Object.assign(job, { file: `upload${ext}`, name: String(file.name).slice(0, 80) });
      } else {
        await writeFile(join(dir, 'text.txt'), text.slice(0, 20000));
        job.name = text.slice(0, 60).replace(/\s+/g, ' ');
      }
      jobs.set(id, job);
      const task = readJob(job);
      task.job = id;
      enqueue(task);
      return send(res, 200, { id, job: JSON.parse(publicJson(job)) });
    }
    // Rename (PATCH { title }) or remove (DELETE) an upload; one with a lesson being made stays until it is done.
    const one = /^\/api\/jobs\/([a-f0-9]{12})$/.exec(p);
    if (one && (req.method === 'PATCH' || req.method === 'DELETE')) {
      const job = jobs.get(one[1]);
      if (!job) return send(res, 404, { error: 'no such upload' });
      if (req.method === 'PATCH') {
        const body = JSON.parse(await readBody(req, 1e4) || '{}');
        const title = String(body.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
        if (title) job.title = title; else delete job.title;
        changed(job, { now: true });
        return send(res, 200, { ok: true, job: JSON.parse(publicJson(job)) });
      }
      if (job.status === 'reading' || job.status === 'queued' || Object.values(job.lessons || {}).some((l) => ['queued', 'running'].includes(l.status))) {
        return send(res, 409, { error: 'A lesson is still being made for this upload. Remove it once it is done.' });
      }
      // A question being solved ahead is only a guess at what the student wants: it stops. Mark the job first, so
      // no lesson or prefetch can slip in while those stops are awaited.
      if (job.deleting) return send(res, 409, { error: 'this upload is already being removed' });
      job.deleting = true;
      await Promise.all([...prefetching].filter(([k]) => k.startsWith(`${job.id}:`)).map(([, x]) => { x.stop(); return x.done; }));
      jobs.delete(job.id);
      saves.cancel(job.id);
      announce(job.id);
      const folders = [...Object.keys(job.lessons || {}), 'solve'].map((part) => lessonFolder(job.id, part));
      await Promise.all([...folders.flatMap((f) => [join(DATA, 'lessons', f), join(ROOT, 'out', `${OUT_PREFIX}${f}`)]), join(DATA, 'jobs', job.id)]
        .map((d) => rm(d, { recursive: true, force: true, maxRetries: 3 }))); // retried: a save may land in it meanwhile
      return send(res, 200, { ok: true });
    }
    // Start solving a question ahead, because the student opened it (see prefetch).
    const pf = /^\/api\/jobs\/([a-f0-9]{12})\/questions\/([\w-]{1,24})\/prefetch$/.exec(p);
    if (pf && req.method === 'POST') {
      const job = jobs.get(pf[1]);
      if (!job || job.deleting || job.status !== 'ready' || !job.questions?.some((q) => q.id === pf[2])) return send(res, 404, { error: 'no such question' });
      return send(res, 200, { state: await prefetch(job, pf[2]) });
    }
    const m = /^\/api\/jobs\/([a-f0-9]{12})\/lessons$/.exec(p);
    if (m && req.method === 'POST') {
      const job = jobs.get(m[1]);
      if (!job || job.deleting || job.status !== 'ready') return send(res, 404, { error: 'no such job, or its questions are not read yet' });
      const body = JSON.parse(await readBody(req, 1e5) || '{}');
      if (!job.questions.some((q) => q.id === body.qid)) return send(res, 400, { error: 'no such question' });
      const r = await startLesson(job, body.qid, body.settings || job.settings);
      if (!r.ok) return send(res, r.status, { error: r.error });
      return send(res, 200, { ok: true, part: r.part, job: JSON.parse(publicJson(job)) });
    }
    const v = /^\/api\/jobs\/([a-f0-9]{12})\/lessons\/([a-z0-9-]+)\/video$/.exec(p);
    if (v && req.method === 'POST') {
      const job = jobs.get(v[1]), lesson = job?.lessons?.[v[2]];
      if (!lesson || lesson.status !== 'done') return send(res, 404, { error: 'no finished lesson there' });
      if (!lesson.mp4 || lesson.mp4.status === 'failed') {
        const r = startVideo(job, v[2]);
        if (r && !r.ok) return send(res, r.status, { error: r.error });
      }
      return send(res, 200, { ok: true });
    }
    // Where the student is in a lesson, so it resumes there (sent every few seconds while playing, and on leaving).
    const rs = /^\/api\/jobs\/([a-f0-9]{12})\/lessons\/([a-z0-9-]+)\/resume$/.exec(p);
    if (rs && req.method === 'POST') {
      const job = jobs.get(rs[1]), lesson = job?.lessons?.[rs[2]];
      if (!lesson) return send(res, 404, { error: 'no such lesson' });
      const body = JSON.parse(await readBody(req, 1e4) || '{}');
      const t = Number(body.t);
      if (!Number.isFinite(t) || t < 0) return send(res, 400, { error: 'bad time' });
      lesson.resume = { t: Math.round(t * 10) / 10, at: Date.now(), done: !!body.done && lesson.status === 'done' };
      job.opened = Date.now();
      changed(job, { quiet: true });
      learning.watched(job, rs[2], lesson);
      return send(res, 200, { ok: true });
    }
    // A small picture of the upload for the library: the photo itself, or the first page of a PDF.
    const cv = /^\/api\/jobs\/([a-f0-9]{12})\/cover\.jpg$/.exec(p);
    if (cv) {
      const job = jobs.get(cv[1]);
      if (!job?.file) return send(res, 404, { error: 'no file' });
      const dir = join(DATA, 'jobs', job.id), cover = join(dir, 'cover.jpg');
      if (!existsSync(cover)) await makeCover(join(dir, job.file), cover);
      return await sendFile(res, cover, 86400);
    }
    // A board thumbnail (from the board check's pictures, scaled down once).
    const th = /^\/lesson\/([a-f0-9]{12})\/([a-z0-9-]+)\/thumb\/(s\d+)\.jpg$/.exec(p);
    if (th) {
      const dir = partDir(th[1], th[2]);
      const full = join(dir, 'check', `${th[3]}.jpg`), small = join(dir, 'check', `thumb-${th[3]}.jpg`);
      if (!existsSync(full)) return send(res, 404, { error: 'not found' });
      if (!existsSync(small)) await run('ffmpeg', ['-v', 'error', '-y', '-i', full, '-vf', 'scale=480:-2', '-q:v', '5', small]);
      return await sendFile(res, existsSync(small) ? small : full, 86400);
    }
    // The tutor: the conversation of a lesson's question (GET), a new turn streamed back as JSON lines (POST), or a
    // fresh start (DELETE).
    const tu = /^\/api\/tutor\/([a-f0-9]{12})\/([a-z0-9-]+)$/.exec(p);
    if (tu) return await tutorRoute(req, res, tu[1], tu[2]);
    // Quizzes: a new round (POST .../quiz), or a reply to one question (POST .../quiz/answer).
    const qz = /^\/api\/tutor\/([a-f0-9]{12})\/([a-z0-9-]+)\/quiz(\/answer)?$/.exec(p);
    if (qz && req.method === 'POST') return await quizRoute(req, res, qz[1], qz[2], !!qz[3]);
    // Boards the student asked for: the changes made so far with their boards (GET), or a new one (POST).
    const ch = /^\/api\/jobs\/([a-f0-9]{12})\/lessons\/([a-z0-9-]+)\/changes$/.exec(p);
    if (ch) return await changeRoute(req, res, ch[1], ch[2]);
    // The student's ink on a lesson: every board's strokes (GET), or one board's (PUT { board, strokes }).
    const ink = /^\/api\/jobs\/([a-f0-9]{12})\/lessons\/([a-z0-9-]+)\/ink$/.exec(p);
    if (ink) return await inkRoute(req, res, ink[1], ink[2]);
    // A finished board as a picture (the board check's), for the crops the tutor gets and the study sheet.
    const bp = /^\/lesson\/([a-f0-9]{12})\/([a-z0-9-]+)\/board\/(s\d+)\.jpg$/.exec(p);
    if (bp) return await sendFile(res, join(partDir(bp[1], bp[2]), 'check', `${bp[3]}.jpg`), 3600);
    // A lesson that plays while it is written: its page, the boards that are ready (streamed as they come, live.events
    // ?from=<the first board the page lacks>; or as one answer, live.json, for a page that cannot stream), and each
    // board's audio.
    const lv = /^\/lesson\/([a-f0-9]{12})\/([a-z0-9-]+)\/(live|live\.json|live\.events|seg\/(\d+)\.m4a)$/.exec(p);
    if (lv) {
      const dir = partDir(lv[1], lv[2]);
      if (lv[3] === 'live') return await sendFile(res, join(dir, 'live.html'));
      if (lv[3] === 'live.events') {
        const job = jobs.get(lv[1]);
        if (!job?.lessons?.[lv[2]]) return send(res, 404, { error: 'no such lesson' });
        // A reconnecting page says which board it got last (Last-Event-ID); a new one says where it starts.
        const last = Number(req.headers['last-event-id']);
        return watchLive(req, res, job, lv[2], Number.isInteger(last) && last >= 0 ? last + 1 : Math.max(0, Number(url.searchParams.get('from')) || 0));
      }
      if (lv[3] === 'live.json') {
        const feed = liveFeed(dir, Number(url.searchParams.get('from')) || 0);
        return feed ? send(res, 200, feed) : send(res, 404, { error: 'not found' });
      }
      return await streamFile(req, res, join(dir, 'seg', `${lv[4]}.m4a`), 'audio/mp4');
    }
    // The lesson page itself and its narration (out/job-<id>-<part>/<part>/).
    const l = /^\/lesson\/([a-f0-9]{12})\/([a-z0-9-]+)\/(index\.html|audio\.m4a|audio\.wav)?$/.exec(p);
    if (l) {
      const file = join(partDir(l[1], l[2]), l[3] || 'index.html');
      if (!l[3] || l[3] === 'index.html') return await sendFile(res, file);
      return await streamFile(req, res, file, l[3].endsWith('.m4a') ? 'audio/mp4' : 'audio/wav');
    }
    // What a lesson page loads: the engine's runtime and style, KaTeX, three.js and the fonts (nothing else).
    const asset = /^\/(engine\/(?:runtime\.js|style\.css)|node_modules\/(?:katex\/dist|@fontsource\/(?:inter|caveat|jetbrains-mono)|three\/build|perfect-freehand\/dist\/esm)\/[\w./@-]+)$/.exec(p);
    if (asset && !p.includes('..')) return await sendFile(res, join(ROOT, asset[1]), 3600);
    const f = /^\/files\/([a-f0-9]{12})\/([a-z0-9-]+)\/(video\.mp4|subs\.srt)$/.exec(p);
    if (f) return await streamFile(req, res, join(partDir(f[1], f[2]), f[3]), f[3].endsWith('.mp4') ? 'video/mp4' : 'text/plain; charset=utf-8');
    send(res, 404, { error: 'not found' });
  } catch (e) {
    if (req.aborted || res.destroyed || res.writableEnded) return;
    console.error(e);
    if (res.headersSent) res.destroy();
    else send(res, 500, { error: e.message });
  }
});

/** A lesson's output folder: out/job-<id>-<part>/<part>/ (lessons made before that layout: out/job-<id>/<part>/).
 * Every instance from this checkout shares out/, so one on another data folder (APP_DATA) names its folders with
 * a prefix of its own (OUT_PREFIX) and never writes, serves or deletes another's lessons. */
function partDir(jobId, part) {
  const dir = join(ROOT, 'out', `${OUT_PREFIX}${lessonFolder(jobId, part)}`, part);
  if (OUT_PREFIX) return dir;
  const old = join(ROOT, 'out', `job-${jobId}`, part);
  return existsSync(dir) || !existsSync(old) ? dir : old;
}
const run = (cmd, args) => new Promise((done) => spawn(cmd, args, { stdio: 'ignore' }).on('close', done).on('error', () => done(-1)));
async function makeCover(src, out) {
  if (src.endsWith('.pdf')) {
    await run('pdftoppm', ['-f', '1', '-l', '1', '-jpeg', '-scale-to', '480', '-singlefile', src, out.replace(/\.jpg$/, '')]);
  } else if (/\.(jpe?g|png|webp|gif|heic)$/i.test(src)) {
    await run('ffmpeg', ['-v', 'error', '-y', '-i', src, '-vf', 'scale=480:-2', '-frames:v', '1', '-q:v', '5', out]);
  }
}

/** Videos and narration support range requests, so the browser can seek. */
async function streamFile(req, res, file, type) {
  const st = await stat(file).catch(() => null);
  if (!st?.isFile()) return send(res, 404, { error: 'not found' });
  const size = st.size, range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (range) {
    let start, end = size - 1;
    if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])); }
    else { const suffix = Number(range[2]); start = suffix ? Math.max(0, size - suffix) : size; }
    if (!Number.isFinite(start) || start < 0 || start >= size || end < start) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
    return createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' });
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

async function readBody(req, max) {
  let n = 0;
  const chunks = [];
  for await (const c of req) { n += c.length; if (n > max) throw new Error('request too large'); chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');
}
/** Runs fn after every earlier fn of the same key has finished: one read-modify-write of a file at a time. */
const queues = new Map();
function serially(key, fn) {
  const done = (queues.get(key) || Promise.resolve()).then(fn);
  const tail = done.catch(() => {});
  queues.set(key, tail);
  tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return done;
}
// Ink is stored per lesson: app-data/jobs/<id>/ink/<part>.json = { [board]: strokes }. A stroke is kept only in the
// shape the app draws: integers for coordinates, a known colour, and up to 4000 points per stroke.
const INK_COLORS = new Set(['#ffffff', '#ffd166', '#5ab8ff', '#ff7aa8']);
function cleanStroke(s) {
  if (!Array.isArray(s?.pts) || !s.pts.length) return null;
  const pts = s.pts.filter((q) => Array.isArray(q)).slice(0, 4000)
    .map((q) => [Math.round(Number(q[0])) || 0, Math.round(Number(q[1])) || 0, Math.round((Number(q[2]) || 0.5) * 100) / 100]);
  if (!pts.length) return null;
  return { n: Math.max(1, Math.round(Number(s.n)) || 1), tool: s.tool === 'hl' ? 'hl' : 'pen', color: INK_COLORS.has(s.color) ? s.color : '#ffffff',
    w: Math.min(40, Math.max(1, Number(s.w) || 3)), pen: !!s.pen, pts };
}
async function inkRoute(req, res, jobId, part) {
  const job = jobs.get(jobId);
  if (!job?.lessons?.[part]) return send(res, 404, { error: 'no such lesson' });
  const dir = join(DATA, 'jobs', job.id, 'ink'), file = join(dir, `${part}.json`);
  const load = () => readFile(file, 'utf8').then(JSON.parse, (e) => { if (e.code === 'ENOENT') return {}; throw e; });
  if (req.method === 'GET') return send(res, 200, await load());
  if (req.method !== 'PUT') return send(res, 405, { error: 'GET or PUT' });
  const body = JSON.parse(await readBody(req, 4e6) || '{}');
  if (!/^s\d{1,4}$/.test(body.board || '') || !Array.isArray(body.strokes)) return send(res, 400, { error: 'board and strokes' });
  const strokes = body.strokes.slice(0, 1000).map(cleanStroke).filter(Boolean);
  await serially(file, async () => {
    const all = await load();
    if (strokes.length) all[body.board] = strokes; else delete all[body.board];
    await mkdir(dir, { recursive: true });
    await writeAtomic(file, JSON.stringify(all));
  });
  send(res, 200, { ok: true });
}

/** Where a lesson's plan is: a streamed lesson keeps it with its pages, a whole one in its lesson folder. */
function tutorContext(job, part) {
  const l = job.lessons?.[part];
  if (!l) return null;
  const ctx = lessonContextFiles({ planFiles: [join(partDir(job.id, part), 'ai', 'plan.json'),
    join(DATA, 'lessons', lessonFolder(job.id, part), `${part}.json`), join(DATA, 'lessons', `job-${job.id}`, `${part}.json`)],
    solvedDir: join(DATA, 'jobs', job.id, 'solved'), qid: l.qid });
  return ctx && { ...ctx, qid: l.qid };
}

// One turn at a time per question: a second message while the tutor is answering is refused, not queued.
const tutorBusy = new Set();
async function tutorRoute(req, res, jobId, part) {
  const job = jobs.get(jobId);
  const ctx = job && tutorContext(job, part);
  if (!ctx) return send(res, 404, { error: 'the tutor joins once the first boards are written' });
  const dir = join(DATA, 'jobs', job.id);
  if (req.method === 'GET') return send(res, 200, { turns: loadSession(dir, ctx.qid).turns.map(({ usage, text, ...t }) => (t.role === 'user' ? { ...t, text } : t)) });
  if (req.method === 'DELETE') {
    const session = loadSession(dir, ctx.qid);
    session.turns = [];
    saveSession(dir, session);
    return send(res, 200, { ok: true });
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'GET, POST or DELETE' });
  const body = JSON.parse(await readBody(req, 1.5e6) || '{}');
  const intent = ['lost', 'circle', 'check'].includes(body.intent) ? body.intent : null;
  const message = String(body.message || '').slice(0, 2000), screen = String(body.screen || '').slice(0, 9000);
  const where = String(body.where || '').slice(0, 160), about = String(body.about || '').slice(0, 300);
  const image = typeof body.image === 'string' && body.image.length < 1.2e6 && /^[A-Za-z0-9+/=]+$/.test(body.image) ? body.image : null;
  if (!message && !intent) return send(res, 400, { error: 'say something' });
  const key = `${job.id}:${ctx.qid}`;
  if (tutorBusy.has(key)) return send(res, 409, { error: 'the tutor is still answering' });
  tutorBusy.add(key);
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Accel-Buffering': 'no' });
  // Every event goes to the app as one JSON line; what the student saw is kept for the chat history.
  const shown = [];
  const send1 = (e) => {
    if (e.type === 'dropped') { console.log(`tutor ${job.id}/${ctx.qid}: note not drawn (${e.why}): ${e.body}`); return; }
    shown.push(e);
    res.write(`${JSON.stringify(e)}\n`);
  };
  const messages = tutorMessages({ record: questionRecord(ctx), turns: loadSession(dir, ctx.qid).turns, screen, message, intent, image, learner: learning.profile(job, part) });
  const vet = { scope: calcScope(ctx.plan), values: turnValues(ctx.plan, screen, message) };
  const tags = tagStream();
  const abort = new AbortController();
  res.on('close', () => { if (!res.writableFinished) abort.abort(); }); // the student left: stop paying for the answer
  try {
    // Thinking only where it pays (tutorEffort); an APP_TUTOR with its own "#effort" keeps it.
    const r = await stream(process.env.APP_TUTOR || DEFAULT_LLM, { stage: 'tutor', system: TUTOR_SYSTEM, messages, maxTokens: 2048, effort: tutorEffort({ intent, image }), signal: abort.signal, wait: 10 * 60e3 },
      (d) => vetEvents(tags.push(d), vet).forEach(send1));
    vetEvents(tags.end(), vet).forEach(send1);
    const at = Date.now();
    const said = { lost: "I didn't understand here.", check: 'Check my work.' }[intent] ?? 'Explain this.';
    const session = loadSession(dir, ctx.qid);
    session.turns.push({ role: 'user', text: message || said, intent, where, about, at },
      { role: 'assistant', text: r.text, shown, at, usage: r.usage, ms: r.ms, firstMs: r.firstMs, image: !!image });
    saveSession(dir, session);
    learning.tutorTurn(job, part, ctx, { intent, where, shown });
    console.log(`tutor ${job.id}/${ctx.qid}: ${r.usage.input ?? '?'} in (${r.usage.cached ?? 0} cached), ${r.usage.output ?? '?'} out, ${r.usage.thinking ?? 0} thinking, first text ${r.firstMs} ms, ${r.ms} ms${image ? ', with a picture' : ''}, ${dollars(r.usage.cost)}`);
    res.write(`${JSON.stringify({ type: 'done' })}\n`);
  } catch (e) {
    if (!abort.signal.aborted) console.error(`tutor: ${e.message}`);
    res.write(`${JSON.stringify({ type: 'error', error: e.needResponse ? 'The tutor did not answer in time.' : 'The tutor could not answer just now. Try again.' })}\n`);
  } finally {
    tutorBusy.delete(key);
    res.end();
  }
}

// ── changes to a lesson: another way (new boards after one) and slower (a board written again) ─────────────────
// Stored in the lesson's folder as changes.json; each change's boards are segments (seg/<k>.*, k from 1000 up).
const changing = new Set();
async function changeRoute(req, res, jobId, part) {
  const job = jobs.get(jobId), l = job?.lessons?.[part];
  const ctx = job && tutorContext(job, part);
  if (!ctx) return send(res, 404, { error: 'no such lesson' });
  const dir = partDir(job.id, part), file = join(dir, 'changes.json');
  const changes = await readFile(file, 'utf8').then(JSON.parse, () => []);
  if (req.method === 'GET') {
    const seg = async (k) => JSON.parse(await readFile(join(dir, 'seg', `${k}.json`), 'utf8'));
    return send(res, 200, { changes: await Promise.all(changes.map(async ({ usage, boards, ...c }) => ({ ...c, segs: await Promise.all(c.segs.map(seg)) }))) });
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'GET or POST' });
  if (l.status !== 'done') return send(res, 409, { error: 'The lesson can be changed once it is finished.' });
  const body = JSON.parse(await readBody(req, 1e5) || '{}');
  const kind = body.kind === 'slower' ? 'slower' : 'detour';
  const bi = Number(/^s(\d{1,3})$/.exec(body.board || '')?.[1]);
  if (!(bi >= 0 && bi < ctx.plan.boards.length)) return send(res, 400, { error: 'which board?' });
  if (changing.has(dir)) return send(res, 409, { error: 'A change is being made already.' });
  learning.changed(job, part, ctx, kind, bi);
  changing.add(dir);
  // The new boards are narrated with the lesson's own voice settings.
  const st = resolveSettings({ settings: { ...(l.settings || {}), ...(TTS_MODEL && { ttsModel: TTS_MODEL }) } });
  const align = aligner();
  const t0 = Date.now(), n = changes.reduce((a, c) => Math.max(a, c.id), 0) + 1;
  try {
    const r = await makeChange({ plan: ctx.plan, bi, kind, request: String(body.request || '').slice(0, 500), llm: TUTOR, n, outDir: dir,
      lesson: { voice: st.voice, pace: st.pace, pauseScale: st.pauseScale }, log: (m) => console.log(`${job.id}/${part}: ${m}`), align: (f, t) => align.align(f, t) });
    const change = { id: n, kind, after: `s${bi}`, title: r.boards[0].title, request: body.request || '', at: Date.now(), segs: r.segs.map((x) => x.k), usage: r.calls };
    changes.push(change);
    await writeAtomic(file, JSON.stringify(changes, null, 1));
    const tk = totals(r.calls);
    console.log(`change ${job.id}/${part} #${n} (${kind}): ${r.segs.length} board(s), ${((Date.now() - t0) / 1000).toFixed(1)} s; ${tk.input} in (${tk.cached} cached), ${tk.output} out, ${tk.thinking} thinking, ${dollars(tk.cost)} + narration`);
    const { usage, ...pub } = change;
    send(res, 200, { change: { ...pub, segs: r.segs } });
  } catch (e) {
    console.error(`change: ${e.message}`);
    send(res, 500, { error: 'The new board could not be made just now.' });
  } finally { align.close(); changing.delete(dir); }
}

// ── quizzes: questions whose answers were computed by code ─────────────────────────────────────────────────────
// Rounds are kept with the tutor's conversation; a round gets harder after two correct answers, easier after none.
async function quizRoute(req, res, jobId, part, answering) {
  const job = jobs.get(jobId);
  const ctx = job && tutorContext(job, part);
  if (!ctx) return send(res, 404, { error: 'the quiz needs the lesson' });
  const dir = join(DATA, 'jobs', job.id);
  const body = JSON.parse(await readBody(req, 1e5) || '{}');
  const session = loadSession(dir, ctx.qid);
  session.quizzes ||= [];
  if (!answering) {
    const last = session.quizzes.at(-1);
    const right = last ? last.questions.filter((q) => q.result?.correct).length : 0;
    const level = last ? Math.min(3, Math.max(1, last.level + (right >= 2 ? 1 : right === 0 ? -1 : 0))) : 1;
    const asked = session.quizzes.flatMap((r) => r.questions.map((q) => q.text)).slice(-12);
    try {
      const r = await makeRound({ plan: ctx.plan, solved: ctx.solved, llm: TUTOR, level, asked, log: (m) => console.log(m) });
      if (!r.questions.length) return send(res, 502, { error: 'No question passed the check this time. Try again.' });
      const current = loadSession(dir, ctx.qid);
      current.quizzes ||= [];
      const round = { id: current.quizzes.length + 1, level, at: Date.now(), questions: r.questions, usage: r.usage };
      current.quizzes.push(round);
      saveSession(dir, current);
      console.log(`quiz ${job.id}/${ctx.qid} round ${round.id} (level ${level}): ${r.questions.length} kept, ${r.dropped} dropped; ${r.usage.input ?? '?'} in (${r.usage.cached ?? 0} cached), ${r.usage.output ?? '?'} out, ${r.usage.thinking ?? 0} thinking, ${(r.ms / 1000).toFixed(1)} s, ${dollars(r.usage.cost)}`);
      return send(res, 200, { round: round.id, level, questions: round.questions.map(publicQuestion) });
    } catch (e) {
      console.error(`quiz: ${e.message}`);
      return send(res, 502, { error: 'The quiz could not be made just now.' });
    }
  }
  const q = session.quizzes.find((r) => r.id === Number(body.round))?.questions.find((x) => x.id === body.id);
  if (!q) return send(res, 404, { error: 'no such question' });
  const reveal = !!body.reveal;
  if (!reveal) q.tries = (q.tries || 0) + 1;
  const result = reveal ? { correct: false } : checkReply(q, String(body.reply || '').slice(0, 60));
  if (!q.result?.correct) q.result = result;
  saveSession(dir, session);
  // Two tries, then the answer and how to get it (its numbers traced to that question's own computed facts).
  const done = result.correct || reveal || q.tries >= 2;
  learning.quizAnswer(job, part, ctx, q, result, done);
  const answer = q.answer.option ? `${q.answer.option}) ${q.options['ABCDEFGH'.indexOf(q.answer.option)]}` : `${+Number(q.answer.value).toPrecision(4)}${q.unit ? ` ${q.unit}` : ''}`;
  send(res, 200, { correct: result.correct, why: result.why || null, mistake: result.mistake?.says || null, done,
    ...(done && { answer, explain: vetEvents([{ type: 'text', text: q.explain }], { scope: {}, values: questionValues(q) }) }) });
}

async function loginPage(wrong) {
  const head = (await readFile(join(ROOT, 'app', 'public', 'index.html'), 'utf8')).split('<link rel="stylesheet"')[0].replace(/<html[^>]*>|<!doctype html>/gi, '');
  return `<!doctype html><html lang="en">${head}<link rel="stylesheet" href="/css/app.css"></head><body>
<main class="login"><form method="post" action="/login" class="card">
  <img src="/icons/apple-touch-icon.png" alt="">
  <div><h1>Explainer Studio</h1><p class="muted">Any question, explained step by step, with a tutor beside you.</p></div>
  <label class="field"><span>Password</span><input class="input" type="password" name="password" autofocus autocomplete="current-password" required></label>
  ${wrong ? '<p class="error small">That password is not right. Try again.</p>' : ''}
  <button class="btn primary block" type="submit">Sign in</button>
</form></main></body></html>`;
}

/** First free port from `from`, so the app never collides with another service on the VPS. */
function freePort(from) {
  return new Promise((ok) => {
    const s = netServer().once('error', () => ok(freePort(from + 1))).once('listening', () => s.close(() => ok(from)));
    s.listen(from, '0.0.0.0');
  });
}

const port = Number(process.env.PORT) || await freePort(8787);
server.listen(port, '0.0.0.0', () => {
  const ips = Object.values(networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address);
  console.log(`Explainer Studio on port ${port}: ${ips.map((ip) => `http://${ip}:${port}`).join('  ') || `http://localhost:${port}`}`);
  console.log(`models: ${SOLVER} (solve), ${PLANNER} (write), ${READ_LLM} (list questions)`);
});
// Lessons finished before their boards were kept with them get them now, once, in the background.
for (const j of jobs.values()) {
  for (const [part, l] of Object.entries(j.lessons || {})) {
    if (l.status === 'done' && l.page && !l.boards) { l.boards = (await pageInfo(join(partDir(j.id, part), 'index.html'))).boards; changed(j); }
  }
}
