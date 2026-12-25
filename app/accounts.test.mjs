// Accounts without a server: signing in, plans and payments, reminders and the notifications that carry them.
import assert from 'node:assert/strict';
import { createECDH, createHmac, generateKeyPairSync, randomBytes as rb, sign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import test from 'node:test';
import * as webpush from 'web-push';
import { createAuth } from './auth.mjs';
import { createPaddle, verifyPaddleSignature } from './billing-paddle.mjs';
import { createRevenueCat, verifyRevenueCatSignature } from './billing-revenuecat.mjs';
import { createBilling } from './billing.mjs';
import { openAppDb } from './db.mjs';
import { PLANS, accountSummary, allows, currentOf, planOf, quotaCheck } from './entitlements.mjs';
import { createMailer } from './mail.mjs';
import { openPush } from './push.mjs';
import { nextFire, openReminders, zoneOffset } from './reminders.mjs';

const day = 864e5, t0 = Date.now(), authDb = openAppDb(':memory:'), mailed = [];
const fakeReq = (fwd, ip = '127.0.0.1') => ({ headers: { 'x-forwarded-for': fwd }, socket: { remoteAddress: ip } });
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }), jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1' };
const auth = createAuth({ db: authDb, ownerEmail: 'boss@x.test', mailer: { sendCode: (to, code) => mailed.push({ to, code }) }, publicUrl: 'https://app.test', clientIds: { google: ['web-id'] }, jwks: async () => [jwk] });
let s1;

test('sign-in codes: limited per address, spent by wrong tries, sessions kept hashed; Google tokens checked before an identity is linked', async () => {
  assert.deepEqual(auth.enabled, ['google']);
  for (let i = 0; i < 20; i++) await auth.startEmail(fakeReq(`10.0.0.${i}`), `s${i}@x.test`);
  await assert.rejects(auth.startEmail(fakeReq('10.0.0.99'), 's99@x.test'), { status: 429 });
  assert.equal(mailed.length, 20);
  await assert.rejects(auth.startEmail(fakeReq('1.1.1.1'), 'not-an-email'), { status: 400 });
  const code = mailed[0].code, wrong = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 4; i++) assert.throws(() => auth.verifyEmail('s0@x.test', wrong), { status: 400 });
  assert.throws(() => auth.verifyEmail('s0@x.test', wrong), { status: 429 });
  assert.throws(() => auth.verifyEmail('s0@x.test', code), /expired/);  // five wrong tries spent the code
  s1 = auth.verifyEmail('S1@x.test ', mailed[1].code);
  assert.equal(s1.email, 's1@x.test');
  assert.equal(auth.verifyEmail('boss@x.test', (await auth.startEmail({ headers: {}, socket: { remoteAddress: '10.9.9.9' } }, 'boss@x.test'), mailed.at(-1).code)).id, 'owner');
  const headers = {}, res = { appendHeader: (k, v) => { (headers[k] ||= []).push(v); } };
  auth.startSession({ headers: {}, socket: {} }, res, s1);
  const sid = headers['Set-Cookie'][0].match(/^sid=([^;]+)/)[1];
  assert.equal(auth.userOf({ headers: { cookie: `sid=${sid}` } }).id, s1.id);
  assert.equal(authDb.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE token_hash = ?').get(sid).n, 0);

  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const token = (claims) => { const hp = `${b64({ alg: 'RS256', kid: 'k1' })}.${b64(claims)}`; return `${hp}.${sign('RSA-SHA256', Buffer.from(hp), privateKey).toString('base64url')}`; };
  const good = { iss: 'https://accounts.google.com', aud: 'web-id', sub: 'g-1', email: 'S1@x.test', email_verified: true, nonce: 'n1', exp: Date.now() / 1000 + 600 };
  assert.deepEqual(await auth.verifyIdToken('google', token(good), 'n1'), { subject: 'g-1', email: 's1@x.test', name: undefined });
  for (const [bad, why] of [[{ aud: 'other-app' }, /another app/], [{ nonce: 'n2' }, /nonce/], [{ exp: 1 }, /expired/], [{ iss: 'https://evil.test' }, /issuer/], [{ email_verified: false }, /verified/]]) {
    await assert.rejects(auth.verifyIdToken('google', token({ ...good, ...bad }), 'n1'), why);
  }
  await assert.rejects(auth.verifyIdToken('google', token(good).replace(/\.(.)([^.]+)$/, (_, c, rest) => `.${c === 'A' ? 'B' : 'A'}${rest}`), 'n1'), /signature/);
  await assert.rejects(auth.verifyIdToken('apple', token(good), 'n1'), { status: 404 });
  assert.equal(auth.userForIdentity('google', { subject: 'g-1', email: 's1@x.test' }).id, s1.id);  // linked by verified email
  assert.equal(auth.userForIdentity('google', { subject: 'g-1', email: 'changed@x.test' }).id, s1.id);  // then by identity
  assert.notEqual(auth.userForIdentity('google', { subject: 'g-2', email: 'new@x.test', name: 'New' }).id, s1.id);
  // Phone apps: the nonce is ours and works once, so a copied token signs nobody in; the name Apple gives once is kept
  assert.deepEqual(auth.native, { google: { webClientId: 'web-id', iOSClientId: undefined }, apple: false });
  const n3 = auth.nativeNonce(fakeReq('2.2.2.2'));
  const native3 = await auth.nativeSignIn('google', { idToken: token({ ...good, sub: 'g-3', email: 'n3@x.test', nonce: n3 }), nonce: n3, name: '  Ada   Lovelace ' });
  assert.equal(native3.email, 'n3@x.test');
  assert.equal(authDb.db.prepare('SELECT name FROM users WHERE id = ?').get(native3.id).name, 'Ada Lovelace');
  await assert.rejects(auth.nativeSignIn('google', { idToken: token({ ...good, sub: 'g-3', nonce: n3 }), nonce: n3 }), /expired/);
  await assert.rejects(auth.nativeSignIn('google', { idToken: token(good), nonce: 'n1' }), /expired/);  // a nonce we never issued
  const n4 = auth.nativeNonce(fakeReq('2.2.2.2'));
  await assert.rejects(auth.nativeSignIn('google', { idToken: token({ ...good, nonce: 'other' }), nonce: n4 }), /nonce/);
  await assert.rejects(auth.nativeSignIn('google', { idToken: token({ ...good, nonce: n4 }), nonce: n4 }), /expired/);  // a failed try spends it too
  assert.throws(() => createAuth({ db: authDb, ownerEmail: 's1@x.test', mailer: {} }), /already belongs/);
});

