import assert from "node:assert/strict";
import { test } from "node:test";

import { LIBRARY } from "../../../library/index.js";
import { suspensionWheelWellLayout } from "./car-wheel-wells.js";
import { DEFAULT_HEIGHT, DIRECTOR_BOX, FALLBACK_SUFFIX, TIERS, TRAILER_AXLE_MESH_HALF_TRACK, TRAILER_AXLE_MESH_RADIUS,
  addCurvedGuardrail, addGuardrailPost, bentPole, buildDistanceTemplates, buildGlowTemplates, buildTemplates, directorFigures, directorTemplate, fitCarWheelWells, fitTractorDriveAxles, resolveTemplate, taperedPole, variantColor, variantLabel,
  slipbaseUpperMesh, variantLayout, variantTitle } from "./models.js";
import { MeshBuilder, STRIDE } from "./geometry.js";
import { GUARDRAIL_PANEL_FACE, guardrailSection } from "./guardrail-section.js";
import { hexToRgb, v3 } from "./math.js";
import { GLASS, TYRE } from "./template-builder.js";
import { Renderer, poleHousingInstances, poleSlipbaseInstance, poleSlipbaseUpperInstance, poleTubeInstances, slipbaseBoltInstances,
  suspensionWheelInstances } from "./renderer.js";
import { interpolateObservation } from "../sources/common.js";
import { shapePermanentBody } from "./vehicle-body-shape.js";

const FLOATS = 11; // x y z, normal, rgb, a, part
const vehicleVariants = LIBRARY.variants.filter(id => LIBRARY.entry(LIBRARY.entry(id).class).domain === "vehicle");

test("native pole bending moves the shaft and mounted housing through the same bend", () => {
  const pole = { id: "pole", type: "pole", position_m: [10, 0, 0], height_m: 10, width_m: 1,
    pole_orientation_wxyz: [1, 0, 0, 0], pole_fall: { tip_position_m: [13, 0, 10],
      bend: { position_m: [11, 0, 6], station_fraction: 0.6 } },
    pole_housings: [{ position_m: [0.1, 0, 8], size_m: [0.2, 0.3, 0.4] }] };
  assert.ok(v3.length(v3.sub(poleHousingInstances(pole)[0].position_m, [12.1, 0, 8])) < 1e-12);
  const mesh = bentPole(0.5, 0.6, [1, 0], [3, 0]);
  const ring = [];
  for (let i = 0; i < mesh.length; i += FLOATS) {
    if (Math.abs(mesh[i + 2] - 0.6) < 1e-7) ring.push(mesh[i]);
  }
  assert.ok(ring.length > 12 && Math.abs(Math.min(...ring) - 0.65) < 1e-6 &&
    Math.abs(Math.max(...ring) - 1.35) < 1e-6);
});

test("released pole ground compression blends with the replay pose", () => {
  const sample = (time_ns, z, compression, peak, work) => ({
    time_ns, agents: [],
    physics_objects: [{ id: "mast", kind: "pole", position_m: [0, 0, z], physics_state: "moving", pole_fall: {
      ground_compression: { compression_m: compression, peak_compression_m: peak, damping_work_j: work },
    } }],
  });
  const before = sample(0, 0, 0, 0, 0), after = sample(20_000_000, -0.02, 0.02, 0.02, 80);
  const [mid] = interpolateObservation(before, after, 0.5, 0.02).objects;
  assert.equal(mid.position_m[2], -0.01);
  assert.deepEqual(mid.pole_fall.ground_compression, { compression_m: 0.01, peak_compression_m: 0.01, damping_work_j: 40 });
});

const templateOf = id => LIBRARY.entry(id).render.template;
const sameData = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);

test("a shaped native car keeps its physics origin and wheel settings in both render and shadow passes", () => {
  const draw = Renderer.prototype.writeInstance.bind({ agentColor: () => "#222222", rgb: () => [0.2, 0.2, 0.2] });
  const agent = { position_m: [10, -3, 0], type: "car", length_m: 4, width_m: 2, height_m: 1.4, yaw_rad: Math.PI / 2,
    body_bounds_m: { min: [-2, -1, 0], max: [1.5, 1, 1.4] }, damage: { front: 0.9 }, detached_wheel_mask: 2 };
  const data = new Float64Array(16);
  draw(data, 0, { ...agent, nativeBodyMesh: true }, {});
  assert.deepEqual(Array.from(data.slice(0, 7)), [10, -3, 0, Math.PI / 2, 4, 2, 1.4]);
  assert.equal(data[15], 2 << 16);
  draw(data, 0, agent, {}, true);
  assert.equal(data[1], -3.25);
  assert.equal(data[4], 3.5 * 1.02);
});

test("native mounted wheels keep separate tread heights and steer around the vehicle yaw", () => {
  const agent = {
    id: "car", type: "car", position_m: [6, 8, 3], yaw_rad: Math.PI / 2,
    roll_rad: 0.41, pitch_rad: 0.22, suspension_heave_m: 0.16, _fade: 0.45, length_m: 4.1, width_m: 1.8, height_m: 1.5,
    detached_wheel_mask: 2,
    suspension_geometry: { body_pivot_m: [0.02, -0.01, 0.55], wheel_diameter_m: 0.62, wheel_width_m: 0.205, wheels: [
      { offset_m: [1.27, 0.75, 0.14], yaw_offset_rad: 0.17 }, null,
      { offset_m: [-1.33, 0.75, 0], yaw_offset_rad: 0, tyre_compression_m: 0.028 },
      { offset_m: [-1.33, -0.75, 0.02], yaw_offset_rad: 0.02, tyre_compression_m: 0.36 },
    ] },
  };
  const draw = Renderer.prototype.writeInstance.bind({ agentColor: () => "#222222", rgb: () => [0.2, 0.2, 0.2] });
  const parts = suspensionWheelInstances(agent);
  assert.equal(parts.length, 3);
  const poses = [[5.25, 9.27, 3.14, Math.PI / 2 + 0.17], [5.25, 6.67, 3, Math.PI / 2], [6.75, 6.67, 3.02, Math.PI / 2 + 0.02]];
  const data = new Float64Array(16);
  for (const [index, wheel] of parts.entries()) {
    draw(data, 0, wheel, {});
    for (const [i, value] of poses[index].entries()) assert.ok(Math.abs(data[i] - value) < 1e-12);
    assert.deepEqual(Array.from(data.slice(4, 8)), [0.62, 0.205, 0.62, 0]);
    assert.equal(data[11], index === 1 ? 16 | 64 : 16);
    assert.equal(data[12], 0);
    assert.equal(data[13], index === 1 ? 0.028 : 0);
  }
  const narrowRim = suspensionWheelInstances({ ...agent,
    suspension_geometry: { ...agent.suspension_geometry, wheel_rim_radius_m: 0.16 } });
  draw(data, 0, narrowRim[0], {});
  assert.equal(data[11], 16 | 64);
  assert.equal(data[13], 0, "an airborne wheel keeps its rigid hub dimensions");
  assert.equal(data[14], 0.16 / (0.31 * 0.62));
  const patchedGeometry = { ...agent.suspension_geometry, wheels: agent.suspension_geometry.wheels.slice() };
  patchedGeometry.wheels[0] = { ...patchedGeometry.wheels[0],
    beam_tread_patch: { normal: [-0.6, 0, 0.8], plane_m: 0.021, compression_m: 0.034 }, spin_angle_rad: 4 * Math.PI + 0.7 };
  const [patched] = suspensionWheelInstances({ ...agent, suspension_geometry: patchedGeometry });
  draw(data, 0, patched, {});
  assert.equal(data[7], 0.021);
  assert.deepEqual(Array.from(data.slice(8, 12)), [-0.6, 0, 0.8, 16 | 128 | 256]);
  assert.ok(Math.abs(data[15] - 0.7) < 1e-12);
  const pivot = agent.suspension_geometry.body_pivot_m;
  draw(data, 0, { ...agent, nativeSuspensionPivot: pivot }, {});
  assert.equal(data[11], 16 | 32);
  const c = Math.cos(agent.pitch_rad), s = Math.sin(agent.pitch_rad);
  const cr = Math.cos(agent.roll_rad), sr = Math.sin(agent.roll_rad);
  const axes = [[0, c, s], [-cr, -s * sr, c * sr], [sr, -s * cr, c * cr]];
  for (const [axis, value] of [6 - pivot[1], 8 + pivot[0], 3 + pivot[2] + agent.suspension_heave_m].entries()) {
    const reconstructedPivot = data[axis] + axes.reduce((sum, direction, i) => sum + direction[axis] * pivot[i], 0);
    assert.ok(Math.abs(reconstructedPivot - value) < 1e-12);
  }
  assert.equal(suspensionWheelInstances({ ...agent, suspension_geometry: undefined }), null);
});

test("a detached spatial wheel renders at its native hub and quaternion", () => {
  const draw = Renderer.prototype.writeInstance.bind({ agentColor: () => "#222222", rgb: () => [0.2, 0.2, 0.2] });
  const data = new Float64Array(16);
  const root = Math.sqrt(0.5);
  draw(data, 0, { id: "wheel", type: "wheel_object", position_m: [4, 2, 0.3], length_m: 0.6, width_m: 0.2, height_m: 0.6,
    wheel_motion: { center_m: [4, 2, 0.6], orientation_wxyz: [root, root, 0, 0] } }, {});
  assert.deepEqual(Array.from(data.slice(0, 3)), [4, 2, 0.6]);
  assert.ok(Math.abs(data[7] - root) < 1e-12);
  assert.ok(Math.abs(data[8] - root) < 1e-12);
  assert.equal(data[11], 512);
});

