import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { previewPiece, terminalPlanPatch } from "../../builder/pieces.mjs";
import { compileScenario } from "../../builder/compile.mjs";
import { createController, selectionInfo } from "./builder-controller.js";
import { standardsRowText } from "./builder-piece-inspector.js";
import { createHistory } from "./builder-history.js";
import { canonical, newScenario } from "./builder-model.js";
import { addPiece, createPreviewCache, hitPiece, pieceShape, removePiece, resetPieceParams, setPieceAnchor, setPieceDemandScale, setPieceParam, setPieceParams, setPieceTemplate,
  toLocal, toolBlocker, toWorld } from "./builder-pieces.js";
import { createView, worldToScreen } from "./builder-view.js";

const sha = doc => createHash("sha256").update(canonical(doc)).digest("hex");
const withPiece = (extra = {}) => addPiece(newScenario({ id: "ic" }), { template: "diamond", x: 100, y: 50, ...extra }).doc;

test("UI-7: adding a piece gives it an id and an anchor; a second piece or a piece beside roads is refused with the reason", () => {
  const added = addPiece(newScenario({ id: "ic" }), { template: "diamond", x: 100.123, y: 50 });
  assert.equal(added.ok, true);
  assert.equal(added.id, "ic1");
  assert.deepEqual(added.doc.pieces, [{ id: "ic1", template: "diamond", params: {}, anchor: { x: 100.12, y: 50, z: 0, heading_rad: 0 } }]);
  const second = addPiece(added.doc, { template: "trumpet" });
  assert.deepEqual([second.ok, second.reason], [false, "piece_has_piece"]);
  const withRoad = { ...newScenario(), roads: [{ id: "r1" }] };
  assert.equal(addPiece(withRoad, { template: "diamond" }).reason, "piece_has_roads");
  assert.match(toolBlocker(added.doc, "piece"), /已經有一個交流道/u);
  assert.match(toolBlocker(added.doc, "draw"), /不能|還不能/u);
  assert.equal(toolBlocker(added.doc, "select"), null);
  assert.equal(toolBlocker(newScenario(), "draw"), null);
  assert.match(toolBlocker(withRoad, "piece"), /一般道路/u);
});

test("UI-7: a parameter equal to the default is not written; reset and template change clear the overrides; edits never mutate the old document", () => {
  const doc = withPiece();
  const before = sha(doc);
  const a = setPieceParam(doc, "ic1", "mainline.lanes", 4, 3).doc;
  assert.deepEqual(a.pieces[0].params, { "mainline.lanes": 4 });
  assert.equal(sha(doc), before);
  assert.deepEqual(setPieceParam(a, "ic1", "mainline.lanes", 3, 3).doc.pieces[0].params, {});
  assert.equal(setPieceParam(a, "ic1", "x", Number.NaN, 1).reason, "bad_number");
  assert.deepEqual(setPieceParams(a, "ic1", { "mainline.lanes": null, "crossing_station_m": 1400 }).doc.pieces[0].params, { crossing_station_m: 1400 });
  assert.deepEqual(resetPieceParams(a, "ic1").doc.pieces[0].params, {});
  const other = setPieceTemplate(a, "ic1", "trumpet").doc.pieces[0];
  assert.deepEqual([other.template, other.params], ["trumpet", {}]);
  assert.equal(setPieceDemandScale(doc, "ic1", 1.5).doc.pieces[0].demand_scale, 1.5);
  assert.equal("demand_scale" in setPieceDemandScale(setPieceDemandScale(doc, "ic1", 1.5).doc, "ic1", 1).doc.pieces[0], false);
  assert.equal(setPieceDemandScale(doc, "ic1", 11).reason, "bad_number");
  assert.equal("pieces" in removePiece(doc, "ic1").doc, false);
  assert.equal(setPieceAnchor(doc, "zz", { x: 1 }).reason, "unknown_piece");
});

test("UI-7: the editor's file with a piece is a valid scenario for the compiler", () => {
  const doc = setPieceParam(withPiece(), "ic1", "mainline.lanes", 2, 3).doc;
  const result = compileScenario(doc);
  assert.ok(result.ok, JSON.stringify(result.report.issues));
  assert.equal(result.report.pieces[0].id, "ic1");
});

test("UI-7: a piece is placed by its anchor: a quarter turn and the shift, and back", () => {
  const anchor = { x: 10, y: 20, z: 0, heading_rad: Math.PI / 2 };
  const world = toWorld(anchor, [3, 4]);
  assert.ok(Math.abs(world[0] - 6) < 1e-9 && Math.abs(world[1] - 23) < 1e-9);
  const back = toLocal(anchor, world);
  assert.ok(Math.abs(back[0] - 3) < 1e-9 && Math.abs(back[1] - 4) < 1e-9);
});

