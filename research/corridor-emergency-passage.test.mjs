import assert from "node:assert/strict";
import test from "node:test";

import { advanceEmergencyOffset, compileEmergencyPassage, emergencySeamRoom, reserveEmergencySeam } from "./corridor-emergency-passage.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { compileRoutes, poseAt } from "./route-geometry.mjs";

function lane(id, y, { x = 0, z = 0, width = 3.5, direction = 1 } = {}) {
  return { id, width_m: width, successors: [], centerline_m: [[x, y, z], [x + 200 * direction, y, z]] };
}

function fixture({ lanes, mode = "same-lane", adjacent, start = 0, end = 200 }) {
  const map = { lanes, movements: [], emergency_passages: [{ id: "corridor", mode, responder_lane_id: "main",
    adjacent_lane_id: adjacent, source_s_m: [start, end] }] };
  const buildRoute = compileRoutes(map);
  const actor = (id, laneId, position, values = {}) => ({
    id, type: "car", route: buildRoute([laneId]), position, profile: { length: 4.5, width: 1.85, gap: 1.7, braking: 4, acceleration: 2.4 },
    speed: 2, cruise: 8, ...values,
  });
  return { map, buildRoute, actor };
}

function planFor(compiled, agents, driverIds, options = {}) {
  return compiled.plan(agents, { closed: new Set(), laneChangeOptions: () => [],
    signals: new Map([["response", { active: true, siren: true, lights: true }]]),
    readyByDriver: new Map(driverIds.map(id => [id, ["response"]])), ...options });
}

test("a wide single lane leaves a measured right-edge squeeze only for traffic facing an active warning", () => {
  const { actor, map, buildRoute } = fixture({ lanes: [lane("main", 0, { width: 4.6 }), lane("upper", 0, { z: 6 })] });
  const compiled = compileEmergencyPassage(map, buildRoute);
  const agents = [
    actor("response", "main", 30), actor("lead", "main", 43), actor("following", "main", 21),
    actor("unready", "main", 54), actor("upper", "upper", 44),
  ];
  const plan = planFor(compiled, agents, ["lead", "following", "upper"]);
  assert.deepEqual([...plan.keys()].sort(), ["lead", "response"]);
  assert.equal(plan.get("lead").action, "pull_right");
  assert.ok(Math.abs(plan.get("lead").target_offset_m + 1.275) < 1e-8);
  assert.equal(plan.get("response").action, "pass_same_lane");
  assert.ok(Math.abs(plan.get("response").target_offset_m - 1.275) < 1e-8);
  assert.equal(planFor(compiled, agents, ["lead"], { signals: new Map() }).size, 0);
});

test("a narrow lane keeps a responder on center rather than planning an unfit squeeze", () => {
  const { actor, map, buildRoute } = fixture({ lanes: [lane("main", 0)] });
  const compiled = compileEmergencyPassage(map, buildRoute);
  const plan = planFor(compiled, [actor("response", "main", 30), actor("lead", "main", 40)], ["lead"]);
  assert.equal(plan.get("response")?.target_offset_m ?? 0, 0);
  assert.ok(plan.get("lead").target_offset_m < 0);
});

test("an aligned adjacent lane opens a gap and only its in-window policy transfer is requested", () => {
  const { actor, map, buildRoute } = fixture({ lanes: [lane("main", 0), lane("side", -3.5, { x: 10 })],
    adjacent: "side", start: 15, end: 190 });
  const compiled = compileEmergencyPassage(map, buildRoute);
  const agents = [
    actor("response", "main", 30), actor("lead", "main", 43),
    actor("adjacent", "side", 29), actor("behind", "side", 14),
  ];
  const laneChangeOptions = () => [
    { zone_id: "other-lane", target_lane_id: "other", source_s_m: [30, 65] },
    { zone_id: "later", target_lane_id: "side", source_s_m: [70, 100] },
    { zone_id: "open", target_lane_id: "side", source_s_m: [20, 100] },
  ];
  const plan = planFor(compiled, agents, ["lead", "adjacent", "behind"], { laneChangeOptions });
  assert.deepEqual(plan.get("lead").lane_change_zone_ids, ["open"]);
  assert.equal(plan.get("adjacent").action, "open_gap");
  assert.equal(plan.get("adjacent").target_offset_m, 0);
  assert.ok(plan.get("adjacent").speed_limit_mps < 8);
  assert.equal(plan.has("behind"), false);
  const closedPlan = planFor(compiled, agents, ["lead", "adjacent"], { closed: new Set(["side"]), laneChangeOptions });
  assert.deepEqual(closedPlan.get("lead").lane_change_zone_ids, []);
  assert.equal(closedPlan.has("adjacent"), false);
});

