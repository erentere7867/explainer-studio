import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { escapeHtml } from '../engine/shared/text.mjs';

const scryptAsync = promisify(scrypt);

const SESSION_MAX_AGE_S = 30 * 86400;
const RATE_WINDOW_MS = 5 * 60 * 1000;
const RATE_MAX_ATTEMPTS = 25;

const sha256 = (s) => createHash('sha256').update(String(s)).digest();

/**
 * Creates authentication helpers backed by SQLite sessions and users,
 * preserving single-user owner password compatibility alongside student accounts.
 */
export function createAuth({ db, password = '', allowSignup = true, trustProxy = false }) {
  const ownerPassword = String(password || '');
  const passwordSig = sha256(ownerPassword).toString('hex').slice(0, 16);
  db.ensureOwner(passwordSig);

  const attempts = new Map(); // ip -> { count, resetAt }

  function pruneRateLimits(now = Date.now()) {
    for (const [ip, entry] of attempts) {
      if (entry.resetAt <= now) attempts.delete(ip);
    }
  }

  function clientIp(req) {
    if (trustProxy) {
      const fwd = req.headers['x-forwarded-for'];
      if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
    }
    return req.socket?.remoteAddress || 'unknown';
  }

  function checkRateLimit(req, { consume = true } = {}) {
    const now = Date.now();
    if (attempts.size > 500) pruneRateLimits(now);
    const ip = clientIp(req);
    let entry = attempts.get(ip);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + RATE_WINDOW_MS };
      attempts.set(ip, entry);
    }
    if (entry.count >= RATE_MAX_ATTEMPTS) {
      return { ok: false, remaining: 0, retryAfterMs: Math.max(0, entry.resetAt - now) };
    }
    if (consume) entry.count++;
    return { ok: true, remaining: Math.max(0, RATE_MAX_ATTEMPTS - entry.count), retryAfterMs: 0 };
  }

  function hashPassword(pw, salt = randomBytes(16).toString('hex')) {
    const hash = scryptSync(String(pw), salt, 64).toString('hex');
    return { salt, hash };
  }

  async function hashPasswordAsync(pw, salt = randomBytes(16).toString('hex')) {
    const hash = (await scryptAsync(String(pw), salt, 64)).toString('hex');
    return { salt, hash };
  }

  function verifyPassword(pw, salt, hash) {
    if (!pw || !salt || !hash) return false;
    try {
      const derived = scryptSync(String(pw), String(salt), 64);
      const expected = Buffer.from(String(hash), 'hex');
      if (derived.length !== expected.length) return false;
      return timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }

  async function verifyPasswordAsync(pw, salt, hash) {
    if (!pw || !salt || !hash) return false;
    try {
      const derived = await scryptAsync(String(pw), String(salt), 64);
      const expected = Buffer.from(String(hash), 'hex');
      if (derived.length !== expected.length) return false;
      return timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }

  function verifyOwnerPassword(pw) {
    if (!ownerPassword) return false;
    return timingSafeEqual(sha256(pw ?? ''), sha256(ownerPassword));
  }

  function readCookie(req, name) {
    const raw = req.headers.cookie || '';
    for (const part of raw.split(/;\s*/)) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      if (part.slice(0, idx) !== name) continue;
      const val = part.slice(idx + 1);
      try {
        return decodeURIComponent(val);
      } catch {
        return val;
      }
    }
    return null;
  }

  function isSecureReq(req) {
    if (trustProxy) {
      const proto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
      if (proto === 'https') return true;
    }
    return !!req?.socket?.encrypted;
  }

  function appendSetCookie(res, cookieStr) {
    const existing = res.getHeader('Set-Cookie');
    if (!existing) res.setHeader('Set-Cookie', cookieStr);
    else if (Array.isArray(existing)) res.setHeader('Set-Cookie', [...existing, cookieStr]);
    else res.setHeader('Set-Cookie', [existing, cookieStr]);
  }

  function setSessionCookie(req, res, token) {
    const secure = isSecureReq(req) ? '; Secure' : '';
    appendSetCookie(res, `sid=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/${secure}; Max-Age=${SESSION_MAX_AGE_S}`);
  }

  function clearSessionCookie(req, res) {
    const secure = isSecureReq(req) ? '; Secure' : '';
    appendSetCookie(res, `sid=; HttpOnly; SameSite=Lax; Path=/${secure}; Max-Age=0`);
  }

  function createSessionForUser(user) {
    const token = randomBytes(24).toString('hex');
    const expiresAt = Date.now() + SESSION_MAX_AGE_S * 1000;
    const sig = user.id === 'owner' ? passwordSig : '';
    db.createSession({ token, userId: user.id, expiresAt, passwordSig: sig });
    return token;
  }

  function userOf(req) {
    const sid = readCookie(req, 'sid');
    if (sid) {
      const sess = db.getSession(sid);
      if (sess?.user) return sess.user;
    }
    if (!ownerPassword) return db.getUserById('owner');
    return null;
  }

  function loginPageHtml({ wrong = false, allowSignup: signup = allowSignup, message = '' } = {}) {
    const errText = wrong ? 'That password is not right. Try again.' : message;
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Explainer Studio · Sign in</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/css/app.css">
<script>
try { const t = localStorage.getItem('es-theme'); if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; } catch {}
</script>
<style>
  .auth-wrap { min-height: 100dvh; display: grid; place-items: center; padding: 24px; background: var(--bg, #f4f3ee); color: var(--fg, #1a1b19); font-family: var(--sans, system-ui, sans-serif); }
  .auth-card { width: min(420px, 100%); display: grid; gap: 16px; padding: 28px; border-radius: 18px; background: var(--surface, #fff); border: 1px solid var(--border, rgba(128,128,128,.2)); box-shadow: 0 12px 32px rgba(0,0,0,.08); }
  .auth-head { display: grid; gap: 6px; }
  .auth-head img { width: 48px; height: 48px; border-radius: 12px; }
  .auth-head h1 { margin: 4px 0 0; font-size: 1.5rem; letter-spacing: -.02em; }
  .auth-tabs { display: flex; gap: 6px; padding: 4px; border-radius: 10px; background: var(--bg, rgba(128,128,128,.1)); }
  .auth-tab { flex: 1; padding: 8px 10px; border: 0; border-radius: 8px; background: transparent; color: inherit; font: inherit; font-size: .88rem; cursor: pointer; opacity: .72; }
  .auth-tab.active { background: var(--surface, #fff); opacity: 1; font-weight: 600; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
  .auth-panel { display: grid; gap: 12px; }
  .auth-panel[hidden] { display: none; }
  .auth-field { display: grid; gap: 6px; font-size: .9rem; }
  .auth-input { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--border, rgba(128,128,128,.3)); background: transparent; color: inherit; font: inherit; }
  .auth-btn { width: 100%; padding: 11px 16px; border: 0; border-radius: 10px; background: var(--accent, #3d5f45); color: var(--on-accent, #fff); font: inherit; font-weight: 600; cursor: pointer; }
  .auth-err { margin: 0; padding: 10px 12px; border-radius: 10px; background: rgba(220,38,38,.12); color: #dc2626; font-size: .88rem; }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) .auth-wrap { --bg: #161716; --fg: #f3f4f6; --surface: #1f201f; --border: rgba(255,255,255,.12); }
    :root:not([data-theme="light"]) .auth-err { color: #fca5a5; }
  }
  [data-theme="dark"] .auth-wrap { --bg: #161716; --fg: #f3f4f6; --surface: #1f201f; --border: rgba(255,255,255,.12); }
  [data-theme="dark"] .auth-err { color: #fca5a5; }
</style>
</head>
<body>
<main class="login auth-wrap">
  <div class="card auth-card">
    <div class="auth-head">
      <img src="/icons/apple-touch-icon.png" alt="">
      <h1>Explainer Studio</h1>
      <p class="muted">Any question, explained step by step, with a tutor beside you.</p>
    </div>
    ${errText ? `<p class="error small auth-err" role="alert">${escapeHtml(errText)}</p>` : ''}
    <div class="auth-tabs" role="tablist">
      <button type="button" class="auth-tab active" data-tab="owner">Passcode</button>
      <button type="button" class="auth-tab" data-tab="email">Email Sign in</button>
      ${signup ? '<button type="button" class="auth-tab" data-tab="register">Create Account</button>' : ''}
    </div>

    <form method="POST" action="/login" class="auth-panel" data-panel="owner">
      <label class="field auth-field">
        <span>Password</span>
        <input class="input auth-input" type="password" name="password" autofocus autocomplete="current-password" required>
      </label>
      <button class="btn primary block auth-btn" type="submit">Sign in</button>
    </form>

    <form class="auth-panel" data-panel="email" id="email-login-form" hidden>
      <label class="field auth-field">
        <span>Email</span>
        <input class="input auth-input" type="email" name="email" autocomplete="email" required>
      </label>
      <label class="field auth-field">
        <span>Password</span>
        <input class="input auth-input" type="password" name="password" autocomplete="current-password" required>
      </label>
      <p class="auth-err" id="email-login-err" hidden></p>
      <button class="btn primary block auth-btn" type="submit">Sign in with Email</button>
    </form>

    ${signup ? `
    <form class="auth-panel" data-panel="register" id="register-form" hidden>
      <label class="field auth-field">
        <span>Name</span>
        <input class="input auth-input" type="text" name="name" autocomplete="name" required>
      </label>
      <label class="field auth-field">
        <span>Email</span>
        <input class="input auth-input" type="email" name="email" autocomplete="email" required>
      </label>
      <label class="field auth-field">
        <span>Password (6+ characters)</span>
        <input class="input auth-input" type="password" name="password" minlength="6" autocomplete="new-password" required>
      </label>
      <p class="auth-err" id="register-err" hidden></p>
      <button class="btn primary block auth-btn" type="submit">Create Student Account</button>
    </form>` : ''}
  </div>
</main>
<script>
(() => {
  const tabs = document.querySelectorAll('.auth-tab');
  const panels = document.querySelectorAll('[data-panel]');
  tabs.forEach((t) => t.addEventListener('click', () => {
    tabs.forEach((x) => x.classList.toggle('active', x === t));
    panels.forEach((p) => { p.hidden = p.dataset.panel !== t.dataset.tab; });
  }));
  async function postJson(form, url, errEl) {
    errEl.hidden = true;
    const data = Object.fromEntries(new FormData(form).entries());
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { errEl.textContent = j.error || 'Request failed'; errEl.hidden = false; return; }
    location.href = '/';
  }
  const ef = document.getElementById('email-login-form');
  ef?.addEventListener('submit', (e) => { e.preventDefault(); postJson(ef, '/api/auth/login', document.getElementById('email-login-err')); });
  const rf = document.getElementById('register-form');
  rf?.addEventListener('submit', (e) => { e.preventDefault(); postJson(rf, '/api/auth/register', document.getElementById('register-err')); });
})();
</script>
</body>
</html>`;
  }

  return {
    passwordSig,
    allowSignup,
    hasPassword: Boolean(ownerPassword),
    hashPassword,
    hashPasswordAsync,
    verifyPassword,
    verifyPasswordAsync,
    verifyOwnerPassword,
    checkRateLimit,
    readCookie,
    userOf,
    setSessionCookie,
    clearSessionCookie,
    createSessionForUser,
    loginPageHtml,
  };
}
