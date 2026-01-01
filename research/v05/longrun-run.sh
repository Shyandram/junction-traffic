#!/usr/bin/env bash
# v0.5 Task 7: run one long-run case under the thermal guard. Waits for Tctl < 70 C, takes the heavy-job lock, runs on core 12 (kill at 82 C) with node --expose-gc.
#   research/v05/longrun-run.sh OUT.json --scenario long-freeway/100km --demand light --seed 1 [more --name value pairs for longrun-run.mjs]
# Needs the Node 24 environment and JUNCTION_CORE_CLI; JUNCTION_THERMAL_RUN names the thermal guard wrapper (default: thermal-run on PATH). The thermal log is OUT-thermal.temps (peak Tctl is its last line).
set -eu
out=$1; shift
while :; do
  t=$(sensors | awk '/Tctl/ {gsub(/[+°C]/, "", $2); print int($2)}')
  [ "$t" -lt 70 ] && break
  sleep 10
done
here=$(cd "$(dirname "$0")" && pwd)
thermal_run=${JUNCTION_THERMAL_RUN:-thermal-run}
flock /tmp/junction-heavy.lock "$thermal_run" 12 82 "${out%.json}-thermal" -- node --expose-gc "$here/longrun-run.mjs" --out "$out" "$@" 2>&1 | tail -1
