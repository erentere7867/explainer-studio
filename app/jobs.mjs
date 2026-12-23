// Uploads and lessons: reading an upload, making a lesson once and sharing it with every student at its level, the queues,
// and telling open pages what changed.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { copyFile, cp, link, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { makeChange } from '../engine/ai/change.mjs';
import { pickCourse } from '../engine/ai/course.mjs';
import { extractQuestions, readTypedQuestion } from '../engine/ai/extract.mjs';
import { totals } from '../engine/ai/prices.mjs';
import { atEffort } from '../engine/ai/provider.mjs';
import { designSummary } from '../engine/ai/topic.mjs';
import { createSnapshotPool } from '../engine/render.mjs';
import { PACE, cleanSettings, partId, voiceOf } from '../engine/settings.mjs';
import { createLruCache, readJsonSafe, readJsonSafeSync, writeAtomic } from '../engine/shared/fs.mjs';
import { normalizeQuestion, questionFingerprint } from '../engine/shared/question.mjs';
import { accountSummary, quotaCheck } from './entitlements.mjs';
import { send } from './http.mjs';
import { createLiveWatcher } from './jobs/live.mjs';
import { downscale, lessonInfo, makeCover, pruneOrphans } from './jobs/media.mjs';
import { createRunner } from './jobs/runner.mjs';
import { clip } from './sqlite.mjs';
import { applyEvent, coalesce } from './state.mjs';

/** Part of every shared lesson's key: raise it when lessons are written differently enough that old ones should not be reused.
 * A student keeps an older one; asking for its idea again makes a new one. */
const LESSON_VERSION = 7;
const LOST = 3, LOST_SHARE = 0.25; // a board is written again when this many students, and this share of them, got lost at it
const RESTARTED = 'interrupted by a server restart';
const sha = (s) => createHash('sha256').update(s).digest('hex');
const isBusy = (l) => ['queued', 'running'].includes(l?.status);
export const isJobBusy = (job) => Boolean(job?.deleting || ['reading', 'queued'].includes(job?.status) || Object.values(job?.lessons || {}).some(isBusy));

async function linkTree(src, dst) {
  await mkdir(dst, { recursive: true });
  for (const e of await readdir(src, { withFileTypes: true })) {
    const from = join(src, e.name), to = join(dst, e.name);
    if (e.isDirectory()) await linkTree(from, to);
    else if (e.isFile()) await link(from, to).catch((x) => (x.code === 'EEXIST' ? null : copyFile(from, to)));
  }
}

