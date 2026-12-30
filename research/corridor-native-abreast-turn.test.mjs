// closed_loop.abreast_turn (a switch, not signed off): two motorcycles from one lane bound different ways do not enter the junction
// side by side. Without the switch the faster one passes beside the slower. Needs JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import test from "node:test";

import { runScene } from "./v10/moto-scenes.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const arc = Array.from({ length: 9 }, (_, i) => [8 * Math.sin(i * Math.PI / 16), 8 * (1 - Math.cos(i * Math.PI / 16)), 0]);
const lane = (id, points, successors = []) => ({ id, centerline_m: points, width_m: 3.25, allowed_types: ["car", "motorcycle"], successors });
const map = { topology_version: "connected-3d-v1", stop_lines: [], signal_groups: [],
  lanes: [lane("in", [[-80, 0, 0], [0, 0, 0]], ["on", "left"]), lane("on", [[8, 0, 0], [80, 0, 0]]), lane("left", [[8, 8, 0], [8, 80, 0]])],
  movements: [{ id: "t", incoming_lane_id: "in", outgoing_lane_id: "on", path_m: [[0, 0, 0], [8, 0, 0]] },
    { id: "l", incoming_lane_id: "in", outgoing_lane_id: "left", path_m: arc, curve_min_radius_m: 8 }] };
const offsets = { slow: -0.8, fast: 0.8 };  // the one that turns left is on the right: their ways cross

function scene() {
  const rider = (id, to, front, speed) => ({ id, type: "motorcycle", start_lane_id: "in", end_lane_id: to, route_lane_ids: ["in", to],
    entry_front_s_m: front, desired_mps: speed, entry_speed_mps: speed });
  const actions = Array.from({ length: 300 }, (_, i) => ({ target_tick: i + 1,
    ...(i === 0 && { arrivals: [rider("slow", "left", 63, 3)] }), ...(i === 5 && { arrivals: [rider("fast", "on", 30, 9)] }),
    ...(i > 5 && { lateral_targets: Object.entries(offsets).map(([agent_id, offset_m]) => ({ agent_id, offset_m })) }) }));
  return { manifest: { schema_version: "0.1", scenario_id: "abreast-turn", site_id: "synthetic", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000,
    duration_ticks: 300, closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", external_flow: true, boundary_exchange: "synchronous-v1",
      motorcycle_lateral: "on", interaction: { version: "g32-v1", lateral: true } }, source: { dataset: "synthetic", recording_id: "abreast-turn" } },
  map, actions };
}

// Ticks on which the two are less than 2 m apart while either is past the stop line.
function beside(closedLoop) {
  return runScene(scene(), { closedLoop }).frames.filter(frame => {
    const [a, b] = ["slow", "fast"].map(id => frame.observation.agents.find(agent => agent.id === id));
    return a && b && Math.max(a.position_m[0], b.position_m[0]) > 0 && Math.hypot(a.position_m[0] - b.position_m[0], a.position_m[1] - b.position_m[1]) < 2;
  }).length;
}

test("without the switch one passes the other side by side in the junction, with it it follows", { skip: !cli }, () => {
  assert.ok(beside({}) > 0, "the scene has them side by side");
  assert.equal(beside({ abreast_turn: { clearance_m: 0.5 } }), 0);
});

// The vehicle that is first over the stop line.
function first(closedLoop) {
  for (const frame of runScene(scene(), { closedLoop }).frames) {
    const over = frame.observation.agents.find(agent => ["slow", "fast"].includes(agent.id) && agent.position_m[0] > 0);
    if (over) return over.id;
  }
  return null;
}

// turning-yields-to-straight-v1 (a switch, not signed off): where one of the two goes straight on, the turning one gives way, ahead or not
// (art. 102 para. 1 item 7). "slow" turns left and reaches the line first; "fast" goes straight.
test("as a second model the turning one waits for the one going straight, though it is ahead", { skip: !cli }, () => {
  const model = { abreast_turn: { clearance_m: 0.5, model: "turning-yields-to-straight-v1" } };
  assert.equal(first({ abreast_turn: { clearance_m: 0.5 } }), "slow", "the switch alone holds the one behind");
  assert.equal(first(model), "fast");
  assert.equal(beside(model), 0);
});

// The same two as cars at 22 m/s, one directly behind the other in the middle of a long lane: nothing passes, so the one ahead owes
// nobody anything.
function queue() {
  const whole = scene();
  whole.map = structuredClone(whole.map);
  whole.map.lanes[0].centerline_m = [[-300, 0, 0], [0, 0, 0]];
  const front = { slow: 150, fast: 150 - 4.5 - 32 + 11 };  // "fast" comes in five ticks later, 32 m behind
  whole.actions = whole.actions.map(({ lateral_targets, arrivals, ...action }) => ({ ...action,
    ...(arrivals && { arrivals: arrivals.map(row => ({ ...row, type: "car", entry_front_s_m: front[row.id], desired_mps: 22, entry_speed_mps: 22 })) }) }));
  return whole;
}

