// The lesson view: the board large in the centre, the controls and the board strip under it, the tutor on the right
// (a bottom sheet in portrait). The lesson is the page the engine built (1920×1080, scaled to fit), or for a lesson
// still being written its live page, which takes boards as they are ready; its window.player is driven from here
// (same origin).
import { createBoard, createInkBar } from './board.js';
import { cleanQText, edgeFade, fmt, h, icon, menu, rich, scribble, toast } from './dom.js';
import { go } from './main.js';
import { keyList, openLibrary, openSettings, qLabel, sheet } from './sheets.js';
import { LONG, courseOf, friendly, getSetting, job as jobOf, saveResume, store, subscribe, whyFailed } from './store.js';
import { createTutorPanel } from './tutor.js';

const RATES = [0.75, 1, 1.25, 1.5, 2];
const FALLBACK_STEPS = [
  ['designing', 'Planning the lesson'], ['reading', 'Reading the question'], ['solving', 'Solving it with code'], ['writing', 'Writing the lesson'],
  ['recording', 'Recording the narration'], ['checking', 'Checking the boards'],
];
// A topic has no question to read or solve: it is planned, and its worked example is checked.
const TOPIC_STEPS = { reading: null, designing: 'Planning the lesson', solving: 'Checking the example' };
const lessonSteps = (topic) => (store.steps ? Object.entries(store.steps).map(([k, [label]]) => [k, label]) : FALLBACK_STEPS)
  .map(([k, label]) => [k, topic && k in TOPIC_STEPS ? TOPIC_STEPS[k] : label]).filter(([k, label]) => label && (topic || k !== 'designing'));
const pref = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const setPref = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode: not kept */ } };
/** A tip shown once, until the student says "Got it" (kept on this device). */
const hintOnce = (key, text) => { if (pref(key, false)) return; toast(text, 0, { label: 'Got it', onclick: () => setPref(key, true) }); };

