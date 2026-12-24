#!/usr/bin/env bash
# The quality gate every factory change must pass before review, and again before merge.
# Free: it never loads .env and never calls a paid model. Usage: bash scripts/factory/gate.sh [base-ref]
set -uo pipefail
cd "$(dirname "$0")/../.."
BASE="${1:-origin/main}"
fail=0
say() { printf '== %s\n' "$*"; }
bad() { printf 'FAIL: %s\n' "$*"; fail=1; }

git fetch -q origin 2>/dev/null || true
MB=$(git merge-base HEAD "$BASE" 2>/dev/null || echo "$BASE")
CHANGED=$( { git diff --name-only "$MB"; git ls-files --others --exclude-standard; } | sort -u)

say "files changed against $BASE"
echo "${CHANGED:-(none)}"

say "forbidden paths"
echo "$CHANGED" | grep -E '^(\.env|app-data/|out/|cache/|lessons/[^/]+/solved/)' && bad "touches a protected path"

say "secrets"
if git diff "$MB" -- . ':!package-lock.json' | grep -E '^\+' | grep -Ei '(sk-[a-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY|(api[_-]?key|secret|token|password)["'"'"' ]*[:=] *["'"'"'][A-Za-z0-9_\-]{16,})'; then
  bad "a line that looks like a secret was added"
fi

say "syntax"
for f in $(echo "$CHANGED" | grep -E '\.(m?js)$'); do
  [ -f "$f" ] && { node --check "$f" 2>&1 || bad "syntax error in $f"; }
done
for f in $(echo "$CHANGED" | grep -E '\.json$'); do
  [ -f "$f" ] && { node -e "JSON.parse(require('fs').readFileSync('$f','utf8'))" 2>&1 || bad "invalid JSON in $f"; }
done

say "dependencies"
[ -d node_modules ] || { echo "node_modules missing, installing"; npm ci --no-audit --no-fund --loglevel=error || bad "npm ci failed"; }

say "self-tests (npm test, clean environment, no keys)"
# A worktree has no .venv of its own (it is not in git): borrow the live checkout's, which has sympy and numpy.
PY=.venv/bin/python; [ -x "$PY" ] || PY=/home/ubuntu/explainer-studio/.venv/bin/python
[ -x "$PY" ] || bad "no Python with sympy found (.venv missing here and in the live checkout)"
LOG=$(mktemp)
if env -i PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}" PYTHON="$(cd "$(dirname "$PY")" && pwd)/$(basename "$PY")" timeout 900 npm test >"$LOG" 2>&1; then
  grep -E '^\S+ (tests|pass|fail) ' "$LOG"
else
  awk '/failing tests/{f=1} f' "$LOG" | head -80; bad "npm test failed"
fi
rm -f "$LOG"

if [ "$fail" -eq 0 ]; then echo "GATE: PASS"; else echo "GATE: FAIL"; fi
exit "$fail"
