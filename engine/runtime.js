// three.js (~140 KB compressed) loads only for lessons that show a 3D molecule.
let THREE = null;
const hasMol = (list) => list.some((b) => b.rev === 'mol');
const loadThree = async () => { THREE ||= await import('three'); };

const clamp = (x) => Math.max(0, Math.min(1, x));
const ease = (x) => x * x * (3 - 2 * x);
const $ = (id) => document.getElementById(id);
const GEOM = 'path,line,polyline,polygon,circle,ellipse,rect';
const WORD_FADE = 0.12, ROW_FADE = 0.25, EPS = 1e-6;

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
    u.shapes.forEach((s, i) => { s.style.strokeDashoffset = `${(u.lens[i] + 1) * (1 - q)}`; s.style.fillOpacity = clamp((q - 0.6) / 0.4); });
  } else u.el.style.opacity = ease(q);
}
const units = (root) => [...root.querySelectorAll('.d, .f')]
  .filter((e) => { const l = e.closest('.later'); return (!l || l === root) && !e.parentElement.closest('.d, .f'); }).map(unit);

const ELEMENT = { H: ['#f4f4f4', 0.3], C: ['#5b6170', 0.42], N: ['#4a6cf7', 0.42], O: ['#ff4b3a', 0.42],
  F: ['#9be36b', 0.4], Cl: ['#3fdc5a', 0.5], Br: ['#b5452a', 0.52], I: ['#9b4dca', 0.55], S: ['#f5d132', 0.5],
  P: ['#ff9a2e', 0.5], Xe: ['#45b6c9', 0.58], B: ['#ffb59e', 0.42] };

function label(text) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  g.font = '700 64px Inter'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineWidth = 10; g.strokeStyle = 'rgba(10,14,25,.85)'; g.strokeText(text, 64, 68);
  g.fillStyle = '#fff'; g.fillText(text, 64, 68);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
  s.scale.set(0.7, 0.7, 1); s.renderOrder = 10;
  return s;
}

function molecule(el, t0) {
  const spec = JSON.parse(el.dataset.spec), w = el.clientWidth, h = el.clientHeight;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1.5); renderer.setSize(w, h); el.appendChild(renderer.domElement);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(32, w / h, 0.1, 100);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x334466, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2); sun.position.set(3, 4, 6); scene.add(sun);
  const mol = new THREE.Group(), P = spec.atoms.map((a) => new THREE.Vector3(...a.p));
  spec.atoms.forEach((a, i) => {
    const [color, r] = ELEMENT[a.el] || ['#ff7ad9', 0.45];
    const m = new THREE.Mesh(new THREE.SphereGeometry(r, 48, 32), new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.05 }));
    m.position.copy(P[i]); mol.add(m);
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
  const lobeMat = new THREE.MeshStandardMaterial({ color: '#c3a0ff', emissive: '#4a2a99', transparent: true, opacity: 0.55, roughness: 0.6, depthWrite: false });
  const dotMat = new THREE.MeshStandardMaterial({ color: '#efe4ff', emissive: '#6b3fd1' });
  for (const lp of spec.lonePairs || []) {
    const dir = new THREE.Vector3(...lp.dir).normalize(), lobe = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 24), lobeMat);
    lobe.scale.set(0.42, 0.68, 0.42); lobe.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    lobe.position.copy(P[lp.on]).add(dir.clone().multiplyScalar(1.0)); mol.add(lobe);
    const side = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0.3, 1, 0.2)).normalize().multiplyScalar(0.11);
    for (const s of [1, -1]) {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.06, 16, 12), dotMat);
      dot.position.copy(lobe.position).add(dir.clone().multiplyScalar(0.12)).add(side.clone().multiplyScalar(s)); mol.add(dot);
    }
  }
  scene.add(mol);
  let radius = 0;
  mol.traverse((o) => { if (o.isMesh) radius = Math.max(radius, o.position.length() + Math.max(...o.scale.toArray()) * (o.geometry.parameters.radius || 0.1)); });
  camera.position.set(0, 0, (radius * 1.1) / Math.sin((16 * Math.PI) / 180));
  const tilt = spec.tilt ?? 0.35, spin = spec.spin ?? 0.45;
  return (t) => {
    const pitch = orbitPitch ? Math.max(-1.45, Math.min(1.45, tilt + orbitPitch)) : tilt;
    mol.rotation.set(pitch, (spec.start ?? 0.5) + spin * Math.max(0, t - t0) + orbitYaw, 0);
    renderer.render(scene, camera);
  };
}

