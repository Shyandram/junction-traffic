#!/bin/bash
# colab-dev.sh SESSION NAME COMMIT 'CMD' SEED...: build the core of COMMIT on a Colab CPU session and run CMD in its tree, like dev.sh on the
# server. SEED are the test or script files CMD runs; only they and what they import are uploaded (scripts/colab-files.py). CMD runs with
# JUNCTION_CORE_CLI and the other built files set; results it writes to $OUT are printed by the last command of CMD, or fetched by the caller.
set -eu; S=$1 N=$2 C=$3 CMD=$4; shift 4
T=$(mktemp -d "${TMPDIR:-/tmp}/colab-dev.XXXXXX"); trap 'rm -r "$T"' EXIT
mkdir "$T/tree"; git archive "$C" -- native physics library parity research studio ':!research/fixtures' ':!native/scene' | tar x -C "$T/tree" # studio: colab-files.py uploads only studio/js
python3 "$(dirname "$0")/colab-files.py" "$T/tree" "$T/list" "$@"
tar czf "$T/src.tar.gz" -C "$T/tree" -T "$T/list"
printf '%s\n' "$CMD" > "$T/cmd.sh"
colab sessions 2>/dev/null | grep -q "$S" || colab new -s "$S" 2>&1 | tail -1
timeout 300 colab upload -s "$S" "$T/src.tar.gz" "/content/$N.tar.gz" 2>&1 | tail -1
timeout 60 colab upload -s "$S" "$T/cmd.sh" "/content/$N.cmd.sh" 2>&1 | tail -1
cat > "$T/run.py" <<P
import subprocess
open('/content/$N.run.sh','w').write(r'''
exec > /content/$N.log 2>&1
R=/content/r/$N; mkdir -p \$R/src \$R/new \$R/out; export PATH=/content/node/bin:\$PATH OUT=\$R/out
( flock 9
  [ -x /content/node/bin/node ] || { cd /content; curl -sSfLO https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt; f=\$(awk '/linux-x64.tar.xz/{print \$2}' SHASUMS256.txt); curl -sSfLO https://nodejs.org/dist/latest-v24.x/\$f
    grep " \$f\$" SHASUMS256.txt | sha256sum -c - && mkdir -p node && tar xJf \$f -C node --strip-components=1; }
  [ -d /content/public ] || git clone -q --depth 1 https://github.com/Shyandram/junction-traffic.git /content/public
) 9> /content/setup.lock
find \$R/new -mindepth 1 -delete; tar xzf /content/$N.tar.gz -C \$R/new
rsync -rc /content/public/ \$R/src/ --exclude .git --exclude native; rsync -rc \$R/new/ \$R/src/; rsync -rc --delete \$R/new/native/ \$R/src/native/
cd \$R/src
stale=\$(while read -r h f; do [ "\$(git hash-object "\$f" 2>/dev/null)" = "\$h" ] || echo "\$f"; done <<'PUB'
$(cat "$T/list.public")
PUB
)
[ -z "\$stale" ] || [ -n "${JUNCTION_COLAB_STALE:-}" ] || { echo "STALE: the public repository's copy differs from $C, so this run would not test it:"; echo "\$stale"; echo 6 > /content/$N.rc; exit; }
# The built files are kept per state of native/ for every NAME of the session, so that the same core is built once (a second run waits
# for the first); a changed core is built on from this NAME's last build.
# Each job is a session of its own (setsid): stop yours with pkill -s PID of its run.sh, never the kernel's process group.
K=/content/native/$(git ls-tree "$C" native/ | grep -v native/scene | sha1sum | cut -c1-16); mkdir -p \$K
( flock 9
  [ -f \$K/ok ] && exit 0
  [ -f \$R/build/CMakeCache.txt ] || cmake -S native/core -B \$R/build -DCMAKE_BUILD_TYPE=Release > /dev/null
  cmake --build \$R/build --parallel \$(nproc) > \$R/build.log 2>&1 && cp \$R/build/junction_* \$K/ && touch \$K/ok
) 9> \$K/lock || { grep -E "error" \$R/build.log | head -20; echo BUILD FAILED; echo 3 > /content/$N.rc; exit; }
B=\$K; export JUNCTION_NATIVE_CORE=\$B/junction_core.node JUNCTION_CORE_CLI=\$B/junction_core_cli JUNCTION_BEHAVIOUR_SAMPLER_TEST=\$B/junction_behaviour_sampler_test JUNCTION_MOTO_LATERAL_TEST=\$B/junction_moto_lateral_test JUNCTION_PYTHON=/usr/bin/python3
echo "BUILD OK $(git rev-parse --short "$C") on \$(nproc) CPUs"; bash /content/$N.cmd.sh; echo \$? > /content/$N.rc
''')
subprocess.run('rm -f /content/$N.rc; nohup setsid bash /content/$N.run.sh > /dev/null 2>&1 &',shell=True)
P
timeout 90 colab exec -s "$S" -f "$T/run.py" 2>&1 | tail -3
cat > "$T/poll.py" <<P
import os
rc='/content/$N.rc'; log='/content/$N.log'
print('@rc', open(rc).read().strip() if os.path.exists(rc) else 'running')
if os.path.exists(rc): print(open(log,errors='replace').read()[-20000:])
P
misses=0
while sleep 45; do
  if ! o=$(timeout 60 colab exec -s "$S" -f "$T/poll.py" 2>&1) || ! grep -q '^@rc' <<< "$o"; then
    misses=$((misses + 1)); [ $misses -lt 6 ] && continue; echo "LOST $S: ${o:0:300}"; exit 5; fi
  misses=0; grep -q '^@rc running' <<< "$o" && continue
  echo "$o"; exit "$(awk '/^@rc/{print $2}' <<< "$o")"
done
