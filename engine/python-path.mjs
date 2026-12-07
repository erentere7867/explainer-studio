// The Python the engine runs (Whisper alignment, the solver's programs): $PYTHON, else the project's .venv (set up by
// deploy/vps.sh, since recent Debian and Ubuntu refuse system-wide pip installs), else python3.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const venv = fileURLToPath(new URL('../.venv/bin/python', import.meta.url));
export const PYTHON = process.env.PYTHON || (existsSync(venv) ? venv : 'python3');
