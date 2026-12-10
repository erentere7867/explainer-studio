import { clampTz, readJson, reply } from '../http.mjs';
import { KINDS, LANGUAGES, LEVELS, ORDERS, PACES, PLAN_KINDS, dayOf, upcoming } from '../memory.mjs';

const CHOICES = { levels: LEVELS, paces: PACES, orders: ORDERS, languages: LANGUAGES, kinds: KINDS, planKinds: PLAN_KINDS };

const addDays = (iso, n) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5);

// $0.00 adaptive study plan builder from real course exam dates, due/shaky concepts, Mistake Radar, lecture topics, and unfinished work.
function buildCoursePlan({ course, today, userJobs, overview }) {
  const nextExam = upcoming(course.exams || [], today)[0] || null;
  const span = nextExam ? Math.max(1, Math.min(14, daysBetween(today, nextExam.date))) : 7;
  const cJobs = userJobs.filter((j) => j.courseId === course.id && !j.deleting);
  const jobIds = new Set(cJobs.map((j) => j.id));
  const matchCourse = (list) => (list || []).filter((c) => (c.jobs || c.lessons?.map((l) => l.job) || []).some((id) => jobIds.has(id)));
  const due = matchCourse(overview?.due), ideas = matchCourse(overview?.concepts);
  const shaky = ideas.filter((c) => c.status === 'shaky' || c.status === 'learning').sort((a, b) => a.mastery - b.mastery);
  const conceptSet = new Set(ideas.map((c) => c.concept));
  const radar = (overview?.mistakeRadar || []).filter((m) => !conceptSet.size || (m.concepts || []).some((c) => conceptSet.has(c)));

  const items = [];
  const push = (it) => { if (items.length < 14) items.push(it); };

  // 1. Immediate due review or shaky concepts
  if (due.length) {
    push({ title: `Review ${due.length} due ${due.length === 1 ? 'concept' : 'concepts'}: ${due.slice(0, 3).map((x) => x.concept).join(', ')}`, kind: 'review', concept: due[0].concept });
  }
  for (const s of shaky.slice(0, 3)) {
    if (due.some((d) => d.concept === s.concept)) continue;
    push({ title: `Strengthen ${s.concept} (${Math.round(s.mastery * 100)}% mastery)`, kind: 'drill', concept: s.concept });
  }
  // 2. Unfinished lessons & uploaded lecture note topics not yet watched
  for (const j of cJobs) {
    for (const [part, l] of Object.entries(j.lessons || {})) {
      if (l.status === 'done' && !l.resume?.done) {
        const q = j.questions?.find((x) => x.id === l.qid);
        push({ title: `Finish lesson: ${(q?.teach?.topic || q?.topic || q?.text || j.title || j.name || '').split('\n')[0].slice(0, 75)}`, kind: 'lesson', jobId: j.id, part });
      }
    }
    if (j.kind === 'notes') {
      const doneIds = new Set(Object.values(j.lessons || {}).filter((l) => l.resume?.done).map((l) => l.qid));
      for (const t of (j.topics || []).slice(0, 5)) {
        if (doneIds.has(t.id)) continue;
        push({ title: `Learn: ${t.title}`, kind: 'lesson', topic: t.title, jobId: j.id, concept: t.concepts?.[0] || '' });
      }
    } else if (j.status === 'ready' && j.kind !== 'topic') {
      const started = new Set(Object.values(j.lessons || {}).map((l) => l.qid));
      const untouched = (j.questions || []).filter((q) => !started.has(q.id)).slice(0, 2);
      for (const q of untouched) {
        push({ title: `Work through ${q.topic || q.text.split('\n')[0].slice(0, 70)}`, kind: 'lesson', jobId: j.id });
      }
    }
  }
  // 3. Mistake radar drill if recurring slips exist
  if (radar[0]) {
    push({ title: `Fix recurring slip: ${radar[0].category}`, kind: 'drill', concept: radar[0].concepts?.[0] || '' });
  }
  // 4. Cold-start course: diagnostic first so we find real gaps immediately
  if (!items.length) {
    push({ title: `Run a 5-min diagnostic quiz for ${course.name}`, kind: 'drill', topic: course.name });
    push({ title: `Learn the core foundations of ${course.name}`, kind: 'lesson', topic: `${course.name} fundamentals` });
  }
  // 5. Timed Mock Exam & Cheat Sheet capstone before exam
  push({ title: `Timed Mock Exam · ${course.name}`, kind: 'mock', topic: course.name });
  push({ title: `Review ${course.name} Living Cheat Sheet & personal traps`, kind: 'notes', topic: course.name });

  // Spread target dates evenly from today through exam eve (or next 7 days)
  const lastDay = nextExam ? Math.max(0, span - 1) : Math.max(1, Math.min(6, items.length - 1));
  return items.map((it, i) => {
    const offset = items.length === 1 ? 0 : Math.min(lastDay, Math.round((i / (items.length - 1)) * lastDay));
    return { ...it, targetDate: addDays(today, offset) };
  });
}

