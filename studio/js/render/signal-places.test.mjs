// Every signal post of every real place in places.js stands off the carriageway, on the importer's own maps.
import assert from "node:assert/strict";
import test from "node:test";
import { readSiteSnapshot, planSiteScenario } from "../../../research/site-scenario.mjs";
import { placeArea, selectSite } from "../../../research/site-selection.mjs";
import { PLACES } from "../places.js";
import { buildScene } from "./scene-builder.js";
import { buildScenery, originOf } from "../scenery/osm-scenery.js";
import { mergeOsm } from "../scenery/surroundings.js";
import { SIGNAL_STYLES, countryOf } from "./signal-styles.js";
import { planSignals } from "./signal-places.js";
import { inPolygon } from "../country-coarse.js";
import { inRoad, unsupported } from "./fixtures/in-road.js";

const only = process.env.SIGNAL_PLACE;
for (const place of PLACES) for (const snapshot of place.snapshots) {
  if (only && !place.id.includes(only)) continue;
  test(`${place.id} ${snapshot.label}: signal posts stand off the road`, async t => {
    const bytes = await readSiteSnapshot(new URL(`../../../${snapshot.path}`, import.meta.url));
    const map = planSiteScenario(bytes, place.halfSizeM || place.bounds ? placeArea(place) : selectSite(`${place.lat},${place.lon}`, 150).area, { drivingSide: place.drivingSide }).map;
    const built = buildScene({ map }), country = countryOf(map);
    assert.equal(country, place.country in SIGNAL_STYLES ? place.country : "other"); // a country without a look of its own
    const bases = [...built.signalPosts, ...built.twPosts, ...built.signalHeads.filter(head => head.kind === "pedestrian").map(head => head.base)];
    const bad = bases.map(base => [inRoad(map, base), base]).filter(([lane]) => lane);
    t.diagnostic(`${country}: groups ${(map.signal_groups ?? []).length}, vehicle heads ${built.signalHeads.filter(head => head.kind === "vehicle").length}, posts ${bases.length}, gaps ${JSON.stringify(built.signalGaps)}, in road ${bad.length}`);
    assert.deepEqual(built.signalGaps, []);
    assert.deepEqual(bad, []);
    for (const f of built.signalFallbacks) {
      const head = built.signalHeads.filter(item => item.kind === "vehicle");
      t.diagnostic(`fallback ${JSON.stringify(f)} ${head.filter(item => item.stopId === f.approach).map(item => item.base.map(v => v.toFixed(1))).join(" ")}`);
    }
    assert.deepEqual(bases.map(base => unsupported(map, built, base)).filter(Boolean), []);
    // Every head is at a height a drivable road from its own stop line could have there.
    for (const head of built.signalHeads.filter(item => item.kind === "vehicle" && item.stopId)) {
      const [a, b] = [0, -1].map(i => map.stop_lines.find(stop => stop.id === head.stopId).line_m.at(i));
      const off = Math.abs(head.base[2] - ((a[2] ?? 0) + (b[2] ?? 0)) / 2), far = Math.hypot(head.base[0] - (a[0] + b[0]) / 2, head.base[1] - (a[1] + b[1]) / 2);
      assert(off <= 1 + 0.12 * far, `${head.stopId}: ${off.toFixed(1)} m off its stop line's height, ${far.toFixed(0)} m away`);
    }
    for (const group of map.signal_groups ?? []) {
      const mine = built.signalHeads.filter(head => head.groupId === group.id);
      // §221: one near and one far-left face for a direction, not one per lane.
      if (country === "TW") { assert(["near", "far-left"].every(position => mine.filter(head => head.position === position).length <= 1), group.id); }
      // Two heads to an approach is what those countries' standards ask; the neutral look draws one.
      if (country !== "other" && (group.stop_line_ids ?? []).some(id => map.stop_lines.find(stop => stop.id === id && !built.interior.has(stop.lane_id)))) assert(mine.length >= 2, `${group.id}: ${mine.length} heads`);
    }
  });
}