test('a code that could not be mailed is not kept, and two requests at once send one', async () => {
  const aDb = openAppDb(':memory:');
  let failMail = true, fakeNow = 1_700_000_000_000, holdMail = null;
  const sentCodes = [];
  const aAuth = createAuth({
    db: aDb, ownerEmail: 'owner@rh.test', now: () => fakeNow,
    mailer: { sendCode: async (to, code) => { if (holdMail) await holdMail; if (failMail) throw new Error('smtp down'); sentCodes.push({ to, code }); } },
  });
  await assert.rejects(aAuth.startEmail({ headers: {}, socket: { remoteAddress: '9.9.9.9' } }, 'fail@rh.test'), /smtp down/);
  assert.throws(() => aAuth.verifyEmail('fail@rh.test', '123456'), /expired/, 'failed mail must not persist code');
  failMail = false;
  // Concurrent startEmail for the same email hits resend cooldown instead of double-sending
  let releaseMail;
  holdMail = new Promise((r) => { releaseMail = r; });
  const pFirst = aAuth.startEmail({ headers: {}, socket: { remoteAddress: '7.7.7.7' } }, 'race@rh.test');
  const pSecond = await aAuth.startEmail({ headers: {}, socket: { remoteAddress: '7.7.7.7' } }, 'race@rh.test');
  assert.equal(pSecond.resendIn, 30);
  releaseMail(); holdMail = null;
  await pFirst;
  assert.equal(sentCodes.filter((x) => x.to === 'race@rh.test').length, 1, 'concurrent startEmail must send only once');
  // Same IP & email can immediately retry without hitting resend cooldown or losing a rate-limit slot
  for (let i = 0; i < 20; i++) await aAuth.startEmail({ headers: {}, socket: { remoteAddress: '9.9.9.9' } }, `ok${i}@rh.test`);
  await assert.rejects(aAuth.startEmail({ headers: {}, socket: { remoteAddress: '9.9.9.9' } }, 'ok20@rh.test'), { status: 429 });
  aDb.close();
});

