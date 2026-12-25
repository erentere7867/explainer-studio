// Plus, wherever it was bought: Paddle on the web, the App Store and Google Play in the phone apps (through RevenueCat).
// An adapter checks that a webhook really came from its provider; this module keeps the subscriptions and works out who
// has Plus. A subscription is changed and cancelled where it was bought.
import { currentOf, isOwner, paidUntil } from './entitlements.mjs';
import { httpError, reply } from './http.mjs';

export function createBilling({ db, web = null, stores = null, onChange = () => {} }) {
  const current = (userId) => currentOf(db.subscriptionsOf(userId));
  function settle(userId) {
    const sub = current(userId);
    onChange(db.setUserPlan(userId, sub ? 'plus' : 'free', sub && paidUntil(sub)));
  }

  /** Paddle reports one subscription at a time; an older report never overwrites a newer one. */
  function apply(sub) {
    if (!db.getUserById(sub.userId)) return;
    db.putSubscription(sub);
    settle(sub.userId);
  }
  /** What a student has bought in the stores, asked again: the answer replaces what was kept. */
  async function sync(userId) {
    if (!stores) throw httpError(404, 'Plus is not on sale in the app yet');
    db.setStoreSubscriptions(userId, await stores.subscriptionsOf(userId));
    settle(userId);
  }

  async function route(req, res, url) {
    if (req.method !== 'POST' || !url.pathname.startsWith('/api/billing/')) return false;
    const name = url.pathname.slice('/api/billing/'.length);  // parseWebhook throws a 400 or 401 for one it cannot verify
    if (name === 'paddle' && web) { const sub = await web.parseWebhook(req); if (sub) apply(sub); }
    else if (name === 'revenuecat' && stores) { for (const id of await stores.parseWebhook(req)) if (db.getUserById(id)) await sync(id); }
    else return reply(res, 404, { error: 'not found' });
    return reply(res, 200, { ok: true });
  }

  /** Starts a web checkout for a period ('month' or 'year'), or moves a monthly web subscription to yearly. */
  async function checkout(user, period) {
    if (!web) throw httpError(404, 'Plus is not on sale here yet');
    if (isOwner(user) || !['month', 'year'].includes(period)) throw httpError(400, 'pick monthly or yearly');
    const sub = current(user.id);
    if (!sub) return web.checkout(user, period);
    if (sub.provider !== 'paddle') throw httpError(409, 'change your plan in the store where you subscribed');
    if (sub.period === 'year' || sub.period === period) throw httpError(409, 'you are already on this plan');
    if (!sub.renews || sub.status !== 'active') throw httpError(409, 'your plan is ending or its last payment failed: open Manage first');
    await web.changePeriod(sub.ref, period);
    return { changed: true };
  }

  /** A link to Paddle's page for cancelling, changing the card and reading invoices. */
  async function manage(user) {
    const sub = current(user.id);
    if (!web || sub?.provider !== 'paddle') throw httpError(409, sub ? 'manage your plan in the store where you subscribed' : 'there is no subscription to manage');
    return { url: await web.portal(sub.ref) };
  }

  /** Before an account is deleted: nobody keeps paying on the web for an account that is gone. A store's subscription can
   * only be cancelled by the student, in the store. */
  async function close(user) {
    for (const s of db.subscriptionsOf(user.id)) if (web && s.provider === 'paddle' && paidUntil(s) > Date.now()) await web.cancel(s.ref);
  }

  return { apply, sync, route, checkout, manage, close, shop: { paddle: web?.shop || null, stores: stores?.keys || null } };
}
