// RevenueCat, for App Store and Google Play subscriptions bought in the phone apps. The apps log in to RevenueCat with the
// student's id, so its customer ids are ours. A webhook only says whose purchases changed: what they have now is always
// read from RevenueCat, so a purchase, renewal, refund, pause, restore and a move to another account are one case.
// Setup: docs/launch-plan.md, section 8.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { httpError, readBody } from './http.mjs';

const TOLERANCE_S = 300, STORE = { app_store: 'apple', mac_app_store: 'apple', play_store: 'google' };

/** X-RevenueCat-Webhook-Signature: "t=<unix seconds>,v1=<hex>", HMAC-SHA256 over `${t}.${body}`. */
export function verifyRevenueCatSignature(raw, header, secret, now = Date.now()) {
  const parts = Object.fromEntries(String(header || '').split(',').map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]));
  if (!parts.t || !parts.v1 || Math.abs(now / 1000 - Number(parts.t)) > TOLERANCE_S) return false;
  const want = createHmac('sha256', secret).update(`${parts.t}.`).update(raw).digest();
  const got = Buffer.from(parts.v1, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}

const ms = (date) => Date.parse(date) || 0;
/** One of a customer's subscriptions as RevenueCat describes it, in our shape. Every product sold is Plus; its id or its
 * base plan says the period (plus_monthly, plus_yearly, plus:yearly). */
const read = (userId, at) => ([product, s]) => ({
  provider: STORE[s.store] || 'revenuecat', ref: String(s.store_transaction_id || `${userId}:${product}`), userId, at,
  period: /year|annual/i.test(`${product} ${s.product_plan_identifier || ''}`) ? 'year' : 'month',
  status: s.refunded_at ? 'ended' : s.billing_issues_detected_at ? 'past_due' : 'active',
  periodEnd: Math.max(ms(s.expires_date), ms(s.grace_period_expires_date)), renews: !s.unsubscribe_detected_at,
});

/** keys: the public SDK keys the apps start RevenueCat with; apiKey is the secret one. */
export function createRevenueCat({ secret, apiKey, keys, fetch = globalThis.fetch, now = Date.now }) {
  return {
    keys,
    /** Whose purchases a webhook is about. A purchase that moves to another account names both. */
    async parseWebhook(req) {
      const raw = await readBody(req, 256 * 1024);
      if (!verifyRevenueCatSignature(raw, req.headers['x-revenuecat-webhook-signature'], secret, now())) throw httpError(401, 'bad signature');
      const e = JSON.parse(raw.toString('utf8')).event || {};
      return [...new Set([...(e.transferred_from || []), ...(e.transferred_to || []), e.app_user_id, ...(e.aliases || [])].filter(Boolean))];
    },
    async subscriptionsOf(userId) {
      const r = await fetch(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(userId)}`, { headers: { Authorization: `Bearer ${apiKey}` } });
      if (!r.ok) throw httpError(502, `RevenueCat answered ${r.status}`);
      const j = await r.json();
      return Object.entries(j.subscriber.subscriptions || {}).map(read(userId, j.request_date_ms || now()));
    },
  };
}