test("the Studio trailer uses the same pitch pivot after applying the roll offset", () => {
  const instance = new Float64Array(16);
  const pivot = [-3.5, -0.6, -0.02];
  const origin = [17, -5, 3];
  const yaw = 0.4, roll = 0.5, pitch = 0.19, arm = 1.5;
  const offset = [-0.16, -0.05];
  Renderer.prototype.writeInstance.call({ agentColor: () => "#222222", rgb: () => [0.2, 0.2, 0.2] }, instance, 0, {
    position_m: origin, length_m: 13, width_m: 2.45, height_m: 3.7, yaw_rad: yaw, pitch_rad: pitch, roll_rad: roll,
    roll_axis_height_m: arm, roll_axis_offset_m: offset, pitch_pivot_m: pivot,
  }, {});
  const unpitchedZ = arm * (1 - Math.cos(roll)) + offset[1];
  const slide = arm * Math.sin(roll) + offset[0];
  const vertical = unpitchedZ - pivot[2];
  const shift = pivot[0] * (1 - Math.cos(pitch)) - vertical * Math.sin(pitch);
  const expected = [origin[0] + Math.cos(yaw) * shift - Math.sin(yaw) * slide,
    origin[1] + Math.sin(yaw) * shift + Math.cos(yaw) * slide,
    origin[2] + pivot[2] - pivot[0] * Math.sin(pitch) + vertical * Math.cos(pitch)];
  for (let axis = 0; axis < 3; axis++) assert.ok(Math.abs(instance[axis] - expected[axis]) < 1e-12);
  assert.equal(instance[7], pitch);
  assert.equal(instance[12], roll);
});

test("a flat trailer axle follows its native station without needing a pitch pivot", () => {
  const draw = Renderer.prototype.writeInstance.bind({ agentColor: () => "#222222", rgb: () => [0.2, 0.2, 0.2] });
  for (const offset of [-2.2, -3.57]) {
    const data = new Float64Array(16);
    draw(data, 0, { type: "articulated_vehicle", position_m: [12, 7, 3], width_m: 2.4, length_m: 1, height_m: 1,
      yaw_rad: Math.PI / 2, axle_mesh_offset_m: offset, suspension_heave_m: 0 }, {});
    assert.equal(data[0], 12);
    assert.equal(data[1], 7 + offset);
    assert.equal(data[2], 3);
  }
});

test("a banked unsprung wheel keeps its hub on the axle while moving its tread to the native contact height", () => {
  const base = { type: "articulated_vehicle", position_m: [12, 7, 3], width_m: 2.4, length_m: 1, height_m: 1,
    yaw_rad: 0.4, pitch_rad: -0.07, roll_rad: 0.11, roll_axis_height_m: 0, axle_elevation_m: 3.6, axle_mesh_offset_m: -2.3,
    pitch_pivot_m: [0.1, 0, 1.7] };
  const draw = Renderer.prototype.writeInstance.bind({ agentColor: () => "#222222", rgb: () => [0.2, 0.2, 0.2] });
  for (const [side, offset] of [[1, 0.028], [-1, -0.017]]) {
    const data = new Float64Array(16);
    draw(data, 0, { ...base, axle_wheel_side: side, tread_offset_m: offset }, {});
    const verticalAxis = Math.cos(base.roll_rad) * Math.cos(base.pitch_rad);
    const treadZ = base.axle_elevation_m + side * base.width_m * TRAILER_AXLE_MESH_HALF_TRACK *
      Math.sin(base.roll_rad) * Math.cos(base.pitch_rad);
    assert.ok(Math.abs(data[2] - treadZ - offset) < 1e-12);
    assert.ok(Math.abs(data[2] + TRAILER_AXLE_MESH_RADIUS * data[6] * verticalAxis -
      (treadZ + TRAILER_AXLE_MESH_RADIUS * verticalAxis)) < 1e-12);
  }
});

test("every vehicle variant names a template and has one in both tiers", () => {
  assert.ok(vehicleVariants.length >= 20, `${vehicleVariants.length} vehicle variants`);
  for (const tier of TIERS) {
    const templates = buildTemplates(tier);
    for (const id of vehicleVariants) {
      const name = templateOf(id);
      assert.ok(name, `${id} has no render.template`);
      const data = templates[name];
      assert.ok(data instanceof Float32Array && data.length > 0 && data.length % FLOATS === 0, `${tier}: ${id} → ${name}`);
    }
  }
});

test("the brief's template names all exist in both tiers", () => {
  const names = ["sedan", "suv", "taxi", "van", "light_truck", "police", "ambulance", "scooter", "e_scooter", "underbone",
    "heavy_motorcycle", "bicycle", "e_bike", "city_bus", "coach", "rigid_truck", "garbage_truck", "fire_engine", "tow_truck",
    "semi_trailer", "full_trailer"];
  for (const tier of TIERS) {
    const templates = buildTemplates(tier);
    for (const name of names) assert.ok(templates[name]?.length, `${tier}: ${name}`);
  }
});

test("distant vehicles retain distinct glazing, cab, cargo and riderless silhouettes", () => {
  const far = buildDistanceTemplates();
  for (const [key, data] of Object.entries(far)) {
    assert.ok(data instanceof Float32Array && data.length % (3 * FLOATS) === 0);
    const triangleLimit = key === "full_trailer" ? 410 : 400;
    assert.ok(data.length < triangleLimit * 3 * FLOATS, `${key} retains a bounded distance mesh`);
    assert.ok(data.every(Number.isFinite));
  }
  for (const [a, b] of [["car", "bus"], ["bus", "heavy_vehicle"], ["heavy_vehicle", "articulated_vehicle"],
    ["van", "car"], ["van", "ambulance"], ["semi_trailer", "full_trailer"],
    ["motorcycle", "bicycle"], ["motorcycle", "motorcycle_riderless"]]) {
    assert.equal(sameData(far[a], far[b]), false);
  }
  const maxHeight = data => Math.max(...data.filter((_, index) => index % FLOATS === 2));
  assert.ok(maxHeight(far.motorcycle_riderless) < maxHeight(far.motorcycle));
});

test("tractor drive tyre meshes use the native axle stations on both sides", () => {
  const tyre = hexToRgb(TYRE);
  const length = 6.84, height = 3.56;
  for (const tier of TIERS) {
    const mesh = fitTractorDriveAxles(tier, [-0.41, -0.095], length / height);
    const tread = new Set();
    const rearX = [], rearZ = [];
    for (let i = 0; i < mesh.length; i += FLOATS) {
      const [x, y, z] = mesh.subarray(i, i + 3);
      if (!tyre.every((value, k) => Math.abs(mesh[i + 6 + k] - value) < 1e-6)) continue;
      if (z < 1e-6) tread.add(`${x.toFixed(3)}:${Math.sign(y)}`);
      if (x < -0.25) {
        rearX.push(x * length);
        rearZ.push(z * height);
      }
    }
    assert.deepEqual([...tread].sort(), ["-0.095:-1", "-0.095:1", "-0.410:-1", "-0.410:1", "0.310:-1", "0.310:1"]);
    assert.ok(Math.abs(Math.max(...rearX) - Math.min(...rearX) - Math.max(...rearZ)) < 1e-6);
  }
});

test("the sprung tractor body and road-supported wheels keep separate meshes", () => {
  const tyre = hexToRgb(TYRE);
  const countTyreVertices = mesh => {
    let count = 0;
    for (let i = 0; i < mesh.length; i += FLOATS) {
      if (tyre.every((value, k) => Math.abs(mesh[i + 6 + k] - value) < 1e-6)) count++;
    }
    return count;
  };
  for (const tier of TIERS) {
    const stations = [-0.41, -0.095], aspect = 6.84 / 3.56;
    const cab = fitTractorDriveAxles(tier, stations, aspect, "body");
    const axles = fitTractorDriveAxles(tier, stations, aspect, "axles");
    assert.equal(countTyreVertices(cab), 0);
    assert.equal(countTyreVertices(axles) * FLOATS, axles.length);
    assert.equal(cab.length + axles.length, fitTractorDriveAxles(tier, stations, aspect).length);
  }
});

test("distant cars, buses and rigid trucks keep road-level tyres on both sides of their axles", () => {
  const far = buildDistanceTemplates();
  const { axleFront, axleRear } = variantLayout("bus.city");
  const coach = variantLayout("bus.coach");
  const tyre = hexToRgb(TYRE);
  for (const [type, axles] of [
    ["car", [-0.31, 0.31]], ["bus", [axleRear, axleFront]], ["coach", [coach.axleRear, coach.axleFront]],
    ["heavy_vehicle", [-0.36, -0.22, 0.38]],
  ]) {
    const vertices = [];
    for (let i = 0; i < far[type].length; i += FLOATS) {
      if (tyre.every((value, k) => Math.abs(far[type][i + 6 + k] - value) < 1e-6)) {
        vertices.push(far[type].subarray(i, i + FLOATS));
      }
    }
    for (const x of axles) for (const side of [-1, 1]) {
      const atSide = vertices.filter(vertex => vertex[1] * side > 0.25);
      assert.ok(atSide.some(vertex => Math.abs(vertex[0] - x) < 1e-6 && vertex[2] === 0),
        `${type} wheel at ${x} on side ${side}`);
    }
    if (axles.length === 2) assert.deepEqual([...new Set(vertices.map(vertex => vertex[10]))].sort((a, b) => a - b), [9, 10, 11, 12]);
  }
});

test("rigid cargo walls and the class model have vertical ribs and two rear doors", () => {
  for (const tier of TIERS) {
    const templates = buildTemplates(tier);
    for (const name of ["heavy_vehicle", "rigid_truck"]) {
      const data = templates[name];
      const ribs = new Set();
      const doors = new Set();
      for (let i = 0; i < data.length; i += FLOATS) {
        const [x, y, z, nx, ny] = data.subarray(i, i + 5);
        if (y > 0.4929 && y < 0.4991 && z > 0.9 && Math.abs(nx) > 0.3 && ny > 0.3) ribs.add(x);
        if (Math.abs(x + 0.493) < 1e-5 && z > 0.87 && nx < -0.6) doors.add(Math.sign(y));
      }
      assert.ok(ribs.size >= (tier === "detailed" ? 48 : 24), `${tier}/${name} has pressed side channels`);
      assert.deepEqual([...doors].sort(), [-1, 1], `${tier}/${name} has split rear doors`);
    }
  }
});

