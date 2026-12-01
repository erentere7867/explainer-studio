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

// The lesson is the web page the engine built: it plays its own narration and draws the boards in step. The page is
// 1920×1080, scaled to fit; its window.player is driven from these controls (same origin).
function playerView(l) {
  const frame = h('iframe', { src: l.page, title: 'lesson', allow: 'autoplay; fullscreen' });
  const screen = h('div', { class: 'screen' }, frame);
  const play = h('button', { type: 'button', class: 'pbtn', title: 'play / pause (space)' }, '▶');
  const time = h('span', { class: 'time' }, `0:00 / ${fmt(l.seconds || 0)}`);
  const seek = h('input', { type: 'range', class: 'seek', min: 0, max: 1000, value: 0 });
  const rate = h('select', { title: 'speed' }, ...[0.9, 1, 1.1, 1.25, 1.5].map((r) => h('option', { value: r, selected: r === 1 }, `${r}×`)));
  const boards = h('select', { title: 'jump to a board' }, h('option', { value: '' }, 'Boards'));
  const cc = h('button', { type: 'button', class: 'pbtn on', title: 'subtitles' }, 'CC');
  const full = h('button', { type: 'button', class: 'pbtn', title: 'full screen' }, '⛶');
  const note = h('div', { class: 'pnote', hidden: true }, 'Paused for you to think. Press play when you are ready.');
  const box = h('div', { class: 'player' }, screen, h('div', { class: 'controls' }, play, time, seek, rate, boards, cc, full), note);
  const fit = () => {
    const full = document.fullscreenElement === screen;
    const s = full ? Math.min(screen.clientWidth / 1920, screen.clientHeight / 1080) : screen.clientWidth / 1920;
    frame.style.transform = `scale(${s})`;
    frame.style.left = full ? `${(screen.clientWidth - 1920 * s) / 2}px` : '0';
    frame.style.top = full ? `${(screen.clientHeight - 1080 * s) / 2}px` : '0';
  };
  new ResizeObserver(fit).observe(screen);
  document.addEventListener('fullscreenchange', fit);
  full.onclick = () => (document.fullscreenElement ? document.exitFullscreen() : screen.requestFullscreen());
  frame.addEventListener('load', async () => {
    const w = frame.contentWindow;
    for (let i = 0; i < 200 && !w.player; i++) await new Promise((r) => setTimeout(r, 100));
    const P = w.player;
    if (!P) return;
    let dragging = false;
    P.on((st) => {
      play.textContent = st.playing ? '❚❚' : '▶';
      time.textContent = `${fmt(st.t)} / ${fmt(st.dur)}`;
      if (!dragging) seek.value = Math.round((1000 * st.t) / st.dur);
      note.hidden = !st.waiting;
    });
    play.onclick = () => P.toggle();
    seek.oninput = () => { dragging = true; time.textContent = `${fmt((seek.value / 1000) * P.state().dur)} / ${fmt(P.state().dur)}`; };
    seek.onchange = () => { P.seek((seek.value / 1000) * P.state().dur); dragging = false; };
    rate.onchange = () => P.setRate(Number(rate.value));
    boards.append(...P.boards().map((b, i) => h('option', { value: b.t }, `${i + 1}. ${b.title}`)));
    boards.onchange = () => { if (boards.value !== '') P.seek(Number(boards.value) + 0.01); boards.value = ''; };
    let subs = true;
    cc.onclick = () => { subs = !subs; P.setSubtitles(subs); cc.classList.toggle('on', subs); };
  });
  return box;
}

function mp4View(job, part, l) {
  const m = l.mp4;
  const ask = (label) => h('button', { type: 'button', class: 'ghost small-btn', onclick: async (e) => {
    e.target.disabled = true;
    await fetch(`/api/jobs/${job.id}/lessons/${part}/video`, { method: 'POST' });
    refresh();
  } }, label);
  let body;
  if (!m) body = ask('Make an MP4 to download');
  else if (m.status === 'done') body = h('a', { href: m.url, download: `${part}.mp4` }, 'Download the MP4');
  else if (m.status === 'failed') body = ask('The MP4 failed: try again');
  else body = h('span', { class: 'muted' }, m.status === 'queued' ? 'MP4 waiting in line…' : `Making the MP4… ${m.progress || 0}%`);
  return h('div', { class: 'mp4 small' }, body);
}

