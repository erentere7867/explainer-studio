#!/usr/bin/env bash
# Installs and (re)starts the Explainer Studio web app on a Linux server (Debian/Ubuntu), on the first free port from
# 8787. Run it from a checkout of the repository; run it again to update and restart.
#
#   APP_PASSWORD='...' GEMINI_API_KEY='...' bash deploy/vps.sh
#
# The key and password may instead be in a file .env next to this repository's package.json (never committed):
#   APP_PASSWORD=...
#   GEMINI_API_KEY=...             (narration, and the default models)
#   DEEPSEEK_API_KEY=...           (optional) with APP_SOLVER=deepseek:deepseek-flash and
#                                  APP_PLANNER=deepseek:deepseek-flash#low, DeepSeek solves and writes the lessons
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$(pwd)
[ -f .env ] && set -a && . ./.env && set +a
: "${APP_PASSWORD:?set APP_PASSWORD (8+ characters)}"
: "${GEMINI_API_KEY:?set GEMINI_API_KEY}"
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"
need() { command -v "$1" >/dev/null 2>&1; }

echo "== system packages"
# poppler-utils (pdftoppm): PDF pages as images, for models that read images but not PDFs (DeepSeek)
if ! need ffmpeg || ! need pdftoppm || ! need bwrap || ! need prlimit || ! need python3 || ! python3 -m venv --help >/dev/null 2>&1; then
  $SUDO apt-get update -qq && $SUDO apt-get install -y -qq ffmpeg poppler-utils bubblewrap util-linux python3 python3-venv python3-pip curl
fi
if ! need node || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | $SUDO -E bash - && $SUDO apt-get install -y -qq nodejs
fi

echo "== node packages and the browser that draws the boards"
npm install --no-audit --no-fund --loglevel=error
npx playwright install --with-deps chromium >/dev/null

echo "== python packages (MMS forced alignment for timing, SymPy for the solver), in .venv"
[ -x .venv/bin/python ] || python3 -m venv .venv
.venv/bin/pip install -q --upgrade pip
.venv/bin/pip install -q --extra-index-url https://download.pytorch.org/whl/cpu torch==2.8.0 torchaudio==2.8.0 \
  num2words==0.5.14 sympy==1.13.3 numpy

if need docker && docker info >/dev/null 2>&1; then
  echo "== the solver's Python sandbox image (EXPLAINER_PYTHON_SANDBOX=docker)"
  docker build -q -t explainer-python:1 services/python-sandbox >/dev/null
fi

echo "== self-test"
npm test --silent | tail -2
EXPLAINER_PYTHON_SANDBOX=1 node --input-type=module -e "import { runPython } from './engine/ai/python.mjs'; const r = runPython('import sympy; print(sympy.sqrt(9))'); if (!r.ok || r.stdout.trim() !== '3') { console.error('Python sandbox failed:', r.error); process.exit(1); }"

echo "== starting the app"
mkdir -p app-data
pkill -f "node app/server.mjs" 2>/dev/null || true
sleep 1
APP_PASSWORD="$APP_PASSWORD" GEMINI_API_KEY="$GEMINI_API_KEY" nohup node app/server.mjs >> app-data/server.log 2>&1 &
for _ in $(seq 1 30); do grep -q "Explainer Studio on port" app-data/server.log 2>/dev/null && break; sleep 1; done
PORT=$(grep -o "on port [0-9]*" app-data/server.log | tail -1 | grep -o "[0-9]*$")
[ -n "$PORT" ] || { echo "the app did not start; see $ROOT/app-data/server.log"; tail -20 app-data/server.log; exit 1; }
if need ufw && $SUDO ufw status 2>/dev/null | grep -q "Status: active"; then $SUDO ufw allow "$PORT/tcp" >/dev/null && echo "opened port $PORT in ufw"; fi
IP=$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')
echo
echo "Explainer Studio is running: http://$IP:$PORT"
echo "log: $ROOT/app-data/server.log   stop: pkill -f 'node app/server.mjs'   update: git pull && bash deploy/vps.sh"