test("semi trailers and full trailers retain their distinct gaps and axles when switching to the distance meshes", () => {
  const far = buildDistanceTemplates();
  const names = new Set(Object.keys(far));
  const near = buildTemplates("detailed");
  const articulated = "articulated_vehicle";
  const specs = [
    [undefined, articulated, [0.297, 0.323], [-0.43, -0.35, 0.22, 0.42]],
    [`${articulated}.semi_trailer`, "semi_trailer", [0.314, 0.341], [-0.43, -0.35, 0.22, 0.42]],
    [`${articulated}.full_trailer`, "full_trailer", [-0.058, 0.098], [-0.4, -0.3, -0.1, 0.22, 0.42]],
  ];
  const tyre = hexToRgb(TYRE);
  const glass = hexToRgb(GLASS);
  const couplingColor = hexToRgb("#2c3236");
  const matches = (data, i, rgb) => rgb.every((value, k) => Math.abs(data[i + 6 + k] - value) < 1e-6);
  for (const [variant, name, [g0, g1], axles] of specs) {
    assert.equal(resolveTemplate(names, { type: articulated, variant }), name);
    for (const data of [near[name], far[name]]) {
      const groundTreads = new Set();
      let rearRoof = false, windows = false;
      for (let i = 0; i < data.length; i += FLOATS) {
        const [x, y, z] = data.subarray(i, i + 3);
        const inGap = x > g0 && x < g1;
        assert.ok(!inGap || z < 0.30, `${name} leaves air above its coupling`);
        rearRoof ||= x < -0.35 && z > 0.85;
        windows ||= x > 0.32 && z > 0.48 && matches(data, i, glass);
        if (Math.abs(y) > 0.3 && z < 1e-6 && matches(data, i, tyre)) groundTreads.add(x.toFixed(2));
      }
      const gapCenter = (g0 + g1) / 2;
      let coupling = false;
      for (let i = 0; i < data.length; i += 3 * FLOATS) {
        if (!matches(data, i, couplingColor) || Math.abs(data[i + 1]) > 0.30 || data[i + 2] < 0.10) continue;
        const x = [data[i], data[i + FLOATS], data[i + 2 * FLOATS]];
        coupling ||= Math.min(...x) < gapCenter && Math.max(...x) > gapCenter;
      }
      assert.ok(rearRoof && windows && coupling, `${name} shows its cargo, glass and coupling`);
      for (const x of axles) assert.ok(groundTreads.has(x.toFixed(2)), `${name} axle ${x} still reaches the ground`);
    }
  }
});

test("unclassified objects use a curved volume in both render tiers", () => {
  for (const tier of TIERS) {
    const models = buildTemplates(tier);
    const mesh = models[resolveTemplate(new Set(Object.keys(models)), { type: "unknown" })];
    for (let i = 0; i < mesh.length; i += FLOATS) {
      assert.ok(Math.abs(Math.hypot(mesh[i], mesh[i + 1], mesh[i + 2] - 0.5) - 0.5) < 1e-6);
    }
  }
});

test("bicycle tyres leave their wheel openings clear in every render tier", () => {
  const tyre = hexToRgb(TYRE);
  const { axleFront, axleRear } = variantLayout("bicycle.standard");
  const templates = [...TIERS.map(tier => [tier, buildTemplates(tier).bicycle, 0.201]),
    ["distance", buildDistanceTemplates().bicycle, 0.22]];
  for (const [tier, mesh, height] of templates) {
    const axles = new Set();
    for (let i = 0; i < mesh.length; i += 3 * FLOATS) {
      if (!tyre.every((value, channel) => Math.abs(mesh[i + 6 + channel] - value) < 1e-6)) continue;
      const x = (mesh[i] + mesh[i + FLOATS] + mesh[i + 2 * FLOATS]) / 3;
      const z = (mesh[i + 2] + mesh[i + FLOATS + 2] + mesh[i + 2 * FLOATS + 2]) / 3;
      const axle = x < 0 ? axleRear : axleFront;
      axles.add(axle);
      assert.ok(Math.hypot((x - axle) / 0.194, (z - height) / height) > 0.74, tier);
    }
    assert.equal(axles.size, 2, tier);
  }
});

test("bus glazing follows the front and rear shell across the center and both edges at every distance", () => {
  const glass = hexToRgb(GLASS);
  for (const tier of [...TIERS, "distance"]) {
    const templates = tier === "distance" ? buildDistanceTemplates() : buildTemplates(tier);
    for (const [name, heights] of [["bus", [0.46, 0.61, 0.80]], ["coach", [0.54, 0.70, 0.86]]]) {
      const mesh = templates[name];
      const endDepth = (y, z, end, window) => {
        let depth = -Infinity;
        for (let i = 0; i < mesh.length; i += 3 * FLOATS) {
          if (window ? !glass.every((value, k) => Math.abs(mesh[i + 6 + k] - value) < 1e-6) : mesh[i + 10] !== 1) continue;
          const [ax, ay, az] = mesh.subarray(i, i + 3);
          const [bx, by, bz] = mesh.subarray(i + FLOATS, i + FLOATS + 3);
          const [cx, cy, cz] = mesh.subarray(i + 2 * FLOATS, i + 2 * FLOATS + 3);
          const area = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
          if (Math.abs(area) < 1e-8) continue;
          const u = ((y - ay) * (cz - az) - (z - az) * (cy - ay)) / area;
          const v = ((by - ay) * (z - az) - (bz - az) * (y - ay)) / area;
          if (u >= -1e-6 && v >= -1e-6 && u + v <= 1 + 1e-6) {
            depth = Math.max(depth, end * (ax + u * (bx - ax) + v * (cx - ax)));
          }
        }
        return depth;
      };
      for (const z of heights) for (const y of [-0.42, -0.27, 0, 0.27, 0.42]) for (const end of [-1, 1]) {
        const glazing = endDepth(y, z, end, true);
        assert(glazing > 0.35 && glazing > endDepth(y, z, end, false), `${tier}/${name} end ${end} at ${y}, ${z}`);
      }
    }
  }
});

test("the physics pole uses a round shaft from its base to its tip", () => {
  for (const tier of TIERS) {
    const templates = buildTemplates(tier);
    const mesh = templates[resolveTemplate(new Set(Object.keys(templates)), { type: "pole" })];
    const z = mesh.filter((_, i) => i % FLOATS === 2);
    assert.equal(Math.min(...z), 0);
    assert.equal(Math.max(...z), 1);
    const crossSection = new Set();
    for (let i = 0; i < mesh.length; i += FLOATS) {
      if (Math.abs(mesh[i + 2] - 0.08) < 1e-6) {
        assert.ok(Math.abs(Math.hypot(mesh[i], mesh[i + 1]) - 0.43) < 1e-6);
        crossSection.add(Math.atan2(mesh[i + 1], mesh[i]));
      }
    }
    assert.equal(crossSection.size, 20);
  }
});

test("a lamp housing follows its shaft quaternion at an interpolated replay time", () => {
  const housing = { position_m: [0.6, 0.2, 4], size_m: [0.6, 0.28, 0.18] };
  const s = Math.SQRT1_2;
  const record = (time_ns, position_m, pole_orientation_wxyz) => ({ time_ns, agents: [], physics_objects: [{
    id: "lamp", position_m, pole_orientation_wxyz, pole_housings: [housing], height_m: 5,
  }] });
  const planted = record(0, [1, 2, 0], [1, 0, 0, 0]);
  const fallen = record(2e7, [3, 2, 0], [s, 0, s, 0]);
  const mid = interpolateObservation(planted, fallen, 0.5).objects[0];
  const [part] = poleHousingInstances(mid);
  const center = [2 + s * (4 + 0.6), 2.2, s * (4 - 0.6)];
  part.position_m.forEach((value, axis) => assert.ok(Math.abs(value - center[axis]) < 1e-10));
  assert.deepEqual([part.length_m, part.width_m, part.height_m], housing.size_m);
  const housingMesh = buildTemplates("minimal").pole_housing;
  const finishColors = new Set();
  for (let i = 0; i < housingMesh.length; i += 11) finishColors.add(housingMesh[i + 6]);
  assert.equal(finishColors.size, 2);
  assert.ok(buildTemplates("detailed").pole_housing.length > housingMesh.length);
  const project = point => point.map(value => value * 50);
  assert.equal(Renderer.prototype.pick.call({ viewProj: true, project }, ...project(center).slice(0, 2),
    [{ ...mid, type: "pole", position_m: [2, 2, 0] }]), "lamp");
});

test("measured pole taper keeps round rings at the two observed diameters", () => {
  const mesh = taperedPole(0.3);
  const radii = [[], []];
  for (let i = 0; i < mesh.length; i += FLOATS) {
    const z = mesh[i + 2];
    assert.ok(z === 0 || z === 1);
    radii[z].push(Math.hypot(mesh[i], mesh[i + 1]));
  }
  assert.ok(Math.abs(Math.max(...radii[0]) - 0.5) < 1e-6);
  assert.ok(Math.abs(Math.max(...radii[1]) - 0.15) < 1e-6);
  assert.ok(radii.every(ring => ring.filter(radius => radius > 0).length >= 20));
});

test("a tube cap follows its shaft through replay and can be picked away from the mast", () => {
  const tube = { position_m: [0, 2, 4], axis_m: [0, 4, 0], diameter_m: 0.13 };
  const s = Math.SQRT1_2;
  const frame = (time_ns, pole_orientation_wxyz) => ({ time_ns, agents: [], physics_objects: [{
    id: "lamp", position_m: [1, 2, 0], pole_orientation_wxyz, pole_tubes: [tube], height_m: 5,
  }] });
  const mid = interpolateObservation(frame(0, [1, 0, 0, 0]), frame(2e7, [s, s, 0, 0]), 0.5).objects[0];
  const [part] = poleTubeInstances(mid);
  const expectedCenter = [1, 2 - 2 * s, 6 * s], expectedAxis = [0, 4 * s, 4 * s];
  for (const [i, value] of expectedCenter.entries()) assert.ok(Math.abs(part.position_m[i] - value) < 1e-10);
  for (const [i, value] of expectedAxis.entries()) assert.ok(Math.abs(part.axis_m[i] - value) < 1e-10);
  assert.equal(part.width_m, tube.diameter_m);
  assert.ok(Math.abs(part.height_m - 4) < 1e-10);
  const endpoint = v3.add(expectedCenter, v3.scale(expectedAxis, 0.5));
  const project = ([x, y, z]) => [(x + y) * 60, z * 60];
  assert.equal(Renderer.prototype.pick.call({ viewProj: true, project }, ...project(endpoint), [{ ...mid, type: "pole" }]), "lamp");
});

