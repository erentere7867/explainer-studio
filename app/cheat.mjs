// The cheat sheet of a course or an upload: what its lessons come down to, and the formulas and traps of the student's own material.
export function cheatSheet(user, { jobs, study, ideas, lessons, course = null, job = null, tz = 0 }) {
  const mine = job ? [job] : jobs.listForUser(user).filter((j) => j.courseId === course.id), o = study.overview(user, tz), constants = new Set(), traps = new Set(), loose = new Set(), questions = [];
  const list = course?.ideas || [...new Set(job.questions.map((x) => x.ideas?.[0]).filter(Boolean))], standing = new Map(o.ideas.map((x) => [x.id, x])), asked = lessons.mine(user.id).filter((l) => l.job && l.status === 'ready');
  for (const j of mine) {
    for (const c of String(j.constants || '').split(/\n|;\s*/).map((x) => x.trim()).filter(Boolean)) constants.add(c);
    for (const f of j.notes?.formulas || []) loose.add(f);
    for (const t of j.notes?.traps || []) traps.add(t);
    for (const x of j.questions) { const l = asked.find((y) => y.job === j.id && y.qid === x.id), a = l && lessons.about(lessons.get(l.id)); if (a) questions.push({ lesson: l.id, number: x.number, text: x.text, key: a.takeaway || '', answer: a.answer || '' }); }
  }
  return { title: course?.name || job.title || job.name || 'Cheat sheet', subject: job?.subject || '', exam: course?.exam || '', ready: course ? o.ready[course.id] ?? null : null,
    ideas: list.map((id) => { const l = lessons.topic(user.id, id, course), a = l?.status === 'ready' ? lessons.about(lessons.get(l.id)) : {};
      return { id, name: ideas.nameOf(id), key: a.takeaway || '', formulas: (a.formulas || []).slice(0, 4), lesson: l?.status === 'ready' ? l.id : null, status: standing.get(id)?.status || 'new', slips: o.slips.filter((s) => s.idea === id).map((s) => s.says) }; }),
    formulas: [...loose].slice(0, 30), constants: [...constants].slice(0, 24), traps: [...traps].slice(0, 12), questions };
}
