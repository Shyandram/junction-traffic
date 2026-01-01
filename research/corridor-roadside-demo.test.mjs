import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createRoadsideDemoScenario, runRoadsideDemo } from "./corridor-roadside-demo.mjs";
import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";

test("curb parking, double parking and a legal bypass use matching demand and preserve trip identity", () => {
  const report = runRoadsideDemo();
  const { "curb-parking": curb, "illegal-stop": illegal, "legal-avoidance": legal } = report.cases;
  const clear = report.obstruction_clear_tick;
  for (const measured of [curb, illegal, legal]) {
    assert.equal(measured.demand_sha256, curb.demand_sha256);
    assert.equal(measured.cleared_tick, clear);
    assert.equal(measured.completed, 4);
    assert.deepEqual(measured.unfinished_ids, []);
    assert.equal(measured.footprint_audit.overlapping_frames, 0);
    assert(measured.footprint_audit.stopped_actor_pair_frames_checked > 0);
    assert.match(measured.trace_sha256, /^[0-9a-f]{64}$/);
  }
  assert.equal(curb.roadside_wait.agent_ticks, 0);
  assert(curb.completions["lead-car"].tick < clear);
  assert(illegal.roadside_wait.by_agent["lead-car"] > 0);
  assert(illegal.completions["lead-car"].tick > clear);
  assert.equal(illegal.avoidance.length, 0);
  assert(legal.completions["lead-car"].tick < clear);
  assert.equal(legal.completions["lead-car"].end_lane_id, "outlet-left");
  assert.equal(legal.completions["lead-car"].destination_group_id, "east-outlet");
  const transfer = legal.avoidance.find(event => event.agent_id === "lead-car");
  assert(transfer && transfer.tick < clear);
  assert.equal(transfer.obstruction_id, "roadside-car");
  assert(transfer.source_s_m >= report.legal_window_x_m[0] && transfer.source_s_m < report.obstruction_center_x_m);
  assert(legal.avoidance_blocked.some(event => event.agent_id === "following-car" && event.reason === "target_leader"));
  assert(legal.roadside_wait.by_agent["following-car"] > 0);
  assert(legal.completions["through-motorcycle"].tick > clear);
  assert(legal.roadside_wait.agent_ticks < illegal.roadside_wait.agent_ticks);
  assert.deepEqual(runRoadsideDemo(), report);
});

test("the selectable scenario and report both reject unknown roadside cases", () => {
  const selected = runRoadsideDemo("curb-parking");
  assert.deepEqual(Object.keys(selected.cases), ["curb-parking"]);
  assert.throws(() => runRoadsideDemo("unmarked"), /unknown roadside case/i);
  assert.throws(() => createRoadsideDemoScenario("unmarked"), /unknown roadside case/i);
});

test("CLI exports a reloadable avoidance package without overwriting it", async t => {
  const directory = await mkdtemp(join(process.cwd(), ".junction-roadside-demo-"));
  const destination = join(directory, "avoidance");
  t.after(async () => {
    for (const file of await readdir(destination).catch(error => {
      if (error.code === "ENOENT") return [];
      throw error;
    })) await unlink(join(destination, file));
    await rmdir(destination).catch(error => { if (error.code !== "ENOENT") throw error; });
    await rmdir(directory);
  });
  const script = fileURLToPath(new URL("./corridor-roadside-demo.mjs", import.meta.url));
  const command = [script, "--case", "legal-avoidance", "--export", destination];
  const report = spawnSync(process.execPath, command, { encoding: "utf8" });
  assert.equal(report.status, 0, report.stderr);
  const scenario = await loadCorridorScenario(report.stdout.trim());
  const world = new CorridorWorld();
  assert.equal(world.reset(scenario).agents[0].roadside_stop_kind, "illegal-stop");
  let changed = false;
  let step;
  do {
    step = world.step();
    changed ||= step.events.some(event => event.type === "lane_change_end" && event.agent_id === "lead-car");
  } while (!step.done);
  assert(changed);
  const repeated = spawnSync(process.execPath, command, { encoding: "utf8" });
  assert.equal(repeated.status, 1);
  assert.match(repeated.stderr, /destination already exists/i);
});
