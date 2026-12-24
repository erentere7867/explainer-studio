// The student's uploads: the library and its live updates, and sending something in.
import { extname } from 'node:path';
import { MIME } from '../../engine/ai/extract.mjs';
import { planOf, quotaCheck } from '../entitlements.mjs';
import { httpError, parseMultipart, readJson, reply } from '../http.mjs';
import { clip } from '../sqlite.mjs';

const MB = 1024 * 1024;

export function createJobsRoutes({ config, db, ledger, sse, jobs, lessons }) {
  const tooMany = () => httpError(429, `${config.UPLOADS_PER_HOUR} uploads an hour at most; try again a little later`);
  return async function handleJobsRoute(req, res, url, user) {
    const p = url.pathname, is = (method, path) => req.method === method && p === path;
    if (is('GET', '/api/jobs')) return reply(res, 200, { ...jobs.libraryPayload(user), lessons: lessons.mine(user.id) });
    if (is('GET', '/api/events')) {
      const { jobs: list, ...status } = jobs.libraryPayload(user);
      sse.addClient(user.id, req, res, [{ event: 'library', data: { jobs: list, lessons: lessons.mine(user.id) } }, { event: 'status', data: status }]);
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
      const courseId = form.has('course') ? String(form.get('course')) : null;
      const job = ext === null ? await jobs.createText(user, { text, courseId }) : await jobs.createUpload(user, { file, ext, note: clip(text, 300), courseId });
      return reply(res, 200, { id: job.id, job: jobs.publicJob(job) });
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
