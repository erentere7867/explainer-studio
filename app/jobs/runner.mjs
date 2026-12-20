// Subprocess runner with heartbeat-aware watchdog and isolated work lanes (extract/model/narrate/snapshot/render).
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseEvent } from '../../engine/events.mjs';

const posix = process.platform !== 'win32';
const killTree = (child, sig = 'SIGTERM') => {
  if (!child?.pid) return;
  if (posix) {
    try { process.kill(-child.pid, sig); return; } catch {}
  }
  try { child.kill(sig); } catch {}
};

export function createRunner({ root, dataDir, engine, outDir, watchdogMs, parallel = 3, onTaskFail, onQueueShift }) {
  const children = new Set();
  const lines = {
    extract: { items: [], running: 0, limit: 4 },
    model: { items: [], running: 0, limit: parallel },
    narrate: { items: [], running: 0, limit: 2 },
    snapshot: { items: [], running: 0, limit: 2 },
    render: { items: [], running: 0, limit: 1 },
  };

  async function openLog(id, name) {
    const dir = join(dataDir, 'jobs', id, 'logs');
    await mkdir(dir, { recursive: true });
    return createWriteStream(join(dir, `${name}.log`), { flags: 'a' });
  }

  function position(jobId, part) {
    for (const q of Object.values(lines)) { const i = q.items.findIndex((t) => t.job === jobId && t.part === part); if (i >= 0) return i + 1; }
    return 0;
  }

  function queueStats() {
    let running = 0, queued = 0;
    for (const q of Object.values(lines)) { running += q.running; queued += q.items.length; }
    return { running, queued };
  }

  function pump(line) {
    const q = lines[line] || lines.model;
    while (q.running < q.limit && q.items.length) {
      const task = q.items.shift();
      q.running++;
      for (const t of q.items) onQueueShift?.(t.job);
      Promise.resolve().then(task).catch((e) => { console.error(e); onTaskFail?.(task, e); }).finally(() => { q.running--; pump(line); });
    }
  }

  function enqueue(task, line = 'model') { const target = lines[line] ? line : 'model'; lines[target].items.push(task); pump(target); }

  function runCli(args, { onEvent = () => {}, log = null, signal } = {}) {
    if (signal?.aborted) return Promise.resolve({ code: -1, stalled: false, lastError: 'aborted' });
    return new Promise((done) => {
      const child = spawn(process.execPath, [engine, ...args], { cwd: root, env: { ...process.env, EXPLAINER_OUT_DIR: outDir }, detached: posix });
      children.add(child);
      log?.write(`--- ${new Date().toISOString()} ${args.join(' ')}\n`);
      let last = Date.now(), stalled = false, lastError = null, killTimer = null;
      const stopChild = () => {
        killTree(child, 'SIGTERM');
        killTimer ||= setTimeout(() => { if (child.exitCode === null && child.signalCode === null) killTree(child, 'SIGKILL'); }, 5000);
        killTimer.unref?.();
      };
      const onAbort = () => { lastError ||= 'aborted'; stopChild(); };
      signal?.addEventListener('abort', onAbort, { once: true });
      const watchdog = setInterval(() => {
        if (Date.now() - last < watchdogMs) return;
        stalled = true; clearInterval(watchdog);
        log?.write(`--- nothing for ${watchdogMs / 60e3} min: stopped by the server\n`);
        stopChild();
      }, Math.min(30e3, Math.max(50, watchdogMs / 4)));
      const read = (from, isErr) => {
        let buf = '';
        const handle = (l) => {
          if (!l.trim()) return;
          const e = !isErr && parseEvent(l);
          if (e) { if (e.type !== 'heartbeat') onEvent(e); return; }
          if (isErr) lastError = l.trim().slice(0, 300);
          log?.write(`${l}\n`);
        };
        from.setEncoding('utf8');
        from.on('data', (d) => { last = Date.now(); buf += d; const ls = buf.split('\n'); buf = ls.pop(); ls.forEach(handle); });
        from.on('end', () => { handle(buf); buf = ''; });
      };
      read(child.stdout, false); read(child.stderr, true);
      child.on('error', (e) => { lastError = e.message; });
      child.on('close', (code) => {
        clearInterval(watchdog);
        if (killTimer) clearTimeout(killTimer);
        signal?.removeEventListener('abort', onAbort);
        children.delete(child);
        done({ code: code ?? -1, stalled, lastError });
      });
    });
  }

  const runCmd = (cmd, args) => new Promise((done) => {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: posix });
    children.add(child);
    child.on('close', (code) => { children.delete(child); done(code); });
    child.on('error', () => { children.delete(child); done(-1); });
  });

  const killAll = () => { for (const c of children) killTree(c, 'SIGTERM'); };

  return { openLog, position, queueStats, enqueue, runCli, runCmd, killAll };
}
