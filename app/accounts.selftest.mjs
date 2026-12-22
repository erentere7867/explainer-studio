// Accounts without a server: signing in, plans and payments, reminders and the notifications that carry them.
import assert from 'node:assert/strict';
import { createECDH, createHmac, generateKeyPairSync, randomBytes as rb, sign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import * as webpush from 'web-push';
import { runner } from '../engine/shared/testing.mjs';
import { createAuth } from './auth.mjs';
import { createPaddle, verifyPaddleSignature } from './billing-paddle.mjs';
import { createRevenueCat, verifyRevenueCatSignature } from './billing-revenuecat.mjs';
import { createBilling } from './billing.mjs';
import { openAppDb } from './db.mjs';
import { PLANS, accountSummary, allows, grantOf, normalizeEvent, planOf, quotaCheck } from './entitlements.mjs';
import { createMailer } from './mail.mjs';
import { openPush } from './push.mjs';
import { nextFire, openReminders, zoneOffset } from './reminders.mjs';

const { test, done } = runner(), day = 864e5, t0 = Date.now(), authDb = openAppDb(':memory:'), mailed = [];
const fakeReq = (fwd, ip = '127.0.0.1') => ({ headers: { 'x-forwarded-for': fwd }, socket: { remoteAddress: ip } });
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }), jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1' };
const auth = createAuth({ db: authDb, ownerEmail: 'boss@x.test', mailer: { sendCode: (to, code) => mailed.push({ to, code }) }, publicUrl: 'https://app.test', clientIds: { google: ['web-id'] }, jwks: async () => [jwk] });
let s1, shop, s3;

