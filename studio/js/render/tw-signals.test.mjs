// Where the faces stand: signal-styles.test.mjs and, on the real places, signal-places.test.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { readSiteSnapshot, planSiteScenario } from "../../../research/site-scenario.mjs";
import { placeArea, selectSite } from "../../../research/site-selection.mjs";
import { PLACES } from "../places.js";
import { inPolygon } from "../country-coarse.js";
import { buildScenery, originOf } from "../scenery/osm-scenery.js";
import { inRoad } from "./fixtures/in-road.js";
import { STRIDE } from "./geometry.js";
import { buildScene } from "./scene-builder.js";
import { HORIZONTAL_FACE, equipmentFrame } from "./signal-lamps.js";
import { armPipe, inTaiwan } from "./tw-signals.js";

test("§203 and §220: red is on the driver's left, then yellow and green; the housing bottom clears 4.6-5.6 m", () => {
  assert.deepEqual(HORIZONTAL_FACE.lamps.map(([lamp]) => lamp), ["red", "yellow", "green"]);
  const at = equipmentFrame([0, 0, 0], 0);  // driver looks along +x, so the left is +y
  const sides = HORIZONTAL_FACE.lamps.map(([, lateral, height]) => at(0, lateral, height)[1]);
  assert.ok(sides[0] > sides[1] && sides[1] > sides[2]);
  const bottom = HORIZONTAL_FACE.height - HORIZONTAL_FACE.housing[2] / 2;
  assert.ok(bottom >= 4.6 && bottom <= 5.6);
  assert.ok([0.1, 0.125, 0.15].includes(HORIZONTAL_FACE.radius));
});

test("only maps in Taiwan get this layout", () => {
  const map = (lat, lon) => ({ coordinate_frame: { origin: { lat, lon } } });
  assert.equal(inTaiwan(map(25.006206, 121.312167)), true);
  assert.equal(inTaiwan(map(24.43, 118.32)), true);
  assert.equal(inTaiwan(map(24.48, 118.09)), false);  // Xiamen
  assert.equal(inTaiwan(map(51.5, -0.13)), false);
  assert.equal(inTaiwan({}), false);
});

// Real Hsinchu imports of the review of e917c650. Heads left out, by stop line (way:section) and position: a change detector, each
// because no spot clear of the road was found.
// Re-taken when streets without a bridge or underpass became level (research/site-road-heights.mjs): roads that had been drawn
// sunk or raised beside a junction are now in the way of a post there, and the spurious ones no longer are.
// 323735912:0 has no stop line since 2026-12-24: it lies inside the station junction.
const GAPS = { "24.8042956,120.9752485": ["323735912:3:0:forward:0 near"] };
const HSINCHU = ["24.799852,120.9681426", "24.8042956,120.9752485", "24.8017991,120.9708961", "24.8057097,120.9737401"];
// Two arms meet where their plan segments come within their two radii (scene-builder.js draws 0.075 m) at about one height.
function crossings(arms) {
  // Each arm as drawn: from its column to its elbow and on to its tip where it hangs from another arm's column.
  const drawn = ({ base, yaw, reach, column, elbow }) => { const tip = [base[0] - Math.sin(yaw) * (reach + 0.75), base[1] + Math.cos(yaw) * (reach + 0.75)];
    return column ? [[column, elbow], [elbow, tip]] : [[base, tip]]; };
  const root = arm => arm.column ?? arm.base, apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const off = (p, [a, b]) => { const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); };
  const turn = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const cross = ([p, q], [r, t]) => turn(p, q, r) * turn(p, q, t) < -1e-6 && turn(r, t, p) * turn(r, t, q) < -1e-6;
  // Arms of one column meet there and may run side by side from it; they may not cross.
  const meets = (s, t, joined) => cross(s, t) || !joined && Array.from({ length: 201 }, (_, n) => [0, 1].map(k => s[0][k] + (s[1][k] - s[0][k]) * n / 200)).some(p => off(p, t) < 0.14);
  return arms.flatMap((arm, i) => arms.map((_, k) => k).filter(k => k > i && Math.abs(arm.base[2] - arms[k].base[2]) < 0.3 &&
    drawn(arm).some(s => drawn(arms[k]).some(t => meets(s, t, apart(root(arm), root(arms[k])) < 0.01))))
    .map(k => [root(arm), root(arms[k])].map(p => p.map(v => +v.toFixed(1)))));
}
// Heads (case and visors, 5 cm to spare) that a pipe runs through, other than along the axis of a case of its own: [pipe's foot, head].
function pipedHeads({ twArms, signalHeads }) {
  const [depth, wide, high] = HORIZONTAL_FACE.housing, found = [];
  for (const { base, yaw, pipe } of twArms) for (const head of signalHeads.filter(head => head.kind === "vehicle")) {
    const own = Math.abs((head.base[0] - base[0]) * Math.cos(yaw) + (head.base[1] - base[1]) * Math.sin(yaw)) < 1e-6 && Math.hypot(head.base[0] - base[0], head.base[1] - base[1]) < 9.1;
    const c = Math.cos(head.yaw), s = Math.sin(head.yaw);
    const hit = pipe.slice(1).some((q, i) => Array.from({ length: 101 }, (_, n) => pipe[i].map((v, k) => v + (q[k] - v) * n / 100)).some(([x, y, z]) => {
      const forward = (x - head.base[0]) * c + (y - head.base[1]) * s, left = -(x - head.base[0]) * s + (y - head.base[1]) * c;
      // Its own: in front of the lenses, by more than 10 cm (the visors of a head turned to its own approach, back to back with another).
      if (own) return forward > -HORIZONTAL_FACE.depth - HORIZONTAL_FACE.hood[1] && forward < -HORIZONTAL_FACE.depth && Math.abs(left) < 0.45 && Math.abs(z - head.base[2] - HORIZONTAL_FACE.height) < 0.2;
      return forward > -HORIZONTAL_FACE.depth - HORIZONTAL_FACE.hood[1] - 0.05 && forward < depth / 2 + 0.05 && Math.abs(left) < wide / 2 + 0.05 && Math.abs(z - head.base[2] - HORIZONTAL_FACE.height) < high / 2 + 0.1;
    }));
    if (hit) found.push([base, head.base].map(p => p.map(v => +v.toFixed(1))));
  }
  return found;
}

