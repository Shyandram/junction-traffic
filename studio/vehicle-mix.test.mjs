import assert from "node:assert/strict";
import test from "node:test";

import { countryForPoint, signalTimingFor } from "./js/country-coarse.js";
import { PLACES, placeById } from "./js/places.js";
import { mixRecord, placeForSnapshot, resolveVehicleMix } from "./js/vehicle-mix.js";
import { GLOBAL_MIX, JURISDICTION_MIX } from "./js/vehicle-mix-data.js";

test("country-coarse: sample cities inside each outline are found, neighbours and unlisted countries are unknown", () => {
  const inside = { US: [[40.71, -74.0], [41.856, -87.66], [34.05, -118.24], [47.6, -122.33], [25.77, -80.19], [29.76, -95.37], [32.72, -117.16],
    [42.36, -71.06], [42.89, -78.87], [39.74, -104.99], [33.45, -112.07], [44.98, -93.27], [41.5, -81.7], [43.04, -87.91]],
  GB: [[51.5238, -0.1295], [51.75, -1.244], [55.95, -3.19], [55.86, -4.25], [53.48, -2.24], [51.48, -3.18], [50.37, -4.14], [57.15, -2.1]],
  TW: [[25.03, 121.56], [22.63, 120.3], [24.15, 120.67], [24.2, 121.69]] };
  for (const [country, points] of Object.entries(inside)) {
    for (const [lat, lon] of points) assert.equal(countryForPoint(lat, lon), country, `${lat},${lon}`);
  }
  const unknown = [[43.65, -79.38], [49.28, -123.12], [45.5, -73.57], [19.4, -99.13], [32.51, -117.04], [23.11, -82.37], [53.35, -6.26],
    [54.6, -5.93], [48.85, 2.35], [24.48, 118.09], [35.68, 139.7], [61.2, -149.9], [21.3, -157.86], [48.43, -123.37]];
  for (const [lat, lon] of unknown) assert.equal(countryForPoint(lat, lon), null, `${lat},${lon}`);
  assert.equal(countryForPoint(Number.NaN, 0), null);
});

// Signal rules are a matter of law, so outlying parts count too; the motorcycle-share outline does not take them (above).
test("signal timing reaches border cities and outlying parts, and stops at the border", () => {
  for (const [lat, lon, country] of [[42.3314, -83.0458, "US"], [31.7587, -106.4869, "US"], [25.9017, -97.4975, "US"], [21.95, 120.8, "TW"]]) {
    assert.equal(countryForPoint(lat, lon), country, `${lat},${lon}`);
  }
  for (const [lat, lon] of [[27.544, -99.462], [28.71, -100.47], [29.362, -100.897], [42.886, -78.878], [43.095, -79.03]]) {
    assert.equal(countryForPoint(lat, lon), "US", `${lat},${lon}`);
  }
  // Nuevo Laredo, Piedras Negras, Ciudad Acuña, Fort Erie, the mainland shore opposite Matsu.
  for (const [lat, lon] of [[27.486, -99.507], [28.7, -100.52], [29.32, -100.93], [42.9, -78.97], [26.365, 119.93]]) {
    assert.equal(signalTimingFor({ lat, lon }).country, null, `${lat},${lon}`);
  }
  // Windsor, Ciudad Juárez, Matamoros, Reynosa, Sarnia, Xiamen.
  for (const [lat, lon] of [[42.3149, -83.0364], [31.7398, -106.4856], [25.8690, -97.5027], [26.0923, -98.2775], [42.9745, -82.4066], [24.4798, 118.0894]]) {
    assert.equal(signalTimingFor({ lat, lon }).country, null, `${lat},${lon}`);
  }
  for (const [lat, lon, country] of [[23.57, 119.58, "TW"], [24.44, 118.32, "TW"], [26.16, 119.95, "TW"], [26.37, 120.49, "TW"], [21.3, -157.86, "US"], [19.72, -155.08, "US"],
    [61.2, -149.9, "US"], [64.84, -147.72, "US"]]) {
    assert.equal(signalTimingFor({ lat, lon }).country, country, `${lat},${lon}`);
  }
  // Whitehorse (Canada) is east of Alaska's 141 W border.
  assert.equal(signalTimingFor({ lat: 60.72, lon: -135.05 }).country, null);
});

