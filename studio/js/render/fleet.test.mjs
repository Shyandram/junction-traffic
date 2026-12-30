// Structural checks on the models produced by Studio. Stationary examples, no traffic simulation.
import assert from "node:assert/strict";
import test from "node:test";
import { cockpitOf } from "./cockpit.js";
import { driverHead } from "./driver-eye.js";
import { cars } from "./fleet/cars.js";
import { builtInVehicle, fleet } from "./fleet/catalogue.js";
import { loadStudioMeshes, meshBox, meshLamps, meshTemplate, pickMesh, rigidPair } from "./mesh-assets.js";
import { checkNear, mirrorNear, NEAR_STRIDE, partMask, partPoint } from "./mesh-v2.js";
import { variantLayout } from "./vehicle-templates.js";

const store = await loadStudioMeshes("absent", async () => ({ ok: false }));
// Preload outside the individual cases so selecting any one model by test name works.
const firstRead = fleet.map(spec => store.ready(spec));
await Promise.all(store.pending.values());
const get = key => store.entries.find(m => m.key === key);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const cross = ([x,y,z], [a,b,c]) => [y*c - z*b, z*a - x*c, x*b - y*a];
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];

// Ray segment from the driver's eye to a point on the glass or display. The vertex stream is triangle
// soup in authoring order; ownHidden leaves out window glass and the driver for the ego camera.
function obstruction(asset, end) {
  return segmentHit(asset, asset.saddleEye ?? driverHead(asset), end, node => node !== 5 && node !== 8);
}

function segmentHit(asset, start, end, include) {
  const d = sub(end, start);
  const view = new DataView(asset.buffer), pos = o => [0, 4, 8].map(k => view.getFloat32(o + k, true));
  for (let i = 0; i < asset.near.vertices; i += 3) {
    const at = i * NEAR_STRIDE;
    if (!include(view.getUint8(at + 26), view.getUint8(at + 24))) continue;
    const a = pos(at), e = sub(pos(at + NEAR_STRIDE), a), f = sub(pos(at + 2 * NEAR_STRIDE), a);
    const h = cross(d, f), det = dot(e, h);
    if (Math.abs(det) < 1e-12) continue;
    const s = sub(start, a), u = dot(s, h) / det, q = cross(s, e), v = dot(d, q) / det;
    const t = dot(f, q) / det;
    if (u >= 0 && v >= 0 && u + v <= 1 && t > 0 && t < 1) return start.map((x, j) => +(x + t*d[j]).toFixed(4));
  }
  return null;
}

test("the front entrance, axle spacing and bus role stay with their own body", () => {
  const buses = fleet.filter(m => m.draws.some(type => type.split(".")[0] === "bus"));
  for (const spec of buses) {
    assert.ok(spec.frontEntry && spec.rhd);
    assert.equal(spec.doors.length, spec.city ? 2 : 1);
    const [[f, ,r], [a]] = spec.axles;
    assert.ok(Math.abs(f - a - 6.1) < 1e-8);
    for (const [x, y] of spec.doors) for (const axle of [f, a])
      assert.ok(y < axle - r || x > axle + r, spec.key + " door occupies the wheel opening");
  }
  for (const country of ["TW","GB","US","JP"]) {
    const choices = variant => new Set(Array.from({ length:256 }, (_,i) =>
      pickMesh(store.entries, { type:"bus", id:"route-"+i, variant, length_m:12 }, false, country)?.key));
    assert.deepEqual(choices("bus.city"), new Set(["studio_bus_city"]));
    assert.deepEqual(choices("bus.coach"), new Set(["studio_bus_touring"]));
    assert.deepEqual(choices(undefined), new Set(["studio_bus_city","studio_bus_intercity"]));
  }
});

