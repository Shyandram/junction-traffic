import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { nativeCore } from "../physics/native-core.js";
import { compileCorridorControls } from "./corridor-controls.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { compileMovementClearance } from "./corridor-movement-clearance.mjs";
import { cannotStopEvents } from "./corridor-overrun.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { compileRoutes } from "./route-geometry.mjs";

function scenario({ followers = true, exitLength = 40, cross = true, credit = false } = {}) {
  const lane = (id, start, end, successors = []) => ({ id, centerline_m: [start, end], width_m: 3.4, allowed_types: ["car", "bus"], successors });
  const result = {
    manifest: { schema_version: "0.1", scenario_id: "queue-discharge", site_id: "test", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 400, closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [
      lane("west", [-50, 0, 0], [0, 0, 0], ["east"]), lane("east", [40, 0, 0], [40 + exitLength, 0, 0]),
      lane("south", [20, -55, 0], [20, -15, 0], ["north"]), lane("north", [20, 15, 0], [20, 45, 0]),
    ], movements: [
      { id: "we", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[0, 0, 0], [40, 0, 0]],
        conflict_movement_ids: ["sn"], allow_concurrent_followers: followers,
        ...(credit && { credit_committed_exit_occupancy: true }) },
      { id: "sn", incoming_lane_id: "south", outgoing_lane_id: "north", path_m: [[20, -15, 0], [20, 15, 0]] },
    ], stop_lines: [
      { id: "west-line", lane_id: "west", line_m: [[0, -1.6, 0], [0, 1.6, 0]] },
      { id: "south-line", lane_id: "south", line_m: [[18.4, -15, 0], [21.6, -15, 0]] },
    ], signal_groups: [
      { id: "main", movement_ids: ["we"], stop_line_ids: ["west-line"] },
      { id: "cross", movement_ids: ["sn"], stop_line_ids: ["south-line"] },
    ] },
    signalIntervals: [
      { signal_group_id: "main", tick: 0, until_tick: 401, state: "green", source: "test" },
      { signal_group_id: "cross", tick: 30, until_tick: 401, state: "green", source: "test" },
    ],
    arrivals: [45, 34, 23].map((s, i) => ({ id: `main-${i}`, tick: 1, type: "car", start_lane_id: "west", end_lane_id: "east",
      entry_front_s_m: s, entry_speed_mps: 8, desired_mps: 8 })),
  };
  if (cross) result.arrivals.push({ id: "cross-0", tick: 1, type: "car", start_lane_id: "south", end_lane_id: "north",
    entry_front_s_m: 29, entry_speed_mps: 8, desired_mps: 8 });
  return result;
}

function run(input) {
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeMovements: true, sweptActor: agent => agent.movement_id !== undefined });
  world.reset(input);
  const passes = new Map(), frames = new Map(), brakes = [];
  let frame;
  do {
    frame = world.step();
    const { observation, events } = frame;
    audit.step(observation.agents);
    frames.set(observation.tick, observation.agents);
    for (const event of events) {
      if (event.type === "signal_pass") passes.set(event.agent_id, event.tick);
      if (cannotStopEvents([event]).length) brakes.push(event); // R28: safety_brake (pre-g27) or a typed overrun (off)
    }
  } while (!frame.done);
  return { passes, frames, brakes, audit: audit.result() };
}