const crossed = closedLoop => runScene(queue(), { closedLoop }).frames.find(frame =>
  frame.observation.agents.some(agent => agent.id === "slow" && agent.position_m[0] > 0))?.observation.tick;

test("a turning car does not wait for one going straight that is in line behind it", { skip: !cli }, () => {
  assert.ok(crossed({}) > 0);
  assert.equal(crossed({ abreast_turn: { clearance_m: 0.5, model: "turning-yields-to-straight-v1" } }), crossed({}));
});

// A scene of its own vehicles, each in from `tick` at `front` metres of the lane and held at its lateral offset.
function mixed(vehicles) {
  const whole = scene();
  whole.actions = whole.actions.map(({ target_tick }, i) => ({ target_tick,
    ...(vehicles.some(v => v.tick === i) && { arrivals: vehicles.filter(v => v.tick === i).map(v => ({ id: v.id, type: v.type, start_lane_id: "in",
      end_lane_id: v.to, route_lane_ids: ["in", v.to], entry_front_s_m: v.front, desired_mps: v.speed, entry_speed_mps: v.start ?? v.speed })) }),
    ...(vehicles.some(v => v.tick < i) && { lateral_targets: vehicles.filter(v => v.tick < i).map(v => ({ agent_id: v.id, offset_m: v.offset })) }) }));
  return whole;
}

// The tick on which each one's centre is first past the stop line.
function over(vehicles, closedLoop) {
  const ticks = {};
  for (const { observation } of runScene(mixed(vehicles), { closedLoop }).frames) {
    for (const agent of observation.agents) if (agent.position_m[0] > 0) ticks[agent.id] ??= observation.tick;
  }
  return ticks;
}

const on = { abreast_turn: { clearance_m: 0.5 } };

test("one in line behind another is not held: it crosses when it would without the switch", { skip: !cli }, () => {
  const car = (id, front) => ({ id, type: "car", to: "left", front, speed: 9, start: 0, offset: 0, tick: 0 });
  const inLine = [car("a", 70), car("b", 62)];
  assert.ok(over(inLine, {}).b > 0);
  assert.deepEqual(over(inLine, on), over(inLine, {}));
});

// behind-yields-swept-v1 (signed off 2026-12-26 for Taipei, Hsinchu and A05): the same rule, worked out on the bodies and the places they come to. A lane of 3.25 m
// whose light turns green at 12 s, 20 m straight on or 10 m straight and a quarter circle of 10 m to the right. A car waits at the line,
// a rider beside its nose, 1.46 m to its left once they ride, and five more riders come up behind.
const corner = (straight, radius) => {
  const bend = Array.from({ length: 13 }, (_, i) => [straight + radius * Math.sin(i * Math.PI / 24), radius * Math.cos(i * Math.PI / 24) - radius, 0].map(v => Math.round(v * 1e6) / 1e6)), x = straight + radius;
  return { topology_version: "connected-3d-v1",
    lanes: [lane("in", [[-60, 0, 0], [0, 0, 0]], ["out", "ahead"]), lane("ahead", [[20, 0, 0], [80, 0, 0]]), lane("out", [[x, -radius, 0], [x, -70, 0]]),
      lane("beside", [[-60, 3.25, 0], [0, 3.25, 0]], ["past"]), lane("past", [[20, 3.25, 0], [80, 3.25, 0]]),
      lane("over", [[-60, 40, 0], [0, 40, 0]], ["gone"]), lane("gone", [[20, 40, 0], [80, 40, 0]])],
    movements: [{ id: "right", incoming_lane_id: "in", outgoing_lane_id: "out", path_m: [...(straight ? [[0, 0, 0]] : []), ...bend], curve_min_radius_m: radius, conflict_movement_ids: ["across"] },
      { id: "across", incoming_lane_id: "over", outgoing_lane_id: "gone", path_m: [[0, 40, 0], [20, 40, 0]], conflict_movement_ids: ["right"] },
      { id: "straight", incoming_lane_id: "in", outgoing_lane_id: "ahead", path_m: [[0, 0, 0], [20, 0, 0]] },
      { id: "on", incoming_lane_id: "beside", outgoing_lane_id: "past", path_m: [[0, 3.25, 0], [20, 3.25, 0]] }],
    stop_lines: [{ id: "stop", lane_id: "in", line_m: [[0, -1.6, 0], [0, 1.6, 0]] }, { id: "stop-over", lane_id: "over", line_m: [[0, 38.4, 0], [0, 41.6, 0]] }],
    signal_groups: [{ id: "light", movement_ids: ["right", "straight"], stop_line_ids: ["stop"] }, { id: "over", movement_ids: ["across"], stop_line_ids: ["stop-over"] }] };
};

