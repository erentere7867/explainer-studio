import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pickCourse } from '../engine/ai/course.mjs';
import { extractQuestions } from '../engine/ai/extract.mjs';
import { questionFingerprint, solutionKey } from '../engine/ai/solve.mjs';
import { lessonContextFiles } from '../engine/ai/tutor.mjs';
import { createSnapshotPool } from '../engine/render.mjs';
import { partId, resolveSettings, settingsFor } from '../engine/settings.mjs';
import { createLruCache, readJsonSafe } from '../engine/shared/fs.mjs';
import { isKokoroModel, isLibraModel, libraStyle } from '../engine/tts.mjs';
import { createLiveWatcher } from './jobs/live.mjs';
import { downscale, ensureCoverBackground as ensureCoverBg, liveCount, makeCover as makeCoverFile, pageInfo, pruneOrphans as pruneOrphanDirs } from './jobs/media.mjs';
import { createRunner } from './jobs/runner.mjs';
import { CACHE_VERSION, COSTS, lessonKeys, TOPIC_VERSION } from './ledger.mjs';
import { lessonText } from './memory.mjs';
import { accountSummary, quotaCheck } from './plans.mjs';
import { applyEvent, coalesce, writeAtomic, writeAtomicSync } from './state.mjs';

const topicRev = (explanation) => (explanation === 'topic' ? `v${TOPIC_VERSION}` : '');

const RESTARTED = 'interrupted by a server restart';
const PUB_CACHE_MAX = 500;
export const MAX_UPLOAD = 20 * 1024 * 1024;
// Kokoro has no tone to choose.
export const userSettingsFor = (narrator) => settingsFor(narrator)
  .filter((s) => s.group !== 'Models' && !(s.key === 'tone' && isKokoroModel(narrator)));

