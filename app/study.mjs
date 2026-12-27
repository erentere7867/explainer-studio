// A student's study state in one place, for every screen and for the agent: where they stand, what to do next, what
// happened lately. All of it is worked out from the event log, their courses and their notes, with no model call.
import { createHash } from 'node:crypto';
import { questionText } from '../engine/shared/question.mjs';
import { formatOptions } from '../engine/shared/text.mjs';
import { DAY, dayOf, dueAt, mastery, nextSteps, standing, statusOf } from './learner.mjs';
import { KINDS, upcoming } from './memory.mjs';
import { clip } from './sqlite.mjs';

const examLabel = (e) => e.title || KINDS[e.kind] || 'Exam';

export function createStudy({ learner, memory, ideas, names, jobs, lessons }) {
  const { nameOf } = ideas, uidOf = (user) => (typeof user === 'string' ? user : user.id);

  /** `lang`: names in this language, for the student's own screens; the agent is given the English ones. */
  function look(user, tz = 0, lang = 'en') {
    const nameOf = (id) => names.shown(ideas.nameOf(id), lang), uid = uidOf(user), now = Date.now(), today = dayOf(tz, now), states = learner.states(uid), slips = learner.slips(uid), { courses, profile: { minutes, rest } } = memory.get(uid, tz);
    const plan = nextSteps({ states, slips, nameOf, today, now, minutes, rest, lessonOf: (id, course) => lessons.topic(uid, id, courses.find((c) => c.id === course)),
      courses: courses.map((c) => { const e = upcoming(c.exams, today)[0]; return { id: c.id, name: c.name, ideas: c.ideas, exam: e && { date: e.date, label: examLabel(e) } }; }) });
    const inCourses = new Map();
    for (const c of courses) for (const id of c.ideas) inCourses.set(id, [...(inCourses.get(id) || []), c.id]);
    const list = [...new Set([...inCourses.keys(), ...states.keys()])].map((id) => {
      const s = states.get(id);
      return { id, name: nameOf(id), status: statusOf(s, now), mastery: +mastery(s, now).toFixed(2), due: s?.tries ? dueAt(s) : null, right: s?.right || 0, tries: s?.tries || 0, met: Boolean(s?.met), lost: Boolean(s?.lacks), courses: inCourses.get(id) || [] };
    }).filter((x) => x.name);
    return { today, now, states, slips, courses, plan, ideas: list, nameOf };
  }

  /** How far they are on a path from zero, or null for any other course. */
  function onPath(c, states) {
    if (!ideas.path(lessons.subjectOf(c)).length) return null;
    return { steps: c.ideas.length, done: c.ideas.filter((id) => { const s = states.get(id); return s?.watched || s?.tries || s?.met; }).length };
  }

  return {
    onPath: (user, c) => onPath(c, learner.states(uidOf(user))),
    course: (user, id) => memory.course(uidOf(user), id),
    /** The past exams read for a course. */
    papers: (user, courseId) => jobs.listForUser(user).filter((j) => j.courseId === courseId && j.paper && j.status === 'ready'),
    /** How a course is examined, for questions like its own: from its past exams, its notes, and what the student told the
     *  tutor about it. null when nothing is known. `about`: the ideas asked about, whose real questions come first. */
    examined(user, courseId, about) {
      const papers = this.papers(user, courseId), told = memory.get(uidOf(user)).preferences.filter((p) => p.course === courseId).map((p) => p.text);
      if (!papers.length && !told.length) return null;
      const near = (x) => (x.ideas?.some((id) => about.includes(id)) ? 0 : 1), real = papers.flatMap((j) => j.questions).sort((a, b) => near(a) - near(b)).slice(0, 3);
      const how = [...new Set([...papers.map((j) => j.paper.how), ...told])].join(' ');
      return { key: `like:${createHash('sha256').update(JSON.stringify([papers.map((j) => j.id), told])).digest('hex').slice(0, 16)}`, how, real: real.map((x) => questionText(x) + (x.options?.length ? ` (${formatOptions(x.options)})` : '')),
        choices: papers.length ? papers.some((j) => j.questions.filter((x) => x.options?.length).length > j.questions.length / 2) : /multiple.choice|\btests?\b/i.test(how),
        formulas: jobs.listForUser(user).filter((j) => j.courseId === courseId && j.notes).flatMap((j) => j.notes.formulas).slice(0, 6) };
    },
    weakestFirst: (user, ids) => { const st = learner.states(uidOf(user)), t = Date.now(); return [...ids].filter((id) => ideas.get(id)).sort((a, b) => mastery(st.get(a), t) - mastery(st.get(b), t)); },
    /** What every screen draws from (GET /api/study). */
    overview(user, tz = 0) {
      const { plan, slips, ideas: list, today, now, courses, nameOf } = look(user, tz, memory.languageOf(uidOf(user))), done = new Map();
      // Every screen asks for this, so here the next lessons of the plan are kept ready.
      lessons.ahead(user, plan.days.flatMap((d) => d.steps).filter((s) => s.kind === 'lesson').map((s) => ({ idea: s.ideas[0], course: courses.find((c) => c.id === s.course) })));
      for (const e of learner.events(uidOf(user))) {
        if (e.at < now - DAY || !e.idea || !['watched', 'answer'].includes(e.kind) || dayOf(tz, e.at) !== today) continue;
        const key = `${e.kind} ${e.idea}`, d = done.get(key) || { kind: e.kind, name: nameOf(e.idea), n: 0, right: 0 };
        if (!d.name) continue; // no longer in the library
        d.n++; if (e.o >= 0.6) d.right++;
        done.set(key, d);
      }
      return { done: [...done.values()], streak: learner.streak(uidOf(user), tz), studied: [...learner.daysOf(uidOf(user), tz)].sort().slice(-7), ideas: list, days: plan.days, left: plan.left.map((x) => ({ ...x, name: nameOf(x.idea) })), ready: plan.ready, slips: slips.map((s) => ({ ...s, name: nameOf(s.idea) })) };
    },
    /** Today and the days ahead in words, for the agent. */
    nextInWords(user, tz = 0) {
      const { plan, courses, today, states } = look(user, tz), day = (d) => (d.date === today ? 'Today' : d.date);
      return [...courses.filter((c) => plan.ready[c.id] != null).map((c) => { const e = upcoming(c.exams, today)[0], path = onPath(c, states); return `${c.name}: ${path ? `${path.done} of ${path.steps} steps done` : `${plan.ready[c.id]}% ready`}${e ? `, ${examLabel(e).toLowerCase()} on ${e.date} (${Math.round((Date.parse(e.date) - Date.parse(today)) / DAY)} days)` : ''}.`; }),
        ...courses.filter((c) => !c.ideas.length).map((c) => { const e = upcoming(c.exams, today)[0]; return `${c.name} [${c.id}]${e ? ` (${examLabel(e).toLowerCase()} on ${e.date})` : ''} does not say what it covers, so nothing is planned for it. Fill it in now with course (covers: what it usually covers, in teaching order), and tell them what you assumed.`; }),
        ...plan.days.filter((d) => d.steps.length).slice(0, 7).map((d) => `${day(d)} (${d.minutes} min): ${d.steps.map((s) => `${s.title} [${s.kind}${s.ideas.length === 1 ? ` ${s.ideas[0]}` : ''}] (${s.why})`).join('; ')}.`),
        plan.left.length ? `Does not fit before the exam, left out on purpose: ${plan.left.slice(0, 8).map((x) => nameOf(x.idea)).join(', ')}.` : ''].filter(Boolean).join('\n') || 'Nothing is planned: there is no course yet and nothing was practised. Ask what they are studying and when its exam is, and set it up.';
    },
    /** Says which topics of a course their class has covered: these, and no others; and, when given, which they do not understand. */
    met(user, course, covered, lost = null) {
      const uid = uidOf(user), states = learner.states(uid), on = course.ideas.filter((id) => covered.includes(id) && !states.get(id)?.met), off = course.ideas.filter((id) => !covered.includes(id) && states.get(id)?.met);
      if (on.length) learner.record(uid, { kind: 'met', ideas: on, on: true });
      if (off.length) learner.record(uid, { kind: 'met', ideas: off, on: false });
      for (const id of lost ? course.ideas : []) if (lost.includes(id) !== Boolean(states.get(id)?.lacks)) learner.record(uid, { kind: 'says', ideas: [id], o: lost.includes(id) ? 0 : 1 });
    },
    /** How ready each course is, in percent (nothing for one that does not say what it covers). */
    ready: (user, tz = 0) => look(user, tz).plan.ready,
    standing: (user) => { const uid = uidOf(user); return standing({ states: learner.states(uid), slips: learner.slips(uid), nameOf }); },
    /** The last days, one line per thing that happened: the agent's diary, written by code. */
    diary(user, tz = 0, days = 3) {
      const uid = uidOf(user), from = Date.now() - days * DAY, lines = new Map();
      for (const e of learner.events(uid)) {
        if (e.at < from || !e.idea || (e.kind === 'met' && !e.on)) continue;
        const day = dayOf(tz, e.at), name = nameOf(e.idea), key = `${day}|${e.kind}|${name}`, l = lines.get(key) || { day, kind: e.kind, name, n: 0, right: 0, says: new Set() };
        l.n++; if (e.o >= 0.6) l.right++; if (e.says) l.says.add(e.says);
        lines.set(key, l);
      }
      const word = { watched: () => 'watched the lesson on', answer: (l) => `${l.right} of ${l.n} right on`, work: (l) => `${l.right} of ${l.n} pieces of handwritten work right on`, stuck: () => 'got stuck in the lesson on', says: () => 'said what they know of', met: () => 'said their class has covered', level: () => 'said where to start with' };
      return [...lines.values()].slice(-14).map((l) => `${l.day}: ${word[l.kind]?.(l) || l.kind} ${l.name}${l.says.size ? ` (${clip([...l.says].join('; '), 120, true)})` : ''}`).join('\n');
    },
  };
}
