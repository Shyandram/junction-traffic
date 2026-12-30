// Which side an imported place drives on when nobody says (driving-side.mjs), checked by places whose side is common knowledge.
import assert from "node:assert/strict";
import test from "node:test";

import { drivingSideFor } from "./driving-side.mjs";
import { planSiteScenario, readSiteSnapshot } from "./site-scenario.mjs";
import { selectSite, selectSiteBounds } from "./site-selection.mjs";

const at = (lat, lon, half = 300) => drivingSideFor({ origin: { lat, lon }, half_size_m: half });
const LEFT = [["London", 51.5238, -0.1295], ["Belfast", 54.597, -5.93], ["Derry", 54.9966, -7.3086], ["Dublin", 53.35, -6.26], ["Dundalk", 54.0, -6.405], ["Dover", 51.129, 1.308], ["Valletta", 35.899, 14.514],
  ["Nicosia", 35.17, 33.36], ["Tokyo", 35.681, 139.767], ["Osaka", 34.6937, 135.5023], ["Naha", 26.212, 127.679], ["Hong Kong Central", 22.2819, 114.1582], ["Kowloon", 22.3193, 114.1694], ["Sydney", -33.8688, 151.2093], ["Auckland", -36.8485, 174.7633], ["Bangkok", 13.7563, 100.5018], ["Singapore", 1.2903, 103.852], ["Kuala Lumpur", 3.139, 101.6869], ["Jakarta", -6.2, 106.816], ["Mumbai", 19.076, 72.8777],
  ["Johannesburg", -26.2041, 28.0473], ["Nairobi", -1.2921, 36.8219], ["Georgetown", 6.8013, -58.1551], ["Charlotte Amalie", 18.3419, -64.9307], ["Kingston", 17.9712, -76.7936], ["Male", 4.1755, 73.5093], ["Apia", -13.833, -171.75]];
const RIGHT = [["Taipei", 25.033, 121.5654], ["Chicago", 41.856, -87.661], ["Toronto", 43.65, -79.38], ["Paris", 48.8566, 2.3522], ["Calais", 50.9513, 1.8587], ["Boulogne", 50.7264, 1.6147], ["Berlin", 52.52, 13.405], ["Seoul", 37.5665, 126.978],
  ["Busan", 35.1796, 129.0756], ["Guangzhou", 23.1291, 113.2644], ["Shenzhen Longhua", 22.657, 114.029], ["Manila", 14.5995, 120.9842], ["Ho Chi Minh City", 10.8231, 106.6297], ["Yangon", 16.8409, 96.1735], ["San Juan", 18.4655, -66.1057],
  ["Gibraltar", 36.1408, -5.3536], ["Caracas", 10.4806, -66.9036], ["Luanda", -8.839, 13.2894], ["Kaohsiung", 22.6273, 120.3014]];
// Within a couple of kilometres of where the sides differ.
const BORDER = [["Shenzhen at Luohu", 22.532, 114.118], ["Hong Kong at Lok Ma Chau", 22.515, 114.066], ["Macau Barrier Gate", 22.215, 113.549], ["central Macau, a kilometre across the harbour from Zhuhai", 22.1915, 113.5448], ["Zhuhai Gongbei", 22.219, 113.552],
  ["Mae Sot bridge", 16.701, 98.495], ["Friendship Bridge, Nong Khai", 17.879, 102.716], ["Takutu bridge, Lethem", 3.357, -59.822], ["Rusumo bridge, Tanzania and Rwanda", -2.383, 30.783],
  // Off a left-driving ring but still within its simplification, with right-driving land 8 km away.
  ["off Lantau's north-west, Hong Kong", 22.39, 113.85]];

test("left-driving places drive on the left, right-driving on the right", () => {
  for (const [name, lat, lon] of LEFT) assert.deepEqual(at(lat, lon), { side: "left", known: true }, name);
  for (const [name, lat, lon] of RIGHT) assert.deepEqual(at(lat, lon), { side: "right", known: true }, name);
});

