// Learner hooks (watch, tutor, quiz, changes) and spaced-repetition review routes.
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { publicQuestion } from '../../engine/ai/quiz.mjs';
import { clampTz, readJson, send } from '../http.mjs';
import { DAY, boardConcepts, confidence, jobEntries, lessonConcepts, lookupJob, mastery, normalizeConcept, openLearner, statusOf, two } from '../learner.mjs';
import { generateQuizSet, gradeQuizAnswer } from '../quiz-service.mjs';

const ROUND = { lessons: 3, questions: 4, perLesson: 2, keep: 3 * DAY };
const outcome = (correct, tries) => (correct ? (tries > 1 ? 0.6 : 1) : 0);

export function createLearning({ data, user, jobs, context, llm, log = console.log, db = null, resolveUser = null }) {
  const learner = openLearner(db?.db || join(data, 'app.sqlite'));
  const known = new Map(), firstMistake = new Map(), writing = new Map();

  const getJob = (id) => lookupJob(jobs, id);
  const jobsForUser = (uid) => jobEntries(jobs).filter((j) => (!uid || uid === user ? !j.userId || j.userId === uid : j.userId === uid));
  const uidOf = (req, userArg) => {
    if (userArg) return typeof userArg === 'string' ? userArg : userArg.id || user;
    const u = typeof resolveUser === 'function' && req ? resolveUser(req) : null;
    return u ? (typeof u === 'string' ? u : u.id || user) : user;
  };
  const jobUid = (job) => job?.userId || user;

  function conceptsOf(job, part, ctx = null) {
    const key = `${job.id}/${part}`;
    if (known.has(key)) return known.get(key);
    ctx ||= context(job, part);
    const list = lessonConcepts({ plan: ctx?.plan, question: job.questions?.find((x) => x.id === job.lessons?.[part]?.qid) });
    if (ctx) { known.set(key, list); if (known.size > 500) known.delete(known.keys().next().value); }
    return list;
  }
  const signal = (job, part, kind, concepts, extra = {}) => (concepts.length ? learner.record(jobUid(job), { kind, job: job.id, part, concepts, ...extra }) : null);
  const boardOf = (where) => Number(/^board (\d+)/.exec(where || '')?.[1]) - 1;

  function pick(uid, t, horizon, practice = false) {
    const rows = learner.states(uid);
    let list = rows.filter((s) => s.due && s.due <= t + horizon).sort((a, b) => a.due - b.due || mastery(a, t) - mastery(b, t));
    if (practice && !list.length) list = rows.filter((s) => statusOf(s, t) !== 'new').sort((a, b) => mastery(a, t) - mastery(b, t));
    const lessonOf = (concept) => learner.sources(uid, concept).map(({ job, part }) => ({ job: getJob(job), part })).find(({ job, part }) => job?.lessons?.[part] && context(job, part));
    return list.map((s) => ({ concept: s.concept, p: mastery(s, t), ...lessonOf(s.concept) })).filter((c) => c.job);
  }

  function lessonsDue(uid, t, horizon, practice = false) {
    const lessons = new Map();
    for (const c of pick(uid, t, horizon, practice)) {
      const key = `${c.job.id}/${c.part}`;
      if (!lessons.has(key) && lessons.size === ROUND.lessons) continue;
      const l = lessons.get(key) || { key, job: c.job, part: c.part, concepts: [], p: 1 };
      l.concepts.push(c.concept); l.p = Math.min(l.p, c.p); lessons.set(key, l);
    }
    return [...lessons.values()];
  }

  function targetedLessons(uid, { focus, mistakeCategory } = {}) {
    const targetConcepts = new Set((Array.isArray(focus) ? focus : focus ? [focus] : []).map(normalizeConcept).filter(Boolean));
    if (mistakeCategory) {
      const needle = String(mistakeCategory).trim().toLowerCase();
      for (const item of learner.mistakeRadar(uid, 20)) if (item.category.toLowerCase() === needle) for (const c of item.concepts || []) targetConcepts.add(normalizeConcept(c));
    }
    if (!targetConcepts.size) return [];
    const stateMap = new Map(learner.states(uid).map((s) => [s.concept, s])), lessons = new Map(), t = Date.now(), found = [];
    for (const concept of targetConcepts) {
      const st = stateMap.get(concept), p = st ? mastery(st, t) : 0.5;
      let matched = learner.sources(uid, concept).map(({ job, part }) => ({ job: getJob(job), part })).filter(({ job, part }) => job?.lessons?.[part] && context(job, part));
      if (!matched.length) {
        for (const j of jobsForUser(uid)) for (const part of Object.keys(j.lessons || {})) if (context(j, part) && conceptsOf(j, part).includes(concept)) matched.push({ job: j, part });
      }
      found.push({ concept, p, matched });
    }
    const add = (concept, p, { job, part }) => {
      const key = `${job.id}/${part}`;
      if (!lessons.has(key) && lessons.size >= ROUND.lessons) return;
      const entry = lessons.get(key) || { key, job, part, concepts: [], p: 1 };
      if (!entry.concepts.includes(concept)) entry.concepts.push(concept);
      entry.p = Math.min(entry.p, p); lessons.set(key, entry);
    };
    for (const { concept, p, matched } of found) { const m = matched.find(({ job, part }) => lessons.has(`${job.id}/${part}`)) || matched[0]; if (m) add(concept, p, m); }
    for (const { concept, p, matched } of found) for (const m of matched) add(concept, p, m);
    return [...lessons.values()];
  }

  function questionsFor(uid, l, { targeted = false } = {}) {
    if (!targeted) { const ready = learner.readyRound(uid, l.key, Date.now() - ROUND.keep); if (ready) return Promise.resolve(ready); }
    const wKey = `${uid}:${l.key}`;
    if (writing.has(wKey)) return writing.get(wKey);
    const made = (async () => {
      const level = l.p < 0.4 ? 1 : l.p < 0.7 ? 2 : 3;
      const asked = learner.asked(uid).filter((x) => x.job === l.job.id && x.part === l.part).map((x) => x.text).slice(0, 8);
      const { plan, solved } = context(l.job, l.part);
      const r = await generateQuizSet({ db, userId: uid, jobId: l.job.id, part: l.part, sourceKey: l.key, concepts: l.concepts, plan, solved, llm, level, n: ROUND.perLesson, min: 1, asked, focus: l.concepts, stage: 'review', limit: 8, log });
      if (!r) throw new Error(`no review question for ${l.key} passed the check`);
      const set = { id: randomBytes(5).toString('hex'), at: Date.now(), concepts: l.concepts, fromBank: r.fromBank, usage: { ...r.usage, ms: r.ms },
        questions: r.questions.map((q) => ({ ...q, concepts: l.concepts, job: l.job.id, part: l.part })) };
      if (!targeted && !r.fromBank) learner.saveRound(uid, set, 'ready', l.key);
      return set;
    })().finally(() => writing.delete(wKey));
    writing.set(wKey, made);
    return made;
  }

  const prepare = (uid) => { for (const l of lessonsDue(uid, Date.now(), DAY)) questionsFor(uid, l).catch((e) => log(`review: ${e.message}`)); };

  async function makeReview(uid, { practice = false, focus = null, mistakeCategory = null } = {}) {
    const targeted = Boolean((Array.isArray(focus) ? focus.length : focus) || mistakeCategory);
    const lessons = targeted ? targetedLessons(uid, { focus, mistakeCategory }) : lessonsDue(uid, Date.now(), 0, practice);
    if (!lessons.length) return null;
    const sets = await Promise.allSettled(lessons.map((l) => questionsFor(uid, l, { targeted })));
    const each = Math.max(1, Math.floor(ROUND.questions / lessons.length)), questions = [];
    let fromBank = false;
    sets.forEach((x, i) => {
      if (x.status === 'rejected') return log(`review: ${x.reason.message}`);
      if (x.value.fromBank) fromBank = true;
      else if (!targeted) learner.saveRound(uid, x.value, 'used', lessons[i].key);
      questions.push(...x.value.questions.slice(0, each));
    });
    if (!questions.length) throw new Error('no review question passed the check');
    return { id: randomBytes(5).toString('hex'), at: Date.now(), concepts: [...new Set(questions.flatMap((q) => q.concepts))], fromBank, questions };
  }

  function overview(tz, uid = user) {
    const t = Date.now(), allStates = learner.states(uid), sourcesMap = learner.allSources(uid);
    const concepts = allStates.map((s) => ({
      concept: s.concept, mastery: two(mastery(s, t)), confidence: two(confidence(s, t)), status: statusOf(s, t), due: s.due ?? null,
      lessons: learner.lessonsForConcept(uid, s.concept, jobs, sourcesMap, 3),
      jobs: [...new Set((sourcesMap.get(normalizeConcept(s.concept)) || []).map((x) => x.job))],
    }));
    const due = concepts.filter((c) => c.due && c.due <= t && c.lessons.length).sort((a, b) => a.due - b.due);
    const later = concepts.filter((c) => c.due > t && c.lessons.length).map((c) => c.due);
    const counts = { due: due.length, concepts: concepts.length };
    for (const s of ['secure', 'learning', 'shaky', 'new']) counts[s] = concepts.filter((c) => c.status === s).length;
    const userJobs = jobsForUser(uid);
    const readiness = concepts.length ? learner.examReadiness(uid, userJobs, t, { states: allStates, sourcesMap }) : null;
    const mistakeRadar = learner.mistakeRadar(uid, 5, { states: allStates });
    const recommendedNext = learner.recommendedNext(uid, userJobs, t, { states: allStates, sourcesMap, radar: mistakeRadar });
    return { due, next: later.length ? Math.min(...later) : null, streak: learner.streak(uid, { t, tz }), counts, concepts, readiness, mistakeRadar, recommendedNext };
  }

  async function route(req, res, url, userArg = null) {
    const p = url.pathname, uid = uidOf(req, userArg);
    if (p === '/api/review' && req.method === 'GET') return send(res, 200, overview(clampTz(url.searchParams.get('tz')), uid));
    if (p === '/api/review/round' && req.method === 'POST') {
      const body = await readJson(req);
      let round;
      try { round = await makeReview(uid, { practice: !!body.practice, focus: body.focus || null, mistakeCategory: body.mistakeCategory || null }); }
      catch (e) { log(`review: ${e.message}`); return send(res, 502, { error: 'The review could not be made just now. Try again.' }); }
      if (!round) return send(res, 404, { error: 'Nothing to review yet: finish a lesson first.' });
      learner.saveRound(uid, round, 'served');
      return send(res, 200, { round: round.id, concepts: round.concepts, ...(round.fromBank && { fromBank: true }), questions: round.questions.map((q) => ({ ...publicQuestion(q), concepts: q.concepts })) });
    }
    if (p === '/api/review/answer' && req.method === 'POST') {
      const body = await readJson(req), round = learner.round(uid, body.round), q = round?.questions.find((x) => x.id === body.id);
      if (!q) return send(res, 404, { error: 'no such question' });
      if (q.final) return send(res, 200, q.final);
      const { result, done, reply } = gradeQuizAnswer(q, body);
      if (done) {
        reply.mastery = learner.record(uid, { kind: 'review', job: q.job, part: q.part, concepts: q.concepts, o: outcome(result.correct, q.tries),
          ref: `${round.id}/${q.id}`, data: { correct: result.correct, tries: q.tries || 0, mistake: q.mistake } }) || [];
        q.final = reply;
      }
      learner.saveRound(uid, round, 'served');
      if (round.questions.every((x) => x.final)) prepare(uid);
      return send(res, 200, reply);
    }
    const cd = /^\/api\/learning\/concepts\/(.+)$/.exec(p);
    if (cd && req.method === 'GET') return send(res, 200, learner.conceptDetail(uid, decodeURIComponent(cd[1]), jobsForUser(uid)));
    return send(res, 404, { error: 'not found' });
  }

  const guard = (f, fallback = undefined) => (...a) => { try { return f(...a); } catch (e) { log(`learning: ${e.message}`); return fallback; } };
  return {
    watched: guard((job, part, lesson) => {
      const uid = jobUid(job), r = lesson?.resume, kind = r?.done ? 'finished' : 'seen', ref = `${job.id}/${part}`;
      if (!r || learner.had(uid, kind, ref)) return;
      if (signal(job, part, kind, conceptsOf(job, part), { ref }) && kind === 'finished') prepare(uid);
    }),
    tutorTurn: guard((job, part, ctx, { intent, where, shown = [] }) => {
      if (!intent) return;
      const concepts = boardConcepts(ctx.plan, boardOf(where), conceptsOf(job, part, ctx));
      if (intent !== 'check') return void signal(job, part, intent, concepts, { data: { where } });
      const verdict = shown.find((e) => e.type === 'tag' && e.name === 'verdict');
      if (verdict) {
        const status = verdict.attrs?.status, o = status === 'right' ? 1 : status === 'partial' ? 0.5 : status === 'wrong' ? 0 : null;
        if (o != null) {
          const mistake = verdict.attrs?.mistake?.trim() || undefined;
          return void signal(job, part, 'check', concepts, { o, data: { where, source: 'photo', status, ...(mistake && o < 1 && { mistake }) } });
        }
      }
      const marks = shown.filter((e) => e.type === 'tag').map((e) => e.name);
      const ticks = marks.filter((m) => m === 'tick').length, crosses = marks.filter((m) => m === 'cross').length;
      if (ticks + crosses) signal(job, part, 'check', concepts, { o: ticks / (ticks + crosses), data: { where, ticks, crosses } });
    }),
    quizAnswer: guard((job, part, ctx, q, result, done) => {
      const ref = `${job.id}/${part}/${q.id}`;
      if (result.mistake && !firstMistake.has(ref)) { firstMistake.set(ref, result.mistake.says); if (firstMistake.size > 500) firstMistake.delete(firstMistake.keys().next().value); }
      if (!done) return;
      const mistake = firstMistake.get(ref); firstMistake.delete(ref);
      signal(job, part, 'quiz', conceptsOf(job, part, ctx), { o: outcome(result.correct, q.tries), ref, data: { correct: result.correct, tries: q.tries || 0, mistake } });
    }),
    changed: guard((job, part, ctx, kind, bi) => { signal(job, part, kind === 'slower' ? 'slower' : 'detour', boardConcepts(ctx.plan, bi, conceptsOf(job, part, ctx)), { data: { board: bi } }); }),
    profile: guard((job, part) => learner.learnerProfile(jobUid(job), conceptsOf(job, part)), ''),
    readinessFor: guard((uid, scopeJob) => { const st = learner.states(uid); return st.length ? learner.examReadiness(uid, jobsForUser(uid), Date.now(), { scopeJob: scopeJob || null, states: st }) : null; }, null),
    purgeJob: guard((job) => { if (!job?.id) return; learner.purgeJob(jobUid(job), job.id); for (const k of [...known.keys()]) if (k.startsWith(`${job.id}/`)) known.delete(k); }),
    checkpoint: () => learner.checkpoint(), close: () => learner.close(), overview, route,
  };
}