test("a lane-line passage sends both queues toward their outside edges and pairs local station coordinates", () => {
  const { actor, map, buildRoute } = fixture({ lanes: [lane("main", 0), lane("side", -3.5, { x: 10 })],
    mode: "lane-line", adjacent: "side", start: 15, end: 190 });
  const compiled = compileEmergencyPassage(map, buildRoute);
  const agents = [actor("response", "main", 30), actor("left-queue", "main", 41), actor("right-queue", "side", 28),
    actor("behind", "side", 10), actor("near-end", "side", 178)];
  const plan = planFor(compiled, agents, ["left-queue", "right-queue", "behind", "near-end"]);
  assert.deepEqual([...compiled.managedLanes].sort(), ["main", "side"]);
  assert.equal(plan.get("response").action, "pass_lane_line");
  assert.equal(plan.get("response").target_offset_m, -1.75);
  assert.equal(plan.get("response").seam.segment, buildRoute(["side"]).parts[0].segment);
  assert.equal(plan.get("response").seam.station_shift_m, -10);
  assert.equal(plan.get("response").seam.lateral_shift_m, 3.5);
  assert.equal(plan.get("left-queue").action, "open_lane_line");
  assert.ok(plan.get("left-queue").target_offset_m > 0);
  assert.ok(plan.get("right-queue").target_offset_m < 0);
  assert.equal(plan.get("right-queue").lane_end_s_m, 180);
  assert.equal(plan.has("behind"), false);
  assert.equal(plan.has("near-end"), false);
  assert.equal(planFor(compiled, agents, ["left-queue"], { closed: new Set(["side"]) }).size, 0);
});

test("a lane-line passage cannot join opposing lanes, separated roadways or a different deck", () => {
  for (const invalid of [lane("side", -3.5, { z: 6 }), lane("side", -3.5, { x: 200, direction: -1 }), lane("side", -5)]) {
    const { map, buildRoute } = fixture({ lanes: [lane("main", 0), invalid], mode: "lane-line", adjacent: "side" });
    assert.throws(() => compileEmergencyPassage(map, buildRoute), /aligned same-level adjacent/);
  }
});

test("a lane-line passage rejects crosswalks and stop lines in either managed lane", () => {
  const { map, buildRoute } = fixture({ lanes: [lane("main", 0), lane("side", 3.5)], mode: "lane-line", adjacent: "side",
    start: 15, end: 180 });
  const crossing = { id: "side-walk", path_m: [[40, 2.05, 0], [40, 5.25, 0]], conflict_movement_ids: [] };
  assert.throws(() => compileEmergencyPassage({ ...map, crosswalks: [crossing] }, buildRoute), /crosswalk side-walk/i);
  const enclosing = { id: "wide-walk", path_m: [[0, 10, 0], [200, 10, 0]], conflict_movement_ids: [],
    polygon_m: [[0, -5, 0], [200, -5, 0], [200, 10, 0], [0, 10, 0]] };
  assert.throws(() => compileEmergencyPassage({ ...map, crosswalks: [enclosing] }, buildRoute), /crosswalk wide-walk/i);
  assert.throws(() => compileEmergencyPassage({ ...map,
    stop_lines: [{ id: "main-stop", line_m: [[150, -1, 0], [150, 1, 0]] }] }, buildRoute), /stop line main-stop/i);
});