const TL = (window.TL ||= { scenes: [], blocks: [], ops: [], subs: [], pauses: [], dur: 0 });
const segs = TL.audio ? [{ t0: 0, dur: TL.dur, audio: TL.audio, aoff: 0 }] : [];
const FOCUS_ROLES = new Set(['step', 'build', 'example']);
const FOCUS_DIM_EXEMPT = 'svg, .mol, .box.answer, .picked, .struck';
const blocks = [], scenes = [], later = new Map(), opTargets = new Map(), opScenes = new Map();
let activeBlock = null, orbitYaw = 0, orbitPitch = 0, rev = 0, lastT = 0, lastSeekT = NaN, lastRev = -1;

const OP_BIT = { hl: 1, strike: 2, pick: 4, dim: 8 };
const OP_NAMES = [[1, 'hl'], [2, 'struck'], [4, 'picked'], [8, 'dimmed']];

function register(tl) {
  const added = tl.scenes.map((s) => ({ ...s, el: $(s.id), blocks: [], opIds: new Set(), ops: [], _opState: new Map() }));
  scenes.push(...added);
  for (const b of tl.blocks) {
    const el = $(b.id), scene = added.find((s) => s.el?.contains(el)) || scenes.find((s) => s.el?.contains(el));
    const x = { ...b, el, scene, col: el?.parentElement || null, _p: null, _vis: undefined };
    if (b.rev === 'words') x.units = [...el.querySelectorAll('.w')];
    else if (b.rev === 'rows') x.units = [...el.querySelectorAll('.row, .opt')];
    else if (b.rev === 'draw') x.units = units(el);
    if (b.rev === 'wipe') x.focusable = true;
    else if (b.rev === 'words') x.focusable = !!el?.querySelector?.('.txt, .list, .note');
    blocks.push(x);
    if (scene) scene.blocks.push(x);
  }
  for (const o of tl.ops) {
    const el = $(o.id);
    if (!el) throw new Error(`op ${o.op}: no element #${o.id}`);
    if (o.op === 'show') later.set(o.id, el.matches('.d, .f') ? [unit(el)] : units(el));
    let scene = opScenes.get(o.id);
    if (!opTargets.has(o.id)) {
      opTargets.set(o.id, el);
      scene = added.find((s) => s.el?.contains(el)) || scenes.find((s) => s.el?.contains(el));
      if (scene) { opScenes.set(o.id, scene); scene.opIds.add(o.id); }
    }
    if (scene) scene.ops.push(o);
  }
}
if (TL.blocks.length) register(TL);
const sub = document.querySelector('#sub span'), pauseEl = $('pause'), pauseBar = pauseEl.querySelector('i'), bar = $('bar');

