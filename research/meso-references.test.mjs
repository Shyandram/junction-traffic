import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";

import { REFERENCES, REPO_ROOT, locatePython, locateReference } from "./meso-references.mjs";

const scratch = [];
const tempDir = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(dir);
  return dir;
};
after(() => { for (const dir of scratch) rmSync(dir, { recursive: true, force: true }); });

const git = (...args) => spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });

test("fetch script pins both commits and targets an ignored directory", () => {
  const script = readFileSync(join(REPO_ROOT, "research/meso-fetch-references.sh"), "utf8");
  for (const { commit } of Object.values(REFERENCES)) {
    assert.match(commit, /^[0-9a-f]{40}$/);
    assert.ok(script.includes(commit), `script pins ${commit}`);
  }
  // As the fetch script does: the ignore rule is checked in the checkout that holds .junction-env (the main one; in a
  // worktree .junction-env is a symlink to it, and git refuses paths beyond a symlink). On the main checkout this is
  // the checkout itself.
  const top = dirname(git("rev-parse", "--path-format=absolute", "--git-common-dir").stdout.trim());
  assert.equal(spawnSync("git", ["-C", top, "check-ignore", "-q", ".junction-env/ext/LIFT"], { encoding: "utf8" }).status, 0);
  const tracked = git("ls-files").stdout.split("\n").filter(Boolean);
  const copied = tracked.filter(path => /(^|\/)(model\.py|create_objects\.py|corridor\.rou\.xml|motorway\.net\.xml|corridor_meso\.sumocfg)$/.test(path));
  assert.deepEqual(copied, [], "no reference file is vendored into the repository");
});

test("a missing checkout yields the spec's skip message", () => {
  const root = tempDir("meso-ref-");
  assert.deepEqual(locateReference("lift", { root }), { missing: "LIFT checkout missing: run research/meso-fetch-references.sh" });
});

function scratchRepo({ ignoreEnv }) {
  const root = tempDir("meso-ref-repo-");
  const run = (...args) => assert.equal(spawnSync("git", ["-C", root, ...args], { encoding: "utf8" }).status, 0, args.join(" "));
  run("init", "-q");
  if (ignoreEnv) writeFileSync(join(root, ".gitignore"), "/.junction-*/\n");
  run("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "scratch");
  return root;
}
// GIT_ALLOW_PROTOCOL=file: a guard regression fails offline instead of cloning from GitHub.
const fetchScript = (envRoot) => spawnSync("bash", [join(REPO_ROOT, "research/meso-fetch-references.sh")],
  { encoding: "utf8", env: { ...process.env, JUNCTION_ENV_ROOT: envRoot, GIT_ALLOW_PROTOCOL: "file" } });

test("a stray directory inside another repository is not a checkout", () => {
  const root = scratchRepo({ ignoreEnv: true });
  const dir = join(root, ".junction-env/ext/LIFT");
  mkdirSync(dir, { recursive: true });
  assert.deepEqual(locateReference("lift", { root }),
    { missing: `LIFT directory ${dir} is not a git checkout root: remove it and run research/meso-fetch-references.sh` });
  const refused = fetchScript(join(root, ".junction-env"));
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /refusing: .*LIFT exists and is not its own git checkout root/);
});

test("the fetch script checks the ignore rule where ENV_ROOT lives", () => {
  const root = scratchRepo({ ignoreEnv: false });
  const refused = fetchScript(join(root, ".junction-env"));
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /refusing: .*ext is not git-ignored in /);
  assert.equal(existsSync(join(root, ".junction-env")), false, "nothing is created before the check");
});

test("the pinned checkouts are found", t => {
  const missing = [];
  for (const key of Object.keys(REFERENCES)) {
    const found = locateReference(key);
    if (found.missing) missing.push(found.missing);
    else assert.equal(found.commit, REFERENCES[key].commit);
  }
  if (missing.length) t.skip(missing.join("; "));
});

// Fake interpreters (shell scripts), so the probe is tested without depending on what the host's python3 has.
const fakePython = (exitCode) => {
  const path = join(tempDir("meso-fake-python-"), "python");
  writeFileSync(path, `#!/bin/sh\necho "Traceback: ModuleNotFoundError: No module named numpy" >&2\nexit ${exitCode}\n`, { mode: 0o755 });
  return path;
};

test("locatePython probes numpy and names JUNCTION_PYTHON when it is missing", () => {
  const good = fakePython(0);
  assert.deepEqual(locatePython({ python: good }), { python: good });
  for (const python of [fakePython(1), join(tempDir("meso-no-python-"), "absent")]) {
    const { missing } = locatePython({ python });
    assert.match(missing, /JUNCTION_PYTHON/);
    assert.ok(missing.includes(python));
    assert.doesNotMatch(missing, /Traceback|\n/);
  }
});