test("the head sits at the end of its pipe, which rises from the post and levels out at the lamps' height", () => {
  const arm = { base: [10, 20, 1], yaw: 0, reach: 4, faces: [{ base: [10, 24, 1] }, { base: [10, 22.6, 1] }] }, { path, post } = armPipe(arm, [arm]);
  assert.deepEqual(path[0].map(v => +v.toFixed(3)), [10, 20, +(1 + post).toFixed(3)], "from the top of the post");
  assert.ok(post < HORIZONTAL_FACE.height - 0.5);
  const end = path.at(-1), bend = path.at(-2);
  assert.equal(end[2], 1 + HORIZONTAL_FACE.height);
  assert.ok(Math.abs(bend[2] - end[2]) < 1e-9 && path.every((p, i) => !i || p[2] >= path[i - 1][2] - 1e-9));
  // At the near side of the outermost case, not past the head.
  assert.ok(Math.abs(end[1] - (24 - HORIZONTAL_FACE.housing[1] / 2)) < 0.05);
  // A post that another arm shares goes on up, and the pipe is clamped to it.
  const other = { ...arm, base: [11, 20, 1], column: arm.base, elbow: [11, 22.6, 1], faces: [{ base: [11, 22.6, 1] }] };
  assert.ok(armPipe(arm, [arm, other]).post > HORIZONTAL_FACE.height);
  assert.deepEqual(armPipe(other, [arm, other]).path[0], [10, 20, 1 + HORIZONTAL_FACE.height]);
});

test("an arm runs over another arm's head that is in its way and comes down to its own", () => {
  const h = HORIZONTAL_FACE.height, arm = { base: [0, 0, 0], yaw: 0, reach: 6, faces: [{ base: [0, 6, 0], yaw: 0 }] }, other = y => ({ base: [5, y, 0], yaw: Math.PI / 2, reach: 5, faces: [{ base: [0, y, 0], yaw: Math.PI / 2 }] });
  const clear = armPipe(arm, [arm, { ...other(3), faces: [{ base: [3, 3, 0], yaw: Math.PI / 2 }] }]), over = armPipe(arm, [arm, other(3)]);
  assert.equal(clear.raised, false);
  assert.equal(over.raised, true);
  assert.deepEqual(over.path.at(-1), clear.path.at(-1), "its own head is not moved");
  for (const [, y, z] of over.path) if (y > 1 && y < 5) assert(z > h + HORIZONTAL_FACE.housing[2] / 2 + 0.1);
  assert(over.path.some(([, y, z]) => y > 4.5 && z > h + 0.4));
});