test("the city bus has a low aisle, clear of the tyres on both axles", () => {
  const spec = get("studio_bus_city"), mesh = store.ready(spec);
  const fixed = node => node === 0;
  for (const [x, track, r, width] of spec.axles) {
    // The aisle stays low through the axle area. Removing or raising the whole deck fails this check.
    assert.ok(segmentHit(mesh, [x, 0, r], [x, 0, 2 * r], fixed), "missing low floor over axle " + x);
    for (const side of [-1, 1]) for (const offset of [-0.25, 0.25]) {
      const y = side * (track / 2 + width * offset);
      assert.equal(segmentHit(mesh, [x, y, 0], [x, y, 2 * r], fixed), null, "body through tyre at " + [x,y]);
    }
  }
});

test("passenger cabin floors, side trim and seats clear the inner tyre edges", () => {
  const hits = [];
  // Use the bodies with this cabin. The car.light_truck category has a separate drive shaft.
  for (const spec of cars) {
    const mesh = store.ready(spec);
    for (const [x, track, r, width] of spec.axles) {
      for (const side of [-1, 1]) for (const offset of [0, -Math.sign(x) * r * 0.55]) {
        const y = side * ((track - width) / 2 + 0.01);
        const h = Math.sqrt(r * r - offset * offset);
        const hit = segmentHit(mesh, [x + offset, y, r - h], [x + offset, y, r + h], node => node === 0);
        if (hit) hits.push([spec.key, ...hit]);
      }
    }
  }
  assert.deepEqual(hits, [], "cabin crosses a tyre");
});

test("door seams follow the side panel up to the window", () => {
  const gaps = [];
  function check(spec, x, material, relief) {
    const mesh = store.ready(spec), half = spec.size_m[1] / 2;
    for (const side of [-1, 1]) for (const z of [spec.sill - 0.116, spec.sill - 0.032]) {
      const layer = kind => segmentHit(mesh, [x, side * (half + 0.08), z], [x, side * (half - 0.1), z],
        (node, mat) => node === 0 && mesh.materials[mat].kind === kind);
      const skin = layer("paint"), seam = layer(material);
      assert.ok(skin, spec.key + " missing panel at " + [x, side, z]);
      // The seam lies on the 4 mm decal layer, or one layer above the service livery.
      if (!seam || Math.round((seam[1] - skin[1]) * side * 1000) !== relief)
        gaps.push([spec.key, x, side, z, skin[1], seam?.[1]]);
    }
  }
  for (const spec of fleet.filter(m => m.cabHeight)) {
    // The low flatbed has its own bonneted cab. The box carrier shares the cab-over.
    if (spec.key === "studio_flatbed") check(spec, spec.cabRear + 0.182, "plastic", 4);
    else {
      check(spec, spec.cabRear + 0.496, "metal", 4);
      if (spec.crew) check(spec, spec.cabRear + 1.611, "metal", 4);
    }
  }
  for (const spec of cars) check(spec, spec.pillar, "metal", 8);
  for (const key of ["studio_panel", "studio_rescue_tw", "studio_rescue_gb", "studio_rescue_us"]) {
    const spec = get(key);
    if (spec.high === undefined) check(spec, spec.eye[0] - 0.313, "metal", 8);
    else check(spec, spec.eye[0] - 0.29, "plastic", 8);
  }
  assert.deepEqual(gaps, [], "door seam missing or detached");
});

