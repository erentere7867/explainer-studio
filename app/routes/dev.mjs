// /api/dev: the owner's developer tools. Looking at the app as a new student uses an account of its own (role "tester"), which
// goes with everything in it on the way back.
import { isOwner } from '../entitlements.mjs';
import { readJson, reply } from '../http.mjs';

export function createDevRoutes({ db, jobs, auth }) {
  async function forget(user) {
    await Promise.all(jobs.listForUser(user).map((job) => jobs.deleteJob(job)));
    db.keepUsage(user.id); // what it cost was still spent
    db.deleteUser(user.id);
  }
  return async function handleDevRoute(req, res, url, user) {
    const p = url.pathname, is = (method, path) => req.method === method && p === `/api/dev${path}`;
    if (!p.startsWith('/api/dev')) return false;
    if (is('POST', '/back') && user.role === 'tester') {
      const own = auth.comeBack(req, res);
      if (!own || !isOwner(own)) return reply(res, 409, { error: 'Sign out, and sign in with your own account.' });
      await forget(user);
      return reply(res, 200, { ok: true });
    }
    if (!isOwner(user)) return reply(res, 403, { error: 'owner only' });
    if (is('GET', '')) return reply(res, 200, { ahead: db.setting('ahead') !== 'off', metrics: db.metrics(Date.now() - 30 * 86400e3) });
    if (is('PATCH', '')) { db.setSetting('ahead', (await readJson(req, 1024)).ahead === false ? 'off' : 'on'); return reply(res, 200, { ok: true }); }
    if (is('POST', '/student')) {
      for (const old of db.testers()) await forget(old);
      auth.lookAs(req, res, db.createUser({ email: `tester-${Date.now()}@test.invalid`, name: 'New student', role: 'tester' }));
      return reply(res, 201, { ok: true });
    }
    return reply(res, 404, { error: 'not found' });
  };
}
