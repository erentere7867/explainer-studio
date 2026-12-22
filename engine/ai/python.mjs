// Sandboxed Python runner: warm Docker pool, docker-oneshot, bubblewrap (1), or local subprocess.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PYTHON } from '../python-path.mjs';

const ALLOWED = new Set(['math', 'cmath', 'json', 'fractions', 'decimal', 'statistics', 'itertools', 'functools', 'collections', 're', 'sympy', 'numpy',
  'random', 'datetime', 'operator', 'bisect', 'heapq', 'string', 'typing', 'dataclasses', 'enum', 'copy', 'numbers', 'warnings']);
const MAX_STDOUT = 1 << 20;
export const PYTHON_IMAGE = process.env.EXPLAINER_PYTHON_IMAGE || 'explainer-python:1';
const POOL_SIZE = Math.max(1, Number(process.env.EXPLAINER_PYTHON_POOL) || 2), MAX_RUNS_PER_WORKER = 100;

let sandbox;
function sandboxArgs() {
  if (sandbox) return sandbox;
  const [python, ...prefixes] = JSON.parse(execFileSync(PYTHON, ['-I', '-c', 'import json,sys;print(json.dumps([sys.executable,sys.prefix,sys.base_prefix]))'],
    { encoding: 'utf8', timeout: 5e3, stdio: ['ignore', 'pipe', 'pipe'] }));
  const paths = [...new Set(['/usr/bin', '/usr/lib', '/usr/lib64', '/lib', '/lib64', '/bin', ...prefixes.filter((p) => p !== '/usr')])].filter(existsSync);
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const data = resolve(process.env.APP_DATA || join(root, 'app-data'));
  const privatePaths = [root, join(root, '.env'), join(root, 'out'), data].map((p) => (existsSync(p) ? realpathSync(p) : p));
  for (const path of new Set(paths.map((p) => realpathSync(p)))) {
    if (privatePaths.some((p) => p === path || p.startsWith(join(path, '/')))) throw new Error('Keep the checkout and app data outside the Python sandbox mounts.');
  }
  sandbox = {
    python,
    args: ['--unshare-all', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', ...paths.flatMap((p) => ['--ro-bind', p, p]),
      '--dev', '/dev', '--dir', '/tmp', '--remount-ro', '/', '--chdir', '/tmp', '--clearenv', '--setenv', 'HOME', '/tmp', '--setenv', 'OPENBLAS_NUM_THREADS', '1', '--'],
  };
  return sandbox;
}

