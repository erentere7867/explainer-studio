// Files written whole or not at all, JSON read without throwing, ffmpeg on a pipe, and a bounded cache.
import { spawn } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

let tmpSeq = 0;

export function writeAtomicSync(path, data) {
  const tmp = `${path}.${process.pid}.${++tmpSeq}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

export const readJsonSafe = async (path, fallback = null) => { try { return JSON.parse(await readFile(path, 'utf8')); } catch { return fallback; } };
export const readJsonSafeSync = (path, fallback = null) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; } };

export function createLruCache(max = 256) {
  const map = new Map();
  const get = (k) => { if (!map.has(k)) return undefined; const v = map.get(k); map.delete(k); map.set(k, v); return v; };
  const set = (k, v) => { if (map.has(k)) map.delete(k); else if (map.size >= max) map.delete(map.keys().next().value); map.set(k, v); return v; };
  return {
    get, set,
    getOrSet: (k, compute) => (map.has(k) ? get(k) : set(k, compute())),
    delete: (k) => map.delete(k),
    get size() { return map.size; },
  };
}

export function ffmpegPipe(args, input, { stdout = false } = {}) {
  return new Promise((ok, fail) => {
    const p = spawn('ffmpeg', args, { stdio: ['pipe', stdout ? 'pipe' : 'ignore', 'pipe'] });
    const out = stdout ? [] : null, err = [];
    if (stdout) p.stdout.on('data', (c) => out.push(c));
    p.stderr.on('data', (c) => err.push(c));
    p.on('error', fail);
    p.on('close', (code) => (code === 0 ? ok(stdout ? Buffer.concat(out) : undefined)
      : fail(new Error(`ffmpeg exited ${code}: ${Buffer.concat(err).toString().trim().slice(0, 300)}`))));
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
}

