// v0.9 T5b: the movement key allow_concurrent_followers (C-106) in the C++ core, against the JS CorridorWorld. Synthetic packages only.
// A queue of cars discharges at green: with the key on, a follower enters the connector while the car ahead is still on it (the receiving room is
// measured from the movement exit, research/corridor-world.mjs:1104), so more cars pass than with the key off. Both engines are run tick by tick.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { spawnSync } from "node:child_process";

import { buildAmitThroughGeometry } from "../amit-corridor-geometry.mjs";
import { CorridorWorld, loadCorridorScenario } from "../corridor-world.mjs";
import { cppClosedLoop } from "../../parity/amit-run-cpp.mjs";
import { applyClosedLoop } from "../../parity/amit-run.mjs";
import { SYNTHETIC_RUN as synthetic, markings, syntheticPackage } from "../../parity/test-support.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const dirs = [];
const scratch = () => { const dir = mkdtempSync(join(tmpdir(), "v09-c106-")); dirs.push(dir); return dir; };
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

// Six cars reach a red light and queue; green opens at tick 20. `edit(map)` changes the movement rows.
async function queuePackage(edit) {
  const { observation } = buildAmitThroughGeometry(markings());
  const arrivals = [1, 5, 9, 13, 17, 21].map((tick, i) => ({ id: `q${i}`, type: "car", tick, start_lane_id: "approach", end_lane_id: "departure",
    desired_mps: 13, entry_speed_mps: 6, entry_front_s_m: observation.entry_front_s_m }));
  const manifest = await syntheticPackage(scratch(), { arrivals });
  const folder = dirname(manifest);
  const map = JSON.parse(readFileSync(join(folder, "map.json"), "utf8"));
  edit(map);
  writeFileSync(join(folder, "map.json"), JSON.stringify(map));
  return manifest;
}
const withKey = value => map => { for (const movement of map.movements) movement.allow_concurrent_followers = value; };
// A crosswalk that no movement meets, far from the road: any crosswalk sends every vehicle through the core's scalar longitudinal path
// (native/core/world/world.cpp can_batch), so with it the same queue exercises the scalar rule instead of the batch rule.
const scalar = (edit = () => {}) => map => { edit(map); map.crosswalks = [{ id: "far", path_m: [[200, 60, 0], [200, 66, 0]], conflict_movement_ids: [] }]; };

/** The per-tick agent rows of a JS run: Map tick -> [id, s_m, speed] rows, and the safety_brake count. */
async function jsRun(manifest) {
  const scenario = await loadCorridorScenario(manifest, { useEnvLegacy: false });
  applyClosedLoop(scenario.manifest.closed_loop, synthetic.closedLoop);
  scenario.manifest.closed_loop.behaviour_legacy = "pre-g27";
  const world = new CorridorWorld({ useEnvLegacy: false });
  world.reset(scenario);
  const ticks = new Map();
  let brakes = 0, frame;
  do {
    frame = world.step();
    ticks.set(frame.observation.tick, frame.observation.agents.map(a => [a.id, a.s_m, Math.hypot(...a.velocity_mps)]));
    brakes += frame.events.filter(event => event.type === "safety_brake").length;
  } while (!frame.done);
  return { ticks, brakes };
}