// TSM ch.6 §3.1 and §3.4 place heads to be seen. A head ahead of a waiting driver must not stand behind the post of another one:
// 0.5 m is a head's case and its post across the line of sight (assumed).
for (const place of PLACES.filter(item => item.country === "GB")) test(`${place.id}: no head ahead of its driver stands behind another post`, async () => {
  const roads = JSON.parse(await readSiteSnapshot(new URL(`../../../${place.snapshots[0].path}`, import.meta.url)));
  const around = place.surroundings ? JSON.parse(await readSiteSnapshot(new URL(`../../../${place.surroundings}`, import.meta.url))) : null;
  const map = planSiteScenario(Buffer.from(JSON.stringify(roads)), placeArea(place), { drivingSide: place.drivingSide }).map;
  const scenery = buildScenery(around ? mergeOsm(roads, around) : roads, originOf({ map }), { country: countryOf(map) });
  const built = buildScene({ map }, { streets: scenery.road_data?.streets.length ? scenery.road_data : null, buildings: scenery.buildings });
  const heads = built.signalHeads.filter(head => head.kind === "vehicle"), hidden = [];
  for (const head of heads) {
    // from each lane the head's group stops
    for (const stop of built.stopLines.filter(item => map.signal_groups.find(group => group.id === head.groupId)?.stop_line_ids.includes(item.id))) {
    const [a, b] = [stop.line[0], stop.line.at(-1)], u = [Math.cos(head.yaw), Math.sin(head.yaw)];
    const eye = [(a[0] + b[0]) / 2 - 3 * u[0], (a[1] + b[1]) / 2 - 3 * u[1]], to = [head.base[0] - eye[0], head.base[1] - eye[1]], d = Math.hypot(...to);
    if ((to[0] * u[0] + to[1] * u[1]) / d < Math.cos(Math.PI / 6)) continue;
    for (const other of heads) {
      const v = [other.base[0] - eye[0], other.base[1] - eye[1]], along = (v[0] * to[0] + v[1] * to[1]) / d;
      if (Math.hypot(other.base[0] - head.base[0], other.base[1] - head.base[1]) > 1 && along > 2 && along < d - 1 && Math.abs(v[0] * to[1] - v[1] * to[0]) / d < 0.5)
        hidden.push(`${stop.id} ${head.base.slice(0, 2).map(x => x.toFixed(1))} behind ${other.base.slice(0, 2).map(x => x.toFixed(1))}`);
    }
    }
  }
  assert.deepEqual(hidden, []);
  // Nor does one stand inside a building, where nobody sees it, and no approach goes without its primary head for that.
  const walls = scenery.buildings.filter(building => !(building.min_height >= 4));
  assert.deepEqual(heads.filter(head => walls.some(building => inPolygon(head.base[0], head.base[1], building.footprint))).map(head => `${head.stopId} ${head.base.slice(0, 2).map(x => x.toFixed(1))}`), []);
  assert.deepEqual(built.signalGaps.filter(gap => gap.head === "primary"), []);
});

// A shop front at the kerb all along the left of an approach's first 9 m: the primary head takes the nearest kerb past it.
test("GB: a first placement refuses buildings, and an approach left without a primary head takes the nearest free kerb spot", () => {
  const map = { lanes: [{ id: "a", width_m: 3.5, centerline_m: [[-60, 0, 0], [0, 0, 0]] }], coordinate_frame: { origin: { lat: 51.5, lon: -0.13 } }, import_metadata: { driving_side: "left" } };
  const stops = [{ laneId: "a", stopId: "s", groupId: "g", yaw: 0, mid: [0, 0, 0], line: [[0, 1.75, 0], [0, -1.75, 0]] }];
  const options = { country: "GB", style: SIGNAL_STYLES.GB, laneWidth: () => 3.5, interior: new Set(), groundZ: 0, mapped: [] };
  const wall = [[-30, 1.8], [9, 1.8], [9, 30], [-30, 30]];
  const plan = planSignals(map, stops, { ...options, buildings: [{ footprint: wall }] });
  const [post] = plan.posts.filter(item => item.base[1] > 0);
  assert.ok(post && !inPolygon(post.base[0], post.base[1], wall), JSON.stringify(plan.gaps));
  assert.ok(post.base[0] >= 9 && post.base[0] < 11, `${post.base}`);
  assert.ok(plan.fallbacks.some(item => item.head === "primary" && /nearest free kerb/.test(item.why)), JSON.stringify(plan.fallbacks));
});