test("the slipbase stays installed and selectable as the released pole moves in replay", () => {
  const plate = { top_center_m: [1, 2, 0.15], size_m: [0.4, 0.3], ground_z_m: 0.01, yaw_rad: 0.23 };
  const observation = (time_ns, position_m) => ({ time_ns, agents: [], physics_objects: [{
    id: "lamp", kind: "pole", position_m, pole_slipbase: plate, height_m: 5,
  }] });
  const mid = interpolateObservation(observation(0, [1, 2, 0.15]), observation(1e7, [12, 2, 0.07]), 0.75).objects[0];
  assert.ok(mid.position_m[0] > 9);
  const mesh = poleSlipbaseInstance(mid);
  assert.deepEqual(mesh.position_m, [1, 2, 0.01]);
  assert.deepEqual([mesh.length_m, mesh.width_m, mesh.yaw_rad], [0.4, 0.3, 0.23]);
  assert.ok(Math.abs(mesh.height_m - 0.14) < 1e-10);
  const project = ([x, y, z]) => [x * 60, (y + z) * 60];
  assert.equal(Renderer.prototype.pick.call({ viewProj: true, project }, ...project(plate.top_center_m), [{ ...mid, type: "pole" }]), "lamp");
});

test("an upper slipbase plate follows the pole with its native open slot intact", () => {
  const rim = [[0.12, 0], [0.2, 0.06], [0.2, 0.2], [-0.2, 0.2], [-0.2, -0.2], [0.2, -0.2], [0.2, -0.06]];
  const upper = { size_m: [0.4, 0.4, 0.04], rim_xy_m: rim, mass_kg: 30 };
  const s = Math.SQRT1_2;
  const pole = { position_m: [3, -2, 1], pole_orientation_wxyz: [s, 0, s, 0], pole_slipbase_upper_plate: upper };
  const plate = poleSlipbaseUpperInstance(pole);
  assert.deepEqual(plate.rim_xy_m, rim);
  plate.position_m.forEach((value, axis) => assert.ok(Math.abs(value - [3.02, -2, 1][axis]) < 1e-10));
  const mesh = slipbaseUpperMesh(rim, 0.4, 0.4);
  let topArea = 0;
  for (let i = 0; i < mesh.length; i += 3 * FLOATS) {
    const [a, b, c] = [0, 1, 2].map(j => mesh.slice(i + j * FLOATS, i + j * FLOATS + 3));
    if (a[2] === 1 && b[2] === 1 && c[2] === 1) {
      const [, , twiceArea] = v3.cross(v3.sub(b, a), v3.sub(c, a));
      topArea += 0.4 * 0.4 * twiceArea / 2;
    }
  }
  assert.ok(Math.abs(topArea - (0.4 * 0.4 - 0.08 * 0.12 / 2)) < 1e-8);
});

test("slipbase fasteners stay at their seats until each native exit timestamp", () => {
  const lower = { top_center_m: [2, 1, 0.1], size_m: [0.4, 0.4], yaw_rad: Math.PI / 2, ground_z_m: 0 };
  const upper = { size_m: [0.4, 0.4, 0.025], rim_xy_m: [[0.2, 0.2], [-0.2, 0.2], [-0.2, -0.2], [0.2, -0.2]] };
  const installed = [{ position_xy_m: [0.15, 0], preload_n: 2000 }, { position_xy_m: [-0.15, 0], preload_n: 3000 }];
  const frame = (time_ns, bolts, x) => ({ time_ns, agents: [], physics_objects: [{
    id: "pole", kind: "pole", position_m: [x, 1, 0.1], pole_orientation_wxyz: [1, 0, 0, 0],
    pole_slipbase: lower, pole_slipbase_upper_plate: upper, pole_slipbase_clamps: { bolts },
  }] });
  const prior = frame(0, installed, 2);
  const next = frame(1e8, [{ ...installed[0], exit_s: 0.07, exit_time_ns: 7e7 },
    { ...installed[1], exit_s: 0.09, exit_time_ns: 9e7 }], 2.2);
  const instances = alpha => {
    const [pole] = interpolateObservation(prior, next, alpha).objects;
    return slipbaseBoltInstances(pole, poleSlipbaseInstance(pole), poleSlipbaseUpperInstance(pole));
  };
  assert.equal(instances(0.6).length, 2);
  assert.deepEqual(instances(0.8).map(bolt => bolt.position_m), [[2, 0.85, 0.125]]);
  assert.equal(instances(0.95).length, 0);
});

test("the rolling trailer separates its mounted wheels from the sprung body", () => {
  for (const tier of TIERS) {
    const { trailer_body, trailer_axles, trailer_unit } = buildTemplates(tier);
    assert.equal(trailer_body.length + trailer_axles.length, trailer_unit.length);
    const height = mesh => mesh.filter((_, index) => index % FLOATS === 2);
    assert.ok(Math.min(...height(trailer_body)) >= 0.129);
    assert.ok(Math.max(...height(trailer_axles)) <= 0.131);
    assert.equal(Math.min(...height(trailer_axles)), 0);
  }
});

test("the tandem trailer renders a round tyre on each side of a single independently posed axle", () => {
  for (const tier of TIERS) {
    const { trailer_axle: mesh } = buildTemplates(tier);
    const values = axis => Array.from(mesh).filter((_, index) => index % FLOATS === axis);
    assert.ok(Math.abs(Math.max(...values(0)) - 0.47) < 1e-6);
    assert.ok(Math.abs(Math.min(...values(0)) + 0.47) < 1e-6);
    assert.ok(Math.abs(Math.max(...values(2)) - 0.94) < 1e-6);
    assert.equal(Math.min(...values(2)), 0);
  }
});

test("neighboring curved rail meshes share the corrugated edge and omit internal end caps", () => {
  const station = (x, y) => [[x, y + 0.12, 0], [x, y - 0.12, 0]];
  const joint = station(1, 0.3);
  const before = new MeshBuilder(), after = new MeshBuilder();
  addCurvedGuardrail(before, { stations_m: [station(0, 0), joint], joined: [false, true] }, 0.78);
  addCurvedGuardrail(after, { stations_m: [joint, station(2, 0.4)], joined: [true, false] }, 0.78);
  const jointVertices = mesh => {
    const edge = new Set();
    for (let i = 0; i < mesh.data.length; i += 3 * STRIDE) {
      const triangle = [i, i + STRIDE, i + 2 * STRIDE].map(index => mesh.data.slice(index, index + 3));
      assert.ok(!triangle.every(([x]) => x === 1), "the joint has no cross-section cap");
      for (const [x, y, z] of triangle) if (x === 1) edge.add(`${y},${z}`);
    }
    return edge;
  };
  assert.equal(jointVertices(before).size, 2 * GUARDRAIL_PANEL_FACE.length);
  assert.deepEqual(jointVertices(before), jointVertices(after));
});

test("a W-beam uses the same two curved crowns and thin steel in the template and map section", () => {
  for (const z of [(0.67 - 0.56) / 0.44, (0.89 - 0.56) / 0.44]) {
    const peak = GUARDRAIL_PANEL_FACE.find(point => Math.abs(point[1] - z) < 1e-8);
    assert.ok(Math.abs(peak[0] - 0.29) < 1e-12);
    assert.equal(peak[2], 0);
  }
  const section = guardrailSection(0.26, 0.52, 0.8);
  const backStart = section.length - 1;
  assert.ok(Math.abs(section[0][0] - section[backStart][0] - 0.00416) < 1e-12);
  assert.equal(section[0][1], 0.52);
  assert.ok(Math.abs(Math.max(...section.map(([, z]) => z)) - 0.8) < 1e-12);
  const template = buildTemplates("minimal").guardrail;
  for (const tier of TIERS) assert.deepEqual(buildTemplates(tier).guardrail, template);
  const mesh = new MeshBuilder();
  addCurvedGuardrail(mesh, { stations_m: [[[-0.5, 0.5, 0], [-0.5, -0.5, 0]], [[0.5, 0.5, 0], [0.5, -0.5, 0]]],
    joined: [false, false] }, 1);
  const expected = new Set(), dynamic = new Set();
  const key = (data, i) => data.slice(i, i + 3).map(value => Math.round(value * 1e6)).join(",");
  for (let i = 0; i < template.length; i += FLOATS) expected.add(key(template, i));
  for (let i = 0; i < mesh.data.length; i += STRIDE) dynamic.add(key(mesh.data, i));
  assert.deepEqual(dynamic, expected);
});

test("an installed W-beam moves both crowns without changing the stamped panel depth", () => {
  const profile = { stations_m: [[[0, 0.2, 0], [0, -0.2, 0]], [[2, 0.2, 0], [2, -0.2, 0]]],
    joined: [false, false], panel_depth_m: 0.31 };
  for (const top of [0.48, 0.78]) {
    const mesh = new MeshBuilder();
    addCurvedGuardrail(mesh, profile, top);
    const elevations = Array.from({ length: mesh.vertexCount }, (_, i) => mesh.data[i * STRIDE + 2]);
    assert.ok(Math.abs(Math.min(...elevations) - (top - 0.31)) < 1e-12);
    assert.ok(Math.abs(Math.max(...elevations) - top) < 1e-12);
  }
});

