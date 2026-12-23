// The student's uploads and lessons: the library and its live updates, sending something in, starting a lesson on an idea.
import { extname } from 'node:path';
import { MIME } from '../../engine/ai/extract.mjs';
import { QUESTION_STYLES } from '../../engine/plan/schema.mjs';
import { settingsFor } from '../../engine/settings.mjs';
import { planOf, quotaCheck } from '../entitlements.mjs';
import { httpError, parseMultipart, readJson, reply } from '../http.mjs';
import { clip } from '../sqlite.mjs';
import { EXPECTED } from '../state.mjs';

const MB = 1024 * 1024;

export function createJobsRoutes({ config, db, ledger, sse, jobs, ideas, memory, start }) {
  const tooMany = () => httpError(429, `${config.UPLOADS_PER_HOUR} uploads an hour at most; try again a little later`);
  return async function handleJobsRoute(req, res, url, user) {
    const p = url.pathname, is = (method, path) => req.method === method && p === path;
    if (is('GET', '/api/settings')) return reply(res, 200, { settings: settingsFor(config.NARRATOR), styles: QUESTION_STYLES, expectedBoards: EXPECTED });
    if (is('GET', '/api/jobs')) return reply(res, 200, jobs.libraryPayload(user));
    if (is('GET', '/api/events')) {
      const { jobs: list, ...status } = jobs.libraryPayload(user);
      sse.addClient(user.id, req, res, [{ event: 'library', data: { jobs: list } }, { event: 'status', data: status }]);
      return true;
    }
    if (is('POST', '/api/jobs')) {
      const quota = quotaCheck(db, user, 'upload');
      if (!quota.ok) return reply(res, quota.status, { error: quota.error, upgrade: quota.upgrade });
      const length = Number(req.headers['content-length']), max = planOf(user).maxUploadMb * MB;
      if (!Number.isFinite(length)) return reply(res, 411, { error: 'the upload needs a Content-Length' });
      if (length > max + 64 * 1024) return reply(res, 413, { error: `the file is larger than ${max / MB} MB` });
      const form = await parseMultipart(req, max + 64 * 1024), file = form.get('file'), text = String(form.get('text') || '').trim();
      if (!file?.size && !text) return reply(res, 400, { error: 'add a file or paste the question' });
      const ext = file?.size ? extname(file.name || '').toLowerCase() : null;
      if (ext !== null && !MIME[ext]) return reply(res, 400, { error: `unsupported file type "${ext}": use an image, a PDF or a text file` });
      if (!ledger.upload(user.id, config.UPLOADS_PER_HOUR)) throw tooMany();
      let settings = {};
      try { settings = JSON.parse(String(form.get('settings') || '{}')); } catch {}
      const courseId = form.has('course') ? String(form.get('course')) : null;
      const job = ext === null ? await jobs.createText(user, { text, settings, courseId }) : await jobs.createUpload(user, { file, ext, note: clip(text, 300), settings, courseId });
      return reply(res, 200, { id: job.id, job: jobs.publicJob(job) });
    }
    if (is('POST', '/api/lessons')) {
      const body = await readJson(req, 32 * 1024), courseId = body.courseId ? String(body.courseId) : null;
      const idea = ideas.get(body.idea)?.id || (await ideas.resolve([clip(body.topic, 160)], { userId: user.id, subject: memory.course(user.id, courseId || '')?.name || '' }))[0];
      if (!idea) return reply(res, 400, { error: 'name what you want to learn' });
      // One they have opens as it is; `style` asks for it in another way. Otherwise what is not known about them is asked first.
      const had = !body.style && jobs.lessonOn(user, idea), first = had ? {} : await start.settle(user.id, idea, body);
      if (first.ask) return reply(res, 200, { ask: first.ask, title: ideas.nameOf(idea), idea });
      const r = had ? { ok: true, cached: true, ...had } : await jobs.createLesson(user, { idea, courseId, level: first.level, settings: { ...body.settings, explanation: first.style } });
      return r.ok ? reply(res, 200, { id: r.job.id, part: r.part, cached: Boolean(r.cached), job: jobs.publicJob(r.job) }) : reply(res, r.status, { error: r.error, upgrade: r.upgrade });
    }
    const [, id] = /^\/api\/jobs\/([a-f0-9]{12})$/.exec(p) || [];
    if (!id || !['PATCH', 'DELETE'].includes(req.method)) return false;
    const job = jobs.requireJob(user, id, res, 'no such upload');
    if (!job) return true;
    if (req.method === 'DELETE') { const r = await jobs.deleteJob(job); return reply(res, r.ok ? 200 : r.status, r.ok ? { ok: true } : { error: r.error }); }
    const patch = await readJson(req, 1e4);
    if (Object.hasOwn(patch, 'courseId') && !jobs.setCourse(job, String(patch.courseId ?? ''))) return reply(res, 400, { error: 'no such course' });
    if (Object.hasOwn(patch, 'title')) { const title = clip(patch.title, 80); if (title) job.title = title; else delete job.title; jobs.changed(job, { now: true }); }
    return reply(res, 200, { job: jobs.publicJob(job) });
  };
}
