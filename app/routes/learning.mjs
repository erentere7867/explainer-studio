// Learning: where a student shows what they know, what the app does with it, and the daily review. The server calls
// in with one line at each point (all the logic is here and in app/learner.mjs):
//   watched(job, part, lesson)          the resume route: a lesson opened, or watched to the end (its ideas scheduled)
//   tutorTurn(job, part, ctx, turn)     "I didn't understand here", a circled question, work checked (ticks, crosses)
//   quizAnswer(job, part, ctx, q, r, done)   a practice answer, counted once its question is done
//   changed(job, part, ctx, kind, bi)   "another way" or "slower" on a board
//   profile(job, part)                  the learner profile (≤120 tokens) for the tutor's turn and the lesson writer
//   route(req, res, url, activeUser)    GET /api/review, POST /api/review/round, POST /api/review/answer,
//                                       GET /api/learning/concepts/:name
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { dollars } from '../../engine/ai/prices.mjs';
import { answerText, checkReply, drawFromBank, makeRound, publicQuestion, questionValues } from '../../engine/ai/quiz.mjs';
import { vetEvents } from '../../engine/ai/tutor.mjs';
import { readJson, send } from '../http.mjs';
import { DAY, boardConcepts, confidence, lessonConcepts, mastery, normalizeConcept, openLearner, statusOf } from '../learner.mjs';

/** A round: up to three lessons and four questions; a lesson's questions are written two at a time and, written ahead,
 * keep for three days. */
const ROUND = { lessons: 3, questions: 4, perLesson: 2, keep: 3 * DAY };

/** Right first time 1, right at the second try 0.6, not right 0 (learner.mjs SIGNALS). */
const outcome = (correct, tries) => (correct ? (tries > 1 ? 0.6 : 1) : 0);

const jobValues = (jobs) => {
  if (!jobs) return [];
  if (jobs instanceof Map) return [...jobs.values()];
  if (Array.isArray(jobs)) return jobs;
  if (typeof jobs[Symbol.iterator] === 'function') return [...jobs];
  return [];
};

/** data: the app's data folder; user: whose learning this is; jobs: the server's uploads; context(job, part): a
 * lesson's { plan, solved } (null until its plan is written); llm: the model that writes review questions. */