test("a curved W-beam follows the banked station and smooths the steel surface", () => {
  const mesh = new MeshBuilder();
  const banked = [1, 0.2, 0.1];
  addCurvedGuardrail(mesh, { stations_m: [[[0, 0.2, 0.2], [0, -0.2, 0]], [banked, [1, -0.2, 0]]],
    joined: [false, true] }, 0.8);
  assert.equal(mesh.material, 0, "the shared mesh retains the caller's material for subsequent objects");
  const lastFront = GUARDRAIL_PANEL_FACE.at(-1);
  const height = 0.8 + (lastFront[0] + 0.5) * banked[2];
  const top = mesh.data.some((value, i) => i % STRIDE === 2 && mesh.data[i - 2] === 1 && Math.abs(value - height) < 1e-12);
  assert.ok(top, "the rail retains the left and right elevations of a banked station");
  const direction = i => {
    const vector = mesh.data.slice(i + 3, i + 6);
    const length = Math.hypot(...vector);
    assert.ok(length >= 7 - 1e-9 && length < 8);
    return vector.map(value => value / length);
  };
  let smoothFaces = 0;
  for (let i = 0; i < mesh.data.length; i += STRIDE * 3) {
    const a = direction(i), b = direction(i + STRIDE * 2);
    if (Math.abs(a.reduce((sum, value, k) => sum + value * b[k], 0) - 1) > 1e-6) smoothFaces++;
  }
  assert.ok(smoothFaces > 0, "the stamped lobes interpolate their lighting normals");
});

test("a rolling W-beam extrudes along its native panel axis", () => {
  const mesh = new MeshBuilder();
  addCurvedGuardrail(mesh, { joined: [false, false], panel_up_xyz: [0, -1, 0],
    stations_m: [[[0, 0, 0.2], [0, 0, -0.2]], [[1, 0, 0.2], [1, 0, -0.2]]] }, 0.8);
  const vertices = Array.from({ length: mesh.data.length / STRIDE }, (_, i) => mesh.data.slice(i * STRIDE, i * STRIDE + 3));
  assert.ok(vertices.some(point => Math.abs(point[1] + 0.8) < 1e-12));
  assert.ok(vertices.every(point => point[1] <= -0.448 + 1e-12 && Math.abs(point[2]) < 0.2));
});

test("a detached guardrail post stays upright at its anchor until it fractures", () => {
  const intact = new MeshBuilder(), detached = new MeshBuilder(), failed = new MeshBuilder();
  const removed = new MeshBuilder();
  const anchor_m = [1, 2, 0];
  addGuardrailPost(intact, { anchor_m, failed: false }, [1.6, 2, 0], 0.78);
  addGuardrailPost(detached, { anchor_m, connector_failed: true }, [1.6, 2, 0], 0.78);
  addGuardrailPost(failed, { anchor_m, connector_failed: true, failed: true }, [1.6, 2, 0], 0.78);
  addGuardrailPost(removed, { anchor_m, failed: true, stump_failed: true }, [1.6, 2, 0], 0.78);
  assert.equal(removed.data.length, 0);
  const extent = (mesh, axis) => Math.max(...mesh.data.filter((_, i) => i % STRIDE === axis));
  assert.ok(extent(intact, 0) > 1.6 && extent(intact, 2) > 0.5);
  assert.ok(extent(detached, 0) < 1.05 && extent(detached, 2) > 0.5);
  assert.ok(extent(failed, 0) < 1.05 && extent(failed, 2) < 0.18);
});

test("a configured guardrail post follows its installed collision footprint and stump height", () => {
  const collision_geometry = { base_m: [4, 2, 0.1], yaw_rad: Math.PI / 2, length_m: 0.152, width_m: 0.203, height_m: 0.813 };
  const render = (post, section) => {
    const mesh = new MeshBuilder();
    addGuardrailPost(mesh, { anchor_m: [3, 2, 0.5], ...post }, section, 0.28);
    return mesh.data;
  };
  const full = render({ collision_geometry }, [3, 2, 0.5]);
  assert.deepEqual(render({ collision_geometry, connector_failed: true }, [7, 3, 1]), full);
  const extrema = (vertices, axis) => {
    const coordinates = vertices.filter((_, i) => i % STRIDE === axis);
    return [Math.min(...coordinates), Math.max(...coordinates)];
  };
  const closeExtrema = (vertices, axis, expected) => extrema(vertices, axis).forEach(
    (value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-9));
  closeExtrema(full, 0, [4 - 0.203 / 2, 4 + 0.203 / 2]);
  closeExtrema(full, 1, [2 - 0.152 / 2, 2 + 0.152 / 2]);
  closeExtrema(full, 2, [0.1, 0.913]);
  const lean = [0.3, -0.2];
  const leaning = render({ collision_geometry: { ...collision_geometry, lean_xy_per_m: lean } }, [7, 3, 1]);
  assert.equal(leaning.length, full.length);
  for (let i = 0; i < full.length; i += STRIDE) {
    const height = full[i + 2] - collision_geometry.base_m[2];
    assert.equal(leaning[i + 2], full[i + 2]);
    for (const axis of [0, 1]) {
      assert.ok(Math.abs(leaning[i + axis] - full[i + axis] - lean[axis] * height) < 1e-9);
    }
  }
  const depth = 0.67;
  const rotated = render({ collision_geometry: { ...collision_geometry, lean_xy_per_m: lean, soil_pivot_depth_m: depth } }, [7, 3, 1]);
  const up = v3.normalize([...lean, 1]);
  const pivot = [4, 2, 0.1 - depth];
  assert.ok(Math.abs(extrema(rotated, 2)[0] - 0.1) < 1e-9, "below-ground faces are clipped");
  let capVertices = 0;
  for (let i = 0; i < rotated.length; i += STRIDE) {
    if (v3.dot(rotated.slice(i + 3, i + 6), up) < 0.9999) continue;
    ++capVertices;
    assert.ok(Math.abs(v3.dot(v3.sub(rotated.slice(i, i + 3), pivot), up) - (depth + 0.813)) < 1e-9);
  }
  assert.ok(capVertices >= 3, "the cap stays perpendicular to the rotated wooden shaft");
  const stump = render({ failed: true, collision_geometry: { ...collision_geometry, height_m: 0.305 } }, [7, 3, 1]);
  closeExtrema(stump, 2, [0.1, 0.405]);
  const rim = stump.filter((value, i) => i % STRIDE === 2 && value > 0.395);
  assert.ok(new Set(rim).size > 3, "a fractured top has several heights inside its observed envelope");
  assert.deepEqual(render({ failed: true, collision_geometry: { ...collision_geometry, height_m: 0 } }, [7, 3, 1]), []);
});

test("car tyres and hubs carry independent wheel corner material tags", () => {
  for (const tier of TIERS) {
    const mesh = buildTemplates(tier).car;
    const counts = [0, 0, 0, 0];
    for (let i = 0; i < mesh.length; i += FLOATS) {
      const part = mesh[i + FLOATS - 1] - 9;
      if (part < 0 || part >= counts.length) continue;
      ++counts[part];
      assert.equal(mesh[i] > 0, part < 2, `${tier} corner ${part} axle`);
      assert.equal(mesh[i + 1] > 0, part % 2 === 0, `${tier} corner ${part} side`);
    }
    assert.ok(counts.every(count => count > 0));
  }
});

function viewedFromSide(mesh, x, z, side, bodyOnly = false) {
  let depth = -Infinity, visible = 0;
  for (let i = 0; i < mesh.length; i += 3 * FLOATS) {
    if (bodyOnly && mesh[i + 10] >= 2) continue;
    const a = i, b = i + FLOATS, c = i + 2 * FLOATS;
    const bx = mesh[b] - mesh[a], bz = mesh[b + 2] - mesh[a + 2];
    const cx = mesh[c] - mesh[a], cz = mesh[c + 2] - mesh[a + 2];
    const area = bx * cz - bz * cx, px = x - mesh[a], pz = z - mesh[a + 2];
    if (Math.abs(area) < 1e-9) continue;
    const u = (px * cz - pz * cx) / area, v = (bx * pz - bz * px) / area;
    if (u < -1e-8 || v < -1e-8 || u + v > 1 + 1e-8) continue;
    const y = side * (mesh[a + 1] * (1 - u - v) + mesh[b + 1] * u + mesh[c + 1] * v);
    if (y <= depth) continue;
    depth = y;
    visible = i;
  }
  return { depth, visible };
}

const paintMatches = (mesh, i, color) => color.every((channel, k) => Math.abs(mesh[i + 6 + k] - channel) < 1e-6);

test("van and ambulance glazing and wheel wells retain their own silhouettes at every detail level", () => {
  const liner = hexToRgb("#252d30"), glass = hexToRgb(GLASS);
  const distant = buildDistanceTemplates();
  for (const name of ["van", "ambulance"]) {
    const variant = `car.${name}`;
    const { axleFront, axleRear, length, height } = variantLayout(variant);
    assert.equal(resolveTemplate(new Set(Object.keys(distant)), { type: "car", variant }), name);
    for (const tier of [...TIERS, "distance"]) {
      const mesh = tier === "distance" ? distant[name] : buildTemplates(tier)[name];
      for (const side of [-1, 1]) {
        let panes = 0, wasGlass = false;
        for (let i = -43; i <= 43; i++) {
          const { depth, visible } = viewedFromSide(mesh, i / 100, 0.665, side, true);
          const glazed = depth > 0 && paintMatches(mesh, visible, glass);
          if (glazed && !wasGlass) panes++;
          wasGlass = glazed;
        }
        assert.equal(panes, name === "van" ? 3 : 2, `${tier} ${name} has separated side windows`);
        for (const x of [axleFront, axleRear]) {
          const arch = viewedFromSide(mesh, x, 0.255, side, true);
          assert.ok(arch.depth < 0.40, `${tier} ${name} clears the wheel centreline at ${x}`);
          if (tier !== "distance") assert.ok(paintMatches(mesh, arch.visible, liner));
          assert.ok(viewedFromSide(mesh, x, 0.412, side, true).depth > 0.43, "paint covers the crown of the wheel arch");
        }
      }
    }
    const native = [-1, 1].flatMap(side => [0.177, -0.242].map(x => ({
      x, y: side * 0.41, radiusX: 0.33 / length, radiusZ: 0.33 / height, width: 0.12, travel: 0.04,
    })));
    for (const tier of TIERS) {
      const mesh = fitCarWheelWells(name, variant, tier, native);
      assert.ok(!mesh.some((value, i) => i % FLOATS === 10 && value >= 9 && value <= 12), "C++ mounts its own independent wheels");
      for (const { x, y } of native) {
        const arch = viewedFromSide(mesh, x, 0.29, Math.sign(y), true);
        assert.ok(arch.depth < 0.36 && paintMatches(mesh, arch.visible, liner));
        assert.ok(viewedFromSide(mesh, x, 0.415, Math.sign(y), true).depth > 0.44);
      }
    }
  }
});