test('passwords: the email is proven first, hashes never leave, logins are limited', async () => {
  const mailedBefore = mailed.length;
  const pwReq = (ip = '10.8.8.8') => ({ headers: {}, socket: { remoteAddress: ip } });
  assert.deepEqual(await auth.continueEmail(pwReq(), 'fresh@x.test'), { next: 'signup' });
  assert.equal(mailed.length, mailedBefore);  // new email does not send a code automatically
  const existingCode = await auth.continueEmail(pwReq('10.8.8.7'), 's1@x.test');
  assert.equal(existingCode.next, 'code');
  assert.equal(mailed.length, mailedBefore + 1);
  await assert.rejects(auth.registerPassword(pwReq(), 'fresh@x.test', '1234567'), { status: 400 });
  await assert.rejects(auth.registerPassword(pwReq(), 's1@x.test', 'pass1234'), (e) => e.status === 409 && e.code === 'exists_code');
  // Sign-up proves the email first: without its code there is no account, so nobody can set a password on an
  // address they don't own and keep it once the owner signs in by code, Google or Apple.
  assert.deepEqual(await auth.registerPassword(pwReq(), 'Fresh@x.test', 'pass1234'), { next: 'code', resendIn: 30 });
  assert.equal(mailed.length, mailedBefore + 2);
  assert.equal(authDb.getUserByEmail('fresh@x.test'), null);
  const freshCode = mailed.at(-1).code, wrongCode = String((Number(freshCode) + 1) % 1e6).padStart(6, '0');
  await assert.rejects(auth.registerPassword(pwReq(), 'fresh@x.test', 'pass1234', wrongCode), { status: 400 });
  const pwUser = await auth.registerPassword(pwReq(), 'Fresh@x.test', 'pass1234', freshCode);
  assert.equal(pwUser.email, 'fresh@x.test');
  assert.ok(pwUser.password_hash && pwUser.salt && pwUser.password_hash !== 'pass1234');
  assert.deepEqual(await auth.continueEmail(pwReq(), 'fresh@x.test'), { next: 'password' });
  assert.equal(mailed.length, mailedBefore + 2);  // password account does not send a code automatically
  await assert.rejects(auth.registerPassword(pwReq(), 'fresh@x.test', 'other999'), (e) => e.status === 409 && e.code === 'exists_password');
  await assert.rejects(auth.loginPassword(pwReq(), 'fresh@x.test', 'wrong123'), { status: 401 });
  await assert.rejects(auth.loginPassword(pwReq(), 'nobody@x.test', 'pass1234'), { status: 401 });
  await assert.rejects(auth.loginPassword(pwReq(), 's1@x.test', 'pass1234'), { status: 401 });
  assert.equal((await auth.loginPassword(pwReq(), 'FRESH@x.test', 'pass1234')).id, pwUser.id);
  const pwHeaders = {}, pwRes = { appendHeader: (k, v) => { (pwHeaders[k] ||= []).push(v); } };
  auth.startSession({ headers: {}, socket: {} }, pwRes, pwUser);
  const pwSid = pwHeaders['Set-Cookie'][0].match(/^sid=([^;]+)/)[1];
  const sessUser = auth.userOf({ headers: { cookie: `sid=${pwSid}` } });
  assert.equal(sessUser.has_password, 1);
  assert.equal('password_hash' in sessUser, false);
  assert.equal('salt' in sessUser, false);
  const expPw = authDb.exportUser(pwUser.id);
  assert.equal('password_hash' in expPw.user, false);
  assert.equal('salt' in expPw.user, false);
  for (let i = 0; i < 10; i++) await assert.rejects(auth.loginPassword(pwReq(`10.7.0.${i}`), 'fresh@x.test', 'wrong123'), { status: 401 });
  await assert.rejects(auth.loginPassword(pwReq('10.7.0.99'), 'fresh@x.test', 'pass1234'), { status: 429 });
  // Forgot password: a fresh emailed 6-digit code resets an existing password and signs out other sessions.
  const otherHeaders = {}, otherRes = { appendHeader: (k, v) => { (otherHeaders[k] ||= []).push(v); } };
  auth.startSession({ headers: {}, socket: {} }, otherRes, pwUser);
  const otherSid = otherHeaders['Set-Cookie'][0].match(/^sid=([^;]+)/)[1];
  await auth.startEmail(pwReq('10.8.8.9'), 'fresh@x.test');
  const resetCode = mailed.at(-1).code;
  await assert.rejects(auth.setPassword({ headers: { cookie: `sid=${pwSid}` }, socket: {} }, pwUser.id, { code: '000000', newPassword: 'newpass99' }), { status: 400 });
  await auth.setPassword({ headers: { cookie: `sid=${pwSid}` }, socket: {} }, pwUser.id, { code: resetCode, newPassword: 'newpass99' });
  assert.ok(auth.userOf({ headers: { cookie: `sid=${pwSid}` } }));
  assert.equal(auth.userOf({ headers: { cookie: `sid=${otherSid}` } }), null);
  assert.equal((await auth.loginPassword(pwReq('10.7.0.99'), 'fresh@x.test', 'newpass99')).id, pwUser.id);
});

