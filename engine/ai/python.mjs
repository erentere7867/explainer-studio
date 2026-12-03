// Runs the solver's Python. The model never states a number it did not compute: it writes a program, the harness
// runs it, and the printed facts are what the lesson may use. EXPLAINER_PYTHON_SANDBOX picks the boundary:
//   docker   a throwaway container (services/python-sandbox): no network, read-only root, no capabilities,
//            no-new-privileges, memory / CPU / process limits. The production setting.
//   1        bubblewrap namespaces with prlimit, on the host.
//   unset    a plain subprocess with a timeout and an import list: standalone CLI runs on trusted inputs only.
// Every mode: 15 s, at most 1 MB of output.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PYTHON } from '../python-path.mjs';

const ALLOWED = new Set(['math', 'cmath', 'json', 'fractions', 'decimal', 'statistics', 'itertools', 'functools',
  'collections', 're', 'sympy', 'numpy']);

let sandbox;
function sandboxArgs() {
  if (sandbox) return sandbox;
  const [python, ...prefixes] = JSON.parse(execFileSync(PYTHON, ['-I', '-c',
    'import json, sys; print(json.dumps([sys.executable, sys.prefix, sys.base_prefix]))'],
    { encoding: 'utf8', timeout: 5e3, stdio: ['ignore', 'pipe', 'pipe'] }));
  const paths = [...new Set(['/usr/bin', '/usr/lib', '/usr/lib64', '/lib', '/lib64', '/bin', ...prefixes.filter((p) => p !== '/usr')])].filter(existsSync);
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const data = resolve(process.env.APP_DATA || join(root, 'app-data'));
  const privatePaths = [root, join(root, '.env'), join(root, 'out'), data].map((p) => existsSync(p) ? realpathSync(p) : p);
  for (const path of new Set(paths.map((p) => realpathSync(p)))) {
    if (privatePaths.some((p) => p === path || p.startsWith(join(path, '/')))) {
      throw new Error('Keep the checkout and app data outside the Python sandbox mounts.');
    }
  }
  sandbox = { python, args: ['--unshare-all', '--die-with-parent', '--new-session', '--cap-drop', 'ALL',
    ...paths.flatMap((p) => ['--ro-bind', p, p]),
    '--dev', '/dev', '--dir', '/tmp', '--remount-ro', '/', '--chdir', '/tmp',
    '--clearenv', '--setenv', 'HOME', '/tmp', '--setenv', 'OPENBLAS_NUM_THREADS', '1', '--'] };
  return sandbox;
}

/** Returns a reason the code may not run, or null. */
export function screenPython(code) {
  for (const m of code.matchAll(/^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w., ]+))/gm)) {
    const mods = (m[1] ? [m[1]] : m[2].split(',')).map((x) => x.trim().split(/[.\s]/)[0]);
    const bad = mods.filter((x) => x && !ALLOWED.has(x));
    if (bad.length) return `import of ${bad.join(', ')} is not allowed (allowed: ${[...ALLOWED].join(', ')})`;
  }
  const banned = code.match(/\b(open|exec|eval|compile|__import__|globals|locals|getattr|setattr|input|breakpoint)\s*\(|__\w+__/);
  if (banned) return `"${banned[0]}" is not allowed`;
  return null;
}

const MAX_STDOUT = 1 << 20;
export const PYTHON_IMAGE = process.env.EXPLAINER_PYTHON_IMAGE || 'explainer-python:1';

/** The docker run arguments for one program (stdin is the code). */
export function dockerArgs(timeout) {
  return ['run', '--rm', '-i', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--memory', '512m', '--memory-swap', '512m', '--cpus', '1',
    '--pids-limit', '64', '--ulimit', `cpu=${Math.ceil(timeout / 1000)}`, '--ulimit', 'nofile=64',
    '--tmpfs', '/tmp:rw,noexec,nosuid,size=16m', '--user', '65534:65534', '--env', 'HOME=/tmp',
    '--env', 'OPENBLAS_NUM_THREADS=1', PYTHON_IMAGE, 'timeout', '-s', 'KILL', String(Math.ceil(timeout / 1000)), 'python', '-I', '-'];
}