// Measured outwards along the body axes, in millimetres. A square dashboard end can cut the rounded foot of a pillar.
test("the dashboard stays inside the cab outline", () => {
  const out = [];
  for (const spec of fleet.filter(m => m.cockpit && m.kind === "vehicle")) {
    const mesh = store.ready(spec), view = new DataView(mesh.buffer), width = spec.size_m[1];
    const seen = new Set(), dash = mesh.materials.findIndex(m => m.kind === "plastic" && m.rough === 0.7);
    assert.ok(dash >= 0);
    let worst = 0, at = null;
    // Its upright edges have no vertices near the waist, so cut every triangle at a few heights.
    const cuts = [];
    for (let i = 0; i < mesh.near.vertices; i += 3) {
      const o = i * NEAR_STRIDE;
      if (view.getUint8(o + 26) !== 0 || view.getUint8(o + 24) !== dash) continue;
      const [a, b, c] = [0, 1, 2].map(j => [0, 4, 8].map(k => view.getFloat32(o + j * NEAR_STRIDE + k, true)));
      for (const drop of [0.01, 0.1, 0.2]) for (const [p, q] of [[a, b], [b, c], [c, a]]) {
        const t = (spec.sill - drop - p[2]) / (q[2] - p[2]);
        if (t >= 0 && t <= 1) cuts.push(p.map((v, k) => v + t * (q[k] - v)));
      }
    }
    for (const p of cuts) {
      const name = p.map(v => v.toFixed(3)).join();
      if (seen.has(name) || p[0] < spec.cockpit.cluster[0]) continue;
      seen.add(name);
      const skin = (node, m) => node === 0 && mesh.materials[m].kind === "paint";
      const side = Math.sign(p[1]) || 1, beyond = [p[0], side * (width / 2 + 0.2), p[2]];
      if (segmentHit(mesh, beyond, p, skin)) continue;
      const gaps = [[p[0], side * (width / 2 - 0.5), p[2]], [p[0] - 0.4, p[1], p[2]]].map(q => segmentHit(mesh, p, q, skin))
        .filter(Boolean).map(q => Math.hypot(...sub(q, p)) * 1000);
      const gap = Math.min(...gaps);
      if (gap > worst) { worst = gap; at = p; }
    }
    if (at) out.push([spec.key, +worst.toFixed(1), ...at.map(v => +v.toFixed(3))]);
  }
  assert.deepEqual(out, [], "cab fittings outside the body");
});

test("a missing optional mesh folder leaves all authored models loadable", () => {
  assert.equal(new Set(fleet.map(row => row.key)).size, fleet.length);
  assert.equal(builtInVehicle("not_a_model"), undefined);
  assert.equal(store.entries.length, fleet.length);
  for (const [i, spec] of fleet.entries()) {
    assert.equal(firstRead[i], null);
    assert.equal(store.ready(spec)?.key, spec.key);
  }
});

for (const spec of fleet.filter(m => m.ridden && m.moto)) {
  test(spec.key + " has both reflective faces in front of the case and clear of the handlebars", () => {
    const body = store.ready(spec);
    for (const { side, centre: [x,y,z], width } of cockpitOf(body.key, false).mirrors) {
      for (const u of [-0.4, 0, 0.4]) {
        const hit = obstruction(body, [x, y + width * u, z]);
        assert.equal(hit, null, side + " mirror hidden by geometry at " + hit);
      }
    }
  });
}

