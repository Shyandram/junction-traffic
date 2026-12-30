// closed_loop.behaviour.turn_speed (side-acceleration-v1), off unless asked for: a curve is taken at the speed the class's side
// acceleration allows, v^2 / R, slowed for with ordinary braking before it. Without it only tyre grip bounds it. Needs JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import test from "node:test";

import { runScene } from "./v10/moto-scenes.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const side = { car: 1.67, bus: 1.29 };
const braking = { car: 4.0, bus: 3.5, motorcycle: 3.5 };  // native/core/world/profile.h
const GRIP = 0.92 * 9.81, CRUISE = 13;

// One vehicle on 200 m of lane, then a quarter circle of the radius to the left, then 100 m more.
function scene(type, radius) {
  const arc = Array.from({ length: 25 }, (_, i) => [radius * Math.sin(i * Math.PI / 48), radius * (1 - Math.cos(i * Math.PI / 48)), 0]);
  const lane = (id, points, successors = []) => ({ id, centerline_m: points, width_m: 3.25, allowed_types: ["car", "motorcycle", "bus"], successors });
  const map = { topology_version: "connected-3d-v1", stop_lines: [], signal_groups: [],
    lanes: [lane("in", [[-200, 0, 0], [0, 0, 0]], ["out"]), lane("out", [[radius, radius, 0], [radius, radius + 100, 0]])],
    movements: [{ id: "t", incoming_lane_id: "in", outgoing_lane_id: "out", path_m: arc, curve_min_radius_m: radius }] };
  const actions = Array.from({ length: 500 }, (_, i) => ({ target_tick: i + 1, ...(i === 0 && { arrivals: [{ id: "a", type, start_lane_id: "in",
    end_lane_id: "out", route_lane_ids: ["in", "out"], entry_front_s_m: 20, desired_mps: CRUISE, entry_speed_mps: CRUISE }] }) }));
  return { manifest: { schema_version: "0.1", scenario_id: "turn-speed", site_id: "synthetic", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000,
    duration_ticks: 500, closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", external_flow: true, boundary_exchange: "synchronous-v1" },
    source: { dataset: "synthetic", recording_id: "turn-speed" } }, map, actions };
}

// The speeds on the arc, and the hardest slowing anywhere.
function drive(type, radius, on) {
  const frames = runScene(scene(type, radius), { closedLoop: on ? { behaviour: { turn_speed: { model: "side-acceleration-v1", side_mps2: side } } } : {} }).frames;
  const seen = frames.map(frame => frame.observation.agents.find(agent => agent.id === "a")).filter(Boolean)
    .map(agent => ({ ...agent, speed_mps: Math.hypot(...agent.velocity_mps) }));
  const onArc = seen.filter(agent => agent.position_m[0] > 0.05 && agent.position_m[1] < radius - 0.05).map(agent => agent.speed_mps);
  const slowing = Math.max(...seen.slice(1).map((agent, i) => (seen[i].speed_mps - agent.speed_mps) / 0.1));
  assert.ok(onArc.length > 0 && seen.at(-1).position_m[1] > radius + 20, "it went round");
  return { fastest: Math.max(...onArc), slowest: Math.min(...onArc), slowing };
}

for (const radius of [6, 10, 20]) for (const type of ["car", "bus", "motorcycle"]) {
  test(`${type} on ${radius} m`, { skip: !cli }, () => {
    const off = drive(type, radius, false), on = drive(type, radius, true);
    const gripped = Math.min(CRUISE, Math.sqrt(GRIP * radius));
    assert.ok(Math.abs(off.slowest - gripped) < 0.3, `off: ${off.slowest} against ${gripped}`);
    if (!side[type]) return assert.deepEqual(on, off, "a class with no figure is left to grip");
    const limit = Math.sqrt(side[type] * radius);
    assert.ok(on.fastest < limit + 0.05 && on.slowest > limit - 0.3, `on: ${on.slowest} to ${on.fastest} against ${limit}`);
    assert.ok(on.slowing <= braking[type] + 0.05, `slowed at ${on.slowing}`);
  });
}

// An imported movement gives the radius at its tightest point, which may be a kink or a step to the side that a driver steers
// straight through: the turning speed goes by the turn made over 8 m of path, not by one point of it.
test("a 1 m step to the side of 4 m radius is not a turn", { skip: !cli }, () => {
  const step = [[0, 0, 0], [2, 0.07, 0], [4, 0.5, 0], [6, 0.93, 0], [8, 1, 0]];
  const run = on => {
    const whole = scene("car", 4);
    whole.map.lanes[1].centerline_m = [[8, 1, 0], [108, 1, 0]];
    whole.map.movements[0].path_m = step;
    return runScene(whole, { closedLoop: on ? { behaviour: { turn_speed: { model: "side-acceleration-v1", side_mps2: side } } } : {} })
      .frames.map(frame => frame.observation.agents.find(agent => agent.id === "a")).filter(Boolean).map(agent => Math.hypot(...agent.velocity_mps));
  };
  assert.deepEqual(run(true), run(false));
});

