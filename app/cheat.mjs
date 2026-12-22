// Cheat sheets: what a course (or one upload) comes down to, idea by idea, from the student's own lessons, slides and slips.
// Only general formulas are kept; the numbers of one worked problem are not something to learn.
import { LETTERS, unmarked } from '../engine/shared/text.mjs';
import { readable } from './state.mjs';

/** A rule rather than a calculation: an equation between symbols, with no measured number, no single number for a result and none still to fill in; a line that only checks units is not one. */
export const isRule = (s) => /=|\\(?:propto|approx|le|ge)\b/.test(s) && !/\{\{|\d{2,}|\d[.,]\d|\\times\s*10|=\s*[-−]?[1-9](?=\\ |\s*(?:\$|\)|$))/.test(s) && (s.replace(/\\(?:text|mathrm|operatorname)\s*\{[^}]*\}/g, '').replace(/\\[a-z]+/gi, 'x').match(/[a-z]/gi) || []).length >= 2;

function rulesOf(plan) {
  const out = [];
  for (const b of plan?.boards || []) for (const beat of b.beats || []) for (const x of beat.show || []) {
    if (x.type === 'math' && isRule(unmarked(x.tex))) out.push(`$${unmarked(x.tex)}$`);
    else if (x.type === 'box' && x.kind === 'rule' && isRule(unmarked(x.text))) out.push(unmarked(x.text));
  }
  return [...new Set(out)].slice(0, 4);
}

export function cheatSheet(user, { jobs, study, ideas, course = null, job = null, tz = 0 }) {
  // What is filed under the course, and any lesson on something it covers.
  const mine = job ? [job] : jobs.listForUser(user).filter((j) => j.courseId === course.id || Object.values(j.lessons || {}).some((l) => course.ideas.includes(l.ideas?.[0]))), o = study.overview(user, tz), by = new Map(), constants = new Set(), traps = new Set(), loose = new Set(), questions = [];
  const entry = (id) => by.get(id) || by.set(id, { id, name: ideas.nameOf(id), key: '', formulas: [], lesson: null }).get(id);
  for (const id of course?.ideas || []) entry(id);
  for (const j of mine) {
    for (const c of String(j.constants || '').split(/\n|;\s*/).map((x) => x.trim()).filter(Boolean)) constants.add(c);
    for (const f of j.notes?.formulas || []) loose.add(f);
    for (const t of j.notes?.traps || []) traps.add(t);
    for (const q of j.questions || []) {
      const [part, l] = Object.entries(j.lessons || {}).find(([, x]) => x.qid === q.id && x.status === 'done') || [], ctx = part && jobs.lessonContext(j, part);
      if (!ctx) { if (q.ideas?.[0]) entry(q.ideas[0]); continue; }
      const trap = readable(ctx.solved?.trap), key = unmarked(ctx.plan.key_sentence), id = l.ideas?.[0], rules = rulesOf(ctx.plan);
      if (trap) traps.add(unmarked(trap));
      if (id) { const e = entry(id); if (!e.key || q.teach) Object.assign(e, { key, lesson: { job: j.id, part } }); e.formulas = [...new Set([...e.formulas, ...rules])].slice(0, 5); }
      if (!q.teach) questions.push({ qid: q.id, job: j.id, part, number: q.number, text: q.text, key, option: ctx.verified?.option || '', answer: ctx.plan.answer?.text || (ctx.verified?.option && q.options?.[LETTERS.indexOf(ctx.verified.option)]) || '' });
    }
  }
  const standing = new Map(o.ideas.map((x) => [x.id, x]));
  return { title: course?.name || job.title || job.name || 'Cheat sheet', subject: job?.subject || '', exam: course?.exam || '', ready: course ? o.ready[course.id] ?? null : null,
    ideas: [...by.values()].map((e) => ({ ...e, status: standing.get(e.id)?.status || 'new', slips: o.slips.filter((s) => s.idea === e.id).map((s) => s.says) })),
    formulas: [...loose].slice(0, 30), constants: [...constants].slice(0, 24), traps: [...traps].slice(0, 12), questions };
}