test("each lamp has a round visor all the way round it, dark inside, cut back below", () => {
  const map = { coordinate_frame: { origin: { lat: 25.006, lon: 121.312 } }, lanes: [{ id: "in", width_m: 3.5, centerline_m: [[-60, 0, 0], [0, 0, 0]] }],
    stop_lines: [{ id: "s", lane_id: "in", line_m: [[0, -1.75, 0], [0, 1.75, 0]] }], signal_groups: [{ id: "g", stop_line_ids: ["s"] }] };
  const built = buildScene({ map }), head = built.signalHeads[0], [, lateral, height] = head.face.lamps[0], c = Math.cos(head.yaw), s = Math.sin(head.yaw), data = built.opaque;
  const sides = new Map();
  for (let i = 0; i < data.length; i += STRIDE) {
    const x = data[i] - head.base[0], y = data[i + 1] - head.base[1], out = -(x * c + y * s) - head.face.depth, u = -x * s + y * c - lateral, v = data[i + 2] - head.base[2] - height, r = Math.hypot(u, v);
    if (r < head.face.radius - 0.001 || r > head.face.radius + 0.02 || out < 0.01) continue;
    const way = Math.round(Math.atan2(v, u) / (Math.PI / 4));
    sides.set(way, Math.max(sides.get(way) ?? 0, out));
  }
  const reach = way => sides.get(way) ?? sides.get(-way);
  assert.ok(reach(2) > 0.24 && reach(-2) !== undefined, JSON.stringify([...sides]));
  assert.ok(sides.get(-2) > 0.08 && sides.get(-2) < 0.15, `below: ${sides.get(-2)}`);
  assert.ok(sides.get(0) > 0.15 && reach(4) > 0.15, "both sides");
});

// Known, a change detector: heads planned nearly in one spot from one column, which no other run of the arm would part.
// place-hsinchu-station has three, below.
const PIPED = { "24.8042956,120.9752485": 2, "24.8017991,120.9708961": 2 };
for (const site of HSINCHU) test(`${site}: far faces 10 m on, near faces in sight of the line, no crossing arms`, async () => {
  const bytes = await readSiteSnapshot(new URL("../../fixtures/hsinchu-station-800x600.json", import.meta.url));
  const map = planSiteScenario(bytes, selectSite(site, 150).area, {}).map, built = buildScene({ map }), lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const local = head => {
    const stop = map.stop_lines.find(item => item.id === head.stopId), [a, b] = lanes.get(stop.lane_id).centerline_m.slice(-2), yaw = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const [dx, dy] = [0, 1].map(k => head.base[k] - (stop.line_m[0][k] + stop.line_m.at(-1)[k]) / 2);
    return { along: dx * Math.cos(yaw) + dy * Math.sin(yaw), left: -dx * Math.sin(yaw) + dy * Math.cos(yaw) };
  };
  const name = id => id.replace(/^stop:osm:/, ""), of = (way, position) => built.signalHeads.filter(head => head.position === position && name(head.stopId).startsWith(way)).map(local);
  for (const head of built.signalHeads.filter(head => head.position === "far-left")) assert(local(head).along > 9.95, `${name(head.stopId)} far face ${local(head).along.toFixed(1)} m on`);
  for (const head of built.signalHeads.filter(head => head.position === "far-left")) assert(local(head).along < 60, `${name(head.stopId)} far face ${local(head).along.toFixed(1)} m on`);
  assert.deepEqual(crossings(built.twArms), []);
  assert.equal(pipedHeads(built).length, PIPED[site] ?? 0, JSON.stringify(pipedHeads(built)));
  assert.deepEqual(built.twPosts.filter(base => inRoad(map, base)), []);
  if (site.startsWith("24.7998")) assert(of("96751429:0:0", "far-left").every(p => p.left < 20), JSON.stringify(of("96751429:0:0", "far-left")));
  // 1474610271 lies inside the station junction since 2026-12-24 (site-signal-clusters.mjs): no stop line or head there.
  for (const way of { "24.8017991,120.9708961": ["1457814139:0", "1306708559:1:0:forward"] }[site] ?? []) {
    const near = of(way, "near");
    assert(near.length === 1 && near[0].along >= -2.51, `${way} ${JSON.stringify(near)}`);
  }
  // Near faces no farther back than the nearest clear kerb (found by trying every station).
  // 330072044:12: up to 4 m back the right kerb is under the viaduct way 94694452 (deck at 6 m) and the left is level turns and the
  // paved junction. 6 m since 2026-12-24: that line stands 0.7 m further on. 323735912:0:0 had the same viaduct over its right kerb and level road on its left, at every station.
  for (const [way, back] of { "24.8042956,120.9752485": [["330072044:12", 6]], "24.8017991,120.9708961": [["775340580:0:0:forward", 1.5]] }[site] ?? [])
    assert(of(way, "near").every(p => p.along >= -back - 0.01), `${way} ${JSON.stringify(of(way, "near"))}`);
  assert.deepEqual(built.signalGaps.map(gap => `${name(gap.approach)} ${gap.head}`).sort(), GAPS[site] ?? []);
});

