#!/usr/bin/env python3
# colab-tree.py COMMIT: the files of COMMIT that colab-place.sh may upload, one per line; stdin nothing. What the user approved: source code
# (2026-12-22, 23) and, on 2026-12-26 (「都可以搬」), the map snapshots of the real places, the traffic surveys of the demand and the 3D models with
# their textures. Never: held-out and calibration recordings (AMIT, Ankeng, NGSIM, Wugu detectors), their results and ledgers, scenario packs,
# keys, .junction-env, .git.
import re, subprocess, sys
TOP = ("native/", "physics/", "library/", "parity/", "port/", "research/", "studio/", "scripts/")
FIXTURE = re.compile(r"^research/fixtures/(place-[^/]+/|demand-counts/|site-[^/]+\.json$|synthetic-[^/]+$)")
CODE = re.compile(r"\.(m?js|cjs|py|sh|c|cc|cpp|h|hpp|css|html|txt|cmake)$")
NEVER = re.compile(r"holdout|ledger|ngsim|i-?80|wugu|/g15/|(^|/)\.|\.(pem|key|env|temps)$|credential|secret", re.I)
FIELD = re.compile(r"amit|ankeng|^research/data/|(^|/)[^/]*results[^/]*/", re.I) # code that names them may go, their data may not
SKIP = re.compile(r"^studio/media(-private)?/|^research/amit-eval/|^port/carla/|^native/scene/|__pycache__")
RESEARCH = re.compile(r"^research/(vehicle-body-shapes\.json|g12-interchanges/[^/]+\.json|v\d+/(baseline-hashes|behaviour-vectors|engine-stream-vectors)[^/]*\.json)$") # other research data stay
def allowed(f):
    if f.endswith("/counts-no-open-licence.json"): return False
    if f in ("package.json", "package-lock.json", "pyproject.toml"): return True
    if not f.startswith(TOP) or SKIP.search(f): return False
    if f.startswith("research/fixtures/"): return bool(FIXTURE.match(f)) and not NEVER.search(f) and not re.search("amit|ankeng", f, re.I)
    if CODE.search(f): return not re.search(r"(^|/)\.|holdout-?data|credential|secret", f)
    if f.startswith(("research/", "scripts/")): return bool(RESEARCH.match(f))
    return not NEVER.search(f) and not FIELD.search(f)
if __name__ == "__main__":
    names = subprocess.run(["git", "ls-tree", "-r", "--name-only", "-z", sys.argv[1]], check=True, capture_output=True, text=True).stdout.split("\0")
    print("\n".join(f for f in names if f and allowed(f)))
