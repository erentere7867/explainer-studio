import { clampTz, readJson, reply } from '../http.mjs';
import { KINDS, LANGUAGES, LEVELS, ORDERS, PACES, PLAN_KINDS, dayOf, studyPlan } from '../memory.mjs';

const CHOICES = { levels: LEVELS, paces: PACES, orders: ORDERS, languages: LANGUAGES, kinds: KINDS, planKinds: PLAN_KINDS };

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
        const generated = studyPlan({ course, today: dayOf(tz), userJobs, overview });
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