// Who gives way goes by when the other will really be there: a priority car that has to slow for its turn is later at the junction
// than its speed says. A side car stands at its line (west to east) as a car comes up the priority road at 13 m/s, 34 m short of the
// junction, to turn left on 4 m: 2.6 s away at that speed, over the rule's 3 s with the slowing.
test("a side car goes before a priority car that is still 3 s away because it slows for its turn", { skip: !cli }, () => {
  const lane = (id, from, to, successors = []) => ({ id, centerline_m: [[...from, 0], [...to, 0]], width_m: 3.5, successors, allowed_types: ["car"] });
  const turn = [[4, -4, 0], ...Array.from({ length: 13 }, (_, i) => [+(4 * Math.cos(i * Math.PI / 24)).toFixed(6), +(4 * Math.sin(i * Math.PI / 24)).toFixed(6), 0])];
  const map = { topology_version: "connected-3d-v1",
    lanes: [lane("west", [-90, 0], [0, 0], ["east"]), lane("east", [8, 0], [90, 0]), lane("south", [4, -64], [4, -4], ["out"]), lane("out", [0, 4], [-60, 4])],
    movements: [{ id: "a", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[0, 0, 0], [8, 0, 0]] },
      { id: "pri", incoming_lane_id: "south", outgoing_lane_id: "out", path_m: turn, curve_min_radius_m: 4 }],
    stop_lines: [], signal_groups: [],
    yield_rules: [{ id: "a-yields", movement_id: "a", priority_movement_ids: ["pri"], min_gap_s: 3, priority_lookahead_m: 40 }] };
  const car = (id, from, to, front, speed, desired) => ({ id, type: "car", start_lane_id: from, end_lane_id: to, route_lane_ids: [from, to],
    entry_front_s_m: front, entry_speed_mps: speed, desired_mps: desired });
  const actions = Array.from({ length: 300 }, (_, i) => ({ target_tick: i + 1,
    ...(i === 0 && { arrivals: [car("side", "west", "east", 89.95, 0, 10), car("priority", "south", "out", 26, 13, 13)] }) }));
  const scene = { manifest: { schema_version: "0.1", scenario_id: "turn-speed-yield", site_id: "synthetic", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000,
    duration_ticks: 300, closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", external_flow: true, boundary_exchange: "synchronous-v1" },
    source: { dataset: "synthetic", recording_id: "turn-speed-yield" } }, map, actions };
  const frames = runScene(scene, { closedLoop: { behaviour: { turn_speed: { model: "side-acceleration-v1", side_mps2: side } } } }).frames;
  const at = (frame, id) => frame.observation.agents.find(agent => agent.id === id);
  const entered = frames.findIndex(frame => at(frame, "side")?.position_m[0] > 0);
  const priorityAt = frames.findIndex(frame => at(frame, "priority")?.position_m[1] > -4);
  assert.ok(priorityAt > 30, `the priority car is over 3 s away: tick ${priorityAt}`);
  assert.ok(entered >= 0 && entered < priorityAt, `the side car went first: in at tick ${entered}, the priority car at ${priorityAt}`);
  assert.deepEqual(frames.flatMap(frame => frame.events ?? []).filter(event => event.type === "contact"), []);
});

// A connector that only shifts sideways leaves the road heading as it came: not a turn, however sharply it is drawn. a05 has one of
// 3.25 m over 10.6 m.
test("a connector that shifts 3.25 m sideways and keeps its heading is not a turn", { skip: !cli }, () => {
  const shift = Array.from({ length: 22 }, (_, i) => [10.6 * i / 21, 3.25 * (1 - Math.cos(Math.PI * i / 21)) / 2, 0]);
  const run = on => {
    const whole = scene("car", 4);
    whole.map.lanes[1].centerline_m = [[10.6, 3.25, 0], [110.6, 3.25, 0]];
    Object.assign(whole.map.movements[0], { path_m: shift, curve_min_radius_m: 7 });
    return runScene(whole, { closedLoop: on ? { behaviour: { turn_speed: { model: "side-acceleration-v1", side_mps2: side } } } : {} })
      .frames.map(frame => frame.observation.agents.find(agent => agent.id === "a")).filter(Boolean).map(agent => Math.hypot(...agent.velocity_mps));
  };
  assert.deepEqual(run(true), run(false));
});