function fit(root = document) {
  const wide = (b) => Math.max(b.scrollWidth, ...[...b.querySelectorAll('.katex-display, .opts, .tbl')].map((c) => c.scrollWidth)) > b.clientWidth + 2;
  const maxFit = (lo, hi, test) => {
    let ans = -1;
    while (lo <= hi) { const mid = (lo + hi) >>> 1; if (test(mid)) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ans;
  };
  for (const b of root.querySelectorAll('.blk')) {
    if (!wide(b)) continue;
    const minStep = b.classList.contains('rev-wipe') ? 12 : 14;
    const hit = maxFit(minStep, 19, (k) => { b.style.fontSize = `${(k * 0.05).toFixed(2)}em`; return !wide(b); });
    b.style.fontSize = `${((hit >= 0 ? hit : minStep) * 0.05).toFixed(2)}em`;
  }
  for (const c of root.querySelectorAll('.scene .col, .col')) {
    const base = parseFloat(getComputedStyle(c).fontSize);
    if (c.scrollHeight > c.clientHeight + 2) {
      const hit = maxFit(16, 19, (k) => { c.style.fontSize = `${(base * k * 0.05).toFixed(1)}px`; return c.scrollHeight <= c.clientHeight + 2; });
      c.style.fontSize = `${(base * (hit >= 0 ? hit : 16) * 0.05).toFixed(1)}px`;
      continue;
    }
    if (c.style.fontSize) continue;
    const used = () => (c.lastElementChild ? c.lastElementChild.getBoundingClientRect().bottom - c.firstElementChild.getBoundingClientRect().top : 0);
    const wraps = () => [...c.querySelectorAll('.opt > span:last-child')].some((e) => e.offsetHeight > parseFloat(getComputedStyle(e).lineHeight) * 1.5);
    const fits = () => used() <= c.clientHeight * 0.7 && ![...c.querySelectorAll('.blk')].some(wide) && !wraps();
    const hit = maxFit(21, 26, (k) => { c.style.fontSize = `${(base * k * 0.05).toFixed(1)}px`; return fits(); });
    c.style.fontSize = hit > 20 ? `${(base * hit * 0.05).toFixed(1)}px` : '';
  }
}

window.ready = (async () => {
  await document.fonts.ready;
  fit();
  if (hasMol(blocks)) await loadThree();
  for (const b of blocks) if (b.rev === 'mol') b.render = molecule(b.el.querySelector('.mol'), b.t0);
})();

const byT0 = (x, y) => x.t0 - y.t0;
async function place(seg, at) {
  await window.ready;
  if (hasMol(seg.tl.blocks)) await loadThree();
  const shifted = (list, keys) => list.map((x) => ({ ...x, ...Object.fromEntries(keys.map((k) => [k, x[k] + at])) }));
  const tl = { scenes: shifted(seg.tl.scenes, ['t0', 't1']), blocks: shifted(seg.tl.blocks, ['t0', 't1']), ops: shifted(seg.tl.ops, ['t']) };
  TL.scenes.push(...tl.scenes); TL.blocks.push(...tl.blocks); TL.ops.push(...tl.ops);
  TL.subs.push(...shifted(seg.tl.subs, ['t0', 't1'])); TL.pauses.push(...shifted(seg.tl.pauses, ['t0', 't1']));
  const tmp = document.createElement('div'); tmp.innerHTML = seg.html;
  const section = tmp.firstElementChild; section.style.opacity = 0;
  document.querySelector('main').append(section);
  fit(section); register(tl);
  for (const b of blocks) if (b.rev === 'mol' && !b.render) b.render = molecule(b.el.querySelector('.mol'), b.t0);
  segs.push({ t0: at, dur: seg.dur, audio: seg.audio, aoff: 0, k: seg.k });
  rev++;
  for (const list of [segs, TL.scenes, scenes, TL.subs, TL.pauses]) list.sort(byT0);
}
function splitAt(T) {
  const i = segs.findIndex((x) => T > x.t0 + EPS && T < x.t0 + x.dur - EPS);
  if (i < 0) return;
  const x = segs[i], a = T - x.t0;
  segs.splice(i, 1, { ...x, dur: a }, { ...x, t0: T, dur: x.dur - a, aoff: x.aoff + a });
}
function shift(T, d) {
  for (const list of [TL.scenes, scenes, TL.blocks, blocks, TL.subs, TL.pauses]) for (const x of list) if (x.t0 >= T - EPS) { x.t0 += d; x.t1 += d; }
  for (const o of TL.ops) if (o.t >= T - EPS) o.t += d;
  for (const x of segs) if (x.t0 >= T - EPS) x.t0 += d;
  TL.dur += d;
}
window.addSegment = async (seg) => { const at = TL.dur; TL.dur += seg.dur; await place(seg, at); window.seek(Math.min(lastT, TL.dur)); };
window.insertSegment = async (seg, T) => { splitAt(T); shift(T, seg.dur); await place(seg, T); };
window.cutRange = (t0, t1) => {
  splitAt(t0); splitAt(t1);
  const within = (t) => t >= t0 - EPS && t < t1 - EPS;
  for (const sc of scenes) {
    if (within(sc.t0)) {
      sc.el.style.display = 'none';
      for (const id of sc.opIds) opScenes.delete(id);
    } else {
      sc.ops = sc.ops.filter((o) => !within(o.t));
      sc._opState.clear();
    }
  }
  for (const list of [TL.scenes, scenes, TL.blocks, blocks, TL.subs, TL.pauses, segs]) list.splice(0, list.length, ...list.filter((x) => !within(x.t0)));
  TL.ops.splice(0, TL.ops.length, ...TL.ops.filter((o) => !within(o.t)));
  shift(t1, t0 - t1); activeBlock = null; rev++;
};

function findSpan(list, t) {
  let lo = 0, hi = list.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1, x = list[mid];
    if (t < x.t0) hi = mid - 1;
    else if (t >= x.t1) lo = mid + 1;
    else return x;
  }
  return null;
}

