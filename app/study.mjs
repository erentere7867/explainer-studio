// A student's study state in one place, for every screen and for the agent: where they stand, what to do next, what
// happened lately. All of it is worked out from the event log, their courses and their notes, with no model call.
import { DAY, dayOf, dueAt, mastery, nextSteps, standing, statusOf } from './learner.mjs';
import { KINDS, upcoming } from './memory.mjs';
import { clip } from './sqlite.mjs';

const FROM_ZERO = /\b(?:from (?:zero|scratch|the (?:start|beginning))|no (?:background|prior|experience)|beginner|(?:does|do)(?:n'?t| not) know|never (?:learn|seen|stud|met|done)\w*|new to|only have)\b/i;
const examLabel = (e) => e.title || KINDS[e.kind] || 'Exam';

export function createStudy({ learner, memory, ideas, jobs }) {
  const { nameOf, needsOf } = ideas, uidOf = (user) => (typeof user === 'string' ? user : user.id);

  /** How a lesson on this idea should start for this student: from zero, from the basics, or straight at the hard part. */
  function levelFor(uid, idea) {
    const states = learner.states(uid), s = states.get(idea), t = Date.now();
    if (s && s.right >= 2 && s.know >= 0.7) return 'solid';
    const missing = needsOf(idea).filter((n) => !states.has(n) || ['new', 'weak'].includes(statusOf(states.get(n), t)));
    if (s?.lacks || needsOf(idea).some((n) => states.get(n)?.lacks)) return 'zero';
    return missing.length && memory.get(uid).preferences.some((p) => FROM_ZERO.test(p.text)) ? 'zero' : 'basics';
  }

  const lessonOf = (user, idea) => {
    for (const j of jobs.listForUser(user)) for (const [part, l] of Object.entries(j.lessons || {})) if (l.ideas?.[0] === idea && l.status === 'done') return { job: j.id, part };
    return null;
  };

  function look(user, tz = 0) {
    const uid = uidOf(user), now = Date.now(), today = dayOf(tz, now), states = learner.states(uid), slips = learner.slips(uid), { courses } = memory.get(uid, tz);
    const plan = nextSteps({ states, slips, nameOf, needsOf, today, now, lessonOf: (id) => lessonOf(user, id),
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
    weakestFirst: (user, ids) => { const st = learner.states(uidOf(user)), t = Date.now(); return [...ids].filter((id) => ideas.get(id)).sort((a, b) => mastery(st.get(a), t) - mastery(st.get(b), t)); },
    /** What every screen draws from (GET /api/study). */
    overview(user, tz = 0) {
      const { plan, slips, ideas: list } = look(user, tz);
      return { streak: learner.streak(uidOf(user), tz), ideas: list, days: plan.days, left: plan.left.map((x) => ({ ...x, name: nameOf(x.idea) })), ready: plan.ready, slips: slips.map((s) => ({ ...s, name: nameOf(s.idea) })) };
    },
    /** Today and the days ahead in words, for the agent. */
    nextInWords(user, tz = 0) {
      const { plan, courses, today } = look(user, tz), day = (d) => (d.date === today ? 'Today' : d.date);
      return [...courses.filter((c) => plan.ready[c.id] != null).map((c) => { const e = upcoming(c.exams, today)[0]; return `${c.name}: ${plan.ready[c.id]}% ready${e ? `, ${examLabel(e).toLowerCase()} on ${e.date} (${Math.round((Date.parse(e.date) - Date.parse(today)) / DAY)} days)` : ''}.`; }),
        ...plan.days.filter((d) => d.steps.length).slice(0, 7).map((d) => `${day(d)} (${d.minutes} min): ${d.steps.map((s) => `${s.title} [${s.kind}${s.ideas.length === 1 ? ` ${s.ideas[0]}` : ''}] (${s.why})`).join('; ')}.`),
        plan.left.length ? `Does not fit before the exam, left out on purpose: ${plan.left.slice(0, 8).map((x) => nameOf(x.idea)).join(', ')}.` : ''].filter(Boolean).join('\n') || 'Nothing planned: no course says what it covers yet, and nothing was practised.';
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
      const word = { watched: () => 'watched the lesson on', answer: (l) => `${l.right} of ${l.n} right on`, work: (l) => `${l.right} of ${l.n} pieces of handwritten work right on`, stuck: () => 'got stuck in the lesson on', says: () => 'said what they know of' };
      return [...lines.values()].slice(-14).map((l) => `${l.day}: ${word[l.kind]?.(l) || l.kind} ${l.name}${l.says.size ? ` (${clip([...l.says].join('; '), 120, true)})` : ''}`).join('\n');
    },
  };
}
