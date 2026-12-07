// Runs the solver's Python. The model never states a number it did not compute: it writes a program, the harness
// runs it, and the printed facts are what the lesson may use. EXPLAINER_PYTHON_SANDBOX picks the boundary:
//   docker          a warm pool of hardened containers (services/python-sandbox): no network, read-only root, no
//                   capabilities, no-new-privileges, memory / CPU / process limits. Falls back to docker-oneshot if
//                   pool spawn fails. The production setting.
//   docker-oneshot  one throwaway container per run (legacy mode).
//   1               bubblewrap namespaces with prlimit, on the host.
//   unset           a plain subprocess with a timeout and an import list: standalone CLI runs on trusted inputs only.
// Every mode: 15 s, at most 1 MB of output.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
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
const POOL_SIZE = Math.max(1, Number(process.env.EXPLAINER_PYTHON_POOL) || 2);
const MAX_RUNS_PER_WORKER = 100;

/** The docker run arguments for one oneshot program (stdin is the code). */
function dockerArgs(timeout) {
  return ['run', '--rm', '-i', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--memory', '512m', '--memory-swap', '512m', '--cpus', '1',
    '--pids-limit', '64', '--ulimit', `cpu=${Math.ceil(timeout / 1000)}`, '--ulimit', 'nofile=64',
    '--tmpfs', '/tmp:rw,noexec,nosuid,size=16m', '--user', '65534:65534', '--env', 'HOME=/tmp',
    '--env', 'OPENBLAS_NUM_THREADS=1', PYTHON_IMAGE, 'timeout', '-s', 'KILL', String(Math.ceil(timeout / 1000)), 'python', '-I', '-'];
}

// Inline supervisor running inside each warm pool container. Pre-imports heavy modules before forking so CoW gives
// sub-100 ms per-call latency while isolating each run in its own forked child with rlimits and /tmp/run_<id>.
const SUPERVISOR = `
import json, math, os, resource, selectors, shutil, signal, sys, time, traceback

for _mod in ("sympy", "numpy"):
    try:
        __import__(_mod)
    except Exception:
        pass

MAX_OUT = ${MAX_STDOUT}
PROTO_OUT = sys.stdout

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
                os.close(r_out)
                os.close(r_err)
                devnull = os.open("/dev/null", os.O_RDONLY)
                os.dup2(devnull, 0)
                os.close(devnull)
                os.dup2(w_out, 1)
                os.dup2(w_err, 2)
                os.close(w_out)
                os.close(w_err)
                try:
                    os.setpgid(0, 0)
                except Exception:
                    pass
                os.chdir(run_dir)
                os.environ["HOME"] = run_dir
                cpu_lim = max(1, math.ceil(timeout_ms / 1000.0))
                resource.setrlimit(resource.RLIMIT_CPU, (cpu_lim, cpu_lim))
                resource.setrlimit(resource.RLIMIT_NOFILE, (32, 32))
                resource.setrlimit(resource.RLIMIT_FSIZE, (2 * 1024 * 1024, 2 * 1024 * 1024))
                try:
                    exec(compile(code, "<solver>", "exec"), {"__name__": "__main__"})
                    sys.stdout.flush()
                    sys.stderr.flush()
                    os._exit(0)
                except SystemExit as e:
                    sys.stdout.flush()
                    sys.stderr.flush()
                    c = e.code
                    os._exit(c if isinstance(c, int) else (0 if c is None else 1))
                except BaseException:
                    traceback.print_exc(file=sys.stderr)
                    sys.stdout.flush()
                    sys.stderr.flush()
                    os._exit(1)
            except BaseException:
                os._exit(1)
        os.close(w_out)
        os.close(w_err)
        w_out = w_err = -1
        os.set_blocking(r_out, False)
        os.set_blocking(r_err, False)
        sel = selectors.DefaultSelector()
        sel.register(r_out, selectors.EVENT_READ, "out")
        sel.register(r_err, selectors.EVENT_READ, "err")
        out_chunks, err_chunks = [], []
        out_size = 0
        err_size = 0
        overflow = False
        timed_out = False
        deadline = time.monotonic() + (timeout_ms / 1000.0)
        def kill_child():
            try:
                os.killpg(pid, signal.SIGKILL)
            except Exception:
                pass
            try:
                os.kill(pid, signal.SIGKILL)
            except Exception:
                pass
        while sel.get_map():
            rem = deadline - time.monotonic()
            if rem <= 0:
                timed_out = True
                kill_child()
                break
            events = sel.select(timeout=rem)
            if not events:
                timed_out = True
                kill_child()
                break
            for key, _ in events:
                fd = key.fd
                try:
                    data = os.read(fd, 65536)
                except BlockingIOError:
                    continue
                except OSError:
                    data = b""
                if not data:
                    sel.unregister(fd)
                    continue
                if key.data == "out":
                    out_size += len(data)
                    if out_size > MAX_OUT:
                        overflow = True
                        kill_child()
                        break
                    out_chunks.append(data)
                else:
                    if err_size < 65536:
                        err_chunks.append(data)
                        err_size += len(data)
            if overflow:
                break
        sel.close()
        _, status = os.waitpid(pid, 0)
        pid = -1
        if overflow:
            return {"id": req_id, "ok": False, "stdout": "", "error": "the program printed more than 1 MB"}
        if timed_out or (os.WIFSIGNALED(status) and os.WTERMSIG(status) in (signal.SIGKILL, signal.SIGXCPU)) or (os.WIFEXITED(status) and os.WEXITSTATUS(status) == 137):
            sec = timeout_ms / 1000.0
            sec_str = str(int(sec)) if sec.is_integer() else str(sec)
            return {"id": req_id, "ok": False, "stdout": "", "error": f"timed out after {sec_str} s"}
        if os.WIFEXITED(status) and os.WEXITSTATUS(status) == 0:
            return {"id": req_id, "ok": True, "stdout": b"".join(out_chunks).decode("utf-8", "replace"), "error": ""}
        err_text = b"".join(err_chunks).decode("utf-8", "replace").strip()
        if err_text:
            msg = "\\n".join(err_text.splitlines()[-6:])
        elif os.WIFSIGNALED(status):
            msg = f"exit signal {os.WTERMSIG(status)}"
        else:
            msg = f"exit {os.WEXITSTATUS(status)}"
        return {"id": req_id, "ok": False, "stdout": "", "error": msg}
    finally:
        for fd in (r_out, r_err, w_out, w_err):
            if fd >= 0:
                try:
                    os.close(fd)
                except OSError:
                    pass
        if pid > 0:
            try:
                os.killpg(pid, signal.SIGKILL)
            except Exception:
                pass
            try:
                os.kill(pid, signal.SIGKILL)
            except Exception:
                pass
            try:
                os.waitpid(pid, 0)
            except Exception:
                pass
        shutil.rmtree(run_dir, ignore_errors=True)

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    req = None
    try:
        req = json.loads(raw)
        res = run_one(req["id"], req["code"], req.get("timeout", 15000))
    except Exception as e:
        res = {"id": req.get("id") if isinstance(req, dict) else None, "ok": False, "stdout": "", "error": str(e)}
    PROTO_OUT.write(json.dumps(res) + "\\n")
    PROTO_OUT.flush()
`.trim();

