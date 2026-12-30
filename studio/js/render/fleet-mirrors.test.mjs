import assert from "node:assert/strict";
import test from "node:test";
import { Renderer } from "./renderer.js";
import { rigidPair } from "./mesh-assets.js";

const tractor = { position_m: [2, 1, 0], yaw_rad: 0.4, length_m: 6, width_m: 2.49, height_m: 3.1 };
const trailer = { position_m: [-3, 1, 0], yaw_rad: -0.2, length_m: 13.6, width_m: 2.5, height_m: 3.6 };
const semi = { id: "unit", type: "articulated_vehicle", length_m: 16.5, width_m: 2.5, height_m: 3.6,
  position_m: [0, 0, 0], yaw_rad: 0, articulation: { tractor, trailer } };

// Record the same batches the mirror pass hands to the GPU, including those hidden from the main camera.
function mirror(agent, { ready = false, near = [], parked = [], other = [], meshFor, shape } = {}) {
  const drawn = [];
  const renderer = Object.assign(Object.create(Renderer.prototype), {
    gl: { uniform1f() {} }, programs: { realism: {} }, meshReplay: true, applyUniforms: () => ({}),
    near: { models: new Map(near.map((value, index) => {
      const [id, key] = Array.isArray(value) ? value : [value, value.split(":").at(-1)];
      return [index, { asset: { key }, agents: [{ id }] }];
    })), draw() {} },
    scenery: true, street: { data: { parked } }, meshAssets: {},
    meshFor: meshFor ?? (part => ready ? { key: part.type, size_m: [part.length_m, 2.5, 3.5], frames: 1 } : null),
    meshModel: mesh => mesh.key, models: { has: () => true, get: () => ({ upload() {}, draw() {} }) },
    bodyShapeTemplate: shape ?? Renderer.prototype.bodyShapeTemplate,
    instanceBuffer: name => name, writeInstance: (name, i, row) => drawn.push([name, row]),
  });
  renderer.drawMirrorTraffic([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], [0, 0, 1], { agents: [agent, ...other] });
  return drawn;
}

test("the cab, trailer and mirror use one vehicle's turn and warning lamp timing", () => {
  const renderer = Object.assign(Object.create(Renderer.prototype), {
    realism: true, agentColor: () => [0, 0, 0], rgb: colour => colour,
  });
  const data = new Float32Array(16);
  const lamps = (row, timeNs) => {
    renderer.writeInstance(data, 0, row, { colorMode: "natural", timeNs });
    return { indicator: data[13], flash: data[14], bank: data[11] & 3072 };
  };
  for (const articulation of [semi.articulation, undefined]) {
    const whole = { ...semi, articulation, indicator: "left", beacon: "amber" };
    const halves = rigidPair(whole);
    const reflected = mirror(whole, { ready: true }).map(([, row]) => row);
    assert.deepEqual(halves.map(row => row.id), ["unit:tractor", "unit:trailer"]);
    assert.deepEqual(reflected.map(row => row.id), halves.map(row => row.id));
    const flashes = new Set(), banks = new Set();
    for (let timeNs = 0; timeNs < 1e9; timeNs += 5e7) {
      const target = lamps(whole, timeNs);
      flashes.add(target.flash);
      banks.add(target.bank);
      for (const part of [...halves, ...reflected]) {
        assert.deepEqual(lamps(part, timeNs), target, part.id + " at " + timeNs);
      }
    }
    assert.deepEqual(flashes, new Set([0, 1]));
    assert.deepEqual(banks, new Set([1024, 2048]));
  }
});

test("a missing model cannot erase an articulated lorry from a mirror", () => {
  assert.deepEqual(mirror(semi).map(([key, part]) => [key, part.position_m, part.yaw_rad]),
    [["tractor_unit", tractor.position_m, 0.4], ["trailer_unit", trailer.position_m, -0.2]]);
  assert.deepEqual(mirror(semi, { ready: true }).map(([key]) => key), ["tractor", "trailer"]);
});

test("mirror keeps the other half when just one half has a near mesh", () => {
  for (const actual of [semi, { ...semi, articulation: undefined }]) {
    const ids = rigidPair(actual).map(p => p.id);
    for (const i of [0, 1]) {
      const visible = mirror(actual, { ready: true, near: [ids[i]] });
      assert.deepEqual(visible.map(([, agent]) => agent.id), [ids[1 - i]]);
    }
    assert.deepEqual(mirror(actual, { ready: true, near: ids }), []);
  }
});