export function createLearning({ data, user, jobs, context, llm, log = console.log, db = null, resolveUser = null }) {
  const learner = openLearner(db?.db || join(data, 'app.sqlite'));
  const known = new Map(); // "job/part" -> the lesson's concepts, read once its plan is there
  const firstMistake = new Map(); // a quiz question's diagnosed mistake, kept until the question is done

  const getJob = (id) => (typeof jobs?.get === 'function' ? jobs.get(id) : jobValues(jobs).find((j) => j?.id === id)) || null;
  const jobsForUser = (uid) => {
    const all = jobValues(jobs);
    if (!uid || uid === user) return all.filter((j) => !j.userId || j.userId === uid);
    return all.filter((j) => j.userId === uid);
  };
  const uidOf = (req, userArg) => {
    if (userArg) return typeof userArg === 'string' ? userArg : userArg.id || user;
    if (typeof resolveUser === 'function' && req) {
      const u = resolveUser(req);
      if (u) return typeof u === 'string' ? u : u.id || user;
    }
    return user;
  };
  const jobUid = (job) => job?.userId || user;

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
  const signal = (job, part, kind, concepts, extra = {}) => (
    concepts.length ? learner.record(jobUid(job), { kind, job: job.id, part, concepts, ...extra }) : null
  );
  /** "board 5 "Moles of NaOH" at 4:12" (the tutor's `where`) -> 4. */
  const boardOf = (where) => Number(/^board (\d+)/.exec(where || '')?.[1]) - 1;

  // ── the review ──────────────────────────────────────────────────────────────────────────────────────────────
  /** The lessons that taught a concept and are still in the library, newest first. */
  function lessonsOf(uid, concept, sourcesMap = null) {
    const srcs = sourcesMap ? (sourcesMap.get(normalizeConcept(concept)) || []) : learner.sources(uid, concept);
    return srcs.map(({ job: id, part }) => {
      const j = getJob(id), l = j?.lessons?.[part];
      if (!l) return null;
      const q = j.questions?.find((x) => x.id === l.qid);
      return { job: id, part, qid: l.qid, explanation: l.explanation, title: (q?.text || j.title || j.name || '').split('\n')[0].slice(0, 90) };
    }).filter(Boolean).slice(0, 3);
  }
  /** What a round asks about: concepts due by t + horizon (soonest, then weakest, first), or for practice when nothing
   * is due the weakest; each with the newest lesson that taught it and still has its plan. */
  function pick(uid, t, horizon, practice = false) {
    const rows = learner.states(uid);
    let list = rows.filter((s) => s.due && s.due <= t + horizon).sort((a, b) => a.due - b.due || mastery(a, t) - mastery(b, t));
    if (practice && !list.length) list = rows.filter((s) => statusOf(s, t) !== 'new').sort((a, b) => mastery(a, t) - mastery(b, t));
    const lessonOf = (concept) => learner.sources(uid, concept).map(({ job, part }) => ({ job: getJob(job), part }))
      .find(({ job, part }) => job?.lessons?.[part] && context(job, part));
    return list.map((s) => ({ concept: s.concept, p: mastery(s, t), ...lessonOf(s.concept) })).filter((c) => c.job);
  }
  /** The lessons a round asks about (at most three): those of the concepts `pick` finds, each with its concepts there
   * and the weakest one's mastery. */
  function lessonsDue(uid, t, horizon, practice = false) {
    const lessons = new Map();
    for (const c of pick(uid, t, horizon, practice)) {
      const key = `${c.job.id}/${c.part}`;
      if (!lessons.has(key) && lessons.size === ROUND.lessons) continue;
      const l = lessons.get(key) || { key, job: c.job, part: c.part, concepts: [], p: 1 };
      l.concepts.push(c.concept);
      l.p = Math.min(l.p, c.p);
      lessons.set(key, l);
    }
    return [...lessons.values()];
  }
  /** Finds lessons matching targeted concepts or a mistake category. */
  function targetedLessons(uid, { focus, mistakeCategory } = {}) {
    const targetConcepts = new Set();
    const list = Array.isArray(focus) ? focus : (focus ? [focus] : []);
    for (const c of list) {
      const nc = normalizeConcept(c);
      if (nc) targetConcepts.add(nc);
    }
    if (mistakeCategory) {
      const needle = String(mistakeCategory).trim().toLowerCase();
      for (const item of learner.mistakeRadar(uid, 20)) {
        if (item.category.toLowerCase() === needle) {
          for (const c of item.concepts || []) targetConcepts.add(normalizeConcept(c));
        }
      }
    }
    if (!targetConcepts.size) return [];
    const stateMap = new Map(learner.states(uid).map((s) => [s.concept, s]));
    const lessons = new Map();
    const t = Date.now();
    const found = [];
    for (const concept of targetConcepts) {
      const st = stateMap.get(concept);
      const p = st ? mastery(st, t) : 0.5;
      let matched = learner.sources(uid, concept)
        .map(({ job, part }) => ({ job: getJob(job), part }))
        .filter(({ job, part }) => job?.lessons?.[part] && context(job, part));
      if (!matched.length) {
        for (const j of jobsForUser(uid)) {
          for (const [part, l] of Object.entries(j.lessons || {})) {
            if (!context(j, part)) continue;
            if (conceptsOf(j, part).includes(concept)) matched.push({ job: j, part });
          }
        }
      }
      found.push({ concept, p, matched });
    }
    const add = (concept, p, { job, part }) => {
      const key = `${job.id}/${part}`;
      if (!lessons.has(key) && lessons.size >= ROUND.lessons) return;
      const entry = lessons.get(key) || { key, job, part, concepts: [], p: 1 };
      if (!entry.concepts.includes(concept)) entry.concepts.push(concept);
      entry.p = Math.min(entry.p, p);
      lessons.set(key, entry);
    };
    // Every idea gets one lesson (one already chosen, when it teaches the idea) before any idea gets a second.
    for (const { concept, p, matched } of found) {
      const m = matched.find(({ job, part }) => lessons.has(`${job.id}/${part}`)) || matched[0];
      if (m) add(concept, p, m);
    }
    for (const { concept, p, matched } of found) for (const m of matched) add(concept, p, m);
    return [...lessons.values()];
  }

  const writing = new Map(); // `${uid}:${lesson}` -> its question set being written
  async function questionsFromBank(uid, l, level, asked) {
    const banked = await drawFromBank(db, { userId: uid, jobId: l.job.id, part: l.part, sourceKey: l.key, concepts: l.concepts, level, n: ROUND.perLesson, min: 1, asked, limit: 8 });
    return banked && {
      id: randomBytes(5).toString('hex'), at: Date.now(), concepts: l.concepts, fromBank: true,
      questions: banked.questions.map((q) => ({ ...q, concepts: l.concepts, job: l.job.id, part: l.part })),
    };
  }

  /** A lesson's next review questions: written ahead and kept, instantiated from question bank, or written now. */
  function questionsFor(uid, l, { targeted = false } = {}) {
    if (!targeted) {
      const ready = learner.readyRound(uid, l.key, Date.now() - ROUND.keep);
      if (ready) return Promise.resolve(ready);
    }
    const wKey = `${uid}:${l.key}`;
    if (writing.has(wKey)) return writing.get(wKey);
    const made = (async () => {
      const level = l.p < 0.4 ? 1 : l.p < 0.7 ? 2 : 3;
      const asked = learner.asked(uid).filter((x) => x.job === l.job.id && x.part === l.part).map((x) => x.text).slice(0, 8);
      const banked = await questionsFromBank(uid, l, level, asked).catch(() => null);
      if (banked) return banked;
      const { plan, solved } = context(l.job, l.part);
      const r = await makeRound({ plan, solved, llm, level, n: ROUND.perLesson, asked, focus: l.concepts, stage: 'review', log });
      if (!r.questions.length) throw new Error(`no review question for ${l.key} passed the check`);
      for (const tpl of r.templates || []) db?.putQuestionTemplate?.({ sourceKey: l.key, concepts: l.concepts, level, kind: tpl.kind || 'mc', template: tpl });
      db?.recordUsage?.({ userId: uid, kind: 'review', jobId: l.job.id, part: l.part, model: llm, usage: r.usage, fromCache: 0, ms: r.ms || 0 });
      const set = { id: randomBytes(5).toString('hex'), at: Date.now(), concepts: l.concepts, usage: { ...r.usage, ms: r.ms },
        questions: r.questions.map((q) => ({ ...q, concepts: l.concepts, job: l.job.id, part: l.part })) };
      if (!targeted) learner.saveRound(uid, set, 'ready', l.key);
      const u = set.usage;
      log(`review questions for ${l.key} (${l.concepts.join(', ')}): ${set.questions.length} kept, ${r.mistakes} of ${r.proposed} computed mistakes kept; ` +
        `${u.input ?? '?'} in (${u.cached ?? 0} cached), ${u.output ?? '?'} out, ${u.thinking ?? 0} thinking, ${(u.ms / 1000).toFixed(1)} s, ${dollars(u.cost)}`);
      return set;
    })().finally(() => writing.delete(wKey));
    writing.set(wKey, made);
    return made;
  }
  /** Writes ahead the questions of every lesson due within a day that has none ready (after a lesson is finished,
   * or after a review round completes — never on GET /api/review). */
  function prepare(uid) {
    for (const l of lessonsDue(uid, Date.now(), DAY)) questionsFor(uid, l).catch((e) => log(`review: ${e.message}`));
  }
  /** A round: each due (or targeted) lesson's questions, up to four in all. */
  async function makeReview(uid, { practice = false, focus = null, mistakeCategory = null } = {}) {
    const targeted = Boolean((Array.isArray(focus) ? focus.length : focus) || mistakeCategory);
    const lessons = targeted
      ? targetedLessons(uid, { focus, mistakeCategory })
      : lessonsDue(uid, Date.now(), 0, practice);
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
    const t = Date.now();
    const two = (x) => Math.round(x * 100) / 100;
    const allStates = learner.states(uid);
    const sourcesMap = learner.allSources(uid);
    const concepts = allStates.map((s) => ({
      concept: s.concept,
      mastery: two(mastery(s, t)),
      confidence: two(confidence(s, t)),
      status: statusOf(s, t),
      due: s.due ?? null,
      lessons: lessonsOf(uid, s.concept, sourcesMap),
      jobs: [...new Set((sourcesMap.get(normalizeConcept(s.concept)) || []).map((x) => x.job))], // every upload that taught it (lessons holds the newest three)
    }));
    const due = concepts.filter((c) => c.due && c.due <= t && c.lessons.length).sort((a, b) => a.due - b.due);
    const later = concepts.filter((c) => c.due > t && c.lessons.length).map((c) => c.due);
    const counts = { due: due.length, concepts: concepts.length };
    for (const s of ['secure', 'learning', 'shaky', 'new']) counts[s] = concepts.filter((c) => c.status === s).length;
    const userJobs = jobsForUser(uid);
    const readiness = concepts.length ? learner.examReadiness(uid, userJobs, t, { states: allStates, sourcesMap }) : null;
    const mistakeRadar = learner.mistakeRadar(uid, 5, { states: allStates });
    const recommendedNext = learner.recommendedNext(uid, userJobs, t, { states: allStates, sourcesMap, radar: mistakeRadar });
    return { due, next: later.length ? Math.min(...later) : null, streak: learner.streak(uid, { t, tz }), counts, concepts,
      readiness, mistakeRadar, recommendedNext };
  }

  async function route(req, res, url, userArg = null) {
    const p = url.pathname;
    const uid = uidOf(req, userArg);
    if (p === '/api/review' && req.method === 'GET') {
      const tz = Math.max(-840, Math.min(840, Number(url.searchParams.get('tz')) || 0));
      return send(res, 200, overview(tz, uid));
    }
    if (p === '/api/review/round' && req.method === 'POST') {
      const body = await readJson(req);
      let round;
      try {
        round = await makeReview(uid, { practice: !!body.practice, focus: body.focus || null, mistakeCategory: body.mistakeCategory || null });
      } catch (e) {
        log(`review: ${e.message}`);
        return send(res, 502, { error: 'The review could not be made just now. Try again.' });
      }
      if (!round) return send(res, 404, { error: 'Nothing to review yet: finish a lesson first.' });
      learner.saveRound(uid, round, 'served');
      return send(res, 200, {
        round: round.id,
        concepts: round.concepts,
        ...(round.fromBank && { fromBank: true }),
        questions: round.questions.map((q) => ({ ...publicQuestion(q), concepts: q.concepts })),
      });
    }
    if (p === '/api/review/answer' && req.method === 'POST') {
      const body = await readJson(req);
      const round = learner.round(uid, body.round), q = round?.questions.find((x) => x.id === body.id);
      if (!q) return send(res, 404, { error: 'no such question' });
      if (q.final) return send(res, 200, q.final); // answered already: the same answer again
      const reveal = !!body.reveal;
      if (!reveal) q.tries = (q.tries || 0) + 1;
      const result = reveal ? { correct: false } : checkReply(q, String(body.reply || '').slice(0, 60));
      if (result.mistake) q.mistake = result.mistake.says; // kept for the profile, even when the second try is right
      const done = result.correct || reveal || q.tries >= 2;
      const reply = { correct: result.correct, why: result.why || null, mistake: result.mistake?.says || null, done };
      if (done) {
        const moved = learner.record(uid, { kind: 'review', job: q.job, part: q.part, concepts: q.concepts, o: outcome(result.correct, q.tries),
          ref: `${round.id}/${q.id}`, data: { correct: result.correct, tries: q.tries || 0, mistake: q.mistake } }) || [];
        Object.assign(reply, { answer: answerText(q), explain: vetEvents([{ type: 'text', text: q.explain }], { scope: {}, values: questionValues(q) }), mastery: moved });
        q.final = reply;
      }
      learner.saveRound(uid, round, 'served');
      if (round.questions.every((x) => x.final)) prepare(uid);
      return send(res, 200, reply);
    }
    const cd = /^\/api\/learning\/concepts\/(.+)$/.exec(p);
    if (cd && req.method === 'GET') {
      const name = decodeURIComponent(cd[1]);
      return send(res, 200, learner.conceptDetail(uid, name, jobsForUser(uid)));
    }
    return send(res, 404, { error: 'not found' });
  }

  // The hooks never fail the route they sit in: what the learner model could not take is logged.
  const guard = (f, fallback = undefined) => (...a) => { try { return f(...a); } catch (e) { log(`learning: ${e.message}`); return fallback; } };
  return {
    watched: guard((job, part, lesson) => {
      const uid = jobUid(job);
      const r = lesson?.resume, kind = r?.done ? 'finished' : 'seen', ref = `${job.id}/${part}`;
      if (!r || learner.had(uid, kind, ref)) return; // posted every few seconds while a lesson plays
      if (signal(job, part, kind, conceptsOf(job, part), { ref }) && kind === 'finished') prepare(uid);
    }),
    tutorTurn: guard((job, part, ctx, { intent, where, shown = [] }) => {
      if (!intent) return; // a question in words says little about what the student can do
      const concepts = boardConcepts(ctx.plan, boardOf(where), conceptsOf(job, part, ctx));
      if (intent !== 'check') return void signal(job, part, intent, concepts, { data: { where } });
      const verdict = shown.find((e) => e.type === 'tag' && e.name === 'verdict');
      if (verdict) {
        const status = verdict.attrs?.status;
        const o = status === 'right' ? 1 : status === 'partial' ? 0.5 : status === 'wrong' ? 0 : null;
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
    profile: guard((job, part) => learner.learnerProfile(jobUid(job), conceptsOf(job, part)), ''),
    readinessFor: guard((uid, scopeJob) => {
      const st = learner.states(uid);
      return st.length ? learner.examReadiness(uid, jobsForUser(uid), Date.now(), { scopeJob: scopeJob || null, states: st }) : null;
    }, null),
    purgeJob: guard((job) => {
      if (!job?.id) return;
      learner.purgeJob(jobUid(job), job.id);
      for (const k of [...known.keys()]) if (k.startsWith(`${job.id}/`)) known.delete(k);
    }),
    checkpoint: () => learner.checkpoint(),
    close: () => learner.close(),
    overview, route,
  };
}
