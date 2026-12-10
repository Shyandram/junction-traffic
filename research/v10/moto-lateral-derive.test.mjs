// v10 T1 (docs/superpowers/specs/2026-12-10-motorcycle-lateral-default-design.md sections 3.1, 3.2, 5 U1): the closed_loop.motorcycle_lateral switch, the lane switch and
// the load-time zone derivation, through the native executable junction_moto_lateral_test of THIS worktree's build.
//   unit form   : synthetic lanes straight into derive_moto_zones (the C++ side asserts and prints one JSON line)
//   package form: `--package <dir>` loads a synthetic scenario package with the core's loader and prints the switch, the coverage report and every zone
// Needs JUNCTION_MOTO_LATERAL_TEST (or JUNCTION_CORE_CLI next to it). Synthetic packages only; no field data. Light: a package load is milliseconds.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";

const candidates = [process.env.JUNCTION_MOTO_LATERAL_TEST, process.env.JUNCTION_CORE_CLI && join(dirname(process.env.JUNCTION_CORE_CLI), "junction_moto_lateral_test")].filter(Boolean);
const exe = candidates.find(path => existsSync(path));
const skip = exe ? false : "JUNCTION_MOTO_LATERAL_TEST (the junction_moto_lateral_test of this worktree's build) is needed";
const roots = [];
after(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true }); });

function run(args = []) {
  const result = spawnSync(exe, args, { encoding: "utf8", maxBuffer: 1 << 24 });
  const line = result.stdout.trim().split("\n").pop();
  assert.ok(line, `the executable printed nothing (exit ${result.status}): ${result.stderr}`);
  return { status: result.status, report: JSON.parse(line) };
}

// --- synthetic packages -------------------------------------------------------------------------------------------------------------------

const WIDTH = 3.5;
/** Two parallel one-way lanes street-a (y = 0) and street-b (y = 3.5), 60 m long, each followed by a narrow exit lane (no width: never zoned). */
function scene({ closedLoop = {}, arrivals, lanes = {}, junction = false, extra = {}, laneDefaults = {} } = {}) {
  const types = laneDefaults.allowed_types ?? ["car", "motorcycle"];
  const street = (id, y) => ({ id, centerline_m: [[0, y, 0], [60, y, 0]], width_m: WIDTH, allowed_types: types, successors: [`exit-${id.slice(-1)}`], ...laneDefaults, ...(lanes[id] ?? {}) });
  const exitLane = (id, y) => ({ id, centerline_m: [[junction ? 70 : 60, y, 0], [100, y, 0]], allowed_types: types, successors: [] });
  const movements = junction ? ["a", "b"].map((s, i) => ({ id: `turn-${s}`, incoming_lane_id: `street-${s}`, outgoing_lane_id: `exit-${s}`, path_m: [[60, i * WIDTH, 0], [70, i * WIDTH, 0]] })) : [];
  return {
    manifest: { schema_version: "0.1", scenario_id: "moto-lateral", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 100,
      closed_loop: { model: "lane-following-v1", demand: "arrivals.json", ...closedLoop } },
    map: { topology_version: "connected-3d-v1", lanes: [street("street-a", 0), street("street-b", WIDTH), exitLane("exit-a", 0), exitLane("exit-b", WIDTH)],
      movements, stop_lines: [], signal_groups: [], ...extra },
    arrivals: arrivals ?? [
      { id: "c1", type: "car", tick: 1, start_lane_id: "street-a", end_lane_id: "exit-a", desired_mps: 8 },
      { id: "m1", type: "motorcycle", tick: 5, start_lane_id: "street-b", end_lane_id: "exit-b", desired_mps: 8 },
    ],
  };
}

function load(model) {
  const dir = mkdtempSync(join(tmpdir(), "v10-t1-"));
  roots.push(dir);
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ ...model.manifest, map: "map.json" }));
  writeFileSync(join(dir, "map.json"), JSON.stringify(model.map));
  writeFileSync(join(dir, "arrivals.json"), JSON.stringify(model.arrivals));
  return run(["--package", dir]);
}

const carOnly = [{ id: "c1", type: "car", tick: 1, start_lane_id: "street-a", end_lane_id: "exit-a", desired_mps: 8 },
  { id: "c2", type: "car", tick: 5, start_lane_id: "street-b", end_lane_id: "exit-b", desired_mps: 8 }];
const byLane = rows => Object.fromEntries(rows.map(row => [row.lane, row]));

// --- unit checks -------------------------------------------------------------------------------------------------------------------------

