// RevenueCat, for App Store and Google Play subscriptions bought in the phone apps. The apps log in to RevenueCat with
// the student's id, so app_user_id is ours. RevenueCat checks each store receipt and sends one signed webhook per
// change; this adapter verifies it and reports the subscription under the store's name (apple or google), so the
// account sheet can say where to manage it. Setup: docs/launch-plan.md, section 8.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { httpError, readBody } from './http.mjs';

const TOLERANCE_S = 300;
const STORE = { APP_STORE: 'apple', MAC_APP_STORE: 'apple', PLAY_STORE: 'google' };
/** Events that keep access until expiration_at_ms. A CANCELLATION only turns auto-renew off, unless it is a refund. */
const KEEPS = new Set(['INITIAL_PURCHASE', 'RENEWAL', 'UNCANCELLATION', 'PRODUCT_CHANGE', 'SUBSCRIPTION_EXTENDED',
  'REFUND_REVERSED', 'TEMPORARY_ENTITLEMENT_GRANT', 'SUBSCRIPTION_PAUSED', 'CANCELLATION']);

/** X-RevenueCat-Webhook-Signature: "t=<unix seconds>,v1=<hex>", HMAC-SHA256 over `${t}.${body}`. */
export function verifyRevenueCatSignature(raw, header, secret, now = Date.now()) {
  const parts = Object.fromEntries(String(header || '').split(',').map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]));
  if (!parts.t || !parts.v1 || Math.abs(now / 1000 - Number(parts.t)) > TOLERANCE_S) return false;
  const want = createHmac('sha256', secret).update(`${parts.t}.`).update(raw).digest();
  const got = Buffer.from(parts.v1, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}

function statusOf(e) {
  if (e.type === 'EXPIRATION') return 'expired';
  if (e.type === 'BILLING_ISSUE') return 'past_due';
  if (e.type === 'CANCELLATION' && e.cancel_reason === 'CUSTOMER_SUPPORT') return 'refunded';
  if (KEEPS.has(e.type)) return e.period_type === 'TRIAL' ? 'trialing' : 'active';
  return null;  // TEST, TRANSFER, one-off purchases, experiments: nothing to change
}

export function createRevenueCat({ secret, now = Date.now }) {
  if (!secret) throw new Error('RevenueCat needs REVENUECAT_WEBHOOK_SECRET');
  return {
    async parseWebhook(req) {
      const raw = await readBody(req, 256 * 1024);
      if (!verifyRevenueCatSignature(raw, req.headers['x-revenuecat-webhook-signature'], secret, now())) throw httpError(401, 'bad signature');
      const e = JSON.parse(raw.toString('utf8')).event || {};
      const status = statusOf(e);
      if (!status || !e.app_user_id || e.app_user_id.startsWith('$RCAnonymousID:')) return [];
      const ids = e.entitlement_ids || [];
      const plan = ids.includes('pro') ? 'pro' : ids.includes('plus') ? 'plus' : null;
      if (!plan) throw httpError(400, 'event has no plus or pro entitlement');
      const periodEnd = (status === 'past_due' && e.grace_period_expiration_at_ms) || e.expiration_at_ms || 0;
      return [{ provider: STORE[e.store] || 'revenuecat', ref: String(e.original_transaction_id || e.transaction_id || e.id),
        userId: e.app_user_id, plan, status, periodEnd, at: e.event_timestamp_ms || now() }];
    },
  };
}
