// Paddle, the web checkout. Paddle is the merchant of record: it takes the card, charges VAT and pays out. It reports
// every subscription change by a signed webhook, which this adapter verifies and turns into normalized events.
// The server opens each checkout itself, so the price and the student a subscription belongs to are never set by the
// browser. Setup: docs/launch-plan.md, section 8.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { httpError, readBody } from './http.mjs';

const STATUS = { active: 'active', trialing: 'trialing', past_due: 'past_due', paused: 'expired', canceled: 'canceled' };
const TOLERANCE_S = 300;

/** prices: "pri_a:plus,pri_b:pro". The first price listed for a plan is the one new checkouts use. */
export function parsePrices(spec = '') {
  const plan = {}, price = {};
  for (const pair of String(spec).split(',').map((s) => s.trim()).filter(Boolean)) {
    const [id, p] = pair.split(':').map((s) => s.trim());
    if (!id || !p) throw new Error(`bad PADDLE_PRICES entry: ${pair}`);
    plan[id] = p;
    price[p] ??= id;
  }
  return { plan, price };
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
  if (!secret || !apiKey || !clientToken) throw new Error('Paddle needs PADDLE_WEBHOOK_SECRET, PADDLE_API_KEY and PADDLE_CLIENT_TOKEN');
  const { plan: planOfPrice, price: priceOfPlan } = parsePrices(prices);
  const api = env === 'live' ? 'https://api.paddle.com' : 'https://sandbox-api.paddle.com';

  async function call(method, path, body) {
    const r = await fetch(api + path, { method, headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw httpError(502, `Paddle refused the request: ${j.error?.detail || r.status}`);
    return j.data;
  }
  const priceFor = (plan) => priceOfPlan[plan] || (() => { throw httpError(400, `no Paddle price for ${plan}`); })();

  return {
    async parseWebhook(req) {
      const raw = await readBody(req, 256 * 1024);
      if (!verifyPaddleSignature(raw, req.headers['paddle-signature'], secret, now())) throw httpError(401, 'bad signature');
      const e = JSON.parse(raw.toString('utf8'));
      const d = e.data || {};
      if (!String(e.event_type).startsWith('subscription.') || !d.custom_data?.userId) return [];
      const plan = d.items?.map((i) => planOfPrice[i.price?.id]).find(Boolean);
      if (!plan) throw httpError(400, 'subscription has no known price');
      return [{ ref: d.id, userId: d.custom_data.userId, plan, status: STATUS[d.status] || 'expired',
        periodEnd: Date.parse(d.current_billing_period?.ends_at) || 0, at: Date.parse(e.occurred_at) || now() }];
    },
    /** A transaction for the browser to open with Paddle.js; custom_data carries over to the subscription. */
    async checkout(user, plan) {
      const t = await call('POST', '/transactions', { items: [{ price_id: priceFor(plan), quantity: 1 }], custom_data: { userId: user.id } });
      return { transactionId: t.id, clientToken, env, email: user.email };
    },
    /** Moves an existing subscription to another plan; Paddle charges or credits the difference now. */
    async changePlan(ref, plan) {
      await call('PATCH', `/subscriptions/${encodeURIComponent(ref)}`, { items: [{ price_id: priceFor(plan), quantity: 1 }], proration_billing_mode: 'prorated_immediately' });
    },
    /** A short-lived link to Paddle's own page for cancelling, changing the card and reading invoices. */
    async portal(ref) {
      const sub = await call('GET', `/subscriptions/${encodeURIComponent(ref)}`);
      const s = await call('POST', `/customers/${encodeURIComponent(sub.customer_id)}/portal-sessions`, { subscription_ids: [ref] });
      return s.urls.general.overview;
    },
  };
}
