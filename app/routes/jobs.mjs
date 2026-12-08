import { randomBytes } from 'node:crypto';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { MIME } from '../../engine/ai/extract.mjs';
import { QUESTION_STYLES as STYLES } from '../../engine/plan/schema.mjs';
import { readJsonSafe } from '../../engine/shared/fs.mjs';
import { LETTERS } from '../../engine/shared/text.mjs';
import { parseMultipart, readJson, send } from '../http.mjs';
import { MAX_UPLOAD, userSettingsFor } from '../jobs.mjs';
import { planOf } from '../plans.mjs';
import { EXPECTED, STEPS } from '../state.mjs';

const reply = (res, status, body) => (send(res, status, body), true);
const parseConstants = (raw) => (!raw ? [] : Array.isArray(raw) ? raw : String(raw).split(/\n|;\s*/).map((l) => l.trim()).filter(Boolean));

function extractFormulas(plan, solvedData) {
  const formulas = [], seen = new Set();
  const push = (v) => { const s = String(v || '').trim(); if (s && !seen.has(s) && formulas.length < 4) { seen.add(s); formulas.push(s); } };
  for (const b of plan?.boards || []) for (const beat of b.beats || []) for (const blk of beat.show || []) {
    if (blk.type === 'math' && blk.tex) push(`$${blk.tex}$`);
    else if (blk.type === 'box' && blk.kind === 'rule' && blk.text) push(blk.text);
  }
  if (!formulas.length) for (const step of solvedData?.solved?.steps || []) if (/[=×÷^]/.test(step)) push(step);
  return formulas;
}

function extractValues(plan, solvedData) {
  return Object.entries(plan?.facts || solvedData?.run?.facts || {}).slice(0, 6).map(([key, f]) => ({
    label: f?.means || key, value: typeof f?.value === 'number' ? +f.value.toPrecision(4) : f?.value, unit: f?.unit || '',
  }));
}

async function compileCheatsheet({ config, jobs, learning, job, user }) {
  const solvedDir = join(config.DATA, 'jobs', job.id, 'solved');
  const solvedFiles = await readdir(solvedDir).catch(() => []);
  const items = [];
  for (const q of job.questions || []) {
    const lessons = Object.entries(job.lessons || {}).filter(([, l]) => l.qid === q.id);
    const part = (lessons.find(([, l]) => l.status === 'done') || lessons[0])?.[0] || null;
    const ctx = part ? jobs.tutorContext(job, part) : null;
    const sf = solvedFiles.find((n) => n.startsWith(`${q.id}-`) && n.endsWith('.json'));
    const solvedData = sf ? await readJsonSafe(join(solvedDir, sf)) : null;
    if (!ctx?.plan && !solvedData?.solved && !solvedData?.verified) continue;
    const plan = ctx?.plan || null, verified = ctx?.verified || solvedData?.verified || null;
    const answerOpt = verified?.option || plan?.answer?.option || null;
    const answerVal = verified?.value != null ? `${+Number(verified.value).toPrecision(4)}${verified.unit ? ` ${verified.unit}` : ''}` : '';
    items.push({
      qid: q.id, id: q.id, part, topic: plan?.topic || q.topic || '',
      keySentence: plan?.key_sentence || solvedData?.solved?.big_idea || '',
      answer: { option: answerOpt, text: plan?.answer?.text || answerVal || (answerOpt && q.options?.[LETTERS.indexOf(answerOpt)]) || '' },
      formulas: extractFormulas(plan, solvedData), values: extractValues(plan, solvedData), trap: solvedData?.solved?.trap || '',
    });
  }
  return {
    jobId: job.id, title: job.title || job.name || 'Exam Cheat Sheet', subject: job.subject || '',
    readiness: learning?.readinessFor?.(user.id, job) || null, constants: parseConstants(job.constants), questions: items,
  };
}

