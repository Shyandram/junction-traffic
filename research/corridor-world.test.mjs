import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createMixedCorridor } from "./corridor-example.mjs";
import { createRoadIncidentScene } from "./corridor-road-incident-demo.mjs";
import { CorridorWorld, corridorVehicleFootprint, corridorVehicleSpacing } from "./corridor-world.mjs";
import { aheadOnStrip } from "./corridor-bare-junction.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

function lane(id, centerline_m, successors = []) {
  return { id, centerline_m, successors, allowed_types: ["car", "motorcycle"] };
}

function scenario() {
  return {
    manifest: {
      schema_version: "0.1", scenario_id: "test-corridor", site_id: "test",
      coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 300,
      map: "map.json", closed_loop: { model: "lane-following-v1", demand: "arrivals.json" },
    },
    map: {
      topology_version: "connected-3d-v1",
      lanes: [
        lane("approach", [[-10, -32, 0], [-10, -12, 0]], ["ramp"]),
        lane("ramp", [[-10, -12, 0], [-10, -4, 3], [-10, 0, 5]], ["deck"]),
        lane("deck", [[-8, 0, 5], [8, 0, 5]], ["tunnel"]),
        lane("tunnel", [[8, 0, 5], [50, 0, 0]]),
        lane("lower", [[0, -30, 0], [0, 30, 0]]),
      ],
      movements: [{
        id: "ramp-turn", incoming_lane_id: "ramp", outgoing_lane_id: "deck",
        path_m: [[-10, 0, 5], [-8, 0, 5]],
      }],
      signal_groups: [], stop_lines: [],
    },
    arrivals: [
      { id: "upper", type: "car", tick: 1, start_lane_id: "approach", end_lane_id: "tunnel", desired_mps: 8 },
      { id: "lower", type: "motorcycle", tick: 1, start_lane_id: "lower", end_lane_id: "lower", desired_mps: 5 },
    ],
  };
}

function run(world, scene) {
  world.reset(scene);
  const steps = [];
  do steps.push(world.step()); while (!steps.at(-1).done);
  return steps;
}

test("drives through the ramp connector in 3D and keeps the road below separate", () => {
  const scene = scenario();
  const world = new CorridorWorld();
  const steps = run(world, scene);
  const positions = steps.flatMap(step => step.observation.agents);
  assert(positions.some(agent => agent.id === "upper" && agent.lane_id === "ramp" &&
    agent.position_m[2] > 0 && agent.velocity_mps[2] > 0));
  assert(positions.some(agent => agent.id === "upper" && agent.movement_id === "ramp-turn"));
  assert(positions.some(agent => agent.id === "upper" && agent.lane_id === "deck" && agent.position_m[2] === 5));
  assert(steps.some(({ observation }) => {
    const upper = observation.agents.find(agent => agent.lane_id === "deck");
    const lower = observation.agents.find(agent => agent.lane_id === "lower");
    return upper && lower && Math.hypot(upper.position_m[0], lower.position_m[1]) < 2;
  }));
  assert(positions.filter(agent => agent.id === "lower").every(agent => agent.position_m[2] === 0 && agent.wait_reason === null));
  const upperEvents = steps.flatMap(step => step.events).filter(event => event.agent_id === "upper");
  assert.deepEqual(upperEvents.filter(event => event.type === "lane_enter").map(event => event.lane_id),
    ["ramp", "deck", "tunnel"]);
  assert.equal(upperEvents.at(-1).type, "despawn");
  assert.equal(steps.at(-1).observation.time_ns, 30_000_000_000);
  assert.deepEqual(run(world, scene), steps);
});

test("queues mixed vehicle demand and preserves a body gap on a shared lane", () => {
  const scene = scenario();
  scene.arrivals = Array.from({ length: 8 }, (_, index) => ({
    id: `agent-${index}`, type: index % 2 ? "motorcycle" : "car", tick: 1,
    start_lane_id: "lower", end_lane_id: "lower", desired_mps: index === 0 ? 2 : 8,
  }));
  scene.manifest.duration_ticks = 450;
  const steps = run(new CorridorWorld(), scene);
  assert.equal(steps[0].observation.pending.car + steps[0].observation.pending.motorcycle, 7);
  for (const { observation, applied_actions } of steps) {
    const ordered = [...observation.agents].sort((a, b) => a.s_m - b.s_m);
    for (let index = 1; index < ordered.length; index++) {
      const rear = ordered[index - 1];
      const lead = ordered[index];
      assert(lead.s_m - rear.s_m >= (rear.length_m + lead.length_m) / 2 - 1e-8);
    }
    for (const { acceleration_mps2 } of Object.values(applied_actions)) {
      assert(acceleration_mps2 >= -4 - 1e-8 && acceleration_mps2 <= 3 + 1e-8);
    }
  }
  const events = steps.flatMap(step => step.events);
  assert.deepEqual(events.filter(event => event.type === "spawn").map(event => event.agent_id),
    scene.arrivals.map(agent => agent.id));
  assert.equal(events.filter(event => event.type === "despawn").length, scene.arrivals.length);
});

// G27 1b Task 5 (D58, T2): a manifest without closed_loop.following is the stationary wall under "pre-g27" (this test, the old pin)
// and leader-braking-v1 in "off" (the twin below).
test("leader braking sustains a closer moving headway while preserving the physical gap", () => {
  const scene = scenario();
  scene.manifest.closed_loop.behaviour_legacy = "pre-g27";
  scene.map.lanes = [lane("road", [[0, 0, 0], [900, 0, 0]])];
  scene.map.movements = [];
  scene.arrivals = [1, 8].map((tick, index) => ({ id: `car-${index}`, type: "car", tick,
    start_lane_id: "road", end_lane_id: "road", desired_mps: 20, entry_speed_mps: 20 }));
  const baseline = run(new CorridorWorld(), scene);
  scene.manifest.closed_loop.following = "leader-braking-v1";
  const trial = run(new CorridorWorld(), scene);
  const position = steps => steps.at(-1).observation.agents.find(row => row.id === "car-1").s_m;
  assert(position(trial) > position(baseline) + 5, `follower progress ${position(trial)} versus ${position(baseline)}`);
  for (const { observation } of trial) {
    if (observation.agents.length === 2) {
      const [leader, follower] = observation.agents;
      assert(leader.s_m - follower.s_m >= 4.5 + 1.7 - 1e-8);
    }
  }
  assert.deepEqual(run(new CorridorWorld(), scene), trial);
  scene.manifest.closed_loop.leader_headway_s = 1;
  assert.deepEqual(run(new CorridorWorld(), scene), trial);
  Object.assign(scene.arrivals[0], { desired_mps: 10, entry_speed_mps: 10 });
  scene.arrivals[1].tick = 20;
  const slowerLeader = run(new CorridorWorld(), scene);
  scene.manifest.closed_loop.leader_headway_s = 0.5;
  const shorter = run(new CorridorWorld(), scene);
  assert(position(shorter) > position(slowerLeader));
  for (const { observation } of shorter) {
    if (observation.agents.length === 2) {
      const [leader, follower] = observation.agents;
      assert(leader.s_m - follower.s_m >= 4.5 + 1.7 - 1e-8);
    }
  }
  for (const wrong of [null, 0.05, -1, Infinity, NaN, "0.5"]) {
    scene.manifest.closed_loop.leader_headway_s = wrong;
    assert.throws(() => new CorridorWorld().reset(scene), /headway/i);
  }
  scene.manifest.closed_loop.leader_headway_s = 0.5;
  delete scene.manifest.closed_loop.following;
  assert.throws(() => new CorridorWorld().reset(scene), /headway/i);
  delete scene.manifest.closed_loop.leader_headway_s;
  scene.manifest.closed_loop.following = "invalid";
  assert.throws(() => new CorridorWorld().reset(scene), /Unsupported corridor following model/);
});

test("leader braking sustains a closer moving headway while preserving the physical gap (g27-1b)", () => {
  const scene = scenario();
  scene.manifest.closed_loop.behaviour_legacy = "off";
  scene.map.lanes = [lane("road", [[0, 0, 0], [900, 0, 0]])];
  scene.map.movements = [];
  scene.arrivals = [1, 8].map((tick, index) => ({ id: `car-${index}`, type: "car", tick,
    start_lane_id: "road", end_lane_id: "road", desired_mps: 20, entry_speed_mps: 20 }));
  const position = steps => steps.at(-1).observation.agents.find(row => row.id === "car-1").s_m;
  // off: the absent key is leader-braking-v1, bit for bit the explicit run, and so is a headway given without the key.
  const implicit = run(new CorridorWorld(), scene);
  scene.manifest.closed_loop.following = "leader-braking-v1";
  const trial = run(new CorridorWorld(), scene);
  assert.deepEqual(implicit, trial);
  for (const { observation } of trial) {
    if (observation.agents.length === 2) {
      const [leader, follower] = observation.agents;
      assert(leader.s_m - follower.s_m >= 4.5 + 1.7 - 1e-8);
    }
  }
  scene.manifest.closed_loop.leader_headway_s = 1;
  assert.deepEqual(run(new CorridorWorld(), scene), trial);
  Object.assign(scene.arrivals[0], { desired_mps: 10, entry_speed_mps: 10 });
  scene.arrivals[1].tick = 20;
  const slowerLeader = run(new CorridorWorld(), scene);
  scene.manifest.closed_loop.leader_headway_s = 0.5;
  const shorter = run(new CorridorWorld(), scene);
  assert(position(shorter) > position(slowerLeader));
  for (const { observation } of shorter) {
    if (observation.agents.length === 2) {
      const [leader, follower] = observation.agents;
      assert(leader.s_m - follower.s_m >= 4.5 + 1.7 - 1e-8);
    }
  }
  for (const wrong of [null, 0.05, -1, Infinity, NaN, "0.5"]) {
    scene.manifest.closed_loop.leader_headway_s = wrong;
    assert.throws(() => new CorridorWorld().reset(scene), /headway/i);
  }
  scene.manifest.closed_loop.leader_headway_s = 0.5;
  const explicitShorter = run(new CorridorWorld(), scene);
  delete scene.manifest.closed_loop.following; // off: the headway no longer needs the key
  assert.deepEqual(run(new CorridorWorld(), scene), explicitShorter);
  delete scene.manifest.closed_loop.leader_headway_s;
  scene.manifest.closed_loop.following = "invalid";
  assert.throws(() => new CorridorWorld().reset(scene), /Unsupported corridor following model/);
});

