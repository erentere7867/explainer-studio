// Subscriptions from any billing provider. An adapter checks that a webhook really came from its provider and turns it
// into normalized events; this module stores them and recomputes the student's plan. A student's plan is the best
// paid-up subscription from any provider: Paddle on the web today, the app stores later. An adapter with checkout(),
// changePlan() and portal() is the web checkout; a provider without one only reports.
import { PAID, grantOf, isOwner, normalizeEvent } from './entitlements.mjs';
import { httpError, reply } from './http.mjs';

export function createBilling({ db, adapters = {}, onChange = () => {} }) {
  const [webName, web] = Object.entries(adapters).find(([, a]) => a.checkout) || [];
  /** Stores one event (an older one never overwrites a newer one) and caches the plan it leaves the student on. */
  function applyEvent(raw) {
    const e = normalizeEvent(raw);
    if (!db.getUserById(e.userId)) return { ignored: 'no such student' };
    db.upsertSubscription(e);
    const { plan, until } = current(e.userId);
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
    for (const e of events) applyEvent({ provider: m[1], ...e });  // an adapter may name the store, as RevenueCat does
    return reply(res, 200, { ok: true });
  }

  const current = (userId) => grantOf(db.subscriptionsOf(userId));

  /** Starts a web checkout, or moves a web subscription to another plan. A plan bought in an app store is changed there. */
  async function checkout(user, plan) {
    if (!web) throw httpError(404, 'checkout is not set up');
    if (isOwner(user) || !PAID.includes(plan)) throw httpError(400, 'pick a paid plan');
    const cur = current(user.id);
    if (cur.plan === plan) throw httpError(409, 'you are already on this plan');
    if (cur.plan === 'free') return { provider: webName, ...(await web.checkout(user, plan)) };
    if (cur.provider !== webName) throw httpError(409, 'change your plan in the store where you subscribed');
    await web.changePlan(cur.ref, plan);
    return { changed: true };
  }

  /** A link to the provider's page for cancelling or changing the card. */
  async function manage(user) {
    const cur = current(user.id);
    if (!web || cur.provider !== webName) throw httpError(409, cur.provider ? 'manage this plan in the store where you subscribed' : 'there is no subscription to manage');
    return { url: await web.portal(cur.ref) };
  }

  return { applyEvent, route, checkout, manage, web: webName || null };
}
