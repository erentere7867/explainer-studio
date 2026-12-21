// Lesson view (#/l/<upload>/<part>): 1920×1080 player, scrub/chapters, pinch-zoom, ink bar, versions, and tutor.
import { canCheckAnswer, diagHint, getAnswerState, onAnswerChange, submitAnswer } from './answer.js';
import { createBoard, createInkBar } from './board.js';
import { cleanQText, edgeFade, fmt, h, icon, menu, plural, rich, scribble, toast } from './dom.js';
import { createExploreOverlay, findExplorables } from './explore.js';
import { go } from './main.js';
import { keyList, openLibrary, openSettings, qLabel, sheet } from './sheets.js';
import { LONG, api, apiFetch, apiJson, courseOf, friendly, getSetting, job as jobOf, pref, saveResume, setPref, startTopicLesson, store, subscribe, whyFailed } from './store.js';
import { createTutorPanel } from './tutor.js';

const RATES = [0.75, 1, 1.25, 1.5, 2];
const FALLBACK_STEPS = [['designing', 'Planning the lesson'], ['reading', 'Reading the question'], ['solving', 'Solving it with code'], ['writing', 'Writing the lesson'], ['recording', 'Recording the narration'], ['checking', 'Checking the boards']];
const TOPIC_STEPS = { reading: null, designing: 'Planning the lesson', solving: 'Checking the example' };
const lessonSteps = (topic) => (store.steps ? Object.entries(store.steps).map(([k, [label]]) => [k, label]) : FALLBACK_STEPS)
  .map(([k, label]) => [k, topic && k in TOPIC_STEPS ? TOPIC_STEPS[k] : label]).filter(([k, label]) => label && (topic || k !== 'designing'));
const hintOnce = (key, text) => { if (!pref(key, false)) toast(text, 0, { label: 'Got it', onclick: () => setPref(key, true) }); };