test("adaptive entry estimates speed for delayed requests without moving the entry line", () => {
  const scene = scenario();
  scene.arrivals = ["first", "queued"].map(id => ({ id, type: "car", tick: 1, start_lane_id: "lower",
    end_lane_id: "lower", desired_mps: 12, entry_speed_mps: 12 }));
  const spawned = (steps, id) => {
    const step = steps.find(row => row.events.some(event => event.type === "spawn" && event.agent_id === id));
    return { tick: step.observation.tick, vehicle: step.observation.agents.find(agent => agent.id === id) };
  };
  const baseline = run(new CorridorWorld(), scene);
  scene.manifest.closed_loop.admission = "adaptive-queued-v1";
  const trial = run(new CorridorWorld(), scene);
  assert.deepEqual(spawned(trial, "first"), spawned(baseline, "first"));
  const queued = spawned(trial, "queued");
  assert(queued.tick > 1);
  assert.equal(queued.tick, spawned(baseline, "queued").tick);
  assert.equal(queued.vehicle.s_m, CAR_LENGTH_M / 2); // rear at the entry line
  assert(queued.vehicle.velocity_mps[1] > 0 && queued.vehicle.velocity_mps[1] <= 12);
  for (const { observation } of trial) {
    const [leader, follower] = observation.agents;
    if (follower) assert(leader.s_m - follower.s_m >= 6.2 - 1e-8);
  }
  assert.deepEqual(run(new CorridorWorld(), scene), trial);
});

test("end-of-step admission uses space just cleared by a moving leader", () => {
  const scene = scenario();
  scene.arrivals = ["leader", "follower"].map(id => ({ id, type: "car", tick: 1, start_lane_id: "lower",
    end_lane_id: "lower", desired_mps: 12, entry_speed_mps: 12 }));
  const admitTick = steps => steps.find(frame => frame.events.some(row => row.type === "spawn" &&
    row.agent_id === "follower")).observation.tick;
  const baseline = run(new CorridorWorld(), scene);
  scene.manifest.closed_loop.admission_occupancy = "end-of-step";
  const candidate = run(new CorridorWorld(), scene);
  assert.equal(admitTick(candidate) + 1, admitTick(baseline));
  const frame = candidate[admitTick(candidate) - 1];
  const [leader, follower] = frame.observation.agents;
  assert.equal(follower.s_m, CAR_LENGTH_M / 2);
  assert(leader.s_m - follower.s_m >= 6.2 - 1e-8);
});

test("end-of-step admission preserves a stranded vehicle upstream of a bounded closure", () => {
  const scene = scenario();
  Object.assign(scene.manifest.closed_loop, { admission_occupancy: "end-of-step", external_flow: true, boundary_exchange: "synchronous-v1" });
  const arrivals = [8, CAR_LENGTH_M].map((entry_front_s_m, index) => ({ id: index ? "follower" : "stranded",
    type: "car", start_lane_id: "lower", end_lane_id: "lower", desired_mps: 12, entry_front_s_m }));
  scene.arrivals = [];
  const world = new CorridorWorld();
  world.reset(scene);
  world.step({ target_tick: 1, arrivals: [arrivals[0]] });
  const closed = world.step({ target_tick: 2, arrivals: [arrivals[1]], physics: { road_incidents: [{ id: "debris", kind: "obstruction",
    lane_ids: ["lower"], lane_ranges: [{ lane_id: "lower", from_s_m: 7.8, to_s_m: 10 }] }] } });
  assert.equal(closed.applied_actions.stranded.reason, "road_failure_hold");
  assert.equal(closed.observation.pending.car, 1);
  assert.deepEqual(closed.observation.agents.map(agent => agent.id), ["stranded"]);
});

test("adaptive entry cannot assign speed into a closed lane at the entry nose", () => {
  const scene = scenario();
  scene.map.lanes = [lane("entry", [[0, 0, 0], [7, 0, 0]], ["out"]), lane("out", [[7, 0, 0], [60, 0, 0]])];
  scene.map.movements = [];
  scene.manifest.closed_loop.admission = "adaptive-queued-v1";
  scene.arrivals = [{ id: "queued", type: "car", tick: 1, start_lane_id: "entry", end_lane_id: "out",
    desired_mps: 12, entry_front_s_m: 7, entry_speed_mps: 12 }];
  scene.closures = [{ lane_id: "entry", tick: 0, until_tick: 2 }, { lane_id: "out", tick: 0, until_tick: 5 }];
  const steps = run(new CorridorWorld(), scene);
  assert.equal(steps[0].observation.pending.car, 1);
  assert.equal(steps[1].observation.agents[0].s_m, 7 - CAR_LENGTH_M / 2); // front at the 7 m entry nose
  assert.deepEqual(steps[1].observation.agents[0].velocity_mps, [0, 0, 0]);
  assert(steps.flatMap(step => step.events).some(event => event.lane_id === "out" && event.type === "lane_enter" && event.decision_tick >= 5));
  scene.arrivals[0].entry_front_s_m = 5;
  const drySpeed = run(new CorridorWorld(), scene)[1].observation.agents[0].velocity_mps[0];
  scene.weather = { volumes: [{ id: "wet-entry", min_m: [0, -1, -1], max_m: [7, 1, 1],
    tick: 2, until_tick: 10, grip_scale: 0.5 }] };
  const wetSpeed = run(new CorridorWorld(), scene)[1].observation.agents[0].velocity_mps[0];
  assert(wetSpeed > 0 && wetSpeed < drySpeed);
  assert(wetSpeed * 0.1 + wetSpeed ** 2 / 4 <= 2 + 1e-8);
});

test("serializes two approaches to a merge without body overlap or demand loss", () => {
  const scene = scenario();
  scene.map.lanes.push(
    lane("west", [[-20, 0, 0], [0, 0, 0]], ["exit"]),
    lane("south", [[0, -20, 0], [0, 0, 0]], ["exit"]),
    lane("exit", [[0, 0, 0], [90, 0, 0]]),
  );
  scene.arrivals = ["west", "south"].map(id => ({
    id, type: "car", tick: 1, start_lane_id: id, end_lane_id: "exit", desired_mps: 10,
  }));
  const steps = run(new CorridorWorld(), scene);
  for (const { observation } of steps) {
    const agents = observation.agents.filter(agent => agent.lane_id === "exit");
    if (agents.length === 2) assert(Math.abs(agents[0].s_m - agents[1].s_m) >= 4.5 - 1e-8);
  }
  const enter = steps.flatMap(step => step.events).filter(event => event.type === "lane_enter");
  assert.equal(enter.length, 2);
  assert(enter[0].tick < enter[1].tick);
  assert.equal(steps.flatMap(step => step.events).filter(event => event.type === "despawn").length, 2);
});

