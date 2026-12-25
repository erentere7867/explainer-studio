// /api/setup: what the first run asks while the student answers it (app/curriculum.mjs).
import { quotaCheck } from '../entitlements.mjs';
import { clampTz, httpError, readJson, reply } from '../http.mjs';
import { clip } from '../sqlite.mjs';

export function createSetupRoutes({ db, auth, curriculum }) {
  const DO = {
    usual: async (user, b) => ({ courses: b.of && b.keys.length ? await curriculum.usual(user.id, b) : null }),
    outline: async (user, b) => { await curriculum.outline(user.id, b.country); return { ok: true }; },
    match: async (user, b) => ({ option: b.text && b.options.length ? await curriculum.match(user.id, b) : '' }),
    look: async (user, b) => ({ look: b.of ? await curriculum.look(user.id, b.of) : null }),
    path: async (user, b) => { if (!b.text) throw httpError(400, 'Say what you want to learn.'); return { course: (await curriculum.begin(user.id, b.text, b.tz)).id }; },
  };
  return async function handleSetupRoute(req, res, url, user) {
    const what = /^\/api\/setup\/(\w+)$/.exec(url.pathname)?.[1];
    if (!Object.hasOwn(DO, what ?? '') || req.method !== 'POST') return false;
    const quota = quotaCheck(db, user, 'practice'), b = await readJson(req, 16 * 1024), list = (v) => (Array.isArray(v) ? v : []).map((x) => clip(x, 60, true)).filter(Boolean).slice(0, 8);
    if (!quota.ok) throw httpError(quota.status, quota.error);
    if (auth && !auth.allow(`setup:${user.id}`, 40, 3600e3)) throw httpError(429, 'Too many requests. Wait a little and try again.');
    return reply(res, 200, await DO[what](user, { country: clip(b.country, 40, true) || 'any country', school: b.school === true, of: clip(b.of, 80, true), keys: list(b.keys), options: list(b.options), question: clip(b.question, 120, true), text: clip(b.text, 400, true), tz: clampTz(b.tz) }));
  };
}