test("every place's declared country matches the coarse outline at its pin", () => {
  for (const place of PLACES) {
    if (place.country === "JP") { // no outline and no share of its own yet: use the global assumption
      assert.equal(countryForPoint(place.lat, place.lon), null, place.id);
      assert.equal(resolveVehicleMix({ place }).kind, "global", place.id);
      continue;
    }
    assert.ok(JURISDICTION_MIX[place.country], `${place.id} has a country with a table entry`);
    assert.equal(countryForPoint(place.lat, place.lon), place.country, place.id);
  }
});

test("jurisdiction table: cited entries carry a measure, source URLs and an integer percent that rounds the measured share", () => {
  for (const [code, entry] of Object.entries(JURISDICTION_MIX)) {
    if (entry.status === "cited") {
      assert.ok(Number.isInteger(entry.percent) && entry.percent >= 0 && entry.percent <= 100, code);
      assert.equal(entry.percent, Math.round(entry.measured_percent), `${code}: percent is the rounded measured share`);
      assert.ok(entry.measure && entry.label && entry.year >= 2000, code);
      assert.ok(entry.source.urls.length && entry.source.urls.every(url => /^https:\/\/www\.(gov\.uk|fhwa\.dot\.gov)\//u.test(url)), `${code}: free official source`);
    } else {
      assert.equal(entry.status, "none", code);
      assert.equal(entry.percent, null, `${code}: no number without a source`);
      assert.ok(entry.reviewed.length && entry.note, `${code}: says what was reviewed and why it does not count`);
    }
  }
  // The measured shares are the published figures divided out (see the table notes), not typed-in guesses.
  assert.equal(Math.round(2.9 / 330.8 * 10000) / 100, JURISDICTION_MIX.GB.measured_percent);
  assert.equal(Math.round(20181 / 3246817 * 10000) / 100, JURISDICTION_MIX.US.measured_percent);
  assert.equal(GLOBAL_MIX.status, "assumption");
});

test("precedence: the run's setting beats the place's value, which beats the country default, which beats the global fallback", () => {
  const london = placeById("place-london-bloomsbury");
  const withOwn = { ...london, vehicleMix: { motorcyclePercent: 4, provenance: "測試用地點紀錄" } };
  const origin = { lat: 51.5, lon: -0.12 };
  assert.deepEqual([resolveVehicleMix({ explicit: 20, place: withOwn, origin }).kind, resolveVehicleMix({ explicit: 20, place: withOwn, origin }).percent], ["run", 20]);
  assert.equal(resolveVehicleMix({ explicit: 0, place: withOwn, origin }).percent, 0, "an explicit 0 is a setting, not an absent value");
  assert.deepEqual([resolveVehicleMix({ place: withOwn, origin }).kind, resolveVehicleMix({ place: withOwn, origin }).percent], ["place", 4]);
  const country = resolveVehicleMix({ place: london, origin });
  assert.deepEqual([country.kind, country.percent, country.sourceId], ["jurisdiction", 1, "GB"]);
  const byPoint = resolveVehicleMix({ origin: { lat: 41.85, lon: -87.65 } });
  assert.deepEqual([byPoint.kind, byPoint.percent, byPoint.sourceId], ["jurisdiction", 1, "US"]);
  for (const nothing of [{}, { origin: { lat: 35.68, lon: 139.7 } }, { origin: { lat: 25.03, lon: 121.56 } }, { place: placeById("place-a05") }]) {
    const global = resolveVehicleMix(nothing);
    assert.deepEqual([global.kind, global.percent, global.displayPercent], ["global", undefined, 33], JSON.stringify(nothing));
  }
});

test("labels say the share and where it comes from, in plain words", () => {
  const origin = { lat: 51.5, lon: -0.12 };
  assert.equal(resolveVehicleMix({ origin }).text, "機車比例 1%（英國道路交通統計 2023，可修改）");
  assert.equal(resolveVehicleMix({ origin: { lat: 41.85, lon: -87.65 } }).text, "機車比例 1%（美國聯邦公路總署統計 2023，可修改）");
  assert.equal(resolveVehicleMix({ origin: { lat: 25.03, lon: 121.56 } }).text, "機車比例約 33%（預設假設，台灣尚無可引用的車流比例，可修改）");
  assert.equal(resolveVehicleMix({ origin: { lat: 35.68, lon: 139.7 } }).text, "機車比例約 33%（預設假設，無法判斷此地點的國家，可修改）");
  assert.equal(resolveVehicleMix({}).text, "機車比例約 33%（預設假設，無法判斷此地點的國家，可修改）");
  assert.equal(resolveVehicleMix({ explicit: 0 }).text, "機車比例 0%（本次設定，不會有機車）");
  assert.equal(resolveVehicleMix({ explicit: 12 }).text, "機車比例 12%（本次設定）");
  assert.match(resolveVehicleMix({ origin }).detail, /全國數字，不代表這個地點/u);
  assert.match(resolveVehicleMix({ origin: { lat: 25.03, lon: 121.56 } }).detail, /不是量測值/u);
});

test("manifest record exists only for an applied default", () => {
  assert.equal(mixRecord(resolveVehicleMix({ explicit: 5 })), undefined);
  assert.equal(mixRecord(resolveVehicleMix({})), undefined);
  assert.deepEqual(mixRecord(resolveVehicleMix({ origin: { lat: 51.5, lon: -0.12 } })),
    { kind: "jurisdiction", source_id: "GB", label: "英國道路交通統計 2023", measured_percent: 0.88 });
});

test("a snapshot path finds its place, also with a leading ./ and for the walk variant", () => {
  assert.equal(placeForSnapshot("research/fixtures/place-london-bloomsbury/osm.json")?.id, "place-london-bloomsbury");
  assert.equal(placeForSnapshot("./research/fixtures/place-a05-walk/osm.json")?.id, "place-a05");
  assert.equal(placeForSnapshot("studio/runs/osm/anything.json"), null);
  assert.equal(placeForSnapshot(undefined), null);
});

test("signal timing by country: amber, red with amber, all-red, steady don't-walk and the tail after a walk clearance", () => {
  const at = (lat, lon) => signalTimingFor({ lat, lon });
  const taiwan = at(25.0, 121.3);
  // 道路交通標誌標線號誌設置規則 §231: 3 s up to 50 km/h, 4 s for 51-60, 5 s from 61; at least 1 s all-red.
  assert.deepEqual([50 / 3.6, 60 / 3.6, 70 / 3.6].map(taiwan.yellow_s), [3, 4, 5]);
  assert.deepEqual([taiwan.country, taiwan.red_yellow_s, taiwan.all_red_s, taiwan.walk_buffer_s, taiwan.after_walk_s], ["TW", 0, 1, 0, 0]);
  const britain = at(51.5, -0.2);
  assert.deepEqual([britain.yellow_s(9), britain.yellow_s(30), britain.red_yellow_s, britain.all_red_s, britain.after_walk_s], [3, 3, 2, 0, 1]);
  const usa = at(41.85, -87.66);
  // 1 s + (posted + 7 mph) / (2 x 10 ft/s2), up to a tenth, within 3-6 s: 25 mph -> 3.4 s, 45 mph -> 4.9 s (CDOT table 5).
  assert.deepEqual([10, 25, 45, 80].map(mph => usa.yellow_s(mph * 0.44704)), [3, 3.4, 4.9, 6]);
  assert.deepEqual([usa.red_yellow_s, usa.all_red_s, usa.walk_buffer_s, usa.yellow_s(undefined)], [0, 1, 2, 3]);
  const unknown = at(0, 0);
  assert.deepEqual([unknown.country, unknown.yellow_s(30), unknown.red_yellow_s, unknown.all_red_s], [null, 3, 0, 1]);
});
