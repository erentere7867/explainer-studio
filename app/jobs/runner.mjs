// Work outside the server's own process: the lesson engine, watched so that one that hangs is stopped, and small commands.
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { parseEvent } from '../../engine/events.mjs';

const READING = 4; // uploads read at once
const killTree = (child, sig = 'SIGTERM') => { if (child?.pid) try { process.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch {} } };

export function createRunner({ root, engine, watchdogMs }) {
  const children = new Set(), waiting = [];
  let busy = 0;
  const pump = () => { while (busy < READING && waiting.length) { busy++; Promise.resolve().then(waiting.shift()).catch((e) => console.error(e)).finally(() => { busy--; pump(); }); } };

  /** Runs the engine; resolves with { code, stalled, lastError } when it is over. It may take as long as it wants, but not go silent. */
  function runEngine(args, { onEvent = () => {}, log = null } = {}) {
    return new Promise((done) => {
      const child = spawn(process.execPath, [resolve(root, engine), ...args], { cwd: root, detached: true });
      children.add(child);
      log?.write(`--- ${new Date().toISOString()}\n`);
      let last = Date.now(), stalled = false, lastError = null;
      const watchdog = setInterval(() => {
        if (Date.now() - last < watchdogMs) return;
        stalled = true; clearInterval(watchdog);
        killTree(child); setTimeout(() => killTree(child, 'SIGKILL'), 5000).unref();
      }, Math.min(30e3, Math.max(50, watchdogMs / 4)));
      for (const [from, isErr] of [[child.stdout, false], [child.stderr, true]]) {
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
      }
      child.on('error', (e) => { lastError = e.message; });
      child.on('close', (code) => { clearInterval(watchdog); children.delete(child); done({ code: code ?? -1, stalled, lastError }); });
    });
  }
  const runCmd = (cmd, args) => new Promise((done) => {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    children.add(child);
    child.on('close', (code) => { children.delete(child); done(code); });
    child.on('error', () => { children.delete(child); done(-1); });
  });
  return { enqueue(task) { waiting.push(task); pump(); }, runEngine, runCmd, killAll: () => { for (const c of children) killTree(c); } };
}