test("UI-7: the server's preview becomes a shape; a pointer finds a lane of it, a signalised end first, nothing far away", () => {
  const preview = previewPiece({ template: "diamond", params: {} });
  const shape = pieceShape(preview, { x: 1000, y: 0, z: 0, heading_rad: 0 });
  assert.ok(shape.lanes.length > 20 && shape.lanes.some(lane => lane.upper) && shape.lanes.some(lane => !lane.upper));
  assert.equal(shape.terminals.length, 2);
  assert.equal(pieceShape({ ok: false }, {}), null);
  const pieces = [{ id: "ic1", shape }];
  const lane = shape.lanes.find(row => row.id === "EB-through-0");
  const onLane = lane.points[Math.floor(lane.points.length / 2)];
  const mid = [onLane[0], onLane[1]];
  assert.deepEqual(hitPiece(pieces, mid, { scale: 2 }), { type: "piece", id: "ic1" });
  const end = shape.terminals[0];
  assert.deepEqual(hitPiece(pieces, [end.x, end.y], { scale: 2 }), { type: "terminal", piece: "ic1", id: end.id });
  assert.equal(hitPiece(pieces, [5000, 5000], { scale: 2 }), null);
});

test("UI-7: the preview cache asks once for a new piece, waits for typing to settle, keeps the last good shape when an edit is refused", async () => {
  const calls = [], timers = [];
  let answer = { ok: true, lanes: [], terminals: [], standards: { summary: { fail: 0 } } };
  const changes = [];
  const cache = createPreviewCache({ fetchPreview: async body => { calls.push(body); return answer; }, onChange: id => changes.push(id), setTimer: fn => { timers.push(fn); return timers.length; }, clearTimer: id => { timers[id - 1] = null; } });
  const piece = { id: "ic1", template: "diamond", params: {}, anchor: { x: 0, y: 0, z: 0, heading_rad: 0 } };
  cache.sync([piece]);
  cache.sync([piece]);
  assert.equal(timers.length, 1, "the same piece asks once");
  await timers[0]();
  assert.equal(calls.length, 1);
  assert.equal(cache.preview("ic1").ok, true);
  // two quick edits: only the second is sent
  cache.sync([{ ...piece, params: { a: 1 } }]);
  cache.sync([{ ...piece, params: { a: 2 } }]);
  assert.equal(timers[1], null, "the first edit's timer was cancelled");
  answer = { ok: false, error: "不能蓋" };
  await timers[2]();
  assert.deepEqual(calls.at(-1).params, { a: 2 });
  assert.equal(cache.get("ic1").error, "不能蓋");
  assert.equal(cache.preview("ic1").ok, true, "the last good answer is kept");
  assert.equal(cache.pending(), false);
  // a late answer for an older edit is dropped
  cache.sync([]);
  assert.equal(cache.get("ic1"), null);
  assert.equal(changes.length, 2);
});

test("UI-7: standards rows read in plain words with the table they come from; failing ones are red and listed first", () => {
  const preview = previewPiece({ template: "trumpet", params: {} });
  const fails = preview.standards.rows.filter(row => row.red);
  assert.ok(fails.length === 2);
  assert.match(standardsRowText(fails[0]), /規範表/u);
  assert.match(standardsRowText({ item_zh: "路肩寬（下限）", element_id: null, value: 1.8, limit: 0.5, comparison_zh: "不小於", table: "4.3.5", cell: "路肩最小 0.5 m" }), /路肩寬（下限）：值 1.8，限值 不小於 0.5，規範表 4.3.5（路肩最小 0.5 m）/u);
});

// ---- the canvas controller ------------------------------------------------------------------------------------------------------------

function setup(preview = previewPiece({ template: "diamond", params: {} })) {
  const history = createHistory(newScenario({ id: "ctl" }));
  const view = createView({ cx: 0, cy: 0, scale: 0.2, width: 800, height: 600 });
  let shapes = [];
  const controller = createController({ history, view, getPieces: () => shapes });
  const refreshShapes = () => { shapes = (history.doc.pieces ?? []).map(piece => ({ id: piece.id, shape: pieceShape(preview, piece.anchor) })); };
  history.reset(history.doc);
  const at = (x, y) => { const [sx, sy] = worldToScreen(controller.state.view, [x, y]); return { x: sx, y: sy, button: 0 }; };
  const click = (x, y) => { controller.pointerDown(at(x, y)); controller.pointerUp(at(x, y)); };
  return { history, controller, at, click, refreshShapes };
}