export function lessonView(root, jobId, part) {
  let P = null; // the page's player, once loaded
  let st = { t: 0, dur: 0, playing: false };
  let boards = []; // { id, t, title } of the boards ready so far
  let shown = null; // 'page' | 'building' | 'failed'
  let poster = null;
  const dropPoster = () => { poster?.remove(); poster = null; };
  let picturesShown = false, failedNote = false;
  let stepsTicked = null; // build steps already ticked off on screen: only a step that completes now draws its tick
  let lastSave = 0;
  const lesson = () => jobOf(jobId)?.lessons?.[part];
  const cleanups = [];

  // ── layout ──────────────────────────────────────────────────────────────────────────────────────────────────
  const titleBox = h('div', { class: 'stack' });
  const tutorBtn = h('button', { class: 'btn quiet sm', type: 'button', 'aria-label': 'Tutor', onclick: () => setTutor(!tutorOpen) }, icon('sidebar'), h('span', {}, 'Tutor'));
  const versionsBtn = h('button', { class: 'btn quiet sm', type: 'button', hidden: true, title: 'Boards you added to this lesson', onclick: () => openVersions() },
    icon('layers'), h('span', {}, 'Versions'));
  const top = h('header', { class: 'topbar' },
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Back', title: 'Back', onclick: () => { const c = courseOf(jobOf(jobId)); go(c ? `/c/${c.id}` : '/'); } }, icon('left')),
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Library', onclick: () => openLibrary({ job: jobId, part }) }, icon('library')),
    h('div', { class: 'title' }, titleBox),
    versionsBtn,
    h('button', { class: 'btn quiet sm', type: 'button', 'aria-label': 'Study sheet', title: 'Your notes and the tutor’s explanations, to print',
      onclick: () => go(`/s/${jobId}/${part}`) }, icon('notes'), h('span', {}, 'Study sheet')),
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Settings',
      onclick: () => openSettings({ onPencilOnlyChange: board.setPencilOnly }) }, icon('settings')),
    tutorBtn);
  const screen = h('div', { class: 'screen' });
  const boardContent = h('div', { class: 'board-content' });
  const coming = h('div', { class: 'coming', hidden: true, role: 'status' }, h('i', { class: 'dot pulse' }), 'The next board is being written. It continues by itself.');
  const stage = h('div', { class: 'stage' }, screen);

  const playBtn = h('button', { class: 'icon-btn play', type: 'button', 'aria-label': 'Play', onclick: () => P?.toggle() }, icon('play'));
  const time = h('span', { class: 'time tabular' }, '0:00 / 0:00');
  const fill = h('div', { class: 'fill' }), knob = h('div', { class: 'knob' }), tip = h('div', { class: 'tip', hidden: true });
  const ticks = h('div');
  const scrub = h('div', { class: 'scrub', role: 'slider', tabindex: 0, 'aria-label': 'Lesson time', 'aria-valuemin': 0 },
    h('div', { class: 'track' }, fill, ticks), knob, tip);
  const rateBtn = h('button', { class: 'rate', type: 'button', 'aria-label': 'Playback speed', 'aria-haspopup': 'menu', title: 'Playback speed' }, '1×');
  let cc = pref('es-cc', true);
  const ccBtn = h('button', { class: `icon-btn ${cc ? 'on' : ''} hide-sm`, type: 'button', 'aria-label': 'Subtitles', 'aria-pressed': String(cc), title: 'Subtitles' }, icon('cc'));
  const writeBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Write on the board', 'aria-pressed': 'false', title: 'Write on the board (the Pencil always writes)',
    onclick: () => setWriting(!board.state.writing) }, icon('pen'));
  const backBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Back 10 seconds', title: 'Back 10 seconds', onclick: () => P?.seek(st.t - 10) }, icon('back10'));
  const fwdBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Forward 10 seconds', title: 'Forward 10 seconds', onclick: () => P?.seek(st.t + 10) }, icon('fwd10'));
  const fsBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Full screen', title: 'Full screen (F)', onclick: () => toggleFs() }, icon('expand'));
  const controls = h('div', { class: 'controls' }, backBtn, playBtn, fwdBtn, time, scrub, rateBtn, ccBtn, writeBtn, fsBtn);
  const thumbs = edgeFade(h('div', { class: 'thumbs', role: 'group', 'aria-label': 'Boards' }));
  const main = h('section', { class: 'lesson-main' }, stage, controls, thumbs);

  // The layer over the board (ink, circle to ask, the tutor's marks) and the tutor beside it.
  const current = () => Math.max(0, boards.findLastIndex((b) => st.t >= b.t - 0.05));
  const inkUrl = `/api/jobs/${jobId}/lessons/${part}/ink`;
  const saving = new Map(); // board id -> { timer, sending, latest }: one save at a time, latest snapshot wins
  const board = createBoard({
    host: screen,
    getFrame: () => boardContent.querySelector('iframe'),
    onTap: () => P?.toggle(),
    onPinch,
    // A loop the student wrote stays as ink and offers to ask; a loop from "Circle to ask" asks at once.
    onLoop: (items, poly, kept) => (kept ? board.offer(poly, () => tutor.circle(items, poly)) : tutor.circle(items, poly)),
    onInk: (id, strokes) => {
      const state = saving.get(id) || {};
      clearTimeout(state.timer);
      state.latest = strokes;
      const send = () => {
        if (state.sending) return;
        state.sending = true;
        const snapshot = state.latest;
        fetch(inkUrl, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ board: id, strokes: snapshot }) })
          .then((r) => { if (!r.ok) throw new Error(`ink save: ${r.status}`); document.querySelector('.toast.ink')?.remove(); })
          .catch(() => { toast('Your writing is not saved yet. Check the connection.', 0, { label: 'Try again', onclick: send }); document.querySelector('.toast')?.classList.add('ink'); })
          .finally(() => { state.sending = false; if (state.latest !== snapshot) send(); });
      };
      const save = () => { saving.delete(id); send(); };
      state.timer = setTimeout(save, 600);
      saving.set(id, state);
    },
    // The finished board's picture (taken by the board check), for the crops the tutor gets.
    pictureUrl: (id) => (lesson()?.status === 'done' ? `/lesson/${jobId}/${part}/board/${id}.jpg` : null),
  });
  board.setPencilOnly(Boolean(getSetting('pencilOnly')));
  fetch(inkUrl).then((r) => (r.ok ? r.json() : {})).then((all) => board.setInk(all)).catch(() => {});
  // Writing: the tools take the place of the board strip. The Pencil writes at any time and brings them up.
  const inkBar = createInkBar(board, { onCheck: () => tutor.check(), onDone: () => setWriting(false),
    onCircle: () => { const on = !board.state.armed; board.arm(on); if (on) toast('Draw a loop around what you want to ask about.'); } });
  function setWriting(on, finger = on) {
    main.classList.toggle('writing', on);
    board.setWriting(finger);
    writeBtn.classList.toggle('on', on);
    writeBtn.setAttribute('aria-pressed', String(on));
  }
  board.layer.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'pen' || main.classList.contains('writing')) return;
    setWriting(true, false);
    fit();
    hintOnce('es-hint-pen', 'The Pencil writes on the board. Circle to ask, in the tools, asks about a part of it. Check my work has the tutor read your working.');
  }, { capture: true });
  const tutor = createTutorPanel({
    jobId, part, board,
    info: () => (P && boards.length ? { index: current(), count: boards.length, title: boards[current()]?.title || '', time: fmt(st.t), total: fmt(st.dur),
      playing: st.playing, building: st.building, said: st.said } : null),
    pause: () => P?.pause(),
    onOpen: () => setTutor(true),
    onClose: () => setTutor(false),
    onChange: (kind, request) => change(kind, request),
    onSeek: (idx) => { const b = boards[idx]; if (!b || !P) return false; P.seek(b.t + 0.01); P.play(); return true; },
    boardTitle: (idx) => boards[idx]?.title || '',
    topic: jobOf(jobId)?.kind === 'topic' || lesson()?.explanation === 'topic',
  });
  main.append(inkBar);
  const view = h('div', { class: 'lesson-view' }, main, tutor.el);
  root.replaceChildren(top, view);

  // On a phone the board comes first: the tutor opens from its button, every time.
  const phone = matchMedia('(max-width: 640px)').matches;
  let tutorOpen = phone ? false : pref('es-tutor', true);
  function setTutor(open) {
    tutorOpen = open;
    if (!phone) setPref('es-tutor', open);
    view.classList.toggle('no-tutor', !open);
    tutorBtn.classList.toggle('soft', open);
    tutorBtn.classList.toggle('quiet', !open);
    tutorBtn.setAttribute('aria-pressed', String(open));
    if (!open) tutor.el.classList.remove('full');
  }
  setTutor(tutorOpen);

  // ── boards the student asked for: another way (after a board) or slower (in its place), kept as versions ──────
  // The original lesson is never changed: a change is a set of boards the player puts in when the lesson loads,
  // unless the student switched it off (kept on this device).
  const changesUrl = `/api/jobs/${jobId}/lessons/${part}/changes`, offKey = `es-off-${jobId}-${part}`;
  let changes = [];
  const isOff = (c) => pref(offKey, []).includes(c.id);
  /** Puts a change's boards into the player: the first after (or in place of) its board, the rest after each other. */
  async function apply(c) {
    let after = c.after;
    for (const [i, seg] of c.segs.entries()) {
      await P.change(seg, after, { replace: c.kind === 'slower' && i === 0 });
      after = seg.id;
    }
  }
  async function loadChanges() {
    if (lesson()?.status !== 'done') return;
    try { ({ changes } = await (await fetch(changesUrl)).json()); } catch { changes = []; }
    versionsBtn.hidden = !changes.length;
    for (const c of changes) if (!isOff(c)) await apply(c);
  }
  // The lesson board a change hangs on: an added board counts as the board it was added to.
  const lessonBoard = (id) => changes.find((c) => c.segs.some((x) => x.id === id))?.after ?? id;
  async function change(kind, request) {
    if (lesson()?.status !== 'done' || !P) { toast('Boards can be added once the whole lesson is ready.'); return; }
    const id = lessonBoard(boards[current()].id), n = Number(id.slice(1)) + 1;
    P.pause();
    const note = tutor.note(h('span', { class: 'typing' }, h('i'), h('i'), h('i')),
      kind === 'slower' ? ` Writing board ${n} again, more slowly…` : ` Writing a new board after board ${n}…`,
      h('div', { class: 'small' }, 'Its numbers are checked against the computed facts before it is read aloud.'));
    try {
      const r = await fetch(changesUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, board: id, request }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      changes.push(j.change);
      versionsBtn.hidden = false;
      await apply(j.change);
      const first = j.change.segs[0].id;
      note.replaceChildren(icon('check'), kind === 'slower' ? ` Board ${n} has a slower version: “${j.change.title}”.` : ` Added “${j.change.title}” after board ${n}.`,
        h('div', {}, h('button', { class: 'btn soft sm offer', type: 'button', onclick: () => { const b = boards.find((x) => x.id === first); if (b) { P.seek(b.t + 0.01); P.play(); } } },
          icon('play'), 'Watch it now')));
    } catch (e) { note.replaceChildren(friendly(e) || 'The new board could not be made just now.'); }
    tutor.scroll();
  }
  function openVersions() {
    const off = new Set(pref(offKey, []));
    const rows = changes.map((c) => h('label', { class: 'version' },
      h('span', {}, h('b', {}, c.kind === 'slower' ? 'Slower: ' : 'Added: '), c.title, h('span', { class: 'muted small' }, ` · board ${Number(c.after.slice(1)) + 1}`)),
      h('input', { type: 'checkbox', checked: !off.has(c.id), onchange: (e) => (e.target.checked ? off.delete(c.id) : off.add(c.id)) })));
    const close = sheet({ title: 'Versions of this lesson',
      body: h('div', { class: 'versions' }, h('p', { class: 'muted' }, 'The original lesson is always kept. Choose which of your added boards play.'), ...rows),
      foot: [h('button', { class: 'btn secondary', type: 'button', onclick: () => { setPref(offKey, changes.map((c) => c.id)); close(); reload(); } }, 'Original lesson'),
        h('button', { class: 'btn primary', type: 'button', onclick: () => { setPref(offKey, [...off]); close(); reload(); } }, 'Play this version')] });
  }
  const reload = () => { picturesShown = false; loadPage(lesson()); };

  // ── fitting the 1920×1080 board into the stage ──────────────────────────────────────────────────────────────
  let zoom = { scale: 1, x: 0, y: 0 }, pinchStart, fullscreenFit, tutorBeforeFocus = false;
  function applyZoom() {
    const { scale } = zoom;
    const clampPan = (offset, viewport, slide) => {
      const margin = (viewport - slide) * scale / 2;
      const limit = viewport - slide * scale;
      return (limit >= 0 ? limit / 2 : Math.max(limit, Math.min(0, offset + margin))) - margin;
    };
    const w = screen.clientWidth, h = screen.clientHeight;
    zoom.x = clampPan(zoom.x, w, fullscreenFit ? 1920 * fullscreenFit : w);
    zoom.y = clampPan(zoom.y, h, fullscreenFit ? 1080 * fullscreenFit : h);
    boardContent.style.transform = scale === 1 ? '' : `translate(${zoom.x}px, ${zoom.y}px) scale(${scale})`;
    board.positionOffer();
  }
  function zoomAt(from, anchor, point, requestedScale) {
    const scale = Math.max(1, Math.min(4, requestedScale)), ratio = scale / from.scale;
    zoom = { scale, x: point.x - (anchor.x - from.x) * ratio, y: point.y - (anchor.y - from.y) * ratio };
    applyZoom();
  }
  function onPinch(x, y, distance, start) {
    const r = screen.getBoundingClientRect(), point = { x: x - r.left, y: y - r.top };
    if (start) pinchStart = { point, distance: Math.max(1, distance), zoom: { ...zoom } };
    else if (pinchStart) zoomAt(pinchStart.zoom, pinchStart.point, point, pinchStart.zoom.scale * distance / pinchStart.distance);
  }
  const isFull = () => [document.fullscreenElement, document.webkitFullscreenElement].includes(screen);
  const fit = () => {
    const fs = isFull();
    const portrait = getComputedStyle(stage).display === 'block'; // the stage is width-led in portrait (CSS)
    const s = fs ? Math.min(innerWidth / 1920, innerHeight / 1080) : portrait ? stage.clientWidth / 1920 : Math.min(stage.clientWidth / 1920, stage.clientHeight / 1080);
    fullscreenFit = fs ? s : null;
    screen.style.width = fs ? '' : `${Math.floor(1920 * s)}px`;
    screen.style.height = fs ? '' : `${Math.floor(1080 * s)}px`;
    const frame = boardContent.querySelector('iframe');
    if (frame) {
      frame.style.transform = `scale(${s})`;
      frame.style.left = fs ? `${(innerWidth - 1920 * s) / 2}px` : '0';
      frame.style.top = fs ? `${(innerHeight - 1080 * s) / 2}px` : '0';
    }
    applyZoom();
  };
  const ro = new ResizeObserver(fit);
  ro.observe(stage);
  cleanups.push(() => ro.disconnect());
  function toggleFs() {
    if (document.fullscreenEnabled || document.webkitFullscreenEnabled) {
      if (isFull()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      else (screen.requestFullscreen || screen.webkitRequestFullscreen).call(screen);
      return;
    }
    // iPhone: no element full screen; hide everything around the board instead.
    const focus = !document.body.classList.contains('focus');
    document.body.classList.toggle('focus', focus);
    // The tutor makes room for the board, and comes back only if it was open before.
    if (focus) { tutorBeforeFocus = tutorOpen; setTutor(false); } else setTutor(tutorBeforeFocus);
    thumbs.hidden = focus;
    top.hidden = focus;
    drawFsBtn(focus);
    requestAnimationFrame(fit);
  }
  function drawFsBtn(on = isFull()) {
    fsBtn.replaceChildren(icon(on ? 'shrink' : 'expand'));
    fsBtn.setAttribute('aria-label', on ? 'Leave full screen' : 'Full screen');
    fsBtn.title = on ? 'Leave full screen (F)' : 'Full screen (F)';
  }
  const showKeys = () => { const close = sheet({ title: 'Keyboard keys', body: keyList(), foot: h('button', { class: 'btn primary', type: 'button', onclick: () => close() }, 'Done') }); };
  const onFs = () => { fit(); drawFsBtn(); };
  document.addEventListener('fullscreenchange', onFs);
  document.addEventListener('webkitfullscreenchange', onFs);
  cleanups.push(() => { document.removeEventListener('fullscreenchange', onFs); document.removeEventListener('webkitfullscreenchange', onFs); document.body.classList.remove('focus'); });

  // ── the lesson, or how far it is ────────────────────────────────────────────────────────────────────────────
  let lastTitleKey = '';
  let lastDrawRev = -1;
  function draw() {
    const j = jobOf(jobId), l = lesson();
    if (!l) {
      if (store.loaded) {
        controls.classList.add('off');
        titleBox.replaceChildren(h('b', {}, 'Lesson not found'));
        screen.replaceChildren(progressCard({ status: 'failed', error: 'This lesson is not in your library.' }));
      }
      return;
    }
    const revKey = `${j.rev || 0}:${l.status}:${l.built || 0}:${l.step || ''}:${l.progress || 0}`;
    if (revKey === lastDrawRev && shown === 'page') return;
    lastDrawRev = revKey;
    const q = j.questions?.find((x) => x.id === l.qid);
    const cached = Boolean(l.fromCache || l.cached);
    const jobLabel = (!j.name || /\.(?:png|jpe?g|webp|gif|pdf)$/i.test(j.name) || /^(?:screenshot|ekran)/i.test(j.name)) && q?.topic ? q.topic : j.name;
    const titleKey = `${qLabel(l.qid, q)}|${q?.text?.split('\n')[0] || j.name}|${l.explanation}|${l.seconds || 0}|${jobLabel || ''}|${cached}`;
    if (titleKey !== lastTitleKey) {
      lastTitleKey = titleKey;
      titleBox.replaceChildren(h('b', {}, `${qLabel(l.qid, q)} · `, rich(cleanQText(q?.text?.split('\n')[0] || j.name))),
        h('span', { class: 'sub' },
          [LONG[l.explanation] || l.explanation, l.seconds ? fmt(l.seconds) : null, jobLabel].filter(Boolean).join(' · '),
          cached ? h('span', { class: 'chip cache-pill' }, 'Instant cache') : null));
    }
    // A streamed lesson plays from its first board, while the rest is written.
    const playable = l.page && (l.status === 'done' || (l.live && l.built > 0));
    controls.classList.toggle('off', !playable);
    if (!playable) {
      shown = l.status === 'failed' ? 'failed' : 'building';
      screen.replaceChildren(progressCard(l));
      drawThumbs([], l.explanation);
      fit();
      return;
    }
    if (shown !== 'page') { shown = 'page'; loadPage(l); }
    // The lesson just finished: the board check's pictures exist now.
    if (l.status === 'done' && P && !picturesShown) { picturesShown = true; drawThumbs(boards); }
    if (l.status === 'failed' && !failedNote) { failedNote = true; toast('The rest of this lesson could not be made. You can watch what is ready.', 5000); }
  }

  function progressCard(l) {
    if (l.status === 'failed') {
      return h('div', { class: 'building' }, h('div', { class: 'inner' }, h('h3', {}, 'This lesson could not be made'),
        h('p', {}, whyFailed(l.error)),
        h('div', {}, h('button', { class: 'btn secondary sm', type: 'button', onclick: () => go(`/u/${jobId}`) }, l.explanation === 'topic' ? 'Back to the lesson page' : 'Back to the questions'))));
    }
    const steps = lessonSteps(l.explanation === 'topic');
    const p = l.progress || 0, now = Math.max(0, steps.findIndex(([step]) => step === l.step));
    const ticked = stepsTicked ?? now; // steps done before this page opened show finished
    stepsTicked = Math.max(ticked, now);
    const boardNote = l.built > 0 ? ` (${l.built}${l.total ? ` of ${l.total}` : ''} boards ready)` : '';
    return h('div', { class: 'building' }, h('div', { class: 'inner' },
      h('h3', {}, l.status === 'queued' ? 'Waiting for the lesson before it' : `Building your lesson${boardNote}`),
      h('p', {}, 'Every number is computed by code and checked before it reaches the board.'),
      l.status === 'running' ? h('p', {}, 'It keeps going if you leave. The lesson starts playing as soon as its first board is ready.') : null,
      h('div', { class: 'progress' }, h('i', { style: { width: `${Math.max(3, p)}%` } })),
      h('div', { class: 'steps' }, steps.map(([, label], i) => h('div', { class: i < now ? 'did' : i === now ? 'now' : '' },
        i < now ? scribble('tick', { draw: i >= ticked }) : icon(i === now ? 'spinner' : 'clock'), label)))));
  }

  function loadPage(l) {
    const frame = h('iframe', { src: l.page, title: 'Lesson', allow: 'autoplay; fullscreen' });
    boardContent.replaceChildren(frame, board.layer);
    // Until it plays, the first board is shown finished instead of an empty one.
    const first = Array.isArray(l.boards) && l.boards[0]?.id;
    poster = first && l.status === 'done' ? h('button', { class: 'poster', type: 'button', 'aria-label': 'Play the lesson', onclick: () => P?.play() },
      h('img', { src: `/lesson/${jobId}/${part}/board/${first}.jpg`, alt: '', onerror: () => dropPoster() }), h('span', { class: 'poster-play' }, icon('play'))) : null;
    screen.replaceChildren(boardContent, coming, ...(poster ? [poster] : []));
    boards = Array.isArray(l.boards) ? l.boards : [];
    drawThumbs(boards);
    fit();
    frame.addEventListener('load', async () => {
      const w = frame.contentWindow;
      for (let i = 0; i < 200 && !w.player; i++) await new Promise((r) => setTimeout(r, 100));
      P = w.player;
      if (!P) return;
      P.setSubtitles(cc);
      // Resume where the student left off (unless they had finished it); a lesson that just started plays at once.
      const r = l.resume;
      if (r && r.t > 3 && !r.done) { P.seek(r.t); toast(`Resuming at ${fmt(r.t)}`); }
      else if (l.status !== 'done' && Date.now() - (l.started || 0) < 5 * 60e3) P.play();
      cleanups.push(P.on(onState));
      const tip = setTimeout(() => (matchMedia('(max-width: 500px) and (orientation: portrait)').matches
        ? hintOnce('es-hint-rotate', 'Turn the phone sideways for a bigger board, or pinch the board to zoom.')
        : hintOnce('es-hint-write', 'Write on the board with the Pencil, or tap the pen to write with a finger.')), 4000);
      cleanups.push(() => clearTimeout(tip));
      tutor.load();
      await loadChanges();
    }, { once: true });
  }

  // ── controls ────────────────────────────────────────────────────────────────────────────────────────────────
  let dragging = false, lastBoard = -1, rev = -1;
  function onState(s) {
    const was = st.playing;
    st = s;
    if (poster && (s.playing || s.t > 0.3)) dropPoster();
    // The boards changed (a streamed lesson grew, or boards were added): reread them.
    if (s.rev !== rev) {
      rev = s.rev;
      boards = P.boards();
      drawThumbs(boards, s.building ? lesson()?.explanation : null);
      lastBoard = -1;
      tutor.load(); // the tutor joins once the first boards are written
    }
    playBtn.replaceChildren(icon(s.playing ? 'pause' : 'play'));
    playBtn.setAttribute('aria-label', s.playing ? 'Pause' : 'Play');
    if (!dragging) setScrub(s.t / s.dur);
    time.textContent = `${fmt(s.t)} / ${fmt(s.dur)}`;
    scrub.setAttribute('aria-valuemax', Math.round(s.dur));
    scrub.setAttribute('aria-valuenow', Math.round(s.t));
    scrub.setAttribute('aria-valuetext', `${fmt(s.t)} of ${fmt(s.dur)}`);
    rateBtn.textContent = `${s.rate || 1}×`;
    wake(s.playing);
    endCard(s);
    if (ticks.childElementCount !== Math.max(0, boards.length - 1) || s.building || lastBoard === -1) {
      ticks.replaceChildren(...boards.slice(1).map((b) => h('i', { class: 'tick', style: { left: `${(100 * b.t) / s.dur}%` } })));
    }
    coming.hidden = !s.stalled;
    const i = current();
    if (boards[i]) board.setBoard(boards[i].id);
    tutor.setContext(boards[i] ? `Board ${i + 1} · ${boards[i].title}` : '', s.said);
    if (i !== lastBoard) {
      lastBoard = i;
      [...thumbs.children].forEach((t, k) => { t.classList.toggle('now', k === i); if (!t.classList.contains('pending')) (k === i ? t.setAttribute('aria-current', 'true') : t.removeAttribute('aria-current')); });
      thumbs.children[i]?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
    }
    const seen = thumbs.children[i]?.querySelector('.seen');
    if (seen) { const end = boards[i + 1]?.t ?? s.dur; seen.style.width = `${Math.min(100, (100 * (s.t - boards[i].t)) / Math.max(1, end - boards[i].t))}%`; }
    // Keep the place every few seconds while playing, and at once when paused.
    const now = Date.now();
    if ((s.playing && now - lastSave > 5000) || (was && !s.playing)) { lastSave = now; saveResume(jobId, part, s.t, s.t >= s.dur - 1); }
  }
  const setScrub = (f) => { const pct = `${Math.max(0, Math.min(1, f || 0)) * 100}%`; fill.style.width = pct; knob.style.left = pct; };
  const setRate = (r) => { P?.setRate(r); rateBtn.textContent = `${r}×`; };
  rateBtn.onclick = () => { if (P) menu(rateBtn, RATES.map((r) => ({ label: `${r}×`, hint: r === 1 ? 'Normal' : '', radio: true, on: (st.rate || 1) === r, onclick: () => setRate(r) })), { label: 'Playback speed' }); };
  const toggleCc = () => { cc = !cc; setPref('es-cc', cc); P?.setSubtitles(cc); ccBtn.classList.toggle('on', cc); ccBtn.setAttribute('aria-pressed', String(cc)); };
  ccBtn.onclick = toggleCc;
  const at = (e) => { const r = scrub.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
  const showTip = (f) => {
    const t = f * st.dur, b = boards[Math.max(0, boards.findLastIndex((x) => t >= x.t))];
    tip.hidden = false;
    tip.style.left = `${f * 100}%`;
    tip.textContent = `${fmt(t)}${b ? ` · ${b.title}` : ''}`;
  };
  scrub.addEventListener('pointerdown', (e) => { if (!P) return; dragging = true; scrub.setPointerCapture(e.pointerId); setScrub(at(e)); showTip(at(e)); });
  scrub.addEventListener('pointermove', (e) => { if (dragging) { setScrub(at(e)); showTip(at(e)); } });
  scrub.addEventListener('pointerup', (e) => { if (!dragging) return; dragging = false; tip.hidden = true; P.seek(at(e) * st.dur); });
  scrub.addEventListener('pointercancel', () => { dragging = false; tip.hidden = true; });
  scrub.addEventListener('keydown', (e) => {
    if (!P || !['ArrowRight', 'ArrowLeft'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    P.seek(st.t + (e.key === 'ArrowRight' ? 5 : -5));
  });
  const stepBoard = (d) => { const b = boards[Math.max(0, Math.min(boards.length - 1, current() + d))]; if (b) { P.seek(b.t + 0.01); } };
  const keys = (e) => {
    if (!P || e.metaKey || e.ctrlKey || e.altKey || e.target.closest('textarea, input, select, [role=dialog], [role=menu]')) return;
    const k = e.key.toLowerCase();
    if (e.key === ' ' && !e.target.closest('button')) { e.preventDefault(); P.toggle(); }
    else if (e.key === 'ArrowRight') P.seek(st.t + 5);
    else if (e.key === 'ArrowLeft') P.seek(st.t - 5);
    else if (k === '[' || k === ']') setRate(RATES[Math.max(0, Math.min(RATES.length - 1, RATES.indexOf(st.rate || 1) + (k === ']' ? 1 : -1)))]);
    else if (k === 'n') stepBoard(1);
    else if (k === 'p') stepBoard(-1);
    else if (k === 'c') toggleCc();
    else if (k === 'w') setWriting(!board.state.writing);
    else if (k === 't') setTutor(!tutorOpen);
    else if (k === 'f') toggleFs();
    else if (e.key === '?') showKeys();
  };
  document.addEventListener('keydown', keys);
  cleanups.push(() => document.removeEventListener('keydown', keys));

  /** The board strip: the boards that are ready; placeholders for those still being written (more: the type). */
  function drawThumbs(list, more = null) {
    const expected = store.expectedBoards || { teach: 9, explain: 6, quick: 4 };
    const pending = list.length ? (more ? 2 : 0) : expected[more] || 0;
    const pictures = lesson()?.status === 'done';
    thumbs.replaceChildren(
      ...list.map((b, i) => h('button', { class: `thumb ${i === lastBoard ? 'now' : ''}`, type: 'button', 'aria-current': i === lastBoard ? 'true' : null,
        'aria-label': `Board ${i + 1}: ${b.title}`, title: b.title, onclick: () => { P?.seek(b.t + 0.01); P?.play(); } },
      h('div', { class: 'pic' }, pictures && Number(b.id.slice(1)) < 1000 ? h('img', { src: `/lesson/${jobId}/${part}/thumb/${b.id}.jpg`, alt: '', loading: 'lazy', onerror: (e) => e.target.remove() }) : null,
        h('span', { class: 'n' }, i + 1), h('i', { class: 'seen' })),
      h('span', {}, b.title))),
      ...Array.from({ length: pending }, (_, k) => h('div', { class: 'thumb pending', 'aria-hidden': 'true' },
        h('div', { class: `pic ${k ? 'skeleton' : ''}` }, k ? '' : 'writing…'), h('span', {}, k ? '' : list.length ? 'Next board' : 'Question'))));
  }

  // ── the chrome steps back while the lesson plays and nobody touches anything ────────────────────────────────
  let calmTimer = 0;
  const wake = (playing = st.playing) => {
    root.classList.remove('calm');
    clearTimeout(calmTimer);
    if (playing && !main.classList.contains('writing')) calmTimer = setTimeout(() => root.classList.add('calm'), 4000);
  };
  const wakeInput = () => wake();
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'focusin']) root.addEventListener(ev, wakeInput, { passive: true });
  cleanups.push(() => { clearTimeout(calmTimer); root.classList.remove('calm'); for (const ev of ['pointerdown', 'pointermove', 'keydown', 'focusin']) root.removeEventListener(ev, wakeInput); });

  // ── the end: what to do next ────────────────────────────────────────────────────────────────────────────────
  let ending = null;
  function endCard(s) {
    const finished = lesson()?.status === 'done' && s.ended;
    if (!finished) { ending?.remove(); ending = null; return; }
    if (ending) return;
    const j = jobOf(jobId), l = lesson();
    const cached = Boolean(l?.fromCache || l?.plan?.fromCache);
    const next = j?.questions?.find((q, i, all) => all[i - 1]?.id === l.qid);
    // The boards just watched, laid down one after another, and ticked off at the end.
    const watched = boards.filter((b) => Number(b.id.slice(1)) < 1000);
    const trail = watched.length > 1 ? h('div', { class: 'trail', 'aria-hidden': 'true', style: { '--n': watched.length } },
      watched.map((b, i) => h('span', { style: { '--i': i } }, h('img', { src: `/lesson/${jobId}/${part}/thumb/${b.id}.jpg`, alt: '', onerror: (e) => e.target.remove() }))),
      scribble('tick', { cls: 'done' })) : null;
    ending = h('div', { class: 'endcard', role: 'dialog', 'aria-label': 'Lesson finished' }, h('div', { class: 'inner' },
      trail,
      h('h3', {}, 'That is the lesson'),
      h('p', { class: 'covered' }, `${boards.length} board${boards.length === 1 ? '' : 's'} · ${fmt(s.dur)}`,
        cached ? h('span', { class: 'chip cache-pill' }, 'Instant cache') : null),
      h('p', {}, l.explanation === 'topic' ? 'Try it yourself while it is fresh: the quiz asks a few questions on this topic.' : 'Try it yourself while it is fresh: the quiz asks a few questions like this one.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => { ending?.remove(); ending = null; setTutor(true); tutor.quiz(); } }, icon('quiz'), 'Quiz me'),
        next && l.explanation !== 'topic' ? h('button', { class: 'btn secondary', type: 'button', onclick: () => go(`/u/${jobId}`) }, `Next question (${qLabel(next.id)})`) : null),
      h('div', { class: 'row' },
        h('button', { class: 'btn quiet sm', type: 'button', onclick: () => go(`/s/${jobId}/${part}`) }, icon('notes'), 'Study sheet'),
        h('button', { class: 'btn quiet sm', type: 'button', onclick: () => { ending?.remove(); ending = null; P.seek(0); P.play(); } }, icon('replay'), 'Watch again'))));
    screen.append(ending);
  }

  // Leaving: keep the place.
  const leave = () => { if (P && st.t > 0) saveResume(jobId, part, st.t, st.t >= st.dur - 1); };
  const onHide = () => { if (document.visibilityState === 'hidden') leave(); };
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('pagehide', leave);
  cleanups.push(() => { leave(); P?.pause(); document.removeEventListener('visibilitychange', onHide); window.removeEventListener('pagehide', leave); });

  draw();
  cleanups.push(subscribe(draw));
  return () => cleanups.forEach((f) => f());
}
