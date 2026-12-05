// Learning: where a student shows what they know, what the app does with it, and the daily review. The server calls
// in with one line at each point (all the logic is here and in app/learner.mjs):
//   watched(job, part, lesson)          the resume route: a lesson opened, or watched to the end (its ideas scheduled)
//   tutorTurn(job, part, ctx, turn)     "I didn't understand here", a circled question, work checked (ticks, crosses)
//   quizAnswer(job, part, ctx, q, r, done)   a practice answer, counted once its question is done
//   changed(job, part, ctx, kind, bi)   "another way" or "slower" on a board
//   profile(job, part)                  the learner profile (≤120 tokens) for the tutor's turn and the lesson writer
//   route(req, res, url)                GET /api/review (what is due, with the lessons that taught it, mastery, streak,
//                                       counts), POST /api/review/round (a short round of verified questions on what is
//                                       due), POST /api/review/answer (marked like a quiz, a computed mistake named)
// Review questions are written by quiz.mjs from the plans of the lessons that taught the due concepts: one small call
// per lesson (its due concepts named as the focus, two questions), the fixed system prompt cached. They are written
// ahead, per lesson (after a lesson is finished, after a round, or when the home screen shows something due), so a
// review opens at once; a round takes them from up to three lessons, four questions at most.
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { dollars } from '../../engine/ai/prices.mjs';
import { answerText, checkReply, makeRound, publicQuestion, questionValues } from '../../engine/ai/quiz.mjs';
import { vetEvents } from '../../engine/ai/tutor.mjs';
import { DAY, boardConcepts, confidence, lessonConcepts, mastery, openLearner, statusOf } from '../learner.mjs';

/** A round: up to three lessons and four questions; a lesson's questions are written two at a time and, written ahead,
 * keep for three days. */
const ROUND = { lessons: 3, questions: 4, perLesson: 2, keep: 3 * DAY };

