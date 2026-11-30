// Explainer Studio page: settings form built from the server's settings list, upload, and a live list of jobs.
const $ = (s, el = document) => el.querySelector(s);
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(kid));
  return el;
};
const STORE = 'explainer-settings';
let SETTINGS = [], STYLES = {};
let values = {};
try { values = JSON.parse(localStorage.getItem(STORE) || '{}'); } catch {}
const saveValues = () => { try { localStorage.setItem(STORE, JSON.stringify(values)); } catch {} };
const get = (key) => values[key] ?? SETTINGS.find((s) => s.key === key)?.default;

// ── settings form ──────────────────────────────────────────────────────────────────────────────────────────────
function renderStyles() {
  const box = $('#styles');
  box.replaceChildren(...Object.entries(STYLES).map(([k, s]) => h('button', {
    type: 'button', class: `style ${get('explanation') === k ? 'on' : ''}`,
    onclick: () => { values.explanation = k; saveValues(); renderStyles(); renderSettings(); },
  }, h('b', {}, s.name), h('span', { class: 'mins' }, `${s.minutes[0]}–${s.minutes[1]} min`), h('span', { class: 'muted' }, s.brief))));
}

function field(s) {
  const id = `set-${s.key}`, v = get(s.key);
  const set = (x) => { values[s.key] = x; saveValues(); };
  let input;
  if (s.type === 'boolean') {
    input = h('input', { type: 'checkbox', id, checked: !!v, onchange: (e) => set(e.target.checked) });
    return h('label', { class: 'check' }, input, h('span', {}, s.label));
  }
  if (s.type === 'number') {
    const out = h('output', {}, `${v}×`);
    input = h('input', { type: 'range', id, min: s.min, max: s.max, step: s.step, value: v,
      oninput: (e) => { out.textContent = `${e.target.value}×`; set(Number(e.target.value)); } });
    return h('label', {}, h('span', {}, s.label, ' ', out), input, s.hint ? h('small', { class: 'muted' }, s.hint) : null);
  }
  // A choice, optionally with free text (the tone).
  const custom = s.allowText && !(v in s.choices);
  const text = s.allowText ? h('input', { type: 'text', value: custom ? v : '', placeholder: 'describe the tone', hidden: !custom,
    oninput: (e) => set(e.target.value) }) : null;
  input = h('select', { id, onchange: (e) => {
    if (e.target.value === '__custom') { text.hidden = false; text.focus(); set(text.value || 'warm'); } else { if (text) text.hidden = true; set(e.target.value); }
  } }, ...Object.entries(s.choices).map(([k, c]) => h('option', { value: k, selected: k === v }, c.hint && s.key === 'voice' ? `${c.label} · ${c.hint}` : c.label)),
  s.allowText ? h('option', { value: '__custom', selected: custom }, 'Custom…') : null);
  const hint = s.key === 'tone' || s.key === 'gaps' ? h('small', { class: 'muted' }, (s.choices[v] || {}).hint || s.hint || '') : null;
  if (hint) input.addEventListener('change', (e) => { hint.textContent = (s.choices[e.target.value] || {}).hint || ''; });
  return h('label', {}, h('span', {}, s.label), input, text, hint);
}

function renderSettings() {
  const ex = get('explanation');
  $('#settings').replaceChildren(...SETTINGS.filter((s) => s.key !== 'explanation' && (!s.appliesTo || s.appliesTo.includes(ex))).map(field));
}

const currentSettings = () => Object.fromEntries(SETTINGS.map((s) => [s.key, get(s.key)]));

// ── upload ─────────────────────────────────────────────────────────────────────────────────────────────────────
let chosen = null;
function choose(file) {
  chosen = file;
  $('#dropText').replaceChildren(h('b', {}, file.name), h('br'), h('span', { class: 'muted' }, `${(file.size / 1024 / 1024).toFixed(1)} MB · click to change`));
}
$('#file').addEventListener('change', (e) => e.target.files[0] && choose(e.target.files[0]));
const drop = $('#drop');
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', (e) => e.dataTransfer.files[0] && choose(e.dataTransfer.files[0]));

$('#go').addEventListener('click', async () => {
  const err = $('#err'), text = $('#text').value.trim();
  err.hidden = true;
  if (!chosen && !text) { err.textContent = 'Add a file or paste the question first.'; err.hidden = false; return; }
  const form = new FormData();
  if (chosen) form.append('file', chosen);
  else form.append('text', text);
  form.append('settings', JSON.stringify(currentSettings()));
  $('#go').disabled = true;
  try {
    const r = await fetch('/api/jobs', { method: 'POST', body: form });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    chosen = null; $('#file').value = ''; $('#text').value = '';
    $('#dropText').replaceChildren(h('b', {}, 'Drop a photo, scan or PDF here'), h('br'), h('span', { class: 'muted' }, 'or click to choose a file (up to 20 MB)'));
    await refresh();
    document.getElementById(`job-${j.id}`)?.scrollIntoView({ behavior: 'smooth' });
  } catch (e) { err.textContent = e.message; err.hidden = false; }
  $('#go').disabled = false;
});

