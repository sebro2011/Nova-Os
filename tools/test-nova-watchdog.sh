#!/bin/bash
# Watchdog tests for bootable/rootfs/usr/local/sbin/nova-update-watchdog.
# Everything happens in a scratch dir with env overrides — never touches /opt.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WATCHDOG="${REPO_ROOT}/bootable/rootfs/usr/local/sbin/nova-update-watchdog"
WORK="$(mktemp -d)"
PORT=$(( (RANDOM % 20000) + 15000 ))
PIDS=()
trap 'for pid in "${PIDS[@]}"; do kill "$pid" 2>/dev/null; done; rm -rf "$WORK"' EXIT
PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); echo "PASS  $1"; }
bad() { FAIL=$((FAIL+1)); echo "FAIL  $1"; }

setup_case() {
  rm -rf "${WORK}/opt" "${WORK}/prev" "${WORK}/bad" "${WORK}/state" "${WORK}/version"
  mkdir -p "${WORK}/opt" "${WORK}/prev" "${WORK}/state"
  printf '<!doctype html><html><body>OLD</body></html>' > "${WORK}/prev/index.html"
  printf '<!doctype html><html><body>NEW</body></html>' > "${WORK}/opt/index.html"
  printf 'nova-os-v1.0.1\n' > "${WORK}/version"
}

serve_opt() { # health server that serves the CURRENT opt dir
  ( cd "${WORK}/opt" && python3 -m http.server "$PORT" >/dev/null 2>&1 ) &
  PIDS+=($!)
  sleep 0.4
}

run_watchdog() {
  NOVA_OPT_DIR="${WORK}/opt" NOVA_PREVIOUS_DIR="${WORK}/prev" NOVA_BAD_DIR="${WORK}/bad" \
  NOVA_WATCHDOG_DIR="${WORK}/state" NOVA_VERSION_FILE="${WORK}/version" \
  NOVA_HEALTH_URL="$1" NOVA_WATCHDOG_TIMEOUT="${2:-2}" \
    bash "$WATCHDOG"
}

# --- Case 1: healthy boot, no pending update -------------------------------
setup_case; serve_opt
OUT="$(run_watchdog "http://127.0.0.1:${PORT}/index.html" 2)"; CODE=$?
[[ $CODE -eq 0 && "$(cat "${WORK}/opt/index.html")" == *NEW* ]] && ok "healthy boot, no pending marker: no changes" || bad "case 1 failed ($OUT)"
kill "${PIDS[-1]}" 2>/dev/null; unset 'PIDS[-1]'

# --- Case 2: healthy boot, pending update → confirmed ----------------------
setup_case; serve_opt
printf '{"previous":"nova-os-v1.0.0","applied":"nova-os-v1.0.1"}\n' > "${WORK}/state/pending-update"
OUT="$(run_watchdog "http://127.0.0.1:${PORT}/index.html" 2)"; CODE=$?
[[ $CODE -eq 0 && ! -f "${WORK}/state/pending-update" && "$(cat "${WORK}/version")" == "nova-os-v1.0.1" ]] && ok "healthy boot confirms pending update (marker cleared, version kept)" || bad "case 2 failed ($OUT)"
kill "${PIDS[-1]}" 2>/dev/null; unset 'PIDS[-1]'

# --- Case 3: unhealthy twice → rollback -------------------------------------
setup_case
URL="http://127.0.0.1:1/index.html"   # closed port → unhealthy
printf '{"previous":"nova-os-v1.0.0","applied":"nova-os-v1.0.1"}\n' > "${WORK}/state/pending-update"
echo 1 > "${WORK}/state/consecutive-failures"   # previous unhealthy boot already counted
OUT="$(run_watchdog "$URL" 1)"; CODE=$?
if [[ $CODE -eq 0 && "$(cat "${WORK}/opt/index.html")" == *OLD* && ! -f "${WORK}/state/pending-update" && "$(cat "${WORK}/version")" == "nova-os-v1.0.0" && -d "${WORK}/bad" ]]; then
  ok "second consecutive unhealthy boot rolls back to previous bundle"
else
  bad "case 3 failed (code=$CODE out=$OUT opt=$(cat "${WORK}/opt/index.html") version=$(cat "${WORK}/version"))"
fi

# --- Case 4: unhealthy but no pending marker → never touches /opt/nova ------
setup_case
OUT="$(run_watchdog "$URL" 1)"; CODE=$?
[[ $CODE -eq 0 && "$(cat "${WORK}/opt/index.html")" == *NEW* && "$(cat "${WORK}/state/consecutive-failures")" == "1" ]] && ok "unhealthy without marker: bundle untouched, counter incremented" || bad "case 4 failed ($OUT)"

# --- Case 5: first unhealthy boot with pending marker → no rollback yet -----
setup_case
printf '{"previous":"nova-os-v1.0.0","applied":"nova-os-v1.0.1"}\n' > "${WORK}/state/pending-update"
OUT="$(run_watchdog "$URL" 1)"; CODE=$?
[[ $CODE -eq 0 && "$(cat "${WORK}/opt/index.html")" == *NEW* && "$(cat "${WORK}/state/consecutive-failures")" == "1" && -f "${WORK}/state/pending-update" ]] && ok "first unhealthy boot: no rollback yet, counter incremented" || bad "case 5 failed ($OUT)"

# --- Case 6: unhealthy with marker but previous missing → fail loudly -------
setup_case; rm -rf "${WORK}/prev"
printf '{"previous":"nova-os-v1.0.0","applied":"nova-os-v1.0.1"}\n' > "${WORK}/state/pending-update"
echo 1 > "${WORK}/state/consecutive-failures"
OUT="$(run_watchdog "$URL" 1)"; CODE=$?
[[ $CODE -eq 1 && "$(cat "${WORK}/opt/index.html")" == *NEW* ]] && ok "rollback without previous bundle fails loudly, bundle preserved" || bad "case 6 failed (code=$CODE out=$OUT)"

for pid in "${PIDS[@]}"; do kill "$pid" 2>/dev/null; done
echo
echo "RESULT: ${PASS} passed, ${FAIL} failed"
exit $((FAIL > 0))