// T2 (G27 1b Task 7): the baseline without the credit pins `safety_brake` with the reason downstream_queue under "pre-g27"; the "(g27-1b)" twin pins the
// downstream_queue_overrun (a rule class, onset model, no collision) that replaces it. The credit case asserts none of either in both.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`a moving outlet leader keeps its storage credit as its rear clears the junction${suffix}`, () => {
  const input = scenario({ cross: false, credit: true, exitLength: 87.36 });
  input.manifest.closed_loop.behaviour_legacy = legacy;
  input.manifest.closed_loop.following = "leader-braking-v1";
  const [west, east] = input.map.lanes;
  west.centerline_m[0][0] = -68.71;
  east.centerline_m = [[8.29, 0, 0], [95.65, 0, 0]];
  input.map.movements[0].path_m[1][0] = 8.29;
  input.arrivals = Array.from({ length: 5 }, (_, index) => ({
    id: `main-${index}`, tick: 1 + index * 2, type: "car", start_lane_id: "west", end_lane_id: "east",
    entry_front_s_m: 50 - index * 8, entry_speed_mps: 0, desired_mps: 12,
  }));
  const baseline = run(input);
  assert(baseline.brakes.some(event => event.reason === "downstream_queue"));
  assert.deepEqual([...new Set(baseline.brakes.map(event => event.type))], [legacy === "pre-g27" ? "safety_brake" : "downstream_queue_overrun"]);
  if (legacy === "off") assert.ok(baseline.brakes.every(event => event.physical === false && event.counts_as_collision === false && event.onset === "model"));
  input.map.movements[0].credit_recent_exit_occupancy = true;
  for (const greenTick of [0, 60, 120]) {
    input.signalIntervals[0].tick = greenTick;
    const candidate = run(input);
    assert.equal(candidate.passes.size, 5);
    assert.equal(candidate.brakes.length, 0, JSON.stringify(candidate.brakes));
    assert.equal(candidate.audit.swept_actors.overlapping_intervals, 0);
  }
  if (nativeCore) {
    const reference = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { CorridorWorld } from ${JSON.stringify(new URL("./corridor-world.mjs", import.meta.url).href)};
      const world = new CorridorWorld(), trace = [];
      world.reset(${JSON.stringify(input)});
      while (trace.length < ${input.manifest.duration_ticks}) trace.push(world.step().events);
      console.log(JSON.stringify(trace.flat().filter(event => event.type === "signal_pass" || event.type === "safety_brake")));
    `], { encoding: "utf8", env: { ...process.env, JUNCTION_NATIVE_CORE: "" } });
    assert.equal(reference.status, 0, reference.stderr);
    const candidate = run(input);
    assert.deepEqual(JSON.parse(reference.stdout).map(event => [event.type, event.agent_id, event.tick]),
      [...candidate.passes].map(([id, tick]) => ["signal_pass", id, tick]));
  }
});

test("a long connector can discharge successive vehicles while holding the conflicting green until the last rear clears", () => {
  const serial = run(scenario({ followers: false }));
  const serialSecond = serial.passes.get("main-1");
  const serialLead = serial.frames.get(serialSecond).find(agent => agent.id === "main-0");
  assert(!serialLead || serialLead.position_m[0] >= 42.25);
  const discharge = run(scenario());
  const second = discharge.passes.get("main-1"), competitor = discharge.passes.get("cross-0");
  const lead = discharge.frames.get(second).find(agent => agent.id === "main-0");
  assert.equal(lead.movement_id, "we");
  assert(second < serialSecond);
  assert.equal(discharge.passes.size, 4);
  for (const agent of discharge.frames.get(competitor - 1).filter(agent => agent.id.startsWith("main"))) {
    assert(agent.lane_id === "west" || agent.position_m[0] - agent.length_m / 2 >= 40 - 1e-8, agent.id);
  }
  assert.equal(discharge.audit.swept_actors.overlapping_intervals, 0);
  assert.equal(discharge.audit.swept_actors.inconclusive_intervals, 0);
});

test("a competing signal can release earlier after all connector owners clear the geometric crossing", () => {
  const input = scenario();
  const full = run(input);
  input.map.geometric_movement_clearance = true;
  const localized = run(input);
  const crossing = localized.passes.get("cross-0");
  assert(crossing < full.passes.get("cross-0"));
  const mains = localized.frames.get(crossing - 1).filter(agent => agent.id.startsWith("main"));
  assert(mains.some(agent => agent.movement_id === "we"));
  assert(mains.every(agent => agent.lane_id === "west" || agent.position_m[0] > 20 + Math.hypot(12, 2.5)));
  assert.equal(localized.passes.size, 4);
  assert.equal(localized.audit.swept_actors.overlapping_intervals, 0);
  assert.equal(localized.audit.swept_actors.inconclusive_intervals, 0);
});

test("geometric clearance keeps protection for a projected physics body without route progress", () => {
  const input = scenario();
  input.map.geometric_movement_clearance = true;
  input.arrivals = input.arrivals.filter(row => row.id !== "main-1" && row.id !== "main-2");
  input.signalIntervals[1].tick = 72;
  Object.assign(input.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const world = new CorridorWorld();
  world.reset(input);
  let frame, pass;
  for (let target_tick = 1; target_tick <= 180; target_tick++) {
    const action = { target_tick };
    if (target_tick === 55) {
      const lead = frame.observation.agents.find(agent => agent.id === "main-0");
      assert.equal(lead.movement_id, "we");
      assert(lead.position_m[0] > 32.5);
      action.physics = { disabled: [{ agent_id: lead.id, position_m: lead.position_m, yaw_rad: lead.yaw_rad }] };
    }
    if (target_tick === 100) action.physics = { cleared: ["main-0"] };
    frame = world.step(action);
    pass ??= frame.events.find(event => event.type === "signal_pass" && event.agent_id === "cross-0")?.tick;
  }
  assert(pass >= 100, `crossing passed at ${pass}`);
});

test("geometry that reapproaches downstream and lanes used for filtering keep whole-movement protection", () => {
  const input = scenario();
  input.map.geometric_movement_clearance = true;
  const profiles = new Map([["car", { length: 4.5, width: 1.85 }], ["bus", { length: 12, width: 2.5 }]]);
  const compile = () => {
    const { map, signalIntervals } = input;
    const route = compileRoutes(map);
    return compileMovementClearance(map, compileCorridorControls(map, signalIntervals), new Set(), route, profiles);
  };
  assert(compile().get("we").get("sn") > 32.2);
  const north = input.map.lanes.find(row => row.id === "north");
  north.centerline_m = [[20, 15, 0], [20, 30, 0], [55, 30, 0], [55, -20, 0]];
  assert.equal(compile(), null);
  north.centerline_m = [[20, 15, 0], [20, 45, 0]];
  north.filtering = { start_s_m: 5, end_s_m: 20 };
  assert.equal(compile(), null);
});

test("the outlet can release a second car only once downstream storage is free", () => {
  for (const [credit, recentCredit] of [[false, false], [true, false], [true, true]]) {
    const input = scenario({ exitLength: 7, cross: false, credit });
    if (recentCredit) input.map.movements[0].credit_recent_exit_occupancy = true;
    const result = run(input);
    const second = result.passes.get("main-1");
    assert(Number.isSafeInteger(second));
    assert.equal(result.passes.size, 3);
    const lead = result.frames.get(second - 1).find(agent => agent.id === "main-0");
    assert(!lead || lead.position_m[0] - lead.length_m / 2 >= 40 - 1e-8);
  }
});

test("receiving space charged to a straddling leader does not also obstruct a follower", t => {
  const batches = nativeCore && t.mock.method(nativeCore, "advanceCenteredRoadBatch");
  const sample = settings => {
    const input = scenario({ cross: false, ...settings });
    input.arrivals.length = 2;
    Object.assign(input.arrivals[1], { tick: 55, entry_front_s_m: 48 });
    return run(input);
  };
  const original = sample({}), credited = sample({ credit: true });
  const blocked = original.passes.get("main-1"), admitted = credited.passes.get("main-1");
  assert(admitted < blocked, `credited ${admitted}, original ${blocked}`);
  const front = credited.frames.get(admitted - 1).find(agent => agent.id === "main-0");
  assert(front.position_m[0] + front.length_m / 2 > 40 && front.position_m[0] - front.length_m / 2 < 40,
    `credited ${admitted}, original ${blocked}, lead center ${front.position_m[0]}`);
  assert.equal(credited.audit.swept_actors.overlapping_intervals, 0);
  if (batches) assert(batches.mock.callCount() > 0, "the protected same-approach traffic should use the native batch");
  t.diagnostic(`Follower entered at tick ${blocked} without occupancy credit and tick ${admitted} with credit`);
});

test("straddling credit retains both the physical gap to an outlet blockage and reserved vehicle lengths", () => {
  const input = scenario({ cross: false, credit: true });
  input.arrivals.length = 2;
  Object.assign(input.arrivals[1], { tick: 55, entry_front_s_m: 48 });
  input.map.roadside_stops = [{ id: "blocked-outlet", lane_id: "east", type: "car", s_m: 12, lateral_offset_m: 0,
    kind: "illegal-stop", clear_tick: 125 }];
  const result = run(input);
  assert(result.passes.get("main-0") < 125);
  assert(result.passes.get("main-1") >= 125);
  assert.equal(result.audit.swept_actors.overlapping_intervals, 0);
  input.map.movements[0].credit_recent_exit_occupancy = true;
  const handoff = run(input);
  assert(handoff.passes.get("main-1") >= 125);
  assert.equal(handoff.audit.swept_actors.overlapping_intervals, 0);
  delete input.map.movements[0].credit_recent_exit_occupancy;
  input.map.movements[0].allow_concurrent_followers = false;
  assert.throws(() => new CorridorWorld().reset(input), /credit requires concurrent followers/i);
});

test("a bus already committed to a short outlet consumes its own vehicle length and gap", () => {
  const input = scenario({ exitLength: 17, cross: false, credit: true });
  input.arrivals[0].type = "bus";
  input.arrivals[1].entry_front_s_m = 29;
  input.arrivals.length = 2;
  for (const recentCredit of [false, true]) {
    input.map.movements[0].credit_recent_exit_occupancy = recentCredit;
    const result = run(input);
    assert.equal(result.passes.size, 2);
    const second = result.passes.get("main-1");
    const bus = result.frames.get(second - 1).find(agent => agent.id === "main-0");
    assert(!bus || bus.position_m[0] - bus.length_m / 2 >= 40 - 1e-8);
  }
});

test("a merged exit requires an explicit conflict with every other incoming lane", () => {
  const input = scenario();
  input.map.movements[0].conflict_movement_ids = [];
  input.map.lanes.find(lane => lane.id === "south").successors = ["east"];
  Object.assign(input.map.movements[1], { outgoing_lane_id: "east", path_m: [[20, -15, 0], [40, 0, 0]] });
  input.arrivals.find(request => request.id === "cross-0").end_lane_id = "east";
  assert.throws(() => new CorridorWorld().reset(input), /protected approaches to a shared exit/i);
  input.map.movements[0].conflict_movement_ids = ["sn"];
  assert.doesNotThrow(() => new CorridorWorld().reset(input));
  const full = run(input);
  input.map.geometric_movement_clearance = true;
  assert.deepEqual(run(input).passes, full.passes);
});

test("a sharp dogleg cannot opt into protected following with longitudinal spacing", () => {
  const input = scenario();
  input.map.movements[0].path_m.splice(1, 0, [20, 9, 0]);
  assert.throws(() => new CorridorWorld().reset(input), /aligned approach, movement and exit/i);
});

test("a roadside stop in the receiving lane holds upstream traffic until clearance", () => {
  const input = scenario({ cross: false });
  input.map.roadside_stops = [{ id: "blocking-car", lane_id: "east", type: "car", s_m: 6, lateral_offset_m: 0,
    kind: "illegal-stop", clear_tick: 70 }];
  const result = run(input);
  assert.equal(result.passes.size, 3);
  assert(result.passes.get("main-0") >= 70, `first pass at ${result.passes.get("main-0")}`);
  assert(result.frames.get(69).some(agent => agent.id === "main-0" && agent.wait_reason === "downstream_queue"));
});

test("closing the outlet holds uncommitted followers while the admitted car clears", () => {
  const input = scenario();
  input.closures = [{ lane_id: "east", tick: 12, until_tick: 95 }];
  const result = run(input);
  assert.equal(result.passes.size, 4);
  assert(result.passes.get("main-0") < 12);
  assert(result.passes.get("main-1") > 95);
  assert(result.passes.get("main-2") > 95);
  const atCrossing = result.frames.get(result.passes.get("cross-0") - 1).find(agent => agent.id === "main-0");
  assert(!atCrossing || atCrossing.position_m[0] - atCrossing.length_m / 2 >= 40 - 1e-8);
  assert.equal(result.audit.swept_actors.overlapping_intervals, 0);
});

test("the competing green and in-flight receiving claims replay deterministically", () => {
  const input = scenario();
  const world = new CorridorWorld(), replay = new CorridorWorld();
  world.reset(input);
  replay.reset(JSON.parse(JSON.stringify(input)));
  let simultaneousClaims = false;
  let frame;
  do {
    frame = world.step();
    simultaneousClaims ||= frame.observation.agents.filter(agent => agent.movement_id === "we").length > 1;
    assert.deepEqual(replay.step(), frame);
  } while (!frame.done);
  assert(simultaneousClaims);
});
