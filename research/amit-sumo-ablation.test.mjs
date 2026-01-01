// Smoke tests of the A02 SUMO/Junction ablation CLI (pre-flight F9): the junction mode, including the SUMO-like insertion
// diagnostic, runs on a synthetic package, and importing the module runs no CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { buildAmitThroughGeometry } from "./amit-corridor-geometry.mjs";
import { measureAmitSignalDischarge } from "./amit-signal-acceptance.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";

import { routeXml } from "./amit-sumo-ablation.mjs";

const CLI = fileURLToPath(new URL("./amit-sumo-ablation.mjs", import.meta.url));
const FIXTURES = fileURLToPath(new URL("./fixtures/amit-sumo-ablation/junction/", import.meta.url));

// The marking fixture of research/amit-corridor-geometry.test.mjs:8-28.
function markings() {
  return {
    coordinate_frame: { axes: "ENU", origin: null, registration: "unregistered_local" },
    lanes: [], movements: [],
    stop_lines: [{ id: "stopline:A", line_m: [[0, -2, 0], [0, 2, 0]], source: { approach_id: "A" } }],
    exit_lines: [{ id: "exitline:C", line_m: [[30, 2, 0], [30, -2, 0]], source: { approach_id: "C" } }],
    signal_groups: [{ id: "AT", movement_ids: [], stop_line_ids: ["stopline:A"], source: { approach_id: "A", turn: "through" } }],
    import_metadata: { format: "amit-si", controls_resolved: false },
  };
}

/** A synthetic single-through package (red 2 s, then green) and a report whose field audit has no crossings. */
async function syntheticInputs() {
  const dir = mkdtempSync(join(tmpdir(), "ablation-smoke-"));
  const { map, observation } = buildAmitThroughGeometry(markings());
  const stepNs = 100_000_000;
  const duration = 200;
  const arrival = (id, tick, type, speed) => ({ id, type, tick, start_lane_id: "approach", end_lane_id: "departure",
    desired_mps: type === "car" ? 13 : 14, entry_speed_mps: speed, entry_front_s_m: observation.entry_front_s_m });
  const signalIntervals = [{ signal_group_id: "AT", tick: 0, until_tick: 20, state: "red", source: "fixture" },
    { signal_group_id: "AT", tick: 20, until_tick: duration + 1, state: "green", source: "fixture" }];
  const scenario = {
    manifest: { schema_version: "0.1", scenario_id: "ablation-smoke", site_id: "X01", coordinate_frame: map.coordinate_frame,
      step_ns: stepNs, duration_ticks: duration, source: { recording_id: "X01-01", derived: "single-through-boundary-demand-v1" },
      closed_loop: { model: "lane-following-v1", study: { fitted_on: "X01-01", desired_mps: { car: 13, motorcycle: 14 }, monitoring: observation } } },
    map, arrivals: [arrival("a", 1, "car", 8), arrival("b", 3, "motorcycle", 9), arrival("c", 4, "car", 8), arrival("d", 30, "car", 10)],
    signalIntervals,
  };
  const manifest = await writeCorridorPackage(scenario, join(dir, "core"));
  const field = { discharge: measureAmitSignalDischarge([], signalIntervals, stepNs, [{ start_ns: 0, end_ns: duration * stepNs }]),
    queue: { samples: [] }, motion: { cycles: [] } };
  const report = join(dir, "report.json");
  writeFileSync(report, JSON.stringify({ holdouts: [{ recording_id: "X01-01", signal_audit: { field } }] }));
  return { manifest, report };
}

