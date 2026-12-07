import { readJson, send } from '../http.mjs';
import * as defaultPlans from '../plans.mjs';

const SWITCHABLE_PLANS = new Set(['free', 'plus', 'pro']);

/**
 * Handles account summary, plan switching, and detailed usage reporting routes.
 */
export function createAccountRoutes({ db, ledger, plans = defaultPlans, config, sse }) {
  return async function handleAccountRoute(req, res, url, user) {
    const p = url.pathname;

    if (p === '/api/account' && req.method === 'GET') {
      send(res, 200, plans.accountSummary(db, ledger, user, { allowPlanSwitch: config?.ALLOW_PLAN_SWITCH }));
      return true;
    }

    if (p === '/api/account/plan' && req.method === 'PATCH') {
      if (!config?.ALLOW_PLAN_SWITCH) {
        send(res, 403, { error: 'plan switching is disabled' });
        return true;
      }
      const body = await readJson(req, 16 * 1024);
      const nextPlan = String(body.plan || '').trim().toLowerCase();
      if (nextPlan === 'owner' && user.role !== 'owner') {
        send(res, 403, { error: 'cannot switch to owner plan' });
        return true;
      }
      if (!SWITCHABLE_PLANS.has(nextPlan)) {
        send(res, 400, { error: 'choose one of: free, plus, pro' });
        return true;
      }
      const updated = db.setUserPlan(user.id, nextPlan) || { ...user, plan: nextPlan };
      const summary = plans.accountSummary(db, ledger, updated, { allowPlanSwitch: config?.ALLOW_PLAN_SWITCH });
      sse?.pushToUser(user.id, 'status', { account: summary, credits: summary.credits });
      send(res, 200, summary);
      return true;
    }

    if (p === '/api/account/usage' && req.method === 'GET') {
      const summary = plans.accountSummary(db, ledger, user, { allowPlanSwitch: config?.ALLOW_PLAN_SWITCH });
      const events = db.listUsageEvents(user.id, 100);
      send(res, 200, {
        plan: summary.plan,
        credits: summary.credits,
        usage: summary.usage,
        events,
      });
      return true;
    }

    return false;
  };
}
