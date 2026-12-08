import { readJson, send } from '../http.mjs';
import { KINDS, LANGUAGES, LEVELS, ORDERS, PACES } from '../memory.mjs';

const reply = (res, status, body) => (send(res, status, body), true);
const CHOICES = { levels: LEVELS, paces: PACES, orders: ORDERS, languages: LANGUAGES, kinds: KINDS };

/** The student's memory (app/memory.mjs): read it, change the profile, and add, change or remove courses, their exams and
 * preferences. `?tz=` is the student's clock (minutes behind UTC): it decides which exam of a course is the next one. */
export function createMemoryRoutes({ memory, jobs = null }) {
  return async function handleMemoryRoute(req, res, url, user) {
    const p = url.pathname, uid = user.id;
    if (!p.startsWith('/api/memory')) return false;
    const body = () => readJson(req, 16 * 1024);
    const gone = () => reply(res, 404, { error: 'not found' });
    const tz = Math.max(-840, Math.min(840, Number(url.searchParams.get('tz')) || 0));

    if (p === '/api/memory' && req.method === 'GET') return reply(res, 200, { ...memory.get(uid, tz), choices: CHOICES });
    if (p === '/api/memory/profile' && req.method === 'PATCH') return reply(res, 200, (memory.setProfile(uid, await body()), memory.get(uid, tz)));
    if (p === '/api/memory/courses' && req.method === 'POST') return reply(res, 201, { course: memory.addCourse(uid, await body(), tz) });
    if (p === '/api/memory/preferences' && req.method === 'POST') return reply(res, 201, { preference: memory.addPreference(uid, (await body()).text) });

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
    // An exam is changed or removed by its own id; the answer is its course as it now stands.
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
