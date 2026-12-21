// Job lifecycle manager: uploads, topic lessons, lesson/video queues, caching, SSE announcements, and cleanup.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { copyFile, cp, link, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pickCourse } from '../engine/ai/course.mjs';
import { extractQuestions, readTypedQuestion } from '../engine/ai/extract.mjs';
import { atEffort } from '../engine/ai/provider.mjs';
import { questionFingerprint, solutionKey } from '../engine/shared/question.mjs';
import { designSummary, topicKey } from '../engine/ai/topic.mjs';
import { lessonContextFiles } from '../engine/ai/tutor.mjs';
import { createSnapshotPool } from '../engine/render.mjs';
import { partId, resolveSettings, settingsFor } from '../engine/settings.mjs';
import { createLruCache, readJsonSafe } from '../engine/shared/fs.mjs';
import { isKokoroModel, isLibraModel, libraStyle } from '../engine/tts.mjs';
import { send } from './http.mjs';
import { createLiveWatcher } from './jobs/live.mjs';
import { downscale, ensureCoverBackground as ensureCoverBg, liveCount, makeCover as makeCoverFile, pageInfo, pruneOrphans as pruneOrphanDirs } from './jobs/media.mjs';
import { createRunner } from './jobs/runner.mjs';
import { lessonConcepts } from './learner.mjs';
import { CACHE_VERSION, planStyleKey } from './ledger.mjs';
import { lessonText } from './memory.mjs';
import { accountSummary, quotaCheck } from './entitlements.mjs';
import { clip } from './sqlite.mjs';
import { applyEvent, coalesce, writeAtomic } from './state.mjs';

const RESTARTED = 'interrupted by a server restart';
export const MAX_UPLOAD = 20 * 1024 * 1024;
export const userSettingsFor = (narrator) => settingsFor(narrator).filter((s) => s.group !== 'Models' && !(s.key === 'tone' && isKokoroModel(narrator)));
export const isJobBusy = (job) => Boolean(job?.deleting || ['reading', 'queued'].includes(job?.status)
  || Object.values(job?.lessons || {}).some((l) => ['queued', 'running'].includes(l.status) || ['queued', 'running'].includes(l.mp4?.status)));

// A question's lessons are shared by its fingerprint (exact or near-exact text); a topic's by its words, level and depth.
const lessonKey = (q, constants) => (q.teach ? topicKey(q.teach) : questionFingerprint(q, constants));
const cacheKeyFor = (fpExact, style, sig) => createHash('sha256').update(JSON.stringify([fpExact, style, CACHE_VERSION, sig])).digest('hex').slice(0, 24);

async function linkTree(src, dst) {
  await mkdir(dst, { recursive: true });
  for (const entry of await readdir(src, { withFileTypes: true })) {
    const from = join(src, entry.name), to = join(dst, entry.name);
    if (entry.isDirectory()) await linkTree(from, to);
    else if (entry.isFile()) {
      await link(from, to).catch((e) => {
        if (e.code === 'EEXIST') return;
        return copyFile(from, to);
      });
    }
  }
}