export function createJobManager({ config, db, ledger, sse, memory, ideas, levelFor = () => ({ level: 'basics' }), lostAt = () => [] }) {
  const { ROOT, DATA, OUT } = config, SHARED = join(DATA, 'cache', 'lessons');
  const jobs = new Map(), byUser = new Map(), pubs = createLruCache(500), making = new Map(), improving = new Set(); // making: shared key → the run making it
  const tellStatus = new Map(), changedJobs = new Set(), removed = new Map();
  let clock = 0, announcing = null, closing = false, onDone = () => {};
  for (const d of ['jobs', 'lessons']) mkdirSync(join(DATA, d), { recursive: true });
  mkdirSync(SHARED, { recursive: true });
  const snapshots = createSnapshotPool({ out: OUT, idleMs: Number(process.env.APP_BROWSER_IDLE_MS) || 45000 });

  const folder = (id, part) => `job-${id}-${part}`, partDir = (id, part) => join(OUT, folder(id, part), part), lessonDir = (id, part) => join(DATA, 'lessons', folder(id, part));
  const { pushLive, watchLive } = createLiveWatcher({ partDir });
  const { enqueue, openLog, position, queueStats, runCli, runCmd, killAll } = createRunner({ root: ROOT, dataDir: DATA, engine: resolve(ROOT, config.ENGINE), outDir: OUT, watchdogMs: config.WATCHDOG_MS, parallel: config.PARALLEL,
    onQueueShift: (id) => { if (jobs.has(id)) announce(id); },
    onTaskFail: (task, e) => { const job = jobs.get(task.job), l = job?.lessons?.[task.part]; if (isBusy(l)) fail(job, task.part, e.message); } });

  const saves = coalesce(async (id) => { const job = jobs.get(id); if (job) db.putJob(job); }, config.SAVE_MS);
  const index = (job) => { jobs.set(job.id, job); (byUser.get(job.userId) || byUser.set(job.userId, new Set()).get(job.userId)).add(job.id); return job; };
  const resumes = new Map();
  for (const r of db.resumes()) resumes.set(`${r.job_id}/${r.part}`, { t: r.t, at: r.at, done: Boolean(r.done) });
  for (const job of db.jobs()) {
    let lost = false;
    if (['queued', 'reading'].includes(job.status)) { Object.assign(job, { status: 'failed', error: RESTARTED }); lost = true; }
    for (const [part, l] of Object.entries(job.lessons || {})) {
      if (resumes.has(`${job.id}/${part}`)) l.resume = resumes.get(`${job.id}/${part}`);
      if (isBusy(l)) { Object.assign(l, { status: 'failed', stage: 'Failed', error: RESTARTED }); lost = true; }
    }
    index(job);
    if (lost) db.putJob(job);
  }

  // ── What pages see ──────────────────────────────────────────────────────────────────────────
  const publicJob = (job) => pubs.getOrSet(job.id, () => ({ ...job, lessons: Object.fromEntries(Object.entries(job.lessons || {}).map(([part, { ref, end, ...l }]) => [part, l.status === 'queued' ? { ...l, position: position(job.id, part) } : l])) }));
  const listForUser = (user) => [...byUser.get(user?.id) || []].map((id) => jobs.get(id)).filter(Boolean).sort((a, b) => b.created - a.created);
  const statusFor = (user) => { const account = accountSummary(db, user); return { ...queueStats(), credits: account.credits, account }; };
  const libraryPayload = (user) => ({ jobs: listForUser(user).map(publicJob), ...statusFor(user) });
  function announce(id, gone = null) {
    pubs.delete(id); changedJobs.add(id);
    if (gone) removed.set(id, gone);
    announcing ||= setTimeout(() => {
      announcing = null;
      const touched = new Set();
      for (const x of changedJobs) {
        const job = jobs.get(x), uid = job?.userId || removed.get(x);
        removed.delete(x);
        if (!uid) continue;
        touched.add(uid);
        if (sse.clientCount(uid)) sse.pushToUser(uid, job ? 'job' : 'removed', job ? publicJob(job) : { id: x });
      }
      changedJobs.clear();
      for (const uid of touched) {
        const user = sse.clientCount(uid) ? db.getUserById(uid) : null, status = user && statusFor(user), text = JSON.stringify(status);
        if (user && text !== tellStatus.get(uid)) { tellStatus.set(uid, text); sse.pushToUser(uid, 'status', status); }
      }
    }, 50);
    announcing.unref?.();
  }
  function changed(job, { now = false } = {}) { job.rev = clock = Math.max(clock + 1, Date.now()); announce(job.id); saves.save(job.id, now); }

  // ── Making a lesson, once ───────────────────────────────────────────────────────────────────
  /** What a lesson can be shared by: the question's own text, or the idea and the student's level at it; and how it teaches. */
  function identity(job, q, settings, uid) {
    const school = memory.get(uid).profile.level === 'high-school' ? 'school' : '', explanation = q.teach ? 'topic' : settings.explanation;
    const level = q.teach ? q.teach.level || levelFor(uid, q.teach.idea).level : '', style = [LESSON_VERSION, explanation, q.teach ? settings.explanation : '', level, school, q.key ? `key ${q.key}` : ''].join('|');
    const fp = q.teach ? { exact: `idea:${q.teach.idea}`, loose: '', words: [] } : questionFingerprint(q, job.constants), voice = voiceOf(settings, config.NARRATOR);
    return { explanation, level, school, style, fp, voice, key: sha(JSON.stringify([fp.exact, style, voice])).slice(0, 24) };
  }
  const sharedFor = (id) => db.sharedFor({ fp: id.fp, style: id.style, voice: JSON.stringify(id.voice) }).find((row) => existsSync(join(SHARED, row.key, 'live.json'))) || null;

  function fail(job, part, error) {
    const l = job.lessons[part];
    Object.assign(l, { status: 'failed', stage: 'Failed', error });
    ledger.finish(l.ref);
    if (l.live) pushLive(partDir(job.id, part), l);
    changed(job, { now: true });
  }

  /** The student's own copy of a shared lesson (hard links: it costs no disk). */
  async function giveShared(job, part, base, key) {
    const dir = partDir(job.id, part);
    await rm(dir, { recursive: true, force: true });
    await linkTree(join(SHARED, key), dir);
    const [info, design, solved] = await Promise.all([lessonInfo(dir), readJsonSafe(join(dir, 'ai', 'design.json')), readJsonSafe(join(dir, 'ai', 'answer.json'))]);
    job.lessons[part] = { ...base, status: 'done', stage: 'Ready', progress: 100, shared: key, fromCache: true, ...(design && { design: designSummary(design) }), ...(solved && { solved }),
      page: `/lesson/${job.id}/${part}/live`, live: true, ...info };
    db.sharedUsed(key);
    db.recordUsage({ userId: job.userId, kind: 'lesson', jobId: job.id, part, model: 'shared', fromCache: 1 });
    changed(job, { now: true });
  }

  /** Starts (or finds) the lesson of a question. Resolves with { ok, part, cached } or { ok: false, status, error }. */
  async function startLesson(job, qid, raw, { user }) {
    const q = job.questions?.find((x) => x.id === qid);
    if (job.deleting || !q) return { ok: false, status: 409, error: 'this upload is being removed' };
    const settings = cleanSettings(raw, config.NARRATOR), id = identity(job, q, settings, job.userId), part = partId(qid, id.explanation);
    job.lessons ||= {};
    const has = job.lessons[part];
    if (isBusy(has) || (has?.status === 'done' && has.version === LESSON_VERSION)) return { ok: true, part, cached: true };
    const base = { qid, version: LESSON_VERSION, explanation: id.explanation, style: settings.explanation, settings, ideas: q.ideas || (q.teach ? [q.teach.idea] : []) };
    const shared = sharedFor(id);
    if (shared?.key === id.key) { await giveShared(job, part, base, id.key); return { ok: true, part, cached: true }; }
    // Two students asking for the same lesson at once share one run.
    if (making.has(id.key)) {
      job.lessons[part] = { ...base, status: 'queued', stage: 'Being made for another student too', progress: 0 };
      changed(job, { now: true });
      making.get(id.key).then(async (ok) => { if (job.deleting || closing) return; if (ok) await giveShared(job, part, base, id.key); else { delete job.lessons[part]; await startLesson(job, qid, raw, { user }); } })
        .catch((e) => { if (!job.deleting) fail(job, part, e.message); });
      return { ok: true, part };
    }
    const quota = quotaCheck(db, user, 'lesson');
    if (!quota.ok) return quota;
    const ref = `${job.id}:${part}:${Date.now()}`;
    if (!ledger.start(job.userId, ref, config.ACTIVE_LESSONS)) return { ok: false, status: 429, error: `${config.ACTIVE_LESSONS} lessons are already being made; wait for one to finish` };
    let settle;
    making.set(id.key, new Promise((ok) => { settle = ok; }));
    job.lessons[part] = { ...base, status: 'queued', stage: shared ? 'Waiting to record the narration' : 'Waiting for the previous lesson', progress: 0, ref };
    changed(job, { now: true });
    enqueue(Object.assign(async () => { let ok = false; try { ok = await run(job, part, q, id, shared); } finally { making.delete(id.key); settle(ok); } }, { job: job.id, part }), shared ? 'voice' : 'model');
    return { ok: true, part };
  }

  async function run(job, part, q, id, revoice) {
    const l = job.lessons[part], dir = partDir(job.id, part), own = lessonDir(job.id, part), questions = join(DATA, 'jobs', job.id, 'questions.json');
    Object.assign(l, { status: 'running', stage: 'Starting', started: Date.now(), live: true, built: 0, page: `/lesson/${job.id}/${part}/live` });
    changed(job, { now: true });
    await mkdir(own, { recursive: true });
    await writeAtomic(join(own, 'lesson.json'), JSON.stringify({ questions, explanation: id.explanation, voice: id.voice, planner: config.PLANNER_MODEL, solver: config.SOLVER_MODEL, learner: id.school ? 'High-school student.' : '' }, null, 1));
    if (revoice) {
      await rm(dir, { recursive: true, force: true });
      await cp(join(SHARED, revoice.key, 'ai'), join(dir, 'ai'), { recursive: true });
      await cp(join(dir, 'ai', 'plan.json'), join(own, `${part}.json`));
    } else if (q.teach) await writeAtomic(questions, JSON.stringify({ questions: [{ ...q, teach: { ...q.teach, level: id.level, style: l.style } }] }, null, 1));
    const log = await openLog(job.id, part);
    const r = await runCli([revoice ? 'voice' : 'live', own, revoice ? part : q.id], { log, onEvent: (e) => { applyEvent(l, e); if (e.type === 'board') pushLive(dir, l, e.published); changed(job); } });
    log.end();
    if (r.code !== 0 || r.stalled || l.end?.ok !== true) { fail(job, part, r.stalled ? `stopped: nothing happened for ${config.WATCHDOG_MS / 60e3} minutes` : l.end?.error || r.lastError || `stopped (exit ${r.code})`); return false; }
    ledger.finish(l.ref);
    if (revoice) l.solved = await readJsonSafe(join(dir, 'ai', 'answer.json')) || undefined;
    else { await cp(join(own, `${part}.json`), join(dir, 'ai', 'plan.json')); if (l.solved) await writeAtomic(join(dir, 'ai', 'answer.json'), JSON.stringify(l.solved)); }
    const info = await lessonInfo(dir), summary = revoice ? null : await readJsonSafe(join(dir, 'ai', 'live-summary.json')), fixed = summary?.corrected?.after;
    Object.assign(l, { status: 'done', stage: 'Ready', progress: 100, ...info, shared: id.key, took: Math.round((Date.now() - l.started) / 1000) });
    if (fixed) Object.assign(q, { text: fixed.text, options: fixed.options, corrected: true });
    // Shared under the question as the solver read it. An upload's lesson leaves with the upload's owner; one on an idea stays.
    const fp = fixed ? questionFingerprint(q, job.constants) : id.fp, tmp = join(SHARED, `${id.key}.${process.pid}.tmp`);
    await linkTree(dir, tmp);
    await rm(join(SHARED, id.key), { recursive: true, force: true });
    await rename(tmp, join(SHARED, id.key));
    db.share({ key: id.key, fp, style: id.style, voice: JSON.stringify(id.voice), title: q.teach ? ideas.nameOf(q.teach.idea) : '', job: job.id, isPrivate: !q.teach });
    db.recordUsage({ userId: job.userId, kind: 'lesson', jobId: job.id, part, model: config.PLANNER_MODEL, usage: { ...l.usage, cost: l.usage?.usd }, fromCache: revoice ? 1 : 0, ms: Date.now() - l.started });
    if (summary) db.recordLessonRun({ jobId: job.id, part, userId: job.userId, style: id.explanation, firstBoard: l.timeline?.['first board'] ?? null, summary });
    changed(job, { now: true });
    pushLive(dir, l);
    if (process.env.APP_LIVE_CHECK !== '0') enqueue(Object.assign(() => snapshots.snapshot(dir).then(() => linkTree(join(dir, 'check'), join(SHARED, id.key, 'check'))).catch(() => {}), { job: job.id, part: '' }), 'snapshot');
    await onDone(job, part, dir).catch((e) => console.error(`lesson ${job.id}/${part}: ${e.message}`));
    return true;
  }

  /** A board of a shared lesson where many students got lost is written again, once, for those who come after. It joins the
   *  lesson as an edited board, so the first version stays under Versions. */
  function improve(key, board) {
    const row = key && db.shared(key), lost = row ? lostAt(key, board) : [], at = `${key}/${board}`, dir = join(SHARED, key), file = join(dir, 'changes.json'), id = 1000 + board;
    if (lost.length < LOST || lost.length < LOST_SHARE * row.uses || improving.has(at)) return;
    improving.add(at);
    enqueue(Object.assign(async () => {
      const plan = await readJsonSafe(join(dir, 'ai', 'plan.json')), changes = await readJsonSafe(file, []), t0 = Date.now();
      if (!plan?.boards[board] || changes.some((c) => c.id === id)) return;
      const heard = lost.map((x) => x.heard).filter(Boolean).slice(0, 4), request = `Many students got lost on this board${heard.length ? `, at the words ${heard.map((x) => `"${x}"`).join('; ')}` : ''}. Write it so that it is understood the first time: the same point and numbers, in smaller steps, with the reason before each step, plain words and a clear drawing.`;
      const r = await makeChange({ plan, bi: board, kind: 'edit', request, llm: config.AGENT_MODEL, n: id, outDir: dir, lesson: { voice: JSON.parse(row.voice), pace: PACE }, log: (m) => console.log(`${at}: ${m}`) });
      db.recordUsage({ userId: 'app', kind: 'improve', model: config.AGENT_MODEL, usage: totals(r.calls), ms: Date.now() - t0 });
      await writeAtomic(file, JSON.stringify([...changes, { id, kind: 'edit', by: 'app', after: `s${board}`, title: r.boards[0].title, request: '', at: Date.now(), segs: r.segs.map((x) => x.k) }]));
      console.log(`${at}: written again after ${lost.length} students got lost there`);
    }, { job: key, part: '' }), 'model');
  }

  // ── Uploads ─────────────────────────────────────────────────────────────────────────────────
  const blank = (user, fields) => { const id = randomBytes(6).toString('hex'); return { id, userId: user.id, created: Date.now(), status: 'reading', lessons: {}, questions: [], ...fields }; };
  const create = async (job, courseId) => { if (courseId && memory.course(job.userId, courseId)) job.courseId = courseId; await mkdir(join(DATA, 'jobs', job.id), { recursive: true }); index(job); changed(job, { now: true }); return job; };

  /** A typed problem. */
  async function createText(user, { text, settings = {}, courseId = null }) {
    const job = await create(blank(user, { settings: cleanSettings(settings, config.NARRATOR), name: clip(text, 60) }), courseId);
    await writeFile(join(DATA, 'jobs', job.id, 'text.txt'), text.slice(0, 20000));
    enqueue(Object.assign(() => read(job, { text }), { job: job.id }), 'extract');
    return job;
  }
  /** A file to read. `note`: what the student said it is. */
  async function createUpload(user, { file, ext, note = '', settings = {}, courseId = null }) {
    const buf = Buffer.from(await file.arrayBuffer()), job = await create(blank(user, { settings: cleanSettings(settings, config.NARRATOR), file: `upload${ext}`, name: clip(file.name, 80) }), courseId), path = join(DATA, 'jobs', job.id, job.file);
    await writeFile(path, buf);
    await downscale(path);
    makeCover(path, join(DATA, 'jobs', job.id, 'cover.jpg'), runCmd).catch(() => {});
    enqueue(Object.assign(() => read(job, { path, note, hash: sha(Buffer.concat([buf, Buffer.from(note)])) }), { job: job.id }), 'extract');
    return job;
  }
  /** The student's own lesson on an idea, in this style or (none named) in any: { job, part }, or null. */
  function lessonOn(user, idea, style = null) {
    const job = listForUser(user).find((j) => { const l = Object.values(j.lessons)[0]; return j.kind === 'topic' && j.questions[0]?.teach?.idea === idea && l?.version === LESSON_VERSION && (!style || l.style === style) && ['done', 'running', 'queued'].includes(l.status); });
    return job ? { job, part: Object.keys(job.lessons)[0] } : null;
  }
  /** A lesson on an idea at this level: at once when the student has it or one is shared, otherwise made. */
  async function createLesson(user, { idea, level, courseId = null, settings = {} }) {
    const name = ideas.nameOf(idea), course = courseId ? memory.course(user.id, courseId) : null, had = lessonOn(user, idea, settings.explanation)?.job;
    if (had) { if (course && !had.courseId) setCourse(had, course.id); return { ok: true, job: had, part: Object.keys(had.lessons)[0], cached: true }; }
    const job = await create(blank(user, { kind: 'topic', status: 'ready', name, subject: course?.name || ideas.get(idea)?.subject || '', settings: cleanSettings(settings, config.NARRATOR),
      questions: [{ id: 't01', text: name, options: [], ideas: [idea], teach: { topic: name, idea, level, course: course?.name || '' } }] }), course?.id);
    const r = await startLesson(job, 't01', job.settings, { user });
    if (!r.ok) { drop(job); await rm(join(DATA, 'jobs', job.id), { recursive: true, force: true }); return r; }
    return { job, ...r };
  }

  async function read(job, { text = null, path = null, note = '', hash = sha(text || '') }) {
    const t0 = Date.now(), file = join(DATA, 'jobs', job.id, 'questions.json');
    try {
      // One clearly posed typed problem needs no reader.
      const typed = text != null && readTypedQuestion(text), before = typed ? null : db.readBefore(`v5:${hash}`);
      const set = typed ? { questions: [typed] } : before || await extractQuestions({ file: path, text, note, llm: config.EXTRACT_MODEL, onQuestion: (x, h) => {
        if (h?.subject) job.subject ||= h.subject;
        if (h?.constants) job.constants ||= h.constants;
        if (h?.kind !== 'notes' && !job.questions.some((y) => y.id === x.id)) job.questions.push(x); // topics show once they are filed under their ideas
        changed(job);
      } }).catch((e) => { if (text == null || !e.rejected) throw e; return { questions: [normalizeQuestion({ text }, 0)] }; }); // what they typed is what they want taught
      // A line of a syllabus ("Matrix algebra, inverses, LU decomposition") is a topic for each thing it names.
      const items = set.syllabus ? set.topics.flatMap((t) => t.title.split(/[,;]\s+(?![^(]*\))/)).filter((x) => x.length > 2).map((title, i) => ({ id: `t${String(i + 1).padStart(2, '0')}`, title, text: title, options: [] })) : set.kind === 'notes' ? set.topics : set.questions;
      Object.assign(job, { subject: set.subject || '', constants: set.constants || '', ...(set.title && !job.title && { title: set.title }), ...(set.paper && { paper: set.paper }), ...(set.syllabus && { syllabus: true }),
        ...(set.kind === 'notes' && { kind: 'notes', notes: { summary: set.summary || '', formulas: set.formulas || [], traps: set.traps || [], exams: set.exams || [] } }) });
      if (!typed) {
        if (!before) { const { usage, ...keep } = set; db.keepRead(`v5:${hash}`, keep); }
        db.recordUsage({ userId: job.userId, kind: 'extract', jobId: job.id, model: config.EXTRACT_MODEL, usage: before ? null : set.usage, fromCache: before ? 1 : 0, ms: Date.now() - t0 });
        // Every name in the upload is filed under its idea in one go.
        const names = items.map((x) => x.title || x.topic || x.concepts?.[0] || '').map(String), found = await ideas.resolve(names, { userId: job.userId, subject: job.subject });
        items.forEach((x, i) => { x.ideas = [...new Set([found[i], ...(x.concepts || []).map(ideas.find)].filter(Boolean))].slice(0, 3); });
      }
      job.questions = set.kind === 'notes' ? items.filter((x) => x.ideas.length).map((x) => ({ ...x, teach: { topic: ideas.nameOf(x.ideas[0]), idea: x.ideas[0], course: job.subject } })) : items;
      job.status = 'ready';
      await writeAtomic(file, JSON.stringify({ file: job.file ? join(DATA, 'jobs', job.id, job.file) : undefined, constants: job.constants, questions: job.questions }, null, 1));
      await fileUnderCourse(job);
      changed(job, { now: true });
    } catch (e) { Object.assign(job, { status: 'failed', error: e.message }); changed(job, { now: true }); }
  }

  async function fileUnderCourse(job) {
    const { courses } = memory.get(job.userId);
    if (!courses.length) return;
    if (!job.courseId) {
      const { course, usage } = await pickCourse({ name: job.name, subject: job.subject, questions: job.questions, topics: job.kind === 'notes' ? job.questions : [], courses, llm: atEffort(config.EXTRACT_MODEL, 'none') }).catch(() => ({}));
      if (usage) db.recordUsage({ userId: job.userId, kind: 'file', jobId: job.id, model: config.EXTRACT_MODEL, usage });
      if (course) Object.assign(job, { courseId: course.id, filed: 'auto' });
    }
    if (job.courseId) covers(job);
  }
  /** What the course's own material is about is what the course covers; a syllabus says in which order. */
  const covers = (job) => memory.setIdeas(job.userId, job.courseId, [...new Set(job.questions.flatMap((x) => x.ideas?.slice(0, 1) || []))], { first: Boolean(job.syllabus) });
  function setCourse(job, courseId) {
    if (courseId && !memory.course(job.userId, courseId)) return false;
    job.courseId = courseId || '';
    delete job.filed;
    if (courseId) covers(job);
    changed(job, { now: true });
    return true;
  }

  function drop(job) { jobs.delete(job.id); byUser.get(job.userId)?.delete(job.id); saves.cancel(job.id); db.dropJob(job.id); announce(job.id, job.userId); }
  async function deleteJob(job) {
    if (isJobBusy(job)) return { ok: false, status: 409, error: 'A lesson is still being made here. Remove it once it is done.' };
    job.deleting = true;
    drop(job);
    const parts = Object.keys(job.lessons || {});
    await Promise.all([...parts.map((p) => join(OUT, folder(job.id, p))), ...parts.map((p) => lessonDir(job.id, p)), join(DATA, 'jobs', job.id)].map((d) => rm(d, { recursive: true, force: true, maxRetries: 3 })));
    return { ok: true };
  }

  const canAccess = (user, job) => Boolean(job && user && job.userId === user.id && !job.deleting);
  /** A lesson as the agent, practice and the cheat sheet need it: its plan, solution and ideas. */
  function lessonContext(job, part) {
    const l = job?.lessons?.[part], plan = l && (readJsonSafeSync(join(partDir(job.id, part), 'ai', 'plan.json')) || readJsonSafeSync(join(lessonDir(job.id, part), `${part}.json`)));
    if (!plan) return null;
    const s = readJsonSafeSync(join(partDir(job.id, part), 'ai', 'solution.json')) || {};
    return { plan, solved: s.solved || null, verified: s.verified || null, qid: l.qid, ideas: l.ideas || [], lesson: l };
  }

  return {
    map: jobs, get: (id) => jobs.get(id) || null, canAccess, partDir, publicJob, listForUser, libraryPayload, setCourse, changed, createText, createUpload, createLesson, lessonOn, improve, startLesson, deleteJob, watchLive, lessonContext, runCmd,
    makeCover: (src, out) => makeCover(src, out, runCmd), whenDone: (fn) => { onDone = fn; },
    requireJob(user, id, res, msg = 'not found') { const job = jobs.get(id); if (canAccess(user, job)) return job; send(res, 404, { error: msg }); return null; },
    updateResume(job, part, resume) { job.lessons[part].resume = resume; job.opened = Math.max(job.opened || 0, resume.at); pubs.delete(job.id); db.putResume(job.id, part, resume); },
    lessonForPractice(user, jobId, part) {
      const job = jobs.get(jobId), c = canAccess(user, job) ? lessonContext(job, part) : null;
      return c && { key: c.lesson.shared || '', ideas: c.ideas, method: c.solved ? `${c.solved.big_idea || ''} ${(c.solved.steps || []).join('; ')}` : c.plan.key_sentence, program: c.solved?.python || '' };
    },
    /** Boards added to a lesson in an ordinary way ("slower", with nothing more said) are shared like the lesson itself. */
    async sharedChange(job, part, n) {
      const key = job.lessons[part].shared, change = key && await readJsonSafe(join(SHARED, key, 'changes', `${n}.json`));
      if (change) for (const k of change.segs) for (const f of [`${k}.json`, `${k}.m4a`]) await link(join(SHARED, key, 'seg', f), join(partDir(job.id, part), 'seg', f)).catch((e) => { if (e.code !== 'EEXIST') throw e; });
      return change;
    },
    async shareChange(job, part, change) {
      const key = job.lessons[part].shared, to = key && join(SHARED, key);
      if (!to || !existsSync(to)) return;
      for (const k of change.segs) for (const f of [`${k}.json`, `${k}.m4a`]) await copyFile(join(partDir(job.id, part), 'seg', f), join(to, 'seg', f));
      await mkdir(join(to, 'changes'), { recursive: true });
      await writeAtomic(join(to, 'changes', `${change.id}.json`), JSON.stringify(change));
    },
    /** Drops the shared copies of lessons made from a student's own uploads (their account is going). */
    dropPrivateShares: (ids) => Promise.all(db.dropPrivateShares(ids).map((k) => rm(join(SHARED, k), { recursive: true, force: true }))),
    prune: () => { db.pruneCaches(); return pruneOrphans({ out: OUT, dataDir: DATA, hasJob: (id) => jobs.has(id), keep: new Set([...db.sharedKeys(), ...making.keys()]) }); },
    async close() { closing = true; clearTimeout(announcing); for (const id of saves.pending()) { saves.cancel(id); if (jobs.has(id)) db.putJob(jobs.get(id)); } killAll(); sse.closeAll(); await snapshots.close(); },
  };
}
