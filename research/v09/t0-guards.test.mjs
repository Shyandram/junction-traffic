import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { hookCount } from "./hook-count.mjs";
import { candidateFiles, inventoryText } from "./pin-inventory.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
const git = (repo, ...args) => {
  const run = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env: ENV });
  assert.equal(run.status, 0, `git ${args.join(" ")}: ${run.stderr}`);
  return run.stdout;
};
const put = (repo, path, text) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
const HEX = "a".repeat(64);

function fixture() {
  const repo = mkdtempSync(join(tmpdir(), "v09-t0-"));
  git(repo, "init", "-q", "-b", "v09");
  put(repo, "native/core/world/world.cpp", "a\nb\nc\n");
  put(repo, "native/core/world/scenario.cpp", "a\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  git(repo, "checkout", "-q", "-b", "work");
  return repo;
}

test("v09 hook-count reports net added lines of world.cpp and scenario.cpp, committed and uncommitted together", () => {
  const repo = fixture();
  try {
    assert.deepEqual(hookCount({ repo, base: "v09" }).files["native/core/world/world.cpp"], { added: 0, removed: 0, net: 0 });
    put(repo, "native/core/world/world.cpp", "a\nb\nc\nd\ne\n");
    git(repo, "commit", "-qam", "hook");
    put(repo, "native/core/world/scenario.cpp", "x\ny\nz\n");
    const count = hookCount({ repo, base: "v09" });
    assert.deepEqual(count.files["native/core/world/world.cpp"], { added: 2, removed: 0, net: 2 });
    assert.deepEqual(count.files["native/core/world/scenario.cpp"], { added: 3, removed: 1, net: 2 });
    const tool = (...args) => spawnSync(process.execPath, [join(HERE, "hook-count.mjs"), "--repo", repo, ...args], { encoding: "utf8" });
    assert.equal(tool("--max-world", "2").status, 0);
    assert.equal(tool("--max-world", "1").status, 1);
    assert.equal(tool("--max-scenario", "abc").status, 2);
    assert.equal(tool("--base", "no-such-ref").status, 2);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test("v09 pin-inventory never lists, so never opens, anything under research/fixtures", () => {
  const repo = fixture();
  try {
    put(repo, "research/fixtures/g15/secret.test.mjs", `test("x", () => { "${HEX}" });\n`);
    put(repo, "research/a.test.mjs", `test("pinned one", () => { assert.equal(h, "${HEX}"); });\nassert.equal(events.length, 12);\n`);
    git(repo, "add", "-A");
    assert.deepEqual(candidateFiles(repo), ["research/a.test.mjs"]);
    const row = inventoryText("research/a.test.mjs", `test("pinned one", () => { assert.equal(h, "${HEX}"); });\nassert.equal(events.length, 12);\n`);
    assert.deepEqual(row.hashes, [{ test: "pinned one", hash: `${HEX.slice(0, 12)}…` }]);
    assert.equal(row.counts, 1);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
