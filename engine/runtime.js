// Runs inside the lesson page. seek(t) puts the board exactly where it is t seconds into the narration: nothing
// animates on its own, so every frame the renderer captures is reproducible and in step with the audio.
import * as THREE from 'three';

const clamp = (x) => Math.max(0, Math.min(1, x));
const ease = (x) => x * x * (3 - 2 * x);
const $ = (id) => document.getElementById(id);
const GEOM = 'path,line,polyline,polygon,circle,ellipse,rect';
const WORD_FADE = 0.12; // seconds a written word takes to appear
const ROW_FADE = 0.25;

// A drawable unit: an element with class d (stroked) or f (faded); a group draws all its shapes together.
function unit(el) {
  const shapes = el.matches(GEOM) ? [el] : [...el.querySelectorAll(GEOM)];
  const draw = el.classList.contains('d');
  const lens = draw ? shapes.map((s) => { try { return s.getTotalLength(); } catch { return 0; } }) : [];
  if (draw) shapes.forEach((s, i) => { s.style.strokeDasharray = `${lens[i] + 1}`; });
  return { el, shapes, lens, draw };
}
function setUnit(u, q) {
  if (u.draw) {
    u.el.style.opacity = q > 0 ? 1 : 0;
    u.shapes.forEach((s, i) => { s.style.strokeDashoffset = `${(u.lens[i] + 1) * (1 - q)}`; });
    // Filled shapes fade in as their outline closes.
    u.shapes.forEach((s) => { s.style.fillOpacity = clamp((q - 0.6) / 0.4); });
  } else u.el.style.opacity = ease(q);
}
// Drawable units under root. A unit inside a .later element belongs to that element's show(), so it is skipped,
// unless root is that .later element itself (a held part whose children draw one after another).
const units = (root) => [...root.querySelectorAll('.d, .f')]
  .filter((e) => { const l = e.closest('.later'); return (!l || l === root) && !e.parentElement.closest('.d, .f'); }).map(unit);

const ELEMENT = { H: ['#f4f4f4', 0.3], C: ['#5b6170', 0.42], N: ['#4a6cf7', 0.42], O: ['#ff4b3a', 0.42],
  F: ['#9be36b', 0.4], Cl: ['#3fdc5a', 0.5], Br: ['#b5452a', 0.52], I: ['#9b4dca', 0.55], S: ['#f5d132', 0.5],
  P: ['#ff9a2e', 0.5], Xe: ['#45b6c9', 0.58], B: ['#ffb59e', 0.42] };

function label(text) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.font = '700 64px Inter'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineWidth = 10; g.strokeStyle = 'rgba(10,14,25,.85)'; g.strokeText(text, 64, 68);
  g.fillStyle = '#fff'; g.fillText(text, 64, 68);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
  s.scale.set(0.7, 0.7, 1);
  s.renderOrder = 10;
  return s;
}

