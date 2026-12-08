import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { listTemplates, paramSchema } from "../../research/freeway-template-registry.mjs";
import { validateMap } from "../../research/road-map.mjs";
import { compileScenario, writePackage } from "./compile.mjs";
import { checkPieceParams, describeTerminals, pieceCatalog, pieceForm, PIECE_NAMES, previewPiece, runConfiguration, standardsReport, terminalPlanPatch } from "./pieces.mjs";
import { runCore } from "./run-core.mjs";
import { validateScenario } from "./scenario.mjs";

const TYPES = listTemplates().map(row => row.type);
const scenarioOf = (template, params = {}, extra = {}) => ({ format: "junction-user-scenario-v1", id: `ic-${template}`, name: "交流道", nodes: [], roads: [], junctions: [],
  demand: { seed: 3, arrival: "poisson", entries: [] }, events: [], run: { duration_s: 60, engine: "cpp" }, pieces: [{ id: "p1", template, params, anchor: { x: 0, y: 0 } }], ...extra });

// One parameter set per type that breaks the design code (found by scanning the template's own parameters; the default set of five types already does).
const NON_CONFORMING = { diamond: { level_separation_m: 30 }, trumpet: {}, parclo_a2: { "mainline.design_speed_kph": 120 }, cloverleaf: {}, cloverleaf_cd: {}, directional_y: {},
  basketweave: { crossing_station_m: 1200 }, stack: { "elements.0.ramp_shift.radius_m": 500 }, turbine: { "elements.0.ramp_shift.radius_m": 500 }, spui: {},
  ddi: { level_separation_m: 30 }, double_c: { "mainline.design_speed_kph": 120 } };

// ---- task 1: pieces block and the compiler ---------------------------------------------------------------------------------------------------

test("UI-7 T1: the scenario file accepts a pieces block and keeps it; a file without one is unchanged", () => {
  const checked = validateScenario(scenarioOf("diamond", { "mainline.lanes": 3 }));
  assert.ok(checked.ok, JSON.stringify(checked.issues));
  assert.deepEqual(checked.scenario.pieces, [{ id: "p1", template: "diamond", params: { "mainline.lanes": 3 }, anchor: { x: 0, y: 0, z: 0, heading_rad: 0 } }]);
  const plain = validateScenario({ ...scenarioOf("diamond"), pieces: undefined });
  assert.equal("pieces" in plain.scenario, false);
  const empty = validateScenario({ ...scenarioOf("diamond"), pieces: [] });
  assert.equal("pieces" in empty.scenario, false);
});

test("UI-7 T1: a piece cannot share a scenario with roads, an ego, events or a second piece (each says why in plain words)", () => {
  const codes = raw => validateScenario(raw).issues.filter(row => row.level === "block").map(row => row.code);
  assert.deepEqual(codes({ ...scenarioOf("diamond"), nodes: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 50, y: 0 }], roads: [{ id: "r", from: "a", to: "b" }] }), ["pieces_with_roads"]);
  assert.deepEqual(codes({ ...scenarioOf("diamond"), events: [{ id: "w", kind: "weather", condition: "rain" }] }), ["pieces_with_events"]);
  const two = scenarioOf("diamond");
  two.pieces.push({ ...two.pieces[0], id: "p2" });
  assert.deepEqual(codes(two), ["too_many_pieces"]);
  const message = validateScenario({ ...scenarioOf("diamond"), nodes: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 50, y: 0 }], roads: [{ id: "r", from: "a", to: "b" }] }).issues.find(row => row.code === "pieces_with_roads").message;
  assert.match(message, /交流道/u);
});

test("UI-7 T1: a diamond compiles to a package whose map passes validateMap and the G12 standards checker", () => {
  const result = compileScenario(scenarioOf("diamond"));
  assert.ok(result.ok, JSON.stringify(result.report.issues));
  assert.deepEqual(Object.keys(result.files).sort(), ["arrivals.json", "manifest.json", "map.json", "signals.json"]);
  const map = JSON.parse(result.files["map.json"]);
  assert.doesNotThrow(() => validateMap(map));
  assert.equal(map.user_scenario.id, "ic-diamond");
  const [piece] = result.report.pieces;
  assert.equal(piece.template, "diamond");
  assert.equal(piece.standards.summary.fail, 0);
  assert.ok(piece.standards.summary.pass > 100);
  assert.equal(piece.standards.buildable, true);
  const manifest = JSON.parse(result.files["manifest.json"]);
  assert.equal(manifest.closed_loop.following, "leader-braking-v1");
  assert.deepEqual(manifest.closed_loop.freeway, runConfiguration("diamond").freeway);
  assert.equal(manifest.closed_loop.signals, "signals.json");
  assert.equal(manifest.source.dataset, "user-scenario");
  assert.ok(JSON.parse(result.files["arrivals.json"]).length > 50);
});

