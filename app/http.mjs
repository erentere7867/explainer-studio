// HTTP response, body parsing, streaming (SSE / NDJSON), and Range/ETag/brotli/gzip static file helpers.
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { Readable, Transform, pipeline } from 'node:stream';
import { brotliCompress, constants as Z, createGzip, gzip } from 'node:zlib';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.m4a': 'audio/mp4',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.svg', '.json', '.webmanifest']);
/** The best encoding the client takes: 'br', 'gzip', or null. */
const encodingFor = (req) => {
  const ae = String(req?.headers?.['accept-encoding'] || '');
  return /\bbr\b/i.test(ae) ? 'br' : /\bgzip\b/i.test(ae) ? 'gzip' : null;
};
const compress = (buf, enc, quality) => new Promise((ok, fail) => {
  const done = (err, out) => (err ? fail(err) : ok(out));
  if (enc === 'br') brotliCompress(buf, { params: { [Z.BROTLI_PARAM_QUALITY]: quality, [Z.BROTLI_PARAM_SIZE_HINT]: buf.length } }, done);
  else gzip(buf, { level: quality >= 9 ? 9 : 6 }, done);
});

// Compressed static files, kept per file version (path + size + mtime) and encoding, so a file is compressed once per
// deploy instead of on every request. A miss is answered at once with a fast pass (brotli 5, ~25 ms for three.js) and
// queued for the slow, smallest pass (brotli 11, ~10-20% smaller), one file at a time so the VPS's CPU stays free.
const STATIC_MAX = 8 * 1024 * 1024, CACHE_BYTES = 64 * 1024 * 1024;
const packed = new Map(), pending = new Map(), upgrades = [];
let packedBytes = 0, upgrading = false;
const remember = (key, buf) => {
  const old = packed.get(key);
  if (old) { packedBytes -= old.length; packed.delete(key); }
  packed.set(key, buf);
  packedBytes += buf.length;
  for (const [k, v] of packed) { if (packedBytes <= CACHE_BYTES) break; packed.delete(k); packedBytes -= v.length; }
};
const runUpgrades = () => {
  if (upgrading || !upgrades.length) return;
  upgrading = true;
  const { key, file, enc } = upgrades.shift();
  readFile(file).then((raw) => compress(raw, enc, 11)).then((out) => { if (packed.has(key)) remember(key, out); })
    .catch(() => {}).finally(() => { upgrading = false; setImmediate(runUpgrades); });
};
async function packedFile(file, st, enc) {
  const key = `${file}\0${st.size}\0${st.mtimeMs}\0${enc}`, hit = packed.get(key);
  if (hit) { packed.delete(key); packed.set(key, hit); return hit; }
  if (!pending.has(key)) {
    pending.set(key, readFile(file).then((raw) => compress(raw, enc, 5)).then((out) => {
      remember(key, out);
      if (enc === 'br') { upgrades.push({ key, file, enc }); runUpgrades(); }
      return out;
    }).finally(() => pending.delete(key)));
  }
  return pending.get(key);
}

/** Compress files ahead of their first request (after a deploy or restart), best quality, in the background. */
export function warmFiles(files) {
  for (const file of files) {
    stat(file).then((st) => {
      if (!st.isFile() || st.size < 1024 || st.size > STATIC_MAX || !COMPRESSIBLE.has(extname(file).toLowerCase())) return;
      for (const enc of ['br', 'gzip']) {
        const key = `${file}\0${st.size}\0${st.mtimeMs}\0${enc}`;
        if (packed.has(key)) continue;
        packedFile(file, st, enc).catch(() => {});
      }
    }).catch(() => {});
  }
}
// Paddle.js (web checkout) loads from Paddle's CDN and opens its card form in Paddle's own frame. frame-src keeps
// 'self': the lesson player is a same-origin frame, and naming only Paddle there blocks every lesson.
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.paddle.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' https://*.paddle.com; frame-src 'self' https://buy.paddle.com https://sandbox-buy.paddle.com; frame-ancestors 'self'; object-src 'none'; base-uri 'self'";

export const httpError = (status, message) => Object.assign(new Error(message), { status });
export const clampTz = (v) => Math.max(-840, Math.min(840, Number(v) || 0));

export function securityHeaders(_req, res, { hsts = false } = {}) {
  if (typeof res?.setHeader !== 'function') return;
  if (typeof res.hasHeader === 'function' && res.hasHeader('x-content-type-options')) return;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', CSP);
  if (hsts) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

function sendPayload(res, code, contentType, data, headers = {}) {
  securityHeaders(res?.req || null, res);
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
  const enc = code !== 204 && code !== 304 && !headers['Content-Encoding'] && buf.length >= 1024 && buf.length <= 4 * 1024 * 1024 ? encodingFor(res?.req) : null;
  const finish = (body, used) => {
    if (res.destroyed || res.writableEnded || res.headersSent) return;
    res.writeHead(code, {
      'Content-Type': contentType, 'Cache-Control': 'no-store',
      ...(used && { 'Content-Encoding': used, Vary: 'Accept-Encoding' }), 'Content-Length': body.length, ...headers,
    });
    res.end(res?.req?.method === 'HEAD' ? undefined : body);
  };
  // Brotli 4 costs about what gzip 4 does and comes out ~15% smaller.
  if (enc) compress(buf, enc, 4).then((out) => finish(out, enc), () => finish(buf, null));
  else finish(buf, null);
}

export const send = (res, code, data, headers = {}) => sendPayload(res, code, 'application/json; charset=utf-8', typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data), headers);
export const reply = (res, code, data, headers = {}) => (send(res, code, data, headers), true);
export const sendHtml = (res, code, html, headers = {}) => sendPayload(res, code, 'text/html; charset=utf-8', html, headers);

