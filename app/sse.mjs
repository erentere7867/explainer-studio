const HEARTBEAT_MS = 20e3;
const MAX_BACKPRESSURE = 8e6;

function formatEvent(event, data, id = null) {
  const payload = typeof data === 'string' ? data : JSON.stringify(data);
  return `${id == null ? '' : `id: ${id}\n`}event: ${event}\ndata: ${payload}\n\n`;
}

/**
 * Manages per-user Server-Sent Events (SSE) streams with 20-second keepalive pings
 * and backpressure eviction.
 */
export function createSseHub({ heartbeatMs = HEARTBEAT_MS, maxPerUser = 12, maxTotal = Number(process.env.APP_MAX_SSE || 2000) } = {}) {
  const clients = new Map(); // userId -> Set<ServerResponse>

  function countAll() {
    let n = 0;
    for (const set of clients.values()) n += set.size;
    return n;
  }

  function removeClient(userId, res) {
    const set = clients.get(userId);
    if (!set) return;
    set.delete(res);
    if (!set.size) clients.delete(userId);
  }

  function safeWrite(userId, res, chunk) {
    if (res.writableEnded || res.destroyed) {
      removeClient(userId, res);
      return;
    }
    if (res.writableLength > MAX_BACKPRESSURE) {
      removeClient(userId, res);
      res.destroy();
      return;
    }
    res.write(chunk);
  }

  const timer = setInterval(() => {
    const msg = `: ping\n\n${formatEvent('ping', {})}`;
    for (const [userId, set] of clients) {
      for (const res of set) safeWrite(userId, res, msg);
    }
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
      req.socket?.setNoDelay?.(true);
      req.socket?.setTimeout?.(0);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'X-Content-Type-Options': 'nosniff',
      });
      res.flushHeaders?.();

      let set = clients.get(uid);
      if (!set) {
        set = new Set();
        clients.set(uid, set);
      }
      while (set.size >= maxPerUser) {
        const oldest = set.values().next().value;
        set.delete(oldest);
        if (oldest && !oldest.writableEnded && !oldest.destroyed) oldest.end();
      }
      set.add(res);

      const cleanup = () => removeClient(uid, res);
      res.on('close', cleanup);
      res.on('error', cleanup);

      safeWrite(uid, res, 'retry: 3000\n\n');
      for (const item of initialEvents) {
        if (!item?.event) continue;
        safeWrite(uid, res, formatEvent(item.event, item.data ?? {}, item.id ?? null));
      }
      return res;
    },

    pushToUser(userId, event, data, id = null) {
      const uid = String(userId || 'owner');
      const set = clients.get(uid);
      if (!set?.size) return;
      const msg = formatEvent(event, data, id);
      for (const res of set) safeWrite(uid, res, msg);
    },

    pushAll(event, data, id = null) {
      const msg = formatEvent(event, data, id);
      for (const [uid, set] of clients) {
        for (const res of set) safeWrite(uid, res, msg);
      }
    },

    clientCount(userId) {
      if (userId != null) return clients.get(String(userId))?.size || 0;
      return countAll();
    },

    closeAll() {
      clearInterval(timer);
      for (const set of clients.values()) {
        for (const res of set) {
          if (!res.writableEnded && !res.destroyed) res.end();
        }
      }
      clients.clear();
    },
  };
}
