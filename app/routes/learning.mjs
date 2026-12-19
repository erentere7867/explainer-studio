// Learner hooks (watch, tutor, quiz, changes) and spaced-repetition review routes.
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { answerText, checkReply, drawFromBank, lessonRequest, questionValues, topicRequest, writeRound } from '../../engine/ai/quiz.mjs';
import { vetEvents } from '../../engine/ai/tutor.mjs';
import { quotaCheck } from '../entitlements.mjs';
import { clampTz, httpError, readJson, send, startNdjson } from '../http.mjs';
import { boardConcepts, classifyMistake, confidence, jobEntries, lessonConcepts, lookupJob, mastery, normalizeConcept, openLearner, statusOf, two } from '../learner.mjs';
import { dayOf } from '../memory.mjs';
import { clientQuestion, generateQuizSet, gradeQuizAnswer, makeTwin } from '../quiz-service.mjs';

const ROUND = { questions: 4 };
const outcome = (correct, tries, hintsUsed = 0) => (correct ? (tries > 1 ? 0.6 : hintsUsed > 0 ? 0.7 : 1) : 0);

const templateMistakeTexts = (tpl) => {
  const out = (tpl?.mistakes || []).map((m) => m?.says || '').filter(Boolean);
  for (const m of String(tpl?.python || '').matchAll(/mistake\(\s*(['"])[^'"]*\1\s*,\s*[^,]+,\s*(['"])((?:\\.|(?!\2).)*)\2/g)) out.push(m[3]);
  return out;
};

export function createLearning({ data, user, jobs, context, llm, log = console.log, db = null, memory = null, resolveUser = null }) {
  const learner = openLearner(db?.db || join(data, 'app.sqlite'));
  const known = new Map(), roundBusy = new Set();
  const langOf = (uid) => memory?.get?.(uid)?.profile?.language || 'en';
  const learnerNote = (uid, tz, courseId, concepts) => [memory?.tutorText?.(uid, tz, courseId || ''), learner.learnerProfile(uid, concepts)].filter(Boolean).join(' ');
  const makeBeforeGenerate = (userArg, uid) => {
    let locked = false;
    const beforeGenerate = () => {
      if (db?.usageSummary) {
        const userObj = userArg && typeof userArg === 'object' ? userArg : db?.getUserById?.(uid) || { id: uid, role: uid === 'owner' ? 'owner' : 'student' };
        const quota = quotaCheck(db, userObj, 'quiz');
        if (!quota.ok) throw httpError(quota.status, quota.error);
      }
      if (roundBusy.has(uid)) throw httpError(409, 'still generating questions; wait for it to finish');
      roundBusy.add(uid);
      locked = true;
    };
    beforeGenerate.release = () => { if (locked) { roundBusy.delete(uid); locked = false; } };
    return beforeGenerate;
  };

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
  const signal = (job, part, kind, concepts, extra = {}) => (concepts.length
    ? learner.record(jobUid(job), { kind, job: job.id, part, courseId: job?.courseId || null, concepts, ...extra })
    : null);
  const boardOf = (where) => Number(/^board (\d+)/.exec(where || '')?.[1]) - 1;

  function autoCompletePlan(uid, { jobId = '', part = '', kind = '', courseId = '', courses = [], concepts = [], roundComplete = false, clearedDue = false, tz = 0 } = {}) {
    if (!memory?.allPlans || !memory?.updatePlanItem) return [];
    const open = memory.allPlans(uid).filter((p) => !p.done);
    if (!open.length) return [];
    const today = dayOf(tz);
    const normConcepts = new Set((Array.isArray(concepts) ? concepts : [concepts]).map(normalizeConcept).filter(Boolean));
    const courseIds = new Set((Array.isArray(courses) ? courses : []).filter(Boolean));
    if (courseId) courseIds.add(courseId);
    const courseMatch = (item) => !courseId || !item.courseId || item.courseId === courseId;
    const notFuture = (item) => !item.targetDate || item.targetDate <= today;
    const graded = kind === 'quiz' || kind === 'review' || kind === 'drill';
    const doneIds = [];
    for (const item of open) {
      let hit = false;
      if ((!kind || kind === 'lesson') && jobId && part && item.jobId === jobId && item.part === part) hit = true;
      else if (kind === 'mock' && courseId && item.kind === 'mock' && item.courseId === courseId) hit = true;
      else if (item.kind === 'review' && graded && notFuture(item)) {
        const conceptHit = item.concept && normConcepts.has(normalizeConcept(item.concept)) && courseMatch(item);
        const courseHit = roundComplete && clearedDue && item.courseId && !item.concept && courseIds.has(item.courseId);
        const genericCleared = roundComplete && clearedDue && !item.concept && !item.courseId;
        if (conceptHit || courseHit || genericCleared) hit = true;
      } else if (item.kind === 'drill' && graded && item.concept && normConcepts.has(normalizeConcept(item.concept)) && courseMatch(item)) {
        hit = true;
      }
      if (hit) { memory.updatePlanItem(uid, item.id, { done: true }); doneIds.push(item.id); }
    }
    return doneIds;
  }

  function sourceForConcept(uid, concept) {
    const srcs = learner.sources(uid, concept);
    const lesson = srcs.map((s) => ({ job: s.job ? getJob(s.job) : null, part: s.part, courseId: s.courseId || null }))
      .find(({ job, part }) => job?.lessons?.[part] && context(job, part));
    if (lesson) return { job: lesson.job, part: lesson.part, courseId: lesson.job.courseId || lesson.courseId || null };
    const courseId = srcs.find((s) => s.courseId)?.courseId || null;
    return { job: null, part: null, courseId };
  }

  function diversify(list, limit = ROUND.questions) {
    const picked = [], used = new Set(), usedCourses = new Set();
    for (const c of list) {
      if (picked.length >= limit) break;
      const ck = c.courseId || c.job?.courseId || '';
      if (ck && usedCourses.has(ck)) continue;
      picked.push(c); used.add(c.concept); if (ck) usedCourses.add(ck);
    }
    for (const c of list) {
      if (picked.length >= limit) break;
      if (!used.has(c.concept)) { picked.push(c); used.add(c.concept); }
    }
    return picked;
  }

  function pickTargets(uid, t, horizon, practice = false) {
    const rows = learner.states(uid);
    let list = rows.filter((s) => s.due && s.due <= t + horizon).sort((a, b) => a.due - b.due || mastery(a, t) - mastery(b, t));
    if (practice && !list.length) list = rows.filter((s) => statusOf(s, t) !== 'new').sort((a, b) => mastery(a, t) - mastery(b, t));
    return diversify(list.map((s) => ({ concept: s.concept, p: mastery(s, t), ...sourceForConcept(uid, s.concept) })));
  }

  function targetedConcepts(uid, { focus, mistakeCategory } = {}) {
    const targetSet = new Set((Array.isArray(focus) ? focus : focus ? [focus] : []).map(normalizeConcept).filter(Boolean));
    if (mistakeCategory) {
      const needle = String(mistakeCategory).trim().toLowerCase();
      for (const item of learner.mistakeRadar(uid, 20)) if (item.category.toLowerCase() === needle) for (const c of item.concepts || []) targetSet.add(normalizeConcept(c));
    }
    if (!targetSet.size) return [];
    const stateMap = new Map(learner.states(uid).map((s) => [s.concept, s])), t = Date.now();
    const list = [...targetSet].map((concept) => {
      const st = stateMap.get(concept), p = st ? mastery(st, t) : 0.5;
      const src = sourceForConcept(uid, concept);
      if (!src.job) {
        for (const j of jobsForUser(uid)) for (const part of Object.keys(j.lessons || {})) {
          if (context(j, part) && conceptsOf(j, part).includes(concept)) { src.job = j; src.part = part; src.courseId ||= j.courseId || null; break; }
        }
      }
      return { concept, p, ...src };
    }).sort((a, b) => a.p - b.p);
    return diversify(list);
  }

  function reviewBankDb(mistakeCategory, targetConcepts, claimedIds) {
    if (!db?.findQuestionTemplates) return db;
    const mistakeNeedle = mistakeCategory ? String(mistakeCategory).trim().toLowerCase() : '';
    const wanted = new Set(targetConcepts.map(normalizeConcept).filter(Boolean));
    const proxy = Object.create(db);
    proxy.findQuestionTemplates = (opts = {}) => {
      const limit = opts.limit || 10;
      const tpls = db.findQuestionTemplates({ ...opts, fallbackLevel: true, limit: Math.max(limit * 3, 30) });
      const scored = tpls.map((t) => {
        const overlap = (t.concepts || []).filter((c) => wanted.has(normalizeConcept(c))).length;
        const slipHit = mistakeNeedle && templateMistakeTexts(t.template).some((s) => classifyMistake(s).toLowerCase() === mistakeNeedle) ? 10 : 0;
        const srcHit = opts.sourceKey && t.sourceKey === opts.sourceKey ? 5 : 0;
        const lvlDist = opts.level != null ? Math.abs((t.level || 2) - opts.level) : 0;
        return { t, score: slipHit + srcHit + overlap * 2, lvlDist };
      }).sort((a, b) => (b.score - a.score) || (a.lvlDist - b.lvlDist) || (a.t.uses - b.t.uses) || (b.t.createdAt - a.t.createdAt));
      return scored.filter((x) => !claimedIds.has(x.t.id)).slice(0, limit).map((x) => x.t);
    };
    // Claim only templates that instantiate and pass dedup so failed candidates stay unclaimed.
    proxy.bumpTemplateUse = (id) => { claimedIds.add(id); return db.bumpTemplateUse?.(id); };
    return proxy;
  }

  function interleaveSets(okSets) {
    const questions = [], seenText = new Set();
    const maxLen = okSets.reduce((m, s) => Math.max(m, s.length), 0);
    for (let i = 0; i < maxLen; i++) {
      for (const s of okSets) {
        const q = s[i];
        if (!q) continue;
        const key = String(q.text || '').trim().toLowerCase();
        if (seenText.has(key)) continue;
        seenText.add(key);
        questions.push(q);
      }
    }
    return questions;
  }

  function matchSlot(q, missing) {
    const qConcepts = new Set((q.concepts || []).map(normalizeConcept).filter(Boolean));
    const exact = missing.find((m) => m.added.length < m.need && qConcepts.has(normalizeConcept(m.target.concept)));
    if (exact) return exact;
    const open = missing.filter((m) => m.added.length < m.need);
    if (!open.length) return missing.find((m) => qConcepts.has(normalizeConcept(m.target.concept))) || missing[0];
    return open.sort((a, b) => a.added.length - b.added.length)[0];
  }

  async function makeReview(uid, { practice = false, focus = null, mistakeCategory = null, tz = 0, signal, beforeGenerate = null } = {}) {
    const targeted = Boolean((Array.isArray(focus) ? focus.length : focus) || mistakeCategory);
    const targets = targeted ? targetedConcepts(uid, { focus, mistakeCategory }) : pickTargets(uid, Date.now(), 0, practice);
    if (!targets.length) return null;
    const each = Math.max(1, Math.floor(ROUND.questions / targets.length));
    const claimedIds = new Set(), language = langOf(uid);
    const asked = learner.asked(uid).map((x) => x.text).slice(0, 10);
    const slots = targets.map((target) => {
      const courseId = target.courseId || target.job?.courseId || '';
      const sourceKey = target.job && target.part ? `${target.job.id}/${target.part}` : courseId ? `course:${courseId}` : `topic:${target.concept}`;
      const level = target.p < 0.4 ? 1 : target.p < 0.7 ? 2 : 3;
      const ctx = target.job && target.part ? context(target.job, target.part) : null;
      const courseName = courseId && memory?.course ? memory.course(uid, courseId)?.name || '' : target.job?.subject || '';
      return { target, need: each, level, courseId, sourceKey, ctx, courseName, got: [] };
    });

    // Step 1: Draw from question_bank sequentially so claimedIds never collide across targets ($0).
    for (const slot of slots) {
      const bankDb = reviewBankDb(mistakeCategory, [slot.target.concept], claimedIds);
      const banked = await drawFromBank(bankDb, {
        userId: uid, jobId: slot.target.job?.id || null, part: slot.target.part || null,
        sourceKey: slot.sourceKey, concepts: [slot.target.concept], level: slot.level, language,
        n: slot.need, min: 1, asked, limit: 10, kind: 'mixed', uniqueTemplates: true,
      }).catch((e) => { log(`review: the bank failed: ${e.message}`); return null; });
      if (banked?.questions?.length) {
        for (const q of banked.questions.slice(0, slot.need)) {
          slot.got.push({ ...q, concepts: [slot.target.concept], job: slot.target.job?.id || null, part: slot.target.part || null, ...(slot.courseId && { courseId: slot.courseId }) });
        }
      }
    }

    const missing = slots.filter((s) => s.got.length === 0).map((s) => ({ ...s, added: [] }));
    let fromBank = slots.some((s) => s.got.length > 0);

    // Step 2: Batch all unbanked review targets into ONE generator call (no per-target cold burst).
    if (missing.length) {
      if (beforeGenerate) await beforeGenerate();
      const totalNeed = missing.reduce((a, m) => a + m.need, 0);
      const avoid = [...asked, ...slots.flatMap((s) => s.got.map((q) => q.text))];
      const focusConcepts = missing.map((m) => m.target.concept);
      const courseId = missing.length === 1 ? missing[0].courseId : '';
      const fullLearner = learnerNote(uid, tz, courseId, focusConcepts);
      const request = missing.length === 1
        ? (missing[0].ctx
          ? lessonRequest({ plan: missing[0].ctx.plan, solved: missing[0].ctx.solved, level: missing[0].level, asked: avoid, focus: focusConcepts, learner: fullLearner })
          : topicRequest({ topic: missing[0].target.concept, course: missing[0].courseName, concepts: focusConcepts, level: missing[0].level, asked: avoid, learner: fullLearner }))
        : [
          'WRITE ONE INTERLEAVED SPACED-REVIEW ROUND covering ALL of these target concepts (spread questions evenly across every target):',
          ...missing.map((m, i) => `${i + 1}. Target concept: "${m.target.concept}" (need ${m.need}, level ${m.level}${m.courseName ? `, course: ${m.courseName}` : ''})`),
          avoid.length ? `Already asked (do not repeat): ${avoid.slice(-8).map((t) => `"${String(t).replace(/\s+/g, ' ').trim().slice(0, 100)}"`).join('; ')}` : '',
          fullLearner ? `THE STUDENT: ${fullLearner.slice(0, 600)}` : '',
          'Tag each question\'s "concepts" array with its exact target concept name from the list above.',
        ].filter(Boolean).join('\n');

      const saveTpl = (slot, tpl) => {
        if (!tpl) return null;
        try {
          return db?.putQuestionTemplate?.({ sourceKey: slot.sourceKey, concepts: [slot.target.concept], level: slot.level, kind: tpl.kind, language, template: tpl }) || null;
        } catch (e) { log(`review: saving template failed: ${e.message}`); return null; }
      };
      const savedIds = new Map();
      const handleQ = async (q, tpl) => {
        const slot = matchSlot(q, missing);
        const id = saveTpl(slot, tpl);
        if (id && tpl) savedIds.set(tpl, id);
        const tagged = { ...q, ...(id && { templateId: id }), concepts: [slot.target.concept], job: slot.target.job?.id || null, part: slot.target.part || null, ...(slot.courseId && { courseId: slot.courseId }) };
        slot.added.push(tagged);
        slot.got.push(tagged);
      };
      const handleSpare = (tpl, q) => {
        if (!tpl || savedIds.has(tpl)) return;
        const slot = matchSlot(q || { concepts: tpl.concepts }, missing);
        const id = saveTpl(slot, tpl);
        if (id) savedIds.set(tpl, id);
      };
      const r = await writeRound({ request, llm, n: totalNeed, kind: 'mixed', stage: 'review', signal, log, onQuestion: handleQ, onSpare: handleSpare });
      for (const tpl of r.templates) if (!savedIds.has(tpl)) handleSpare(tpl);
      const jobId = missing.length === 1 ? missing[0].target.job?.id || null : null;
      const part = missing.length === 1 ? missing[0].target.part || null : null;
      db?.recordUsage?.({ userId: uid, kind: 'review', jobId, part, model: llm, usage: r.usage, fromCache: 0, ms: r.ms });
      r.spareDone?.then((extra) => { if (extra) db?.recordUsage?.({ userId: uid, kind: 'review_spare', jobId, part, model: llm, usage: extra, fromCache: 0, ms: 0 }); })?.catch(() => {});
      if (r.questions.length) fromBank = false;
    }

    const questions = interleaveSets(slots.map((s) => s.got));
    if (!questions.length) throw new Error('no review question passed the check');
    return { id: randomBytes(5).toString('hex'), at: Date.now(), concepts: [...new Set(questions.flatMap((q) => q.concepts))], fromBank, questions };
  }

  function overview(tz, uid = user) {
    const t = Date.now(), allStates = learner.states(uid), sourcesMap = learner.allSources(uid);
    const concepts = allStates.map((s) => {
      const srcs = sourcesMap.get(normalizeConcept(s.concept)) || [];
      return {
        concept: s.concept, mastery: two(mastery(s, t)), confidence: two(confidence(s, t)), status: statusOf(s, t), due: s.due ?? null,
        lessons: learner.lessonsForConcept(uid, s.concept, jobs, sourcesMap, 3),
        jobs: [...new Set(srcs.map((x) => x.job).filter(Boolean))],
        courses: [...new Set(srcs.map((x) => x.courseId).filter(Boolean))],
      };
    });
    const due = concepts.filter((c) => c.due && c.due <= t).sort((a, b) => a.due - b.due);
    const later = concepts.filter((c) => c.due > t).map((c) => c.due);
    const counts = { due: due.length, concepts: concepts.length };
    for (const s of ['secure', 'learning', 'shaky', 'new']) counts[s] = concepts.filter((c) => c.status === s).length;
    const userJobs = jobsForUser(uid);
    const readiness = concepts.length ? learner.examReadiness(uid, userJobs, t, { states: allStates, sourcesMap }) : null;
    const mistakeRadar = learner.mistakeRadar(uid, 5, { states: allStates, now: t });
    const recommendedNext = learner.recommendedNext(uid, userJobs, t, { states: allStates, sourcesMap, radar: mistakeRadar });
    const today = dayOf(tz, t);
    const todayPlan = memory?.allPlans
      ? memory.allPlans(uid).filter((p) => !p.done && p.targetDate && p.targetDate <= today)
        .sort((a, b) => a.targetDate.localeCompare(b.targetDate) || (a.sortOrder || 0) - (b.sortOrder || 0))[0]?.title || null
      : null;
    return { due, next: later.length ? Math.min(...later) : null, streak: learner.streak(uid, { t, tz }), counts, concepts, readiness, mistakeRadar, recommendedNext, ...(todayPlan && { todayPlan }) };
  }

  // Standalone Topic Diagnostic, Course Drill, or Timed Mock Exam — $0.00 question_bank first, lean LLM fallback populates bank forever.
  async function makePractice(uid, { mode = 'diagnostic', topic = '', courseId = '', jobId = '', concepts = [], count = null, level = 2, durationMin = null, tz = 0 } = {}, { onQuestion = null, signal, beforeGenerate = null } = {}) {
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
    const resolvedCourseId = course?.id || targetJob?.courseId || '';
    const round = { id: randomBytes(5).toString('hex'), at: Date.now(), mode: cleanMode, topic: cleanTopic, courseId: resolvedCourseId,
      courseName: course?.name || '', durationSec: 0, submitted: false, fromBank: false, concepts: [], questions: [] };
    const take = async (q) => {
      const kept = { ...q, concepts: q.concepts?.length ? q.concepts.map(normalizeConcept).filter(Boolean) : bankConcepts.slice(0, 2), job: targetJob?.id || null, part: null, ...(resolvedCourseId && { courseId: resolvedCourseId }) };
      round.questions.push(kept);
      round.concepts = [...new Set(round.questions.flatMap((x) => x.concepts || []))];
      if (onQuestion) { learner.saveRound(uid, round, 'served'); await onQuestion(kept, round); }
    };
    const gen = await generateQuizSet({
      db, userId: uid, jobId: targetJob?.id || null, part: null, sourceKey, concepts: bankConcepts,
      topic: cleanTopic, course: course?.name || targetJob?.subject || '', summary, formulas: [...new Set(formulas)].slice(0, 8),
      llm, level: lvl, bankLevel: cleanMode === 'exam' ? null : lvl, language: langOf(uid), n: want, partialBank: true, asked,
      learner: learnerNote(uid, tz, resolvedCourseId, bankConcepts),
      stage: cleanMode === 'exam' ? 'exam' : 'practice', limit: Math.max(10, want * 2), signal, beforeGenerate, log, onQuestion: take,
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
      if (mistake) q.mistake = mistake;
      const concepts = q.concepts?.length ? q.concepts : (round.concepts?.slice(0, 1) || []);
      const courseId = round.courseId || q.courseId || (q.job && getJob(q.job)?.courseId) || null;
      const masteryDelta = learner.record(uid, {
        kind: 'review', job: q.job || null, part: q.part || null, courseId, concepts,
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
    autoCompletePlan(uid, { kind: 'mock', courseId: round.courseId || '', concepts: round.concepts || [], roundComplete: true });
    return report;
  }

  // What the student got wrong lately across mock exams, practice/review rounds, lesson quizzes, and photo checks (newest first).
  function mistakes(uid, n = 6) {
    const out = [], seenRefs = new Set();
    for (const round of learner.rounds(uid, 30)) for (const q of round.questions || []) {
      const r = round.report?.results?.find((x) => x.id === q.id);
      if (!(r ? r.correct === false && r.given : q.final?.correct === false)) continue;
      const ref = `${round.id}/${q.id}`;
      if (seenRefs.has(ref)) continue;
      seenRefs.add(ref);
      out.push({ ref, at: round.at, text: q.text, slip: r?.mistake || q.mistake || null, concepts: q.concepts || [] });
    }
    for (const ev of learner.mistakeEvents(uid)) {
      if ((ev.kind !== 'quiz' && ev.kind !== 'check') || !ev.data?.mistake) continue;
      const ref = ev.ref || `ev:${ev.kind}:${ev.job || ''}:${ev.part || ''}:${ev.at}`;
      if (seenRefs.has(ref)) continue;
      seenRefs.add(ref);
      const label = ev.kind === 'check' ? `Photo check${ev.concepts?.[0] ? ` · ${ev.concepts[0]}` : ''}` : `Lesson quiz${ev.concepts?.[0] ? ` · ${ev.concepts[0]}` : ''}`;
      out.push({ ref, at: ev.at, text: label, slip: ev.data.mistake, concepts: ev.concepts || [], source: ev.kind });
    }
    return out.sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, n);
  }
  function mistake(uid, ref) {
    const key = String(ref), [rid, qid] = key.split('/');
    const round = rid ? learner.round(uid, rid) : null;
    const q = round?.questions?.find((x) => x.id === qid);
    if (q) {
      const r = round.report?.results?.find((x) => x.id === q.id);
      return { text: q.text, options: q.options, answer: answerText(q), steps: q.explain || '', slip: r?.mistake || q.mistake || null, concepts: q.concepts || [] };
    }
    const ev = learner.mistakeEvents(uid).find((e) => (e.ref || `ev:${e.kind}:${e.job || ''}:${e.part || ''}:${e.at}`) === key);
    if (!ev?.data?.mistake) return null;
    return { text: ev.kind === 'check' ? 'Photo check' : 'Lesson quiz', options: [], answer: '', steps: '', slip: ev.data.mistake, concepts: ev.concepts || [] };
  }

  async function route(req, res, url, userArg = null) {
    const p = url.pathname, uid = uidOf(req, userArg);
    if (p === '/api/review' && req.method === 'GET') return send(res, 200, overview(clampTz(url.searchParams.get('tz')), uid));
    if (p === '/api/review/round' && req.method === 'POST') {
      const body = await readJson(req);
      const tz = clampTz(url.searchParams.get('tz') ?? body.tz);
      const beforeGenerate = makeBeforeGenerate(userArg, uid);
      const abort = new AbortController();
      res.on?.('close', () => { if (!res.writableFinished) abort.abort(); });
      let round;
      try {
        round = await makeReview(uid, { practice: !!body.practice, focus: body.focus || null, mistakeCategory: body.mistakeCategory || null, tz, signal: abort.signal, beforeGenerate });
        // Ideas no lesson or bank covers yet are drilled as a topic of their own.
        const focus = (Array.isArray(body.focus) ? body.focus : body.focus ? [body.focus] : []).map(String).filter(Boolean).slice(0, 6);
        if (!round && focus.length) round = await makePractice(uid, { mode: 'drill', topic: focus.join(', '), concepts: focus, tz }, { signal: abort.signal, beforeGenerate });
      } catch (e) {
        if (e.status) return send(res, e.status, { error: e.message });
        if (!abort.signal.aborted) log(`review: ${e.message}`);
        return send(res, 502, { error: 'The review could not be made just now. Try again.' });
      } finally { beforeGenerate.release(); }
      if (!round) return send(res, 404, { error: 'Nothing to review yet: finish a lesson or run a diagnostic first.' });
      if (learner.states(uid).some((s) => s.due && s.due <= Date.now())) round.hadDue = true;
      learner.saveRound(uid, round, 'served');
      return send(res, 200, { round: round.id, concepts: round.concepts, ...(round.fromBank && { fromBank: true }), questions: round.questions.map((q) => ({ ...clientQuestion(q), concepts: q.concepts })) });
    }
    if ((p === '/api/review/answer' || p === '/api/practice/answer') && req.method === 'POST') {
      const body = await readJson(req), round = learner.round(uid, body.round), q = round?.questions.find((x) => x.id === body.id);
      if (!q) return send(res, 404, { error: 'no such question' });
      if (round.mode === 'exam' && !round.submitted) return send(res, 400, { error: 'Submit the timed exam before checking answers or hints.' });
      if (q.final) return send(res, 200, q.final);
      const { result, done, isHint, reply } = gradeQuizAnswer(q, body);
      if (done && !isHint) {
        const cs = q.concepts?.length ? q.concepts : (round.concepts?.slice(0, 1) || []);
        const courseId = round.courseId || q.courseId || (q.job && getJob(q.job)?.courseId) || null;
        const dueBefore = learner.states(uid).filter((s) => s.due && s.due <= Date.now()).length;
        if (dueBefore > 0) round.hadDue = true;
        reply.mastery = cs.length ? (learner.record(uid, { kind: 'review', job: q.job || null, part: q.part || null, courseId, concepts: cs, o: outcome(result.correct, q.tries, q.hintsUsed || 0),
          ref: `${round.id}/${q.id}`, data: { correct: result.correct, tries: q.tries || 0, ...(q.hintsUsed && { hintsUsed: q.hintsUsed }), mistake: q.mistake, ...(round.mode && { mode: round.mode }) } }) || []) : [];
        q.final = reply;
        const roundComplete = round.questions.every((x) => x.final);
        if (result.correct || roundComplete) {
          const clearedDue = Boolean(roundComplete && round.hadDue && !learner.states(uid).some((s) => s.due && s.due <= Date.now()));
          const roundCourses = roundComplete ? [...new Set([round.courseId, ...round.questions.map((x) => x.courseId || (x.job && getJob(x.job)?.courseId))].filter(Boolean))] : [];
          autoCompletePlan(uid, {
            kind: round.mode === 'exam' ? 'mock' : 'review', courseId: courseId || '', courses: roundCourses,
            concepts: result.correct ? cs : [], roundComplete, clearedDue, tz: clampTz(url.searchParams.get('tz') ?? body.tz),
          });
        }
      }
      learner.saveRound(uid, round, 'served');
      return send(res, 200, reply);
    }
    if (p === '/api/practice/twin' && req.method === 'POST') {
      const body = await readJson(req), round = learner.round(uid, body.round), q = round?.questions.find((x) => x.id === body.id);
      if (!q) return send(res, 404, { error: 'no such question' });
      if (round.mode === 'exam' && !round.submitted) return send(res, 400, { error: 'Submit the timed exam before asking for a twin.' });
      const rootId = q.twinOf || q.id;
      if (round.questions.filter((x) => x.twinOf === rootId).length >= 3) {
        return send(res, 429, { error: "You've practised 3 similar versions of this one — try a fresh round." });
      }
      const twin = await makeTwin(db, q, { kind: ['mc', 'open'].includes(body.kind) ? body.kind : undefined });
      if (!twin) return send(res, 404, { error: 'no twin available for this question' });
      const latest = learner.round(uid, body.round);
      if (!latest) return send(res, 404, { error: 'no such question' });
      if (latest.questions.filter((x) => x.twinOf === rootId).length >= 3) {
        return send(res, 429, { error: "You've practised 3 similar versions of this one — try a fresh round." });
      }
      twin.twinOf = rootId;
      if (q.courseId) twin.courseId = q.courseId;
      latest.questions.push(twin);
      learner.saveRound(uid, latest, 'served');
      return send(res, 200, { round: latest.id, question: { ...clientQuestion(twin), concepts: twin.concepts } });
    }
    if (p === '/api/practice/round' && req.method === 'POST') {
      const body = await readJson(req, 32 * 1024);
      const tz = clampTz(url.searchParams.get('tz') ?? body.tz);
      const beforeGenerate = makeBeforeGenerate(userArg, uid);
      const abort = new AbortController();
      res.on?.('close', () => { if (!res.writableFinished) abort.abort(); });
      if (body.stream) {
        startNdjson(res);
        const write = (e) => { if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(e)}\n`); };
        let opened = false;
        try {
          const round = await makePractice(uid, { ...body, tz }, { signal: abort.signal, beforeGenerate, onQuestion: (q, r) => {
            if (!opened) { opened = true; write({ type: 'round', round: r.id, mode: r.mode, topic: r.topic, courseId: r.courseId, courseName: r.courseName }); }
            write({ type: 'question', question: { ...clientQuestion(q), concepts: q.concepts } });
          } });
          if (!round) write({ type: 'error', error: 'Provide a topic, course, or concept to practise.' });
          else { learner.saveRound(uid, round, 'served'); write({ type: 'done', durationSec: round.durationSec, concepts: round.concepts, ...(round.fromBank && { fromBank: true }) }); }
        } catch (e) {
          if (e.status) write({ type: 'error', error: e.message });
          else { if (!abort.signal.aborted) log(`practice: ${e.message}`); write({ type: 'error', error: 'Could not generate verified questions right now. Try again.' }); }
        } finally { beforeGenerate.release(); }
        res.end();
        return true;
      }
      let round;
      try { round = await makePractice(uid, { ...body, tz }, { signal: abort.signal, beforeGenerate }); }
      catch (e) {
        if (e.status) return send(res, e.status, { error: e.message });
        if (!abort.signal.aborted) log(`practice: ${e.message}`);
        return send(res, 502, { error: 'Could not generate verified questions right now. Try again.' });
      } finally { beforeGenerate.release(); }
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
      const concepts = conceptsOf(job, part);
      if (signal(job, part, kind, concepts, { ref }) && kind === 'finished') {
        autoCompletePlan(uid, { jobId: job.id, part, kind: 'lesson', courseId: job.courseId || '', concepts });
      }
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
      if (result.mistake && !q.mistake) q.mistake = result.mistake.says;
      if (!done) return;
      const concepts = conceptsOf(job, part, ctx);
      signal(job, part, 'quiz', concepts, { o: outcome(result.correct, q.tries, q.hintsUsed || 0), ref,
        data: { correct: result.correct, tries: q.tries || 0, ...(q.hintsUsed && { hintsUsed: q.hintsUsed }), ...(q.mistake && { mistake: q.mistake }) } });
      if (result.correct) autoCompletePlan(jobUid(job), { jobId: job.id, part, kind: 'quiz', courseId: job.courseId || '', concepts });
    }),
    changed: guard((job, part, ctx, kind, bi) => { signal(job, part, kind === 'slower' ? 'slower' : 'detour', boardConcepts(ctx.plan, bi, conceptsOf(job, part, ctx)), { data: { board: bi } }); }),
    profile: guard((job, part) => learner.learnerProfile(jobUid(job), conceptsOf(job, part)), ''),
    personalFocus: guard((uid, concepts = [], cached = undefined) => learner.personalFocus(uid, concepts, cached), null),
    personalFocusContext: guard((uid) => learner.personalFocusContext(uid), null),
    readinessFor: guard((uid, opts) => {
      const st = learner.states(uid);
      if (!st.length) return null;
      const extra = opts && !opts.id && (opts.courseId || opts.conceptSet)
        ? { courseId: opts.courseId || null, conceptSet: opts.conceptSet || null }
        : { scopeJob: opts || null };
      return learner.examReadiness(uid, jobsForUser(uid), Date.now(), { ...extra, states: st });
    }, null),
    purgeJob: guard((job) => { if (!job?.id) return; learner.purgeJob(jobUid(job), job.id); for (const k of [...known.keys()]) if (k.startsWith(`${job.id}/`)) known.delete(k); }),
    mistakes: guard(mistakes, []), mistake: guard(mistake, null),
    checkpoint: () => learner.checkpoint(), close: () => learner.close(), overview, route,
  };
}
