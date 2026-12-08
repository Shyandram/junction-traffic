import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { checkHooks, isForbidden } from "./hook-guard.mjs";

const GUARD = join(dirname(fileURLToPath(import.meta.url)), "hook-guard.mjs");
const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
const git = (repo, ...args) => {
  const run = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env: ENV });
  assert.equal(run.status, 0, `git ${args.join(" ")}: ${run.stderr}`);
  return run.stdout;
};
const put = (repo, path, text) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
const cli = repo => spawnSync(process.execPath, [GUARD, "--check", "--repo", repo, "--base", "v08"], { encoding: "utf8" });

// A synthetic repository: branch `v08` holds the core layout, `work` is cut from it.
function fixture() {
  const repo = mkdtempSync(join(tmpdir(), "v08-hookguard-"));
  git(repo, "init", "-q", "-b", "v08");
  for (const path of ["native/core/world/world.cpp", "native/core/world/scenario.cpp", "native/core/world.cpp", "native/core/node_binding.cpp", "native/core/vehicle.h",
    "native/core/cli/main.cpp", "native/core/CMakeLists.txt", "docs/a.md"]) put(repo, path, "base\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  git(repo, "checkout", "-q", "-b", "work");
  return repo;
}
const commit = (repo, message) => { git(repo, "add", "-A"); git(repo, "commit", "-q", "-m", message); };

test("v08 hook-guard passes on an untouched tree and for the allowed files", () => {
  const repo = fixture();
  try {
    assert.deepEqual(checkHooks({ repo, base: "v08" }).violations, []);
    assert.equal(cli(repo).status, 0);
    put(repo, "native/core/CMakeLists.txt", "base\nadd_library(junction_meso STATIC meso/a.cpp)\n");
    put(repo, "native/core/meso/ltm.cpp", "x\n");
    put(repo, "native/core/macro/ctm.h", "x\n");
    put(repo, "native/core/cli/meso_cli.cpp", "x\n");
    put(repo, "native/core/cli/macro_cli.cpp", "x\n");
    put(repo, "research/v08/x.mjs", "x\n");
    commit(repo, "allowed");
    assert.deepEqual(checkHooks({ repo, base: "v08" }).violations, []);
    assert.equal(cli(repo).status, 0);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test("v08 hook-guard fails when a forbidden file is changed (committed, uncommitted, untracked, deleted)", () => {
  for (const path of ["native/core/world/world.cpp", "native/core/world/scenario.cpp", "native/core/world.cpp", "native/core/node_binding.cpp", "native/core/vehicle.h", "native/core/cli/main.cpp"]) {
    const repo = fixture();
    try {
      put(repo, path, "changed\n");
      const uncommitted = cli(repo);
      assert.equal(uncommitted.status, 1, `${path} uncommitted`);
      assert.match(uncommitted.stderr, new RegExp(path.replace(/[.]/g, "\\.")));
      commit(repo, "touch");
      assert.deepEqual(checkHooks({ repo, base: "v08" }).violations, [{ path, source: "committed" }], path);
      assert.equal(cli(repo).status, 1, `${path} committed`);
    } finally { rmSync(repo, { recursive: true, force: true }); }
  }
  const repo = fixture();
  try {
    put(repo, "native/core/world/live_controls.cpp", "new\n");
    assert.deepEqual(checkHooks({ repo, base: "v08" }).violations, [{ path: "native/core/world/live_controls.cpp", source: "untracked" }]);
    rmSync(join(repo, "native/core/world/live_controls.cpp"));
    rmSync(join(repo, "native/core/world/scenario.cpp"));
    assert.deepEqual(checkHooks({ repo, base: "v08" }).violations, [{ path: "native/core/world/scenario.cpp", source: "uncommitted" }]);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test("v08 hook-guard charges only this branch: a hook that v08 absorbed from another branch is not a violation, but a hook of this branch still is", () => {
  const repo = fixture();
  try {
    git(repo, "checkout", "-q", "v08");
    put(repo, "native/core/world/live_controls.cpp", "from another branch\n");
    put(repo, "native/core/world/world.cpp", "base\nlive hook\n");
    commit(repo, "v08 absorbs a live-controls hook");
    git(repo, "checkout", "-q", "work");
    // Before rebasing, the merge-base is the old commit, but `work` itself changed nothing: HEAD of work equals the merge-base.
    assert.deepEqual(checkHooks({ repo, base: "v08" }).violations, []);
    git(repo, "merge", "-q", "--no-edit", "v08");
    assert.deepEqual(checkHooks({ repo, base: "v08" }).violations, []);
    put(repo, "native/core/world/stream.cpp", "mine\n");
    commit(repo, "my own hook");
    assert.deepEqual(checkHooks({ repo, base: "v08" }).violations.map(row => row.path), ["native/core/world/stream.cpp"]);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test("v08 hook-guard path classification and usage errors", () => {
  assert.equal(isForbidden("native/core/world/world.cpp"), true);
  assert.equal(isForbidden("native/core/world.cpp"), true);
  assert.equal(isForbidden("native/core/cli/main.cpp"), true);
  assert.equal(isForbidden("native/core/CMakeLists.txt"), false);
  assert.equal(isForbidden("native/core/meso/ltm.cpp"), false);
  assert.equal(isForbidden("native/core/macro/ctm.cpp"), false);
  assert.equal(isForbidden("native/core/cli/meso_cli.cpp"), false);
  assert.equal(isForbidden("native/core/cli/crowd_fork_check.cpp"), false);
  assert.equal(isForbidden("research/v08/hook-guard.mjs"), false);
  const repo = fixture();
  try {
    assert.equal(spawnSync(process.execPath, [GUARD, "--check", "--repo", repo, "--base", "no-such-ref"], { encoding: "utf8" }).status, 2);
    assert.equal(spawnSync(process.execPath, [GUARD, "--repo", repo], { encoding: "utf8" }).status, 2);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
