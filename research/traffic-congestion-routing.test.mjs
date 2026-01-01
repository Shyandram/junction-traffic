import assert from "node:assert/strict";
import test from "node:test";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { compileCorridorControls } from "./corridor-controls.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

function junction(congestion, { step = 0.1, red = 26, departure = 3 } = {}) {
  const at = seconds => Math.round(seconds / step);
  const lane = (id, points, successors = []) => ({ id, centerline_m: points.map(point => [...point, 0]),
    successors, speed_limit_mps: 12, allowed_types: ["car"] });
  const destination = "out";
  const detourLength = 2 * Math.hypot(40, 35);
  const arrival = (id, tick, start, front, speed) => ({ id, type: "car", tick, start_lane_id: start, end_lane_id: destination,
    desired_mps: 12, entry_front_s_m: front, entry_speed_mps: speed });
  return {
    manifest: { schema_version: "0.1", scenario_id: "queued-fork", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: Math.round(step * 1e9), duration_ticks: at(85), closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", routing: "free-flow-time",
        signal_stop_setback_m: 20,
        ...(congestion && { congestion_routing: { update_interval_s: 1, minimum_saving_s: 1, cooldown_s: 4, queue_headway_s: 2 } }) } },
    map: { topology_version: "connected-3d-v1", lanes: [
      lane("approach", [[0, 0], [60, 0]], ["short", "detour"]), lane("short", [[60, 0], [140, 0]], [destination]),
      lane("detour", [[60, 0], [100, 35], [140, 0]], [destination]), lane(destination, [[146, 0], [210, 0]]),
    ], movements: ["short", "detour"].map(id => ({ id: `${id}-exit`, incoming_lane_id: id, outgoing_lane_id: destination,
      path_m: [[140, 0, 0], [146, 0, 0]] })),
    path_conflicts: [{ id: "convergence", paths: [[{ lane_id: "short", start_s_m: 66, end_s_m: 80 },
      { movement_id: "short-exit", start_s_m: 0, end_s_m: 6 }],
    [{ lane_id: "detour", start_s_m: detourLength - 14, end_s_m: detourLength },
      { movement_id: "detour-exit", start_s_m: 0, end_s_m: 6 }]] }],
    stop_lines: [{ id: "stop", lane_id: "short", line_m: [[140, -2, 0], [140, 2, 0]] }],
    signal_groups: [{ id: "signal", stop_line_ids: ["stop"], movement_ids: ["short-exit"] }] },
    signalIntervals: [...(red > 0 ? [{ signal_group_id: "signal", source: "synthetic", state: "red", tick: 0, until_tick: at(red) }] : []),
      { signal_group_id: "signal", source: "synthetic", state: "green", tick: at(red), until_tick: at(85) + 1 }],
    arrivals: [...Array.from({ length: 5 }, (_, index) => arrival(`queue-${index}`, at((index + 1) * 0.2), "short", 58 - 7 * index, 0)),
      arrival("early", at(departure), "approach", 12, 9), arrival("late", at(60), "approach", 12, 9)],
  };
}

function simulate(model) {
  const world = new CorridorWorld();
  world.reset(model);
  const events = [];
  const audit = createCorridorFootprintAudit({ includeSameSection: true, includeMovements: true, captureWitnesses: true });
  let frame;
  do {
    frame = world.step();
    events.push(...frame.events);
    audit.step(frame.observation.agents);
  } while (!frame.done);
  const footprint = audit.result();
  assert.equal(footprint.overlapping_frames, 0, JSON.stringify(footprint.first_overlap_by_lane_pair));
  return events;
}

test("congestion routing detours a queued branch and leaves the recovered route selected", () => {
  const baseline = simulate(junction(false));
  const model = junction(true);
  const result = simulate(model);
  const changes = result.filter(event => event.type === "route_changed");
  assert.deepEqual(changes.map(({ agent_id, reason, next_lane_id }) => [agent_id, reason, next_lane_id]), [["early", "congestion", "detour"]]);
  const finished = (events, id) => events.find(event => event.type === "despawn" && event.agent_id === id).tick;
  assert(finished(result, "early") < finished(baseline, "early"));
  assert.equal(finished(result, "late"), finished(baseline, "late"));
  assert.deepEqual(simulate(model), result);
});

