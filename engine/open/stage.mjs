// Open web-stage runtime and self-contained sandbox bundler (Grademaxx pure-black board theme, docs/agents/standards.md).
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const NM = join(ROOT, 'node_modules');

const FONTS = [
  ['@fontsource/host-grotesk/files', 'host-grotesk-latin-400-normal.woff2', 'Host Grotesk', 400],
  ['@fontsource/host-grotesk/files', 'host-grotesk-latin-500-normal.woff2', 'Host Grotesk', 500],
  ['@fontsource/host-grotesk/files', 'host-grotesk-latin-600-normal.woff2', 'Host Grotesk', 600],
  ['@fontsource/host-grotesk/files', 'host-grotesk-latin-700-normal.woff2', 'Host Grotesk', 700],
  ['@fontsource/inter/files', 'inter-latin-400-normal.woff2', 'Inter', 400],
  ['@fontsource/inter/files', 'inter-latin-500-normal.woff2', 'Inter', 500],
  ['@fontsource/inter/files', 'inter-latin-600-normal.woff2', 'Inter', 600],
  ['@fontsource/inter/files', 'inter-latin-700-normal.woff2', 'Inter', 700],
  ['@fontsource/jetbrains-mono/files', 'jetbrains-mono-latin-400-normal.woff2', 'JetBrains Mono', 400],
  ['@fontsource/jetbrains-mono/files', 'jetbrains-mono-latin-500-normal.woff2', 'JetBrains Mono', 500],
  ['@fontsource/jetbrains-mono/files', 'jetbrains-mono-latin-600-normal.woff2', 'JetBrains Mono', 600],
];

// Core font weights inlined into bundled stage.html so sandboxed iframes need zero network font fetches.
const BUNDLE_FONTS = new Set([
  'host-grotesk-latin-400-normal.woff2', 'host-grotesk-latin-600-normal.woff2',
  'inter-latin-400-normal.woff2', 'inter-latin-600-normal.woff2',
  'jetbrains-mono-latin-400-normal.woff2',
]);

const fontFaces = (inline = false) => FONTS
  .filter(([, file]) => !inline || BUNDLE_FONTS.has(file))
  .map(([pkgDir, file, family, weight]) => {
    const src = inline
      ? `data:font/woff2;base64,${readFileSync(join(NM, pkgDir, file)).toString('base64')}`
      : `./vendor/fonts/${file}`;
    return `@font-face { font-family: '${family}'; font-weight: ${weight}; font-style: normal; src: url('${src}') format('woff2'); font-display: block; }`;
  }).join('\n');

const STAGE_CSS_BODY = `
:root {
  --bg: #000000; --surface: #161615; --surface-2: #21211f;
  --ink: #f4f4f1; --ink-2: #cbcbc6; --muted: #979791; --faint: #75756f;
  --line: rgba(255, 255, 250, 0.12); --line-2: rgba(255, 255, 250, 0.22);
  --orange: #ff9a3d; --blue: #4cb4ff; --green: #3fe29b;
  --purple: #cf8cff; --pink: #ff6b98; --yellow: #ffd84a;
  --good: #3fe29b; --warn: #ffb45c; --bad: #ff7a86;
  --font-display: 'Host Grotesk', system-ui, sans-serif;
  --font-body: 'Inter', system-ui, sans-serif;
  --font-mono: 'JetBrains Mono', ui-monospace, monospace;
}
* { box-sizing: border-box; }
html, body {
  margin: 0; padding: 0; width: 100%; height: 100dvh;
  background: #000000; color: var(--ink);
  font-family: var(--font-body); overflow: hidden;
  -webkit-font-smoothing: antialiased;
}
body { display: flex; flex-direction: column; }
body.fs-rotate {
  position: fixed; top: 0; left: 0;
  width: 100dvh; height: 100dvw;
  transform: translate(100dvw, 0) rotate(90deg);
  transform-origin: top left;
}
#viewport {
  flex: 1; min-height: 0; width: 100%;
  display: flex; align-items: center; justify-content: center;
  background: #000000; overflow: hidden;
}
#stage-wrap { position: relative; flex: none; width: 1920px; height: 1080px; transform-origin: center center; background: #000000; overflow: hidden; }
#scene-root { position: absolute; inset: 0; width: 1920px; height: 1080px; overflow: hidden; }
#scene-root canvas, #scene-root svg.layer { position: absolute; inset: 0; width: 1920px; height: 1080px; display: block; }
#subtitle-bar { position: absolute; left: 96px; right: 96px; bottom: 20px; display: flex; justify-content: center; pointer-events: none; z-index: 900; }
#subtitle-pill {
  max-width: 1620px; padding: 8px 22px; border-radius: 6px;
  background: rgba(0, 0, 0, 0.86); color: var(--ink);
  font: 400 28px/1.34 var(--font-body); text-align: center;
  opacity: 0; transition: opacity 100ms ease;
}
#subtitle-pill.show { opacity: 1; }
body.no-subs #subtitle-bar, body.embed #subtitle-bar { display: none !important; }
.katex { color: inherit; font-size: 1em; }
.katex-display { margin: 0; }
#chrome {
  flex: none; z-index: 1000;
  padding: 8px 16px calc(12px + env(safe-area-inset-bottom, 0px));
  background: #000000; border-top: 1px solid var(--line);
  display: flex; flex-direction: column; gap: 8px;
}
body.headless #chrome, body.embed #chrome { display: none !important; }
body.fs #chapters { display: none; }
body.fs #chrome { padding: 6px 14px calc(8px + env(safe-area-inset-bottom, 0px)); gap: 4px; }
body.fs.fs-rotate #chrome { padding: 6px calc(14px + env(safe-area-inset-top, 0px)) 8px calc(14px + env(safe-area-inset-bottom, 0px)); }
body.fs.fs-hide #chrome { display: none; }
.chrome-top { display: flex; align-items: center; gap: 8px; flex-wrap: nowrap; min-width: 0; }
.btn {
  appearance: none; border: 0; border-radius: 999px; background: var(--surface-2); color: var(--ink);
  min-height: 36px; padding: 0 14px; font: 600 13px var(--font-display); cursor: pointer; flex: none;
  white-space: nowrap; touch-action: manipulation;
}
.btn:hover { background: #30302d; }
.btn.primary { background: var(--ink); color: #000000; }
.btn.primary:hover { background: #ffffff; }
#time-readout { font: 500 12px var(--font-mono); color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; flex: none; }
#title-readout { font: 600 14px var(--font-display); color: var(--ink-2); margin-left: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
#fs-btn { margin-left: auto; }
@media (min-width: 720px) { #fs-btn { margin-left: 4px; } }
@media (max-width: 719px) { #title-readout { display: none; } .btn { min-height: 34px; padding: 0 12px; } }
#scrub-wrap { position: relative; height: 22px; display: flex; align-items: center; cursor: pointer; touch-action: none; }
#scrub-track { position: relative; width: 100%; height: 4px; background: var(--line-2); overflow: visible; border-radius: 2px; }
#scrub-fill { height: 100%; width: 0%; background: var(--ink); border-radius: 2px; }
.chapter-tick { position: absolute; top: -4px; width: 1px; height: 12px; background: var(--muted); pointer-events: none; }
#chapters {
  display: flex; gap: 16px; flex-wrap: nowrap;
  overflow-x: auto; -webkit-overflow-scrolling: touch; scrollbar-width: none;
  padding-bottom: 2px;
}
#chapters::-webkit-scrollbar { display: none; }
.chap-btn {
  border: 0; background: transparent; padding: 4px 0; color: var(--muted); flex: none; white-space: nowrap;
  font: 500 13px var(--font-display); cursor: pointer; border-bottom: 1.5px solid transparent;
}
.chap-btn:hover { color: var(--ink-2); }
.chap-btn.active { color: var(--ink); border-bottom-color: var(--ink); }
`;

