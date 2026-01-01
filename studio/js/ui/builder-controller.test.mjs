import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { createController, selectionInfo } from "./builder-controller.js";
import { junctionCorners } from "./builder-corners.js";
import { setControlType } from "./builder-edit.js";
import { createHistory } from "./builder-history.js";
import { canonical, newScenario, nodeDegree } from "./builder-model.js";
import { createView, worldToScreen } from "./builder-view.js";

const sha = doc => createHash("sha256").update(canonical(doc)).digest("hex");

function setup() {
  const history = createHistory(newScenario({ id: "ctl" }));
  const view = createView({ cx: 0, cy: 0, scale: 4, width: 800, height: 600 });
  const controller = createController({ history, view });
  const at = (x, y, extra = {}) => { const [sx, sy] = worldToScreen(controller.state.view, [x, y]); return { x: sx, y: sy, button: 0, ...extra }; };
  const click = (x, y, extra) => { controller.pointerDown(at(x, y, extra)); controller.pointerUp(at(x, y, extra)); };
  const drag = (from, to, steps = 4) => {
    controller.pointerDown(at(...from));
    for (let i = 1; i <= steps; i++) controller.pointerMove(at(from[0] + (to[0] - from[0]) * i / steps, from[1] + (to[1] - from[1]) * i / steps));
    controller.pointerUp(at(...to));
  };
  // draw tool: click the points, then click the last point again (a double click) to finish
  const draw = (...points) => {
    controller.setTool("draw");
    for (const p of points) { controller.pointerMove(at(...p)); click(...p); }
    controller.pointerMove(at(...points.at(-1)));
    click(...points.at(-1));
  };
  return { history, controller, at, click, drag, draw };
}

test("drawing a crossing with synthetic pointer events, then undoing back one step at a time", () => {
  const { history, controller, draw } = setup();
  const start = sha(history.doc);
  draw([-100, 0], [100, 0]);
  assert.equal(history.doc.roads.length, 1);
  const afterFirst = sha(history.doc);
  draw([0, -100], [0, 100]);
  assert.equal(history.doc.roads.length, 4);
  assert.ok(history.doc.nodes.some(node => nodeDegree(history.doc, node.id) === 4), "one junction with four arms");
  assert.equal(controller.state.drawing, null);
  assert.equal(controller.state.selection.type, "road");
  controller.key({ key: "z", ctrl: true });
  assert.equal(sha(history.doc), afterFirst, "undo returns to the canvas before the last road");
  assert.equal(history.doc.roads.length, 1);
  controller.key({ key: "Z", ctrl: true, shift: true });
  assert.equal(history.doc.roads.length, 4, "redo");
  controller.key({ key: "z", ctrl: true });
  controller.key({ key: "z", ctrl: true });
  assert.equal(sha(history.doc), start);
});

test("Enter finishes a road, Escape cancels it, and the live length and azimuth are reported", () => {
  const { history, controller, click, at } = setup();
  controller.setTool("draw");
  click(0, 0);
  controller.pointerMove(at(30, 40));
  const info = controller.drawingInfo;
  assert.ok(Math.abs(info.segment_m - 50) < 0.1);
  assert.ok(Math.abs(info.azimuth_deg - 36.87) < 0.1, "north is 0 degrees, clockwise");
  click(30, 40);
  controller.key({ key: "Escape" });
  assert.equal(controller.state.drawing, null);
  assert.equal(history.doc.roads.length, 0);
  click(0, 0); click(30, 40);
  assert.equal(controller.key({ key: "Enter" }), true);
  assert.equal(history.doc.roads.length, 1);
});

test("snapping while drawing: a click near a node joins it, Alt turns that off, grid rounds the point", () => {
  const { history, controller, draw, click, at } = setup();
  draw([-100, 0], [100, 0]);
  controller.setGrid(5);
  controller.setTool("draw");
  controller.pointerMove(at(100.4, 1.2));
  assert.equal(controller.state.cursor.kind, "node");
  controller.pointerMove(at(48.3, 22.9, { alt: true }));
  assert.equal(controller.state.cursor.kind, "free");
  controller.pointerMove(at(48.3, 40));
  assert.deepEqual([controller.state.cursor.x, controller.state.cursor.y, controller.state.cursor.kind], [50, 40, "grid"]);
  draw([100, 0], [160, 50]);
  assert.equal(history.doc.nodes.length, 3, "the new road starts at the existing end node");
});