function molecule(el, t0) {
  const spec = JSON.parse(el.dataset.spec);
  const w = el.clientWidth, h = el.clientHeight;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1.5);
  renderer.setSize(w, h);
  el.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, w / h, 0.1, 100);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x334466, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(3, 4, 6);
  scene.add(sun);
  const mol = new THREE.Group();
  const P = spec.atoms.map((a) => new THREE.Vector3(...a.p));
  spec.atoms.forEach((a, i) => {
    const [color, r] = ELEMENT[a.el] || ['#ff7ad9', 0.45];
    const m = new THREE.Mesh(new THREE.SphereGeometry(r, 48, 32),
      new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.05 }));
    m.position.copy(P[i]);
    mol.add(m);
    if (a.label !== false) { const s = label(a.label || a.el); s.position.copy(P[i]); mol.add(s); }
  });
  const bondMat = new THREE.MeshStandardMaterial({ color: '#c9d2e3', roughness: 0.5 });
  for (const [i, j, order = 1] of spec.bonds || []) {
    const a = P[i], b = P[j], d = b.clone().sub(a), len = d.length();
    const side = new THREE.Vector3().crossVectors(d, new THREE.Vector3(0, 0, 1));
    if (side.length() < 1e-3) side.set(1, 0, 0);
    side.normalize().multiplyScalar(0.12);
    for (let k = 0; k < order; k++) {
      const c = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, len, 16), bondMat);
      c.position.copy(a).add(b).multiplyScalar(0.5).add(side.clone().multiplyScalar(k - (order - 1) / 2));
      c.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize());
      mol.add(c);
    }
  }
  const lobeMat = new THREE.MeshStandardMaterial({ color: '#c3a0ff', emissive: '#4a2a99', transparent: true, opacity: 0.55,
    roughness: 0.6, depthWrite: false });
  const dotMat = new THREE.MeshStandardMaterial({ color: '#efe4ff', emissive: '#6b3fd1' });
  for (const lp of spec.lonePairs || []) {
    const dir = new THREE.Vector3(...lp.dir).normalize();
    const lobe = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 24), lobeMat);
    lobe.scale.set(0.42, 0.68, 0.42);
    lobe.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    lobe.position.copy(P[lp.on]).add(dir.clone().multiplyScalar(1.0));
    mol.add(lobe);
    const side = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0.3, 1, 0.2)).normalize().multiplyScalar(0.11);
    for (const s of [1, -1]) {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.06, 16, 12), dotMat);
      dot.position.copy(lobe.position).add(dir.clone().multiplyScalar(0.12)).add(side.clone().multiplyScalar(s));
      mol.add(dot);
    }
  }
  scene.add(mol);
  // Size the view from how far atoms and lone pairs actually reach: an axis-aligned box around a cross-shaped
  // molecule like XeF4 is about 1.7 times too big and left the model small in the middle of the frame.
  let radius = 0;
  mol.traverse((o) => { if (o.isMesh) radius = Math.max(radius, o.position.length() + Math.max(...o.scale.toArray()) * (o.geometry.parameters.radius || 0.1)); });
  // Fill the frame: the model's bounding sphere spans about 90% of the view.
  camera.position.set(0, 0, (radius * 1.1) / Math.sin((16 * Math.PI) / 180));
  const tilt = spec.tilt ?? 0.35, spin = spec.spin ?? 0.45;
  return (t) => {
    mol.rotation.set(tilt, (spec.start ?? 0.5) + spin * Math.max(0, t - t0), 0);
    renderer.render(scene, camera);
  };
}

// The timeline. A built page has it all at once (window.TL) and one audio file; a lesson that is still being written
// (window.LIVE) starts empty and gets one board at a time (addSegment), each with its own audio and its times shifted
// to follow the boards before it. Boards the student asked for later are put in between (insertSegment, cutRange).
// segs: stretches of lesson time { t0, dur, audio, aoff }, each playing its audio file from aoff seconds in (a
// stretch split around an inserted board plays the same file on both sides).
const TL = window.TL || { scenes: [], blocks: [], ops: [], subs: [], pauses: [], dur: 0 };
window.TL = TL;
const segs = TL.audio ? [{ t0: 0, dur: TL.dur, audio: TL.audio, aoff: 0 }] : [];
const blocks = [];
const later = new Map(); // id -> units revealed by show()
const opTargets = new Map();
const scenes = [];
function register(tl) {
  for (const b of tl.blocks) {
    const el = $(b.id);
    const x = { ...b, el };
    if (b.rev === 'words') x.units = [...el.querySelectorAll('.w')];
    if (b.rev === 'rows') x.units = [...el.querySelectorAll('.row, .opt')];
    if (b.rev === 'draw') x.units = units(el);
    blocks.push(x);
  }
  for (const o of tl.ops) {
    const el = $(o.id);
    if (!el) throw new Error(`op ${o.op}: no element #${o.id}`);
    if (o.op === 'show') later.set(o.id, el.matches('.d, .f') ? [unit(el)] : units(el));
    if (!opTargets.has(o.id)) opTargets.set(o.id, el);
  }
  scenes.push(...tl.scenes.map((s) => ({ ...s, el: $(s.id) })));
}
if (window.TL.blocks.length) register(TL);
const sub = document.querySelector('#sub span');
const pauseEl = $('pause');
const bar = $('bar');

