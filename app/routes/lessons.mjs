// Lessons: opening one, how far the student got, their writing on it, its quiz, and a version of their own.
import { join } from 'node:path';
import { quotaCheck } from '../entitlements.mjs';
import { readJson, reply, serveFile } from '../http.mjs';
import { madeOnce } from '../jobs/media.mjs';
import { clip } from '../sqlite.mjs';

/** The lesson and its voice belong together, also after a new recording: asked for each time, sent only when changed. */
const FILES = { 'lesson.json': 'private, no-cache', 'stage.html': 'private, no-cache', 'voice.m4a': 'private, no-cache', 'cover.jpg': 'private, max-age=86400', 'thumb.jpg': 'private, max-age=86400' };
const round1 = (v) => Math.round(Number(v) * 10) / 10;
/** A pen stroke as the page draws it, or null: [x, y, pressure] on the board's 1920×1080. */
function cleanStroke(s) {
  if (!Array.isArray(s?.pts) || !s.pts.length || s.pts.length > 5000) return null;
  const pts = s.pts.map((p) => [round1(p[0]), round1(p[1]), Math.round((Number(p[2]) || 0.5) * 100) / 100]);
  if (pts.some((p) => p.some((v) => !Number.isFinite(v)))) return null;
  return { n: Math.max(1, Math.round(Number(s.n)) || 1), tool: s.tool === 'hl' ? 'hl' : 'pen', color: /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : '#ffffff', w: Math.min(80, Math.max(1, Number(s.w) || 3)), ...(s.pen && { pen: true }), pts };
}

