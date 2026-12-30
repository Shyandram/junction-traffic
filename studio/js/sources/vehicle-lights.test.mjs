// What a vehicle's lamps say, decided from the frame: turn signals, hazards, beacons and their flashing.
import assert from "node:assert/strict";
import test from "node:test";

import { beaconBanks, blinkOn, signalVehicles } from "./vehicle-lights.js";

// A crossroads at the origin: an eastbound lane that turns left (north), right (south) or goes on; positive y is north.
const lane = (id, from, to, extra) => ({ id, centerline_m: [from, to], ...extra });
const move = (id, from, to, path_m) => ({ id, from_lane_id: from, to_lane_id: to, path_m });
const map = {
  import_metadata: { driving_side: "right", country_code: "TW" },
  lanes: [lane("w", [-100, 0, 0], [-10, 0, 0]), lane("n", [0, 10, 0], [0, 100, 0]), lane("s", [0, -10, 0], [0, -100, 0]),
    lane("e", [10, 0, 0], [100, 0, 0]), lane("w2", [-100, 3, 0], [-10, 3, 0])],
  movements: [move("left", "w", "n", [[-10, 0, 0], [-2, 2, 0], [0, 10, 0]]), move("right", "w", "s", [[-10, 0, 0], [-2, -2, 0], [0, -10, 0]]),
    move("through", "w", "e", [[-10, 0, 0], [10, 0, 0]])],
};
const car = (extra) => ({ id: "c1", type: "car", position_m: [-50, 0, 0], yaw_rad: 0, length_m: 4.5, indicator: null, ...extra });
const lit = (agent, observation = {}, on = map) => signalVehicles({ ...observation, agents: [agent, ...(observation.others ?? [])] }, on).agents[0];
const ahead = (movement_id, to, in_m) => [{ movement_id, lane_id: to, in_m }];

test("a turn is signalled from 30 m before the junction (Taiwan art. 102) and through the movement", () => {
  assert.equal(lit(car({ route_ahead: ahead("left", "n", 31) })).indicator, null);
  assert.equal(lit(car({ route_ahead: ahead("left", "n", 30) })).indicator, "left");
  assert.equal(lit(car({ route_ahead: ahead("right", "s", 12) })).indicator, "right");
  assert.equal(lit(car({ route_ahead: ahead("through", "e", 5) })).indicator, null);
  assert.equal(lit(car({ movement_id: "right" })).indicator, "right");
  assert.equal(lit(car({ lane_id: "s" })).indicator, null);
});

test("a lane change is signalled toward the target lane, while waiting for the gap as well as during it", () => {
  assert.equal(lit(car({ lane_change: { target_lane_id: "w2" } })).indicator, "left");
  assert.equal(lit(car({ lane_change_target: "w2" })).indicator, "left");
  // Nearly over, the vehicle already on the target's line: still on until it is complete (art. 109).
  const zoned = { ...map, lane_change_zones: [{ id: "z", source_lane_id: "w", target_lane_id: "w2" }] };
  const over = car({ position_m: [-50, 2.95, 0], lane_change: { zone_id: "z", target_lane_id: "w2", progress: 0.99 } });
  assert.equal(lit(over, {}, zoned).indicator, "left");
  // The lane change comes before the turn that follows it.
  assert.equal(lit(car({ lane_change_target: "w2", route_ahead: ahead("right", "s", 20) })).indicator, "left");
});

test("hazards for a failed, disabled or obstructing vehicle, not for a parked one or a motorcycle", () => {
  assert.equal(lit(car({ vehicle_failure: { state: "stopped" } })).indicator, "hazard");
  assert.equal(lit(car({ damage: { disabled: true } })).indicator, "hazard");
  assert.equal(lit(car({ roadside_stop_kind: "obstruction" })).indicator, "hazard");
  assert.equal(lit(car({ roadside_stop_kind: "curb-parking" })).indicator, null);
  assert.equal(lit(car({ type: "motorcycle", damage: { disabled: true } })).indicator, null);
});

test("beacons: the reported signal decides; without emergency response in the scene, a dispatched vehicle", () => {
  const ambulance = car({ response_role: "ambulance", response_to: "incident-1" });
  const signal = lights => ({ emergency_signals: [{ agent_id: "c1", active: true, siren: false, lights }] });
  assert.equal(lit(ambulance, signal(true)).beacon, "red");
  assert.equal(lit(ambulance, signal(false)).beacon, null);
  assert.equal(lit(ambulance, { emergency_signals: [] }).beacon, null, "simply driving");
  assert.equal(lit(ambulance).beacon, "red");
  assert.equal(lit(car({ response_role: "ambulance" })).beacon, null);
  assert.equal(lit(car({ variant: "car.ambulance" })).beacon, null);
  assert.equal(lit(car({ response_role: "police", response_to: "x" })).beacon, "police");
  assert.equal(lit(car({ response_role: "fire_engine", response_to: "x" })).beacon, "red");
  assert.equal(lit(car({ response_role: "tow_truck" })).beacon, null);
  assert.equal(lit(car({ response_role: "tow_truck" }), { others: [{ id: "w", type: "car", position_m: [0, 0, 0], tow_vehicle_id: "c1" }] }).beacon, "amber");
});

