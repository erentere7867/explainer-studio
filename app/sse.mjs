// Per-user Server-Sent Events hub with keepalive pings and backpressure eviction.
import { startSse } from './http.mjs';

const MAX_BACKPRESSURE = 2 * 1024 * 1024;
const formatEvent = (event, data, id = null) => `${id == null ? '' : `id: ${id}\n`}event: ${event}\ndata: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`;

export function createSseHub({ heartbeatMs = 20e3, maxPerUser = 12, maxTotal = Number(process.env.APP_MAX_SSE || 2000) } = {}) {
  const clients = new Map();
  const countAll = () => [...clients.values()].reduce((n, s) => n + s.size, 0);
  const remove = (uid, res) => { const set = clients.get(uid); if (!set) return; set.delete(res); if (!set.size) clients.delete(uid); };
  const safeWrite = (uid, res, chunk) => {
    if (res.writableEnded || res.destroyed) return remove(uid, res);
    if (res.writableLength > MAX_BACKPRESSURE) { remove(uid, res); return res.destroy(); }
    res.write(chunk);
  };

  const timer = setInterval(() => {
    const msg = `: ping\n\n${formatEvent('ping', {})}`;
    for (const [uid, set] of clients) for (const res of set) safeWrite(uid, res, msg);
  }, heartbeatMs);
  timer.unref?.();

  return {
    addClient(userId, req, res, initialEvents = []) {
      const uid = String(userId || 'owner');
      if (countAll() >= maxTotal) {
        if (!res.headersSent && !res.writableEnded && !res.destroyed) {
          res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ error: 'too many open streams' }));
        }
        return res;
      }
      startSse(req, res);
      let set = clients.get(uid);
      if (!set) clients.set(uid, (set = new Set()));
      while (set.size >= maxPerUser) {
        const oldest = set.values().next().value;
        set.delete(oldest);
        if (oldest && !oldest.writableEnded && !oldest.destroyed) oldest.end();
      }
      set.add(res);
      const cleanup = () => remove(uid, res);
      res.on('close', cleanup); res.on('error', cleanup);
      safeWrite(uid, res, 'retry: 3000\n\n');
      for (const it of initialEvents) if (it?.event) safeWrite(uid, res, formatEvent(it.event, it.data ?? {}, it.id ?? null));
      return res;
    },
    pushToUser(userId, event, data, id = null) {
      const uid = String(userId || 'owner'), set = clients.get(uid);
      if (!set?.size) return;
      const msg = formatEvent(event, data, id);
      for (const res of set) safeWrite(uid, res, msg);
    },
    pushAll(event, data, id = null) {
      const msg = formatEvent(event, data, id);
      for (const [uid, set] of clients) for (const res of set) safeWrite(uid, res, msg);
    },
    clientCount: (userId) => (userId != null ? clients.get(String(userId))?.size || 0 : countAll()),
    closeAll() {
      clearInterval(timer);
      for (const set of clients.values()) for (const res of set) if (!res.writableEnded && !res.destroyed) res.end();
      clients.clear();
    },
  };
}
