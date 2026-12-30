import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { builtInVehicle } from "./fleet/catalogue.js";
import { dashFor, liningBelow } from "./dash.js";
import { cockpitOf } from "./cockpit.js";
import { driverHead } from "./driver-eye.js";
import { parseMeshAsset } from "./mesh-assets.js";
import { mirrorNear } from "./mesh-v2.js";

const load = key => {
  const file = new URL(`../../assets/meshes/${key}.jmsh`, import.meta.url);
  if (!existsSync(file)) return null;
  const raw = readFileSync(file);
  return parseMeshAsset(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
};

test("a car whose own mesh has a dashboard is given none", () => {
  for (const key of ["car_sedan", "truck_canter", "studio_saloon", "studio_tractor"]) {
    const asset = builtInVehicle(key) ?? load(key);
    if (!asset) continue;
    assert.equal(dashFor(asset), null, key);
    assert.deepEqual(liningBelow(asset), [1e9, -1e9], key);
  }
});

for (const key of ["car_crossover", "van_nv200", "truck_isuzu", "chassis_isuzu", "tractor_daf", "bus_city_1", "bus_city_2", "bus_coach", "bus_us", "bus_gb_red", "bus_gb_green"]) {
  test(`${key}: a dashboard under the windscreen, a wheel and a dial the driver can read`, { skip: !load(key) }, () => {
    const asset = load(key), eye = driverHead(asset), dash = dashFor(asset);
    assert.ok(dash.triangles.length > 30 && dash.triangles.length % 3 === 0);
    for (const [x, y, z, shade] of dash.triangles) {
      assert.ok(x > eye[0] + 0.25, `in front of the driver: ${x} from ${eye[0]}`);
      assert.ok(z < eye[2] - 0.17, `below the road ahead: ${z} under ${eye[2]}`);
      assert.ok(Math.abs(y) < asset.size_m[1] / 2 && shade > 0 && shade < 0.4);
    }
    const [x, y, z] = dash.dial.centre;
    assert.ok(Math.abs(y - eye[1]) < 1e-9, "straight before the driver");
    assert.ok((eye[2] - z) / (x - eye[0]) < Math.tan(26 * Math.PI / 180), "within the picture");
    assert.ok(dash.dial.plain);
    const right = mirrorNear(asset);
    assert.ok(dashFor(right).dial.centre[1] < 0, "with the driver on the right the dial is there too");
    assert.equal(dashFor(asset), dash, "made once");
    const [floor, front] = liningBelow(asset);
    if (asset.size_m[2] > 3) assert.ok(floor < eye[2] - 0.9, "a lorry's or bus's front below the windscreen too, livery and all");
    assert.ok(floor < eye[2] - 0.4, "its own paint is lining below the dashboard's edge too, the shell being bare");
    assert.ok(front > eye[0] + 0.5 && front <= asset.size_m[0] / 2 + 0.05, `as far as the windscreen's foot: ${front}`);
  });
}

test("the crossover's inside mirror hangs on a stalk from the header", { skip: !load("car_crossover") }, () => {
  const asset = load("car_crossover"), mirror = cockpitOf("car_crossover", false).mirrors[2], { stalk } = dashFor(asset);
  const zs = stalk.map(point => point[2]), xs = stalk.map(point => point[0]), top = mirror.centre[2] + mirror.height / 2;
  assert.ok(stalk.length >= 24 && stalk.length % 3 === 0);
  assert.ok(Math.min(...zs) < top && Math.min(...zs) > mirror.centre[2], "from the top of the mirror");
  assert.ok(Math.max(...zs) > top + 0.008 && Math.max(...zs) < asset.size_m[2], "up into the header, under the roof");
  assert.ok(Math.min(...xs) < mirror.centre[0] - 0.04, "back to where the windscreen meets the roof, where the driver sees it");
  const van = load("van_nv200");
  if (van) assert.deepEqual(dashFor(van).stalk, []);
});
