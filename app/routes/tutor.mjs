import { join } from 'node:path';
import { dollars } from '../../engine/ai/prices.mjs';
import { stream } from '../../engine/ai/provider.mjs';
import { TUTOR_SYSTEM, calcScope, canReuseScreen, effectiveLearnerSent, guidedHintStep, hashScreen, loadSessionAsync, parseValidTargets, questionRecord, quizDigest, saveSessionAsync, tagStream, turnValues, tutorEffort, tutorMessages, vetEvents } from '../../engine/ai/tutor.mjs';
import { serially as createSerial } from '../../engine/shared/fs.mjs';
import { clampTz, httpError, readJson, reply, send, startNdjson } from '../http.mjs';
import { lessonConcepts } from '../learner.mjs';
import { quotaCheck } from '../entitlements.mjs';
import { clientQuestion, generateQuizSet, gradeQuizAnswer, makeTwin } from '../quiz-service.mjs';

const serially = createSerial();

export function createTutorRoutes({ config, db, jobs, learning, memory = null }) {
  const tutorBusy = new Set();
  const quizBusy = new Set();

  return async function handleTutorRoute(req, res, url, user) {
    const p = url.pathname;

    const tu = /^\/api\/tutor\/([a-f0-9]{12})\/([a-z0-9-]+)$/.exec(p);
    if (tu) {
      const [, jobId, part] = tu, job = jobs.get(jobId), ctx = jobs.canAccess(user, job) ? jobs.tutorContext(job, part) : null;
      if (!ctx) return reply(res, 404, { error: 'the tutor joins once the first boards are written' });
      const dir = join(config.DATA, 'jobs', job.id), lockKey = `${dir}:${ctx.qid}`;

      if (req.method === 'GET') {
        const session = await serially(lockKey, () => loadSessionAsync(dir, ctx.qid));
        return reply(res, 200, { turns: (session.turns || []).map(({ usage, screen, screenHash, modelContent, text, ...t }) => (t.role === 'user' ? { ...t, text } : t)) });
      }
      if (req.method === 'DELETE') {
        await serially(lockKey, async () => {
          const s = await loadSessionAsync(dir, ctx.qid);
          s.turns = [];
          delete s.learnerAnchor;
          delete s.learnerSent;
          s.learnerSentTurnIdx = -1;
          s.lastScreenHash = null;
          s.lastScreenTurnIdx = -1;
          await saveSessionAsync(dir, s);
        });
        return reply(res, 200, { ok: true });
      }
      if (req.method !== 'POST') return reply(res, 405, { error: 'GET, POST or DELETE' });

      const quota = quotaCheck(db, user, 'tutor');
      if (!quota.ok) return reply(res, quota.status, { error: quota.error });

      const body = await readJson(req, 1.5e6);
      const intent = ['lost', 'circle', 'check'].includes(body.intent) ? body.intent : null;
      const source = body.source === 'photo' ? 'photo' : (body.source === 'ink' ? 'ink' : null);
      const mode = body.mode === 'direct' ? 'direct' : 'guided', tz = clampTz(body.tz);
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
        const turns = snapshot.turns || [];
        const learner = [memory?.tutorText(user.id, tz, job.courseId || ''), learning.profile(job, part)].filter(Boolean).join(' ');
        const learnerAnchor = snapshot.learnerAnchor !== undefined ? snapshot.learnerAnchor : learner;
        const learnerSent = snapshot.learnerSent !== undefined ? snapshot.learnerSent : learnerAnchor;
        const learnerSentTurnIdx = typeof snapshot.learnerSentTurnIdx === 'number' ? snapshot.learnerSentTurnIdx : -1;
        const effectiveSent = effectiveLearnerSent({ turns, learnerAnchor, learnerSent, learnerSentTurnIdx });
        const hintStep = guidedHintStep(turns, where, mode);
        const quiz = quizDigest(snapshot.quizzes);
        const screenHash = screen ? hashScreen(screen) : null;
        const lastScreenHash = snapshot.lastScreenHash ?? null;
        const lastScreenTurnIdx = typeof snapshot.lastScreenTurnIdx === 'number' ? snapshot.lastScreenTurnIdx : -1;
        const screenReused = canReuseScreen({ turns, screen, screenHash, lastScreenHash, lastScreenTurnIdx });
        const messages = tutorMessages({
          record: questionRecord(ctx), turns, screen, message, intent, image, imageMime, source,
          learner, learnerAnchor, learnerSent, learnerSentTurnIdx, mode, hintStep, quiz, screenHash, lastScreenHash, lastScreenTurnIdx,
        });
        const sentUserContent = messages.at(-1).content;
        startNdjson(res);
        const shown = [], validTargets = screen ? parseValidTargets(screen) : null;
        const vet = { scope: calcScope(ctx.plan), values: turnValues(ctx.plan, screen, message), boardCount: ctx.plan?.boards?.length || 0, validTargets, failCache: new Set() };
        const tags = tagStream();
        const out1 = (e) => { shown.push(e); res.write(`${JSON.stringify(e)}\n`); };
        const send1 = (e) => (e.type === 'dropped' ? console.log(`tutor ${job.id}/${ctx.qid}: ${e.name} not drawn (${e.why}): ${e.body}`) : out1(e));
        const r = await stream(config.TUTOR_MODEL, { stage: 'tutor', system: TUTOR_SYSTEM, messages, maxTokens: 2048, effort: tutorEffort({ intent, image }), signal: abort.signal, wait: 10 * 60e3 },
          (d) => vetEvents(tags.push(d), vet).forEach(send1));
        vetEvents(tags.end(), vet).forEach(send1);
        const at = Date.now(), said = intent === 'check' && source === 'photo' ? 'Check my work (photo)' : ({ lost: "I didn't understand here.", check: 'Check my work.' }[intent] ?? 'Explain this.');
        await serially(lockKey, async () => {
          const session = await loadSessionAsync(dir, ctx.qid);
          if (session.learnerAnchor === undefined) session.learnerAnchor = learnerAnchor;
          const userTurnIdx = (session.turns ||= []).length;
          if (learner !== effectiveSent) {
            session.learnerSent = learner;
            session.learnerSentTurnIdx = userTurnIdx;
          } else if (session.learnerSent === undefined) {
            session.learnerSent = learnerAnchor;
          }
          if (screen && !screenReused) {
            session.lastScreenHash = screenHash;
            session.lastScreenTurnIdx = userTurnIdx;
          }
          session.turns.push(
            { role: 'user', text: message || said, modelContent: sentUserContent, intent, where, about, mode, ...(hintStep && { hintStep }), ...(source === 'photo' && { photo: true }), ...(screen && !screenReused && { screen, screenHash }), at },
            { role: 'assistant', text: r.text, modelContent: r.text, shown, at, usage: r.usage, ms: r.ms, firstMs: r.firstMs, image: !!image },
          );
          await saveSessionAsync(dir, session);
        });
        learning.tutorTurn(job, part, ctx, { intent, where, shown });
        db?.recordUsage?.({ userId: user.id, kind: 'tutor', jobId: job.id, part, model: config.TUTOR_MODEL, usage: r.usage, fromCache: 0, ms: r.ms || 0 });
        console.log(`tutor ${job.id}/${ctx.qid}: ${r.usage.input ?? '?'} in (${r.usage.cached ?? 0} cached), ${r.usage.output ?? '?'} out, first ${r.firstMs} ms, ${r.ms} ms, ${dollars(r.usage.cost)}`);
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

    const qz = /^\/api\/tutor\/([a-f0-9]{12})\/([a-z0-9-]+)\/quiz(\/(?:answer|twin))?$/.exec(p);
    if (qz && req.method === 'POST') {
      const [, jobId, part, sub] = qz, job = jobs.get(jobId), ctx = jobs.canAccess(user, job) ? jobs.tutorContext(job, part) : null;
      if (!ctx) return reply(res, 404, { error: 'the quiz needs the lesson' });
      const dir = join(config.DATA, 'jobs', job.id), lockKey = `${dir}:${ctx.qid}`, body = await readJson(req, 1e5);

      if (!sub) {
        const session = await serially(lockKey, () => loadSessionAsync(dir, ctx.qid));
        const quizzes = session.quizzes || [], last = quizzes.at(-1), right = last ? last.questions.filter((q) => q.result?.correct).length : 0;
        const level = body.level != null ? Math.min(3, Math.max(1, Number(body.level) || 1)) : (last ? Math.min(3, Math.max(1, last.level + (right >= 2 ? 1 : right === 0 ? -1 : 0))) : 1);
        const asked = quizzes.flatMap((r) => r.questions.map((q) => q.text)).slice(-12);
        const concepts = lessonConcepts({ plan: ctx.plan, question: job.questions?.find((x) => x.id === ctx.qid) });
        const tz = clampTz(body.tz);
        const language = memory?.get?.(user.id, tz)?.profile?.language || 'en';
        const learner = [memory?.tutorText(user.id, tz, job.courseId || ''), learning.profile(job, part)].filter(Boolean).join(' ');
        const abort = new AbortController();
        res.on?.('close', () => { if (!res.writableFinished) abort.abort(); });
        let locked = false;
        const beforeGenerate = () => {
          const quota = quotaCheck(db, user, 'tutor');
          if (!quota.ok) throw httpError(quota.status, quota.error);
          if (quizBusy.has(user.id)) throw httpError(409, 'still generating questions; wait for it to finish');
          quizBusy.add(user.id);
          locked = true;
        };
        try {
          const gen = await generateQuizSet({ db, userId: user.id, jobId: job.id, part, sourceKey: `${job.id}/${part}`, concepts, plan: ctx.plan, solved: ctx.solved, llm: config.QUIZ_MODEL,
            level, language, n: 3, min: body.fresh ? 1 : 3, partialBank: true, asked, learner, stage: 'quiz', limit: 10, signal: abort.signal, beforeGenerate });
          if (!gen) return reply(res, 502, { error: 'No question passed the check this time. Try again.' });
          const round = await serially(lockKey, async () => {
            const cur = await loadSessionAsync(dir, ctx.qid);
            const entry = { id: (cur.quizzes ||= []).length + 1, level, at: Date.now(), fromBank: gen.fromBank, questions: gen.questions, usage: gen.usage };
            cur.quizzes.push(entry);
            await saveSessionAsync(dir, cur);
            return entry;
          });
          return reply(res, 200, { round: round.id, level, ...(gen.fromBank && { fromBank: true }), questions: round.questions.map(clientQuestion) });
        } catch (e) {
          if (e.status) return reply(res, e.status, { error: e.message });
          if (!abort.signal.aborted) console.error(`quiz: ${e.message}`);
          return reply(res, 502, { error: 'The quiz could not be made just now.' });
        } finally {
          if (locked) quizBusy.delete(user.id);
        }
      }

      if (sub === '/twin') {
        const roundId = Number(body.round);
        const found = await serially(lockKey, async () => {
          const session = await loadSessionAsync(dir, ctx.qid);
          const round = (session.quizzes || []).find((r) => r.id === roundId);
          const source = round?.questions.find((x) => x.id === body.id) || null;
          if (!source) return null;
          const rootId = source.twinOf || source.id;
          return { source, rootId, used: round.questions.filter((x) => x.twinOf === rootId).length };
        });
        if (!found) return reply(res, 404, { error: 'no such question' });
        if (found.used >= 3) return reply(res, 429, { error: "You've practised 3 similar versions of this one — try a fresh round." });
        const twin = await makeTwin(db, found.source, { kind: ['mc', 'open'].includes(body.kind) ? body.kind : undefined });
        if (!twin) return reply(res, 404, { error: 'no twin available for this question' });
        twin.twinOf = found.rootId;
        const saved = await serially(lockKey, async () => {
          const session = await loadSessionAsync(dir, ctx.qid);
          const round = (session.quizzes || []).find((r) => r.id === roundId);
          if (!round) return false;
          if (round.questions.filter((x) => x.twinOf === found.rootId).length >= 3) return 'limit';
          round.questions.push(twin);
          await saveSessionAsync(dir, session);
          return true;
        });
        if (!saved) return reply(res, 404, { error: 'no such question' });
        if (saved === 'limit') return reply(res, 429, { error: "You've practised 3 similar versions of this one — try a fresh round." });
        return reply(res, 200, { round: roundId, question: clientQuestion(twin) });
      }

      const graded = await serially(lockKey, async () => {
        const session = await loadSessionAsync(dir, ctx.qid);
        const q = (session.quizzes || []).find((r) => r.id === Number(body.round))?.questions.find((x) => x.id === body.id);
        if (!q) return null;
        const out = gradeQuizAnswer(q, body);
        if (!out.isHint && !q.result?.correct) {
          q.result = out.result;
          if (!body.reveal && body.reply != null) q.lastReply = String(body.reply).slice(0, 40);
        }
        await saveSessionAsync(dir, session);
        return { q, ...out };
      });
      if (!graded) return reply(res, 404, { error: 'no such question' });
      if (!graded.isHint) learning.quizAnswer(job, part, ctx, graded.q, graded.result, graded.done);
      return reply(res, 200, graded.reply);
    }
    return false;
  };
}