test("bus doors follow the right side and both bus shells clear each tyre with a lined opening", () => {
  const liner = hexToRgb("#252d30"), door = hexToRgb("#344950");
  const distant = buildDistanceTemplates();
  for (const [name, id] of [["bus", "bus.city"], ["coach", "bus.coach"]]) {
    const { axleFront, axleRear } = variantLayout(id);
    for (const axle of [axleFront, axleRear]) for (const side of [-1, 1]) {
      assert(viewedFromSide(distant[name], axle, 0.26, side, true).depth < 0.44, `${name} distant arch opening`);
    }
  }
  for (const tier of TIERS) {
    const templates = buildTemplates(tier);
    for (const [name, id] of [["city_bus", "bus.city"], ["coach", "bus.coach"]]) {
      const mesh = templates[name], { axleFront, axleRear } = variantLayout(id);
      for (const side of [-1, 1]) {
        for (const axle of [axleFront, axleRear]) {
          const arch = viewedFromSide(mesh, axle, 0.26, side, true);
          const crown = viewedFromSide(mesh, axle, 0.36, side, true);
          assert(arch.depth > 0.27 && arch.depth < 0.40 && paintMatches(mesh, arch.visible, liner), `${tier}/${name} arch`);
          assert(crown.depth > 0.48, `${tier}/${name} panel above arch`);
        }
        const entrance = viewedFromSide(mesh, 0.349, 0.64, side, true);
        assert.equal(paintMatches(mesh, entrance.visible, door), side < 0, `${tier}/${name} door side`);
      }
    }
  }
});

test("both sides of class and library cars have two panes and fitted door details", () => {
  const glazings = hexToRgb("#32434d"), seams = hexToRgb("#809195"), handles = hexToRgb("#66757a");
  for (const tier of TIERS) {
    const templates = buildTemplates(tier);
    for (const name of ["car", "sedan", "suv", "taxi", "police"]) {
      const mesh = templates[name], z = name === "suv" ? 0.76 : 0.71;
      for (const side of [-1, 1]) {
        let panes = 0, previous = false;
        for (let sample = -65; sample <= 65; sample++) {
          const { depth, visible } = viewedFromSide(mesh, sample / 150, z, side);
          const glass = depth > 0 && paintMatches(mesh, visible, glazings);
          if (glass && !previous) panes++;
          previous = glass;
        }
        assert.equal(panes, 2, `${tier}/${name} side ${side}: the pillar separates the visible glazing`);
        for (const color of [seams, handles]) {
          let count = 0;
          for (let i = 0; i < mesh.length; i += FLOATS) {
            if (mesh[i + 1] * side <= 0 || !paintMatches(mesh, i, color)) continue;
            count++;
            assert.ok(mesh[i + 1] * side > 0.42 && mesh[i + 2] >= 0.21 && mesh[i + 2] < 0.60);
          }
          assert.equal(count > 0, tier === "detailed");
        }
      }
    }
  }
});

test("wheel wells expose the lined recess at each axle and preserve the sill and hood", () => {
  const liner = hexToRgb("#252d30");
  const agent = { length_m: 4.63, width_m: 1.78, height_m: 1.435, suspension_geometry: {
    wheel_diameter_m: 0.62, wheel_width_m: 0.205,
    wheels: [[1.026, 0.79, 0.11], [1.026, -0.79, 0], [-1.674, 0.79, 0.24], [-1.674, -0.79, 0]]
      .map(offset_m => ({ offset_m })),
  } };
  const limits = { front_compression_m: 0.10, rear_compression_m: 0.12 };
  const layout = suspensionWheelWellLayout(agent, limits);
  const detached = { ...agent, suspension_geometry: { ...agent.suspension_geometry, wheels: agent.suspension_geometry.wheels.slice() } };
  detached.suspension_geometry.wheels[0] = null;
  assert.deepEqual(suspensionWheelWellLayout(detached, limits), layout);
  for (const tier of TIERS) {
    const set = buildTemplates(tier);
    const fitted = fitCarWheelWells("car", null, tier, layout);
    const crushed = shapePermanentBody(fitted, null, null, agent.length_m,
      { front: agent.length_m / 2 - 0.322, rear: -agent.length_m / 2 }, null, null, null, layout).mesh;
    assert.ok(fitted.every(Number.isFinite));
    assert.ok(!fitted.some((part, i) => i % FLOATS === 10 && part >= 9 && part <= 12));
    for (const side of [-1, 1]) {
      const opening = layout[0].x + 0.65 * layout[0].radiusX;
      const fittedDepth = viewedFromSide(fitted, opening, 0.25, side, true).depth;
      assert.ok(fittedDepth < 0.44);
      assert.ok(Math.abs(viewedFromSide(crushed, opening, 0.25, side, true).depth - fittedDepth) < 1e-6,
        "a shortened bumper retains clearance at the native front wheel");
      for (const name of ["car", "sedan", "suv", "taxi", "police"]) {
        const p = name === "car" ? { axleFront: 0.31, axleRear: -0.31 } : variantLayout(`car.${name}`);
        for (const x of [p.axleRear, p.axleFront]) {
          const well = viewedFromSide(set[name], x, 0.26, side, true);
          assert.ok(well.depth > 0.27 && well.depth < 0.41 && paintMatches(set[name], well.visible, liner), `${tier} ${name}`);
        }
        assert.ok(viewedFromSide(set[name], 0, 0.26, side, true).depth > 0.45, `${name} retains its sill`);
      }
      for (const [x, deckZ] of [[layout[0].x, 0.49], [layout[2].x, 0.52]]) {
        const well = viewedFromSide(fitted, x, 0.37, side, true);
        assert.ok(well.depth > 0.30 && well.depth < 0.37 && paintMatches(fitted, well.visible, liner));
        assert.ok(viewedFromSide(fitted, x, deckZ, side, true).depth > 0.40, "paint covers the top of the arch");
      }
      assert.ok(viewedFromSide(fitted, 0.326, 0.28, side, true).depth > 0.43,
        "the original front axle location is closed when the native axle is farther back");
    }
  }
});

test("template vertices are finite and stay near the unit box", () => {
  for (const tier of TIERS) {
    const templates = buildTemplates(tier);
    for (const [name, data] of Object.entries(templates)) {
      if (name === "shadow") continue;
      for (let i = 0; i < data.length; i += FLOATS) {
        for (let k = 0; k < FLOATS; k++) assert.ok(Number.isFinite(data[i + k]), `${tier}/${name} vertex ${i / FLOATS} field ${k}`);
        const [x, y, z] = [data[i], data[i + 1], data[i + 2]];
        assert.ok(Math.abs(x) <= 0.56 && Math.abs(y) <= 0.58 && z >= 0 && z <= 1.0001, `${tier}/${name}: ${x},${y},${z}`);
      }
    }
  }
});

test("variant templates differ from one another and from the class templates", () => {
  for (const tier of TIERS) {
    const templates = buildTemplates(tier);
    const names = [...new Set(vehicleVariants.map(templateOf))];
    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) assert.ok(!sameData(templates[names[i]], templates[names[j]]), `${tier}: ${names[i]} = ${names[j]}`);
    }
  }
});

test("minimal and detailed tiers differ and the detailed tier only adds geometry", () => {
  const minimal = buildTemplates("minimal"), detailed = buildTemplates("detailed");
  for (const id of vehicleVariants) {
    const name = templateOf(id);
    assert.ok(detailed[name].length >= minimal[name].length, name);
  }
  assert.ok(detailed.sedan.length > minimal.sedan.length);
});

test("lookup prefers the variant's template, then the type's, then generic", () => {
  const names = new Set(Object.keys(buildTemplates("minimal")));
  assert.equal(resolveTemplate(names, { type: "car", variant: "car.taxi" }), "taxi");
  assert.equal(resolveTemplate(names, { type: "heavy_vehicle", variant: "heavy_vehicle.fire_engine" }), "fire_engine");
  assert.equal(resolveTemplate(names, { type: "car", variant: "car.no_such_variant" }), "car");
  assert.equal(resolveTemplate(names, { type: "car", variant: null }), "car");
  assert.equal(resolveTemplate(names, { type: "car" }), "car");
  assert.equal(resolveTemplate(names, { type: "unheard_of", variant: null }), "generic");
  assert.equal(resolveTemplate(names, { type: "unheard_of", variant: "car.nope" }), "generic");
  // A variant whose template the tier lacks falls through to the type.
  assert.equal(resolveTemplate(new Set(["car", "generic"]), { type: "car", variant: "car.taxi" }), "car");
});

test("every variant resolves to its own library template", () => {
  const names = new Set(Object.keys(buildTemplates("detailed")));
  for (const id of vehicleVariants) {
    const type = LIBRARY.entry(id).class;
    assert.equal(resolveTemplate(names, { type, variant: id }), templateOf(id), id);
  }
});