export function createJobsRoutes({ config, ledger, sse, jobs, learning }) {
  return async function handleJobsRoute(req, res, url, user) {
    const p = url.pathname;
    if (p === '/api/settings' && req.method === 'GET') {
      const list = userSettingsFor(config.NARRATOR);
      return reply(res, 200, {
        settings: config.FREE_TEXT_SETTINGS ? list : list.map(({ allowText, ...s }) => s),
        styles: STYLES, steps: STEPS, expectedBoards: EXPECTED, model: config.PLANNER_MODEL, ttsModel: config.NARRATOR,
      });
    }
    if (p === '/api/jobs' && req.method === 'GET') return reply(res, 200, jobs.libraryPayload(user));
    if (p === '/api/events' && req.method === 'GET') {
      const payload = jobs.libraryPayload(user);
      sse.addClient(user.id, req, res, [
        { event: 'library', data: payload },
        { event: 'status', data: { running: payload.running, queued: payload.queued, credits: payload.credits, ...(payload.account && { account: payload.account }) } },
      ]);
      return true;
    }
    if (p === '/api/jobs' && req.method === 'POST') {
      const length = Number(req.headers['content-length']);
      if (!Number.isFinite(length)) return reply(res, 411, { error: 'the upload needs a Content-Length' });
      const maxUpload = Math.max(MAX_UPLOAD, (planOf(user).maxUploadMb || 20) * 1024 * 1024);
      if (length > maxUpload + 64 * 1024) return reply(res, 413, { error: `the file is larger than ${maxUpload >> 20} MB` });
      const form = await parseMultipart(req, maxUpload + 64 * 1024);
      const file = form.get('file'), text = String(form.get('text') || '').trim();
      if ((!file || !file.size) && !text) return reply(res, 400, { error: 'add a file or paste the question' });
      if (file && file.size > maxUpload) return reply(res, 400, { error: `the file is larger than ${maxUpload >> 20} MB` });
      const ext = file && file.size ? extname(file.name || '').toLowerCase() : null;
      if (ext !== null && !MIME[ext]) return reply(res, 400, { error: `unsupported file type "${ext}": use an image, a PDF or a text file` });
      const uploadLimit = config.UPLOADS_PER_HOUR || 5;
      if (!ledger.upload(user.id, uploadLimit)) return reply(res, 429, { error: `${uploadLimit} upload${uploadLimit === 1 ? '' : 's'} an hour at most; try again later` });
      let parsedSettings = {};
      try { parsedSettings = JSON.parse(String(form.get('settings') || '{}')); } catch {}
      if (ext === null) {
        const made = await jobs.createText(user, { text, settings: parsedSettings, courseId: form.has('course') ? String(form.get('course')) : null });
        return reply(res, 200, { id: made.id, job: jobs.publicJob(made) });
      }
      const id = randomBytes(6).toString('hex'), dir = join(config.DATA, 'jobs', id);
      await mkdir(dir, { recursive: true });
      const job = { id, userId: user.id, created: Date.now(), settings: jobs.cleanSettings(parsedSettings), lessons: {}, questions: [] };
      const uploadPath = join(dir, `upload${ext}`);
      await writeFile(uploadPath, Buffer.from(await file.arrayBuffer()));
      await jobs.downscale(uploadPath);
      Object.assign(job, { file: `upload${ext}`, name: String(file.name).slice(0, 80) });
      jobs.ensureCoverBackground(job);
      jobs.set(id, job);
      // A course chosen with the upload ('' for none on purpose); left out, the app files it once it is read.
      if (form.has('course') && !jobs.setCourse(job, String(form.get('course')))) delete job.courseId;
      jobs.enqueue(jobs.readJob(job, user));
      return reply(res, 200, { id, job: jobs.publicJob(job) });
    }
    const one = /^\/api\/jobs\/([a-f0-9]{12})$/.exec(p);
    if (one && (req.method === 'PATCH' || req.method === 'DELETE')) {
      const job = jobs.get(one[1]);
      if (!jobs.canAccess(user, job)) return reply(res, 404, { error: 'no such upload' });
      if (req.method === 'PATCH') {
        const patch = await readJson(req, 1e4);
        if (Object.hasOwn(patch, 'courseId') && !jobs.setCourse(job, String(patch.courseId ?? ''))) return reply(res, 400, { error: 'no such course' });
        if (Object.hasOwn(patch, 'title') || !Object.hasOwn(patch, 'courseId')) {
          const title = String(patch.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
          if (title) job.title = title; else delete job.title;
        }
        jobs.changed(job, { now: true });
        return reply(res, 200, { ok: true, job: jobs.publicJob(job) });
      }
      const r = await jobs.deleteJob(job);
      return reply(res, r.ok ? 200 : (r.status || 409), r.ok ? { ok: true } : { error: r.error });
    }
    const pf = /^\/api\/jobs\/([a-f0-9]{12})\/questions\/([\w-]{1,24})\/prefetch$/.exec(p);
    if (pf && req.method === 'POST') {
      const job = jobs.get(pf[1]);
      if (!jobs.canAccess(user, job) || job.deleting || job.status !== 'ready' || !job.questions?.some((q) => q.id === pf[2])) return reply(res, 404, { error: 'no such question' });
      return reply(res, 200, { state: await jobs.prefetch(job, pf[2]) });
    }
    const cs = /^\/api\/jobs\/([a-f0-9]{12})\/cheatsheet$/.exec(p);
    if (cs && req.method === 'GET') {
      const job = jobs.get(cs[1]);
      if (!jobs.canAccess(user, job) || job.deleting) return reply(res, 404, { error: 'no such upload' });
      return reply(res, 200, await compileCheatsheet({ config, jobs, learning, job, user }));
    }
    return false;
  };
}