const planNow = (id) => planOf(authDb.getUserById(id)).id;
const signed = (event, header, sign) => { const body = JSON.stringify(event); return Object.assign(Readable.from([Buffer.from(body)]), { method: 'POST', headers: { [header]: sign(body) } }); };
const deliver = async (billing, name, req) => { const res = { writeHead: (code) => { res.code = code; return res; }, setHeader() {}, end() {} }; await billing.route(req, res, new URL(`https://app.test/api/billing/${name}`)); return res.code; };

test('a late report never undoes a newer one, and unknown students are ignored', () => {
  const billing = createBilling({ db: authDb });
  const sub = (status, at, periodEnd = t0 + 30 * day) => ({ provider: 'paddle', ref: 'sub_1', userId: s1.id, period: 'month', status, renews: true, periodEnd, at });
  billing.apply(sub('active', t0));
  assert.equal(planNow(s1.id), 'plus');
  billing.apply(sub('ended', t0 + 2000));
  billing.apply(sub('active', t0 + 1000));  // an older report, delivered late
  assert.equal(planNow(s1.id), 'free');
  billing.apply({ ...sub('active', t0), userId: 'nobody' });
});

test('Paddle: signed webhooks only; the server opens checkouts, moves a month to a year and stops paying for a deleted account', async () => {
  const paddleSign = (body, ts = Math.floor(Date.now() / 1000), key = 'whsec') => `ts=${ts};h1=${createHmac('sha256', key).update(`${ts}:${body}`).digest('hex')}`;
  assert.ok(verifyPaddleSignature(Buffer.from('{}'), paddleSign('{}'), 'whsec'));
  assert.ok(verifyPaddleSignature(Buffer.from('{}'), `${paddleSign('{}', undefined, 'old')};${paddleSign('{}').split(';')[1]}`, 'whsec'));  // secret rotation
  assert.ok(!verifyPaddleSignature(Buffer.from('{}'), paddleSign('{}', undefined, 'other'), 'whsec'));
  assert.ok(!verifyPaddleSignature(Buffer.from('{}'), paddleSign('{}', Math.floor(Date.now() / 1000) - 3600), 'whsec'));
  assert.ok(!verifyPaddleSignature(Buffer.from('{"x":1}'), paddleSign('{}'), 'whsec'));
  const calls = [];
  const paddleFetch = async (u, o) => {
    calls.push([o.method, u.replace('https://sandbox-api.paddle.com', ''), o.body && JSON.parse(o.body)]);
    const data = u.endsWith('/transactions') ? { id: 'txn_1' } : o.method === 'GET' ? { customer_id: 'ctm_1' } : { urls: { general: { overview: 'https://portal.test/x' } } };
    return { ok: true, json: async () => ({ data }) };
  };
  assert.throws(() => createPaddle({ prices: 'pri_m:month' }), /monthly and a yearly/);
  const paddle = createPaddle({ secret: 'whsec', apiKey: 'k', clientToken: 'ct', prices: 'pri_m:month,pri_y:year,pri_old:month', fetch: paddleFetch });
  assert.deepEqual(paddle.shop, { clientToken: 'ct', env: 'sandbox', prices: { month: 'pri_m', year: 'pri_y' } });
  const student = authDb.createUser({ id: 'u-paddle', email: 'pay@x.test', name: 'Pay' }), ends = new Date(t0 + 30 * day).toISOString();
  let minute = 0;
  const hook = (status, { price = 'pri_m', type = 'subscription.updated', ...data } = {}) => signed({ event_type: type, occurred_at: new Date(t0 + 60e3 * minute++).toISOString(),
    data: { id: 'sub_9', status, custom_data: { userId: student.id }, items: [{ price: { id: price } }], current_billing_period: { ends_at: ends }, ...data } }, 'paddle-signature', paddleSign);
  assert.equal(await paddle.parseWebhook(hook('completed', { type: 'transaction.completed' })), null);
  await assert.rejects(paddle.parseWebhook(hook('active', { price: 'pri_unknown' })), /no known price/);
  const forged = hook('active'); forged.headers['paddle-signature'] = paddleSign('{}');
  await assert.rejects(paddle.parseWebhook(forged), { status: 401 });

  const billing = createBilling({ db: authDb, web: paddle }), send = (...a) => deliver(billing, 'paddle', hook(...a));
  assert.deepEqual(await billing.checkout(student, 'year'), { transactionId: 'txn_1', email: 'pay@x.test' });
  assert.deepEqual(calls.at(-1), ['POST', '/transactions', { items: [{ price_id: 'pri_y', quantity: 1 }], custom_data: { userId: student.id } }]);
  await assert.rejects(billing.checkout(student, 'week'), { status: 400 });
  assert.equal(await send('active', { price: 'pri_old' }), 200);  // someone on an earlier price
  assert.deepEqual(accountSummary(authDb, authDb.getUserById(student.id)).subscription, { provider: 'paddle', status: 'active', period: 'month', periodEnd: Date.parse(ends), renews: true });
  await assert.rejects(billing.checkout(student, 'month'), { status: 409 });
  assert.deepEqual(await billing.checkout(student, 'year'), { changed: true });
  assert.deepEqual(calls.at(-1), ['PATCH', '/subscriptions/sub_9', { items: [{ price_id: 'pri_y', quantity: 1 }], proration_billing_mode: 'prorated_immediately' }]);
  assert.deepEqual(await billing.manage(student), { url: 'https://portal.test/x' });
  await send('active', { scheduled_change: { action: 'cancel' } });
  assert.equal(accountSummary(authDb, authDb.getUserById(student.id)).subscription.renews, false);
  assert.equal(planNow(student.id), 'plus');  // cancelled, but paid until the end of the month
  await billing.close(student);
  assert.deepEqual(calls.at(-1), ['POST', '/subscriptions/sub_9/cancel', { effective_from: 'immediately' }]);
  await send('canceled');
  assert.equal(planNow(student.id), 'free');
  const asked = calls.length; await billing.close(student);
  assert.equal(calls.length, asked);  // nothing left to cancel
});