export function startNdjson(res) {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Accel-Buffering': 'no' });
  res.flushHeaders(); // now, not with the first event: the page knows its message arrived, and no browser sends it again
}

export function startSse(req, res, cacheControl = 'no-cache, no-transform') {
  req.socket?.setNoDelay?.(true);
  req.socket?.setTimeout?.(0);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': cacheControl,
    Connection: 'keep-alive', 'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff',
  });
  res.flushHeaders?.();
}

export async function readBody(req, maxBytes = 1024 * 1024) {
  const len = Number(req.headers?.['content-length']);
  if (Number.isFinite(len) && len > maxBytes) throw httpError(413, 'request too large');
  let seen = 0;
  const chunks = [];
  for await (const chunk of req) {
    if ((seen += chunk.length) > maxBytes) throw httpError(413, 'request too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readJson(req, maxBytes = 1024 * 1024) {
  const text = (await readBody(req, maxBytes)).toString('utf8').trim();
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw httpError(400, 'invalid JSON'); }
}

export async function parseMultipart(req, maxBytes = 64 * 1024 * 1024) {
  const len = Number(req.headers?.['content-length']);
  if (Number.isFinite(len) && len > maxBytes) throw httpError(413, 'request too large');
  let seen = 0, exceeded = false;
  const limiter = new Transform({
    transform(chunk, _enc, cb) {
      if ((seen += chunk.length) > maxBytes) {
        exceeded = true;
        req.unpipe(limiter); req.resume();
        return cb(httpError(413, 'request too large'));
      }
      cb(null, chunk);
    },
  });
  req.on('error', (err) => limiter.destroy(err));
  req.pipe(limiter);
  try {
    return await new Request('http://local/', { method: req.method || 'POST', headers: req.headers, body: Readable.toWeb(limiter), duplex: 'half' }).formData();
  } catch (err) {
    if (exceeded || err?.status === 413 || err?.cause?.status === 413) throw httpError(413, 'request too large');
    throw httpError(400, err?.message || 'invalid multipart payload');
  }
}

export async function serveFile(req, res, file, { cacheControl, maxAge } = {}) {
  const st = await stat(file).catch(() => null);
  if (!st?.isFile()) return send(res, 404, { error: 'not found' });
  const ext = extname(file).toLowerCase(), type = MIME_TYPES[ext] || 'application/octet-stream', size = st.size;
  const compressible = COMPRESSIBLE.has(ext) && size >= 1024;
  const enc = !req.headers.range && compressible ? encodingFor(req) : null;
  const etag = `"${size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}${enc === 'br' ? '-br' : enc ? '-gz' : ''}"`;
  const cache = cacheControl ?? (type.startsWith('text/html') ? 'no-store' : `max-age=${maxAge ?? 300}`);
  securityHeaders(req, res);

  if (req.headers['if-none-match'] === etag && !req.headers.range) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': cache, ...(compressible && { Vary: 'Accept-Encoding' }) });
    return res.end();
  }
  if (req.headers.range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range).trim());
    let start = m?.[1] ? Number(m[1]) : (Number(m?.[2]) ? Math.max(0, size - Number(m[2])) : size);
    let end = m?.[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
    if (!m || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || end < start) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, ETag: etag, 'Cache-Control': cache });
    return req.method === 'HEAD' ? res.end() : pipeline(createReadStream(file, { start, end }), res, () => {}); // closes the file when the reader goes away
  }
  if (enc && size <= STATIC_MAX) {
    const body = await packedFile(file, st, enc).catch(() => null);
    if (body && !res.destroyed && !res.headersSent) {
      res.writeHead(200, { 'Content-Type': type, 'Content-Encoding': enc, Vary: 'Accept-Encoding', 'Content-Length': body.length, ETag: etag, 'Cache-Control': cache });
      return res.end(req.method === 'HEAD' ? undefined : body);
    }
  }
  if (enc === 'gzip') {
    res.writeHead(200, { 'Content-Type': type, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', ETag: etag, 'Cache-Control': cache });
    if (req.method === 'HEAD') return res.end();
    const src = createReadStream(file), gz = createGzip({ level: 6 });
    const abort = () => { src.destroy(); gz.destroy(); res.destroy(); };
    src.on('error', abort); gz.on('error', abort); res.on('close', () => { src.destroy(); gz.destroy(); });
    return src.pipe(gz).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes', ETag: etag, 'Cache-Control': cache, ...(compressible && { Vary: 'Accept-Encoding' }) });
  return req.method === 'HEAD' ? res.end() : pipeline(createReadStream(file), res, () => {});
}