test("a motorcycle whose rider came off keeps its own bike, without the seated figure", () => {
  for (const tier of TIERS) {
    const templates = buildTemplates(tier);
    const names = new Set(Object.keys(templates));
    for (const id of vehicleVariants.filter(v => LIBRARY.entry(v).class === "motorcycle")) {
      const bike = resolveTemplate(names, { type: "motorcycle", variant: id }, true);
      assert.equal(bike, `${templateOf(id)}_riderless`, id);
      assert.ok(templates[bike].length < templates[templateOf(id)].length, `${tier}: ${bike} drops the rider`);
    }
    assert.equal(resolveTemplate(names, { type: "motorcycle", variant: null }, true), "motorcycle_riderless");
    assert.equal(resolveTemplate(names, { type: "car", variant: "car.sedan" }, true), "sedan");
  }
});

test("DEFAULT_HEIGHT is unchanged for the existing types", () => {
  assert.deepEqual(DEFAULT_HEIGHT, {
    car: 1.5, motorcycle: 1.6, bicycle: 1.6, pedestrian: 1.7, heavy_vehicle: 3.3, bus: 3.2,
    articulated_vehicle: 3.9, obstacle: 1.0, wheel_object: 0.7, debris: 0.4,
  });
});

test("the class templates are still built (class mode keeps working)", () => {
  const templates = buildTemplates("minimal");
  for (const key of ["car", "motorcycle", "motorcycle_riderless", "bicycle", "pedestrian", "wheel_object", "debris", "heavy_vehicle",
    "bus", "articulated_vehicle", "obstacle", "generic", "shadow"]) assert.ok(templates[key]?.length, key);
  assert.ok(templates.spinning_wheel.length > templates.mounted_wheel.length);
});

test("the near and far body meshes keep curved silhouettes and round tyres", () => {
  for (const tier of TIERS) {
    const templates = buildTemplates(tier);
    for (const name of ["car", "sedan", "suv", "city_bus", "motorcycle", "scooter", "pedestrian"]) {
      const data = templates[name];
      let roundedBody = false;
      for (let i = 0; i < data.length; i += FLOATS) {
        if (data[i + 10] === 1 && Math.abs(data[i + 3]) > 0.1 && Math.abs(data[i + 4]) > 0.1) roundedBody = true;
      }
      assert.ok(roundedBody, `${tier}/${name}: the body has faces on its curved corners`);
    }
    const detachedWheel = templates.wheel_object;
    const heights = new Set(Array.from({ length: detachedWheel.length / FLOATS }, (_, vertex) =>
      detachedWheel[vertex * FLOATS + 2].toFixed(4)));
    assert.ok(heights.size >= 10, `${tier}: the detached tyre has a round tread profile`);
  }
});

test("proportions come from sourced dimensions, and an unavailable one sends the whole template to the class legacy body", () => {
  const ambulance = variantLayout("car.ambulance");
  assert.equal(ambulance.fallback, false);
  assert.equal(ambulance.length, LIBRARY.value(LIBRARY.index.get("car.ambulance"), "length_m"));
  // Front axle sits one front overhang behind the nose; the rear axle one wheelbase further back.
  assert.ok(Math.abs(ambulance.axleFront - (0.5 - 0.91 / 5.3)) < 0.01);
  assert.ok(Math.abs(ambulance.axleFront - ambulance.axleRear - 3.4 / 5.3) < 0.01);

  const rigid = variantLayout("heavy_vehicle.rigid_truck");
  assert.equal(rigid.fallback, false);

  // Unavailable in the library (NaN after compile): no field is borrowed, the whole layout is the class legacy one.
  for (const id of ["heavy_vehicle.garbage_truck", "heavy_vehicle.fire_engine", "heavy_vehicle.tow_truck", "bus.coach",
    "articulated_vehicle.full_trailer", "bicycle.standard", "bicycle.e_bike"]) {
    const layout = variantLayout(id);
    assert.equal(layout.fallback, true, id);
    for (const key of ["length", "width", "height", "axleFront", "axleRear"]) assert.ok(Number.isFinite(layout[key]), `${id} ${key}`);
  }
  // semi_trailer has length, width and height but no wheelbase: still a whole-template fallback, not a mix.
  assert.equal(variantLayout("articulated_vehicle.semi_trailer").fallback, true);
});

test("layouts keep both axles inside the body and in order", () => {
  for (const id of vehicleVariants) {
    const layout = variantLayout(id);
    assert.ok(layout.axleRear < layout.axleFront, id);
    assert.ok(layout.axleRear >= -0.5 && layout.axleFront <= 0.5, id);
  }
});

test("a library body whose dimensions are all finite is not marked fallback", () => {
  for (const id of ["car.sedan", "car.suv", "car.taxi", "car.van", "car.light_truck", "car.police", "car.ambulance", "bus.city",
    "motorcycle.scooter", "motorcycle.e_scooter", "motorcycle.underbone", "motorcycle.heavy"]) {
    assert.equal(variantLayout(id).fallback, false, id);
  }
});

test("variant labels come from the library without the default marker", () => {
  assert.equal(variantLabel("car.taxi"), "計程車");
  assert.equal(variantLabel("car.sedan"), "轎車");
  assert.equal(variantLabel("heavy_vehicle.garbage_truck"), "垃圾車");
  assert.equal(variantLabel("car.nope"), null);
  assert.equal(variantLabel(null), null);
  assert.equal(variantLabel(undefined), null);
});

test("an agent that fell back to the class body says so in its inspector label", () => {
  assert.equal(variantTitle({ variant: "car.taxi", variant_fallback: false }), "計程車");
  assert.equal(variantTitle({ variant: "car.taxi", variant_fallback: null }), "計程車");
  assert.equal(variantTitle({ variant: "car.taxi", variant_fallback: true }), `計程車${FALLBACK_SUFFIX}`);
  assert.equal(FALLBACK_SUFFIX, "（類別車體）");
  // Class mode and unknown ids have no variant label, so the caller keeps the class label.
  assert.equal(variantTitle({ variant: null, variant_fallback: null }), null);
  assert.equal(variantTitle({ variant: "car.nope", variant_fallback: true }), null);
  assert.equal(variantTitle({}), null);
});

