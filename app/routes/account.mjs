import { readJson, reply } from '../http.mjs';
import { accountSummary, isOwner } from '../entitlements.mjs';
import { isJobBusy } from '../jobs.mjs';

// A student's own account. The plan is never set here: only the billing layer changes it, from a paid subscription.
export function createAccountRoutes({ db, jobs, auth, billing }) {
  const summary = (user) => accountSummary(db, user, billing.shop);
  return async function handleAccountRoute(req, res, url, user) {
    const p = url.pathname;
    if (p === '/api/account' && req.method === 'GET') return reply(res, 200, summary(user));
    if (p === '/api/account/checkout' && req.method === 'POST') return reply(res, 200, await billing.checkout(user, (await readJson(req, 4096)).period));
    if (p === '/api/account/manage' && req.method === 'POST') return reply(res, 200, await billing.manage(user));
    // The phone app has just bought or restored something: the stores are asked now, without waiting for their webhook.
    if (p === '/api/account/purchases' && req.method === 'POST') { await billing.sync(user.id); return reply(res, 200, summary(db.getUserById(user.id))); }
    if (p === '/api/account' && req.method === 'PATCH') {
      const name = String((await readJson(req, 16 * 1024)).name ?? '').replace(/\s+/g, ' ').trim();
      if (!name || name.length > 60) return reply(res, 400, { error: 'name must be 1 to 60 characters' });
      return reply(res, 200, summary({ ...user, ...db.setUserName(user.id, name) }));
    }
    if (p === '/api/account/password' && req.method === 'POST') {
      const updated = await auth.setPassword(req, user.id, await readJson(req, 4096));
      return reply(res, 200, summary({ ...user, ...updated, has_password: 1 }));
    }
    // Everything the app keeps about the student, as one JSON file.
    if (p === '/api/account/export' && req.method === 'GET') {
      return reply(res, 200, JSON.stringify(db.exportUser(user.id), null, 1), { 'Content-Disposition': 'attachment; filename="grademaxx-data.json"' });
    }
    // Deleting an account verifies every job is idle before removing any of them, then drops every row of the student's.
    if (p === '/api/account' && req.method === 'DELETE') {
      if (isOwner(user)) return reply(res, 400, { error: 'the owner account cannot be deleted' });
      const userJobs = jobs.listForUser(user);
      if (userJobs.some(isJobBusy)) return reply(res, 409, { error: 'An upload is still being read. Delete your account in a moment.' });
      await billing.close(user);
      // Claim and unregister every job synchronously in one turn before awaiting disk cleanup, preventing TOCTOU.
      const results = await Promise.all(userJobs.map((job) => jobs.deleteJob(job)));
      const failed = results.find((r) => !r.ok);
      if (failed) return reply(res, failed.status, { error: 'An upload is still being read. Delete your account in a moment.' });
      db.deleteUser(user.id);
      auth.endSession(req, res);
      return reply(res, 200, { ok: true });
    }
    if (p === '/api/account/usage' && req.method === 'GET') {
      const { plan, credits, usage } = accountSummary(db, user);
      return reply(res, 200, { plan, credits, usage, events: db.listUsageEvents(user.id, 100) });
    }
    if (p === '/api/dev/metrics' && req.method === 'GET') {
      if (!isOwner(user)) return reply(res, 403, { error: 'owner only' });
      const days = Math.max(0, Math.min(365, Number(url.searchParams.get('days')) || 30));
      const since = days ? Date.now() - days * 86400e3 : 0;
      return reply(res, 200, db.metrics(since));
    }
    return false;
  };
}