const RUNTIME_JS = `
(function () {
const PALETTE = Object.freeze({
  bg: '#000000', surface: '#161615', ink: '#f4f4f1', text: '#f4f4f1', ink2: '#cbcbc6',
  muted: '#979791', faint: '#52524e', line: 'rgba(255, 255, 250, 0.12)', line2: 'rgba(255, 255, 250, 0.24)',
  blue: '#4cb4ff', orange: '#ff9a3d', green: '#3fe29b', yellow: '#ffd84a', purple: '#cf8cff', pink: '#ff6b98',
  good: '#3fe29b', warn: '#ffb45c', bad: '#ff7a86', white: '#f4f4f1',
});

const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = {
  linear: (t) => t,
  inQuad: (t) => t * t,
  outQuad: (t) => 1 - (1 - t) * (1 - t),
  inOutQuad: (t) => (t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2),
  inCubic: (t) => t * t * t,
  outCubic: (t) => 1 - (1 - t) ** 3,
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) / 2),
  outQuart: (t) => 1 - (1 - t) ** 4,
  inOutQuart: (t) => (t < 0.5 ? 8 * t ** 4 : 1 - ((-2 * t + 2) ** 4) / 2),
  outExpo: (t) => (t >= 1 ? 1 : 1 - 2 ** (-10 * t)),
  outBack: (t) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2; },
  spring: (t) => (t <= 0 ? 0 : t >= 1 ? 1 : 1 - Math.exp(-7 * t) * Math.cos(12 * t)),
};

const normWord = (w) => String(w || '').toLowerCase().replace(/[^\\p{L}\\p{N}]/gu, '');
const warnings = [];
window.__LESSON_WARNINGS__ = warnings;
const warnOnce = (msg) => { if (!warnings.includes(msg)) warnings.push(msg); };

function makeEnv(audioData, sceneId) {
  const lines = audioData?.lines || [];
  const byId = new Map(lines.map((l) => [l.id, l]));
  const targets = new Map();

  const at = (lineId, wordOrFrac = 0) => {
    const line = byId.get(lineId);
    if (!line) { warnOnce(\`[\${sceneId}] at("\${lineId}"): unknown line id\`); return 0; }
    if (typeof wordOrFrac === 'number') return line.t0 + clamp(wordOrFrac, 0, 1) * line.dur;
    const raw = String(wordOrFrac || '').trim().toLowerCase();
    if (!raw) return line.t0;
    const needle = normWord(raw);
    const words = line.words || [];
    const hit = needle
      ? (words.find(([w]) => normWord(w) === needle) || words.find(([w]) => normWord(w).includes(needle)))
      : (words.find(([w]) => String(w).toLowerCase() === raw) || words.find(([w]) => String(w).toLowerCase().includes(raw)));
    if (hit) return hit[1];
    warnOnce(\`[\${sceneId}] at("\${lineId}", "\${wordOrFrac}"): word not found in line\`);
    return line.t0;
  };
  const end = (lineId) => {
    const line = byId.get(lineId);
    if (!line) { warnOnce(\`[\${sceneId}] end("\${lineId}"): unknown line id\`); return 0; }
    return line.t1;
  };
  const p = (t, t0, dur = 0.6, fn = ease.outCubic) => (dur <= 0 ? (t >= t0 ? 1 : 0) : fn(clamp((t - t0) / dur, 0, 1)));
  const inOut = (t, tIn, tOut, fade = 0.4) => Math.min(p(t, tIn, fade, ease.outCubic), 1 - p(t, tOut - fade, fade, ease.inCubic));

  const math = (tex, { display = true } = {}) => {
    try { return window.katex.renderToString(String(tex), { displayMode: display, throwOnError: true, strict: 'ignore' }); }
    catch (e) { warnOnce(\`[\${sceneId}] KaTeX error on "\${String(tex).slice(0, 50)}": \${e.message}\`); return window.katex.renderToString(String(tex), { displayMode: display, throwOnError: false }); }
  };

  const el = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else if (k === 'html') node.innerHTML = v;
      else if (k === 'className' || k === 'class') node.className = v;
      else if (v != null) node.setAttribute(k, String(v));
    }
    for (const c of children) if (c != null) node.append(typeof c === 'string' ? document.createTextNode(c) : c);
    return node;
  };

  // Returns inline asset markup (SVG string) or data URL for fetched scientific media in both dev and bundled modes.
  const asset = (name) => {
    const clean = String(name || '').replace(/^\\.?\\/?assets\\//, '');
    const map = window.__BUNDLE__?.assets;
    if (map && Object.prototype.hasOwnProperty.call(map, clean)) return map[clean];
    return \`./assets/\${clean}\`;
  };
  const svgAsset = (name) => {
    const clean = String(name || '').replace(/^\\.?\\/?assets\\//, '');
    const map = window.__BUNDLE__?.svgText;
    if (map && Object.prototype.hasOwnProperty.call(map, clean)) return map[clean];
    // Dev mode synchronous fallback populated during boot
    return window.__DEV_SVGS__?.[clean] || '';
  };

  const canvas = (root, { zIndex = 0 } = {}) => {
    const c = document.createElement('canvas');
    c.width = 1920; c.height = 1080;
    c.style.zIndex = String(zIndex);
    root.appendChild(c);
    const ctx = c.getContext('2d');
    const clear = () => { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, 1920, 1080); };
    return { canvas: c, ctx, clear };
  };

  const registerTarget = (id, label, x, y, w, h, kind = 'shape') => {
    if (w > 2 && h > 2) targets.set(id, { id, kind, text: label || id, box: { x, y, w, h }, words: [] });
    else targets.delete(id);
  };

  // Crisp pure-black chalk primitives with built-in 0..1 stroke-drawing progress & smooth camera zoom/pan.
  const draw = {
    line(ctx, x1, y1, x2, y2, { color = PALETTE.ink, width = 3, progress = 1, dash = null, alpha = 1 } = {}) {
      const q = clamp(progress, 0, 1);
      if (q <= 0 || alpha <= 0.01) return;
      ctx.save(); ctx.globalAlpha *= alpha; ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = 'round';
      if (dash) ctx.setLineDash(dash);
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(lerp(x1, x2, q), lerp(y1, y2, q)); ctx.stroke();
      ctx.restore();
    },
    arrow(ctx, x1, y1, x2, y2, { color = PALETTE.ink, width = 3.2, head = 13, progress = 1, curve = 0, alpha = 1 } = {}) {
      const q = clamp(progress, 0, 1);
      if (q <= 0.01 || alpha <= 0.01) return;
      const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
      const mx = (x1 + x2) / 2 - (dy / len) * curve, my = (y1 + y2) / 2 + (dx / len) * curve;
      const steps = curve ? Math.max(12, Math.round(len / 14)) : 1;
      const pt = (u) => curve
        ? [(1 - u) ** 2 * x1 + 2 * (1 - u) * u * mx + u ** 2 * x2, (1 - u) ** 2 * y1 + 2 * (1 - u) * u * my + u ** 2 * y2]
        : [lerp(x1, x2, u), lerp(y1, y2, u)];
      ctx.save(); ctx.globalAlpha *= alpha; ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = width; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath(); const [sx, sy] = pt(0); ctx.moveTo(sx, sy);
      for (let i = 1; i <= steps; i++) { const [px, py] = pt((i / steps) * q); ctx.lineTo(px, py); }
      ctx.stroke();
      if (q > 0.15) {
        const [ex, ey] = pt(q), [bx, by] = pt(Math.max(0, q - 0.05));
        const ang = Math.atan2(ey - by, ex - bx), hs = head * Math.min(1, q * 3);
        ctx.beginPath(); ctx.moveTo(ex, ey);
        ctx.lineTo(ex - hs * Math.cos(ang - 0.42), ey - hs * Math.sin(ang - 0.42));
        ctx.lineTo(ex - hs * Math.cos(ang + 0.42), ey - hs * Math.sin(ang + 0.42));
        ctx.closePath(); ctx.fill();
      }
      ctx.restore();
    },
    curve(ctx, pts, { color = PALETTE.ink, width = 3.5, progress = 1, alpha = 1, dash = null } = {}) {
      const q = clamp(progress, 0, 1);
      if (!pts?.length || pts.length < 2 || q <= 0 || alpha <= 0.01) return;
      const total = pts.length - 1, endF = q * total, full = Math.floor(endF), frac = endF - full;
      ctx.save(); ctx.globalAlpha *= alpha; ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      if (dash) ctx.setLineDash(dash);
      ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i <= full; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      if (full < total && frac > 0) ctx.lineTo(lerp(pts[full][0], pts[full + 1][0], frac), lerp(pts[full][1], pts[full + 1][1], frac));
      ctx.stroke(); ctx.restore();
    },
    ring(ctx, x, y, r, { color = PALETTE.yellow, width = 3, progress = 1, start = -Math.PI / 2, alpha = 1, fill = null } = {}) {
      const q = clamp(progress, 0, 1);
      if (q <= 0 || alpha <= 0.01) return;
      ctx.save(); ctx.globalAlpha *= alpha; ctx.beginPath(); ctx.arc(x, y, r, start, start + Math.PI * 2 * q);
      if (fill && q >= 0.99) { ctx.fillStyle = fill; ctx.fill(); }
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = 'round'; ctx.stroke(); ctx.restore();
    },
    dot(ctx, x, y, r = 8, { color = PALETTE.ink, stroke = null, strokeWidth = 2.5, alpha = 1 } = {}) {
      if (alpha <= 0.01 || r <= 0) return;
      ctx.save(); ctx.globalAlpha *= alpha; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = color; ctx.fill();
      if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = strokeWidth; ctx.stroke(); }
      ctx.restore();
    },
    label(ctx, text, x, y, { color = PALETTE.ink, size = 26, weight = 500, align = 'center', baseline = 'middle', alpha = 1, font = 'Inter, sans-serif', halo = true } = {}) {
      if (!text || alpha <= 0.02) return;
      ctx.save(); ctx.globalAlpha *= alpha; ctx.font = \`\${weight} \${size}px \${font}\`; ctx.textAlign = align; ctx.textBaseline = baseline;
      if (halo) { ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(5, Math.round(size * 0.24)); ctx.strokeStyle = '#000000'; ctx.strokeText(String(text), x, y); }
      ctx.fillStyle = color; ctx.fillText(String(text), x, y); ctx.restore();
    },
    axes(ctx, { x, y, w, h, xRange = [0, 1], yRange = [0, 1], xLabel = '', yLabel = '', progress = 1, color = PALETTE.muted, alpha = 1 } = {}) {
      const q = clamp(progress, 0, 1);
      const toX = (v) => x + ((v - xRange[0]) / (xRange[1] - xRange[0])) * w;
      const toY = (v) => y + h - ((v - yRange[0]) / (yRange[1] - yRange[0])) * h;
      if (q > 0 && alpha > 0.01) {
        draw.arrow(ctx, x, y + h, x + w, y + h, { color, width: 2, head: 9, progress: q, alpha });
        draw.arrow(ctx, x, y + h, x, y, { color, width: 2, head: 9, progress: q, alpha });
        if (xLabel && q > 0.5) draw.label(ctx, xLabel, x + w, y + h + 28, { color, size: 22, align: 'right', alpha: alpha * clamp((q - 0.5) * 2) });
        if (yLabel && q > 0.5) draw.label(ctx, yLabel, x - 14, y - 16, { color, size: 22, align: 'left', alpha: alpha * clamp((q - 0.5) * 2) });
      }
      return { toX, toY };
    },
  };

  const camera = (ctx, { x = 960, y = 540, zoom = 1 } = {}) => {
    ctx.translate(960, 540);
    ctx.scale(zoom, zoom);
    ctx.translate(-x, -y);
  };

  // Crisp 3D perspective projection for depth-sorted molecules, vectors, waves, and solids.
  const project3d = (x, y, z, { cx = 960, cy = 540, scale = 1, yaw = 0, pitch = 0, fov = 950 } = {}) => {
    const cyaw = Math.cos(yaw), syaw = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const x1 = x * cyaw - z * syaw, z1 = x * syaw + z * cyaw;
    const y2 = y * cp - z1 * sp, z2 = y * sp + z1 * cp;
    const k = fov / Math.max(120, fov + z2);
    return { sx: cx + x1 * scale * k, sy: cy + y2 * scale * k, depth: z2, scale: k };
  };

  // Publication-grade KaTeX equation helper positioned cleanly over the 1920x1080 board.
  const equation = (root, tex, { x = 960, y = 540, size = 42, color = PALETTE.ink, id = null, align = 'center', opacity = 1 } = {}) => {
    const node = el('div', {
      ...(id ? { 'data-id': id } : {}),
      style: {
        position: 'absolute', left: \`\${x}px\`, top: \`\${y}px\`, fontSize: \`\${size}px\`, color,
        opacity: String(opacity), pointerEvents: 'none', whiteSpace: 'nowrap',
        transform: align === 'center' ? 'translate(-50%, -50%)' : align === 'right' ? 'translate(-100%, -50%)' : 'translate(0, -50%)',
        transformOrigin: align === 'center' ? 'center center' : align === 'right' ? 'right center' : 'left center',
      },
      html: math(tex),
    });
    root.appendChild(node);
    let lastTex = tex;
    const tx = align === 'center' ? '-50%' : align === 'right' ? '-100%' : '0';
    return {
      el: node,
      set({ x: nx, y: ny, opacity: op, scale: sc, tex: nt, color: nc } = {}) {
        if (nx != null) node.style.left = \`\${nx}px\`;
        if (ny != null) node.style.top = \`\${ny}px\`;
        if (op != null) node.style.opacity = String(clamp(op, 0, 1));
        if (sc != null) node.style.transform = \`translate(\${tx}, -50%) scale(\${sc})\`;
        if (nc != null) node.style.color = nc;
        if (nt != null && nt !== lastTex) { lastTex = nt; node.innerHTML = math(nt); }
      },
    };
  };

  return {
    W: 1920, H: 1080, SAFE: { x: 72, y: 52, w: 1776, h: 896 },
    dur: audioData?.dur || 10, audio: audioData, palette: PALETTE,
    at, end, p, inOut, lerp, clamp, ease, math, el, canvas, asset, svgAsset, registerTarget, draw, camera, project3d, equation,
    _targets: targets,
  };
}

function fitStage() {
  const wrap = document.getElementById('stage-wrap');
  const vp = document.getElementById('viewport');
  if (document.body.classList.contains('headless')) { wrap.style.transform = 'none'; return; }
  const w = vp.clientWidth || window.innerWidth;
  const h = vp.clientHeight || window.innerHeight;
  const s = Math.min(w / 1920, h / 1080);
  wrap.style.transform = \`scale(\${Math.max(0.05, s)})\`;
}

const fmtClock = (sec) => { const s = Math.max(0, Math.floor(sec || 0)); return \`\${Math.floor(s / 60)}:\${String(s % 60).padStart(2, '0')}\`; };

function collectTargets(sceneRoot, env) {
  const wrapRect = document.getElementById('stage-wrap').getBoundingClientRect();
  const sx = 1920 / (wrapRect.width || 1920), sy = 1080 / (wrapRect.height || 1080);
  const toStage = (r) => ({ x: (r.left - wrapRect.left) * sx, y: (r.top - wrapRect.top) * sy, w: r.width * sx, h: r.height * sy });
  const isVisible = (node) => {
    for (let cur = node; cur && cur !== sceneRoot; cur = cur.parentElement) {
      const cs = getComputedStyle(cur);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.08) return false;
    }
    return true;
  };
  const targets = [];
  for (const el of sceneRoot.querySelectorAll('[data-id]')) {
    if (!isVisible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width > 2 && r.height > 2) {
      const text = (el.dataset.label || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 180);
      const kind = el.querySelector('.katex') ? 'math' : el.tagName.toLowerCase() === 'svg' ? 'shape' : 'text';
      targets.push({ id: el.dataset.id, kind, text, box: toStage(r), words: text ? [{ s: text, box: toStage(r) }] : [] });
    }
  }
  if (env?._targets) for (const t of env._targets.values()) targets.push(t);
  return { targetCount: targets.length, targets, warnings: [...warnings] };
}

// Composites all visible scene canvases + DOM text onto a 1920x1080 JPEG data URL for tutor board snapshots.
function captureSnapshot(sceneRoot) {
  const out = document.createElement('canvas');
  out.width = 1920; out.height = 1080;
  const g = out.getContext('2d');
  g.fillStyle = '#000000'; g.fillRect(0, 0, 1920, 1080);
  const wrapRect = document.getElementById('stage-wrap').getBoundingClientRect();
  const sx = 1920 / (wrapRect.width || 1920), sy = 1080 / (wrapRect.height || 1080);
  for (const c of sceneRoot.querySelectorAll('canvas')) {
    const cs = getComputedStyle(c);
    if (cs.display === 'none' || parseFloat(cs.opacity) < 0.04) continue;
    g.globalAlpha = parseFloat(cs.opacity) || 1;
    try { g.drawImage(c, 0, 0, 1920, 1080); } catch {}
  }
  // Draw visible DOM text/equations cleanly over canvas so tutor sees both graphics and algebra
  for (const node of sceneRoot.querySelectorAll('[data-id], .katex, h1, h2, h3, p, div, span')) {
    const isKatex = node.classList.contains('katex');
    const hasText = !isKatex && Array.from(node.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!isKatex && !hasText) continue;
    if (!isKatex && node.closest('.katex')) continue;
    let vis = true, op = 1;
    for (let cur = node; cur && cur !== sceneRoot; cur = cur.parentElement) {
      const cs = getComputedStyle(cur);
      if (cs.display === 'none' || cs.visibility === 'hidden') { vis = false; break; }
      op *= parseFloat(cs.opacity) || 0;
    }
    if (!vis || op < 0.08) continue;
    const r = node.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    const cs = getComputedStyle(node);
    const fs = Math.max(14, (parseFloat(cs.fontSize) || 24) * sx);
    const txt = (isKatex
      ? (node.querySelector('annotation[encoding="application/x-tex"]')?.textContent || node.querySelector('.katex-html')?.textContent || '')
      : (node.textContent || '')
    ).trim().replace(/\\s+/g, ' ').slice(0, 120);
    if (!txt) continue;
    g.globalAlpha = op;
    g.fillStyle = cs.color || '#f4f4f1';
    g.font = \`\${cs.fontWeight || 400} \${Math.round(fs)}px \${cs.fontFamily || 'Inter, sans-serif'}\`;
    g.textBaseline = 'top';
    g.textAlign = cs.textAlign === 'center' ? 'center' : cs.textAlign === 'right' ? 'right' : 'left';
    const gx = g.textAlign === 'center' ? (r.left + r.width / 2 - wrapRect.left) * sx : g.textAlign === 'right' ? (r.right - wrapRect.left) * sx : (r.left - wrapRect.left) * sx;
    g.fillText(txt, gx, (r.top - wrapRect.top) * sy);
  }
  g.globalAlpha = 1;
  return out.toDataURL('image/jpeg', 0.82);
}

async function boot() {
  const params = new URLSearchParams(location.search);
  const headless = params.get('headless') === '1';
  const embed = params.get('embed') === '1';
  const singleScene = params.get('scene');
  if (headless) document.body.classList.add('headless');
  if (embed) document.body.classList.add('embed');
  fitStage();
  window.addEventListener('resize', fitStage);
  await document.fonts.ready;

  let entries = [], title = 'Lesson', hasAudio = false;
  if (window.__BUNDLE__) {
    const B = window.__BUNDLE__;
    title = B.manifest.title || 'Lesson';
    hasAudio = !embed && Boolean(B.manifest.audio);
    for (const s of B.manifest.scenes) {
      const mod = B.require(\`./scenes/\${s.id}.js\`).default;
      entries.push({ ...s, audioData: B.audio[s.id], mod });
    }
  } else if (singleScene) {
    // Dev mode: preload any fetched SVGs in assets/ for synchronous env.svgAsset()
    window.__DEV_SVGS__ = {};
    const listRes = await fetch(\`./assets/manifest.json?v=\${Date.now()}\`).catch(() => null);
    if (listRes?.ok) {
      const list = await listRes.json().catch(() => []);
      for (const f of list) if (f.endsWith('.svg')) {
        const sr = await fetch(\`./assets/\${f}?v=\${Date.now()}\`).catch(() => null);
        if (sr?.ok) window.__DEV_SVGS__[f] = await sr.text();
      }
    }
    const audioRes = await fetch(\`./audio/\${singleScene}.json?v=\${Date.now()}\`);
    const audioData = audioRes.ok ? await audioRes.json() : { dur: 12, lines: [] };
    const mod = (await import(\`./scenes/\${singleScene}.js?v=\${Date.now()}\`)).default;
    title = mod.title || singleScene;
    entries = [{ id: singleScene, title, t0: 0, t1: audioData.dur, dur: audioData.dur, audioData, mod }];
  } else {
    window.__DEV_SVGS__ = {};
    const listRes = await fetch(\`./assets/manifest.json?v=\${Date.now()}\`).catch(() => null);
    if (listRes?.ok) {
      const list = await listRes.json().catch(() => []);
      for (const f of list) if (f.endsWith('.svg')) {
        const sr = await fetch(\`./assets/\${f}?v=\${Date.now()}\`).catch(() => null);
        if (sr?.ok) window.__DEV_SVGS__[f] = await sr.text();
      }
    }
    const manifest = await (await fetch(\`./manifest.json?v=\${Date.now()}\`)).json();
    title = manifest.title || 'Lesson';
    hasAudio = !embed && Boolean(manifest.audio);
    for (const s of manifest.scenes) {
      const audioData = await (await fetch(\`./audio/\${s.id}.json?v=\${Date.now()}\`)).json();
      const mod = (await import(\`./scenes/\${s.id}.js?v=\${Date.now()}\`)).default;
      entries.push({ ...s, audioData, mod });
    }
  }

  const duration = entries.length ? entries.at(-1).t1 : 0;
  const captions = [];
  for (const e of entries) for (const l of e.audioData.lines || []) captions.push([Number((e.t0 + l.t0).toFixed(3)), Number((e.t0 + l.t1).toFixed(3)), l.shown || l.text]);

  const sceneRoot = document.getElementById('scene-root');
  const subPill = document.getElementById('subtitle-pill');
  const mounted = new Map();
  let activeId = null, activeEnv = null, currentT = 0;

  function ensureMounted(entry) {
    if (activeId === entry.id) return mounted.get(entry.id);
    sceneRoot.innerHTML = '';
    const container = document.createElement('div');
    container.style.cssText = 'position:absolute;inset:0;width:1920px;height:1080px;overflow:hidden;';
    sceneRoot.appendChild(container);
    const env = makeEnv(entry.audioData, entry.id);
    const render = entry.mod.mount(container, env);
    const rec = { container, env, render };
    mounted.set(entry.id, rec);
    activeId = entry.id;
    activeEnv = env;
    return rec;
  }

  const captionAt = (t) => { for (const [a, b, txt] of captions) if (t >= a - 0.02 && t <= b + 0.12) return txt; return ''; };

  function seek(t) {
    currentT = clamp(Number(t) || 0, 0, Math.max(0.001, duration));
    const entry = entries.find((e) => currentT < e.t1) || entries.at(-1);
    if (!entry) return;
    const rec = ensureMounted(entry);
    const localT = clamp(currentT - entry.t0, 0, entry.dur);
    rec.env._targets.clear();
    rec.render(localT);
    // Silky 0.25s scene boundary fade so chapter transitions never flash abruptly.
    const fade = entries.length > 1 ? Math.min(clamp(localT / 0.25, 0, 1), clamp((entry.dur - localT) / 0.25, 0, 1)) : 1;
    sceneRoot.style.opacity = String(fade);
    const cap = captionAt(currentT);
    subPill.textContent = cap;
    subPill.classList.toggle('show', Boolean(cap));
    updateChrome(entry);
  }

  const audioEl = hasAudio && !headless ? new Audio('./voice.m4a') : null;
  let playing = false, raf = 0, lastWall = 0, rate = 1;
  const playBtn = document.getElementById('play-btn'), rateBtn = document.getElementById('rate-btn'), subBtn = document.getElementById('sub-btn'), fsBtn = document.getElementById('fs-btn');
  const timeEl = document.getElementById('time-readout'), titleEl = document.getElementById('title-readout');
  const scrubFill = document.getElementById('scrub-fill'), scrubWrap = document.getElementById('scrub-wrap'), scrubTrack = document.getElementById('scrub-track'), chapBar = document.getElementById('chapters');
  const vpEl = document.getElementById('viewport');

  titleEl.textContent = title;
  for (const [idx, e] of entries.entries()) {
    if (idx > 0 && duration > 0) { const tick = document.createElement('div'); tick.className = 'chapter-tick'; tick.style.left = \`\${(e.t0 / duration) * 100}%\`; scrubTrack.appendChild(tick); }
    const b = document.createElement('button'); b.className = 'chap-btn'; b.dataset.sceneId = e.id; b.textContent = \`\${idx + 1}. \${e.title}\`; b.onclick = () => seekUser(e.t0 + 0.01); chapBar.appendChild(b);
  }
  function updateChrome(entry) {
    if (headless || embed) return;
    timeEl.textContent = \`\${fmtClock(currentT)} / \${fmtClock(duration)}\`;
    scrubFill.style.width = \`\${duration ? (currentT / duration) * 100 : 0}%\`;
    playBtn.textContent = playing ? 'Pause' : 'Play';
    for (const b of chapBar.children) b.classList.toggle('active', b.dataset.sceneId === entry?.id);
  }
  const setAudioTime = (sec) => {
    if (!audioEl) return;
    if (audioEl.readyState >= 1) { try { audioEl.currentTime = sec; } catch {} }
    else audioEl.addEventListener('loadedmetadata', () => { try { audioEl.currentTime = currentT; } catch {} }, { once: true });
  };
  const seekUser = (t) => { seek(t); setAudioTime(currentT); };
  function tick(now) {
    if (!playing) return;
    if (audioEl && !audioEl.paused) seek(audioEl.currentTime);
    else { const dt = (now - lastWall) / 1000; lastWall = now; seek(currentT + dt * rate); }
    if (currentT >= duration - 0.02) { pause(); return; }
    raf = requestAnimationFrame(tick);
  }
  function play() {
    if (currentT >= duration - 0.05) seekUser(0);
    playing = true; lastWall = performance.now();
    if (audioEl) { audioEl.playbackRate = rate; setAudioTime(currentT); audioEl.play().catch(() => {}); }
    playBtn.textContent = 'Pause'; raf = requestAnimationFrame(tick);
  }
  function pause() { playing = false; cancelAnimationFrame(raf); if (audioEl) audioEl.pause(); playBtn.textContent = 'Play'; }

  if (!headless && !embed) {
    let fsOn = false;
    const nativeFsEl = () => document.fullscreenElement || document.webkitFullscreenElement;
    const syncRotate = () => {
      const portraitPhone = window.innerHeight > window.innerWidth && Math.min(window.innerWidth, window.innerHeight) < 640;
      document.body.classList.toggle('fs-rotate', fsOn && !nativeFsEl() && portraitPhone);
      requestAnimationFrame(fitStage);
    };
    const setFs = (on) => {
      fsOn = on;
      document.body.classList.toggle('fs', on);
      if (!on) document.body.classList.remove('fs-hide', 'fs-rotate');
      if (fsBtn) fsBtn.textContent = on ? 'Exit' : 'Full';
      syncRotate();
    };
    const toggleFs = async () => {
      const next = !fsOn;
      setFs(next);
      if (!next) {
        try { if (nativeFsEl()) await (document.exitFullscreen || document.webkitExitFullscreen)?.call(document); } catch {}
        try { window.screen.orientation?.unlock?.(); } catch {}
        return;
      }
      const root = document.documentElement;
      try {
        if (root.requestFullscreen || root.webkitRequestFullscreen) {
          await (root.requestFullscreen || root.webkitRequestFullscreen).call(root);
          await window.screen.orientation?.lock?.('landscape').catch(() => {});
        }
      } catch {}
      syncRotate();
    };
    playBtn.onclick = () => (playing ? pause() : play());
    const rates = [0.85, 1, 1.25, 1.5];
    rateBtn.onclick = () => { rate = rates[(rates.indexOf(rate) + 1) % rates.length]; rateBtn.textContent = \`\${rate}x\`; if (audioEl) audioEl.playbackRate = rate; };
    subBtn.onclick = () => { document.body.classList.toggle('no-subs'); subBtn.textContent = document.body.classList.contains('no-subs') ? 'CC Off' : 'CC On'; };
    if (fsBtn) fsBtn.onclick = toggleFs;
    vpEl.onclick = () => { if (fsOn) { document.body.classList.toggle('fs-hide'); requestAnimationFrame(fitStage); } else { playing ? pause() : play(); } };
    const scrubFrac = (ev) => {
      const r = scrubTrack.getBoundingClientRect();
      return document.body.classList.contains('fs-rotate')
        ? clamp((ev.clientY - r.top) / Math.max(1, r.height), 0, 1)
        : clamp((ev.clientX - r.left) / Math.max(1, r.width), 0, 1);
    };
    let scrubbing = false;
    scrubWrap.addEventListener('pointerdown', (ev) => { scrubbing = true; scrubWrap.setPointerCapture?.(ev.pointerId); seekUser(scrubFrac(ev) * duration); });
    scrubWrap.addEventListener('pointermove', (ev) => { if (scrubbing) seekUser(scrubFrac(ev) * duration); });
    scrubWrap.addEventListener('pointerup', () => { scrubbing = false; });
    scrubWrap.addEventListener('pointercancel', () => { scrubbing = false; });
    for (const ev of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(ev, () => { if (!nativeFsEl() && fsOn && !document.body.classList.contains('fs-rotate')) setFs(false); syncRotate(); });
    window.addEventListener('resize', syncRotate);
    window.addEventListener('orientationchange', () => setTimeout(syncRotate, 120));
    window.addEventListener('keydown', (ev) => {
      if (ev.code === 'Space') { ev.preventDefault(); playing ? pause() : play(); }
      else if (ev.code === 'ArrowRight') seekUser(currentT + 5);
      else if (ev.code === 'ArrowLeft') seekUser(currentT - 5);
      else if (ev.key === 'f' || ev.key === 'F') toggleFs();
    });
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(fitStage).observe(vpEl);
  }

  // Sandboxed parent-iframe bridge (Grademaxx open-player.js)
  let lastTargetPush = 0;
  window.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'seek') {
      seek(msg.t);
      const now = performance.now();
      if (msg.wantTargets || now - lastTargetPush > 250) {
        lastTargetPush = now;
        ev.source?.postMessage({ type: 'targets', t: currentT, targets: collectTargets(sceneRoot, activeEnv).targets }, '*');
      }
    } else if (msg.type === 'getTargets') {
      ev.source?.postMessage({ type: 'targets', t: currentT, targets: collectTargets(sceneRoot, activeEnv).targets }, '*');
    } else if (msg.type === 'snapshot') {
      ev.source?.postMessage({ type: 'snapshot', id: msg.id, dataUrl: captureSnapshot(sceneRoot) }, '*');
    }
  });

  window.__LESSON__ = {
    title, duration,
    parts: entries.map((e) => ({ id: e.id, title: e.title, t: e.t0, dur: e.dur })),
    captions, seek, captionAt,
    auditFrame: () => collectTargets(sceneRoot, activeEnv),
    getTargets: () => collectTargets(sceneRoot, activeEnv).targets,
    snapshot: () => captureSnapshot(sceneRoot),
  };

  seek(0);
  window.__LESSON_READY__ = true;
  if (embed && window.parent && window.parent !== window) {
    window.parent.postMessage({ type: 'ready', duration, targets: collectTargets(sceneRoot, activeEnv).targets }, '*');
  }
}

boot().catch((e) => {
  console.error('Lesson boot error:', e);
  window.__LESSON_ERROR__ = e.stack || e.message;
  window.__LESSON_READY__ = true;
});
})();
`;

