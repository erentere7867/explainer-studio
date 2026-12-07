import { parseMultipart, readBody, readJson, send, sendHtml } from '../http.mjs';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const publicUser = ({ id, email, name, plan, role }) => ({ id, email, name, plan, role });
const reply = (res, status, body) => (send(res, status, body), true);

async function readLoginForm(req) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  const src = ct.includes('multipart/form-data')
    ? await parseMultipart(req, 64 * 1024)
    : new URLSearchParams((await readBody(req, 64 * 1024)).toString('utf8'));
  return { email: String(src.get('email') || '').trim(), password: String(src.get('password') || '') };
}

/** Handles HTML login/logout forms and JSON authentication endpoints. */
export function createAuthRoutes({ auth, db }) {
  async function authenticate(email, password) {
    if (email) {
      const found = db.getUserByEmail(email);
      return found && await auth.verifyPasswordAsync(password, found.salt, found.password_hash) ? found : null;
    }
    return auth.verifyOwnerPassword(password) ? db.getUserById('owner') : null;
  }
  const signIn = (req, res, user) => auth.setSessionCookie(req, res, auth.createSessionForUser(user));
  const signOut = (req, res) => { const sid = auth.readCookie(req, 'sid'); if (sid) db.deleteSession(sid); auth.clearSessionCookie(req, res); };

  return async function handleAuthRoute(req, res, url) {
    const p = url.pathname;
    if (p === '/login' && req.method === 'GET') {
      sendHtml(res, 200, auth.loginPageHtml({ wrong: url.searchParams.has('wrong'), allowSignup: auth.allowSignup }));
      return true;
    }
    if (p === '/login' && req.method === 'POST') {
      if (!auth.checkRateLimit(req).ok) { res.writeHead(429, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Too many login attempts. Please wait a few minutes.'); return true; }
      const { email, password } = await readLoginForm(req);
      const user = await authenticate(email, password);
      if (!user) { res.writeHead(303, { Location: '/?wrong=1' }); res.end(); return true; }
      signIn(req, res, user);
      res.writeHead(303, { Location: '/' }); res.end();
      return true;
    }
    if (p === '/logout' && req.method === 'POST') {
      signOut(req, res); res.writeHead(303, { Location: '/' }); res.end(); return true;
    }
    if (p === '/api/auth/register' && req.method === 'POST') {
      if (!auth.allowSignup) return reply(res, 403, { error: 'signups are disabled' });
      if (!auth.checkRateLimit(req).ok) return reply(res, 429, { error: 'too many attempts; try again later' });
      const body = await readJson(req, 32 * 1024);
      const email = String(body.email || '').trim().toLowerCase(), password = String(body.password || ''), name = String(body.name || '').trim().slice(0, 80);
      if (!EMAIL_RE.test(email)) return reply(res, 400, { error: 'enter a valid email address' });
      if (password.length < 6) return reply(res, 400, { error: 'password must be at least 6 characters' });
      if (db.getUserByEmail(email)) return reply(res, 409, { error: 'an account with that email already exists' });
      const { salt, hash } = await auth.hashPasswordAsync(password);
      const user = db.createUser({ email, name: name || email.split('@')[0], passwordHash: hash, salt, plan: 'free', role: 'student' });
      signIn(req, res, user);
      return reply(res, 201, { ok: true, user: publicUser(user) });
    }
    if (p === '/api/auth/login' && req.method === 'POST') {
      if (!auth.checkRateLimit(req).ok) return reply(res, 429, { error: 'too many attempts; try again later' });
      const body = await readJson(req, 32 * 1024);
      const user = await authenticate(String(body.email || '').trim().toLowerCase(), String(body.password || ''));
      if (!user) return reply(res, 401, { error: 'invalid email or password' });
      signIn(req, res, user);
      return reply(res, 200, { ok: true, user: publicUser(user) });
    }
    if (p === '/api/auth/logout' && req.method === 'POST') { signOut(req, res); return reply(res, 200, { ok: true }); }
    return false;
  };
}