export function lessonView(root, jobId, part) {
  let P = null, st = { t: 0, dur: 0, playing: false }, boards = [], shown = null, poster = null;
  let picturesShown = false, failedNote = false, stepsTicked = null, lastSave = 0;
  let zoom = { scale: 1, x: 0, y: 0 }, pinchStart, fullscreenFit, tutorBeforeFocus = false;
  let lastTitleKey = '', lastDrawRev = -1, dragging = false, lastBoard = -1, rev = -1, calmTimer = 0, ending = null, alive = true;
  let lastPlaying = null, lastRate = null, lastDur = -1, lastSec = -1, lastSaid = null, lastCtxKey = '';
  let lastExploreKey = '', explorables = [], wasPlayingBeforeExplore = false, lastActiveBlock = null;
  let followAnim = 0, focusDismissed = false, lastPauseKey = '', pickedNote = '';
  const narrowMq = matchMedia('(max-width: 640px)');
  let followOn = narrowMq.matches;
  const dropPoster = () => { poster?.remove(); poster = null; };
  const lesson = () => jobOf(jobId)?.lessons?.[part];
  const cleanups = [() => { alive = false; }];

  const titleBox = h('div', { class: 'stack' });
  const tutorBtn = h('button', { class: 'btn quiet sm', 'aria-label': 'Tutor', onclick: () => setTutor(!tutorOpen) }, icon('sidebar'), h('span', {}, 'Tutor'));
  const versionsBtn = h('button', { class: 'btn quiet sm', 'aria-label': 'Versions', hidden: true, title: 'Boards you added to this lesson', onclick: () => openVersions() }, icon('layers'), h('span', {}, 'Versions'));
  const top = h('header', { class: 'topbar' },
    h('button', { class: 'icon-btn', 'aria-label': 'Back', title: 'Back', onclick: () => { const c = courseOf(jobOf(jobId)); go(c ? `/c/${c.id}` : '/'); } }, icon('left')),
    h('button', { class: 'icon-btn', 'aria-label': 'Library', onclick: () => openLibrary({ job: jobId, part }) }, icon('library')),
    h('div', { class: 'title' }, titleBox), versionsBtn,
    h('button', { class: 'btn quiet sm', 'aria-label': 'Study sheet', title: 'Your notes and the tutor’s explanations, to print', onclick: () => go(`/s/${jobId}/${part}`) }, icon('notes'), h('span', {}, 'Study sheet')),
    h('button', { class: 'icon-btn', 'aria-label': 'Settings', onclick: () => openSettings({ onPencilOnlyChange: board.setPencilOnly }) }, icon('settings')), tutorBtn);

  const screen = h('div', { class: 'screen' }), boardContent = h('div', { class: 'board-content' });
  const coming = h('div', { class: 'coming', hidden: true, role: 'status' }, h('i', { class: 'dot pulse' }), 'The next board is being written. It continues by itself.');
  const focusPill = h('div', { class: 'focus-pill', hidden: true, role: 'note' });
  const stage = h('div', { class: 'stage' }, screen);

  const captionBar = h('div', { class: 'caption-bar', hidden: true, 'aria-live': 'polite' }, h('span'));
  const pauseBar = h('div', { class: 'pause-bar', hidden: true, role: 'region', 'aria-label': 'Pause and try' });

  const playBtn = h('button', { class: 'icon-btn play', 'aria-label': 'Play', onclick: () => P?.toggle() }, icon('play'));
  const time = h('span', { class: 'time tabular' }, '0:00 / 0:00');
  const fill = h('div', { class: 'fill' }), knob = h('div', { class: 'knob' }), tip = h('div', { class: 'tip', hidden: true }), ticks = h('div');
  const scrub = h('div', { class: 'scrub', role: 'slider', tabindex: 0, 'aria-label': 'Lesson time', 'aria-valuemin': 0 }, h('div', { class: 'track' }, fill, ticks), knob, tip);
  const rateBtn = h('button', { class: 'rate', 'aria-label': 'Playback speed', 'aria-haspopup': 'menu', title: 'Playback speed' }, '1×');
  let cc = pref('es-cc', true);
  const ccBtn = h('button', { class: `icon-btn ${cc ? 'on' : ''}`, 'aria-label': 'Subtitles', 'aria-pressed': String(cc), title: 'Subtitles' }, icon('cc'));
  const followBtn = h('button', { class: `btn quiet sm follow-btn ${followOn ? 'soft' : ''}`, hidden: !narrowMq.matches, 'aria-label': 'Follow active step', 'aria-pressed': String(followOn), onclick: () => toggleFollow() }, 'Follow');
  const exploreBtn = h('button', { class: 'btn quiet sm explore-btn', hidden: true, 'aria-label': 'Explore figure', 'aria-pressed': 'false', onclick: () => toggleExplore() }, icon('sparkle'), 'Explore');
  const writeBtn = h('button', { class: 'icon-btn', 'aria-label': 'Write on the board', 'aria-pressed': 'false', title: 'Write on the board (the Pencil always writes)', onclick: () => setWriting(!board.state.writing) }, icon('pen'));
  const fsBtn = h('button', { class: 'icon-btn', 'aria-label': 'Full screen', title: 'Full screen (F)', onclick: () => toggleFs() }, icon('expand'));
  const controls = h('div', { class: 'controls' },
    h('button', { class: 'icon-btn', 'aria-label': 'Back 10 seconds', title: 'Back 10 seconds', onclick: () => P?.seek(st.t - 10) }, icon('back10')), playBtn,
    h('button', { class: 'icon-btn', 'aria-label': 'Forward 10 seconds', title: 'Forward 10 seconds', onclick: () => P?.seek(st.t + 10) }, icon('fwd10')),
    time, scrub, exploreBtn, followBtn, rateBtn, ccBtn, writeBtn, fsBtn);
  const stageBelow = h('div', { class: 'stage-below' }, captionBar, pauseBar);
  const thumbs = h('div', { class: 'thumbs', role: 'group', 'aria-label': 'Boards' });
  cleanups.push(edgeFade(thumbs));
  const main = h('section', { class: 'lesson-main' }, focusPill, stage, stageBelow, controls, thumbs);

  const current = () => Math.max(0, boards.findLastIndex((b) => st.t >= b.t - 0.05));
  const inkUrl = `/api/jobs/${jobId}/lessons/${part}/ink`, saving = new Map();
  const sendInk = (id, state, { keepalive = false } = {}) => {
    if (state.sending && !keepalive) return;
    state.sending = true;
    const snapshot = state.latest, body = JSON.stringify({ board: id, strokes: snapshot });
    apiFetch(inkUrl, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body, ...(keepalive && body.length < 60000 && { keepalive: true }) })
      .then((r) => { if (!r.ok) throw new Error(`ink save: ${r.status}`); document.querySelector('.toast.ink')?.remove(); })
      .catch(() => { if (!keepalive && alive) { toast('Your writing is not saved yet. Check the connection.', 0, { label: 'Try again', onclick: () => sendInk(id, state) }); document.querySelector('.toast')?.classList.add('ink'); } })
      .finally(() => { state.sending = false; if (!keepalive && state.latest !== snapshot) sendInk(id, state); });
  };
  const flushInk = () => {
    for (const [id, state] of saving) {
      clearTimeout(state.timer);
      saving.delete(id);
      sendInk(id, state, { keepalive: true });
    }
  };
  const board = createBoard({
    host: screen, getFrame: () => boardContent.querySelector('iframe'), onTap: () => P?.toggle(), onPinch,
    onOptionTap: (opt) => {
      const solved = lesson()?.solved;
      if (solved?.option && opt.letter) {
        const next = submitAnswer(solved, opt.letter);
        if (next) {
          if (next.verdict) toast(`Option ${opt.letter} is right.`);
          else toast(next.open ? `Not option ${opt.letter} — the answer is ${solved.option}.` : `Not option ${opt.letter} — try another option.`);
          lastPauseKey = '';
          drawPauseBar();
          return next.verdict ? 'good' : 'bad';
        }
      }
      if (opt.letter) {
        pickedNote = `Picked option ${opt.letter} — press Continue to check.`;
        toast(pickedNote);
        lastPauseKey = '';
        drawPauseBar();
      }
      return 'neutral';
    },
    onLoop: (items, poly, kept) => {
      if (followOn) setFollow(false, { reset: false });
      return kept ? board.offer(poly, () => tutor.circle(items, poly)) : tutor.circle(items, poly);
    },
    onInk: (id, strokes) => {
      const state = saving.get(id) || {};
      clearTimeout(state.timer); state.latest = strokes;
      state.timer = setTimeout(() => { saving.delete(id); sendInk(id, state); }, 600);
      saving.set(id, state);
    },
    pictureUrl: (id) => (lesson()?.status === 'done' ? `/lesson/${jobId}/${part}/board/${id}.jpg` : null),
  });
  board.setPencilOnly(Boolean(getSetting('pencilOnly')));
  api(inkUrl).then((all) => { if (alive) board.setInk(all); }).catch(() => {});

  const explore = createExploreOverlay({
    board,
    getPlayer: () => P,
    onExit: () => {
      syncExploreBtn();
      lastPauseKey = '';
      drawPauseBar();
      if (wasPlayingBeforeExplore && !st.waiting && !st.ended) P?.play();
      wasPlayingBeforeExplore = false;
    },
  });
  stageBelow.append(explore.bar);
  cleanups.push(() => explore.exit({ notify: false }));

  const syncExploreBtn = () => {
    const on = explore.isActive();
    exploreBtn.hidden = !on && !explorables.length;
    exploreBtn.classList.toggle('soft', on);
    exploreBtn.classList.toggle('quiet', !on);
    exploreBtn.setAttribute('aria-pressed', String(on));
    exploreBtn.replaceChildren(icon('sparkle'), on ? 'Done' : 'Explore');
  };

  function toggleExplore() {
    if (explore.isActive()) { explore.exit(); return; }
    const list = findExplorables(board.getSceneEl());
    if (!list.length) return;
    wasPlayingBeforeExplore = st.playing;
    P?.pause();
    if (board.state.writing || main.classList.contains('writing')) setWriting(false);
    if (followOn) setFollow(false, { reset: true });
    else if (zoom.scale !== 1) easeZoomTo({ scale: 1, x: 0, y: 0 });
    explorables = list;
    explore.enter(list);
    syncExploreBtn();
    lastPauseKey = '';
    drawPauseBar();
  }

  const inkBar = createInkBar(board, { onCheck: () => tutor.check(), onDone: () => setWriting(false),
    onCircle: () => {
      const on = !board.state.armed;
      if (on && followOn) setFollow(false, { reset: false });
      board.arm(on);
      if (on) toast('Draw a loop around what you want to ask about.');
    } });
  function setWriting(on, finger = on) {
    if (on && explore.isActive()) explore.exit();
    if (on && followOn) setFollow(false, { reset: true });
    main.classList.toggle('writing', on);
    board.setWriting(finger);
    writeBtn.classList.toggle('on', on);
    writeBtn.setAttribute('aria-pressed', String(on));
    lastPauseKey = '';
    drawPauseBar();
  }
  board.layer.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'pen' || main.classList.contains('writing')) return;
    setWriting(true, false); fit();
    hintOnce('es-hint-pen', 'The Pencil writes on the board. Circle to ask, in the tools, asks about a part of it. Check my work has the tutor read your working.');
  }, { capture: true });

  const tutor = createTutorPanel({
    jobId, part, board,
    info: () => (P && boards.length ? { index: current(), count: boards.length, title: boards[current()]?.title || '', time: fmt(st.t), total: fmt(st.dur), playing: st.playing, building: st.building, said: st.said } : null),
    pause: () => P?.pause(), onOpen: () => setTutor(true), onClose: () => setTutor(false), onChange: (kind, request) => change(kind, request),
    onSeek: (idx) => { const b = boards[idx]; if (!b || !P) return false; P.seek(b.t + 0.01); P.play(); return true; },
    boardTitle: (idx) => boards[idx]?.title || '',
  });
  main.append(inkBar);
  const view = h('div', { class: 'lesson-view' }, main, tutor.el);
  view.addEventListener('es:practice', () => { setTutor(true); tutor.quiz(); });
  root.replaceChildren(top, view);

  const phone = narrowMq.matches;
  const onNarrowChange = () => {
    followBtn.hidden = !narrowMq.matches;
    if (!narrowMq.matches && followOn) setFollow(false, { reset: true });
  };
  narrowMq.addEventListener?.('change', onNarrowChange);
  cleanups.push(() => narrowMq.removeEventListener?.('change', onNarrowChange));
  let tutorOpen = phone ? false : pref('es-tutor', true);
  function setTutor(open) {
    tutorOpen = open;
    if (!phone) setPref('es-tutor', open);
    view.classList.toggle('no-tutor', !open); tutorBtn.classList.toggle('soft', open); tutorBtn.classList.toggle('quiet', !open);
    tutorBtn.setAttribute('aria-pressed', String(open));
    if (!open) tutor.el.classList.remove('full');
  }
  setTutor(tutorOpen);

  // Added boards / versions
  const changesUrl = `/api/jobs/${jobId}/lessons/${part}/changes`, offKey = `es-off-${jobId}-${part}`;
  let changes = [];
  const isOff = (c) => pref(offKey, []).includes(c.id);
  async function apply(c) { let after = c.after; for (const [i, seg] of c.segs.entries()) { await P.change(seg, after, { replace: (c.kind === 'slower' || c.kind === 'edit') && i === 0 }); after = seg.id; } }
  async function loadChanges() {
    if (lesson()?.status !== 'done') return;
    try { ({ changes } = await api(changesUrl)); } catch { changes = []; }
    if (!alive) return;
    versionsBtn.hidden = !changes.length;
    for (const c of changes) if (!isOff(c)) await apply(c);
  }
  const lessonBoard = (id) => changes.find((c) => c.segs.some((x) => x.id === id))?.after ?? id;

  async function change(kind, request) {
    if (lesson()?.status !== 'done' || !P) return toast('Boards can be modified once the lesson finishes building.');
    const id = lessonBoard(boards[current()].id), n = Number(id.slice(1)) + 1;
    P.pause();
    const pendingLabel = {
      edit: ` Editing board ${n}…`,
      slower: ` Rewriting board ${n} more slowly…`,
      example: ` Writing a fresh worked example after board ${n}…`,
      detour: ` Writing a clarifying board after board ${n}…`,
    }[kind] || ` Updating board ${n}…`;
    const note = tutor.note(h('span', { class: 'typing' }, h('i'), h('i'), h('i')), pendingLabel,
      h('div', { class: 'small' }, 'Every number is verified against the lesson facts before narration.'));
    try {
      const j = await apiJson(changesUrl, 'POST', { kind, board: id, request });
      changes.push(j.change); versionsBtn.hidden = false; await apply(j.change);
      const first = j.change.segs[0].id;
      const doneLabel = {
        edit: ` Updated board ${n}: “${j.change.title}”.`,
        slower: ` Board ${n} now has a slower version: “${j.change.title}”.`,
        example: ` Added worked example “${j.change.title}” after board ${n}.`,
        detour: ` Added “${j.change.title}” after board ${n}.`,
      }[kind] || ` Updated board ${n}: “${j.change.title}”.`;
      const jump = () => { const b = boards.find((x) => x.id === first); if (b) { P.seek(b.t + 0.01); P.play(); } };
      const targetBoard = boards.find((x) => x.id === first);
      if (targetBoard) P.seek(targetBoard.t + 0.01);
      note.replaceChildren(icon('check'), doneLabel,
        h('div', {}, h('button', { class: 'btn soft sm offer', onclick: jump }, icon('play'), 'Play this board')));
    } catch (e) { note.replaceChildren(friendly(e) || 'The modified board could not be made just now.'); }
    tutor.scroll();
  }

  function openVersions() {
    const off = new Set(pref(offKey, []));
    const tagOf = { edit: 'Edited: ', slower: 'Slower: ', example: 'Example: ', detour: 'Added: ' };
    const rows = changes.map((c) => h('label', { class: 'version' },
      h('span', {}, h('b', {}, tagOf[c.kind] || 'Added: '), c.title, h('span', { class: 'muted small' }, `, board ${Number(c.after.slice(1)) + 1}`)),
      h('input', { type: 'checkbox', checked: !off.has(c.id), onchange: (e) => (e.target.checked ? off.delete(c.id) : off.add(c.id)) })));
    const close = sheet({ title: 'Versions of this lesson',
      body: h('div', { class: 'versions' }, h('p', { class: 'muted' }, 'The original lesson is always kept. Choose which of your added boards play.'), ...rows),
      foot: [h('button', { class: 'btn secondary', onclick: () => { setPref(offKey, changes.map((c) => c.id)); close(); picturesShown = false; loadPage(lesson()); } }, 'Original lesson'),
        h('button', { class: 'btn primary', onclick: () => { setPref(offKey, [...off]); close(); picturesShown = false; loadPage(lesson()); } }, 'Play this version')] });
  }

  function drawFocusPill() {
    const pf = lesson()?.personalFocus;
    if (!pf || focusDismissed || (!pf.label && !pf.tip)) { focusPill.hidden = true; return; }
    focusPill.hidden = false;
    focusPill.replaceChildren(
      icon('sparkle'),
      h('span', { class: 'focus-copy' }, pf.label ? h('b', {}, pf.label) : null, pf.label && pf.tip ? ' · ' : null, pf.tip || null),
      h('button', { class: 'icon-btn', 'aria-label': 'Dismiss focus tip', onclick: () => { focusDismissed = true; focusPill.hidden = true; } }, icon('close')),
    );
  }

  function drawPauseBar() {
    const show = Boolean(st.waiting && !explore.isActive());
    if (!show) { pauseBar.hidden = true; lastPauseKey = ''; return; }
    const l = lesson(), solved = l?.solved;
    // A topic lesson's checked answer belongs to its "Your turn" board; its other pauses are only for thinking.
    const hasCheck = canCheckAnswer(solved) && (l.explanation !== 'topic' || (solved.agreement === 'try' && st.waiting === 'try'));
    const ans = hasCheck ? getAnswerState(solved) : null;
    const writing = main.classList.contains('writing');
    const key = `${show}:${hasCheck}:${ans?.tries || 0}:${ans?.open || false}:${ans?.verdict ?? ''}:${ans?.diag?.why || ''}:${writing}:${pickedNote}`;
    if (key === lastPauseKey) return;
    lastPauseKey = key;
    pauseBar.hidden = false;

    const kids = [];
    if (hasCheck && !ans.open) {
      const tryWrong = ans.tries === 1 && ans.verdict === false;
      const input = h('input', {
        class: 'input pause-input',
        value: ans.lastTyped || '',
        placeholder: solved.option ? 'Try it first (letter or value)' : 'Try it first',
        'aria-label': 'Try your answer first',
        onkeydown: (e) => { if (e.key === 'Enter') check(); },
      });
      const check = () => {
        const next = submitAnswer(solved, input.value);
        if (!next) { input.setAttribute('aria-invalid', 'true'); input.focus(); return; }
        pickedNote = '';
        if (!next.open) requestAnimationFrame(() => pauseBar.querySelector('input')?.focus());
      };
      kids.push(h('div', { class: 'pause-try' }, input, h('button', { class: 'btn soft', onclick: check }, tryWrong ? 'Try again' : 'Check')));
      if (tryWrong) {
        kids.push(h('p', { class: 'pause-diag', role: 'status' },
          diagHint(ans.diag?.why, solved),
          solved.trap ? h('span', { class: 'muted' }, ' · Watch out: ', rich(solved.trap)) : null));
      } else if (pickedNote) {
        kids.push(h('p', { class: 'pause-note muted small', role: 'status' }, pickedNote));
      }
    } else if (hasCheck && ans.open) {
      kids.push(h('p', { class: `pause-diag ${ans.verdict ? 'good' : 'bad'}`, role: 'status' },
        icon(ans.verdict ? 'check' : 'close'),
        ans.verdict ? 'Right! Press Continue to see why it works.' : 'Answer unlocked in the tutor — press Continue to walk through it.'));
    } else if (pickedNote) {
      kids.push(h('p', { class: 'pause-note muted small', role: 'status' }, pickedNote));
    } else {
      kids.push(h('span', { class: 'pause-label' }, 'Pause and try it before moving on.'));
    }

    const actions = h('div', { class: 'pause-actions' },
      h('button', { class: `btn ${writing ? 'soft' : 'secondary'}`, onclick: () => setWriting(!main.classList.contains('writing')) }, icon('pen'), writing ? 'Done writing' : 'Scratch on board'),
      h('button', { class: 'btn primary', onclick: () => P?.play() }, icon('play'), 'Continue'));
    kids.push(actions);
    pauseBar.replaceChildren(...kids);
  }

  cleanups.push(onAnswerChange(() => { lastPauseKey = ''; drawPauseBar(); }));

  const drawCaptions = (said) => {
    const show = Boolean(cc && said);
    captionBar.hidden = !show;
    if (show) captionBar.firstChild.textContent = said;
  };

  // Stage fit, pinch zoom, Follow zoom, fullscreen
  const cancelFollowAnim = () => { if (followAnim) { cancelAnimationFrame(followAnim); followAnim = 0; } };
  const syncFollowBtn = () => {
    followBtn.classList.toggle('soft', followOn);
    followBtn.classList.toggle('quiet', !followOn);
    followBtn.setAttribute('aria-pressed', String(followOn));
  };
  function easeZoomTo(target) {
    cancelFollowAnim();
    const start = { ...zoom }, t0 = performance.now(), dur = 260;
    const step = (now) => {
      const p = Math.min(1, (now - t0) / dur), e = 1 - (1 - p) ** 3;
      zoom = {
        scale: start.scale + (target.scale - start.scale) * e,
        x: start.x + (target.x - start.x) * e,
        y: start.y + (target.y - start.y) * e,
      };
      applyZoom();
      if (p < 1) followAnim = requestAnimationFrame(step);
      else followAnim = 0;
    };
    followAnim = requestAnimationFrame(step);
  }
  function setFollow(on, { reset = true } = {}) {
    followOn = Boolean(on && narrowMq.matches);
    syncFollowBtn();
    if (followOn) followBlock(st.activeBlock);
    else if (reset) easeZoomTo({ scale: 1, x: 0, y: 0 });
    else cancelFollowAnim();
  }
  function toggleFollow() {
    if (followOn) setFollow(false, { reset: true });
    else {
      if (main.classList.contains('writing')) setWriting(false);
      if (explore.isActive()) explore.exit();
      setFollow(true);
    }
  }
  function followBlock(blockId) {
    if (!followOn || !narrowMq.matches || !blockId || main.classList.contains('writing') || explore.isActive()) return;
    const frame = boardContent.querySelector('iframe'), doc = frame?.contentDocument;
    const el = doc?.getElementById(blockId);
    const w = screen.clientWidth, hh = screen.clientHeight;
    if (!el || !w || !hh) return;
    const area = el.closest?.('.col') || el;
    const br = area.getBoundingClientRect(), blkR = el.getBoundingClientRect();
    if (!br.width || !br.height) return;
    const targetScale = Math.max(1, Math.min(2.4, (1920 * 0.92) / br.width));
    const cx = br.left + br.width / 2;
    const cy = blkR.height ? blkR.top + blkR.height / 2 : br.top + br.height / 2;
    const sFit = w / 1920;
    const x = w / 2 - cx * sFit * targetScale;
    const y = hh / 2 - cy * sFit * targetScale;
    easeZoomTo({ scale: targetScale, x, y });
  }
  cleanups.push(cancelFollowAnim);

  function applyZoom() {
    const { scale } = zoom;
    const clampPan = (offset, viewport, slide) => {
      const margin = (viewport - slide) * scale / 2, limit = viewport - slide * scale;
      return (limit >= 0 ? limit / 2 : Math.max(limit, Math.min(0, offset + margin))) - margin;
    };
    const w = screen.clientWidth, hh = screen.clientHeight;
    zoom.x = clampPan(zoom.x, w, fullscreenFit ? 1920 * fullscreenFit : w);
    zoom.y = clampPan(zoom.y, hh, fullscreenFit ? 1080 * fullscreenFit : hh);
    boardContent.style.transform = scale === 1 ? '' : `translate(${zoom.x}px, ${zoom.y}px) scale(${scale})`;
    board.positionOffer();
    explore.rerender();
  }
  function onPinch(x, y, distance, start) {
    if (followOn) setFollow(false, { reset: false });
    else cancelFollowAnim();
    const r = screen.getBoundingClientRect(), point = { x: x - r.left, y: y - r.top };
    if (start) pinchStart = { point, distance: Math.max(1, distance), zoom: { ...zoom } };
    else if (pinchStart) {
      const scale = Math.max(1, Math.min(4, pinchStart.zoom.scale * distance / pinchStart.distance)), ratio = scale / pinchStart.zoom.scale;
      zoom = { scale, x: point.x - (pinchStart.point.x - pinchStart.zoom.x) * ratio, y: point.y - (pinchStart.point.y - pinchStart.zoom.y) * ratio };
      applyZoom();
    }
  }
  const isFull = () => [document.fullscreenElement, document.webkitFullscreenElement].includes(screen);
  const fit = () => {
    const fs = isFull(), portrait = getComputedStyle(stage).display === 'block';
    const s = fs ? Math.min(innerWidth / 1920, innerHeight / 1080) : portrait ? stage.clientWidth / 1920 : Math.min(stage.clientWidth / 1920, stage.clientHeight / 1080);
    fullscreenFit = fs ? s : null;
    screen.style.width = fs ? '' : `${Math.floor(1920 * s)}px`;
    screen.style.height = fs ? '' : `${Math.floor(1080 * s)}px`;
    const frame = boardContent.querySelector('iframe');
    if (frame) { frame.style.transform = `scale(${s})`; frame.style.left = fs ? `${(innerWidth - 1920 * s) / 2}px` : '0'; frame.style.top = fs ? `${(innerHeight - 1080 * s) / 2}px` : '0'; }
    applyZoom();
  };
  const ro = new ResizeObserver(fit); ro.observe(stage); cleanups.push(() => ro.disconnect());
  function toggleFs() {
    if (document.fullscreenEnabled || document.webkitFullscreenEnabled) {
      if (isFull()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      else (screen.requestFullscreen || screen.webkitRequestFullscreen).call(screen);
      return;
    }
    const focus = !document.body.classList.contains('focus');
    document.body.classList.toggle('focus', focus);
    if (focus) { tutorBeforeFocus = tutorOpen; setTutor(false); } else setTutor(tutorBeforeFocus);
    thumbs.hidden = focus; top.hidden = focus; drawFsBtn(focus); requestAnimationFrame(fit);
  }
  function drawFsBtn(on = isFull()) { fsBtn.replaceChildren(icon(on ? 'shrink' : 'expand')); fsBtn.setAttribute('aria-label', on ? 'Leave full screen' : 'Full screen'); fsBtn.title = on ? 'Leave full screen (F)' : 'Full screen (F)'; }
  const showKeys = () => { const close = sheet({ title: 'Keyboard keys', body: keyList(), foot: h('button', { class: 'btn primary', onclick: () => close() }, 'Done') }); };
  const onFs = () => { fit(); drawFsBtn(); };
  document.addEventListener('fullscreenchange', onFs); document.addEventListener('webkitfullscreenchange', onFs);
  cleanups.push(() => { document.removeEventListener('fullscreenchange', onFs); document.removeEventListener('webkitfullscreenchange', onFs); document.body.classList.remove('focus'); });

  function draw() {
    const j = jobOf(jobId), l = lesson();
    if (!l) {
      if (store.loaded) { controls.classList.add('off'); titleBox.replaceChildren(h('b', {}, 'Lesson not found')); screen.replaceChildren(progressCard({ status: 'failed', error: 'This lesson is not in your library.' })); }
      return;
    }
    tutor.setLesson({ topic: l.explanation === 'topic', solved: l.solved, design: l.design });
    drawFocusPill();
    drawPauseBar();
    const revKey = `${j.rev || 0}:${l.status}:${l.built || 0}:${l.step || ''}:${l.progress || 0}`;
    if (revKey === lastDrawRev && shown === 'page') return;
    lastDrawRev = revKey;
    const q = j.questions?.find((x) => x.id === l.qid), cached = Boolean(l.fromCache || l.cached);
    const jobLabel = (!j.name || /\.(?:png|jpe?g|webp|gif|pdf)$/i.test(j.name) || /^(?:screenshot|ekran)/i.test(j.name)) && q?.topic ? q.topic : j.name;
    const titleKey = `${qLabel(l.qid, q)}|${q?.text?.split('\n')[0] || j.name}|${l.explanation}|${l.seconds || 0}|${jobLabel || ''}|${cached}`;
    if (titleKey !== lastTitleKey) {
      lastTitleKey = titleKey;
      titleBox.replaceChildren(h('b', {}, `${qLabel(l.qid, q)}: `, rich(cleanQText(q?.text?.split('\n')[0] || j.name))),
        h('span', { class: 'sub' }, [LONG[l.explanation] || l.explanation, l.seconds ? fmt(l.seconds) : null, jobLabel].filter(Boolean).join(', '),
          cached ? h('span', { class: 'chip cache-pill' }, 'Ready') : null));
    }
    const playable = l.page && (l.status === 'done' || (l.live && l.built > 0));
    controls.classList.toggle('off', !playable);
    if (!playable) { shown = l.status === 'failed' ? 'failed' : 'building'; screen.replaceChildren(progressCard(l)); drawThumbs([], l.explanation); fit(); return; }
    if (shown !== 'page') { shown = 'page'; loadPage(l); }
    if (l.status === 'done' && P && !picturesShown) { picturesShown = true; drawThumbs(boards); }
    if (l.status === 'failed' && !failedNote) { failedNote = true; toast('The rest of this lesson could not be made. You can watch what is ready.', 5000); }
  }

  function progressCard(l) {
    if (l.status === 'failed') {
      return h('div', { class: 'building' }, h('div', { class: 'inner' }, h('h3', {}, 'This lesson could not be made'), h('p', {}, whyFailed(l.error)),
        h('div', {}, h('button', { class: 'btn secondary sm', onclick: () => go(`/u/${jobId}`) }, l.explanation === 'topic' ? 'Back to the lesson page' : 'Back to the questions'))));
    }
    const steps = lessonSteps(l.explanation === 'topic'), now = Math.max(0, steps.findIndex(([step]) => step === l.step));
    const ticked = stepsTicked ?? now; stepsTicked = Math.max(ticked, now);
    const boardNote = l.built > 0 ? ` (${l.built}${l.total ? ` of ${l.total}` : ''} boards ready)` : '';
    return h('div', { class: 'building' }, h('div', { class: 'inner' },
      h('h3', {}, l.status === 'queued' ? 'Waiting for the lesson before it' : `Building your lesson${boardNote}`),
      h('p', {}, 'Every number is verified before it reaches the board.'),
      l.status === 'running' ? h('p', {}, 'It keeps going if you leave. The lesson starts playing as soon as its first board is ready.') : null,
      h('div', { class: 'progress' }, h('i', { style: { width: `${Math.max(3, l.progress || 0)}%` } })),
      h('div', { class: 'steps' }, steps.map(([, label], i) => h('div', { class: i < now ? 'did' : i === now ? 'now' : '' }, i < now ? scribble('tick', { draw: i >= ticked }) : icon(i === now ? 'spinner' : 'clock'), label)))));
  }

  function loadPage(l) {
    lastPlaying = null; lastRate = null; lastDur = -1; lastSec = -1; lastSaid = null; lastCtxKey = '';
    const frame = h('iframe', { src: l.page, title: 'Lesson', allow: 'autoplay; fullscreen' });
    boardContent.replaceChildren(frame, board.layer, explore.layer);
    const first = Array.isArray(l.boards) && l.boards[0]?.id;
    poster = first && l.status === 'done' ? h('button', { class: 'poster', 'aria-label': 'Play the lesson', onclick: () => P?.play() },
      h('img', { src: `/lesson/${jobId}/${part}/board/${first}.jpg`, alt: '', onerror: () => dropPoster() }), h('span', { class: 'poster-play' }, icon('play'))) : null;
    screen.replaceChildren(boardContent, coming, ...(poster ? [poster] : []));
    boards = Array.isArray(l.boards) ? l.boards : [];
    drawThumbs(boards); fit();
    frame.addEventListener('load', async () => {
      const w = frame.contentWindow;
      for (let i = 0; i < 200 && alive && !w.player; i++) await new Promise((r) => setTimeout(r, 100));
      if (!alive || !w.player) return;
      P = w.player;
      P.setEmbed?.(true);
      P.setSubtitles(false);
      const r = l.resume;
      if (r && r.t > 3 && !r.done) { P.seek(r.t); toast(`Resuming at ${fmt(r.t)}`); }
      else if (l.status !== 'done' && Date.now() - (l.started || 0) < 5 * 60e3) P.play();
      cleanups.push(P.on(onState));
      const tipTimer = setTimeout(() => (matchMedia('(max-width: 500px) and (orientation: portrait)').matches
        ? hintOnce('es-hint-rotate', 'Turn the phone sideways for a bigger board, or pinch the board to zoom.')
        : hintOnce('es-hint-write', 'Write on the board with the Pencil, or tap the pen to write with a finger.')), 4000);
      cleanups.push(() => clearTimeout(tipTimer));
      tutor.load();
      await loadChanges();
    }, { once: true });
  }

  function onState(s) {
    const was = st.playing; st = s;
    if (poster && (s.playing || s.t > 0.3)) dropPoster();
    if (s.rev !== rev) { rev = s.rev; boards = P.boards(); drawThumbs(boards, s.building ? lesson()?.explanation : null); lastBoard = -1; tutor.load(); }
    if (s.playing !== lastPlaying) {
      lastPlaying = s.playing;
      playBtn.replaceChildren(icon(s.playing ? 'pause' : 'play'));
      playBtn.setAttribute('aria-label', s.playing ? 'Pause' : 'Play');
      wake(s.playing);
    }
    if (!dragging) setScrub(s.t / s.dur);
    const durR = Math.round(s.dur), secR = Math.round(s.t);
    if (durR !== lastDur) { lastDur = durR; scrub.setAttribute('aria-valuemax', durR); }
    if (secR !== lastSec) {
      lastSec = secR;
      time.textContent = `${fmt(s.t)} / ${fmt(s.dur)}`;
      scrub.setAttribute('aria-valuenow', secR);
      scrub.setAttribute('aria-valuetext', `${fmt(s.t)} of ${fmt(s.dur)}`);
    }
    const rate = s.rate || 1;
    if (rate !== lastRate) { lastRate = rate; rateBtn.textContent = `${rate}×`; }
    endCard(s);
    if (ticks.childElementCount !== Math.max(0, boards.length - 1) || s.building || lastBoard === -1) ticks.replaceChildren(...boards.slice(1).map((b) => h('i', { class: 'tick', style: { left: `${(100 * b.t) / s.dur}%` } })));
    if (coming.hidden === Boolean(s.stalled)) coming.hidden = !s.stalled;
    if (s.said !== lastSaid) { lastSaid = s.said; drawCaptions(s.said); }
    drawPauseBar();
    const i = current();
    if (boards[i]) board.setBoard(boards[i].id);
    const ctxKey = `${i}:${boards[i]?.title || ''}:${s.said || ''}`;
    if (ctxKey !== lastCtxKey) {
      lastCtxKey = ctxKey;
      tutor.setContext(boards[i] ? `Board ${i + 1} · ${boards[i].title}` : '', s.said);
    }
    if (i !== lastBoard) {
      lastBoard = i;
      pickedNote = '';
      if (explore.isActive()) explore.exit({ notify: false });
      [...thumbs.children].forEach((t, k) => { t.classList.toggle('now', k === i); if (!t.classList.contains('pending')) k === i ? t.setAttribute('aria-current', 'true') : t.removeAttribute('aria-current'); });
      thumbs.children[i]?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
    }
    const exploreKey = `${boards[i]?.id || ''}:${s.activeBlock || ''}:${s.rev}`;
    if (exploreKey !== lastExploreKey) {
      lastExploreKey = exploreKey;
      explorables = findExplorables(board.getSceneEl());
      syncExploreBtn();
    }
    if (s.activeBlock !== lastActiveBlock) {
      lastActiveBlock = s.activeBlock || null;
      if (followOn && !main.classList.contains('writing') && !explore.isActive()) followBlock(lastActiveBlock);
    }
    const seen = thumbs.children[i]?.querySelector('.seen');
    if (seen) seen.style.width = `${Math.min(100, (100 * (s.t - boards[i].t)) / Math.max(1, (boards[i + 1]?.t ?? s.dur) - boards[i].t))}%`;
    const now = Date.now();
    if ((s.playing && now - lastSave > 5000) || (was && !s.playing)) { lastSave = now; saveResume(jobId, part, s.t, s.t >= s.dur - 1); }
  }

  const setScrub = (f) => { const pct = `${Math.max(0, Math.min(1, f || 0)) * 100}%`; fill.style.width = pct; knob.style.left = pct; };
  const setRate = (r) => { P?.setRate(r); rateBtn.textContent = `${r}×`; };
  rateBtn.onclick = () => P && menu(rateBtn, RATES.map((r) => ({ label: `${r}×`, hint: r === 1 ? 'Normal' : '', radio: true, on: (st.rate || 1) === r, onclick: () => setRate(r) })), { label: 'Playback speed' });
  const toggleCc = () => { cc = !cc; setPref('es-cc', cc); P?.setSubtitles(false); ccBtn.classList.toggle('on', cc); ccBtn.setAttribute('aria-pressed', String(cc)); drawCaptions(st.said); };
  ccBtn.onclick = toggleCc;
  const at = (e) => { const r = scrub.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
  const showTip = (f) => { const t = f * st.dur, b = boards[Math.max(0, boards.findLastIndex((x) => t >= x.t))]; tip.hidden = false; tip.style.left = `${f * 100}%`; tip.textContent = `${fmt(t)}${b ? ` · ${b.title}` : ''}`; };
  scrub.addEventListener('pointerdown', (e) => { if (!P) return; dragging = true; scrub.setPointerCapture(e.pointerId); const f = at(e); setScrub(f); showTip(f); });
  scrub.addEventListener('pointermove', (e) => { if (dragging) { const f = at(e); setScrub(f); showTip(f); } });
  scrub.addEventListener('pointerup', (e) => { if (!dragging) return; dragging = false; tip.hidden = true; P.seek(at(e) * st.dur); });
  scrub.addEventListener('pointercancel', () => { dragging = false; tip.hidden = true; });
  scrub.addEventListener('keydown', (e) => { if (!P || !['ArrowRight', 'ArrowLeft'].includes(e.key)) return; e.preventDefault(); e.stopPropagation(); P.seek(st.t + (e.key === 'ArrowRight' ? 5 : -5)); });

  const stepBoard = (d) => { const b = boards[Math.max(0, Math.min(boards.length - 1, current() + d))]; if (b) P.seek(b.t + 0.01); };
  const keys = (e) => {
    if (e.key === 'Escape' && explore.isActive()) { e.preventDefault(); explore.exit(); return; }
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
  document.addEventListener('keydown', keys); cleanups.push(() => document.removeEventListener('keydown', keys));

  function drawThumbs(list, more = null) {
    const expected = store.expectedBoards || { teach: 9, explain: 6, quick: 4 };
    const pending = list.length ? (more ? 2 : 0) : expected[more] || 0, pictures = lesson()?.status === 'done';
    thumbs.replaceChildren(
      ...list.map((b, i) => h('button', { class: `thumb ${i === lastBoard ? 'now' : ''}`, 'aria-current': i === lastBoard ? 'true' : null, 'aria-label': `Board ${i + 1}: ${b.title}`, title: b.title, onclick: () => { P?.seek(b.t + 0.01); P?.play(); } },
        h('div', { class: 'pic' }, pictures && Number(b.id.slice(1)) < 1000 ? h('img', { src: `/lesson/${jobId}/${part}/thumb/${b.id}.jpg`, alt: '', loading: 'lazy', onerror: (e) => e.target.remove() }) : null, h('span', { class: 'n' }, i + 1), h('i', { class: 'seen' })),
        h('span', {}, b.title))),
      ...Array.from({ length: pending }, (_, k) => h('div', { class: 'thumb pending', 'aria-hidden': 'true' }, h('div', { class: `pic ${k ? 'skeleton' : ''}` }, k ? '' : 'writing…'), h('span', {}, k ? '' : list.length ? 'Next board' : 'Question'))));
  }

  const wake = (playing = st.playing) => { root.classList.remove('calm'); clearTimeout(calmTimer); if (playing && !main.classList.contains('writing')) calmTimer = setTimeout(() => root.classList.add('calm'), 4000); };
  const wakeInput = () => wake();
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'focusin']) root.addEventListener(ev, wakeInput, { passive: true });
  cleanups.push(() => { clearTimeout(calmTimer); root.classList.remove('calm'); for (const ev of ['pointerdown', 'pointermove', 'keydown', 'focusin']) root.removeEventListener(ev, wakeInput); });

  function endCard(s) {
    const l = lesson();
    if (!(l?.status === 'done' && s.ended)) { ending?.remove(); ending = null; return; }
    if (ending) return;
    const j = jobOf(jobId), cached = Boolean(l?.fromCache || l?.plan?.fromCache);
    const next = j?.questions?.find((q, i, all) => all[i - 1]?.id === l.qid);
    const watched = boards.filter((b) => Number(b.id.slice(1)) < 1000);
    const trail = watched.length > 1 ? h('div', { class: 'trail', 'aria-hidden': 'true', style: { '--n': watched.length } },
      watched.map((b, i) => h('span', { style: { '--i': i } }, h('img', { src: `/lesson/${jobId}/${part}/thumb/${b.id}.jpg`, alt: '', onerror: (e) => e.target.remove() }))), scribble('tick', { cls: 'done' })) : null;
    // A topic lesson knows what to learn after it: one tap starts that lesson, carrying what the student now knows
    // (a lesson someone else made at the same level and depth plays at once).
    const teach = j?.questions?.find((x) => x.id === l.qid)?.teach || {}, upNext = l.explanation === 'topic' && l.design?.next;
    const learnNext = async (btn) => {
      btn.disabled = true;
      const knows = [teach.knows?.replace(/[\s.]+$/, ''), `Has just learned ${teach.topic || l.design.title}`].filter(Boolean).join('. ');
      try {
        const r = await startTopicLesson({ topic: upNext, knows: `${knows}.`, depth: teach.depth, course: teach.course, courseId: j.courseId || null });
        go(`/l/${r.id}/${r.part}`);
      } catch (e) { toast(friendly(e)); btn.disabled = false; }
    };
    ending = h('div', { class: 'endcard', role: 'dialog', 'aria-label': 'Lesson finished' }, h('div', { class: 'inner' },
      trail, h('h3', {}, 'That is the lesson'),
      h('p', { class: 'covered' }, `${plural(boards.length, 'board')} · ${fmt(s.dur)}`, cached ? h('span', { class: 'chip cache-pill' }, 'Ready') : null),
      h('p', {}, l.explanation === 'topic' ? 'Try it yourself while it is fresh: the quiz asks a few questions on this topic.' : 'Try it yourself while it is fresh: the quiz asks a few questions like this one.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', onclick: () => { ending?.remove(); ending = null; setTutor(true); tutor.quiz(); } }, icon('quiz'), 'Quiz me'),
        next && l.explanation !== 'topic' ? h('button', { class: 'btn secondary', onclick: () => go(`/u/${jobId}`) }, `Next question (${qLabel(next.id)})`) : null,
        upNext ? h('button', { class: 'btn secondary next', onclick: (e) => learnNext(e.currentTarget) }, h('span', {}, `Next: ${upNext}`), icon('chevron')) : null),
      h('div', { class: 'row' },
        h('button', { class: 'btn quiet sm', onclick: () => go(`/s/${jobId}/${part}`) }, icon('notes'), 'Study sheet'),
        h('button', { class: 'btn quiet sm', onclick: () => { ending?.remove(); ending = null; P.seek(0); P.play(); } }, icon('replay'), 'Watch again'))));
    screen.append(ending);
  }

  const leave = () => { flushInk(); if (P && st.t > 0) saveResume(jobId, part, st.t, st.t >= st.dur - 1); };
  const onHide = () => { if (document.visibilityState === 'hidden') leave(); };
  document.addEventListener('visibilitychange', onHide); window.addEventListener('pagehide', leave);
  cleanups.push(() => { leave(); P?.pause(); document.removeEventListener('visibilitychange', onHide); window.removeEventListener('pagehide', leave); });

  draw();
  cleanups.push(subscribe(draw));
  return () => cleanups.forEach((f) => f());
}