await test('sign-in codes: limited per address, spent by wrong tries, sessions kept hashed; Google tokens checked before an identity is linked', async () => {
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

await test('a code that could not be mailed is not kept, and two requests at once send one', async () => {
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

await test('passwords: the email is proven first, hashes never leave, logins are limited', async () => {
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
});

await test('a late event never undoes a newer one, and unknown students are ignored', () => {
  // Billing: events from any provider set the plan; an older event never undoes a newer one
  const billing = createBilling({ db: authDb });
  const ev = (status, at, periodEnd = t0 + 30 * day) => ({ provider: 'paddle', ref: 'sub_1', userId: s1.id, plan: 'plus', status, periodEnd, at });
  assert.deepEqual(billing.applyEvent(ev('active', t0)), { plan: 'plus', until: t0 + 30 * day });
  billing.applyEvent(ev('expired', t0 + 2000, t0 - 1));
  assert.equal(billing.applyEvent(ev('active', t0 + 1000)).plan, 'free');  // late duplicate of an older event
  assert.equal(authDb.getUserById(s1.id).plan, 'free');
  assert.deepEqual(billing.applyEvent({ ...ev('active', t0), userId: 'nobody' }), { ignored: 'no such student' });
});

await test('Paddle: signed webhooks only; the server opens checkouts, changes plans and links to the portal', async () => {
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
  const paddle = createPaddle({ secret: 'whsec', apiKey: 'k', clientToken: 'ct', prices: 'pri_p:plus,pri_q:pro', fetch: paddleFetch });
  const s2 = authDb.createUser({ id: 'u-paddle', email: 'pay@x.test', name: 'Pay' });
  const hook = (event_type, status, price = 'pri_p', userId = s2.id, at = new Date().toISOString()) => {
    const body = JSON.stringify({ event_type, occurred_at: at, data: { id: 'sub_9', status, custom_data: { userId }, items: [{ price: { id: price } }], current_billing_period: { ends_at: new Date(t0 + 30 * day).toISOString() } } });
    return Object.assign(Readable.from([Buffer.from(body)]), { headers: { 'paddle-signature': paddleSign(body) } });
  };
  const at = '2026-12-01T10:00:00.000Z';
  assert.deepEqual(await paddle.parseWebhook(hook('subscription.created', 'active', 'pri_p', s2.id, at)),
    [{ ref: 'sub_9', userId: s2.id, plan: 'plus', status: 'active', periodEnd: new Date(new Date(t0 + 30 * day).toISOString()).getTime(), at: Date.parse(at) }]);
  assert.equal((await paddle.parseWebhook(hook('subscription.paused', 'paused', 'pri_q')))[0].status, 'expired');
  assert.deepEqual(await paddle.parseWebhook(hook('transaction.completed', 'completed')), []);
  await assert.rejects(paddle.parseWebhook(hook('subscription.updated', 'active', 'pri_unknown')), /no known price/);
  const forged = hook('subscription.created', 'active'); forged.headers['paddle-signature'] = paddleSign('{}');
  await assert.rejects(paddle.parseWebhook(forged), (e) => e.status === 401);

  shop = createBilling({ db: authDb, adapters: { paddle } });
  assert.equal(shop.web, 'paddle');
  const opened = await shop.checkout(s2, 'plus');
  assert.equal(opened.transactionId, 'txn_1');
  assert.deepEqual(calls.at(-1), ['POST', '/transactions', { items: [{ price_id: 'pri_p', quantity: 1 }], custom_data: { userId: s2.id } }]);
  for (const e of await paddle.parseWebhook(hook('subscription.created', 'active'))) shop.applyEvent({ ...e, provider: 'paddle' });
  assert.equal(authDb.getUserById(s2.id).plan, 'plus');
  await assert.rejects(shop.checkout(s2, 'plus'), (e) => e.status === 409);
  assert.deepEqual(await shop.checkout(s2, 'pro'), { changed: true });
  assert.deepEqual(calls.at(-1), ['PATCH', '/subscriptions/sub_9', { items: [{ price_id: 'pri_q', quantity: 1 }], proration_billing_mode: 'prorated_immediately' }]);
  assert.deepEqual(await shop.manage(s2), { url: 'https://portal.test/x' });
  assert.deepEqual(calls.at(-1), ['POST', '/customers/ctm_1/portal-sessions', { subscription_ids: ['sub_9'] }]);
  await assert.rejects(shop.checkout(s2, 'free'), (e) => e.status === 400);
  // a plan bought in an app store is changed there, never doubled on the web
  s3 = authDb.createUser({ id: 'u-store', email: 'store@x.test', name: 'Store' });
  shop.applyEvent({ provider: 'apple', ref: 'otx_1', userId: s3.id, plan: 'pro', status: 'active', periodEnd: t0 + 30 * day, at: t0 });
  await assert.rejects(shop.checkout(s3, 'plus'), /store where you subscribed/);
  await assert.rejects(shop.manage(s3), /store where you subscribed/);
});

await test('RevenueCat: store subscriptions, signed, under the store\'s own name', async () => {
  const rcSign = (body, t = Math.floor(Date.now() / 1000), key = 'rcsec') => `t=${t},v1=${createHmac('sha256', key).update(`${t}.${body}`).digest('hex')}`;
  assert.ok(verifyRevenueCatSignature(Buffer.from('{}'), rcSign('{}'), 'rcsec'));
  assert.ok(!verifyRevenueCatSignature(Buffer.from('{}'), rcSign('{}', undefined, 'x'), 'rcsec'));
  assert.ok(!verifyRevenueCatSignature(Buffer.from('{}'), rcSign('{}', Math.floor(Date.now() / 1000) - 3600), 'rcsec'));
  const rc = createRevenueCat({ secret: 'rcsec' });
  const rcHook = (event) => { const body = JSON.stringify({ api_version: '1.0', event });
    return Object.assign(Readable.from([Buffer.from(body)]), { headers: { 'x-revenuecat-webhook-signature': rcSign(body) } }); };
  const s4 = authDb.createUser({ id: 'u-rc', email: 'rc@x.test', name: 'Rc' });
  const rcEv = (type, extra = {}) => ({ type, app_user_id: s4.id, store: 'PLAY_STORE', entitlement_ids: ['pro'], original_transaction_id: 'GPA.1',
    expiration_at_ms: t0 + 30 * day, event_timestamp_ms: t0, period_type: 'NORMAL', ...extra });
  const rcApply = async (ev) => { for (const e of await rc.parseWebhook(rcHook(ev))) shop.applyEvent({ provider: 'revenuecat', ...e }); return authDb.getUserById(s4.id).plan; };
  assert.deepEqual(await rc.parseWebhook(rcHook(rcEv('INITIAL_PURCHASE'))),
    [{ provider: 'google', ref: 'GPA.1', userId: s4.id, plan: 'pro', status: 'active', periodEnd: t0 + 30 * day, at: t0 }]);
  assert.equal(await rcApply(rcEv('INITIAL_PURCHASE')), 'pro');
  assert.equal(await rcApply(rcEv('CANCELLATION', { cancel_reason: 'UNSUBSCRIBE', event_timestamp_ms: t0 + 1 })), 'pro');  // kept until it expires
  assert.equal((await rc.parseWebhook(rcHook(rcEv('BILLING_ISSUE', { grace_period_expiration_at_ms: t0 + 3 * day }))))[0].periodEnd, t0 + 3 * day);
  assert.equal((await rc.parseWebhook(rcHook(rcEv('INITIAL_PURCHASE', { period_type: 'TRIAL', store: 'APP_STORE' }))))[0].provider, 'apple');
  assert.deepEqual(await rc.parseWebhook(rcHook(rcEv('TEST'))), []);
  assert.deepEqual(await rc.parseWebhook(rcHook(rcEv('INITIAL_PURCHASE', { app_user_id: '$RCAnonymousID:abc' }))), []);
  await assert.rejects(rc.parseWebhook(rcHook(rcEv('RENEWAL', { entitlement_ids: null }))), /entitlement/);
  await assert.rejects(shop.checkout(authDb.getUserById(s4.id), 'plus'), /store where you subscribed/);  // no second plan on the web
  assert.equal(await rcApply(rcEv('CANCELLATION', { cancel_reason: 'CUSTOMER_SUPPORT', event_timestamp_ms: t0 + 2 })), 'free');  // refunded
  const forgedRc = rcHook(rcEv('INITIAL_PURCHASE')); forgedRc.headers['x-revenuecat-webhook-signature'] = rcSign('{}');
  await assert.rejects(rc.parseWebhook(forgedRc), (e) => e.status === 401);
  assert.deepEqual(accountSummary(authDb, authDb.getUserById(s3.id), { checkout: 'paddle' }).subscription, { provider: 'apple', status: 'active' });
  assert.deepEqual(accountSummary(authDb, authDb.getUserById(s3.id), { storeKeys: { ios: 'appl_pub' } }).storeKeys, { ios: 'appl_pub' });  // public RevenueCat keys reach the app
});

await test('plans: paid until the period ends, the best paid-up subscription wins, a dollar cap backs the counts', () => {
  const now = Date.now();
  assert.equal(planOf({ id: 'u', plan: 'pro', plan_until: now + day }).id, 'pro');
  assert.equal(planOf({ id: 'u', plan: 'pro', plan_until: now - 1 }).id, 'free');
  assert.equal(planOf({ id: 'u', plan: 'pro' }).id, 'free');
  assert.equal(planOf({ id: 'u', plan: 'owner' }).id, 'free');
  assert.equal(planOf({ id: 'owner', role: 'owner' }).id, 'owner');
  assert.deepEqual(grantOf([
    { plan: 'plus', status: 'active', periodEnd: now + 30 * day },
    { plan: 'pro', status: 'canceled', periodEnd: now + 30 * day },
    { plan: 'pro', status: 'past_due', periodEnd: now + 3 * day, provider: 'paddle', ref: 'sub_2' },
    { plan: 'pro', status: 'active', periodEnd: now - day },
  ], now), { plan: 'pro', until: now + 3 * day, provider: 'paddle', ref: 'sub_2', status: 'past_due' });
  assert.deepEqual(grantOf([], now), { plan: 'free', until: null });
  assert.throws(() => normalizeEvent({ provider: 'paddle', ref: 's1', userId: 'u', plan: 'owner', status: 'active' }), /unknown plan/);
  assert.throws(() => normalizeEvent({ provider: 'paddle', ref: 's1', userId: 'u', plan: 'pro', status: 'paid' }), /unknown status/);
  assert.equal(normalizeEvent({ provider: 'paddle', ref: 's1', userId: 'u', plan: 'pro', status: 'active', periodEnd: '5' }).periodEnd, 5);
  const quiet = { lessonsMonth: 0, turnsDay: 0, usdMonth: 0 };
  assert.equal(allows(PLANS.free, quiet, 'lesson').ok, true);
  const spent = allows(PLANS.free, { ...quiet, usdMonth: PLANS.free.monthlyUsd }, 'turn');
  assert.equal(spent.status, 402);
  assert.equal(spent.upgrade, true);
  assert.equal(allows(PLANS.free, { ...quiet, usdMonth: PLANS.free.monthlyUsd }, 'practice').status, 402);
  assert.equal(allows(PLANS.free, { ...quiet, turnsDay: PLANS.free.dailyTurns }, 'practice').ok, true);
  assert.equal(allows(PLANS.pro, { ...quiet, lessonsMonth: PLANS.pro.monthlyLessons }, 'lesson').upgrade, false);
  const capDb = openAppDb(':memory:', { dailyUsdCap: 0.01 });
  capDb.recordUsage({ userId: 'u0', kind: 'lesson', usage: { cost: 0.02 } });
  for (const kind of ['lesson', 'turn', 'practice']) assert.equal(quotaCheck(capDb, { id: 'u1', role: 'student', plan: 'pro' }, kind).status, 503);
  assert.equal(quotaCheck(capDb, { id: 'owner', role: 'owner' }, 'lesson').ok, true);
  capDb.close();
});

await test('deleting a student removes every row of theirs; the owner stays', () => {
  authDb.recordUsage({ userId: s1.id, kind: 'lesson', usage: { cost: 0.01 } });
  assert.ok(authDb.userTables().some((t) => t.name === 'subscriptions'));
  assert.equal(authDb.exportUser(s1.id).subscriptions.length, 1);
  authDb.deleteUser(s1.id);
  assert.equal(authDb.getUserById(s1.id), null);
  for (const t of authDb.userTables()) assert.equal(authDb.db.prepare(`SELECT COUNT(*) AS n FROM ${t.name} WHERE ${t.col} = ?`).get(s1.id).n, 0, t.name);
  assert.throws(() => authDb.deleteUser('owner'), /owner/);
  authDb.close();
});

await test('codes by Cloudflare Email Service: refused without its settings, one request a code', async () => {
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

await test('reminders fire once when due, repeat at the same local time across a clock change, and skip what an outage missed', () => {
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

await test('reminders reach the student\'s devices; one the push service forgot is dropped', async () => {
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
});
done();
