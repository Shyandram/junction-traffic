// Vehicle looks: what the drawn bodies and their paint must be.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { pickMesh } from "./mesh-assets.js";
import { NEAR_STRIDE, VEHICLE_PARTS } from "./mesh-v2.js";
import { carPaint, PAINT_MIX } from "./paint-mix.js";

const meshes = new URL("../../assets/meshes/", import.meta.url);

// The materials the wheels of a compiled mesh use in its near level.
function wheelMaterials(key) {
  const bytes = readFileSync(new URL(`${key}.jmsh`, meshes)), start = 8 + bytes.readUInt32LE(4);
  const head = JSON.parse(bytes.subarray(8, start).toString()), used = new Set();
  for (let i = 0; i < head.near.vertices; i++) {
    const o = start + head.near.vertex_at + i * NEAR_STRIDE;
    if (VEHICLE_PARTS[bytes[o + 26]].startsWith("wheel_")) used.add(bytes[o + 24]);
  }
  return [...used].map(at => head.materials[at]);
}

test("a car's wheels are grey inside the tyre, not white mirrors of the sky", { skip: !existsSync(new URL("car_sedan.jmsh", meshes)) }, () => {
  for (const key of ["car_sedan", "car_crossover"]) {
    const flat = wheelMaterials(key).filter(m => m.base < 0);
    assert.ok(flat.some(m => m.color[0] > 0.25), `${key} has a light wheel face`);
    for (const m of flat) assert.ok(m.color.every(value => value <= 0.6) && m.metal <= 0.5, `${key}: ${m.kind} ${m.color} metal ${m.metal}`);
  }
});

test("car paint follows the country and holds no yellow or tan", () => {
  for (const country of ["TW", "GB", "US", "other", null]) {
    const seen = new Set(Array.from({ length: 2000 }, (_, i) => carPaint(country, i)));
    for (const colour of seen) {
      const [r, g, b] = [1, 3, 5].map(at => parseInt(colour.slice(at, at + 2), 16));
      assert.ok(!(r > 150 && g > 110 && b < 0.6 * r), `${country}: ${colour} reads as a taxi`);
    }
    assert.equal(seen.size, PAINT_MIX[country ?? "other"].length, `${country}`);
  }
  assert.ok(Object.values(PAINT_MIX).every(mix => mix.reduce((sum, [, weight]) => sum + weight, 0) === 100));
  assert.equal(carPaint("JP", 5), carPaint("other", 5));
});

test("a bus in Britain and in the United States has a body of that country", { skip: !existsSync(new URL("bus_gb_red.jmsh", meshes)) }, () => {
  const { assets } = JSON.parse(readFileSync(new URL("index.json", meshes), "utf8"));
  const bus = { id: "b1", type: "bus", length_m: 11.98 };
  for (const [country, keys] of [["TW", /^bus_city_\d$/], ["GB", /^bus_gb_/], ["US", /^bus_us$/]]) {
    for (const id of ["b1", "b2", "b3", "b4"]) assert.match(pickMesh(assets, { ...bus, id }, false, country).key, keys, country);
  }
  assert.ok(assets.filter(e => e.key.startsWith("bus_gb_")).every(e => e.rhd), "British buses are mirrored for traffic on the left");
});

test("cars carry their country's blank plates, and Britain's rear one is yellow", { skip: !existsSync(new URL("plate_sedan_tw.jmsh", meshes)) }, () => {
  const { assets } = JSON.parse(readFileSync(new URL("index.json", meshes), "utf8"));
  const car = { id: "c1", type: "car", length_m: 4.63 };
  for (const country of ["TW", "GB", "US"]) for (const variant of ["car.sedan", "car.suv"]) {
    const entry = pickMesh(assets, { ...car, variant }, false, country);
    assert.match(entry.extra ?? "", new RegExp(`^plate_(sedan|suv)_${country.toLowerCase()}$`), `${country} ${variant}`);
    assert.equal(entry.mesh, variant === "car.sedan" ? "car_sedan" : "car_crossover");
  }
  for (const country of ["other", null]) assert.equal(pickMesh(assets, { ...car, variant: "car.sedan" }, false, country).extra, undefined, `${country}`);
  const colours = key => { const b = readFileSync(new URL(`${key}.jmsh`, meshes)); return b.subarray(8 + b.readUInt32LE(4)); };
  const yellow = key => colours(key).includes(Buffer.from([204, 143, 5]));
  assert.ok(yellow("bus_gb_red") && yellow("bus_gb_green") && !yellow("bus_us") && !yellow("bus_city_1"), "a bus's rear plate too");
  assert.ok(yellow("plate_sedan_gb") && yellow("plate_suv_gb") && !yellow("plate_sedan_tw") && !yellow("plate_suv_us"));
});