function lessonView(job, part, l) {
  const el = h('div', { class: `lesson ${l.status}`, id: `l-${job.id}-${part}` });
  el.append(h('div', { class: 'lesson-head' }, h('b', {}, LABEL[l.explanation] || l.explanation),
    h('span', { class: 'muted' }, l.settings?.voice ? ` · ${l.settings.voice}` : '', l.settings?.speed ? ` · voice ${l.settings.speed}×` : '')));
  if (l.status === 'done' && l.page) {
    el.append(playerView(l), h('div', { class: 'muted small' }, `${fmt(l.seconds || 0)} long · ready in ${fmt(l.took || 0)}`), mp4View(job, part, l));
  } else if (l.status === 'done' && l.video) {
    el.append(h('video', { controls: true, preload: 'metadata', src: l.video })); // made before the web player
  } else if (l.status === 'failed') {
    el.append(h('p', { class: 'error' }, `Could not make this lesson: ${l.error}`));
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
  // Several questions: tick some and make them all with one type (each row also has its own type buttons).
  if ((job.questions || []).length > 1) {
    const type = h('select', { class: 'mini' }, ...Object.entries(LABEL).map(([k, v]) => h('option', { value: k, selected: k === get('explanation') }, v)));
    const pick = h('button', { type: 'button', class: 'small-btn', onclick: async (e) => {
      const ids = [...card.querySelectorAll('.pick:checked')].map((c) => c.value);
      if (!ids.length) return alert('Tick the questions to explain first.');
      e.target.disabled = true;
      for (const id of ids) await makeLesson(job, job.questions.find((q) => q.id === id), type.value);
    } }, 'Make the ticked ones');
    card.append(h('div', { class: 'pickbar' }, h('label', { class: 'check' }, h('input', { type: 'checkbox',
      onchange: (e) => card.querySelectorAll('.pick').forEach((c) => { c.checked = e.target.checked; }) }), 'all'), type, pick));
  }
  for (const q of job.questions || []) {
    const lessons = Object.entries(job.lessons || {}).filter(([, l]) => l.qid === q.id);
    const made = new Set(lessons.map(([, l]) => l.explanation));
    // A compact row: number, the start of the question (click to read it all), and one button per explanation type.
    const text = h('div', { class: 'q-text clamp', title: 'click to show the whole question',
      onclick: (e) => e.currentTarget.classList.toggle('clamp') }, q.text,
      q.options?.length ? h('span', { class: 'q-opts' }, ...q.options.map((o, i) => h('span', { class: q.key === 'ABCDEFGH'[i] ? 'key' : '' }, `${'ABCDEFGH'[i]}) ${o}`))) : null,
      q.corrected ? h('span', { class: 'fixed', title: 'the solver read the original and corrected the copied text' }, ' ✓ checked against the original') : null);
    const types = h('div', { class: 'types' }, ...Object.entries(LABEL).map(([k, v]) => h('button', {
      type: 'button', class: `type-btn ${made.has(k) ? 'made' : ''}`, title: made.has(k) ? 'made already: make it again with the current voice settings' : `make a ${v} lesson`,
      onclick: (e) => { e.target.disabled = true; makeLesson(job, q, k); },
    }, v.replace(' from zero', '').replace(' while solving', ''))));
    card.append(h('div', { class: 'question' },
      h('div', { class: 'q-row' }, (job.questions.length > 1 ? h('input', { type: 'checkbox', class: 'pick', value: q.id }) : null),
        h('span', { class: 'qn' }, q.id.replace('q0', 'Q').replace('q', 'Q')), text, types),
      ...lessons.map(([part, l]) => lessonView(job, part, l))));
  }
  return card;
}

async function makeLesson(job, q, explanation) {
  const r = await fetch(`/api/jobs/${job.id}/lessons`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ qid: q.id, settings: { ...currentSettings(), explanation } }) });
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
      // Keep finished lessons that are already on the page (their player keeps playing); only their MP4 line changes.
      for (const v of old.querySelectorAll('.lesson.done')) {
        const twin = fresh.querySelector(`#${CSS.escape(v.id)}`);
        if (!twin) continue;
        const m = twin.querySelector('.mp4');
        if (m) v.querySelector('.mp4')?.replaceWith(m);
        twin.replaceWith(v);
      }
      old.replaceWith(fresh);
    } else box.prepend(fresh);
  }
  if (jobs.length && !refresh.folded) { refresh.folded = true; $('#new').classList.add('folded'); }
  const running = jobs.some((j) => j.status === 'reading' || Object.values(j.lessons || {}).some((l) =>
    ['queued', 'running'].includes(l.status) || ['queued', 'running'].includes(l.mp4?.status)));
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
