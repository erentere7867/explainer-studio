import { readJson, reply } from '../http.mjs';
import * as defaultPlans from '../plans.mjs';

const SWITCHABLE_PLANS = new Set(['free', 'plus', 'pro']);

export function createAccountRoutes({ db, ledger, plans = defaultPlans, config, sse }) {
  return async function handleAccountRoute(req, res, url, user) {
    const p = url.pathname, opts = { allowPlanSwitch: config?.ALLOW_PLAN_SWITCH };
    if (p === '/api/account' && req.method === 'GET') return reply(res, 200, plans.accountSummary(db, ledger, user, opts));
    if (p === '/api/account/plan' && req.method === 'PATCH') {
      if (!config?.ALLOW_PLAN_SWITCH) return reply(res, 403, { error: 'plan switching is disabled' });
      const nextPlan = String((await readJson(req, 16 * 1024)).plan || '').trim().toLowerCase();
      if (nextPlan === 'owner' && user.role !== 'owner') return reply(res, 403, { error: 'cannot switch to owner plan' });
      if (!SWITCHABLE_PLANS.has(nextPlan)) return reply(res, 400, { error: 'choose one of: free, plus, pro' });
      const summary = plans.accountSummary(db, ledger, db.setUserPlan(user.id, nextPlan) || { ...user, plan: nextPlan }, opts);
      sse?.pushToUser(user.id, 'status', { account: summary, credits: summary.credits });
      return reply(res, 200, summary);
    }
    if (p === '/api/account/usage' && req.method === 'GET') {
      const { plan, credits, usage } = plans.accountSummary(db, ledger, user, opts);
      return reply(res, 200, { plan, credits, usage, events: db.listUsageEvents(user.id, 100) });
    }
    if (p === '/api/dev/metrics' && req.method === 'GET') {
      if (user.role !== 'owner' && user.id !== 'owner') return reply(res, 403, { error: 'owner only' });
      const days = Math.max(0, Math.min(365, Number(url.searchParams.get('days')) || 30));
      const since = days ? Date.now() - days * 86400e3 : 0;
      return reply(res, 200, db.harnessMetrics ? db.harnessMetrics(since) : {});
    }
    return false;
  };
}