test("an unmodeled same-level lane band or connector cannot cut into a lane-line passage", () => {
  const { map, buildRoute } = fixture({ lanes: [lane("main", 0), lane("side", 3.5), lane("encroaching", 6)],
    mode: "lane-line", adjacent: "side", start: 15, end: 180 });
  assert.throws(() => compileEmergencyPassage(map, buildRoute), /lane encroaching/i);
  const before = { id: "before", width_m: 3.5, successors: ["after"], centerline_m: [[80, -15, 0], [80, -7, 0]] };
  const after = { id: "after", width_m: 3.5, successors: [], centerline_m: [[80, 9, 0], [80, 19, 0]] };
  const linked = { ...map, lanes: [map.lanes[0], map.lanes[1], before, after], movements: [
    { id: "across", incoming_lane_id: "before", outgoing_lane_id: "after", path_m: [[80, -7, 0], [80, 9, 0]] },
  ] };
  assert.throws(() => compileEmergencyPassage(linked, compileRoutes(linked)), /connector across/i);
});

test("inner lane-line passage allows a touching outer lane and overpasses through its projected strip", () => {
  const upper = { id: "overpass", width_m: 3.5, successors: [], centerline_m: [[80, -15, 6], [80, 19, 6]] };
  const { map, buildRoute } = fixture({ lanes: [lane("main", 0), lane("side", 3.5), lane("outer", 7), upper],
    mode: "lane-line", adjacent: "side", start: 15, end: 180 });
  const crosswalks = [{ id: "upper-walk", path_m: [[92, -2, 6], [92, 6, 6]], conflict_movement_ids: [] }];
  const stop_lines = [{ id: "beyond", line_m: [[190, -1, 0], [190, 1, 0]] }];
  assert.ok(compileEmergencyPassage({ ...map, crosswalks, stop_lines }, buildRoute));
});

test("an unmanaged part of the same lane may not loop back into the passage", () => {
  const folding = { ...lane("main", 0), centerline_m: [[0, 0, 0], [110, 0, 0], [110, 2.3, 0], [0, 2.3, 0]] };
  const { map, buildRoute } = fixture({ lanes: [folding], start: 15, end: 90 });
  assert.throws(() => compileEmergencyPassage(map, buildRoute), /lane main outside its managed interval/i);
});

test("a bounded curve compiles a single-lane rescue passage and rejects intersecting walkers at the same height", () => {
  const centerline_m = Array.from({ length: 31 }, (_, index) => [
    250 * Math.sin(index / 50), 250 * (1 - Math.cos(index / 50)), 0,
  ]);
  const main = { ...lane("main", 0, { width: 5.1 }), centerline_m };
  const { map, buildRoute, actor } = fixture({ lanes: [main], start: 0, end: 140 });
  const compiled = compileEmergencyPassage(map, buildRoute);
  const plan = planFor(compiled, [actor("response", "main", 31), actor("lead", "main", 47)], ["lead"]);
  assert.equal(plan.get("response").action, "pass_same_lane");
  assert.equal(plan.get("lead").action, "pull_right");
  assert(plan.get("lead").target_offset_m > -(main.width_m / 2 - 0.925));
  const curve = plan.get("lead").curve, route = buildRoute(["main"]);
  const knot = route.parts[0].segment.spans[10].end;
  const shifted = s => {
    const pose = poseAt(route, s, 1);
    curve.shift(pose, -1.3, 0);
    return pose;
  };
  const a = shifted(knot - 1e-6), b = shifted(knot + 1e-6);
  assert(Math.hypot(...b.position_m.map((value, axis) => value - a.position_m[axis])) < 2.1e-6);
  const near = shifted(knot + 0.000_010);
  assert(near.velocity_mps.every((speed, axis) => Math.abs(speed - (near.position_m[axis] - b.position_m[axis]) / 0.000_009) < 1e-7));
  const [x, y] = centerline_m[14];
  const crossing = z => [{ id: "walk", path_m: [[x, y - 9, z], [x, y + 9, z]], conflict_movement_ids: [] }];
  assert.throws(() => compileEmergencyPassage({ ...map, crosswalks: crossing(0) }, buildRoute), /crosswalk walk/i);
  assert(compileEmergencyPassage({ ...map, crosswalks: crossing(6) }, buildRoute));
});

