// Goal G2 review fixes: an exported case's result file measures that case's own run, so design points can be compared
// by metric name. These run the package scripts the way Studio's runner does (--export NEW_DIR --result-json PATH).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const ROOT = new URL("..", import.meta.url).pathname;

function exported(t, script, args = []) {
  const dir = mkdtempSync(join(tmpdir(), "result-export-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "result.json");
  const run = spawnSync(process.execPath, [script, ...args, "--export", join(dir, "export"), "--result-json", path],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(run.status, 0, run.stderr);
  return new Map(JSON.parse(readFileSync(path, "utf8")).metrics.map(m => [m.name, m.value]));
}

test("ego-braking: the brake export measures a later ego exit than the baseline export, under the same names", t => {
  const baseline = exported(t, "research/corridor-ego-braking-demo.mjs", ["--condition", "baseline"]);
  const brake = exported(t, "research/corridor-ego-braking-demo.mjs", ["--condition", "brake"]);
  assert.deepEqual([...brake.keys()].sort(), [...baseline.keys()].sort());
  assert.ok(brake.get("exit_ticks.ego") > baseline.get("exit_ticks.ego"), `${brake.get("exit_ticks.ego")} vs ${baseline.get("exit_ticks.ego")}`);
});

for (const [script, args] of [
  ["research/corridor-lane-change-demo.mjs", ["--case", "late"]],
  ["research/corridor-curved-lane-change-demo.mjs", ["--case", "late"]],
  ["research/corridor-destination-group-demo.mjs", []],
]) {
  test(`${script}: the strategic and --fixed exports report their own run under the same names`, t => {
    const strategic = exported(t, script, args);
    const fixed = exported(t, script, [...args, "--fixed"]);
    // Both come from the script's one per-run measure(): no policy prefix, and the always-present quantities (the
    // footprint audit) share their names. An event the run never had (a lane change under the fixed policy) has a
    // null tick and writes no metric, so the name sets are not identical.
    for (const metrics of [strategic, fixed]) {
      assert.ok(![...metrics.keys()].some(name => /^(fixed|strategic|cases)\./.test(name)), [...metrics.keys()].join(" "));
    }
    const shared = [...strategic.keys()].filter(name => fixed.has(name));
    assert.ok(shared.includes("footprint_audit.paired_frames_checked"), shared.join(" "));
    assert.ok([...strategic].some(([name, value]) => fixed.get(name) !== value), "strategic and fixed runs measured the same");
  });
}

test("driver-visibility: the radar cases export and measure their own run", t => {
  for (const name of ["radar-fog", "radar-blind"]) {
    const metrics = exported(t, "research/corridor-driver-visibility-demo.mjs", ["--case", name]);
    assert.ok(metrics.size > 0, name);
  }
});
