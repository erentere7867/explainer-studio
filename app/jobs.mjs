// What students send in: a photo, a PDF or a typed problem is read once into its questions or topics and filed under a course.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pickCourse } from '../engine/ai/course.mjs';
import { extractQuestions, readTypedQuestion } from '../engine/ai/extract.mjs';
import { atEffort } from '../engine/ai/provider.mjs';
import { createLruCache } from '../engine/shared/fs.mjs';
import { normalizeQuestion } from '../engine/shared/question.mjs';
import { accountSummary } from './entitlements.mjs';
import { send } from './http.mjs';
import { downscale, makeCover, pruneOrphans } from './jobs/media.mjs';
import { createRunner } from './jobs/runner.mjs';
import { clip } from './sqlite.mjs';

const RESTARTED = 'interrupted by a server restart', SAVE_MS = 300;
const sha = (s) => createHash('sha256').update(s).digest('hex');
export const isJobBusy = (job) => Boolean(job?.deleting || job?.status === 'reading');

export function createJobManager({ config, db, sse, memory, ideas, stats = () => ({}) }) {
  const { ROOT, DATA } = config, live = new Map(), deleting = new Set(), cache = createLruCache(500), pubs = createLruCache(500);
  const tellStatus = createLruCache(500), changedJobs = new Set(), removed = new Map(), saves = new Map();
  let clock = 0, announcing = null;
  mkdirSync(join(DATA, 'jobs'), { recursive: true });
  const { enqueue, runEngine, runCmd, killAll } = createRunner({ root: ROOT, engine: config.ENGINE, watchdogMs: config.WATCHDOG_MS });

  const save = (job, now) => {
    clearTimeout(saves.get(job.id)); saves.delete(job.id);
    if (now) { db.putJob(job); if (job.status !== 'reading') live.delete(job.id); }
    else { live.set(job.id, job); saves.set(job.id, setTimeout(() => save(job, true), SAVE_MS)); }
  };
  for (const job of db.readingJobs()) { Object.assign(job, { status: 'failed', error: RESTARTED }); db.putJob(job); }

  // ── What pages see ──────────────────────────────────────────────────────────────────────────
  const get = (id) => {
    const k = String(id || '');
    if (!k || deleting.has(k)) return null;
    const active = live.get(k);
    if (active) return active;
    const hit = cache.get(k);
    if (hit) return hit;
    const row = db.getJob(k);
    return row ? cache.set(k, row) : null;
  };
  const publicJob = (job) => pubs.getOrSet(job.id, () => ({ ...job }));
  const listForUser = (user) => {
    if (!user?.id) return [];
    const seen = new Map();
    for (const r of db.jobsOf(user.id)) if (!deleting.has(r.id)) seen.set(r.id, live.get(r.id) || cache.getOrSet(r.id, () => r));
    for (const j of live.values()) if (j.userId === user.id && !deleting.has(j.id)) seen.set(j.id, j);
    return [...seen.values()].sort((a, b) => b.created - a.created);
  };
  const statusFor = (user) => { const account = accountSummary(db, user); return { ...stats(), credits: account.credits, account }; };
  const libraryPayload = (user) => ({ jobs: listForUser(user).map(publicJob), ...statusFor(user) });
  function announce(id, gone = null) {
    pubs.delete(id); changedJobs.add(id);
    if (gone) removed.set(id, gone);
    announcing ||= setTimeout(() => {
      announcing = null;
      const touched = new Set();
      for (const x of changedJobs) {
        const job = get(x), uid = job?.userId || removed.get(x);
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
  function changed(job, { now = false } = {}) {
    job.rev = clock = Math.max(clock + 1, Date.now());
    if (job.status === 'reading' || !now) live.set(job.id, job);
    cache.set(job.id, job);
    announce(job.id);
    save(job, now);
  }

  // ── Reading them ────────────────────────────────────────────────────────────────────────────
  const blank = (user, fields) => { const id = randomBytes(6).toString('hex'); return { id, userId: user.id, created: Date.now(), status: 'reading', questions: [], ...fields }; };
  const create = async (job, courseId) => { if (courseId && memory.course(job.userId, courseId)) job.courseId = courseId; await mkdir(join(DATA, 'jobs', job.id), { recursive: true }); live.set(job.id, job); changed(job, { now: true }); return job; };

  /** A typed problem. */
  async function createText(user, { text, courseId = null }) {
    const job = await create(blank(user, { name: clip(text, 60) }), courseId);
    await writeFile(join(DATA, 'jobs', job.id, 'text.txt'), text.slice(0, 20000));
    enqueue(() => read(job, { text }));
    return job;
  }
  /** A file to read. `note`: what the student said it is. */
  async function createUpload(user, { file, ext, note = '', courseId = null }) {
    const buf = Buffer.from(await file.arrayBuffer()), job = await create(blank(user, { file: `upload${ext}`, name: clip(file.name, 80) }), courseId), path = join(DATA, 'jobs', job.id, job.file);
    await writeFile(path, buf);
    await downscale(path);
    makeCover(path, join(DATA, 'jobs', job.id, 'cover.jpg'), runCmd).catch(() => {});
    enqueue(() => read(job, { path, note, hash: sha(Buffer.concat([buf, Buffer.from(note)])) }));
    return job;
  }

  async function read(job, { text = null, path = null, note = '', hash = sha(text || '') }) {
    const t0 = Date.now();
    try {
      // One clearly posed typed problem needs no reader.
      const typed = text != null && readTypedQuestion(text), before = typed ? null : db.readBefore(`v6:${hash}`);
      const set = typed ? { questions: [typed] } : before || await extractQuestions({ file: path, text, note, llm: config.EXTRACT_MODEL, onQuestion: (x, h) => {
        if (h?.subject) job.subject ||= h.subject;
        if (h?.constants) job.constants ||= h.constants;
        if (h?.kind !== 'notes' && !job.questions.some((y) => y.id === x.id)) job.questions.push(x); // topics show once they are filed under their ideas
        changed(job);
      } }).catch((e) => { if (text == null || !e.rejected) throw e; return { questions: [normalizeQuestion({ text }, 0)] }; }); // what they typed is what they want taught
      // A line of a syllabus ("Matrix algebra, inverses, LU decomposition") is a topic for each thing it names.
      const items = set.syllabus ? set.topics.flatMap((t) => t.title.split(/[,;]\s+(?![^(]*\))/)).filter((x) => x.length > 2).map((title, i) => ({ id: `t${String(i + 1).padStart(2, '0')}`, title, text: title, options: [] })) : set.kind === 'notes' ? set.topics : set.questions;
      Object.assign(job, { subject: set.subject || '', constants: set.constants || '', ...(set.title && !job.title && { title: set.title }), ...(set.paper && { paper: set.paper }), ...(set.syllabus && { syllabus: true }),
        ...(set.kind === 'notes' && { kind: 'notes', notes: { summary: set.summary || '', formulas: set.formulas || [], traps: set.traps || [], exams: set.exams || [], ...(set.courses?.length && { courses: set.courses }) } }) });
      if (!typed) {
        if (!before) { const { usage, ...keep } = set; db.keepRead(`v6:${hash}`, keep); }
        db.recordUsage({ userId: job.userId, kind: 'extract', jobId: job.id, model: config.EXTRACT_MODEL, usage: before ? null : set.usage, fromCache: before ? 1 : 0, ms: Date.now() - t0 });
        // Every name in the upload is filed under its idea in one go.
        const names = items.map((x) => x.title || x.topic || x.concepts?.[0] || '').map(String), found = await ideas.resolve(names, { userId: job.userId, subject: job.subject });
        items.forEach((x, i) => { x.ideas = [...new Set([found[i], ...(x.concepts || []).map(ideas.find)].filter(Boolean))].slice(0, 3); });
      }
      job.questions = set.kind === 'notes' ? items.filter((x) => x.ideas.length).map((x) => ({ ...x, topic: ideas.nameOf(x.ideas[0]) })) : items;
      job.status = 'ready';
      await fileUnderCourse(job);
    } catch (e) { Object.assign(job, { status: 'failed', error: e.message }); }
    changed(job, { now: true });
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

  async function deleteJob(job) {
    const cur = live.get(job?.id) || job;
    if (!cur || deleting.has(cur.id) || isJobBusy(cur)) return { ok: false, status: 409, error: 'It is still being read. Remove it in a moment.' };
    cur.deleting = true;
    deleting.add(cur.id);
    live.delete(cur.id); cache.delete(cur.id); pubs.delete(cur.id);
    clearTimeout(saves.get(cur.id)); saves.delete(cur.id);
    db.dropJob(cur.id);
    announce(cur.id, cur.userId);
    try { await rm(join(DATA, 'jobs', cur.id), { recursive: true, force: true, maxRetries: 3 }); }
    finally { deleting.delete(cur.id); }
    return { ok: true };
  }
  const canAccess = (user, job) => Boolean(job && user && job.userId === user.id && !job.deleting && !deleting.has(job.id));

  return {
    get, canAccess, publicJob, listForUser, libraryPayload, setCourse, changed, createText, createUpload, deleteJob, runCmd, runEngine,
    makeCover: (src, out, width) => makeCover(src, out, runCmd, width),
    requireJob(user, id, res, msg = 'not found') { const job = get(id); if (canAccess(user, job)) return job; send(res, 404, { error: msg }); return null; },
    prune: () => { db.pruneReads(); const have = new Set(db.jobIds()); return pruneOrphans(join(DATA, 'jobs'), (id) => live.has(id) || deleting.has(id) || have.has(id)); },
    close() { clearTimeout(announcing); for (const [id, timer] of saves) { clearTimeout(timer); const j = live.get(id); if (j) db.putJob(j); } killAll(); sse.closeAll(); },
  };
}
