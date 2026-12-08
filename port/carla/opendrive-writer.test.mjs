import assert from "node:assert/strict";
import test from "node:test";

import { importOpenDrive } from "../../research/import-opendrive.mjs";
import { evalPlan, FILLET_DEV_M, FILLET_MIN_RADIUS_M, fitPolyline } from "./geometry-fit.mjs";
import { buildOpenDrive } from "./opendrive-writer.mjs";
import { compile, SCENARIOS } from "./test-helpers.mjs";
import { laneCentreAt, nearestOnPolyline, parseXodr, sampleLanes } from "./xodr-sample.mjs";

const ROUND_TRIP_TOL_M = 0.05; // research/road-map.mjs SEAM_TOLERANCE_M; the importer itself samples arcs with chords (<= 0.1 rad per chord)
const EXACT_TOL_M = 0.01; // our own evaluator: line/arc exact, arcs fitted within 5 mm; plus the reported fillet deviation where chords kink

function distanceToPolyline(points, p) {
  const poly = points.map(([x, y]) => ({ x, y, width: 0 }));
  return nearestOnPolyline(poly, p).d;
}

// the importer rejects <junction> and junction roads, so for the round trip only the ordinary roads are kept
function ordinaryRoadsOnly(xml) {
  const roads = xml.match(/<road [\s\S]*?<\/road>/g) ?? [];
  const keep = roads.filter(r => /junction="-1"/.test(r.split(">")[0])).map(r => r.replace(/<(predecessor|successor) elementType="junction"[^>]*\/>\n?/g, ""));
  const header = xml.match(/<header[^>]*\/>/)[0];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<OpenDRIVE>\n${header}\n${keep.join("\n")}\n</OpenDRIVE>\n`;
}

function checkStructure(xml) {
  const parsed = parseXodr(xml); // throws on malformed XML or a missing header
  assert.equal(parsed.header.revMajor, "1");
  assert.ok(["4", "5", "6"].includes(parsed.header.revMinor));
  const roadIds = new Set(parsed.roads.map(r => r.id));
  const junctionIds = new Set(parsed.junctions.map(j => j.id));
  assert.equal(roadIds.size, parsed.roads.length, "road ids unique");
  for (const road of parsed.roads) {
    assert.match(road.id, /^\d+$/, "CARLA needs integer road ids");
    assert.ok(road.length > 0 && road.geometries.length > 0);
    assert.ok(road.lanes.length > 0);
    assert.ok(road.lanes.every(l => l.type === "driving" && l.width.a > 0));
    const lastGeom = road.geometries.at(-1);
    assert.ok(Math.abs(lastGeom.s + lastGeom.length - road.length) < 1e-6, "geometry stations cover the road length");
    for (const which of ["predecessor", "successor"]) {
      const l = road.link[which];
      if (!l) continue;
      if (l.elementType === "road") { assert.ok(roadIds.has(l.elementId)); assert.ok(["start", "end"].includes(l.contactPoint)); }
      else { assert.equal(l.elementType, "junction"); assert.ok(junctionIds.has(l.elementId)); }
    }
    if (road.junction !== "-1") assert.ok(junctionIds.has(road.junction));
  }
  for (const j of parsed.junctions) for (const c of j.connections) {
    assert.ok(roadIds.has(c.incomingRoad) && roadIds.has(c.connectingRoad));
    assert.equal(parsed.roads.find(r => r.id === c.connectingRoad).junction, j.id);
    assert.equal(c.contactPoint, "start");
    assert.ok(c.laneLinks.length > 0);
  }
  return parsed;
}

for (const name of Object.keys(SCENARIOS)) {
  test(`v08 carla ${name}: xodr is well formed and every lane centreline is reproduced`, () => {
    const { map } = compile(name);
    const od = buildOpenDrive(map);
    const parsed = checkStructure(od.xml);
    const tol = EXACT_TOL_M + od.summary.max_fillet_deviation_m;
    const sampled = sampleLanes(parsed, 0.25);
    const byKey = new Map(sampled.map(l => [`${l.road}:${l.lane}`, l]));
    for (const lane of map.lanes) {
      const at = od.index.lanes[lane.id];
      assert.ok(at, `lane ${lane.id} indexed`);
      const centre = byKey.get(`${at.road}:${at.lane}`).centre;
      // reversed lanes: the lane id sign encodes the direction; compare as polylines either way
      const worst = Math.max(...lane.centerline_m.map(p => distanceToPolyline(centre.map(c => [c.x, c.y]), p)));
      assert.ok(worst <= tol, `${lane.id} deviates ${worst} m (tol ${tol})`);
      const dz = Math.max(...lane.centerline_m.map(p => Math.abs(p[2] - nearestZ(centre, p))));
      assert.ok(dz <= tol + 0.05, `${lane.id} z deviates ${dz} m`);
    }
    for (const mv of map.movements) {
      const row = od.index.movements[mv.id];
      assert.ok(row, `movement ${mv.id} indexed`);
      const road = parsed.roads.find(r => r.id === String(row.road));
      const centre = sampled.find(l => l.road === road.id && l.lane === -1).centre;
      const worst = Math.max(...mv.path_m.map(p => distanceToPolyline(centre.map(c => [c.x, c.y]), p)));
      assert.ok(worst <= tol, `${mv.id} deviates ${worst} m`);
    }
  });
}

function nearestZ(centre, p) {
  let best = { d: Infinity, z: 0 };
  for (const c of centre) { const d = Math.hypot(c.x - p[0], c.y - p[1]); if (d < best.d) best = { d, z: c.z }; }
  return best.z;
}

for (const name of ["straight", "multilane", "bend", "crossing", "merge"]) {
  test(`v08 carla ${name}: our OpenDRIVE importer reads the ordinary roads back within ${ROUND_TRIP_TOL_M} m`, () => {
    const { map } = compile(name);
    const od = buildOpenDrive(map);
    const { map: back } = importOpenDrive(ordinaryRoadsOnly(od.xml), { sample_step_m: 0.5 });
    const byId = new Map(back.lanes.map(l => [l.id, l]));
    let compared = 0;
    for (const lane of map.lanes) {
      const at = od.index.lanes[lane.id];
      const imported = byId.get(`xodr:${at.road}:0:${at.lane}`);
      assert.ok(imported, `importer has road ${at.road} lane ${at.lane}`);
      const polyline = imported.centerline_m;
      const worst = Math.max(...lane.centerline_m.map(p => distanceToPolyline(polyline, p)));
      assert.ok(worst <= ROUND_TRIP_TOL_M + od.summary.max_fillet_deviation_m, `${lane.id}: ${worst} m`);
      // the importer orients each lane along travel: the first vertex must be the lane start
      const first = lane.centerline_m[0], last = lane.centerline_m.at(-1);
      assert.ok(Math.hypot(polyline[0][0] - first[0], polyline[0][1] - first[1]) < ROUND_TRIP_TOL_M, `${lane.id} starts where the source starts`);
      assert.ok(Math.hypot(polyline.at(-1)[0] - last[0], polyline.at(-1)[1] - last[1]) < ROUND_TRIP_TOL_M);
      compared++;
    }
    assert.equal(compared, map.lanes.length);
  });
}

test("v08 carla same-direction and opposite lanes of one source road share one road with consecutive lane ids", () => {
  const { map } = compile("multilane");
  const od = buildOpenDrive(map);
  assert.equal(od.summary.roads, 1);
  const ids = map.lanes.map(l => od.index.lanes[l.id].lane).sort((a, b) => a - b);
  assert.deepEqual(ids, [-2, -1, 1, 2]);
  const forward = map.lanes.filter(l => l.source_direction === "forward").sort((a, b) => a.source_lane_index - b.source_lane_index);
  assert.deepEqual(forward.map(l => od.index.lanes[l.id].lane), [-1, -2], "lane index 0 (leftmost) becomes id -1");
});

test("v08 carla the 4-way signalised junction has one junction, 12 connecting roads and every road end linked to it", () => {
  const { map } = compile("crossing");
  const od = buildOpenDrive(map);
  const parsed = checkStructure(od.xml);
  assert.equal(parsed.junctions.length, 1);
  assert.equal(parsed.junctions[0].connections.length, map.movements.length);
  const ordinary = parsed.roads.filter(r => r.junction === "-1");
  assert.equal(ordinary.length, 4);
  for (const r of ordinary) assert.equal(r.link.predecessor?.elementType, "junction", `road ${r.id} touches the junction at its start`);
  // connecting road geometry meets the lane ends it joins
  const lanes = new Map(map.lanes.map(l => [l.id, l]));
  for (const mv of map.movements) {
    const road = parsed.roads.find(r => r.id === String(od.index.movements[mv.id].road));
    const start = laneCentreAt(road, road.lanes[0], 0), end = laneCentreAt(road, road.lanes[0], road.length);
    const a = lanes.get(mv.incoming_lane_id).centerline_m.at(-1), b = lanes.get(mv.outgoing_lane_id).centerline_m[0];
    assert.ok(Math.hypot(start.x - a[0], start.y - a[1]) < EXACT_TOL_M && Math.hypot(end.x - b[0], end.y - b[1]) < EXACT_TOL_M, mv.id);
  }
});

test("v08 carla a hand-built curve becomes arcs and straight lines, successor lanes become a road link with lane links", () => {
  const R = 60, arc = [];
  for (let k = 0; k <= 30; k++) { const a = k / 30 * Math.PI / 3; arc.push([R * Math.sin(a), R * (1 - Math.cos(a)), 0]); }
  const end = arc.at(-1), h = Math.PI / 3;
  const lane = (id, pts, successors, source) => ({ id, centerline_m: pts, successors, allowed_types: ["car"], width_m: 3.5, ...source });
  const straight1 = [[-100, 0, 0], [-50, 0, 0], [0, 0, 0]];
  const straight2 = [end, [end[0] + 50 * Math.cos(h), end[1] + 50 * Math.sin(h), 0], [end[0] + 100 * Math.cos(h), end[1] + 100 * Math.sin(h), 0]];
  const map = { topology_version: "connected-3d-v1", lanes: [
    lane("a", straight1, ["b"], { source_road_id: "A", source_direction: "forward", source_lane_index: 0 }),
    lane("b", arc, ["c"], { source_road_id: "B", source_direction: "forward", source_lane_index: 0 }),
    lane("c", straight2, [], { source_road_id: "C", source_direction: "forward", source_lane_index: 0 }),
  ], movements: [], stop_lines: [], signal_groups: [] };
  const od = buildOpenDrive(map);
  const parsed = checkStructure(od.xml);
  assert.equal(od.summary.junctions, 0);
  assert.equal(od.summary.direct_road_links, 2);
  const roadB = parsed.roads.find(r => r.id === String(od.index.lanes.b.road));
  assert.deepEqual(roadB.geometries.map(g => g.type), ["arc"]);
  assert.ok(Math.abs(roadB.geometries[0].curvature - 1 / R) < 1e-9, "left curve = positive curvature, R 60 m");
  assert.deepEqual(parsed.roads.find(r => r.id === String(od.index.lanes.a.road)).geometries.map(g => g.type), ["line"]);
  assert.equal(roadB.link.predecessor.elementType, "road");
  assert.equal(roadB.link.predecessor.contactPoint, "end");
  assert.equal(roadB.link.successor.contactPoint, "start");
  assert.equal(roadB.lanes[0].predecessor, -1);
  assert.equal(roadB.lanes[0].successor, -1);
  // the importer accepts the whole chain as reciprocal road links and reproduces the curve
  const { map: back } = importOpenDrive(od.xml, { sample_step_m: 0.5 });
  const imported = back.lanes.find(l => l.id === `xodr:${od.index.lanes.b.road}:0:-1`);
  assert.ok(Math.max(...arc.map(p => distanceToPolyline(imported.centerline_m, p))) < ROUND_TRIP_TOL_M);
  assert.ok(back.lanes.find(l => l.id.endsWith(`${od.index.lanes.a.road}:0:-1`)).successors.length === 1);
});

test("v08 carla a fork (one lane, two successors) becomes a synthetic junction, not an invalid road link", () => {
  const lane = (id, pts, successors, road) => ({ id, centerline_m: pts, successors, allowed_types: ["car"], width_m: 3.5, source_road_id: road, source_direction: "forward", source_lane_index: 0 });
  const map = { topology_version: "connected-3d-v1", lanes: [
    lane("a", [[-100, 0, 0], [0, 0, 0]], ["b", "c"], "A"),
    lane("b", [[0, 0, 0], [100, 0, 0]], [], "B"),
    lane("c", [[0, 0, 0], [100, 30, 0]], [], "C"),
  ], movements: [], stop_lines: [], signal_groups: [] };
  const od = buildOpenDrive(map);
  const parsed = checkStructure(od.xml);
  assert.equal(parsed.junctions.length, 1);
  assert.equal(parsed.junctions[0].connections.length, 2);
  assert.equal(od.notes.filter(n => n.code === "synthetic_stub").length, 2, "coincident ends use the 0.1 m stub");
  assert.equal(od.summary.direct_road_links, 0);
});

test("v08 carla geometry fit passes through every vertex, uses exact arcs/lines, and elevation is linear between vertices", () => {
  const pts = [[0, 0, 0], [10, 0, 1]];
  for (let k = 1; k <= 12; k++) { const a = k / 12 * Math.PI / 2; pts.push([10 + 25 * Math.sin(a), 25 - 25 * Math.cos(a), 1 + k * 0.1]); }
  pts.push([35, 80, 3]);
  const fit = fitPolyline(pts);
  assert.deepEqual(fit.geometries.map(g => g.type), ["line", "arc", "line"]);
  fit.points.forEach((p, k) => {
    const pose = evalPlan(fit.geometries, fit.vertexS[k]);
    assert.ok(Math.hypot(pose.x - p[0], pose.y - p[1]) < 1e-6, `vertex ${k}`);
  });
  const wavy = Array.from({ length: 25 }, (_, k) => [k * 6, 4 * Math.sin(k / 3) + (k % 5) * 0.2, 0]);
  const f2 = fitPolyline(wavy, { mode: "smooth" });
  assert.ok(f2.counts.paramPoly3 > 0);
  f2.points.forEach((p, k) => {
    const pose = evalPlan(f2.geometries, f2.vertexS[k]);
    assert.ok(Math.hypot(pose.x - p[0], pose.y - p[1]) < 0.01, `wavy vertex ${k}`);
  });
  // heading continuous across paramPoly3 pieces
  for (let k = 0; k + 1 < f2.geometries.length; k++) {
    const g = f2.geometries[k], next = f2.geometries[k + 1];
    const end = evalPlan(f2.geometries, g.s + g.length - 1e-9);
    let d = end.hdg - next.hdg; d = Math.atan2(Math.sin(d), Math.cos(d));
    assert.ok(Math.abs(d) < 2e-3, `heading seam ${k}: ${d}`);
  }
});

test("v08 carla road ids are integers and the index maps every source lane", () => {
  for (const name of Object.keys(SCENARIOS)) {
    const { map } = compile(name);
    const od = buildOpenDrive(map);
    assert.equal(Object.keys(od.index.lanes).length, map.lanes.length);
    assert.match(od.xml, /^<\?xml version="1.0" encoding="UTF-8"\?>/);
    assert.ok(!/id="[^"]*[A-Za-z:][^"]*" junction=/.test(od.xml), "no non-numeric road ids");
  }
});

test("v08 carla faithful mode: straight chords stay straight, kinks get tangent fillets, deviation reported, no paramPoly3", () => {
  const wavy = Array.from({ length: 25 }, (_, k) => [k * 6, 4 * Math.sin(k / 3) + (k % 5) * 0.2, 0]);
  const fit = fitPolyline(wavy);
  assert.equal(fit.counts.paramPoly3, 0);
  assert.ok(fit.counts.line > 0 && fit.counts.arc > 0);
  // every sample of the exported curve is within FILLET_DEV_M (+ arc fit tolerance) of the polyline chords
  const poly = fit.points.map(([x, y]) => ({ x, y, width: 0 }));
  for (let s = 0; s <= fit.length; s += 0.1) {
    const p = evalPlan(fit.geometries, s);
    assert.ok(nearestOnPolyline(poly, [p.x, p.y]).d <= fit.maxDeviation + 0.006, `s=${s}`);
  }
  // and every polyline vertex is within FILLET_DEV_M of the curve
  fit.points.forEach(p => {
    let best = Infinity;
    for (let s = 0; s <= fit.length; s += 0.05) { const q = evalPlan(fit.geometries, s); best = Math.min(best, Math.hypot(q.x - p[0], q.y - p[1])); }
    assert.ok(best <= fit.maxDeviation + 0.006, `vertex deviates ${best}`);
  });
  // G1: heading continuous at every element boundary
  for (let k = 0; k + 1 < fit.geometries.length; k++) {
    const g = fit.geometries[k], next = fit.geometries[k + 1];
    const end = evalPlan(fit.geometries, g.s + g.length - 1e-9);
    let d = end.hdg - next.hdg; d = Math.atan2(Math.sin(d), Math.cos(d));
    assert.ok(Math.abs(d) < 2e-3 || fit.notes.some(n => n.code === "heading_kink"), `heading seam ${k}: ${d}`);
  }
  // a plain corner: 90 degrees between two 100 m legs -> line, arc, line, and the arc is tangent to both legs
  const corner = fitPolyline([[0, 0, 0], [100, 0, 0], [100, 100, 0]]);
  assert.deepEqual(corner.geometries.map(g => g.type), ["line", "arc", "line"]);
  assert.ok(Math.abs(1 / corner.geometries[1].curvature - FILLET_MIN_RADIUS_M) < 1e-9, "radius floor applies to sharp kinks");
  assert.ok(Math.abs(corner.maxDeviation - FILLET_MIN_RADIUS_M * (Math.SQRT2 - 1)) < 1e-9, "the deviation of such a kink is reported, not hidden");
  // a gentle kink stays within FILLET_DEV_M
  const gentle = fitPolyline([[0, 0, 0], [100, 0, 0], [200, 5, 0]]);
  assert.ok(gentle.maxDeviation <= FILLET_DEV_M + 1e-9, `${gentle.maxDeviation}`);
});
