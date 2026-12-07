// Subprocess execution, heartbeat-aware watchdog, and isolated multi-lane work queues
// (model / narrate / snapshot / render) so MP4 renders never block snapshots or re-narrations.
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseEvent } from '../../engine/events.mjs';

export function createRunner({ root, dataDir, engine, outPrefix, watchdogMs, parallel = 3, onTaskFail, onQueueShift }) {
  const children = new Set();
  const lines = {
    model: { items: [], running: 0, limit: parallel },
    narrate: { items: [], running: 0, limit: 2 },
    snapshot: { items: [], running: 0, limit: 2 },
    render: { items: [], running: 0, limit: 1 },
  };

  const logFile = (id, name) => join(dataDir, 'jobs', id, 'logs', `${name}.log`);

  async function openLog(id, name) {
    await mkdir(join(dataDir, 'jobs', id, 'logs'), { recursive: true });
    return createWriteStream(logFile(id, name), { flags: 'a' });
  }

  function position(jobId, part) {
    for (const q of Object.values(lines)) {
      const i = q.items.findIndex((t) => t.job === jobId && t.part === part);
      if (i >= 0) return i + 1;
    }
    return 0;
  }

  function queueStats() {
    let running = 0, queued = 0;
    for (const q of Object.values(lines)) {
      running += q.running;
      queued += q.items.length;
    }
    return { running, queued };
  }

  function pump(line) {
    const q = lines[line] || lines.model;
    while (q.running < q.limit && q.items.length) {
      const task = q.items.shift();
      q.running++;
      for (const t of q.items) onQueueShift?.(t.job);
      Promise.resolve()
        .then(task)
        .catch((e) => {
          console.error(e);
          onTaskFail?.(task, e);
        })
        .finally(() => {
          q.running--;
          pump(line);
        });
    }
  }

  function enqueue(task, line = 'model') {
    const target = lines[line] ? line : 'model';
    lines[target].items.push(task);
    pump(target);
  }

  function runCli(args, { onEvent = () => {}, log = null, signal } = {}) {
    return new Promise((done) => {
      const child = spawn(process.execPath, [engine, ...args], {
        cwd: root,
        env: { ...process.env, EXPLAINER_OUT_PREFIX: outPrefix },
        signal,
      });
      children.add(child);
      log?.write(`--- ${new Date().toISOString()} ${args.join(' ')}\n`);
      let last = Date.now(), stalled = false, lastError = null;
      const watchdog = setInterval(() => {
        if (Date.now() - last < watchdogMs) return;
        stalled = true;
        clearInterval(watchdog);
        log?.write(`--- nothing for ${watchdogMs / 60e3} min: stopped by the server\n`);
        child.kill('SIGTERM');
        setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        }, 5000).unref();
      }, Math.min(30e3, Math.max(50, watchdogMs / 4)));
      const read = (from, isErr) => {
        let buf = '';
        const handleLine = (l) => {
          if (!l.trim()) return;
          const e = !isErr && parseEvent(l);
          if (e) {
            // Heartbeats refresh `last` above without triggering unnecessary job state writes/broadcasts.
            if (e.type !== 'heartbeat') onEvent(e);
            return;
          }
          if (isErr) lastError = l.trim().slice(0, 300);
          log?.write(`${l}\n`);
        };
        from.setEncoding('utf8');
        from.on('data', (d) => {
          last = Date.now();
          buf += d;
          const ls = buf.split('\n');
          buf = ls.pop();
          ls.forEach(handleLine);
        });
        from.on('end', () => { handleLine(buf); buf = ''; });
      };
      read(child.stdout, false);
      read(child.stderr, true);
      child.on('error', (e) => { lastError = e.message; });
      child.on('close', (code) => {
        clearInterval(watchdog);
        children.delete(child);
        done({ code: code ?? -1, stalled, lastError });
      });
    });
  }

  function runCmd(cmd, args) {
    return new Promise((done) => {
      const child = spawn(cmd, args, { stdio: 'ignore' });
      children.add(child);
      child.on('close', (code) => { children.delete(child); done(code); });
      child.on('error', () => { children.delete(child); done(-1); });
    });
  }

  function killAll() {
    for (const c of children) {
      try { c.kill('SIGTERM'); } catch {}
    }
  }

  return { logFile, openLog, position, queueStats, enqueue, runCli, runCmd, killAll };
}