function resetSceneOps(s) {
  for (const id of s.opIds) {
    const el = opTargets.get(id);
    el?.classList?.remove('hl', 'struck', 'picked', 'dimmed');
    el?.style?.setProperty?.('--p', 0);
    const us = later.get(id);
    if (us) us.forEach((u) => setUnit(u, 0));
  }
  s._opState.clear();
}
function resetScene(s) {
  resetSceneOps(s);
  for (const b of s.blocks) { b._p = null; b._vis = undefined; b._dimmed = false; b.el?.classList?.remove('dim-soft'); }
}
function applySceneOps(s, t, hlBlocks) {
  if (!s.ops.length) return;
  const next = new Map();
  for (const o of s.ops) {
    if (t < o.t) continue;
    const q = clamp((t - o.t) / o.dur), hold = o.op === 'hl' && o.hold !== null ? (o.hold ?? 3) : Infinity;
    let st = next.get(o.id);
    if (!st) { st = { mask: 0, p: 0, showQ: -1 }; next.set(o.id, st); }
    st.p = ease(q) * (1 - ease(clamp((t - o.t - hold) / 0.5)));
    if (o.op === 'show') st.showQ = q;
    else st.mask |= OP_BIT[o.op];
    if (o.op === 'hl' && t - o.t < hold + 0.5) {
      const el = opTargets.get(o.id);
      if (el) hlBlocks.add(el.closest?.('.blk') || el);
    }
  }
  for (const [id, prev] of s._opState) {
    if (next.has(id)) continue;
    const el = opTargets.get(id);
    for (const [bit, name] of OP_NAMES) if (prev.mask & bit) el?.classList?.remove(name);
    if (prev.p !== 0) el?.style?.setProperty?.('--p', 0);
    if (prev.showQ >= 0) { const us = later.get(id); if (us) us.forEach((u) => setUnit(u, 0)); }
    s._opState.delete(id);
  }
  for (const [id, cur] of next) {
    const prev = s._opState.get(id);
    if (prev && prev.mask === cur.mask && prev.p === cur.p && prev.showQ === cur.showQ) continue;
    const el = opTargets.get(id), pm = prev ? prev.mask : 0;
    for (const [bit, name] of OP_NAMES) {
      if ((pm & bit) !== (cur.mask & bit)) el?.classList?.[cur.mask & bit ? 'add' : 'remove'](name);
    }
    if (!prev || prev.p !== cur.p) el?.style?.setProperty?.('--p', cur.p);
    if (cur.showQ >= 0) {
      if (!prev || prev.showQ !== cur.showQ) {
        const us = later.get(id);
        if (us) us.forEach((u, i) => setUnit(u, clamp(cur.showQ * us.length - i)));
      }
    } else if (prev && prev.showQ >= 0) {
      const us = later.get(id);
      if (us) us.forEach((u) => setUnit(u, 0));
    }
    s._opState.set(id, cur);
  }
}
const canSoftDim = (b, hlBlocks) => b.focusable && !hlBlocks.has(b.el)
  && !b.el.classList?.contains('picked') && !b.el.classList?.contains('struck')
  && !b.el.classList?.contains('dimmed') && !b.el.querySelector?.(FOCUS_DIM_EXEMPT);

function updateFocusDim(s, t, hlBlocks) {
  if (!FOCUS_ROLES.has(s.role) || navigator.webdriver || document.body.classList?.contains?.('no-focus-dim')) {
    for (const b of s.blocks) if (b._dimmed) { b.el?.classList?.remove('dim-soft'); b._dimmed = false; }
    return;
  }
  const latestByCol = new Map();
  for (const b of s.blocks) {
    if (!b.focusable || t < b.t0) continue;
    const prev = latestByCol.get(b.col);
    if (!prev || b.t0 >= prev.t0) latestByCol.set(b.col, b);
  }
  for (const b of s.blocks) {
    const latest = latestByCol.get(b.col);
    const dimIt = !!(latest && latest !== b && t >= b.t0 && canSoftDim(b, hlBlocks));
    if (b._dimmed !== dimIt) { b.el?.classList?.toggle?.('dim-soft', dimIt); b._dimmed = dimIt; }
  }
}