test('App Store and Google Play: a signed webhook has the student\'s purchases read again, whatever happened to them', async () => {
  const rcSign = (body, t = Math.floor(Date.now() / 1000), key = 'rcsec') => `t=${t},v1=${createHmac('sha256', key).update(`${t}.${body}`).digest('hex')}`;
  assert.ok(verifyRevenueCatSignature(Buffer.from('{}'), rcSign('{}'), 'rcsec'));
  assert.ok(!verifyRevenueCatSignature(Buffer.from('{}'), rcSign('{}', undefined, 'x'), 'rcsec'));
  assert.ok(!verifyRevenueCatSignature(Buffer.from('{}'), rcSign('{}', Math.floor(Date.now() / 1000) - 3600), 'rcsec'));
  const bought = {}, asked = [];
  const stores = createRevenueCat({ secret: 'rcsec', apiKey: 'sk_1', keys: { ios: 'appl_1', android: 'goog_1' }, fetch: async (u, o) => {
    const id = decodeURIComponent(u.split('/').pop()); asked.push([id, o.headers.Authorization]);
    return { ok: true, json: async () => ({ request_date_ms: Date.now(), subscriber: { subscriptions: bought[id] || {} } }) };
  } });
  const billing = createBilling({ db: authDb, stores }), a = authDb.createUser({ id: 'u-a', email: 'a@x.test', name: 'A' }), b = authDb.createUser({ id: 'u-b', email: 'b@x.test', name: 'B' });
  const tell = (event) => deliver(billing, 'revenuecat', signed({ api_version: '1.0', event }, 'x-revenuecat-webhook-signature', rcSign));
  const sub = (extra = {}) => ({ store: 'app_store', expires_date: new Date(t0 + 30 * day).toISOString(), store_transaction_id: 1000001, refunded_at: null, billing_issues_detected_at: null, unsubscribe_detected_at: null, ...extra });
  const on = (id) => accountSummary(authDb, authDb.getUserById(id)).subscription;

  bought[a.id] = { plus_monthly: sub() };
  assert.equal(await tell({ type: 'INITIAL_PURCHASE', app_user_id: a.id }), 200);
  assert.deepEqual(asked, [[a.id, 'Bearer sk_1']]);
  assert.deepEqual(on(a.id), { provider: 'apple', status: 'active', period: 'month', periodEnd: Date.parse(new Date(t0 + 30 * day).toISOString()), renews: true });
  bought[a.id] = { plus_monthly: sub({ unsubscribe_detected_at: '2026-12-01T00:00:00Z' }) };
  await tell({ type: 'CANCELLATION', app_user_id: a.id });
  assert.deepEqual([planNow(a.id), on(a.id).renews], ['plus', false]);  // it only stops renewing
  bought[a.id] = { plus_monthly: sub({ expires_date: new Date(t0 - day).toISOString(), grace_period_expires_date: new Date(t0 + 3 * day).toISOString(), billing_issues_detected_at: '2026-12-01T00:00:00Z' }) };
  await tell({ type: 'BILLING_ISSUE', app_user_id: a.id });
  assert.deepEqual([planNow(a.id), on(a.id).status], ['plus', 'past_due']);  // kept through the store's grace period
  bought[a.id] = { plus_monthly: sub({ refunded_at: '2026-12-02T00:00:00Z' }) };
  await tell({ type: 'CANCELLATION', cancel_reason: 'CUSTOMER_SUPPORT', app_user_id: a.id });
  assert.equal(planNow(a.id), 'free');

  // Google Play names the period in the base plan. A purchase restored on another account leaves the first one.
  bought[a.id] = { plus: sub({ store: 'play_store', product_plan_identifier: 'yearly', store_transaction_id: 'GPA.1', expires_date: new Date(t0 + 365 * day).toISOString() }) };
  await billing.sync(a.id);
  assert.deepEqual([on(a.id).provider, on(a.id).period], ['google', 'year']);
  bought[b.id] = bought[a.id]; bought[a.id] = {};
  await tell({ type: 'TRANSFER', transferred_from: [a.id], transferred_to: [b.id, '$RCAnonymousID:x'] });
  assert.deepEqual([planNow(a.id), planNow(b.id)], ['free', 'plus']);
  assert.equal(await tell({ type: 'TEST', app_user_id: 'someone-else' }), 200);
  const forged = signed({ event: { app_user_id: a.id } }, 'x-revenuecat-webhook-signature', () => rcSign('{}'));
  await assert.rejects(deliver(billing, 'revenuecat', forged), { status: 401 });

  // A plan bought in a store is changed there, never doubled on the web.
  const both = createBilling({ db: authDb, stores, web: { checkout: () => assert.fail('a second subscription'), shop: {} } });
  await assert.rejects(both.checkout(authDb.getUserById(b.id), 'month'), /store where you subscribed/);
  await assert.rejects(both.manage(authDb.getUserById(b.id)), /store where you subscribed/);
  assert.deepEqual(accountSummary(authDb, b, both.shop).shop, { paddle: {}, stores: { ios: 'appl_1', android: 'goog_1' } });
  await assert.rejects(createBilling({ db: authDb }).sync(a.id), { status: 404 });
  assert.equal(await deliver(createBilling({ db: authDb }), 'paddle', signed({}, 'x', () => '')), 404);
});