test("UI-7 T1: compiling twice gives identical files; the anchor moves the map and nothing else", () => {
  const a = compileScenario(scenarioOf("diamond")), b = compileScenario(scenarioOf("diamond"));
  assert.deepEqual(a.hashes, b.hashes);
  const moved = scenarioOf("diamond");
  moved.pieces[0].anchor = { x: 500, y: -200, z: 0, heading_rad: Math.PI / 2 };
  const m = compileScenario(moved);
  assert.ok(m.ok);
  assert.equal(m.hashes["arrivals.json"], a.hashes["arrivals.json"], "arrivals are by lane id, so they do not depend on where the piece stands");
  assert.notEqual(m.hashes["map.json"], a.hashes["map.json"]);
  const lane = id => JSON.parse(m.files["map.json"]).lanes.find(row => row.id === id).centerline_m[0];
  const home = JSON.parse(a.files["map.json"]).lanes.find(row => row.id === "EB-through-0").centerline_m[0];
  // a quarter turn about the origin, then the shift: (x, y) -> (500 - y, -200 + x)
  assert.ok(Math.abs(lane("EB-through-0")[0] - (500 - home[1])) < 1e-6 && Math.abs(lane("EB-through-0")[1] - (-200 + home[0])) < 1e-6);
});

test("UI-7 T1: the demand scale and the seed change the arrivals; the run length caps the demand time", () => {
  const base = JSON.parse(compileScenario(scenarioOf("diamond")).files["arrivals.json"]);
  const doubled = scenarioOf("diamond");
  doubled.pieces[0].demand_scale = 2;
  assert.ok(JSON.parse(compileScenario(doubled).files["arrivals.json"]).length > base.length * 1.5);
  assert.ok(base.every(row => row.tick <= 600), "60 s run: no arrival after the run ends");
  const seeded = scenarioOf("diamond", {}, { demand: { seed: 4, arrival: "poisson", entries: [] } });
  assert.notEqual(compileScenario(seeded).hashes["arrivals.json"], compileScenario(scenarioOf("diamond")).hashes["arrivals.json"]);
});

// ---- task 2: the parameter form --------------------------------------------------------------------------------------------------------------

test("UI-7 T2: every type has a name, and the form lists exactly the template's own parameters (nothing hand-written per type)", () => {
  const catalog = pieceCatalog();
  assert.deepEqual(catalog.map(row => row.type), TYPES);
  for (const row of catalog) { assert.ok(row.name_zh && row.summary_zh, row.type); assert.equal(row.runnable, true); }
  for (const type of TYPES) {
    const form = pieceForm(type);
    const keys = form.groups.flatMap(group => group.fields.map(field => field.key));
    assert.deepEqual(keys, paramSchema(type).fields.map(field => field.key), type);
    for (const group of form.groups) {
      assert.ok(group.title_zh);
      for (const field of group.fields) { assert.ok(field.label_zh && !/[()]\s*$/u.test(field.label_zh), `${type} ${field.key}: ${field.label_zh}`); assert.ok(Number.isFinite(field.default)); }
    }
  }
});

test("UI-7 T2: a speed in m/s is shown in km/h; counts are whole numbers from 1", () => {
  const fields = pieceForm("diamond").groups.flatMap(group => group.fields);
  const limit = fields.find(field => field.key === "mainline.speed_limit_mps");
  assert.equal(limit.unit_zh, "km/h");
  assert.equal(limit.display_scale, 3.6);
  assert.ok(Math.abs(limit.default * limit.display_scale - 100) < 1e-9);
  const lanes = fields.find(field => field.key === "mainline.lanes");
  assert.deepEqual([lanes.integer, lanes.min, lanes.unit_zh], [true, 1, "條"]);
});

test("UI-7 T2: parameter keys the template does not have, or that are not numbers, are named", () => {
  assert.deepEqual(checkPieceParams({ template: "diamond", params: { "mainline.lanes": 4 } }), []);
  assert.match(checkPieceParams({ template: "diamond", params: { "mainline.nope": 4 } })[0], /mainline\.nope/u);
  assert.match(checkPieceParams({ template: "diamond", params: { "mainline.lanes": Number.NaN } })[0], /數字/u);
  assert.match(checkPieceParams({ template: "roundabout", params: {} })[0], /roundabout/u);
  const compiled = compileScenario(scenarioOf("diamond", { "mainline.nope": 4 }));
  assert.equal(compiled.ok, false);
  assert.equal(compiled.report.issues.find(row => row.code === "bad_piece_params").piece, "p1");
});