for (const spec of fleet.filter(m => m.kind === "vehicle")) {
  const { key, axles, draws, size_m: size } = spec;
  test(key + " has solid, glass and two independent distance levels with working lamps", () => {
    const mesh = store.ready(spec);
    checkNear(mesh, mesh.buffer, mesh.start);
    const { near, buffer } = mesh;
    const index = near.index_bytes === 2 ? new Uint16Array(buffer, near.index_at) : new Uint32Array(buffer, near.index_at);
    const vertices = new DataView(buffer);
    assert.equal(index.length, near.indices);
    const indicators = () => new Set(draws.includes("trailer") ? ["back:l", "back:r"] : ["front:l", "front:r", "back:l", "back:r"]);
    const sideOf = (x, y) => (x > 0 ? "front:" : "back:") + (y > 0 ? "l" : "r");
    const parts = new Set(), missingSignals = indicators();
    for (let i = 0; i < index.length; i++) {
      const at = index[i] * NEAR_STRIDE;
      const node = vertices.getUint8(at + 26);
      if ((node === 5) !== (i >= near.indices - near.glass_indices)) assert.fail("incorrect glass pass " + i);
      if (Math.hypot(...[12, 13, 14].map(j => vertices.getInt8(at + j))) < 125) assert.fail("unnormalised vertex " + i);
      const part = vertices.getUint8(at + 25);
      parts.add(part);
      if (part === 4) missingSignals.delete(sideOf(vertices.getFloat32(at, true), vertices.getFloat32(at + 4, true)));
    }
    assert.deepEqual([...missingSignals], [], key + " near turn signals");
    const emergency = draws.some(id => /ambulance|police|fire_engine/.test(id));
    const lamps = draws.includes("trailer") ? [2, 4] : [2, 3, 4];
    if (emergency) lamps.push(15, 16);
    const wheelCodes = axles.length > 2 ? [9, 10, 11, 12, 13] : [9, 10, 11, 12];
    for (const part of lamps) assert.ok(parts.has(part), "near " + part);
    if (spec.cockpit) assert.ok(near.glass_indices > 0);
    let last = near.indices;
    for (const level of [0, 1]) {
      const data = meshTemplate(mesh, level);
      assert.ok(data.length % 33 === 0 && data.every(Number.isFinite));
      const codes = new Set(), missing = indicators();
      for (let i = 10; i < data.length; i += 11) {
        codes.add(data[i]);
        if (data[i] === 4) missing.delete(sideOf(data[i - 10], data[i - 9]));
      }
      assert.deepEqual([...missing], [], key + " level " + level + " turn signals");
      for (const part of [...lamps, ...wheelCodes]) assert.ok(codes.has(part), "level " + level + ", part " + part);
      assert.ok(data.length / 11 < last);
      last = data.length / 11;
    }
    assert.equal(meshLamps(mesh).length, draws.includes("trailer") ? 2 : 4);
  });

  if (axles) test(key + " has correct wheel pivots, rolling radii and steering", () => {
    const mesh = store.ready(spec);
    if (spec.layout) {
      const layout = variantLayout(spec.layout);
      assert.deepEqual(size, [layout.length, layout.width, layout.height]);
      assert.deepEqual(axles.slice(0, 2).map(row => row[0]), [layout.axleFront * size[0], layout.axleRear * size[0]]);
    }
    const reversed = axles.length > 2 ? mirrorNear(mesh) : null;
    for (const [i, [x, track, r]] of axles.entries()) for (const side of [1, -1]) {
      const node = [1, 3, 9, 11][i] + +(side < 0);
      const { radius, pivot } = mesh.parts[node];
      assert.deepEqual(pivot, [x, track * side / 2, r]);
      assert.equal(radius, r);
      if (i >= 2) {
        const name = `wheel_${i + 1}${side > 0 ? "l" : "r"}`;
        const opposite = node + side;
        assert.equal(partMask(mesh.parts, [name]), 1 << node);
        assert.equal(partMask(reversed.parts, [name]), 1 << opposite);
        assert.deepEqual(reversed.parts[opposite].pivot, pivot);
      }
      const turned = partPoint(mesh.parts, node, [x, pivot[1], 2*r], r*Math.PI/2, 0.2);
      assert.ok(Math.abs(turned[1] - pivot[1] - (i ? 0 : r*Math.sin(0.2))) < 1e-7);
      assert.ok(Math.abs(turned[2] - r) < 1e-7);
    }
  });

  if (spec.cockpit) test(key + " has a clear view to the road, instrument and mirror centres", () => {
    const mesh = store.ready(spec);
    for (const right of spec.rhd ? [false, true] : [false]) {
      const body = right ? mirrorNear(mesh) : mesh;
      // Mirroring the driver's seat must leave each detached-wheel bit on its road side.
      for (let corner = 0; corner < 4; corner++) {
        const node = 1 + (right ? corner ^ 1 : corner);
        assert.equal(partMask(body.parts, ["driver"], 1 << corner), (1 << 8) | (1 << node));
        assert.equal(Math.sign(body.parts[node].pivot[1]), corner % 2 ? -1 : 1);
      }
      const { mirrors, cluster } = cockpitOf(body.key, right);
      const eye = driverHead(body);
      assert.equal(eye[1], right ? -spec.eye[1] : spec.eye[1]);
      assert.equal(eye[1], cluster.centre[1]);
      for (const target of [...mirrors, cluster, { side: "road", centre: [eye[0] + 15, eye[1], 0] }]) {
        // A narrow A-pillar can leave the centre free while hiding a third of a fender mirror.
        const across = (spec.hail || spec.frontEntry) && target.side && target.width ? [-0.45, 0, 0.45] : [0];
        for (const u of across) {
          const [x, y, z] = target.centre;
          const up = spec.frontEntry && target.height && target.side ? [-0.42, 0, 0.42] : [0];
          for (const v of up) {
            const point = [x, y + (target.width ?? 0)*u, z + (target.height ?? 0)*v];
            const hit = obstruction(body, point);
            assert.equal(hit, null, (target.side ?? "cluster") + " hidden by geometry at " + hit + " aiming at " + point);
          }
        }
      }
    }
  });
}