export function createMemoryRoutes({ memory, jobs = null, learning = null }) {
  return async function handleMemoryRoute(req, res, url, user) {
    const p = url.pathname, uid = user.id;
    if (!p.startsWith('/api/memory')) return false;
    const body = () => readJson(req, 32 * 1024), gone = () => reply(res, 404, { error: 'not found' });
    const tz = clampTz(url.searchParams.get('tz'));

    if (p === '/api/memory' && req.method === 'GET') return reply(res, 200, { ...memory.get(uid, tz), plans: memory.allPlans(uid), choices: CHOICES });
    if (p === '/api/memory/profile' && req.method === 'PATCH') return reply(res, 200, (memory.setProfile(uid, await body()), memory.get(uid, tz)));
    if (p === '/api/memory/courses' && req.method === 'POST') return reply(res, 201, { course: memory.addCourse(uid, await body(), tz) });
    if (p === '/api/memory/preferences' && req.method === 'POST') return reply(res, 201, { preference: memory.addPreference(uid, (await body()).text) });
    if (p === '/api/memory/plans' && req.method === 'GET') return reply(res, 200, { items: memory.allPlans(uid) });

    const [, planCourse, gen] = /^\/api\/memory\/courses\/([a-f0-9]{12})\/plan(\/generate)?$/.exec(p) || [];
    if (planCourse) {
      const course = memory.course(uid, planCourse, dayOf(tz));
      if (!course) return gone();
      if (gen && req.method === 'POST') {
        const overview = learning?.overview ? learning.overview(tz, uid) : null;
        const userJobs = jobs?.listForUser ? jobs.listForUser(user) : [];
        const generated = buildCoursePlan({ course, today: dayOf(tz), userJobs, overview });
        const items = memory.replacePlan(uid, planCourse, generated, { keepDone: true });
        return reply(res, 200, { items });
      }
      if (!gen && req.method === 'GET') return reply(res, 200, { items: memory.plan(uid, planCourse) });
      if (!gen && req.method === 'POST') {
        const item = memory.addPlanItem(uid, planCourse, await body());
        return item ? reply(res, 201, { item, items: memory.plan(uid, planCourse) }) : gone();
      }
      return reply(res, 405, { error: 'method not allowed' });
    }

    const [, planItemId] = /^\/api\/memory\/plan\/([a-f0-9]{12})$/.exec(p) || [];
    if (planItemId) {
      if (req.method === 'PATCH') {
        const item = memory.updatePlanItem(uid, planItemId, await body());
        return item ? reply(res, 200, { item }) : gone();
      }
      if (req.method === 'DELETE') return memory.removePlanItem(uid, planItemId) ? reply(res, 200, { ok: true }) : gone();
      return reply(res, 405, { error: 'PATCH or DELETE' });
    }

    const [, ofCourse] = /^\/api\/memory\/courses\/([a-f0-9]{12})\/exams$/.exec(p) || [];
    if (ofCourse && req.method === 'POST') {
      if (!memory.addExam(uid, ofCourse, await body())) return gone();
      return reply(res, 201, { course: memory.get(uid, tz).courses.find((c) => c.id === ofCourse) });
    }
    const [, kind, id] = /^\/api\/memory\/(courses|preferences|exams)\/([a-f0-9]{12})$/.exec(p) || [];
    if (kind === 'courses' && req.method === 'PATCH') {
      const course = memory.updateCourse(uid, id, await body(), tz);
      return course ? reply(res, 200, { course }) : gone();
    }
    if (kind === 'exams' && (req.method === 'PATCH' || req.method === 'DELETE')) {
      const was = memory.exams(uid).find((e) => e.id === id);
      if (!was || !(req.method === 'PATCH' ? memory.setExam(uid, id, await body()) : memory.removeExam(uid, id))) return gone();
      return reply(res, 200, { course: memory.get(uid, tz).courses.find((c) => c.id === was.courseId) });
    }
    if (kind && kind !== 'exams' && req.method === 'DELETE') {
      if (!(kind === 'courses' ? memory.removeCourse(uid, id) : memory.removePreference(uid, id))) return gone();
      if (kind === 'courses') jobs?.dropCourse(uid, id);
      return reply(res, 200, { ok: true });
    }
    return gone();
  };
}
