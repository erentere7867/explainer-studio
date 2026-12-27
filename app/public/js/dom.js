// DOM helpers: h() builds elements safely (no untrusted HTML), svg()/icon()/scribble() draw fixed SVGs.
import { setMath } from './katex.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
export function svg(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) el.setAttribute(k, String(v));
  return el;
}

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  if (tag === 'button' && (!attrs || attrs.type === undefined)) el.setAttribute('type', 'button');
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) sk.startsWith('--') ? el.style.setProperty(sk, sv) : (el.style[sk] = sv);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}

/** One row of a list: what leads it (an icon's name or a mark), its name, a line under it, and what stands at its end. With
 * onclick the row is a button. */
export const item = ({ lead, title, sub, end, onclick, cls = '', ...attrs }) => h(onclick ? 'button' : 'div', { class: `item ${cls}`.trim(), onclick, ...attrs },
  typeof lead === 'string' ? icon(lead) : lead, h('span', { class: 'what' }, h('b', {}, title), sub ? h('small', {}, sub) : null), typeof end === 'string' ? h('span', { class: 'end tabular' }, end) : end);

export const fill = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Plays an element's entrance once: the class starts it and goes when it is over, so a later redraw does not play it again. */
export function enter(el, cls = 'enter') {
  clearTimeout(el.entering);
  el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls);
  el.entering = setTimeout(() => el.classList.remove(cls), 1400);
}
export const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
export const autoGrow = (ta, max) => { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight, max)}px`; };
export const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const skel = (px) => h('div', { class: 'skeleton', style: { height: `${px}px`, borderRadius: 'var(--r-md)' } });

export async function scaleImageToCanvas(file, maxSide = 1600, { fillBg = null } = {}) {
  const srcUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not read this image.')); i.src = srcUrl; });
    const natW = img.naturalWidth || img.width, natH = img.naturalHeight || img.height;
    if (!natW || !natH) return null;
    const scale = Math.min(1, maxSide / Math.max(natW, natH));
    const w = Math.max(1, Math.round(natW * scale)), hh = Math.max(1, Math.round(natH * scale));
    const canvas = h('canvas', { width: w, height: hh }), ctx = canvas.getContext('2d');
    if (fillBg) { ctx.fillStyle = fillBg; ctx.fillRect(0, 0, w, hh); }
    ctx.drawImage(img, 0, 0, w, hh);
    return { canvas, scale, w, h: hh };
  } finally { URL.revokeObjectURL(srcUrl); }
}

/** A photo small enough to send with a message, still easy to read: { base64, url }. */
export async function workPhoto(file) {
  const scaled = await scaleImageToCanvas(file, 1400);
  if (!scaled) throw new Error('Could not read this image.');
  for (const q of [0.84, 0.72, 0.58]) {
    const url = scaled.canvas.toDataURL('image/jpeg', q), base64 = url.slice(url.indexOf(',') + 1);
    if (base64.length < 1_050_000) return { base64, url };
  }
  throw new Error('That photo is too large; crop closer to your working.');
}

const P = {
  play: '<path d="M7 4.8v14.4a1 1 0 0 0 1.5.86l12-7.2a1 1 0 0 0 0-1.72l-12-7.2A1 1 0 0 0 7 4.8Z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6" y="4.5" width="4" height="15" rx="1.2" fill="currentColor" stroke="none"/><rect x="14" y="4.5" width="4" height="15" rx="1.2" fill="currentColor" stroke="none"/>',
  back10: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/><text x="12" y="15.5" font-size="7.5" font-weight="700" text-anchor="middle" fill="currentColor" stroke="none">10</text>',
  fwd10: '<path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4v4.5h-4.5"/><text x="12" y="15.5" font-size="7.5" font-weight="700" text-anchor="middle" fill="currentColor" stroke="none">10</text>',
  cc: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10.5 10.2a2.3 2.3 0 1 0 0 3.6M17 10.2a2.3 2.3 0 1 0 0 3.6"/>',
  expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  shrink: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
  library: '<rect x="3" y="4" width="4.5" height="16" rx="1.2"/><rect x="9" y="4" width="4.5" height="16" rx="1.2"/><path d="m15.6 6.3 3.6-1 2.9 11.8-3.6 1z"/>',
  home: '<path d="M4 11.5 12 4.5l8 7"/><path d="M6 10v10h12V10"/><path d="M10 20v-5h4v5"/>',
  notes: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M8.5 12.5h7M8.5 16h5"/>',
  more: '<circle cx="5.5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  edit: '<path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17Z"/><path d="m14 8 3 3"/>',
  trash: '<path d="M4 7h16M10 7V4h4v3M6.5 7l1 13h9l1-13M10 11v6M14 11v6"/>',
  replay: '<path d="M4 12a8 8 0 1 1 2.4 5.7"/><path d="M4 19v-4.5h4.5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>',
  tutor: '<path d="M21 12a8.5 8.5 0 0 1-12.4 7.55L4 21l1.45-4.6A8.5 8.5 0 1 1 21 12Z"/><path d="M8.5 12h.01M12 12h.01M15.5 12h.01" stroke-width="2.6"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M15 4v16"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  upload: '<path d="M12 15V4M7.5 8.5 12 4l4.5 4.5"/><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  camera: '<path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.3l1.4-2h5.6l1.4 2h1.3A2.5 2.5 0 0 1 20 8.5v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5Z"/><circle cx="12" cy="12.5" r="3.5"/>',
  text: '<path d="M5 6h14M5 10h14M5 14h9M5 18h6"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/>',
  pdf: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M8.5 15.5h7M8.5 12h4"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2.5" fill="currentColor" stroke="none"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 0 1 4.85.85c0 1.7-2.45 2.3-2.45 3.6M12 17h.01"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  share: '<path d="M12 3v12M8 7l4-4 4 4"/><path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5Z"/><path d="m3 13 9 5 9-5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>',
  spinner: '<path d="M12 3a9 9 0 1 0 9 9"/>',
  pen: '<path d="M4 20l1.2-4.6L15.6 5a2.1 2.1 0 0 1 3 0l.4.4a2.1 2.1 0 0 1 0 3L8.6 18.8Z"/><path d="M13.5 7l3.5 3.5"/>',
  marker: '<path d="m9 15 6.5-11 4.5 2.6-6.5 11Z"/><path d="m9 15-1 4 3.5-1.4"/><path d="M4 21h16"/>',
  eraser: '<path d="m7 20-4-4a1.5 1.5 0 0 1 0-2.1L13.9 3a1.5 1.5 0 0 1 2.1 0l5 5a1.5 1.5 0 0 1 0 2.1L11 20Z"/><path d="M8.5 9.5 15 16M7 20h14"/>',
  eraserPrecise: '<path d="m7 20-4-4a1.5 1.5 0 0 1 0-2.1L13.9 3a1.5 1.5 0 0 1 2.1 0l5 5a1.5 1.5 0 0 1 0 2.1L11 20ZM8.5 9.5 15 16m4 2v4m-2-2h4"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  quiz: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h4"/>',
  print: '<path d="M7 9V3h10v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/>',
  lasso: '<path d="M12 4c5 0 9 2.5 9 5.5S17 15 12 15s-9-2.5-9-5.5S7 4 12 4Z" stroke-dasharray="3 2.6"/><path d="M7.5 14.2c-.8 1.4-.6 3.3.8 4.3 1.3.9 2.2 2 1.7 3.5"/>',
};

// The Grademaxx wordmark (one sprite).
export function brand() {
  const wm = svg('svg', { class: 'wm', role: 'img', 'aria-label': 'Grademaxx' });
  wm.append(svg('use', { href: '/icons/wordmark.svg#wm' }));
  return h('div', { class: 'brand' }, wm);
}

export function icon(name, cls = '') {
  const s = svg('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: cls || null });
  s.innerHTML = P[name] || '';
  return s;
}

const MARKS = {
  tick: ['0 0 24 24', 28, 'M3.5 13.2c1.9 1 3.6 2.9 5 5.6C11 12.6 15 7.4 20.8 3.6'],
  ring: ['0 0 132 56', 305, 'M92 7.5C64 1.8 18 5 8.6 23.4 1 38.6 30 52.8 68 51.4c36.4-1.4 58.6-13.8 55.2-28.2C120.4 9.4 94 3.2 58 5.2'],
};

export function scribble(name, { draw = true, cls = '' } = {}) {
  const [box, len, d] = MARKS[name];
  const s = svg('svg', { viewBox: box, preserveAspectRatio: name === 'ring' ? 'xMidYMid slice' : null, 'aria-hidden': 'true', class: `scribble ${name} ${draw ? 'drawing' : ''} ${cls}`.trim() });
  s.style.setProperty('--len', len);
  s.innerHTML = `<path d="${d}" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"/>`;
  if (draw) s.addEventListener('animationend', () => s.classList.remove('drawing'), { once: true });
  return s;
}

