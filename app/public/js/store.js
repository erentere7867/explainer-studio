// The app's state: the library (uploads, their questions and lessons) polled from the server, the student's
// settings (kept on this device), and the theme. Views subscribe and redraw only what changed.
const listeners = new Set();
export const store = { jobs: [], loaded: false, settings: [], styles: {} };

export const LABEL = { teach: 'Teach', explain: 'Explain', quick: 'Quick' };
export const LONG = { teach: 'Teach from zero', explain: 'Explain while solving', quick: 'Quick solve' };

export function subscribe(f) { listeners.add(f); return () => listeners.delete(f); }
const emit = () => listeners.forEach((f) => f(store));

export async function api(path, opts = {}) {
  const r = await fetch(path, opts);
  if (r.status === 401) { location.reload(); throw new Error('signed out'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `request failed (${r.status})`);
  return j;
}

let timer = null, lastJson = '';
export async function refresh() {
  clearTimeout(timer);
  try {
    const { jobs } = await api('/api/jobs');
    const json = JSON.stringify(jobs);
    if (json !== lastJson) { lastJson = json; store.jobs = jobs; store.loaded = true; emit(); }
  } catch (e) { console.warn(e); }
  timer = setTimeout(refresh, busy() ? 2000 : 15000);
}
export const busy = () => store.jobs.some((j) => j.status === 'reading' || Object.values(j.lessons || {}).some((l) => ['queued', 'running'].includes(l.status)));
export const job = (id) => store.jobs.find((j) => j.id === id);
export const lessonOf = (jobId, part) => job(jobId)?.lessons?.[part];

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
export const getSetting = (k) => values[k] ?? store.settings.find((s) => s.key === k)?.default;
export function setSetting(k, v) { values[k] = v; try { localStorage.setItem(KEY, JSON.stringify(values)); } catch {} }
export const currentSettings = () => Object.fromEntries(store.settings.map((s) => [s.key, getSetting(s.key)]));

export async function loadSettings() {
  const d = await api('/api/settings');
  store.settings = d.settings;
  store.styles = d.styles;
}

// ── theme ─────────────────────────────────────────────────────────────────────────────────────────────────────
export const theme = () => { try { return localStorage.getItem('es-theme') || 'system'; } catch { return 'system'; } };
export function setTheme(t) {
  try { localStorage.setItem('es-theme', t); } catch {}
  if (t === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
}

// ── actions ───────────────────────────────────────────────────────────────────────────────────────────────────
export async function startLesson(jobId, qid, explanation) {
  await api(`/api/jobs/${jobId}/lessons`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ qid, settings: { ...currentSettings(), explanation } }) });
  await refresh();
  return explanation === 'teach' ? qid : `${qid}-${explanation}`;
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
