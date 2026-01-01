import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { createFilteringScenario } from "./corridor-filtering-experiment.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

function scenario({ width = 4.5, side = "right", filtering = true } = {}) {
  const lane = { id: "street", centerline_m: [[0, 0, 0], [120, 0, 0]], allowed_types: ["car", "motorcycle"],
    successors: ["exit"], ...(filtering ? { filtering: { width_m: width, side, start_s_m: 9, end_s_m: 77 } } : {}) };
  return {
    manifest: { schema_version: "0.1", scenario_id: "filter", site_id: "test", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 1100, closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [lane,
      { id: "exit", centerline_m: [[120, 0, 0], [150, 0, 0]], successors: [], allowed_types: ["car", "motorcycle"] }],
    movements: [], stop_lines: [], signal_groups: [] },
    arrivals: [
      { id: "slow-car", type: "car", tick: 1, start_lane_id: "street", end_lane_id: "exit", desired_mps: 1.7 },
      { id: "bike-a", type: "motorcycle", tick: 64, start_lane_id: "street", end_lane_id: "exit", desired_mps: 6 },
      { id: "bike-b", type: "motorcycle", tick: 100, start_lane_id: "street", end_lane_id: "exit", desired_mps: 6 },
    ],
  };
}

function execute(model) {
  const world = new CorridorWorld();
  world.reset(model);
  const events = [];
  let peakOffset = 0;
  let result;
  const latest = new Map();
  do {
    result = world.step();
    const agents = result.observation.agents.filter(agent => agent.valid);
    events.push(...result.events);
    for (const agent of agents) {
      const offset = agent.lateral_offset_m ?? 0;
      if (Math.abs(offset) > Math.abs(peakOffset)) peakOffset = offset;
      assert(Math.abs(offset - (latest.get(agent.id) ?? 0)) <= 0.08 + 1e-8);
      if (offset !== 0) {
        assert.equal(agent.lane_id, "street");
        assert(agent.position_m[0] + agent.length_m / 2 <= 77 + 1e-8);
      }
      latest.set(agent.id, offset);
    }
    for (const [index, first] of agents.entries()) {
      for (const second of agents.slice(index + 1)) {
        const along = Math.abs(first.position_m[0] - second.position_m[0]);
        const across = Math.abs(first.position_m[1] - second.position_m[1]);
        assert(along + 1e-8 >= (first.length_m + second.length_m) / 2 ||
          across + 1e-8 >= (first.width_m + second.width_m) / 2);
      }
    }
  } while (!result.done);
  return { events, peakOffset, remaining: result.observation.agents.length };
}

test("motorcycles can slowly pass a slower car and return to center before leaving the marked lane", () => {
  const run = execute(scenario());
  assert(run.peakOffset < -1.3);
  assert.equal(run.remaining, 0);
  const pass = run.events.find(event => event.type === "filter_pass");
  assert.equal(pass?.agent_id, "bike-a");
  assert.equal(pass.passed_agent_id, "slow-car");
  assert(run.events.some(event => event.type === "filter_end" && event.agent_id === "bike-a" && event.tick > pass.tick));
  const departure = run.events.filter(event => event.type === "despawn").map(event => event.agent_id);
  assert(departure.indexOf("bike-a") < departure.indexOf("slow-car"));
  assert.deepEqual(execute(scenario()), run);
});

test("on a lane with too little lateral space and a lane without an opt-in the motorcycles stay centered", () => {
  for (const model of [scenario({ width: 3.1 }), scenario({ filtering: false })]) {
    const run = execute(model);
    assert.equal(run.peakOffset, 0);
    assert.equal(run.remaining, 0);
    assert(!run.events.some(event => event.type === "filter_pass"));
    assert.equal(run.events.find(event => event.type === "despawn")?.agent_id, "slow-car");
  }
});

