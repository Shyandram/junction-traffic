#!/bin/bash
# colab-place.sh SESSION NAME COMMIT 'CMD': build the core of COMMIT on a Colab CPU session and run CMD in COMMIT's own tree, real places, 3D
# models and browser checks included (scripts/colab-tree.py says which files may be uploaded; dev.sh on the server for the rest). The models
# are uploaded once per session. $OUT is a folder for results; its text files are fetched with colab-place.sh --get SESSION NAME DIR.
# Runs in the background on the session; this command waits for it. Stop a job with pkill -s PID of its run.sh, never the process group.
set -eu; D=$(cd "$(dirname "$0")" && pwd)
NODE_V=v24.22.3 CHROME_V=153.0.8010.12 # as on the server, so that pictures and hashes compare
ex() { timeout "$1" colab exec -s "$S" -f "$2" 2>&1; }
T=$(mktemp -d "${TMPDIR:-/tmp}/colab-place.XXXXXX"); trap 'rm -r "$T"' EXIT
if [ "$1" = --get ]; then S=$2; echo "import subprocess; subprocess.run('tar czf /content/$3.out.tgz -C /content/r/$3/out .', shell=True)" > "$T/g.py"; ex 90 "$T/g.py"
  mkdir -p "$4"; timeout 300 colab download -s "$S" "/content/$3.out.tgz" "$T/o.tgz" | tail -1; tar xzf "$T/o.tgz" -C "$4"; exit; fi
S=$1 N=$2 C=$(git rev-parse "$3") CMD=$4
python3 "$D/colab-tree.py" "$C" > "$T/all"; mkdir "$T/tree"; grep '^studio/assets/' "$T/all" > "$T/assets"; grep -v '^studio/assets/' "$T/all" > "$T/code"
git archive "$C" -- native physics library parity port research studio scripts | tar x -C "$T/tree"
tar czf "$T/code.tgz" -C "$T/tree" -T "$T/code"; printf '%s\n' "$CMD" > "$T/cmd.sh"
colab sessions 2>/dev/null | grep -q "$S" || colab new -s "$S" ${COLAB_HIGH_MEM:+--high-mem} 2>&1 | tail -1
put() { timeout 600 colab upload -s "$S" "$1" "$2" 2>&1 | tail -1; }
A=$(git rev-parse "$C:studio/assets" | cut -c1-16)
echo "import os; print('@assets', os.path.exists('/content/assets-$A/ok'))" > "$T/a.py"
if ! ex 90 "$T/a.py" | grep -q '@assets True'; then
  tar cf - -C "$T/tree" -T "$T/assets" | split -b 20M - "$T/assets.part."
  for f in "$T"/assets.part.*; do put "$f" "/content/$(basename "$f")"; done
  echo "import subprocess; print(subprocess.run('mkdir -p /content/assets-$A && cat /content/assets.part.* | tar x -C /content/assets-$A && rm /content/assets.part.* && touch /content/assets-$A/ok', shell=True))" > "$T/a.py"; ex 120 "$T/a.py"
fi
put "$T/code.tgz" "/content/$N.tgz"; put "$T/cmd.sh" "/content/$N.cmd.sh"
cat > "$T/run.py" <<P
import subprocess
open('/content/$N.run.sh','w').write(r'''
exec > /content/$N.log 2>&1
R=/content/r/$N; mkdir -p \$R/src \$R/new \$R/out /content/tmp; export PATH=/content/node/bin:\$PATH OUT=\$R/out CHROME=/content/chrome/chrome-headless-shell-linux64/chrome-headless-shell
( flock 9
  [ -x /content/node/bin/node ] || { cd /content; f=node-$NODE_V-linux-x64.tar.xz; curl -sSfLO https://nodejs.org/dist/$NODE_V/SHASUMS256.txt; curl -sSfLO https://nodejs.org/dist/$NODE_V/\$f
    grep " \$f\$" SHASUMS256.txt | sha256sum -c - && mkdir -p node && tar xJf \$f -C node --strip-components=1; }
  [ -x \$CHROME ] || { cd /content; curl -sSfLO https://storage.googleapis.com/chrome-for-testing-public/$CHROME_V/linux64/chrome-headless-shell-linux64.zip; unzip -qo chrome-headless-shell-linux64.zip -d chrome
    apt-get -qq update > /dev/null; apt-get -qq install -y fonts-noto-cjk libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 libxkbcommon0 libxcomposite1 libxdamage1 libxrandr2 libgbm1 libasound2* > /dev/null 2>&1; \$CHROME --version; }
) 9> /content/setup.lock
find \$R/new -mindepth 1 -delete; tar xzf /content/$N.tgz -C \$R/new; mkdir -p \$R/new/studio/assets; rsync -a /content/assets-$A/studio/assets/ \$R/new/studio/assets/
rsync -rc --delete --exclude /.verification \$R/new/ \$R/src/; cd \$R/src
[ -d .git ] || { git init -q; git -c user.name=runner -c user.email=runner@localhost commit -q --allow-empty -m run; }
K=/content/native/$(git ls-tree "$C" native/ | grep -v native/scene | sha1sum | cut -c1-16); mkdir -p \$K
( flock 9
  [ -f \$K/ok ] && exit 0
  [ -f \$R/build/CMakeCache.txt ] || cmake -S native/core -B \$R/build -DCMAKE_BUILD_TYPE=Release > /dev/null
  cmake --build \$R/build --parallel \$(nproc) > \$R/build.log 2>&1 && cp \$R/build/junction_* \$K/ && touch \$K/ok
) 9> \$K/lock || { grep -E "error" \$R/build.log | head -20; echo BUILD FAILED; echo 3 > /content/$N.rc; exit; }
B=\$K; export JUNCTION_NATIVE_CORE=\$B/junction_core.node JUNCTION_CORE_CLI=\$B/junction_core_cli JUNCTION_BEHAVIOUR_SAMPLER_TEST=\$B/junction_behaviour_sampler_test JUNCTION_MOTO_LATERAL_TEST=\$B/junction_moto_lateral_test JUNCTION_PYTHON=/usr/bin/python3
echo "BUILD OK $(git rev-parse --short "$C") on \$(nproc) CPUs, \$(free -g | awk '/Mem/{print \$2}') GB"; bash /content/$N.cmd.sh; echo \$? > /content/$N.rc
''')
subprocess.run('rm -f /content/$N.rc; nohup setsid bash /content/$N.run.sh > /dev/null 2>&1 &',shell=True)
P
ex 90 "$T/run.py" | tail -3
cat > "$T/poll.py" <<P
import os
rc='/content/$N.rc'; log='/content/$N.log'
print('@rc', open(rc).read().strip() if os.path.exists(rc) else 'running')
if os.path.exists(rc): print(open(log,errors='replace').read()[-20000:])
P
misses=0
while sleep 45; do
  if ! o=$(ex 60 "$T/poll.py") || ! grep -q '^@rc' <<< "$o"; then
    misses=$((misses + 1)); [ $misses -lt 6 ] && continue; echo "LOST $S: ${o:0:300}"; exit 5; fi
  misses=0; grep -q '^@rc running' <<< "$o" && continue
  echo "$o"; exit "$(awk '/^@rc/{print $2}' <<< "$o")"
done