function junction(inputs, variant) {
  const env = { ...process.env, TMPDIR: mkdtempSync(join(tmpdir(), "ablation-tmp-")) };
  delete env.JUNCTION_NATIVE_CORE;
  const run = spawnSync(process.execPath, [CLI, "junction", inputs.manifest, inputs.report, join(FIXTURES, variant)], { encoding: "utf8", env });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

test("the junction ablation runs the SUMO-like insertion diagnostic on a synthetic package", async () => {
  const inputs = await syntheticInputs();
  const baseline = junction(inputs, "j-baseline.json");
  const insertion = junction(inputs, "j-ins-lb.json");
  assert.equal(baseline.insertion, "junction");
  assert.equal(insertion.insertion, "sumo-like-diagnostic");
  assert.deepEqual(Object.keys(insertion).filter(key => key !== "insertion_blocks"), Object.keys(baseline));
  assert.equal(insertion.admission.on_time + insertion.admission.delayed + insertion.pending_at_end.car + insertion.pending_at_end.motorcycle, 4);
});

test("importing the ablation module runs no CLI", async () => {
  const module = await import("./amit-sumo-ablation.mjs");
  assert.equal(typeof module.runSumoAblationVariant, "function");
});

// G15 Task 13 (plan R7): the SUMO counterpart of S2 is a per-class vTypeDistribution, one member per fitted value.
const BASE_TYPES = {
  car: { vClass: "passenger", length: 4.63, width: 1.78, maxSpeed: 13.013013, speedFactor: 1, speedDev: 0 },
  motorcycle: { vClass: "motorcycle", length: 1.8, width: 0.7, maxSpeed: 14.014014, speedFactor: 1, speedDev: 0 },
};
const variantWith = (car, motorcycle = [0.5]) => ({ name: "S2", vtype_distribution: {
  car: car.map(value => ({ attrs: { jmStoplineGap: value }, probability: 1 })),
  motorcycle: motorcycle.map(value => ({ attrs: { jmStoplineGap: value }, probability: 1 })) } });
const VEHICLE = { id: "v0", type: "car", depart: 0.2, departLane: 0, departPos: 12.99999, departSpeed: 8 };
function probabilitySum(xml, type) {
  const block = new RegExp(`<vTypeDistribution id="${type}">([^]*?)</vTypeDistribution>`).exec(xml)?.[1] ?? "";
  return [...block.matchAll(/probability="([^"]+)"/g)].reduce((sum, [, value]) => sum + Number(value), 0);
}

test("routeXml writes today's route file for a variant without a distribution", () => {
  assert.equal(routeXml({ name: "stopgap0", vtype: { all: { jmStoplineGap: 0 } } }, [VEHICLE], BASE_TYPES), `<routes>
  <vType id="car" vClass="passenger" length="4.63" width="1.78" maxSpeed="13.013013" speedFactor="1" speedDev="0" jmStoplineGap="0"/>
  <vType id="motorcycle" vClass="motorcycle" length="1.8" width="0.7" maxSpeed="14.014014" speedFactor="1" speedDev="0" jmStoplineGap="0"/>
  <route id="AC" edges="in out"/>
  <vehicle id="v0" type="car" route="AC" depart="0.2" departLane="0" departPos="12.99999" departSpeed="8"/>
</routes>
`);
});

test("SUMO routes carry a normalised vTypeDistribution", () => {
  const xml = routeXml(variantWith([0.4, 4.3]), [VEHICLE], BASE_TYPES);
  assert.match(xml, /<vTypeDistribution id="car">/);
  assert.equal(probabilitySum(xml, "car"), 1);
  assert.equal(probabilitySum(xml, "motorcycle"), 1);
  assert.match(xml, /<vType id="car_0" vClass="passenger" length="4.63" [^>]*jmStoplineGap="0.4" probability="0.5"\/>/);
  assert.match(xml, /<vType id="car_1" [^>]*jmStoplineGap="4.3" probability="0.5"\/>/);
  assert.doesNotMatch(xml, /<vType id="car" /);
  assert.match(xml, /<vehicle id="v0" type="car" /);
  // Six and nine equal members (the A03 class sizes) still sum to exactly 1.
  for (const n of [3, 6, 7, 9]) assert.equal(probabilitySum(routeXml(variantWith(Array.from({ length: n }, (_, i) => i / 2)), [], BASE_TYPES), "car"), 1, `${n} members`);
  // variant.vtype applies to every member before the member's own attributes.
  assert.match(routeXml({ ...variantWith([1]), vtype: { all: { sigma: 0 } } }, [], BASE_TYPES), /<vType id="car_0" [^>]*sigma="0" jmStoplineGap="1" probability="1"\/>/);
});

// G15 Task 17 (E3 SUMO R2): startupDelay members, crossed with the inherited setback (S0: vtype.all jmStoplineGap 0 on
// every member; a setback distribution crosses into each member's attrs). No writer change was needed: members carry any
// vType attribute (distributionOf above).
test("SUMO R2 routes carry startupDelay members over the inherited setback", () => {
  const startup = [0.25, 1.5];
  const xml = routeXml({ name: "R2", vtype: { all: { jmStoplineGap: 0 } }, vtype_distribution: {
    car: startup.map(value => ({ attrs: { startupDelay: value }, probability: 1 })),
    motorcycle: [{ attrs: { startupDelay: 0.75 }, probability: 1 }] } }, [VEHICLE], BASE_TYPES);
  assert.match(xml, /<vType id="car_0" [^>]*jmStoplineGap="0" startupDelay="0.25" probability="0.5"\/>/);
  assert.match(xml, /<vType id="car_1" [^>]*jmStoplineGap="0" startupDelay="1.5" probability="0.5"\/>/);
  assert.match(xml, /<vType id="motorcycle_0" [^>]*jmStoplineGap="0" startupDelay="0.75" probability="1"\/>/);
  const crossed = routeXml({ name: "R2", vtype_distribution: { car: [0, 1].flatMap(gap => startup.map(delay =>
    ({ attrs: { jmStoplineGap: gap, startupDelay: delay }, probability: 1 }))) } }, [], BASE_TYPES);
  assert.equal(probabilitySum(crossed, "car"), 1);
  assert.match(crossed, /<vType id="car_3" [^>]*jmStoplineGap="1" startupDelay="1.5" probability="0.25"\/>/);
});

test("routeXml refuses malformed distributions", () => {
  const bad = vtype_distribution => () => routeXml({ name: "x", vtype_distribution }, [], BASE_TYPES);
  assert.throws(bad({ car: [] }), /vtype_distribution/);
  assert.throws(bad({ car: [{ attrs: { jmStoplineGap: 1 }, probability: 0 }] }), /vtype_distribution/);
  assert.throws(bad({ bus: [{ attrs: {}, probability: 1 }] }), /vtype_distribution/);
  assert.throws(bad({ car: [{ attrs: { id: "y" }, probability: 1 }] }), /vtype_distribution/);
  assert.throws(bad({ rule: "setback-members-v1" }), /vtype_distribution/);
});