test("a sharp unsmoothed bend remains outside the same-lane rescue envelope", () => {
  const { map, buildRoute } = fixture({ lanes: [{ ...lane("main", 0, { width: 5.1 }),
    centerline_m: [[0, 0, 0], [100, 0, 0], [140, 70, 0]] }], start: 0, end: 160 });
  assert.throws(() => compileEmergencyPassage(map, buildRoute), /curve|bend|heading/i);
});

test("a curved lane-line passage projects both swept edges through matched bend geometry", () => {
  const width = 3.8;
  const angle = 0.05;
  const radius = 95;
  const centerline = index => [radius * Math.sin(index * angle), radius * (1 - Math.cos(index * angle)), 0];
  const main = { ...lane("main", 0, { width }), centerline_m: Array.from({ length: 17 }, (_, index) => centerline(index)) };
  const side = { ...lane("side", 0, { width }), centerline_m: main.centerline_m.map(([x, y, z], index) => {
    const heading = (index === 0 ? 0.5 : index === 16 ? 15.5 : index) * angle;
    const offset = index === 0 || index === 16 ? width : width / Math.cos(angle / 2);
    return [x + offset * Math.sin(heading), y - offset * Math.cos(heading), z];
  }) };
  const { map, buildRoute, actor } = fixture({ lanes: [main, side], mode: "lane-line", adjacent: "side", start: 1, end: 72 });
  const compiled = compileEmergencyPassage(map, buildRoute, { pass_speed_mps: 5 });
  const responder = actor("response", "main", 31, { offset_m: -1.25 });
  const adjacentDriver = actor("lead", "side", 47);
  const proposal = planFor(compiled, [responder, adjacentDriver], ["lead"]).get("response");
  assert.equal(proposal.action, "pass_lane_line");
  assert.deepEqual([...compiled.curves.keys()], ["main", "side"]);
  const { seam } = proposal, segment = buildRoute(["side"]).parts[0].segment;
  assert.equal(seam.segment, segment);
  assert(Math.abs(seam.toSource(seam.toAdjacent(31)) - 31) < 1e-8);
  const route = buildRoute(["main"]), geometry = proposal.curve;
  const { radius: lengthBound, lateral: widthBound } = geometry.extent(responder.profile);
  const opposite = compiled.curves.get("side"), oppositeOrigin = side.centerline_m[0];
  const forward = route.parts[0].segment.spans[0].direction;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
  for (let s = 0; s <= route.length; s += 0.17) for (const offset of [-1.9, -0.9, 0, 0.9, 1.9]) {
    const pose = poseAt(route, s, 0);
    geometry.shift(pose, offset, 0);
    const heading = [Math.cos(pose.yaw_rad), Math.sin(pose.yaw_rad)], normal = [-heading[1], heading[0]];
    for (const x of [-2.25, 2.25]) for (const y of [-0.925, 0.925]) {
      const point = heading.map((value, axis) => pose.position_m[axis] + x * value + y * normal[axis]);
      const along = dot(point, forward);
      const reference = geometry.atProjection(along);
      const other = opposite.atProjection(along - dot(oppositeOrigin, forward));
      assert(Math.abs(geometry.stationAtProjection(along) - s) <= lengthBound + 1e-8);
      const lateral = dot(point.map((value, axis) => value - reference.point[axis]), reference.normal);
      assert(Math.abs(lateral - offset) <= widthBound + 1e-8);
      const transferred = dot(point.map((value, axis) => value - other.point[axis]), other.normal);
      const [min, max] = seam.lateralRange(offset - widthBound, offset + widthBound);
      assert(transferred >= min - 1e-8 && transferred <= max + 1e-8);
    }
  }
  const occupied = new Map();
  reserveEmergencySeam(occupied, proposal, responder, 31.5, -1.65);
  const shadow = occupied.get(segment)[0];
  const front = 31 + proposal.curve.extent(responder.profile).radius;
  const beforeBallast = occupied.get(segment).length;
  assert(shadow.curveEnvelope && shadow.from < seam.toAdjacent(31) && shadow.until > seam.toAdjacent(front));
  occupied.get(segment).push({ id: "blocked", from: seam.toAdjacent(front + 4), until: seam.toAdjacent(front + 7) });
  assert.equal(occupied.get(segment).length, beforeBallast + 1);
  assert(Math.abs(emergencySeamRoom(occupied, proposal, responder, -1.65, 30, 0.2) - 2.3) < 1e-8);
  const shifted = structuredClone(map);
  shifted.lanes[1].centerline_m[8][2] = 0.2;
  assert.throws(() => compileEmergencyPassage(shifted, compileRoutes(shifted)), /adjacent|aligned/i);
});

