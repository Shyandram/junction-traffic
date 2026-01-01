// G32 phase A cell table: every (event, originator, reactor) combination with applicability, injection mechanism,
// prerequisites and verdict kinds (design spec 4.2 and 6.1). Rules are applied in the order of the Task 1 brief,
// first match wins. cells.json is the committed output of `node research/g32/cells.mjs build`.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const EVENTS = ["E1", "E2", "E3", "E4", "E5", "E6", "E7", "E8"];
export const ORIGINATORS = ["ego", "nb_front", "nb_rear", "nb_side", "oncoming", "ramp_merge", "motorcycle", "pedestrian"];
export const REACTORS = ["ego", "same_lane_rear", "adjacent_lane", "oncoming", "motorcycle", "pedestrian"];
export const STATUSES = ["active", "na", "pending_mechanism", "pending_dependency"];
// band_median is spec 6.1 "compare the median only"; Task 18 may downgrade a range_band to it. Task 1 never emits it.
export const VERDICTS = ["hard_bound", "range_band", "band_median", "external_check", "implementation_check", "record_only"];
export const INJECTIONS = [
  "physics.moving-scripted-pose",
  "roadside_stops+lane-change-zone",
  "speed-or-takeover-braking",
  "vehicle_faults+physics.disabled",
  "tyre_deflation",
  "scripted-contact-chain",
  "road_incidents-closure",
];
export const CELLS_PATH = join(import.meta.dirname, "cells.json");

const SCRIPTED = "physics.moving-scripted-pose";
const EXISTING_SCRIPT = {
  E3: "research/corridor-roadside-demo.mjs",
  E5: "research/corridor-disabled-vehicle-demo.mjs",
  E7: "research/corridor-pileup-demo.mjs",
};
const BASELINE_SCENARIO = { E1: "e1-ego-offset", E2: "e2-cut-in", E3: "e3-cut-out", E7: "pileup" };
const NA_REASON = "不在規格 §4.2 定義的互動內，無依據也無機制";
const EGO_REASON = "自車決策是被測演算法，只驗動態（第一層）與接觸（P3）";
const NB_SIDE_NOTE = "注入機制與自車腳本姿態相同，甲期不另跑";
const NO_BASELINE_NOTE = "甲期尚無基準量測碼";

const m = (quantity, verdict, source, reference_event = null) => ({ quantity, reference_event, verdict, source });
const rec = (names, source, ref) => names.map((q) => m(q, "record_only", source, ref));
const LANE_LINE = "body_edge_crosses_lane_line";

// Spec 4.2 table. originators/reactors list the active combinations; depends_on is the spec "前置" column.
const TABLE = {
  E1: {
    originators: ["ego", "nb_side"], reactors: ["same_lane_rear", "adjacent_lane"], injection: SCRIPTED, depends_on: ["R1", "R2"],
    measures: () => [
      ...rec(["perception_time_s", "peak_decel_mps2", "lateral_evasion_m"], "spec 4.2 E1; K2 4.3 has no peer-reviewed threshold [gap]", LANE_LINE),
      m("r157_wander_trigger_m", "implementation_check", "R157 Annex 3 (0.375 m), K2 #1", LANE_LINE),
    ],
  },
  E2: {
    originators: ["ego", "nb_side"], reactors: ["same_lane_rear"], injection: SCRIPTED, depends_on: ["R1", "R2", "R3", "1b"],
    measures: () => [
      m("brake_onset_rel_t0_s", "range_band", "Olleja 2025, #10 (critical cut-ins only)", LANE_LINE),
      m("max_decel_smoothed_mps2", "external_check", "NGSIM US-101, K3 §4"),
      m("headway_recovery_s", "external_check", "NGSIM US-101, K3 §4"),
      m("decel_vs_capability", "hard_bound", "spec 4.2 E2 (deceleration within vehicle capability)"),
    ],
  },
  E3: {
    originators: ["nb_front"], reactors: ["same_lane_rear"], injection: "roadside_stops+lane-change-zone", depends_on: ["R3", "R4", "1b"],
    measures: () => [
      m("decel_vs_capability", "hard_bound", "spec 4.2 E3 (deceleration within vehicle capability)"),
      m("jerk_vs_own_trait", "hard_bound", "spec 4.2 E3 (jerk within the vehicle's own trait, R4)"),
      m("reaction_time_s", "record_only", "spec 4.2 E3"),
      m("thw_2s", "implementation_check", "R157 THW 2.0 s"),
    ],
  },
  E5: {
    originators: ["ego", "nb_front", "nb_rear", "nb_side"], reactors: ["same_lane_rear", "adjacent_lane"], injection: "vehicle_faults+physics.disabled", depends_on: ["R1", "R5"],
    measures: () => rec(["bypass_or_wait", "min_ttc_s"], "K2 §7.2 (qualitative only)"),
  },
  E6: {
    originators: ["ego", "nb_front", "nb_rear", "nb_side"], reactors: ["same_lane_rear", "adjacent_lane"], injection: "tyre_deflation", depends_on: ["Layer 1", "R1"],
    measures: () => rec(["min_ttc_s", "lateral_drift_m"], "K2 §7.1 (qualitative only)"),
  },
  E7: {
    originators: ["nb_front", "nb_rear", "nb_side"], reactors: ["same_lane_rear", "adjacent_lane"], injection: "scripted-contact-chain", depends_on: ["G8", "R7"],
    // None of these names is an output field of the pileup demo. The demo returns first_contacts, contacts, sustained_contacts,
    // settled_tick, actors, baseline and crash; those are the starting point, and the measure code is new (Task 17).
    measures: () => rec(["first_contact_count", "follower_peak_decel_mps2", "follower_first_brake_tick", "recovery_time_s"],
      "new measure built in Task 17, starting from the pileup demo's first_contacts and crash outputs (research/corridor-pileup-demo.mjs); spec 4.2 E7; #22, #23 [secondary]"),
  },
  E8: {
    originators: ["nb_front"], reactors: ["same_lane_rear", "adjacent_lane", "oncoming"], injection: "road_incidents-closure", depends_on: ["R8"],
    measures: () => rec(["speed_reduction_mps", "detour_count"], "#21 [secondary]"),
  },
};
const E4_MEASURES = () => [
  m("brake_onset_vs_urgency", "range_band", "Markkula 2016, #13 (values to be extracted from the figures)"),
  m("decel_vs_capability", "hard_bound", "spec 4.2 E4, #14"),
  m("jerk_vs_own_trait", "hard_bound", "spec 4.2 E4, #14"),
];

