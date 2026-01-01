import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { compileScenario } from "../../builder/compile.mjs";
import { placeEgo } from "./builder-ego.js";
import { addEvent } from "./builder-events.js";
import { locateLane } from "./builder-lanes.js";
import { markersOf } from "./builder-markers.js";
import { drawBuilder } from "./builder-render.js";
import { laneGrades } from "./builder-speeds.js";
import { createView } from "./builder-view.js";

// A drawing context that records the colours strokes were made with.
function recorder() {
  const strokes = [];
  const state = {};
  const ctx = new Proxy({}, {
    get: (_, name) => (name in state ? state[name] : name === "measureText" ? () => ({ width: 10 }) : (..._args) => { if (name === "stroke") strokes.push(state.strokeStyle); }),
    set: (_, name, value) => { state[name] = value; return true; },
  });
  return { ctx, strokes };
}
const colors = Object.fromEntries(["base", "grid", "asphalt", "kerb", "lane", "centre", "ink", "muted", "green", "orange", "red", "cyan", "panel"].map(name => [name, `#${name}`]));

test("the canvas draws the ego, events and speed bands without error, one colour per grade", () => {
  let doc = JSON.parse(readFileSync(new URL("../../builder/fixtures/crossing.scenario.json", import.meta.url), "utf8"));
  const report = compileScenario(doc).report;
  const at = (x, y) => locateLane(doc, [x, y], { scale: 4 });
  doc = placeEgo(doc, at(60, -1.6), { report }).doc;
  doc = addEvent(doc, "breakdown", at(-80, 1.6), { report }).doc;
  doc = addEvent(doc, "closure", at(1.6, 60), { report }).doc;
  doc = addEvent(doc, "pedestrian", { road: "rs", s_m: 50 }).doc;
  const view = createView({ cx: 0, cy: 0, scale: 4, width: 800, height: 600 });
  const grades = laneGrades(doc, { "re:f0": 11, "rw:b0": 1 });
  const { ctx, strokes } = recorder();
  drawBuilder(ctx, { doc, view, colors, selection: { type: "ego" }, hover: null, drawing: null, cursor: null, tool: "select", report, markers: markersOf(doc, report), grades });
  assert.ok(strokes.includes("rgba(77, 217, 115, 0.75)"), "a free lane is green");
  assert.ok(strokes.includes("rgba(255, 77, 64, 0.85)"), "a jammed lane is red");
  assert.ok(strokes.includes("rgba(153, 158, 153, 0.35)"), "a lane with no vehicle is grey");
  const plain = recorder();
  drawBuilder(plain.ctx, { doc, view, colors, selection: null, hover: null, drawing: null, cursor: null, tool: "select", report });
  assert.ok(!plain.strokes.some(style => String(style).startsWith("rgba(77")), "no colouring without grades");
});
