// Accounts without passwords: a 6-digit code mailed to the student, or Google / Apple sign-in. A session is a random
// token in an HttpOnly cookie; the database keeps only its hash, so a leaked copy of the database signs nobody in.
import { createHash, createPublicKey, randomBytes, randomInt, timingSafeEqual, verify } from 'node:crypto';

const SESSION_DAYS = 60, CODE_MS = 10 * 60e3, CODE_TRIES = 5, RESEND_S = 30;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const fail = (status, message) => Object.assign(new Error(message), { status });

/** OpenID Connect providers. The id token comes back by form POST, so no client secret and no third-party script. */
export const PROVIDERS = {
  google: { authorize: 'https://accounts.google.com/o/oauth2/v2/auth', jwks: 'https://www.googleapis.com/oauth2/v3/certs',
    issuers: ['https://accounts.google.com', 'accounts.google.com'], scope: 'openid email profile', responseType: 'id_token' },
  apple: { authorize: 'https://appleid.apple.com/auth/authorize', jwks: 'https://appleid.apple.com/auth/keys',
    issuers: ['https://appleid.apple.com'], scope: 'name email', responseType: 'code id_token' },
};

async function fetchJwks(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10e3) });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return (await res.json()).keys || [];
}

export function createAuth({ db, ownerEmail = '', mailer, clientIds = {}, googleIosClientId = '', publicUrl = '', trustProxy = false, jwks = fetchJwks, now = Date.now }) {
  db.ensureOwner(ownerEmail);
  if (googleIosClientId) clientIds = { ...clientIds, google: [...(clientIds.google || []), googleIosClientId] };
  const enabled = Object.keys(PROVIDERS).filter((p) => clientIds[p]?.length && publicUrl);
  /** What the phone apps need to open the system sign-in sheet. Google's web client id (listed first) is Android's audience. */
  const native = { google: enabled.includes('google') ? { webClientId: clientIds.google[0], iOSClientId: googleIosClientId || undefined } : null, apple: enabled.includes('apple') };

  // ── rate limits: fixed windows per key, kept in memory (one server) ──────────────────────────────────────────────
  const hits = new Map();
  let lastSweep = 0;
  const sweepExpired = (t) => {
    if (t - lastSweep < 60e3) return;
    lastSweep = t;
    for (const [k, e] of hits) if (e.reset <= t) hits.delete(k);
    for (const [k, e] of codes) if (e.expires <= t) codes.delete(k);
    while (hits.size > 50000) hits.delete(hits.keys().next().value);
    while (codes.size > 10000) codes.delete(codes.keys().next().value);
  };
  const allow = (key, max, windowMs) => {
    const t = now();
    if (hits.size > 5000 || codes.size > 1000) sweepExpired(t);
    const e = hits.get(key);
    if (!e || e.reset <= t) { hits.set(key, { n: 1, reset: t + windowMs }); return true; }
    if (e.n >= max) return false;
    e.n++;
    return true;
  };
  const unhit = (key, entry = null) => {
    const e = hits.get(key);
    if (!e || (entry && e !== entry)) return;
    if (--e.n <= 0) hits.delete(key);
  };
  const clientIp = (req) => {
    const fwd = trustProxy && req.headers['x-forwarded-for'];
    return typeof fwd === 'string' && fwd.trim() ? fwd.split(',')[0].trim() : (req.socket?.remoteAddress || 'unknown');
  };

  // ── cookies and sessions ─────────────────────────────────────────────────────────────────────────────────────────
  const readCookie = (req, name) => {
    for (const part of (req.headers.cookie || '').split(/;\s*/)) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i) === name) { try { return decodeURIComponent(part.slice(i + 1)); } catch { return null; } }
    }
    return null;
  };
  const secure = (req) => !!req.socket?.encrypted || (trustProxy && /^https\b/i.test(String(req.headers['x-forwarded-proto'] || '')));
  const setCookie = (req, res, cookie) => res.appendHeader('Set-Cookie', cookie + (secure(req) ? '; Secure' : ''));

  function startSession(req, res, user) {
    const token = randomBytes(32).toString('base64url');
    db.createSession({ tokenHash: sha(token), userId: user.id, expiresAt: now() + SESSION_DAYS * 864e5 });
    setCookie(req, res, `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}`);
  }
  function endSession(req, res) {
    const sid = readCookie(req, 'sid');
    if (sid) db.deleteSession(sha(sid));
    setCookie(req, res, 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  }
  const userOf = (req) => { const sid = readCookie(req, 'sid'); return sid ? db.sessionUser(sha(sid)) : null; };

  // ── email code ───────────────────────────────────────────────────────────────────────────────────────────────────
  const codes = new Map();  // email -> { hash, expires, tries, sentAt }
  const cleanEmail = (e) => { const s = String(e || '').trim().toLowerCase(); if (!EMAIL_RE.test(s)) throw fail(400, 'Enter a valid email address.'); return s; };

  /** Mails a fresh code. Always answers the same way, so nobody can learn which emails have accounts. */
  async function startEmail(req, rawEmail) {
    const email = cleanEmail(rawEmail), prev = codes.get(email), ipKey = `ip:${clientIp(req)}`, mailKey = `mail:${email}`;
    if (prev && now() - prev.sentAt < RESEND_S * 1000) return { resendIn: Math.ceil((RESEND_S * 1000 - (now() - prev.sentAt)) / 1000) };
    if (!allow(ipKey, 20, 3600e3)) throw fail(429, 'Too many codes asked for. Try again in an hour.');
    const ipEntry = hits.get(ipKey);
    if (!allow(mailKey, 6, 3600e3)) { unhit(ipKey, ipEntry); throw fail(429, 'Too many codes asked for. Try again in an hour.'); }
    const mailEntry = hits.get(mailKey);
    const code = String(randomInt(0, 1e6)).padStart(6, '0'), sentAt = now();
    const entry = { hash: sha(`${email}:${code}`), expires: sentAt + CODE_MS, tries: 0, sentAt };
    codes.set(email, entry);
    try {
      await mailer.sendCode(email, code);
    } catch (e) {
      if (codes.get(email) === entry) {
        if (prev && prev.expires > now()) codes.set(email, prev);
        else codes.delete(email);
      }
      unhit(ipKey, ipEntry);
      unhit(mailKey, mailEntry);
      throw e;
    }
    return { resendIn: RESEND_S };
  }

  /** Checks the code and returns the account for that email, creating it on first sign-in. */
  function verifyEmail(rawEmail, rawCode) {
    const email = cleanEmail(rawEmail), entry = codes.get(email), code = String(rawCode || '').replace(/\D/g, '');
    if (!entry || entry.expires <= now()) { codes.delete(email); throw fail(400, 'That code has expired. Ask for a new one.'); }
    const ok = code.length === 6 && timingSafeEqual(Buffer.from(sha(`${email}:${code}`)), Buffer.from(entry.hash));
    if (!ok) {
      if (++entry.tries >= CODE_TRIES) { codes.delete(email); throw fail(429, 'Too many wrong codes. Ask for a new one.'); }
      throw fail(400, 'That code is not right. Check the email and try again.');
    }
    codes.delete(email);
    return db.getUserByEmail(email) || db.createUser({ email });
  }

  // ── Google and Apple ─────────────────────────────────────────────────────────────────────────────────────────────
  const keys = new Map();  // provider -> { at, list }
  async function keyFor(provider, kid) {
    let cached = keys.get(provider);
    if (!cached || now() - cached.at > 3600e3 || !cached.list.some((k) => k.kid === kid)) keys.set(provider, cached = { at: now(), list: await jwks(PROVIDERS[provider].jwks) });
    const jwk = cached.list.find((k) => k.kid === kid);
    if (!jwk) throw fail(401, 'unknown signing key');
    return createPublicKey({ key: jwk, format: 'jwk' });
  }

  /** Verifies a provider's id token (signature, issuer, audience, expiry, nonce) and returns who it names. */
  async function verifyIdToken(provider, token, nonce) {
    const cfg = PROVIDERS[provider], [h, p, s] = String(token || '').split('.');
    if (!cfg || !enabled.includes(provider)) throw fail(404, 'that sign-in is not set up');
    if (!h || !p || !s) throw fail(401, 'malformed id token');
    let header, claims;
    try { header = JSON.parse(Buffer.from(h, 'base64url')); claims = JSON.parse(Buffer.from(p, 'base64url')); } catch { throw fail(401, 'malformed id token'); }
    if (header.alg !== 'RS256') throw fail(401, 'unexpected token algorithm');
    if (!verify('RSA-SHA256', Buffer.from(`${h}.${p}`), await keyFor(provider, header.kid), Buffer.from(s, 'base64url'))) throw fail(401, 'bad token signature');
    if (!cfg.issuers.includes(claims.iss)) throw fail(401, 'wrong token issuer');
    if (![claims.aud].flat().some((a) => clientIds[provider].includes(a))) throw fail(401, 'token is for another app');
    if (!(Number(claims.exp) * 1000 > now())) throw fail(401, 'token has expired');
    if (!nonce || claims.nonce !== nonce) throw fail(401, 'token nonce does not match');
    if (!claims.email || String(claims.email_verified) !== 'true') throw fail(401, 'that account has no verified email');
    return { subject: String(claims.sub), email: String(claims.email).toLowerCase(), name: claims.name };
  }

  /** The account a provider identity signs in to: linked before, or matched by its verified email, or new. */
  function userForIdentity(provider, { subject, email, name }) {
    const known = db.userByIdentity(provider, subject);
    if (known) return known;
    const user = db.getUserByEmail(email) || db.createUser({ email, name });
    db.addIdentity(provider, subject, user.id);
    return user;
  }

  /** Where to send the browser to sign in with a provider; state and nonce ride in a short-lived cookie. */
  function providerRedirect(res, provider) {
    if (!enabled.includes(provider)) throw fail(404, 'that sign-in is not set up');
    const state = randomBytes(16).toString('base64url'), nonce = randomBytes(16).toString('base64url'), cfg = PROVIDERS[provider];
    // The provider posts back cross-site, so this cookie must be SameSite=None (which browsers only keep when Secure).
    res.appendHeader('Set-Cookie', `oidc=${provider}.${state}.${nonce}; HttpOnly; Secure; SameSite=None; Path=/auth/; Max-Age=600`);
    const q = new URLSearchParams({ client_id: clientIds[provider][0], redirect_uri: `${publicUrl}/auth/${provider}/callback`,
      response_type: cfg.responseType, response_mode: 'form_post', scope: cfg.scope, state, nonce });
    return `${cfg.authorize}?${q}`;
  }

  /** Finishes a provider sign-in from its form post. */
  async function providerCallback(req, res, provider, form) {
    const [p, state, nonce] = String(readCookie(req, 'oidc') || '').split('.');
    res.appendHeader('Set-Cookie', 'oidc=; HttpOnly; Secure; SameSite=None; Path=/auth/; Max-Age=0');
    if (form.get('error')) throw fail(400, 'cancelled');
    if (p !== provider || !state || form.get('state') !== state) throw fail(400, 'sign-in expired; try again');
    const who = await verifyIdToken(provider, form.get('id_token'), nonce);
    try { // Apple sends the name once, on the first sign-in, outside the token.
      const n = JSON.parse(form.get('user') || 'null')?.name;
      if (n) who.name = [n.firstName, n.lastName].filter(Boolean).join(' ');
    } catch {}
    return userForIdentity(provider, who);
  }

  // ── phone apps: the system sheet returns an id token; the nonce is ours, one use, so a copied token signs nobody in ──
  const nonces = new Map();
  function nativeNonce(req) {
    if (!allow(`nonce:${clientIp(req)}`, 30, 3600e3)) throw fail(429, 'Too many tries. Wait a little and try again.');
    for (const [n, exp] of nonces) if (exp <= now()) nonces.delete(n);
    const nonce = randomBytes(16).toString('base64url');
    nonces.set(nonce, now() + 600e3);
    return nonce;
  }
  async function nativeSignIn(provider, { idToken, nonce, name } = {}) {
    const exp = nonces.get(nonce);
    nonces.delete(nonce);
    if (!(exp > now())) throw fail(400, 'sign-in expired; try again');
    const who = await verifyIdToken(provider, idToken, nonce);
    if (!who.name && name) who.name = String(name).replace(/\s+/g, ' ').trim().slice(0, 60) || undefined;  // Apple gives the name once, outside the token
    return userForIdentity(provider, who);
  }

  return { enabled, native, nativeNonce, nativeSignIn, userOf, startSession, endSession, startEmail, verifyEmail, verifyIdToken, userForIdentity, providerRedirect, providerCallback, allow, clientIp };
}
