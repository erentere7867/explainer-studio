import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { createGzip, gzip } from 'node:zlib';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.wav': 'audio/wav',
  '.srt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

const COMPRESSIBLE_EXT = new Set(['.html', '.js', '.mjs', '.css', '.svg', '.json', '.srt', '.webmanifest']);
const wantsGzip = (req) => /\bgzip\b/i.test(String(req?.headers?.['accept-encoding'] || ''));

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'self'; object-src 'none'; base-uri 'self'";

/** Applies standard defensive security headers (including CSP) to an HTTP response. */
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
  const useGzip = code !== 204 && code !== 304 && !headers['Content-Encoding']
    && buf.length >= 1024 && buf.length <= 4 * 1024 * 1024 && wantsGzip(res?.req);
  const finish = (body, compressed) => {
    if (res.destroyed || res.writableEnded || res.headersSent) return;
    res.writeHead(code, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      ...(compressed && { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' }),
      'Content-Length': body.length,
      ...headers,
    });
    if (res?.req?.method === 'HEAD') return res.end();
    res.end(body);
  };
  if (useGzip) {
    gzip(buf, { level: 4 }, (err, compressed) => {
      if (err) finish(buf, false);
      else finish(compressed, true);
    });
    return;
  }
  finish(buf, false);
}

/** Sends a JSON (or string/Buffer) response with security headers and optional gzip. */
export function send(res, code, data, headers = {}) {
  const raw = typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data);
  sendPayload(res, code, 'application/json; charset=utf-8', raw, headers);
}

/** Sends an HTML response with security headers and optional gzip. */
export function sendHtml(res, code, html, headers = {}) {
  sendPayload(res, code, 'text/html; charset=utf-8', html, headers);
}

/** Reads up to `maxBytes` from the request body into a Buffer. */
export async function readBody(req, maxBytes = 1024 * 1024) {
  const lenHeader = Number(req.headers?.['content-length']);
  if (Number.isFinite(lenHeader) && lenHeader > maxBytes) {
    throw httpError(413, 'request too large');
  }
  let seen = 0;
  const chunks = [];
  for await (const chunk of req) {
    seen += chunk.length;
    if (seen > maxBytes) {
      throw httpError(413, 'request too large');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Reads and parses a JSON request body (returns `{}` for an empty body). */
export async function readJson(req, maxBytes = 1024 * 1024) {
  const buf = await readBody(req, maxBytes);
  const text = buf.toString('utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw httpError(400, 'invalid JSON');
  }
}

/** Parses a multipart/form-data request body with streaming size enforcement via Transform. */
export async function parseMultipart(req, maxBytes = 64 * 1024 * 1024) {
  const lenHeader = Number(req.headers?.['content-length']);
  if (Number.isFinite(lenHeader) && lenHeader > maxBytes) {
    throw httpError(413, 'request too large');
  }
  let seen = 0;
  let exceeded = false;
  const limiter = new Transform({
    transform(chunk, _enc, cb) {
      seen += chunk.length;
      if (seen > maxBytes) {
        exceeded = true;
        const err = httpError(413, 'request too large');
        req.unpipe(limiter);
        req.resume();
        cb(err);
        return;
      }
      cb(null, chunk);
    },
  });
  req.on('error', (err) => limiter.destroy(err));
  req.pipe(limiter);
  try {
    return await new Request('http://local/', {
      method: req.method || 'POST',
      headers: req.headers,
      body: Readable.toWeb(limiter),
      duplex: 'half',
    }).formData();
  } catch (err) {
    if (exceeded || err?.status === 413 || err?.cause?.status === 413) throw httpError(413, 'request too large');
    throw httpError(400, err?.message || 'invalid multipart payload');
  }
}

/**
 * Serves a static or media file with HEAD, ETag/304, and HTTP Range/206 support
 * for audio/video scrubbing.
 */
export async function serveFile(req, res, file, { cacheControl, maxAge } = {}) {
  const st = await stat(file).catch(() => null);
  if (!st?.isFile()) return send(res, 404, { error: 'not found' });

  const ext = extname(file).toLowerCase();
  const type = MIME_TYPES[ext] || 'application/octet-stream';
  const size = st.size;
  const compressible = COMPRESSIBLE_EXT.has(ext) && size >= 1024;
  const useGzip = !req.headers.range && compressible && wantsGzip(req);
  const etag = `"${size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}${useGzip ? '-gz' : ''}"`;
  const cache = cacheControl ?? (type.startsWith('text/html') ? 'no-store' : `max-age=${maxAge ?? 300}`);

  securityHeaders(req, res);

  if (req.headers['if-none-match'] === etag && !req.headers.range) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': cache, ...(compressible && { Vary: 'Accept-Encoding' }) });
    return res.end();
  }

  const rangeHeader = req.headers.range;
  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader).trim());
    if (!match) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    let start;
    let end = size - 1;
    if (match[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(end, Number(match[2]));
    } else {
      const suffix = Number(match[2]);
      start = suffix ? Math.max(0, size - suffix) : size;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || end < start) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    res.writeHead(206, {
      'Content-Type': type,
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      ETag: etag,
      'Cache-Control': cache,
    });
    if (req.method === 'HEAD') return res.end();
    return createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  }

  if (useGzip) {
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Encoding': 'gzip',
      Vary: 'Accept-Encoding',
      ETag: etag,
      'Cache-Control': cache,
    });
    if (req.method === 'HEAD') return res.end();
    const src = createReadStream(file);
    const gz = createGzip({ level: 6 });
    const abort = () => { src.destroy(); gz.destroy(); res.destroy(); };
    src.on('error', abort);
    gz.on('error', abort);
    res.on('close', () => { src.destroy(); gz.destroy(); });
    return src.pipe(gz).pipe(res);
  }

  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': size,
    'Accept-Ranges': 'bytes',
    ETag: etag,
    'Cache-Control': cache,
    ...(compressible && { Vary: 'Accept-Encoding' }),
  });
  if (req.method === 'HEAD') return res.end();
  return createReadStream(file).on('error', () => res.destroy()).pipe(res);
}