function poolDockerArgs() {
  return ['run', '--rm', '-i', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--memory', '512m', '--memory-swap', '512m', '--cpus', '1',
    '--pids-limit', '64', '--tmpfs', '/tmp:rw,noexec,nosuid,size=32m', '--user', '65534:65534', '--env', 'HOME=/tmp',
    '--env', 'OPENBLAS_NUM_THREADS=1', PYTHON_IMAGE, 'python', '-I', '-u', '-c', SUPERVISOR];
}

const poolWorkers = [];
const poolQueue = [];
let nextReqId = 1;
let hooksInstalled = false;

function syncClosePool() {
  for (const w of poolWorkers.splice(0, poolWorkers.length)) {
    w.closed = true;
    if (w.current) clearTimeout(w.current.timer);
    try { w.child.stdin.end(); } catch {}
  }
}

function installExitHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  process.once('exit', syncClosePool);
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.once(sig, () => {
      syncClosePool();
      if (process.listenerCount(sig) === 0) process.kill(process.pid, sig);
    });
  }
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
    w.closed = true;
    const idx = poolWorkers.indexOf(w);
    if (idx >= 0) poolWorkers.splice(idx, 1);
    if (w.current) {
      const job = w.current;
      w.current = null;
      clearTimeout(job.timer);
      if (!w.everSucceeded && !job.settled) {
        job.settled = true;
        runOneshot(job.code, job.timeout, { mode: 'docker-oneshot' }).then(job.resolve);
      } else if (!job.settled) {
        job.settled = true;
        job.resolve({ ok: false, error: reason || Buffer.concat(w.errBuf).toString().trim() || 'python sandbox worker exited unexpectedly' });
      }
    }
    dispatchPool();
  };
  child.stderr.on('data', (d) => { if (w.errBuf.length < 32) w.errBuf.push(d); });
  child.stdout.on('data', (d) => {
    w.buf += d.toString('utf8');
    let nl;
    while ((nl = w.buf.indexOf('\n')) >= 0) {
      const line = w.buf.slice(0, nl).trim();
      w.buf = w.buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      const job = w.current;
      if (!job || msg.id !== job.id) continue;
      w.current = null;
      w.busy = false;
      w.everSucceeded = true;
      w.runs++;
      clearTimeout(job.timer);
      if (!job.settled) {
        job.settled = true;
        job.resolve(msg.ok ? { ok: true, stdout: msg.stdout } : { ok: false, error: msg.error || 'python execution failed' });
      }
      if (w.runs >= MAX_RUNS_PER_WORKER) retireWorker(w);
      dispatchPool();
    }
  });
  child.on('error', (e) => drop(e.message));
  child.on('close', (code, sig) => drop(Buffer.concat(w.errBuf).toString().trim() || `worker closed (${code ?? sig})`));
  child.stdin.on('error', () => {});
  return w;
}