test("identity variants take their service colour in the natural colour mode", () => {
  assert.match(variantColor("car.taxi"), /^#[0-9a-f]{6}$/i);
  assert.match(variantColor("heavy_vehicle.fire_engine"), /^#[0-9a-f]{6}$/i);
  assert.match(variantColor("car.ambulance"), /^#[0-9a-f]{6}$/i);
  assert.equal(variantColor("car.sedan"), null);
  assert.equal(variantColor(null), null);
});

test("glow anchors exist for every lamp-carrying template", () => {
  const glow = buildGlowTemplates();
  for (const id of vehicleVariants) {
    const name = templateOf(id);
    assert.ok(glow[name]?.length, name);
    assert.ok(glow[name].length % FLOATS === 0);
    if (LIBRARY.entry(id).class === "motorcycle") assert.ok(glow[`${name}_riderless`]?.length, `${name}_riderless`);
  }
  assert.ok(glow.car.length > 0 && glow.generic.length > 0);
});

test("building the templates is repeatable", () => {
  const a = buildTemplates("detailed"), b = buildTemplates("detailed");
  for (const key of Object.keys(a)) assert.ok(sameData(a[key], b[key]), key);
});

test("director templates exist in both tiers and the night flagger carries a baton", () => {
  const names = ["director_flagger_stop", "director_flagger_go", "director_flagger_slow", "director_flagger_stop_night",
    "director_flagger_go_night", "director_flagger_slow_night", "director_police_stop", "director_police_go", "director_police_all_stop"];
  for (const tier of TIERS) { const t = buildTemplates(tier); for (const n of names) assert.ok(t[n]?.length % FLOATS === 0 && t[n].length, `${tier} ${n}`); }
  assert.equal(directorTemplate({ role: "flagger", gesture: "stop" }, true), "director_flagger_stop_night");
  assert.equal(directorTemplate({ role: "police", gesture: "all_stop" }, true), "director_police_all_stop");
});

// Vertices of one part (field 10) in metres, from the unit box scaled by DIRECTOR_BOX.
const PART = 10;
function metric(data, keep = () => true) {
  const out = [];
  for (let i = 0; i < data.length; i += FLOATS) {
    if (!keep(data, i)) continue;
    out.push([data[i] * DIRECTOR_BOX.length_m, data[i + 1] * DIRECTOR_BOX.width_m, data[i + 2] * DIRECTOR_BOX.height_m]);
  }
  return out;
}
const isRed = (data, i) => data[i + 6] > 0.7 && data[i + 7] < 0.3 && data[i + 8] < 0.3 && data[i + PART] === 0;
const SKIN_RGB = [0xd6 / 255, 0xb0 / 255, 0x8b / 255];
const isSkin = (data, i) => SKIN_RGB.every((v, k) => Math.abs(data[i + 6 + k] - v) < 1e-3);
const span = (points, axis) => Math.max(...points.map(p => p[axis])) - Math.min(...points.map(p => p[axis]));

test("director templates: the flag is 60 × 60 cm on a 1.0 m staff, the baton glows (part 2), gestures differ", () => {
  for (const tier of TIERS) {
    const t = buildTemplates(tier);
    // Day stop: a red flag 0.6 m along the staff and 0.6 m tall, hanging below it on the gesture side (−y).
    const flag = metric(t.director_flagger_stop, isRed);
    assert.ok(Math.abs(span(flag, 1) - 0.6) < 0.01 && Math.abs(span(flag, 2) - 0.6) < 0.01, `${tier} flag ${span(flag, 1)} × ${span(flag, 2)}`);
    assert.ok(flag.every(p => p[1] < -0.5), "flag out to the gesture side");
    assert.ok(span(flag, 0) > 0.03, "the flag includes curved cloth folds");
    // Night: no red flag, a part-2 baton instead; day templates have no part 2.
    for (const g of ["stop", "go", "slow"]) {
      const night = t[`director_flagger_${g}_night`];
      assert.equal(metric(night, isRed).length, 0, `${tier} ${g} night has no flag`);
      assert.ok(metric(night, (d, i) => d[i + PART] === 2).length > 0, `${tier} ${g} night baton`);
      assert.equal(metric(t[`director_flagger_${g}`], (d, i) => d[i + PART] === 2).length, 0, `${tier} ${g} day`);
    }
    // The person stays about 1.75 m tall; the gestures are distinct shapes.
    const all = ["director_flagger_stop", "director_flagger_go", "director_flagger_slow", "director_police_stop", "director_police_go", "director_police_all_stop"];
    for (const name of all) {
      const head = metric(t[name], (d, i) => isSkin(d, i) && Math.abs(d[i]) * DIRECTOR_BOX.length_m < 0.15 && Math.abs(d[i + 1]) * DIRECTOR_BOX.width_m < 0.15);
      const top = Math.max(...head.map(p => p[2]));
      assert.ok(top > 1.7 && top < 1.8, `${tier} ${name} head top ${top}`);
    }
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) assert.ok(!sameData(t[all[i]], t[all[j]]), `${all[i]} = ${all[j]}`);
    // Mirrored copies put the gesture on the other side.
    const mirrored = metric(t.director_flagger_stop_mirror, isRed);
    assert.ok(mirrored.every(p => p[1] > 0.5));
  }
});

test("both director tiers use curved sleeves and shaped grounded boots", () => {
  const sleeve = hexToRgb("#4a5560");
  for (const tier of TIERS) {
    const figure = buildTemplates(tier).director_flagger_stop;
    const section = metric(figure, (d, i) => d[i + 1] * DIRECTOR_BOX.width_m < -0.3 &&
      Math.abs(d[i + 1] * DIRECTOR_BOX.width_m + 0.49) < 0.01 &&
      sleeve.every((value, axis) => Math.abs(value - d[i + 6 + axis]) < 1e-6));
    assert.ok(new Set(section.map(([x]) => x.toFixed(3))).size > 4, `${tier} elbow has a round section`);
    const soles = metric(figure).filter(([, , z]) => z === 0);
    assert.ok(soles.length > 24 && span(soles, 0) > 0.19 && span(soles, 1) > 0.30, `${tier} boots form two shaped soles`);
  }
});

test("directorTemplate maps every gesture: flagger all_stop shows stop, unknown gestures fall back to stop", () => {
  assert.equal(directorTemplate({ role: "flagger", gesture: "all_stop" }, false), "director_flagger_stop");
  assert.equal(directorTemplate({ role: "flagger", gesture: "go" }, false), "director_flagger_go");
  assert.equal(directorTemplate({ role: "flagger", gesture: "slow" }, true), "director_flagger_slow_night");
  assert.equal(directorTemplate({ role: "flagger", gesture: "wave" }, false), "director_flagger_stop");
  assert.equal(directorTemplate({ role: "police", gesture: "go" }, true), "director_police_go");
  assert.equal(directorTemplate({ role: "police", gesture: "stop" }, false), "director_police_stop");
  assert.equal(directorTemplate({ role: "police", gesture: "wave" }, false), "director_police_stop");
  const names = new Set(Object.keys(buildTemplates("minimal")));
  for (const role of ["flagger", "police"]) for (const gesture of ["go", "stop", "all_stop", "slow", "x"]) for (const night of [false, true]) {
    assert.ok(names.has(directorTemplate({ role, gesture }, night)), `${role} ${gesture} ${night}`);
  }
});

// The obstacle scene's automatic flagger as observe() reports it (two stands; A = east lane, travelling +x).
const SEGMENT = {
  id: "auto-east-166", role: "flagger", kind: "segment", position_m: [-24.25, -4, 0], yaw_rad: 3.142, gesture: "go", facing: "west",
  states: { east: "stop", west: "go" }, zone_m: [[[-24.25, -3.4], [-24.25, 3.4]], [[70.225, -3.4], [70.225, 3.4]]],
  stands: [{ side: "A", position_m: [-24.25, -4, 0], yaw_rad: 3.142 }, { side: "B", position_m: [70.225, 4, 0], yaw_rad: 0 }],
};
const LANES = new Map([["east", [[-200, -1.7, 0], [200, -1.7, 0]]], ["west", [[200, 1.7, 0], [-200, 1.7, 0]]],
  ["north-in", [[0, 60, 0], [0, 8, 0]]]]);
const sideOf = figure => { // the gesture side in world terms: where the arm points (canonical −y, mirrored +y)
  const sign = figure.template.endsWith("_mirror") ? 1 : -1;
  return [-Math.sin(figure.yaw_rad) * sign, Math.cos(figure.yaw_rad) * sign];
};

test("figures: one per stand, the side being released waves, the held side stops, each arm toward its own traffic", () => {
  const figures = directorFigures([SEGMENT], { night: false, lanes: LANES });
  assert.equal(figures.length, 2);
  const [a, b] = figures;
  assert.deepEqual(a.position_m, SEGMENT.stands[0].position_m);
  assert.equal(a.yaw_rad, SEGMENT.stands[0].yaw_rad);
  assert.match(a.template, /^director_flagger_stop/);   // east (A) held
  assert.match(b.template, /^director_flagger_go/);     // west (B) released
  // Each stand stands on its lane's right edge: the arm points across the road (+y for A at y = -4, -y for B at y = 4).
  assert.ok(sideOf(a)[1] > 0.9, `A arm ${sideOf(a)}`);
  assert.ok(sideOf(b)[1] < -0.9, `B arm ${sideOf(b)}`);
  // Closing and all_stop: both stop; at night the baton templates.
  for (const gesture of ["stop", "all_stop"]) {
    const night = directorFigures([{ ...SEGMENT, gesture, facing: gesture === "stop" ? "west" : null }], { night: true, lanes: LANES });
    assert.deepEqual(night.map(f => f.template.replace(/_mirror$/, "")), ["director_flagger_stop_night", "director_flagger_stop_night"]);
    assert.ok(night.every(f => f.baton));
  }
});

test("figures: a single flagger points along the road toward the side it releases or stops", () => {
  const one = { ...SEGMENT, stands: [{ side: "A", position_m: [20, 4, 0], yaw_rad: -Math.PI / 2 }], position_m: [20, 4, 0], yaw_rad: -Math.PI / 2 };
  const toWest = directorFigures([{ ...one, gesture: "go", facing: "west" }], { night: false, lanes: LANES })[0]; // B enters at x = 70
  assert.match(toWest.template, /^director_flagger_go/);
  assert.ok(sideOf(toWest)[0] > 0.9, `${sideOf(toWest)}`);
  const toEast = directorFigures([{ ...one, gesture: "stop", facing: "east" }], { night: false, lanes: LANES })[0];  // A enters at x = -24
  assert.match(toEast.template, /^director_flagger_stop/);
  assert.ok(sideOf(toEast)[0] < -0.9, `${sideOf(toEast)}`);
});

test("figures: a police officer stands where observe() says and turns its arm to the released approach", () => {
  const officer = { id: "user-1", role: "police", kind: "junction", position_m: [0, 0, 0], yaw_rad: 0, gesture: "go", facing: "north-in", states: {} };
  const [go] = directorFigures([officer], { night: true, lanes: LANES });
  assert.deepEqual(go.position_m, [0, 0, 0]);
  assert.equal(go.template, "director_police_go");
  assert.ok(sideOf(go)[1] > 0.99, `${sideOf(go)}`); // toward the north approach's end at (0, 8)
  const [changeover] = directorFigures([{ ...officer, gesture: "all_stop", facing: null }], { night: false, lanes: LANES });
  assert.deepEqual([changeover.template, changeover.yaw_rad], ["director_police_all_stop", 0]);
  assert.equal(go.baton, false);
  assert.deepEqual(directorFigures(null, { night: false, lanes: LANES }), []);
});

test("a disabled car shows hazards; a disabled motorcycle does not", () => {
  const draw = Renderer.prototype.writeInstance.bind({ agentColor: () => "#222222", rgb: () => [0.2, 0.2, 0.2] });
  const data = new Float64Array(16), of = type => {
    draw(data, 0, { position_m: [0, 0, 0], type, length_m: 2, width_m: 1, height_m: 1.4, yaw_rad: 0, damage: { disabled: true } }, {});
    return data[13];
  };
  assert.equal(of("car"), 2);
  assert.equal(of("motorcycle"), 0);
});

test("detached wheels show a rim and separate spokes on both faces, also when wheel motion is supplied", () => {
  const templates = buildTemplates("detailed");
  for (const key of ["wheel_object", "spinning_wheel"]) {
    const mesh = templates[key];
    for (const side of [-1, 1]) {
      // The outermost triangle seen along the axle, including the tyre cap behind the openings.
      function faceAt(radius, angle) {
        const x = radius * Math.cos(angle), z = 0.5 + radius * Math.sin(angle);
        let depth = 0, color, part;
        for (let a = 0; a < mesh.length; a += 3 * FLOATS) {
          const b = a + FLOATS, c = b + FLOATS;
          const area = (i, j) => (mesh[i] - x) * (mesh[j+2] - z) - (mesh[i+2] - z) * (mesh[j] - x);
          const u = area(b, c), v = area(c, a), w = area(a, b), sum = u + v + w;
          if (Math.abs(sum) < 1e-9 || Math.min(u/sum, v/sum, w/sum) < -1e-6) continue;
          const y = side * (u * mesh[a+1] + v * mesh[b+1] + w * mesh[c+1]) / sum;
          if (y > depth) { depth = y; color = mesh[a+6]; part = mesh[a+10]; }
        }
        assert.ok(depth > 0 && depth <= 0.55, key + " stays within the tyre and rim width");
        return { color, part };
      }
      for (let i = 0; i < 5; i++) {
        const angle = i * Math.PI * 2 / 5, between = angle + Math.PI / 5;
        const spoke = faceAt(0.19, angle), recess = faceAt(0.19, between), rim = faceAt(0.29, between);
        assert.ok(Math.min(spoke.color, rim.color) > recess.color + 0.3, key + " has visible gaps between spokes");
        assert.equal(spoke.part, key === "spinning_wheel" ? 14 : 0);
        assert.equal(rim.part, spoke.part);
        assert.ok(faceAt(0.36, between).color < 0.3, "the rubber sidewall surrounds the rim");
      }
    }
  }
});
