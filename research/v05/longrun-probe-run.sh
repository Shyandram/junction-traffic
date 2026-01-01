#!/usr/bin/env bash
# v0.5 Task 2a: run one probe case under the thermal guard. Waits for Tctl < 70 C, then runs one case on core 12 (kill at 82 C).
#   research/v05/longrun-probe-run.sh OUT.json --case cost --length_m 10000 --horizon_s 58
# Needs the Node 24 environment and JUNCTION_CORE_CLI; JUNCTION_THERMAL_RUN names the thermal guard wrapper (default: thermal-run on PATH). One case at a time.
set -eu
out=$1; shift
while :; do
  t=$(sensors | awk '/Tctl/ {gsub(/[+°C]/, "", $2); print int($2)}')
  [ "$t" -lt 70 ] && break
  sleep 10
done
here=$(cd "$(dirname "$0")" && pwd)
thermal_run=${JUNCTION_THERMAL_RUN:-thermal-run}
OUT="$out" "$thermal_run" 12 82 "${out%.json}-thermal" -- bash -c 'node "$0" "$@" > "$OUT"' "$here/longrun-probe.mjs" "$@" 2>&1 | tail -1