for (const site of HSINCHU) test(`${site}: no post in a mapped building of the same snapshot`, async () => {
  const bytes = await readSiteSnapshot(new URL("../../fixtures/hsinchu-station-800x600.json", import.meta.url));
  const map = planSiteScenario(bytes, selectSite(site, 150).area, {}).map, { buildings } = buildScenery(JSON.parse(bytes), originOf({ map }));
  const built = buildScene({ map }, { buildings });
  assert(buildings.length > 0);
  assert.deepEqual(built.twPosts.filter(([x, y]) => buildings.some(building => inPolygon(x, y, building.footprint))).map(p => p.map(v => +v.toFixed(1))), []);
  for (const head of built.signalHeads) assert(head.base.every(Number.isFinite));
});

test("in the Taiwanese places no arm runs through a head, and pedestrian heads stand off the road", () => {
  const found = {};
  for (const place of PLACES.filter(place => place.snapshots?.length)) {
    const bytes = readFileSync(new URL(`../../../${place.snapshots[0].path}`, import.meta.url)), { map } = planSiteScenario(bytes, placeArea(place), {});
    if (!inTaiwan(map)) continue;
    const { buildings, crossings } = buildScenery(JSON.parse(bytes), originOf({ map })), built = buildScene({ map }, { buildings, crossings }), walks = built.signalHeads.filter(head => head.derived);
    found[place.id] = pipedHeads(built);
    assert.deepEqual(walks.filter(head => inRoad(map, head.base)).map(head => head.groupId), [], place.id);
    console.log(place.id, "derived pedestrian heads", walks.length, "left out", JSON.stringify(Object.groupBy(built.signalGaps.filter(gap => gap.crossing), gap => gap.why ?? "no spot for this end")));
  }
  assert.ok(Object.keys(found).length >= 4);
  assert.deepEqual(Object.fromEntries(Object.entries(found).filter(([, list]) => list.length).map(([id, list]) => [id, list.length])), { "place-hsinchu-station": 3 }, JSON.stringify(found));
});

test("place-a05: no post stands on the drawn roads, and no head is given up to share a pole", async () => {
  const bytes = await readSiteSnapshot(new URL("../../../research/fixtures/place-a05/osm.json", import.meta.url));
  const map = planSiteScenario(bytes, selectSite("25.006206,121.312167", 150).area, {}).map, { buildings, road_data } = buildScenery(JSON.parse(bytes), originOf({ map }));
  const [plain, drawn] = [{ buildings }, { buildings, streets: road_data }].map(options => buildScene({ map }, options));
  assert.deepEqual(drawn.twArms.filter(arm => drawn.carriageway.contains(arm.base, -0.1)), []);
  // Since 2026-12-24 the west arm's lanes run on past the selection's edge, so neither scene takes a corner spot in that road and
  // no post has to stand short of its stop line. A change detector.
  assert.equal(plain.signalFallbacks.length, 0);
  assert.deepEqual(drawn.signalGaps, plain.signalGaps, "no head is given up to share a pole");
  assert.deepEqual(drawn.signalFallbacks, []);
  // Poles this close read as a fault: one column carries both arms. The arms and their heads stay where they were planned.
  const near = built => built.twPosts.flatMap((a, i) => built.twPosts.slice(i + 1).map(b => Math.hypot(a[0] - b[0], a[1] - b[1]))).filter(d => d < 2.5);
  assert.deepEqual(near(drawn), []);
  assert.deepEqual(near(plain), []);
  assert.deepEqual(pipedHeads(drawn), []);
  const shared = drawn.twArms.filter(arm => arm.column);
  assert.equal(drawn.twPosts.length + shared.length, drawn.twArms.length);
  // None since 2026-12-24: with the lines behind their crossings, no corner has two posts near enough to be one.
  assert.ok(shared.length === 0 && shared.every(arm => drawn.twPosts.some(post => post === arm.column) && Math.hypot(arm.base[0] - arm.column[0], arm.base[1] - arm.column[1]) < 2.5));
});

test("place-taipei-songjiang: no face hangs inside a mapped building (a post may stand clear while its arm reaches in)", async () => {
  const bytes = await readSiteSnapshot(new URL("../../../research/fixtures/place-taipei-songjiang/osm.json", import.meta.url));
  const map = planSiteScenario(bytes, selectSite("25.058,121.5332", 150).area, {}).map, { buildings } = buildScenery(JSON.parse(bytes), originOf({ map }));
  const built = buildScene({ map }, { buildings });
  const inside = built.signalHeads.filter(head => head.kind === "vehicle" && buildings.some(b => !(b.min_height > 5.6) && inPolygon(head.base[0], head.base[1], b.footprint)));
  assert.deepEqual(pipedHeads(built), []);
  assert.deepEqual(inside.map(head => `${head.stopId} ${head.position} ${head.base.slice(0, 2).map(v => v.toFixed(1))}`), []);
});
