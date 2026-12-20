// App state: SSE-synced library (with polling fallback), device settings, theme, account, and student memory.
const listeners = new Set();
export const store = { jobs: [], loaded: false, settings: [], styles: {}, steps: null, expectedBoards: null, account: null, memory: null, overview: null };
export const LABEL = { teach: 'Teach', explain: 'Explain', quick: 'Quick', topic: 'Lesson' };
export const LONG = { teach: 'Teach from zero', explain: 'Explain while solving', quick: 'Quick solve', topic: 'Topic lesson' };

export function subscribe(f) { listeners.add(f); return () => listeners.delete(f); }
const emit = () => listeners.forEach((f) => f(store));

export const pref = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
export const setPref = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

export function friendly(e) {
  const m = String(e?.message || '');
  if (e instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(m)) return 'No connection. Check your internet and try again.';
  if (/^request failed \(5/.test(m)) return 'Something went wrong on our side. Try again in a moment.';
  if (/^request failed/.test(m)) return 'That did not work. Try again.';
  return m || 'That did not work. Try again.';
}

export async function apiFetch(path, opts = {}) {
  const r = await fetch(path, opts);
  if (r.status === 401) { location.reload(); throw new Error('signed out'); }
  return r;
}

export async function api(path, opts = {}) {
  const r = await apiFetch(path, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `request failed (${r.status})`);
  return j;
}

export const apiJson = (path, method, body) => api(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export async function readNdjson(res, onEvent) {
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = '';
  const flush = (lines) => { for (const l of lines) if (l.trim()) onEvent(JSON.parse(l)); };
  for (;;) {
    const { done, value } = await reader.read();
    buf += dec.decode(value || new Uint8Array(), { stream: !done });
    const lines = buf.split('\n');
    buf = lines.pop();
    flush(lines);
    if (done) break;
  }
  if (buf.trim()) flush(buf.split('\n'));
}

export const nounOf = (j) => (j?.kind === 'topic' ? 'lesson' : j?.kind === 'notes' ? 'study notes' : (j?.questions?.length || 0) > 1 ? 'question set' : 'question');
export function hrefOf(j) {
  const part = j?.kind === 'topic' && Object.entries(j.lessons || {}).find(([, l]) => l.status !== 'failed')?.[0];
  return part ? `/l/${j.id}/${part}` : `/u/${j.id}`;
}

export function whyFailed(error) {
  const m = String(error || '');
  if (/server restart/i.test(m)) return 'The server restarted while it was being made. Start it again.';
  if (/nothing happened for/i.test(m)) return 'It stopped responding while being written. Start it again.';
  if (/credit|allowance|limit|plan/i.test(m)) return m;
  if (/tts|voice|narrat|speech|kokoro|audio/i.test(m)) return 'The narration could not be recorded. Try again in a minute.';
  if (/timed? ?out|ECONN|fetch failed|network|5\d\d/i.test(m)) return 'The model did not answer in time. Try again in a minute.';
  if (!m || /^stopped \(exit/.test(m)) return 'Something went wrong while it was being written. Try again.';
  return `${m.length > 180 ? `${m.slice(0, 178)}…` : m}${/[.!?]$/.test(m) ? '' : '.'} Try again.`;
}

export function titleOf(j) {
  if (j.title) return j.title;
  const first = j.questions?.[0]?.text?.split('\n')[0]?.replace(/\s+/g, ' ').trim();
  if (!first) return j.name || 'Question';
  if (first.length <= 70) return first;
  let cut = first.slice(0, 68);
  if ((cut.match(/\$/g) || []).length % 2) cut = cut.slice(0, cut.lastIndexOf('$')).trimEnd();
  return `${cut}…`;
}

export const renameJob = async (id, title) => upsert((await apiJson(`/api/jobs/${id}`, 'PATCH', { title })).job);
export const moveJob = async (id, courseId) => upsert((await apiJson(`/api/jobs/${id}`, 'PATCH', { courseId })).job);
export const courseOf = (j) => (j?.courseId && store.memory?.courses.find((c) => c.id === j.courseId)) || null;
export const removeJob = async (id) => { await api(`/api/jobs/${id}`, { method: 'DELETE' }); remove(id); };

// SSE library stream with automatic polling fallback
const newer = (mine, theirs) => (mine && (mine.rev || 0) > (theirs.rev || 0) ? mine : theirs);
const jobsChanged = (prev, next) => prev.length !== next.length || next.some((j, i) => prev[i].id !== j.id || (prev[i].rev || 0) !== (j.rev || 0));
const isBusy = () => store.jobs.some((j) => j.status === 'reading' || Object.values(j.lessons || {}).some((l) => ['queued', 'running'].includes(l.status)));

function setLibrary(jobs) {
  const mine = new Map(store.jobs.map((j) => [j.id, j]));
  const next = jobs.map((j) => newer(mine.get(j.id), j));
  const changed = !store.loaded || jobsChanged(store.jobs, next);
  store.jobs = next;
  if (changed) { store.loaded = true; emit(); }
}

function upsert(j) {
  if (!j) return;
  const i = store.jobs.findIndex((x) => x.id === j.id);
  if (i >= 0 && newer(store.jobs[i], j) !== j) return;
  if (i >= 0) store.jobs[i] = j; else store.jobs.unshift(j);
  emit(); rearm();
}

function remove(id) { store.jobs = store.jobs.filter((j) => j.id !== id); emit(); }

export async function refresh() {
  try { setLibrary((await api('/api/jobs')).jobs); } catch (e) { console.warn(e); }
  rearm();
}

let source = null, timer = null, alive = null, polling = false;
function stop() { source?.close(); source = null; polling = false; clearTimeout(timer); clearTimeout(alive); }
function rearm() { if (!polling) return; clearTimeout(timer); timer = setTimeout(poll, isBusy() ? 2000 : 15000); }
async function poll() { if (!polling) { stop(); polling = true; } await refresh(); }

export function listen() {
  const open = () => {
    stop();
    if (document.hidden) return;
    if (typeof EventSource !== 'function') return poll();
    const es = source = new EventSource('/api/events');
    let errors = 0, worked = false;
    const seen = (msg = true) => { worked ||= msg; errors = 0; clearTimeout(alive); alive = setTimeout(poll, 45e3); };
    const on = (type, f) => es.addEventListener(type, (m) => { seen(); f(JSON.parse(m.data)); });
    seen(false);
    on('library', (d) => setLibrary(d.jobs));
    on('job', upsert);
    on('removed', (d) => remove(d.id));
    on('reminder', (r) => window.dispatchEvent(new CustomEvent('reminder', { detail: r })));
    on('status', (d) => {
      if (!d) return;
      if (d.account) { store.account = d.account; emit(); }
      else if (d.credits !== undefined) { store.account = store.account ? { ...store.account, credits: d.credits } : { credits: d.credits }; emit(); }
    });
    on('ping', () => {});
    es.onerror = () => { if (es.readyState === EventSource.CLOSED || !worked || ++errors >= 3) poll(); };
  };
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : open()));
  open();
}

export const job = (id) => store.jobs.find((j) => j.id === id);

export function recentLessons() {
  const out = [];
  for (const j of store.jobs) {
    for (const [part, l] of Object.entries(j.lessons || {})) {
      out.push({ job: j, part, lesson: l, question: j.questions?.find((x) => x.id === l.qid), at: l.resume?.at || l.started || j.created });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

// Device settings & theme
const KEY = 'es-settings';
let values = pref(KEY, {});
export const getSetting = (k) => {
  const s = store.settings.find((x) => x.key === k), v = values[k];
  if (v == null) return s?.default;
  return s?.type === 'choice' && !s.allowText && s.choices && !(v in s.choices) ? s.default : v;
};
export const setSetting = (k, v) => { values[k] = v; setPref(KEY, values); };
export const currentSettings = () => Object.fromEntries(store.settings.map((s) => [s.key, getSetting(s.key)]));

export async function loadSettings() {
  try {
    const d = await api('/api/settings');
    Object.assign(store, { settings: d.settings, styles: d.styles, steps: d.steps || null, expectedBoards: d.expectedBoards || null });
    emit();
  } catch (e) { console.warn(e); }
}

export async function loadAccount() {
  try {
    const r = await fetch('/api/account');
    const data = r.ok ? await r.json().catch(() => null) : null;
    if (!data) return null;
    store.account = data; emit(); return data;
  } catch { return null; }
}

// Student memory
const remember = (patch) => { store.memory = { ...store.memory, ...patch }; emit(); };
export async function loadMemory() { try { store.memory = await api('/api/memory'); emit(); } catch (e) { console.warn(e); } }
export const saveProfile = async (patch) => remember(await apiJson('/api/memory/profile', 'PATCH', patch));
export const saveName = async (name) => { store.account = await apiJson('/api/account', 'PATCH', { name }); emit(); };
export const savePassword = async (body) => { store.account = await apiJson('/api/account/password', 'POST', body); emit(); };
export const addCourse = async (name) => remember({ courses: [...store.memory.courses, (await apiJson('/api/memory/courses', 'POST', { name })).course] });
export async function setCourse(id, patch) {
  const { course } = await apiJson(`/api/memory/courses/${id}`, 'PATCH', patch);
  remember({ courses: store.memory.courses.map((c) => (c.id === id ? course : c)) });
}
export async function dropCourse(id) {
  await api(`/api/memory/courses/${id}`, { method: 'DELETE' });
  remember({ courses: store.memory.courses.filter((c) => c.id !== id), preferences: store.memory.preferences.filter((x) => x.course !== id) });
}
export const addPreference = async (text) => remember({ preferences: [...store.memory.preferences, (await apiJson('/api/memory/preferences', 'POST', { text })).preference] });
export async function dropPreference(id) {
  await api(`/api/memory/preferences/${id}`, { method: 'DELETE' });
  remember({ preferences: store.memory.preferences.filter((x) => x.id !== id) });
}
export async function addExam(courseId, exam) {
  const { course } = await apiJson(`/api/memory/courses/${courseId}/exams`, 'POST', exam);
  remember({ courses: store.memory.courses.map((c) => (c.id === courseId ? course : c)) });
  return course;
}
export async function removeExam(examId) {
  const { course } = await api(`/api/memory/exams/${examId}`, { method: 'DELETE' });
  remember({ courses: store.memory.courses.map((c) => (c.id === course.id ? course : c)) });
  return course;
}
const mergeCoursePlan = (courseId, items) => remember({
  plans: [...(store.memory?.plans || []).filter((x) => x.courseId !== courseId), ...items],
});
export async function generateCoursePlan(courseId) {
  const { items } = await apiJson(`/api/memory/courses/${courseId}/plan/generate?tz=${new Date().getTimezoneOffset()}`, 'POST', {});
  mergeCoursePlan(courseId, items);
  return items;
}
export async function addPlanItem(courseId, item) {
  const { items } = await apiJson(`/api/memory/courses/${courseId}/plan`, 'POST', item);
  mergeCoursePlan(courseId, items);
  return items;
}
export async function updatePlanItem(itemId, patch) {
  const { item } = await apiJson(`/api/memory/plan/${itemId}`, 'PATCH', patch);
  remember({ plans: (store.memory?.plans || []).map((x) => (x.id === itemId ? item : x)) });
  return item;
}
export async function removePlanItem(itemId) {
  await api(`/api/memory/plan/${itemId}`, { method: 'DELETE' });
  remember({ plans: (store.memory?.plans || []).filter((x) => x.id !== itemId) });
}

// Paid plans. On the web the server opens each Paddle checkout, so the browser never picks the price or whose plan it
// is. In the phone apps the App Store and Google Play require their own purchase sheet, reached through RevenueCat.
// Either way the provider's webhook updates the account, which arrives here as a status event.
const cap = window.Capacitor;
export const inApp = !!cap?.isNativePlatform?.();
export const appStore = inApp ? (cap.getPlatform() === 'ios' ? 'apple' : 'google') : null;
const rc = (method, options = {}) => cap.nativePromise('Purchases', method, options);
let rcUser = null;
async function storeReady() {
  const { user, storeKeys = {} } = store.account || {}, apiKey = storeKeys[cap.getPlatform()];
  if (!apiKey || !user) throw new Error('Plans are not on sale in the app yet.');
  if (!rcUser) await rc('configure', { apiKey, appUserID: user.id });
  else if (rcUser !== user.id) await rc('logIn', { appUserID: user.id });
  rcUser = user.id;
}
const customerInfo = async () => { const r = await rc('getCustomerInfo'); return r.customerInfo || r; };
async function storePurchase(plan) {
  await storeReady();
  const aPackage = (await rc('getOfferings')).current?.availablePackages?.find((p) => p.identifier === plan);
  if (!aPackage) throw new Error('That plan is not on sale in the app yet.');
  const options = { aPackage };
  const old = appStore === 'google' && (await customerInfo()).activeSubscriptions?.[0];
  if (old) options.googleProductChangeInfo = { oldProductIdentifier: old.split(':')[0] };  // replace the Play subscription, not add one
  try { await rc('purchasePackage', options); return 'bought'; }
  catch (e) { if (e?.data?.userCancelled || String(e?.code) === '1') return 'cancelled'; throw e; }
}

let paddle = null;
function loadPaddle({ clientToken, env }) {
  return paddle ||= new Promise((resolve, reject) => {
    const s = Object.assign(document.createElement('script'), { src: 'https://cdn.paddle.com/paddle/v2/paddle.js', async: true });
    s.onload = () => { if (env !== 'live') window.Paddle.Environment.set('sandbox'); window.Paddle.Initialize({ token: clientToken }); resolve(window.Paddle); };
    s.onerror = () => { paddle = null; reject(new Error('The checkout did not load. Try again.')); };
    document.head.append(s);
  });
}
/** Opens the purchase sheet for a plan, or moves a current web subscription to it. */
export async function choosePlan(plan) {
  if (inApp) return storePurchase(plan);
  const r = await apiJson('/api/account/checkout', 'POST', { plan });
  if (r.changed) return 'changed';
  (await loadPaddle(r)).Checkout.open({ transactionId: r.transactionId, customer: r.email ? { email: r.email } : undefined });
  return 'opened';
}
export async function manageSubscription() {
  if (!inApp) return location.assign((await apiJson('/api/account/manage', 'POST', {})).url);
  await storeReady();
  window.open((await customerInfo()).managementURL || (appStore === 'apple' ? 'https://apps.apple.com/account/subscriptions' : 'https://play.google.com/store/account/subscriptions'), '_blank');
}
export async function restorePurchases() { await storeReady(); await rc('restorePurchases'); }

export async function deleteAccount() { await api('/api/account', { method: 'DELETE' }); location.replace('/'); }
export async function logout() { try { await fetch('/api/auth/logout', { method: 'POST' }); } catch {} location.reload(); }
export const fetchCheatsheet = (jobId) => api(`/api/jobs/${jobId}/cheatsheet`);
export const fetchCourseCheatsheet = (courseId) => api(`/api/courses/${courseId}/cheatsheet?tz=${new Date().getTimezoneOffset()}`);
export const fetchConceptDetail = (name) => api(`/api/learning/concepts/${encodeURIComponent(name)}`);
// In-flight deduped + TTL-cached review overview so cold loads issue one GET /api/review and nav badge stays live.
let overviewAt = 0, overviewFlight = null, overviewSeq = 0;
export function loadOverview({ force = false, tz = new Date().getTimezoneOffset() } = {}) {
  if (!force && store.overview && Date.now() - overviewAt < 60e3) return Promise.resolve(store.overview);
  if (!force && overviewFlight) return overviewFlight;
  const seq = ++overviewSeq;
  const flight = api(`/api/review?tz=${tz}`).then((d) => {
    if (seq === overviewSeq) { store.overview = d; overviewAt = Date.now(); emit(); }
    return d;
  }).finally(() => { if (overviewFlight === flight) overviewFlight = null; });
  overviewFlight = flight;
  return flight;
}
export function invalidateOverview() { overviewAt = 0; return loadOverview({ force: true }).catch(() => null); }
export const startPracticeRound = (body) => apiJson('/api/practice/round', 'POST', body);
/** A practice round as it is made: `onEvent` gets the round, then each question as it passes its checks, then done. */
export async function streamPracticeRound(body, onEvent) {
  const res = await apiFetch('/api/practice/round', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, stream: true }) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `request failed (${res.status})`);
  await readNdjson(res, onEvent);
}
export const answerPractice = (body) => apiJson('/api/practice/answer', 'POST', body);
export const submitPracticeExam = (body) => apiJson('/api/practice/submit', 'POST', body);
export const fetchDevMetrics = (days = 30) => api(`/api/dev/metrics?days=${days}`);
export async function startTopicLesson({ topic, knows = '', depth = 'standard', course = '', courseId = null }) {
  const r = await apiJson('/api/topics', 'POST', { topic, knows, depth, course, courseId, settings: currentSettings() });
  upsert(r.job);
  return { id: r.id, part: r.part, cached: r.cached };
}

export const theme = () => { try { return localStorage.getItem('es-theme') || 'dark'; } catch { return 'dark'; } };
export function setTheme(t) {
  try { localStorage.setItem('es-theme', t); } catch {}
  if (t === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
}

// The look (Settings › Style) is kept per device like the theme; index.html applies it before the first paint.
// Board and Lab are dark only, so the browser chrome takes their ground colour.
export const LOOKS = ['studio', 'board', 'lab'];
const LOOK_CHROME = { board: '#000000', lab: '#0d0d0c' };
export const look = () => { try { const v = localStorage.getItem('es-look'); return LOOKS.includes(v) ? v : 'studio'; } catch { return 'studio'; } };
export function setLook(l) {
  try { localStorage.setItem('es-look', l); } catch {}
  const root = document.documentElement;
  if (l === 'studio') delete root.dataset.look; else root.dataset.look = l;
  for (const m of document.querySelectorAll('meta[name=theme-color]')) m.content = LOOK_CHROME[l] || (m.media.includes('light') ? '#f5f6f9' : '#0b0c0f');
}

export async function startLesson(jobId, qid, explanation) {
  const r = await apiJson(`/api/jobs/${jobId}/lessons`, 'POST', { qid, settings: { ...currentSettings(), explanation } });
  upsert(r.job);
  return r.part;
}

export function saveResume(jobId, part, t, done = false) {
  const body = JSON.stringify({ t, done }), url = `/api/jobs/${jobId}/lessons/${part}/resume`;
  if (document.visibilityState === 'hidden' && navigator.sendBeacon) navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
  else fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
  const l = job(jobId)?.lessons?.[part];
  if (l) l.resume = { t, at: Date.now(), done };
}
