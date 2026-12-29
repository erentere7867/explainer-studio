// License-safe scientific media search & dark-board SVG adaptation (PubChem verified 2D SVG + Wikipedia/Wikimedia Commons).
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { writeAtomicSync } from '../shared/fs.mjs';

const UA = 'GrademaxxLessonEngine/1.0 (https://grademaxx.com; educational STEM lessons)';
const ALLOWED_HOSTS = new Set(['upload.wikimedia.org', 'commons.wikimedia.org', 'pubchem.ncbi.nlm.nih.gov']);
const SAFE_LICENSE = /^(?:cc0|public domain|pd|cc[- ]by(?:\s|$|-)|gfdl)/i;
const metaQueues = new Map();
const withMetaLock = (dir, fn) => {
  const prev = metaQueues.get(dir) || Promise.resolve();
  const next = prev.then(fn, fn);
  metaQueues.set(dir, next.catch(() => {}));
  return next;
};

const SYMBOLS = { 1: 'H', 5: 'B', 6: 'C', 7: 'N', 8: 'O', 9: 'F', 11: 'Na', 12: 'Mg', 15: 'P', 16: 'S', 17: 'Cl', 19: 'K', 20: 'Ca', 26: 'Fe', 35: 'Br', 53: 'I' };
const ATOM_COLOR = { O: '#ff6b98', N: '#4cb4ff', S: '#ffd84a', P: '#ff9a3d', F: '#3fe29b', Cl: '#3fe29b', Br: '#cf8cff', I: '#cf8cff' };

async function fetchJson(url, timeoutMs = 15_000) {
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return res.json();
}

