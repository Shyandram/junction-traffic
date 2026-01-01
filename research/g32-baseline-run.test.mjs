import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assertAfter1b, main, runBaseline } from "./g32/baseline-run.mjs";
import { branchCommit, commit, tempGitRepo } from "./g32/test-helpers.mjs";

const loadParams = () => JSON.parse(readFileSync(join(import.meta.dirname, "g32", "acceptance-params.json"), "utf8"));
const grid = loadParams().baseline_grid;

test("g32 assertAfter1b refuses empty input, a non-ancestor, and an unregistered sha", () => {
  const repo = tempGitRepo({ "docs/realism-goals.md": "G27 1b merged at AAAAAAA\n" });
  const A = repo.base;
  const B = branchCommit(repo, "side", { "x.txt": "1" }); // not an ancestor of HEAD
  const C = commit(repo, { "docs/realism-goals.md": `G27 1b merged at ${A.slice(0, 7)}\n` });
  assert.throws(() => assertAfter1b({ g27_1b_commit: "", cwd: repo.dir }), /is required/);
  assert.throws(() => assertAfter1b({ g27_1b_commit: A.slice(0, 6), cwd: repo.dir }), /is not an ancestor of HEAD/);
  assert.throws(() => assertAfter1b({ g27_1b_commit: B, cwd: repo.dir }), /is not an ancestor of HEAD/);
  assert.throws(() => assertAfter1b({ g27_1b_commit: C.slice(0, 7), cwd: repo.dir }), /not recorded in docs\/realism-goals\.md/);
  assert.doesNotThrow(() => assertAfter1b({ g27_1b_commit: A, cwd: repo.dir }));
});

test("g32 the CLI refuses a non-ancestor sha with exit code 1 and writes no file", () => {
  const dir = mkdtempSync(join(tmpdir(), "g32-out-"));
  const out = join(dir, "r.json");
  try {
    const r = spawnSync(process.execPath, ["research/g32/baseline-run.mjs", "--g27-1b-commit", "0".repeat(40), "--out", out]);
    assert.equal(r.status, 1);
    assert.equal(existsSync(out), false);
    assert.match(String(r.stderr), /baseline refused/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("g32 the CLI refuses missing flags or lock C failure with exit code 1 and writes no file", () => {
  const dir = mkdtempSync(join(tmpdir(), "g32-out-"));
  try {
    const out1 = join(dir, "missing-sha.json");
    const err1 = [];
    assert.equal(main({ argv: ["--out", out1], out: { write() {} }, err: { write: (x) => err1.push(x) } }), 1);
    assert.equal(existsSync(out1), false);
    assert.match(err1.join(""), /--g27-1b-commit is required/);

    const err2 = [];
    assert.equal(main({ argv: ["--g27-1b-commit", "abc1234"], out: { write() {} }, err: { write: (x) => err2.push(x) } }), 1);
    assert.match(err2.join(""), /--out is required/);

    const out3 = join(dir, "lock-fail.json");
    const err3 = [];
    const code = main({
      argv: ["--g27-1b-commit", "abc1234", "--out", out3],
      deps: {
        ancestorCheck: () => ({ ok: true }),
        lock: () => { throw new Error("G32 lock C is not locked: acceptance.json differs"); },
      },
      out: { write() {} },
      err: { write: (x) => err3.push(x) },
    });
    assert.equal(code, 1);
    assert.equal(existsSync(out3), false);
    assert.match(err3.join(""), /lock C is not locked/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("g32 runBaseline refuses without lock C and writes nothing", () => {
  assert.throws(
    () => runBaseline({
      g27_1b_commit: "x",
      ancestorCheck: () => ({ ok: true }),
      lock: () => { throw new Error("G32 lock C is not locked: acceptance.json differs"); },
    }),
    /lock C is not locked/,
  );
  // Before Task 18 locks C, the default lock (= loadLocked("C")) must also refuse without executing any baseline.
  if (!existsSync(join(import.meta.dirname, "g32", "acceptance.lock.json"))) {
    assert.throws(
      () => runBaseline({ g27_1b_commit: "x", ancestorCheck: () => ({ ok: true }) }),
      /G32 lock C/,
    );
  }
});

test("g32 a subset run is deterministic, keeps no_event rows, and its digest ignores meta", () => {
  const o = {
    g27_1b_commit: "x",
    ancestorCheck: () => ({ ok: true }),
    lock: () => ({ baseline_grid: grid }),
    subset: { e1: 1, e2: 1, e3: 1 },
  };
  const a = runBaseline(o);
  const b = runBaseline(o);
  const c = runBaseline({ ...o, g27_1b_commit: "y" });
  assert.equal(a.digest, b.digest);
  assert.equal(a.digest, c.digest);
  assert.notEqual(a.meta.g27_1b_commit, c.meta.g27_1b_commit);
  assert.deepEqual(Object.keys(a.meta).sort(), ["backend", "commit", "g27_1b_commit", "grid_sha256", "node"]);
  assert.deepEqual(Object.keys(a.no_event_counts), ["e1", "e2", "e3"]);

  const noEventGrid = structuredClone(grid);
  noEventGrid.e3.zone_start_before_obstruction_m = [0.5];
  noEventGrid.e3.speeds_mps = [25];
  const d = runBaseline({
    g27_1b_commit: "x",
    ancestorCheck: () => ({ ok: true }),
    lock: () => ({ baseline_grid: noEventGrid }),
    subset: { e1: 0, e2: 0, e3: 1, existing: false },
  });
  assert.equal(d.e3.length, 1);
  assert.equal(d.e3[0].outcome, "no_event");
  assert.equal(d.e3[0].metrics, null);
  assert.equal(d.no_event_counts.e3, 1);
});
