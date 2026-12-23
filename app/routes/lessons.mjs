// One lesson: starting it, how far the student got, the boards they added to it, and what they wrote on it.
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CHANGE_KINDS, makeChange } from '../../engine/ai/change.mjs';
import { totals } from '../../engine/ai/prices.mjs';
import { PACE, voiceOf } from '../../engine/settings.mjs';
import { readJsonSafe, serially as createSerial, writeAtomic } from '../../engine/shared/fs.mjs';
import { quotaCheck } from '../entitlements.mjs';
import { readJson, reply } from '../http.mjs';
import { clip } from '../sqlite.mjs';

const WATCHED = 0.8, ORDINARY = ['slower', 'detour', 'example'];

function cleanStroke(s) {
  if (!Array.isArray(s?.pts) || !s.pts.length) return null;
  const pts = s.pts.filter(Array.isArray).slice(0, 4000).map((q) => [Math.round(Number(q[0])) || 0, Math.round(Number(q[1])) || 0, Math.round((Number(q[2]) || 0.5) * 100) / 100]);
  return pts.length ? { n: Math.max(1, Math.round(Number(s.n)) || 1), tool: s.tool === 'hl' ? 'hl' : 'pen',
    color: /^#[0-9a-f]{6}$/i.test(String(s.color)) ? String(s.color).toLowerCase() : '#ffffff', w: Math.min(60, Math.max(1, Number(s.w) || 3)), pen: !!s.pen, pts } : null;
}

export function createLessonsRoutes({ config, db, jobs, learner, start }) {
  const serially = createSerial(), changing = new Set();

  /** A board of the lesson again more slowly, cleared up, worked with other numbers, or as they ask. */
  async function change(req, res, user, job, part, lesson) {
    const ctx = jobs.lessonContext(job, part), dir = jobs.partDir(job.id, part), file = join(dir, 'changes.json'), changes = await readJsonSafe(file, []);
    if (req.method === 'GET') {
      const out = [];
      for (const c of changes) { const segs = (await Promise.all(c.segs.map((k) => readJsonSafe(join(dir, 'seg', `${k}.json`), null)))).filter(Boolean); if (segs.length) out.push({ ...c, segs }); }
      return reply(res, 200, { changes: out });
    }
    if (!ctx || lesson.status !== 'done') return reply(res, 409, { error: 'The lesson can be changed once it is finished.' });
    const body = await readJson(req, 1e5), kind = CHANGE_KINDS.has(body.kind) ? body.kind : 'detour', request = clip(body.request, 500), bi = Number(/^s(\d{1,3})$/.exec(body.board || '')?.[1]);
    if (!(bi >= 0 && bi < ctx.plan.boards.length)) return reply(res, 400, { error: 'which board?' });
    if (changing.has(dir)) return reply(res, 409, { error: 'A change is being made already.' });
    // An ordinary change (nothing said about it) is the same for everyone at this board: made once, under its own number.
    const common = 100 + bi * 3 + ORDINARY.indexOf(kind), ordinary = !request && ORDINARY.includes(kind) && !changes.some((c) => c.id === common), n = ordinary ? common : changes.reduce((a, c) => (c.id < 100 ? Math.max(a, c.id) : a), 0) + 1;
    const keep = async (made) => {
      changes.push(made);
      await writeAtomic(file, JSON.stringify(changes, null, 1));
      if (['slower', 'detour'].includes(kind) && ctx.ideas[0]) { learner.record(user.id, { kind: 'stuck', ideas: ctx.ideas.slice(0, 1), job: job.id, part, lesson: lesson.shared || '', board: bi, ref: `${job.id}/${part}/change/${n}` }); jobs.improve(lesson.shared, bi); }
      return reply(res, 200, { change: { ...made, segs: await Promise.all(made.segs.map((k) => readJsonSafe(join(dir, 'seg', `${k}.json`)))) } });
    };
    changing.add(dir);
    const t0 = Date.now(), abort = new AbortController();
    res.on('close', () => { if (!res.writableFinished) abort.abort(); });
    try {
      const had = ordinary && await jobs.sharedChange(job, part, n);
      if (had) return await keep({ ...had, at: Date.now() });
      const quota = quotaCheck(db, user, 'change');
      if (!quota.ok) return reply(res, quota.status, { error: quota.error, upgrade: quota.upgrade });
      const r = await makeChange({ plan: ctx.plan, bi, kind, request, llm: config.AGENT_MODEL, n, outDir: dir, signal: abort.signal, lesson: { voice: voiceOf(lesson.settings, config.NARRATOR), pace: PACE }, log: (m) => console.log(`${job.id}/${part}: ${m}`) });
      const made = { id: n, kind, after: `s${bi}`, title: r.boards[0].title, request, at: Date.now(), segs: r.segs.map((x) => x.k) };
      db.recordUsage({ userId: user.id, kind: 'change', jobId: job.id, part, model: config.AGENT_MODEL, usage: totals(r.calls), ms: Date.now() - t0 });
      if (ordinary) await jobs.shareChange(job, part, made).catch((e) => console.error(`change ${job.id}/${part}: not shared: ${e.message}`));
      return await keep(made);
    } catch (e) {
      if (abort.signal.aborted || res.writableEnded) return true;
      console.error(`change: ${e.stack || e.message}`);
      return reply(res, 500, { error: 'The new board could not be made just now.' });
    } finally { changing.delete(dir); }
  }

  async function ink(req, res, job, part) {
    const dir = join(config.DATA, 'jobs', job.id, 'ink'), file = join(dir, `${part}.json`);
    const load = () => readFile(file, 'utf8').then(JSON.parse, (e) => { if (e.code === 'ENOENT') return {}; throw e; });
    if (req.method === 'GET') return reply(res, 200, await load());
    const body = await readJson(req, 4e6);
    if (!/^s\d{1,4}$/.test(body.board || '') || !Array.isArray(body.strokes)) return reply(res, 400, { error: 'board and strokes' });
    const strokes = body.strokes.slice(0, 1000).map(cleanStroke).filter(Boolean);
    await serially(file, async () => {
      const all = await load();
      if (strokes.length) all[body.board] = strokes; else delete all[body.board];
      await mkdir(dir, { recursive: true });
      await writeAtomic(file, JSON.stringify(all));
    });
    return reply(res, 200, { ok: true });
  }

  return async function handleLessonsRoute(req, res, url, user) {
    const [, id, part, what] = /^\/api\/jobs\/([a-f0-9]{12})\/lessons(?:\/([a-z0-9-]+)\/(resume|changes|ink))?$/.exec(url.pathname) || [];
    if (!id) return false;
    const job = jobs.requireJob(user, id, res, 'no such upload');
    if (!job) return true;
    if (!part) {
      if (req.method !== 'POST') return reply(res, 405, { error: 'POST' });
      const body = await readJson(req, 1e5), q = job.questions?.find((x) => x.id === body.qid);
      if (job.status !== 'ready' || !q) return reply(res, 409, { error: 'its questions are not read yet' });
      const first = await start.settle(user.id, q.teach?.idea || null, body);
      if (first.ask) return reply(res, 200, { ask: first.ask, title: q.teach?.topic || '' });
      if (q.teach) q.teach.level = first.level;
      const r = await jobs.startLesson(job, q.id, { ...job.settings, ...body.settings, explanation: first.style }, { user });
      return r.ok ? reply(res, 200, { part: r.part, job: jobs.publicJob(job) }) : reply(res, r.status, { error: r.error, upgrade: r.upgrade });
    }
    const lesson = job.lessons?.[part];
    if (!lesson) return reply(res, 404, { error: 'no such lesson' });
    if (what === 'ink' && ['GET', 'PUT'].includes(req.method)) return ink(req, res, job, part);
    if (what === 'changes' && ['GET', 'POST'].includes(req.method)) return change(req, res, user, job, part, lesson);
    if (what !== 'resume' || req.method !== 'POST') return reply(res, 405, { error: 'method not allowed' });
    const t = Number((await readJson(req, 1e4)).t);
    if (!Number.isFinite(t) || t < 0) return reply(res, 400, { error: 'bad time' });
    // Nobody waits for the last second of a lesson: most of it is watched, and watched stays watched.
    const done = Boolean(lesson.resume?.done || (lesson.status === 'done' && lesson.seconds && t >= WATCHED * lesson.seconds));
    if (done && !lesson.resume?.done) learner.record(user.id, { kind: 'watched', ideas: lesson.ideas || [], job: job.id, part, ref: `${job.id}/${part}` });
    jobs.updateResume(job, part, { t: Math.round(t * 10) / 10, at: Date.now(), done });
    return reply(res, 200, { done });
  };
}