const BODY_HTML = `  <div id="viewport">
    <div id="stage-wrap">
      <div id="scene-root"></div>
      <div id="subtitle-bar"><div id="subtitle-pill"></div></div>
    </div>
  </div>
  <div id="chrome">
    <div id="scrub-wrap"><div id="scrub-track"><div id="scrub-fill"></div></div></div>
    <div class="chrome-top">
      <button id="play-btn" class="btn primary">Play</button>
      <span id="time-readout">0:00 / 0:00</span>
      <button id="rate-btn" class="btn">1x</button>
      <button id="sub-btn" class="btn">CC On</button>
      <span id="title-readout"></span>
      <button id="fs-btn" class="btn">Full</button>
    </div>
    <div id="chapters"></div>
  </div>`;

const DEV_INDEX_HTML = (title = 'Lesson') => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${String(title).replace(/[<>&"]/g, '')}</title>
  <link rel="icon" href="data:," />
  <link rel="stylesheet" href="./vendor/katex/katex.min.css" />
  <link rel="stylesheet" href="./runtime.css" />
  <script src="./vendor/katex/katex.min.js"></script>
</head>
<body>
${BODY_HTML}
  <script src="./runtime.js"></script>
</body>
</html>
`;

/** Masks JS comments and string/template literals so ESM import/export rewrites never touch string content. */
function maskJsLiterals(src) {
  const saved = [];
  const hold = (s) => `\u0000M${saved.push(s) - 1}\u0000`;
  let out = '', i = 0;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (c === '/' && n === '/') {
      const end = src.indexOf('\n', i + 2);
      const stop = end < 0 ? src.length : end;
      out += hold(src.slice(i, stop)); i = stop; continue;
    }
    if (c === '/' && n === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      out += hold(src.slice(i, stop)); i = stop; continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1, depth = 0;
      while (j < src.length) {
        if (src[j] === '\\') { j += 2; continue; }
        if (c === '`' && src[j] === '$' && src[j + 1] === '{') { depth++; j += 2; continue; }
        if (c === '`' && depth > 0 && src[j] === '}') { depth--; j++; continue; }
        if (depth === 0 && src[j] === c) { j++; break; }
        j++;
      }
      out += hold(src.slice(i, j)); i = j; continue;
    }
    out += c; i++;
  }
  return { masked: out, unmask: (s) => s.replace(/\u0000M(\d+)\u0000/g, (_, k) => saved[+k]) };
}