test("UI-7 T2: a changed parameter changes the compiled map (the form value reaches the template)", () => {
  const three = compileScenario(scenarioOf("diamond"));
  const two = compileScenario(scenarioOf("diamond", { "mainline.lanes": 2 }));
  assert.ok(two.ok, JSON.stringify(two.report.issues));
  const count = result => JSON.parse(result.files["map.json"]).lanes.filter(lane => lane.element_role === "through" && lane.id.startsWith("EB-")).length;
  assert.equal(count(three), 3);
  assert.equal(count(two), 2);
  assert.ok(two.report.issues.some(row => row.code === "flows_skipped"), "the preset flows that used the third lane are skipped, and the report says so");
});

// ---- task 3: standards report, non-conforming sets still generate ---------------------------------------------------------------------

for (const type of TYPES) {
  test(`UI-7 T3 (${type}): a non-conforming parameter set still compiles; the failing rows are red, first, and in Traditional Chinese`, () => {
    const result = compileScenario(scenarioOf(type, NON_CONFORMING[type]));
    assert.ok(result.ok, JSON.stringify(result.report.issues));
    const [piece] = result.report.pieces;
    assert.ok(piece.standards.summary.fail > 0, `${type}: ${JSON.stringify(piece.standards.summary)}`);
    const rows = piece.standards.rows;
    const firstPass = rows.findIndex(row => !row.red);
    assert.ok(rows.slice(0, piece.standards.summary.fail).every(row => row.red && row.status === "fail"), "failing rows come first");
    assert.ok(firstPass < 0 || firstPass === piece.standards.summary.fail);
    for (const row of rows.filter(row => row.red)) {
      assert.match(row.status_zh, /不合規/u);
      assert.ok(row.item_zh && row.item_zh !== row.item, `translated: ${row.item}`);
      assert.ok(row.table, "names the table of the code");
    }
    const warn = result.report.issues.find(row => row.code === "standards_fail");
    assert.equal(warn.level, "warn", "a standards failure is a warning, not a block");
    assert.equal(result.report.summary.block, 0);
    assert.match(warn.message, new RegExp(String(piece.standards.summary.fail), "u"));
  });
}

test("UI-7 T3: every item of every template's default report has a Traditional Chinese name", () => {
  for (const type of TYPES) {
    const preview = previewPiece({ template: type, params: {} });
    assert.ok(preview.ok, type);
    for (const row of preview.standards.rows) assert.notEqual(row.item_zh, row.item, `${type}: ${row.item}`);
  }
});

test("UI-7 T3: a conforming set has no red row and no warning; rows keep value, limit and table", () => {
  const result = compileScenario(scenarioOf("diamond"));
  assert.equal(result.report.issues.filter(row => row.level !== "info").length, 0);
  const row = result.report.pieces[0].standards.rows[0];
  assert.deepEqual(Object.keys(row).sort(), ["cell", "comparison", "comparison_zh", "element_id", "item", "item_zh", "limit", "red", "status", "status_zh", "table", "value"]);
  assert.equal(standardsReport(undefined).rows.length, 0);
});

test("UI-7 T3: a set the template cannot build is refused with the reason, not a stack trace", () => {
  const result = compileScenario(scenarioOf("diamond", { level_separation_m: 3 }));
  assert.equal(result.ok, false);
  const block = result.report.issues.find(row => row.code === "piece_unbuildable");
  assert.equal(block.level, "block");
  assert.match(block.message, /沒辦法產生/u);
  assert.doesNotMatch(block.message, /\n|at .*\.mjs/u);
  const preview = previewPiece({ template: "diamond", params: { level_separation_m: 3 } });
  assert.equal(preview.ok, false);
  assert.match(preview.error, /沒辦法產生/u);
});

// ---- task 4: the signalised ends are editable junctions ---------------------------------------------------------------------------------------

