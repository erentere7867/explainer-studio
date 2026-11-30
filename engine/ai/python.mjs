// Runs the solver's Python. The model never states a number it did not compute: it writes a program, the harness
// runs it, and the printed facts are what the lesson may use. In a hosted product this must run in a real sandbox
// (no network, no file system, CPU and memory limits); here it is a subprocess with a timeout and an import list.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PYTHON } from '../python-path.mjs';

const ALLOWED = new Set(['math', 'cmath', 'json', 'fractions', 'decimal', 'statistics', 'itertools', 'functools',
  'collections', 're', 'sympy', 'numpy']);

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
    const stdout = execFileSync(PYTHON, ['-I', '-c', code], { cwd: dir, timeout, maxBuffer: 1 << 22,
      env: { PATH: process.env.PATH, HOME: dir }, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
    return { ok: true, stdout };
  } catch (e) {
    if (e.killed || e.code === 'ETIMEDOUT') return { ok: false, error: `timed out after ${timeout / 1000} s` };
    return { ok: false, error: e.stderr?.toString().trim().split('\n').slice(-6).join('\n') || e.message };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