/** Extracts top-level declared identifier names from a const/let/var declarator list (handles multi-var & destructuring). */
function declaredNames(decl) {
  const names = [];
  let depth = 0, part = '';
  const flush = (seg) => {
    const lhs = seg.split('=')[0].trim();
    if (!lhs) return;
    if (/^[A-Za-z_$][\w$]*$/.test(lhs)) { names.push(lhs); return; }
    // Destructuring: { a, b: alias } or [x, y]
    for (const m of lhs.matchAll(/(?:(?::\s*)|(?:^|[[{,]\s*(?:\.\.\.)?))([A-Za-z_$][\w$]*)\s*(?=[,}\]=]|$)/g)) {
      if (m[1]) names.push(m[1]);
    }
  };
  for (let i = 0; i < decl.length; i++) {
    const c = decl[i];
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth = Math.max(0, depth - 1);
    if (c === ',' && depth === 0) { flush(part); part = ''; }
    else part += c;
  }
  flush(part);
  return names;
}

/** Lightweight ESM-to-CJS transform for local scenes/*.js so bundled stage.html runs inline under strict CSP. */
export function transpileSceneEsm(code) {
  const { masked, unmask } = maskJsLiterals(String(code));
  const hoisted = [];
  const resolveLit = (tok) => unmask(tok).slice(1, -1);
  const body = masked
    .replace(/(?:^|(?<=;))\s*import\s+\*\s+as\s+(\w+)\s+from\s+(\u0000M\d+\u0000)\s*;?/gm, (_, ns, spec) => `const ${ns} = __require(${JSON.stringify(resolveLit(spec))});`)
    .replace(/(?:^|(?<=;))\s*import\s+(\w+)\s*,\s*\{([^}]+)\}\s+from\s+(\u0000M\d+\u0000)\s*;?/gm, (_, def, named, spec) => `const __m_${def} = __require(${JSON.stringify(resolveLit(spec))}); const ${def} = __m_${def}.default; const { ${named.trim().replace(/\bas\b/g, ':')} } = __m_${def};`)
    .replace(/(?:^|(?<=;))\s*import\s+\{([^}]+)\}\s+from\s+(\u0000M\d+\u0000)\s*;?/gm, (_, named, spec) => `const { ${named.trim().replace(/\bas\b/g, ':')} } = __require(${JSON.stringify(resolveLit(spec))});`)
    .replace(/(?:^|(?<=;))\s*import\s+(\w+)\s+from\s+(\u0000M\d+\u0000)\s*;?/gm, (_, def, spec) => `const ${def} = __require(${JSON.stringify(resolveLit(spec))}).default;`)
    .replace(/(?:^|(?<=;))\s*import\s+(\u0000M\d+\u0000)\s*;?/gm, (_, spec) => `__require(${JSON.stringify(resolveLit(spec))});`)
    .replace(/(?:^|(?<=;))\s*export\s+\*\s+from\s+(\u0000M\d+\u0000)\s*;?/gm, (_, spec) => `Object.assign(__exports, __require(${JSON.stringify(resolveLit(spec))}));`)
    .replace(/(?:^|(?<=;))\s*export\s+\{([^}]+)\}\s+from\s+(\u0000M\d+\u0000)\s*;?/gm, (_, list, spec) => {
      const ref = `__re_${hoisted.length}`;
      const copies = list.split(',').map((item) => {
        const [local, alias] = item.trim().split(/\s+as\s+/);
        return local ? `__exports[${JSON.stringify(alias || local)}] = ${ref}[${JSON.stringify(local)}];` : '';
      }).join(' ');
      return `{ const ${ref} = __require(${JSON.stringify(resolveLit(spec))}); ${copies} }`;
    })
    .replace(/(?:^|(?<=;))\s*export\s+default\s+/gm, ' __exports.default = ')
    .replace(/(?:^|(?<=;))\s*export\s+(async\s+function|function|class)\s+(\w+)/gm, (_, kw, name) => { hoisted.push(name); return ` ${kw} ${name}`; })
    .replace(/(?:^|(?<=;))\s*export\s+(const|let|var)\s+([^;\n]+)/gm, (_, kw, rest) => {
      for (const n of declaredNames(rest)) hoisted.push(n);
      return ` ${kw} ${rest}`;
    })
    .replace(/(?:^|(?<=;))\s*export\s+\{([^}]+)\}\s*;?/gm, (_, list) => list.split(',').map((item) => {
      const [local, alias] = item.trim().split(/\s+as\s+/);
      return local ? `__exports[${JSON.stringify(alias || local)}] = ${local};` : '';
    }).join(' '));
  const finalBody = unmask(body);
  return hoisted.length ? `${finalBody}\n${[...new Set(hoisted)].map((n) => `__exports.${n} = ${n};`).join(' ')}` : finalBody;
}

