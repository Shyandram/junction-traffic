import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { createDisabledVehicleDemoScene, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { buildCase } from "../physics/impact-effects-package.mjs";
import { comparePedestrianImpact, measurePedestrianImpact } from "./corridor-pedestrian-impact-demo.mjs";
import { RUNNER_IMPACT, runnerImpactFacts } from "./corridor-pedestrian-runner.mjs";
import { compareRiderSeparation } from "./corridor-rider-separation-demo.mjs";
import { collisionCounts } from "./corridor-overrun.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld, corridorVehicleProfile } from "./corridor-world.mjs";

// `legacy` pins the behaviour switch in the scene (the manifest flag wins over the environment); undefined leaves the scene as it was
function setup(legacy) {
  const scenario = createDisabledVehicleDemoScene();
  if (legacy !== undefined) scenario.manifest.closed_loop.behaviour_legacy = legacy;
  scenario.map.crosswalks = [{ id: "walk", path_m: [[35, -4, 0], [35, 5, 0]], conflict_movement_ids: [] }];
  scenario.pedestrians = [{ id: "walker", crosswalk_id: "walk", tick: 1, speed_mps: 1 },
    { id: "following-walker", crosswalk_id: "walk", tick: 9, speed_mps: 1 }];
  scenario.range_sensors.sensors = [{ id: "surface", type: "lidar", position_m: [23, 0, 0.2], yaw_rad: 0,
    period_ticks: 1, range_m: 30, azimuths_rad: [0] }];
  const world = new CorridorWorld();
  world.reset(scenario);
  world.step({ target_tick: 1, arrivals: [demoArrival("car", "ground"), demoArrival("deck", "deck")] });
  return world;
}

const airborne = { agent_id: "walker", physics_state: "moving", position_m: [35, 0, 3], yaw_rad: 0,
  velocity_mps: [0, 0, 1.5] };
const landed = { ...airborne, physics_state: "settled", position_m: [35, 0, 0], velocity_mps: [0, 0, 0],
  body_bounds_m: { min: [-0.8, -0.25, 0], max: [0.8, 0.25, 0.6] } };
const contact = { kind: "pedestrian", agent_ids: ["car", "walker"], position_m: [35, -1.2, 0.5],
  relative_speed_mps: 4, contact_time_ns: 140_000_000 };

// The pre-g27 original (pinned) and its "off" twin. T2 (G27 1b Task 7C, ruling C-PI3): the scripted physics contact of "car" and "walker" is a confirmed car-person
// contact, so in "off" it opens the pair's contact incident (closing the car's lane range and the walker's) and counts one collision of the pair. Ruling C-PI3a: the onset
// follows the contact's source. The script injects the contact (the car is 33 m short of the walker; the world geometry did not produce it), so it is exogenous: one
// exogenous contact, no model-onset collision, and the pair is counted once over the run (same ID throughout). The car then waits for the incident (road_failure, 96
// ticks) instead of the landed walker, and the clearance clears the incident with the walker.
for (const legacy of ["pre-g27", "off"]) test(`a pedestrian keeps the same ID from crossing to airborne handoff, landing, and clearance${legacy === "off" ? " (g27-1b)" : ""}`, () => {
  const world = setup(legacy);
  const lift = world.step({ target_tick: 2, physics: { pedestrians: [airborne], contacts: [contact], contact_time_basis: "target-step" } });
  const actor = lift.observation.agents.find(row => row.id === "walker");
  assert.equal(lift.observation.agents.filter(row => row.id === "walker").length, 1);
  assert.equal(actor.type, "pedestrian");
  assert.equal(actor.crosswalk_id, "walk");
  assert.equal(actor.physics_state, "moving");
  assert.deepEqual(actor.position_m, airborne.position_m);
  assert.deepEqual(actor.blocked_lane_ids, []);
  assert(lift.events.some(row => row.type === "contact" && row.kind === "pedestrian"));
  assert(lift.events.some(row => row.type === "pedestrian_physics_motion" && row.takeover));
  const confirmed = lift.events.filter(row => row.type === "vehicle_contact" || row.type === "pedestrian_overrun")
    .map(row => [row.type, row.onset, row.confirmed_by ?? row.source, row.incident_id ?? row.other_id]);
  assert.deepEqual(confirmed, legacy === "off" ? [["vehicle_contact", "exogenous", "external_physics", "contact:disabled-vehicle:car|walker@2"],
    ["pedestrian_overrun", "exogenous", "external_physics", "walker"]] : []);
  const events = [...lift.events];

  assert.throws(() => world.step({ target_tick: 3 }), /moving.*walker/i);
  const rest = world.step({ target_tick: 3, physics: { pedestrians: [landed] } });
  const atRest = rest.observation.agents.find(row => row.id === "walker");
  assert.equal(atRest.physics_state, "settled");
  assert.deepEqual(atRest.blocked_lane_ids, ["ground"]);
  assert.deepEqual(atRest.body_bounds_m, landed.body_bounds_m);
  assert.equal(atRest.damage, undefined);
  assert.deepEqual(atRest.velocity_mps, [0, 0, 0]);
  assert(Math.abs(rest.observation.range_measurements[0].points[0].range_m - 11.2) < 1e-8);
  assert(rest.events.some(row => row.type === "pedestrian_physics_settled"));
  events.push(...rest.events);

  let anotherWaited = false, carWaited = false;
  const waits = new Map();
  for (let tick = 4; tick < 100; tick++) {
    const frame = world.step({ target_tick: tick });
    events.push(...frame.events);
    anotherWaited ||= frame.observation.agents.some(row => row.id === "following-walker" && row.wait_reason === "roadside_stop");
    carWaited ||= frame.observation.agents.some(row => row.id === "car" && row.wait_reason === "pedestrian_crossing");
    for (const row of frame.observation.agents) if ((row.id === "car" || row.id === "following-walker") && row.wait_reason) {
      const key = `${row.id}:${row.wait_reason}`;
      waits.set(key, (waits.get(key) ?? 0) + 1);
    }
    assert.equal(frame.applied_actions.deck?.speed_mps, 8);
  }
  if (legacy === "off") assert.deepEqual([...waits], [["car:road_failure", 96], ["following-walker:roadside_stop", 55]]);
  else assert(anotherWaited && carWaited);
  const clear = world.step({ target_tick: 100, physics: { cleared_pedestrians: ["walker"],
    ...(legacy === "off" && { cleared_road_incidents: ["contact:disabled-vehicle:car|walker@2"] }) } });
  events.push(...clear.events);
  assert.deepEqual(collisionCounts(events), legacy === "off" ? { model: 0, exogenous: 1, total: 1 } : { model: 0, exogenous: 0, total: 0 });
  assert.equal(events.filter(row => row.type === "vehicle_contact").length, legacy === "off" ? 1 : 0);
  assert(clear.events.some(row => row.type === "despawn" && row.agent_id === "walker" && row.reason === "pedestrian_physics_cleared"));
  assert(!clear.boundary.removed);
  assert(!clear.observation.agents.some(row => row.id === "walker"));
  assert(clear.applied_actions.car.speed_mps > 0);
});

test("pedestrian commands and contact typing are validated before removing the walker", () => {
  const world = setup();
  for (const physics of [
    { pedestrians: [{ ...airborne, agent_id: "car" }] },
    { pedestrians: [airborne], cleared_pedestrians: ["walker"] },
    { pedestrians: [{ ...landed, position_m: [2.25, 0, 0] }] },
    { contacts: [{ ...contact, agent_ids: ["car", "deck"] }], contact_time_basis: "target-step" },
  ]) assert.throws(() => world.step({ target_tick: 2, physics }), /pedestrian|contact/i);
  const normal = world.step({ target_tick: 2 });
  const walker = normal.observation.agents.find(row => row.id === "walker");
  assert.equal(walker.physics_state, undefined);
  assert.equal(walker.position_m[1], -3.9);
});

// The pre-g27 original (pinned). In "off" a scripted impact on a walker the car brakes for is not physical (1b-AI): see the (g27-1b) twin below.
test("the same contact leaves different road and crosswalk obstructions depending on the landing area", () => {
  const { clear_tick, roadside, carriageway } = comparePedestrianImpact({ behaviourLegacy: "pre-g27" });
  assert.deepEqual(roadside.landed_lanes, []);
  assert.deepEqual(carriageway.landed_lanes, ["ground"]);
  assert.equal(roadside.exits.deck, carriageway.exits.deck);
  assert(carriageway.exits["following-car"] > roadside.exits["following-car"]);
  assert(carriageway.walker_exits["following-walker"].tick > roadside.walker_exits["following-walker"].tick);
  assert.equal(carriageway.walker_exits.person.tick, clear_tick);
  assert(carriageway.car_wait_ticks > 0 && carriageway.walker_wait_ticks > 0);
});

// The pre-g27 original (pinned); the "off" twin follows.
test("a computed planar pedestrian impact preserves identity, real contact timing, and traffic clearance", async () => {
  const { comparePlanarPedestrianImpact } = await import("./corridor-planar-pedestrian-impact.mjs");
  const { delayed, impact, clear_tick } = comparePlanarPedestrianImpact({ behaviourLegacy: "pre-g27" });
  assert.equal(delayed.contact, null);
  assert.equal(impact.contact.kind, "pedestrian");
  assert.deepEqual(new Set(impact.contact.agent_ids), new Set(["driver", "person"]));
  assert.equal(impact.contact.damage, undefined);
  assert(impact.contact.normal_impulse_ns > 0);
  assert(impact.contact.contact_time_ns > (impact.takeover.tick - 1) * 100_000_000);
  assert(impact.contact.contact_time_ns < impact.takeover.tick * 100_000_000);
  assert.equal(impact.takeover.agent_id, "person");
  assert.equal(impact.takeover.tick, impact.contact.tick);
  assert.equal(impact.settled.position_m[2], 0);
  assert(impact.settled.position_m[0] > impact.takeover.position_m[0]);
  assert(impact.settled.blocked_lane_ids.includes("ground"));
  assert(!impact.settled.blocked_lane_ids.includes("deck"));
  assert.equal(impact.person_exit.reason, "pedestrian_physics_cleared");
  assert.equal(impact.person_exit.tick, clear_tick);
  assert.equal(delayed.person_exit.reason, "crosswalk_cleared");
  assert(impact.exits.follower > delayed.exits.follower);
  assert.equal(impact.exits.deck, delayed.exits.deck);
});

// G27 1b Task 7C, ruling C-PI1: the "off" twins of the pedestrian-impact demos use the shared runner scenario (corridor-pedestrian-runner.mjs): the car enters
// normally, then the struck person, a scheduled red-light runner, appears when the car can no longer stop. At the walker's first physical constraint on
// the car (step-start state, C-ON1 I-4) the car could not stop, judged by the world and recomputed from the trace; then one physics contact of the pair,
// one takeover of the walker, no contact found by the world itself and no model collision (runnerImpactFacts). Capability: the corridor car's 4 m/s^2.
const CAR = { capability: 4 };

test("the same contact leaves different road and crosswalk obstructions depending on the landing area (g27-1b)", () => {
  const { clear_tick, contact_tick, roadside, carriageway } = comparePedestrianImpact({ behaviourLegacy: "off" });
  assert.deepEqual(roadside.landed_lanes, []);
  assert.deepEqual(carriageway.landed_lanes, ["ground"]);
  assert.equal(roadside.exits.deck, carriageway.exits.deck);
  assert(carriageway.exits["following-car"] > roadside.exits["following-car"]);
  assert(carriageway.walker_exits["following-walker"].tick > roadside.walker_exits["following-walker"].tick);
  assert.equal(carriageway.walker_exits.person.tick, clear_tick);
  assert(carriageway.car_wait_ticks > 0 && carriageway.walker_wait_ticks > 0);
  // the exact "off" values (the runner appears at tick 4; the script takes over at tick 9 from the car's observed 8 m/s)
  assert.deepEqual([roadside.exits, carriageway.exits], [{ "following-car": 196, deck: 196 }, { deck: 196, "following-car": 353 }]);
  assert.deepEqual([roadside.walker_exits["following-walker"].tick, carriageway.walker_exits["following-walker"].tick], [141, 225]);
  assert.deepEqual([roadside.car_wait_ticks, roadside.walker_wait_ticks, carriageway.car_wait_ticks, carriageway.walker_wait_ticks], [0, 0, 116, 84]);
  for (const onRoad of [false, true]) {
    const { runner, actions } = measurePedestrianImpact(onRoad, { behaviourLegacy: "off" });
    assert.deepEqual(runnerImpactFacts(runner, { ...CAR, desiredMps: 10, laneY: 3.5 }), RUNNER_IMPACT, `landing on the ${onRoad ? "carriageway" : "roadside"}`);
    assert.deepEqual([runner.first_onset.tick, runner.contacts[0].tick, runner.contacts[0].relative_speed_mps], [4, contact_tick, 7.999999999999998]);
    assert.equal(actions[contact_tick - 1].physics.contacts[0].relative_speed_mps, runner.contacts[0].relative_speed_mps);
  }
  // the known-collision state the script takes over from: without it, the world's own sweep finds the car-person contact in that step, exogenous
  const { runner: known } = measurePedestrianImpact(true, { behaviourLegacy: "off", takeover: false });
  assert.deepEqual(known.vehicle_contacts.map(row => [row.tick, row.leader_kind, row.follower_id, row.leader_id]), [[contact_tick, "pedestrian", "incident-car", "person"]]);
  assert.deepEqual(known.contacts, []);
  assert.deepEqual(known.collisions, { model: 0, exogenous: 1, total: 1 });
});

// Ruling C-PI3: a physics contact of a pair the world's own sweep has already opened (the known-collision run of 1506: the world finds the contact in step 9) is
// deduplicated by the unordered pair: no second incident, no second counted collision.
test("C-PI3: a physics-confirmed car-person contact of a pair the world already opened is not opened or counted again", () => {
  const { scenario, actions } = measurePedestrianImpact(true, { behaviourLegacy: "off", takeover: false });
  const world = new CorridorWorld();
  world.reset(scenario);
  const events = [];
  for (const action of actions.slice(0, 10)) events.push(...world.step(action).events);
  const tick = 11, { events: later } = world.step({ target_tick: tick, physics: { contact_time_basis: "target-step", contacts: [{ kind: "pedestrian",
    agent_ids: ["person", "incident-car"], position_m: [48, 4.6, 0.7], contact_time_ns: (tick - 1) * 100_000_000 + 50_000_000, relative_speed_mps: 0 }] } });
  events.push(...later);
  assert.deepEqual(later.filter(row => row.type === "contact").length, 1);
  assert.deepEqual(events.filter(row => row.type === "vehicle_contact").map(row => [row.tick, row.follower_id, row.leader_id, row.source ?? "world"]),
    [[9, "incident-car", "person", "world"]]);
  assert.deepEqual(later.filter(row => row.type === "pedestrian_overrun"), []);
  assert.deepEqual(collisionCounts(events), { model: 0, exogenous: 1, total: 1 });
});

test("a computed planar pedestrian impact preserves identity, real contact timing, and traffic clearance (g27-1b)", async () => {
  const { comparePlanarPedestrianImpact, replayPlanarPedestrianImpact } = await import("./corridor-planar-pedestrian-impact.mjs");
  const { delayed, impact, clear_tick } = comparePlanarPedestrianImpact({ behaviourLegacy: "off" });
  assert.equal(delayed.contact, null);
  assert.equal(impact.contact.kind, "pedestrian");
  assert.deepEqual(new Set(impact.contact.agent_ids), new Set(["driver", "person"]));
  assert.equal(impact.contact.damage, undefined);
  assert(impact.contact.normal_impulse_ns > 0);
  assert(impact.contact.contact_time_ns > (impact.takeover.tick - 1) * 100_000_000);
  assert(impact.contact.contact_time_ns < impact.takeover.tick * 100_000_000);
  assert.equal(impact.takeover.agent_id, "person");
  assert.equal(impact.takeover.tick, impact.contact.tick);
  assert.equal(impact.settled.position_m[2], 0);
  assert(impact.settled.position_m[0] > impact.takeover.position_m[0]);
  assert(impact.settled.blocked_lane_ids.includes("ground"));
  assert(!impact.settled.blocked_lane_ids.includes("deck"));
  assert.equal(impact.person_exit.reason, "pedestrian_physics_cleared");
  assert.equal(impact.person_exit.tick, clear_tick);
  assert.equal(delayed.person_exit.reason, "crosswalk_cleared");
  assert(impact.exits.follower > delayed.exits.follower);
  assert.equal(impact.exits.deck, delayed.exits.deck);
  // the exact "off" values: the runner appears at tick 8 and the impact (6.1 m/s, the driver braking from 8 m/s) is taken over at tick 13
  assert.deepEqual([impact.contact.tick, impact.contact.contact_time_ns, impact.contact.relative_speed_mps], [13, 1_250_000_000, 6.099999999999998]);
  // C-PI3: the physics contact opens the pair's contact incident on the follower's lane until the crash scene is cleared (the follower: 326 before)
  assert.deepEqual([impact.exits, delayed.exits], [{ deck: 196, follower: 334 }, { driver: 152, deck: 196, follower: 225 }]);
  assert.deepEqual([impact.takeover.tick, impact.settled.tick, impact.displacement_m], [13, 37, 7.223474639678827]);
  const { runner } = replayPlanarPedestrianImpact("impact", { behaviourLegacy: "off" });
  assert.deepEqual(runnerImpactFacts(runner, { ...CAR, desiredMps: 8, laneY: 0 }), RUNNER_IMPACT);
  assert.equal(runner.first_onset.tick, 8);
  const { runner: late } = replayPlanarPedestrianImpact("delayed", { behaviourLegacy: "off" });
  assert.deepEqual([late.first_onset, late.contacts, late.vehicle_contacts, late.collisions], [null, [], [], { model: 0, exogenous: 0, total: 0 }]);
});

// The pedestrian kinematics package's runner case (C-PI1, `person_entry: "runner"`): the one red-light-runner run of the package, at 40 km/h (1b-AJ, first constraint)
test("the multi-segment pedestrian package strikes a red-light runner it cannot stop for (g27-1b)", () => {
  for (const [front, facing] of [["car", "side"], ["suv", "side"], ["van", "side"], ["truck", "side"], ["car", "front"]]) {
    const { runner, summary, actions } = buildCase("pedestrian", { front, facing, speed_kmh: 40, behaviourLegacy: "off", person_entry: "runner" });
    const capability = front === "truck" ? corridorVehicleProfile("heavy_vehicle").braking : CAR.capability;
    assert.deepEqual(runnerImpactFacts(runner, { capability, desiredMps: 40 / 3.6, laneY: 3.5 }), RUNNER_IMPACT, front);
    assert(summary.settled_tick > summary.contact_tick, front);
    assert.equal(runner.contacts[0].tick, summary.contact_tick);
    const reported = actions[summary.contact_tick - 1].physics.contacts[0];
    assert(reported.relative_speed_mps < 40 / 3.6 && reported.relative_speed_mps > 0, `${front}: struck below the approach speed`);
  }
  assert.throws(() => buildCase("pedestrian", { front: "car", speed_kmh: 5, behaviourLegacy: "off", person_entry: "runner" }), /stops for a red-light runner/);
});

// Ruling C-PI2b: the package (studio catalog package-pedestrian-kinematics) uses R35's exogenous pedestrian entry by default. The vehicle cruises at the chosen 撞擊車速;
// in the step physics takes over, a pedestrian-incident arrival places the walking person just ahead of the front and the impact model computes the contact in that step.
// The speed just before first contact is the chosen speed at every speed and front; physics computes the contact; the world counts one exogenous collision (C-PI3, C-PI3a).
test("C-PI2b: the pedestrian package strikes at the chosen speed (5-90 km/h, car and truck) after an exogenous entry, one exogenous collision (g27-1b)", () => {
  const speeds = [5, 6, 10, 15, 17, 20, 24, 30, 40, 50, 60, 70, 80, 90];
  for (const front of ["car", "truck"]) for (const speed_kmh of speeds) {
    const label = `${front} ${speed_kmh} km/h`;
    const { summary, actions, sidecar } = buildCase("pedestrian", { front, speed_kmh, behaviourLegacy: "off" });
    assert.equal(summary.impact_speed_kmh, speed_kmh, label);
    assert.deepEqual(summary.collisions, { model: 0, exogenous: 1, total: 1 }, label);
    assert.equal(summary.contact_tick, summary.entry_tick, label);
    assert(summary.settled_tick > summary.contact_tick, label);
    const entry = actions[summary.entry_tick - 1];
    assert.deepEqual(entry.pedestrian_incident_arrivals.map(row => Object.keys(row).sort()), [["id", "position_m", "source_edge_id", "yaw_rad"]], label);
    assert.equal(entry.physics.pedestrians[0].physics_state, "moving", label);
    assert.equal(entry.physics.moving[0].agent_id, "striking", label);
    const [contact] = entry.physics.contacts;
    assert(contact.contact_time_ns > (summary.entry_tick - 1) * 1e8 && contact.contact_time_ns <= summary.entry_tick * 1e8, `${label}: contact inside its target step`);
    assert.equal(contact.relative_speed_mps, +(speed_kmh / 3.6).toFixed(3), label);
    assert.equal(actions.filter(row => row.physics?.contacts).length, 1, label);
    assert.equal(actions.filter(row => row.pedestrian_incident_arrivals).length, 1, label);
    assert.equal(sidecar.filter(row => row.type === "physics_poses").at(-1).agents[0].physics_state, "settled", label);
  }
  for (const facing of ["front", "back"]) assert.equal(buildCase("pedestrian", { front: "van", facing, speed_kmh: 90, behaviourLegacy: "off" }).summary.impact_speed_kmh, 90);
});

// C-PI3a, separate case: after the (c) exogenous entry, physics computes the real contact itself. The contact the world receives is the one the impact model solves from the
// vehicle's state at the start of the entry step and the entered person (time, point and closing speed), not a scripted one; the world opens it as an exogenous incident.
test("C-PI3a: after the exogenous entry the impact model computes the contact the world counts (g27-1b)", async () => {
  const { PedestrianImpact } = await import("../physics/ragdoll.js");
  const { scenario, actions, summary } = buildCase("pedestrian", { front: "car", speed_kmh: 30, behaviourLegacy: "off" });
  const world = new CorridorWorld();
  let observation = world.reset(scenario);
  for (const action of actions.slice(0, summary.entry_tick - 1)) observation = world.step(action).observation;
  const car = observation.agents.find(row => row.id === "striking");
  assert.equal(observation.agents.some(row => row.id === "person"), false, "no person before the entry");
  const entry = actions[summary.entry_tick - 1];
  const solved = new PedestrianImpact({ vehicle: { type: "car", width_m: car.width_m, position_m: [car.position_m[0] + car.length_m / 2, car.position_m[1]], heading_rad: car.yaw_rad,
    speed_mps: Math.hypot(...car.velocity_mps.slice(0, 2)), brake_mps2: 7, brake_delay_s: 0 },
  pedestrian: { position_m: entry.pedestrian_incident_arrivals[0].position_m.slice(0, 2), velocity_mps: [0, -1.2], facing: "side" } });
  solved.stepTo(0.1);
  const first = solved.contacts.find(row => row.surface !== "ground");
  const step = world.step(entry);
  const contact = step.events.find(row => row.type === "contact");
  assert.equal(contact.contact_time_ns, observation.time_ns + Math.round(solved.contactTime * 1e9));
  assert.deepEqual(contact.position_m, first.position_m);
  assert.equal(contact.relative_speed_mps, +(30 / 3.6).toFixed(3));
  const opened = step.events.filter(row => row.type === "vehicle_contact" || row.type === "pedestrian_overrun").map(row => [row.type, row.onset, row.leader_id ?? row.other_id]);
  assert.deepEqual(opened, [["vehicle_contact", "exogenous", "person"], ["pedestrian_overrun", "exogenous", "person"]]);
  assert(step.events.some(row => row.type === "pedestrian_incident_admitted" && row.agent_id === "person"));
});

// C-PI2b: the exported package (manifest, actions.jsonl) replays through the normal corridor CLI to the same contact and the same single exogenous collision
test("C-PI2b: the exported pedestrian package replays the exogenous entry and its collision (g27-1b)", async t => {
  const workspace = process.cwd();
  const root = await mkdtemp(join(workspace, ".junction-pedestrian-package-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [front, speed_kmh] of [["car", 5], ["truck", 90]]) {
    const built = buildCase("pedestrian", { front, speed_kmh, behaviourLegacy: "off" });
    const directory = join(root, `${front}-${speed_kmh}`);
    const manifest = await writeCorridorPackage(built.scenario, directory);
    const log = join(directory, "actions.jsonl");
    await writeFile(log, built.actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
    const replay = () => spawnSync(process.execPath, ["research/corridor-cli.mjs", manifest, "--actions", log], { maxBuffer: 64 * 1024 * 1024 });
    const first = replay(), second = replay();
    assert.equal(first.status, 0, first.stderr?.toString());
    assert.deepEqual(first.stdout, second.stdout);
    const frames = first.stdout.toString().trim().split("\n").map(line => JSON.parse(line));
    const events = frames.flatMap(frame => frame.events ?? []);
    assert.deepEqual(collisionCounts(events), { model: 0, exogenous: 1, total: 1 });
    const contact = events.find(row => row.type === "contact");
    assert.equal(contact.contact_time_ns, built.actions[built.summary.entry_tick - 1].physics.contacts[0].contact_time_ns);
    assert.equal(contact.relative_speed_mps, +(speed_kmh / 3.6).toFixed(3));
    assert.deepEqual(events.filter(row => row.type === "vehicle_contact").map(row => [row.onset, row.source, row.follower_id, row.leader_id]),
      [["exogenous", "external_physics", "striking", "person"]]);
  }
});

function riderScenario() {
  const scenario = createDisabledVehicleDemoScene();
  scenario.map.lanes.find(row => row.id === "next").allowed_types.push("motorcycle", "bicycle");
  scenario.range_sensors.sensors = [{ id: "rider-lidar", type: "lidar", position_m: [23, 0, 0.2], yaw_rad: 0,
    period_ticks: 1, range_m: 30, azimuths_rad: [0] }];
  return scenario;
}

function riderWorld() {
  const world = new CorridorWorld();
  world.reset(riderScenario());
  world.step({ target_tick: 1, arrivals: [{
    ...demoArrival("bike", "next", 37), type: "motorcycle",
  }, demoArrival("follower", "ground"), demoArrival("deck", "deck")] });
  return world;
}

const riderPose = { ...airborne, agent_id: "rider", source_vehicle_id: "bike" };
const bikePose = { agent_id: "bike", position_m: [36, 3.5, 0], yaw_rad: 0, velocity_mps: [2, 0, 0] };
const launchContact = { ...contact, agent_ids: ["bike", "rider"] };

test("a rider can separate, take part in contact and sensing, and clear independently of the motorcycle", () => {
  const world = riderWorld();
  const thrown = world.step({ target_tick: 2, physics: { moving: [bikePose], pedestrians: [riderPose],
    contacts: [launchContact], contact_time_basis: "target-step" } });
  const actor = thrown.observation.agents.find(row => row.id === "rider");
  assert.equal(actor.source_vehicle_id, "bike");
  assert.equal(actor.rider_role, "operator");
  assert.equal(actor.type, "pedestrian");
  assert.deepEqual(actor.blocked_lane_ids, []);
  assert(!thrown.events.some(row => row.type === "pedestrian_requested"));
  assert.deepEqual(thrown.boundary.requested, []);
  assert.equal(thrown.events.filter(row => row.type === "rider_separated").length, 1);
  assert(thrown.events.some(row => row.type === "contact" && row.kind === "pedestrian"));
  assert.throws(() => world.step({ target_tick: 3, physics: { moving: [bikePose] } }), /moving.*rider/);
  const { velocity_mps, ...parkedBike } = bikePose;
  const landedRider = { ...landed, agent_id: actor.id };
  const rest = world.step({ target_tick: 3, physics: { disabled: [parkedBike], pedestrians: [landedRider] } });
  const subject = rest.observation.agents.find(row => row.id === "rider");
  assert.equal(subject.source_vehicle_id, "bike");
  assert.deepEqual(subject.blocked_lane_ids, ["ground"]);
  assert(Math.abs(rest.observation.range_measurements[0].points[0].range_m - 11.2) < 1e-8);
  let waited = false;
  for (let tick = 4; tick < 100; tick++) {
    const { applied_actions, observation } = world.step({ target_tick: tick });
    waited ||= observation.agents.some(row => row.id === "follower" && row.wait_reason === "pedestrian_crossing");
    assert.equal(applied_actions.deck.speed_mps, 8);
  }
  assert(waited);
  const clear = world.step({ target_tick: 100, physics: { cleared_pedestrians: ["rider"] } });
  assert(clear.events.some(row => row.type === "pedestrian_physics_cleared" && row.source_vehicle_id === "bike"));
  assert(!clear.boundary.removed);
  assert(clear.applied_actions.follower.speed_mps > 0);
  assert(clear.observation.agents.some(row => row.id === "bike"));
});

test("rider admission validates identity and seating before committing the physics step", () => {
  const world = riderWorld();
  const passenger = { ...riderPose, agent_id: "passenger", rider_role: "passenger", position_m: [36, 0, 4] };
  for (const physics of [
    { pedestrians: [riderPose] },
    { moving: [bikePose], pedestrians: [riderPose, { ...passenger, rider_role: "operator" }] },
    { moving: [bikePose], pedestrians: [{ ...riderPose, agent_id: "follower" }] },
    { moving: [bikePose], pedestrians: [riderPose], contacts: [{ ...launchContact, kind: "side" }], contact_time_basis: "target-step" },
    { moving: [bikePose], pedestrians: [riderPose], contacts: [{ ...launchContact, contact_time_ns: 60_000_000 }] },
  ]) assert.throws(() => world.step({ target_tick: 2, physics }), /rider|pedestrian/i);
  assert.throws(() => world.step({ target_tick: 2, arrivals: [demoArrival("rider", "ground")],
    physics: { moving: [bikePose], pedestrians: [riderPose] } }), /rider/i);
  const first = world.step({ target_tick: 2, physics: { moving: [bikePose], pedestrians: [riderPose, passenger] } });
  assert.deepEqual(first.events.filter(row => row.type === "rider_separated").map(row => row.rider_role), ["operator", "passenger"]);
  assert.throws(() => world.step({ target_tick: 3, physics: { moving: [bikePose],
    pedestrians: [{ ...riderPose, source_vehicle_id: "different" }, passenger] } }), /rider/i);
  const laterContact = world.step({ target_tick: 3, physics: { moving: [bikePose],
    pedestrians: [riderPose, passenger], contacts: [{ ...launchContact, agent_ids: ["follower", "rider"],
      contact_time_ns: 250_000_000 }], contact_time_basis: "target-step" } });
  assert(laterContact.events.some(row => row.type === "contact" && row.agent_ids.includes("rider")));
  world.step({ target_tick: 4, physics: { moving: [bikePose], cleared_pedestrians: ["rider", "passenger"] } });
  for (const id of ["rider", "new-id"]) assert.throws(() => world.step({ target_tick: 5, physics: { moving: [bikePose],
    pedestrians: [{ ...riderPose, agent_id: id }] } }), /rider/i);
});

test("a separated rider delays the ground follower only when their settled pose occupies its lane", () => {
  const { roadside, carriageway } = compareRiderSeparation();
  assert.deepEqual(roadside.settled.blocked_lane_ids, []);
  assert.deepEqual(carriageway.settled.blocked_lane_ids, ["ground"]);
  assert.equal(carriageway.exits.deck, roadside.exits.deck);
  assert(carriageway.exits.follower > roadside.exits.follower);
  assert(carriageway.follower_wait_ticks > 0 && roadside.follower_wait_ticks === 0);
  assert(carriageway.rider_clear_tick < carriageway.bike_clear_tick);
});