test("arrival-time costs avoid a recovering queue but retain the detour for a long red", () => {
  const detours = model => simulate(model).filter(event => event.type === "route_changed" && event.agent_id === "early");
  const recovering = junction(true, { red: 6, departure: 8 });
  assert.equal(detours(recovering).length, 1);
  recovering.manifest.closed_loop.congestion_routing.delay_model = "scheduled-clearance";
  assert.equal(detours(recovering).length, 0);
  const blocked = junction(true, { red: 26, departure: 3 });
  blocked.manifest.closed_loop.congestion_routing.delay_model = "scheduled-clearance";
  assert.equal(detours(blocked)[0]?.next_lane_id, "detour");
});

test("scheduled discharge is used only when a protected green can serve the observed queue", () => {
  const model = junction(true);
  const delays = new Map([["short", 10]]);
  const controls = compileCorridorControls(model.map, model.signalIntervals);
  const traffic = controls.at(30);
  const forecast = (blocked = new Set(), overrides) => controls.forecastQueueClearances(delays, blocked, traffic, overrides, 30, 0.1);
  assert.equal(forecast().get("short"), 33);
  assert(!forecast(new Set(["short"])).has("short"));
  assert(!forecast(new Set(), new Map([["signal", { state: "red", source: "synthetic" }]])).has("short"));
  model.signalIntervals[1].until_tick = 280;
  const shortGreen = compileCorridorControls(model.map, model.signalIntervals);
  assert(!shortGreen.forecastQueueClearances(delays, new Set(), traffic, undefined, 30, 0.1).has("short"));
});

test("queue routing window matrix quantifies savings and recovery trade-offs", t => {
  function scored(events, step) {
    const completed = events.filter(event => event.type === "despawn" && event.reason === "route_completed");
    assert.equal(completed.length, 7);
    const ends = Object.fromEntries(completed.map(event => [event.agent_id, event.tick * step]));
    return { ends, routeChanges: events.filter(event => event.type === "route_changed"),
      truncations: events.filter(event => event.type === "safety_brake").length };
  }
  for (const step of [0.05, 0.1, 0.2]) for (const red of [0, 6, 12, 18, 26, 40]) for (const departure of [3, 8, 14, 23]) {
    const input = { step, red, departure };
    const baseline = scored(simulate(junction(false, input)), step);
    const candidate = scored(simulate(junction(true, input)), step);
    assert.equal(candidate.ends.late, baseline.ends.late);
    assert(candidate.routeChanges.every(event => event.agent_id === "early"));
    t.diagnostic(JSON.stringify({ ...input, saving_s: baseline.ends.early - candidate.ends.early,
      routeChanges: candidate.routeChanges, truncations: [baseline.truncations, candidate.truncations] }));
  }
});

test("exact flow checkpoint keeps a queue detour and its cooldown", () => {
  const model = junction(true);
  const { map, manifest } = model;
  delete manifest.closed_loop.signal_stop_setback_m;
  manifest.closed_loop.external_flow = true;
  map.stop_lines = [];
  map.signal_groups = [];
  map.movements = [];
  delete map.path_conflicts;
  map.lanes.at(-1).centerline_m[0][0] = 140;
  model.signalIntervals = [];
  model.arrivals = [];
  const stops = Array.from({ length: 5 }, (_, index) => ({ id: `slow-${index}`, type: "car", tick: 1,
    desired_mps: 12, start_lane_id: "short", end_lane_id: "out", route_lane_ids: ["short", "out"],
    position: 20 + index * 10, speed_mps: 0, wait_reason: "queue" }));
  const active = [...stops, { id: "probe", type: "car", tick: 1, desired_mps: 12, start_lane_id: "approach", end_lane_id: "out",
    route_lane_ids: ["approach", "short", "out"], position: 8, speed_mps: 2, wait_reason: null }];
  const first = new CorridorWorld();
  first.restoreExactFlow(model, { version: 1, tick: 10, active, pending: [], reserved_ids: active.map(row => row.id), closed_lane_ids: [] });
  assert(first.step().events.some(event => event.type === "route_changed" && event.agent_id === "probe"));
  const state = first.checkpointExactFlow();
  assert.equal(state.active.find(row => row.id === "probe").last_congestion_reroute_tick, 10);
  const second = new CorridorWorld();
  second.restoreExactFlow(model, state);
  for (let index = 0; index < 100; index++) assert.deepEqual(second.step(), first.step());
});

