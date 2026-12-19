// Live lesson SSE broadcaster: streams built board segments as they complete.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { liveFeedAsync } from '../../engine/ai/live.mjs';
import { startSse } from '../http.mjs';

export function createLiveWatcher({ partDir }) {
  const watching = new Map();

  async function pushLive(dir, lesson, published = 0, tries = 0) {
    const ws = watching.get(dir);
    if (!ws?.size) return;
    const feed = await liveFeedAsync(dir, Math.min(...[...ws].map((w) => w.next))).catch(() => null);
    if (!feed || !ws.size) return;
    if (feed.built < published && tries < 20) {
      setTimeout(() => { pushLive(dir, lesson, published, tries + 1); }, 100);
      return;
    }
    const status = feed.status === 'building' && lesson?.status === 'failed' ? 'failed' : feed.status;
    const msg = `event: status\ndata: ${JSON.stringify({ status, built: feed.built, total: feed.total, error: feed.error ?? lesson?.error ?? null })}\n\n`;
    const segMsgs = new Map();
    for (const seg of feed.segments) segMsgs.set(seg.k, `id: ${seg.k}\nevent: segment\ndata: ${JSON.stringify(seg)}\n\n`);
    for (const w of ws) {
      for (const seg of feed.segments) if (seg.k === w.next) { w.write(segMsgs.get(seg.k)); w.next++; }
      w.write(msg);
      if (status !== 'building') w.end();
    }
  }

  function watchLive(req, res, job, part, from) {
    const dir = partDir(job.id, part);
    if (!existsSync(join(dir, 'live.json'))) return false;
    startSse(req, res, 'no-store, no-transform');
    const ws = watching.get(dir) || (watching.set(dir, new Set()), watching.get(dir));
    const ping = setInterval(() => { if (!res.writableEnded && !res.destroyed) res.write(`event: ping\ndata: ${Date.now()}\n\n`); }, 20e3);
    ping.unref?.();
    const w = {
      next: from,
      write: (chunk) => { if (!res.writableEnded && !res.destroyed) { if (res.writableLength > 8e6) res.destroy(); else res.write(chunk); } },
      end: () => { clearInterval(ping); if (!res.writableEnded && !res.destroyed) res.end(); },
    };
    w.write('retry: 3000\n\n');
    res.on('close', () => { clearInterval(ping); ws.delete(w); if (!ws.size && watching.get(dir) === ws) watching.delete(dir); });
    ws.add(w);
    pushLive(dir, job.lessons?.[part]);
    return true;
  }

  return { pushLive, watchLive };
}
