// Subscriptions from any billing provider. An adapter checks that a webhook really came from its provider and turns it
// into normalized events; this module stores them and recomputes the student's plan. No adapter exists until a
// provider is chosen, so POST /api/billing/<provider> answers 404 for now.
import { grantOf, normalizeEvent } from './entitlements.mjs';
import { reply } from './http.mjs';

export function createBilling({ db, adapters = {}, onChange = () => {} }) {
  /** Stores one event (an older one never overwrites a newer one) and caches the plan it leaves the student on. */
  function applyEvent(raw) {
    const e = normalizeEvent(raw);
    if (!db.getUserById(e.userId)) return { ignored: 'no such student' };
    db.upsertSubscription(e);
    const { plan, until } = grantOf(db.subscriptionsOf(e.userId));
    const user = db.setUserPlan(e.userId, plan, until);
    onChange(user);
    return { plan, until };
  }

  async function route(req, res, url) {
    const m = /^\/api\/billing\/([a-z0-9_-]+)$/.exec(url.pathname);
    if (!m || req.method !== 'POST') return false;
    const adapter = adapters[m[1]];
    if (!adapter) return reply(res, 404, { error: 'not found' });
    const events = await adapter.parseWebhook(req);  // throws a 400/401 for a webhook it cannot verify
    for (const e of events) applyEvent({ ...e, provider: m[1] });
    return reply(res, 200, { ok: true });
  }

  return { applyEvent, route };
}
