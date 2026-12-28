// Sign-in: Google or Apple in one tap, email + password, or an emailed 6-digit code.
import { WELCOME_BOARDS, drawBoard } from '/js/welcome-boards.js';

const $ = (id) => document.getElementById(id);
const steps = Object.fromEntries([...document.querySelectorAll('[data-step]')].map((el) => [el.dataset.step, el]));
const err = $('si-err'), note = $('si-note');
let email = '', hasPassword = false, resendAt = 0, timer = 0;
let signupPassword = '';  // held only between "create account" and its email code

try { for (const k of ['es-home', 'es-exam']) localStorage.removeItem(k); } catch {} // what was kept for whoever was signed in here before (js/store.js)

// What the app does, drawn: another subject every day.
const board = document.querySelector('.si-board');
board.innerHTML = WELCOME_BOARDS[new Date().getDate() % WELCOME_BOARDS.length][2];
drawBoard(board);

const say = (text) => { err.textContent = text || ''; err.hidden = !text; if (text) note.hidden = true; };
const inform = (text) => { note.textContent = text || ''; note.hidden = !text; if (text) err.hidden = true; };
const busy = (root, on) => { for (const b of root.querySelectorAll('button')) b.disabled = on; };
const focusFor = { start: () => $('email'), signup: () => ($('signup-email').value.trim() ? $('signup-password') : $('signup-email')), password: () => $('password'), code: () => $('code') };
const show = (name, message = '') => {
  for (const [k, el] of Object.entries(steps)) el.hidden = k !== name;
  if (name !== 'code') signupPassword = '';
  $('si-code-pw').hidden = !hasPassword;
  say(''); inform(message);
  focusFor[name]?.()?.focus();
};

async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Try again.'), { status: r.status, code: data.code });
  return data;
}

function startResendTimer(resendIn = 30) {
  resendAt = Date.now() + resendIn * 1000;
  clearTimeout(timer);
  tickResend();
}
function tickResend() {
  const left = Math.ceil((resendAt - Date.now()) / 1000), btn = $('si-resend');
  btn.disabled = left > 0;
  btn.textContent = left > 0 ? `Send a new code (${left}s)` : 'Send a new code';
  if (left > 0) timer = setTimeout(tickResend, 1000);
}

async function sendCode() {
  const { resendIn = 30 } = await post('/api/auth/email/start', { email });
  startResendTimer(resendIn);
}
function openPasswordStep(message = '') {
  hasPassword = true;
  $('si-pw-for').textContent = email;
  $('pw-email').value = email;
  $('password').value = '';
  show('password', message);
}
function openCodeStep(resendIn, message = '') {
  if (resendIn != null) startResendTimer(resendIn);
  $('si-sent-to').textContent = email;
  $('code').value = '';
  show('code', message);
}

$('si-email').addEventListener('submit', async (e) => {
  e.preventDefault();
  busy(steps.start, true);
  try {
    email = $('email').value.trim();
    const res = await post('/api/auth/email/continue', { email });
    if (res.next === 'password') openPasswordStep();
    else if (res.next === 'code') { hasPassword = false; openCodeStep(res.resendIn); }
    else { hasPassword = false; $('signup-email').value = email; $('signup-password').value = ''; show('signup'); }
  } catch (x) { say(x.message); }
  busy(steps.start, false);
});

$('si-go-signup').addEventListener('click', () => {
  hasPassword = false;
  $('signup-email').value = $('email').value.trim();
  $('signup-password').value = '';
  show('signup');
});

$('si-signup').addEventListener('submit', async (e) => {
  e.preventDefault();
  busy(steps.signup, true);
  try {
    email = $('signup-email').value.trim();
    const password = $('signup-password').value, { resendIn } = await post('/api/auth/password/register', { email, password });
    openCodeStep(resendIn, 'We sent a 6-digit code to confirm your email.');
    signupPassword = password;
  } catch (x) {
    if (x.code === 'exists_password') {
      openPasswordStep('That email already has an account. Enter your password, or use a one-time code.');
    } else if (x.code === 'exists_code') {
      hasPassword = false;
      try { await sendCode(); openCodeStep(null, 'That email already has an account without a password. Enter the code we sent to sign in.'); }
      catch (y) { say(y.message); }
    } else {
      say(x.message);
    }
  }
  busy(steps.signup, false);
});

$('si-signup-code').addEventListener('click', async () => {
  const input = $('signup-email');
  if (!input.reportValidity()) return;
  busy(steps.signup, true);
  try {
    email = input.value.trim();
    hasPassword = false;
    await sendCode();
    openCodeStep();
  } catch (x) { say(x.message); }
  busy(steps.signup, false);
});

$('si-password').addEventListener('submit', async (e) => {
  e.preventDefault();
  busy(steps.password, true);
  try {
    await post('/api/auth/password/login', { email, password: $('password').value });
    location.replace('/');
    return;
  } catch (x) { say(x.message); $('password').select(); }
  busy(steps.password, false);
});

$('si-use-code').addEventListener('click', async () => {
  busy(steps.password, true);
  try { await sendCode(); openCodeStep(); }
  catch (x) { say(x.message); }
  busy(steps.password, false);
});

$('si-code').addEventListener('submit', async (e) => {
  e.preventDefault();
  busy(e.target, true);
  try {
    const code = $('code').value.trim();
    await (signupPassword ? post('/api/auth/password/register', { email, password: signupPassword, code }) : post('/api/auth/email/verify', { email, code }));
    location.replace('/');
    return;
  }
  catch (x) { say(x.message); $('code').select(); }
  busy(e.target, false);
});

// A full code (typed or filled in from the email by the phone) signs in straight away.
$('code').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6); if (e.target.value.length === 6) $('si-code').requestSubmit(); });
const backToStart = () => { $('email').value = email; show('start'); };
$('si-back').addEventListener('click', backToStart);
$('si-pw-back').addEventListener('click', backToStart);
$('si-signup-back').addEventListener('click', () => { email = $('signup-email').value.trim() || email; backToStart(); });
$('si-code-pw').addEventListener('click', () => openPasswordStep());
$('si-resend').addEventListener('click', () => sendCode().then(() => say(''), (x) => say(x.message)));

for (const btn of document.querySelectorAll('.si-pw-toggle')) {
  btn.addEventListener('click', () => {
    const input = $(btn.dataset.toggle), showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    btn.textContent = showing ? 'Show' : 'Hide';
    btn.setAttribute('aria-pressed', String(!showing));
    btn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
    input.focus();
  });
}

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