test("UI-7 T4: the diamond's two signalised ends become junctions with a place, phases and the parameter key behind every number", () => {
  const preview = previewPiece({ template: "diamond", params: {} });
  assert.deepEqual(preview.terminals.map(row => row.id), ["T_S", "T_N"]);
  const south = preview.terminals[0];
  assert.ok(Math.abs(south.x) < 20 && south.y < -50 && south.z > 0, `T_S is on the cross road south of the freeway, up on the structure: ${south.x}, ${south.y}, ${south.z}`);
  assert.equal(south.cycle_s, 75);
  assert.equal(south.phases.length, 3);
  assert.equal(south.phases[1].keys.green_s, "terminal_plan.phases.1.green_s");
  assert.match(south.phases[0].label_zh, /直行/u);
  assert.deepEqual(south.shared_with, ["T_N"], "the two ends share one plan, and the form says so");
  const known = new Set(paramSchema("diamond").fields.map(field => field.key));
  for (const phase of south.phases) for (const key of Object.values(phase.keys)) assert.ok(known.has(key), key);
});

test("UI-7 T4: editing a phase of an end rewrites the plan: the cycle follows, and the signal timetable of the package changes", () => {
  const before = compileScenario(scenarioOf("diamond"));
  const terminal = before.report.pieces[0].terminals[0];
  const patch = terminalPlanPatch(terminal, { phases: [{ green_s: 40 }] });
  assert.deepEqual(patch, { "terminal_plan.phases.0.green_s": 40, "terminal_plan.cycle_s": 85 });
  const after = compileScenario(scenarioOf("diamond", patch));
  assert.ok(after.ok, JSON.stringify(after.report.issues));
  assert.equal(after.report.pieces[0].terminals[0].cycle_s, 85);
  assert.equal(after.report.pieces[0].terminals[0].phases[0].green_s, 40);
  assert.notEqual(after.hashes["signals.json"], before.hashes["signals.json"]);
  assert.deepEqual(terminalPlanPatch(terminal, { phases: [] }), {}, "no edit, no change");
  assert.deepEqual(terminalPlanPatch(terminal, { offset_s: 5 }), { "terminal_plan.offset_s": 5 });
});

test("UI-7 T4: the DDI's ends have a plan each (terminal_plans.<id>); types without a signal have no junction", () => {
  const ddi = previewPiece({ template: "ddi", params: {} }).terminals;
  assert.deepEqual(ddi.map(row => row.id), ["T_W", "T_E"]);
  assert.equal(ddi[0].keys.cycle_s, "terminal_plans.T_W.cycle_s");
  assert.deepEqual(ddi[0].shared_with, []);
  const patch = terminalPlanPatch(ddi[1], { phases: [{ yellow_s: 4 }] });
  assert.deepEqual(patch, { "terminal_plans.T_E.phases.0.yellow_s": 4, "terminal_plans.T_E.cycle_s": 61 });
  assert.ok(compileScenario(scenarioOf("ddi", patch)).ok);
  for (const type of ["trumpet", "cloverleaf", "cloverleaf_cd", "directional_y", "basketweave", "stack", "turbine"]) assert.deepEqual(previewPiece({ template: type, params: {} }).terminals, [], type);
  assert.deepEqual(previewPiece({ template: "spui", params: {} }).terminals.map(row => row.id), ["T_C"]);
});

// ---- the types on the C++ core -------------------------------------------------------------------------------------------------------------

test("UI-7: the preview carries lane centre lines with heights, in the piece's own frame", () => {
  const preview = previewPiece({ template: "diamond", params: {} });
  assert.ok(preview.ok);
  const lane = preview.lanes.find(row => row.id === "EB-through-0");
  assert.equal(lane.points.length, lane.z.length);
  assert.ok(preview.levels.max_z_m >= 7 && preview.levels.min_z_m === 0, "the cross road is a level above the freeway");
  assert.ok(Object.keys(PIECE_NAMES).length === 12);
});

for (const type of TYPES) {
  test(`UI-7 (${type}): compiles and the C++ core runs it to the end`, { skip: !process.env.JUNCTION_CORE_CLI }, async () => {
    const result = compileScenario(scenarioOf(type, {}, { run: { duration_s: 30, engine: "cpp" } }));
    assert.ok(result.ok, JSON.stringify(result.report.issues));
    const dir = mkdtempSync(join(tmpdir(), "ui7-"));
    try {
      const packageDir = writePackage(join(dir, "pkg"), result.files);
      const out = await runCore({ packageDir, replayPath: join(dir, "replay.jsonl") });
      assert.ok(out.ok, out.error);
      const frames = readFileSync(join(dir, "replay.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(line => line.type === "frame");
      assert.ok(frames.length >= 300, `${frames.length} frames`);
      assert.ok(frames.some(frame => frame.observation.agents.length > 10), "vehicles are on the road");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}