// C-PC1 (delegated ruling, 2026-12-02), "off": the restricted hysteresis of a lapsed path hold. In the cell (step 0.05, red 6, departure 3) `early` (detour) brakes for the convergence
// region while queue-2 waits on the short side; at t283 to t286 plan()'s hold lapses (queue-1 has left the exit, no side is preferred). A free step would then cost `early` its
// ability to stop before the region (s 92.3 on the detour, 4 m/s2), and its passage window still overlaps queue-2's, so it keeps a stopping constraint for that region until the
// windows separate: no path overrun, no contact, every vehicle completes. Before the ruling it accelerated (9.76 to 10.24 m/s), overran the region (model) and hit queue-2.
test("C-PC1: a lapsed path hold keeps a stoppable vehicle's stopping constraint until safe passage is confirmed (g27-1b)", async () => {
  const { canStopBefore } = await import("./corridor-longitudinal.mjs");
  const run = () => {
    const model = junction(true, { step: 0.05, red: 6, departure: 3 });
    model.manifest.closed_loop.behaviour_legacy = "off";
    const world = new CorridorWorld();
    world.reset(model);
    const rows = [];
    let frame;
    do {
      frame = world.step();
      const early = frame.observation.agents.find(agent => agent.id === "early");
      rows.push({ tick: frame.observation.tick, early: early && [early.lane_id ?? early.movement_id, early.s_m, Math.hypot(...early.velocity_mps), early.wait_reason],
        events: frame.events.filter(event => /_overrun$|^vehicle_contact$|^safety_brake$|^despawn$/.test(event.type)) });
    } while (!frame.done);
    return rows;
  };
  const rows = run();
  const events = rows.flatMap(row => row.events);
  assert.deepEqual(events.filter(event => /_overrun$|^vehicle_contact$|^safety_brake$/.test(event.type)), []);
  assert.equal(events.filter(event => event.type === "despawn" && event.reason === "route_completed").length, 7);
  const regionStart = 2 * Math.hypot(40, 35) - 14;
  for (const tick of [283, 284, 285, 286]) {
    const [lane, s, v] = rows.find(row => row.tick === tick).early;
    assert.equal(lane, "detour");
    assert.ok(canStopBefore(regionStart - s, v, 4, 0.05, 0, 1e-8), `t${tick}: early keeps its stoppability (s ${s}, v ${v})`);
  }
  if (process.env.JUNCTION_NATIVE_CORE) {
    const { spawnSync } = await import("node:child_process");
    const env = { ...process.env };
    delete env.JUNCTION_NATIVE_CORE;
    delete env.NODE_TEST_CONTEXT; // the child is its own test run (the JavaScript core), not a subtest of this one
    const child = spawnSync(process.execPath, ["--test-name-pattern=^C-PC1", "--test-reporter=tap", new URL(import.meta.url).pathname],
      { env: { ...env, C_PC1_DUMP: "1" }, encoding: "utf8", maxBuffer: 1 << 26 });
    const dumped = child.stdout.split("\n").map(line => /^(?:# )?C-PC1 (\[.*)$/.exec(line)?.[1]).find(Boolean);
    assert.ok(dumped, child.stderr);
    assert.deepEqual(JSON.parse(JSON.stringify(rows)), JSON.parse(dumped), "JS equals C++");
  }
  if (process.env.C_PC1_DUMP) console.log(`C-PC1 ${JSON.stringify(rows)}`);
});