function cell(event, originator, reactor, fields) {
  return {
    id: `${event}.${originator}.${reactor}`, event, originator, reactor,
    status: "na", reason: null, depends_on: [], injection: null, measures: [],
    baseline_scenario: null, baseline_note: null, ...fields,
  };
}

function buildCell(event, originator, reactor) {
  const make = (fields) => cell(event, originator, reactor, fields);
  // 1. originators with no injection mechanism
  if (originator === "oncoming" || originator === "ramp_merge") {
    return make({ status: "pending_mechanism", reason: "無注入機制；K1 只有中央分隔侵入的示範（corridor-median-intrusion.mjs）" });
  }
  // 2. motorcycle / pedestrian on either side wait for G6 / G16
  const deps = [];
  if (originator === "motorcycle" || reactor === "motorcycle") deps.push("G6");
  if (originator === "pedestrian" || reactor === "pedestrian") deps.push("G16");
  if (deps.length) {
    return make({ status: "pending_dependency", depends_on: deps, reason: `待 ${deps.join("、")}（${deps.map((d) => d === "G6" ? "機車、騎士摔車" : "二維行人").join("；")}）` });
  }
  // 3. the ego as reactor: only dynamics (layer 1) and contact (P3)
  if (reactor === "ego") {
    if (event === "E6" && originator === "ego") {
      return make({
        status: "active", reason: "自車動態，驗第一層（physics/g32-layer1）", depends_on: ["Layer 1", "R1"],
        injection: { mechanism: "tyre_deflation", existing_script: null },
        measures: rec(["yaw_drift_rad", "lateral_drift_m"], "physics/g32-layer1 tyre deflation record"),
        baseline_note: NO_BASELINE_NOTE,
      });
    }
    if (event === "E7") return make({ status: "pending_dependency", depends_on: ["P3"], reason: "待 P3（自車接觸仲裁）" });
    return make({ status: "na", reason: EGO_REASON });
  }
  // 4. E4 from the ego or the front vehicle: the core vehicle caps braking at 4 m/s^2
  if (event === "E4" && (originator === "ego" || originator === "nb_front") && reactor === "same_lane_rear") {
    return make({
      status: "pending_dependency", depends_on: ["G27-1b", "D14", "G7"],
      reason: "核心車煞車上限 4 m/s²，≥ 6 m/s² 要 D14 最大煞車值（G7），或把前車接管進物理",
      injection: { mechanism: "speed-or-takeover-braking", existing_script: null }, measures: E4_MEASURES(),
    });
  }
  // 5. active combinations of the spec 4.2 table
  const row = TABLE[event];
  if (row && row.originators.includes(originator) && row.reactors.includes(reactor)) {
    const ego = originator === "ego";
    const injection = { mechanism: ego ? SCRIPTED : row.injection, existing_script: ego ? null : EXISTING_SCRIPT[event] ?? null };
    const fields = {
      depends_on: [...row.depends_on], injection, measures: row.measures(),
      reason: ego ? "P3 之前以腳本姿態代替自車" : null,
    };
    if (event === "E8" && reactor === "oncoming") {
      return make({ ...fields, status: "pending_dependency", depends_on: ["R8"], reason: "待 R8（對向車反應規則）" });
    }
    const scenario = BASELINE_SCENARIO[event] ?? null;
    if (scenario && (event !== "E1" && event !== "E2" || ego)) {
      return make({ ...fields, status: "active", baseline_scenario: scenario });
    }
    const note = event === "E1" || event === "E2" ? NB_SIDE_NOTE : NO_BASELINE_NOTE;
    return make({ ...fields, status: "active", baseline_note: note });
  }
  // E7 with the ego as originator waits for P3 (no scripted pose can stand in for a real contact)
  if (event === "E7" && originator === "ego" && (reactor === "same_lane_rear" || reactor === "adjacent_lane")) {
    return make({ status: "pending_dependency", depends_on: ["P3"], reason: "待 P3（自車接觸仲裁）" });
  }
  // 6. everything else
  return make({ status: "na", reason: NA_REASON });
}

