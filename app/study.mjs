// A student's study state in one place, for every screen and for the agent: where they stand, what to do next, what
// happened lately. All of it is worked out from the event log, their courses and their notes, with no model call.
import { createHash } from 'node:crypto';
import { questionText } from '../engine/shared/question.mjs';
import { formatOptions } from '../engine/shared/text.mjs';
import { DAY, dayOf, dueAt, mastery, nextSteps, standing, statusOf } from './learner.mjs';
import { KINDS, upcoming } from './memory.mjs';
import { clip } from './sqlite.mjs';

const FROM_ZERO = /\b(?:from (?:zero|scratch|the (?:start|beginning))|no (?:background|prior|experience)|beginner|(?:does|do)(?:n'?t| not) know|never (?:learn|seen|stud|met|done)\w*|new to|only have)\b/i;
const examLabel = (e) => e.title || KINDS[e.kind] || 'Exam';

export function createStudy({ learner, memory, ideas, jobs }) {
  const { nameOf, needsOf } = ideas, uidOf = (user) => (typeof user === 'string' ? user : user.id);

  /** Where a lesson on this idea should start for this student (from zero, from the basics, or straight at the hard part), and
   *  whether something they did or said shows it (`sure`): their answers on it, what they said, then what it builds on. */
  function levelFor(uid, idea) {
    const states = learner.states(uid), s = states.get(idea), t = Date.now(), needs = needsOf(idea).map((n) => states.get(n)), sure = (level) => ({ level, sure: true });
    if (s?.know >= 0.7 && (s.right >= 2 || !s.tries)) return sure('solid');
    if (s?.tries >= 2 && s.know < 0.4) return sure('zero');
    if (s?.level) return sure(s.level);
    if (s?.lacks || needs.some((n) => n?.lacks)) return sure('zero');
    if (s?.tries || s?.watched) return sure('basics');
    if (needs.length && needs.every((n) => ['learning', 'fading', 'secure'].includes(statusOf(n, t)))) return sure('basics');
    if (needs.some((n) => statusOf(n, t) === 'weak') || memory.get(uid).preferences.some((p) => FROM_ZERO.test(p.text))) return sure('zero');
    return { level: 'zero', sure: false };
  }

  const lessonOf = (user, idea) => {
    for (const j of jobs.listForUser(user)) for (const [part, l] of Object.entries(j.lessons || {})) if (l.ideas?.[0] === idea && l.status === 'done') return { job: j.id, part };
    return null;
  };

  function look(user, tz = 0) {
    const uid = uidOf(user), now = Date.now(), today = dayOf(tz, now), states = learner.states(uid), slips = learner.slips(uid), { courses, profile: { minutes, rest } } = memory.get(uid, tz);
    const plan = nextSteps({ states, slips, nameOf, today, now, minutes, rest, lessonOf: (id) => lessonOf(user, id),
      courses: courses.map((c) => { const e = upcoming(c.exams, today)[0]; return { id: c.id, name: c.name, ideas: c.ideas, exam: e && { date: e.date, label: examLabel(e) } }; }) });
    const inCourses = new Map();
    for (const c of courses) for (const id of c.ideas) inCourses.set(id, [...(inCourses.get(id) || []), c.id]);
    const list = [...new Set([...inCourses.keys(), ...states.keys()])].map((id) => {
      const s = states.get(id);
      return { id, name: nameOf(id), status: statusOf(s, now), mastery: +mastery(s, now).toFixed(2), due: s?.tries ? dueAt(s) : null, right: s?.right || 0, tries: s?.tries || 0, courses: inCourses.get(id) || [] };
    }).filter((x) => x.name);
    return { today, now, states, slips, courses, plan, ideas: list };
  }

  return {
    levelFor, lessonOf,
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
      const { plan, slips, ideas: list, today } = look(user, tz), done = new Map();
      for (const e of learner.events(uidOf(user))) {
        if (!e.idea || !['watched', 'answer'].includes(e.kind) || dayOf(tz, e.at) !== today) continue;
        const key = `${e.kind} ${e.idea}`, d = done.get(key) || { kind: e.kind, name: nameOf(e.idea), n: 0, right: 0 };
        d.n++; if (e.o >= 0.6) d.right++;
        done.set(key, d);
      }
      return { done: [...done.values()], streak: learner.streak(uidOf(user), tz), ideas: list, days: plan.days, left: plan.left.map((x) => ({ ...x, name: nameOf(x.idea) })), ready: plan.ready, slips: slips.map((s) => ({ ...s, name: nameOf(s.idea) })) };
    },
    /** Today and the days ahead in words, for the agent. */
    nextInWords(user, tz = 0) {
      const { plan, courses, today } = look(user, tz), day = (d) => (d.date === today ? 'Today' : d.date);
      return [...courses.filter((c) => plan.ready[c.id] != null).map((c) => { const e = upcoming(c.exams, today)[0]; return `${c.name}: ${plan.ready[c.id]}% ready${e ? `, ${examLabel(e).toLowerCase()} on ${e.date} (${Math.round((Date.parse(e.date) - Date.parse(today)) / DAY)} days)` : ''}.`; }),
        ...courses.filter((c) => !c.ideas.length).map((c) => { const e = upcoming(c.exams, today)[0]; return `${c.name} [${c.id}]${e ? ` (${examLabel(e).toLowerCase()} on ${e.date})` : ''} does not say what it covers, so nothing is planned for it. Fill it in now with course (covers: what it usually covers, in teaching order), and tell them what you assumed.`; }),
        ...plan.days.filter((d) => d.steps.length).slice(0, 7).map((d) => `${day(d)} (${d.minutes} min): ${d.steps.map((s) => `${s.title} [${s.kind}${s.ideas.length === 1 ? ` ${s.ideas[0]}` : ''}] (${s.why})`).join('; ')}.`),
        plan.left.length ? `Does not fit before the exam, left out on purpose: ${plan.left.slice(0, 8).map((x) => nameOf(x.idea)).join(', ')}.` : ''].filter(Boolean).join('\n') || 'Nothing is planned: there is no course yet and nothing was practised. Ask what they are studying and when its exam is, and set it up.';
    },
    /** How ready each course is, in percent (nothing for one that does not say what it covers). */
    ready: (user, tz = 0) => look(user, tz).plan.ready,
    standing: (user) => { const uid = uidOf(user); return standing({ states: learner.states(uid), slips: learner.slips(uid), nameOf }); },
    /** The last days, one line per thing that happened: the agent's diary, written by code. */
    diary(user, tz = 0, days = 3) {
      const uid = uidOf(user), from = Date.now() - days * DAY, lines = new Map();
      for (const e of learner.events(uid)) {
        if (e.at < from || !e.idea) continue;
        const day = dayOf(tz, e.at), name = nameOf(e.idea), key = `${day}|${e.kind}|${name}`, l = lines.get(key) || { day, kind: e.kind, name, n: 0, right: 0, says: new Set() };
        l.n++; if (e.o >= 0.6) l.right++; if (e.says) l.says.add(e.says);
        lines.set(key, l);
      }
      const word = { watched: () => 'watched the lesson on', answer: (l) => `${l.right} of ${l.n} right on`, work: (l) => `${l.right} of ${l.n} pieces of handwritten work right on`, stuck: () => 'got stuck in the lesson on', says: () => 'said what they know of', level: () => 'said where to start with' };
      return [...lines.values()].slice(-14).map((l) => `${l.day}: ${word[l.kind]?.(l) || l.kind} ${l.name}${l.says.size ? ` (${clip([...l.says].join('; '), 120, true)})` : ''}`).join('\n');
    },
  };
}