// Automatic layout, once the fonts are in: a block wider than its column (a long equation, a wide table) shrinks
// until it fits, down to 70% (60% for display maths); a column taller than the board shrinks as a whole, down to 80%. The renderer and the
// browser preview run the same code on the same fonts, so the result is the same. check reports what still overflows.
// Sparse boards grow instead (see below).
function fit(root = document) {
  const wide = (b) => Math.max(b.scrollWidth, ...[...b.querySelectorAll('.katex-display, .opts, .tbl')].map((c) => c.scrollWidth)) > b.clientWidth + 2;
  for (const b of root.querySelectorAll('.blk')) {
    const floor = b.classList.contains('rev-wipe') ? 0.6 : 0.7; // display maths stays readable smaller than text
    for (let s = 0.95; s >= floor - 1e-9 && wide(b); s -= 0.05) b.style.fontSize = `${s.toFixed(2)}em`;
  }
  for (const c of root.querySelectorAll('.scene .col, .col')) {
    const base = parseFloat(getComputedStyle(c).fontSize);
    for (let s = 0.95; s >= 0.8 - 1e-9 && c.scrollHeight > c.clientHeight + 2; s -= 0.05) c.style.fontSize = `${(base * s).toFixed(1)}px`;
    // A sparse board (two or three short items, common in the shorter explanation types) grows, up to 30%, while
    // its column stays within 70% of the board's height and nothing gets too wide.
    if (c.style.fontSize) continue;
    // scrollHeight never drops below the column's own height, so measure where its content actually ends.
    const used = () => (c.lastElementChild ? c.lastElementChild.getBoundingClientRect().bottom - c.firstElementChild.getBoundingClientRect().top : 0);
    // ...and an answer option that breaks onto two lines ("86.6523 / amu") is not allowed either.
    const wraps = () => [...c.querySelectorAll('.opt > span:last-child')].some((e) => e.offsetHeight > parseFloat(getComputedStyle(e).lineHeight) * 1.5);
    const fits = () => used() <= c.clientHeight * 0.7 && ![...c.querySelectorAll('.blk')].some(wide) && !wraps();
    let s = 1;
    while (s < 1.3 - 1e-9) {
      c.style.fontSize = `${(base * (s + 0.05)).toFixed(1)}px`;
      if (!fits()) break;
      s += 0.05;
    }
    c.style.fontSize = s > 1 ? `${(base * s).toFixed(1)}px` : '';
  }
}

window.ready = (async () => {
  await document.fonts.ready;
  fit();
  for (const b of blocks) if (b.rev === 'mol') b.render = molecule(b.el.querySelector('.mol'), b.t0);
})();