test("Taiwanese ambulance fits response bodies and never replaces an ordinary sedan", () => {
  const choose = (length_m, fields, country) => pickMesh(store.entries, { type: "car", id: "first", length_m, ...fields }, false, country)?.key;
  const rescue = get("studio_rescue_tw"), length = rescue.size_m[0];
  assert.equal(choose(length, { response_role: "ambulance" }, "TW"), rescue.key);
  assert.equal(choose(length, { variant: "car.ambulance" }), rescue.key);
  for (const country of ["GB", "US", "JP", null]) assert.notEqual(choose(length, { response_role: "ambulance" }, country), rescue.key);
  assert.notEqual(choose(4.5, { response_role: "ambulance" }, "TW"), rescue.key);
  assert.notEqual(choose(length, {}, "TW"), rescue.key);
  assert.notEqual(choose(length, { response_role: "ambulance", variant: "car.sedan" }, "TW"), rescue.key);
});

test("the dry box pivots on the tractor saddle, above the wheels and behind the cab at full articulation", () => {
  const [cab, box] = rigidPair({ type: "articulated_vehicle", length_m: 16.5, position_m: [0, 0, 0] });
  const spec = get("studio_tractor"), trailer = get("studio_trailer");
  const k = meshBox(spec, cab).length_m / spec.size_m[0];
  const pivot = cab.position_m[0] + spec.hitch[0] * k;
  const kingpin = box.position_m[0] + trailer.hitch[0];
  assert.ok(Math.abs(pivot - kingpin) < trailer.hitch[2]);
  assert.ok(spec.hitch[1]*k >= trailer.hitch[1] && spec.hitch[1]*k <= trailer.floor + 1e-10);
  assert.ok((spec.axles[1][2]*2 + 0.083)*k < trailer.floor);
  // The whole circle swept by either leading corner stays behind the cab and intake.
  const swept = Math.hypot(trailer.size_m[0] / 2 - trailer.hitch[0], trailer.size_m[1] / 2);
  assert.ok(pivot + swept < cab.position_m[0] + (spec.intake - 0.016)*k);
});

test("regional dressing leaves four different passenger silhouettes, even without file assets", () => {
  for (const country of [null, "TW", "GB", "JP", "US", "other"]) {
    const seen = new Set(), shapes = new Set();
    for (let i = 0; i < 256; i++) {
      const actor = { type: "car", length_m: 4.5, id: "fleet-" + i };
      const picked = pickMesh(store.entries, actor, false, country);
      assert.equal(picked.market, country === "other" ? null : country);
      assert.equal(picked, pickMesh(store.entries, actor, false, country));
      if (picked.hail) { assert.equal(country,"JP"); continue; }
      assert.ok(!picked.taxi && !picked.patrol);
      seen.add(picked.family);
      shapes.add([picked.deck, picked.hatch, picked.brow, picked.sill].join(","));
    }
    assert.equal(seen.size, 4);
    assert.equal(shapes.size, seen.size, "a change of plate or paint cannot count as another body");
  }
});

