// /api/setup: what the first run asks for while the student answers it. Every name in an answer comes with what it is called in
// their language: { …, names: { english: shown } }.
import { quotaCheck } from '../entitlements.mjs';
import { understand } from '../first-run.mjs';
import { clampTz, httpError, readJson, reply } from '../http.mjs';
import { dayOf } from '../learner.mjs';
import { LANGUAGES } from '../memory.mjs';
import { COURSES, FIELDS, MAJORS, MORE_FIELDS } from '../public/js/catalog.js';
import { clip } from '../sqlite.mjs';

const KINDS = ['course', 'major', 'field', 'target'];

export function createSetupRoutes({ db, auth, tutor, names, curriculum, memory }) {
  const DO = {
    /** What the lists of the page are called in this language. */
    names: async (uid, b) => ({ names: await names.learn(uid, [...FIELDS, ...MORE_FIELDS, ...MAJORS, ...COURSES], b.lang) }),
    search: async (uid, b) => { const found = b.text && KINDS.includes(b.kind) ? await names.search(uid, b.kind, b.text) : []; return { found, names: b.kind === 'target' ? {} : await names.learn(uid, found, b.lang) }; },
    usual: async (uid, b) => { const courses = b.of && b.keys.length ? await curriculum.usual(uid, b) : null; return { courses, names: await names.learn(uid, Object.values(courses || {}).flat(), b.lang) }; },
    outline: async (uid, b) => { await curriculum.outline(uid, b.country, b.lang); return { ok: true }; },
    look: async (uid, b) => ({ look: b.of ? await curriculum.look(uid, b.of, b.lang) : null }),
    path: async (uid, b) => { if (!b.text) throw httpError(400, 'Say what you want to learn.'); const course = await curriculum.begin(uid, b.text, b.tz); await curriculum.name(uid, b.lang); return { course: course.id }; },
    understand: async (uid, b, raw) => {
      if (!b.text) throw httpError(400, 'say something');
      const topic = (x) => ({ name: clip(x?.name, 80, true), covered: x?.covered === true, lost: x?.lost === true }), courses = (Array.isArray(raw.courses) ? raw.courses : []).slice(0, 12).map((x) => ({ name: clip(x?.name, 80, true), shown: clip(x?.shown, 80, true), exam: clip(x?.exam, 10), before: x?.before === true, topics: (Array.isArray(x?.topics) ? x.topics : []).slice(0, 60).map(topic) })).filter((x) => x.name);
      const r = await understand(tutor, uid, { asking: clip(raw.asking, 300, true), screen: clip(raw.screen, 900, true), earlier: clip(raw.earlier, 3000), known: clip(raw.known, 800, true), courses, grades: b.grades, tracks: b.keys, today: dayOf(b.tz), language: b.lang, message: b.text });
      return { ...r, names: await names.learn(uid, [...r.add, r.set.major, r.set.field].filter(Boolean), b.lang) };
    },
  };
  return async function handleSetupRoute(req, res, url, user) {
    const what = /^\/api\/setup\/(\w+)$/.exec(url.pathname)?.[1];
    if (!Object.hasOwn(DO, what ?? '') || req.method !== 'POST') return false;
    const quota = quotaCheck(db, user, 'practice'), raw = await readJson(req, 32 * 1024), list = (v) => (Array.isArray(v) ? v : []).map((x) => clip(x, 60, true)).filter(Boolean).slice(0, 8);
    if (!quota.ok) throw httpError(quota.status, quota.error);
    if (auth && !auth.allow(`setup:${user.id}`, 80, 3600e3)) throw httpError(429, 'Too many requests. Wait a little and try again.');
    const b = { country: clip(raw.country, 40, true) || 'any country', school: raw.school === true, of: clip(raw.of, 80, true), kind: raw.kind, keys: list(raw.keys), grades: list(raw.grades), text: clip(raw.text, 600, true), tz: clampTz(raw.tz), lang: Object.hasOwn(LANGUAGES, raw.lang) ? raw.lang : memory.languageOf(user.id) };
    return reply(res, 200, await DO[what](user.id, b, raw));
  };
}