const escapeScript = (s) => String(s).replace(/<\/script/gi, '<\\/script');

/** Initializes the authoring shell inside `dir` with local KaTeX and Grademaxx fonts. */
export function initStage(dir, { title = 'Lesson' } = {}) {
  for (const sub of ['scenes', 'audio', 'assets', 'inspect', 'vendor/katex/fonts', 'vendor/fonts']) mkdirSync(join(dir, sub), { recursive: true });
  const katexDist = join(NM, 'katex', 'dist');
  for (const f of ['katex.min.js', 'katex.min.css']) {
    const dst = join(dir, 'vendor', 'katex', f);
    if (!existsSync(dst)) cpSync(join(katexDist, f), dst);
  }
  if (!existsSync(join(dir, 'vendor', 'katex', 'fonts', 'KaTeX_Main-Regular.woff2'))) {
    cpSync(join(katexDist, 'fonts'), join(dir, 'vendor', 'katex', 'fonts'), { recursive: true });
  }
  for (const [pkgDir, file] of FONTS) {
    const src = join(NM, pkgDir, file), dst = join(dir, 'vendor', 'fonts', file);
    if (existsSync(src) && !existsSync(dst)) cpSync(src, dst);
  }
  if (!existsSync(join(dir, 'assets', 'manifest.json'))) writeFileSync(join(dir, 'assets', 'manifest.json'), '[]');
  writeFileSync(join(dir, 'runtime.css'), `${fontFaces(false)}\n${STAGE_CSS_BODY}`);
  writeFileSync(join(dir, 'runtime.js'), RUNTIME_JS);
  writeFileSync(join(dir, 'index.html'), DEV_INDEX_HTML(title));
}

