// Runs the solver's Python. The model never states a number it did not compute: it writes a program, the harness
// runs it, and the printed facts are what the lesson may use. The web app uses a Linux sandbox; standalone CLI
// runs use a subprocess with a timeout and an import list and are only for trusted inputs.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readlinkSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PYTHON } from '../python-path.mjs';

const ALLOWED = new Set(['math', 'cmath', 'json', 'fractions', 'decimal', 'statistics', 'itertools', 'functools',
  'collections', 're', 'sympy', 'numpy']);

let sandbox;
function sandboxArgs() {
  if (sandbox) return sandbox;
  const [python, prefix, basePrefix, stdlib, multiarch] = JSON.parse(execFileSync(PYTHON, ['-I', '-c',
    'import json, sys, sysconfig; print(json.dumps([sys.executable, sys.prefix, sys.base_prefix, sysconfig.get_path("stdlib"), sysconfig.get_config_var("MULTIARCH")]))'],
    { encoding: 'utf8', timeout: 5e3, stdio: ['ignore', 'pipe', 'pipe'] }));
  const exe = realpathSync(python);
  let entry = python;
  while (prefix !== basePrefix && entry.startsWith(`${prefix}/`) && lstatSync(entry).isSymbolicLink()) {
    entry = resolve(dirname(entry), readlinkSync(entry));
  }
  const paths = ['/lib', '/lib64', stdlib, ...(multiarch ? [join('/usr/lib', multiarch)] : []),
    ...(!['/usr', '/usr/local'].includes(basePrefix) ? [join(basePrefix, 'lib')] : []), ...(prefix !== basePrefix ? [prefix] : [])];
  const prlimit = '/usr/bin/prlimit';
  sandbox = { python, prlimit, args: ['--unshare-all', '--die-with-parent', '--new-session', '--cap-drop', 'ALL',
    ...[...new Set(paths)].filter(existsSync).flatMap((p) => ['--ro-bind', p, p]),
    ...(prefix !== basePrefix && entry.startsWith(`${prefix}/`) ? [] : ['--ro-bind', exe, entry]),
    '--ro-bind', prlimit, prlimit,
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

/** { ok, stdout, error } */
export function runPython(code, { timeout = 30e3 } = {}) {
  const reason = screenPython(code);
  if (reason) return { ok: false, error: reason };
  const dir = mkdtempSync(join(tmpdir(), 'solve-'));
  try {
    const isolated = process.env.EXPLAINER_PYTHON_SANDBOX === '1';
    const box = isolated ? sandboxArgs() : null;
    const cmd = box ? 'bwrap' : PYTHON;
    const args = box ? [...box.args, box.prlimit, '--as=1073741824', '--nproc=64', '--nofile=64', `--cpu=${Math.ceil(timeout / 1000)}`,
      '--', box.python, '-I', '-c', code] : ['-I', '-c', code];
    const stdout = execFileSync(cmd, args, { cwd: dir, timeout, killSignal: 'SIGKILL', maxBuffer: 1 << 22,
      env: { PATH: process.env.PATH, HOME: dir }, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
    return { ok: true, stdout };
  } catch (e) {
    if (e.killed || e.code === 'ETIMEDOUT') return { ok: false, error: `timed out after ${timeout / 1000} s` };
    return { ok: false, error: e.stderr?.toString().trim().split('\n').slice(-6).join('\n') || e.message };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