// ── jobs ───────────────────────────────────────────────────────────────────────────────────────────────────────
const LABEL = { teach: 'Teach from zero', explain: 'Explain while solving', quick: 'Quick solve' };
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

function lessonView(job, part, l) {
  const el = h('div', { class: `lesson ${l.status}`, id: `l-${job.id}-${part}` });
  el.append(h('div', { class: 'lesson-head' }, h('b', {}, LABEL[l.explanation] || l.explanation),
    h('span', { class: 'muted' }, l.settings?.voice ? ` · ${l.settings.voice}` : '', l.settings?.speed ? ` · ${l.settings.speed}×` : '')));
  if (l.status === 'done') {
    el.append(h('video', { controls: true, preload: 'metadata', src: l.video }),
      h('div', { class: 'muted small' }, `${fmt(l.seconds || 0)} long · made in ${fmt(l.took || 0)} · `, h('a', { href: l.video, download: `${part}.mp4` }, 'download')));
  } else if (l.status === 'failed') {
    el.append(h('p', { class: 'error' }, `Could not make this video: ${l.error}`));
  } else {
    const stage = l.status === 'queued' && l.position ? `Waiting (${l.position} ahead in line)` : l.stage;
    el.append(h('div', { class: 'stage' }, stage), h('div', { class: 'bar' }, h('i', { style: `width:${l.progress || 2}%` })));
  }
  if (l.log?.length) el.append(h('details', { class: 'log' }, h('summary', {}, 'details'), h('pre', {}, l.log.slice(-25).join('\n'))));
  return el;
}

function jobView(job) {
  const status = { reading: 'Reading the questions…', ready: `${job.questions?.length || 0} question(s) found`, failed: `Failed: ${job.error}`, queued: 'Waiting…' }[job.status] || job.status;
  const card = h('section', { class: 'card job', id: `job-${job.id}` },
    h('div', { class: 'job-head' }, h('b', {}, job.name || 'Question'), h('span', { class: `muted ${job.status === 'failed' ? 'error' : ''}` }, status)));
  if (job.status === 'reading') card.append(h('div', { class: 'bar' }, h('i', { class: 'busy' })));
  for (const q of job.questions || []) {
    const lessons = Object.entries(job.lessons || {}).filter(([, l]) => l.qid === q.id);
    card.append(h('div', { class: 'question' },
      h('div', { class: 'q-text' }, h('span', { class: 'qn' }, q.id.replace('q0', 'Q').replace('q', 'Q')), q.text),
      q.options?.length ? h('ol', { class: 'opts', type: 'A' }, ...q.options.map((o, i) => h('li', { class: q.key === 'ABCDEFGH'[i] ? 'key' : '' }, o))) : null,
      h('button', { type: 'button', class: 'small-btn', onclick: (e) => makeVideo(job, q, e.target) },
        lessons.length ? `Make another (${LABEL[get('explanation')]})` : `Make the video (${LABEL[get('explanation')]})`),
      ...lessons.map(([part, l]) => lessonView(job, part, l))));
  }
  return card;
}

async function makeVideo(job, q, btn) {
  btn.disabled = true;
  const r = await fetch(`/api/jobs/${job.id}/lessons`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ qid: q.id, settings: currentSettings() }) });
  if (!r.ok) alert((await r.json()).error);
  await refresh();
}

// Re-render a job card only when it changed, and never replace a video that is playing.
const last = new Map();
async function refresh() {
  const r = await fetch('/api/jobs');
  if (r.status === 401) return location.reload();
  const { jobs } = await r.json();
  const box = $('#jobs');
  for (const job of jobs) {
    const key = JSON.stringify(job);
    if (last.get(job.id) === key) continue;
    last.set(job.id, key);
    const old = document.getElementById(`job-${job.id}`), fresh = jobView(job);
    if (old) {
      // Keep video elements (and their playback position) that are already on the page.
      for (const v of old.querySelectorAll('.lesson.done')) {
        const twin = fresh.querySelector(`#${CSS.escape(v.id)}`);
        if (twin) twin.replaceWith(v);
      }
      old.replaceWith(fresh);
    } else box.prepend(fresh);
  }
  const running = jobs.some((j) => j.status === 'reading' || Object.values(j.lessons || {}).some((l) => ['queued', 'running'].includes(l.status)));
  clearTimeout(refresh.t);
  refresh.t = setTimeout(refresh, running ? 2000 : 10000);
}

(async () => {
  const r = await fetch('/api/settings');
  const data = await r.json();
  SETTINGS = data.settings;
  STYLES = data.styles;
  renderStyles();
  renderSettings();
  refresh();
})();
