// A lesson (#/l/<id>): the film with its controls and chapters, the student's writing on it, its quiz, and the tutor beside it.
import { createPlayer, loadFaces } from '/engine/stage/player.js';
import { fullest } from '/engine/stage/timeline.mjs';
import { createBoard, createInkBar } from './board.js';
import { createOpenPlayer } from './open-player.js';
import { edgeFade, fmt, h, icon, menu, rich, scribble, svg, toast } from './dom.js';
import { lessonQuiz } from './lesson-quiz.js';
import { go } from './main.js';
import { learn } from './plan.js';
import { keyList, openLibrary, openSettings, sheet } from './sheets.js';
import { api, apiFetch, askLesson, colourOf, courseOfLesson, friendly, getSetting, lessonOf, pref, saveProgress, setPref, store, subscribe, whyFailed } from './store.js';
import { createTutorPanel } from './tutor.js';

const RATES = [0.75, 1, 1.25, 1.5, 2];
/** A word on how to use the board: at its top, clear of the controls and the tutor under it. */
const hint = (text) => { toast(text, 7000); document.querySelector('.toast').classList.add('hint'); };
const hintOnce = (key, text) => { if (!pref(key, false)) { setPref(key, true); hint(text); } };

export function lessonView(root, id) {
  let P = null, film = null, asked = null, st = { t: 0, dur: 0, playing: false, part: 0 }, around = { needs: [], quiz: [], next: null };
  let shown = '', alive = true, dragging = false, calmTimer = 0, ending = null, lastSave = 0, tutorBeforeFocus = false, zoom = { scale: 1, x: 0, y: 0 }, pinchStart, cc = pref('es-cc', true);
  const cleanups = [() => { alive = false; }], lesson = () => lessonOf(id), phone = matchMedia('(max-width: 640px), (max-height: 500px)').matches;

  // ── The page ──
  const titleBox = h('div', { class: 'stack' }), tutorBtn = h('button', { class: 'btn quiet sm to-tutor', 'aria-label': 'Tutor', onclick: () => setTutor(!tutorOpen) }, icon('sidebar'), h('span', {}, 'Tutor'));
  const top = h('header', { class: 'topbar' },
    h('button', { class: 'icon-btn', 'aria-label': 'Back', title: 'Back', onclick: () => { const c = courseOfLesson(lesson()); go(c ? `/c/${c.id}` : '/'); } }, icon('left')),
    h('button', { class: 'icon-btn', 'aria-label': 'Library', onclick: () => openLibrary({ lesson: id }) }, icon('library')),
    h('div', { class: 'title' }, titleBox),
    h('button', { class: 'btn quiet sm', 'aria-label': 'Study sheet', title: 'Your notes and the tutor’s explanations, to print', onclick: () => go(`/s/${id}`) }, icon('notes'), h('span', {}, 'Study sheet')),
    h('button', { class: 'icon-btn', 'aria-label': 'Settings', onclick: () => openSettings({ onPencilOnlyChange: board.setPencilOnly }) }, icon('settings')), tutorBtn);

  const picture = svg('svg', { class: 'film', role: 'img', 'aria-label': 'Lesson' }), content = h('div', { class: 'board-content' }), screen = h('div', { class: 'screen' }), stage = h('div', { class: 'stage' }, screen);
  const captionBar = h('div', { class: 'captions', hidden: true }, h('span'));
  const playBtn = h('button', { class: 'icon-btn play', 'aria-label': 'Play', onclick: () => P?.toggle() }, icon('play')), time = h('span', { class: 'time tabular' }, '0:00 / 0:00');
  const fill = h('div', { class: 'fill' }), knob = h('div', { class: 'knob' }), tip = h('div', { class: 'tip', hidden: true }), ticks = h('div');
  const scrub = h('div', { class: 'scrub', role: 'slider', tabindex: 0, 'aria-label': 'Lesson time', 'aria-valuemin': 0 }, h('div', { class: 'track' }, fill, ticks), knob, tip);
  const rateBtn = h('button', { class: 'rate', 'aria-label': 'Playback speed', 'aria-haspopup': 'menu', title: 'Playback speed' }, '1×');
  const toggleCc = () => { cc = !cc; setPref('es-cc', cc); ccBtn.classList.toggle('on', cc); ccBtn.setAttribute('aria-pressed', String(cc)); caption(st.said); };
  const ccBtn = h('button', { class: `icon-btn ${cc ? 'on' : ''}`, 'aria-label': 'Subtitles', 'aria-pressed': String(cc), title: 'Subtitles', onclick: toggleCc }, icon('cc'));
  const writeBtn = h('button', { class: 'icon-btn', 'aria-label': 'Write on the board', 'aria-pressed': 'false', title: 'Write on the board (the Pencil always writes)', onclick: () => setWriting(!board.state.writing) }, icon('pen'));
  const fsBtn = h('button', { class: 'icon-btn', 'aria-label': 'Full screen', title: 'Full screen (F)', onclick: () => toggleFs() }, icon('expand'));
  const controls = h('div', { class: 'controls' },
    h('button', { class: 'icon-btn', 'aria-label': 'Back 10 seconds', title: 'Back 10 seconds', onclick: () => P?.seek(st.t - 10) }, icon('back10')), playBtn,
    h('button', { class: 'icon-btn', 'aria-label': 'Forward 10 seconds', title: 'Forward 10 seconds', onclick: () => P?.seek(st.t + 10) }, icon('fwd10')), time, scrub, rateBtn, ccBtn, writeBtn, fsBtn);
  const chapters = h('div', { class: 'chapters', role: 'group', 'aria-label': 'Parts of the lesson' });
  cleanups.push(edgeFade(chapters));
  const main = h('section', { class: 'lesson-main' }, stage, controls, chapters);

  // ── Writing on it, kept part by part ──
  const inkUrl = `/api/lessons/${id}/ink`, saving = new Map();
  const sendInk = (part, state, { keepalive = false } = {}) => {
    if (state.sending && !keepalive) return;
    state.sending = true;
    const snapshot = state.latest, body = JSON.stringify({ part, strokes: snapshot });
    apiFetch(inkUrl, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body, ...(keepalive && body.length < 60000 && { keepalive: true }) })
      .then((r) => { if (!r.ok) throw new Error(`ink save: ${r.status}`); document.querySelector('.toast.ink')?.remove(); })
      .catch(() => { if (!keepalive && alive) { toast('Your writing is not saved yet. Check the connection.', 0, { label: 'Try again', onclick: () => sendInk(part, state) }); document.querySelector('.toast')?.classList.add('ink'); } })
      .finally(() => { state.sending = false; if (!keepalive && state.latest !== snapshot) sendInk(part, state); });
  };
  const flushInk = () => { for (const [part, state] of saving) { clearTimeout(state.timer); saving.delete(part); sendInk(part, state, { keepalive: true }); } };
  const board = createBoard({
    host: screen, stage: () => P?.stage, onTap: () => P?.toggle(), onPinch, onTurn: () => P?.pause(),
    onLoop: (items, poly, kept) => (kept ? board.offer(poly, () => tutor.circle(items, poly)) : tutor.circle(items, poly)),
    onInk: (part, strokes) => {
      const state = saving.get(part) || {};
      clearTimeout(state.timer); state.latest = strokes;
      state.timer = setTimeout(() => { saving.delete(part); sendInk(part, state); }, 600);
      saving.set(part, state);
    },
  });
  board.setPencilOnly(Boolean(getSetting('pencilOnly')));
  const inkBar = createInkBar(board, { onCheck: () => tutor.check(), onDone: () => setWriting(false), onCircle: () => { const on = !board.state.armed; board.arm(on); if (on) toast('Draw a loop around what you want to ask about.'); } });
  function setWriting(on, finger = on) {
    document.querySelector('.toast.hint')?.remove();
    main.classList.toggle('writing', on); board.setWriting(finger);
    writeBtn.classList.toggle('on', on); writeBtn.setAttribute('aria-pressed', String(on));
  }
  board.layer.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'pen' || main.classList.contains('writing')) return;
    setWriting(true, false); fit();
    hintOnce('es-hint-pen', 'The Pencil writes on the board. Circle to ask, in the tools, asks about a part of it. Check my work has the tutor read your working.');
  }, { capture: true });

  const tutor = createTutorPanel({ id, board,
    info: () => (P ? { part: st.part, title: film.parts[st.part]?.title || '', t: st.t, time: fmt(st.t), said: st.said || film.says.findLast((s) => s.t0 <= st.t)?.text || '' } : null),
    pause: () => P?.pause(), onOpen: () => setTutor(true), onClose: () => setTutor(false),
    onSeek: (i) => Boolean(film?.parts[i]) && jump(i), partTitle: (i) => film?.parts[i]?.title || '' });
  main.append(inkBar);
  const view = h('div', { class: 'lesson-view' }, main, tutor.el);
  cleanups.push(() => tutor.stop());
  root.replaceChildren(top, view);
  let tutorOpen = !phone && pref('es-tutor', false); // the lesson gets the room until the student asks for it
  function setTutor(open) {
    tutorOpen = open;
    if (!phone) setPref('es-tutor', open);
    view.classList.toggle('no-tutor', !open); tutorBtn.classList.toggle('secondary', open); tutorBtn.classList.toggle('quiet', !open); tutorBtn.setAttribute('aria-pressed', String(open));
    if (!open) tutor.el.classList.remove('full');
  }
  setTutor(tutorOpen);

  // ── Its size, pinching, full screen ──
  const isFull = () => document.body.classList.contains('focus');
  function fit() {
    const upright = !isFull() && getComputedStyle(stage).display === 'block';
    const k = upright ? stage.clientWidth / 1920 : Math.min(stage.clientWidth / 1920, stage.clientHeight / 1080);
    screen.style.width = `${Math.floor(1920 * k)}px`; screen.style.height = `${Math.floor(1080 * k)}px`;
    applyZoom();
  }
  function applyZoom() {
    const w = screen.clientWidth, hh = screen.clientHeight, { scale } = zoom;
    zoom.x = Math.min(0, Math.max(w * (1 - scale), zoom.x)); zoom.y = Math.min(0, Math.max(hh * (1 - scale), zoom.y));
    content.style.transform = scale === 1 ? '' : `translate(${zoom.x}px, ${zoom.y}px) scale(${scale})`;
    board.positionOffer();
  }
  function onPinch(x, y, distance, start) {
    const r = screen.getBoundingClientRect(), at = { x: x - r.left, y: y - r.top };
    if (start) { pinchStart = { at, distance: Math.max(1, distance), zoom: { ...zoom } }; return; }
    if (!pinchStart) return;
    const scale = Math.max(1, Math.min(4, pinchStart.zoom.scale * distance / pinchStart.distance)), k = scale / pinchStart.zoom.scale;
    zoom = { scale, x: at.x - (pinchStart.at.x - pinchStart.zoom.x) * k, y: at.y - (pinchStart.at.y - pinchStart.zoom.y) * k };
    applyZoom();
  }
  const ro = new ResizeObserver(fit); ro.observe(stage); cleanups.push(() => ro.disconnect());
  const whole = () => document.fullscreenElement || document.webkitFullscreenElement, page = document.documentElement;
  const syncRotateFs = () => {
    const portraitPhone = window.innerHeight > window.innerWidth && Math.min(window.innerWidth, window.innerHeight) < 640;
    document.body.classList.toggle('rotate-fs', isFull() && !whole() && portraitPhone);
    requestAnimationFrame(fit);
  };
  function setFull(on) {
    if (on === isFull()) return;
    document.body.classList.toggle('focus', on);
    if (!on) document.body.classList.remove('rotate-fs');
    if (on) { tutorBeforeFocus = tutorOpen; setTutor(false); } else setTutor(tutorBeforeFocus);
    chapters.hidden = on; top.hidden = on; drawFs(on); syncRotateFs();
  }
  async function toggleFs() {
    const on = !isFull();
    setFull(on);
    if (!on) {
      if (whole()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      try { window.screen.orientation?.unlock?.(); } catch {}
      return;
    }
    try { await (page.requestFullscreen || page.webkitRequestFullscreen)?.call(page); if (phone) await window.screen.orientation?.lock?.('landscape'); } catch {}
    syncRotateFs();
  }
  const drawFs = (on) => { fsBtn.replaceChildren(icon(on ? 'shrink' : 'expand')); fsBtn.setAttribute('aria-label', on ? 'Leave full screen' : 'Full screen'); fsBtn.title = on ? 'Leave full screen (F)' : 'Full screen (F)'; };
  const onFs = () => { if (!whole() && !document.body.classList.contains('rotate-fs')) setFull(false); syncRotateFs(); };
  for (const ev of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(ev, onFs);
  window.addEventListener('resize', syncRotateFs);
  cleanups.push(() => { for (const ev of ['fullscreenchange', 'webkitfullscreenchange']) document.removeEventListener(ev, onFs); window.removeEventListener('resize', syncRotateFs); document.body.classList.remove('focus', 'rotate-fs'); if (whole()) (document.exitFullscreen || document.webkitExitFullscreen).call(document); });

  // ── What is there: the film, or that it is being made ──
  const builtOn = () => (around.needs.length ? h('p', { class: 'builds-on' }, h('span', {}, 'Builds on'), around.needs.map((n) => h('button', { class: 'chip', onclick: () => learn({ idea: n.idea, courseId: around.course }) }, n.name))) : null);
  function draw() {
    const l = lesson();
    if (!l) { if (store.loaded) { root.classList.add('unmade'); titleBox.replaceChildren(h('b', {}, 'Lesson not found')); screen.replaceChildren(card('This lesson is not in your library')); } return; }
    const course = courseOfLesson(l);
    titleBox.replaceChildren(h('b', {}, rich(l.title)), h('span', { class: 'sub' }, [l.dur ? `${Math.max(1, Math.round(l.dur / 60))} min` : null, course?.name || l.subject].filter(Boolean).join(', ')));
    root.classList.toggle('unmade', l.status !== 'ready'); view.className = `lesson-view${tutorOpen ? '' : ' no-tutor'} ${colourOf(course?.id)}`;
    if (l.status === 'ready') { if (shown !== 'film') { shown = 'film'; load(l); } return; }
    shown = l.status;
    const again = () => askLesson(l.job ? { job: l.job, qid: l.qid } : { idea: l.idea, courseId: course?.id }).catch((e) => toast(friendly(e)));
    screen.replaceChildren(l.status === 'failed' ? card('This lesson could not be made', whyFailed(l.error), h('button', { class: 'btn primary sm', onclick: again }, 'Try again')) : making(l));
    fit();
  }
  const card = (title, text = '', ...more) => h('div', { class: 'building' }, h('div', { class: 'inner' }, h('h3', {}, title), text ? h('p', {}, text) : null, more));
  function making(l) {
    const pen = svg('svg', { class: 'pen-line', viewBox: '0 0 240 60', 'aria-hidden': 'true' }), line = svg('path', { d: 'M6 30C26 2 46 2 66 30S106 58 126 30 166 2 186 30 220 52 234 30', pathLength: 100 });
    line.style.animationDelay = `-${Date.now() % 7000}ms`; pen.append(line);
    const doing = l.status === 'making' ? `${l.label || 'Working on it'}…` : l.position ? `Waiting for ${l.position === 1 ? 'one lesson' : `${l.position} lessons`} before it` : 'Starting in a moment';
    return h('div', { class: 'building' }, h('div', { class: 'inner' }, pen, h('h3', {}, rich(l.title)), h('p', { class: 'hook' }, doing),
      h('p', {}, l.job || l.of ? 'It is being made for you, which takes about seven minutes.' : 'You are the first to open this one, so it is being made now, which takes about a quarter of an hour.', ' You can leave; you’ll be told when it’s ready.'), builtOn()));
  }
  /** What stands around the lesson; asked for once by those who want it at the same time. */
  const surroundings = () => (asked ||= api(`/api/lessons/${id}`).finally(() => { asked = null; }));
  async function load(l) {
    try {
      const [f, a] = await Promise.all([api(`/lesson/${id}/lesson.json`), surroundings()]);
      if (!alive) return;
      film = f; around = a;
    } catch (e) { shown = ''; addEventListener('online', () => { if (alive) draw(); }, { once: true }); screen.replaceChildren(card('The lesson did not load', friendly(e), h('button', { class: 'btn secondary sm', onclick: () => draw() }, 'Try again'))); return; }
    const open = film.format === 'open-stage';
    let visual = picture;
    if (open) {
      visual = h('iframe', { class: 'film open-stage', title: 'Lesson' });
      P = createOpenPlayer({ iframe: visual, lesson: film, src: `/lesson/${id}/voice.m4a`, stageUrl: `/lesson/${id}/stage.html`, onState });
    } else {
      await Promise.race([loadFaces(film), new Promise((r) => setTimeout(r, 1500))]);
      P = createPlayer({ svg: picture, lesson: film, src: `/lesson/${id}/voice.m4a`, onState });
    }
    cleanups.push(() => P.destroy());
    content.replaceChildren(visual, board.layer);
    const from = l.t > 5 && l.t < film.dur - 15 ? l.t : 0;
    P.seek(from);
    if (!from) P.stage.show(open ? Math.min(film.dur * 0.15, (film.parts[1]?.t || film.dur) * 0.72) : fullest(film)); // its cover
    const start = () => { if (!from) P.seek(0); P.play(); };
    const play = h('button', { class: 'poster-play', 'aria-label': from ? `Go on at ${fmt(from)}` : 'Play the lesson', onclick: start }, icon('play'), h('span', {}, from ? `Go on at ${fmt(from)}` : 'Play'));
    const check = l.done && around.quiz.length ? h('button', { class: 'btn secondary', onclick: quizMe }, icon('quiz'), 'Check yourself') : null; // its questions are not only at its end
    const poster = h('div', { class: 'poster' }, h('div', { class: 'row-actions' }, play, check), h('div', { class: 'poster-text' }, goal(), builtOn()));
    screen.replaceChildren(content, captionBar, poster);
    chapters.replaceChildren(...film.parts.map((p, i) => h('button', { class: 'chapter', onclick: () => jump(i) },
      h('span', { class: 'n' }, String(i + 1)), h('span', { class: 'name' }, rich(p.title)), h('span', { class: 'at tabular' }, fmt(p.t)), h('i', { class: 'seen' }))), builtOn() || ''); // upright, what it builds on stands under its parts
    ticks.replaceChildren(...film.parts.slice(1).map((p) => h('i', { class: 'tick', style: { left: `${(100 * p.t) / film.dur}%` } })));
    api(inkUrl).then((all) => { if (alive) board.setInk(all); }).catch(() => {});
    fit(); tutor.load();
    const hint = phone ? ['es-hint-rotate', 'Turn the phone sideways for a bigger picture, or pinch it to zoom.'] : ['es-hint-write', 'Write on the lesson with the Pencil, or tap the pen to write with a finger.'];
    setTimeout(() => { if (alive) hintOnce(...hint); }, 6000);
  }
  const goal = () => { const g = around.lesson?.goal; return g ? h('p', { class: 'goal' }, 'Afterwards you can ', rich(g.charAt(0).toLowerCase() + g.slice(1))) : null; };

  // ── Playing ──
  const jump = (i) => { P.seek(film.parts[i].t + 0.01); P.play(); return true; };
  const wake = (playing = st.playing) => { root.classList.remove('calm'); clearTimeout(calmTimer); if (playing && !main.classList.contains('writing')) calmTimer = setTimeout(() => root.classList.add('calm'), 4000); };
  const stir = () => wake();
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'focusin']) root.addEventListener(ev, stir, { passive: true });
  cleanups.push(() => { clearTimeout(calmTimer); root.classList.remove('calm', 'unmade'); for (const ev of ['pointerdown', 'pointermove', 'keydown', 'focusin']) root.removeEventListener(ev, stir); });
  const caption = (said) => { captionBar.hidden = !(cc && said); if (cc && said) captionBar.firstChild.textContent = said; };
  // Rounded to about a pixel: a finer step shows nothing and costs a layout every frame.
  const setScrub = (f) => { const pct = `${(Math.max(0, Math.min(1, f || 0)) * 100).toFixed(1)}%`; fill.style.width = pct; knob.style.left = pct; };
  function onState(s) {
    const was = st; st = s;
    if (s.playing && !was.playing) { screen.querySelector('.poster')?.remove(); board.clearMarks(); } // the lesson goes on: what the tutor drew was about this moment
    if (s.playing !== was.playing) { playBtn.replaceChildren(icon(s.playing ? 'pause' : 'play')); playBtn.setAttribute('aria-label', s.playing ? 'Pause' : 'Play'); wake(s.playing); }
    if (!dragging) setScrub(s.t / s.dur);
    if (Math.round(s.t) !== Math.round(was.t) || s.dur !== was.dur) {
      time.textContent = `${fmt(s.t)} / ${fmt(s.dur)}`;
      for (const [k, v] of Object.entries({ valuemax: Math.round(s.dur), valuenow: Math.round(s.t), valuetext: `${fmt(s.t)} of ${fmt(s.dur)}` })) scrub.setAttribute(`aria-${k}`, v);
    }
    if (s.rate !== was.rate) rateBtn.textContent = `${s.rate}×`;
    if (s.said !== was.said) caption(s.said);
    stage.classList.toggle('waiting', Boolean(s.waiting));
    const part = film.parts[s.part], end = film.parts[s.part + 1]?.t ?? film.dur, there = chapters.children[s.part];
    if (s.part !== was.part || !there?.classList.contains('now')) {
      board.setBoard(s.part);
      [...chapters.children].forEach((c, i) => { c.classList.toggle('now', i === s.part); if (i === s.part) c.setAttribute('aria-current', 'true'); else c.removeAttribute('aria-current'); });
      there?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
      tutor.setContext(`Part ${s.part + 1}: ${part.title}`);
    }
    if (there) there.style.setProperty('--seen', Math.min(1, (s.t - part.t) / Math.max(1, end - part.t)).toFixed(2));
    if (s.ended && !s.playing) endCard(); else if (!s.ended) { ending?.remove(); ending = null; }
    const now = Date.now();
    if ((s.playing && now - lastSave > 5000) || (was.playing && !s.playing)) { lastSave = now; saveProgress(id, s.t); }
  }
  const drop = () => { ending?.remove(); ending = null; }, onwards = () => learn({ idea: around.next.idea, courseId: around.course });
  function quizMe() {
    drop();
    const questions = lessonQuiz({ id, quiz: around.quiz, next: around.next, partTitle: (i) => film.parts[i - 1]?.title, onSee: (i) => { drop(); jump(i - 1); }, onClose: drop, practise: lesson().idea ? () => go(`/practice?ideas=${lesson().idea}`) : null, onNext: around.next && onwards });
    main.append(ending = h('div', { class: 'recap-card', role: 'dialog', 'aria-label': 'Quiz' }, questions));
  }
  function endCard() {
    if (ending) return;
    const { quiz, next } = around;
    ending = h('div', { class: 'endcard', role: 'dialog', 'aria-label': 'Lesson finished' }, h('div', { class: 'inner' }, scribble('tick', { cls: 'done' }), h('h3', {}, 'Did it click?'),
      h('p', {}, quiz.length ? `${quiz.length} short questions show you whether it did, and where to look again if not.` : 'Tell someone in your own words what it was about: that is the best test there is.'),
      h('div', { class: 'row-actions' }, quiz.length ? h('button', { class: 'btn primary', onclick: quizMe }, icon('quiz'), 'Check yourself') : null,
        next ? h('button', { class: `btn ${quiz.length ? 'secondary' : 'primary'} next`, onclick: onwards }, h('span', {}, `Next: ${next.name}`), icon('chevron')) : null),
      h('div', { class: 'row-actions' }, h('button', { class: 'btn quiet sm', onclick: () => go(`/s/${id}`) }, icon('notes'), 'Study sheet'), h('button', { class: 'btn quiet sm', onclick: () => { drop(); P.seek(0); P.play(); } }, icon('replay'), 'Watch again'))));
    screen.append(ending);
  }

  // ── Its controls ──
  rateBtn.onclick = () => P && menu(rateBtn, RATES.map((r) => ({ label: `${r}×`, hint: r === 1 ? 'Normal' : '', radio: true, on: st.rate === r, onclick: () => P.setRate(r) })), { label: 'Playback speed' });
  const at = (e) => {
    const r = scrub.getBoundingClientRect();
    return document.body.classList.contains('rotate-fs')
      ? Math.max(0, Math.min(1, (e.clientY - r.top) / Math.max(1, r.height)))
      : Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
  };
  const showTip = (f) => { const t = f * st.dur, p = film.parts.findLast((x) => t >= x.t); tip.hidden = false; tip.style.left = `${f * 100}%`; tip.textContent = `${fmt(t)}${p ? ` · ${p.title}` : ''}`; };
  scrub.addEventListener('pointerdown', (e) => { if (!P) return; dragging = true; scrub.setPointerCapture(e.pointerId); const f = at(e); setScrub(f); showTip(f); screen.querySelector('.poster')?.remove(); P.stage.show(f * st.dur); });
  scrub.addEventListener('pointermove', (e) => { if (dragging) { const f = at(e); setScrub(f); showTip(f); P.stage.show(f * st.dur); } });
  scrub.addEventListener('pointerup', (e) => { if (!dragging) return; dragging = false; tip.hidden = true; P.seek(at(e) * st.dur); });
  scrub.addEventListener('pointercancel', () => { dragging = false; tip.hidden = true; });
  scrub.addEventListener('keydown', (e) => { if (!P || !['ArrowRight', 'ArrowLeft'].includes(e.key)) return; e.preventDefault(); e.stopPropagation(); P.seek(st.t + (e.key === 'ArrowRight' ? 5 : -5)); });
  const showKeys = () => { const close = sheet({ title: 'Keyboard keys', body: keyList(), foot: h('button', { class: 'btn primary', onclick: () => close() }, 'Done') }); };
  const keys = { ' ': () => P.toggle(), k: () => P.toggle(), ArrowLeft: () => P.seek(st.t - 5), ArrowRight: () => P.seek(st.t + 5), j: () => P.seek(st.t - 10), l: () => P.seek(st.t + 10),
    f: toggleFs, Escape: () => { if (isFull()) toggleFs(); }, c: toggleCc, w: () => writeBtn.click(), t: () => setTutor(!tutorOpen), '?': showKeys };
  const onKey = (e) => {
    if (!P || e.metaKey || e.ctrlKey || e.altKey || /^(?:INPUT|TEXTAREA|SELECT|BUTTON)$/.test(e.target.tagName) || document.querySelector('dialog[open], .sheet')) return;
    if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
  };
  document.addEventListener('keydown', onKey); cleanups.push(() => document.removeEventListener('keydown', onKey));

  const leave = () => { flushInk(); if (P && st.t > 0) saveProgress(id, st.t); }, onHide = () => { if (document.visibilityState === 'hidden') leave(); };
  document.addEventListener('visibilitychange', onHide); window.addEventListener('pagehide', leave);
  cleanups.push(() => { leave(); document.removeEventListener('visibilitychange', onHide); window.removeEventListener('pagehide', leave); });
  surroundings().then((a) => { if (alive) { around = a; draw(); } }).catch(() => {});
  fit(); draw(); cleanups.push(subscribe(draw));
  return () => cleanups.forEach((f) => f());
}