test("the split suspension view keeps the computed axle and cab poses in the mirror", () => {
  const part = { ...trailer, roll_axis_height_m: 1.2, roll_rad: 0.19, axle_roll_rad: 0.03 };
  const rows = mirror({ ...semi, articulation: { tractor, trailer: part } }, { ready: true });
  assert.deepEqual(rows.map(([key, body]) => [key, body.roll_rad]), [["tractor_unit", undefined], ["trailer_body", 0.19], ["trailer_axles", 0.03]]);
});

const bike = { id: "bike", type: "bicycle", length_m: 1.8, position_m: [0, 0, 0] };
const frame = { key: "frame", size_m: [1.8, 0.68, 1.8], frames: 1 };
const powered = { ...frame, extra: { ...frame, key: "battery" } };

test("a plate or battery is kept in mirrors even if only its carrier is near", () => {
  const meshFor = () => powered;
  for (const near of [[], [["bike", "frame:rhd"]], [["bike", "battery"]], [["bike", "frame:saddle"], ["bike", "battery"]]]) {
    const keys = mirror(bike, { near, meshFor }).map(([key]) => key);
    assert.deepEqual(keys, ["battery", "frame"].filter(key => near.every(([, drawn]) => drawn.split(":")[0] !== key)));
  }
});

test("mirrors see parked and released machines without putting the rider back on", () => {
  const parked = [{ ...bike, parked: true, id: "parked:1" }];
  const meshFor = (agent, bare) => bare ? { ...powered, key: "empty" } : powered;
  const cases = [
    [{ ...bike, rider_separated: true }, [], "empty"],
    [bike, [{ source_vehicle_id: "bike", joints: [{}] }], "empty"],
    [bike, [{ source_vehicle_id: "bike", rider_role: "passenger", joints: [{}] }], "frame"],
  ];
  for (const [machine, other, carrier] of cases) {
    const rows = mirror(machine, { other, parked, meshFor });
    assert.deepEqual(rows.map(([key, a]) => [key, a.id]),
      [["battery", "bike"], ["battery", "parked:1"], [carrier, "bike"], ["empty", "parked:1"]]);
  }
  assert.deepEqual(mirror(bike, { parked, meshFor: agent => agent.parked ? null : frame }).map(([key]) => key), ["frame"]);
});

test("a mirror keeps the dent, suspension pivot and three remaining wheels, plus the released wheel", () => {
  const pivot = [0.1, 0, 0.5];
  const car = { id: "motor", type: "car", length_m: 4.6, width_m: 1.8, height_m: 1.4, position_m: [0, 0, 0],
    detached_wheel_mask: 2, suspension_geometry: {
      body_pivot_m: pivot, wheel_diameter_m: 0.62, wheel_width_m: 0.19,
      wheels: [[1.2, 0.7, 0], [1.2, -0.7, 0], [-1.5, 0.7, 0], [-1.5, -0.7, 0]].map((offset_m, i) =>
        ({ offset_m, yaw_offset_rad: 0, ...(i === 0 ? { spin_angle_rad: 0.5 } : {}) })),
    } };
  const loose = { type: "wheel_object", id: "loose", length_m: 0.62, width_m: 0.19, height_m: 0.62,
    position_m: [0.5, -2, 0], wheel_motion: { center_m: [0.5, -2, 0.31], orientation_wxyz: [1, 0, 0, 0] } };
  const rows = mirror(car, { other: [loose], ready: true, shape: (a, base, mounted) => {
    if (a === loose) return null;
    assert.equal(a, car);
    assert.ok(mounted);
    assert.equal(base, "car");
    return { name: "dent", permanent: true };
  } });
  const [[key, body]] = rows;
  assert.equal(key, "dent");
  assert.equal(body.nativeBodyMesh, true);
  assert.deepEqual(body.nativeSuspensionPivot, pivot);
  assert.deepEqual(rows.filter(([, a]) => a.type === "mounted_wheel").map(([key, wheel]) => [key, wheel.position_m]), [
    ["spinning_wheel", [1.2, 0.7, 0]], ["mounted_wheel", [-1.5, 0.7, 0]], ["mounted_wheel", [-1.5, -0.7, 0]],
  ]);
  assert.deepEqual(rows.find(([, a]) => a.id === loose.id), ["spinning_wheel", loose]);
});
