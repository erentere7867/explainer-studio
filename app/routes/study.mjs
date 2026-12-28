// What the student knows, has and should do: /api/study, /api/memory (profile, courses, exams, notes) and /api/cheat.
import { cheatSheet } from '../cheat.mjs';
import { quotaCheck } from '../entitlements.mjs';
import { clampTz, readJson, reply } from '../http.mjs';
import { dayOf } from '../learner.mjs';
import { GOALS, KINDS, LANGUAGES, LEVELS } from '../memory.mjs';
import { clip } from '../sqlite.mjs';

const CHOICES = { goals: GOALS, levels: LEVELS, languages: LANGUAGES, kinds: KINDS };

export function createStudyRoutes({ db, auth, memory, study, ideas, names, curriculum, jobs, lessons }) {
  return async function handleStudyRoute(req, res, url, user) {
    const p = url.pathname, uid = user.id, tz = clampTz(url.searchParams.get('tz')), is = (method, path) => req.method === method && p === path;
    if (is('GET', '/api/study')) return reply(res, 200, study.overview(user, tz));
    const [, ofCourse, cheatId] = /^\/api\/cheat\/(course\/)?([a-f0-9]{12})$/.exec(p) || [];
    if (cheatId && req.method === 'GET') {
      const course = ofCourse ? memory.course(uid, cheatId, dayOf(tz)) : null, job = ofCourse ? null : jobs.requireJob(user, cheatId, res, 'no such upload');
      if (ofCourse && !course) return reply(res, 404, { error: 'no such course' });
      return course || job ? reply(res, 200, cheatSheet(user, { jobs, study, ideas, lessons, course, job, tz })) : true;
    }
    if (!p.startsWith('/api/memory')) return false;

    const body = () => readJson(req, 32 * 1024), gone = () => reply(res, 404, { error: 'not found' });
    const courseNow = (id) => memory.course(uid, id, dayOf(tz)), shown = (name, lang = memory.languageOf(uid)) => names.shown(name, lang), named = (c, lang = memory.languageOf(uid)) => c && { ...c, en: c.name, name: shown(c.name, lang), covers: c.ideas.map((id) => { const en = ideas.nameOf(id); return { id, name: shown(en, lang), en }; }), path: study.onPath(user, c) ? curriculum.parts(lessons.subjectOf(c)).map((p) => ({ ...p, name: shown(p.name, lang) })) : null };
    const all = () => { const m = memory.get(uid, tz); return { ...m, courses: m.courses.map((c) => named(c)) }; };
    if (is('GET', '/api/memory')) return reply(res, 200, { ...all(), choices: CHOICES });
    if (is('PATCH', '/api/memory/profile')) {
      const patch = await body(), before = memory.languageOf(uid);
      memory.setProfile(uid, patch);
      if (memory.languageOf(uid) !== before) await curriculum.name(uid, memory.languageOf(uid)); // their courses are called by their names there
      return reply(res, 200, all());
    }
    if (is('POST', '/api/memory/courses')) return reply(res, 201, { course: named(memory.addCourse(uid, await body(), tz)) });
    if (is('POST', '/api/memory/preferences')) return reply(res, 201, { preference: memory.addPreference(uid, (await body()).text) });

    const [, courseId, part, idea] = /^\/api\/memory\/courses\/([a-f0-9]{12})\/(exams|ideas|met)(?:\/([a-f0-9]{10}))?$/.exec(p) || [];
    if (part === 'exams' && req.method === 'POST') return memory.addExam(uid, courseId, await body()) ? reply(res, 201, { course: named(courseNow(courseId)) }) : gone();
    if (part === 'ideas' && req.method === 'POST') {
      // What a course covers, typed as a list: one name a line, or separated by commas.
      const course = courseNow(courseId), names = String((await body()).names || '').split(/[\n,;]+/).map((x) => clip(x, 100)).filter((x) => x.length > 1).slice(0, 40);
      if (!course) return gone();
      const raw = names.flatMap(ideas.apart);
      if (raw.some((n) => !ideas.isFiled(n))) {
        const quota = db && quotaCheck(db, user, 'practice');
        if (quota && !quota.ok) return reply(res, quota.status, { error: quota.error });
        if (auth && !auth.allow(`ideas:${uid}`, 20, 3600e3)) return reply(res, 429, { error: 'Too many requests. Wait a little and try again.' });
      }
      const found = await ideas.resolve(raw, { userId: uid, subject: course.name });
      return reply(res, 200, { course: named(memory.setIdeas(uid, courseId, [...new Set(found.filter(Boolean))])) });
    }
    if (part === 'met' && req.method === 'POST') {
      const course = courseNow(courseId), { ideas: covered, lost } = await body();
      if (!course) return gone();
      study.met(user, course, Array.isArray(covered) ? covered : [], Array.isArray(lost) ? lost : null);
      return reply(res, 200, { ok: true });
    }
    if (part === 'ideas' && idea && req.method === 'DELETE') return memory.removeIdea(uid, courseId, idea) ? reply(res, 200, { course: named(courseNow(courseId)) }) : gone();

    const [, kind, id] = /^\/api\/memory\/(courses|preferences|exams)\/([a-f0-9]{12})$/.exec(p) || [];
    if (kind === 'courses' && req.method === 'PATCH') { const course = memory.updateCourse(uid, id, await body(), tz); return course ? reply(res, 200, { course: named(course) }) : gone(); }
    if (kind === 'exams' && (req.method === 'PATCH' || req.method === 'DELETE')) {
      const was = memory.exams(uid).find((e) => e.id === id);
      if (!was || !(req.method === 'PATCH' ? memory.setExam(uid, id, await body()) : memory.removeExam(uid, id))) return gone();
      return reply(res, 200, { course: named(courseNow(was.courseId)) });
    }
    if (kind && kind !== 'exams' && req.method === 'DELETE') return (kind === 'courses' ? memory.removeCourse(uid, id) : memory.removePreference(uid, id)) ? reply(res, 200, { ok: true }) : gone();
    return gone();
  };
}
