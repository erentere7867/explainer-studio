// Sign-in: Google or Apple in one tap, or an emailed 6-digit code. New and returning students take the same path.
const $ = (id) => document.getElementById(id);
const steps = Object.fromEntries([...document.querySelectorAll('[data-step]')].map((el) => [el.dataset.step, el]));
const err = $('si-err');
let email = '', resendAt = 0, timer = 0;

const say = (text) => { err.textContent = text || ''; err.hidden = !text; };
const show = (name) => { for (const [k, el] of Object.entries(steps)) el.hidden = k !== name; say(''); (name === 'code' ? $('code') : $('email')).focus(); };
const busy = (form, on) => { for (const b of form.querySelectorAll('button')) b.disabled = on; };

async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Something went wrong. Try again.');
  return data;
}

function tickResend() {
  const left = Math.ceil((resendAt - Date.now()) / 1000), btn = $('si-resend');
  btn.disabled = left > 0;
  btn.textContent = left > 0 ? `Send a new code (${left}s)` : 'Send a new code';
  if (left > 0) timer = setTimeout(tickResend, 1000);
}

async function sendCode() {
  const { resendIn = 30 } = await post('/api/auth/email/start', { email });
  resendAt = Date.now() + resendIn * 1000;
  clearTimeout(timer); tickResend();
}

$('si-email').addEventListener('submit', async (e) => {
  e.preventDefault();
  busy(e.target, true);
  try { email = $('email').value.trim(); await sendCode(); $('si-sent-to').textContent = email; $('code').value = ''; show('code'); }
  catch (x) { say(x.message); }
  busy(e.target, false);
});

$('si-code').addEventListener('submit', async (e) => {
  e.preventDefault();
  busy(e.target, true);
  try { await post('/api/auth/email/verify', { email, code: $('code').value.trim() }); location.replace('/'); return; }
  catch (x) { say(x.message); $('code').select(); }
  busy(e.target, false);
});
// A full code (typed or filled in from the email by the phone) signs in straight away.
$('code').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6); if (e.target.value.length === 6) $('si-code').requestSubmit(); });
$('si-back').addEventListener('click', () => show('start'));
$('si-resend').addEventListener('click', () => sendCode().then(() => say(''), (x) => say(x.message)));

// In the phone apps Google and Apple open the system sign-in sheet, because providers block their pages inside an app.
// The server hands out a one-use nonce, the sheet puts it in the id token, and the server checks both.
const cap = window.Capacitor, inApp = !!cap?.isNativePlatform?.();
async function nativeSignIn(provider, ids) {
  const { nonce } = await post('/api/auth/native/nonce', {});
  await cap.nativePromise('SocialLogin', 'initialize', provider === 'google' ? { google: ids } : { apple: { clientId: 'app' } });
  const { result = {} } = await cap.nativePromise('SocialLogin', 'login', { provider, options: { nonce } });
  const name = [result.profile?.givenName, result.profile?.familyName].filter(Boolean).join(' ');
  await post(`/api/auth/native/${provider}`, { idToken: result.idToken, nonce, name });
  location.replace('/');
}

// Provider buttons show only when the server has them set up; an error from a provider round trip comes back as ?error=.
fetch('/api/auth/options').then((r) => r.json()).then(({ providers = [], native = {} }) => {
  const shown = !inApp ? providers : [native.google && 'google', native.apple && cap.getPlatform() === 'ios' && 'apple'].filter(Boolean);
  for (const p of shown) {
    const btn = document.querySelector(`[data-provider="${p}"]`);
    btn?.removeAttribute('hidden');
    if (inApp) btn?.addEventListener('click', (e) => {
      e.preventDefault();
      nativeSignIn(p, native.google).catch((x) => say(/cancel/i.test(x?.message) ? 'Sign-in was cancelled.' : 'That sign-in did not work. Try again, or use your email.'));
    });
  }
  document.querySelector('.si-or').hidden = !shown.length;
}).catch(() => {});
const failed = new URLSearchParams(location.search).get('error');
if (failed) say(failed === 'cancelled' ? 'Sign-in was cancelled.' : 'That sign-in did not work. Try again, or use your email.');
