// App state: SSE-synced library (with polling fallback), device settings, theme, account, and student memory.
import { localDay } from './dom.js';
import { setLanguage } from './i18n.js';
import { setNotifying } from './notify.js';

const listeners = new Set();
/** jobs: what they sent in; lessons: those they opened, the latest first. */
export const store = { jobs: [], lessons: [], loaded: false, account: null, memory: null, study: null };
/** Where a student stands on an idea, in words. */
export const STATUS = { new: 'Not started', weak: 'Needs work', learning: 'Learning', fading: 'Fading', secure: 'Secure' };

export function subscribe(f) { listeners.add(f); return () => listeners.delete(f); }
const emit = () => { listeners.forEach((f) => f(store)); clearTimeout(keeping); keeping = setTimeout(keepHome, 1000); };

export const pref = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
export const setPref = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

/** What to tell the student. A plan's limit says nothing here: the sheet with the plans is already open. */
export function friendly(e) {
  if (e?.limit) return '';
  const m = String(e?.message || '');
  if (e instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(m)) return 'No connection. Check your internet and try again.';
  if (/^request failed \(5/.test(m)) return 'Something went wrong on our side. Try again in a moment.';
  if (/^request failed/.test(m)) return 'That did not work. Try again.';
  return m || 'That did not work. Try again.';
}

/** The page asked for the first things itself, before any code was here (index.html). Each answer is used once. */
function early(path) { const r = window.early?.[path]; if (r) delete window.early[path]; return r; }
export async function apiFetch(path, opts = null) {
  const r = await ((!opts && early(path)) || fetch(path, opts || {}));
  if (r.status === 401) { signedOut(); throw new Error('signed out'); }
  return r;
}

function refusal(r, { error }) {
  if (r.status === 402) window.dispatchEvent(new CustomEvent('limit', { detail: error }));
  return Object.assign(new Error(error || `request failed (${r.status})`), { refused: true, status: r.status, limit: r.status === 402 });
}
export async function api(path, opts = null) {
  const r = await apiFetch(path, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw refusal(r, j);
  return j;
}

const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
export const apiJson = (path, method, body) => api(path, json(method, body));
const tz = () => new Date().getTimezoneOffset();

/** Posts and reads the answer as it comes, one event a line. Throws before `onOpen` when it was refused or never arrived. */
export async function streamJson(path, body, onEvent, { signal, onOpen = () => {} } = {}) {
  const res = await apiFetch(path, { ...json('POST', body), signal });
  if (!res.ok) throw refusal(res, await res.json().catch(() => ({})));
  onOpen();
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

export const nounOf = (j) => (j?.kind === 'notes' ? 'study notes' : (j?.questions?.length || 0) > 1 ? 'question set' : 'question');
export function whyFailed(error) {
  const m = String(error || '');
  if (/server restart/i.test(m)) return 'It was interrupted. Start it again.';
  if (/nothing happened for/i.test(m)) return 'It got stuck. Start it again.';
  if (/allowance is used|you have used your/i.test(m)) return m;
  if (/tts|voice|narrat|speech|elevenlabs|audio/i.test(m)) return 'The sound could not be added. Try again in a minute.';
  if (/timed? ?out|ECONN|fetch failed|network|5\d\d/i.test(m)) return 'It took too long. Try again in a minute.';
  return 'Something went wrong. Try again.';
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
/** The colour a course keeps everywhere, as a class (css/app.css, .c1 to .c6); '' for no course. */
export const colourOf = (id) => { const i = (store.memory?.courses || []).findIndex((c) => c.id === id); return i < 0 ? '' : `c${(i % 6) + 1}`; };
export const courseOf = (j) => (j?.courseId && store.memory?.courses.find((c) => c.id === j.courseId)) || null;
export const removeJob = async (id) => { await api(`/api/jobs/${id}`, { method: 'DELETE' }); remove(id); };

// SSE library stream with automatic polling fallback
const newer = (mine, theirs) => (mine && (mine.rev || 0) > (theirs.rev || 0) ? mine : theirs);
const jobsChanged = (prev, next) => prev.length !== next.length || next.some((j, i) => prev[i].id !== j.id || (prev[i].rev || 0) !== (j.rev || 0));
const isBusy = () => store.jobs.some((j) => j.status === 'reading') || store.lessons.some((l) => ['waiting', 'making'].includes(l.status));

function setLibrary({ jobs, lessons = [] }) {
  const mine = new Map(store.jobs.map((j) => [j.id, j])), next = jobs.map((j) => newer(mine.get(j.id), j));
  const changed = !store.loaded || jobsChanged(store.jobs, next) || JSON.stringify(lessons) !== JSON.stringify(store.lessons);
  Object.assign(store, { jobs: next, lessons });
  fresh.library = true;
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
  try { setLibrary(await api('/api/jobs')); } catch (e) { console.warn(e); }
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
    on('library', setLibrary);
    on('job', upsert);
    on('lesson', keepLesson);
    on('removed', (d) => remove(d.id));
    on('reminder', (r) => window.dispatchEvent(new CustomEvent('reminder', { detail: r })));
    on('status', (d) => {
      if (!d) return;
      if (d.account) { store.account = { ...store.account, ...d.account }; emit(); }
    });
    on('ping', () => {});
    es.onerror = () => { if (es.readyState === EventSource.CLOSED || !worked || ++errors >= 3) poll(); };
  };
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : open()));
  open();
}

export const job = (id) => store.jobs.find((j) => j.id === id);

// Lessons
export const lessonOf = (id) => store.lessons.find((l) => l.id === id);
/** The lessons made for the questions of an upload. */
export const lessonsFor = (jobId, qid = null) => store.lessons.filter((l) => l.job === jobId && (!qid || l.qid === qid));
export const courseOfLesson = (l) => (l && (store.memory?.courses.find((c) => c.covers.some((x) => x.id === l.idea)) || courseOf(job(l.job)))) || null;
/** A lesson as the server just told it; how far the student got here is newer than what a message on its way says. */
function keepLesson(l) {
  const had = lessonOf(l.id);
  store.lessons = [{ ...had, ...l, ...(had?.t > (l.t || 0) && { t: had.t }) }, ...store.lessons.filter((x) => x !== had)].sort((a, b) => (b.at || 0) - (a.at || 0));
  emit(); rearm();
  if (l.status !== 'ready' || !had || had.status === 'ready') return;
  loadStudy({ force: true }).catch(() => {});
  window.dispatchEvent(new CustomEvent('lesson-ready', { detail: l }));
}
/** Asks for a lesson: { idea } or { topic } with a courseId, or { job, qid }. It is there, or being made. */
export async function askLesson(body) { const { lesson } = await apiJson('/api/lessons', 'POST', body); keepLesson(lesson); return lesson; }
/** The same lesson, made again the way this student wants it. */
export async function ownLesson(id, request) { const { lesson } = await apiJson(`/api/lessons/${id}/version`, 'POST', { request }); keepLesson(lesson); return lesson; }
export async function removeLesson(id) { await api(`/api/lessons/${id}`, { method: 'DELETE' }); store.lessons = store.lessons.filter((l) => l.id !== id); emit(); }
export function saveProgress(id, t) {
  const body = JSON.stringify({ t }), url = `/api/lessons/${id}/progress`, l = lessonOf(id);
  if (l) Object.assign(l, { t, at: Date.now(), done: l.done || t >= 0.85 * l.dur });
  if (document.visibilityState === 'hidden' && navigator.sendBeacon) navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
  else fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
}

// Device settings & theme
const KEY = 'es-settings';
let values = pref(KEY, {});
export const getSetting = (k) => values[k];
export const setSetting = (k, v) => { values[k] = v; setPref(KEY, values); };

export async function loadAccount() {
  try {
    const r = await (early('/api/account') || fetch('/api/account'));
    const data = r.ok ? await r.json().catch(() => null) : null;
    if (!data) return null;
    store.account = data; emit(); return data;
  } catch { return null; }
}

// What the student told the app, and what it worked out from their work.
const remember = (patch) => { store.memory = { ...store.memory, ...patch }; emit(); };
const setCourseTo = (course) => { remember({ courses: store.memory.courses.map((c) => (c.id === course.id ? course : c)) }); loadStudy({ force: true }).catch(() => {}); return course; };
const inMemory = async (path, method, body) => { await memoryFlight; return apiJson(`/api/memory/${path}?tz=${tz()}`, method, body); }; // after the answer on its way, which would undo the change on screen
let memoryFlight = null;
export const loadMemory = () => (memoryFlight = api(`/api/memory?tz=${tz()}`).then((d) => { store.memory = d; fresh.memory = true; emit(); return true; }).catch((e) => { console.warn(e); return false; }));
export async function saveProfile(patch) {
  remember(await inMemory('profile', 'PATCH', patch));
  if (patch.language) { await setLanguage(patch.language).catch(() => {}); loadStudy({ force: true }).catch(() => {}); } // what things are called changes with it
}
export const saveName = async (name) => { store.account = await apiJson('/api/account', 'PATCH', { name }); emit(); };
export const savePassword = async (body) => { store.account = await apiJson('/api/account/password', 'POST', body); emit(); };
export const sendPasswordCode = (email) => apiJson('/api/auth/email/start', 'POST', { email });
export const addCourse = async (name) => { const { course } = await inMemory('courses', 'POST', { name }); remember({ courses: [...store.memory.courses, course] }); return course; };
export const setCourse = async (id, patch) => setCourseTo((await inMemory(`courses/${id}`, 'PATCH', patch)).course);
export async function dropCourse(id) {
  await inMemory(`courses/${id}`, 'DELETE');
  remember({ courses: store.memory.courses.filter((c) => c.id !== id), preferences: store.memory.preferences.filter((x) => x.course !== id) });
  loadStudy({ force: true }).catch(() => {});
}
export const addIdeas = async (courseId, names) => setCourseTo((await inMemory(`courses/${courseId}/ideas`, 'POST', { names })).course);
/** Which topics of a course their class has covered: these, and no others. */
export async function setMet(courseId, ideas, lost = null) { await inMemory(`courses/${courseId}/met`, 'POST', { ideas, lost }); await loadStudy({ force: true }).catch(() => {}); }
export const dropIdea = async (courseId, idea) => setCourseTo((await inMemory(`courses/${courseId}/ideas/${idea}`, 'DELETE')).course);
export const addExam = async (courseId, exam) => setCourseTo((await inMemory(`courses/${courseId}/exams`, 'POST', exam)).course);
export const editExam = async (examId, exam) => setCourseTo((await inMemory(`exams/${examId}`, 'PATCH', exam)).course);
export const removeExam = async (examId) => setCourseTo((await inMemory(`exams/${examId}`, 'DELETE')).course);
export const addPreference = async (text) => remember({ preferences: [...store.memory.preferences, (await inMemory('preferences', 'POST', { text })).preference] });
export async function dropPreference(id) { await inMemory(`preferences/${id}`, 'DELETE'); remember({ preferences: store.memory.preferences.filter((x) => x.id !== id) }); }

// The days ahead, the ideas and where they stand: worked out by the server on every visit.
let studyAt = 0, studyFlight = null;
export function loadStudy({ force = false } = {}) {
  if (!force && store.study && Date.now() - studyAt < 60e3) return Promise.resolve(store.study);
  if (!force && studyFlight) return studyFlight;
  const flight = studyFlight = api(`/api/study?tz=${tz()}`).then((d) => { if (studyFlight === flight) { store.study = d; studyAt = Date.now(); fresh.study = true; emit(); } return d; }).finally(() => { if (studyFlight === flight) studyFlight = null; });
  return flight;
}
/** They did something the plan hangs on: the next page that shows it asks for it anew. */
export const staleStudy = () => { studyAt = 0; };
export const ideaOf = (id) => store.study?.ideas.find((x) => x.id === id) || null;

// What Home shows, kept on this device: opening the app again draws it at once, and the server's answers then replace it.
// Only Home draws it; a page that needs more waits for the server. It is the student's own, so it goes when they sign out,
// and is drawn only while the server's `uid` cookie names the student it was kept for.
export const EXAM = 'es-exam'; // the exam under way (practice.js)
const HOME = 'es-home', fresh = { memory: false, study: false, library: false };
let keeping = 0, drawn = null;
const signedInAs = () => /(?:^|; )uid=([^;]+)/.exec(document.cookie)?.[1];
/** The part of the state Home draws, and nothing else. */
export function homePart() {
  const { memory, study, jobs, lessons } = store, ready = lessons.filter((l) => l.status === 'ready');
  const days = study.days.slice(0, Math.max(7, 1 + study.days.findIndex((d) => d.steps.length))); // the week, and the next day with work
  const shown = new Set([...days.flatMap((d) => d.steps.flatMap((s) => s.ideas)), ...memory.courses.filter((c) => c.path).flatMap((c) => c.covers.map((x) => x.id))]);
  return { memory: { profile: { onboarded: memory.profile.onboarded, rest: memory.profile.rest, goal: memory.profile.goal }, courses: memory.courses, preferences: [] },
    study: { days, done: study.done, studied: study.studied, ready: study.ready, ideas: study.ideas.filter((x) => shown.has(x.id)).map(({ id, name, status }) => ({ id, name, status })) },
    jobs: jobs.slice(0, 1).map(({ id }) => ({ id })), lessons: ready.filter((l, i) => i < 3 || l === unfinished()) };
}
/** The lesson to go on with: the latest one left part way. */
export const unfinished = () => store.lessons.find((l) => l.status === 'ready' && !l.done && l.t > 5);
function keepHome() {
  const user = signedInAs();
  if (user && store.account?.user.id === user && Object.values(fresh).every(Boolean) && store.memory.profile.onboarded) setPref(HOME, { user, on: localDay(), ...homePart() });
}
/** Before a page is drawn: Home gets what was kept in place of what the server has not said yet, any other page does not. */
export function useKept(home) {
  let kept = home ? pref(HOME, null) : null;
  if (kept && kept.user !== signedInAs()) { localStorage.removeItem(HOME); kept = null; }
  const today = localDay(), days = kept?.study.days.filter((d) => d.date >= today) || [];
  if (days[0]?.date !== today) kept = null; // no plan for today in it
  else Object.assign(kept.study, { days, done: kept.on === today ? kept.study.done : [] });
  if (!fresh.memory) store.memory = kept?.memory || null;
  if (!fresh.study) store.study = kept?.study || null;
  if (!fresh.library) {
    for (const part of ['jobs', 'lessons']) {
      const own = store[part].filter((x) => !drawn?.[part].includes(x)); // sent in or asked for since the app was opened
      store[part] = [...own, ...(kept?.[part] || []).filter((x) => !own.some((o) => o.id === x.id))];
    }
    store.loaded = Boolean(kept);
  }
  drawn = kept;
}
/** For when what was kept cannot be drawn, say because an older version kept it. Whether there was anything to drop. */
export function dropKept() {
  const had = pref(HOME, null);
  if (had) localStorage.removeItem(HOME);
  return Boolean(had);
}
/** To the sign-in page, at an address sw.js always asks the server for, with nothing of the student left on this device. */
async function signedOut() {
  document.cookie = 'uid=; Path=/; Max-Age=0'; // no other tab keeps anything either
  try { localStorage.removeItem(HOME); localStorage.removeItem(EXAM); await caches.delete('shell'); } catch {}
  location.replace('/?out');
}
export async function deleteAccount() { await api('/api/account', { method: 'DELETE' }); await signedOut(); }
/** Signs out here: this device gets none of their reminders any more, and keeps nothing of theirs. */
export async function logout() {
  await setNotifying(false).catch(() => {});
  try { await fetch('/api/auth/logout', { method: 'POST' }); } catch {}
  await signedOut();
}
export const fetchCheat = (id, course) => api(`/api/cheat/${course ? 'course/' : ''}${id}?tz=${tz()}`);
export const theme = () => { try { return localStorage.getItem('es-theme') || 'dark'; } catch { return 'dark'; } };
export function setTheme(t) {
  try { localStorage.setItem('es-theme', t); } catch {}
  if (t === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
}
