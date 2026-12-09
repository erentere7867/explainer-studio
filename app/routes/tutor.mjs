import { join } from 'node:path';
import { dollars } from '../../engine/ai/prices.mjs';
import { stream } from '../../engine/ai/provider.mjs';
import { answerText, checkReply, drawFromBank, makeRound, publicQuestion, questionValues } from '../../engine/ai/quiz.mjs';
import {
  TUTOR_SYSTEM, calcScope, loadSessionAsync, questionRecord, saveSessionAsync,
  tagStream, turnValues, tutorEffort, tutorMessages, vetEvents,
} from '../../engine/ai/tutor.mjs';
import { serially as createSerial } from '../../engine/shared/fs.mjs';
import { readJson, send } from '../http.mjs';
import { lessonConcepts } from '../learner.mjs';
import { quotaCheck } from '../plans.mjs';

const serially = createSerial();
const reply = (res, status, body) => (send(res, status, body), true);

export function createTutorRoutes({ config, db, ledger, jobs, learning, memory = null }) {
  const tutorBusy = new Set();

  return async function handleTutorRoute(req, res, url, user) {
    const p = url.pathname;

    const tu = /^\/api\/tutor\/([a-f0-9]{12})\/([a-z0-9-]+)$/.exec(p);
    if (tu) {
      const [, jobId, part] = tu, job = jobs.get(jobId);
      const ctx = jobs.canAccess(user, job) ? jobs.tutorContext(job, part) : null;
      if (!ctx) return reply(res, 404, { error: 'the tutor joins once the first boards are written' });
      const dir = join(config.DATA, 'jobs', job.id), lockKey = `${dir}:${ctx.qid}`;

      if (req.method === 'GET') {
        const session = await serially(lockKey, () => loadSessionAsync(dir, ctx.qid));
        return reply(res, 200, { turns: (session.turns || []).map(({ usage, text, ...t }) => (t.role === 'user' ? { ...t, text } : t)) });
      }
      if (req.method === 'DELETE') {
        await serially(lockKey, async () => { const s = await loadSessionAsync(dir, ctx.qid); s.turns = []; await saveSessionAsync(dir, s); });
        return reply(res, 200, { ok: true });
      }
      if (req.method !== 'POST') return reply(res, 405, { error: 'GET, POST or DELETE' });

      const quota = quotaCheck(db, ledger, user, 'tutor', 0);
      if (!quota.ok) return reply(res, quota.status, { error: quota.error });

      const body = await readJson(req, 1.5e6);
      const intent = ['lost', 'circle', 'check'].includes(body.intent) ? body.intent : null;
      const source = body.source === 'photo' ? 'photo' : (body.source === 'ink' ? 'ink' : null);
      const mode = body.mode === 'guided' ? 'guided' : 'direct';
      const tz = Math.max(-840, Math.min(840, Number(body.tz) || 0));
      const message = String(body.message || '').slice(0, 2000), screen = String(body.screen || '').slice(0, 9000);
      const where = String(body.where || '').slice(0, 160), about = String(body.about || '').slice(0, 300);
      const imageMime = ['image/jpeg', 'image/png', 'image/webp'].includes(body.imageMime) ? body.imageMime : 'image/jpeg';
      const image = typeof body.image === 'string' && body.image.length < 1.2e6 && /^[A-Za-z0-9+/=]+$/.test(body.image) ? body.image : null;
      if (!message && !intent) return reply(res, 400, { error: 'say something' });

      const busyKey = `${job.id}:${ctx.qid}`;
      if (tutorBusy.has(busyKey)) return reply(res, 409, { error: 'the tutor is still answering' });
      tutorBusy.add(busyKey);
      const abort = new AbortController();
      res.on('close', () => { if (!res.writableFinished) abort.abort(); });

      try {
        const snapshot = await serially(lockKey, () => loadSessionAsync(dir, ctx.qid));
        const messages = tutorMessages({
          record: questionRecord(ctx), turns: snapshot.turns || [], screen, message, intent, image, imageMime, source,
          learner: [memory?.tutorText(job.userId || 'owner', tz, job.courseId || ''), learning.profile(job, part)].filter(Boolean).join(' '), mode,
        });
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Accel-Buffering': 'no' });
        const shown = [];
        const send1 = (e) => {
          if (e.type === 'dropped') return console.log(`tutor ${job.id}/${ctx.qid}: note not drawn (${e.why}): ${e.body}`);
          shown.push(e);
          res.write(`${JSON.stringify(e)}\n`);
        };
        const vet = { scope: calcScope(ctx.plan), values: turnValues(ctx.plan, screen, message), boardCount: ctx.plan?.boards?.length || 0 };
        const tags = tagStream();
        const r = await stream(config.TUTOR_MODEL, {
          stage: 'tutor', system: TUTOR_SYSTEM, messages, maxTokens: 2048,
          effort: tutorEffort({ intent, image }), signal: abort.signal, wait: 10 * 60e3,
        }, (d) => vetEvents(tags.push(d), vet).forEach(send1));
        vetEvents(tags.end(), vet).forEach(send1);
        const at = Date.now();
        const said = intent === 'check' && source === 'photo' ? 'Check my work (photo)'
          : ({ lost: "I didn't understand here.", check: 'Check my work.' }[intent] ?? 'Explain this.');
        await serially(lockKey, async () => {
          const session = await loadSessionAsync(dir, ctx.qid);
          (session.turns ||= []).push(
            { role: 'user', text: message || said, intent, where, about, ...(source === 'photo' && { photo: true }), at },
            { role: 'assistant', text: r.text, shown, at, usage: r.usage, ms: r.ms, firstMs: r.firstMs, image: !!image },
          );
          await saveSessionAsync(dir, session);
        });
        learning.tutorTurn(job, part, ctx, { intent, where, shown });
        db?.recordUsage?.({ userId: user.id, kind: 'tutor', jobId: job.id, part, model: config.TUTOR_MODEL, usage: r.usage, fromCache: 0, ms: r.ms || 0 });
        console.log(`tutor ${job.id}/${ctx.qid}: ${r.usage.input ?? '?'} in (${r.usage.cached ?? 0} cached), ${r.usage.output ?? '?'} out, ${r.usage.thinking ?? 0} thinking, first text ${r.firstMs} ms, ${r.ms} ms${image ? ', with a picture' : ''}, ${dollars(r.usage.cost)}`);
        res.write(`${JSON.stringify({ type: 'done' })}\n`);
      } catch (e) {
        if (!abort.signal.aborted) console.error(`tutor: ${e.message}`);
        const msg = e.needResponse ? 'The tutor did not answer in time.' : 'The tutor could not answer just now. Try again.';
        if (res.headersSent) res.write(`${JSON.stringify({ type: 'error', error: msg })}\n`);
        else send(res, 500, { error: msg });
      } finally {
        tutorBusy.delete(busyKey);
        if (res.headersSent && !res.writableEnded) res.end();
      }
      return true;
    }

    const qz = /^\/api\/tutor\/([a-f0-9]{12})\/([a-z0-9-]+)\/quiz(\/answer)?$/.exec(p);
    if (qz && req.method === 'POST') {
      const [, jobId, part, answering] = qz, job = jobs.get(jobId);
      const ctx = jobs.canAccess(user, job) ? jobs.tutorContext(job, part) : null;
      if (!ctx) return reply(res, 404, { error: 'the quiz needs the lesson' });
      const dir = join(config.DATA, 'jobs', job.id), lockKey = `${dir}:${ctx.qid}`, body = await readJson(req, 1e5);

      if (!answering) {
        const session = await serially(lockKey, () => loadSessionAsync(dir, ctx.qid));
        const quizzes = session.quizzes || [], last = quizzes.at(-1);
        const right = last ? last.questions.filter((q) => q.result?.correct).length : 0;
        const level = body.level != null ? Math.min(3, Math.max(1, Number(body.level) || 1))
          : (last ? Math.min(3, Math.max(1, last.level + (right >= 2 ? 1 : right === 0 ? -1 : 0))) : 1);
        const asked = quizzes.flatMap((r) => r.questions.map((q) => q.text)).slice(-12), n = 3;
        const concepts = lessonConcepts({ plan: ctx.plan, question: job.questions?.find((x) => x.id === ctx.qid) });
        const sourceKey = `${job.id}/${part}`;
        try {
          const banked = await drawFromBank(db, { userId: user.id, jobId: job.id, part, sourceKey, concepts, level, n, min: body.fresh ? 1 : n, asked, limit: 10 });
          let questions = banked?.questions || [], fromBank = Boolean(banked), usage = { cost: 0 };
          if (!fromBank) {
            const r = await makeRound({ plan: ctx.plan, solved: ctx.solved, llm: config.QUIZ_MODEL, level, n, asked, log: (m) => console.log(m) });
            if (!r.questions.length) return reply(res, 502, { error: 'No question passed the check this time. Try again.' });
            questions = r.questions; usage = r.usage;
            for (const tpl of r.templates || []) db?.putQuestionTemplate?.({ sourceKey, concepts, level, kind: tpl.kind || 'mc', template: tpl });
            db?.recordUsage?.({ userId: user.id, kind: 'quiz', jobId: job.id, part, model: config.QUIZ_MODEL, usage: r.usage, fromCache: 0, ms: r.ms || 0 });
            console.log(`quiz ${job.id}/${ctx.qid} level ${level}: ${r.questions.length} kept, ${r.dropped} dropped; ${r.usage.input ?? '?'} in (${r.usage.cached ?? 0} cached), ${r.usage.output ?? '?'} out, ${r.usage.thinking ?? 0} thinking, ${(r.ms / 1000).toFixed(1)} s, ${dollars(r.usage.cost)}`);
          }
          const round = await serially(lockKey, async () => {
            const cur = await loadSessionAsync(dir, ctx.qid);
            const entry = { id: (cur.quizzes ||= []).length + 1, level, at: Date.now(), fromBank, questions, usage };
            cur.quizzes.push(entry);
            await saveSessionAsync(dir, cur);
            return entry;
          });
          return reply(res, 200, { round: round.id, level, ...(fromBank && { fromBank: true }), questions: round.questions.map(publicQuestion) });
        } catch (e) {
          console.error(`quiz: ${e.message}`);
          return reply(res, 502, { error: 'The quiz could not be made just now.' });
        }
      }

      const outcome = await serially(lockKey, async () => {
        const session = await loadSessionAsync(dir, ctx.qid);
        const q = (session.quizzes || []).find((r) => r.id === Number(body.round))?.questions.find((x) => x.id === body.id);
        if (!q) return null;
        const reveal = !!body.reveal;
        if (!reveal) q.tries = (q.tries || 0) + 1;
        const result = reveal ? { correct: false } : checkReply(q, String(body.reply || '').slice(0, 60));
        if (!q.result?.correct) q.result = result;
        await saveSessionAsync(dir, session);
        return { q, result, reveal };
      });
      if (!outcome) return reply(res, 404, { error: 'no such question' });
      const { q, result, reveal } = outcome, done = result.correct || reveal || q.tries >= 2;
      learning.quizAnswer(job, part, ctx, q, result, done);
      return reply(res, 200, {
        correct: result.correct, why: result.why || null, mistake: result.mistake?.says || null, done,
        ...(done && { answer: answerText(q), explain: vetEvents([{ type: 'text', text: q.explain }], { scope: {}, values: questionValues(q) }) }),
      });
    }

    return false;
  };
}
