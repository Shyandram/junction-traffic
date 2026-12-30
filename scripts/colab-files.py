#!/usr/bin/env python3
# colab-files.py TREE OUT SEED...: the files of TREE that a Colab run of the SEED files needs, limited to what the user approved for upload
# on 2026-12-22 (source under native/ physics/ library/ parity/ research/; never data sets, scenario packs, held-out data or ledgers) and on
# 2026-12-23 (the code of studio/js: .js and .mjs only, never meshes, textures or data). Other Studio files and the public map snapshots come
# from the public repository on the Colab side. That repository is an old snapshot: a test run with its Studio code tests other code than the
# commit's, and its results (pins too) are not the commit's. OUT.public lists the Studio files the run reaches and does not upload, with the
# commit's blob hash of each, and colab-dev.sh stops the run when the public one differs.
import collections, hashlib, os, re, sys
tree, out, *seeds = sys.argv[1:]
OK = ("native/", "physics/", "library/", "parity/", "research/")
BAD = re.compile(r"(^|/)(fixtures|data|results)/|ledger[^/]*\.json$|holdout|\.(gz|csv|xml|jsonl|temps|png|jpg)$|^native/scene/|(^|/)\.")
STUDIO = re.compile(r"^studio/js/.*\.m?js$")
allowed = lambda f: bool(STUDIO.match(f)) or f.startswith(OK) and not BAD.search(f)
files = {os.path.relpath(os.path.join(d, f), tree) for d, _, names in os.walk(tree) for f in names}
keep = {f for f in files if f.startswith("native/") and not BAD.search(f)}
todo, missing = [s for s in seeds if s in files], collections.defaultdict(set)
public = set()
while todo:
    f = todo.pop()
    if f in keep or f in public: continue
    (keep if allowed(f) else public).add(f)
    if not f.endswith((".mjs", ".js")): continue
    text = open(os.path.join(tree, f), encoding="utf8").read()
    # imports, and files named beside the module (new URL("./x", import.meta.url), "research/x.mjs" given to a child process)
    names = {os.path.normpath(os.path.join(os.path.dirname(f), m)) for m in re.findall(r"""["'`](\.{1,2}/[^"'`$]+)["'`]""", text)}
    names |= set(re.findall(r"""["'`]((?:native|physics|library|parity|research|studio/js)/[^"'`$ ]+)["'`]""", text))
    for name in names:
        if allowed(name) and name in files: todo.append(name)
        elif name in files or name.startswith("studio/"):
            missing[name].add(f)
            if name in files and name.startswith("studio/"): todo.append(name) # not uploaded; followed, to know what else it reaches
keep |= {f for f in files if re.match(r"((native|library|physics|research|parity)/)?package\.json$", f)}
keep = {f for f in keep if allowed(f)}
open(out, "w").write("\n".join(sorted(keep)) + "\n")
def blob(f):
    data = open(os.path.join(tree, f), "rb").read()
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()
open(out + ".public", "w").write("".join(f"{blob(f)} {f}\n" for f in sorted(public) if f.endswith((".mjs", ".js"))))
print(len(keep), dict(collections.Counter(f.split("/")[0] for f in keep)))
if missing: print("taken from the public repository if it has them:", len(missing), sorted(missing)[:12])