// Ruling 1b-AM ("off"): a bare junction, two approaches into one exit with no merge zone and no priority. Both arrive at the same tick with the exit unowned, so ruling 1b-AG decides
// (the earliest request tick, then the lower id: south) and the later vehicle (west) brakes early at capability to the seam while it can stop; once the winner is in the exit the
// later one follows it as an established leader. The result does not depend on the order the arrivals are listed in: every field of every frame is identical, in either backend.
test("ruling 1b-AM: a bare junction gives the same frames in either arrival order, the lower id first, the later vehicle braking early (g27-1b)", () => {
  const frames = order => {
    const scene = scenario();
    scene.manifest.closed_loop.behaviour_legacy = "off";
    scene.map.lanes.push(
      lane("west", [[-20, 0, 0], [0, 0, 0]], ["exit"]),
      lane("south", [[0, -20, 0], [0, 0, 0]], ["exit"]),
      lane("exit", [[0, 0, 0], [90, 0, 0]]),
    );
    scene.arrivals = order.map(id => ({ id, type: "car", tick: 1, start_lane_id: id, end_lane_id: "exit", desired_mps: 10 }));
    // the order of the events and of the observed agents inside a frame follows the listed order by construction (the arrival and spawn events), so only that order is normalised
    return run(new CorridorWorld(), scene).map(step => ({ ...step, events: step.events.toSorted((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1),
      observation: { ...step.observation, agents: step.observation.agents.toSorted((a, b) => a.id < b.id ? -1 : 1) } }));
  };
  const forward = frames(["west", "south"]), reversed = frames(["south", "west"]);
  assert.deepEqual(forward, reversed);
  const events = forward.flatMap(step => step.events);
  assert.deepEqual(events.filter(event => event.type === "lane_enter" && event.lane_id === "exit").map(event => event.agent_id), ["south", "west"]);
  for (const type of ["safety_brake", "vehicle_contact", "gap_intrusion", "queue_overrun", "road_incident_applied"]) { // ruling 1b-AQ: the hold keeps the standstill gap, so there is no gap_intrusion either
    assert.equal(events.filter(event => event.type === type).length, 0, type);
  }
  // west brakes within its capability (4 m/s2, 0.4 m/s per tick) on the stationary safe speed to the seam for several ticks, south is never held
  const row = (id, tick) => forward[tick].observation.agents.find(agent => agent.id === id);
  const speed = (id, tick) => Math.hypot(...row(id, tick).velocity_mps);
  const braking = [];
  for (let tick = 2; tick < forward.length; tick++) {
    if (!row("south", tick) || !row("south", tick - 1) || !row("west", tick) || !row("west", tick - 1)) continue;
    assert(speed("south", tick) >= speed("south", tick - 1) - 1e-9, `south is not held at tick ${tick}`);
    if (speed("west", tick) < speed("west", tick - 1) - 1e-9) braking.push(speed("west", tick - 1) - speed("west", tick));
  }
  // within the capability (4 m/s2 for 0.1 s) on the stationary safe speed to the hold line (the standstill gap before the seam, ruling 1b-AQ): most ticks brake at the capability itself and
  // the last ones taper onto the line
  assert(braking.length >= 5 && braking.every(drop => drop > 0 && drop <= 0.4 + 1e-9) && braking.filter(drop => drop > 0.38).length >= 5, JSON.stringify(braking));
  for (const { observation } of forward) {
    const agents = observation.agents.filter(agent => agent.lane_id === "exit");
    if (agents.length === 2) assert(Math.abs(agents[0].s_m - agents[1].s_m) >= 4.5 - 1e-8);
  }
  assert.equal(events.filter(event => event.type === "despawn").length, 2);
  // the same bytes from JavaScript and from C++ (this file runs under both backends). Re-pinned in F2 round 3 (was 25d37c46...): the hold line (and the reach at which a contender joins) now also keep west's body clear
  // of south's swept corner pose (the geometric hold line), so west's braking profile changes; every semantic check above is unchanged and no frame has a planar overlap.
  // Re-pinned in F2 round 4 (was 5ccf2dd2...): the line clears south's whole approach corridor, and a line west can no longer reach is braked for at capability
  // Re-pinned in F2 round 7 (join-fix, approved by the coordinator; was c41c3128...): a contender's join reach also counts the hold line drawn against an occupant of another
  // approach (its corridor and its swept path from where it is), so west stays a contender while south is in the seam and its braking profile changes. Every semantic
  // assertion above passes unchanged, and no frame has a planar overlap between any two bodies (asserted here)
  for (const { observation } of forward) {
    const agents = observation.agents;
    for (let first = 0; first < agents.length; first++) for (let second = first + 1; second < agents.length; second++)
      assert(!footprintsOverlap(footprint(agents[first]), footprint(agents[second])), `no body overlap at tick ${observation.tick}`);
  }
  assert.equal(createHash("sha256").update(JSON.stringify(forward)).digest("hex"), "c98e737f8b8e657bbba13e5826a0312dca567d8ee4614e2ceb9de9cf5e594c86");
});

// Rulings 1b-AP, 1b-AQ and R-3 ("off"): bare seam fixtures restored mid-flow (a vehicle row is [id, lane, centre s, speed]); the seam is the end of both approach lanes.
function bareSeamScene(behaviour = "off") {
  return { manifest: { schema_version: "0.1", scenario_id: "bare-seam", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 400,
      closed_loop: { model: "lane-following-v1", external_flow: true, behaviour_legacy: behaviour } },
    map: { topology_version: "connected-3d-v1", movements: [], stop_lines: [], signal_groups: [], lanes: [
      lane("west", [[-30, 0, 0], [0, 0, 0]], ["exit"]), lane("south", [[0, -30, 0], [0, 0, 0]], ["exit"]), lane("exit", [[0, 0, 0], [100, 0, 0]])] },
    arrivals: [] };
}

function bareSeam(rows, behaviour = "off", cruising = []) { // `cruising`: rows that keep their restored speed as their desired speed
  const scene = bareSeamScene(behaviour);
  const active = [...rows, ...cruising].map(([id, laneId, s_m, speed_mps]) => ({ id, lane_id: laneId, s_m, speed_mps, start_lane_id: laneId, type: "car", tick: 1,
    desired_mps: cruising.some(row => row[0] === id) ? speed_mps : 10, wait_reason: null }));
  const world = new CorridorWorld();
  world.restoreFlow(scene, { tick: 1, start_lane_id: "west", end_lane_id: "exit", pending: [], active });
  return world;
}

function permutations(rows) {
  return rows.length < 2 ? [rows] : rows.flatMap((row, index) => permutations([...rows.slice(0, index), ...rows.slice(index + 1)]).map(rest => [row, ...rest]));
}

const MODEL_EVENTS = ["vehicle_contact", "road_incident_applied", "queue_overrun", "conflict_overrun", "path_overrun", "merge_overrun", "safety_brake"];
const countsAsCollision = event => event.counts_as_collision === true;

// Review C-1 of 7C continuation A: two platoons of two feed one bare seam, all four restored at 10 m/s. Ruling 1b-AP: the one that can no longer stop goes first and every
// stoppable contender, the comparator winner included, brakes early; ruling 1b-AQ: the hold ends only when the winner's rear is a standstill gap past the seam. No contact, no
// model overrun, and every input order gives the same frames in every tick (agents sorted by id, events sorted: only the listed order of the restored vehicles differs).
test("ruling 1b-AP: a four-car bare junction has no contact and no model overrun, in every input order (g27-1b)", () => {
  const rows = [["a-s", "south", 14.5, 10], ["b-w1", "west", 14.5, 10], ["b-w2", "west", 4, 10], ["c-s2", "south", 4, 10]];
  const frames = order => {
    const world = bareSeam(order);
    return Array.from({ length: 100 }, () => {
      const step = world.step();
      return { ...step, events: step.events.toSorted((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1),
        observation: { ...step.observation, agents: step.observation.agents.toSorted((a, b) => a.id < b.id ? -1 : 1) } };
    });
  };
  const [first, ...rest] = permutations(rows).map(frames);
  for (const other of rest) assert.deepEqual(other, first);
  const events = first.flatMap(step => step.events);
  for (const type of MODEL_EVENTS) assert.equal(events.filter(event => event.type === type).length, 0, type);
  assert.equal(events.filter(countsAsCollision).length, 0);
  // the seam is shared in turn. 1b-AP amended 2026-12-03 (user, option B, "judge by clearance"): the west pair enters first, then the south pair. a-s first is not
  // verified (b-w1 cannot stop clear of the south corridor and would stand in c-s2's swept corner), b-w1 first is (a-s can stop clear of the west corridor)
  const entering = events.filter(event => event.type === "lane_enter" && event.lane_id === "exit").map(event => event.agent_id);
  assert.deepEqual(entering.toSorted(), ["a-s", "b-w1", "b-w2", "c-s2"]);
  assert.deepEqual(entering, ["b-w1", "b-w2", "a-s", "c-s2"]);
  for (const { observation } of first) {
    const exit = observation.agents.filter(agent => agent.lane_id === "exit").toSorted((a, b) => a.s_m - b.s_m);
    for (let index = 1; index < exit.length; index++) assert(exit[index].s_m - exit[index - 1].s_m >= CAR_LENGTH_M - 1e-8, "no body overlap in the exit");
  }
  // F2 round 7 (5a): no two bodies overlap in any frame (planar footprints, every pair)
  for (const { observation } of first) {
    const { agents } = observation;
    for (let i = 0; i < agents.length; i++) for (let j = i + 1; j < agents.length; j++) assert(!footprintsOverlap(footprint(agents[i]), footprint(agents[j])), `${agents[i].id} ${agents[j].id}`);
  }
  // the same bytes from JavaScript and from C++ (this file runs under both backends). Re-pinned for 1b-AP amended 2026-12-03 (user, option B; was 0c6fa065...): the order above.
  // Re-pinned in F2 round 7 (5a, corner car-following; was 5d1ba458...): c-s2 follows a-s through the seam's 90-degree bend on the same route (south -> exit), and its room
  // now also takes the planar clearance to a-s's turned body, so from tick 55 it runs up to 0.7 m/s slower behind it. Every assertion above holds, 0 overlap frames.
  // Re-pinned for #16 (controller ruling 2026-12-05, logged for veto; was 39394bda...): that planar room is stationary (no leader credit), so from tick 57 c-s2 runs up to
  // 0.29 m/s slower still behind a-s's turned body (at most 0.72 m further back); it enters the exit at the same tick (70), no other body and no event changes
  assert.equal(createHash("sha256").update(JSON.stringify(first)).digest("hex"), "6ea022ec96d6687260bd07af94382572f09e096e7745a54f67459b9435ff1bcd");
});

// Ruling 1b-AP: the comparator winner (a-w: the lower id) can still stop, c-s cannot (10 m/s, 5.75 m from the seam). c-s goes first and a-w brakes early, in either input order.
test("ruling 1b-AP: exactly one unstoppable contender goes first and the stoppable comparator winner yields (g27-1b)", () => {
  const rows = [["a-w", "west", 14, 10], ["c-s", "south", 22, 10]];
  const frames = order => {
    const world = bareSeam(order);
    return Array.from({ length: 80 }, () => world.step());
  };
  const [forward, reversed] = [frames(rows), frames(rows.toReversed())];
  const key = steps => steps.map(step => [step.observation.agents.map(agent => [agent.id, agent.lane_id, agent.s_m, agent.velocity_mps, agent.wait_reason]).sort(),
    step.events.map(event => JSON.stringify(event)).sort()]);
  assert.deepEqual(key(forward), key(reversed));
  const events = forward.flatMap(step => step.events);
  assert.deepEqual(events.filter(event => event.type === "lane_enter" && event.lane_id === "exit").map(event => event.agent_id), ["c-s", "a-w"]);
  for (const type of MODEL_EVENTS) assert.equal(events.filter(event => event.type === type).length, 0, type);
  const speeds = id => forward.map(step => step.observation.agents.find(agent => agent.id === id)).filter(Boolean).map(agent => Math.hypot(...agent.velocity_mps));
  assert(speeds("c-s").every((speed, index, all) => index === 0 || speed >= all[index - 1] - 1e-9), "the unstoppable car is never held");
  assert(Math.min(...speeds("a-w").slice(0, 40)) < 10 - 1.5, "the stoppable winner brakes early");
});

// F2 round 6 (C1): under 1b-AP amended, a yielder whose front is already past its clearance line (inside the other approach's swept corner) is not "stoppable before"
// that line, however slowly it moves. b-w creeps at 0.3 m/s with its front 1 m short of the seam, inside a-s's turned corner; a-s, the comparator winner, comes at 10 m/s.
// Before the fix the negative line distance passed canStopBefore, a-s was verified and released into b-w's body (a model contact at tick 19). Now a-s first is not verified
// (b-w cannot keep clear of a-s's sweep), b-w first is (a-s can stop clear of the west corridor): b-w enters first and nothing touches.
test("1b-AP amended (C1): a slow yielder inside the other approach's swept zone does not count as able to stop before its line; the other approach is not released into it (g27-1b)", () => {
  const world = bareSeam([["b-w", "west", 30 - 1 - CAR_LENGTH_M / 2, 0.3], ["a-s", "south", 15 - CAR_LENGTH_M / 2, 10]]);
  const frames = Array.from({ length: 120 }, () => world.step());
  const events = frames.flatMap(step => step.events);
  for (const type of MODEL_EVENTS) assert.equal(events.filter(event => event.type === type).length, 0, type);
  assert.deepEqual(events.filter(event => event.type === "lane_enter" && event.lane_id === "exit").map(event => event.agent_id), ["b-w", "a-s"]);
  for (const { observation } of frames) {
    const agents = observation.agents;
    for (let index = 1; index < agents.length; index++) assert(!footprintsOverlap(footprint(agents[0]), footprint(agents[index])), "no body overlap");
  }
  // C1 supplement (2026-12-03, user decision (a)): an order is verified here, so the supplement does not act (no stand-off, no release of a body inside a zone)
  assert.equal(events.filter(event => event.type === "merge_standoff").length, 0);
});

// F2 round 6 (C1), the "neither order verified" branch: b-w and a-s both creep (0.3 m/s) with their fronts inside each other's swept zone (b-w 1 m short of the seam, in
// a-s's turned corner; a-s 0.5 m short, inside b-w's straight path). Neither order is verified, so both brake at capability and nobody is released into the other: no
// contact, no overlap. F2 round 7, the C1 supplement (2026-12-03, user decision (a), "release one, others stationary"): once both stand, one is released only if its
// swept path to clearance touches no other body where it stands. Here neither has one (a-s's turned corner reaches b-w's front, b-w's straight path crosses a-s's front):
// a stand-off. One merge_standoff is recorded for the episode, and nothing moves.
test("1b-AP amended (C1): when both creep inside each other's swept zones neither is released into the other (g27-1b)", () => {
  const world = bareSeam([["b-w", "west", 30 - 1 - CAR_LENGTH_M / 2, 0.3], ["a-s", "south", 30 - 0.5 - CAR_LENGTH_M / 2, 0.3]]);
  const frames = Array.from({ length: 120 }, () => world.step());
  const events = frames.flatMap(step => step.events);
  for (const type of MODEL_EVENTS) assert.equal(events.filter(event => event.type === type).length, 0, type);
  for (const { observation } of frames) {
    const [first, second] = observation.agents;
    assert(!footprintsOverlap(footprint(first), footprint(second)), "no body overlap");
  }
  const standoffs = frames.flatMap(step => step.events.map(event => ({ ...event, tick: step.observation.tick }))).filter(event => event.type === "merge_standoff");
  assert.equal(standoffs.length, 1, "one merge_standoff for the episode");
  assert.deepEqual([standoffs[0].lane_id, standoffs[0].agent_ids], ["exit", ["a-s", "b-w"]]);
  const at = frames.findIndex(step => step.observation.tick === standoffs[0].tick);
  const still = frames[at].observation.agents.map(agent => [agent.id, agent.lane_id, agent.s_m]);
  for (const { observation } of frames.slice(at)) {
    assert.deepEqual(observation.agents.map(agent => [agent.id, agent.lane_id, agent.s_m]), still, "nothing moves in the stand-off");
    assert(observation.agents.every(agent => Math.hypot(...agent.velocity_mps) === 0));
  }
  // the episode is exact state: a checkpoint taken in the stand-off restores it (no second merge_standoff), and so does a fork
  const world2 = bareSeam([["b-w", "west", 30 - 1 - CAR_LENGTH_M / 2, 0.3], ["a-s", "south", 30 - 0.5 - CAR_LENGTH_M / 2, 0.3]]);
  for (let k = 0; k < at + 5; k++) world2.step();
  const checkpoint = JSON.parse(JSON.stringify(world2.checkpointExactFlow()));
  assert.equal(checkpoint.bare_standoffs.length, 1);
  const restored = new CorridorWorld();
  restored.restoreExactFlow(bareSeamScene(), checkpoint);
  const fork = world2.fork();
  for (const continued of [restored, fork, world2]) {
    const later = Array.from({ length: 20 }, () => continued.step()).flatMap(step => step.events);
    assert.equal(later.filter(event => event.type === "merge_standoff").length, 0, "the episode continues");
  }
});

// F2 round 6 (I1): west and south both feed exitE and exitN through bare seams (a weave of two exits sharing both approaches). The hold line's static part (staticBack) is
// cached per approach segment; its key used to name only the other approach lane, not the path the other body takes from it (its exit, connectors, movements, the clamp of
// its hold end), so the exitE pair's value was reused for the exitN pair and the hold depended on the run's history. Three runs of the exitN pair must agree: after an
// exitE pair (X), alone (Y), and continued from X's exact checkpoint and from X's fork, both taken at tick 100 before the exitN pair arrives.
test("bare seams (I1): a weave of two exits sharing both approaches gives the same hold whatever ran before; exact restore and fork continue the live run (g27-1b)", () => {
  const weave = () => ({ manifest: { schema_version: "0.1", scenario_id: "weave", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000,
    duration_ticks: 400, closed_loop: { model: "lane-following-v1", external_flow: true, behaviour_legacy: "off" } },
    map: { topology_version: "connected-3d-v1", movements: [], stop_lines: [], signal_groups: [], lanes: [
      lane("west", [[-40, 0, 0], [0, 0, 0]], ["exitE", "exitN"]), lane("south", [[0, -40, 0], [0, 0, 0]], ["exitE", "exitN"]),
      lane("exitE", [[0, 0, 0], [20, 0, 0]]), lane("exitN", [[0, 0, 0], [0, 20, 0]])] }, arrivals: [] });
  const request = ([id, from, to]) => ({ id, type: "car", start_lane_id: from, end_lane_id: to, desired_mps: 10, entry_speed_mps: 10, entry_front_s_m: 22,
    route_lane_ids: [from, to] });
  const first = [["a-s1", "south", "exitE"], ["b-w1", "west", "exitE"]], second = [["c-s2", "south", "exitN"], ["d-w2", "west", "exitN"]];
  const input = plan => tick => ({ arrivals: (plan.find(([at]) => at === tick)?.[1] ?? []).map(request) });
  const run = (world, actions, from, to) => Array.from({ length: to - from }, (_, index) => world.step(actions(from + index)));
  const ids = second.map(([id]) => id);
  const pair = frame => JSON.stringify(frame.observation.agents.filter(agent => ids.includes(agent.id)).map(agent => [agent.id, agent.lane_id, agent.s_m, agent.velocity_mps])
    .sort());
  const withFirst = input([[0, first], [150, second]]);
  const live = new CorridorWorld();
  live.reset(weave());
  const head = run(live, withFirst, 0, 100);
  const checkpoint = live.checkpointExactFlow(), forked = live.fork();
  const tail = run(live, withFirst, 100, 300);
  const restored = new CorridorWorld();
  restored.restoreExactFlow(weave(), checkpoint);
  assert.deepEqual(run(restored, withFirst, 100, 300).map(frame => JSON.stringify(frame)), tail.map(frame => JSON.stringify(frame)), "exact restore continues the live run");
  assert.deepEqual(run(forked, withFirst, 100, 300).map(frame => JSON.stringify(frame)), tail.map(frame => JSON.stringify(frame)), "the fork continues the live run");
  const alone = new CorridorWorld();
  alone.reset(weave());
  const only = run(alone, input([[150, second]]), 0, 300);
  assert.deepEqual([...head, ...tail].slice(150).map(pair), only.slice(150).map(pair), "the exitN pair moves the same with or without the exitE pair before it");
  const events = [...head, ...tail].flatMap(frame => frame.events);
  for (const type of MODEL_EVENTS) assert.equal(events.filter(event => event.type === type).length, 0, type);
  assert.deepEqual(events.filter(event => event.type === "lane_enter" && event.lane_id.startsWith("exit")).map(event => event.agent_id), ["a-s1", "b-w1", "c-s2", "d-w2"]);
});

// F2 round 6 (I4): the west approach ends in a short final lane (w1 -> w2, 3 m -> exit). The contender scan used to stop at the end of the vehicle's current lane, and
// clearBack searched only the approach lane, so a-w on w1 was neither a contender of the w2/south seam nor held clear of it: b-s went in front of it and a-w hit it
// (tick 14). Now the contender reach is measured along the route (single-feeder links such as w1 -> w2 are passed, not treated as junctions), clearBack extends onto
// predecessor lanes, and a later body on a yielding approach bounds "short" acceptance (laterSafe). No contact and no body overlap.
test("bare seams (I4): a vehicle one short lane before the seam is a contender and its hold line reaches back onto the lane before (g27-1b)", () => {
  const scene = { manifest: { schema_version: "0.1", scenario_id: "short-final", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000,
    duration_ticks: 400, closed_loop: { model: "lane-following-v1", external_flow: true, behaviour_legacy: "off" } },
    map: { topology_version: "connected-3d-v1", movements: [], stop_lines: [], signal_groups: [], lanes: [
      lane("w1", [[-40, 0, 0], [-3, 0, 0]], ["w2"]), lane("w2", [[-3, 0, 0], [0, 0, 0]], ["exit"]), lane("south", [[0, -40, 0], [0, 0, 0]], ["exit"]),
      lane("exit", [[0, 0, 0], [100, 0, 0]])] }, arrivals: [] };
  const active = [["a-w", "w1", 24.685, 10], ["b-s", "south", 24.685, 10]].map(([id, laneId, s_m, speed_mps]) => ({ id, lane_id: laneId, s_m, speed_mps,
    start_lane_id: laneId, type: "car", tick: 1, desired_mps: 10, wait_reason: null }));
  const world = new CorridorWorld();
  world.restoreFlow(scene, { tick: 1, start_lane_id: "south", end_lane_id: "exit", pending: [], active });
  const frames = Array.from({ length: 120 }, () => world.step());
  const events = frames.flatMap(step => step.events);
  for (const type of MODEL_EVENTS) assert.equal(events.filter(event => event.type === type).length, 0, type);
  assert.deepEqual(events.filter(event => event.type === "lane_enter" && event.lane_id === "exit").map(event => event.agent_id).toSorted(), ["a-w", "b-s"]);
  for (const { observation } of frames) {
    const [first, second] = observation.agents;
    if (second) assert(!footprintsOverlap(footprint(first), footprint(second)), "no body overlap");
  }
});

// F2 round 6 (I5): the released body is not assumed to run free. x drives slowly (3 m/s) in the exit, its rear 6 m past the seam; a-s (16 m short, the comparator winner)
// follows it once released. b-w (14 m short) cannot stop clear of a-s's turned corner, so a-s first was verified by passesClear on a free run of a-s, which x makes
// impossible: a-s slowed behind x in the seam and b-w, braking at capability, touched it (a model contact at tick 28). passesClear now tests the yielder against the band
// between the free run and the run behind x braking at capability: a-s first is not verified, b-w first is (a-s can stop clear of the west corridor). No contact.
test("bare seams (I5): an order is not verified on a free run of the released body when its own leader slows it (g27-1b)", () => {
  const world = bareSeam([["a-s", "south", 30 - 16 - CAR_LENGTH_M / 2, 10], ["b-w", "west", 30 - 14 - CAR_LENGTH_M / 2, 10]], "off", [["x", "exit", 6 + CAR_LENGTH_M / 2, 3]]);
  const frames = Array.from({ length: 150 }, () => world.step());
  const events = frames.flatMap(step => step.events);
  for (const type of MODEL_EVENTS) assert.equal(events.filter(event => event.type === type).length, 0, type);
  assert.deepEqual(events.filter(event => event.type === "lane_enter" && event.lane_id === "exit").map(event => event.agent_id), ["b-w", "a-s"]);
  for (const { observation } of frames) {
    const agents = observation.agents;
    for (let first = 0; first < agents.length; first++) for (let second = first + 1; second < agents.length; second++)
      assert(!footprintsOverlap(footprint(agents[first]), footprint(agents[second])), "no body overlap");
  }
});

// F2 round 6 (I3): the diverge projection writes the body's real speed (it wrote 0), and covers lane-to-lane links only: a route that leaves the split through a movement
// (a junction box) is not projected onto the sibling branches. main splits into a, b and c; c is reached through the movement m.
test("diverge projection (I3): the projected body carries its speed; a split taken through a movement is not projected (g27-1b)", () => {
  const divergeScene = movements => ({ manifest: { schema_version: "0.1", scenario_id: "i3", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000,
    duration_ticks: 400, closed_loop: { model: "lane-following-v1", behaviour_legacy: "off" } },
    map: { topology_version: "connected-3d-v1", stop_lines: [], signal_groups: [], movements, lanes: [lane("main", [[-30, 0, 0], [0, 0, 0]], ["a", "b", "c"]),
      lane("a", [[0, 0, 0], [30, 8, 0]]), lane("b", [[0, 0, 0], [30, -8, 0]]), lane("c", movements.length ? [[2, 0, 0], [40, 0, 0]] : [[0, 0, 0], [40, 0, 0]])] },
    arrivals: [{ id: "x", type: "car", tick: 1, start_lane_id: "main", end_lane_id: "c", desired_mps: 6 }] });
  const nearSplit = movements => {
    const world = new CorridorWorld();
    world.reset(divergeScene(movements));
    for (let step = 0; step < 200; step++) {
      const agent = world.step().observation.agents.find(row => row.id === "x");
      if (agent && agent.lane_id !== "main") return { world, agent };
    }
    throw new Error("x never left main");
  };
  const link = nearSplit([]);
  const projected = link.world.divergeProjectionForTest();
  assert(projected.length > 0 && projected.every(([id, laneId]) => id === "x" && ["a", "b"].includes(laneId)), JSON.stringify(projected));
  for (const [, , , , speed] of projected) assert(speed > 1 && Math.abs(speed - Math.hypot(...link.agent.velocity_mps)) < 1e-9, `the projected body carries the body's speed: ${speed}`);
  const box = nearSplit([{ id: "m", incoming_lane_id: "main", outgoing_lane_id: "c", path_m: [[0, 0, 0], [2, 0, 0]] }]);
  assert.deepEqual(box.world.divergeProjectionForTest(), [], "a split through a movement is not projected");
});

// F2 round 6 (M1): U1's order on a shared strip is a strict weak order. Rows 0.6 tolerance apart, with ids against the distance order: the old tie (|a - b| <= tolerance,
// then the id) made a cycle on them (m ahead of z, a ahead of m, z ahead of a). aheadOnStrip is irreflexive, asymmetric and transitive, and its incomparability is
// transitive, over every triple of a set of near ties.
test("U1 order (M1): the shared-strip order is a strict weak order over near ties (g27-1b)", () => {
  const tolerance = 1e-8, row = (id, distance) => ({ distance, agent: { id, tick: 1 } });
  const oldAhead = (a, b) => a.distance < b.distance - tolerance || Math.abs(a.distance - b.distance) <= tolerance && a.agent.id < b.agent.id;
  const [z, m, a] = [row("z", 8), row("m", 8 + 0.6 * tolerance), row("a", 8 + 1.2 * tolerance)];
  assert(oldAhead(m, z) && oldAhead(a, m) && oldAhead(z, a), "the old tie cycles on this fixture");
  const rows = [z, m, a, ...[0.3, 0.45, 0.5, 0.55, 0.9, 1.5, 1.8, 2.4].map((step, index) => row(`r${index}`, 8 + step * tolerance)), row("b", 8 - 0.4 * tolerance)];
  const ahead = (first, second) => aheadOnStrip(first, second, tolerance);
  for (const x of rows) {
    assert(!ahead(x, x), "irreflexive");
    for (const y of rows) {
      assert(!(ahead(x, y) && ahead(y, x)), "asymmetric");
      for (const w of rows) {
        if (ahead(x, y) && ahead(y, w)) assert(ahead(x, w), `transitive: ${x.agent.id} ${y.agent.id} ${w.agent.id}`);
        const tie = (p, q) => !ahead(p, q) && !ahead(q, p);
        if (tie(x, y) && tie(y, w)) assert(tie(x, w), "incomparability is transitive");
      }
    }
  }
});

// F2 round 6 (M3): a mixed group. w0 and w1 meet at a small angle (a U1 shared strip), south crosses them. a-p (w0, 8 m short) is the priority; b-r (w1, 16 m short,
// behind a-p on the strip) shares the strip with it and car-follows it (U1). It used to be capped like a crossing yielder, at its clearance line against a-p's corridor,
// and slowed to 7.2 m/s, entering at tick 23; now it keeps car-following (no lower than 7.6 m/s) and enters at tick 22. c-s yields to both. No contact.
test("bare seams (M3): in a mixed group a U1 follower of the priority car-follows it and is not capped at a clearance line (g27-1b)", () => {
  const lanes = [lane("w0", [[-30, 0, 0], [0, 0, 0]], ["exit"]), lane("w1", [[-30, 3, 0], [0, 0, 0]], ["exit"]), lane("south", [[0, -30, 0], [0, 0, 0]], ["exit"]),
    lane("exit", [[0, 0, 0], [100, 0, 0]])];
  const scene = { manifest: { schema_version: "0.1", scenario_id: "mixed", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 400,
    closed_loop: { model: "lane-following-v1", external_flow: true, behaviour_legacy: "off" } },
    map: { topology_version: "connected-3d-v1", movements: [], stop_lines: [], signal_groups: [], lanes }, arrivals: [] };
  const w1 = Math.hypot(30, 3);
  const active = [["a-p", "w0", 30 - 8 - CAR_LENGTH_M / 2], ["b-r", "w1", w1 - 16 - CAR_LENGTH_M / 2], ["c-s", "south", 30 - 18 - CAR_LENGTH_M / 2]].map(([id, laneId, s_m]) =>
    ({ id, lane_id: laneId, s_m, speed_mps: 10, start_lane_id: laneId, type: "car", tick: 1, desired_mps: 10, wait_reason: null }));
  const world = new CorridorWorld();
  world.restoreFlow(scene, { tick: 1, start_lane_id: "w0", end_lane_id: "exit", pending: [], active });
  const frames = Array.from({ length: 120 }, () => world.step());
  const events = frames.flatMap(step => step.events);
  for (const type of MODEL_EVENTS) assert.equal(events.filter(event => event.type === type).length, 0, type);
  assert.deepEqual(events.filter(event => event.type === "lane_enter" && event.lane_id === "exit").map(event => [event.agent_id, event.tick]), [["a-p", 12], ["b-r", 22], ["c-s", 39]]);
  const follower = frames.map(step => step.observation.agents.find(agent => agent.id === "b-r")).filter(agent => agent?.lane_id === "w1");
  assert(Math.min(...follower.map(agent => Math.hypot(...agent.velocity_mps))) >= 7.6 - 1e-6, "b-r car-follows a-p (it was capped at its clearance line, down to 7.2 m/s)");
});

// F2 round 6 (M4): two approaches meet at a small angle, each ending in a 3 m final lane after a link (w0a -> w0b, w1a -> w1b). The shared strip (where the two centrelines
// are closer than a body width) is about 6.7 m long, but sharedLength stopped at the final lane's start (3 m), under a body length, so the pair was treated as crossing:
// a-far (the comparator winner) waited for b-near's whole corridor and entered at tick 33. The strip is now followed back onto the lanes before and its boundary found
// exactly: the pair shares a strip (U1, order decides), b-near goes first and a-far follows it in, entering at tick 27. No contact.
test("bare seams (M4): a shared strip is measured back onto the lanes before a short final lane (g27-1b)", () => {
  const k = 3 / 30, y = 8, w1 = Math.hypot(27, y * (1 - k));
  const scene = { manifest: { schema_version: "0.1", scenario_id: "strip", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 400,
    closed_loop: { model: "lane-following-v1", external_flow: true, behaviour_legacy: "off" } },
    map: { topology_version: "connected-3d-v1", movements: [], stop_lines: [], signal_groups: [], lanes: [
      lane("w0a", [[-30, 0, 0], [-3, 0, 0]], ["w0b"]), lane("w0b", [[-3, 0, 0], [0, 0, 0]], ["exit"]),
      lane("w1a", [[-30, y, 0], [-3, y * k, 0]], ["w1b"]), lane("w1b", [[-3, y * k, 0], [0, 0, 0]], ["exit"]), lane("exit", [[0, 0, 0], [100, 0, 0]])] }, arrivals: [] };
  const active = [["b-near", "w0a", 27 - 9 - CAR_LENGTH_M / 2], ["a-far", "w1a", w1 - (15 - Math.hypot(3, y * k)) - CAR_LENGTH_M / 2]].map(([id, laneId, s_m]) =>
    ({ id, lane_id: laneId, s_m, speed_mps: 10, start_lane_id: laneId, type: "car", tick: 1, desired_mps: 10, wait_reason: null }));
  const world = new CorridorWorld();
  world.restoreFlow(scene, { tick: 1, start_lane_id: "w0a", end_lane_id: "exit", pending: [], active });
  const frames = Array.from({ length: 120 }, () => world.step());
  const events = frames.flatMap(step => step.events);
  for (const type of MODEL_EVENTS) assert.equal(events.filter(event => event.type === type).length, 0, type);
  assert.deepEqual(events.filter(event => event.type === "lane_enter" && event.lane_id === "exit").map(event => [event.agent_id, event.tick]), [["b-near", 16], ["a-far", 27]]);
  for (const { observation } of frames) {
    const [first, second] = observation.agents;
    if (second) assert(!footprintsOverlap(footprint(first), footprint(second)), "no body overlap");
  }
});

// F2 round 6 (M6): two movements cross inside a junction box and the map declares no conflict between them (no signal, no yield rule, different exits, so neither the
// bare-junction plan nor a region covers them). C-CD1 tested only bodies that share a lane or movement or lie in a region, so the bodies drove through each other with no
// contact. Two bodies that both lie on a movement are now a pair that can meet: the overlap is a model contact at tick 57 and both stand after it.
// F2 round 7 (5b', controller ruling): the follower is b (was a). Both run at 10 m/s, so "the body that moved further" tied and the old a came from the id tie-break alone.
// a crosses b's path first; b's front drives into a's side (b's end pose overlaps a's step-start pose, a's end pose does not overlap b's), so b's own motion made the overlap.
test("C-CD1 (M6): bodies on undeclared crossing movements are tested for contact (g27-1b)", () => {
  const scene = { manifest: { schema_version: "0.1", scenario_id: "cross", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 400,
    closed_loop: { model: "lane-following-v1", behaviour_legacy: "off" } },
    map: { topology_version: "connected-3d-v1", stop_lines: [], signal_groups: [], lanes: [
      lane("west", [[-40, 0, 0], [-6, 0, 0]], ["east"]), lane("east", [[6, 0, 0], [60, 0, 0]]),
      lane("south", [[0, -40, 0], [0, -6, 0]], ["north"]), lane("north", [[0, 6, 0], [0, 60, 0]])],
      movements: [{ id: "we", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[-6, 0, 0], [6, 0, 0]] },
        { id: "sn", incoming_lane_id: "south", outgoing_lane_id: "north", path_m: [[0, -6, 0], [0, 6, 0]] }] },
    arrivals: [{ id: "a", type: "car", tick: 1, start_lane_id: "west", end_lane_id: "east", desired_mps: 10 },
      { id: "b", type: "car", tick: 2, start_lane_id: "south", end_lane_id: "north", desired_mps: 10 }] };
  const world = new CorridorWorld();
  world.reset(scene);
  const frames = Array.from({ length: 64 }, () => world.step());
  const contacts = frames.flatMap(step => step.events).filter(event => event.type === "vehicle_contact");
  assert.deepEqual(contacts.map(event => [event.follower_id, event.leader_id, event.tick, event.onset]), [["b", "a", 57, "model"]]);
  const last = frames.at(-1).observation.agents;
  assert.deepEqual(last.map(agent => [agent.id, Math.hypot(...agent.velocity_mps)]), [["a", 0], ["b", 0]]);
});

// F2 round 6 (I2), table 4.8: the restore activates a pair's constraint only when it was active at the restore: the leader's passage committed (it could no longer stop
// before the seam its body has not passed) or the leader standing where it is at the contact since the restore. a-w is restored 1 m (0.5 m) short of a bare seam and
// b-s behind its stopping distance of a-w's swept path, so part 2 (b-s cannot stop at any step since the restore) holds in every case. A leader at 3 m/s or more cannot stop
// in that metre: exogenous. One that creeps (0.3 m/s) or rolls slowly (2 m/s at 1 m) could still stop, so it chose to go on and the constraint was not active at the
// restore: part 1 fails and the contact is model (before I2 the restore alone made all of them exogenous).
test("table 4.8 (I2): a restored leader activates the constraint only if its passage was committed or it stood (g27-1b)", () => {
  const cases = [[1, 8, 0.3, "model", 16], [1, 5, 2, "model", 6], [1, 4, 5, "exogenous", 5], [2, 4, 8, "exogenous", 5]];
  for (const [ahead, behind, speed, onset, tick] of cases) {
    const scene = { manifest: { schema_version: "0.1", scenario_id: "restore-cause", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 400,
      closed_loop: { model: "lane-following-v1", external_flow: true, behaviour_legacy: "off" } },
      map: { topology_version: "connected-3d-v1", movements: [], stop_lines: [], signal_groups: [], lanes: [
        lane("west", [[-30, 0, 0], [0, 0, 0]], ["exit"]), lane("south", [[0, -30, 0], [0, 0, 0]], ["exit"]), lane("exit", [[0, 0, 0], [100, 0, 0]])] }, arrivals: [] };
    const active = [["a-w", "west", 30 - ahead - CAR_LENGTH_M / 2, speed], ["b-s", "south", 30 - behind - CAR_LENGTH_M / 2, 10]].map(([id, laneId, s_m, speed_mps]) =>
      ({ id, lane_id: laneId, s_m, speed_mps, start_lane_id: laneId, type: "car", tick: 1, desired_mps: id === "a-w" ? speed : 10, wait_reason: null }));
    const world = new CorridorWorld();
    world.restoreFlow(scene, { tick: 1, start_lane_id: "west", end_lane_id: "exit", pending: [], active });
    const contacts = Array.from({ length: 80 }, () => world.step()).flatMap(step => step.events).filter(event => event.type === "vehicle_contact");
    assert.deepEqual(contacts.map(event => [event.follower_id, event.leader_id, event.tick, event.onset]), [["b-s", "a-w", tick, onset]], `${ahead} m at ${speed} m/s`);
  }
});

// F2 round 6 (I2): a cause of the leader activates the constraint of the body behind it from the tick it starts. A rockfall appears on the span (tick 2) inside the
// leader's capability distance: the leader runs into it (an exogenous road_incident_overrun) and its contact stops it there. The follower, 14 m behind, cannot stop at
// any step from that tick: exogenous, proved from the leader's cause tick (#leaderCauseStarts) as well as from its own queue mark. 28 m behind it could still stop when
// the leader's cause began: model.
test("I2: a leader's cause starts the follower's onset proof at its own tick (g27-1b)", () => {
  const rock = { id: "rock", kind: "rockfall", lane_ids: ["span"], lane_ranges: [{ lane_id: "span", from_s_m: 0, to_s_m: 10 }] };
  for (const [front, gap, tick, onset] of [[30, 14, 24, "exogenous"], [35, 28, 35, "model"]]) {
    const scene = createRoadIncidentScene(false);
    Object.assign(scene.manifest.closed_loop, { behaviour_legacy: "off", admission: "field-replay-oracle-v1", diagnostic_only: true });
    const world = new CorridorWorld();
    world.reset(scene);
    const car = (id, at) => ({ id, type: "car", start_lane_id: "ramp", end_lane_id: "exit", desired_mps: 14, entry_front_s_m: at, entry_speed_mps: 14 });
    let leaderCause;
    const events = Array.from({ length: 60 }, (_, index) => {
      const frame = world.step({ target_tick: index + 1, ...(index === 0 && { arrivals: [car("lead", front), car("fol", front - gap)] }),
        ...(index === 1 && { physics: { road_incidents: [structuredClone(rock)] } }) });
      leaderCause ??= world.forkStateForTest().leaderCauseStarts.get("lead");
      return frame.events;
    }).flat();
    assert.equal(leaderCause, 1, "the leader's cause starts on the rockfall's decision tick");
    const contacts = events.filter(event => event.type === "vehicle_contact");
    assert.deepEqual(contacts.map(event => [event.follower_id, event.leader_id, event.tick, event.onset]), [["fol", "lead", tick, onset]], `${gap} m`);
  }
});

// F2 round 7 (join-fix, found by the round-6 I5 probe): x stands in the exit (rear 6 m past the seam); a-s is released first and stops behind x with its body still in the seam. Once a-s
// was an occupant, b-w's join reach was measured against the contenders alone: creeping (0.7 m/s) its reach fell under the 1-D gap, it left the contender set, ran
// uncapped past its hold line (2.31 m, a-s's turned corner) and a-s's turned body touched it (a model contact, tick 42). The hold line now counts the holding occupant's
// corridor and swept path as well: b-w stays held and nothing touches.
test("bare seams: a contender stays held by an occupant's swept body while it creeps (g27-1b)", () => {
  const world = bareSeam([["a-s", "south", 30 - 22 - CAR_LENGTH_M / 2, 10], ["b-w", "west", 30 - 22 - CAR_LENGTH_M / 2, 10]], "off", [["x", "exit", 6 + CAR_LENGTH_M / 2, 0.0001]]);
  const frames = Array.from({ length: 150 }, () => world.step());
  const events = frames.flatMap(step => step.events);
  for (const type of MODEL_EVENTS) assert.equal(events.filter(event => event.type === type).length, 0, type);
  assert.deepEqual(events.filter(event => event.type === "lane_enter" && event.lane_id === "exit").map(event => event.agent_id), ["a-s"]);
  for (const { observation } of frames) {
    const agents = observation.agents;
    for (let first = 0; first < agents.length; first++) for (let second = first + 1; second < agents.length; second++)
      assert(!footprintsOverlap(footprint(agents[first]), footprint(agents[second])), "no body overlap");
  }
});

// R-4: a vehicle that cannot enter (a failure that stops it, speed limit 0) and does not occupy the exit holds nobody, although it has the earlier request tick. It stops just
// short of the seam; the other approach arrives later at 10 m/s and goes through at speed. A control case: without the exclusion the failed vehicle wins the comparator.
// U3 (user ruling 2026-12-03): a-west stops with its front 1 m short of the seam, inside the half body b-south's turned pose reaches back past the seam, so the unheld b-south
// touches it. The case asserts that one contact: the pair (follower b-south, leader a-west), the tick (89) and the onset by the per-pair proof. The failure (table 4) puts
// a-west's body there from tick 43, when b-south's front is about 42 m short of the seam, far beyond its capability stop (12 m from 10 m/s): b-south could still stop
// before the contact boundary after the cause, so the contact is model. The feasible variant below keeps the original zero-contact expectation.
test("R-4: a failed vehicle short of a bare seam holds no other approach; the unheld car touches its body once, a model onset (g27-1b)", () => {
  const scene = scenario();
  scene.manifest.closed_loop.behaviour_legacy = "off";
  scene.manifest.closed_loop.external_flow = true;
  scene.manifest.closed_loop.boundary_exchange = "synchronous-v1";
  scene.map.lanes.push(lane("west", [[-60, 0, 0], [0, 0, 0]], ["exit"]), lane("south", [[0, -60, 0], [0, 0, 0]], ["exit"]), lane("exit", [[0, 0, 0], [90, 0, 0]]));
  scene.arrivals = [];
  const request = id => ({ id, type: "car", start_lane_id: id.endsWith("west") ? "west" : "south", end_lane_id: "exit", desired_mps: 10, entry_speed_mps: 10,
    entry_front_s_m: 5, route_lane_ids: [id.endsWith("west") ? "west" : "south", "exit"] });
  const world = new CorridorWorld();
  world.reset(scene);
  const frames = [];
  for (let tick = 0; tick < 140; tick++) {
    const action = { target_tick: tick + 1 };
    if (tick === 0) action.arrivals = [request("a-west")];
    if (tick === 30) action.arrivals = [request("b-south")];
    if (tick === 43) action.vehicle_failures = [{ agent_id: "a-west", max_speed_mps: 0 }];
    frames.push(world.step(action));
  }
  const find = (frame, id) => frame.observation.agents.find(agent => agent.id === id);
  const failed = find(frames.at(-1), "a-west");
  assert.equal(failed.vehicle_failure.state, "awaiting_recovery");
  assert(failed.s_m + CAR_LENGTH_M / 2 < 60 && failed.s_m + CAR_LENGTH_M / 2 > 58.5, `stopped inside the contender reach, short of the seam: ${failed.s_m}`);
  const events = frames.flatMap(frame => frame.events);
  const contacts = events.filter(event => event.type === "vehicle_contact");
  assert.deepEqual(contacts.map(event => ({ tick: event.tick, follower: event.follower_id, leader: event.leader_id, onset: event.onset })),
    [{ tick: 89, follower: "b-south", leader: "a-west", onset: "model" }]);
  const speeds = frames.slice(0, contacts[0].tick - 1).map(frame => find(frame, "b-south")).filter(Boolean).map(agent => Math.hypot(...agent.velocity_mps));
  assert(speeds.every(speed => speed > 9.99), "b-south goes through at speed until the contact: nobody holds it");
  assert.equal(events.filter(event => event.type === "lane_enter" && event.agent_id === "b-south" && event.lane_id === "exit").length, 1);
  assert.deepEqual(events.filter(event => event.type === "road_incident_applied").map(event => event.incident_id), [contacts[0].incident_id], "the contact's own incident only");
  for (const type of MODEL_EVENTS.filter(type => type !== "vehicle_contact" && type !== "road_incident_applied")) assert.equal(events.filter(event => event.type === type).length, 0, type);
});

// R-4, a feasible variant (F2 round 4; U3 keeps it as the zero-contact case, the original above asserts its one contact). The original fails a-west at tick 43, so it stops with its front 1 m short of
// the seam, inside the end of the exit pose b-south takes as it turns (the polyline pose reaches half a body back past the seam), and an unheld b-south must touch it. Here the
// same failure comes one tick earlier: a-west stops with its front 2 m short of the seam, clear of b-south's swept body, and is still a contender the R-4 exclusion removes (with
// the exclusion disabled in a scratch run, a-west wins the comparator and b-south is held at the seam for the rest of the run). The priority is the original one: the failed car
// holds nobody and b-south goes through at speed, with zero contact and zero model overrun.
test("R-4 (feasible variant): a failed vehicle whose body leaves room holds no other approach, and nothing touches (g27-1b)", () => {
  const scene = scenario();
  scene.manifest.closed_loop.behaviour_legacy = "off";
  scene.manifest.closed_loop.external_flow = true;
  scene.manifest.closed_loop.boundary_exchange = "synchronous-v1";
  scene.map.lanes.push(lane("west", [[-60, 0, 0], [0, 0, 0]], ["exit"]), lane("south", [[0, -60, 0], [0, 0, 0]], ["exit"]), lane("exit", [[0, 0, 0], [90, 0, 0]]));
  scene.arrivals = [];
  const request = id => ({ id, type: "car", start_lane_id: id.endsWith("west") ? "west" : "south", end_lane_id: "exit", desired_mps: 10, entry_speed_mps: 10,
    entry_front_s_m: 5, route_lane_ids: [id.endsWith("west") ? "west" : "south", "exit"] });
  const world = new CorridorWorld();
  world.reset(scene);
  const frames = [];
  for (let tick = 0; tick < 140; tick++) {
    const action = { target_tick: tick + 1 };
    if (tick === 0) action.arrivals = [request("a-west")];
    if (tick === 30) action.arrivals = [request("b-south")];
    if (tick === 42) action.vehicle_failures = [{ agent_id: "a-west", max_speed_mps: 0 }];
    frames.push(world.step(action));
  }
  const find = (frame, id) => frame.observation.agents.find(agent => agent.id === id);
  const failed = find(frames.at(-1), "a-west");
  assert.equal(failed.vehicle_failure.state, "awaiting_recovery");
  assert(failed.s_m + CAR_LENGTH_M / 2 > 57.5 && failed.s_m + CAR_LENGTH_M / 2 < 58.5, `stopped 2 m short of the seam: ${failed.s_m}`);
  const speeds = frames.map(frame => find(frame, "b-south")).filter(Boolean).map(agent => Math.hypot(...agent.velocity_mps));
  assert(speeds.every(speed => speed > 9.99), "b-south goes through at speed: nobody holds it");
  const events = frames.flatMap(frame => frame.events);
  assert.equal(events.filter(event => event.type === "lane_enter" && event.agent_id === "b-south" && event.lane_id === "exit").length, 1);
  for (const type of MODEL_EVENTS) assert.equal(events.filter(event => event.type === type).length, 0, type);
  assert.equal(events.filter(countsAsCollision).length, 0);
});

test("rejects unroutable demand, unsupported control, and external actions before changing the world", () => {
  const world = new CorridorWorld();
  const scene = scenario();
  world.reset(scene);
  const badRoute = scenario();
  badRoute.arrivals[0].start_lane_id = "lower";
  assert.throws(() => world.reset(badRoute), /No route for upper/);
  const controlled = scenario();
  controlled.map.signal_groups.push({ id: "light", stop_line_ids: [], movement_ids: ["ramp-turn"] });
  assert.throws(() => world.reset(controlled), /Unsupported corridor controls/);
  assert.throws(() => world.step({ upper: { acceleration: 1 } }), /empty actions/);
  assert.equal(world.step().observation.tick, 1);
});

test("the CLI loads a user scene and publishes the shared JSONL stream", async t => {
  const directory = await mkdtemp(join(tmpdir(), "junction-corridor-"));
  const scene = scenario();
  scene.manifest.duration_ticks = 20;
  scene.manifest.closed_loop.signals = "signals.json";
  scene.manifest.closed_loop.closures = "closures.json";
  scene.map.stop_lines.push({ id: "ramp-stop", lane_id: "ramp", line_m: [[-11, 0, 5], [-9, 0, 5]] });
  scene.map.signal_groups.push({ id: "ramp-green", stop_line_ids: ["ramp-stop"], movement_ids: ["ramp-turn"] });
  const files = {
    "manifest.json": scene.manifest, "map.json": scene.map, "arrivals.json": scene.arrivals,
    "signals.json": [{ signal_group_id: "ramp-green", state: "green", tick: 10, until_tick: 21, source: "test" }],
    "closures.json": [{ lane_id: "lower", tick: 0, until_tick: 14 }],
  };
  t.after(async () => {
    for (const filename of Object.keys(files)) await unlink(join(directory, filename));
    await rmdir(directory);
  });
  for (const [filename, value] of Object.entries(files)) {
    await writeFile(join(directory, filename), JSON.stringify(value));
  }
  const result = spawnSync(process.execPath, ["research/corridor-cli.mjs", join(directory, "manifest.json")], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  const [first, ...frames] = result.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(first.type, "scene");
  assert.equal(first.protocol_version, 1);
  assert.equal(frames[0].observation.tick, 0);
  assert.equal(frames[0].observation.signals["ramp-green"].state, "unknown");
  assert.equal(frames[10].observation.signals["ramp-green"].state, "green");
  assert.equal(frames[13].observation.pending.motorcycle, 1);
  assert(frames[14].events.some(event => event.type === "spawn" && event.agent_id === "lower"));
  assert.equal(frames.at(-1).done, true);
  assert.equal(frames.at(-1).observation.tick, 20);
});

test("the built-in mixed corridor repeats a 21-minute mixed demand run with no lost vehicles", () => {
  function measure() {
    const scene = createMixedCorridor();
    const world = new CorridorWorld();
    const digest = createHash("sha256");
    const requested = new Set();
    const completed = new Set();
    world.reset(scene);
    let result;
    do {
      result = world.step();
      digest.update(JSON.stringify(result));
      for (const event of result.events) {
        if (event.type === "arrival_requested") requested.add(event.agent_id);
        if (event.type === "despawn") completed.add(event.agent_id);
      }
      assert.equal(requested.size, completed.size + result.observation.agents.length +
        result.observation.pending.car + result.observation.pending.motorcycle);
    } while (!result.done);
    assert.equal(result.observation.time_ns, 1_260_000_000_000);
    assert.equal(requested.size, scene.arrivals.length);
    assert.deepEqual(completed, requested);
    return digest.digest("hex");
  }
  assert.equal(measure(), measure());
});

test("corner car-following: a follower queued behind a leader turned at a polyline corner stays clear of its real body (F2 round 7, 5a)", () => {
  // K1's two-car platoon through a 90-degree polyline corner, held still: a red signal stops the leader with its rear 0.85 m past the corner. The engine's pose puts its
  // turned body across the approach (x within W/2 of the corner), while the 1-D gap along the route is 0.85 + the follower's distance to the corner; the 1-D standstill gap
  // (1.7 m, under the car's width) alone would park the follower inside that protrusion (before the fix: vehicle_contact at tick 135 and the follower never exits)
  const { length_m: L, width_m: W } = corridorVehicleFootprint("car");
  const Y = 0.85 + L; // the stop line: the leader's front at rest
  const scene = { manifest: { schema_version: "0.1", scenario_id: "corner-follow", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 500,
    closed_loop: { model: "lane-following-v1", behaviour_legacy: "off" } },
  map: { topology_version: "connected-3d-v1",
    lanes: [{ id: "a", allowed_types: ["car"], successors: ["b"], centerline_m: [[-60, 0, 0], [0, 0, 0], [0, Y, 0]] },
      { id: "b", allowed_types: ["car"], successors: [], centerline_m: [[0, Y + 8, 0], [0, 80, 0]] }],
    movements: [{ id: "m", incoming_lane_id: "a", outgoing_lane_id: "b", path_m: [[0, Y, 0], [0, Y + 8, 0]], allow_concurrent_followers: true }],
    stop_lines: [{ id: "stop", lane_id: "a", line_m: [[-2, Y, 0], [2, Y, 0]] }],
    signal_groups: [{ id: "phase", movement_ids: ["m"], stop_line_ids: ["stop"] }] },
  signalIntervals: [{ signal_group_id: "phase", state: "red", tick: 0, until_tick: 300, source: "test" },
    { signal_group_id: "phase", state: "green", tick: 300, until_tick: 501, source: "test" }],
  arrivals: [["lead", 1], ["fol", 10]].map(([id, tick]) => ({ id, type: "car", tick, start_lane_id: "a", end_lane_id: "b", desired_mps: 9, entry_front_s_m: 8, entry_speed_mps: 6 })) };
  const world = new CorridorWorld();
  world.reset(scene);
  let protrusion = Infinity, rest = null, exited = null;
  for (let tick = 1; tick <= 490; tick++) {
    const frame = world.step();
    assert.equal(frame.events.filter(event => event.type === "vehicle_contact").length, 0, `tick ${tick}`);
    const bodies = Object.fromEntries(frame.observation.agents.map(agent => [agent.id, agent]));
    const { lead, fol } = bodies;
    if (lead && fol) assert(!footprintsOverlap(footprint(lead), footprint(fol)), `tick ${tick}`);
    if (lead?.lane_id === "a" && lead.velocity_mps.every(value => value === 0)) rest = lead.s_m - 60 - L / 2;
    // the follower's front against the leader's turned body (x >= -W/2) while the leader's rear lies within W/2 of the approach axis
    if (lead?.lane_id === "a" && fol?.lane_id === "a" && fol.yaw_rad === 0 && Math.abs(lead.yaw_rad - Math.PI / 2) < 1e-9 && lead.s_m - L / 2 < 60 + W / 2) {
      protrusion = Math.min(protrusion, -W / 2 - (fol.position_m[0] + L / 2));
    }
    if (!fol && tick > 10 && exited === null) exited = tick;
  }
  assert(Math.abs(rest - 0.85) < 1e-6, `the leader rests with its rear ${rest} m past the corner`);
  assert(protrusion >= corridorVehicleSpacing("car").gap_m - 0.01, `the follower closed to ${protrusion} m of the protrusion`);
  assert(exited !== null, "the follower completes its route");
});

// F2 round 7 (5b', controller ruling): C-CD1 follower attribution. A same-route pair follows in route order; otherwise the body whose own step made the overlap (its end
// pose overlaps the other's step-start pose, the other's does not); otherwise the larger closing component of the mean step velocity along the contact normal; a tie rolls
// back both. "Moved further this step" is dropped.
test("C-CD1 (5b): a same-route platoon through a polyline corner names the body behind as the follower (g27-1b)", () => {
  // K1: b-feeder's centre 2.0 m past a 90-degree polyline corner, b2 0.68 m behind its rear along the route, both at 2.4 m/s. b2's front meets b-feeder's turned rear at
  // tick 2 (b2 cannot stop in the 0.1 m left to it). Before, the body that moved further (b-feeder, ahead) was named and rolled back, and the overlap persisted
  const { length_m: L } = corridorVehicleFootprint("car");
  const scene = { manifest: { schema_version: "0.1", scenario_id: "k1", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 100,
    closed_loop: { model: "lane-following-v1", external_flow: true, behaviour_legacy: "off" } },
  map: { topology_version: "connected-3d-v1", movements: [], stop_lines: [], signal_groups: [], lanes: [lane("a", [[-40, 0, 0], [0, 0, 0], [0, 60, 0]])] }, arrivals: [] };
  const row = (id, s_m) => ({ id, lane_id: "a", s_m, speed_mps: 2.4, start_lane_id: "a", type: "car", tick: 1, desired_mps: 2.4, wait_reason: null });
  const world = new CorridorWorld();
  world.restoreFlow(scene, { tick: 1, start_lane_id: "a", end_lane_id: "a", pending: [], active: [row("b-feeder", 42), row("b2", 42 - L - 0.68)] });
  const frames = Array.from({ length: 20 }, () => world.step());
  const contacts = frames.flatMap(frame => frame.events).filter(event => event.type === "vehicle_contact");
  assert.deepEqual(contacts.map(event => [event.tick, event.follower_id, event.leader_id]), [[2, "b2", "b-feeder"]]);
  for (const { observation: { tick, agents: [first, second] } } of frames) if (first && second) assert(!footprintsOverlap(footprint(first), footprint(second)), `tick ${tick}`);
});

// F2 round 7 (item 3 side finding, controller ruling 2026-12-03: a bug): an "off" flow restore refuses two bodies that overlap in the plane where their lane intervals do
// not. lead's centre 2 m past a 90-degree polyline corner: its body lies along the turned span and its rear (0.315 m short of the corner along the route) reaches 0.89 m (a
// half width) back across the approach. fol, 0.5 m behind that rear along the route, has its nose 0.815 m short of the corner: inside lead's body. Restored, the pair stayed
// overlapped for the whole run. With 1 m it is clear (the nose 1.315 m short) and restores.
test("restoreFlow refuses two bodies that overlap in the plane at a polyline corner (F2 round 7, item 3)", () => {
  const { length_m: L } = corridorVehicleFootprint("car");
  const scene = { manifest: { schema_version: "0.1", scenario_id: "corner-restore", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 100,
    closed_loop: { model: "lane-following-v1", external_flow: true, behaviour_legacy: "off" } },
  map: { topology_version: "connected-3d-v1", movements: [], stop_lines: [], signal_groups: [], lanes: [lane("a", [[-80, 0, 0], [0, 0, 0], [0, 80, 0]])] }, arrivals: [] };
  const row = (id, s_m) => ({ id, lane_id: "a", s_m, speed_mps: 8, start_lane_id: "a", type: "car", tick: 1, desired_mps: 8, wait_reason: null });
  const restore = gap => new CorridorWorld().restoreFlow(scene, { tick: 1, start_lane_id: "a", end_lane_id: "a", pending: [], active: [row("lead", 82), row("fol", 82 - L - gap)] });
  assert.throws(() => restore(0.5), /^Error: Overlapping corridor flow vehicle bodies in the plane: fol, lead \(overlap 0\.075 m\)$/);
  assert.doesNotThrow(() => restore(1));
});

test("C-CD1 (5b): on undeclared crossing movements the body driving into the other's side is the follower, not the one that moved further (g27-1b)", () => {
  // a (west to east, 4 m/s) reaches the box as b (south to north, 12 m/s) crosses it: a's front meets b's side at tick 24. b moved three times as far in that step, so the
  // old rule named b. a's end pose overlaps b's step-start pose and b's end pose does not overlap a's, so a's own motion made the overlap (along the contact normal, b's
  // lateral axis, a also closes at 4 m/s and b at 0)
  const scene = { manifest: { schema_version: "0.1", scenario_id: "cross", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 100,
    closed_loop: { model: "lane-following-v1", behaviour_legacy: "off" } },
  map: { topology_version: "connected-3d-v1", stop_lines: [], signal_groups: [],
    lanes: [lane("w", [[-40, 0, 0], [-6, 0, 0]], ["e"]), lane("e", [[6, 0, 0], [50, 0, 0]]), lane("s", [[0, -40, 0], [0, -6, 0]], ["n"]), lane("n", [[0, 6, 0], [0, 50, 0]])],
    movements: [{ id: "we", incoming_lane_id: "w", outgoing_lane_id: "e", path_m: [[-6, 0, 0], [6, 0, 0]] }, { id: "sn", incoming_lane_id: "s", outgoing_lane_id: "n", path_m: [[0, -6, 0], [0, 6, 0]] }] },
  arrivals: [{ id: "a", type: "car", tick: 1, start_lane_id: "w", end_lane_id: "e", desired_mps: 4, entry_front_s_m: 30, entry_speed_mps: 4 },
    { id: "b", type: "car", tick: 1, start_lane_id: "s", end_lane_id: "n", desired_mps: 12, entry_front_s_m: 14, entry_speed_mps: 12 }] };
  const world = new CorridorWorld();
  world.reset(scene);
  const frames = Array.from({ length: 40 }, () => world.step());
  const contacts = frames.flatMap(frame => frame.events).filter(event => event.type === "vehicle_contact");
  assert.deepEqual(contacts.map(event => [event.tick, event.follower_id, event.leader_id]), [[24, "a", "b"]]);
  const at = frames.find(frame => frame.observation.tick === 24).observation.agents;
  const [a, b] = ["a", "b"].map(id => at.find(agent => agent.id === id));
  assert(Math.abs(b.yaw_rad - Math.PI / 2) < 1e-9 && a.yaw_rad === 0 && a.position_m[0] + 4.63 / 2 <= b.position_m[0] - 1.78 / 2 + 1e-6, "a stops at b's side");
  for (const { observation: { tick, agents: [first, second] } } of frames) if (first && second) assert(!footprintsOverlap(footprint(first), footprint(second)), `tick ${tick}`);
});
