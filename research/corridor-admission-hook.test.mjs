// G15 Task 8: the CorridorWorld admission hook. `onAdmission` reports every successful road admission with the request
// and admitted speeds and the rule that set the admitted speed (`binding`); it never changes frames.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import test from "node:test";

import { CorridorWorld } from "./corridor-world.mjs";

const addon = process.env.JUNCTION_NATIVE_CORE;
const worldModule = new URL("./corridor-world.mjs", import.meta.url).href;
const kernelModule = new URL("./corridor-longitudinal.mjs", import.meta.url).href;

// One straight 200 m lane (the leader scene of research/corridor-native-core.test.mjs:41-53).
function roadScene(arrivals, closedLoop = {}, durationTicks = 100) {
  return {
    manifest: { schema_version: "0.1", scenario_id: "admission-hook", site_id: "synthetic",
      coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: durationTicks,
      closed_loop: { model: "lane-following-v1", ...closedLoop } },
    map: { topology_version: "connected-3d-v1", lanes: [{ id: "road", centerline_m: [[0, 0, 0], [200, 0, 0]],
      allowed_types: ["car", "motorcycle"], successors: [] }], movements: [], signal_groups: [], stop_lines: [] },
    arrivals,
  };
}
const arrival = (id, tick, front, speed, desired = 16, type = "car") =>
  ({ id, type, tick, start_lane_id: "road", end_lane_id: "road", desired_mps: desired, entry_front_s_m: front, entry_speed_mps: speed });
// A desired speed of 1e-6 m/s keeps a car effectively stopped where it entered (it moves 1e-5 m in 100 ticks).
const STOPPED_MPS = 1e-6;

const scene = roadScene([arrival("leader", 1, 21, 8, 8), arrival("follower", 3, 4, 12, 16, "motorcycle")],
  { following: "leader-braking-v1", leader_headway_s: 0.55 });
const stoppedLeaderScene = roadScene([arrival("stopped", 1, 15, 0, STOPPED_MPS), arrival("follower", 2, 5, 12)]);
// The second car's footprint overlaps the first car's until the first has moved clear: it is admitted later.
const delayedScene = roadScene([arrival("first", 1, 5, 0, 4), arrival("second", 1, 5, 8, 8)]);

function digest(scenario, options) {
  const world = new CorridorWorld(options);
  const hash = createHash("sha256");
  hash.update(JSON.stringify(world.reset(structuredClone(scenario))));
  let frame;
  do {
    frame = world.step();
    hash.update(JSON.stringify(frame));
  } while (!frame.done);
  return hash.digest("hex");
}

function admissions(scenario) {
  const rows = [];
  const world = new CorridorWorld({ onAdmission: row => rows.push(row) });
  world.reset(structuredClone(scenario));
  let frame;
  do frame = world.step(); while (!frame.done);
  return rows;
}

test("the admission hook does not change frames", () => {
  for (const scenario of [scene, stoppedLeaderScene, delayedScene]) assert.equal(digest(scenario, { onAdmission() {} }), digest(scenario));
});

test("binding names the leader room behind a stopped car", () => {
  const rows = admissions(stoppedLeaderScene);
  const follower = rows.find(a => a.agent_id === "follower");
  assert.equal(follower.binding, "leader_room");
  assert.equal(follower.requested_mps, 12);
  assert.ok(follower.admitted_mps > 0 && follower.admitted_mps < 12);
  assert.deepEqual(rows.find(a => a.agent_id === "stopped"), { tick: 1, agent_id: "stopped", request_tick: 1, requested_mps: 0, admitted_mps: 0, binding: "none" });
});

test("the hook reports free-road, delayed and spawn-event ticks consistently", () => {
  const free = admissions(roadScene([arrival("solo", 4, 5, 8, 8)]));
  assert.deepEqual(free, [{ tick: 4, agent_id: "solo", request_tick: 4, requested_mps: 8, admitted_mps: 8, binding: "none" }]);
  const rows = admissions(delayedScene);
  const second = rows.find(a => a.agent_id === "second");
  assert.ok(second.tick > second.request_tick, "the second car waits for the first to clear the entry");
  assert.equal(second.admitted_mps, 0);
  assert.equal(second.binding, "delayed_zero");
  // The hook tick is the tick of the spawn event.
  const world = new CorridorWorld({ onAdmission: row => hooked.set(row.agent_id, row) });
  const hooked = new Map();
  const spawns = new Map();
  world.reset(structuredClone(delayedScene));
  let frame;
  do {
    frame = world.step();
    for (const event of frame.events) if (event.type === "spawn") spawns.set(event.agent_id, event);
  } while (!frame.done);
  for (const [id, event] of spawns) {
    assert.equal(hooked.get(id).tick, event.tick);
    assert.equal(hooked.get(id).request_tick, event.request_tick);
  }
});

test("binding names the adaptive queued speed after a wait", () => {
  const adaptive = structuredClone(delayedScene);
  adaptive.manifest.closed_loop.admission = "adaptive-queued-v1";
  const second = admissions(adaptive).find(a => a.agent_id === "second");
  assert.ok(second.tick > second.request_tick);
  assert.equal(second.binding, second.admitted_mps < 8 ? "adaptive_queued" : "none");
  assert.ok(second.admitted_mps > 0);
});

function fixtureCode(scenario) {
  return `
import { createHash } from "node:crypto";
import { CorridorWorld } from ${JSON.stringify(worldModule)};
import { longitudinalBackend } from ${JSON.stringify(kernelModule)};
const scenario = ${JSON.stringify(scenario)};
const rows = [];
const world = new CorridorWorld({ onAdmission: row => rows.push(row) });
const hash = createHash("sha256");
hash.update(JSON.stringify(world.reset(scenario)));
let frame;
do {
  frame = world.step();
  hash.update(JSON.stringify(frame));
} while (!frame.done);
console.log(JSON.stringify({ backend: longitudinalBackend, digest: hash.digest("hex"), rows }));`;
}

function runFixture(withAddon, scenario = scene) {
  const env = { ...process.env };
  if (withAddon) env.JUNCTION_NATIVE_CORE = withAddon;
  else delete env.JUNCTION_NATIVE_CORE;
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", fixtureCode(scenario)], { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return JSON.parse(result.stdout);
}

test("C++ and JS frames match with the admission hook", { skip: !addon && "Set JUNCTION_NATIVE_CORE to the built addon" }, () => {
  for (const scenario of [scene, stoppedLeaderScene, delayedScene]) {
    const js = runFixture(undefined, scenario), cpp = runFixture(addon, scenario);
    assert.equal(js.backend, "javascript");
    assert.equal(cpp.backend, "cpp");
    assert.equal(cpp.digest, js.digest);
    assert.deepEqual(cpp.rows, js.rows);
  }
});
