import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PLACES } from "../places.js";
import { buildScenery as draw } from "../render/scenery.js";
import { WALL_MATERIALS } from "../render/wall-looks.js";
import { TYPES, houseWords, townOf } from "./house-types.js";
import { buildScenery } from "./osm-scenery.js";
import { mergeOsm } from "./surroundings.js";

const root = new URL("../../../", import.meta.url), json = path => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const load = (id, change = osm => osm) => {
  const place = PLACES.find(p => p.id === id), osm = json(`${place.snapshots[0].path}/osm.json`.replace(".json/osm.json", ".json"));
  return buildScenery(change(place.surroundings ? mergeOsm(osm, json(place.surroundings)) : osm), { lat: place.lat, lon: place.lon },
    { country: place.country, footprints: place.footprints ? json(place.footprints) : null });
};
const tally = scenery => scenery.buildings.reduce((sum, { house }) => ({ ...sum, [house]: (sum[house] ?? 0) + 1 }), {});

test("every town has its own houses, the same on every load, and none of another country's", () => {
  const seen = {};
  for (const place of PLACES.filter(p => p.snapshots.length)) {
    const once = load(place.id), again = load(place.id);
    assert.deepEqual(once.buildings.map(b => b.house), again.buildings.map(b => b.house));
    seen[place.id] = tally(once);
    for (const type of Object.keys(seen[place.id])) if (type !== "undefined") assert.equal(TYPES[type].country, place.country, `${place.id} ${type}`);
  }
  assert(seen["place-chicago-pilsen"].us_flats > 100 && seen["place-chicago-pilsen"].us_cottage > 40);
  assert(!seen["place-chicago-pilsen"].us_frame && seen["place-oak-park"].us_frame > 70, "porches in Oak Park, not in Pilsen");
  assert(seen["place-london-bloomsbury"].gb_georgian > 50 && !seen["place-oxford-the-plain"].gb_georgian);
  assert(seen["place-oxford-the-plain"].gb_college > 40 && !seen["place-st-albans"].gb_college);
  assert(seen["place-st-albans"].gb_old > 80 && !seen["place-london-hammersmith"].gb_old);
  assert(seen["place-hsinchu-station"].tw_tower > 10 && seen["place-cishan"].tw_oldstreet > 4);
});

test("what the map says of storeys and heights stays; only a silent map gets the type's", () => {
  const scenery = load("place-oak-park"), tags = new Map(json("research/fixtures/place-oak-park/osm.json").elements.filter(e => e.tags?.building).map(e => [e.id, e.tags]));
  let own = 0;
  for (const building of scenery.buildings) {
    const { "building:levels": levels, height } = tags.get(building.id) ?? {};
    if (levels) assert.equal(building.levels, parseFloat(levels));
    if (height) assert.equal(building.height, parseFloat(height));
    if (building.levels_typical) { own++; assert(!levels && !height); }
  }
  assert(own > 100);
  const homes = scenery.buildings.filter(b => b.house === "us_frame");
  assert(homes.every(b => b.levels_mapped || b.levels === 2), "a detached house is not four storeys of flats");
});

test("a hut standing alone is no house of four storeys", () => {
  for (const id of ["place-london-bloomsbury", "place-oxford-the-plain", "place-st-albans"]) for (const building of load(id).buildings) if (building.levels_typical && building.levels > 1) {
    const ring = building.footprint, area = Math.abs(ring.reduce((sum, p, i) => { const q = ring[(i + 1) % ring.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);
    assert(area > 28, `${id} ${building.id} ${building.house} ${area.toFixed(0)} m2`);
  }
});

test("the form is told from the outline: with the map's own words hidden, detached and terraced houses still differ", () => {
  // Britain's maps name some houses: hidden, a detached one must seldom come out as one of a row and the other way round.
  const plain = osm => ({ ...osm, elements: osm.elements.map(e => ["terrace", "detached", "semidetached_house", "house"].includes(e.tags?.building) ? { ...e, tags: { ...e.tags, building: "yes" } } : e) });
  const named = load("place-st-albans"), blind = load("place-st-albans", plain), byId = new Map(blind.buildings.map(b => [b.id, b]));
  assert.equal(blind.buildings.length, named.buildings.length);
  assert(named.buildings.filter(b => b.kind === "terrace").every(b => byId.get(b.id).house !== "gb_semi"));
});

test("a town is found by where the map lies; elsewhere in the country the country's usual houses stand", () => {
  assert.equal(townOf({ lat: 41.8885, lon: -87.7945 }, "US").id, "oakpark");
  assert.equal(townOf({ lat: 40.7, lon: -74 }, "US"), null);
  assert.equal(townOf({ lat: 51.752, lon: -1.2445 }, "US"), null);
});

test("a country without houses of its own is drawn plain, not with Taiwan's tiles, and the page says so", () => {
  const degrees = m => m / 111320, elements = [], node = ([x, y]) => { const id = elements.length + 1; elements.push({ type: "node", id, lat: degrees(y), lon: degrees(x) }); return id; };
  for (let k = 0; k < 40; k++) { const ids = [[0, 0], [9, 0], [9, 9], [0, 9]].map(([x, y]) => node([x + 12 * k, y])); elements.push({ type: "way", id: 1000 + k, nodes: [...ids, ids[0]], tags: { building: k % 2 ? "yes" : "retail" } }); }
  const materials = country => {
    const { walls } = draw(buildScenery({ elements }, { lat: 0, lon: 0 }, { country }), { details: true }), out = new Set();
    for (let i = 0; i < walls.length; i += 8) if (walls[i + 3] > 0 && walls[i + 4] < WALL_MATERIALS.length) out.add(WALL_MATERIALS[Math.round(walls[i + 4])]);
    return out;
  };
  assert(materials("TW").has("tile"));
  const other = materials("other");
  assert(!other.has("tile") && !other.has("tile_square") && other.has("plaster"));
  assert.match(houseWords({ buildings: [{}], street: { country: "other" } }), /不屬於任何國家/);
  assert.match(houseWords({ buildings: [{ house: "us_frame" }], street: { country: "US" } }), /木造獨棟住宅（前門廊） 1 棟/);
});