test('plans: Plus until the paid time ends, a day more while a renewal is on its way; credits, messages and a dollar cap', () => {
  const now = Date.now(), sub = (days, extra = {}) => ({ status: 'active', renews: 1, periodEnd: now + days * day, ...extra });
  assert.equal(planOf({ id: 'u', plan: 'plus', plan_until: now + day }).id, 'plus');
  assert.equal(planOf({ id: 'u', plan: 'plus', plan_until: now - 1 }).id, 'free');
  assert.equal(planOf({ id: 'u', plan: 'free', role: 'unlimited' }).id, 'unlimited');
  assert.ok(allows(PLANS.unlimited, { lessonsMonth: 1e6, turnsDay: 1e6, usdMonth: 1e6 }, 'lesson').ok);
  assert.equal(planOf({ id: 'u', plan: 'owner', plan_until: now + day }).id, 'free');
  assert.equal(planOf({ id: 'owner', role: 'owner' }).id, 'owner');
  assert.equal(currentOf([sub(30, { status: 'ended' }), sub(-2)], now), null);
  assert.ok(currentOf([sub(-0.5)], now));
  assert.equal(currentOf([sub(-0.5, { renews: 0 })], now), null);
  assert.equal(currentOf([sub(10), sub(300, { ref: 'long' }), sub(400, { status: 'ended' })], now).ref, 'long');
  const quiet = { lessonsMonth: 0, turnsDay: 0, usdMonth: 0 };
  assert.equal(allows(PLANS.free, quiet, 'lesson').ok, true);
  assert.match(allows(PLANS.free, { ...quiet, lessonsMonth: 5 }, 'lesson').error, /all 5 of your credits/);
  assert.equal(allows(PLANS.plus, { ...quiet, lessonsMonth: 5 }, 'lesson').ok, true);
  assert.equal(allows(PLANS.free, { ...quiet, usdMonth: PLANS.free.monthlyUsd }, 'practice').status, 402);
  assert.equal(allows(PLANS.free, { ...quiet, turnsDay: PLANS.free.dailyTurns }, 'turn').status, 402);
  assert.equal(allows(PLANS.free, { ...quiet, turnsDay: PLANS.free.dailyTurns }, 'practice').ok, true);
  const capDb = openAppDb(':memory:', { dailyUsdCap: 0.01 });
  capDb.recordUsage({ userId: 'u0', kind: 'lesson', usage: { cost: 0.02 } });
  for (const kind of ['lesson', 'turn', 'practice']) assert.equal(quotaCheck(capDb, { id: 'u1', role: 'student', plan: 'plus' }, kind).status, 503);
  assert.equal(quotaCheck(capDb, { id: 'owner', role: 'owner' }, 'lesson').ok, true);
  capDb.close();
});