window.seek = (t) => {
  lastT = t; lastSeekT = t; lastRev = rev;
  const visible = [];
  scenes.forEach((s, i) => {
    const next = scenes[i + 1], was = s.visible;
    const o = (i ? ease(clamp((t - s.t0 - 0.05) / 0.3)) : 1) * (next ? 1 - ease(clamp((t - next.t0) / 0.25)) : 1);
    s.el.style.opacity = o; s.el.style.visibility = o > 0 ? 'visible' : 'hidden'; s.visible = o > 0;
    if (s.visible) visible.push(s);
    else if (was) resetScene(s);
  });
  const hlBlocks = new Set();
  for (const s of visible) {
    for (const b of s.blocks) {
      const isUnitFade = b.units && b.rev !== 'draw';
      const fade = isUnitFade ? (b.rev === 'rows' ? ROW_FADE : WORD_FADE) : 0;
      const p = clamp((t - b.t0) / (b.t1 - b.t0)), vis = t >= b.t0 ? 'visible' : 'hidden';
      const pk = isUnitFade ? (t < b.t0 ? -1 : t >= b.t1 + fade ? 2 : t) : p;
      if (b._vis !== vis) { b.el.style.visibility = vis; b._vis = vis; }
      if (b._p === pk) continue;
      b._p = pk;
      if (isUnitFade) {
        const n = b.units.length, span = b.t1 - b.t0;
        b.units.forEach((u, i) => { u.style.opacity = ease(clamp((t - b.t0 - (i / n) * span) / fade)); });
      } else if (b.rev === 'draw') b.units.forEach((u, i) => setUnit(u, clamp(p * b.units.length - i)));
      else if (b.rev === 'wipe') b.el.style.clipPath = `inset(-30px ${(1 - ease(p)) * 100}% -30px -30px)`;
      else { b.el.style.opacity = ease(p); b.el.style.transform = `translateY(${(1 - ease(p)) * 14}px)`; }
    }
    applySceneOps(s, t, hlBlocks);
  }
  let topScene = null;
  for (const s of visible) {
    updateFocusDim(s, t, hlBlocks);
    for (const b of s.blocks) if (b.render && t >= b.t0) b.render(t);
    if (t >= s.t0) topScene = s;
  }
  let latest = null;
  for (const b of topScene?.blocks || []) if (t >= b.t0 && (!latest || b.t0 >= latest.t0)) latest = b;
  activeBlock = latest ? latest.id : null;
  const hold = findSpan(TL.pauses, t);
  pauseEl.style.visibility = hold ? 'visible' : 'hidden';
  if (hold) pauseBar.style.width = `${100 * (1 - (t - hold.t0) / (hold.t1 - hold.t0))}%`;
  const s = findSpan(TL.subs, t);
  sub.textContent = s ? s.text : ''; sub.parentElement.style.visibility = s ? 'visible' : 'hidden';
  bar.style.width = `${(100 * t) / Math.max(TL.dur, EPS)}%`;
};

window.keyFrames = (fps) => {
  const F = new Set([0]), span = (a, b) => { for (let f = Math.floor(a * fps); f <= Math.ceil(b * fps); f++) F.add(f); };
  for (const [i, s] of scenes.entries()) if (i) span(s.t0, s.t0 + 0.4);
  for (const b of blocks) {
    if (b.units && b.rev !== 'draw') {
      const n = b.units.length, fade = b.rev === 'rows' ? ROW_FADE : WORD_FADE;
      b.units.forEach((_, i) => { const a = b.t0 + (i / n) * (b.t1 - b.t0); span(a, a + fade); });
    } else span(b.t0, b.t1);
    if (b.rev === 'mol' && b.scene) span(b.t0, b.scene.t1);
  }
  for (const o of TL.ops) { span(o.t, o.t + o.dur); if (o.op === 'hl' && o.hold !== null) { const h = o.t + (o.hold ?? 3); span(h, h + 0.5); } }
  for (const s of TL.subs) { F.add(Math.ceil(s.t0 * fps)); F.add(Math.ceil(s.t1 * fps)); }
  for (const p of TL.pauses) span(p.t0, p.t1);
  const last = Math.floor(TL.dur * fps);
  return [...F].filter((f) => f >= 0 && f <= last).sort((a, b) => a - b);
};

