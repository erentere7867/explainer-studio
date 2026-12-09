// The app's state: the library (uploads, their questions and lessons) as the server pushes it, the student's settings
// (kept on this device), and the theme. Views subscribe and redraw only what changed.
const listeners = new Set();
export const store = { jobs: [], loaded: false, settings: [], styles: {}, steps: null, expectedBoards: null, account: null, memory: null };

export const LABEL = { teach: 'Teach', explain: 'Explain', quick: 'Quick', topic: 'Lesson' };
export const LONG = { teach: 'Teach from zero', explain: 'Explain while solving', quick: 'Quick solve', topic: 'Topic lesson' };

export function subscribe(f) { listeners.add(f); return () => listeners.delete(f); }
const emit = () => listeners.forEach((f) => f(store));

/** What a student can act on, for any failure: the server's own message when it gave one, else a plain sentence. */
export function friendly(e) {
  const m = String(e?.message || '');
  if (e instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(m)) return 'No connection. Check your internet and try again.';
  if (/^request failed \(5/.test(m)) return 'Something went wrong on our side. Try again in a moment.';
  if (/^request failed/.test(m)) return 'That did not work. Try again.';
  return m || 'That did not work. Try again.';
}

export async function api(path, opts = {}) {
  const r = await fetch(path, opts);
  if (r.status === 401) { location.reload(); throw new Error('signed out'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `request failed (${r.status})`);
  return j;
}

/** What a library entry is called: a topic's lesson, one question, or a set of them (a photo or PDF with several). */
export const nounOf = (j) => (j?.kind === 'topic' ? 'lesson' : (j?.questions?.length || 0) > 1 ? 'question set' : 'question');
/** Where a library entry opens: a topic straight in its lesson once there is one to play or watch being written. */
export function hrefOf(j) {
  const part = j?.kind === 'topic' && Object.entries(j.lessons || {}).find(([, l]) => l.status !== 'failed')?.[0];
  return part ? `/l/${j.id}/${part}` : `/u/${j.id}`;
}

/** Why a lesson could not be made, in words the student can act on. */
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

/** The name an upload shows: the student's own, else its first question, else the file it came from. */
export function titleOf(j) {
  if (j.title) return j.title;
  const first = j.questions?.[0]?.text?.split('\n')[0]?.replace(/\s+/g, ' ').trim();
  if (!first) return j.name || 'Question';
  if (first.length <= 70) return first;
  let cut = first.slice(0, 68);
  if ((cut.match(/\$/g) || []).length % 2) cut = cut.slice(0, cut.lastIndexOf('$')).trimEnd(); // never half a formula
  return `${cut}…`;
}
export const renameJob = async (id, title) => { upsert((await api(`/api/jobs/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }) })).job); };
/** Files an upload under one of the student's courses ('' for none). */
export const moveJob = async (id, courseId) => { upsert((await api(`/api/jobs/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ courseId }) })).job); };
/** The course an upload is filed under, or null. */
export const courseOf = (j) => (j?.courseId && store.memory?.courses.find((c) => c.id === j.courseId)) || null;
export const removeJob = async (id) => { await api(`/api/jobs/${id}`, { method: 'DELETE' }); remove(id); };

// ── the library, kept up to date ──────────────────────────────────────────────────────────────────────────────
// The server pushes each change over one stream (/api/events): the whole library when it opens, then every job that
// changes. Where the stream does not get through (a proxy that holds it back, a network that keeps dropping it), the
// library is polled instead: every 2 s while something is being made, every 15 s otherwise. A tab out of sight
// holds neither (browsers allow few connections to one server), and catches up when it is shown again.
/** The server's copy of a job, unless the page has a newer one already (a stream message and a request can cross). */
const newer = (mine, theirs) => (mine && (mine.rev || 0) > (theirs.rev || 0) ? mine : theirs);
function jobsChanged(prev, next) {
  if (prev.length !== next.length) return true;
  for (let i = 0; i < next.length; i++) {
    if (prev[i].id !== next[i].id || (prev[i].rev || 0) !== (next[i].rev || 0)) return true;
  }
  return false;
}
function setLibrary(jobs) {
  const prev = store.jobs;
  const mine = new Map(prev.map((j) => [j.id, j]));
  const next = jobs.map((j) => newer(mine.get(j.id), j));
  const changed = !store.loaded || jobsChanged(prev, next);
  store.jobs = next;
  if (changed) { store.loaded = true; emit(); }
}
function upsert(j) {
  if (!j) return;
  const i = store.jobs.findIndex((x) => x.id === j.id);
  if (i >= 0 && newer(store.jobs[i], j) !== j) return;
  if (i >= 0) store.jobs[i] = j; else store.jobs.unshift(j);
  emit();
  rearm();
}
function remove(id) { store.jobs = store.jobs.filter((j) => j.id !== id); emit(); }