// Islands Natural Earth 1:10m leaves out, and open sea: the data cannot say which side, though each of these islands drives on the left.
const UNDRAWN = [["Tarawa, Betio", 1.357, 172.93], ["Hateruma", 24.059, 123.805], ["Tarama", 24.67, 124.70], ["Tory Island", 55.265, -8.22], ["Cape Clear", 51.43, -9.50],
  ["Inis Oirr", 53.06, -9.52], ["Ko Lipe", 6.49, 99.30], ["Ontong Java, Luaniua", -5.483, 159.70], ["Niuatoputapu", -15.95, -173.77], ["mid Atlantic", 30, -40]];
// On right-driving land far from any left-driving land, inland and on small islands and coasts the data does draw.
const DRAWN_RIGHT = [["Ulaanbaatar", 47.92, 106.92], ["Denver", 39.74, -104.99], ["Lanyu", 22.05, 121.55], ["Penghu, Magong", 23.565, 119.566], ["Reykjavik", 64.147, -21.942],
  ["Venice", 45.438, 12.335], ["Honolulu", 21.307, -157.858], ["Noumea", -22.276, 166.458], ["Manhattan, Battery Park", 40.703, -74.017]];

test("on no land the data draws the side is unknown; drawn right-driving land stays known", () => {
  for (const [name, lat, lon] of UNDRAWN) assert.deepEqual(at(lat, lon), { side: "right", known: false }, name);
  for (const [name, lat, lon] of DRAWN_RIGHT) assert.deepEqual(at(lat, lon), { side: "right", known: true }, name);
});

test("where the sides differ nearby the side is not guessed: right, and not known", () => {
  for (const [name, lat, lon] of BORDER) assert.deepEqual(at(lat, lon), { side: "right", known: false }, name);
  // The whole area counts, not only its centre: 14 km north of the Shenzhen River a 600 m square is clear, a 30 km rectangle is not.
  assert.equal(at(22.657, 114.029).known, true);
  assert.equal(drivingSideFor(selectSiteBounds({ minlat: 22.52, minlon: 113.9, maxlat: 22.79, maxlon: 114.16 }).area).known, false);
  assert.deepEqual(drivingSideFor({ origin: {} }), { side: "right", known: false });
});

test("a chosen place without a side takes the country's; an explicit side wins; right-driving maps are what they were", async () => {
  const london = await readSiteSnapshot(new URL("./fixtures/place-london-bloomsbury/osm.json", import.meta.url)), area = selectSite("51.5238,-0.1295", 80).area;
  const auto = planSiteScenario(london, area), left = planSiteScenario(london, area, { drivingSide: "left" }), right = planSiteScenario(london, area, { drivingSide: "right" });
  assert.equal(auto.map.import_metadata.driving_side, "left");
  assert.deepEqual(auto.map, left.map);
  assert.equal(right.map.import_metadata.driving_side, "right");
  assert.deepEqual(auto.diagnostics.map(row => row.code).filter(code => code.startsWith("driving_side")), ["driving_side_from_location"]);
  assert.deepEqual(left.diagnostics.filter(row => row.code.startsWith("driving_side")), []);
  const taoyuan = await readSiteSnapshot(new URL("./fixtures/place-a05/osm.json", import.meta.url)), site = selectSite("25.006206,121.312167", 150).area;
  assert.deepEqual(planSiteScenario(taoyuan, site), planSiteScenario(taoyuan, site, { drivingSide: "right" }));
});

test("a place whose side is unknown says so in the plan", () => {
  const osm = { version: 0.6, elements: [{ type: "node", id: 1, lat: 22.515, lon: 114.065 }, { type: "node", id: 2, lat: 22.515, lon: 114.067 }, { type: "way", id: 3, nodes: [1, 2], tags: { highway: "residential" } }] };
  const { map, diagnostics } = planSiteScenario(Buffer.from(JSON.stringify(osm)), selectSite("22.515,114.066", 150).area);
  assert.equal(map.import_metadata.driving_side, "right");
  assert.deepEqual(diagnostics.filter(row => row.code.startsWith("driving_side")).map(row => row.code), ["driving_side_unknown"]);
});
