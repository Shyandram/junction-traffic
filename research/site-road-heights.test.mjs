// Heights of imported places. The expectations come from the raw OSM tags and geometry, not from the importer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { importSiteOsm } from "./site-osm.mjs";
import { selectSite, selectSiteBounds } from "./site-selection.mjs";

const HSINCHU = "../studio/fixtures/hsinchu-station-800x600.json";
const PLACES = [
  { file: HSINCHU, coords: "24.8017991,120.9708961", half: 150 },
  { file: HSINCHU, coords: "24.799852,120.9681426", half: 150 },
  { file: "fixtures/place-a05/osm.json", coords: "25.006206,121.312167", half: 150 },
  { file: "fixtures/place-london-hammersmith/osm.json", coords: "51.4927889,-0.2248026", half: 80, drivingSide: "left" },
];
const load = ({ file, coords, half, drivingSide = "right" }) => {
  const source = JSON.parse(readFileSync(new URL(file, import.meta.url)));
  const tags = new Map(source.elements.filter(row => row.type === "way").map(row => [row.id, row.tags ?? {}]));
  return { ...importSiteOsm(source, selectSite(coords, half).area, { drivingSide }), tags };
};
const marked = value => value !== undefined && value !== "no";
const structure = tags => marked(tags.bridge) || marked(tags.tunnel) && !["building_passage", "avalanche_protector"].includes(tags.tunnel);
const offGround = points => points.filter(point => Math.abs(point[2]) > 1e-9);

test("a street without a mapped bridge or underpass is level, with its turns and crossings", () => {
  for (const place of PLACES) {
    const { map, tags } = load(place), lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
    const street = id => !structure(tags.get(lanes.get(id).source_way_id));
    for (const lane of map.lanes) if (street(lane.id)) assert.deepEqual(offGround(lane.centerline_m), [], `${place.coords} ${lane.id}`);
    for (const move of map.movements) if (street(move.incoming_lane_id) && street(move.outgoing_lane_id)) {
      assert.deepEqual(offGround(move.path_m ?? []), [], `${place.coords} ${move.id}`);
    }
    for (const walk of map.pedestrian_network?.nodes ?? []) assert.equal(walk.position_m[2], 0, walk.id);
    for (const crossing of map.crosswalks ?? []) assert.deepEqual(offGround(crossing.polygon_m ?? []), [], crossing.id);
  }
});

const highest = (map, way) => Math.max(...map.lanes.filter(lane => lane.source_way_id === way).flatMap(lane => lane.centerline_m.map(point => point[2])));
const lowest = (map, way) => Math.min(...map.lanes.filter(lane => lane.source_way_id === way).flatMap(lane => lane.centerline_m.map(point => point[2])));
const steepest = (map, way) => Math.max(...map.lanes.filter(lane => lane.source_way_id === way).flatMap(lane => lane.centerline_m.slice(1)
  .map((point, i) => Math.abs(point[2] - lane.centerline_m[i][2]) / Math.max(1, Math.hypot(point[0] - lane.centerline_m[i][0], point[1] - lane.centerline_m[i][1])))));

test("a viaduct over streets and railway keeps its height and a mapped underpass goes under, at a road grade", () => {
  const { map } = load({ ...PLACES[0], half: 500 });
  assert.equal(highest(map, 94694452), 6);    // 東大陸橋 over the railway
  assert.equal(lowest(map, 94694452), 0);     // and down to the street it starts from
  assert(steepest(map, 94694452) <= 0.0801);
  assert.equal(lowest(map, 29001690), -6);    // 西大路地下道 under the railway
  assert(Math.abs(lowest(map, 166473713) + 3.1) < 1e-6);  // 竹蓮街機車地下道, mapped headroom 1.7 m and the deck
  assert(steepest(map, 166473713) <= 0.1201);
  assert.equal(highest(load({ ...PLACES[3], half: 300 }).map, 2970100), 6);   // Hammersmith Flyover
});

test("a bridge with nothing mapped beneath it but water stays at street level", () => {
  assert.equal(highest(load(PLACES[2]).map, 585342605), 0);    // 新檜溪橋
  assert.equal(highest(load(PLACES[0]).map, 328764238), 0);    // 大同橋
  assert(load(PLACES[2]).diagnostics.some(row => row.code === "structure_kept_level" && row.way_id === 585342605));
});

test("a span too short to clear what it crosses carries its ramp onto the street beyond it", () => {
  const source = JSON.parse(readFileSync(new URL("../studio/fixtures/osm-diamond.json", import.meta.url)));
  const { map, diagnostics } = importSiteOsm(source, selectSiteBounds(source.bounds).area);
  assert.equal(highest(map, 112), 6);    // 80 m over the motorway: 40 m a side is not enough for 6 m
  assert.equal(lowest(map, 112), 6);
  for (const way of [111, 113]) { assert(steepest(map, way) <= 0.0801); assert.equal(lowest(map, way), 0); }
  assert(diagnostics.some(row => row.code === "ramp_on_approach_assumed" && row.way_id === 111));
});