export function screenPython(code) {
  for (const m of code.matchAll(/^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w., ]+))/gm)) {
    const bad = (m[1] ? [m[1]] : m[2].split(',')).map((x) => x.trim().split(/[.\s]/)[0]).filter((x) => x && !ALLOWED.has(x));
    if (bad.length) return `import of ${bad.join(', ')} is not allowed (allowed: ${[...ALLOWED].join(', ')})`;
  }
  // Calls, not words: "left the switch open (no current)" and re.compile() are fine.
  const calls = code.replace(/("""|''')[\s\S]*?\1|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, '""');
  const banned = calls.match(/(?<!\.)\b(open|exec|eval|compile|__import__|globals|locals|getattr|setattr|input|breakpoint)\s*\(|__\w+__/);
  return banned ? `"${banned[0]}" is not allowed` : null;
}

const DOCKER_BASE = ['run', '--rm', '-i', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
  '--memory', '512m', '--memory-swap', '512m', '--cpus', '1', '--pids-limit', '64', '--user', '65534:65534', '--env', 'HOME=/tmp', '--env', 'OPENBLAS_NUM_THREADS=1'];

const dockerArgs = (timeout) => {
  const sec = Math.ceil(timeout / 1000);
  return [...DOCKER_BASE, '--ulimit', `cpu=${sec}`, '--ulimit', 'nofile=64', '--tmpfs', '/tmp:rw,noexec,nosuid,size=16m',
    PYTHON_IMAGE, 'timeout', '-s', 'KILL', String(sec), 'python', '-I', '-'];
};

// Warm container supervisor: pre-imports sympy/numpy, forks an rlimited child per request.
const SUPERVISOR = `
import json, math, os, resource, selectors, shutil, signal, sys, time, traceback
for _m in ("sympy", "numpy"):
    try: __import__(_m)
    except Exception: pass
MAX_OUT, PROTO_OUT = ${MAX_STDOUT}, sys.stdout
def _kill(pid):
    for fn in (os.killpg, os.kill):
        try: fn(pid, signal.SIGKILL)
        except Exception: pass
def run_one(req_id, code, timeout_ms):
    run_dir = f"/tmp/run_{req_id}"
    os.makedirs(run_dir, exist_ok=True)
    r_out, w_out = os.pipe()
    r_err, w_err = os.pipe()
    pid = -1
    try:
        pid = os.fork()
        if pid == 0:
            try:
                os.close(r_out); os.close(r_err)
                dn = os.open("/dev/null", os.O_RDONLY); os.dup2(dn, 0); os.close(dn)
                os.dup2(w_out, 1); os.dup2(w_err, 2); os.close(w_out); os.close(w_err)
                try: os.setpgid(0, 0)
                except Exception: pass
                os.chdir(run_dir); os.environ["HOME"] = run_dir
                cpu = max(1, math.ceil(timeout_ms / 1000.0))
                resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu))
                resource.setrlimit(resource.RLIMIT_NOFILE, (32, 32))
                resource.setrlimit(resource.RLIMIT_FSIZE, (2 << 20, 2 << 20))
                code_rc = 0
                try: exec(compile(code, "<solver>", "exec"), {"__name__": "__main__"})
                except SystemExit as e: code_rc = e.code if isinstance(e.code, int) else (0 if e.code is None else 1)
                except BaseException: traceback.print_exc(file=sys.stderr); code_rc = 1
                sys.stdout.flush(); sys.stderr.flush(); os._exit(code_rc)
            except BaseException: os._exit(1)
        os.close(w_out); os.close(w_err); w_out = w_err = -1
        os.set_blocking(r_out, False); os.set_blocking(r_err, False)
        sel = selectors.DefaultSelector()
        sel.register(r_out, selectors.EVENT_READ, "out"); sel.register(r_err, selectors.EVENT_READ, "err")
        out_chunks, err_chunks, out_size, err_size, overflow, timed_out = [], [], 0, 0, False, False
        deadline = time.monotonic() + timeout_ms / 1000.0
        while sel.get_map():
            rem = deadline - time.monotonic()
            events = sel.select(timeout=rem) if rem > 0 else []
            if not events: timed_out = True; _kill(pid); break
            for key, _ in events:
                try: data = os.read(key.fd, 65536)
                except BlockingIOError: continue
                except OSError: data = b""
                if not data: sel.unregister(key.fd); continue
                if key.data == "out":
                    out_size += len(data)
                    if out_size > MAX_OUT: overflow = True; _kill(pid); break
                    out_chunks.append(data)
                elif err_size < 65536:
                    err_chunks.append(data); err_size += len(data)
            if overflow: break
        sel.close()
        _, status = os.waitpid(pid, 0); pid = -1
        if overflow: return {"id": req_id, "ok": False, "stdout": "", "error": "the program printed more than 1 MB"}
        if timed_out or (os.WIFSIGNALED(status) and os.WTERMSIG(status) in (signal.SIGKILL, signal.SIGXCPU)) or (os.WIFEXITED(status) and os.WEXITSTATUS(status) == 137):
            sec = timeout_ms / 1000.0
            return {"id": req_id, "ok": False, "stdout": "", "error": f"timed out after {int(sec) if sec.is_integer() else sec} s"}
        if os.WIFEXITED(status) and os.WEXITSTATUS(status) == 0:
            return {"id": req_id, "ok": True, "stdout": b"".join(out_chunks).decode("utf-8", "replace"), "error": ""}
        err_text = b"".join(err_chunks).decode("utf-8", "replace").strip()
        msg = "\\n".join(err_text.splitlines()[-6:]) if err_text else (f"exit signal {os.WTERMSIG(status)}" if os.WIFSIGNALED(status) else f"exit {os.WEXITSTATUS(status)}")
        return {"id": req_id, "ok": False, "stdout": "", "error": msg}
    finally:
        for fd in (r_out, r_err, w_out, w_err):
            if fd >= 0:
                try: os.close(fd)
                except OSError: pass
        if pid > 0:
            _kill(pid)
            try: os.waitpid(pid, 0)
            except Exception: pass
        shutil.rmtree(run_dir, ignore_errors=True)
for raw in sys.stdin:
    raw = raw.strip()
    if not raw: continue
    req = None
    try: req = json.loads(raw); res = run_one(req["id"], req["code"], req.get("timeout", 15000))
    except Exception as e: res = {"id": req.get("id") if isinstance(req, dict) else None, "ok": False, "stdout": "", "error": str(e)}
    PROTO_OUT.write(json.dumps(res) + "\\n"); PROTO_OUT.flush()
`.trim();

const poolDockerArgs = () => [...DOCKER_BASE, '--tmpfs', '/tmp:rw,noexec,nosuid,size=32m', PYTHON_IMAGE, 'python', '-I', '-u', '-c', SUPERVISOR];

const poolWorkers = [], poolQueue = [];
let nextReqId = 1, hooksInstalled = false;

function syncClosePool() {
  for (const w of poolWorkers.splice(0)) {
    w.closed = true;
    if (w.current) clearTimeout(w.current.timer);
    try { w.child.stdin.end(); } catch {}
  }
}

function installExitHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  process.once('exit', syncClosePool);
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { syncClosePool(); if (process.listenerCount(sig) === 0) process.kill(process.pid, sig); });
}

function retireWorker(w) {
  if (w.closed) return;
  w.closed = true;
  const idx = poolWorkers.indexOf(w);
  if (idx >= 0) poolWorkers.splice(idx, 1);
  try { w.child.stdin.end(); } catch {}
}

function spawnWorker() {
  installExitHooks();
  const child = spawn('docker', poolDockerArgs(), { stdio: ['pipe', 'pipe', 'pipe'] });
  const w = { child, busy: false, runs: 0, closed: false, everSucceeded: false, current: null, buf: '', errBuf: [] };
  poolWorkers.push(w);
  const drop = (reason) => {
    if (w.closed) return;
    retireWorker(w);
    if (w.current) {
      const job = w.current; w.current = null; clearTimeout(job.timer);
      if (!job.settled) {
        job.settled = true;
        if (!w.everSucceeded) runOneshot(job.code, job.timeout, { mode: 'docker-oneshot' }).then(job.resolve);
        else job.resolve({ ok: false, error: reason || Buffer.concat(w.errBuf).toString().trim() || 'python sandbox worker exited unexpectedly' });
      }
    }
    dispatchPool();
  };
  child.stderr.on('data', (d) => { if (w.errBuf.length < 32) w.errBuf.push(d); });
  child.stdout.on('data', (d) => {
    w.buf += d.toString('utf8');
    for (let nl; (nl = w.buf.indexOf('\n')) >= 0;) {
      const line = w.buf.slice(0, nl).trim(); w.buf = w.buf.slice(nl + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch { continue; }
      const job = w.current;
      if (!job || msg.id !== job.id) continue;
      w.current = null; w.busy = false; w.everSucceeded = true; w.runs++;
      clearTimeout(job.timer);
      if (!job.settled) { job.settled = true; job.resolve(msg.ok ? { ok: true, stdout: msg.stdout } : { ok: false, error: msg.error || 'python execution failed' }); }
      if (w.runs >= MAX_RUNS_PER_WORKER) retireWorker(w);
      dispatchPool();
    }
  });
  child.on('error', (e) => drop(e.message));
  child.on('close', (code, sig) => drop(Buffer.concat(w.errBuf).toString().trim() || `worker closed (${code ?? sig})`));
  child.stdin.on('error', () => {});
  return w;
}

function dispatchPool() {
  while (poolQueue.length) {
    let w = poolWorkers.find((x) => !x.busy && !x.closed);
    if (!w && poolWorkers.length < POOL_SIZE) w = spawnWorker();
    if (!w) break;
    const job = poolQueue.shift();
    w.busy = true; w.current = job;
    job.timer = setTimeout(() => {
      if (job.settled) return;
      job.settled = true; w.current = null;
      job.resolve({ ok: false, error: `timed out after ${job.timeout / 1000} s` });
      retireWorker(w);
      try { w.child.kill('SIGKILL'); } catch {}
      dispatchPool();
    }, job.timeout + (w.everSucceeded ? 5e3 : 15e3));
    w.child.stdin.write(`${JSON.stringify({ id: job.id, code: job.code, timeout: job.timeout })}\n`);
  }
}

/** Starts a sandbox worker ahead of the first program (its container and sympy import take ~0.6 s), so the solver's
 * first run does not pay for it. A no-op unless the warm Docker pool is in use. */
export function warmPython() {
  if (process.env.EXPLAINER_PYTHON_SANDBOX === 'docker' && !poolWorkers.length) spawnWorker();
}

export async function closePythonPool() {
  while (poolQueue.length) { const job = poolQueue.shift(); if (!job.settled) { job.settled = true; job.resolve({ ok: false, error: 'python sandbox pool closed' }); } }
  const workers = poolWorkers.splice(0);
  await Promise.all(workers.map((w) => new Promise((done) => {
    w.closed = true;
    if (w.current) {
      clearTimeout(w.current.timer);
      if (!w.current.settled) { w.current.settled = true; w.current.resolve({ ok: false, error: 'python sandbox pool closed' }); }
      w.current = null;
    }
    const t = setTimeout(() => { try { w.child.kill('SIGKILL'); } catch {} done(); }, 2e3);
    t.unref?.();
    w.child.once('close', () => { clearTimeout(t); done(); });
    try { w.child.stdin.end(); } catch { clearTimeout(t); done(); }
  })));
}

function invocation(code, timeout, mode = process.env.EXPLAINER_PYTHON_SANDBOX) {
  if (mode && mode !== '1' && mode !== 'docker' && mode !== 'docker-oneshot') return { error: `EXPLAINER_PYTHON_SANDBOX="${mode}" is not a sandbox (use docker, docker-oneshot, or 1)` };
  if (mode === 'docker' || mode === 'docker-oneshot') return { cmd: 'docker', args: dockerArgs(timeout), input: code, timeout: timeout + 5e3 };
  const box = mode === '1' ? sandboxArgs() : null;
  const args = box ? [...box.args, '/usr/bin/prlimit', '--as=1073741824', '--nproc=64', '--nofile=64', `--cpu=${Math.ceil(timeout / 1000)}`, '--', box.python, '-I', '-c', code] : ['-I', '-c', code];
  return { cmd: box ? 'bwrap' : PYTHON, args, input: null, timeout };
}

const failure = (e, timeout) => (e.code === 'ENOBUFS' ? { ok: false, error: 'the program printed more than 1 MB' }
  : e.killed || e.code === 'ETIMEDOUT' || e.status === 137 || e.signal === 'SIGXCPU' ? { ok: false, error: `timed out after ${timeout / 1000} s` }
    : { ok: false, error: e.stderr?.toString().trim().split('\n').slice(-6).join('\n') || e.message });

async function runOneshot(code, timeout, { mode } = {}) {
  const run = invocation(code, timeout, mode);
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
        done(status === 0 ? { ok: true, stdout: Buffer.concat(out).toString() } : failure({ killed, status, signal, stderr: Buffer.concat(err), message: `exit ${status ?? signal}` }, timeout));
      });
      if (run.input != null) child.stdin.end(run.input);
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
}

/** Runs a model's program. `wrap(code)` puts it inside trusted code: only what the model wrote is screened. */
export async function runPythonAsync(code, { timeout = 15e3, wrap = (c) => c } = {}) {
  const reason = screenPython(code);
  if (reason) return { ok: false, error: reason };
  const mode = process.env.EXPLAINER_PYTHON_SANDBOX, whole = wrap(code);
  if (mode === 'docker') return new Promise((resolve) => { poolQueue.push({ id: nextReqId++, code: whole, timeout, settled: false, timer: null, resolve }); dispatchPool(); });
  return runOneshot(whole, timeout, { mode });
}