test("a physics object in the outside corner of a managed bend reserves road space", () => {
  const angle = 0.11;
  const map = { topology_version: "connected-3d-v1", lanes: [{ id: "main", width_m: 5.1, allowed_types: ["car"], successors: [],
    centerline_m: [[-30, 0, 0], [0, 0, 0], [90 * Math.cos(angle), 90 * Math.sin(angle), 0]] }],
  movements: [], signal_groups: [], stop_lines: [], emergency_passages: [{ id: "curve", mode: "same-lane", responder_lane_id: "main", source_s_m: [0, 110] }] };
  const world = new CorridorWorld();
  world.reset({ manifest: { schema_version: "0.1", scenario_id: "outside-corner", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
    step_ns: 100_000_000, duration_ticks: 60, closed_loop: { model: "lane-following-v1", external_flow: true, boundary_exchange: "synchronous-v1" } },
    map, arrivals: [], emergency_response: {} });
  const debris = { id: "debris", kind: "debris", physics_state: "settled",
    position_m: [0.08, -1.4, 0], yaw_rad: 0, length_m: 0.04, width_m: 0.04, height_m: 0.2 };
  const frame = world.step({ target_tick: 1, arrivals: [{ id: "car", type: "car", start_lane_id: "main", end_lane_id: "main",
    entry_front_s_m: 19, entry_speed_mps: 5, desired_mps: 5 }],
  physics: { objects: [debris, { ...debris, id: "upper", position_m: [0.08, -1.4, 8] }] } });
  assert.deepEqual(frame.observation.physics_objects.map(row => [row.id, row.blocked_lane_ids]), [["debris", ["main"]], ["upper", []]]);
  let observedWait = false;
  for (let target_tick = 2; target_tick < 45; target_tick++) {
    const step = world.step({ target_tick });
    observedWait ||= step.observation.agents.some(agent => agent.wait_reason === "road_object");
  }
  assert(observedWait);
  const resumed = world.step({ target_tick: 45, physics: { cleared_objects: ["debris"] } });
  assert(resumed.applied_actions.car.speed_mps > 0);
});

test("a same-level sidewalk path may not intrude into the lateral passage", () => {
  const { map, buildRoute } = fixture({ lanes: [lane("main", 0)], start: 15, end: 180 });
  const network = y => ({
    nodes: [{ id: "one", position_m: [40, y, 0] }, { id: "two", position_m: [70, y, 0] }],
    links: [{ id: "sidewalk", from_node_id: "one", to_node_id: "two" }],
  });
  assert.throws(() => compileEmergencyPassage({ ...map, pedestrian_network: network(1.8) }, buildRoute), /pedestrian link sidewalk/i);
  assert.ok(compileEmergencyPassage({ ...map, pedestrian_network: network(2.1) }, buildRoute));
});

test("the plan releases lateral targets before the body reaches the configured section end", () => {
  const { actor, map, buildRoute } = fixture({ lanes: [lane("main", 0, { width: 4.6 })], end: 100 });
  const compiled = compileEmergencyPassage(map, buildRoute);
  const nearingEnd = [actor("response", "main", 85), actor("lead", "main", 96, { offset_m: -1.2 })];
  assert.equal(planFor(compiled, nearingEnd, ["lead"]).has("lead"), false);
});

