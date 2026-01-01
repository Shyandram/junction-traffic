import assert from "node:assert/strict";
import test from "node:test";
import { SCENARIOS, settingsFor } from "../../sandbox/scenarios.js";
import { createHash } from "node:crypto";
import { CENTRE_LINE_CURVE_RADIUS_M, CENTRE_LINE_VOLUME_VPD, MARKING_SPEC, centreLineRuns, curveRuns, planLaneMarkings } from "./road-markings.js";
import { laneGeometry } from "./scene-builder.js";

function plan(id, overrides = {}) {
  const scenario = SCENARIOS.find(scene => scene.id === id);
  const { map } = scenario.create(settingsFor(scenario, overrides));
  const geometries = new Map(map.lanes.map(lane => [lane.id, laneGeometry(lane)]));
  return { map, ...planLaneMarkings(map, geometries) };
}
const count = (lines, style) => lines.filter(line => line.style === style).length;

test("marking dimensions follow 道路交通標誌標線號誌設置規則", () => {
  assert.deepEqual(MARKING_SPEC.centre_dashed, { color: "yellow", width: 0.10, dash: [4, 6], source: "§181" });
  assert.deepEqual(MARKING_SPEC.centre_double, { color: "yellow", width: 0.10, gap: 0.10, dash: null, source: "§165" });
  assert.deepEqual(MARKING_SPEC.lane_dashed, { color: "white", width: 0.10, dash: [4, 6], source: "§182" });
  assert.deepEqual(MARKING_SPEC.edge, { color: "white", width: 0.15, dash: null, source: "§183" });
});

test("a two-way street 6 m or wider gets one yellow dashed centre line, white edge lines and its shoulders", () => {
  const { lines, shoulders } = plan("obstacle");
  assert.equal(count(lines, "centre_dashed"), 1, "the centre is painted once, not once per direction");
  assert.equal(count(lines, "centre_double"), 0);
  assert.equal(count(lines, "edge"), 2, "only the two outer edges are white");
  assert.deepEqual(shoulders.map(item => [item.laneId, item.width]).sort(), [["east", 0.8], ["west", 0.8]]);
});

test("a two-way road narrower than 6 m has no centre line", () => {
  const { lines } = plan("narrow", { roadWidth: 4.6, bridgeWidth: 3.4 });
  assert.equal(count(lines, "centre_dashed") + count(lines, "centre_double"), 0);
  const wide = plan("narrow", { roadWidth: 7, bridgeWidth: 3.4 });
  assert(count(wide.lines, "centre_dashed") >= 2, "both approach sections get a centre line; the 3.4 m bridge does not");
});

test("opposite junction approaches that are never crossed meet at a double yellow line", () => {
  const { lines } = plan("junction");
  assert(count(lines, "centre_double") >= 8, "each of the four arms has a double line (two strokes)");
  assert.equal(count(lines, "centre_double") % 2, 0);
  assert.equal(count(lines, "centre_dashed"), 0);
});

test("same-direction lanes are split by one white dashed lane line", () => {
  const { lines } = plan("crash");
  assert.equal(count(lines, "lane_dashed"), 1);
  assert.equal(count(lines, "edge"), 2);
});

test("maps without sandbox lane links keep solid edges on both sides of every lane", () => {
  const lane = (id, y) => ({ id, centerline_m: [[0, y, 0], [100, y, 0]], width_m: 3.5 });
  const map = { lanes: [lane("a", 0), lane("b", 3.5)] };
  const geometries = new Map(map.lanes.map(item => [item.id, laneGeometry(item)]));
  const { lines, shoulders } = planLaneMarkings(map, geometries);
  assert.equal(count(lines, "edge"), 4);
  assert.equal(lines.length, 4);
  assert.deepEqual(shoulders, []);
});

// ---- §181 for 5-6 m roads: curves under 120 m radius, declared crests, 400+ veh/day ----
const lengthOfLine = points => points.slice(1).reduce((sum, point, i) => sum + Math.hypot(point[0] - points[i][0], point[1] - points[i][1]), 0);