export function buildCells() {
  const cells = [];
  for (const event of EVENTS) for (const originator of ORIGINATORS) for (const reactor of REACTORS) cells.push(buildCell(event, originator, reactor));
  return cells;
}

export function validateCells(cells) {
  if (!Array.isArray(cells)) throw new Error("cells must be an array");
  const seen = new Set();
  for (const [index, c] of cells.entries()) {
    const id = c?.id ?? `#${index}`;
    const fail = (message) => { throw new Error(`cell ${id}: ${message}`); };
    if (c === null || typeof c !== "object") fail("cell must be an object");
    if (typeof c.id !== "string") fail("missing id");
    if (typeof c.status !== "string") fail("missing status");
    if (!Array.isArray(c.measures)) fail("measures must be an array");
    if (c.injection !== null && c.injection !== undefined && typeof c.injection !== "object") fail("injection must be an object or null");
    if (!EVENTS.includes(c.event) || !ORIGINATORS.includes(c.originator) || !REACTORS.includes(c.reactor)) fail("unknown event, originator or reactor");
    if (id !== `${c.event}.${c.originator}.${c.reactor}`) fail("id is not event.originator.reactor");
    if (!STATUSES.includes(c.status)) fail(`unknown status ${c.status}`);
    if ((c.status === "na" || c.status.startsWith("pending")) && !c.reason) fail("status needs a reason");
    if (!Array.isArray(c.depends_on)) fail("depends_on must be an array");
    if (c.status === "pending_dependency" && c.depends_on.length === 0) fail("pending_dependency needs depends_on");
    if (c.injection && !INJECTIONS.includes(c.injection.mechanism)) fail(`unknown injection ${c.injection.mechanism}`);
    if (c.status === "active") {
      if (!c.injection) fail("active cell needs an injection");
      if (c.measures.length === 0) fail("active cell needs measures");
      if (c.depends_on.length === 0) fail("active cell needs depends_on");
      if (c.baseline_scenario === null && !c.baseline_note) fail("active cell without a baseline scenario needs a baseline_note");
    }
    if (c.status === "na" && c.measures.length) fail("na cell must have no measures");
    if (c.status === "na" && c.injection) fail("na cell must have no injection");
    for (const x of c.measures) {
      if (x === null || typeof x !== "object") fail("measure must be an object");
      if (!VERDICTS.includes(x.verdict)) fail(`unknown verdict ${x.verdict}`);
      if (!x.quantity || !x.source) fail("measure needs quantity and source");
    }
    if (seen.has(id)) fail("duplicate id");
    seen.add(id);
  }
  if (cells.length !== EVENTS.length * ORIGINATORS.length * REACTORS.length) throw new Error(`expected ${EVENTS.length * ORIGINATORS.length * REACTORS.length} cells, got ${cells.length}`);
  return cells;
}

export function loadCells(path = CELLS_PATH) {
  return JSON.parse(readFileSync(path, "utf8"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  if (process.argv[2] === "build") {
    const cells = validateCells(buildCells());
    writeFileSync(CELLS_PATH, `${JSON.stringify(cells, null, 2)}\n`);
    const count = {};
    for (const c of cells) count[c.status] = (count[c.status] ?? 0) + 1;
    console.log(`wrote ${cells.length} cells`, count);
  } else {
    console.error("usage: node research/g32/cells.mjs build");
    process.exitCode = 2;
  }
}
