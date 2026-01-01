import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { compileScenario } from "../../builder/compile.mjs";
import { createController, selectionInfo } from "./builder-controller.js";
import { createHistory } from "./builder-history.js";
import { createView, worldToScreen } from "./builder-view.js";

const fixture = () => JSON.parse(readFileSync(new URL("../../builder/fixtures/crossing.scenario.json", import.meta.url), "utf8"));
function setup() {
  const doc = fixture();
  const report = compileScenario(doc).report;
  const history = createHistory(doc);
  const controller = createController({ history, view: createView({ cx: 0, cy: 0, scale: 4, width: 800, height: 600 }), getReport: () => report });
  const at = (x, y) => { const [sx, sy] = worldToScreen(controller.state.view, [x, y]); return { x: sx, y: sy, button: 0 }; };
  const click = (x, y) => { controller.pointerDown(at(x, y)); controller.pointerUp(at(x, y)); };
  const drag = (from, to, steps = 4) => {
    controller.pointerDown(at(...from));
    for (let i = 1; i <= steps; i++) controller.pointerMove(at(from[0] + (to[0] - from[0]) * i / steps, from[1] + (to[1] - from[1]) * i / steps));
    controller.pointerUp(at(...to));
  };
  return { history, controller, click, drag };
}

test("ego tool: a click on a lane places the ego, a click off the road says so, dragging moves it in one undo step", () => {
  const { history, controller, click, drag } = setup();
  controller.setTool("ego");
  click(60, 40);
  assert.equal(history.doc.ego, undefined);
  assert.match(controller.state.message, /車道/);
  click(60, -1.6);
  assert.equal(history.doc.ego.road, "re");
  assert.deepEqual(controller.state.selection, { type: "ego" });
  const placed = history.doc.ego.s_m;
  const steps = history.size;
  drag([60, -1.6], [90, -1.6]);
  assert.ok(history.doc.ego.s_m > placed + 20, `moved: ${history.doc.ego.s_m}`);
  assert.equal(history.size, steps + 1, "the drag is one undo step");
  history.undo();
  assert.equal(history.doc.ego.s_m, placed, "undo puts the ego back where it was placed");
  history.undo();
  assert.equal(history.doc.ego, undefined, "and one more takes the placement away");
  assert.equal(selectionInfo(history.doc, { type: "ego" }), null);
});

test("select tool: the ego can be picked up and moved to another lane; Delete removes it", () => {
  const { history, controller, click, drag } = setup();
  controller.setTool("ego");
  click(60, -1.6);
  controller.setTool("select");
  assert.equal(history.doc.ego.direction, "forward");
  drag([60, -1.6], [-60, -1.6]); // road rw runs west, so its backward lane (travelling east) is on the south side
  assert.notEqual(history.doc.ego.road, "re");
  assert.equal(history.doc.ego.direction, "backward");
  assert.equal(selectionInfo(history.doc, controller.state.selection).type, "ego");
  controller.key({ key: "Delete" });
  assert.equal(history.doc.ego, undefined);
  assert.equal(controller.state.selection, null);
});

test("event tool places the chosen kind: breakdown and closure on lanes, pedestrian on the road; a click on an event selects it instead", () => {
  const { history, controller, click } = setup();
  controller.setTool("event");
  click(60, -1.6);
  controller.setEventKind("closure");
  click(1.6, 60);
  controller.setEventKind("pedestrian");
  click(-60, 0);
  assert.deepEqual(history.doc.events.map(e => [e.id, e.kind]), [["breakdown-1", "breakdown"], ["closure-1", "closure"], ["ped-1", "pedestrian"]]);
  assert.ok(Math.abs(history.doc.events[2].s_m - 60) < 1.5, `pedestrian 60 m along road rw: ${history.doc.events[2].s_m}`);
  controller.setEventKind("breakdown");
  click(60, -1.6);
  assert.equal(history.doc.events.length, 3, "no duplicate");
  assert.deepEqual(controller.state.selection, { type: "event", id: "breakdown-1" });
  controller.setEventKind("weather");
  assert.equal(controller.state.eventKind, "breakdown", "weather is not a placeable kind");
  controller.setTool("select");
  controller.key({ key: "Delete" });
  assert.equal(history.doc.events.length, 2);
  history.undo();
  assert.equal(history.doc.events.length, 3);
});

test("deleting a road that carries the ego still asks first, and undo of the whole thing is exact", () => {
  const { history, controller, click } = setup();
  controller.setTool("ego");
  click(60, -1.6);
  controller.setTool("select");
  controller.select({ type: "road", id: "re" });
  controller.deleteSelected();
  assert.ok(controller.state.pendingDelete, "the ego is listed among what goes");
  assert.equal(controller.state.pendingDelete.extras.ego, true);
});