export const fmt = (s) => { s = Math.max(0, Math.round(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

export const ago = (ms) => {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const hr = Math.round(m / 60);
  if (hr < 24) return `${hr} h ago`;
  const d = Math.round(hr / 24);
  return d === 1 ? 'yesterday' : d < 7 ? `${d} days ago` : new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

export function toast(text, ms = 2600, action = null) {
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  const remove = () => t.remove();
  const t = h('div', { class: 'toast', role: ms ? 'status' : 'alert' }, h('span', {}, text),
    action ? h('button', { class: 'btn quiet sm', onclick: () => { remove(); action.onclick?.(); } }, action.label) : null,
    ms ? null : h('button', { class: 'icon-btn', 'aria-label': 'Dismiss', onclick: remove }, icon('close')));
  document.body.append(t);
  if (ms) setTimeout(remove, ms);
  return remove;
}

function mountFloat(anchor, box, { center = false, gap = 8, onClose, focusAnchorOnClose = false } = {}) {
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    box.remove();
    document.removeEventListener('pointerdown', away, true);
    document.removeEventListener('keydown', esc, true);
    removeEventListener('resize', close);
    onClose?.();
    if (focusAnchorOnClose) anchor.focus?.();
  };
  const away = (e) => { if (!box.contains(e.target) && !anchor.contains(e.target)) close(); };
  const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); anchor.focus?.(); } };
  box.close = close;
  document.body.append(box);
  const r = anchor.getBoundingClientRect(), w = box.offsetWidth, hh = box.offsetHeight;
  const left = center ? r.left + r.width / 2 - w / 2 : r.right - w;
  box.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, left))}px`;
  box.style.top = `${r.top - hh - gap > 8 ? r.top - hh - gap : r.bottom + gap}px`;
  document.addEventListener('pointerdown', away, true);
  document.addEventListener('keydown', esc, true);
  addEventListener('resize', close);
  return close;
}

export function menu(anchor, items, { label = 'Menu' } = {}) {
  let close = () => {};
  const box = h('div', { class: 'menu', role: 'menu', 'aria-label': label },
    items.map((it) => (it.sep ? h('hr') : h('button', { class: it.on ? 'on' : '', role: it.radio ? 'menuitemradio' : 'menuitem', 'aria-checked': it.radio ? String(!!it.on) : null,
      onclick: () => { close(); it.onclick?.(); } }, it.icon ? icon(it.icon) : null, h('span', {}, it.label, it.hint ? h('small', {}, it.hint) : null)))));
  close = mountFloat(anchor, box, { focusAnchorOnClose: true });
  box.querySelector('button')?.focus();
  return close;
}

export function popover(anchor, body, { label = 'Options', onClose } = {}) {
  document.querySelectorAll('.popover').forEach((p) => p.close?.());
  const box = h('div', { class: 'popover', role: 'dialog', 'aria-label': label }, body);
  const close = mountFloat(anchor, box, { center: true, gap: 10, onClose });
  box.querySelector('button, input')?.focus({ preventScroll: true });
  return close;
}

export function edgeFade(el) {
  const update = () => {
    el.classList.toggle('fade-l', el.scrollLeft > 4);
    el.classList.toggle('fade-r', el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  };
  el.addEventListener('scroll', update, { passive: true });
  const ro = new ResizeObserver(update); ro.observe(el);
  const mo = new MutationObserver(update); mo.observe(el, { childList: true });
  update();
  return () => { el.removeEventListener('scroll', update); ro.disconnect(); mo.disconnect(); };
}

const ELEMENTS = new Set('H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Ag Cd Sn Sb Te I Xe Cs Ba Pt Au Hg Pb Bi U'.split(' '));
const LEADING_Q_NUM_RE = /^(?:Q(?:uestion)?\s*)?(\d{1,3})\s*[.):]\s+([\s\S]+)$/i;

export function cleanQText(raw = '') {
  const s = String(raw ?? '').trim(), m = LEADING_Q_NUM_RE.exec(s);
  return m && m[2].trim() ? m[2].trim() : s;
}

export function cleanOptText(raw = '') {
  const s = String(raw ?? '').trim();
  return s.replace(/^\s*\(?[A-Ha-h]\s*[.)]\s+(?=\S)/, '').trim() || s;
}

export function rich(raw = '') {
  const out = [];
  for (const part of String(raw ?? '').split(/(\$\$[^$]+\$\$|\$[^$\n]+\$)/)) {
    if (!part) continue;
    if ((part.startsWith('$$') && part.endsWith('$$') && part.length > 4) || (part.startsWith('$') && part.endsWith('$') && part.length > 2)) {
      const n = part.startsWith('$$') ? 2 : 1, span = h('span', { class: 'tex' });
      setMath(part.slice(n, -n), span, { throwOnError: false, displayMode: false, trust: false, strict: false, maxSize: 16, maxExpand: 200 });
      out.push(span);
      continue;
    }
    // Without braces an exponent is one number or one letter, and a sign after it only when nothing follows: x^2y, x^2-1, Ca^2+.
    const re = /\^(?:\{([^{}]*)\}|([-+−]?(?:\d+(?:\.\d+)?|[A-Za-z])(?:[+−-](?![\w(]))?))|\b(?:[A-Z][a-z]?\d*|\([A-Za-z0-9]+\)\d*)+\b/g;
    let at = 0;
    for (const m of part.matchAll(re)) {
      const up = m[1] ?? m[2];
      if (up !== undefined) {
        if (!up) continue;
        out.push(part.slice(at, m.index), h('sup', {}, up.replace(/^\+(\d+)$/, '$1+').replace(/-/g, '−')));
        at = m.index + m[0].length;
        continue;
      }
      const tok = m[0], parts = tok.match(/[A-Z][a-z]?|\d+|[()]/g) || [];
      if (!/\d/.test(tok) || parts.join('') !== tok || !parts.every((x) => /\d|[()]/.test(x) || ELEMENTS.has(x))) continue;
      out.push(part.slice(at, m.index));
      for (const x of tok.split(/(\d+)/)) if (x) out.push(/^\d+$/.test(x) ? h('sub', {}, x) : x);
      at = m.index + tok.length;
    }
    out.push(part.slice(at));
  }
  return out.filter((x) => x !== '');
}
