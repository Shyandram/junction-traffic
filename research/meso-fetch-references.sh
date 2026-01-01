#!/usr/bin/env bash
# Fetch LIFT and SUMO_MESO_CASES at pinned commits into the git-ignored .junction-env/ext/.
# Neither repository has a LICENSE file (spec §3.5): never copy their content into this repo.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

# Plan ruling F1: .junction-env lives in the main checkout; a worktree resolves it via the git common dir.
if [ -n "${JUNCTION_ENV_ROOT:-}" ]; then
  ENV_ROOT="$JUNCTION_ENV_ROOT"
else
  ENV_ROOT="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.junction-env"
fi

# Resolve $ENV_ROOT/ext physically through its nearest existing ancestor, so nothing is created before the check.
BASE="$ENV_ROOT/ext"; REST=""
while [ ! -d "$BASE" ]; do REST="/$(basename "$BASE")$REST"; BASE="$(dirname "$BASE")"; done
EXT="$(cd "$BASE" && pwd -P)$REST"
# The ignore check runs in the repository that contains $ENV_ROOT/ext (the main checkout under F1), not this worktree.
if TOP="$(git -C "$BASE" rev-parse --show-toplevel 2>/dev/null)"; then
  git -C "$TOP" check-ignore -q "$EXT/" || { echo "refusing: $EXT is not git-ignored in $TOP" >&2; exit 1; }
fi
mkdir -p "$EXT"

fetch() { # name url commit
  local name="$1" url="$2" commit="$3" dir="$EXT/$1"
  if [ -e "$dir" ]; then
    # A stray directory inside another repository would let git act on that repository instead.
    [ "$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null)" = "$dir" ] || { echo "refusing: $dir exists and is not its own git checkout root" >&2; exit 1; }
  else
    git clone --quiet --no-checkout "$url" "$dir"
  fi
  git -C "$dir" checkout --quiet --detach "$commit"
  [ "$(git -C "$dir" rev-parse HEAD)" = "$commit" ] || { echo "$name: HEAD is not $commit" >&2; exit 1; }
  echo "$name $commit ok"
  if ! compgen -G "$dir/LICENSE*" >/dev/null; then
    echo "$name: no licence file at $commit; local comparison only (spec §8.6)"
  fi
}

fetch LIFT https://github.com/YCNi/LIFT.git da089ebebe77fe8f9e0988c90c59f2e0d280fc2c
fetch SUMO_MESO_CASES https://github.com/YCNi/SUMO_MESO_CASES.git 96a9a2a28ead848ac96955174a9cc80137aabff8
