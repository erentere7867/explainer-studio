import { readBody, readJson, reply } from '../http.mjs';

// Sign-in routes. All of them work signed out; a successful sign-in sets the session cookie.
export function createAuthRoutes({ auth }) {
  const go = (res, location) => { res.writeHead(303, { Location: location }); res.end(); return true; };
  return async function handleAuthRoute(req, res, url) {
    const p = url.pathname, post = req.method === 'POST';
    if (p === '/api/auth/options' && req.method === 'GET') return reply(res, 200, { providers: auth.enabled, native: auth.native });
    if (p === '/api/auth/email/continue' && post) return reply(res, 200, await auth.continueEmail(req, (await readJson(req, 4096)).email));
    if (p === '/api/auth/email/start' && post) return reply(res, 200, await auth.startEmail(req, (await readJson(req, 4096)).email));
    if (p === '/api/auth/email/verify' && post) {
      if (!auth.allow(`verify:${auth.clientIp(req)}`, 60, 3600e3)) return reply(res, 429, { error: 'Too many tries. Wait a little and try again.' });
      const body = await readJson(req, 4096), user = auth.verifyEmail(body.email, body.code);
      auth.startSession(req, res, user);
      return reply(res, 200, { ok: true });
    }
    if (p === '/api/auth/password/register' && post) {
      try {
        const body = await readJson(req, 4096);
        if (body.code && !auth.allow(`verify:${auth.clientIp(req)}`, 60, 3600e3)) return reply(res, 429, { error: 'Too many tries. Wait a little and try again.' });
        const user = await auth.registerPassword(req, body.email, body.password, body.code);
        if (!body.code) return reply(res, 200, user);  // { next: 'code', resendIn }: the email is proven before the account exists
        auth.startSession(req, res, user);
        return reply(res, 200, { ok: true });
      } catch (e) {
        if (e?.code) return reply(res, e.status || 400, { error: e.message, code: e.code });
        throw e;
      }
    }
    if (p === '/api/auth/password/login' && post) {
      const body = await readJson(req, 4096), user = await auth.loginPassword(req, body.email, body.password);
      auth.startSession(req, res, user);
      return reply(res, 200, { ok: true });
    }
    if (p === '/api/auth/native/nonce' && post) return reply(res, 200, { nonce: auth.nativeNonce(req) });
    const n = /^\/api\/auth\/native\/(google|apple)$/.exec(p);
    if (n && post) {
      if (!auth.allow(`native:${auth.clientIp(req)}`, 30, 3600e3)) return reply(res, 429, { error: 'Too many tries. Wait a little and try again.' });
      auth.startSession(req, res, await auth.nativeSignIn(n[1], await readJson(req, 16 * 1024)));
      return reply(res, 200, { ok: true });
    }
    if (p === '/api/auth/logout' && post) { auth.endSession(req, res); return reply(res, 200, { ok: true }); }
    const m = /^\/auth\/(google|apple)(\/callback)?$/.exec(p);
    if (m && !m[2] && req.method === 'GET') return go(res, auth.providerRedirect(res, m[1]));
    if (m && m[2] && post) {
      try {
        const user = await auth.providerCallback(req, res, m[1], new URLSearchParams((await readBody(req, 64 * 1024)).toString('utf8')));
        auth.startSession(req, res, user);
        return go(res, '/');
      } catch (e) {
        if (e.status >= 500 || !e.status) console.error(`${m[1]} sign-in: ${e.message}`);
        return go(res, `/?error=${e.message === 'cancelled' ? 'cancelled' : 'failed'}`);
      }
    }
    return false;
  };
}