test("motorcycles filter through a moving queue without emergency truncation when returning inward", () => {
  const model = createFilteringScenario();
  const street = model.map.lanes[0];
  street.filtering.width_m = 3.8;
  model.manifest.duration_ticks = 2000;
  model.signalIntervals[0].until_tick = 2001;
  const [car, ...riders] = model.arrivals;
  const cars = Array.from({ length: 6 }, (_, index) => ({ ...car, id: `car-${index + 1}`, tick: index + 1,
    desired_mps: 1.2, entry_front_s_m: 69 - 9 * index, entry_speed_mps: 1.2 }));
  model.arrivals = [...cars, ...riders.map((rider, index) => ({ ...rider, tick: [65, 101][index] }))];
  const run = execute(model);
  assert.equal(run.events.filter(event => event.type === "filter_pass").length, 2);
  assert.equal(run.events.filter(event => event.type === "safety_brake").length, 0);
  assert.equal(run.events.filter(event => event.type === "despawn" && event.reason === "route_completed").length, 8);
  assert.equal(run.remaining, 0);
});

test("the experiment holds demand fixed and checks passes with the shared observer", () => {
  const command = () => spawnSync(process.execPath, ["research/corridor-cli.mjs", "--compare-filtering"], { encoding: "utf8" });
  const output = command();
  assert.equal(output.status, 0, output.stderr);
  const report = JSON.parse(output.stdout);
  const [baseline, enabled] = report.runs;
  assert.equal(baseline.policy_passes, 0);
  assert.equal(baseline.measurement.passes, 0);
  assert(enabled.policy_passes > 0);
  assert.equal(enabled.measurement.passes, enabled.policy_passes);
  assert.equal(enabled.completed, baseline.completed);
  assert.equal(enabled.completed, report.requested);
  assert(enabled.motorcycle_travel_mean_s < baseline.motorcycle_travel_mean_s);
  assert.deepEqual(JSON.parse(command().stdout), report);
});

// G27 1b Task 5 (D58, T2): the filter-pass count is the old pin under "pre-g27" (a stationary wall behind each car) and the new
// count under "off" (leader-braking-v1 by default).
function repeatedSlowCarWaves(behaviourLegacy, filterPasses) {
  const model = createFilteringScenario();
  model.manifest.closed_loop.behaviour_legacy = behaviourLegacy;
  const duration = 12_000;
  model.manifest.duration_ticks = duration;
  model.signalIntervals[0].until_tick = duration + 1;
  model.arrivals = Array.from({ length: 18 }, (_, wave) => {
    const tick = 1 + wave * 590;
    const path = { start_lane_id: "street", end_lane_id: "exit" };
    return [
      { ...path, id: `car-${wave}`, type: "car", desired_mps: 1.6 + (wave % 4) * 0.23, tick },
      ...Array.from({ length: 4 }, (_, index) => ({ ...path, id: `moto-${wave}-${index}`, type: "motorcycle",
        desired_mps: 5 + index % 2, tick: tick + 60 + index * 24 })),
    ];
  }).flat();
  const run = execute(model);
  const completed = run.events.filter(event => event.type === "despawn").map(event => event.agent_id);
  assert.equal(completed.length, model.arrivals.length);
  assert.equal(new Set(completed).size, completed.length);
  assert.equal(run.events.filter(event => event.type === "filter_pass").length, filterPasses);
  assert.equal(run.remaining, 0);
}

test("repeated slow-car waves drain a twenty-minute run without footprint overlap", () => repeatedSlowCarWaves("pre-g27", 72));
test("repeated slow-car waves drain a twenty-minute run without footprint overlap (g27-1b)", () => repeatedSlowCarWaves("off", 68));

test("a motorcycle leaves the overtaken car enough following room before moving back to center", () => {
  const run = execute(scenario({ width: 3.8 }));
  assert.equal(run.events.filter(event => event.type === "filter_pass").length, 2);
  assert.equal(run.events.filter(event => event.type === "filter_end").length, 2);
  assert.equal(run.events.filter(event => event.type === "safety_brake" && event.agent_id === "slow-car").length, 0);
  assert.equal(run.remaining, 0);
});