// A two-way road of the given total width whose axis is `lead` m straight, a left arc of `radius` and `angle` radians,
// then `lead` m straight. Lane "a" runs along the axis' right side, "b" back along its left, so they share the axis.
function twoWayRoad({ width, radius = null, angle = Math.PI / 2, lead = 60, extraA = {}, extraB = {}, step = 5 }) {
  const axis = [];
  for (let s = 0; s <= lead; s += 10) axis.push([s, 0, 0]);
  if (radius) {
    const n = Math.round(angle * radius / step);
    for (let k = 1; k <= n; k++) {
      const t = angle * k / n;
      axis.push([lead + radius * Math.sin(t), radius * (1 - Math.cos(t)), 0]);
    }
    const end = axis.at(-1);
    const dir = [Math.cos(angle), Math.sin(angle)];
    for (let s = 10; s <= lead; s += 10) axis.push([end[0] + dir[0] * s, end[1] + dir[1] * s, 0]);
  } else axis.push([lead + 40, 0, 0]);
  const shifted = side => axis.map((point, i) => {
    const a = axis[Math.max(0, i - 1)];
    const b = axis[Math.min(axis.length - 1, i + 1)];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return [point[0] + (-(b[1] - a[1]) / len) * side * width / 4, point[1] + ((b[0] - a[0]) / len) * side * width / 4, 0];
  });
  const lane = (id, centerline, other, extra) => ({ id, centerline_m: centerline, width_m: width / 2, opposite_lane_id: other, ...extra });
  return { lanes: [lane("a", shifted(-1), "b", extraA), lane("b", shifted(1).reverse(), "a", extraB)] };
}
function centrePlan(map) {
  const geometries = new Map(map.lanes.map(item => [item.id, laneGeometry(item)]));
  const { lines } = planLaneMarkings(map, geometries);
  return lines.filter(line => line.style === "centre_dashed");
}

test("§181 thresholds are the article's: 5-6 m roads, curves under 120 m, 400 veh/day", () => {
  assert.equal(CENTRE_LINE_CURVE_RADIUS_M, 120);
  assert.equal(CENTRE_LINE_VOLUME_VPD, 400);
});

test("a 5.5 m road with a 100 m radius curve gets the dashed centre line along the curve only", () => {
  const dashed = centrePlan(twoWayRoad({ width: 5.5, radius: 100 }));
  assert.equal(dashed.length, 1);
  const curveLength = 100 * Math.PI / 2;
  const length = lengthOfLine(dashed[0].points);
  assert(length > curveLength * 0.8 && length < curveLength + 40, `dashed run ${length} m covers the curve, not the straights`);
});

test("the same 5.5 m road at 150 m radius gets no centre line", () => {
  assert.equal(centrePlan(twoWayRoad({ width: 5.5, radius: 150 })).length, 0);
  assert.equal(centrePlan(twoWayRoad({ width: 5.5 })).length, 0);
});

test("a 5.5 m road declared crest gets the dashed line, on either lane of the pair", () => {
  const whole = centrePlan(twoWayRoad({ width: 5.5, extraA: { crest: true } }));
  assert.equal(whole.length, 1);
  assert(Math.abs(lengthOfLine(whole[0].points) - 100) < 1e-6);
  assert.equal(centrePlan(twoWayRoad({ width: 5.5, extraB: { crest: true } })).length, 1);
  assert.equal(centrePlan(twoWayRoad({ width: 5.5, extraA: { crest: false } })).length, 0);
  assert.equal(centrePlan(twoWayRoad({ width: 5.5, extraA: { crest: "yes" } })).length, 0, "only true declares a crest");
});

test("daily_volume_vpd of the pair totalling 400 or more draws the line; below does not", () => {
  assert.equal(centrePlan(twoWayRoad({ width: 5.5, extraA: { daily_volume_vpd: 400 } })).length, 1);
  assert.equal(centrePlan(twoWayRoad({ width: 5.5, extraA: { daily_volume_vpd: 399 } })).length, 0);
  assert.equal(centrePlan(twoWayRoad({ width: 5.5, extraA: { daily_volume_vpd: 250 }, extraB: { daily_volume_vpd: 150 } })).length, 1);
  assert.equal(centrePlan(twoWayRoad({ width: 5.5, extraA: { daily_volume_vpd: "900" } })).length, 0, "only numbers count");
});

