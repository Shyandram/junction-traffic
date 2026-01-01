import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { validateResult } from "../studio/lab/result.mjs";
import { MESO_CASE_SCHEMA } from "./meso-case.mjs";
import { REPO_ROOT, locatePython, locateReference } from "./meso-references.mjs";

const work = mkdtempSync(join(tmpdir(), "meso-compare-"));
after(() => rmSync(work, { recursive: true, force: true }));
const cli = (...args) => spawnSync(process.execPath, [join(REPO_ROOT, "research/meso-compare-cli.mjs"), ...args], { encoding: "utf8", cwd: work });

// Synthetic two-section chain, not taken from any reference.
const fd = { v_f_mps: 10, w_mps: 5, k_j_veh_per_m_lane: 1 / 7.5, capacity_veh_per_s_lane: 0.5, source: "synthetic test" };
const section = (id, successors) => ({ id, length_m: 100, lanes: 1, external: false, successors, fd });
const chain = {
  schema: MESO_CASE_SCHEMA, id: "chain", source: { kind: "synthetic" }, dt_s: 0.01, duration_s: 600, vehicle_length_m: 7.5,
  sections: [section("a", ["b"]), section("b", [])], routes: [{ id: "r", sections: ["a", "b"] }], signals: [],
  demand: { kind: "trips", trips: Array.from({ length: 20 }, (_, k) => ({ id: `t${k}`, route_id: "r", request_s: 3 * k })) },
  measurement: { bin_s: 60, aggregate_s: 300 },
};

test("result records validate and the series hash reproduces", () => {
  const casePath = join(work, "chain.json");
  writeFileSync(casePath, JSON.stringify(chain));
  const records = [];
  for (const out of ["one", "two"]) {
    const result = cli("run", "--case", casePath, "--engines", "fifo,ltm", "--out", join(work, out));
    assert.equal(result.status, 0, result.stderr);
    const record = JSON.parse(readFileSync(join(work, out, "fifo", "result.json"), "utf8"));
    assert.deepEqual(validateResult(record), []);
    records.push(record);
    const ltm = JSON.parse(readFileSync(join(work, out, "ltm", "result.json"), "utf8"));
    assert.deepEqual(validateResult(ltm), []);
    assert.equal(ltm.metrics.find((m) => m.name === "conservation_violations").value, 0);
    // No lift-lwr run, so no V1; V2 belongs to e-m1-case1 only.
    assert.deepEqual(JSON.parse(readFileSync(join(work, out, "comparison.json"), "utf8")).verdicts, { V1: null });
  }
  const [first, second] = records;
  assert.equal(first.outputs[0].path, "series.json");
  assert.match(first.outputs[0].sha256, /^[0-9a-f]{64}$/);
  assert.equal(first.outputs[0].sha256, second.outputs[0].sha256);
  assert.deepEqual(first.target, { kind: "core", entry: "research/meso-compare-cli.mjs", part: "chain" });
  assert.deepEqual(first.parameters, { experiment: "chain", engine: "fifo", seed: null, dt_s: 0.01 });
  assert.deepEqual(first.validity, { level: "unvalidated", basis: null });
  const metric = (name) => first.metrics.find((m) => m.name === name)?.value;
  assert.equal(metric("completed"), 20);
  assert.equal(metric("conservation_violations"), 0);
  assert.ok(metric("mean_travel_time_s") >= 20);
  assert.ok(existsSync(join(work, "one", "comparison.json")));
  const report = cli("report", join(work, "one"));
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /\| fifo \|/);
  assert.match(report.stdout, /\| ltm \|/);
});