let unit;
const unitChecks = () => (unit ??= run().report);
const UNIT_NAMES = ["straight_run_threshold_15m", "edge_zone_single_lane", "lane_prerequisites", "car_only_package_derives_nothing", "curve_gets_no_zone_straight_part_does",
  "junction_interior_has_no_lane", "slope_lane_gets_no_zone", "kink_tolerance", "seam_between_two_same_direction_lanes", "three_lanes_middle_has_both_seams",
  "right_edge_only_without_right_neighbour", "seam_spacing_and_alignment_tolerances", "opposite_direction_neighbour_has_no_seam", 
  "open_end_needs_junction_successor", "derivation_is_deterministic"];
for (const name of UNIT_NAMES) {
  test(`unit: ${name}`, { skip }, () => {
    const check = unitChecks().checks[name];
    assert.ok(check, `the native test reports ${name}`);
    assert.ok(check.ok, check.detail);
  });
}
test("unit: the native test runs exactly the named checks", { skip }, () => {
  assert.deepEqual(Object.keys(unitChecks().checks), UNIT_NAMES);
  assert.equal(unitChecks().count, UNIT_NAMES.length);
  assert.ok(unitChecks().ok);
});

// --- switch parsing and loading ----------------------------------------------------------------------------------------------------------

test("absent key with motorcycle demand: zones are derived (mode default)", { skip }, () => {
  const { status, report } = load(scene());
  assert.equal(status, 0);
  assert.equal(report.mode, "default");
  assert.equal(report.report.derived, true);
  assert.equal(report.report.seam_pairs, 1);
  assert.equal(report.report.edge_zones, 1);
  assert.equal(report.report.lanes_zoned, 2);
  const first = byLane(report.first), second = byLane(report.second);
  // y = 0 is on the right of y = 3.5 (direction +x): street-a first sees its left seam, then its right edge; street-b sees its right seam only.
  assert.deepEqual({ ...first["street-a"], shift: undefined }, { lane: "street-a", side: 1, start: 0, end: 60, lane_width: 3.5, derived: true, open_end: false, leader_mask: 30, seam_lane: "street-b", shift: undefined });
  assert.ok(Math.abs(first["street-a"].shift - -3.5) < 1e-9, "shift = minus the measured across, as the hand-written seam stores it");
  assert.equal(first["street-b"].side, -1);
  assert.equal(first["street-b"].seam_lane, "street-a");
  assert.ok(Math.abs(first["street-b"].shift - 3.5) < 1e-9);
  assert.equal(second["street-a"].side, -1);
  assert.equal(second["street-a"].seam_lane, undefined, "the right edge is no seam");
  assert.equal(second["street-b"], undefined);
  assert.equal(report.report.zone_length_m, 180);
});

test("explicit default equals absent", { skip }, () => {
  assert.deepEqual(load(scene({ closedLoop: { motorcycle_lateral: "default" } })).report, { ...load(scene()).report, mode: "default" });
});

test("off: nothing derived", { skip }, () => {
  const { report } = load(scene({ closedLoop: { motorcycle_lateral: "off" } }));
  assert.equal(report.mode, "off");
  assert.equal(report.report.derived, false);
  assert.deepEqual([report.first, report.second], [[], []]);
});

test("car-only demand: default derives nothing, on derives", { skip }, () => {
  const absent = load(scene({ arrivals: carOnly })).report;
  assert.deepEqual([absent.first, absent.second, absent.report.derived], [[], [], false]);
  const on = load(scene({ arrivals: carOnly, closedLoop: { motorcycle_lateral: "on" } })).report;
  assert.equal(on.mode, "on");
  assert.equal(on.report.seam_pairs, 1);
  assert.equal(on.first.length, 2);
});

test("car-only package (lanes forbid motorcycles): nothing derived even with on", { skip }, () => {
  const { report } = load(scene({ arrivals: carOnly, closedLoop: { motorcycle_lateral: "on" }, laneDefaults: { allowed_types: ["car"] } }));
  assert.equal(report.report.lanes_motorcycle, 0);
  assert.deepEqual([report.first, report.second], [[], []]);
});

test("an invalid switch value is refused", { skip }, () => {
  for (const value of ["maybe", 1, true]) {
    const { status, report } = load(scene({ closedLoop: { motorcycle_lateral: value } }));
    assert.equal(status, 2);
    assert.equal(report.ok, false);
    assert.match(report.error, /motorcycle_lateral/);
  }
  assert.equal(load(scene({ closedLoop: { motorcycle_lateral: null } })).status, 0, "null is absent");
});

