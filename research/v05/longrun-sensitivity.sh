#!/usr/bin/env bash
# v0.5 Task 7: the front_m sensitivity table (report only, rules register K-33): 10 km, light and heavy, seeds 1 to 3, front_m 500 and 2,000 (1,000 is the matrix of longrun-matrix.sh).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
res="$here/longrun-results"
for front in 500 2000; do for demand in light heavy; do for seed in 1 2 3; do
  name="10km-$demand-s$seed-front$front"
  [ -s "$res/$name.json" ] && continue
  "$here/longrun-run.sh" "$res/$name.json" --scenario long-freeway/10km --demand "$demand" --seed "$seed" --front_m "$front"
  echo "$name done $(date +%T)"
done; done; done