const EPS = 1e-6;
let rev = 0; // bumped whenever boards are added, inserted or taken out: the app rereads the boards then
const byT0 = (x, y) => x.t0 - y.t0;
/** Puts a segment's board into the page at lesson time `at`: its HTML, its timeline shifted by `at`, its audio. */
async function place(seg, at) {
  await window.ready;
  const shifted = (list, keys) => list.map((x) => ({ ...x, ...Object.fromEntries(keys.map((k) => [k, x[k] + at])) }));
  const tl = { scenes: shifted(seg.tl.scenes, ['t0', 't1']), blocks: shifted(seg.tl.blocks, ['t0', 't1']), ops: shifted(seg.tl.ops, ['t']) };
  TL.scenes.push(...tl.scenes); TL.blocks.push(...tl.blocks); TL.ops.push(...tl.ops);
  TL.subs.push(...shifted(seg.tl.subs, ['t0', 't1']));
  TL.pauses.push(...shifted(seg.tl.pauses, ['t0', 't1']));
  // Lay the board out while it is in the page but transparent, then hand it to seek().
  const tmp = document.createElement('div');
  tmp.innerHTML = seg.html;
  const section = tmp.firstElementChild;
  section.style.opacity = 0;
  document.querySelector('main').append(section);
  fit(section);
  register(tl);
  for (const b of blocks) if (b.rev === 'mol' && !b.render) b.render = molecule(b.el.querySelector('.mol'), b.t0);
  segs.push({ t0: at, dur: seg.dur, audio: seg.audio, aoff: 0, k: seg.k });
  rev++;
  for (const list of [segs, TL.scenes, scenes, TL.subs, TL.pauses]) list.sort(byT0); // seek() reads scenes in order
}
/** Makes T a segment boundary, splitting the segment that spans it. */
function splitAt(T) {
  const i = segs.findIndex((x) => T > x.t0 + EPS && T < x.t0 + x.dur - EPS);
  if (i < 0) return;
  const x = segs[i], a = T - x.t0;
  segs.splice(i, 1, { ...x, dur: a }, { ...x, t0: T, dur: x.dur - a, aoff: x.aoff + a });
}
/** Moves everything from time T on by d seconds. */
function shift(T, d) {
  for (const list of [TL.scenes, scenes, TL.blocks, blocks, TL.subs, TL.pauses]) for (const x of list) if (x.t0 >= T - EPS) { x.t0 += d; x.t1 += d; }
  for (const o of TL.ops) if (o.t >= T - EPS) o.t += d;
  for (const x of segs) if (x.t0 >= T - EPS) x.t0 += d;
  TL.dur += d;
}
/** Appends a board of a lesson that is still being written: its HTML, its timeline (from 0) and its audio. */
window.addSegment = async (seg) => {
  const at = TL.dur;
  TL.dur += seg.dur;
  await place(seg, at);
  window.seek(Math.min(lastT, TL.dur));
};
/** Puts a board in at time T (a board the student asked for); everything after it moves on. */
window.insertSegment = async (seg, T) => {
  splitAt(T);
  shift(T, seg.dur);
  await place(seg, T);
};
/** Takes the stretch [t0, t1) out of the lesson (a board replaced by a slower version); everything after moves up. */
window.cutRange = (t0, t1) => {
  splitAt(t0); splitAt(t1);
  const within = (t) => t >= t0 - EPS && t < t1 - EPS;
  for (const sc of scenes) if (within(sc.t0)) sc.el.style.display = 'none';
  for (const list of [TL.scenes, scenes, TL.blocks, blocks, TL.subs, TL.pauses, segs]) list.splice(0, list.length, ...list.filter((x) => !within(x.t0)));
  TL.ops.splice(0, TL.ops.length, ...TL.ops.filter((o) => !within(o.t)));
  shift(t1, t0 - t1);
  rev++;
};

