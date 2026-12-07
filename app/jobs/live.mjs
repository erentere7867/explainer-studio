// Live lesson SSE broadcaster: streams newly-built board segments as soon as they finish.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { liveFeedAsync } from '../../engine/ai/live.mjs';

export function createLiveWatcher({ partDir }) {
  const watching = new Map(); // dir -> Set<{ stream, next }>

  async function pushLive(dir, lesson, published = 0, tries = 0) {
    const ws = watching.get(dir);
    if (!ws?.size) return;
    let feed;
    try { feed = await liveFeedAsync(dir, Math.min(...[...ws].map((w) => w.next))); } catch { feed = null; }
    if (!feed || !ws.size) return;
    if (feed.built < published && tries < 20) setTimeout(() => { pushLive(dir, lesson, published, tries + 1); }, 100);
    const status = feed.status === 'building' && lesson?.status === 'failed' ? 'failed' : feed.status;
    const msg = `event: status\ndata: ${JSON.stringify({ status, built: feed.built, total: feed.total, error: feed.error ?? lesson?.error ?? null })}\n\n`;
    for (const w of ws) {
      for (const seg of feed.segments) {
        if (seg.k === w.next) {
          w.stream.write(`id: ${seg.k}\nevent: segment\ndata: ${JSON.stringify(seg)}\n\n`);
          w.next++;
        }
      }
      w.stream.write(msg);
      if (status !== 'building') w.stream.end();
    }
  }

  function watchLive(req, res, job, part, from) {
    const dir = partDir(job.id, part);
    if (!existsSync(join(dir, 'live.json'))) return false;
    req.socket?.setNoDelay?.(true);
    req.socket?.setTimeout?.(0);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    });
    const w = { next: from };
    if (!watching.has(dir)) watching.set(dir, new Set());
    const ws = watching.get(dir);
    const ping = setInterval(() => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ping\ndata: ${Date.now()}\n\n`);
    }, 20e3);
    ping.unref?.();
    w.stream = {
      write(chunk) {
        if (res.writableEnded || res.destroyed) return;
        if (res.writableLength > 8e6) res.destroy();
        else res.write(chunk);
      },
      end() {
        clearInterval(ping);
        if (!res.writableEnded && !res.destroyed) res.end();
      },
    };
    w.stream.write('retry: 3000\n\n');
    res.on('close', () => {
      clearInterval(ping);
      ws.delete(w);
      if (!ws.size && watching.get(dir) === ws) watching.delete(dir);
    });
    ws.add(w);
    pushLive(dir, job.lessons?.[part]);
    return true;
  }

  return { pushLive, watchLive };
}
