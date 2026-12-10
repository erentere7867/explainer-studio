import { readJson, reply } from '../http.mjs';

export function createReminderRoutes({ reminders }) {
  return async function handleReminderRoute(req, res, url, user) {
    const p = url.pathname;
    if (p === '/api/reminders' && req.method === 'GET') return reply(res, 200, { items: reminders.list(user.id), recent: reminders.recent(user.id) });
    if (p === '/api/reminders' && req.method === 'POST') return reply(res, 201, reminders.add(user.id, await readJson(req, 4096)));
    const one = /^\/api\/reminders\/([a-f0-9]{12})$/.exec(p);
    if (one && req.method === 'DELETE') return reminders.cancel(user.id, one[1]) ? reply(res, 200, { ok: true }) : reply(res, 404, { error: 'no such reminder' });
    return false;
  };
}