let lastT = 0;
window.seek = (t) => {
  lastT = t;
  scenes.forEach((s, i) => {
    const next = scenes[i + 1];
    const o = (i ? ease(clamp((t - s.t0 - 0.05) / 0.3)) : 1) * (next ? 1 - ease(clamp((t - next.t0) / 0.25)) : 1);
    s.el.style.opacity = o;
    s.el.style.visibility = o > 0 ? 'visible' : 'hidden';
    s.visible = o > 0;
  });
  for (const b of blocks) {
    const p = clamp((t - b.t0) / (b.t1 - b.t0));
    b.el.style.visibility = t >= b.t0 ? 'visible' : 'hidden';
    if (b.units && b.rev !== 'draw') {
      const n = b.units.length, span = b.t1 - b.t0, fade = b.rev === 'rows' ? ROW_FADE : WORD_FADE;
      b.units.forEach((u, i) => { u.style.opacity = ease(clamp((t - b.t0 - (i / n) * span) / fade)); });
    } else if (b.rev === 'draw') {
      const n = b.units.length;
      b.units.forEach((u, i) => setUnit(u, clamp(p * n - i)));
    } else if (b.rev === 'wipe') {
      b.el.style.clipPath = `inset(-30px ${(1 - ease(p)) * 100}% -30px -30px)`;
    } else {
      b.el.style.opacity = ease(p);
      b.el.style.transform = `translateY(${(1 - ease(p)) * 14}px)`;
    }
  }
  for (const us of later.values()) us.forEach((u) => setUnit(u, 0));
  for (const el of opTargets.values()) el.classList.remove('hl', 'struck', 'picked', 'dimmed');
  for (const o of TL.ops) {
    if (t < o.t) continue;
    const el = opTargets.get(o.id), q = clamp((t - o.t) / o.dur);
    // hold: Infinity arrives as null through JSON; a missing hold means the default 3 s.
    const hold = o.op === 'hl' && o.hold !== null ? (o.hold ?? 3) : Infinity;
    el.style.setProperty('--p', ease(q) * (1 - ease(clamp((t - o.t - hold) / 0.5))));
    if (o.op === 'show') { const us = later.get(o.id); us.forEach((u, i) => setUnit(u, clamp(q * us.length - i))); }
    else el.classList.add({ hl: 'hl', strike: 'struck', pick: 'picked', dim: 'dimmed' }[o.op]);
  }
  for (const b of blocks) if (b.render && t >= b.t0 && scenes.find((s) => s.el.contains(b.el)).visible) b.render(t);
  const hold = TL.pauses.find((x) => t >= x.t0 && t < x.t1);
  pauseEl.style.visibility = hold ? 'visible' : 'hidden';
  if (hold) pauseEl.querySelector('i').style.width = `${100 * (1 - (t - hold.t0) / (hold.t1 - hold.t0))}%`;
  const s = TL.subs.find((x) => t >= x.t0 && t < x.t1);
  sub.textContent = s ? s.text : '';
  sub.parentElement.style.visibility = s ? 'visible' : 'hidden';
  bar.style.width = `${(100 * t) / Math.max(TL.dur, 1e-6)}%`;
};

// Frames the renderer must capture: every frame while something moves, one frame wherever something changes
// instantly. Between those the picture is still, and the encoder just holds the last frame.
window.keyFrames = (fps) => {
  const F = new Set([0]);
  const span = (a, b) => { for (let f = Math.floor(a * fps); f <= Math.ceil(b * fps); f++) F.add(f); };
  for (const [i, s] of scenes.entries()) if (i) span(s.t0, s.t0 + 0.4);
  for (const b of blocks) {
    if (b.units && b.rev !== 'draw') {
      const n = b.units.length, fade = b.rev === 'rows' ? ROW_FADE : WORD_FADE;
      b.units.forEach((_, i) => { const a = b.t0 + (i / n) * (b.t1 - b.t0); span(a, a + fade); });
    } else span(b.t0, b.t1);
    if (b.rev === 'mol') span(b.t0, scenes.find((s) => s.el.contains(b.el)).t1);
  }
  for (const o of TL.ops) { span(o.t, o.t + o.dur); if (o.op === 'hl' && o.hold !== null) { const h = o.t + (o.hold ?? 3); span(h, h + 0.5); } }
  for (const s of TL.subs) { F.add(Math.ceil(s.t0 * fps)); F.add(Math.ceil(s.t1 * fps)); }
  for (const p of TL.pauses) span(p.t0, p.t1);
  const last = Math.floor(TL.dur * fps);
  return [...F].filter((f) => f >= 0 && f <= last).sort((a, b) => a - b);
};

