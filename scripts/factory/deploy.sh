#!/usr/bin/env bash
# Puts merged main live on this VPS: fast-forward the live checkout, gate, restart the app on its port, health-check,
# and roll back to the previous commit if anything fails. Usage: bash scripts/factory/deploy.sh [--restart]
# --restart only restarts the app at the current commit.
# Unlike deploy/vps.sh it installs no system packages; it restarts only the process that serves the live port.
set -euo pipefail
LIVE=/home/ubuntu/explainer-studio
PORT="${LIVE_PORT:-8788}"
cd "$LIVE"
exec 9>/tmp/explainer-factory-deploy.lock
flock -n 9 || { echo "another deploy is running"; exit 1; }

# The app runs as the systemd user service explainer-live. Agents run inside T3 scopes that are killed when their
# session ends, taking every child with them (setsid doesn't leave the cgroup), so the app must not be our child.
restart() {
  local pid
  systemctl --user stop explainer-live 2>/dev/null || true
  pid=$(ss -ltnpH "sport = :$PORT" 2>/dev/null | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2 || true)
  if [ -n "$pid" ]; then
    [ "$(readlink "/proc/$pid/cwd")" = "$LIVE" ] || { echo "port $PORT is served by a process outside $LIVE; refusing to stop it"; return 1; }
    kill "$pid"; for _ in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
    kill -0 "$pid" 2>/dev/null && kill -9 "$pid"
  fi
  (set -a; . ./.env; set +a; node deploy/move-lessons.mjs)
  systemd-run --user --quiet --collect --unit=explainer-live -p WorkingDirectory="$LIVE" -p Restart=on-failure \
    bash -c 'set -a; . ./.env; set +a; exec node app/server.mjs >> app-data/server.log 2>&1 < /dev/null'
  for _ in $(seq 1 40); do
    [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/")" = 200 ] && return 0; sleep 1
  done
  echo "the app did not answer on port $PORT"; tail -20 app-data/server.log; return 1
}

rollback() {
  echo "ROLLBACK to ${PREV:0:7}"
  git reset -q --keep "$PREV"
  git diff --quiet "$PREV" "$NEW" -- package-lock.json || npm ci --no-audit --no-fund --loglevel=error
  restart && echo "rolled back; live at ${PREV:0:7}"
  exit 1
}

if [ "${1:-}" = --restart ]; then restart && echo "RESTARTED $(git rev-parse --short HEAD)"; exit; fi

[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "the live checkout has uncommitted changes; not deploying"; git status --short; exit 1; }
[ "$(git branch --show-current)" = main ] || { echo "the live checkout is not on main; not deploying"; exit 1; }

PREV=$(git rev-parse HEAD)
git fetch -q origin main
git merge --ff-only -q origin/main || { echo "main cannot fast-forward to origin/main; not deploying"; exit 1; }
NEW=$(git rev-parse HEAD)
[ "$PREV" != "$NEW" ] || { echo "already live at ${NEW:0:7}"; exit 0; }
echo "deploying ${PREV:0:7} -> ${NEW:0:7}"

if ! git diff --quiet "$PREV" "$NEW" -- package-lock.json; then npm ci --no-audit --no-fund --loglevel=error; fi

bash scripts/factory/gate.sh "$PREV" || rollback
restart || rollback
echo "DEPLOYED ${NEW:0:7}"