test("parked or lights-only response signals do not authorize lateral travel", () => {
  const { actor, map, buildRoute } = fixture({ lanes: [lane("main", 0), lane("side", -3.5)],
    mode: "lane-line", adjacent: "side" });
  const compiled = compileEmergencyPassage(map, buildRoute);
  const agents = [actor("response", "main", 30), actor("lead", "main", 45)];
  for (const snapshot of [{ active: false, siren: false, lights: false }, { active: true, siren: false, lights: true }]) {
    const signals = new Map([["response", snapshot]]);
    assert.equal(planFor(compiled, agents, ["lead"], { signals }).size, 0);
  }
});

test("same-lane recovery respects a vehicle already alongside", () => {
  const { actor, map, buildRoute } = fixture({ lanes: [lane("main", 0, { width: 4.6 })] });
  const compiled = compileEmergencyPassage(map, buildRoute);
  const response = actor("response", "main", 24);
  const lead = actor("lead", "main", 30, { offset_m: -1.275 });
  lead.emergencyLateral = planFor(compiled, [response, lead], ["lead"]).get("lead");
  const { segment } = lead.emergencyLateral;
  const occupied = new Map([[segment, [{ id: "passing-bike", from: 29, until: 31, min_lateral_m: -0.1, max_lateral_m: 0.6 }]]]);
  const settings = { occupied, dt: 0.5, lateral_speed_mps: 0.8, lateral_clearance_m: 0.2 };
  const blocked = advanceEmergencyOffset(lead, undefined, settings);
  assert.equal(blocked.offset, -1.275);
  assert.equal(blocked.boundaryRoom, 167.75);
  occupied.clear();
  const recovering = advanceEmergencyOffset(lead, undefined, settings);
  assert.ok(Math.abs(recovering.offset + 0.875) < 1e-8);
  assert.equal(recovering.state, lead.emergencyLateral);
  assert.equal(recovering.speedLimit, Infinity);
});

test("a responder cannot enter the seam next to occupied space, and reserves its swept edge on both lanes", () => {
  const { actor, map, buildRoute } = fixture({ lanes: [lane("main", 0), lane("side", -3.5, { x: 10 })],
    mode: "lane-line", adjacent: "side", start: 15, end: 190 });
  const compiled = compileEmergencyPassage(map, buildRoute);
  const response = actor("response", "main", 30, { offset_m: -0.8 });
  const proposal = planFor(compiled, [response], []).get("response");
  const { segment } = proposal.seam;
  const adjacent = { id: "side-vehicle", from: 18, until: 22, min_lateral_m: -0.175, max_lateral_m: 1.675 };
  const occupied = new Map([[segment, [adjacent]]]);
  const settings = { occupied, dt: 0.5, lateral_speed_mps: 0.8, lateral_clearance_m: 0.2 };
  assert.equal(advanceEmergencyOffset(response, proposal, settings).offset, -0.8);
  occupied.set(segment, [{ ...adjacent, from: 32, until: 36 }]);
  const decision = advanceEmergencyOffset(response, proposal, settings);
  assert.ok(Math.abs(decision.offset + 1.2) < 1e-8);
  assert.ok(Math.abs(emergencySeamRoom(occupied, decision.state, response, decision.offset, 30, 0.2) - 8.05) < 1e-8);
  reserveEmergencySeam(occupied, decision.state, response, 31, decision.offset);
  const shadow = occupied.get(segment).find(row => row.id === "response");
  assert.equal(shadow.from, 17.75);
  assert.equal(shadow.until, 23.25);
  assert.ok(Math.abs(shadow.min_lateral_m - 1.375) < 1e-8);
  assert.ok(Math.abs(shadow.max_lateral_m - 3.625) < 1e-8);
});