/** The same for the core: the CLI is run on a copy of the package whose closed_loop is the core's (parity/amit-run-cpp.mjs cppClosedLoop). */
function cppRun(manifestPath) {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.closed_loop = cppClosedLoop(manifest.closed_loop, synthetic.closedLoop);
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const run = spawnSync(cli, [dirname(manifestPath)], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (run.status !== 0) throw new Error(run.stderr.trim());
  const ticks = new Map();
  let brakes = 0;
  for (const record of run.stdout.trim().split("\n").map(line => JSON.parse(line))) {
    if (record.type !== "frame" || record.observation.tick === 0) continue;
    ticks.set(record.observation.tick, record.observation.agents.map(a => [a.id, a.s_m, Math.hypot(...a.velocity_mps)]));
    brakes += record.events.filter(event => event.type === "safety_brake").length;
  }
  return { ticks, brakes };
}

/** Vehicles that have left the road by the end of the run. */
const exited = run => new Set([...run.ticks.values()].flatMap(rows => rows.map(([id]) => id))).size - [...run.ticks.values()].at(-1).length;

test("v09 C-106: C++ equals JS tick by tick for a queue discharge with the key on", { skip: !cli }, async () => {
  const js = await jsRun(await queuePackage(withKey(true)));
  const cpp = cppRun(await queuePackage(withKey(true)));
  assert.equal(cpp.ticks.size, js.ticks.size);
  for (const [tick, rows] of js.ticks) {
    const other = cpp.ticks.get(tick);
    assert.equal(other.length, rows.length, `tick ${tick}: same vehicles`);
    rows.forEach(([id, s, v], i) => {
      assert.equal(other[i][0], id);
      assert.ok(Math.abs(other[i][1] - s) < 1e-9 && Math.abs(other[i][2] - v) < 1e-9, `tick ${tick} ${id}: js (${s}, ${v}) cpp (${other[i][1]}, ${other[i][2]})`);
    });
  }
  assert.equal(cpp.brakes, js.brakes, "the same safety_brake events");
});

test("v09 C-106: the scalar path equals JS tick by tick too (a crosswalk elsewhere forces it)", { skip: !cli }, async () => {
  const batch = cppRun(await queuePackage(withKey(true)));
  const manifest = await queuePackage(scalar(withKey(true)));
  const js = await jsRun(manifest);
  const cpp = cppRun(manifest);
  assert.deepEqual([...cpp.ticks.keys()], [...js.ticks.keys()]);
  for (const [tick, rows] of js.ticks) {
    const other = cpp.ticks.get(tick);
    assert.deepEqual(other.map(r => r[0]), rows.map(r => r[0]), `tick ${tick}: same vehicles`);
    rows.forEach(([id, s, v], i) => assert.ok(Math.abs(other[i][1] - s) < 1e-9 && Math.abs(other[i][2] - v) < 1e-9, `tick ${tick} ${id}`));
  }
  assert.equal(cpp.brakes, js.brakes);
  assert.deepEqual([...cpp.ticks], [...batch.ticks], "the scalar and the batch path of the core agree");
  const off = cppRun(await queuePackage(scalar(withKey(false))));
  assert.ok(exited(cpp) > exited(off), "the scalar path honours the key");
});

test("v09 C-106: key on against off differs the same way in both engines, and absent equals false", { skip: !cli }, async () => {
  const runs = {};
  for (const [name, edit] of [["on", withKey(true)], ["off", withKey(false)], ["absent", () => {}]]) {
    const manifest = await queuePackage(edit);
    runs[name] = { js: await jsRun(manifest), cpp: cppRun(manifest) };
  }
  for (const engine of ["js", "cpp"]) {
    assert.ok(exited(runs.on[engine]) > exited(runs.off[engine]), `${engine}: the key lets more cars through (${exited(runs.on[engine])} against ${exited(runs.off[engine])})`);
  }
  assert.equal(exited(runs.on.cpp), exited(runs.on.js));
  assert.equal(exited(runs.off.cpp), exited(runs.off.js));
  assert.deepEqual([...runs.absent.cpp.ticks], [...runs.off.cpp.ticks], "absent and false give the same C++ run");
  assert.deepEqual([...runs.absent.js.ticks], [...runs.off.js.ticks], "absent and false give the same JS run");
});

test("v09 C-106: the core refuses the cases it does not port, by name", { skip: !cli }, async () => {
  const refuse = async (edit, pattern) => {
    const manifest = await queuePackage(edit);
    assert.throws(() => cppRun(manifest), pattern);
  };
  await refuse(map => { map.movements[0].allow_concurrent_followers = "yes"; }, /Invalid concurrent follower setting for through/);
  await refuse(map => { map.movements[0].allow_concurrent_followers = null; }, /Invalid concurrent follower setting for through/);
  // A second movement from the same approach in the same signal group, declared as a vehicle conflict of the first.
  await refuse(map => {
    map.movements.push({ ...map.movements[0], id: "other" });
    map.signal_groups[0].movement_ids.push("other");
    map.movements[0].conflict_movement_ids = ["other"];
    map.movements[0].allow_concurrent_followers = true;
  }, /allow_concurrent_followers with vehicle conflicts .*: through/);
  // A pedestrian crosswalk that the movement crosses (JS refuses a whole-crosswalk movement; the localized-band case is not ported here).
  await refuse(map => {
    map.movements[0].allow_concurrent_followers = true;
    map.crosswalks = [{ id: "cw", path_m: [[10, -3, 0], [10, 3, 0]], conflict_movement_ids: ["through"] }];
  }, /allow_concurrent_followers with a pedestrian crosswalk movement.*: through/);
  // A lane that also feeds the exit lane is an unprotected approach to a shared exit.
  await refuse(map => {
    map.lanes.push({ ...map.lanes.find(lane => lane.id === "approach"), id: "side", successors: [map.movements[0].outgoing_lane_id] });
    map.movements[0].allow_concurrent_followers = true;
  }, /Concurrent followers require protected approaches to a shared exit: through/);
});
