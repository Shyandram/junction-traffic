import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { compileScenario } from "./compile.mjs";
import { checkMap, UNSUPPORTED } from "./report.mjs";

const load = change => {
  const scenario = JSON.parse(readFileSync(new URL("./fixtures/crossing.scenario.json", import.meta.url), "utf8"));
  change?.(scenario);
  return scenario;
};
const run = change => compileScenario(load(change));
const has = (result, code, level) => result.report.issues.some(row => row.code === code && (!level || row.level === level));

test("the demo crossing has no blocking issue and lists its assumptions", () => {
  const result = run();
  assert.equal(result.report.ok, true, JSON.stringify(result.report.issues.filter(r => r.level === "block")));
  assert.equal(result.report.summary.block, 0);
  assert.ok(result.report.assumptions.some(row => row.field === "lane_width_m"));
  assert.deepEqual(UNSUPPORTED.controls, []);
});

// One test row per check in design section 2.4.
test("2.4 row 1: an entry that reaches no exit blocks", () => {
  const result = run(s => { for (const road of s.roads.slice(0, 3)) road.lanes = { forward: 0, backward: 1 }; });
  assert.equal(result.ok, false);
  assert.ok(has(result, "entry_no_exit", "block"));
  assert.equal(result.files, null, "nothing is written for a blocked scenario");
});

test("2.4 row 2: a map the core loader would refuse blocks (validateMap)", () => {
  const problem = checkMap({ topology_version: "connected-3d-v1", lanes: [{ id: "a", centerline_m: [[0, 0, 0], [10, 0, 0]], successors: ["b"], allowed_types: ["car"] },
    { id: "b", centerline_m: [[20, 0, 0], [30, 0, 0]], successors: [], allowed_types: ["car"] }], movements: [], stop_lines: [], signal_groups: [] });
  assert.equal(problem.level, "block");
  assert.match(problem.message, /Disconnected lane seam/);
  assert.equal(checkMap({ topology_version: "connected-3d-v1", lanes: [{ id: "a", centerline_m: [[0, 0, 0], [10, 0, 0]], successors: [], allowed_types: ["car"] }], movements: [], stop_lines: [], signal_groups: [] }), null);
});

test("2.4 row 3: signal phases that conflict block; permissive ones warn; unassigned movements block", () => {
  const phases = permissive => [
    { movements: [{ road: "rw" }, { road: "re" }], green_s: 20, ...(permissive && { permissive: true }) },
    { movements: [{ road: "rn" }, { road: "rs" }], green_s: 20, ...(permissive && { permissive: true }) },
  ];
  assert.ok(has(run(s => { s.junctions[0].signal = { phases: phases(false) }; }), "phase_conflict", "block"));
  const loose = run(s => { s.junctions[0].signal = { phases: phases(true) }; });
  assert.ok(has(loose, "permissive_conflict", "warn") && loose.ok);
  assert.ok(has(run(s => { s.junctions[0].signal = { phases: [phases(true)[0]] }; }), "movement_without_phase", "block"));
});

test("2.4 row 4: the largest vehicle type that cannot make a corner is named, estimated, and does not block", () => {
  const result = run(s => { s.junctions[0].corner_radius_m = 4; s.demand.entries[0].mix = { car: 0.5, bus: 0.5 }; });
  const row = result.report.issues.find(r => r.code === "corner_too_tight");
  assert.equal(row.level, "warn");
  assert.equal(row.vehicle, "bus");
  assert.ok(Math.abs(row.needed_m - 6.1 / Math.tan(0.62)) < 1e-9);
  assert.equal(row.estimate, true);
  assert.ok(result.ok);
  assert.ok(!has(run(), "corner_too_tight"), "the default demo (cars, 10 m) is fine");
  assert.ok(has(run(s => { s.junctions[0].corner_radius_m = 8; s.demand.entries[0].mix = { bus: 1 }; }), "corner_too_tight"), "even the 8 m default cannot take a bus");
});

test("2.4 row 5: a lane shorter than the longest vehicle plus buffer warns", () => {
  const result = run(s => { s.nodes[1].y = 18; s.demand.entries[0].mix = { bus: 1 }; });
  assert.ok(has(result, "short_lane", "warn"));
  assert.ok(!has(run(), "short_lane"));
});

test("2.4 row 6: demand above the estimated capacity warns and the demand itself is untouched", () => {
  const result = run(s => { s.demand.arrival = "fixed"; s.demand.entries[0].vehicles_per_hour = 1500; });
  const row = result.report.issues.find(r => r.code === "demand_over_capacity");
  assert.equal(row.level, "warn");
  assert.ok(row.capacity_vph < 1800 && row.peak_vph === 1500);
  assert.equal(result.report.stats.per_entry["from-w"].placed, 49, "1500 veh/h for 120 s is still one vehicle per 2.4 s, 49 of them before the end");
  assert.ok(!has(run(), "demand_over_capacity"));
});

test("2.4 row 7: an ego or event that is not on a lane blocks", () => {
  const result = run(s => { s.ego = { road: "rw", direction: "backward", lane_index: 0, s_m: 5000, speed_mps: 8, destination: "e" }; });
  assert.ok(has(result, "position_not_on_lane", "block"));
  assert.equal(result.ok, false);
});

test("an uncontrolled crossing is a red warning, and the curve-speed gap is stated with computed numbers", () => {
  const result = run(s => { s.junctions[0].control = { type: "none" }; });
  const row = result.report.issues.find(r => r.code === "uncontrolled_conflict");
  assert.equal(row.flag, "red");
  assert.ok(result.ok);
  const curve = result.report.issues.find(r => r.code === "curve_speed_unlimited");
  assert.equal(curve.level, "info");
  assert.ok(curve.lateral_mps2 > 5);
});

test("issues are ordered block, warn, info and carry a path", () => {
  const result = run(s => { s.junctions[0].corner_radius_m = 4; s.demand.entries[0].mix = { bus: 1 }; });
  const order = result.report.issues.map(r => r.level);
  assert.deepEqual(order, [...order].sort((a, b) => ({ block: 0, warn: 1, info: 2 })[a] - ({ block: 0, warn: 1, info: 2 })[b]));
  assert.ok(result.report.issues.every(r => typeof r.message === "string" && typeof r.path === "string"));
});

test("each signal phase lists the approach roads and turns it releases (the builder seeds manual phases from this)", () => {
  const result = run();
  const [signal] = result.report.signals;
  const roads = new Set(signal.phases.flatMap(phase => phase.selectors.map(selector => selector.road)));
  assert.deepEqual([...roads].sort(), ["re", "rn", "rs", "rw"]);
  for (const phase of signal.phases) {
    assert.ok(phase.selectors.length > 0);
    for (const selector of phase.selectors) assert.ok(selector.turns.length && selector.turns.every(turn => ["left", "through", "right"].includes(turn)));
  }
  const total = signal.phases.reduce((sum, phase) => sum + phase.selectors.reduce((n, selector) => n + selector.turns.length, 0), 0);
  assert.ok(total >= 12, "every turn of every approach is released in some phase");
});
