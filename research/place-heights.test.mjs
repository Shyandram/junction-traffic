// The heights of the bridge and tunnel place (research/fixtures/place-bridge-tunnel/vertical-profiles.json), as its roads get them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { placeById } from "../studio/js/places.js";
import { readElevation } from "../studio/js/scenery/terrain.js";
import { planSiteScenario, readSiteSnapshot } from "./site-scenario.mjs";
import { placeArea } from "./site-selection.mjs";

const place = placeById("place-bridge-tunnel"), fileOf = path => new URL(`../${path}`, import.meta.url);
const { map } = planSiteScenario(await readSiteSnapshot(fileOf(place.snapshots[0].path)), placeArea(place), { drivingSide: place.drivingSide });
const wayOf = lane => lane.source_way_id, HIGHWAY = [1238863925, 395300460, 762302547, 925515147];
const spans = line => line.slice(1).map((b, i) => [line[i], b]);
const grade = ([a, b]) => Math.abs(b[2] - a[2]) / Math.hypot(b[0] - a[0], b[1] - a[1]);

test("every road of the place has its height from the record, the highway level and no road too steep", { skip: !place.elevation }, () => {
  assert.deepEqual(map.lanes.filter(lane => !lane.vertical_profile_source_ids), []);
  for (const lane of map.lanes) {
    // 公路路線設計規範 (2019) table 3.10.2: 8 % recommended at 50 km/h, 12 % the steepest at all (site-road-heights.mjs).
    const most = Math.max(...spans(lane.centerline_m).filter(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]) > 0.5).map(grade));
    assert(most <= (HIGHWAY.includes(wayOf(lane)) ? 0.05 : 0.121), `${lane.id} ${most}`);
  }
  for (const lane of map.lanes.filter(lane => [1238863925, 395300460, 762302547].includes(wayOf(lane)))) assert(lane.centerline_m.every(p => Math.abs(p[2]) < 0.01), lane.id);
  // The junction is level: its paths cross at one height. The path from the loop road starts on the end of that road's rise.
  const loop = move => map.lanes.find(lane => lane.id === move.incoming_lane_id).source_way_id === 1026971790;
  for (const move of map.movements.filter(move => move.source_node_id === 7122851630)) assert(move.path_m.every(p => Math.abs(p[2]) < (loop(move) ? 0.15 : 0.01)), move.id);
  // Lanes and the paths between them meet at one height.
  const byId = new Map(map.lanes.map(lane => [lane.id, lane]));
  for (const move of map.movements) {
    assert(Math.abs(move.path_m[0][2] - byId.get(move.incoming_lane_id).centerline_m.at(-1)[2]) < 0.01, move.id);
    assert(Math.abs(move.path_m.at(-1)[2] - byId.get(move.outgoing_lane_id).centerline_m[0][2]) < 0.01, move.id);
  }
});

test("under the bridge there is room for the deck and the clearance", { skip: !place.elevation }, () => {
  const highway = new Set(map.lanes.filter(lane => HIGHWAY.includes(wayOf(lane))).map(lane => lane.id));
  const below = [...map.lanes.filter(lane => !highway.has(lane.id)), ...map.movements.filter(move => !highway.has(move.incoming_lane_id) && !highway.has(move.outgoing_lane_id))];
  let found = 0;
  for (const deck of map.lanes.filter(lane => wayOf(lane) === 395300460)) for (const [a, b] of spans(deck.centerline_m)) {
    for (const lane of below) for (const [c, d] of spans(lane.centerline_m ?? lane.path_m)) {
      const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]], det = ux * vy - uy * vx;
      const t = ((c[0] - a[0]) * vy - (c[1] - a[1]) * vx) / det, s = ((c[0] - a[0]) * uy - (c[1] - a[1]) * ux) / det;
      if (!(t >= 0 && t <= 1 && s >= 0 && s <= 1)) continue;
      found++;
      assert(a[2] + t * (b[2] - a[2]) - (c[2] + s * (d[2] - c[2])) >= 4.6 + 1.4, `${deck.id} over ${lane.id}`);
    }
  }
  assert(found >= 2);
});

test("on the ground the highway is within 3.5 m of the elevation file, whose 70.2 m is the record's 0", { skip: !place.elevation }, () => {
  const model = readElevation(JSON.parse(readFileSync(fileOf(place.elevation))));
  for (const lane of map.lanes.filter(lane => [762302547, 925515147].includes(wayOf(lane)))) for (const [x, y, z] of lane.centerline_m) {
    assert(Math.abs(model.height(x, y) - 70.2 - z) < 3.5, `${lane.id} ${model.height(x, y)}`);
  }
});
