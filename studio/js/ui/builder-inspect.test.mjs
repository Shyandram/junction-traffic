import assert from "node:assert/strict";
import test from "node:test";

import { compileScenario } from "../../builder/compile.mjs";
import { drawRoad, setControlType, setEntry, setLaneTurns, setPhaseGreen, setPhaseMovement, setRoad, setSignalPhases, setSignalTiming } from "./builder-edit.js";
import { CONTROL_OPTIONS, issuesForNode, manualCycle, phaseGrid, phasesFromReport, ROAD_FIELDS, roadAssumptions, roadFormValues, roadPatch, SIGNAL_FIELDS, signalPatch,
  signalValues, toggleTurn, toggleType, turnMatrix } from "./builder-inspect.js";
import { junctionAt, newScenario, nodeArms, nodeDegree, roadById } from "./builder-model.js";
import { snapPoint } from "./builder-snap.js";
import { assumptionRows, canSimulate, createLatest, issueCounts, reportRows, runFailureText, simulateBlocker, summaryText } from "./builder-validate.js";

function crossing() {
  let doc = newScenario({ id: "inspect" });
  for (const line of [[[-100, 0], [100, 0]], [[0, -100], [0, 100]]]) doc = drawRoad(doc, line.map(p => snapPoint(doc, p, { scale: 4 }))).doc;
  return doc;
}
const centreOf = doc => doc.nodes.find(node => nodeDegree(doc, node.id) === 4).id;
const apply = (doc, id, key, value) => setRoad(doc, id, roadPatch(roadById(doc, id), key, value));

test("road form: every field maps to a road edit and back", () => {
  let doc = crossing();
  const id = doc.roads[0].id;
  assert.deepEqual(ROAD_FIELDS.map(field => field.key), ["bld-flow", "bld-lanes", "bld-width", "bld-speed"]);
  assert.deepEqual(roadFormValues(roadById(doc, id)), { "bld-flow": "two", "bld-lanes": 1, "bld-width": 3.25, "bld-speed": 0 });
  assert.equal(roadAssumptions(roadById(doc, id))[0].status, "假設", "lane width not typed: labelled as an assumption");
  doc = apply(doc, id, "bld-lanes", 2).doc;
  assert.deepEqual(roadById(doc, id).lanes, { forward: 2, backward: 2 });
  doc = apply(doc, id, "bld-flow", "forward").doc;
  assert.deepEqual(roadById(doc, id).lanes, { forward: 2, backward: 0 });
  assert.equal(roadFormValues(roadById(doc, id))["bld-flow"], "forward");
  doc = apply(doc, id, "bld-lanes", 3).doc;
  assert.deepEqual(roadById(doc, id).lanes, { forward: 3, backward: 0 }, "a one-way road stays one-way when the count changes");
  doc = apply(doc, id, "bld-flow", "backward").doc;
  assert.deepEqual(roadById(doc, id).lanes, { forward: 0, backward: 3 });
  doc = apply(doc, id, "bld-flow", "two").doc;
  doc = apply(doc, id, "bld-width", 3.5).doc;
  assert.equal(roadAssumptions(roadById(doc, id)).length, 0);
  doc = apply(doc, id, "bld-speed", 50).doc;
  assert.ok(Math.abs(roadById(doc, id).speed_limit_mps - 50 / 3.6) < 1e-3);
  assert.equal(roadFormValues(roadById(doc, id))["bld-speed"], 50);
  doc = apply(doc, id, "bld-speed", 0).doc;
  assert.equal(roadById(doc, id).speed_limit_mps, undefined);
  assert.equal(roadPatch(roadById(doc, id), "bld-nothing", 1), null);
  assert.equal(apply(doc, id, "bld-lanes", 9).ok, false);
});