test("select tool: click selects, dragging a node moves it as one undo step, dropping it on another node joins them", () => {
  const { history, controller, draw, click, drag } = setup();
  draw([-100, 0], [0, 0]);
  draw([0, 0], [100, 0]);
  controller.setTool("select");
  click(-100, 0);
  assert.deepEqual(controller.state.selection, { type: "node", id: history.doc.nodes[0].id });
  const before = history.size;
  drag([-100, 0], [-100, 40]);
  assert.equal(history.size, before + 1, "the drag is one history step");
  assert.deepEqual([history.doc.nodes[0].x, history.doc.nodes[0].y], [-100, 40]);
  controller.key({ key: "z", ctrl: true });
  assert.equal(history.doc.nodes[0].y, 0);
  // drop the west end onto the east end: one node fewer
  const nodes = history.doc.nodes.length;
  drag([-100, 0], [100, 0]);
  assert.equal(history.doc.nodes.length, nodes - 1);
});

test("clicking empty ground clears the selection and dragging it pans; the wheel zooms about the pointer", () => {
  const { history, controller, draw, click, at } = setup();
  draw([-50, 0], [50, 0]);
  controller.setTool("select");
  click(0, 0);
  assert.equal(controller.state.selection.type, "road");
  const cx = controller.state.view.cx;
  controller.pointerDown(at(0, 100));
  assert.equal(controller.state.selection, null);
  controller.pointerMove({ ...at(0, 100), x: at(0, 100).x + 40, y: at(0, 100).y });
  controller.pointerUp(at(0, 100));
  assert.ok(controller.state.view.cx < cx, "dragging right moves the view window left");
  const before = controller.state.view.scale;
  controller.wheel({ x: 400, y: 300, deltaY: -100 });
  assert.ok(controller.state.view.scale > before);
  controller.wheel({ x: 400, y: 300, deltaY: 100 });
  assert.ok(Math.abs(controller.state.view.scale - before) < 1e-9);
  assert.equal(history.size, 1, "view changes are not edits");
  controller.select({ type: "road", id: history.doc.roads[0].id });
  controller.pointerDown({ ...at(0, 0), button: 2 });
  controller.pointerMove({ ...at(0, 0), x: 500, y: 350 });
  controller.pointerUp(at(0, 0));
  assert.equal(controller.state.selection.type, "road", "a right-button drag pans without touching the selection");
});

test("double click on a road adds a middle point, on a middle point removes it; middle points can be dragged", () => {
  const { history, controller, draw, drag, at } = setup();
  draw([-50, 0], [50, 0]);
  controller.setTool("select");
  controller.doubleClick(at(10, 1));
  assert.equal(history.doc.roads[0].via.length, 1);
  assert.deepEqual(controller.state.selection, { type: "via", road: history.doc.roads[0].id, index: 0 });
  drag([10, 0], [10, 25]);
  assert.deepEqual(history.doc.roads[0].via, [[10, 25]]);
  controller.doubleClick(at(10, 25));
  assert.deepEqual(history.doc.roads[0].via, []);
});