test("flashing is 90 a minute (UN R48: 60 to 120), from simulation time, each vehicle at its own phase", () => {
  const states = Array.from({ length: 600 }, (_, i) => blinkOn("c1", i * 1e8));   // one minute, 0.1 s steps
  const flashes = states.filter((on, i) => on && !states[(i + 599) % 600]).length;
  assert.equal(flashes, 90);
  assert.equal(blinkOn("c1", 5e9), blinkOn("c1", 5e9));
  assert.ok(new Set(Array.from({ length: 20 }, (_, i) => blinkOn(`v${i}`, 0))).size === 2, "phases differ");
  for (let t = 0; t < 2e9; t += 5e7) {
    const [left, right] = beaconBanks("c1", t);
    assert.ok(left !== right, "the banks alternate");
  }
});

// A roundabout of four lanes (counter-clockwise, traffic on the right), entered from the west going east.
const arc = (from, to) => [from, to];
const ring = (name, from, to) => lane(name, from, to, { source_junction: "roundabout" });
const circle = {
  import_metadata: { driving_side: "right", country_code: "TW" },
  lanes: [lane("in", [-60, 0, 0], [-15, -3, 0]), ring("r1", [-10, -5, 0], [0, -10, 0]), ring("r2", [0, -10, 0], [10, 0, 0]),
    ring("r3", [10, 0, 0], [0, 10, 0]), lane("out-s", [1, -15, 0], [1, -60, 0]), lane("out-e", [15, 0, 0], [60, 0, 0]),
    lane("out-n", [0, 15, 0], [0, 60, 0])],
  movements: [move("enter", "in", "r1", arc([-15, -3, 0], [-10, -5, 0])), move("a", "r1", "r2", arc([0, -10, 0], [0, -10, 0])),
    move("x-s", "r1", "out-s", arc([0, -10, 0], [1, -15, 0])), move("b", "r2", "r3", arc([10, 0, 0], [10, 0, 0])),
    move("x-e", "r2", "out-e", arc([10, 0, 0], [15, 0, 0])), move("x-n", "r3", "out-n", arc([0, 10, 0], [0, 15, 0]))],
};

test("a roundabout exit is signalled once the exit before it is passed; nothing on entry in Taiwan", () => {
  const route = near => [{ movement_id: "enter", lane_id: "r1", in_m: Math.max(0, near - 40) }, { movement_id: "x-e", lane_id: "out-e", in_m: near }];
  assert.equal(lit(car({ route_ahead: route(60) }), {}, circle).indicator, null, "approaching: the south exit is still ahead");
  // r2, the lane that ends at the east exit, is about 14 m long, and the south exit is where it begins.
  assert.equal(lit(car({ lane_id: "r2", route_ahead: [{ movement_id: "x-e", lane_id: "out-e", in_m: 12 }] }), {}, circle).indicator, "right");
  assert.equal(lit(car({ movement_id: "x-e" }), {}, circle).indicator, "right");
});

test("a British roundabout signals a right turn on the approach (rule 186), a Japanese one only on leaving", () => {
  const route = [{ movement_id: "enter", lane_id: "r1", in_m: 20 }, { movement_id: "x-n", lane_id: "out-n", in_m: 70 }];
  const in_ = country => ({ ...circle, import_metadata: { driving_side: "right", country_code: country } });
  assert.equal(lit(car({ route_ahead: route }), {}, in_("GB")).indicator, "left", "the offside of this right-hand ring");
  assert.equal(lit(car({ route_ahead: route }), {}, in_("JP")).indicator, null);
});

// Blue beacons are kept for emergency vehicles in Britain (SI 1989/1796, reg. 16).
test("in Britain police, ambulance and fire engine flash blue", () => {
  const britain = { ...map, import_metadata: { driving_side: "left", country_code: "GB" } };
  for (const role of ["police", "ambulance", "fire_engine"]) assert.equal(lit(car({ response_role: role, response_to: "x" }), {}, britain).beacon, "blue", role);
  assert.equal(lit(car({ response_role: "tow_truck", response_to: "x" }), {}, britain).beacon, "amber");
});

test("Chicago's police flash blue, its ambulance stays red", () => {
  const chicago = { ...map, import_metadata: { driving_side: "right", country_code: "US" } };
  const run = role => { const observation = { agents: [{ id: "v", type: "car", response_role: role, response_to: "x", position_m: [0, 0, 0] }] };
    signalVehicles(observation, chicago); return observation.agents[0].beacon; };
  assert.equal(run("police"), "blue");
  assert.equal(run("ambulance"), "red");
});

test("Tokyo patrol cars light both banks red while responding", () => {
  const tokyo = { ...map, import_metadata: { driving_side: "left", country_code: "JP" } };
  assert.equal(lit(car({ response_role: "police", response_to: "x" }), {}, tokyo).beacon, "red");
  assert.equal(lit(car({ response_role: "police" }), {}, tokyo).beacon, null);
});
