#!/usr/bin/env bash
# Installs and (re)starts Explainer Studio on Debian/Ubuntu, on the first free port from 8788.
# Put keys in .env or pass on the command line:
#   APP_OWNER_EMAIL=... DEEPSEEK_API_KEY=... (and for a public https address: APP_PUBLIC_URL, APP_MAIL=cloudflare,
#   CF_ACCOUNT_ID, CF_EMAIL_TOKEN, APP_MAIL_FROM; see README), (plus narration: TTS_PROVIDER=modal + TTS_WORKER_URL + TTS_WORKER_TOKEN,
#   or APP_TTS_MODEL=kokoro + KOKORO_WORKER_TOKEN, or GEMINI_API_KEY).
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$(pwd)
[ -f .env ] && set -a && . ./.env && set +a
: "${APP_OWNER_EMAIL:?set APP_OWNER_EMAIL (the owner signs in with a code sent to it)}"
if [[ "${APP_PUBLIC_URL:-}" == https://* ]] && [ "${APP_MAIL:-outbox}" = "outbox" ]; then echo "set APP_MAIL=cloudflare with CF_ACCOUNT_ID, CF_EMAIL_TOKEN and APP_MAIL_FROM: sign-in codes must be mailed on a public address"; exit 1; fi
if [ -z "${DEEPSEEK_API_KEY:-}" ] && [ -z "${APP_LLM:-}${APP_SOLVER:-}" ]; then echo "set DEEPSEEK_API_KEY (or APP_LLM / APP_SOLVER)"; exit 1; fi
if [ "${APP_TTS_MODEL:-}" = "kokoro" ]; then
  : "${KOKORO_WORKER_TOKEN:?set KOKORO_WORKER_TOKEN}"
elif [ "${TTS_PROVIDER:-}" = "modal" ] || [ "${APP_TTS_MODEL:-}" = "libra-tts" ]; then
  : "${TTS_WORKER_URL:?set TTS_WORKER_URL}"
  : "${TTS_WORKER_TOKEN:?set TTS_WORKER_TOKEN}"
else
  : "${GEMINI_API_KEY:?set GEMINI_API_KEY, TTS_PROVIDER=modal, or APP_TTS_MODEL=kokoro}"
fi
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"
need() { command -v "$1" >/dev/null 2>&1; }

echo "== system packages"
if ! need ffmpeg || ! need pdftoppm || ! need bwrap || ! need prlimit || ! need python3 || ! python3 -m venv --help >/dev/null 2>&1; then
  $SUDO apt-get update -qq && $SUDO apt-get install -y -qq ffmpeg poppler-utils bubblewrap util-linux python3 python3-venv python3-pip curl
fi
if ! need node || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | $SUDO -E bash - && $SUDO apt-get install -y -qq nodejs
fi

echo "== node packages and chromium"
npm install --no-audit --no-fund --loglevel=error
npx playwright install --with-deps chromium >/dev/null

echo "== python packages (.venv)"
[ -x .venv/bin/python ] || python3 -m venv .venv
.venv/bin/pip install -q --upgrade pip
.venv/bin/pip install -q sympy==1.13.3 numpy

if [ "${EXPLAINER_PYTHON_SANDBOX:-}" = "docker" ] || { need docker && docker info >/dev/null 2>&1; }; then
  echo "== python sandbox docker image"
  docker build -q -t explainer-python:1 services/python-sandbox >/dev/null
fi

echo "== self-test"
npm test --silent | tail -2
EXPLAINER_PYTHON_SANDBOX="${EXPLAINER_PYTHON_SANDBOX:-1}" node --input-type=module -e "import { runPythonAsync } from './engine/ai/python.mjs'; const r = await runPythonAsync('import sympy; print(sympy.sqrt(9))'); if (!r.ok || r.stdout.trim() !== '3') { console.error('Python sandbox failed:', r.error); process.exit(1); }"

echo "== starting the app"
mkdir -p app-data
pkill -f "node app/server.mjs" 2>/dev/null || true
sleep 1
node deploy/move-lessons.mjs
LOG_LINE=$(wc -l < app-data/server.log 2>/dev/null || echo 0)
nohup node app/server.mjs >> app-data/server.log 2>&1 &
for _ in $(seq 1 30); do tail -n +"$((LOG_LINE + 1))" app-data/server.log 2>/dev/null | grep -q "Explainer Studio on port" && break; sleep 1; done
PORT=$(tail -n +"$((LOG_LINE + 1))" app-data/server.log 2>/dev/null | grep -o "on port [0-9]*" | tail -1 | grep -o "[0-9]*$")
[ -n "$PORT" ] || { echo "the app did not start; see $ROOT/app-data/server.log"; tail -20 app-data/server.log; exit 1; }
if need ufw && $SUDO ufw status 2>/dev/null | grep -q "Status: active"; then $SUDO ufw allow "$PORT/tcp" >/dev/null && echo "opened port $PORT in ufw"; fi
IP=$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')
echo
echo "Explainer Studio is running: http://$IP:$PORT"
echo "log: $ROOT/app-data/server.log   stop: pkill -f 'node app/server.mjs'   update: git pull && bash deploy/vps.sh"