test('deleting a student removes every row of theirs; the owner stays', () => {
  authDb.recordUsage({ userId: s1.id, kind: 'lesson', usage: { cost: 0.01 } });
  assert.ok(authDb.userTables().some((t) => t.name === 'subscriptions'));
  assert.equal(authDb.exportUser(s1.id).subscriptions.length, 1);
  authDb.deleteUser(s1.id);
  assert.equal(authDb.getUserById(s1.id), null);
  for (const t of authDb.userTables()) assert.equal(authDb.db.prepare(`SELECT COUNT(*) AS n FROM ${t.name} WHERE ${t.col} = ?`).get(s1.id).n, 0, t.name);
  assert.throws(() => authDb.deleteUser('owner'), /owner/);
  authDb.close();
});

test('codes by Cloudflare Email Service: refused without its settings, one request a code', async () => {
  assert.throws(() => createMailer({ mode: 'cloudflare', env: {} }), /CF_ACCOUNT_ID/);
  const realFetch = globalThis.fetch, sent = [];
  globalThis.fetch = async (u, o) => { sent.push([u, JSON.parse(o.body)]); return { ok: sent.length === 1, text: async () => 'nope' }; };
  try {
    const cf = createMailer({ mode: 'cloudflare', from: 'codes@ex.test', env: { CF_ACCOUNT_ID: 'acc', CF_EMAIL_TOKEN: 'tok' } });
    await cf.sendCode('s@x.test', '123456');
    assert.equal(sent[0][0], 'https://api.cloudflare.com/client/v4/accounts/acc/email/sending/send');
    assert.match(sent[0][1].text, /123456/);
    await assert.rejects(cf.sendCode('s@x.test', '654321'), { status: 502 });
  } finally { globalThis.fetch = realFetch; }
});

test('reminders fire once when due, repeat at the same local time across a clock change, and skip what an outage missed', () => {
  // Repeats keep their local time of day: across a daylight-saving change for a named zone, fixed for an offset.
  assert.deepEqual([zoneOffset('Europe/Istanbul', Date.UTC(2026, 11, 10)), zoneOffset('Europe/Berlin', Date.UTC(2026, 0, 15)),
    zoneOffset('Europe/Berlin', Date.UTC(2026, 6, 15)), zoneOffset(-180, 0)], [-180, -60, -120, -180]);
  const friday7pm = Date.UTC(2026, 2, 27, 18); // 19:00 in Berlin; the clocks go forward on Sunday 29 March
  const fires = [];
  for (let t = friday7pm, i = 0; i < 3; i++) fires.push(t = nextFire(t, 'weekdays', 'Europe/Berlin', t));
  assert.deepEqual(fires.map((t) => new Date(t).getUTCDay()), [1, 2, 3]);
  assert.deepEqual(fires.map((t) => new Date(t - zoneOffset('Europe/Berlin', t) * 6e4).getUTCHours()), [19, 19, 19]);
  assert.equal(nextFire(friday7pm, 'weekly', -60, friday7pm), friday7pm + 7 * 864e5);
  assert.equal(nextFire(Date.UTC(2020, 0, 1, 9), 'daily', 0, Date.UTC(2026, 0, 1, 10)), Date.UTC(2026, 0, 2, 9)); // after a long outage

  // Per student, sorted by the next fire; sent once when due; a repeat moves on; what fired stays a day in `recent`;
  // one missed by more than 12 hours (the server was down) is not sent late.
  let now = Date.UTC(2026, 11, 10, 12);
  const sent = [], rm = openReminders(new DatabaseSync(':memory:'), { deliver: (uid, r) => sent.push([uid, 'reminder', r.text]), now: () => now });
  rm.add('s1', { text: 'Review molarity', at: now + 3600e3 });
  const drill = rm.add('s1', { text: 'Weekday drill', at: now + 600e3, repeat: 'weekdays', tz: 'Europe/Istanbul', courseId: 'c1' });
  rm.add('s2', { text: 'Not yours', at: now + 60e3 });
  assert.deepEqual(rm.list('s1').map((r) => [r.text, r.repeat, r.courseId]), [['Weekday drill', 'weekdays', 'c1'], ['Review molarity', null, null]]);
  assert.throws(() => rm.add('s1', { text: 'Too late', at: now - 3600e3 }), /already passed/);
  assert.throws(() => rm.add('s1', { text: 'x', at: now, repeat: 'hourly' }), /repeat/);
  assert.throws(() => rm.add('s1', { text: 'x', at: now, tz: 'Mars/Olympus' }), /time zone/);
  now += 700e3; rm.start();
  assert.deepEqual(sent, [['s2', 'reminder', 'Not yours'], ['s1', 'reminder', 'Weekday drill']]);
  assert.equal(rm.list('s1').find((r) => r.id === drill.id).at, drill.at + 864e5);
  now += 3600e3; rm.start();
  assert.deepEqual([rm.recent('s1').map((r) => r.text), rm.list('s1').map((r) => r.id)], [['Review molarity', 'Weekday drill'], [drill.id]]);
  assert.deepEqual([rm.cancel('s2', drill.id), rm.cancel('s1', drill.id), rm.list('s1')], [false, true, []]);
  rm.add('s1', { text: 'Missed', at: now + 60e3 });
  now += 13 * 3600e3; sent.length = 0; rm.start();
  assert.deepEqual([sent, rm.list('s1'), rm.recent('s1').map((r) => r.text)], [[], [], ['Review molarity']]);
  rm.stop();
});