test("roads under 5 m never get the line from these conditions; 6 m roads keep their existing line", () => {
  assert.equal(centrePlan(twoWayRoad({ width: 4.9, radius: 50, extraA: { crest: true, daily_volume_vpd: 9999 } })).length, 0);
  assert.equal(centrePlan(twoWayRoad({ width: 5, extraA: { crest: true } })).length, 1, "5 m is inside the 5-6 m range");
  assert.equal(centrePlan(twoWayRoad({ width: 6 })).length, 1);
});

test("an explicit left_marking on the lane still wins over the §181 conditions", () => {
  const dashed = centrePlan(twoWayRoad({ width: 5.5, extraA: { crest: true, left_marking: "none" } }));
  assert.equal(dashed.length, 0);
});

test("curveRuns: arcs under the radius give station runs, straights and gentle arcs give none", () => {
  const arc = (radius, step = 5) => {
    const pts = [[0, 0, 0], [50, 0, 0]];
    const n = Math.round(Math.PI / 2 * radius / step);
    for (let k = 1; k <= n; k++) pts.push([50 + radius * Math.sin(Math.PI / 2 * k / n), radius * (1 - Math.cos(Math.PI / 2 * k / n)), 0]);
    pts.push([50 + radius, radius + 50, 0]);
    return pts;
  };
  assert.equal(curveRuns(arc(100), 120).length, 1);
  assert.deepEqual(curveRuns(arc(150), 120), []);
  assert.deepEqual(curveRuns([[0, 0, 0], [200, 0, 0]], 120), []);
  const [run] = curveRuns(arc(100), 120);
  assert(run.from_m >= 40 && run.to_m <= 50 + 100 * Math.PI / 2 + 60 && run.to_m > run.from_m + 100);
  // dense noisy sampling of a straight road does not read as a curve
  const noisy = Array.from({ length: 200 }, (_, i) => [i, ((i * 7) % 5) * 0.02, 0]);
  assert.deepEqual(curveRuns(noisy, 120), []);
});

test("centreLineRuns returns left_marking-shaped runs, or null when no condition holds", () => {
  const lane = { id: "x", centerline_m: [[0, 0, 0], [100, 0, 0]], crest: true };
  assert.deepEqual(centreLineRuns(lane, null, 100), [{ style: "centre_dashed", from_m: 0, to_m: 100 }]);
  assert.equal(centreLineRuns({ id: "x", centerline_m: [[0, 0, 0], [100, 0, 0]] }, null, 100), null);
});

test("existing sandbox scenes (defaults, and the narrow road at 3.6, 4.6, 6 and 7 m) mark byte-identically to before", () => {
  const out = [];
  for (const scenario of SCENARIOS) {
    const variants = [{}];
    if (scenario.id === "narrow") for (const roadWidth of [3.6, 4.6, 6, 7]) variants.push({ roadWidth });
    for (const variant of variants) {
      const { map } = scenario.create(settingsFor(scenario, variant));
      out.push([scenario.id, variant, planLaneMarkings(map, new Map(map.lanes.map(item => [item.id, laneGeometry(item)])))]);
    }
  }
  // Captured on the commit before the §181 conditions were added.
  assert.equal(createHash("sha256").update(JSON.stringify(out)).digest("hex"), "6d4adec16147793fa5c5318c9f54d59b748d70b08f3365d3cec3fd92f807ca94");
});

test("the narrow mountain road at 5.5 m gains dashes on its sub-120 m curves (the other lines at 5.5 m match the pre-change output, checked by hand)", () => {
  const scenario = SCENARIOS.find(scene => scene.id === "narrow");
  const linesAt = roadWidth => {
    const { map } = scenario.create(settingsFor(scenario, { roadWidth }));
    return planLaneMarkings(map, new Map(map.lanes.map(item => [item.id, laneGeometry(item)]))).lines;
  };
  const [narrow, mid] = [linesAt(4.6), linesAt(5.5)];
  assert.equal(count(narrow, "centre_dashed"), 0);
  assert(count(mid, "centre_dashed") >= 2, "curves on the 5.5 m mountain road are painted");
});