if (!navigator.webdriver) {
  if (window.parent && window.parent !== window) document.body.classList?.add?.('player-embed');
  await window.ready;
  // Safari grants autoplay permission to the element, not each source.
  const audio = new Audio(); audio.preload = 'auto';
  let src, playRequest = 0, cur = 0, rate = 1, playing = false, stalled = false, waiting = null, done = !window.LIVE, failed = false;
  const loadAudio = () => { const nextSrc = segs[cur]?.audio; if (nextSrc && src !== nextSrc) audio.src = src = nextSrc; };
  const now = () => (segs.length ? segs[cur].t0 + Math.max(0, Math.min(audio.currentTime - segs[cur].aoff, segs[cur].dur)) : 0);
  const segAt = (t) => Math.max(0, segs.findLastIndex((x) => t >= x.t0 - EPS));
  const badge = pauseEl.querySelector('span'), listeners = new Set();
  const state = () => {
    const t = Math.min(now(), TL.dur);
    return { t, dur: TL.dur, playing, rate, waiting: waiting ? waiting.role || true : false, building: !done, stalled, failed, rev, activeBlock,
      ended: done && !playing && t >= TL.dur - 0.1, said: TL.subs.find((x) => t >= x.t0 && t < x.t1)?.text || '' };
  };
  const emit = () => { const s = state(); listeners.forEach((f) => f(s)); };
  ['play', 'pause', 'ratechange', 'seeked', 'timeupdate'].forEach((ev) => audio.addEventListener(ev, emit));
  audio.addEventListener('ended', () => { if (audio.ended && playing && !stalled) next(); });
  const stopWaiting = () => { waiting = null; if (badge) badge.textContent = 'Pause and try'; document.body.classList.remove('waiting'); };
  function go(i, t, play) {
    const req = ++playRequest; cur = i; loadAudio();
    audio.playbackRate = rate; audio.currentTime = segs[i].aoff + Math.max(0, t - segs[i].t0);
    if (play) audio.play().catch(() => { if (req === playRequest) { playing = false; emit(); } });
  }
  function next() {
    if (segs[cur + 1]) go(cur + 1, segs[cur + 1].t0, playing);
    else if (!done) stalled = true; else playing = false;
    emit();
  }
  const renderMols = () => { for (const b of blocks) if (b.render && lastT >= b.t0 && b.scene?.visible) b.render(lastT); };
  const player = (window.player = {
    autoPause: true,
    play() {
      if (!segs.length) { if (!done) { playing = stalled = true; emit(); } return; }
      playing = true;
      if (waiting) { const t1 = waiting.t1; stopWaiting(); go(segAt(t1), t1, true); }
      else if (done && now() >= TL.dur - 0.1) go(0, 0, true);
      else if (!stalled) go(cur, now(), true);
      emit();
    },
    pause() { playing = false; playRequest++; audio.pause(); emit(); },
    toggle() { return playing ? player.pause() : player.play(); },
    seek(t) {
      if (!segs.length) return;
      stopWaiting(); stalled = false; t = Math.max(0, Math.min(TL.dur - 0.05, t));
      go(segAt(t), t, playing); window.seek(t); emit();
    },
    setRate(r) { rate = r; audio.playbackRate = r; emit(); },
    setSubtitles(on) { $('sub').style.display = on ? '' : 'none'; },
    setEmbed(on) {
      const cl = document.body.classList;
      if (!cl?.toggle) return;
      const next = !!on;
      if (cl.contains?.('player-embed') === next) return;
      cl.toggle('player-embed', next);
      for (const c of document.querySelectorAll('.scene .col, .col')) c.style.fontSize = '';
      fit();
    },
    orbitMolecule(dx = 0, dy = 0) {
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
      orbitYaw += dx * 0.008;
      orbitPitch = Math.max(-1.4, Math.min(1.4, orbitPitch + dy * 0.008));
      renderMols();
    },
    resetOrbit() { orbitYaw = 0; orbitPitch = 0; renderMols(); },
    boards: () => TL.scenes.map((s) => ({ id: s.id, t: s.t0, title: document.querySelector(`#${s.id} .scene-title`)?.textContent || s.id })),
    async change(seg, afterId, { replace = false } = {}) {
      const sc = TL.scenes.find((x) => x.id === afterId);
      if (!sc) return false;
      const was = playing, t = now(), [a, b] = [sc.t0, sc.t1];
      player.pause();
      if (replace) window.cutRange(a, b);
      await window.insertSegment(seg, replace ? a : b);
      const back = t < a ? t : t >= b ? t + seg.dur - (replace ? b - a : 0) : a + 0.4;
      go(segAt(back), back, false); window.seek(back);
      if (was) player.play(); emit();
      return true;
    },
    on(f) { listeners.add(f); f(state()); return () => listeners.delete(f); },
    state,
  });
  document.body.addEventListener('click', () => player.toggle());
  document.addEventListener('keydown', (e) => {
    if (e.key === ' ') { e.preventDefault(); player.toggle(); }
    if (e.key === 'ArrowRight') player.seek(now() + 5);
    if (e.key === 'ArrowLeft') player.seek(now() - 5);
  });
  if (window.LIVE) {
    let work = Promise.resolve(), polling = false;
    const take = (feed) => (work = work.then(async () => {
      const had = segs.length;
      let incoming = feed.segments;
      if (!incoming && typeof feed.built === 'number' && feed.built > segs.length) {
        const base = window.LIVE.src.replace(/[^/]*$/, ''); incoming = [];
        for (let k = segs.length; k < feed.built; k++) { const r = await fetch(`${base}seg/${k}.json`, { cache: 'no-store' }); if (r.ok) incoming.push(await r.json()); else break; }
      }
      for (const seg of incoming || []) if (seg.k === segs.length) await window.addSegment(seg);
      loadAudio();
      if (feed.status === 'failed') { done = true; failed = true; }
      if (feed.status === 'done' && segs.length >= feed.total) done = true;
      if (stalled && !had && segs.length) { stalled = false; go(0, 0, playing); }
      else if (stalled && (segs[cur + 1] || done)) { stalled = false; next(); }
      emit();
    }));
    const poll = async () => {
      polling = true;
      try { const r = await fetch(`${window.LIVE.src}?from=${segs.length}`, { cache: 'no-store' }); if (r.ok) await take(await r.json()); } catch {}
      if (!done) setTimeout(poll, 1500);
    };
    const stream = () => {
      const es = new EventSource(`${window.LIVE.src.replace(/\.json$/, '.events')}?from=${segs.length}`);
      let alive = 0, errors = 0, worked = false;
      const fallBack = () => { clearTimeout(alive); es.close(); if (!done && !polling) poll(); };
      const seen = (msg = true) => { worked ||= msg; errors = 0; clearTimeout(alive); alive = setTimeout(fallBack, 45e3); };
      seen(false);
      es.addEventListener('segment', (m) => { seen(); take({ segments: [JSON.parse(m.data)] }); });
      es.addEventListener('status', (m) => { seen(); const s = JSON.parse(m.data); take(s); if (s.status !== 'building') { clearTimeout(alive); es.close(); } });
      es.addEventListener('ping', () => seen());
      es.onerror = () => { if (es.readyState === EventSource.CLOSED || !worked || ++errors >= 3) fallBack(); };
    };
    if (typeof EventSource === 'function') stream(); else poll();
  }
  const loop = () => {
    const t = now();
    if (player.autoPause && playing && !waiting && !stalled) {
      const hold = TL.pauses.find((p) => t >= p.t0 && t < p.t0 + 0.4);
      if (hold) {
        audio.pause(); audio.currentTime = segs[cur].aoff + hold.t0 - segs[cur].t0;
        playing = false; waiting = hold;
        if (badge) badge.textContent = 'Pause and try · press play when ready';
        document.body.classList.add('waiting'); emit();
      }
    }
    if (playing && !stalled && segs[cur + 1] && t >= segs[cur].t0 + segs[cur].dur - 0.02) next();
    const nextT = waiting ? waiting.t0 + 0.01 : t;
    if (segs.length && (playing || nextT !== lastSeekT || rev !== lastRev)) window.seek(nextT);
    requestAnimationFrame(loop);
  };
  loadAudio();
  loop();
}