const send = (res, code, body) => {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
};
async function readJson(req, max = 1e4) {
  let n = 0;
  const chunks = [];
  for await (const c of req) { n += c.length; if (n > max) throw new Error('request too large'); chunks.push(c); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}
/** Right first time 1, right at the second try 0.6, not right 0 (learner.mjs SIGNALS). */
const outcome = (correct, tries) => (correct ? (tries > 1 ? 0.6 : 1) : 0);

/** data: the app's data folder; user: whose learning this is; jobs: the server's uploads; context(job, part): a
 * lesson's { plan, solved } (null until its plan is written); llm: the model that writes review questions. */
export function createLearning({ data, user, jobs, context, llm, log = console.log }) {
  const learner = openLearner(join(data, 'learner.sqlite'));
  const known = new Map(); // "job/part" -> the lesson's concepts, read once its plan is there
  const firstMistake = new Map(); // a quiz question's diagnosed mistake, kept until the question is done

  function conceptsOf(job, part, ctx = null) {
    const key = `${job.id}/${part}`;
    if (known.has(key)) return known.get(key);
    ctx ||= context(job, part);
    const qid = job.lessons?.[part]?.qid;
    const list = lessonConcepts({ plan: ctx?.plan, question: job.questions?.find((x) => x.id === qid) });
    if (ctx) {
      known.set(key, list); // a lesson still being written has no plan yet: asked again next time
      if (known.size > 500) known.delete(known.keys().next().value);
    }
    return list;
  }
  const signal = (job, part, kind, concepts, extra = {}) => (concepts.length ? learner.record(user, { kind, job: job.id, part, concepts, ...extra }) : null);
  /** "board 5 "Moles of NaOH" at 4:12" (the tutor's `where`) -> 4. */
  const boardOf = (where) => Number(/^board (\d+)/.exec(where || '')?.[1]) - 1;

  // ── the review ──────────────────────────────────────────────────────────────────────────────────────────────
  /** The lessons that taught a concept and are still in the library, newest first. */
  function lessonsOf(concept) {
    return learner.sources(user, concept).map(({ job: id, part }) => {
      const j = jobs.get(id), l = j?.lessons?.[part];
      if (!l) return null;
      const q = j.questions?.find((x) => x.id === l.qid);
      return { job: id, part, qid: l.qid, explanation: l.explanation, title: (q?.text || j.title || j.name || '').split('\n')[0].slice(0, 90) };
    }).filter(Boolean).slice(0, 3);
  }
  /** What a round asks about: concepts due by t + horizon (soonest, then weakest, first), or for practice when nothing
   * is due the weakest; each with the newest lesson that taught it and still has its plan. */
  function pick(t, horizon, practice = false) {
    const rows = learner.states(user);
    let list = rows.filter((s) => s.due && s.due <= t + horizon).sort((a, b) => a.due - b.due || mastery(a, t) - mastery(b, t));
    if (practice && !list.length) list = rows.filter((s) => statusOf(s, t) !== 'new').sort((a, b) => mastery(a, t) - mastery(b, t));
    const lessonOf = (concept) => learner.sources(user, concept).map(({ job, part }) => ({ job: jobs.get(job), part }))
      .find(({ job, part }) => job?.lessons?.[part] && context(job, part));
    return list.map((s) => ({ concept: s.concept, p: mastery(s, t), ...lessonOf(s.concept) })).filter((c) => c.job);
  }
  /** The lessons a round asks about (at most three): those of the concepts `pick` finds, each with its concepts there
   * and the weakest one's mastery. */
  function lessonsDue(t, horizon, practice = false) {
    const lessons = new Map();
    for (const c of pick(t, horizon, practice)) {
      const key = `${c.job.id}/${c.part}`;
      if (!lessons.has(key) && lessons.size === ROUND.lessons) continue;
      const l = lessons.get(key) || { key, job: c.job, part: c.part, concepts: [], p: 1 };
      l.concepts.push(c.concept);
      l.p = Math.min(l.p, c.p);
      lessons.set(key, l);
    }
    return [...lessons.values()];
  }
  const writing = new Map(); // lesson -> its question set being written
  /** A lesson's next review questions: written ahead and kept (one call, its concepts the focus, its weakest concept
   * setting the level), or being written now. */
  function questionsFor(l) {
    const ready = learner.readyRound(user, l.key, Date.now() - ROUND.keep);
    if (ready) return Promise.resolve(ready);
    if (writing.has(l.key)) return writing.get(l.key);
    const made = (async () => {
      const { plan, solved } = context(l.job, l.part);
      const asked = learner.asked(user).filter((x) => x.job === l.job.id && x.part === l.part).map((x) => x.text).slice(0, 8);
      const r = await makeRound({ plan, solved, llm, level: l.p < 0.4 ? 1 : l.p < 0.7 ? 2 : 3, n: ROUND.perLesson, asked, focus: l.concepts, stage: 'review', log });
      if (!r.questions.length) throw new Error(`no review question for ${l.key} passed the check`);
      const set = { id: randomBytes(5).toString('hex'), at: Date.now(), concepts: l.concepts, usage: { ...r.usage, ms: r.ms },
        questions: r.questions.map((q) => ({ ...q, concepts: l.concepts, job: l.job.id, part: l.part })) };
      learner.saveRound(user, set, 'ready', l.key);
      const u = set.usage;
      log(`review questions for ${l.key} (${l.concepts.join(', ')}): ${set.questions.length} kept, ${r.mistakes} of ${r.proposed} computed mistakes kept; ` +
        `${u.input ?? '?'} in (${u.cached ?? 0} cached), ${u.output ?? '?'} out, ${u.thinking ?? 0} thinking, ${(u.ms / 1000).toFixed(1)} s, ${dollars(u.cost)}`);
      return set;
    })().finally(() => writing.delete(l.key));
    writing.set(l.key, made);
    return made;
  }
  /** Writes ahead the questions of every lesson due within a day that has none ready (after a lesson is finished,
   * after a round, and when the home screen shows something due). */
  function prepare() {
    for (const l of lessonsDue(Date.now(), DAY)) questionsFor(l).catch((e) => log(`review: ${e.message}`));
  }
  /** A round: each due lesson's questions (the ones written ahead, or written now, in parallel), up to four in all. */
  async function makeReview(practice) {
    const lessons = lessonsDue(Date.now(), 0, practice);
    if (!lessons.length) return null;
    const sets = await Promise.allSettled(lessons.map(questionsFor));
    const each = Math.max(1, Math.floor(ROUND.questions / lessons.length)), questions = [];
    sets.forEach((x, i) => {
      if (x.status === 'rejected') return log(`review: ${x.reason.message}`);
      learner.saveRound(user, x.value, 'used', lessons[i].key);
      questions.push(...x.value.questions.slice(0, each));
    });
    if (!questions.length) throw new Error('no review question passed the check');
    return { id: randomBytes(5).toString('hex'), at: Date.now(), concepts: [...new Set(questions.flatMap((q) => q.concepts))], questions };
  }

  function overview(tz) {
    const t = Date.now();
    const two = (x) => Math.round(x * 100) / 100;
    const concepts = learner.states(user).map((s) => ({ concept: s.concept, mastery: two(mastery(s, t)), confidence: two(confidence(s, t)),
      status: statusOf(s, t), due: s.due ?? null, lessons: lessonsOf(s.concept) }));
    const due = concepts.filter((c) => c.due && c.due <= t && c.lessons.length).sort((a, b) => a.due - b.due);
    const later = concepts.filter((c) => c.due > t && c.lessons.length).map((c) => c.due);
    const counts = { due: due.length, concepts: concepts.length };
    for (const s of ['secure', 'learning', 'shaky', 'new']) counts[s] = concepts.filter((c) => c.status === s).length;
    if (due.length) prepare();
    return { due, next: later.length ? Math.min(...later) : null, streak: learner.streak(user, { t, tz }), counts, concepts };
  }

  async function route(req, res, url) {
    const p = url.pathname;
    if (p === '/api/review' && req.method === 'GET') {
      const tz = Math.max(-840, Math.min(840, Number(url.searchParams.get('tz')) || 0));
      return send(res, 200, overview(tz));
    }
    if (p === '/api/review/round' && req.method === 'POST') {
      const body = await readJson(req);
      let round;
      try { round = await makeReview(!!body.practice); } catch (e) {
        log(`review: ${e.message}`);
        return send(res, 502, { error: 'The review could not be made just now. Try again.' });
      }
      if (!round) return send(res, 404, { error: 'Nothing to review yet: finish a lesson first.' });
      learner.saveRound(user, round, 'served');
      return send(res, 200, { round: round.id, concepts: round.concepts, questions: round.questions.map((q) => ({ ...publicQuestion(q), concepts: q.concepts })) });
    }
    if (p === '/api/review/answer' && req.method === 'POST') {
      const body = await readJson(req);
      const round = learner.round(user, body.round), q = round?.questions.find((x) => x.id === body.id);
      if (!q) return send(res, 404, { error: 'no such question' });
      if (q.final) return send(res, 200, q.final); // answered already: the same answer again
      const reveal = !!body.reveal;
      if (!reveal) q.tries = (q.tries || 0) + 1;
      const result = reveal ? { correct: false } : checkReply(q, String(body.reply || '').slice(0, 60));
      if (result.mistake) q.mistake = result.mistake.says; // kept for the profile, even when the second try is right
      const done = result.correct || reveal || q.tries >= 2;
      const reply = { correct: result.correct, why: result.why || null, mistake: result.mistake?.says || null, done };
      if (done) {
        const moved = learner.record(user, { kind: 'review', job: q.job, part: q.part, concepts: q.concepts, o: outcome(result.correct, q.tries),
          ref: `${round.id}/${q.id}`, data: { correct: result.correct, tries: q.tries || 0, mistake: q.mistake } }) || [];
        Object.assign(reply, { answer: answerText(q), explain: vetEvents([{ type: 'text', text: q.explain }], { scope: {}, values: questionValues(q) }), mastery: moved });
        q.final = reply;
      }
      learner.saveRound(user, round, 'served');
      if (round.questions.every((x) => x.final)) prepare();
      return send(res, 200, reply);
    }
    return send(res, 404, { error: 'not found' });
  }

  // The hooks never fail the route they sit in: what the learner model could not take is logged.
  const guard = (f, fallback = undefined) => (...a) => { try { return f(...a); } catch (e) { log(`learning: ${e.message}`); return fallback; } };
  return {
    watched: guard((job, part, lesson) => {
      const r = lesson?.resume, kind = r?.done ? 'finished' : 'seen', ref = `${job.id}/${part}`;
      if (!r || learner.had(user, kind, ref)) return; // posted every few seconds while a lesson plays
      if (signal(job, part, kind, conceptsOf(job, part), { ref }) && kind === 'finished') prepare();
    }),
    tutorTurn: guard((job, part, ctx, { intent, where, shown = [] }) => {
      if (!intent) return; // a question in words says little about what the student can do
      const concepts = boardConcepts(ctx.plan, boardOf(where), conceptsOf(job, part, ctx));
      if (intent !== 'check') return void signal(job, part, intent, concepts, { data: { where } });
      const marks = shown.filter((e) => e.type === 'tag').map((e) => e.name);
      const ticks = marks.filter((m) => m === 'tick').length, crosses = marks.filter((m) => m === 'cross').length;
      if (ticks + crosses) signal(job, part, 'check', concepts, { o: ticks / (ticks + crosses), data: { where, ticks, crosses } });
    }),
    quizAnswer: guard((job, part, ctx, q, result, done) => {
      const ref = `${job.id}/${part}/${q.id}`;
      if (result.mistake && !firstMistake.has(ref)) {
        firstMistake.set(ref, result.mistake.says);
        if (firstMistake.size > 500) firstMistake.delete(firstMistake.keys().next().value);
      }
      if (!done) return;
      const mistake = firstMistake.get(ref);
      firstMistake.delete(ref);
      signal(job, part, 'quiz', conceptsOf(job, part, ctx), { o: outcome(result.correct, q.tries), ref, data: { correct: result.correct, tries: q.tries || 0, mistake } });
    }),
    changed: guard((job, part, ctx, kind, bi) => {
      signal(job, part, kind === 'slower' ? 'slower' : 'detour', boardConcepts(ctx.plan, bi, conceptsOf(job, part, ctx)), { data: { board: bi } });
    }),
    profile: guard((job, part) => learner.learnerProfile(user, conceptsOf(job, part)), ''),
    route,
  };
}