function runJobOnWorker(w, job) {
  w.busy = true;
  w.current = job;
  const wallGrace = w.everSucceeded ? 5e3 : 15e3;
  job.timer = setTimeout(() => {
    if (job.settled) return;
    job.settled = true;
    w.current = null;
    job.resolve({ ok: false, error: `timed out after ${job.timeout / 1000} s` });
    retireWorker(w);
    try { w.child.kill('SIGKILL'); } catch {}
    dispatchPool();
  }, job.timeout + wallGrace);
  w.child.stdin.write(`${JSON.stringify({ id: job.id, code: job.code, timeout: job.timeout })}\n`);
}

function dispatchPool() {
  while (poolQueue.length) {
    let w = poolWorkers.find((x) => !x.busy && !x.closed);
    if (!w && poolWorkers.length < POOL_SIZE) w = spawnWorker();
    if (!w) break;
    runJobOnWorker(w, poolQueue.shift());
  }
}

function runViaPool(code, timeout) {
  return new Promise((resolve) => {
    poolQueue.push({ id: nextReqId++, code, timeout, settled: false, timer: null, resolve });
    dispatchPool();
  });
}

/** Closes all warm Python sandbox pool containers cleanly (supervisor exits on EOF, --rm removes them). */
export async function closePythonPool() {
  while (poolQueue.length) {
    const job = poolQueue.shift();
    if (!job.settled) { job.settled = true; job.resolve({ ok: false, error: 'python sandbox pool closed' }); }
  }
  const workers = poolWorkers.splice(0, poolWorkers.length);
  if (!workers.length) return;
  await Promise.all(workers.map((w) => new Promise((done) => {
    w.closed = true;
    if (w.current) {
      clearTimeout(w.current.timer);
      if (!w.current.settled) {
        w.current.settled = true;
        w.current.resolve({ ok: false, error: 'python sandbox pool closed' });
      }
      w.current = null;
    }
    const t = setTimeout(() => { try { w.child.kill('SIGKILL'); } catch {} done(); }, 2e3);
    t.unref?.();
    w.child.once('close', () => { clearTimeout(t); done(); });
    try { w.child.stdin.end(); } catch { clearTimeout(t); done(); }
  })));
}

/** How one program runs in the chosen sandbox: { cmd, args, input, timeout } (input is stdin), or { error }. */
function invocation(code, timeout, mode = process.env.EXPLAINER_PYTHON_SANDBOX) {
  if (mode && mode !== '1' && mode !== 'docker' && mode !== 'docker-oneshot') {
    return { error: `EXPLAINER_PYTHON_SANDBOX="${mode}" is not a sandbox (use docker, docker-oneshot, or 1)` };
  }
  // The container's own limits stop the program; the timeout here also covers starting the container.
  if (mode === 'docker' || mode === 'docker-oneshot') return { cmd: 'docker', args: dockerArgs(timeout), input: code, timeout: timeout + 5e3 };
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
        if (status === 0) return done({ ok: true, stdout: Buffer.concat(out).toString() });
        done(failure({ killed, status, signal, stderr: Buffer.concat(err), message: `exit ${status ?? signal}` }, timeout));
      });
      if (run.input != null) child.stdin.end(run.input);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** runPython without blocking: a Promise of { ok, stdout, error }, the same sandbox, limits and messages. */
export async function runPythonAsync(code, { timeout = 15e3 } = {}) {
  const reason = screenPython(code);
  if (reason) return { ok: false, error: reason };
  const mode = process.env.EXPLAINER_PYTHON_SANDBOX;
  if (mode === 'docker') return runViaPool(code, timeout);
  return runOneshot(code, timeout, { mode });
}