export async function refresh() {
  try { setLibrary((await api('/api/jobs')).jobs); } catch (e) { console.warn(e); }
  rearm();
}
let source = null, timer = null, alive = null, polling = false;
function stop() { source?.close(); source = null; polling = false; clearTimeout(timer); clearTimeout(alive); }
async function poll() {
  if (!polling) { stop(); polling = true; }
  await refresh();
}
// The next poll comes sooner as soon as something is being made (a lesson just started, say).
function rearm() {
  if (!polling) return;
  clearTimeout(timer);
  timer = setTimeout(poll, busy() ? 2000 : 15000);
}
/** Starts the live library (once, at boot). */
export function listen() {
  const open = () => {
    stop();
    if (document.hidden) return;
    if (typeof EventSource !== 'function') return poll();
    const es = source = new EventSource('/api/events');
    let errors = 0, worked = false;
    // The server pings every 20 s: a stream quiet for longer is held back on the way, and polling takes over.
    const seen = (msg = true) => { worked ||= msg; errors = 0; clearTimeout(alive); alive = setTimeout(poll, 45e3); };
    const on = (type, f) => es.addEventListener(type, (m) => { seen(); f(JSON.parse(m.data)); });
    seen(false);
    on('library', (d) => setLibrary(d.jobs));
    on('job', upsert);
    on('removed', (d) => remove(d.id));
    on('status', (d) => {
      if (!d) return;
      if (d.account) { store.account = d.account; emit(); }
      else if (d.credits !== undefined) {
        store.account = store.account ? { ...store.account, credits: d.credits } : { credits: d.credits };
        emit();
      }
    });
    on('ping', () => {});
    // The browser reconnects by itself (and gets the whole library again); a stream refused, failing before it ever
    // worked, or failing again and again gives way to polling until the tab is next shown.
    es.onerror = () => { if (es.readyState === EventSource.CLOSED || !worked || ++errors >= 3) poll(); };
  };
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : open()));
  open();
}
export const busy = () => store.jobs.some((j) => j.status === 'reading' || Object.values(j.lessons || {}).some((l) => ['queued', 'running'].includes(l.status)));
export const job = (id) => store.jobs.find((j) => j.id === id);
const lessonOf = (jobId, part) => job(jobId)?.lessons?.[part];