async function saveCacheBundle(srcDir, cacheDir, planPath = null) {
  await mkdir(dirname(cacheDir), { recursive: true });
  const tmp = `${cacheDir}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const old = `${cacheDir}.${process.pid}.${randomBytes(4).toString('hex')}.old`;
  let movedOld = false;
  try {
    await linkTree(srcDir, tmp);
    const bundledPlan = join(tmp, 'ai', 'plan.json');
    if (planPath && !existsSync(bundledPlan) && existsSync(planPath)) {
      await mkdir(join(tmp, 'ai'), { recursive: true });
      await link(planPath, bundledPlan).catch((e) => (e.code === 'EEXIST' ? undefined : copyFile(planPath, bundledPlan)));
    }
    if (existsSync(cacheDir)) await rename(cacheDir, old).then(() => { movedOld = true; }).catch(() => {});
    try { await rename(tmp, cacheDir); }
    catch (e) {
      if (!existsSync(join(cacheDir, 'index.html'))) {
        if (movedOld) { await rename(old, cacheDir).then(() => { movedOld = false; }).catch(() => {}); }
        throw e;
      }
    }
  } finally {
    if (movedOld) await rm(old, { recursive: true, force: true }).catch(() => {});
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

export function createJobManager({ config, db, ledger, sse, memory = null }) {
  const { ROOT, DATA, OUT, SHARED_SOLVED, WATCHDOG_MS } = config;
  const ENGINE = resolve(ROOT, config.ENGINE), CACHE_DIR = join(DATA, 'cache', 'lessons');
  const activeUserSettings = userSettingsFor(config.NARRATOR), libraNarration = isLibraModel(config.NARRATOR);

  let learning = null, revClock = 0, announceTimer = null, shuttingDown = false;
  const jobs = new Map(), jobsByUser = new Map(), pubCache = createLruCache(500);
  const lastStatus = new Map(), toAnnounce = new Set(), removedUsers = new Map(), inFlight = new Map(), savingCacheKeys = new Set();
  const activeCacheKeys = () => new Set([...[...inFlight.values()].map((f) => f.cacheKey).filter(Boolean), ...savingCacheKeys]);
  const snapshots = createSnapshotPool({ out: OUT, idleMs: Number(process.env.APP_BROWSER_IDLE_MS) || 45000 });

  const lessonFolder = (jobId, part) => `job-${jobId}-${part}`;
  const partDir = (jobId, part) => join(OUT, lessonFolder(jobId, part), part);
  const savedArgs = (command, dir, part) => [command, dir, '--only', part, '--live-plan'];
  const resolveCachePaths = (row) => {
    const p = row?.plan_path;
    if (!p) return { bundleDir: null, planFile: null };
    try {
      if (statSync(p).isDirectory()) {
        const planFile = join(p, 'ai', 'plan.json');
        return { bundleDir: existsSync(join(p, 'index.html')) ? p : null, planFile: existsSync(planFile) ? planFile : null };
      }
    } catch { return { bundleDir: null, planFile: null }; }
    const srcOut = partDir(row.source_job, row.source_part);
    return { bundleDir: existsSync(join(srcOut, 'index.html')) ? srcOut : null, planFile: existsSync(p) ? p : null };
  };
  const indexJob = (job) => { if (!job?.id) return; const uid = job.userId || 'owner'; (jobsByUser.get(uid) || (jobsByUser.set(uid, new Set()), jobsByUser.get(uid))).add(job.id); };
  const unindexJob = (id, uid) => { const s = jobsByUser.get(uid); if (s) { s.delete(id); if (!s.size) jobsByUser.delete(uid); } };
  const resolveUser = (user, fallbackUid = 'owner') => {
    if (user && typeof user === 'object') return user;
    const uid = typeof user === 'string' ? user : fallbackUid;
    return db?.getUserById?.(uid) || { id: uid, role: uid === 'owner' ? 'owner' : 'student', plan: uid === 'owner' ? 'owner' : 'free', email: uid === 'owner' ? 'owner@local' : '', name: uid };
  };

  const { pushLive, watchLive } = createLiveWatcher({ partDir });
  const { enqueue, openLog, position, queueStats, runCli, runCmd, killAll } = createRunner({
    root: ROOT, dataDir: DATA, engine: ENGINE, outDir: OUT, watchdogMs: WATCHDOG_MS, parallel: config.PARALLEL || 3,
    onQueueShift: (jobId) => { if (jobs.has(jobId)) announce(jobId); },
    onTaskFail: (task, e) => {
      const job = jobs.get(task.job), part = String(task.part || '').split(':')[0], lesson = part && job?.lessons?.[part];
      if (lesson && ['queued', 'running'].includes(lesson.status)) {
        Object.assign(lesson, { status: 'failed', stage: 'Failed', error: e.message });
        if (lesson.ref) ledger.finish(lesson.ref);
        changed(job, { now: true });
      }
    },
  });

  function cleanSettings(raw = {}) {
    const out = {};
    for (const s of activeUserSettings) {
      let v = raw[s.key];
      if (v === undefined || v === '') continue;
      if (s.type === 'boolean') out[s.key] = v === true || v === 'true' || v === 'on';
      else if (s.type === 'number') { const n = Number(v); if (Number.isFinite(n)) out[s.key] = Math.min(s.max, Math.max(s.min, n)); }
      else if (s.type === 'choice') {
        if (libraNarration && s.key === 'voice') v = String(v).trim().toLowerCase();
        if (libraNarration && s.key === 'tone') { const low = String(v).trim().toLowerCase(); v = low in s.choices ? low : libraStyle(v); }
        if (v in s.choices || (s.allowText && config.FREE_TEXT_SETTINGS && String(v).length <= 200)) out[s.key] = String(v);
      }
    }
    return out;
  }

  const audioSig = (raw = {}) => {
    const st = resolveSettings({ settings: { ...(raw || {}), ...(config.NARRATOR && { ttsModel: config.NARRATOR }) } });
    return JSON.stringify([st.voice.model, st.voice.name, st.voice.style, st.values.speed, st.values.gaps, st.values.pauseLength, st.values.subtitles]);
  };

  function dropBrokenSolutions(job, qid) {
    const q = job.questions?.find((x) => x.id === qid), dir = join(DATA, 'jobs', job.id, 'solved');
    const files = [
      ...(existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith(`${qid}-`)).map((n) => join(dir, n)) : []),
      ...(q ? [join(SHARED_SOLVED, `${solutionKey(q, job.constants)}.json`)] : []),
    ];
    for (const f of files.filter((x) => existsSync(x))) {
      try { JSON.parse(readFileSync(f, 'utf8')); }
      catch { rmSync(f, { force: true }); console.log(`removed a solution cut off by a restart: ${f}`); }
    }
  }

  mkdirSync(join(DATA, 'jobs'), { recursive: true });
  mkdirSync(join(DATA, 'lessons'), { recursive: true });
  mkdirSync(CACHE_DIR, { recursive: true });
  const savedResumes = db?.getAllResumes ? db.getAllResumes() : new Map();
  for (const job of db?.listAllJobs ? db.listAllJobs() : []) {
    if (!job?.id) continue;
    const id = job.id, dir = join(DATA, 'jobs', id);
    if (existsSync(dir)) for (const tmp of readdirSync(dir).filter((n) => n.endsWith('.tmp'))) rmSync(join(dir, tmp), { force: true });
    for (const [part, r] of Object.entries(savedResumes.get(id) || {})) {
      if (job.lessons?.[part] && (!job.lessons[part].resume || (r.at || 0) >= (job.lessons[part].resume.at || 0))) {
        job.lessons[part].resume = r; job.opened = Math.max(job.opened || 0, r.at || 0);
      }
    }
    let fixed = false;
    if (['queued', 'reading'].includes(job.status)) { Object.assign(job, { status: 'failed', error: RESTARTED }); fixed = true; }
    for (const l of Object.values(job.lessons || {})) {
      if (['queued', 'running'].includes(l.status)) {
        Object.assign(l, { status: 'failed', stage: 'Failed', error: RESTARTED });
        dropBrokenSolutions(job, l.qid); fixed = true;
      }
      if (l.mp4 && ['queued', 'running'].includes(l.mp4.status)) { l.mp4 = { status: 'failed' }; fixed = true; }
    }
    if (job.prefetch) { delete job.prefetch; fixed = true; } // solving ahead was removed; old jobs drop its state
    jobs.set(id, job); indexJob(job);
    if (fixed) {
      try { db?.upsertJob?.(job.userId || 'owner', job); } catch (e) { console.error(`db sync ${id}: ${e.message}`); }
    }
  }

  const saves = coalesce(async (id) => {
    const job = jobs.get(id);
    if (!job) return;
    try { db?.upsertJob?.(job.userId || 'owner', job); }
    catch (e) { if (jobs.has(id)) throw e; }
  }, config.SAVE_MS);

  const publicJob = (job) => pubCache.getOrSet(job.id, () => ({
    ...job,
    lessons: Object.fromEntries(Object.entries(job.lessons || {}).map(([part, { ref, end, log, ...l }]) => [part, l.status === 'queued' ? { ...l, position: position(job.id, part) } : l])),
  }));

  const focusCtxFor = (uid) => (learning?.personalFocusContext ? learning.personalFocusContext(uid) : undefined);

  // Attach per-student personalFocus onto a fresh shallow copy so pubCache and in-memory jobs stay clean.
  const publicJobFor = (user, job, focusCtx = undefined) => {
    if (!job) return job;
    const pub = publicJob(job);
    if (!pub?.lessons || !learning?.personalFocus) return pub;
    const entries = Object.entries(pub.lessons);
    if (!entries.length) return pub;
    const uid = typeof user === 'string' ? user : (user?.id || job.userId || 'owner');
    const ctx = focusCtx === undefined ? focusCtxFor(uid) : focusCtx;
    let any = false;
    const lessons = {};
    for (const [part, l] of entries) {
      const q = pub.questions?.find((x) => x.id === l.qid);
      const focus = learning.personalFocus(uid, q ? lessonConcepts({ question: q }) : [], ctx);
      if (focus) { lessons[part] = { ...l, personalFocus: focus }; any = true; }
      else lessons[part] = l;
    }
    return any ? { ...pub, lessons } : pub;
  };

  function statusForUser(user) {
    const u = resolveUser(user);
    const summary = db ? accountSummary(db, u) : null;
    return { ...queueStats(), credits: summary?.credits ?? null, ...(summary && { account: summary }) };
  }

  function listForUser(user) {
    const uids = user?.role === 'owner' ? new Set(['owner', ...(user.id ? [user.id] : [])]) : new Set(user?.id ? [user.id] : []);
    const ids = new Set();
    for (const uid of uids) for (const id of jobsByUser.get(uid) || []) ids.add(id);
    return [...ids].map((id) => jobs.get(id)).filter(Boolean).sort((a, b) => b.created - a.created);
  }

  const libraryPayload = (user) => {
    const uid = typeof user === 'string' ? user : (user?.id || 'owner');
    const list = listForUser(user);
    const focusCtx = list.length ? focusCtxFor(uid) : undefined;
    return { jobs: list.map((j) => publicJobFor(uid, j, focusCtx)), ...statusForUser(user) };
  };

  function announce(id, uid = null) {
    pubCache.delete(id); toAnnounce.add(id);
    if (uid) removedUsers.set(id, uid);
    announceTimer ||= setTimeout(() => {
      announceTimer = null;
      const ids = [...toAnnounce]; toAnnounce.clear();
      if (!sse.clientCount()) { removedUsers.clear(); return; }
      const touched = new Set(), focusByUser = new Map();
      const focusFor = (u) => {
        if (!focusByUser.has(u)) focusByUser.set(u, focusCtxFor(u));
        return focusByUser.get(u);
      };
      for (const x of ids) {
        const job = jobs.get(x);
        if (job) {
          const u = job.userId || 'owner';
          removedUsers.delete(x); touched.add(u);
          if (sse.clientCount(u)) sse.pushToUser(u, 'job', publicJobFor(u, job, focusFor(u)));
        } else {
          const u = removedUsers.get(x); removedUsers.delete(x);
          if (u) { touched.add(u); if (sse.clientCount(u)) sse.pushToUser(u, 'removed', { id: x }); }
        }
      }
      for (const u of touched) {
        if (!sse.clientCount(u)) { lastStatus.delete(u); continue; }
        const status = statusForUser(u), sJson = JSON.stringify(status);
        if (sJson !== lastStatus.get(u)) { lastStatus.set(u, sJson); sse.pushToUser(u, 'status', status); }
      }
    }, 50);
    announceTimer.unref?.();
  }

  function changed(job, { now = false, quiet = false } = {}) {
    if (quiet) pubCache.delete(job.id);
    else { job.rev = revClock = Math.max(revClock + 1, Date.now()); announce(job.id); }
    saves.save(job.id, now);
  }

  function updateResume(job, part, resume) {
    const lesson = job?.lessons?.[part];
    if (!lesson) return;
    lesson.resume = resume; job.opened = Math.max(job.opened || 0, resume.at || Date.now());
    pubCache.delete(job.id);
    if (db?.upsertResume) db.upsertResume(job.id, part, resume);
    else changed(job, { quiet: true });
  }

  const failure = (r, state) => (r.stalled ? `stopped: nothing happened for ${WATCHDOG_MS / 60e3} minutes` : state.end?.ok === false ? state.end.error : r.lastError || `stopped (exit ${r.code})`);

  async function writeLessonFile(dir, job, settings, extra = {}) {
    await mkdir(dir, { recursive: true });
    const { explanation: _, ...rest } = settings;
    await writeAtomic(join(dir, 'lesson.json'), JSON.stringify({
      title: job.name, short: job.subject ? `Grademaxx · ${job.subject}` : 'Grademaxx',
      questions: join(DATA, 'jobs', job.id, 'questions.json'),
      settings: { ...rest, solver: config.SOLVER_MODEL, planner: config.PLANNER_MODEL, ...(config.TTS_MODEL && { ttsModel: config.TTS_MODEL }) },
      solved: join(DATA, 'jobs', job.id, 'solved'), sharedSolved: SHARED_SOLVED, ...extra,
    }, null, 1));
  }

  const findBundleHit = (fp, cacheStyle, curAudioSig) => {
    const validHit = fp && db?.findLessonCache ? db.findLessonCache({
      fp, style: cacheStyle, cacheVersion: CACHE_VERSION, audioSig: curAudioSig,
      accept: (row) => { const c = resolveCachePaths(row); return Boolean(c.bundleDir || c.planFile); },
    }) : null;
    const resolvedHit = validHit ? resolveCachePaths(validHit) : null;
    const bundleMatch = Boolean(validHit && resolvedHit?.bundleDir
      && (validHit.audio_sig ?? audioSig(jobs.get(validHit.source_job)?.lessons?.[validHit.source_part]?.settings || {})) === curAudioSig);
    return { validHit, resolvedHit, bundleMatch };
  };

  const isTopicCached = (user, { topic, knows = '', depth = 'standard', settings = {} }) => {
    if (!db?.findLessonCache) return false;
    const uid = user?.id || 'owner', s = cleanSettings(settings);
    const variant = memory?.lessonVariant(uid) || '';
    const fp = topicKey({ topic: clip(topic, 160), knows: clip(knows, 300), depth: ['short', 'standard', 'deep'].includes(depth) ? depth : 'standard' });
    return findBundleHit(fp, planStyleKey('topic', s, null, variant), audioSig(s)).bundleMatch;
  };

  async function startLesson(job, qid, settings, { user = null, skipFlight = false } = {}) {
    if (job.deleting) return { ok: false, status: 409, error: 'this upload is being removed' };
    const q0 = job.questions?.find((x) => x.id === qid), s = cleanSettings(settings);
    const explanation = q0?.teach ? 'topic' : s.explanation || 'teach', part = partId(qid, explanation);
    const lessonDir = join(DATA, 'lessons', lessonFolder(job.id, part));
    job.lessons ||= {};
    if (['queued', 'running'].includes(job.lessons[part]?.status)) return { ok: true, part };

    const uid = user?.id || job.userId || 'owner', userObj = resolveUser(user, uid);
    const variant = memory?.lessonVariant(uid) || '';
    const cacheStyle = planStyleKey(explanation, s, q0?.key, variant);

    const finishFromCache = async (srcDir, { planPathFallback = null } = {}) => {
      if (job.deleting) return { ok: false, status: 409, error: 'this upload is being removed' };
      const dir = partDir(job.id, part);
      job.lessons[part] = { qid, explanation, settings: s, status: 'running', stage: 'Copying the lesson', progress: 50 };
      try {
        if (resolve(srcDir) !== resolve(dir)) { await rm(dir, { recursive: true, force: true }); await linkTree(srcDir, dir); }
        const planCopy = join(dir, 'ai', 'plan.json');
        if (planPathFallback && !existsSync(planCopy) && existsSync(planPathFallback)) {
          await mkdir(join(planCopy, '..'), { recursive: true });
          await link(planPathFallback, planCopy).catch((e) => (e.code === 'EEXIST' ? undefined : copyFile(planPathFallback, planCopy)));
        }
      } catch (e) { delete job.lessons[part]; throw e; }
      if (job.deleting) {
        await rm(dir, { recursive: true, force: true }).catch(() => {});
        delete job.lessons[part];
        return { ok: false, status: 409, error: 'this upload is being removed' };
      }
      const live = existsSync(join(dir, 'live.json')), info = await pageInfo(join(dir, 'index.html'));
      const design = designSummary(await readJsonSafe(join(dir, 'ai', 'design.json'))); // a topic lesson's goal and what comes next
      const solved = await readJsonSafe(join(dir, 'ai', 'answer.json')); // what the student's own answer is checked against
      job.lessons[part] = {
        qid, explanation, settings: s, status: 'done', stage: 'Ready', progress: 100, cached: true, fromCache: true, ...(design && { design }), ...(solved && { solved }),
        page: live ? `/lesson/${job.id}/${part}/live` : `/lesson/${job.id}/${part}/`,
        live: live || undefined, built: live ? await liveCount(dir) : undefined, seconds: info.seconds, boards: info.boards,
      };
      db?.recordUsage?.({ userId: uid, kind: 'lesson', jobId: job.id, part, model: 'cache', usd: 0, fromCache: 1, ms: 0 });
      changed(job, { now: true });
      return { ok: true, cached: true, part };
    };

    const curAudioSig = audioSig(s);
    const fp = q0 && db?.findLessonCache ? lessonKey(q0, job.constants) : null;
    const { resolvedHit, bundleMatch } = findBundleHit(fp, cacheStyle, curAudioSig);
    if (bundleMatch) return finishFromCache(resolvedHit.bundleDir, { planPathFallback: resolvedHit.planFile });

    const flightKey = fp?.exact ? `${fp.exact}\0${cacheStyle}\0${curAudioSig}` : null;
    const existingFlight = !skipFlight && flightKey ? inFlight.get(flightKey) : null;
    if (existingFlight) {
      job.lessons[part] = { qid, explanation, settings: s, status: 'queued', stage: 'Waiting for an identical lesson', progress: 0, coalesced: true };
      changed(job, { now: true });
      existingFlight.promise.then(async (res) => {
        if (job.deleting || shuttingDown) return;
        if (res?.ok && res.cacheDir && existsSync(join(res.cacheDir, 'index.html'))) {
          try { await finishFromCache(res.cacheDir, { planPathFallback: res.planFile }); return; }
          catch (e) { console.warn(`coalesced cache serve failed for ${job.id}:${part}: ${e.message}`); }
        }
        delete job.lessons[part];
        const fb = await startLesson(job, qid, settings, { user, skipFlight: true });
        if (!fb?.ok && !job.deleting) {
          job.lessons[part] = { qid, explanation, settings: s, status: 'failed', stage: 'Failed', error: fb?.error || 'could not start lesson' };
          changed(job, { now: true });
        }
      }).catch((e) => {
        if (job.deleting || shuttingDown) return;
        job.lessons[part] = { qid, explanation, settings: s, status: 'failed', stage: 'Failed', error: e.message };
        changed(job, { now: true });
      });
      return { ok: true, part, coalesced: true };
    }

    const reusePlan = resolvedHit?.planFile || null;
    const qCheck = quotaCheck(db, userObj, reusePlan ? 'narrate' : 'lesson');
    if (!qCheck.ok) return qCheck;

    const ref = `${reusePlan ? 'narrate' : 'lesson'}:${job.id}:${part}:${Date.now()}`, most = config.ACTIVE_LESSONS || 10;
    if (!ledger.start(uid, ref, most)) return { ok: false, status: 429, error: `${most} lessons are already waiting or being made; wait for one to finish` };

    let resolveFlight = null;
    const flightCacheKey = fp?.exact ? cacheKeyFor(fp.exact, cacheStyle, curAudioSig) : null;
    const flight = flightKey ? { promise: new Promise((r) => { resolveFlight = r; }), resolve: null, done: false, cacheKey: flightCacheKey } : null;
    if (flight) flight.resolve = resolveFlight;
    const finishFlight = (val) => {
      if (!flight || flight.done) return;
      flight.done = true;
      if (inFlight.get(flightKey) === flight) inFlight.delete(flightKey);
      resolveFlight(val);
    };
    if (flight) inFlight.set(flightKey, flight);

    job.lessons[part] = {
      qid, explanation, settings: s, status: 'queued', progress: 0, ref, ...(reusePlan && { reused: true }), ...(variant && { variant }),
      stage: reusePlan ? 'Waiting to record the narration' : 'Waiting for the previous lesson',
    };
    changed(job, { now: true });

    const runEngine = async (lesson, args) => {
      lesson.end = null;
      const log = await openLog(job.id, part);
      const r = await runCli(args, { log, onEvent: (e) => { applyEvent(lesson, e); if (e.type === 'board') pushLive(partDir(job.id, part), lesson, e.published); changed(job); } });
      log.end();
      return r;
    };
    const succeeded = (r, lesson) => r.code === 0 && !r.stalled && lesson.end?.ok === true;
    const fail = (lesson, r) => {
      Object.assign(lesson, { status: 'failed', stage: 'Failed', error: failure(r, lesson) });
      if (lesson.ref) ledger.finish(lesson.ref);
      changed(job, { now: true });
      if (lesson.live) pushLive(partDir(job.id, part), lesson);
      finishFlight({ ok: false });
    };
    const completeLesson = async (lesson, dir, { summaryName, extra = {}, isReused = false }) => {
      if (lesson.ref) ledger.finish(lesson.ref);
      const plan = join(lessonDir, `${part}.json`), copy = join(dir, 'ai', 'plan.json');
      if (existsSync(plan)) { await mkdir(join(copy, '..'), { recursive: true }); await cp(plan, copy); }
      if (isReused) lesson.solved ||= await readJsonSafe(join(dirname(reusePlan), 'answer.json')) || undefined;
      if (lesson.solved && existsSync(dirname(copy))) await writeAtomic(join(dirname(copy), 'answer.json'), JSON.stringify(lesson.solved)); // shared with the lesson's cached copies
      const info = await pageInfo(join(dir, 'index.html'));
      Object.assign(lesson, { status: 'done', stage: 'Ready', progress: 100, seconds: info.seconds, boards: info.boards, took: Math.round((Date.now() - lesson.started) / 1000), ...extra });
      const summary = await readJsonSafe(join(dir, 'ai', summaryName)), corrected = summary?.corrected?.after || (summary?.corrected && summary.question);
      if (!isReused && summary) db?.recordLessonRun?.({ jobId: job.id, part, userId: job.userId || 'owner', style: lesson.explanation, firstBoard: lesson.timeline?.['first board'] ?? null, summary });
      const q = job.questions.find((x) => x.id === qid);
      if (corrected && q) Object.assign(q, { text: corrected.text, options: corrected.options, corrected: true });
      const planPath = existsSync(copy) ? copy : plan;
      let sharedDir = null, sharedPlan = planPath;
      if ((q || q0) && planPath && existsSync(planPath)) {
        const targetQ = q || q0;
        const targetFp = lessonKey(targetQ, job.constants);
        const targetStyle = planStyleKey(lesson.explanation || 'teach', lesson.settings || {}, targetQ.key, lesson.variant || '');
        const targetSig = audioSig(lesson.settings || {});
        const cacheKey = cacheKeyFor(targetFp.exact, targetStyle, targetSig);
        const candidateDir = join(CACHE_DIR, cacheKey);
        savingCacheKeys.add(cacheKey);
        try {
          if (existsSync(join(dir, 'index.html'))) {
            try { await saveCacheBundle(dir, candidateDir, planPath); sharedDir = candidateDir; sharedPlan = join(candidateDir, 'ai', 'plan.json'); }
            catch (e) { console.warn(`could not store shared cache bundle ${cacheKey}: ${e.message}`); }
          }
          db?.putLessonCache?.({
            key: cacheKey, fp: targetFp, style: targetStyle, cacheVersion: CACHE_VERSION,
            sourceJob: job.id, sourcePart: part, planPath: sharedDir || planPath, audioSig: targetSig,
          });
        } finally { savingCacheKeys.delete(cacheKey); }
      }
      if (!isReused) db?.recordUsage?.({ userId: job.userId || 'owner', kind: 'lesson', jobId: job.id, part, model: config.PLANNER_MODEL, usage: lesson.usage, fromCache: 0, ms: Date.now() - (lesson.started || Date.now()) });
      else db?.recordUsage?.({ userId: uid, kind: 'lesson', jobId: job.id, part, model: 'cache', usd: lesson.usage?.usd || 0, fromCache: 1, ms: Date.now() - lesson.started });
      changed(job, { now: true });
      return { cacheDir: sharedDir, planFile: sharedPlan };
    };

    const live = async () => {
      try {
        const lesson = job.lessons[part], dir = partDir(job.id, part);
        Object.assign(lesson, { status: 'running', stage: 'Starting', started: Date.now(), live: true, built: 0, page: `/lesson/${job.id}/${part}/live` });
        changed(job, { now: true });
        await writeLessonFile(lessonDir, job, s, { learner: lessonText(lesson.variant) || undefined });
        const r = await runEngine(lesson, ['live', lessonDir, '--only', qid, ...(q0?.teach ? [] : ['--explanation', explanation])]);
        lesson.built = Math.max(lesson.built || 0, await liveCount(dir));
        if (!succeeded(r, lesson)) return fail(lesson, r);
        const saved = await completeLesson(lesson, dir, { summaryName: 'live-summary.json' });
        finishFlight({ ok: true, cacheDir: saved.cacheDir, planFile: saved.planFile });
        pushLive(dir, lesson);
        if (process.env.APP_LIVE_CHECK !== '0') { // pictures of the finished boards, for thumbnails and the study sheet
          const snap = () => (config.ENGINE === 'engine/cli.mjs' ? snapshots.snapshot(dir, { sheet: false }).catch(() => {}) : runCli(['snapshot', dir]).catch(() => {}));
          enqueue(Object.assign(snap, { job: job.id, part: `${part}:snap` }), 'snapshot');
        }
      } catch (e) { finishFlight({ ok: false }); throw e; }
    };

    const narrateAgain = async () => {
      try {
        const lesson = job.lessons[part], dir = partDir(job.id, part);
        Object.assign(lesson, { status: 'running', step: 'recording', stage: 'Recording the narration', started: Date.now() });
        changed(job, { now: true });
        await writeLessonFile(lessonDir, job, s);
        await rm(dir, { recursive: true, force: true });
        await cp(reusePlan, join(lessonDir, `${part}.json`));
        const solution = join(SHARED_SOLVED, `${solutionKey(q0, job.constants)}.json`), mine = join(DATA, 'jobs', job.id, 'solved');
        if (existsSync(solution) && !(await readdir(mine).catch(() => [])).some((n) => n.startsWith(`${qid}-`))) { await mkdir(mine, { recursive: true }); await cp(solution, join(mine, `${qid}-shared.json`)); }
        const r = await runEngine(lesson, [...savedArgs('check', lessonDir, part), '--rebuild']);
        if (!succeeded(r, lesson) || !(await stat(join(dir, 'index.html')).then((st) => st.mtimeMs >= lesson.started, () => false))) return fail(lesson, r);
        const saved = await completeLesson(lesson, dir, { summaryName: 'summary.json', isReused: true, extra: { page: `/lesson/${job.id}/${part}/`, mp4: null } });
        finishFlight({ ok: true, cacheDir: saved.cacheDir, planFile: saved.planFile });
      } catch (e) { finishFlight({ ok: false }); throw e; }
    };

    enqueue(Object.assign(reusePlan ? narrateAgain : live, { job: job.id, part }), reusePlan ? 'narrate' : 'model');
    return { ok: true, part };
  }

  function startVideo(job, part, { user = null } = {}) {
    if (job.deleting) return { ok: false, status: 409, error: 'this upload is being removed' };
    const lesson = job.lessons[part], uid = user?.id || job.userId || 'owner', userObj = resolveUser(user, uid);
    const qCheck = quotaCheck(db, userObj, 'video');
    if (!qCheck.ok) return qCheck;
    lesson.mp4 = { status: 'queued' };
    changed(job, { now: true });
    const task = async () => {
      const started = Date.now();
      lesson.mp4.status = 'running'; changed(job);
      const log = await openLog(job.id, `${part}-mp4`), run = {};
      const r = await runCli(savedArgs('render', join(DATA, 'lessons', lessonFolder(job.id, part)), part), { log, onEvent: (e) => applyEvent(run, e) });
      log.end();
      const fresh = await stat(join(partDir(job.id, part), 'video.mp4')).then((st) => st.mtimeMs > started, () => false);
      lesson.mp4 = r.code === 0 && run.end?.ok && fresh ? { status: 'done', url: `/files/${job.id}/${part}/video.mp4` } : { status: 'failed' };
      if (lesson.mp4.status === 'done') db?.recordUsage?.({ userId: uid, kind: 'video', jobId: job.id, part, model: 'render', ms: Date.now() - started });
      changed(job, { now: true });
    };
    enqueue(Object.assign(task, { job: job.id, part: `${part}:mp4` }), 'render');
    return null;
  }

  async function fileUnderCourse(job, uid) {
    const courses = memory?.get(uid).courses || [];
    if (!courses.length || 'courseId' in job) return;
    const t0 = Date.now();
    try {
      const { course, usage } = await pickCourse({ name: job.name, subject: job.subject, questions: job.questions, topics: job.topics || [], courses, llm: atEffort(config.EXTRACT_MODEL, 'none') });
      if (usage) db?.recordUsage?.({ userId: uid, kind: 'file', jobId: job.id, model: config.EXTRACT_MODEL, usage, fromCache: 0, ms: Date.now() - t0 });
      if (!course || 'courseId' in job || job.deleting || !memory.get(uid).courses.some((c) => c.id === course.id)) return;
      Object.assign(job, { courseId: course.id, filed: 'auto' });
      changed(job, { now: true });
    } catch (e) { console.warn(`could not file upload ${job.id} under a course: ${e.message}`); }
  }

  function setCourse(job, courseId) {
    const uid = job.userId || 'owner';
    if (courseId && !memory?.get(uid).courses.some((c) => c.id === courseId)) return false;
    job.courseId = courseId || '';
    delete job.filed;
    changed(job, { now: true });
    return true;
  }

  function registerJob(job, courseId) {
    jobs.set(job.id, job); indexJob(job);
    if (courseId != null && !setCourse(job, String(courseId))) delete job.courseId;
    return job;
  }

  async function createText(user, { text, settings = {}, courseId = null }) {
    const id = randomBytes(6).toString('hex'), dir = join(DATA, 'jobs', id);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'text.txt'), text.slice(0, 20000));
    const job = registerJob({ id, userId: user.id, created: Date.now(), settings: cleanSettings(settings), lessons: {}, questions: [], name: text.slice(0, 60).replace(/\s+/g, ' ') }, courseId);
    enqueue(readJob(job, user), 'extract');
    return job;
  }

  async function createUpload(user, { file, ext, settings = {}, courseId = null }) {
    const id = randomBytes(6).toString('hex'), dir = join(DATA, 'jobs', id), uploadPath = join(dir, `upload${ext}`);
    const buf = Buffer.from(await file.arrayBuffer());
    const sha256 = createHash('sha256').update(buf).digest('hex');
    await mkdir(dir, { recursive: true });
    await writeFile(uploadPath, buf);
    await downscale(uploadPath);
    const job = registerJob({ id, userId: user.id, created: Date.now(), settings: cleanSettings(settings), lessons: {}, questions: [], file: `upload${ext}`, name: String(file.name).slice(0, 80) }, courseId);
    ensureCoverBg(DATA, job, runCmd);
    enqueue(readJob(job, user, { sha256 }), 'extract');
    return job;
  }

  async function createTopic(user, { topic, course = '', knows = '', depth = 'standard', settings = {}, courseId = null }) {
    const id = randomBytes(6).toString('hex'), dir = join(DATA, 'jobs', id);
    await mkdir(dir, { recursive: true });
    const t = { topic: clip(topic, 160), course: clip(course, 80), knows: clip(knows, 300), depth: ['short', 'standard', 'deep'].includes(depth) ? depth : 'standard' };
    const text = [t.topic, t.course && `Course: ${t.course}`, t.knows && `Starting point: ${t.knows}`, `Depth: ${t.depth}`].filter(Boolean).join('\n');
    const questions = [{ id: 't01', text, options: [], teach: t }];
    const job = registerJob({ id, userId: user.id, created: Date.now(), settings: cleanSettings(settings), lessons: {}, questions, name: t.topic.slice(0, 60), kind: 'topic', status: 'ready', ...(t.course && { subject: t.course }) }, courseId);
    const rollback = async () => {
      const ownerUid = job.userId || 'owner';
      jobs.delete(job.id); unindexJob(job.id, ownerUid);
      pubCache.delete(job.id); saves.cancel(job.id);
      db?.purgeJobData?.(job.id); announce(job.id, ownerUid);
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    };
    try {
      await writeFile(join(dir, 'text.txt'), text);
      await writeAtomic(join(dir, 'questions.json'), JSON.stringify({ name: job.name, questions }, null, 1));
      const r = await startLesson(job, 't01', job.settings, { user });
      if (!r.ok) { await rollback(); return r; }
      return { job, ...r };
    } catch (e) {
      await rollback();
      throw e;
    }
  }

  function dropCourse(uid, courseId) {
    for (const id of jobsByUser.get(uid) || []) {
      const job = jobs.get(id);
      if (job?.courseId === courseId) { delete job.courseId; delete job.filed; changed(job, { now: true }); }
    }
  }

  function readJob(job, user = null, { sha256 = null } = {}) {
    job.status = 'reading'; job.questions ||= [];
    changed(job, { now: true });
    const uid = user?.id || job.userId || 'owner';
    return Object.assign(async () => {
      const t0 = Date.now();
      try {
        const dir = join(DATA, 'jobs', job.id);
        const rawText = !job.file ? await readFile(join(dir, 'text.txt'), 'utf8') : null;
        // One clearly-posed typed problem needs no reader: the lesson starts at once.
        const typed = !job.file && readTypedQuestion(rawText);
        if (typed) {
          Object.assign(job, { status: 'ready', questions: [typed], read: 'typed' });
          await writeAtomic(join(dir, 'questions.json'), JSON.stringify({ name: job.name, constants: '', questions: job.questions }, null, 1));
          changed(job, { now: true });
          fileUnderCourse(job, uid);
          await startLesson(job, typed.id, job.settings, { user });
          return;
        }
        const contentHash = sha256 || (rawText != null ? createHash('sha256').update(rawText).digest('hex') : null);
        const cacheKey = contentHash ? `v2:${contentHash}` : null;
        const cached = cacheKey && db?.getExtractCache ? db.getExtractCache(cacheKey) : null;
        const applyExtracted = async (set, fromCache) => {
          if (set.kind === 'notes') {
            Object.assign(job, {
              kind: 'notes', status: 'ready', subject: set.subject || '', constants: set.constants || '',
              ...(set.title && !job.title && { title: set.title }),
              notes: { summary: set.summary || '', formulas: set.formulas || [], traps: set.traps || [], exams: set.exams || [] },
              topics: set.topics, questions: set.topics,
            });
          } else {
            Object.assign(job, { status: 'ready', subject: set.subject || '', constants: set.constants || '', questions: set.questions });
          }
          await writeAtomic(join(dir, 'questions.json'), JSON.stringify({ name: job.name, file: job.file ? join(dir, job.file) : undefined, constants: set.constants || '', questions: job.questions }, null, 1));
          db?.recordUsage?.({ userId: uid, kind: 'extract', jobId: job.id, model: fromCache ? 'cache' : config.EXTRACT_MODEL, ...(fromCache ? { usd: 0 } : { usage: set.usage }), fromCache: fromCache ? 1 : 0, ms: Date.now() - t0 });
          changed(job, { now: true });
          fileUnderCourse(job, uid);
          if (set.kind !== 'notes' && set.questions.length === 1) await startLesson(job, set.questions[0].id, job.settings, { user });
        };
        if (cached && (cached.questions?.length || cached.topics?.length)) {
          await applyExtracted(cached, true);
          return;
        }
        const set = await extractQuestions({
          file: job.file ? join(dir, job.file) : null, text: job.file ? null : rawText, llm: config.EXTRACT_MODEL,
          onQuestion: (q, hdr) => {
            if (hdr?.subject && !job.subject) job.subject = hdr.subject;
            if (hdr?.constants && !job.constants) job.constants = hdr.constants;
            if (hdr?.kind === 'notes') { job.kind = 'notes'; if (hdr.title && !job.title) job.title = hdr.title; }
            if (!job.questions.some((x) => x.id === q.id)) job.questions.push(q);
            changed(job);
          },
        });
        if (cacheKey && db?.putExtractCache) {
          const clean = set.kind === 'notes'
            ? { kind: 'notes', title: set.title || '', subject: set.subject || '', summary: set.summary || '', constants: set.constants || '', formulas: set.formulas || [], traps: set.traps || [], exams: set.exams || [], topics: set.topics }
            : { kind: 'questions', subject: set.subject || '', constants: set.constants || '', questions: set.questions };
          db.putExtractCache(cacheKey, clean);
        }
        await applyExtracted(set, false);
      } catch (e) { Object.assign(job, { status: 'failed', error: e.message }); changed(job, { now: true }); }
    }, { job: job.id });
  }

  async function purgeUnreferencedSharedSolutions(deletedJob) {
    if (!existsSync(SHARED_SOLVED) || !deletedJob.questions?.length) return;
    const stillUsed = new Set();
    for (const other of jobs.values()) for (const q of other.questions || []) { try { stillUsed.add(questionFingerprint(q, other.constants).exact); } catch {} }
    for (const q of deletedJob.questions) {
      let fp; try { fp = questionFingerprint(q, deletedJob.constants); } catch { continue; }
      if (stillUsed.has(fp.exact)) continue;
      await rm(join(SHARED_SOLVED, `${fp.exact}.json`), { force: true }).catch(() => {});
      const idxPath = join(SHARED_SOLVED, 'index', `${fp.loose}.json`), idx = await readJsonSafe(idxPath);
      if (Array.isArray(idx)) {
        const next = idx.filter((e) => e.key !== fp.exact);
        if (!next.length) await rm(idxPath, { force: true }).catch(() => {});
        else if (next.length !== idx.length) await writeAtomic(idxPath, JSON.stringify(next)).catch(() => {});
      }
    }
  }

  async function deleteJob(job) {
    if (job.deleting) return { ok: false, status: 409, error: 'this upload is already being removed' };
    if (isJobBusy(job)) return { ok: false, status: 409, error: 'A lesson is still being made for this upload. Remove it once it is done.' };
    job.deleting = true;
    const ownerUid = job.userId || 'owner';
    jobs.delete(job.id); unindexJob(job.id, ownerUid);
    pubCache.delete(job.id); saves.cancel(job.id);
    learning?.purgeJob?.(job);
    db?.purgeJobData?.(job.id);
    announce(job.id, ownerUid);
    const folders = [...Object.keys(job.lessons || {}), 'solve'].map((part) => lessonFolder(job.id, part));
    await Promise.all([
      purgeUnreferencedSharedSolutions(job),
      ...folders.flatMap((f) => [join(DATA, 'lessons', f), join(OUT, f)]).concat(join(DATA, 'jobs', job.id)).map((d) => rm(d, { recursive: true, force: true, maxRetries: 3 })),
    ]);
    return { ok: true };
  }

  async function purgeAccountCaches(userJobs) {
    const uploadIds = (userJobs || []).filter((j) => j?.id && j.kind !== 'topic').map((j) => j.id);
    if (!uploadIds.length || !db?.deleteLessonCacheByJobs) return 0;
    const removedKeys = db.deleteLessonCacheByJobs(uploadIds);
    const active = activeCacheKeys();
    let removed = 0;
    await Promise.all(removedKeys.filter((k) => k && !active.has(k)).map(async (k) => {
      await rm(join(CACHE_DIR, k), { recursive: true, force: true }).catch(() => {});
      removed++;
    }));
    return removed;
  }

  function tutorContext(job, part) {
    const l = job.lessons?.[part];
    if (!l) return null;
    const ctx = lessonContextFiles({
      planFiles: [join(partDir(job.id, part), 'ai', 'plan.json'), join(DATA, 'lessons', lessonFolder(job.id, part), `${part}.json`), join(DATA, 'lessons', `job-${job.id}`, `${part}.json`)],
      solvedDir: join(DATA, 'jobs', job.id, 'solved'), qid: l.qid,
    });
    return ctx && { ...ctx, qid: l.qid };
  }

  async function backfillBoards() {
    for (const j of jobs.values()) for (const [part, l] of Object.entries(j.lessons || {})) {
      if (l.status === 'done' && l.page && !l.boards) { l.boards = (await pageInfo(join(partDir(j.id, part), 'index.html'))).boards; changed(j); }
    }
  }

  function shutdown() {
    shuttingDown = true;
    clearTimeout(announceTimer); announceTimer = null;
    for (const [k, f] of inFlight) { if (!f.done) { f.done = true; f.resolve?.({ ok: false }); } inFlight.delete(k); }
    for (const id of saves.pending()) {
      saves.cancel(id);
      const job = jobs.get(id);
      try { if (job) db?.upsertJob?.(job.userId || 'owner', job); }
      catch (e) { console.error(`save ${id}: ${e.message}`); }
    }
    killAll(); sse.closeAll();
  }

  const canAccess = (user, job) => Boolean(job && user && (user.role === 'owner' || job.userId === user.id));
  const requireJob = (user, id, res, msg = 'not found') => { const job = jobs.get(id); if (canAccess(user, job)) return job; send(res, 404, { error: msg }); return null; };

  return {
    map: jobs, get: (id) => jobs.get(id) || null, setLearning: (l) => { learning = l; }, canAccess, requireJob,
    partDir, publicJob, publicJobFor, listForUser, libraryPayload, setCourse, dropCourse, changed, updateResume,
    createText, createUpload, createTopic, isTopicCached, isJobBusy, startLesson, startVideo, deleteJob, purgeAccountCaches,
    makeCover: (src, out) => makeCoverFile(src, out, runCmd), runCmd, watchLive, tutorContext, backfillBoards,
    pruneOrphans: (maxAgeMs, opts = {}) => pruneOrphanDirs({ out: OUT, dataDir: DATA, hasJob: (id) => jobs.has(id), maxAgeMs, db, activeCacheKeys: activeCacheKeys(), ...opts }),
    shutdown, closeAsync: () => snapshots.close(),
  };
}
