// The lesson view: the board large in the centre, the controls and the board strip under it, the tutor on the right
// (a bottom sheet in portrait). The lesson is the page the engine built (1920×1080, scaled to fit); its
// window.player is driven from here (same origin).
import { fmt, h, icon, rich, toast } from './dom.js';
import { go } from './main.js';
import { openLibrary, openSettings, qLabel } from './sheets.js';
import { LABEL, LONG, job as jobOf, saveResume, store, subscribe } from './store.js';

const RATES = [1, 1.1, 1.25, 1.5, 0.9];
const STEPS = [ // what the student sees while a lesson is made, with the progress at which each step starts
  ['Reading your question', 0], ['Solving it with code', 10], ['Answer checked', 25], ['Writing the lesson', 30],
  ['Recording the narration', 75], ['Laying out the boards', 92],
];
const pref = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const setPref = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

export function lessonView(root, jobId, part) {
  let P = null; // the page's player, once loaded
  let st = { t: 0, dur: 0, playing: false };
  let boards = [];
  let shown = null; // 'page' | 'building' | 'failed'
  let failedNote = false, thumbsDone = false;
  let lastSave = 0;
  const cleanups = [];

  // ── layout ──────────────────────────────────────────────────────────────────────────────────────────────────
  const titleBox = h('div', { class: 'stack' });
  const tutorBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Tutor', 'aria-pressed': 'true', onclick: () => setTutor(!tutorOpen) }, icon('sidebar'));
  const top = h('header', { class: 'topbar' },
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Library', onclick: () => openLibrary({ job: jobId, part }) }, icon('menu')),
    h('div', { class: 'title' }, titleBox),
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Settings', onclick: openSettings }, icon('settings')),
    tutorBtn);
  const screen = h('div', { class: 'screen' });
  const coming = h('div', { class: 'coming', hidden: true, role: 'status' }, h('i', { class: 'dot pulse' }), 'The next board is being written. It continues by itself.');
  const stage = h('div', { class: 'stage' }, screen);

  const playBtn = h('button', { class: 'icon-btn play', type: 'button', 'aria-label': 'Play' }, icon('play'));
  const time = h('span', { class: 'time tabular' }, '0:00 / 0:00');
  const fill = h('div', { class: 'fill' }), knob = h('div', { class: 'knob' }), tip = h('div', { class: 'tip', hidden: true });
  const ticks = h('div');
  const buffer = h('div', { class: 'buffer', hidden: true });
  const scrub = h('div', { class: 'scrub', role: 'slider', tabindex: 0, 'aria-label': 'Lesson time', 'aria-valuemin': 0 },
    h('div', { class: 'track' }, fill, buffer, ticks), knob, tip);
  const rateBtn = h('button', { class: 'rate', type: 'button', 'aria-label': 'Playback speed' }, '1×');
  let cc = pref('es-cc', true);
  const ccBtn = h('button', { class: `icon-btn ${cc ? 'on' : ''} hide-sm`, type: 'button', 'aria-label': 'Subtitles', 'aria-pressed': String(cc) }, icon('cc'));
  const fsBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Full screen' }, icon('expand'));
  const controls = h('div', { class: 'controls' },
    h('button', { class: 'icon-btn hide-sm', type: 'button', 'aria-label': 'Back 10 seconds', onclick: () => P && P.seek(st.t - 10) }, icon('back10')),
    playBtn,
    h('button', { class: 'icon-btn hide-sm', type: 'button', 'aria-label': 'Forward 10 seconds', onclick: () => P && P.seek(st.t + 10) }, icon('fwd10')),
    time, scrub, rateBtn, ccBtn, fsBtn);
  const thumbs = h('div', { class: 'thumbs', role: 'list', 'aria-label': 'Boards' });
  const main = h('section', { class: 'lesson-main' }, stage, controls, thumbs);

  // The tutor panel: in this milestone a shell that already follows the board (the tutor itself comes next).
  const ctxBoard = h('b', {}), ctxLine = h('div', { class: 'muted', style: { fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } });
  const chat = h('div', { class: 'tutor-body', 'aria-live': 'polite' });
  const emptyState = h('div', { class: 'tutor-empty' },
    h('div', { class: 'avatar', style: { width: '48px', height: '48px', margin: '0 auto' } }, icon('sparkle')),
    h('h3', {}, 'Ask about anything on the board'),
    h('p', {}, 'Your tutor sees the board you are on and what was just said. It answers here and shows you on the board.'),
    h('div', { class: 'suggest' }, ['Why this step?', 'Where does this number come from?', 'Give me a simpler picture'].map((s) =>
      h('button', { type: 'button', onclick: () => ask(s) }, s))));
  chat.append(emptyState);
  const box = h('textarea', { rows: 1, placeholder: 'Ask your tutor…', 'aria-label': 'Message the tutor',
    oninput: () => { box.style.height = 'auto'; box.style.height = `${Math.min(140, box.scrollHeight)}px`; sendBtn.disabled = !box.value.trim(); },
    onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (box.value.trim()) ask(box.value.trim()); } } });
  const sendBtn = h('button', { class: 'icon-btn send', type: 'button', 'aria-label': 'Send', disabled: true, onclick: () => ask(box.value.trim()) }, icon('send'));
  const tutor = h('aside', { class: 'tutor', 'aria-label': 'Tutor' },
    h('div', { class: 'tutor-head', onclick: (e) => { if (!tutorOpen && !e.target.closest('button')) setTutor(true); } }, h('span', { class: 'grab', onclick: () => tutor.classList.toggle('full') }),
      h('span', { class: 'avatar' }, icon('sparkle')), h('b', {}, 'Tutor'),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Hide the tutor', onclick: (e) => { e.stopPropagation(); setTutor(false); } }, icon('close'))),
    h('div', { class: 'context', title: 'What the tutor sees' }, icon('eye'), h('div', { style: { minWidth: 0, display: 'grid' } }, ctxBoard, ctxLine)),
    chat,
    h('div', { class: 'tutor-foot' },
      h('button', { class: 'btn soft lost', type: 'button', onclick: () => ask("I didn't understand here.", true) }, icon('help'), 'I didn’t understand here'),
      h('div', { class: 'composer' }, box, sendBtn)));
  const view = h('div', { class: 'lesson-view' }, main, tutor);
  root.replaceChildren(top, view);

  let tutorOpen = pref('es-tutor', true);
  function setTutor(open) {
    tutorOpen = open;
    setPref('es-tutor', open);
    view.classList.toggle('no-tutor', !open);
    tutorBtn.classList.toggle('on', open);
    tutorBtn.setAttribute('aria-pressed', String(open));
    if (!open) tutor.classList.remove('full');
  }
  setTutor(tutorOpen);

  function ask(text, lost = false) {
    if (!text) return;
    emptyState.remove();
    if (!tutorOpen) setTutor(true);
    const where = boards.length ? `Board ${current() + 1} · ${fmt(st.t)}` : '';
    chat.append(h('div', { class: 'msg me' }, text),
      h('div', { class: 'msg system' }, `${where ? `${where} — ` : ''}the tutor joins in the next step of this build: it will answer here and ${lost ? 'explain this point another way' : 'mark the board'} as it talks.`));
    box.value = '';
    box.style.height = 'auto';
    sendBtn.disabled = true;
    chat.scrollTop = chat.scrollHeight;
  }

  // ── fitting the 1920×1080 board into the stage ──────────────────────────────────────────────────────────────
  const fit = () => {
    const fs = document.fullscreenElement === screen || document.webkitFullscreenElement === screen;
    const portrait = getComputedStyle(stage).display === 'block';
    const w = fs ? innerWidth : stage.clientWidth, hgt = fs ? innerHeight : stage.clientHeight;
    const s = portrait && !fs ? w / 1920 : Math.min(w / 1920, hgt / 1080);
    if (!fs) { screen.style.width = `${Math.floor(1920 * s)}px`; screen.style.height = `${Math.floor(1080 * s)}px`; }
    else { screen.style.width = screen.style.height = ''; }
    const frame = screen.querySelector('iframe');
    if (frame) {
      const fsS = fs ? Math.min(innerWidth / 1920, innerHeight / 1080) : s;
      frame.style.transform = `scale(${fsS})`;
      frame.style.left = fs ? `${(innerWidth - 1920 * fsS) / 2}px` : '0';
      frame.style.top = fs ? `${(innerHeight - 1080 * fsS) / 2}px` : '0';
    }
  };
  const ro = new ResizeObserver(fit);
  ro.observe(stage);
  cleanups.push(() => ro.disconnect());
  const canFs = document.fullscreenEnabled || document.webkitFullscreenEnabled;
  fsBtn.onclick = () => {
    if (canFs) {
      const on = document.fullscreenElement || document.webkitFullscreenElement;
      if (on) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      else (screen.requestFullscreen || screen.webkitRequestFullscreen).call(screen);
    } else { // iPhone: no element full screen; hide the panels instead
      const focus = !document.body.classList.contains('focus');
      document.body.classList.toggle('focus', focus);
      setTutor(!focus);
      thumbs.hidden = focus;
      top.hidden = focus;
      requestAnimationFrame(fit);
    }
  };
  const onFs = () => { fit(); const on = !!(document.fullscreenElement || document.webkitFullscreenElement); fsBtn.replaceChildren(icon(on ? 'shrink' : 'expand')); };
  document.addEventListener('fullscreenchange', onFs);
  document.addEventListener('webkitfullscreenchange', onFs);
  cleanups.push(() => { document.removeEventListener('fullscreenchange', onFs); document.removeEventListener('webkitfullscreenchange', onFs); document.body.classList.remove('focus'); });

  // ── the lesson, or how far it is ────────────────────────────────────────────────────────────────────────────
  function draw() {
    const j = jobOf(jobId), l = j?.lessons?.[part];
    if (!j || !l) {
      if (store.loaded) { controls.classList.add('off'); titleBox.replaceChildren(h('b', {}, 'Lesson not found')); screen.replaceChildren(building({ stage: 'Not found', progress: 0, status: 'failed', error: 'This lesson is not in your library.' })); }
      return;
    }
    const q = j.questions?.find((x) => x.id === l.qid);
    titleBox.replaceChildren(h('b', {}, `${qLabel(l.qid)} · `, rich(q?.text?.split('\n')[0] || j.name)),
      h('span', { class: 'sub' }, [LONG[l.explanation] || l.explanation, l.seconds ? fmt(l.seconds) : null, j.name].filter(Boolean).join(' · ')));
    // A streamed lesson plays from its first board, while the rest is written.
    const playable = l.page && (l.status === 'done' || (l.live && l.built > 0));
    controls.classList.toggle('off', !playable);
    if (playable) {
      if (shown !== 'page') { shown = 'page'; loadPage(l); }
      // The lesson just finished: its board pictures exist now.
      if (l.status === 'done' && P && !thumbsDone) { thumbsDone = true; boards = P.boards(); drawThumbs(boards, l, false); lastBoard = -1; }
      if (l.status === 'failed' && !failedNote) { failedNote = true; toast('The rest of this lesson could not be made. You can watch what is ready.', 5000); }
      return;
    }
    shown = l.status === 'failed' ? 'failed' : 'building';
    screen.replaceChildren(building(l));
    drawThumbs(null, l);
    time.textContent = '0:00';
    fit();
  }

  function building(l) {
    if (l.status === 'failed') {
      return h('div', { class: 'building' }, h('div', { class: 'inner' }, h('h3', {}, 'This lesson could not be made'),
        h('p', {}, l.error || 'Something went wrong.'),
        h('div', {}, h('button', { class: 'btn secondary sm', type: 'button', onclick: () => go(`/u/${jobId}`) }, 'Back to the questions'))));
    }
    const p = l.progress || 0;
    const now = STEPS.findLastIndex(([, at]) => p >= at);
    return h('div', { class: 'building' }, h('div', { class: 'inner' },
      h('h3', {}, l.status === 'queued' ? 'Waiting for the lesson before it' : 'Building your lesson'),
      h('p', {}, 'Every number is computed by code and checked before it reaches the board.'),
      h('div', { class: 'progress' }, h('i', { style: { width: `${Math.max(3, p)}%` } })),
      h('div', { class: 'steps' }, STEPS.map(([label], i) => h('div', { class: i < now ? 'did' : i === now ? 'now' : '' },
        icon(i < now ? 'check' : i === now ? 'spinner' : 'clock'), label)))));
  }

  function loadPage(l) {
    const frame = h('iframe', { src: l.page, title: 'Lesson', allow: 'autoplay; fullscreen' });
    screen.replaceChildren(frame, coming);
    boards = l.boards || [];
    drawThumbs(boards, l);
    fit();
    frame.addEventListener('load', async () => {
      const w = frame.contentWindow;
      for (let i = 0; i < 200 && !w.player; i++) await new Promise((r) => setTimeout(r, 100));
      P = w.player;
      if (!P) return;
      boards = P.boards();
      drawThumbs(boards, l, P.state().building);
      // A lesson that just started: play it (the student asked for it a moment ago).
      if (l.status !== 'done' && !l.resume && Date.now() - (l.started || 0) < 5 * 60e3) P.play();
      P.setSubtitles(cc);
      // Resume where the student left off (unless they had finished it).
      const r = l.resume;
      if (r && r.t > 3 && !r.done) { P.seek(r.t); toast(`Resuming at ${fmt(r.t)}`); }
      cleanups.push(P.on(onState));
      const sub = w.document.querySelector('#sub span');
      if (sub) new w.MutationObserver(() => { ctxLine.textContent = sub.textContent ? `“${sub.textContent}”` : ''; }).observe(sub, { childList: true, characterData: true, subtree: true });
    });
  }

  // ── controls ────────────────────────────────────────────────────────────────────────────────────────────────
  let dragging = false, lastBoard = -1, wasBuilding = false;
  const current = () => { let i = 0; boards.forEach((b, k) => { if (st.t >= b.t - 0.05) i = k; }); return i; };
  function onState(s) {
    const was = st.playing;
    st = s;
    playBtn.replaceChildren(icon(s.playing ? 'pause' : 'play'));
    playBtn.setAttribute('aria-label', s.playing ? 'Pause' : 'Play');
    if (!dragging) setScrub(s.t / s.dur);
    time.textContent = `${fmt(s.t)} / ${fmt(s.dur)}`;
    scrub.setAttribute('aria-valuemax', Math.round(s.dur));
    scrub.setAttribute('aria-valuenow', Math.round(s.t));
    if (ticks.childElementCount !== Math.max(0, boards.length - 1)) ticks.replaceChildren(...boards.slice(1).map((b) => h('i', { class: 'tick', style: { left: `${(100 * b.t) / s.dur}%` } })));
    const i = current();
    // A streamed lesson grows: new boards join the strip and the timeline as they are ready.
    if (s.boards !== boards.length || s.building !== wasBuilding) {
      wasBuilding = s.building;
      boards = P.boards();
      drawThumbs(boards, jobOf(jobId)?.lessons?.[part], s.building);
      ticks.replaceChildren();
      lastBoard = -1;
    }
    coming.hidden = !s.stalled;
    if (i !== lastBoard) {
      lastBoard = i;
      [...thumbs.children].forEach((t, k) => t.classList.toggle('now', k === i));
      thumbs.children[i]?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
      ctxBoard.textContent = boards[i] ? `Board ${i + 1} · ${boards[i].title}` : '';
    }
    const seen = thumbs.children[i]?.querySelector('.seen');
    if (seen) { const end = boards[i + 1]?.t ?? s.dur; seen.style.width = `${Math.min(100, (100 * (s.t - boards[i].t)) / Math.max(1, end - boards[i].t))}%`; }
    // Save the place every few seconds while playing, and at once when paused.
    const now = Date.now();
    if ((s.playing && now - lastSave > 5000) || (was && !s.playing)) { lastSave = now; saveResume(jobId, part, s.t, s.t >= s.dur - 1); }
  }
  const setScrub = (f) => { const pct = `${Math.max(0, Math.min(1, f || 0)) * 100}%`; fill.style.width = pct; knob.style.left = pct; };
  playBtn.onclick = () => P && P.toggle();
  rateBtn.onclick = () => {
    if (!P) return;
    const r = RATES[(RATES.indexOf(st.rate || 1) + 1) % RATES.length];
    P.setRate(r);
    rateBtn.textContent = `${r}×`;
  };
  ccBtn.onclick = () => { cc = !cc; setPref('es-cc', cc); P?.setSubtitles(cc); ccBtn.classList.toggle('on', cc); ccBtn.setAttribute('aria-pressed', String(cc)); };
  const at = (e) => { const r = scrub.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
  const showTip = (f) => {
    const t = f * st.dur;
    let i = 0; boards.forEach((b, k) => { if (t >= b.t) i = k; });
    tip.hidden = false;
    tip.style.left = `${f * 100}%`;
    tip.textContent = `${fmt(t)}${boards[i] ? ` · ${boards[i].title}` : ''}`;
  };
  scrub.addEventListener('pointerdown', (e) => { if (!P) return; dragging = true; scrub.setPointerCapture(e.pointerId); setScrub(at(e)); showTip(at(e)); });
  scrub.addEventListener('pointermove', (e) => { if (dragging) { setScrub(at(e)); showTip(at(e)); } });
  const end = (e) => { if (!dragging) return; dragging = false; tip.hidden = true; P.seek(at(e) * st.dur); };
  scrub.addEventListener('pointerup', end);
  scrub.addEventListener('pointercancel', () => { dragging = false; tip.hidden = true; });
  scrub.addEventListener('keydown', (e) => {
    if (!P) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); P.seek(st.t + 5); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); P.seek(st.t - 5); }
  });
  const keys = (e) => {
    if (!P || e.target.closest('textarea, input, select, [role=dialog]')) return;
    if (e.key === ' ' && !e.target.closest('button')) { e.preventDefault(); P.toggle(); }
    if (e.key === 'ArrowRight' && e.target === document.body) P.seek(st.t + 5);
    if (e.key === 'ArrowLeft' && e.target === document.body) P.seek(st.t - 5);
  };
  document.addEventListener('keydown', keys);
  cleanups.push(() => document.removeEventListener('keydown', keys));

  function drawThumbs(list, l, more = false) {
    if (!list) { // still building: placeholders where the boards will be
      const n = { teach: 9, explain: 6, quick: 4 }[l.explanation] || 6;
      thumbs.replaceChildren(...Array.from({ length: n }, (_, i) => h('div', { class: 'thumb pending', role: 'listitem' },
        h('div', { class: `pic ${i === 0 ? '' : 'skeleton'}` }, i === 0 ? 'building…' : ''), h('span', {}, i === 0 ? 'Question' : ''))));
      return;
    }
    thumbs.replaceChildren(...list.map((b, i) => h('button', { class: `thumb ${i === lastBoard ? 'now' : ''}`, type: 'button', role: 'listitem',
      'aria-label': `Board ${i + 1}: ${b.title}`, onclick: () => P && (P.seek(b.t + 0.01), P.play()) },
    // Board pictures are taken by the board check when the lesson is finished.
    h('div', { class: 'pic' }, l?.status === 'done' ? h('img', { src: `/lesson/${jobId}/${part}/thumb/${b.id}.jpg`, alt: '', loading: 'lazy', onerror: (e) => e.target.remove() }) : null,
      h('span', { class: 'n' }, i + 1), h('i', { class: 'seen', style: { width: '0' } })),
    h('span', {}, b.title))),
    // Boards still being written.
    ...(more ? [0, 1].map((k) => h('div', { class: 'thumb pending', role: 'listitem' },
      h('div', { class: `pic ${k ? 'skeleton' : ''}` }, k ? '' : 'writing…'), h('span', {}, k ? '' : 'Next board'))) : []));
  }

  // Leaving: keep the place.
  const leave = () => { if (P && st.t > 0) saveResume(jobId, part, st.t, st.t >= st.dur - 1); };
  const vis = () => { if (document.visibilityState === 'hidden') { leave(); } };
  document.addEventListener('visibilitychange', vis);
  window.addEventListener('pagehide', leave);
  cleanups.push(() => { leave(); P?.pause(); document.removeEventListener('visibilitychange', vis); window.removeEventListener('pagehide', leave); });

  draw();
  cleanups.push(subscribe(draw));
  return () => cleanups.forEach((f) => f());
}

export { LABEL };
