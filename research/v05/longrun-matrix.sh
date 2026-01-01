#!/usr/bin/env bash
# v0.5 Task 7 Step 3: the run matrix, one case at a time (plan: 10 km light and heavy seeds 1-3, congested seeds 1-3 (dev), 100 km light and heavy seeds 1-3, 500 km light seed 1),
# each followed by a second fresh process of the same case for L3 (the repeat). Needs the Node 24 environment and JUNCTION_CORE_CLI.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
# RES (default research/v05/longrun-results, the T7 W-10-only run) names the results directory; EXTRA adds run arguments to every case (for example `--w11_merge false`).
res="${RES:-$here/longrun-results}"; mkdir -p "$res"
one() { # id demand seed [extra args]
  local id=$1 demand=$2 seed=$3; shift 3
  local name="$(basename "$id")-$demand-s$seed"
  for pass in "" "-repeat"; do
    [ -s "$res/$name$pass.json" ] && continue
    "$here/longrun-run.sh" "$res/$name$pass.json" --scenario "$id" --demand "$demand" --seed "$seed" ${EXTRA:-} "$@"
    echo "$name$pass done $(date +%T)"
  done
}
for demand in light heavy congested; do for seed in 1 2 3; do one long-freeway/10km $demand $seed --detector_m 5000; done; done
for demand in light heavy; do for seed in 1 2 3; do one long-freeway/100km $demand $seed; done; done
one long-freeway/500km light 1