export function writeManifest(dir, manifest) {
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

/** Bundles the whole open-stage lesson into one self-contained, CSP-safe, sandbox-safe `stage.html`. */
export function bundleStageHtml(dir, manifest) {
  const katexDist = join(NM, 'katex', 'dist');
  const katexJs = readFileSync(join(katexDist, 'katex.min.js'), 'utf8');
  let katexCss = readFileSync(join(katexDist, 'katex.min.css'), 'utf8');
  // Inline only woff2 KaTeX fonts (drop legacy woff/ttf fallbacks to keep bundle crisp and compact).
  katexCss = katexCss.replace(/url\(fonts\/([^)]+\.woff2)\)\s*format\(["']woff2["']\)(?:,\s*url\([^)]+\)\s*format\([^)]+\))*/g, (_, f) => {
    const p = join(katexDist, 'fonts', f);
    return existsSync(p) ? `url("data:font/woff2;base64,${readFileSync(p).toString('base64')}") format("woff2")` : `url(fonts/${f}) format("woff2")`;
  });

  const audioMap = {};
  for (const s of manifest.scenes) audioMap[s.id] = JSON.parse(readFileSync(join(dir, 'audio', `${s.id}.json`), 'utf8'));

  const assets = {}, svgText = {};
  const assetsDir = join(dir, 'assets');
  if (existsSync(assetsDir)) {
    const mimeOf = { '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
    for (const f of readdirSync(assetsDir)) {
      const ext = extname(f).toLowerCase();
      if (!mimeOf[ext]) continue;
      const buf = readFileSync(join(assetsDir, f));
      assets[f] = `data:${mimeOf[ext]};base64,${buf.toString('base64')}`;
      if (ext === '.svg') svgText[f] = buf.toString('utf8');
    }
  }

  const sceneFiles = readdirSync(join(dir, 'scenes')).filter((f) => f.endsWith('.js')).sort();
  const modDefs = sceneFiles.map((f) => {
    const body = transpileSceneEsm(readFileSync(join(dir, 'scenes', f), 'utf8'));
    return `${JSON.stringify(`./scenes/${f}`)}: function (__require, __exports) {\n${body}\n}`;
  }).join(',\n');

  const bundleBoot = `
(function () {
  const mods = {\n${modDefs}\n  };
  const cache = {};
  function resolveSpec(spec) {
    const s = String(spec || '').replace(/^\\.?\\//, '');
    const withJs = s.endsWith('.js') ? s : s + '.js';
    if (mods['./' + withJs]) return './' + withJs;
    if (mods['./scenes/' + withJs]) return './scenes/' + withJs;
    throw new Error('Bundled module not found: ' + spec);
  }
  function req(spec) {
    const key = resolveSpec(spec);
    if (cache[key]) return cache[key];
    const exp = {};
    cache[key] = exp;
    mods[key](req, exp);
    return exp;
  }
  window.__BUNDLE__ = {
    manifest: ${JSON.stringify(manifest)},
    audio: ${JSON.stringify(audioMap)},
    assets: ${JSON.stringify(assets)},
    svgText: ${JSON.stringify(svgText)},
    require: req,
  };
})();
`;

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${String(manifest.title || 'Lesson').replace(/[<>&"]/g, '')}</title>
  <link rel="icon" href="data:," />
  <style>${katexCss}\n${fontFaces(true)}\n${STAGE_CSS_BODY}</style>
  <script>${escapeScript(katexJs)}</script>
</head>
<body>
${BODY_HTML}
  <script>${escapeScript(bundleBoot)}</script>
  <script>${escapeScript(RUNTIME_JS)}</script>
</body>
</html>
`;
  const outPath = join(dir, 'stage.html');
  writeFileSync(outPath, html);
  return outPath;
}