/** How one program runs in the chosen sandbox: { cmd, args, input, timeout } (input is stdin), or { error }. */
function invocation(code, timeout) {
  const mode = process.env.EXPLAINER_PYTHON_SANDBOX;
  if (mode && mode !== '1' && mode !== 'docker') return { error: `EXPLAINER_PYTHON_SANDBOX="${mode}" is not a sandbox (use docker or 1)` };
  // The container's own limits stop the program; the timeout here also covers starting the container.
  if (mode === 'docker') return { cmd: 'docker', args: dockerArgs(timeout), input: code, timeout: timeout + 5e3 };
  const box = mode === '1' ? sandboxArgs() : null;
  const args = box ? [...box.args, '/usr/bin/prlimit', '--as=1073741824', '--nproc=64', '--nofile=64', `--cpu=${Math.ceil(timeout / 1000)}`,
    '--', box.python, '-I', '-c', code] : ['-I', '-c', code];
  return { cmd: box ? 'bwrap' : PYTHON, args, input: null, timeout };
}

const failure = (e, timeout) => {
  if (e.code === 'ENOBUFS') return { ok: false, error: 'the program printed more than 1 MB' };
  if (e.killed || e.code === 'ETIMEDOUT' || e.status === 137 || e.signal === 'SIGXCPU') return { ok: false, error: `timed out after ${timeout / 1000} s` };
  return { ok: false, error: e.stderr?.toString().trim().split('\n').slice(-6).join('\n') || e.message };
};

/** { ok, stdout, error }. Blocks the event loop while the program runs: use runPythonAsync on any shared path. */
export function runPython(code, { timeout = 15e3 } = {}) {
  const reason = screenPython(code);
  if (reason) return { ok: false, error: reason };
  const dir = mkdtempSync(join(tmpdir(), 'solve-'));
  try {
    const run = invocation(code, timeout);
    if (run.error) return { ok: false, error: run.error };
    const stdout = execFileSync(run.cmd, run.args, { cwd: dir, timeout: run.timeout, killSignal: 'SIGKILL', maxBuffer: MAX_STDOUT,
      input: run.input ?? undefined, env: { PATH: process.env.PATH, HOME: dir }, stdio: [run.input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'] }).toString();
    return { ok: true, stdout };
  } catch (e) {
    return failure(e, timeout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** runPython without blocking: a Promise of { ok, stdout, error }, the same sandbox, limits and messages. */
export async function runPythonAsync(code, { timeout = 15e3 } = {}) {
  const reason = screenPython(code);
  if (reason) return { ok: false, error: reason };
  const run = invocation(code, timeout);
  if (run.error) return { ok: false, error: run.error };
  const dir = await mkdtemp(join(tmpdir(), 'solve-'));
  try {
    return await new Promise((done) => {
      const child = spawn(run.cmd, run.args, { cwd: dir, env: { PATH: process.env.PATH, HOME: dir }, stdio: [run.input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
      const out = [], err = [];
      let size = 0, killed = false, overflow = false;
      const timer = setTimeout(() => { killed = true; child.kill('SIGKILL'); }, run.timeout);
      child.stdout.on('data', (d) => { size += d.length; if (size > MAX_STDOUT) { overflow = true; child.kill('SIGKILL'); } else out.push(d); });
      child.stderr.on('data', (d) => { if (err.length < 64) err.push(d); });
      child.on('error', (e) => { clearTimeout(timer); done(failure(e, timeout)); });
      child.on('close', (status, signal) => {
        clearTimeout(timer);
        if (overflow) return done(failure({ code: 'ENOBUFS' }, timeout));
        if (status === 0) return done({ ok: true, stdout: Buffer.concat(out).toString() });
        done(failure({ killed, status, signal, stderr: Buffer.concat(err), message: `exit ${status ?? signal}` }, timeout));
      });
      if (run.input != null) child.stdin.end(run.input);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
