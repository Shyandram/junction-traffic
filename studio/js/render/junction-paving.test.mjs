// The junction box of the multi-lane sandbox junction is paved without gaps: movement strips (min(lane width, 4.2 m)
// wide, as scene-builder paves them) plus any map.paved_areas cover every point of both road corridors between the
// stop lines. The single-lane default keeps its existing strips (5 m lanes, 4.2 m strips) and is not checked here.
import assert from "node:assert/strict";
import test from "node:test";
import { SCENARIOS, settingsFor } from "../../sandbox/scenarios.js";
import { densify, nearestStation } from "./geometry.js";
import { junctionFill } from "./junction-paving.js";

const junction = SCENARIOS.find(scene => scene.id === "junction");

function inside(polygon, [x, y]) {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i], [xj, yj] = polygon[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function holes(settings, step = 0.25) {
  const { map } = junction.create(settingsFor(junction, settings));
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const strips = map.movements.map(movement => ({ path: densify(movement.path_m, 2),
    half: (movement.width_m ?? Math.min(lanes.get(movement.incoming_lane_id).width_m, 4.2)) / 2 }));
  const span = (prefixes, axis) => {
    const values = map.lanes.filter(lane => prefixes.some(prefix => lane.id.startsWith(prefix)))
      .flatMap(lane => [...lane.left_boundary_m, ...lane.right_boundary_m]).map(point => point[axis]);
    return [Math.min(...values), Math.max(...values)];
  };
  // Each arm carries one approach's incoming lanes and the opposite approach's outgoing lanes.
  const arms = { south: span(["north-in", "south-out"], 0), north: span(["south-in", "north-out"], 0),
    west: span(["east-in", "west-out"], 1), east: span(["west-in", "east-out"], 1) };
  const stop = Math.abs(lanes.get(map.stop_lines[0].lane_id).centerline_m.at(-1)[1]);
  const within = (value, [lo, hi]) => value >= lo && value <= hi;
  const missing = [];
  // Cell centres, so no sample sits exactly on a road edge.
  for (let x = -stop + step / 2; x < stop; x += step) for (let y = -stop + step / 2; y < stop; y += step) {
    const onRoad = within(x, y < 0 ? arms.south : arms.north) || within(y, x < 0 ? arms.west : arms.east);
    if (!onRoad) continue;
    if (strips.some(strip => nearestStation(strip.path, [x, y]).distance <= strip.half)) continue;
    if ((map.paved_areas ?? []).some(area => inside(area.polygon_m, [x, y]))) continue;
    missing.push([x, y]);
  }
  return missing;
}

for (const settings of [{ lanesPerApproach: 2 }, { lanesPerApproach: 3 }, { leftTurnLane: "on" }, { lanesPerApproach: 2, leftTurnLane: "on" }, { lanesPerApproach: 3, leftTurnLane: "on" }]) {
  test(`junction box at ${JSON.stringify(settings)} has no unpaved gaps`, () => {
    const missing = holes(settings);
    assert.equal(missing.length, 0, `unpaved points, e.g. ${JSON.stringify(missing.slice(0, 5))}`);
  });
}

test("a small gap enclosed by the paths of an imported junction is paved, the open corners and large areas are not", () => {
  const ring = r => [[[-r, -r], [r, -r]], [[r, -r], [r, r]], [[r, r], [-r, r]], [[-r, r], [-r, -r]]].map(path => ({ path: path.map(p => [...p, 0]), width: 3 }));
  const covered = (gaps, x, y) => gaps.some(([a, b]) => x >= a[0] && x <= b[0] && y >= a[1] && y <= b[1]);
  const fill = junctionFill(ring(4));
  for (let x = -3.3; x <= 3.4; x += 0.3) for (let y = -3.3; y <= 3.4; y += 0.3) assert.ok(covered(fill, x, y), `${x},${y}`);
  for (const [a, b] of fill) assert.ok(a[0] > -5.5 && a[1] > -5.5 && b[0] < 5.5 && b[1] < 5.5, "nothing past the paths");
  assert.ok(!covered(junctionFill(ring(12)), 0, 0), "too large to be road");
  assert.ok(!covered(junctionFill(ring(4).slice(0, 3)), 0, 0), "open to one side");
});
