#!/usr/bin/env bash
# On-device smoke test — Gate 3 of M0. Needs the board flashed and on the network.
#
#   ./scripts/smoke-test.sh [host]
#
# Exercises every M0 endpoint and checks the machine actually heats in
# simulation. Does not need jq.

set -uo pipefail

HOST="${1:-philcoino-s3.local}"
BASE="http://${HOST}"
PASS=0
FAIL=0

ok()   { echo "  ok    $1"; PASS=$((PASS + 1)); }
bad()  { echo "  FAIL  $1"; FAIL=$((FAIL + 1)); }

# expect <label> <expected-status> <curl args...>
expect() {
  local label="$1" want="$2"; shift 2
  local got
  got=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$@")
  if [ "$got" = "$want" ]; then ok "$label ($got)"; else bad "$label — wanted $want, got $got"; fi
}

echo "== mDNS =="
if command -v dns-sd >/dev/null 2>&1; then
  timeout 3 dns-sd -B _http._tcp 2>/dev/null | grep -qi philcoino \
    && ok "advertised over mDNS" || echo "  skip  mDNS browse inconclusive (not fatal)"
fi

echo "== reachable =="
# Retry: a .local name can take a few seconds to resolve on the first hit,
# especially right after an mDNS browse, and a single short timeout reports a
# healthy board as dead.
reachable=0
for attempt in 1 2 3 4 5; do
  if curl -s --max-time 10 "${BASE}/api/state" >/dev/null 2>&1; then
    reachable=1; break
  fi
  sleep 2
done
if [ "$reachable" = 1 ]; then
  ok "GET /api/state reachable"
else
  bad "cannot reach ${BASE} after 5 attempts — flashed and on the network?"
  echo "        if using a .local name, try the raw IP instead"
  exit 1
fi

echo "== implemented endpoints =="
expect "GET  /api/state"       200 "${BASE}/api/state"
expect "GET  /api/config"      200 "${BASE}/api/config"
expect "POST /api/scale/tare"  200 -X POST "${BASE}/api/scale/tare"
expect "POST /api/fault/clear" 200 -X POST "${BASE}/api/fault/clear"
expect "GET  /api/ota"         200 "${BASE}/api/ota"

echo "== shots =="
# Nothing here starts a shot: from idle, start is refused. Stopping when nothing
# is running is idempotent by contract, so it must succeed and do nothing.
expect "POST /api/shot/start from idle" 409 -X POST -H 'content-type: application/json' \
       -d '{"target":30}' "${BASE}/api/shot/start"
expect "POST /api/shot/start by=time"   400 -X POST -H 'content-type: application/json' \
       -d '{"by":"time","target":30}' "${BASE}/api/shot/start"
expect "POST /api/shot/stop (no shot)"  200 -X POST "${BASE}/api/shot/stop"

echo "== validation =="
expect "POST /api/mode {bogus}" 400 -X POST -H 'content-type: application/json' \
       -d '{"mode":"nonsense"}' "${BASE}/api/mode"
expect "POST /api/pump {}"      400 -X POST -H 'content-type: application/json' \
       -d '{}' "${BASE}/api/pump"
# Calibrating with no reference mass must be refused, not stored — a near-zero
# factor makes every later reading absurd.
expect "POST /api/scale/calibrate {}" 400 -X POST -H 'content-type: application/json' \
       -d '{}' "${BASE}/api/scale/calibrate"
# An OTA payload that is not a firmware image must be refused BEFORE the standby
# slot is erased. Rejected on the header, so nothing is written and the running
# image is untouched — safe to run against a live machine.
expect "POST /api/ota {not an image}" 400 -X POST \
       -H 'content-type: application/octet-stream' -H 'Expect:' \
       --data-binary 'this is not a firmware image' "${BASE}/api/ota"
# The web partition takes the whole 2 MB image or nothing. Refused on the size
# alone, before a sector is erased, so this cannot cost you the UI.
expect "POST /api/ota/web {wrong size}" 400 -X POST \
       -H 'content-type: application/octet-stream' -H 'Expect:' \
       --data-binary 'too short to be a partition image' "${BASE}/api/ota/web"

echo "== config patch persists =="
curl -s -X PATCH -H 'content-type: application/json' \
     -d '{"brew_setpoint_c":94.5}' "${BASE}/api/config" >/dev/null
sleep 1
curl -s "${BASE}/api/config" | grep -q '"brew_setpoint_c":94.5' \
  && ok "PATCH applied" || bad "PATCH did not apply"

echo "== pump clamping (cap 90, min 50) =="
curl -s -X POST -H 'content-type: application/json' -d '{"pct":100}' "${BASE}/api/pump" >/dev/null
sleep 1
curl -s "${BASE}/api/state" | grep -q '"pump_pct":90' \
  && ok "100% clamped to cap 90" || bad "cap not enforced"

curl -s -X POST -H 'content-type: application/json' -d '{"pct":10}' "${BASE}/api/pump" >/dev/null
sleep 1
curl -s "${BASE}/api/state" | grep -q '"pump_pct":50' \
  && ok "10% raised to min 50" || bad "min not enforced"

curl -s -X POST -H 'content-type: application/json' -d '{"pct":0}' "${BASE}/api/pump" >/dev/null
sleep 1
curl -s "${BASE}/api/state" | grep -q '"pump_pct":0' \
  && ok "0% stays off" || bad "0 should mean off"

echo "== simulated boiler heats =="
if ! curl -s -m 10 "${BASE}/api/state" | grep -q '"sim":true'; then
  echo "  skip  real hardware (sim=false) — nothing heats without the SSR (M2)"
else
before=$(curl -s "${BASE}/api/state" | sed -n 's/.*"brew_c":\([0-9.-]*\).*/\1/p')
curl -s -X POST -H 'content-type: application/json' -d '{"mode":"brew"}' "${BASE}/api/mode" >/dev/null
echo "  heating for 20 s from ${before} C ..."
sleep 20
after=$(curl -s "${BASE}/api/state" | sed -n 's/.*"brew_c":\([0-9.-]*\).*/\1/p')
echo "  now ${after} C"
awk -v a="$before" -v b="$after" 'BEGIN { exit !(b > a + 5) }' \
  && ok "boiler warmed" || bad "boiler did not warm (${before} -> ${after})"

curl -s -X POST -H 'content-type: application/json' -d '{"mode":"idle"}' "${BASE}/api/mode" >/dev/null
fi

echo
echo "${PASS} passed, ${FAIL} failed"
[ "$FAIL" -eq 0 ] || exit 1
echo "Now run:  bun scripts/ws-probe.ts ${HOST}"