test("plates are on the correct end, use local dimensions and keep the British rear yellow", () => {
  const plateSizes = { TW: [0.38,0.16], GB: [0.52,0.111], US: [0.305,0.152], JP: [0.33,0.165] };
  for (const spec of fleet.filter(s => s.replaces)) {
    const mesh = store.ready(spec), view = new DataView(mesh.buffer);
    const [w,h] = plateSizes[spec.market];
    for (const dir of [-1,1]) {
      let y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let i = 0; i < mesh.near.vertices; i++) {
        const offset = i * NEAR_STRIDE;
        const x = view.getFloat32(offset, true), y = view.getFloat32(offset+4, true), z = view.getFloat32(offset+8, true);
        if (Math.abs(dir*x - spec.size_m[0]/2 - (dir > 0 ? 0.0375 : 0.0235)) > 1e-5 || Math.abs(y) > 0.3) continue;
        const [red, green, blue] = mesh.materials[view.getUint8(offset+24)].color;
        assert.ok(red > 0.85 && green > 0.7);
        assert.equal(blue < 0.5, dir < 0 && spec.market === "GB");
        y0 = Math.min(y0,y); y1 = Math.max(y1,y); z0 = Math.min(z0,z); z1 = Math.max(z1,z);
      }
      assert.ok(Math.abs(y1-y0-w) < 1e-5 && Math.abs(z1-z0-h) < 1e-5, spec.key + " " + dir + " " + [y1-y0, z1-z0]);
    }
  }
});

test("service and patrol bodies do not leak into other markets or ordinary traffic", () => {
  for (const country of ["TW","GB","US","JP"]) {
    const agent = { type: "car", id: "p1", length_m: 4.5 };
    const patrol = pickMesh(store.entries, { ...agent, response_role: "police" }, false, country);
    assert.equal(patrol.key, "studio_police_" + country.toLowerCase());
    assert.equal(patrol.tall, ["GB","US"].includes(country));
    assert.equal(pickMesh(store.entries, { ...agent, variant: "car.police" }, false, country), patrol);
    assert.equal(pickMesh(store.entries, { ...agent, variant: "car.taxi" }, false, country)?.taxi, ["TW","JP"].includes(country) ? true : undefined);
    assert.notEqual(pickMesh(store.entries, agent, false, country), patrol);
  }
});

test("response and variant selection match the market, cab and frame length", () => {
  const choose = (type, country, length_m, fields) => pickMesh(store.entries, { id: "dispatch", type, length_m, ...fields }, false, country);
  for (const country of ["TW", "GB", "US", "JP"]) {
    for (const length of [8.5, 10, 10.5]) {
      for (const [role, name] of [["fire_engine", "fire_" + country.toLowerCase()], ["tow_truck", "recovery"], ["garbage_truck", "refuse"]]) {
        const variant = "heavy_vehicle." + role;
        const entry = choose("heavy_vehicle", country, length, { variant });
        assert.equal(entry?.key, "studio_" + name + (length === 8.5 ? "" : "_long"));
        if (role !== "garbage_truck") assert.equal(choose("heavy_vehicle", country, length, { response_role: role }), entry);
        const { axles: [[front,, r], [rear,, radius]], deck, cabRear, size_m: [l] } = entry;
        assert.ok(front - r > cabRear && front + r < l/2);
        assert.ok(rear + radius < cabRear && rear - radius > -l/2);
        assert.ok(2*radius < deck - 0.108);
      }
    }
    const rescue = choose("car", country, 5.304, { response_role: "ambulance" });
    if (country === "JP") assert.equal(rescue, null);
    else {
      assert.equal(rescue.key, "studio_rescue_" + country.toLowerCase());
      assert.equal(rescue, choose("car", country, 5.304, { variant: "car.ambulance" }));
      if (country !== "TW") {
        assert.equal(choose("car", country, country === "GB" ? 6.2 : 6.5, { response_role: "ambulance" }), rescue);
        assert.ok(Math.abs(rescue.axles[0][0] - rescue.axles[1][0] - 148*0.0254) < 1e-8);
      }
    }
  }
  assert.equal(choose("heavy_vehicle", "TW", 10, {})?.key, "studio_stake_long");
});
