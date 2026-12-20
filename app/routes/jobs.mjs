import { readdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { MIME } from '../../engine/ai/extract.mjs';
import { QUESTION_STYLES as STYLES } from '../../engine/plan/schema.mjs';
import { readJsonSafe } from '../../engine/shared/fs.mjs';
import { LETTERS } from '../../engine/shared/text.mjs';
import { clampTz, parseMultipart, readJson, reply } from '../http.mjs';
import { MAX_UPLOAD, userSettingsFor } from '../jobs.mjs';
import { planOf, quotaCheck } from '../entitlements.mjs';
import { clip } from '../sqlite.mjs';
import { EXPECTED, STEPS, readable } from '../state.mjs';

const parseConstants = (raw) => (!raw ? [] : Array.isArray(raw) ? raw : String(raw).split(/\n|;\s*/).map((l) => l.trim()).filter(Boolean));

const stripBoardMarkup = (s) => String(s || '')
  .replace(/\{[a-z]+(?:#[\w-]+)?\|([^}]*)\}/gi, '$1')
  .replace(/==([^=]+)==/g, '$1')
  .replace(/\^\^/g, '')
  .replace(/\\(?:blue|orange|green|purple|grey|yellow|pink)\{([^}]*)\}/g, '$1')
  .trim();

function extractFormulas(plan, solvedData) {
  const formulas = [], seen = new Set();
  const push = (v) => { const s = stripBoardMarkup(v); if (s && !seen.has(s) && formulas.length < 4) { seen.add(s); formulas.push(s); } };
  for (const b of plan?.boards || []) for (const beat of b.beats || []) for (const blk of beat.show || []) {
    if (blk.type === 'math' && blk.tex) push(`$${blk.tex}$`);
    else if (blk.type === 'box' && blk.kind === 'rule' && blk.text) push(blk.text);
  }
  if (!formulas.length) for (const step of solvedData?.solved?.steps || []) if (readable(step) && /[=×÷^]/.test(step)) push(step);
  return formulas;
}

const extractValues = (plan, solvedData) => Object.entries(plan?.facts || solvedData?.run?.facts || {}).slice(0, 6)
  .map(([key, f]) => ({ label: f?.means || key, value: typeof f?.value === 'number' ? +f.value.toPrecision(4) : f?.value, unit: f?.unit || '' }));

async function compileCheatsheet({ config, jobs, learning, job, user }) {
  const solvedDir = join(config.DATA, 'jobs', job.id, 'solved'), solvedFiles = await readdir(solvedDir).catch(() => []), items = [];
  for (const q of job.questions || []) {
    const lessons = Object.entries(job.lessons || {}).filter(([, l]) => l.qid === q.id);
    const part = (lessons.find(([, l]) => l.status === 'done') || lessons[0])?.[0] || null;
    const ctx = part ? jobs.tutorContext(job, part) : null;
    const sf = solvedFiles.find((n) => n.startsWith(`${q.id}-`) && n.endsWith('.json'));
    const solvedData = sf ? await readJsonSafe(join(solvedDir, sf)) : null;
    if (!ctx?.plan && !solvedData?.solved && !solvedData?.verified) continue;
    const plan = ctx?.plan || null, verified = ctx?.verified || solvedData?.verified || null;
    const opt = verified?.option || plan?.answer?.option || null;
    const val = verified?.value != null ? `${+Number(verified.value).toPrecision(4)}${verified.unit ? ` ${verified.unit}` : ''}` : '';
    items.push({
      qid: q.id, id: q.id, part, topic: plan?.topic || q.topic || '', keySentence: plan?.key_sentence || readable(solvedData?.solved?.big_idea) || '',
      answer: { option: opt, text: plan?.answer?.text || val || (opt && q.options?.[LETTERS.indexOf(opt)]) || '' },
      formulas: extractFormulas(plan, solvedData), values: extractValues(plan, solvedData), trap: readable(solvedData?.solved?.trap) || '',
    });
  }
  return { jobId: job.id, title: job.title || job.name || 'Exam Cheat Sheet', subject: job.subject || '', readiness: learning?.readinessFor?.(user.id, job) || null, constants: parseConstants(job.constants), questions: items };
}

export function createJobsRoutes({ config, db = null, ledger, sse, jobs, learning, memory = null }) {
  const courseCheatCache = new Map();
  const CHEAT_TTL_MS = 15_000;

  async function compileCourseCheatsheet(courseId, user, tz = 0) {
    const course = memory?.course?.(user.id, courseId);
    if (!course) return null;
    const cJobs = jobs.listForUser(user).filter((j) => j.courseId === courseId && !j.deleting);
    const now = Date.now();
    const revKey = JSON.stringify([user.id, courseId, tz, course.name, course.exam || '', course.exams || [], cJobs.map((j) => `${j.id}@${j.rev || 0}`)]);
    const cached = courseCheatCache.get(revKey);
    if (cached && now - cached.at < CHEAT_TTL_MS) return cached.data;
    const constants = [], formulas = [], traps = [], questions = [], conceptSet = new Set();
    const seenConst = new Set(), seenForm = new Set(), seenTrap = new Set();
    const addUnique = (arr, set, v, max) => { const s = String(v || '').trim(); if (s && !set.has(s) && arr.length < max) { set.add(s); arr.push(s); } };
    for (const j of cJobs) {
      for (const c of parseConstants(j.constants)) addUnique(constants, seenConst, c, 24);
      if (j.kind === 'notes' && j.notes) {
        for (const f of j.notes.formulas || []) addUnique(formulas, seenForm, f, 30);
        for (const t of j.notes.traps || []) addUnique(traps, seenTrap, t, 20);
        for (const t of j.topics || []) for (const c of t.concepts || []) conceptSet.add(c);
      }
      const sub = await compileCheatsheet({ config, jobs, learning, job: j, user });
      for (const item of sub.questions || []) {
        for (const f of item.formulas || []) addUnique(formulas, seenForm, f, 30);
        if (item.trap) addUnique(traps, seenTrap, item.trap, 20);
        questions.push({ ...item, jobId: j.id, jobTitle: j.title || j.name || '' });
      }
      for (const q of j.questions || []) for (const c of q.concepts || []) conceptSet.add(c);
    }
    const overview = learning?.overview ? learning.overview(tz, user.id) : null;
    const jobIds = new Set(cJobs.map((j) => j.id));
    const cConcepts = (overview?.concepts || []).filter((c) => (c.courses || []).includes(course.id) || (c.jobs || []).some((id) => jobIds.has(id)) || conceptSet.has(c.concept));
    for (const c of cConcepts) conceptSet.add(c.concept);
    const personalTraps = (overview?.mistakeRadar || []).filter((m) => !conceptSet.size || (m.concepts || []).some((c) => conceptSet.has(c)));
    const readiness = cConcepts.length ? (learning?.readinessFor?.(user.id, { courseId: course.id, conceptSet }) || null) : null;
    const data = {
      courseId: course.id, title: course.name, subject: course.name, exam: course.exam || '', exams: course.exams || [],
      readiness, constants, formulas, traps, personalTraps, questions,
    };
    if (courseCheatCache.size > 100) for (const [k, v] of courseCheatCache) if (now - v.at >= CHEAT_TTL_MS) courseCheatCache.delete(k);
    while (courseCheatCache.size >= 200) courseCheatCache.delete(courseCheatCache.keys().next().value);
    courseCheatCache.set(revKey, { at: now, data });
    return data;
  }

  return async function handleJobsRoute(req, res, url, user) {
    const p = url.pathname;
    if (p === '/api/settings' && req.method === 'GET') {
      const list = userSettingsFor(config.NARRATOR);
      return reply(res, 200, { settings: config.FREE_TEXT_SETTINGS ? list : list.map(({ allowText, ...s }) => s), styles: STYLES, steps: STEPS, expectedBoards: EXPECTED, model: config.PLANNER_MODEL, ttsModel: config.NARRATOR });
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
      if (db) {
        const qCheck = quotaCheck(db, user, 'quiz');
        if (!qCheck.ok) return reply(res, qCheck.status, { error: qCheck.error, ...(qCheck.upgrade != null && { upgrade: qCheck.upgrade }) });
      }
      const uploadLimit = config.UPLOADS_PER_HOUR || 5;
      if (ledger.canUpload && !ledger.canUpload(user.id, uploadLimit)) return reply(res, 429, { error: `${uploadLimit} upload${uploadLimit === 1 ? '' : 's'} an hour at most; try again later` });
      const length = Number(req.headers['content-length']);
      if (!Number.isFinite(length)) return reply(res, 411, { error: 'the upload needs a Content-Length' });
      const maxUpload = Math.max(MAX_UPLOAD, (planOf(user).maxUploadMb || 20) * 1024 * 1024);
      if (length > maxUpload + 64 * 1024) return reply(res, 413, { error: `the file is larger than ${maxUpload >> 20} MB` });
      const form = await parseMultipart(req, maxUpload + 64 * 1024), file = form.get('file'), text = String(form.get('text') || '').trim();
      if ((!file || !file.size) && !text) return reply(res, 400, { error: 'add a file or paste the question' });
      if (file && file.size > maxUpload) return reply(res, 400, { error: `the file is larger than ${maxUpload >> 20} MB` });
      const ext = file && file.size ? extname(file.name || '').toLowerCase() : null;
      if (ext !== null && !MIME[ext]) return reply(res, 400, { error: `unsupported file type "${ext}": use an image, a PDF or a text file` });
      if (!ledger.upload(user.id, uploadLimit)) return reply(res, 429, { error: `${uploadLimit} upload${uploadLimit === 1 ? '' : 's'} an hour at most; try again later` });
      let settings = {};
      try { settings = JSON.parse(String(form.get('settings') || '{}')); } catch {}
      const courseId = form.has('course') ? String(form.get('course')) : null;
      const made = ext === null ? await jobs.createText(user, { text, settings, courseId }) : await jobs.createUpload(user, { file, ext, settings, courseId });
      return reply(res, 200, { id: made.id, job: jobs.publicJob(made) });
    }
    const one = /^\/api\/jobs\/([a-f0-9]{12})$/.exec(p);
    if (one && (req.method === 'PATCH' || req.method === 'DELETE')) {
      const job = jobs.requireJob(user, one[1], res, 'no such upload');
      if (!job) return true;
      if (req.method === 'PATCH') {
        const patch = await readJson(req, 1e4);
        if (Object.hasOwn(patch, 'courseId') && !jobs.setCourse(job, String(patch.courseId ?? ''))) return reply(res, 400, { error: 'no such course' });
        if (Object.hasOwn(patch, 'title') || !Object.hasOwn(patch, 'courseId')) {
          const title = clip(patch.title, 80);
          if (title) job.title = title; else delete job.title;
        }
        jobs.changed(job, { now: true });
        return reply(res, 200, { ok: true, job: jobs.publicJobFor(user, job) });
      }
      const r = await jobs.deleteJob(job);
      return reply(res, r.ok ? 200 : (r.status || 409), r.ok ? { ok: true } : { error: r.error });
    }
    if (p === '/api/topics' && req.method === 'POST') {
      const body = await readJson(req, 32 * 1024);
      const topic = clip(body.topic, 160);
      if (topic.length < 3) return reply(res, 400, { error: 'name the topic to learn' });
      const knows = clip(body.knows || '', 300);
      const depth = ['short', 'standard', 'deep'].includes(body.depth) ? body.depth : 'standard';
      const settings = body.settings && typeof body.settings === 'object' ? body.settings : {};
      const cached = Boolean(jobs.isTopicCached?.(user, { topic, knows, depth, settings }));
      if (db) {
        const qCheck = quotaCheck(db, user, 'lesson', { cached });
        if (!qCheck.ok) return reply(res, qCheck.status, { error: qCheck.error, ...(qCheck.upgrade != null && { upgrade: qCheck.upgrade }) });
      }
      const maxActive = config.ACTIVE_LESSONS || 10;
      if (!cached && ledger.canStart && !ledger.canStart(user.id, maxActive)) {
        return reply(res, 429, { error: `${maxActive} lessons are already waiting or being made; wait for one to finish` });
      }
      const uploadLimit = config.UPLOADS_PER_HOUR || 5;
      if (!cached && !ledger.upload(user.id, uploadLimit)) return reply(res, 429, { error: `${uploadLimit} new lessons an hour at most; try again later` });
      const courseId = body.courseId ? String(body.courseId) : null;
      const courseObj = courseId ? memory?.course?.(user.id, courseId) : null;
      const r = await jobs.createTopic(user, {
        topic, course: courseObj?.name || clip(body.course || '', 80), knows, depth, settings,
        courseId: courseObj ? courseObj.id : null,
      });
      return r.ok ? reply(res, 200, { ok: true, id: r.job.id, part: r.part, cached: Boolean(r.cached), job: jobs.publicJobFor(user, r.job) })
        : reply(res, r.status || 400, { error: r.error || 'the lesson could not be started', ...(r.upgrade != null && { upgrade: r.upgrade }) });
    }
    const ccs = /^\/api\/courses\/([a-f0-9]{12})\/cheatsheet$/.exec(p);
    if (ccs && req.method === 'GET') {
      const data = await compileCourseCheatsheet(ccs[1], user, clampTz(url.searchParams.get('tz')));
      return data ? reply(res, 200, data) : reply(res, 404, { error: 'no such course' });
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