export function createJobManager({ config, db, ledger, sse, memory = null }) {
  const { ROOT, DATA, SHARED_SOLVED, OUT_PREFIX, WATCHDOG_MS } = config;
  const ENGINE = resolve(ROOT, config.ENGINE);
  const activeUserSettings = userSettingsFor(config.NARRATOR);
  const libraNarration = isLibraModel(config.NARRATOR);

  let learning = null, revClock = 0, announceTimer = null;
  const jobs = new Map(), jobsByUser = new Map(), pubCache = createLruCache(PUB_CACHE_MAX);
  const jsonDirty = new Set(), prefetching = new Map(), lastStatus = new Map(), toAnnounce = new Set();
  const snapshots = createSnapshotPool({ idleMs: Number(process.env.APP_BROWSER_IDLE_MS) || 45000 });

  const jobFile = (id) => join(DATA, 'jobs', id, 'job.json');
  const lessonFolder = (jobId, part) => `job-${jobId}-${part}`;
  const savedLessonArgs = (command, dir, part) => [command, dir, '--only', part, '--live-plan'];
  const indexJob = (job) => {
    if (!job?.id) return;
    const uid = job.userId || 'owner';
    (jobsByUser.get(uid) || (jobsByUser.set(uid, new Set()), jobsByUser.get(uid))).add(job.id);
  };
  const unindexJob = (id, uid) => {
    const set = jobsByUser.get(uid);
    if (set) { set.delete(id); if (!set.size) jobsByUser.delete(uid); }
  };
  const resolveUser = (user, fallbackUid = 'owner') => {
    if (user && typeof user === 'object') return user;
    const uid = typeof user === 'string' ? user : fallbackUid;
    return db?.getUserById?.(uid) || { id: uid, role: uid === 'owner' ? 'owner' : 'student', plan: uid === 'owner' ? 'owner' : 'free', email: uid === 'owner' ? 'owner@local' : '', name: uid };
  };

  function partDir(jobId, part) {
    const dir = join(ROOT, 'out', `${OUT_PREFIX}${lessonFolder(jobId, part)}`, part);
    if (OUT_PREFIX) return dir;
    const old = join(ROOT, 'out', `job-${jobId}`, part);
    return existsSync(dir) || !existsSync(old) ? dir : old;
  }

  const { pushLive, watchLive } = createLiveWatcher({ partDir });
  const runner = createRunner({
    root: ROOT, dataDir: DATA, engine: ENGINE, outPrefix: OUT_PREFIX, watchdogMs: WATCHDOG_MS, parallel: config.PARALLEL || 3,
    onQueueShift: (jobId) => { if (jobs.has(jobId)) announce(jobId); },
    onTaskFail: (task, e) => {
      const job = jobs.get(task.job), part = String(task.part || '').split(':')[0], lesson = part && job?.lessons?.[part];
      if (lesson && ['queued', 'running'].includes(lesson.status)) {
        Object.assign(lesson, { status: 'failed', stage: 'Failed', error: e.message });
        if (lesson.ref) { ledger.refund(lesson.ref); ledger.finish(lesson.ref); }
        changed(job, { now: true });
      }
    },
  });
  const { enqueue, openLog, position, queueStats, runCli, runCmd } = runner;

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

  // Load jobs from SQLite, hydrate playback resumes, and recover interrupted runs.
  mkdirSync(join(DATA, 'jobs'), { recursive: true });
  mkdirSync(join(DATA, 'lessons'), { recursive: true });
  const savedResumes = db?.getAllResumes ? db.getAllResumes() : new Map();
  for (const job of db?.listAllJobs ? db.listAllJobs() : []) {
    if (!job?.id) continue;
    const id = job.id, dir = join(DATA, 'jobs', id);
    if (existsSync(dir)) for (const tmp of readdirSync(dir).filter((n) => n.endsWith('.tmp'))) rmSync(join(dir, tmp), { force: true });
    for (const [part, r] of Object.entries(savedResumes.get(id) || {})) {
      if (job.lessons?.[part] && (!job.lessons[part].resume || (r.at || 0) >= (job.lessons[part].resume.at || 0))) {
        job.lessons[part].resume = r;
        job.opened = Math.max(job.opened || 0, r.at || 0);
      }
    }
    let fixed = false;
    if (['queued', 'reading'].includes(job.status)) { Object.assign(job, { status: 'failed', error: RESTARTED }); fixed = true; }
    for (const [part, l] of Object.entries(job.lessons || {})) {
      if (Array.isArray(l.log)) {
        if (!existsSync(runner.logFile(id, part))) { mkdirSync(join(dir, 'logs'), { recursive: true }); writeFileSync(runner.logFile(id, part), `${l.log.join('\n')}\n`); }
        delete l.log; fixed = true;
      }
      if (['queued', 'running'].includes(l.status)) {
        Object.assign(l, { status: 'failed', stage: 'Failed', error: RESTARTED });
        if (l.ref) ledger.refund(l.ref);
        dropBrokenSolutions(job, l.qid); fixed = true;
      }
      if (l.mp4 && ['queued', 'running'].includes(l.mp4.status)) { if (l.mp4.ref) ledger.refund(l.mp4.ref); l.mp4 = { status: 'failed' }; fixed = true; }
    }
    for (const [qid, pf] of Object.entries(job.prefetch || {})) {
      if (pf.status !== 'running') continue;
      job.prefetch[qid] = { ...pf, status: 'failed', error: RESTARTED };
      dropBrokenSolutions(job, qid); fixed = true;
    }
    jobs.set(id, job);
    indexJob(job);
    if (fixed) {
      try { db?.upsertJob?.(job.userId || 'owner', job); } catch (e) { console.error(`db sync ${id}: ${e.message}`); }
      if (existsSync(dir)) writeAtomicSync(jobFile(id), JSON.stringify(job));
    }
  }

  const saves = coalesce(async (id) => {
    const job = jobs.get(id);
    if (!job) return;
    try {
      db?.upsertJob?.(job.userId || 'owner', job);
      if (jsonDirty.delete(id)) {
        await mkdir(join(DATA, 'jobs', id), { recursive: true });
        await writeAtomic(jobFile(id), JSON.stringify(job));
      }
    } catch (e) { if (jobs.has(id)) throw e; }
  }, config.SAVE_MS);

  function publicJob(job) {
    return pubCache.getOrSet(job.id, () => {
      const lessons = Object.fromEntries(Object.entries(job.lessons || {}).map(([part, { ref, end, log, ...l }]) => [
        part, l.status === 'queued' ? { ...l, position: position(job.id, part) } : l,
      ]));
      const prefetch = job.prefetch && Object.fromEntries(Object.entries(job.prefetch).map(([q, x]) => [q, x.status]));
      return { ...job, lessons, prefetch };
    });
  }

  function statusForUser(user) {
    const u = resolveUser(user);
    const summary = db ? accountSummary(db, ledger, u, { allowPlanSwitch: config.ALLOW_PLAN_SWITCH }) : { credits: ledger.balance(u.id || 'owner') };
    const qs = queueStats();
    return { running: qs.running, queued: qs.queued, credits: summary.credits, ...(db && { account: summary }) };
  }

  function listForUser(user) {
    const uids = user?.role === 'owner' ? new Set(['owner', ...(user.id ? [user.id] : [])]) : new Set(user?.id ? [user.id] : []);
    const ids = new Set();
    for (const uid of uids) for (const id of jobsByUser.get(uid) || []) ids.add(id);
    return [...ids].map((id) => jobs.get(id)).filter(Boolean).sort((a, b) => b.created - a.created);
  }

  const libraryPayload = (user) => ({ jobs: listForUser(user).map(publicJob), ...statusForUser(user) });

  function announce(id) {
    pubCache.delete(id);
    toAnnounce.add(id);
    announceTimer ||= setTimeout(() => {
      announceTimer = null;
      const ids = [...toAnnounce]; toAnnounce.clear();
      if (!sse.clientCount()) return;
      const touched = new Set();
      for (const x of ids) {
        const job = jobs.get(x), uid = job?.userId || 'owner';
        touched.add(uid);
        if (job) sse.pushToUser(uid, 'job', publicJob(job));
        else sse.pushAll('removed', { id: x });
      }
      if (!touched.size) touched.add('owner');
      for (const uid of touched) {
        if (!sse.clientCount(uid)) { lastStatus.delete(uid); continue; }
        const status = statusForUser(uid), sJson = JSON.stringify(status);
        if (sJson !== lastStatus.get(uid)) { lastStatus.set(uid, sJson); sse.pushToUser(uid, 'status', status); }
      }
    }, 50);
    announceTimer.unref?.();
  }

  function changed(job, { now = false, quiet = false } = {}) {
    if (quiet) pubCache.delete(job.id);
    else { job.rev = revClock = Math.max(revClock + 1, Date.now()); announce(job.id); }
    if (now) jsonDirty.add(job.id);
    saves.save(job.id, now);
  }

  function updateResume(job, part, resume) {
    const lesson = job?.lessons?.[part];
    if (!lesson) return;
    lesson.resume = resume;
    job.opened = Math.max(job.opened || 0, resume.at || Date.now());
    pubCache.delete(job.id);
    if (db?.upsertResume) db.upsertResume(job.id, part, resume);
    else changed(job, { quiet: true });
  }

  const failure = (r, state) => (r.stalled ? `stopped: nothing happened for ${WATCHDOG_MS / 60e3} minutes`
    : state.end?.ok === false ? state.end.error : r.lastError || `stopped (exit ${r.code})`);

  async function writeLessonFile(dir, job, settings, extra = {}) {
    await mkdir(dir, { recursive: true });
    const { explanation: _, ...rest } = settings;
    await writeAtomic(join(dir, 'lesson.mjs'), `export default ${JSON.stringify({
      title: job.name, short: job.subject ? `Explainer Studio · ${job.subject}` : 'Explainer Studio',
      questions: join(DATA, 'jobs', job.id, 'questions.json'),
      settings: { ...rest, solver: config.SOLVER_MODEL, planner: config.PLANNER_MODEL, ...(config.TTS_MODEL && { ttsModel: config.TTS_MODEL }) },
      solved: join(DATA, 'jobs', job.id, 'solved'), sharedSolved: SHARED_SOLVED, ...extra,
    }, null, 1)};\n`);
  }

  function recordLessonUsageAndCache(job, part, lesson, q0, planPath, dir) {
    db?.recordUsage?.({
      userId: job.userId || 'owner', kind: 'lesson', jobId: job.id, part, model: config.PLANNER_MODEL,
      usage: lesson.usage, credits: COSTS[lesson.explanation] ?? COSTS.teach, fromCache: 0, ms: Date.now() - (lesson.started || Date.now()),
    });
    if (db?.putLessonCache && q0 && planPath && existsSync(planPath)) {
      db.putLessonCache({
        key: `${job.id}:${part}`, fp: questionFingerprint(q0, job.constants), style: [lesson.explanation || 'teach', lesson.variant, topicRev(lesson.explanation)].filter(Boolean).join('|'),
        cacheVersion: CACHE_VERSION, sourceJob: job.id, sourcePart: part, planPath,
        audioPath: existsSync(join(dir, 'audio.m4a')) ? join(dir, 'audio.m4a') : null, audioSig: audioSig(lesson.settings || {}),
      });
    }
  }

  function chargeCost(userObj, cost, ref) {
    if (userObj.role === 'owner' || userObj.id === 'owner') return ledger.debit('owner', cost, ref);
    return ledger.spend(ref, cost) ? { ok: true }
      : { ok: false, status: 503, error: 'the server has reached its lesson limit for today; try again tomorrow' };
  }

  async function startLesson(job, qid, settings, { user = null } = {}) {
    if (job.deleting) return { ok: false, status: 409, error: 'this upload is being removed' };
    const q0 = job.questions?.find((x) => x.id === qid);
    // A topic (a lesson with no pasted question) has one way of being taught, whatever style the student's questions use.
    const s = cleanSettings(settings), explanation = q0?.teach ? 'topic' : s.explanation || 'teach', part = partId(qid, explanation);
    const lessonDir = join(DATA, 'lessons', lessonFolder(job.id, part));
    job.lessons ||= {};
    if (['queued', 'running'].includes(job.lessons[part]?.status)) return { ok: true, part };

    const uid = user?.id || job.userId || 'owner', userObj = resolveUser(user, uid);
    const variant = memory?.lessonVariant(uid) || '', keyVariant = [variant, topicRev(explanation)].filter(Boolean).join('|');
    const cacheStyle = [explanation, keyVariant].filter(Boolean).join('|');
    const keys = q0 && lessonKeys(q0, s, job.constants, config.NARRATOR, keyVariant);
    const remember = (dir) => { if (keys) { ledger.remember(`full:${keys.full}`, dir); ledger.remember(`plan:${keys.plan}`, dir); } };

    const finishFromCachedDir = async (srcDir, { fromFuzzyCache = false, planPathFallback = null } = {}) => {
      if (job.deleting) return { ok: false, status: 409, error: 'this upload is being removed' };
      const dir = partDir(job.id, part);
      job.lessons[part] = { qid, explanation, settings: s, status: 'running', stage: 'Copying the lesson', progress: 50 };
      try {
        if (resolve(srcDir) !== resolve(dir)) { ledger.forget(dir); await rm(dir, { recursive: true, force: true }); await cp(srcDir, dir, { recursive: true }); }
        const planCopy = join(dir, 'ai', 'plan.json');
        if (planPathFallback && !existsSync(planCopy) && existsSync(planPathFallback)) {
          await mkdir(join(planCopy, '..'), { recursive: true }); await cp(planPathFallback, planCopy);
        }
      } catch (e) { delete job.lessons[part]; throw e; }
      const live = existsSync(join(dir, 'live.json')), info = await pageInfo(join(dir, 'index.html'));
      job.lessons[part] = {
        qid, explanation, settings: s, status: 'done', stage: 'Ready', progress: 100, cached: true, ...(fromFuzzyCache && { fromCache: true }),
        page: live ? `/lesson/${job.id}/${part}/live` : `/lesson/${job.id}/${part}/`,
        live: live || undefined, built: live ? await liveCount(dir) : undefined, seconds: info.seconds, boards: info.boards,
      };
      db?.recordUsage?.({ userId: uid, kind: 'lesson', jobId: job.id, part, model: 'cache', usd: 0, credits: 0, fromCache: 1, ms: 0 });
      changed(job, { now: true });
      return { ok: true, cached: true, part };
    };

    const hit = keys && ledger.cached(`full:${keys.full}`);
    if (hit && existsSync(join(hit, 'index.html'))) return await finishFromCachedDir(hit);

    const curAudioSig = audioSig(s);
    // A topic lesson is shared only for the same request word for word: a missing word there is a different starting point, not a misreading.
    const fp = q0 && db?.findLessonCache ? { ...questionFingerprint(q0, job.constants), ...(q0.teach && { loose: '' }) } : null;
    const fuzzyHit = fp ? db.findLessonCache({ fp, style: cacheStyle, cacheVersion: CACHE_VERSION, audioSig: curAudioSig }) : null;
    const fuzzyValid = fuzzyHit?.plan_path && existsSync(fuzzyHit.plan_path) ? fuzzyHit : null;
    if (fuzzyValid) {
      const srcSig = fuzzyValid.audio_sig ?? audioSig(jobs.get(fuzzyValid.source_job)?.lessons?.[fuzzyValid.source_part]?.settings || {});
      const srcOut = partDir(fuzzyValid.source_job, fuzzyValid.source_part);
      if (srcSig === curAudioSig && existsSync(join(srcOut, 'index.html'))) {
        return await finishFromCachedDir(srcOut, { fromFuzzyCache: true, planPathFallback: fuzzyValid.plan_path });
      }
    }

    const planHit = keys && ledger.cached(`plan:${keys.plan}`);
    const reusePlan = (planHit && existsSync(join(planHit, 'ai', 'plan.json')) ? join(planHit, 'ai', 'plan.json') : null) || fuzzyValid?.plan_path || null;
    const cost = reusePlan ? COSTS.narrate : (COSTS[explanation] ?? COSTS.teach);
    const qCheck = quotaCheck(db, ledger, userObj, reusePlan ? 'narrate' : 'lesson', cost);
    if (!qCheck.ok) return qCheck;

    const ref = `${reusePlan ? 'narrate' : 'lesson'}:${job.id}:${part}:${Date.now()}`, most = config.ACTIVE_LESSONS || 10;
    if (!ledger.start(uid, ref, most)) return { ok: false, status: 429, error: `${most} lessons are already waiting or being made; wait for one to finish` };
    const charged = chargeCost(userObj, cost, ref);
    if (!charged.ok) { ledger.finish(ref); return charged; }

    job.lessons[part] = {
      qid, explanation, settings: s, status: 'queued', progress: 0, ref, ...(reusePlan && { reused: true }), ...(variant && { variant }),
      stage: reusePlan ? 'Waiting to record the narration' : 'Waiting for the previous lesson',
    };
    ledger.forget(partDir(job.id, part));
    changed(job, { now: true });

    const runEngine = async (lesson, args) => {
      lesson.end = null;
      const log = await openLog(job.id, part);
      const r = await runCli(args, {
        log,
        onEvent: (e) => { applyEvent(lesson, e); if (e.type === 'board') pushLive(partDir(job.id, part), lesson, e.published); changed(job); },
      });
      log.end();
      return r;
    };
    const succeeded = (r, lesson) => r.code === 0 && !r.stalled && lesson.end?.ok === true;
    const fail = (lesson, r) => {
      Object.assign(lesson, { status: 'failed', stage: 'Failed', error: failure(r, lesson) });
      if (lesson.ref) { ledger.refund(lesson.ref); ledger.finish(lesson.ref); }
      changed(job, { now: true });
      if (lesson.live) pushLive(partDir(job.id, part), lesson);
    };

    const completeLesson = async (lesson, dir, { summaryName, extra = {}, isReused = false }) => {
      if (lesson.ref) ledger.finish(lesson.ref);
      const plan = join(lessonDir, `${part}.json`), copy = join(dir, 'ai', 'plan.json');
      if (existsSync(plan)) { await mkdir(join(copy, '..'), { recursive: true }); await cp(plan, copy); }
      remember(dir);
      const info = await pageInfo(join(dir, 'index.html'));
      Object.assign(lesson, { status: 'done', stage: 'Ready', progress: 100, seconds: info.seconds, boards: info.boards, took: Math.round((Date.now() - lesson.started) / 1000), ...extra });
      const summary = await readJsonSafe(join(dir, 'ai', summaryName));
      const corrected = summary?.corrected?.after || (summary?.corrected && summary.question);
      const q = job.questions.find((x) => x.id === qid);
      if (corrected && q) Object.assign(q, { text: corrected.text, options: corrected.options, corrected: true });
      if (!isReused) recordLessonUsageAndCache(job, part, lesson, q || q0, existsSync(copy) ? copy : plan, dir);
      else db?.recordUsage?.({ userId: uid, kind: 'lesson', jobId: job.id, part, model: 'cache', usd: lesson.usage?.usd || 0, credits: COSTS.narrate, fromCache: 1, ms: Date.now() - lesson.started });
      changed(job, { now: true });
    };

    const live = async () => {
      const lesson = job.lessons[part], dir = partDir(job.id, part);
      Object.assign(lesson, { status: 'running', stage: 'Starting', started: Date.now(), live: true, built: 0, page: `/lesson/${job.id}/${part}/live` });
      changed(job, { now: true });
      const ahead = prefetching.get(`${job.id}:${qid}`);
      if (ahead) ahead.done.then(() => { (lesson.timeline ||= {})['solved ahead'] = +((Date.now() - lesson.started) / 1000).toFixed(1); }).catch(() => {});
      await writeLessonFile(lessonDir, job, s, { learner: [lessonText(lesson.variant), learning?.profile?.(job, part)].filter(Boolean).join(' ') || undefined });
      const syncCheck = process.env.APP_LIVE_CHECK === 'sync';
      const r = await runEngine(lesson, ['live', lessonDir, '--only', qid, ...(q0?.teach ? [] : ['--explanation', explanation]), ...(syncCheck ? ['--check'] : [])]);
      lesson.built = Math.max(lesson.built || 0, await liveCount(dir));
      if (!succeeded(r, lesson)) return fail(lesson, r);
      await completeLesson(lesson, dir, { summaryName: 'live-summary.json' });
      pushLive(dir, lesson);
      if (process.env.APP_LIVE_CHECK !== '0' && !syncCheck) {
        const snap = () => (config.ENGINE === 'engine/cli.mjs' ? snapshots.snapshot(dir, { sheet: false }).catch(() => {}) : runCli(['snapshot', dir]).catch(() => {}));
        enqueue(Object.assign(snap, { job: job.id, part: `${part}:snap` }), 'snapshot');
      }
    };

    const narrateAgain = async () => {
      const lesson = job.lessons[part], dir = partDir(job.id, part);
      Object.assign(lesson, { status: 'running', step: 'recording', stage: 'Recording the narration', started: Date.now() });
      changed(job, { now: true });
      await writeLessonFile(lessonDir, job, s);
      await rm(dir, { recursive: true, force: true });
      await cp(reusePlan, join(lessonDir, `${part}.json`));
      const solution = join(SHARED_SOLVED, `${solutionKey(q0, job.constants)}.json`), mine = join(DATA, 'jobs', job.id, 'solved');
      if (existsSync(solution) && !(await readdir(mine).catch(() => [])).some((n) => n.startsWith(`${qid}-`))) {
        await mkdir(mine, { recursive: true }); await cp(solution, join(mine, `${qid}-shared.json`));
      }
      const r = await runEngine(lesson, [...savedLessonArgs('check', lessonDir, part), '--rebuild']);
      if (!succeeded(r, lesson) || !(await stat(join(dir, 'index.html')).then((st) => st.mtimeMs >= lesson.started, () => false))) return fail(lesson, r);
      await completeLesson(lesson, dir, { summaryName: 'summary.json', isReused: true, extra: { page: `/lesson/${job.id}/${part}/`, video: null, mp4: null } });
    };

    for (const t of [live, narrateAgain]) Object.assign(t, { job: job.id, part });
    enqueue(reusePlan ? narrateAgain : live, reusePlan ? 'narrate' : 'model');
    return { ok: true, part };
  }

  async function solutionKept(job, q) {
    if ((await readdir(join(DATA, 'jobs', job.id, 'solved')).catch(() => [])).some((n) => n.startsWith(`${q.id}-`))) return true;
    return !q.key && stat(join(SHARED_SOLVED, `${solutionKey(q, job.constants)}.json`)).then(() => true, () => false);
  }

  async function prefetch(job, qid) {
    if (job.deleting) return 'deleting';
    const key = `${job.id}:${qid}`;
    job.prefetch ||= {};
    const state = () => (prefetching.has(key) ? 'running'
      : job.prefetch[qid]?.status ?? (Object.values(job.lessons || {}).some((l) => l.qid === qid && l.status !== 'failed') ? 'lesson' : null));
    if (state()) return state();
    const q = job.questions.find((x) => x.id === qid);
    if (!q) return 'missing';
    if (q.teach) return 'lesson'; // a topic has no question to solve ahead
    if (await solutionKept(job, q)) return 'cached';
    if (job.deleting || state()) return job.deleting ? 'deleting' : state();
    const pfParallel = config.PREFETCH_PARALLEL || 3, pfTotal = config.PREFETCH_TOTAL || 15;
    if ([...prefetching.keys()].filter((k) => k.startsWith(`${job.id}:`)).length >= pfParallel || prefetching.size >= 2 * pfParallel) return 'busy';
    if (Object.keys(job.prefetch).length >= pfTotal) return 'limit';
    const ref = `prefetch:${job.id}:${qid}:${Date.now()}`;
    if (!ledger.spend(ref, COSTS.prefetch)) return 'limit';
    const entry = (job.prefetch[qid] = { status: 'running', started: Date.now() });
    changed(job, { now: true });
    const stop = new AbortController();
    const done = (async () => {
      const dir = join(DATA, 'lessons', lessonFolder(job.id, 'solve'));
      await writeLessonFile(dir, job, {});
      const log = await openLog(job.id, `solve-${qid}`), run = { started: entry.started };
      const type = cleanSettings(job.settings).explanation;
      const r = await runCli(['solve', dir, '--only', qid, ...(type ? ['--explanation', type] : [])], { log, signal: stop.signal, onEvent: (e) => applyEvent(run, e) });
      log.end();
      const ok = r.code === 0 && run.end?.ok === true;
      Object.assign(entry, { status: ok ? 'done' : 'failed', took: +((Date.now() - entry.started) / 1000).toFixed(1), solved: run.solved, usage: run.usage, ...(!ok && { error: failure(r, run) }) });
      if (run.solved?.agreement === 'cached') ledger.refund(ref);
      console.log(`solved ahead ${job.id}/${qid}: ${entry.status} in ${entry.took} s${entry.error ? ` (${entry.error})` : ''}`);
    })().catch((e) => Object.assign(entry, { status: 'failed', error: e.message }))
      .finally(() => { prefetching.delete(key); if (jobs.has(job.id)) changed(job); });
    prefetching.set(key, { done, stop: () => stop.abort() });
    return 'started';
  }

  function startVideo(job, part, { user = null } = {}) {
    if (job.deleting) return { ok: false, status: 409, error: 'this upload is being removed' };
    const lesson = job.lessons[part], uid = user?.id || job.userId || 'owner', userObj = resolveUser(user, uid);
    const qCheck = quotaCheck(db, ledger, userObj, 'video', COSTS.mp4);
    if (!qCheck.ok) return qCheck;
    const ref = `mp4:${job.id}:${part}:${Date.now()}`;
    const charged = chargeCost(userObj, COSTS.mp4, ref);
    if (!charged.ok) return charged;

    lesson.mp4 = { status: 'queued', ref };
    changed(job, { now: true });
    const task = async () => {
      const started = Date.now();
      lesson.mp4.status = 'running'; changed(job);
      const log = await openLog(job.id, `${part}-mp4`), run = {};
      const r = await runCli(savedLessonArgs('render', join(DATA, 'lessons', lessonFolder(job.id, part)), part), { log, onEvent: (e) => applyEvent(run, e) });
      log.end();
      const fresh = await stat(join(partDir(job.id, part), 'video.mp4')).then((st) => st.mtimeMs > started, () => false);
      lesson.mp4 = r.code === 0 && run.end?.ok && fresh ? { status: 'done', url: `/files/${job.id}/${part}/video.mp4` } : { status: 'failed' };
      if (lesson.mp4.status === 'failed') ledger.refund(ref);
      else db?.recordUsage?.({ userId: uid, kind: 'video', jobId: job.id, part, model: 'render', credits: COSTS.mp4, ms: Date.now() - started });
      changed(job, { now: true });
    };
    enqueue(Object.assign(task, { job: job.id, part: `${part}:mp4` }), 'render');
    return null;
  }

  /** Files a read upload under one of the student's courses, unless they chose one (or none) themselves. Not waited
   * for: the lesson starts meanwhile, and an upload that could not be filed simply stays unfiled. */
  async function fileUnderCourse(job, uid) {
    const courses = memory?.get(uid).courses || [];
    if (!courses.length || 'courseId' in job) return;
    const t0 = Date.now();
    try {
      const { course, usage } = await pickCourse({ subject: job.subject, questions: job.questions, courses, llm: config.EXTRACT_MODEL });
      db?.recordUsage?.({ userId: uid, kind: 'file', jobId: job.id, model: config.EXTRACT_MODEL, usage, fromCache: 0, ms: Date.now() - t0 });
      // The student may have moved the upload, or removed the course, while the model was reading.
      if (!course || 'courseId' in job || job.deleting || !memory.get(uid).courses.some((c) => c.id === course.id)) return;
      Object.assign(job, { courseId: course.id, filed: 'auto' });
      changed(job, { now: true });
    } catch (e) { console.warn(`could not file upload ${job.id} under a course: ${e.message}`); }
  }
  /** The student's own choice: a course of theirs, or '' for none (which also stops automatic filing). */
  function setCourse(job, courseId) {
    const uid = job.userId || 'owner';
    if (courseId && !memory?.get(uid).courses.some((c) => c.id === courseId)) return false;
    job.courseId = courseId || '';
    delete job.filed;
    changed(job, { now: true });
    return true;
  }
  /** A new upload made of typed text, queued to be read; `courseId` files it ('' for none on purpose, null to let the app file it). */
  async function createText(user, { text, settings = {}, courseId = null }) {
    const id = randomBytes(6).toString('hex'), dir = join(DATA, 'jobs', id);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'text.txt'), text.slice(0, 20000));
    const job = { id, userId: user.id, created: Date.now(), settings: cleanSettings(settings), lessons: {}, questions: [], name: text.slice(0, 60).replace(/\s+/g, ' ') };
    jobs.set(id, job); indexJob(job);
    if (courseId != null && !setCourse(job, String(courseId))) delete job.courseId;
    enqueue(readJob(job, user));
    return job;
  }
  /** A lesson on a topic, with no question behind it: what to teach, to whom, how deep. Filed like an upload with one question. */
  async function createTopic(user, { topic, course = '', knows = '', depth = 'standard', settings = {}, courseId = null }) {
    const id = randomBytes(6).toString('hex'), dir = join(DATA, 'jobs', id);
    await mkdir(dir, { recursive: true });
    const one = (x, n) => String(x || '').replace(/\s+/g, ' ').trim().slice(0, n);
    const t = { topic: one(topic, 160), course: one(course, 80), knows: one(knows, 300), depth: ['short', 'standard', 'deep'].includes(depth) ? depth : 'standard' };
    // The text is what the lesson cache compares: the same topic for the same starting point is the same lesson.
    const text = [t.topic, t.course && `Course: ${t.course}`, t.knows && `Starting point: ${t.knows}`, `Depth: ${t.depth}`].filter(Boolean).join('\n');
    const questions = [{ id: 't01', text, options: [], teach: t }];
    const job = { id, userId: user.id, created: Date.now(), settings: cleanSettings(settings), lessons: {}, questions, name: t.topic.slice(0, 60), kind: 'topic', status: 'ready', ...(t.course && { subject: t.course }) };
    await writeFile(join(dir, 'text.txt'), text);
    await writeAtomic(join(dir, 'questions.json'), JSON.stringify({ name: job.name, questions }, null, 1));
    jobs.set(id, job); indexJob(job);
    if (courseId != null && !setCourse(job, String(courseId))) delete job.courseId;
    changed(job, { now: true });
    const r = await startLesson(job, 't01', job.settings, { user });
    return { job, ...r };
  }
  /** A removed course leaves its uploads unfiled, and open to being filed again. */
  function dropCourse(uid, courseId) {
    for (const id of jobsByUser.get(uid) || []) {
      const job = jobs.get(id);
      if (job?.courseId !== courseId) continue;
      delete job.courseId; delete job.filed;
      changed(job, { now: true });
    }
  }

  function readJob(job, user = null) {
    job.status = 'reading'; job.questions ||= [];
    changed(job, { now: true });
    const uid = user?.id || job.userId || 'owner';
    const task = async () => {
      const t0 = Date.now();
      try {
        const dir = join(DATA, 'jobs', job.id);
        const set = await extractQuestions({
          file: job.file ? join(dir, job.file) : null, text: job.file ? null : await readFile(join(dir, 'text.txt'), 'utf8'),
          llm: config.EXTRACT_MODEL,
          onQuestion: (q, hdr) => {
            if (hdr?.subject && !job.subject) job.subject = hdr.subject;
            if (hdr?.constants && !job.constants) job.constants = hdr.constants;
            if (!job.questions.some((x) => x.id === q.id)) job.questions.push(q);
            changed(job);
          },
        });
        Object.assign(job, { status: 'ready', subject: set.subject, constants: set.constants, questions: set.questions });
        await writeAtomic(join(dir, 'questions.json'), JSON.stringify({ name: job.name, file: job.file ? join(dir, job.file) : undefined, constants: set.constants, questions: set.questions }, null, 1));
        db?.recordUsage?.({ userId: uid, kind: 'extract', jobId: job.id, model: config.EXTRACT_MODEL, usage: set.usage, fromCache: 0, ms: Date.now() - t0 });
        changed(job, { now: true });
        fileUnderCourse(job, uid);
        if (set.questions.length === 1) await startLesson(job, set.questions[0].id, job.settings, { user });
      } catch (e) { Object.assign(job, { status: 'failed', error: e.message }); changed(job, { now: true }); }
    };
    return Object.assign(task, { job: job.id });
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
    job.deleting = true;
    const busy = ['reading', 'queued'].includes(job.status)
      || Object.values(job.lessons || {}).some((l) => ['queued', 'running'].includes(l.status) || ['queued', 'running'].includes(l.mp4?.status));
    if (busy) { job.deleting = false; return { ok: false, status: 409, error: 'A lesson is still being made for this upload. Remove it once it is done.' }; }
    await Promise.all([...prefetching].filter(([k]) => k.startsWith(`${job.id}:`)).map(([, x]) => { x.stop(); return x.done; }));
    jobs.delete(job.id);
    unindexJob(job.id, job.userId || 'owner');
    pubCache.delete(job.id); jsonDirty.delete(job.id); saves.cancel(job.id);
    learning?.purgeJob?.(job);
    (db?.purgeJobData || db?.deleteJob)?.(job.id);
    announce(job.id);
    const folders = [...Object.keys(job.lessons || {}), 'solve'].map((part) => lessonFolder(job.id, part));
    await Promise.all([
      purgeUnreferencedSharedSolutions(job),
      ...folders.flatMap((f) => [join(DATA, 'lessons', f), join(ROOT, 'out', `${OUT_PREFIX}${f}`)]).concat(join(DATA, 'jobs', job.id)).map((d) => rm(d, { recursive: true, force: true, maxRetries: 3 })),
    ]);
    return { ok: true };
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
    clearTimeout(announceTimer); announceTimer = null;
    for (const id of new Set([...saves.pending(), ...jsonDirty])) {
      saves.cancel(id);
      const job = jobs.get(id);
      try {
        if (job) {
          db?.upsertJob?.(job.userId || 'owner', job);
          if (jsonDirty.delete(id) && existsSync(join(DATA, 'jobs', id))) writeAtomicSync(jobFile(id), JSON.stringify(job));
        }
      } catch (e) { console.error(`save ${id}: ${e.message}`); }
    }
    runner.killAll();
    sse.closeAll();
  }

  return {
    map: jobs, get: (id) => jobs.get(id) || null, set: (id, job) => { jobs.set(id, job); indexJob(job); },
    setLearning: (l) => { learning = l; },
    canAccess: (user, job) => Boolean(job && user && (user.role === 'owner' || job.userId === user.id)),
    cleanSettings, partDir, lessonFolder, publicJob, listForUser, statusForUser, libraryPayload, setCourse, dropCourse,
    changed, updateResume, enqueue, readJob, createText, createTopic, startLesson, prefetch, startVideo, deleteJob, downscale,
    makeCover: (src, out) => makeCoverFile(src, out, runCmd),
    ensureCoverBackground: (job) => ensureCoverBg(DATA, job, runCmd),
    runCmd, watchLive, tutorContext, backfillBoards,
    pruneOrphans: (maxAgeMs) => pruneOrphanDirs({ root: ROOT, dataDir: DATA, outPrefix: OUT_PREFIX, hasJob: (id) => jobs.has(id), maxAgeMs }),
    shutdown, closeAsync: () => snapshots.close(),
  };
}