test("UI-7: the 交流道 tool puts a piece where it is clicked, selects it, and goes back to 選取; undo takes it away", () => {
  const { history, controller, click } = setup();
  const start = sha(history.doc);
  controller.setPieceType("trumpet");
  controller.setTool("piece");
  click(120, -40);
  assert.equal(history.doc.pieces.length, 1);
  assert.equal(history.doc.pieces[0].template, "trumpet");
  assert.ok(Math.abs(history.doc.pieces[0].anchor.x - 120) < 3 && Math.abs(history.doc.pieces[0].anchor.y + 40) < 3);
  assert.deepEqual(controller.state.selection, { type: "piece", id: "ic1" });
  assert.equal(controller.state.tool, "select");
  assert.equal(selectionInfo(history.doc, controller.state.selection).type, "piece");
  controller.key({ key: "z", ctrl: true });
  assert.equal(sha(history.doc), start, "undo returns the file to what it was, byte for byte");
  controller.key({ key: "z", ctrl: true, shift: true });
  assert.equal(history.doc.pieces.length, 1);
});

test("UI-7: dragging a piece moves its anchor as one undo step; Delete removes it", () => {
  const { history, controller, at, click, refreshShapes } = setup();
  controller.setTool("piece");
  click(0, 0);
  refreshShapes();
  const before = sha(history.doc);
  const lane = pieceShape(previewPiece({ template: "diamond", params: {} }), history.doc.pieces[0].anchor).lanes.find(row => row.id === "EB-through-0");
  const [px, py] = lane.points[Math.floor(lane.points.length / 2)];
  controller.pointerDown(at(px, py));
  for (let i = 1; i <= 4; i++) controller.pointerMove(at(px + i * 25, py + i * 10));
  controller.pointerUp(at(px + 100, py + 40));
  const moved = history.doc.pieces[0].anchor;
  assert.ok(Math.abs(moved.x - 100) < 4 && Math.abs(moved.y - 40) < 4, JSON.stringify(moved));
  controller.key({ key: "z", ctrl: true });
  assert.equal(sha(history.doc), before, "one undo undoes the whole drag");
  controller.select({ type: "piece", id: "ic1" });
  controller.key({ key: "Delete" });
  assert.equal(history.doc.pieces, undefined);
  assert.equal(controller.state.selection, null);
});

test("UI-7: the tools that do not fit are refused with the reason, and the selected tool does not change", () => {
  const { history, controller } = setup();
  controller.setTool("piece");
  controller.pointerDown({ x: 400, y: 300, button: 0 });
  controller.pointerUp({ x: 400, y: 300, button: 0 });
  assert.equal(history.doc.pieces.length, 1);
  controller.setTool("draw");
  assert.equal(controller.state.tool, "select");
  assert.match(controller.state.message, /交流道/u);
  controller.setTool("piece");
  assert.match(controller.state.message, /已經有一個交流道/u);
});

test("UI-7: the view fits the piece, and a terminal clicked with the junction tool is selected as a junction", () => {
  const { history, controller, at, refreshShapes } = setup();
  controller.setTool("piece");
  controller.pointerDown({ x: 400, y: 300, button: 0 });
  controller.pointerUp({ x: 400, y: 300, button: 0 });
  refreshShapes();
  const shape = pieceShape(previewPiece({ template: "diamond", params: {} }), history.doc.pieces[0].anchor);
  const before = controller.state.view.scale;
  controller.fit();
  assert.notEqual(controller.state.view.scale, before);
  controller.setTool("junction");
  const end = shape.terminals[0];
  const spot = at(end.x, end.y);
  const [sx, sy] = worldToScreen(controller.state.view, [end.x, end.y]);
  controller.pointerDown({ ...spot, x: sx, y: sy });
  assert.deepEqual(controller.state.selection, { type: "terminal", piece: "ic1", id: end.id });
  assert.equal(selectionInfo(history.doc, controller.state.selection).terminal, end.id);
});

test("UI-7 T4 (editor side): a phase edit written through the editor reaches the compiled signals", () => {
  const doc = withPiece();
  const terminal = previewPiece({ template: "diamond", params: {} }).terminals[0];
  const edited = setPieceParams(doc, "ic1", terminalPlanPatch(terminal, { phases: [{ green_s: 36 }] })).doc;
  assert.deepEqual(edited.pieces[0].params, { "terminal_plan.phases.0.green_s": 36, "terminal_plan.cycle_s": 81 });
  assert.equal(compileScenario(edited).report.pieces[0].terminals[0].cycle_s, 81);
  assert.notEqual(compileScenario(edited).hashes["signals.json"], compileScenario(doc).hashes["signals.json"]);
});