/** Converts PubChem's verified 2D coordinate JSON into a crisp Grademaxx chalk-on-black SVG with per-atom IDs. */
export function pubchem2dToSvg(compound, { showCarbons = false } = {}) {
  const aids = compound?.atoms?.aid || [], elems = compound?.atoms?.element || [];
  const c0 = compound?.coords?.[0], conf = c0?.conformers?.[0], xs = conf?.x || [], ys = conf?.y || [];
  const b1 = compound?.bonds?.aid1 || [], b2 = compound?.bonds?.aid2 || [], orders = compound?.bonds?.order || [];
  if (!aids.length || xs.length !== aids.length) throw new Error('PubChem compound has no 2D coordinates');

  const atomById = new Map();
  const scale = 68;
  const pts = aids.map((aid, i) => {
    const sym = SYMBOLS[elems[i]] || String(elems[i]);
    const rec = { aid, sym, x: xs[i] * scale, y: -ys[i] * scale, deg: 0, hCount: 0 };
    atomById.set(aid, rec);
    return rec;
  });

  // Count implicit hydrogens on heteroatoms and suppress explicit H on carbons unless skeletal clarity needs them
  const rawBonds = b1.map((a, i) => ({ a: atomById.get(a), b: atomById.get(b2[i]), order: orders[i] || 1 })).filter((x) => x.a && x.b);
  for (const b of rawBonds) { b.a.deg++; b.b.deg++; }
  const hiddenH = new Set();
  for (const b of rawBonds) {
    if (b.a.sym === 'H' && b.b.sym !== 'H') { hiddenH.add(b.a.aid); b.b.hCount++; }
    else if (b.b.sym === 'H' && b.a.sym !== 'H') { hiddenH.add(b.b.aid); b.a.hCount++; }
  }
  const visAtoms = pts.filter((p) => !hiddenH.has(p.aid));
  const visBonds = rawBonds.filter((b) => !hiddenH.has(b.a.aid) && !hiddenH.has(b.b.aid));

  const minX = Math.min(...visAtoms.map((p) => p.x)) - 56, maxX = Math.max(...visAtoms.map((p) => p.x)) + 56;
  const minY = Math.min(...visAtoms.map((p) => p.y)) - 56, maxY = Math.max(...visAtoms.map((p) => p.y)) + 56;
  const w = Math.max(120, Math.round(maxX - minX)), h = Math.max(120, Math.round(maxY - minY));
  const fx = (x) => (x - minX).toFixed(1), fy = (y) => (y - minY).toFixed(1);

  const bondLines = [];
  for (const [i, { a, b, order }] of visBonds.entries()) {
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len, nx = -uy, ny = ux;
    const trimA = (a.sym !== 'C' || showCarbons) ? 16 : 0, trimB = (b.sym !== 'C' || showCarbons) ? 16 : 0;
    const x1 = a.x + ux * trimA, y1 = a.y + uy * trimA, x2 = b.x - ux * trimB, y2 = b.y - uy * trimB;
    const offsets = order === 2 ? [-4.2, 4.2] : order === 3 ? [-6.5, 0, 6.5] : [0];
    const segs = offsets.map((o) => `<line x1="${fx(x1 + nx * o)}" y1="${fy(y1 + ny * o)}" x2="${fx(x2 + nx * o)}" y2="${fy(y2 + ny * o)}" stroke="#f4f4f1" stroke-width="2.8" stroke-linecap="round"/>`).join('');
    bondLines.push(`<g id="bond-${i + 1}">${segs}</g>`);
  }

  const atomLabels = [];
  for (const a of visAtoms) {
    if (a.sym === 'C' && !showCarbons) continue;
    const label = a.hCount > 0 ? `${a.sym}H${a.hCount > 1 ? a.hCount : ''}` : a.sym;
    const fill = ATOM_COLOR[a.sym] || '#f4f4f1';
    atomLabels.push(`<g id="atom-${a.sym.toLowerCase()}-${a.aid}"><text x="${fx(a.x)}" y="${fy(a.y + 8)}" text-anchor="middle" fill="${fill}" font-family="Inter, sans-serif" font-weight="600" font-size="22">${label}</text></g>`);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">\n  <g id="bonds">${bondLines.join('')}</g>\n  <g id="atoms">${atomLabels.join('')}</g>\n</svg>`;
}

/** Searches license-safe scientific visuals: PubChem (verified 2D structures) or Wikimedia/Wikipedia diagrams. */
export async function searchMedia({ query, source = 'wikimedia', limit = 6 }) {
  const q = String(query || '').trim();
  if (!q) throw Object.assign(new Error('Provide a search query.'), { status: 400 });
  const max = Math.max(1, Math.min(10, Number(limit) || 6));

  if (source === 'pubchem') {
    const enc = encodeURIComponent(q);
    const data = await fetchJson(`https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/${enc}/property/MolecularFormula,MolecularWeight,IUPACName/JSON`).catch(() => null);
    const props = data?.PropertyTable?.Properties?.[0];
    if (!props) return `No PubChem compound found for "${q}". Try its standard chemical name (e.g. "ethanol", "benzene", "glucose", "aspirin").`;
    const jsonUrl = `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/${props.CID}/JSON?record_type=2d`;
    const slug = q.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    return [
      `PubChem verified compound for "${q}" (Public Domain):`,
      `- CID: ${props.CID} | Formula: ${props.MolecularFormula} | MW: ${props.MolecularWeight} g/mol`,
      `- IUPAC: ${props.IUPACName || q}`,
      `- 2D structure URL: ${jsonUrl}`,
      `Call fetch_media({ url: "${jsonUrl}", saveAs: "${slug}.svg" }) to generate a crisp pure-black Grademaxx chalk SVG directly from verified 2D coordinates.`,
    ].join('\n');
  }

  // First try Wikimedia Commons search; if CirrusSearch is busy, fall back to Wikipedia curated article media-list!
  const results = [];
  const seen = new Set();
  const addInfo = (title, info) => {
    if (!info?.url || seen.has(info.url)) return;
    const lic = String(info.extmetadata?.LicenseShortName?.value || '').replace(/<[^>]+>/g, '').trim();
    if (lic && !SAFE_LICENSE.test(lic)) return;
    if (!/^(?:image\/svg\+xml|image\/png|image\/jpeg|image\/webp)$/.test(info.mime || '')) return;
    seen.add(info.url);
    const author = String(info.extmetadata?.Artist?.value || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
    results.push({ title: title.replace(/^File:/, ''), url: info.url, mime: info.mime, w: info.width, h: info.height, license: lic || 'Wikimedia', author });
  };

  try {
    const api = `https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=${Math.min(20, max * 3)}&gsrsearch=${encodeURIComponent(q)}&prop=imageinfo&iiprop=url|size|mime|extmetadata`;
    const data = await fetchJson(api);
    for (const p of Object.values(data?.query?.pages || {})) addInfo(p.title, p.imageinfo?.[0]);
  } catch {}

  if (!results.length) {
    // Fallback: resolve topic title via Wikipedia opensearch, then fetch curated article media-list
    try {
      const cleanTopic = q.replace(/\b(?:svg|diagram|vector|illustration)\b/gi, '').trim() || q;
      const os = await fetchJson(`https://en.wikipedia.org/w/api.php?action=opensearch&format=json&limit=2&search=${encodeURIComponent(cleanTopic)}`);
      const pageTitle = os?.[1]?.[0];
      if (pageTitle) {
        const ml = await fetchJson(`https://en.wikipedia.org/api/rest_v1/page/media-list/${encodeURIComponent(pageTitle.replace(/ /g, '_'))}`);
        const titles = (ml?.items || []).filter((it) => it.type === 'image' && it.title).map((it) => it.title).slice(0, 12);
        if (titles.length) {
          const infoData = await fetchJson(`https://commons.wikimedia.org/w/api.php?action=query&format=json&titles=${encodeURIComponent(titles.join('|'))}&prop=imageinfo&iiprop=url|size|mime|extmetadata`);
          for (const p of Object.values(infoData?.query?.pages || {})) addInfo(p.title, p.imageinfo?.[0]);
        }
      }
    } catch {}
  }

  results.sort((a, b) => (b.mime === 'image/svg+xml' ? 1 : 0) - (a.mime === 'image/svg+xml' ? 1 : 0));
  const top = results.slice(0, max);
  if (!top.length) return `No CC0/Public-Domain/CC-BY Wikimedia files found for "${q}". Try a simpler topic title (e.g. "Human heart" or "Action potential").`;
  return `License-safe Wikimedia results for "${q}":\n` + top.map((r, i) =>
    `${i + 1}. ${r.title} [${r.mime === 'image/svg+xml' ? 'SVG' : r.mime}, ${r.w}x${r.h}, ${r.license}${r.author ? `, by ${r.author}` : ''}]\n   url: ${r.url}`,
  ).join('\n');
}

const isDarkHex = (hex) => {
  const h = hex.replace('#', '');
  const [r, g, b] = h.length === 3 ? [...h].map((c) => parseInt(c + c, 16)) : [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return r <= 56 && g <= 56 && b <= 56;
};

/** Adapts black-on-white scientific SVGs to sit cleanly on Grademaxx's pure matte #000 board. */
export function adaptSvgForDarkBoard(svg, { stripText = false } = {}) {
  let out = String(svg);
  // Strip full-canvas white backdrop rects whether fill is an attribute or inside style="..."
  out = out.replace(/<rect\b[^>]*>/gi, (tag) => (
    /width=["']100%["']/i.test(tag) && /(?:fill=["'](?:#fff(?:fff)?|white|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\))["']|style=["'][^"']*fill\s*:\s*(?:#fff(?:fff)?|white|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\)))/i.test(tag)
      ? '' : tag
  ));
  if (stripText) out = out.replace(/<text\b[\s\S]*?<\/text>/gi, '');
  const liftColor = (val) => {
    const v = val.trim();
    if (/^black$/i.test(v)) return '#f4f4f1';
    if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(v) && isDarkHex(v)) return '#f4f4f1';
    const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(v);
    if (m && +m[1] <= 56 && +m[2] <= 56 && +m[3] <= 56) return m[4] != null ? `rgba(244,244,241,${m[4]})` : '#f4f4f1';
    return val;
  };
  out = out
    .replace(/\b(stroke|fill)=(["'])([^"']+)\2/gi, (all, k, q, val) => `${k}=${q}${liftColor(val)}${q}`)
    .replace(/(stroke|fill)\s*:\s*([^;}"']+)/gi, (all, k, val) => `${k}:${liftColor(val)}`);
  return out;
}

/** Downloads one verified Wikimedia or PubChem asset into <dir>/assets/ and logs attribution. */
export async function fetchMedia(dir, { url, saveAs, darkModeSvg = true, stripText = false }) {
  let parsed;
  try { parsed = new URL(String(url || '')); } catch { throw Object.assign(new Error('Invalid URL'), { status: 400 }); }
  if (parsed.protocol !== 'https:' || !ALLOWED_HOSTS.has(parsed.hostname)) {
    throw Object.assign(new Error(`Host "${parsed.hostname}" is not allowed; only Wikimedia Commons and PubChem URLs are permitted.`), { status: 400 });
  }
  const cleanName = String(saveAs || '').replace(/[^a-z0-9._-]/gi, '-').replace(/^-+/, '');
  if (!cleanName || !/\.(?:svg|png|jpg|jpeg|webp)$/i.test(cleanName)) {
    throw Object.assign(new Error('saveAs must end in .svg, .png, .jpg, or .webp'), { status: 400 });
  }

  const res = await fetch(parsed.href, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(25_000) });
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);

  const assetsDir = join(dir, 'assets');
  mkdirSync(assetsDir, { recursive: true });
  const ext = extname(cleanName).toLowerCase();
  let finalBuf, extraInfo = '';

  // PubChem 2D JSON -> crisp dark-board Grademaxx SVG
  if (parsed.hostname === 'pubchem.ncbi.nlm.nih.gov' && ext === '.svg') {
    const json = await res.json();
    const svg = pubchem2dToSvg(json?.PC_Compounds?.[0]);
    finalBuf = Buffer.from(svg, 'utf8');
    const vb = /viewBox=["']([^"']+)["']/i.exec(svg)?.[1] || 'none';
    const ids = [...svg.matchAll(/<g\b[^>]*\bid=["']([^"']+)["']/gi)].map((m) => m[1]).slice(0, 20);
    extraInfo = ` | PubChem 2D SVG | viewBox="${vb}" | layers: ${ids.join(', ')}`;
  } else {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 5 * 1024 * 1024) throw Object.assign(new Error('Asset exceeds 5 MB limit'), { status: 400 });
    finalBuf = buf;
    if (ext === '.svg') {
      let text = buf.toString('utf8');
      if (darkModeSvg || stripText) text = adaptSvgForDarkBoard(text, { stripText });
      finalBuf = Buffer.from(text, 'utf8');
      const vb = /viewBox=["']([^"']+)["']/i.exec(text)?.[1] || 'none';
      const ids = [...text.matchAll(/<(?:g|path|circle|rect|ellipse|polygon)\b[^>]*\bid=["']([^"']+)["']/gi)].map((m) => m[1]).slice(0, 24);
      extraInfo = ` | viewBox="${vb}"${ids.length ? ` | layer ids: ${ids.join(', ')}` : ''}`;
    }
  }

  writeAtomicSync(join(assetsDir, cleanName), finalBuf);
  await withMetaLock(assetsDir, () => {
    const files = readdirSync(assetsDir).filter((f) => /\.(?:svg|png|jpg|jpeg|webp)$/i.test(f)).sort();
    writeAtomicSync(join(assetsDir, 'manifest.json'), JSON.stringify(files, null, 2));
    const creditsPath = join(assetsDir, 'credits.json');
    const credits = existsSync(creditsPath) ? JSON.parse(readFileSync(creditsPath, 'utf8')) : {};
    credits[cleanName] = { url: parsed.href, host: parsed.hostname, fetchedAt: new Date().toISOString() };
    writeAtomicSync(creditsPath, JSON.stringify(credits, null, 2));
  });

  return `Saved assets/${cleanName} (${finalBuf.length} B${extraInfo}). Use env.svgAsset("${cleanName}") for inline SVG or env.asset("${cleanName}") for <img>.`;
}