// Played in a browser (the web app, or preview): the narration drives the board. window.player is the control
// surface the app's player uses (same origin); clicks and arrow keys work when the page is opened on its own.
// Pause-and-try moments are real pauses here: the narration stops at the hold and waits until the student presses
// play (a video can only hold for a fixed number of seconds).
if (!navigator.webdriver) {
  await window.ready;
  const audio = new Audio(); // Safari grants playback permission to the element, not each new source.
  audio.preload = 'auto';
  let src, playRequest = 0;
  const loadAudio = () => {
    const nextSrc = segs[cur]?.audio;
    if (nextSrc && src !== nextSrc) audio.src = src = nextSrc;
  };
  let cur = 0, rate = 1, playing = false;
  let stalled = false; // at the end of the boards that are ready, waiting for the next one
  let waiting = null; // the pause-and-try hold the student has not finished yet
  let done = !window.LIVE, failed = false;
  const now = () => (segs.length ? segs[cur].t0 + Math.max(0, Math.min(audio.currentTime - segs[cur].aoff, segs[cur].dur)) : 0);
  const segAt = (t) => Math.max(0, segs.findLastIndex((x) => t >= x.t0 - 1e-6));
  const badge = pauseEl.querySelector('span');
  const listeners = new Set();
  const state = () => {
    const t = Math.min(now(), TL.dur);
    return { t, dur: TL.dur, playing, rate, waiting: !!waiting, building: !done, stalled, failed, rev,
      ended: done && !playing && t >= TL.dur - 0.1, said: TL.subs.find((x) => t >= x.t0 && t < x.t1)?.text || '' };
  };
  const emit = () => { const s = state(); listeners.forEach((f) => f(s)); };
  ['play', 'pause', 'ratechange', 'seeked', 'timeupdate'].forEach((ev) => audio.addEventListener(ev, emit));
  audio.addEventListener('ended', () => { if (audio.ended && playing && !stalled) next(); });
  const stopWaiting = () => { waiting = null; if (badge) badge.textContent = 'Pause and try'; document.body.classList.remove('waiting'); };
  /** Moves playback to lesson time t in segment i. */
  function go(i, t, play) {
    const request = ++playRequest;
    cur = i;
    loadAudio();
    audio.playbackRate = rate;
    audio.currentTime = segs[i].aoff + Math.max(0, t - segs[i].t0);
    if (play) audio.play().catch(() => { if (request === playRequest) { playing = false; emit(); } });
  }
  // The end of a segment: the next board if it is ready, otherwise wait for it.
  function next() {
    if (segs[cur + 1]) go(cur + 1, segs[cur + 1].t0, playing);
    else if (!done) stalled = true;
    else playing = false;
    emit();
  }
  const player = window.player = {
    autoPause: true,
    play() {
      // A lesson being written may be asked to play before its first board has come: it plays when the board does.
      if (!segs.length) { if (!done) { playing = stalled = true; emit(); } return; }
      playing = true;
      if (waiting) { const t1 = waiting.t1; stopWaiting(); go(segAt(t1), t1, true); } // done thinking: skip the rest of the hold
      else if (done && now() >= TL.dur - 0.1) go(0, 0, true); // from the start again
      else if (!stalled) go(cur, now(), true); // through go(): a shared audio file may be at another stretch
      emit();
    },
    pause() { playing = false; playRequest++; audio.pause(); emit(); },
    toggle() { return playing ? player.pause() : player.play(); },
    seek(t) {
      if (!segs.length) return;
      stopWaiting();
      stalled = false;
      t = Math.max(0, Math.min(TL.dur - 0.05, t));
      go(segAt(t), t, playing);
      window.seek(t);
      emit();
    },
    setRate(r) { rate = r; audio.playbackRate = r; emit(); },
    setSubtitles(on) { document.getElementById('sub').style.display = on ? '' : 'none'; },
    boards: () => TL.scenes.map((s) => ({ id: s.id, t: s.t0, title: document.querySelector(`#${s.id} .scene-title`)?.textContent || s.id })),
    /** Puts a board in after the board `afterId` (replace: in its place); playback keeps its place in the lesson. */
    async change(seg, afterId, { replace = false } = {}) {
      const sc = TL.scenes.find((x) => x.id === afterId);
      if (!sc) return false;
      const was = playing, t = now(), [a, b] = [sc.t0, sc.t1];
      player.pause();
      if (replace) window.cutRange(a, b);
      await window.insertSegment(seg, replace ? a : b);
      // The same moment of the lesson; inside the changed board, the new board, just after it has faded in.
      const back = t < a ? t : t >= b ? t + seg.dur - (replace ? b - a : 0) : a + 0.4;
      go(segAt(back), back, false);
      window.seek(back);
      if (was) player.play();
      emit();
      return true;
    },
    on(f) { listeners.add(f); f(state()); return () => listeners.delete(f); },
    state,
  };
  document.body.addEventListener('click', () => player.toggle());
  document.addEventListener('keydown', (e) => {
    if (e.key === ' ') { e.preventDefault(); player.toggle(); }
    if (e.key === 'ArrowRight') player.seek(now() + 5);
    if (e.key === 'ArrowLeft') player.seek(now() - 5);
  });
  // A lesson being written: its boards come as they are ready, over a stream (the app's live.events: each board the
  // moment it is published, from the first one this page lacks). Where there is no stream (a page served by another
  // server, a proxy that holds it back), the feed (live.json) is fetched every 1.5 s instead, until it is finished.
  if (window.LIVE) {
    let work = Promise.resolve(), polling = false;
    // Boards are put in one at a time, in order, whichever way they came.
    const take = (feed) => (work = work.then(async () => {
      const had = segs.length;
      let incoming = feed.segments;
      if (!incoming && typeof feed.built === 'number' && feed.built > segs.length) {
        const base = window.LIVE.src.replace(/[^/]*$/, '');
        incoming = [];
        for (let k = segs.length; k < feed.built; k++) {
          const r = await fetch(`${base}seg/${k}.json`, { cache: 'no-store' });
          if (r.ok) incoming.push(await r.json()); else break;
        }
      }
      for (const seg of incoming || []) if (seg.k === segs.length) await window.addSegment(seg);
      loadAudio();
      if (feed.status === 'failed') { done = true; failed = true; }
      if (feed.status === 'done' && segs.length >= feed.total) done = true;
      if (stalled && !had && segs.length) { stalled = false; go(0, 0, playing); } // the first board, asked to play already
      else if (stalled && (segs[cur + 1] || done)) { stalled = false; next(); }
      emit();
    }));
    const poll = async () => {
      polling = true;
      try {
        const r = await fetch(`${window.LIVE.src}?from=${segs.length}`, { cache: 'no-store' });
        if (r.ok) await take(await r.json());
      } catch { /* the next poll tries again */ }
      if (!done) setTimeout(poll, 1500);
    };
    const stream = () => {
      const es = new EventSource(`${window.LIVE.src.replace(/\.json$/, '.events')}?from=${segs.length}`);
      let alive = 0, errors = 0, worked = false;
      const fallBack = () => { clearTimeout(alive); es.close(); if (!done && !polling) poll(); };
      const seen = (msg = true) => { worked ||= msg; errors = 0; clearTimeout(alive); alive = setTimeout(fallBack, 45e3); }; // pinged every 20 s
      seen(false);
      es.addEventListener('segment', (m) => { seen(); take({ segments: [JSON.parse(m.data)] }); });
      es.addEventListener('status', (m) => {
        seen();
        const s = JSON.parse(m.data);
        take(s);
        if (s.status !== 'building') { clearTimeout(alive); es.close(); } // finished: the server ends the stream too
      });
      es.addEventListener('ping', () => seen());
      // A stream refused (no such route), failing before it ever worked, or failing again and again gives way to
      // polling; one that dropped reconnects by itself, saying which board it got last.
      es.onerror = () => { if (es.readyState === EventSource.CLOSED || !worked || ++errors >= 3) fallBack(); };
    };
    if (typeof EventSource === 'function') stream(); else poll();
  }
  const loop = () => {
    const t = now();
    if (player.autoPause && playing && !waiting && !stalled) {
      const hold = TL.pauses.find((p) => t >= p.t0 && t < p.t0 + 0.4);
      if (hold) {
        audio.pause();
        audio.currentTime = segs[cur].aoff + hold.t0 - segs[cur].t0;
        playing = false;
        waiting = hold;
        if (badge) badge.textContent = 'Pause and try · press play when ready';
        document.body.classList.add('waiting');
        emit();
      }
    }
    // A stretch of a shared audio file ends inside the file: move on at the timeline's end.
    if (playing && !stalled && segs[cur + 1] && t >= segs[cur].t0 + segs[cur].dur - 0.02) next();
    if (segs.length) window.seek(waiting ? waiting.t0 + 0.01 : t);
    requestAnimationFrame(loop);
  };
  loadAudio();
  loop();
}
