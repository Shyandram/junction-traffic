#!/usr/bin/env bash
# Reproduce the A02 SUMO/Junction one-factor ablation. Usage: bash research/amit-sumo-ablation-run.sh OUT_DIR
set -euo pipefail
out=$(realpath -m "$1")
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$here"
source .junction-env/activate.sh
data=.junction-env/data/amit-si-4.3
fixtures=research/fixtures/amit-sumo-ablation
mkdir -p "$out/junction" "$out/variants"
export TMPDIR="$out/tmp"; mkdir -p "$TMPDIR"
for clip in 01 02 03; do
  core="$out/a02-$clip-core"; report="$out/a02-$clip-junction.json"
  if [ ! -f "$core/manifest.json" ]; then
    node research/amit-cross-site-cli.mjs "$data/A03/A03-01" "$data/A02/A02-$clip" --training-movement A:C \
      --holdout-movement A:C --release 4.3 --signal-audit --export-holdout "$core" > "$report"
    node research/amit-sumo.mjs "$core/manifest.json" "$report" "$out/a02-$clip-sumo"
  fi
  node research/amit-sumo-ablation.mjs sumo "$core/manifest.json" "$report" "$out/sumo-$clip" "$fixtures/sumo-variants.json" \
    > "$out/sumo-$clip.json"
  for variant in "$fixtures"/junction/*.json; do
    node research/amit-sumo-ablation.mjs junction "$core/manifest.json" "$report" "$variant" \
      > "$out/junction/$clip-$(basename "$variant")"
  done
  # Diagnostic: Junction fed with SUMO's realised insertion tick and speed (default vType, seed 42).
  for spec in 'j-sumoarr:{}' 'j-sumoarr-setback1:{"closed_loop":{"signal_stop_setback_m":1}}' \
    'j-sumoarr-sumo-all:{"closed_loop":{"following":"leader-braking-v1","leader_headway_s":1,"signal_stop_setback_m":1},"profiles":{"car":{"gap":2.5,"acceleration":2.6,"braking":4.5},"motorcycle":{"gap":2.5,"acceleration":6,"braking":10}}}'; do
    name=${spec%%:*}; body=${spec#*:}
    echo "{\"name\":\"$name\",\"arrivals_from_sumo_fcd\":\"$out/sumo-$clip/default-42.fcd.xml\",${body:1}" | sed 's/,}$/}/' \
      > "$out/variants/$name-$clip.json"
    node research/amit-sumo-ablation.mjs junction "$core/manifest.json" "$report" "$out/variants/$name-$clip.json" \
      > "$out/junction/$clip-$name.json"
  done
done
python3 research/amit-sumo-ablation-table.py "$out"/sumo-0{1,2,3}.json "$out"/junction/*.json > "$out/table.md"