test("vehicle types and lane turns: toggles give the edit's argument", () => {
  let doc = crossing();
  const id = doc.roads[0].id;
  doc = setRoad(doc, id, toggleType(roadById(doc, id), "bus", false)).doc;
  assert.equal(roadById(doc, id).allowed_types.includes("bus"), false);
  doc = setRoad(doc, id, toggleType(roadById(doc, id), "bicycle", true)).doc;
  assert.ok(roadById(doc, id).allowed_types.includes("bicycle"));
  assert.equal(setRoad(doc, id, { allowed_types: [] }).ok, false);
  doc = setRoad(doc, id, { lanes: { forward: 2 } }).doc;
  assert.deepEqual(turnMatrix(roadById(doc, id), "forward"), [{ lane: 0, left: true, through: true, right: false }, { lane: 1, left: false, through: true, right: true }]);
  doc = setLaneTurns(doc, id, "forward", 1, toggleTurn(roadById(doc, id), "forward", 1, "left", true)).doc;
  assert.deepEqual(roadById(doc, id).turns.forward[1], ["left", "through", "right"]);
  assert.deepEqual(toggleTurn(roadById(doc, id), "forward", 1, "through", false), ["left", "right"]);
});

test("signal form: defaults are labelled 假設 until typed; timing reaches the file", () => {
  let doc = crossing();
  const id = centreOf(doc);
  doc = setControlType(doc, id, "signal").doc;
  assert.deepEqual(CONTROL_OPTIONS.map(row => row[0]), ["none", "priority", "yield", "stop", "all_way_stop", "signal"]);
  assert.deepEqual(SIGNAL_FIELDS.map(field => field.key), ["bld-green", "bld-yellow", "bld-allred", "bld-offset"]);
  let values = signalValues(junctionAt(doc, id));
  assert.deepEqual([values["bld-green"], values["bld-yellow"]], [{ value: 30, assumed: true }, { value: 3, assumed: true }]);
  doc = setSignalTiming(doc, id, signalPatch("bld-green", 18)).doc;
  doc = setSignalTiming(doc, id, signalPatch("bld-yellow", 4)).doc;
  values = signalValues(junctionAt(doc, id));
  assert.deepEqual([values["bld-green"], values["bld-yellow"], values["bld-allred"]], [{ value: 18, assumed: false }, { value: 4, assumed: false }, { value: 2, assumed: true }]);
  assert.equal(signalPatch("bld-none", 1), null);
});

test("phase table: seeding from the compiler's automatic phases, then editing, is reflected in the compiled cycle", () => {
  let doc = crossing();
  const id = centreOf(doc);
  const end = doc.nodes.find(node => nodeDegree(doc, node.id) === 1);
  doc = setEntry(doc, end.id, { vehicles_per_hour: 100 }).doc;
  doc = setControlType(doc, id, "signal").doc;
  const first = compileScenario({ ...doc, id: "ui3-phases" });
  assert.equal(first.ok, true);
  assert.equal(manualCycle(junctionAt(doc, id)), null, "automatic phases: the cycle comes from the report");
  const seed = phasesFromReport(first.report, id);
  assert.ok(seed.length >= 2);
  doc = setSignalPhases(doc, id, seed).doc;
  const grid = phaseGrid(doc, id);
  assert.equal(grid.columns.length, 12, "four approaches x left, through, right");
  assert.equal(grid.rows.length, seed.length);
  assert.deepEqual(grid.uncovered, [], "every movement is released in some phase");
  for (const [c] of grid.columns.entries()) assert.equal(grid.rows.filter(row => row.cells[c]).length, 1, "and in exactly one");
  const second = compileScenario({ ...doc, id: "ui3-phases" });
  assert.equal(second.report.signals[0].cycle_s, manualCycle(junctionAt(doc, id)));
  assert.equal(second.report.signals[0].cycle_s, first.report.signals[0].cycle_s, "same phases, same cycle as the automatic ones");
  doc = setPhaseGreen(doc, id, 0, 45).doc;
  const third = compileScenario({ ...doc, id: "ui3-phases" });
  assert.equal(third.report.signals[0].cycle_s, second.report.signals[0].cycle_s + 15);
  assert.equal(manualCycle(junctionAt(doc, id)), third.report.signals[0].cycle_s);
  // take a movement out of its phase: it shows as uncovered, and the report blocks on it
  const arm = nodeArms(doc, id)[0].road;
  doc = setPhaseMovement(doc, id, 0, arm, "through", false).doc;
  doc = setPhaseMovement(doc, id, 1, arm, "through", false).doc;
  const column = phaseGrid(doc, id).uncovered.find(col => col.road === arm && col.turn === "through");
  assert.ok(column);
  const blocked = compileScenario({ ...doc, id: "ui3-phases" });
  assert.equal(blocked.ok, false);
  assert.ok(blocked.report.issues.some(row => row.code === "movement_without_phase"));
  assert.ok(issuesForNode(blocked.report, id).length > 0);
  assert.equal(phasesFromReport(null, id), null);
});

