// G27 phase 1b Task 5: D58 (implicit rule 2). A corridor manifest without closed_loop.following runs the moving leader
// (leader-braking-v1) in "off" and the stationary-wall rule in "pre-g27". Every test sets closed_loop.behaviour_legacy
// explicitly, so it passes with and without the JUNCTION_BEHAVIOUR_LEGACY switch.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";

const FOLLOWING = "leader-braking-v1";
const DEMAND_SPEED = ["demand-speed-v1", "demand-speed-adaptive-v1"];

const car = (id, tick, front, speed, desired) =>
  ({ id, type: "car", tick, start_lane_id: "road", end_lane_id: "road", desired_mps: desired, entry_front_s_m: front, entry_speed_mps: speed });

// One 600 m lane, no signal. A slow leader (5 m/s) 55 m ahead of a fast follower (13 m/s): the follower closes on a moving
// leader, so the wall rule (stop in the room ahead) and the moving-leader rule (leader-braking-v1) give different spacing.
// test fixture, not a model value
function scene(closedLoop, behaviourLegacy) {
  return {
    manifest: { schema_version: "0.1", scenario_id: "g27-following", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 120,
      closed_loop: { model: "lane-following-v1", behaviour_legacy: behaviourLegacy, ...closedLoop } },
    map: { topology_version: "connected-3d-v1", movements: [], signal_groups: [], stop_lines: [],
      lanes: [{ id: "road", centerline_m: [[0, 0, 0], [600, 0, 0]], allowed_types: ["car"], successors: [] }] },
    arrivals: [car("leader", 1, 60, 5, 5), car("follower", 2, 5, 13, 13)],
  };
}

function run(closedLoop, behaviourLegacy, ticks = 100) {
  const world = new CorridorWorld();
  const frames = [world.reset(scene(closedLoop, behaviourLegacy))];
  while (frames.length <= ticks) frames.push(world.step());
  return frames;
}

// The follower's spacing behind the leader (lane s difference) and speed at a tick, from the observation.
function state(frame) {
  const byId = new Map((frame.observation ?? frame).agents.map(agent => [agent.id, agent]));
  const leader = byId.get("leader");
  const follower = byId.get("follower");
  assert.ok(leader && follower, "both vehicles are on the road");
  return { spacing: leader.s_m - follower.s_m, speed: Math.hypot(...follower.velocity_mps), leaderSpeed: Math.hypot(...leader.velocity_mps) };
}
const agentsOf = frames => JSON.stringify(frames.map(frame => (frame.observation ?? frame).agents)); // reset returns the observation itself

test("D58: no following key means leader-braking-v1 in off and a wall in pre-g27", () => {
  const implicit = run({}, "off");
  const explicit = run({ following: FOLLOWING }, "off");
  const at10 = { implicit: state(implicit[100]), explicit: state(explicit[100]) };
  // off: the implicit run is the explicit leader-braking-v1 run, bit for bit, at 10 s and at every tick.
  assert.ok(Object.is(at10.implicit.spacing, at10.explicit.spacing));
  assert.ok(Object.is(at10.implicit.speed, at10.explicit.speed));
  assert.equal(agentsOf(implicit), agentsOf(explicit));
  // pre-g27: the key stays absent in effect (today's engine path), so the follower treats the leader as a stationary wall
  // and differs from the moving-leader run.
  const wall = run({}, "pre-g27");
  const at10Wall = state(wall[100]);
  assert.notEqual(at10Wall.spacing, at10.explicit.spacing, "the wall rule and the moving-leader rule give different spacing at 10 s");
  assert.notEqual(agentsOf(wall), agentsOf(explicit));
  assert.equal(agentsOf(wall), agentsOf(run({}, "pre-g27")), "the wall run is deterministic");
});

test("D58: an explicit following key behaves the same in off and pre-g27", () => {
  // The key is honoured as written in both flags; only its absence changes meaning.
  assert.equal(agentsOf(run({ following: FOLLOWING }, "pre-g27")), agentsOf(run({ following: FOLLOWING }, "off")));
});

test("D58: the leader headway needs a following model that is on, explicit or by default", () => {
  const reset = (closedLoop, flag) => new CorridorWorld().reset(scene(closedLoop, flag));
  // off: absent key is leader-braking-v1, so a headway is accepted without it and equals the explicit run.
  assert.doesNotThrow(() => reset({ leader_headway_s: 0.5 }, "off"));
  assert.equal(agentsOf(run({ leader_headway_s: 0.5 }, "off")), agentsOf(run({ following: FOLLOWING, leader_headway_s: 0.5 }, "off")));
  // pre-g27: today's validation, the same error text.
  assert.throws(() => reset({ leader_headway_s: 0.5 }, "pre-g27"), /Leader headway requires leader-braking-v1/);
  assert.doesNotThrow(() => reset({ following: FOLLOWING, leader_headway_s: 0.5 }, "pre-g27"));
  // A headway below one step is still refused in off (the default does not weaken the range check).
  assert.throws(() => reset({ leader_headway_s: 0.05 }, "off"), /Leader headway requires leader-braking-v1/);
});

test("demand-speed admission no longer needs an explicit following key in off", () => {
  const reset = (closedLoop, flag) => new CorridorWorld().reset(scene(closedLoop, flag));
  for (const admission of DEMAND_SPEED) {
    assert.doesNotThrow(() => reset({ admission }, "off"), `${admission} off`);
    assert.throws(() => reset({ admission }, "pre-g27"), /requires leader-braking-v1/, `${admission} pre-g27`);
    for (const flag of ["off", "pre-g27"]) assert.doesNotThrow(() => reset({ admission, following: FOLLOWING }, flag), `${admission} ${flag} explicit`);
  }
  // Without the key, the admitted run is the explicit-key run.
  assert.equal(agentsOf(run({ admission: DEMAND_SPEED[0] }, "off")), agentsOf(run({ admission: DEMAND_SPEED[0], following: FOLLOWING }, "off")));
});

test("D58: an unsupported following value is refused in both flags", () => {
  for (const flag of ["off", "pre-g27"]) {
    for (const following of ["car-following-v9", null, false]) {
      assert.throws(() => new CorridorWorld().reset(scene({ following }, flag)), /Unsupported corridor following model/, `${flag} ${following}`);
    }
  }
});

test("D58: loadCorridorScenario validates the default the same way", async () => {
  const dir = await mkdtemp(join(tmpdir(), "junction-g27-"));
  try {
    const { manifest, map, arrivals } = scene({ admission: DEMAND_SPEED[0], map: "map.json", demand: "demand.json" }, "off");
    await writeFile(join(dir, "map.json"), JSON.stringify(map));
    await writeFile(join(dir, "demand.json"), JSON.stringify(arrivals));
    const write = async (flag, name) => {
      const path = join(dir, name);
      await writeFile(path, JSON.stringify({ ...manifest, map: "map.json",
        closed_loop: { ...manifest.closed_loop, behaviour_legacy: flag } }));
      return path;
    };
    await loadCorridorScenario(await write("off", "off.json"), { useEnvLegacy: false });
    await assert.rejects(loadCorridorScenario(await write("pre-g27", "pre.json"), { useEnvLegacy: false }), /requires leader-braking-v1/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