test('reminders reach the student\'s devices; one the push service forgot is dropped', async () => {
  const { createECDH, randomBytes: rb } = await import('node:crypto');
  const device = (n) => ({ endpoint: `https://push.example.test/${n}`, keys: { p256dh: (() => { const e = createECDH('prime256v1'); e.generateKeys(); return e.getPublicKey('base64url'); })(), auth: rb(16).toString('base64url') } });
  const db = new DatabaseSync(':memory:'), sent = [];
  let answer = () => Promise.resolve();
  const push = openPush(db, { send: (sub, body, opts) => { sent.push({ sub, body: JSON.parse(body), opts }); return answer(sub); }, log: () => {} });
  assert.equal(openPush(db).publicKey, push.publicKey); // one key pair, kept
  assert.throws(() => push.subscribe('s1', { endpoint: 'http://insecure.test/x', keys: {} }), /not a push subscription/);
  const [a, b] = [device('a'), device('b')];
  push.subscribe('s1', a); push.subscribe('s1', b); push.subscribe('s2', device('c'));
  assert.equal(await push.notify('s1', { title: 'Study reminder', body: 'Review molarity', url: '/' }), 2);
  assert.deepEqual(sent.map((x) => [x.sub.endpoint, x.body.body]), [[a.endpoint, 'Review molarity'], [b.endpoint, 'Review molarity']]);
  // The request the push service gets: the payload encrypted for the device, signed with the server's key.
  const req = webpush.generateRequestDetails(a, JSON.stringify(sent[0].body), sent[0].opts);
  assert.equal(req.headers['Content-Encoding'], 'aes128gcm');
  assert.match(req.headers.Authorization, new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${push.publicKey}$`));
  // A device the push service no longer knows is dropped; another failure keeps it.
  answer = (sub) => (sub.endpoint === a.endpoint ? Promise.reject(Object.assign(new Error('gone'), { statusCode: 410 })) : Promise.reject(Object.assign(new Error('busy'), { statusCode: 503 })));
  assert.equal(await push.notify('s1', { title: 't', body: 'b' }), 0);
  sent.length = 0; answer = () => Promise.resolve();
  assert.equal(await push.notify('s1', { title: 't', body: 'b' }), 1);
  assert.deepEqual(sent.map((x) => x.sub.endpoint), [b.endpoint]);
  assert.deepEqual([push.unsubscribe('s2', b.endpoint), push.unsubscribe('s1', b.endpoint), await push.notify('s1', {})], [false, true, 0]);
  for (let i = 0; i < 12; i++) push.subscribe('s3', device(`d${i}`));
  assert.equal(await push.notify('s3', {}), 10); // the oldest devices go past the limit
  // Production VAPID keys from env stay out of SQLite (and clear any old key stored there).
  const envKeys = webpush.generateVAPIDKeys(), envSent = [];
  const envPush = openPush(db, { vapid: envKeys, subject: 'mailto:support@grademaxx.app', send: (sub, body, opts) => { envSent.push(opts); return Promise.resolve(); }, log: () => {} });
  assert.equal(envPush.publicKey, envKeys.publicKey);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM push_keys').get().n, 0);
  envPush.subscribe('s4', device('env'));
  assert.equal(await envPush.notify('s4', { title: 'Hi', body: 'There' }), 1);
  assert.equal(envSent[0].vapidDetails.subject, 'mailto:support@grademaxx.app');
});
