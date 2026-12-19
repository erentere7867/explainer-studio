// Learner hooks (watch, tutor, quiz, changes) and spaced-repetition review routes.
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { answerText, checkReply, questionValues } from '../../engine/ai/quiz.mjs';
import { vetEvents } from '../../engine/ai/tutor.mjs';
import { clampTz, readJson, send, startNdjson } from '../http.mjs';
import { DAY, boardConcepts, confidence, jobEntries, lessonConcepts, lookupJob, mastery, normalizeConcept, openLearner, statusOf, two } from '../learner.mjs';
import { clientQuestion, generateQuizSet, gradeQuizAnswer, makeTwin } from '../quiz-service.mjs';

const ROUND = { lessons: 3, questions: 4, perLesson: 2, keep: 3 * DAY };
const outcome = (correct, tries, hintsUsed = 0) => (correct ? (tries > 1 ? 0.6 : hintsUsed > 0 ? 0.7 : 1) : 0);

export function createLearning({ data, user, jobs, context, llm, log = console.log, db = null, memory = null, resolveUser = null }) {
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
      const r = await generateQuizSet({ db, userId: uid, jobId: l.job.id, part: l.part, sourceKey: l.key, concepts: l.concepts, plan, solved, llm, level, n: ROUND.perLesson, min: 1, asked, focus: l.concepts,
        learner: learner.learnerProfile(uid, l.concepts), stage: 'review', limit: 8, log });
      if (!r) throw new Error(`no review question for ${l.key} passed the check`);
      const set = { id: randomBytes(5).toString('hex'), at: Date.now(), concepts: l.concepts, fromBank: r.fromBank, usage: { ...r.usage, ms: r.ms },
        questions: r.questions.map((q) => ({ ...q, concepts: l.concepts, job: l.job.id, part: l.part })) };
      if (!targeted && !r.fromBank) learner.saveRound(uid, set, 'ready', l.key);
      return set;
    })().finally(() => writing.delete(wKey));
    writing.set(wKey, made);
    return made;
  }

  // On-demand generation only (default off for eager background LLM pre-writing so unused review rounds cost $0.00).
  const prepare = (uid) => { if (process.env.APP_PREWRITE_REVIEW === '1') for (const l of lessonsDue(uid, Date.now(), DAY)) questionsFor(uid, l).catch((e) => log(`review: ${e.message}`)); };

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

  // Standalone Topic Diagnostic, Course Drill, or Timed Mock Exam — $0.00 question_bank first, lean LLM fallback populates bank forever.
  async function makePractice(uid, { mode = 'diagnostic', topic = '', courseId = '', jobId = '', concepts = [], count = null, level = 2, durationMin = null } = {}, { onQuestion = null } = {}) {
    const cleanMode = ['diagnostic', 'drill', 'exam'].includes(mode) ? mode : 'diagnostic';
    const want = Math.max(2, Math.min(10, Number(count) || (cleanMode === 'exam' ? 6 : 4)));
    const lvl = Math.max(1, Math.min(3, Number(level) || 2));
    const userJobs = jobsForUser(uid);
    const course = courseId && memory?.course ? memory.course(uid, courseId) : null;
    const targetJob = jobId ? userJobs.find((j) => j.id === jobId) : null;
    const courseJobs = course ? userJobs.filter((j) => j.courseId === course.id && !j.deleting) : [];

    const conceptSet = new Set((Array.isArray(concepts) ? concepts : [concepts]).map(normalizeConcept).filter(Boolean));
    let summary = '', formulas = [];
    if (targetJob) {
      if (targetJob.kind === 'notes') {
        summary = targetJob.notes?.summary || '';
        formulas = targetJob.notes?.formulas || [];
        for (const t of targetJob.topics || []) for (const c of t.concepts || []) conceptSet.add(normalizeConcept(c));
      } else {
        for (const q of targetJob.questions || []) for (const c of lessonConcepts({ question: q })) conceptSet.add(c);
      }
    }
    if (course) {
      for (const j of courseJobs) {
        if (j.kind === 'notes') {
          if (!summary && j.notes?.summary) summary = j.notes.summary;
          formulas.push(...(j.notes?.formulas || []).slice(0, 4));
          for (const t of j.topics || []) for (const c of t.concepts || []) conceptSet.add(normalizeConcept(c));
        } else {
          for (const q of j.questions || []) for (const c of lessonConcepts({ question: q })) conceptSet.add(c);
        }
      }
    }
    const cleanTopic = String(topic || '').trim().slice(0, 160) || targetJob?.title || course?.name || '';
    if (!cleanTopic && !conceptSet.size) return null;

    const conceptList = [...conceptSet].filter(Boolean).slice(0, 12);
    const bankConcepts = conceptList.length ? conceptList : [normalizeConcept(cleanTopic)].filter(Boolean);
    const asked = learner.asked(uid, 20).map((x) => x.text).slice(0, 12);
    const sourceKey = targetJob ? `notes:${targetJob.id}` : course ? `course:${course.id}` : `topic:${bankConcepts[0] || cleanTopic.toLowerCase().slice(0, 40)}`;
    // The round exists from the start and fills as questions pass their checks, so a streamed round can be answered
    // while its later questions are still being checked.
    const round = { id: randomBytes(5).toString('hex'), at: Date.now(), mode: cleanMode, topic: cleanTopic, courseId: course?.id || '',
      courseName: course?.name || '', durationSec: 0, submitted: false, fromBank: false, concepts: [], questions: [] };
    const take = async (q) => {
      const kept = { ...q, concepts: q.concepts?.length ? q.concepts.map(normalizeConcept).filter(Boolean) : bankConcepts.slice(0, 2), job: targetJob?.id || null, part: null };
      round.questions.push(kept);
      round.concepts = [...new Set(round.questions.flatMap((x) => x.concepts || []))];
      if (onQuestion) { learner.saveRound(uid, round, 'served'); await onQuestion(kept, round); }
    };
    const gen = await generateQuizSet({
      db, userId: uid, jobId: targetJob?.id || null, part: null, sourceKey, concepts: bankConcepts,
      topic: cleanTopic, course: course?.name || targetJob?.subject || '', summary, formulas: [...new Set(formulas)].slice(0, 8),
      llm, level: lvl, bankLevel: cleanMode === 'exam' ? null : lvl, n: want, partialBank: true, asked, learner: learner.learnerProfile(uid, bankConcepts),
      stage: cleanMode === 'exam' ? 'exam' : 'practice', limit: Math.max(10, want * 2), log, onQuestion: take,
    });
    if (!gen?.questions?.length) throw new Error('no verified practice questions could be generated');
    round.fromBank = gen.fromBank;
    round.durationSec = cleanMode === 'exam' ? Math.max(120, Math.min(7200, (Number(durationMin) || Math.max(5, round.questions.length * 3)) * 60)) : 0;
    return round;
  }

  function submitPracticeExam(uid, round, answers = {}, elapsedSec = 0) {
    if (round.report) return round.report;
    const results = [], byConcept = new Map(), mistakeMap = new Map();
    let score = 0;
    for (const q of round.questions) {
      const raw = String(answers?.[q.id] ?? '').trim().slice(0, 60);
      const checked = raw ? checkReply(q, raw) : { correct: false, why: 'blank' };
      const correct = Boolean(checked.correct);
      if (correct) score++;
      const mistake = checked.mistake?.says || null;
      const concepts = q.concepts?.length ? q.concepts : (round.concepts?.slice(0, 1) || []);
      const masteryDelta = learner.record(uid, {
        kind: 'review', job: q.job || null, part: q.part || null, concepts,
        o: correct ? 1 : 0, ref: `${round.id}/${q.id}`,
        data: { correct, tries: raw ? 1 : 0, ...(mistake && { mistake }), mode: 'exam' },
      }) || [];
      for (const c of concepts) {
        const e = byConcept.get(c) || { concept: c, right: 0, total: 0 };
        e.total++; if (correct) e.right++;
        byConcept.set(c, e);
      }
      if (mistake) mistakeMap.set(mistake, (mistakeMap.get(mistake) || 0) + 1);
      results.push({
        id: q.id, text: q.text, options: q.options, unit: q.unit, concepts, given: raw,
        correct, why: checked.why || null, mistake, answer: answerText(q),
        explain: vetEvents([{ type: 'text', text: q.explain }], { scope: {}, values: questionValues(q) }),
        mastery: masteryDelta,
      });
    }
    const conceptBreakdown = [...byConcept.values()].map((x) => ({ ...x, pct: Math.round((x.right / x.total) * 100) })).sort((a, b) => a.pct - b.pct);
    const weakConcepts = conceptBreakdown.filter((x) => x.pct < 100);
    const teachGaps = weakConcepts.slice(0, 4).map((x) => ({
      concept: x.concept, topic: x.concept, courseId: round.courseId || '',
      knows: `Missed ${x.total - x.right} of ${x.total} on ${round.courseName || round.topic || 'practice exam'}`,
    }));
    const report = {
      round: round.id, mode: round.mode, topic: round.topic, courseId: round.courseId, courseName: round.courseName,
      score, total: round.questions.length, pct: Math.round((score / Math.max(1, round.questions.length)) * 100),
      elapsedSec: Math.max(0, Math.round(Number(elapsedSec) || 0)), durationSec: round.durationSec,
      results, conceptBreakdown, weakConcepts, teachGaps,
      mistakes: [...mistakeMap.entries()].map(([mistake, count]) => ({ mistake, count })).sort((a, b) => b.count - a.count),
    };
    round.submitted = true;
    round.report = report;
    learner.saveRound(uid, round, 'served');
    return report;
  }

  // What the student got wrong lately in practice, review and mock-exam rounds (newest first), and one of them in full.
  function mistakes(uid, n = 6) {
    const out = [];
    for (const round of learner.rounds(uid, 30)) for (const q of round.questions || []) {
      const r = round.report?.results?.find((x) => x.id === q.id);
      if (!(r ? r.correct === false && r.given : q.final?.correct === false) || out.length >= n) continue;
      out.push({ ref: `${round.id}/${q.id}`, at: round.at, text: q.text, slip: r?.mistake || q.mistake || null, concepts: q.concepts || [] });
    }
    return out;
  }
  function mistake(uid, ref) {
    const [rid, qid] = String(ref).split('/'), q = learner.round(uid, rid)?.questions?.find((x) => x.id === qid);
    return q ? { text: q.text, options: q.options, answer: answerText(q), steps: q.explain || '', slip: q.mistake || null, concepts: q.concepts || [] } : null;
  }

  async function route(req, res, url, userArg = null) {
    const p = url.pathname, uid = uidOf(req, userArg);
    if (p === '/api/review' && req.method === 'GET') return send(res, 200, overview(clampTz(url.searchParams.get('tz')), uid));
    if (p === '/api/review/round' && req.method === 'POST') {
      const body = await readJson(req);
      let round;
      try {
        round = await makeReview(uid, { practice: !!body.practice, focus: body.focus || null, mistakeCategory: body.mistakeCategory || null });
        // Ideas no lesson covers yet (met only in practice) are drilled as a topic of their own.
        const focus = (Array.isArray(body.focus) ? body.focus : body.focus ? [body.focus] : []).map(String).filter(Boolean).slice(0, 6);
        if (!round && focus.length) round = await makePractice(uid, { mode: 'drill', topic: focus.join(', '), concepts: focus });
      } catch (e) { log(`review: ${e.message}`); return send(res, 502, { error: 'The review could not be made just now. Try again.' }); }
      if (!round) return send(res, 404, { error: 'Nothing to review yet: finish a lesson first.' });
      learner.saveRound(uid, round, 'served');
      return send(res, 200, { round: round.id, concepts: round.concepts, ...(round.fromBank && { fromBank: true }), questions: round.questions.map((q) => ({ ...clientQuestion(q), concepts: q.concepts })) });
    }
    if ((p === '/api/review/answer' || p === '/api/practice/answer') && req.method === 'POST') {
      const body = await readJson(req), round = learner.round(uid, body.round), q = round?.questions.find((x) => x.id === body.id);
      if (!q) return send(res, 404, { error: 'no such question' });
      if (q.final) return send(res, 200, q.final);
      const { result, done, isHint, reply } = gradeQuizAnswer(q, body);
      if (done && !isHint) {
        const cs = q.concepts?.length ? q.concepts : (round.concepts?.slice(0, 1) || []);
        reply.mastery = cs.length ? (learner.record(uid, { kind: 'review', job: q.job || null, part: q.part || null, concepts: cs, o: outcome(result.correct, q.tries, q.hintsUsed || 0),
          ref: `${round.id}/${q.id}`, data: { correct: result.correct, tries: q.tries || 0, ...(q.hintsUsed && { hintsUsed: q.hintsUsed }), mistake: q.mistake, ...(round.mode && { mode: round.mode }) } }) || []) : [];
        q.final = reply;
      }
      learner.saveRound(uid, round, 'served');
      if (p === '/api/review/answer' && done && round.questions.every((x) => x.final)) prepare(uid);
      return send(res, 200, reply);
    }
    if (p === '/api/practice/twin' && req.method === 'POST') {
      const body = await readJson(req), round = learner.round(uid, body.round), q = round?.questions.find((x) => x.id === body.id);
      if (!q) return send(res, 404, { error: 'no such question' });
      const twin = await makeTwin(db, q, { kind: ['mc', 'open'].includes(body.kind) ? body.kind : undefined });
      if (!twin) return send(res, 404, { error: 'no twin available for this question' });
      round.questions.push(twin);
      learner.saveRound(uid, round, 'served');
      return send(res, 200, { round: round.id, question: { ...clientQuestion(twin), concepts: twin.concepts } });
    }
    if (p === '/api/practice/round' && req.method === 'POST') {
      const body = await readJson(req, 32 * 1024);
      if (body.stream) {
        // NDJSON: the round's id at the first question, each question as it passes its checks, then the totals.
        startNdjson(res);
        const write = (e) => { if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(e)}\n`); };
        let opened = false;
        try {
          const round = await makePractice(uid, body, { onQuestion: (q, r) => {
            if (!opened) { opened = true; write({ type: 'round', round: r.id, mode: r.mode, topic: r.topic, courseId: r.courseId, courseName: r.courseName }); }
            write({ type: 'question', question: { ...clientQuestion(q), concepts: q.concepts } });
          } });
          if (!round) write({ type: 'error', error: 'Provide a topic, course, or concept to practise.' });
          else { learner.saveRound(uid, round, 'served'); write({ type: 'done', durationSec: round.durationSec, concepts: round.concepts, ...(round.fromBank && { fromBank: true }) }); }
        } catch (e) { log(`practice: ${e.message}`); write({ type: 'error', error: 'Could not generate verified questions right now. Try again.' }); }
        res.end();
        return true;
      }
      let round;
      try { round = await makePractice(uid, body); }
      catch (e) { log(`practice: ${e.message}`); return send(res, 502, { error: 'Could not generate verified questions right now. Try again.' }); }
      if (!round) return send(res, 400, { error: 'Provide a topic, course, or concept to practise.' });
      learner.saveRound(uid, round, 'served');
      return send(res, 200, {
        round: round.id, mode: round.mode, topic: round.topic, courseId: round.courseId, courseName: round.courseName,
        durationSec: round.durationSec, concepts: round.concepts, ...(round.fromBank && { fromBank: true }),
        questions: round.questions.map((q) => ({ ...clientQuestion(q), concepts: q.concepts })),
      });
    }
    if (p === '/api/practice/submit' && req.method === 'POST') {
      const body = await readJson(req, 64 * 1024), round = learner.round(uid, body.round);
      if (!round) return send(res, 404, { error: 'no such exam round' });
      return send(res, 200, submitPracticeExam(uid, round, body.answers || {}, body.elapsedSec || 0));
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
      signal(job, part, 'quiz', conceptsOf(job, part, ctx), { o: outcome(result.correct, q.tries, q.hintsUsed || 0), ref, data: { correct: result.correct, tries: q.tries || 0, ...(q.hintsUsed && { hintsUsed: q.hintsUsed }), mistake } });
    }),
    changed: guard((job, part, ctx, kind, bi) => { signal(job, part, kind === 'slower' ? 'slower' : 'detour', boardConcepts(ctx.plan, bi, conceptsOf(job, part, ctx)), { data: { board: bi } }); }),
    profile: guard((job, part) => learner.learnerProfile(jobUid(job), conceptsOf(job, part)), ''),
    readinessFor: guard((uid, scopeJob) => { const st = learner.states(uid); return st.length ? learner.examReadiness(uid, jobsForUser(uid), Date.now(), { scopeJob: scopeJob || null, states: st }) : null; }, null),
    purgeJob: guard((job) => { if (!job?.id) return; learner.purgeJob(jobUid(job), job.id); for (const k of [...known.keys()]) if (k.startsWith(`${job.id}/`)) known.delete(k); }),
    mistakes: guard(mistakes, []), mistake: guard(mistake, null),
    checkpoint: () => learner.checkpoint(), close: () => learner.close(), overview, route,
  };
}
