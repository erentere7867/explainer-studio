import { readJson, reply } from '../http.mjs';
import * as defaultPlans from '../entitlements.mjs';

// A student's own account. The plan is never set here: only the billing layer changes it, from a paid subscription.
export function createAccountRoutes({ db, ledger, plans = defaultPlans }) {
  return async function handleAccountRoute(req, res, url, user) {
    const p = url.pathname;
    if (p === '/api/account' && req.method === 'GET') return reply(res, 200, plans.accountSummary(db, ledger, user));
    if (p === '/api/account' && req.method === 'PATCH') {
      const name = String((await readJson(req, 16 * 1024)).name ?? '').replace(/\s+/g, ' ').trim();
      if (!name || name.length > 60) return reply(res, 400, { error: 'name must be 1 to 60 characters' });
      return reply(res, 200, plans.accountSummary(db, ledger, { ...user, ...db.setUserName(user.id, name) }));
    }
    if (p === '/api/account/usage' && req.method === 'GET') {
      const { plan, credits, usage } = plans.accountSummary(db, ledger, user);
      return reply(res, 200, { plan, credits, usage, events: db.listUsageEvents(user.id, 100) });
    }
    if (p === '/api/dev/metrics' && req.method === 'GET') {
      if (!plans.isOwner(user)) return reply(res, 403, { error: 'owner only' });
      const days = Math.max(0, Math.min(365, Number(url.searchParams.get('days')) || 30));
      const since = days ? Date.now() - days * 86400e3 : 0;
      return reply(res, 200, db.harnessMetrics ? db.harnessMetrics(since) : {});
    }
    return false;
  };
}