// What becomes of the car (bound for `carTo`, wanting `speed`) and the riders (for `riderTo`): the ticks each is over the line and in its
// exit lane, and the first contact.
function green(carTo, riderTo, speed, closedLoop, { straight = 10, radius = 10, more = [] } = {}) {
  const enters = (id, type, to, tick, front, entry, desired) => ({ id, type, tick, start_lane_id: "in", end_lane_id: to, route_lane_ids: ["in", to],
    entry_front_s_m: front, entry_speed_mps: entry, desired_mps: desired });
  const light = (state, tick, until_tick, signal_group_id = "light") => ({ signal_group_id, state, tick, until_tick, source: "synthetic" });
  const { frames, events } = runScene({ manifest: { schema_version: "0.1", scenario_id: "abreast-green", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
    step_ns: 100_000_000, duration_ticks: 500, closed_loop: { model: "lane-following-v1", demand: "arrivals.json", signals: "signals.json" },
    source: { dataset: "synthetic", recording_id: "abreast-green" } }, map: corner(straight, radius), signals: [light("red", 0, 120), light("green", 120, 501), light("green", 0, 501, "over")],
  arrivals: [enters("car", "car", carTo, 1, 58.5, 0, speed), ...Array.from({ length: 6 }, (_, i) => enters(`r${i}`, "motorcycle", riderTo, 1 + 25 * i, 20, 5, 9)), ...more] }, { closedLoop });
  const over = {}, through = {};
  for (const { observation } of frames) for (const agent of observation.agents) {
    if (agent.position_m[0] > 0) over[agent.id] ??= observation.tick;
    if (["out", "ahead"].includes(agent.lane_id)) through[agent.id] ??= observation.tick;
  }
  return { over, through, contact: events.find(event => event.type === "contact")?.agent_ids.join(" ") };
}
const swept = { abreast_turn: { clearance_m: 0.15, model: "behind-yields-swept-v1" } };

test("worked out on the bodies: beside each other round one bend, or across, they do not touch, and all get through", { skip: !cli }, () => {
  for (const [carTo, riderTo] of [["out", "out"], ["ahead", "out"]]) {
    assert.equal(green(carTo, riderTo, 4, {}).contact, "car r0", "without the switch the car and the rider touch");
    for (const speed of [3.6, 4, 5, 8]) {
      const { contact, through } = green(carTo, riderTo, speed, swept);
      assert.equal(contact, undefined, `${carTo} ${riderTo} ${speed}`);
      assert.equal(Object.keys(through).length, 7, `${carTo} ${riderTo} ${speed}`);
    }
  }
});

// Taoyuan, A05: the car first at the line stood through 7 s of green while six riders went by one after another.
test("worked out on the bodies: the car at the line is not held for one rider after another, nor for those whose ways only part", { skip: !cli }, () => {
  for (const [carTo, riderTo] of [["out", "ahead"], ["out", "out"], ["ahead", "out"]]) {
    const off = green(carTo, riderTo, 8, {}).over.car;
    assert.ok(green(carTo, riderTo, 8, on).over.car > off + 30, "the plain rule keeps it standing");
    assert.equal(green(carTo, riderTo, 8, swept).over.car, off);
  }
});

// Taoyuan, A05: a rider at the line waits for those coming the other way; the car beside him goes straight on. Held for him it lost the
// whole light, and the queue behind it did not make that up again. Here someone creeps over a place the turning riders have to leave free.
test("worked out on the bodies: nobody waits for one who cannot go yet", { skip: !cli }, () => {
  const creeps = { id: "creeps", type: "car", tick: 1, start_lane_id: "over", end_lane_id: "gone", route_lane_ids: ["over", "gone"], entry_front_s_m: 59.9,
    entry_speed_mps: 0.2, desired_mps: 0.2 };
  const off = green("ahead", "out", 8, {}, { straight: 0, more: [creeps] });
  assert.equal(off.over.r0, undefined, "the rider is kept waiting");
  const held = green("ahead", "out", 8, swept, { straight: 0, more: [creeps] });
  assert.ok(off.through.car > 0);
  assert.ok(held.through.car <= off.through.car + 1, `${held.through.car}`); // a step: what he stands for is known the step after the green
  assert.equal(held.contact, undefined);
});

// Hsinchu, the right turn from 383770575: a rider waits beside the car as he should, 2 m short of the line, and its rear swings out over him.
test("worked out on the bodies: one still short of the line beside a car that turns keeps clear of its rear", { skip: !cli }, () => {
  for (const speed of [2.5, 4, 8]) assert.equal(green("out", "ahead", speed, swept, { straight: 0, radius: 6 }).contact, undefined, `${speed}`);
});