// Seeded demand: our engines run LIFT seed s's entries, so they carry seed s and pair with lift-lwr-s<s>.
test("seeded runs pair our engines with LIFT of the same seed", (t) => {
  const lift = locateReference("lift");
  if (lift.missing) return t.skip(lift.missing);
  const python = locatePython();
  if (python.missing) return t.skip(python.missing);
  const seeded = { ...chain, id: "seeded-chain", duration_s: 1200, demand: { kind: "lift-generated", time_interval_s: 600, per_route: { r: [30, 20] } } };
  const casePath = join(work, "seeded.json");
  writeFileSync(casePath, JSON.stringify(seeded));
  const out = join(work, "seeded");
  const result = cli("run", "--case", casePath, "--engines", "fifo,ltm,lift-lwr", "--seeds", "0,1", "--out", out);
  assert.equal(result.status, 0, result.stderr);
  const comparison = JSON.parse(readFileSync(join(out, "comparison.json"), "utf8"));
  assert.deepEqual(Object.keys(comparison.against["lift-lwr"]).sort(), ["fifo-s0", "fifo-s1", "ltm-s0", "ltm-s1"]);
  // Plan R16: V1 on seeded demand is judged per seed and passes only if every seed passes.
  const { V1 } = comparison.verdicts;
  assert.deepEqual(Object.keys(V1.per_seed), ["ltm-s0", "ltm-s1"]);
  assert.equal(V1.pass, V1.per_seed["ltm-s0"].pass && V1.per_seed["ltm-s1"].pass);
  assert.equal(typeof V1.pass, "boolean");
  assert.equal(V1.density_mae_over_kj.n, 2);
  assert.ok(Math.abs(V1.density_mae_over_kj.mean - (V1.per_seed["ltm-s0"].density_mae_over_kj + V1.per_seed["ltm-s1"].density_mae_over_kj) / 2) < 1e-12);
  assert.equal(V1.per_seed["ltm-s0"].density_mae_over_kj, comparison.against["lift-lwr"]["ltm-s0"].density_mae_over_kj);
  assert.equal("V2" in comparison.verdicts, false);
  const report = cli("report", out);
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /V1（ltm 對 lift-lwr，2\/2 個種子有比較/);
  assert.equal(V1.requested, 2);
  for (const seed of [0, 1]) {
    for (const engine of ["fifo", "ltm", "lift-lwr"]) {
      const record = JSON.parse(readFileSync(join(out, `${engine}-s${seed}`, "result.json"), "utf8"));
      assert.equal(record.parameters.seed, seed, `${engine}-s${seed}`);
      assert.equal(record.seed, seed);
    }
  }
});

test("an unseeded case judges V1 on the single ltm run", (t) => {
  const lift = locateReference("lift");
  if (lift.missing) return t.skip(lift.missing);
  const python = locatePython();
  if (python.missing) return t.skip(python.missing);
  const casePath = join(work, "unseeded.json");
  writeFileSync(casePath, JSON.stringify(chain));
  const out = join(work, "unseeded");
  const result = cli("run", "--case", casePath, "--engines", "ltm,lift-lwr", "--out", out);
  assert.equal(result.status, 0, result.stderr);
  const comparison = JSON.parse(readFileSync(join(out, "comparison.json"), "utf8"));
  const { V1 } = comparison.verdicts;
  assert.equal(V1.run, "ltm");
  assert.equal(V1.density_mae_over_kj, comparison.against["lift-lwr"].ltm.density_mae_over_kj);
  assert.deepEqual(Object.keys(V1.checks).sort(), ["density", "dissipation", "matched", "onset"]);
  assert.equal(V1.pass, Object.values(V1.checks).every(Boolean));
});

// A python3 without numpy fails the run with one line naming JUNCTION_PYTHON, never a Python traceback (final review I3).
test("a LIFT run with an interpreter lacking numpy fails in one line naming JUNCTION_PYTHON", (t) => {
  const lift = locateReference("lift");
  if (lift.missing) return t.skip(lift.missing);
  const fake = join(work, "python-without-numpy");
  writeFileSync(fake, "#!/bin/sh\necho 'Traceback (most recent call last):' >&2\nexit 1\n", { mode: 0o755 });
  const casePath = join(work, "nonumpy.json");
  writeFileSync(casePath, JSON.stringify(chain));
  const result = spawnSync(process.execPath, [join(REPO_ROOT, "research/meso-compare-cli.mjs"), "run", "--case", casePath, "--engines", "ltm,lift-lwr", "--out", join(work, "nonumpy")],
    { encoding: "utf8", cwd: work, env: { ...process.env, JUNCTION_PYTHON: fake } });
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim().split("\n").length, 1, result.stderr);
  assert.match(result.stderr, /JUNCTION_PYTHON/);
  assert.doesNotMatch(result.stderr, /Traceback/);
});