test("delete: Delete key removes the selection; a delete that takes demand entries along asks first", () => {
  const { history, controller, draw, click } = setup();
  draw([-100, 0], [100, 0]);
  draw([0, -100], [0, 100]);
  const ends = history.doc.nodes.filter(node => nodeDegree(history.doc, node.id) === 1);
  controller.setTool("entry");
  click(ends[0].x, ends[0].y);
  assert.equal(history.doc.demand.entries.length, 1);
  assert.equal(controller.state.selection.id, ends[0].id);
  controller.setTool("select");
  click(ends[1].x, ends[1].y);
  controller.key({ key: "Delete" });
  assert.equal(history.doc.roads.length, 3, "a road with nothing attached goes at once");
  // now the road that carries the entry
  const road = history.doc.roads.find(row => row.from === ends[0].id || row.to === ends[0].id);
  controller.select({ type: "road", id: road.id });
  const size = history.size;
  controller.key({ key: "Delete" });
  assert.equal(history.size, size, "nothing deleted yet");
  assert.deepEqual(controller.state.pendingDelete.extras.entries, [`in-${ends[0].id}`]);
  controller.cancelDelete();
  assert.equal(controller.state.pendingDelete, null);
  controller.key({ key: "Delete" });
  assert.equal(controller.confirmDelete(), true);
  assert.equal(history.doc.demand.entries.length, 0);
  assert.equal(history.doc.roads.length, 2);
  controller.key({ key: "z", ctrl: true });
  assert.equal(history.doc.demand.entries.length, 1, "undo brings road and entry back together");
});

test("the delete tool deletes what it clicks; the entry tool only works on road ends", () => {
  const { history, controller, draw, click } = setup();
  draw([-100, 0], [100, 0]);
  controller.setTool("entry");
  click(0, 0);
  assert.match(controller.state.message, /端點/);
  controller.setTool("delete");
  click(0, 0);
  assert.equal(history.doc.roads.length, 0);
  assert.equal(history.doc.nodes.length, 0, "the ends of a deleted road go with it");
});

test("junction tool and corner handles: selecting a junction and dragging a corner handle writes the radius", () => {
  const { history, controller, draw, click, at, drag } = setup();
  draw([-100, 0], [100, 0]);
  draw([0, -100], [0, 100]);
  const centre = history.doc.nodes.find(node => nodeDegree(history.doc, node.id) === 4);
  controller.setTool("junction");
  controller.select(null);
  click(50, 0);
  assert.equal(controller.state.selection, null, "a plain road is not a junction");
  click(0, 0);
  assert.deepEqual(controller.state.selection, { type: "node", id: centre.id });
  controller.setTool("select");
  history.execute("signal", d => setControlType(d, centre.id, "signal"));
  const [corner] = junctionCorners(history.doc, centre.id);
  const before = history.size;
  drag(corner.handle, [corner.handle[0] + corner.bisector[0] * 3, corner.handle[1] + corner.bisector[1] * 3]);
  assert.equal(history.size, before + 1);
  const radii = history.doc.junctions[0].corner_radii;
  assert.ok(radii[corner.key] > 8, `the corner now has radius ${radii?.[corner.key]}`);
  assert.equal(Object.keys(radii).length, 1);
  void at;
});

test("Tab cycles through the objects; arrow keys and +/- move the view; unknown keys are left alone", () => {
  const { history, controller, draw } = setup();
  draw([-50, 0], [50, 0]);
  controller.select(null);
  controller.key({ key: "Tab" });
  assert.equal(controller.state.selection.type, "node");
  controller.key({ key: "Tab" });
  controller.key({ key: "Tab" });
  assert.equal(controller.state.selection.type, "road");
  controller.key({ key: "Tab", shift: true });
  assert.equal(controller.state.selection.type, "node");
  const view = controller.state.view;
  assert.equal(controller.key({ key: "ArrowRight" }), true);
  assert.ok(controller.state.view.cx > view.cx);
  controller.key({ key: "+" });
  assert.ok(controller.state.view.scale > view.scale);
  assert.equal(controller.key({ key: "q" }), false);
  controller.key({ key: "Escape" });
  assert.equal(controller.state.selection, null);
  void history;
});

test("fit shows the whole drawing; selection info; refresh drops a selection that is gone", () => {
  const { history, controller, draw } = setup();
  draw([-300, -100], [300, 100]);
  controller.fit();
  const [sx, sy] = worldToScreen(controller.state.view, [300, 100]);
  assert.ok(sx <= controller.state.view.width && sy >= 0);
  const road = history.doc.roads[0];
  controller.select({ type: "road", id: road.id });
  assert.equal(selectionInfo(history.doc, controller.state.selection).road.id, road.id);
  history.undo();
  controller.refresh();
  assert.equal(controller.state.selection, null);
  assert.equal(selectionInfo(history.doc, null), null);
});