test("per-lane off removes that lane and the seam it would join", { skip }, () => {
  const { report } = load(scene({ lanes: { "street-b": { motorcycle_lateral: "off" } } }));
  assert.equal(report.report.seam_pairs, 0);
  assert.deepEqual(report.first.map(row => [row.lane, row.side, row.seam_lane]), [["street-a", -1, undefined]], "street-a keeps a right edge; street-b is off");
  assert.deepEqual(report.second, []);
  assert.equal(load(scene({ lanes: { "street-b": { motorcycle_lateral: "default" } } })).report.report.seam_pairs, 1);
  const bad = load(scene({ lanes: { "street-b": { motorcycle_lateral: "on" } } }));
  assert.equal(bad.status, 2);
  assert.match(bad.report.error, /motorcycle_lateral/);
});

test("per-lane off is checked even with the scenario switch off", { skip }, () => {
  assert.equal(load(scene({ closedLoop: { motorcycle_lateral: "off" }, lanes: { "street-a": { motorcycle_lateral: "nope" } } })).status, 2);
});

test("an explicit filtering block wins and its lane is not derived", { skip }, () => {
  const block = { width_m: 4.5, side: "right", start_s_m: 9, end_s_m: 40 };
  const { report } = load(scene({ lanes: { "street-a": { filtering: block } } }));
  const first = byLane(report.first);
  assert.deepEqual({ ...first["street-a"] }, { lane: "street-a", side: -1, start: 9, end: 40, lane_width: 3.5, derived: false, open_end: false, leader_mask: 2 });
  assert.equal(first["street-b"], undefined, "street-a is street-b's right neighbour, so there is no edge zone and no seam to a hand-written lane");
  assert.deepEqual(report.second, []);
  assert.equal(report.report.lanes_excluded, 1);
});

test("explicit blocks are untouched with the switch off and with car-only demand", { skip }, () => {
  const block = { width_m: 3.5, side: "left", start_s_m: 10, end_s_m: 45 };
  for (const options of [{ closedLoop: { motorcycle_lateral: "off" } }, { arrivals: carOnly }]) {
    const { report } = load(scene({ lanes: { "street-a": { filtering: block } }, ...options }));
    assert.deepEqual(report.first.map(row => [row.lane, row.side, row.start, row.end, row.derived]), [["street-a", 1, 10, 45, false]]);
  }
});

test("junction successors give open ends; lane successors do not", { skip }, () => {
  const open = load(scene({ junction: true })).report;
  assert.deepEqual(open.first.map(row => [row.lane, row.open_end]), [["street-a", true], ["street-b", true]]);
  assert.equal(open.second[0].open_end, true, "the right edge of street-a runs to the stop line too");
  assert.deepEqual(load(scene()).report.first.map(row => row.open_end), [false, false]);
});

test("curves, slopes and lanes without width get no zone", { skip }, () => {
  const lanes = ["flat", "curve", "hill", "bare"].map((id, index) => ({ id, allowed_types: ["car", "motorcycle"], successors: [],
    ...(id === "bare" ? {} : { width_m: WIDTH }),
    centerline_m: id === "curve" ? Array.from({ length: 91 }, (_, k) => { const a = (k / 90) * Math.PI / 2; return [30 * Math.sin(a), index * 100 + 30 * (1 - Math.cos(a)), 0]; })
      : id === "hill" ? [[0, index * 100, 0], [60, index * 100, 2]] : [[0, index * 100, 0], [60, index * 100, 0]] }));
  const model = scene();
  model.map.lanes = lanes;
  model.arrivals = [{ id: "m1", type: "motorcycle", tick: 1, start_lane_id: "flat", end_lane_id: "flat", desired_mps: 8 }];
  const { report } = load(model);
  assert.deepEqual(report.first.map(row => row.lane), ["flat"]);
  assert.equal(report.report.lanes_motorcycle, 4);
  assert.equal(report.report.lanes_motorcycle_width, 3);
  assert.equal(report.report.lanes_straight, 1);
});

test("a lane-change window does not cut the derived zones; a roadside obstruction still excludes its lane", { skip }, () => {
  const window = { id: "window", source_lane_id: "street-a", target_lane_id: "street-b", source_s_m: [20, 30], target_s_m: [20, 30], allowed_types: ["car"], source: "synthetic dashed marking" };
  const { report } = load(scene({ extra: { lane_change_zones: [window] } }));
  const first = byLane(report.first);
  const plain = byLane(load(scene()).report.first);
  assert.deepEqual([first["street-a"].start, first["street-a"].end], [plain["street-a"].start, plain["street-a"].end], "a lane-change window leaves the derived zone whole (design 11.2)");
  const stop = { id: "cone", type: "car", kind: "obstruction", lane_id: "street-a", s_m: 30, lateral_offset_m: 0 };
  const blocked = load(scene({ extra: { roadside_stops: [stop] } })).report;
  assert.equal(byLane(blocked.first)["street-a"], undefined, "a roadside stop leaves its lane alone");
  assert.ok(blocked.report.lanes_excluded >= 1);
});
