// Shared atomic file I/O, JSON reading, per-key serialization, ffmpeg piping, and bounded LRU cache.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let tmpSeq = 0;

export async function writeAtomic(path, data) {
  const tmp = `${path}.${process.pid}.${++tmpSeq}.tmp`;
  try { await writeFile(tmp, data); await rename(tmp, path); }
  catch (e) { await rm(tmp, { force: true }).catch(() => {}); throw e; }
}

export function writeAtomicSync(path, data) {
  const tmp = `${path}.${process.pid}.${++tmpSeq}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

export const readJsonSafe = async (path, fallback = null) => { try { return JSON.parse(await readFile(path, 'utf8')); } catch { return fallback; } };
export const readJsonSafeSync = (path, fallback = null) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; } };

export function serially() {
  const tails = new Map();
  return (key, fn) => {
    const next = (tails.get(key) || Promise.resolve()).catch(() => {}).then(fn);
    const tail = next.catch(() => {});
    tails.set(key, tail);
    tail.finally(() => { if (tails.get(key) === tail) tails.delete(key); });
    return next;
  };
}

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

/** A lesson folder's settings: lesson.json (what the app writes) or lesson.mjs (a hand-written lesson); null if neither. */
export async function loadLessonFile(dir) {
  if (existsSync(join(dir, 'lesson.json'))) return JSON.parse(readFileSync(join(dir, 'lesson.json'), 'utf8'));
  return existsSync(join(dir, 'lesson.mjs')) ? (await import(pathToFileURL(join(dir, 'lesson.mjs')))).default : null;
}
