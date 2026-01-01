#!/usr/bin/env bash
# v0.5 Task 7: the same matrix with W-10 off (the T6 population: cars only, every ghost at the lane limit), for the edge-crossing and validity comparison. Needs the Node 24 environment.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
res="$here/longrun-results"
for spec in "10km light" "10km heavy" "10km congested" "100km light" "100km heavy"; do
  set -- $spec
  for seed in 1 2 3; do
    name="$1-$2-s$seed-w10off"
    [ -s "$res/$name.json" ] && continue
    "$here/longrun-run.sh" "$res/$name.json" --scenario "long-freeway/$1" --demand "$2" --seed "$seed" --w10 false
    echo "$name done $(date +%T)"
  done
done
