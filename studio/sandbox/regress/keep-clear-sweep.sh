#!/bin/bash
# keep-clear-sweep.sh <root> <out.jsonl> [rules-json]
# The G20 keep-clear regression sweep (studio/README.md 「斑馬線淨空與行人等候」量測): seeds 1 2 3 5 7 11 (tuned) and
# 4 6 8 9 10 12 (held out) × settings default user heavy15 heavy30 × 1800 s on the junction scene, run P at a time
# (default 12) with $NODE (default: node on PATH), each run killed after 1500 s of wall time (a hung run then shows as
# a missing line). Output is sorted (C locale), so two sweeps compare line by line.
# G26: when $KC_ARGS is set, its words (unquoted, so no spaces inside one option value) are appended to every run, e.g.
# KC_ARGS='--detail --settings {"kinematics":"rear-axle"}'; KC_WALL_LOG (keep-clear-run.mjs) passes through the environment.
set -euo pipefail
root=$1; out=$2; rules=${3:-}
here=$(cd "$(dirname "$0")" && pwd)
NODE=${NODE:-node}
KC_ARGS=${KC_ARGS:-}
export NODE here root rules KC_ARGS
for seed in 1 2 3 5 7 11 4 6 8 9 10 12; do
  for label in default user heavy15 heavy30; do echo "$seed $label"; done
done | xargs -P "${P:-12}" -L 1 bash -c '
  if [ -n "$rules" ]; then timeout 1500 "$NODE" "$here/keep-clear-run.mjs" "$root" "$0" "$1" 1800 --rules "$rules" $KC_ARGS
  else timeout 1500 "$NODE" "$here/keep-clear-run.mjs" "$root" "$0" "$1" 1800 $KC_ARGS; fi' | LC_ALL=C sort > "$out"
