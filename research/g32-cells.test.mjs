import test from "node:test";
import assert from "node:assert/strict";
import { buildCells, validateCells, loadCells, EVENTS, ORIGINATORS, REACTORS, STATUSES, VERDICTS, INJECTIONS } from "./g32/cells.mjs";

const by = (id) => buildCells().find((c) => c.id === id);

test("g32 384 unique cells with id event.originator.reactor", () => {
  const c = buildCells();
  assert.equal(c.length, 384);
  assert.equal(new Set(c.map((x) => x.id)).size, 384);
  const count = (status) => c.filter((x) => x.status === status).length;
  assert.deepEqual({ active: count("active"), na: count("na"), pending_mechanism: count("pending_mechanism"), pending_dependency: count("pending_dependency") },
    { active: 32, na: 87, pending_mechanism: 96, pending_dependency: 169 });
});
test("g32 cell enums have the specified sizes", () => {
  assert.equal(EVENTS.length * ORIGINATORS.length * REACTORS.length, 384);
  assert.deepEqual(STATUSES, ["active", "na", "pending_mechanism", "pending_dependency"]);
  assert.ok(VERDICTS.includes("band_median"));
  assert.equal(INJECTIONS.length, 7);
});
test("g32 committed cells.json equals buildCells()", () => assert.deepEqual(loadCells(), buildCells()));
test("g32 status invariants", () => {
  for (const c of buildCells()) {
    if (c.status === "na" || c.status.startsWith("pending")) assert.ok(c.reason, c.id);
    if (c.status === "pending_dependency") assert.ok(c.depends_on.length > 0, c.id);
    if (c.status === "active") assert.ok(c.injection && c.measures.length > 0 && c.depends_on.length > 0, c.id);
    if (c.status === "na") assert.deepEqual(c.measures, [], c.id);
    for (const x of c.measures) assert.ok(VERDICTS.includes(x.verdict) && x.source, c.id);
    if (c.injection) assert.ok(INJECTIONS.includes(c.injection.mechanism), c.id);
    if (c.baseline_scenario === null && c.status === "active") assert.ok(c.baseline_note, c.id);
  }
});
test("g32 spec spot checks", () => {
  assert.equal(by("E1.ego.same_lane_rear").status, "active");
  assert.equal(by("E1.ego.same_lane_rear").injection.mechanism, "physics.moving-scripted-pose");
  assert.deepEqual(by("E1.ego.same_lane_rear").depends_on, ["R1", "R2"]);
  assert.equal(by("E1.ego.same_lane_rear").baseline_scenario, "e1-ego-offset");
  assert.equal(by("E1.nb_side.adjacent_lane").baseline_scenario, null);
  assert.deepEqual(by("E2.nb_side.same_lane_rear").depends_on, ["R1", "R2", "R3", "1b"]);
  assert.equal(by("E2.nb_side.same_lane_rear").measures.find((x) => x.quantity === "brake_onset_rel_t0_s").verdict, "range_band");
  assert.deepEqual(by("E3.nb_front.same_lane_rear").depends_on, ["R3", "R4", "1b"]);
  const e4 = by("E4.nb_front.same_lane_rear");
  assert.equal(e4.status, "pending_dependency");
  assert.deepEqual(e4.depends_on, ["G27-1b", "D14", "G7"]);
  assert.deepEqual(e4.measures.map((x) => x.quantity).sort(), ["brake_onset_vs_urgency", "decel_vs_capability", "jerk_vs_own_trait"]);
  assert.equal(e4.measures.find((x) => x.quantity === "brake_onset_vs_urgency").verdict, "range_band");
  assert.equal(by("E1.oncoming.same_lane_rear").status, "pending_mechanism");
  assert.deepEqual(by("E7.pedestrian.adjacent_lane").depends_on, ["G16"]);
  assert.deepEqual(by("E1.motorcycle.pedestrian").depends_on, ["G6", "G16"]);
  assert.equal(by("E2.nb_side.ego").status, "na");
  assert.equal(by("E6.ego.ego").status, "active");
  assert.equal(by("E7.nb_front.ego").status, "pending_dependency");
  assert.deepEqual(by("E8.nb_front.same_lane_rear").depends_on, ["R8"]);
  assert.equal(by("E8.nb_front.same_lane_rear").status, "active");
  assert.equal(by("E8.nb_front.oncoming").status, "pending_dependency");
  assert.deepEqual(by("E8.nb_front.oncoming").depends_on, ["R8"]);
});
test("g32 cell rule order, baselines and existing scripts", () => {
  assert.equal(by("E7.oncoming.motorcycle").status, "pending_mechanism");
  assert.deepEqual(by("E7.ego.same_lane_rear").depends_on, ["P3"]);
  assert.equal(by("E7.ego.same_lane_rear").status, "pending_dependency");
  assert.equal(by("E4.nb_rear.same_lane_rear").status, "na");
  assert.equal(by("E4.ego.same_lane_rear").status, "pending_dependency");
  assert.equal(by("E3.nb_front.same_lane_rear").baseline_scenario, "e3-cut-out");
  assert.equal(by("E3.nb_front.same_lane_rear").injection.existing_script, "research/corridor-roadside-demo.mjs");
  assert.equal(by("E7.nb_side.adjacent_lane").baseline_scenario, "pileup");
  assert.equal(by("E7.nb_side.adjacent_lane").injection.existing_script, "research/corridor-pileup-demo.mjs");
  assert.equal(by("E5.nb_front.same_lane_rear").injection.existing_script, "research/corridor-disabled-vehicle-demo.mjs");
  assert.equal(by("E5.nb_front.same_lane_rear").baseline_scenario, null);
  assert.equal(by("E2.ego.same_lane_rear").baseline_scenario, "e2-cut-in");
  assert.deepEqual(by("E6.ego.ego").measures.map((x) => x.quantity), ["yaw_drift_rad", "lateral_drift_m"]);
  assert.equal(by("E6.ego.ego").injection.mechanism, "tyre_deflation");
  assert.equal(by("E1.ego.same_lane_rear").measures.find((x) => x.quantity === "r157_wander_trigger_m").verdict, "implementation_check");
  assert.ok(buildCells().every((c) => c.measures.every((x) => x.verdict !== "band_median")));
});
test("g32 validateCells rejects a cell missing its reason or with an unknown verdict", () => {
  const c = buildCells();
  c[0] = { ...c.find((x) => x.status === "na"), reason: null };
  assert.throws(() => validateCells(c), /reason/);
  const d = buildCells();
  d.find((x) => x.measures.length).measures[0].verdict = "bogus";
  assert.throws(() => validateCells(d), /verdict/);
  assert.doesNotThrow(() => validateCells(buildCells()));
});
test("g32 validateCells gives named errors for null or missing fields and an na cell with an injection", () => {
  const withNull = buildCells(); withNull[3] = null;
  assert.throws(() => validateCells(withNull), /cell #3: cell must be an object/);
  const noMeasures = buildCells(); delete noMeasures[5].measures;
  assert.throws(() => validateCells(noMeasures), /measures must be an array/);
  const naInjection = buildCells(); const na = naInjection.find((x) => x.status === "na");
  na.injection = { mechanism: "tyre_deflation", existing_script: null };
  assert.throws(() => validateCells(naInjection), /na cell must have no injection/);
});
test("g32 cell depends_on arrays are not shared between cells, E2 t0 is the lane-line crossing, E7 lists recovery time", () => {
  const a = by("E1.ego.same_lane_rear"), b = by("E1.nb_side.adjacent_lane");
  assert.notEqual(a.depends_on, b.depends_on);
  const cells = buildCells();
  cells.find((x) => x.id === "E1.ego.same_lane_rear").depends_on.push("X");
  assert.deepEqual(cells.find((x) => x.id === "E1.nb_side.adjacent_lane").depends_on, ["R1", "R2"]);
  assert.equal(by("E2.ego.same_lane_rear").measures.find((x) => x.quantity === "brake_onset_rel_t0_s").reference_event, "body_edge_crosses_lane_line");
  assert.ok(by("E7.nb_front.same_lane_rear").measures.some((x) => x.quantity === "recovery_time_s" && x.verdict === "record_only"));
  assert.ok(!by("E7.nb_front.same_lane_rear").measures.some((x) => /output field of the existing pileup demo/.test(x.source)));
});
