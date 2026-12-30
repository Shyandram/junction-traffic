import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import test from "node:test";

import { DETAIL_LIMIT_M, marginBounds, overpassQuery, removeContactTags, simulationSource } from "./site-overpass.mjs";
import { importSiteOsm } from "./site-osm.mjs";
import { planSiteScenario } from "./site-scenario.mjs";

// The selectors of a query, as "type[filter]".
const selectors = query => new Set(query.match(/(way|node|relation)(\[[^\]]*\])/g).filter(s => !s.startsWith("bbox")));
const covers = (all, one) => {
  const [, type, key] = /^(\w+)\["([^"]+)"/.exec(one);
  return all.has(one) || all.has(`${type}["${key}"]`);
};

test("the shared query asks for everything the built-in places' snapshots were fetched with", () => {
  const all = selectors(overpassQuery({ minlat: 0, minlon: 0, maxlat: 1, maxlon: 1 }));
  const base = new URL("./fixtures/", import.meta.url);
  const records = readdirSync(base).map(name => new URL(`${name}/surroundings.record.json`, base)).filter(url => existsSync(url));
  assert.ok(records.length >= 6);
  for (const url of records) {
    for (const one of selectors(JSON.parse(readFileSync(url, "utf8")).source.query)) assert.ok(covers(all, one), `${url.pathname}: ${one}`);
  }
});

test("a place too large for detail is asked without the scenery selectors, and keeps roads and restrictions", () => {
  const query = overpassQuery({ minlat: 0, minlon: 0, maxlat: 1, maxlon: 1 }, { detail: false });
  assert.ok(!/man_made|public_transport|historic/.test(query));
  for (const need of ['way["highway"]', 'way["building"]', 'relation["type"="restriction"]']) assert.ok(query.includes(need), need);
  assert.ok(DETAIL_LIMIT_M >= 600);
});

test("the margin reaches past the chosen area and never shrinks what was asked for", () => {
  const chosen = { minlat: 25, minlon: 121, maxlat: 25.002, maxlon: 121.002 };
  const wide = marginBounds(chosen);
  assert.ok((chosen.minlat - wide.minlat) * 111320 > 149 && (wide.maxlon - chosen.maxlon) * 111320 * Math.cos(25 * Math.PI / 180) > 149);
  const already = { minlat: 24.9, minlon: 120.9, maxlat: 25.1, maxlon: 121.1 };
  assert.deepEqual(marginBounds(already, chosen), already);
});

test("contact tags are removed and counted", () => {
  const elements = [{ tags: { name: "a", phone: "1", "contact:website": "x", website: "y", opening_hours: "24/7" } }, {}];
  assert.equal(removeContactTags(elements), 3);
  assert.deepEqual(elements[0].tags, { name: "a", opening_hours: "24/7" });
});

// A crossroads at (25, 121), 100 m arms, plus what only a wider fetch would hold.
const ORIGIN = { lat: 25, lon: 121, elevation_m: 0 };
const at = (east, north) => ({ lat: 25 + north / 110750, lon: 121 + east / 100950 });
let next = 1;
const node = (east, north, tags) => ({ type: "node", id: next++, ...at(east, north), ...(tags && { tags }) });
const way = (nodes, tags) => ({ type: "way", id: next++, nodes: nodes.map(n => n.id), tags });
const centre = node(0, 0), west = node(-150, 0), east = node(150, 0), south = node(0, -150), north = node(0, 150);
const roads = [way([west, centre, east], { highway: "secondary", lanes: "2" }), way([south, centre, north], { highway: "residential", lanes: "2" })];
const box = marginBounds({ ...{ minlat: at(0, -100).lat, minlon: at(-100, 0).lon, maxlat: at(0, 100).lat, maxlon: at(100, 0).lon } }, undefined, 0);
const bounds = { minlat: +box.minlat, minlon: +box.minlon, maxlat: +box.maxlat, maxlon: +box.maxlon };
const plain = { version: 0.6, bounds, elements: [centre, west, east, south, north, ...roads] };
// Beyond the box: a footbridge road over the east arm's extension, a street of its own, a bus stop, a building, and a
// restriction between ways there; inside it, scenery-only things.
const far = [node(130, -60), node(130, 60), node(-60, 130), node(60, 130), node(-180, 140), node(-180, 180)];
const extra = [...far,
  way([far[0], far[1]], { highway: "primary", bridge: "yes", layer: "1" }),
  way([far[2], far[3]], { highway: "residential" }),
  node(20, 8, { amenity: "bench" }), node(400, 400, { highway: "bus_stop" }),
  way([centre, node(30, 30), node(40, 30), centre], { man_made: "planter" })];
const wide = { ...plain, drawn_bounds: marginBounds(bounds), elements: [...plain.elements, ...extra] };

test("what the edge of the chosen area cuts off is kept: the crossing beside it and the way a road goes on by", () => {
  const end = node(110, 0), next = node(170, 0), after = node(220, 0), zebra = [node(108, -6), node(108, 6)], distant = [node(140, -6), node(140, 6)];
  const main = way([centre, end], { highway: "secondary" }), onward = way([end, next], { highway: "secondary", bridge: "yes" }),
    further = way([next, after], { highway: "secondary" }),
    crossing = way(zebra, { highway: "cycleway", cycleway: "crossing" }), far_crossing = way(distant, { highway: "footway", footway: "crossing" });
  const elements = [centre, end, next, after, ...zebra, ...distant, main, onward, further, crossing, far_crossing];
  const source = { version: 0.6, bounds, drawn_bounds: marginBounds(bounds), elements };
  const seen = simulationSource(source), ways = seen.elements.filter(e => e.type === "way").map(e => e.id);
  assert.deepEqual(ways, [main.id, onward.id, crossing.id]);
  // Trimming what is already trimmed changes nothing (site-scenario and the importer both trim).
  assert.deepEqual(simulationSource({ ...seen, drawn_bounds: source.drawn_bounds }).elements, seen.elements);
});

test("the importer sees what a plain download of the chosen area would have held", () => {
  const seen = simulationSource(wide);
  const ids = new Set(seen.elements.map(e => `${e.type}/${e.id}`));
  for (const element of plain.elements) assert.ok(ids.has(`${element.type}/${element.id}`), `lost ${element.type}/${element.id}`);
  assert.ok(seen.elements.every(e => !e.tags?.man_made && !e.tags?.amenity && !e.tags?.bridge && e.tags?.highway !== "bus_stop"));
  assert.equal(seen.drawn_bounds, undefined);
  assert.equal(simulationSource(plain), plain);
});

test("neither the margin nor the scenery tags change the imported map or the plan", () => {
  const area = { origin: ORIGIN, half_size_m: 90 };
  assert.deepEqual(importSiteOsm(wide, area), importSiteOsm(plain, area));
  const encode = value => new TextEncoder().encode(JSON.stringify(value));
  const [a, b] = [plain, wide].map(source => planSiteScenario(encode(source), area, { includeOverview: true }));
  // Only the recorded hash of the file differs.
  const unhashed = plan => JSON.parse(JSON.stringify(plan, (key, value) => /sha256/.test(key) ? undefined : value));
  assert.deepEqual(unhashed(b), unhashed(a));
});
