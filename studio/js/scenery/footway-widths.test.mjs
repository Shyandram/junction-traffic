// Pavements as wide as the kerb nodes of their crossings say, on a made-up street: the pavement along +x at y = 0, the road north of it.
import assert from "node:assert/strict";
import test from "node:test";
import { widthsFromKerbs } from "./footway-widths.js";
import { buildScenery } from "./osm-scenery.js";

const walk = (line, more = {}) => ({ line, width: 2.5, width_assumed: true, ...more });
const long = () => walk([[0, 0], [60, 0]]);
const widths = found => found.map(({ width }) => width);

test("the kerb node of a crossing lies half the pavement's width from its line; the widest node counts", () => {
  assert.deepEqual(widths(widthsFromKerbs([long()], [[[20, 3], [20, 8]]])), [6]);
  assert.deepEqual(widths(widthsFromKerbs([long()], [[[20, 3], [20, 8]], [[40, 3.5], [40, 8]]])), [7]);
});

test("a mapped width stays, and so does the assumed one where the node belongs to another kerb", () => {
  assert.deepEqual(widths(widthsFromKerbs([walk([[0, 0], [60, 0]], { width_assumed: false })], [[[20, 3], [20, 8]]])), [2.5]);
  for (const [name, end] of Object.entries({ "too far": [[20, 6], [20, 9]], "on the line": [[20, 0.5], [20, 8]], "leads to the other side": [[20, 3], [20, -8]],
    "runs along": [[20, 3], [30, 3]], "beyond the end": [[64, 3], [64, 8]] })) assert.deepEqual(widths(widthsFromKerbs([long()], [end])), [2.5], name);
});

test("a corner piece takes the narrower of its neighbours; a link inside the wide pavement goes, one with a part outside stays", () => {
  const other = walk([[-3, -3], [-3, -60]]), ends = [[[20, 3], [20, 8]], [[-7, -20], [-12, -20]]];
  assert.deepEqual(widths(widthsFromKerbs([long(), other, walk([[0, 0], [-3, -3]])], ends)), [6, 8, 6]);
  assert.deepEqual(widths(widthsFromKerbs([long(), walk([[30, 2.8], [30, 0]]), walk([[30, 0], [30, -9]])], ends.slice(0, 1))), [6, 2.5]);
});

test("in Japan the pavement reaches the mapped kerb, elsewhere it keeps the assumed width: a verge may lie between", () => {
  const node = (id, x, y, tags) => ({ type: "node", id, lat: 35 + y / 111320, lon: 139 + x / (111320 * Math.cos(35 * Math.PI / 180)), tags });
  const osm = { elements: [node(1, 0, 0), node(2, 60, 0), node(3, 20, 0), node(4, 20, 3, { barrier: "kerb" }), node(5, 20, 9, { barrier: "kerb" }),
    { type: "way", id: 10, nodes: [1, 3, 2], tags: { highway: "footway", footway: "sidewalk" } },
    { type: "way", id: 11, nodes: [4, 5], tags: { highway: "footway", footway: "crossing" } }] };
  const width = country => buildScenery(osm, { lat: 35, lon: 139, elevation_m: 0 }, { country }).sidewalks[0].width;
  assert.ok(Math.abs(width("JP") - 6) < 0.05);
  for (const country of ["TW", "GB", "US"]) assert.equal(width(country), 2.5, country);
});