test("validation panel model: counts, rows, and when the simulate button is off", () => {
  const doc = crossing();
  const result = compileScenario({ ...doc, id: "ui3-validate" });
  const report = result.report;
  const counts = issueCounts(report);
  assert.equal(counts.block, 0);
  assert.equal(summaryText(report), `${counts.warn} 警告　0 擋住`);
  const ready = { report, pending: false, running: false, serverOk: true, empty: false };
  assert.equal(simulateBlocker(ready), null);
  assert.equal(canSimulate(ready), true);
  assert.equal(canSimulate({ ...ready, pending: true }), false, "a check still running");
  assert.equal(canSimulate({ ...ready, running: true }), false);
  assert.equal(canSimulate({ ...ready, serverOk: false }), false);
  assert.equal(canSimulate({ ...ready, report: null }), false);
  assert.equal(canSimulate({ ...ready, empty: true }), false);
  const blocked = compileScenario({ ...setRoad(doc, doc.roads[0].id, { lanes: { forward: 1, backward: 0 } }).doc, id: "ui3-validate" });
  const withDemand = compileScenario({ ...setEntry(doc, doc.nodes.find(n => nodeDegree(doc, n.id) === 1).id, {}).doc, id: "ui3-validate" });
  assert.equal(issueCounts(withDemand.report).block, 0);
  const noExit = { ...blocked.report, issues: [{ level: "block", code: "x", message: "不通", path: "" }, ...blocked.report.issues], summary: {} };
  assert.match(simulateBlocker({ ...ready, report: noExit }), /擋住/);
  assert.equal(reportRows(noExit)[0].level, "block");
  assert.ok(assumptionRows(report).some(row => row.status === "假設"));
  assert.match(summaryText(null, { pending: true }), /檢查中/);
  assert.equal(summaryText(null, { empty: true }), "尚未畫路");
});

test("a failed run says why; the C++ core's refusal is shown and never retried on JS", () => {
  assert.equal(runFailureText({ ok: true }), null);
  assert.match(runFailureText({ ok: false, stage: "compile", report: { issues: [{ level: "block", message: "入口 a 到不了任何出口" }] } }), /編譯未通過：入口 a/);
  const refused = runFailureText({ ok: false, stage: "core", run: { ok: false, error: "conflict must join controlled movements", exit_code: 2 } });
  assert.match(refused, /C\+\+ 核心拒絕執行/);
  assert.match(refused, /不會退回 JS/);
  assert.match(refused, /conflict must join controlled movements/);
  assert.match(runFailureText({ ok: false, stage: "core", run: { error: "timeout", interrupted: true } }), /被中斷/);
});

test("only the newest answer counts", () => {
  const latest = createLatest();
  const a = latest.next(), b = latest.next();
  assert.equal(latest.isLatest(a), false);
  assert.equal(latest.isLatest(b), true);
});