test("a terminal passage keeps side-by-side vehicles in place while neither can safely recenter", () => {
  const road = { ...lane("main", 0, { width: 4.6 }), centerline_m: [[0, 0, 0], [85, 0, 0]], allowed_types: ["car"] };
  const { map } = fixture({ lanes: [road], end: 85 });
  const world = new CorridorWorld();
  world.reset({
    manifest: { schema_version: "0.1", scenario_id: "terminal-emergency-passage", site_id: "synthetic",
      coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 340,
      closed_loop: { model: "lane-following-v1", external_flow: true, boundary_exchange: "synchronous-v1" } },
    map: { ...map, topology_version: "connected-3d-v1", stop_lines: [], signal_groups: [] },
    arrivals: [], emergency_response: {},
  });
  const arrival = (id, front, speed, extra) => ({ id, type: "car", start_lane_id: "main", end_lane_id: "main",
    entry_front_s_m: front, entry_speed_mps: speed, desired_mps: speed, ...extra });
  const setup = {
    arrivals: [arrival("lead", 22, 2.5), arrival("medic", 10, 7, { response_role: "ambulance" })],
    emergency_signals: [{ agent_id: "medic", active: true, siren: true, lights: true }],
  };
  let equalPace = false;
  let finalAgents;
  const exits = [];
  for (let tick = 1; tick <= 340; tick++) {
    const frame = world.step({ target_tick: tick, ...(tick === 1 && setup),
      ...(equalPace && { speed_caps: [{ agent_id: "medic", max_speed_mps: 2.5 }] }),
      ...(tick === 320 && { emergency_signals: [{ agent_id: "medic", active: false, siren: false, lights: false }] }) });
    finalAgents = frame.observation.agents;
    const lead = finalAgents.find(agent => agent.id === "lead");
    const medic = finalAgents.find(agent => agent.id === "medic");
    equalPace ||= Boolean(lead && medic && lead.s_m - medic.s_m < 2.5);
    if (lead && medic) assert(!footprintsOverlap(footprint(lead), footprint(medic)));
    exits.push(...frame.boundary.exited);
    if (!medic && exits.length) break;
  }
  assert(equalPace);
  assert.deepEqual(exits, []);
  assert.equal(finalAgents.length, 2);
  for (const agent of finalAgents) {
    assert.ok(Math.abs(agent.s_m + agent.length_m / 2 - 85) < 1e-6);
    assert.ok(Math.abs(agent.lateral_offset_m) > 0.5);
    assert.ok(Math.hypot(...agent.velocity_mps) < 1e-6);
  }
});

test("centered traffic stops reporting sideways velocity after an emergency recovery", () => {
  const road = { ...lane("main", 0, { width: 4.6 }), allowed_types: ["car"] };
  const { map } = fixture({ lanes: [road] });
  const world = new CorridorWorld();
  world.reset({
    manifest: { schema_version: "0.1", scenario_id: "emergency-recovery-velocity", site_id: "synthetic",
      coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 60,
      closed_loop: { model: "lane-following-v1", external_flow: true, boundary_exchange: "synchronous-v1" } },
    map: { ...map, topology_version: "connected-3d-v1", stop_lines: [], signal_groups: [] },
    arrivals: [], emergency_response: {},
  });
  const arrival = (id, front, speed, extra) => ({ id, type: "car", start_lane_id: "main", end_lane_id: "main",
    entry_front_s_m: front, entry_speed_mps: speed, desired_mps: speed, ...extra });
  const signal = active => ({ agent_id: "medic", active, siren: active, lights: active });
  let finalAgents;
  for (let tick = 1; tick <= 60; tick++) {
    const frame = world.step({ target_tick: tick,
      ...(tick === 1 && { arrivals: [arrival("lead", 65, 2.5), arrival("medic", 20, 7, { response_role: "ambulance" })],
        emergency_signals: [signal(true)] }),
      ...(tick === 30 && { emergency_signals: [signal(false)] }) });
    finalAgents = frame.observation.agents;
    if (tick === 29) assert(finalAgents.every(agent => Math.abs(agent.lateral_offset_m) > 1));
  }
  assert.equal(finalAgents.length, 2);
  for (const agent of finalAgents) {
    assert.equal(agent.position_m[1], 0);
    assert.equal(agent.velocity_mps[1], 0);
  }
});
