// Paddle, the web checkout. Paddle is the merchant of record: it takes the card, charges VAT and pays out. It reports
// every subscription change by a signed webhook, which this adapter verifies and turns into normalized events.
// The server opens each checkout itself, so the price and the student a subscription belongs to are never set by the
// browser. Setup: docs/launch-plan.md, section 8.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { httpError, readBody } from './http.mjs';

const STATUS = { active: 'active', trialing: 'active', past_due: 'past_due' };  // paused and canceled have ended
const TOLERANCE_S = 300;

/** prices: "pri_a:month,pri_b:year". New checkouts use the first price listed for a period; older ones stay known. */
function parsePrices(spec) {
  const period = {}, price = {};
  for (const pair of spec.split(',').map((s) => s.trim()).filter(Boolean)) {
    const [id, p] = pair.split(':').map((s) => s.trim());
    if (!id || !['month', 'year'].includes(p)) throw new Error(`bad PADDLE_PRICES entry: ${pair}`);
    period[id] = p;
    price[p] ??= id;
  }
  if (!price.month || !price.year) throw new Error('PADDLE_PRICES needs a monthly and a yearly price: "pri_a:month,pri_b:year"');
  return { period, price };
}

/** Paddle-Signature: "ts=1700000000;h1=<hex>[;h1=<hex>]" over `${ts}:${body}`, HMAC-SHA256 with the endpoint secret. */
export function verifyPaddleSignature(raw, header, secret, now = Date.now()) {
  const parts = String(header || '').split(';').map((kv) => kv.split('='));
  const ts = parts.find(([k]) => k === 'ts')?.[1];
  const sigs = parts.filter(([k]) => k === 'h1').map(([, v]) => v);
  if (!ts || !sigs.length || Math.abs(now / 1000 - Number(ts)) > TOLERANCE_S) return false;
  const want = createHmac('sha256', secret).update(`${ts}:`).update(raw).digest();
  return sigs.some((h) => { const got = Buffer.from(h, 'hex'); return got.length === want.length && timingSafeEqual(got, want); });
}

export function createPaddle({ secret, apiKey, clientToken, prices, env = 'sandbox', fetch = globalThis.fetch, now = Date.now }) {
  const { period: periodOf, price: priceOf } = parsePrices(prices);
  const api = env === 'live' ? 'https://api.paddle.com' : 'https://sandbox-api.paddle.com';

  async function call(method, path, body) {
    const r = await fetch(api + path, { method, headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw httpError(502, `Paddle refused the request: ${j.error?.detail || r.status}`);
    return j.data;
  }

  return {
    /** What the page needs to show the prices in the student's own currency and to open a checkout; none of it is secret. */
    shop: { clientToken, env, prices: priceOf },
    /** The subscription a webhook is about, or null for one about something else. */
    async parseWebhook(req) {
      const raw = await readBody(req, 256 * 1024);
      if (!verifyPaddleSignature(raw, req.headers['paddle-signature'], secret, now())) throw httpError(401, 'bad signature');
      const e = JSON.parse(raw.toString('utf8')), d = e.data || {};
      if (!String(e.event_type).startsWith('subscription.') || !d.custom_data?.userId) return null;
      const period = d.items?.map((i) => periodOf[i.price?.id]).find(Boolean);
      if (!period) throw httpError(400, 'subscription has no known price');
      return { provider: 'paddle', ref: d.id, userId: d.custom_data.userId, period, status: STATUS[d.status] || 'ended', renews: d.scheduled_change?.action !== 'cancel',
        periodEnd: Date.parse(d.current_billing_period?.ends_at) || 0, at: Date.parse(e.occurred_at) || now() };
    },
    /** A transaction for the browser to open with Paddle.js; custom_data carries over to the subscription. */
    async checkout(user, period) {
      const t = await call('POST', '/transactions', { items: [{ price_id: priceOf[period], quantity: 1 }], custom_data: { userId: user.id } });
      return { transactionId: t.id, email: user.email };
    },
    /** Moves a subscription to the other period; Paddle charges now, less what is left of the period already paid. */
    async changePeriod(ref, period) {
      await call('PATCH', `/subscriptions/${encodeURIComponent(ref)}`, { items: [{ price_id: priceOf[period], quantity: 1 }], proration_billing_mode: 'prorated_immediately' });
    },
    async cancel(ref) { await call('POST', `/subscriptions/${encodeURIComponent(ref)}/cancel`, { effective_from: 'immediately' }); },
    /** A short-lived link to Paddle's own page for cancelling, changing the card and reading invoices. */
    async portal(ref) {
      const sub = await call('GET', `/subscriptions/${encodeURIComponent(ref)}`);
      const s = await call('POST', `/customers/${encodeURIComponent(sub.customer_id)}/portal-sessions`, { subscription_ids: [ref] });
      return s.urls.general.overview;
    },
  };
}
