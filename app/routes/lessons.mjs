import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CHANGE_KINDS, makeChange } from '../../engine/ai/change.mjs';
import { dollars, totals } from '../../engine/ai/prices.mjs';
import { resolveSettings } from '../../engine/settings.mjs';
import { readJsonSafe, serially as createSerial } from '../../engine/shared/fs.mjs';
import { quotaCheck } from '../entitlements.mjs';
import { readJson, reply } from '../http.mjs';
import { writeAtomic } from '../state.mjs';

const serially = createSerial();

function cleanStroke(s) {
  if (!Array.isArray(s?.pts) || !s.pts.length) return null;
  const pts = s.pts.filter(Array.isArray).slice(0, 4000).map((q) => [Math.round(Number(q[0])) || 0, Math.round(Number(q[1])) || 0, Math.round((Number(q[2]) || 0.5) * 100) / 100]);
  return pts.length ? { n: Math.max(1, Math.round(Number(s.n)) || 1), tool: s.tool === 'hl' ? 'hl' : 'pen',
    color: /^#[0-9a-f]{6}$/i.test(String(s.color)) ? String(s.color).toLowerCase() : '#ffffff', w: Math.min(60, Math.max(1, Number(s.w) || 3)), pen: !!s.pen, pts } : null;
}

export function createLessonsRoutes({ config, db, jobs, learning }) {
  const changing = new Set();
  const savedResume = new WeakMap();

  return async function handleLessonsRoute(req, res, url, user) {
    const p = url.pathname;

    const createMatch = /^\/api\/jobs\/([a-f0-9]{12})\/lessons$/.exec(p);
    if (createMatch && req.method === 'POST') {
      const job = jobs.get(createMatch[1]);
      if (!jobs.canAccess(user, job) || job.deleting || job.status !== 'ready') return reply(res, 404, { error: 'no such job, or its questions are not read yet' });
      const body = await readJson(req, 1e5);
      if (!job.questions?.some((q) => q.id === body.qid)) return reply(res, 400, { error: 'no such question' });
      const r = await jobs.startLesson(job, body.qid, body.settings || job.settings, { user });
      return r.ok ? reply(res, 200, { ok: true, part: r.part, job: jobs.publicJobFor(user, job) }) : reply(res, r.status, { error: r.error });
    }

    const vidMatch = /^\/api\/jobs\/([a-f0-9]{12})\/lessons\/([a-z0-9-]+)\/video$/.exec(p);
    if (vidMatch && req.method === 'POST') {
      const job = jobs.get(vidMatch[1]), lesson = jobs.canAccess(user, job) ? job?.lessons?.[vidMatch[2]] : null;
      if (!lesson || lesson.status !== 'done') return reply(res, 404, { error: 'no finished lesson there' });
      if (!lesson.mp4 || lesson.mp4.status === 'failed') { const r = jobs.startVideo(job, vidMatch[2], { user }); if (r && !r.ok) return reply(res, r.status, { error: r.error }); }
      return reply(res, 200, { ok: true });
    }

    const resMatch = /^\/api\/jobs\/([a-f0-9]{12})\/lessons\/([a-z0-9-]+)\/resume$/.exec(p);
    if (resMatch && req.method === 'POST') {
      const job = jobs.get(resMatch[1]), lesson = jobs.canAccess(user, job) ? job?.lessons?.[resMatch[2]] : null;
      if (!lesson) return reply(res, 404, { error: 'no such lesson' });
      const body = await readJson(req, 1e4), t = Number(body.t);
      if (!Number.isFinite(t) || t < 0) return reply(res, 400, { error: 'bad time' });
      const nextT = Math.round(t * 10) / 10, nextDone = !!body.done && lesson.status === 'done', prev = lesson.resume;
      const saved = savedResume.get(lesson) || prev;
      const resume = { t: nextT, at: Date.now(), done: nextDone };
      if (saved && Boolean(saved.done) === nextDone && Math.abs(nextT - (Number(saved.t) || 0)) < 1) {
        if (!savedResume.has(lesson)) savedResume.set(lesson, prev);
        lesson.resume = resume;
        job.opened = Math.max(job.opened || 0, resume.at);
      } else {
        jobs.updateResume(job, resMatch[2], resume);
        savedResume.set(lesson, resume);
      }
      learning.watched(job, resMatch[2], lesson);
      return reply(res, 200, { ok: true });
    }

    const chMatch = /^\/api\/jobs\/([a-f0-9]{12})\/lessons\/([a-z0-9-]+)\/changes$/.exec(p);
    if (chMatch) {
      const [, jobId, part] = chMatch, job = jobs.get(jobId), l = jobs.canAccess(user, job) ? job?.lessons?.[part] : null;
      const ctx = l && jobs.tutorContext(job, part);
      if (!ctx) return reply(res, 404, { error: 'no such lesson' });
      const dir = jobs.partDir(job.id, part), file = join(dir, 'changes.json');
      const rawChanges = await readJsonSafe(file, []), changes = Array.isArray(rawChanges) ? rawChanges : [];
      if (req.method === 'GET') {
        const seg = (k) => readJsonSafe(join(dir, 'seg', `${k}.json`), null);
        const out = [];
        for (const { usage, boards, ...c } of changes) {
          const segs = (await Promise.all((Array.isArray(c.segs) ? c.segs : []).map(seg))).filter(Boolean);
          if (segs.length) out.push({ ...c, segs });
        }
        return reply(res, 200, { changes: out });
      }
      if (req.method !== 'POST') return reply(res, 405, { error: 'GET or POST' });
      if (l.status !== 'done') return reply(res, 409, { error: 'The lesson can be changed once it is finished.' });
      if (db) {
        const qCheck = quotaCheck(db, user, 'quiz');
        if (!qCheck.ok) return reply(res, qCheck.status, { error: qCheck.error, ...(qCheck.upgrade != null && { upgrade: qCheck.upgrade }) });
      }
      const body = await readJson(req, 1e5), kind = CHANGE_KINDS.has(body.kind) ? body.kind : 'detour';
      const bi = Number(/^s(\d{1,3})$/.exec(body.board || '')?.[1]);
      if (!(bi >= 0 && bi < ctx.plan.boards.length)) return reply(res, 400, { error: 'which board?' });
      if (changing.has(dir)) return reply(res, 409, { error: 'A change is being made already.' });
      changing.add(dir);
      const st = resolveSettings({ settings: { ...(l.settings || {}), ...(config.TTS_MODEL && { ttsModel: config.TTS_MODEL }) } });
      const t0 = Date.now(), n = changes.reduce((a, c) => Math.max(a, c.id), 0) + 1;
      const abort = new AbortController();
      const onClose = () => { if (!res.writableFinished) abort.abort(); };
      res.on?.('close', onClose);
      if (res.destroyed) abort.abort();
      try {
        const r = await makeChange({ plan: ctx.plan, bi, kind, request: String(body.request || '').slice(0, 500), learner: learning?.profile?.(job, part) || null, llm: config.TUTOR_MODEL, n, outDir: dir, signal: abort.signal,
          lesson: { voice: st.voice, pace: st.pace, pauseScale: st.pauseScale }, log: (m) => console.log(`${job.id}/${part}: ${m}`) });
        const change = { id: n, kind, after: `s${bi}`, title: r.boards[0].title, request: body.request || '', at: Date.now(), segs: r.segs.map((x) => x.k), usage: r.calls };
        changes.push(change);
        await writeAtomic(file, JSON.stringify(changes, null, 1));
        learning.changed(job, part, ctx, kind, bi);
        const tk = totals(r.calls);
        db?.recordUsage?.({ userId: user.id, kind: 'change', jobId: job.id, part, model: config.TUTOR_MODEL, usage: tk, fromCache: 0, ms: Date.now() - t0 });
        console.log(`change ${job.id}/${part} #${n} (${kind}): ${r.segs.length} board(s), ${((Date.now() - t0) / 1000).toFixed(1)} s; ${tk.input} in (${tk.cached} cached), ${tk.output} out, ${dollars(tk.cost)}`);
        const { usage, ...pub } = change;
        return reply(res, 200, { change: { ...pub, segs: r.segs } });
      } catch (e) {
        if (abort.signal.aborted || res.destroyed || res.writableEnded) return true;
        console.error(`change: ${e.message}`);
        return reply(res, 500, { error: 'The new board could not be made just now.' });
      } finally {
        res.off?.('close', onClose);
        changing.delete(dir);
      }
    }

    const inkMatch = /^\/api\/jobs\/([a-f0-9]{12})\/lessons\/([a-z0-9-]+)\/ink$/.exec(p);
    if (inkMatch) {
      const [, jobId, part] = inkMatch, job = jobs.get(jobId);
      if (!jobs.canAccess(user, job) || !job?.lessons?.[part]) return reply(res, 404, { error: 'no such lesson' });
      const dir = join(config.DATA, 'jobs', job.id, 'ink'), file = join(dir, `${part}.json`);
      const load = () => readFile(file, 'utf8').then(JSON.parse, (e) => { if (e.code === 'ENOENT') return {}; throw e; });
      if (req.method === 'GET') return reply(res, 200, await load());
      if (req.method !== 'PUT') return reply(res, 405, { error: 'GET or PUT' });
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
    return false;
  };
}
