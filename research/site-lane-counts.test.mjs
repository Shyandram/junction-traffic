import assert from "node:assert/strict";
import test from "node:test";

import { inferLaneCounts } from "./site-lane-counts.mjs";
import { importSiteOsm } from "./site-osm.mjs";
import { selectSite } from "./site-selection.mjs";

const node = (id, lat, lon) => ({ type: "node", id, lat, lon });
const way = (id, nodes, tags) => ({ type: "way", id, nodes, tags: { highway: "primary", name: "A", ...tags } });
const nodes = new Map([node(1, 0, -0.002), node(2, 0, -0.0005), node(3, 0, 0), node(4, 0, 0.0005), node(5, 0, 0.002), node(6, 0.001, 0)]
  .map(row => [row.id, row]));
const infer = ways => inferLaneCounts(ways, nodes);

test("an untagged piece takes the count of the tagged road it goes on from, two-way roads included, and passes it no further", () => {
  const tagged = way(1, [1, 2], { oneway: "yes", lanes: "3" });
  const found = infer([tagged, way(2, [2, 3], { oneway: "yes" }), way(3, [3, 4], { oneway: "yes" })]);
  assert.equal(found.get(2).forward, 3);
  assert.equal(found.has(3), false);
  // two-way, drawn the other way round: its backward travel goes on from the tagged road's forward
  const two = infer([way(1, [1, 2], { lanes: "5", "lanes:forward": "3", "lanes:backward": "2" }), way(2, [3, 2], {})]);
  assert.deepEqual(two.get(2), { forward: 2, backward: 3, from_way_ids: [1] });
});

test("a turn, another road, another class or a narrow mapped width gives no extra lane", () => {
  const tagged = way(1, [1, 3], { oneway: "yes", lanes: "3" });
  assert.equal(infer([tagged, way(2, [3, 6], { oneway: "yes" })]).size, 0);
  assert.equal(infer([tagged, way(2, [3, 5], { oneway: "yes", name: "B" })]).size, 0);
  assert.equal(infer([tagged, way(2, [3, 5], { oneway: "yes", highway: "secondary" })]).size, 0);
  assert.equal(infer([tagged, way(2, [3, 5], { oneway: "yes", width: "6" })]).get(2).forward, 2);
  assert.equal(infer([way(2, [3, 5], { oneway: "yes", width: "7 m" })]).get(2).forward, 2);
});

test("the importer widens the piece only when asked, and says so", () => {
  const source = { version: 0.6, elements: [...nodes.values(), way(1, [1, 3], { oneway: "yes", lanes: "3" }), way(2, [3, 5], { oneway: "yes" })] };
  const area = selectSite("0,0", 150).area;
  const lanes = options => importSiteOsm(source, area, options);
  const count = result => result.map.lanes.filter(lane => lane.source_way_id === 2).length;
  assert.equal(count(lanes({})), 1);
  const wide = lanes({ inferLanes: true });
  assert.equal(count(wide), 3);
  assert.ok(wide.diagnostics.some(row => row.code === "inferred_lane_counts" && row.way_id === 2 && row.from_way_ids[0] === 1));
});