/** Every lesson, newest activity first (for "continue"). */
export function recentLessons() {
  const out = [];
  for (const j of store.jobs) {
    for (const [part, l] of Object.entries(j.lessons || {})) {
      const q = j.questions?.find((x) => x.id === l.qid);
      out.push({ job: j, part, lesson: l, question: q, at: l.resume?.at || l.started || j.created });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

// ── settings, on this device ──────────────────────────────────────────────────────────────────────────────────
const KEY = 'es-settings';
let values = {};
try { values = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch {}
export const getSetting = (k) => {
  const s = store.settings.find((x) => x.key === k);
  const v = values[k];
  if (v == null) return s?.default;
  if (s?.type === 'choice' && !s.allowText && s.choices && !(v in s.choices)) return s.default;
  return v;
};
export function setSetting(k, v) { values[k] = v; try { localStorage.setItem(KEY, JSON.stringify(values)); } catch {} }
export const currentSettings = () => Object.fromEntries(store.settings.map((s) => [s.key, getSetting(s.key)]));

export async function loadSettings() {
  const d = await api('/api/settings');
  store.settings = d.settings;
  store.styles = d.styles;
  store.steps = d.steps || null;
  store.expectedBoards = d.expectedBoards || null;
}

export async function loadAccount() {
  try {
    const r = await fetch('/api/account');
    if (!r.ok) return null;
    const data = await r.json().catch(() => null);
    if (!data) return null;
    store.account = data;
    emit();
    return data;
  } catch {
    return null;
  }
}

// ── what the student told us (app/memory.mjs): profile, courses with exam dates, stated preferences ──────────────────
const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const remember = (patch) => { store.memory = { ...store.memory, ...patch }; emit(); };
/** Without it (the request failed) the app works as before: nothing is asked, nothing is personal. */
export async function loadMemory() { try { store.memory = await api('/api/memory'); } catch (e) { console.warn(e); } }
export const saveProfile = async (patch) => remember(await api('/api/memory/profile', json('PATCH', patch)));
export const addCourse = async (name) => remember({ courses: [...store.memory.courses, (await api('/api/memory/courses', json('POST', { name }))).course] });
export async function setCourse(id, patch) {
  const { course } = await api(`/api/memory/courses/${id}`, json('PATCH', patch));
  remember({ courses: store.memory.courses.map((c) => (c.id === id ? course : c)) });
}
export async function dropCourse(id) {
  await api(`/api/memory/courses/${id}`, { method: 'DELETE' });
  remember({ courses: store.memory.courses.filter((c) => c.id !== id), preferences: store.memory.preferences.filter((x) => x.course !== id) });
}
export const addPreference = async (text) => remember({ preferences: [...store.memory.preferences, (await api('/api/memory/preferences', json('POST', { text }))).preference] });
export async function dropPreference(id) {
  await api(`/api/memory/preferences/${id}`, { method: 'DELETE' });
  remember({ preferences: store.memory.preferences.filter((x) => x.id !== id) });
}

export async function switchPlan(plan) {
  store.account = await api('/api/account/plan', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ plan }),
  });
  emit();
  return store.account;
}

export async function logout() {
  try { await fetch('/api/auth/logout', { method: 'POST' }); } catch {}
  location.reload();
}

export const fetchCheatsheet = (jobId) => api(`/api/jobs/${jobId}/cheatsheet`);
export const fetchConceptDetail = (name) => api(`/api/learning/concepts/${encodeURIComponent(name)}`);
export const loadReviewOverview = (tz = new Date().getTimezoneOffset()) => api(`/api/review?tz=${tz}`);

// ── theme ─────────────────────────────────────────────────────────────────────────────────────────────────────
export const theme = () => { try { return localStorage.getItem('es-theme') || 'system'; } catch { return 'system'; } };
export function setTheme(t) {
  try { localStorage.setItem('es-theme', t); } catch {}
  if (t === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
}

// ── actions ───────────────────────────────────────────────────────────────────────────────────────────────────
export async function startLesson(jobId, qid, explanation) {
  const r = await api(`/api/jobs/${jobId}/lessons`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ qid, settings: { ...currentSettings(), explanation } }) });
  upsert(r.job);
  return r.part;
}

/** The student opened a question: the server starts solving it now, so the lesson they ask for next starts with its
 * answer worked out. Once per question (again later only if the server had no room for it just then). */
const asked = new Set();
export function prefetch(jobId, qid) {
  const key = `${jobId}:${qid}`;
  if (asked.has(key)) return;
  asked.add(key);
  fetch(`/api/jobs/${jobId}/questions/${qid}/prefetch`, { method: 'POST' }).then((r) => r.json())
    .then((r) => { if (r.state === 'busy') asked.delete(key); }, () => asked.delete(key));
}

export function saveResume(jobId, part, t, done = false) {
  const body = JSON.stringify({ t, done });
  const url = `/api/jobs/${jobId}/lessons/${part}/resume`;
  // On leaving the page a beacon still gets through.
  if (document.visibilityState === 'hidden' && navigator.sendBeacon) navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
  else fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
  const l = lessonOf(jobId, part);
  if (l) l.resume = { t, at: Date.now(), done };
}
