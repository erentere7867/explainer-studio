// SQLite-backed owner passcode and student email/password authentication with per-IP rate limiting.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { escapeHtml } from '../engine/shared/text.mjs';

const scryptAsync = promisify(scrypt);
const SESSION_MAX_AGE_S = 30 * 86400, RATE_WINDOW_MS = 5 * 60e3, RATE_MAX_ATTEMPTS = 25;
const sha256 = (s) => createHash('sha256').update(String(s)).digest();

export function createAuth({ db, password = '', allowSignup = true, trustProxy = false }) {
  const ownerPassword = String(password || '');
  const passwordSig = sha256(ownerPassword).toString('hex').slice(0, 16);
  db.ensureOwner(passwordSig);
  const attempts = new Map();

  const clientIp = (req) => {
    const fwd = trustProxy && req.headers['x-forwarded-for'];
    return typeof fwd === 'string' && fwd.trim() ? fwd.split(',')[0].trim() : (req.socket?.remoteAddress || 'unknown');
  };

  function checkRateLimit(req, { consume = true } = {}) {
    const now = Date.now();
    if (attempts.size > 500) for (const [ip, e] of attempts) if (e.resetAt <= now) attempts.delete(ip);
    const ip = clientIp(req);
    let entry = attempts.get(ip);
    if (!entry || entry.resetAt <= now) { entry = { count: 0, resetAt: now + RATE_WINDOW_MS }; attempts.set(ip, entry); }
    if (entry.count >= RATE_MAX_ATTEMPTS) return { ok: false, remaining: 0, retryAfterMs: Math.max(0, entry.resetAt - now) };
    if (consume) entry.count++;
    return { ok: true, remaining: Math.max(0, RATE_MAX_ATTEMPTS - entry.count), retryAfterMs: 0 };
  }

  async function hashPasswordAsync(pw, salt = randomBytes(16).toString('hex')) {
    return { salt, hash: (await scryptAsync(String(pw), salt, 64)).toString('hex') };
  }

  async function verifyPasswordAsync(pw, salt, hash) {
    if (!pw || !salt || !hash) return false;
    try {
      const derived = await scryptAsync(String(pw), String(salt), 64), expected = Buffer.from(String(hash), 'hex');
      return derived.length === expected.length && timingSafeEqual(derived, expected);
    } catch { return false; }
  }

  const verifyOwnerPassword = (pw) => Boolean(ownerPassword) && timingSafeEqual(sha256(pw ?? ''), sha256(ownerPassword));

  function readCookie(req, name) {
    for (const part of (req.headers.cookie || '').split(/;\s*/)) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i) === name) {
        const val = part.slice(i + 1);
        try { return decodeURIComponent(val); } catch { return val; }
      }
    }
    return null;
  }

  const isSecure = (req) => (trustProxy && String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https') || !!req?.socket?.encrypted;
  const setCookie = (req, res, val, maxAge) => {
    const str = `sid=${val}; HttpOnly; SameSite=Lax; Path=/${isSecure(req) ? '; Secure' : ''}; Max-Age=${maxAge}`;
    const cur = res.getHeader('Set-Cookie');
    res.setHeader('Set-Cookie', cur ? (Array.isArray(cur) ? [...cur, str] : [cur, str]) : str);
  };

  function createSessionForUser(user) {
    const token = randomBytes(24).toString('hex');
    db.createSession({ token, userId: user.id, expiresAt: Date.now() + SESSION_MAX_AGE_S * 1000, passwordSig: user.id === 'owner' ? passwordSig : '' });
    return token;
  }

  function userOf(req) {
    const sid = readCookie(req, 'sid');
    const sess = sid && db.getSession(sid);
    if (sess?.user) return sess.user;
    return ownerPassword ? null : db.getUserById('owner');
  }

  function loginPageHtml({ wrong = false, allowSignup: signup = allowSignup, message = '' } = {}) {
    const errText = wrong ? 'That password is not right. Try again.' : message;
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Explainer Studio · Sign in</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/css/app.css">
<script>try{const t=localStorage.getItem('es-theme');if(t==='light'||t==='dark')document.documentElement.dataset.theme=t;}catch{}</script>
<style>
.auth-wrap{min-height:100dvh;display:grid;place-items:center;padding:24px;background:var(--bg,#f4f3ee);color:var(--fg,#1a1b19);font-family:var(--sans,system-ui,sans-serif)}
.auth-card{width:min(420px,100%);display:grid;gap:16px;padding:28px;border-radius:18px;background:var(--surface,#fff);border:1px solid var(--border,rgba(128,128,128,.2));box-shadow:0 12px 32px rgba(0,0,0,.08)}
.auth-head{display:grid;gap:6px}.auth-head img{width:48px;height:48px;border-radius:12px}.auth-head h1{margin:4px 0 0;font-size:1.5rem;letter-spacing:-.02em}
.auth-tabs{display:flex;gap:6px;padding:4px;border-radius:10px;background:var(--bg,rgba(128,128,128,.1))}
.auth-tab{flex:1;padding:8px 10px;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:.88rem;cursor:pointer;opacity:.72}
.auth-tab.active{background:var(--surface,#fff);opacity:1;font-weight:600;box-shadow:0 1px 3px rgba(0,0,0,.08)}
.auth-panel{display:grid;gap:12px}.auth-panel[hidden]{display:none}.auth-field{display:grid;gap:6px;font-size:.9rem}
.auth-input{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;border:1px solid var(--border,rgba(128,128,128,.3));background:transparent;color:inherit;font:inherit}
.auth-btn{width:100%;padding:11px 16px;border:0;border-radius:10px;background:var(--accent,#3d5f45);color:var(--on-accent,#fff);font:inherit;font-weight:600;cursor:pointer}
.auth-err{margin:0;padding:10px 12px;border-radius:10px;background:rgba(220,38,38,.12);color:#dc2626;font-size:.88rem}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) .auth-wrap{--bg:#161716;--fg:#f3f4f6;--surface:#1f201f;--border:rgba(255,255,255,.12)}:root:not([data-theme="light"]) .auth-err{color:#fca5a5}}
[data-theme="dark"] .auth-wrap{--bg:#161716;--fg:#f3f4f6;--surface:#1f201f;--border:rgba(255,255,255,.12)}[data-theme="dark"] .auth-err{color:#fca5a5}
</style></head><body><main class="login auth-wrap"><div class="card auth-card">
<div class="auth-head"><img src="/icons/apple-touch-icon.png" alt=""><h1>Explainer Studio</h1><p class="muted">Any question, explained step by step, with a tutor beside you.</p></div>
${errText ? `<p class="error small auth-err" role="alert">${escapeHtml(errText)}</p>` : ''}
<div class="auth-tabs" role="tablist"><button type="button" class="auth-tab active" data-tab="owner">Passcode</button><button type="button" class="auth-tab" data-tab="email">Email Sign in</button>${signup ? '<button type="button" class="auth-tab" data-tab="register">Create Account</button>' : ''}</div>
<form method="POST" action="/login" class="auth-panel" data-panel="owner"><label class="field auth-field"><span>Password</span><input class="input auth-input" type="password" name="password" autofocus autocomplete="current-password" required></label><button class="btn primary block auth-btn" type="submit">Sign in</button></form>
<form class="auth-panel" data-panel="email" id="email-login-form" hidden><label class="field auth-field"><span>Email</span><input class="input auth-input" type="email" name="email" autocomplete="email" required></label><label class="field auth-field"><span>Password</span><input class="input auth-input" type="password" name="password" autocomplete="current-password" required></label><p class="auth-err" id="email-login-err" hidden></p><button class="btn primary block auth-btn" type="submit">Sign in with Email</button></form>
${signup ? '<form class="auth-panel" data-panel="register" id="register-form" hidden><label class="field auth-field"><span>Name</span><input class="input auth-input" type="text" name="name" autocomplete="name" required></label><label class="field auth-field"><span>Email</span><input class="input auth-input" type="email" name="email" autocomplete="email" required></label><label class="field auth-field"><span>Password (6+ characters)</span><input class="input auth-input" type="password" name="password" minlength="6" autocomplete="new-password" required></label><p class="auth-err" id="register-err" hidden></p><button class="btn primary block auth-btn" type="submit">Create Student Account</button></form>' : ''}
</div></main><script>(()=>{const ts=document.querySelectorAll('.auth-tab'),ps=document.querySelectorAll('[data-panel]');ts.forEach(t=>t.addEventListener('click',()=>{ts.forEach(x=>x.classList.toggle('active',x===t));ps.forEach(p=>p.hidden=p.dataset.panel!==t.dataset.tab);}));async function post(f,u,e){e.hidden=true;const r=await fetch(u,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(f).entries()))}),j=await r.json().catch(()=>({}));if(!r.ok){e.textContent=j.error||'Request failed';e.hidden=false;return;}location.href='/';}for(const[id,u,e]of[['email-login-form','/api/auth/login','email-login-err'],['register-form','/api/auth/register','register-err']]){const f=document.getElementById(id);f?.addEventListener('submit',ev=>{ev.preventDefault();post(f,u,document.getElementById(e));});}})();</script></body></html>`;
  }

  return {
    passwordSig, allowSignup, hashPasswordAsync, verifyPasswordAsync, verifyOwnerPassword, checkRateLimit, readCookie, userOf,
    setSessionCookie: (req, res, token) => setCookie(req, res, encodeURIComponent(token), SESSION_MAX_AGE_S),
    clearSessionCookie: (req, res) => setCookie(req, res, '', 0),
    createSessionForUser, loginPageHtml,
  };
}