export function createLessonsRoutes({ db, auth, lessons, jobs, learner, ideas, names, memory, practice }) {
  /** What the lesson page needs besides the lesson: what to know before it, its quiz, and what comes after it in the course. */
  function around(user, l) {
    const a = lessons.about(l), course = memory.courses(user.id).find((c) => c.ideas.includes(l.idea)) || null, at = course ? course.ideas.indexOf(l.idea) : -1, next = at >= 0 ? course.ideas[at + 1] : null;
    const lang = memory.languageOf(user.id), named = (id) => ({ idea: id, name: names.shown(ideas.nameOf(id), lang), lesson: lessons.topic(id, course) });
    return { needs: (a.needIds || []).map(named), quiz: l.status === 'ready' ? a.quiz || [] : [], takeaway: a.takeaway || '', formulas: a.formulas || [], course: course?.id || null, next: next ? named(next) : null };
  }

  return async function handleLessonsRoute(req, res, url, user) {
    const p = url.pathname, uid = user.id;
    const [, fid, file] = /^\/lesson\/([a-f0-9]{12})\/([a-z0-9.]+)$/.exec(p) || [];
    if (fid) {
      if (!FILES[file] || !lessons.canSee(uid, lessons.get(fid))) return reply(res, 404, { error: 'no such lesson' });
      const path = join(lessons.dirOf(fid), file);
      if (file === 'thumb.jpg') await madeOnce(path, (tmp) => jobs.makeCover(join(lessons.dirOf(fid), 'cover.jpg'), tmp, 640)); // the cover as a list shows it
      // Its code was written by a model: opened by its own address, too, it must not act as the student who is signed in.
      if (file === 'stage.html') res.setHeader('Content-Security-Policy', `${res.getHeader('Content-Security-Policy')}; sandbox allow-scripts`);
      await serveFile(req, res, path, { cacheControl: FILES[file] });
      return true;
    }
    if (p === '/api/lessons') {
      if (req.method === 'GET') return reply(res, 200, { lessons: lessons.mine(uid) });
      if (req.method !== 'POST') return reply(res, 405, { error: 'GET or POST' });
      const body = await readJson(req, 32 * 1024);
      if (body.job) {
        const job = jobs.requireJob(user, String(body.job), res, 'no such upload'), question = job?.questions.find((x) => x.id === body.qid);
        if (!job) return true;
        if (job.status !== 'ready' || !question) return reply(res, 409, { error: 'It is not read yet.' });
        // A topic of a syllabus or of notes is a lesson like any other; a problem gets one of its own.
        if (question.topic && question.ideas?.[0]) return reply(res, 200, { lesson: lessons.open(user, { idea: question.ideas[0], course: job.courseId ? memory.course(uid, job.courseId) : null }) });
        return reply(res, 200, { lesson: lessons.explain(user, job, question) });
      }
      const course = body.courseId ? memory.course(uid, String(body.courseId)) : null;
      const topic = clip(body.topic, 160);
      let idea = ideas.get(body.idea)?.id || (topic && ideas.isFiled(topic) && ideas.find(topic));
      if (!idea && topic) {
        const quota = db && quotaCheck(db, user, 'practice');
        if (quota && !quota.ok) return reply(res, quota.status, { error: quota.error });
        if (auth && !auth.allow(`ideas:${uid}`, 20, 3600e3)) return reply(res, 429, { error: 'Too many requests. Wait a little and try again.' });
        idea = (await ideas.resolve([topic], { userId: uid, subject: course?.name || '' }))[0];
      }
      if (!idea) return reply(res, 400, { error: 'Name what you want to learn.' });
      return reply(res, 200, { lesson: lessons.open(user, { idea, course }) });
    }
    const [, id, what] = /^\/api\/lessons\/([a-f0-9]{12})(?:\/(progress|ink|version|quiz))?$/.exec(p) || [];
    if (!id) return false;
    const l = lessons.get(id), is = (method, w) => req.method === method && what === w;
    if (!lessons.canSee(uid, l)) return reply(res, 404, { error: 'no such lesson' });
    if (is('GET', undefined)) {
      if (l.status === 'ready' && l.idea && !l.user) {
        const summary = lessons.about(l).summary || '';
        practice.opened(uid, { key: id, idea: l.idea, method: summary, taught: ideas.isStep(l.idea) ? summary : '' });
      }
      return reply(res, 200, { lesson: lessons.shown(uid, l), ...around(user, l) });
    }
    if (is('DELETE', undefined)) { await lessons.remove(uid, id); return reply(res, 200, { ok: true }); }
    if (is('GET', 'ink')) return reply(res, 200, lessons.ink(uid, id));
    if (is('PUT', 'ink')) {
      const { part, strokes } = await readJson(req, 4e6);
      if (!Number.isInteger(part) || part < 0 || part > 99 || !Array.isArray(strokes)) return reply(res, 400, { error: 'part and strokes' });
      lessons.setInk(uid, id, part, strokes.slice(0, 1000).map(cleanStroke).filter(Boolean));
      return reply(res, 200, { ok: true });
    }
    if (is('POST', 'progress')) {
      const { t } = await readJson(req, 1e4);
      if (!Number.isFinite(t) || t < 0) return reply(res, 400, { error: 'bad time' });
      return reply(res, 200, lessons.progress(uid, id, t) || { done: false });
    }
    if (is('POST', 'version')) {
      const request = clip((await readJson(req, 1e4)).request, 800);
      return request ? reply(res, 200, { lesson: lessons.version(user, id, request) }) : reply(res, 400, { error: 'Say what should be different.' });
    }
    if (is('POST', 'quiz')) {
      const { q, option } = await readJson(req, 1e4), x = lessons.about(l).quiz?.[q];
      if (!x || !x.options[option]) return reply(res, 400, { error: 'no such question' });
      const right = option === x.answer, moved = l.idea ? learner.record(uid, { kind: 'answer', ideas: [l.idea], o: right ? 1 : 0, mc: true, job: id, ref: `quiz/${id}/${q}` }) : null;
      return reply(res, 200, { right, ...(moved && { mastery: moved }) });
    }
    return reply(res, 405, { error: 'method not allowed' });
  };
}
