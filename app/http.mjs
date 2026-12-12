// HTTP response, body parsing, streaming (SSE / NDJSON), and Range/ETag/gzip static file helpers.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { createGzip, gzip } from 'node:zlib';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4', '.wav': 'audio/wav', '.srt': 'text/plain; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.svg', '.json', '.srt', '.webmanifest']);
const wantsGzip = (req) => /\bgzip\b/i.test(String(req?.headers?.['accept-encoding'] || ''));
// Paddle.js (web checkout) loads from Paddle's CDN and opens its card form in Paddle's own frame.
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.paddle.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' https://*.paddle.com; frame-src https://buy.paddle.com https://sandbox-buy.paddle.com; frame-ancestors 'self'; object-src 'none'; base-uri 'self'";

export const httpError = (status, message) => Object.assign(new Error(message), { status });
export const clampTz = (v) => Math.max(-840, Math.min(840, Number(v) || 0));

export function securityHeaders(_req, res) {
  if (typeof res?.setHeader !== 'function') return;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', CSP);
}

function sendPayload(res, code, contentType, data, headers = {}) {
  securityHeaders(res?.req || null, res);
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
  const useGzip = code !== 204 && code !== 304 && !headers['Content-Encoding'] && buf.length >= 1024 && buf.length <= 4 * 1024 * 1024 && wantsGzip(res?.req);
  const finish = (body, gz) => {
    if (res.destroyed || res.writableEnded || res.headersSent) return;
    res.writeHead(code, {
      'Content-Type': contentType, 'Cache-Control': 'no-store',
      ...(gz && { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' }), 'Content-Length': body.length, ...headers,
    });
    res.end(res?.req?.method === 'HEAD' ? undefined : body);
  };
  if (useGzip) gzip(buf, { level: 4 }, (err, out) => finish(err ? buf : out, !err));
  else finish(buf, false);
}

export const send = (res, code, data, headers = {}) => sendPayload(res, code, 'application/json; charset=utf-8', typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data), headers);
export const reply = (res, code, data, headers = {}) => (send(res, code, data, headers), true);
export const sendHtml = (res, code, html, headers = {}) => sendPayload(res, code, 'text/html; charset=utf-8', html, headers);

export function startNdjson(res) {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Accel-Buffering': 'no' });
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
  const useGzip = !req.headers.range && compressible && wantsGzip(req);
  const etag = `"${size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}${useGzip ? '-gz' : ''}"`;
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
    return req.method === 'HEAD' ? res.end() : createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  }
  if (useGzip) {
    res.writeHead(200, { 'Content-Type': type, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', ETag: etag, 'Cache-Control': cache });
    if (req.method === 'HEAD') return res.end();
    const src = createReadStream(file), gz = createGzip({ level: 6 });
    const abort = () => { src.destroy(); gz.destroy(); res.destroy(); };
    src.on('error', abort); gz.on('error', abort); res.on('close', () => { src.destroy(); gz.destroy(); });
    return src.pipe(gz).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes', ETag: etag, 'Cache-Control': cache, ...(compressible && { Vary: 'Accept-Encoding' }) });
  return req.method === 'HEAD' ? res.end() : createReadStream(file).on('error', () => res.destroy()).pipe(res);
}
