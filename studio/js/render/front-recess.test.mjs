import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizedHeightCrush, normalizedLocalizedCrush, permanentDeformationEnabled } from "../crush.js";
import { buildGlowTemplates, buildTemplates, glowSprites } from "./models.js";
import { shapeFrontLoft, shapeFrontRecess, shapePermanentBody } from "./vehicle-body-shape.js";
import { TemplateBuilder } from "./template-builder.js";

const STRIDE = 11;
const dimensions = { length_m: 4, width_m: 2, height_m: 1.4 };
const shape = { inner_half_width_m: 0.18, mouth_half_width_m: 0.45, depth_m: 0.22 };
const corners = { corner_width_m: 0.24, corner_setback_m: 0.30 };
const profile = { ...corners, height_bands: [{ ...corners, upper_height_m: 0.60, center_recess: shape }] };

test("a pole release crush enables native vehicle body deformation in the scene", () => {
  const scene = { manifest: { closed_loop: { crash_physics: { breakaway_poles: { pole: {
    released_contact: { stiffness_n_per_m: 300_000 },
  } } } } } };
  assert.equal(permanentDeformationEnabled(scene), false);
  scene.manifest.closed_loop.crash_physics.breakaway_poles.pole.released_contact.crush = {
    yield_force_n: 12_000, loading_stiffness_n_per_m: 35_000,
  };
  assert.equal(permanentDeformationEnabled(scene), true);
});

function frontAt(mesh, y, z, part = 1) {
  let foremost = { x: -Infinity };
  for (let i = 0; i < mesh.length; i += STRIDE * 3) {
    if (mesh[i + 10] !== part) continue;
    const [ax, ay, az, ...normal] = mesh.subarray(i, i + 6);
    const [bx, by, bz] = mesh.subarray(i + STRIDE, i + STRIDE + 3);
    const [cx, cy, cz] = mesh.subarray(i + STRIDE * 2, i + STRIDE * 2 + 3);
    const area = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    if (area <= 1e-10) continue;
    const u = ((y - ay) * (cz - az) - (z - az) * (cy - ay)) / area;
    const v = ((by - ay) * (z - az) - (bz - az) * (y - ay)) / area;
    if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
    const x = ax * (1 - u - v) + bx * u + cx * v;
    if (x > foremost.x) foremost = { x, normal };
  }
  return foremost;
}

function close(actual, expected, tolerance = 1e-6) {
  assert.ok(Math.abs(actual - expected) < tolerance, `expected ${expected}, got ${actual}`);
}

const SUB_MILLIMETRE = 0.001 / dimensions.length_m;

test("an authored recess shapes the visible center and mirrored ramps at their native dimensions", () => {
  const body = new TemplateBuilder();
  body.box([-0.5, -0.5, 0.10], [0.5, 0.5, 0.8], "#ffffff", 1);
  const data = body.result();
  const { mesh } = shapeFrontRecess(data, null, profile, dimensions);
  const z = 0.30;
  close(frontAt(mesh, 0, z).x, 0.5 - 0.22 / 4, SUB_MILLIMETRE);
  const ramp = (shape.depth_m / dimensions.length_m) /
    ((shape.mouth_half_width_m - shape.inner_half_width_m) / dimensions.width_m);
  const left = frontAt(mesh, 0.165, z), right = frontAt(mesh, -0.165, z);
  close(left.x, 0.5 - 0.22 / 4 + ramp * (0.165 - 0.09), SUB_MILLIMETRE);
  close(left.x, right.x);
  close(left.normal[1], -ramp / Math.hypot(1, ramp));
  close(left.normal[1], -right.normal[1]);
  close(frontAt(mesh, 0.29, z).x, 0.5);
  close(frontAt(mesh, 0, 0.60).x, 0.5);
  const bevel = frontAt(mesh, 0, 0.59 / dimensions.height_m);
  assert.ok(bevel.x > 0.5 - 0.22 / 4 && bevel.x < 0.5, "the upper edge bevel joins the original shell");
  assert.ok(mesh.every(Number.isFinite));
});

test("a lateral offset shifts the visible recess and its lamp anchors together", () => {
  const body = new TemplateBuilder();
  body.box([-0.5, -0.5, 0.10], [0.5, 0.5, 0.8], "#ffffff", 1);
  const data = body.result();
  const [inner, mouth, depth] = [0.10, 0.20, 0.22];
  const z = 0.30;
  for (const offset of [-0.38, 0.38]) {
    const station = offset / dimensions.width_m;
    const spec = { ...profile, height_bands: [{ ...profile.height_bands[0],
      center_recess: { inner_half_width_m: inner, mouth_half_width_m: mouth, depth_m: depth, lateral_offset_m: offset },
    }] };
    const lamps = glowSprites([station, 0].map(y => ({ p: [0.5, y, z], kind: 0, rgb: [1, 1, 1] })));
    const { mesh, glow } = shapeFrontRecess(data, lamps, spec, dimensions);
    const floor = 0.5 - depth / dimensions.length_m;
    const slope = depth * dimensions.width_m / ((mouth - inner) * dimensions.length_m);
    close(frontAt(mesh, 0, z).x, 0.5);
    close(frontAt(mesh, station, z).x, floor, SUB_MILLIMETRE);
    close(glow[0], frontAt(mesh, station, z).x);
    close(glow[6 * STRIDE], 0.5);
    for (const side of [-1, 1]) {
      const ramp = frontAt(mesh, station + side * 0.075, z);
      close(ramp.x, floor + slope * 0.025, SUB_MILLIMETRE);
      close(ramp.normal[1], -side * slope / Math.hypot(1, slope));
    }
    close(frontAt(mesh, station, 0.60).x, 0.5);
  }
});

test("the front loft uses the same convex slope as the authored suspension hull", () => {
  const body = new TemplateBuilder();
  body.box([-0.5, -0.5, 0.10], [0.5, 0.5, 1], "#ffffff", 1);
  body.box([0.4, -0.07, 0.14], [0.49, 0.07, 0.29], "#0a0a0a", 9);
  const source = body.result();
  const spec = { ...corners, spatial_hull: true, height_bands: [
    { ...corners, upper_height_m: 0.56 },
    { ...corners, upper_height_m: 0.98, nose_setback_m: 0.75 },
    { ...corners, upper_height_m: 1.4, nose_setback_m: 1.2 },
  ] };
  const { mesh } = shapeFrontLoft(source, null, spec, dimensions);
  close(frontAt(mesh, 0, 0.3).x, 0.5);
  close(frontAt(mesh, 0, 0.7).x, 0.5 - 0.6 / 4, 0.002 / dimensions.length_m);
  close(frontAt(mesh, 0, 0.7).normal[2] / frontAt(mesh, 0, 0.7).normal[0], 0.5);
  const wheels = (x, part) => part === 9;
  assert.deepEqual(selectedVertices(mesh, wheels), selectedVertices(source, wheels));
});

test("cabin loft tapers both sides and the rear while keeping the sill and wheels", () => {
  const body = new TemplateBuilder();
  body.box([-0.5, -0.5, 0.10], [0.5, 0.5, 1], "#ffffff", 1);
  body.box([0.4, 0.4, 0.14], [0.49, 0.53, 0.29], "#0a0a0a", 9);
  const source = body.result();
  const lights = glowSprites([{ p: [-0.51, -0.51, 0.9], kind: 1, rgb: [1, 0, 0] }]);
  const spec = { spatial_hull: true, height_bands: [
    { ...corners, upper_height_m: 0.56 },
    { ...corners, upper_height_m: 1.40, side_inset_m: 0.24, rear_setback_m: 0.72 },
  ] };
  const { mesh, glow } = shapeFrontLoft(source, lights, spec, dimensions);
  const bounds = (axis, z) => {
    const coordinates = [];
    for (let i = 0; i < mesh.length; i += STRIDE) {
      if (mesh[i + 10] === 1 && Math.abs(mesh[i + 2] - z) < 1e-6) coordinates.push(mesh[i + axis]);
    }
    return [Math.min(...coordinates), Math.max(...coordinates)];
  };
  const [left, right] = bounds(1, 1);
  close(left, -0.38, 0.001);
  close(right, 0.38, 0.001);
  close(bounds(0, 1)[0], -0.32, 0.001);
  assert.deepEqual(bounds(1, 0.1), [-0.5, 0.5]);
  assert.deepEqual(bounds(0, 0.1), [-0.5, 0.5]);
  const wheel = (_x, part) => part === 9;
  assert.deepEqual(selectedVertices(mesh, wheel), selectedVertices(source, wheel));
  close(glow[0], -0.35, 0.001);
  close(glow[1], -0.40, 0.001);
  assert.deepEqual(glow.subarray(2, STRIDE), lights.subarray(2, STRIDE));
});

test("the recess preserves wheels, relocates front lights, and leaves an unconfigured exterior intact", () => {
  const template = new TemplateBuilder();
  template.box([-0.5, -0.5, 0.10], [0.5, 0.5, 0.80], "#ffffff", 1);
  template.box([0.47, -0.10, 0.25], [0.51, 0.10, 0.35], "#202426", 0);
  template.box([0.40, -0.07, 0.14], [0.49, 0.07, 0.29], "#0a0a0a", 9);
  const glow = glowSprites([
    { p: [0.51, 0, 0.3], kind: 0, rgb: [1, 1, 1] },
    { p: [-0.51, 0, 0.3], kind: 1, rgb: [1, 0, 0] },
  ]);
  const source = template.result(), result = shapeFrontRecess(source, glow, profile, dimensions);
  const wheel = data => {
    const vertices = [];
    for (let i = 0; i < data.length; i += STRIDE) if (data[i + 10] === 9) vertices.push(...data.subarray(i, i + STRIDE));
    return vertices;
  };
  assert.deepEqual(wheel(result.mesh), wheel(source));
  close(result.glow[0], 0.5 - 0.22 / 4, SUB_MILLIMETRE);
  assert.ok(frontAt(result.mesh, 0, 0.30, 0).x > frontAt(result.mesh, 0, 0.30).x,
    "fascia trim stays just ahead of the compressed body mesh");
  assert.deepEqual(result.glow.subarray(6 * STRIDE), glow.subarray(6 * STRIDE));
  assert.equal(shapeFrontRecess(source, glow, corners, dimensions), null);
  assert.equal(shapeFrontRecess(source, glow, { ...profile, spatial_hull: true }, dimensions), null);
});

test("a recess combines with the setback in its own height band", () => {
  const body = new TemplateBuilder();
  body.box([-0.5, -0.5, 0.10], [0.5, 0.5, 0.80], "#ffffff", 1);
  const shapedProfile = { ...corners, height_bands: [
    { ...corners, upper_height_m: 0.25 },
    { ...corners, upper_height_m: 0.90, center_recess: shape, nose_setback_m: 0.10 },
  ] };
  const { mesh } = shapeFrontRecess(body.result(), null, shapedProfile, dimensions);
  close(frontAt(mesh, 0, 0.4).x, 0.5 - (0.22 + 0.10) / 4, SUB_MILLIMETRE);
  close(frontAt(mesh, 0.29, 0.4).x, 0.5 - 0.10 / 4, SUB_MILLIMETRE);
  close(frontAt(mesh, 0, 0.14).x, 0.5);
  close(frontAt(mesh, 0, 0.70).x, 0.5);
});

test("both existing car mesh tiers retain their bonnet, roof and original outer shoulders", () => {
  for (const tier of ["minimal", "detailed"]) {
    const standard = buildTemplates(tier).sedan;
    const { mesh } = shapeFrontRecess(standard, null, profile, dimensions);
    close(frontAt(mesh, 0, 0.30).x, 0.5 - 0.22 / 4, SUB_MILLIMETRE);
    for (const [y, z] of [[0.29, 0.30], [0, 0.49], [0, 0.951]]) {
      close(frontAt(mesh, y, z).x, frontAt(standard, y, z).x);
    }
  }
});

test("the rounded class headlamps stay visible outside the body and outside a narrow central recess", () => {
  for (const tier of ["minimal", "detailed"]) {
    const standard = buildTemplates(tier).car;
    const { mesh } = shapeFrontRecess(standard, null, profile, dimensions);
    for (const y of [-0.39, -0.33, 0.33, 0.39]) {
      const lamp = frontAt(standard, y, 0.38, 3).x;
      assert.ok(lamp > frontAt(standard, y, 0.38).x);
      close(frontAt(mesh, y, 0.38, 3).x, lamp);
    }
  }
});

function selectedVertices(mesh, select) {
  const vertices = [];
  for (let i = 0; i < mesh.length; i += STRIDE) {
    if (select(mesh[i], mesh[i + 10])) vertices.push(...mesh.subarray(i, i + STRIDE));
  }
  return vertices;
}

test("permanent shortening retains both wheel axles, cabin and authored recess", () => {
  const standard = buildTemplates("detailed").sedan;
  const lights = buildGlowTemplates().sedan;
  const authored = shapeFrontRecess(standard, lights, profile, dimensions);
  const result = shapePermanentBody(authored.mesh, authored.glow, profile, 4, { front: 1.63, rear: -2 });
  const wheel = (x, part) => part >= 9 && part <= 12;
  assert.ok(selectedVertices(standard, wheel).length > 0);
  assert.deepEqual(selectedVertices(result.mesh, wheel), selectedVertices(standard, wheel));
  close(frontAt(result.mesh, 0, 0.951).x, frontAt(authored.mesh, 0, 0.951).x);
  const peak = frontAt(result.mesh, 0.29, 0.30).x;
  let shellExtent = -Infinity;
  for (let i = 0; i < result.mesh.length; i += STRIDE) {
    if (!wheel(result.mesh[i], result.mesh[i + 10])) shellExtent = Math.max(shellExtent, result.mesh[i]);
  }
  close(shellExtent * 4, 1.63);
  const authoredDepth = frontAt(authored.mesh, 0.29, 0.30).x - frontAt(authored.mesh, 0, 0.30).x;
  close(peak - frontAt(result.mesh, 0, 0.30).x, authoredDepth, SUB_MILLIMETRE);
  assert.deepEqual(selectedVertices(result.glow, x => x < 0), selectedVertices(authored.glow, x => x < 0));
  assert.ok(selectedVertices(result.glow, x => x > 0)[0] < selectedVertices(authored.glow, x => x > 0)[0]);
});

test("rear and front shortening use independent limits and maintain finite unit normals", () => {
  const standard = buildTemplates("minimal").car;
  const { mesh } = shapePermanentBody(standard, null, null, 4, { front: 1.9, rear: -0.95 });
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < mesh.length; i += STRIDE) {
    if (mesh[i + 10] >= 9 && mesh[i + 10] <= 12) continue;
    min = Math.min(min, mesh[i] * 4);
    max = Math.max(max, mesh[i] * 4);
    close(Math.hypot(...mesh.subarray(i + 3, i + 6)), 1);
  }
  close(max, 1.9);
  close(min, -0.95);
});

test("the permanent mesh puts panel curvature inside the native lateral span and preserves the outside shoulder", () => {
  const builder = new TemplateBuilder();
  builder.box([-0.5, -0.5, 0.1], [0.5, 0.5, 0.8], "#ffffff", 1);
  builder.box([0.28, -0.49, 0.02], [0.42, -0.38, 0.23], "#222222", 9);
  const base = builder.result();
  const lights = glowSprites([
    { p: [0.5, -0.25, 0.35], kind: 0, rgb: [1, 1, 1] },
    { p: [0.5, 0.25, 0.35], kind: 0, rgb: [1, 1, 1] },
  ]);
  const bounds = { front: 1.6, rear: -2 };
  const right = shapePermanentBody(base, lights, null, 4, bounds, { front: [-0.45, -0.1] });
  const left = shapePermanentBody(base, lights, null, 4, bounds, { front: [0.1, 0.45] });
  close(frontAt(right.mesh, -0.25, 0.35).x, 0.382);
  close(frontAt(right.mesh, 0.25, 0.35).x, 0.4);
  close(frontAt(right.mesh, -0.25, 0.73).x, 0.4);
  close(frontAt(left.mesh, 0.25, 0.35).x, 0.382);
  close(frontAt(left.mesh, -0.25, 0.35).x, 0.4);
  close(right.glow[0], 0.382);
  close(right.glow[6 * STRIDE], 0.4);
  const wheel = (x, part) => part === 9;
  assert.deepEqual(selectedVertices(left.mesh, wheel), selectedVertices(base, wheel));
  assert.deepEqual(selectedVertices(right.mesh, wheel), selectedVertices(base, wheel));
  assert.ok(right.mesh.every(Number.isFinite));
});

test("a physical local imprint preserves the unhit shoulder and draws its sloped wall at the native depth", () => {
  const builder = new TemplateBuilder();
  builder.box([-0.5, -0.5, 0.1], [0.5, 0.5, 0.8], "#ffffff", 1);
  const { mesh } = shapePermanentBody(builder.result(), null, null, 4, { front: 2, rear: -2 }, null,
    { front: { depth: 0.075, lateral: [-0.375, -0.225, 0.075, 0.225] } });
  close(frontAt(mesh, 0, 0.28).x * 4, 1.7);
  close(frontAt(mesh, 0.4, 0.28).x * 4, 2);
  close(frontAt(mesh, 0.15, 0.28).x * 4, 1.85);
  close(frontAt(mesh, -0.3, 0.28).x * 4, 1.85);
});

test("a low imprint leaves the upper front intact and bevels the vertical edge without a gap", () => {
  const builder = new TemplateBuilder();
  builder.box([-0.5, -0.5, 0], [0.5, 0.5, 1], "#ffffff", 1);
  const layers = normalizedHeightCrush({ ...dimensions, height_localized_crush_m: [{ height_m: [0.20, 0.60],
    front: { depth_m: 0.30, lateral_m: [-0.75, -0.40, 0.40, 0.75] } }] });
  const { mesh } = shapePermanentBody(builder.result(), null, null, 4, { front: 2, rear: -2 }, null, null, layers);
  const front = height => frontAt(mesh, 0, height / dimensions.height_m).x * dimensions.length_m;
  close(front(0.35), 1.7);
  close(front(0.75), 2);
  close(front(0.60), 2);
  assert.ok(front(0.594) > 1.7 && front(0.594) < 2);
});

test("a height-local dent shortens an inset hood from its actual slope", () => {
  const builder = new TemplateBuilder();
  builder.box([-0.5, -0.5, 0], [0.5, 0.5, 1], "#ffffff", 1);
  const slope = { ...corners, spatial_hull: true, height_bands: [{ ...corners, upper_height_m: 0.65 },
    { ...corners, upper_height_m: 1.4, nose_setback_m: 0.30 }] };
  const mesh = shapeFrontLoft(builder.result(), null, slope, dimensions).mesh;
  const layers = normalizedHeightCrush({ ...dimensions, height_localized_crush_m: [{ height_m: [0.95, 1.25],
    front: { depth_m: 0.10, lateral_m: [-0.75, -0.40, 0.40, 0.75] } }] });
  const shaped = shapePermanentBody(mesh, null, slope, 4, { front: 2, rear: -2 }, null, null, layers);
  const depth = height => (frontAt(mesh, 0, height / dimensions.height_m).x - frontAt(shaped.mesh, 0, height / dimensions.height_m).x) * 4;
  close(depth(1.05), 0.10, 0.0005);
  close(depth(0.50), 0);
});

test("spatial front and rear imprints meet the crush planes and keep inboard slopes", () => {
  const builder = new TemplateBuilder();
  builder.box([-0.5, -0.5, 0.1], [0.5, 0.5, 1], "#ffffff", 1);
  builder.box([0.31, -0.52, 0.11], [0.44, -0.38, 0.29], "#111111", 9);
  const lamps = [
    { p: [0.51, 0, 0.28], kind: 0, rgb: [1, 1, 1] },
    { p: [0.51, 0.35, 0.28], kind: 0, rgb: [1, 1, 1] },
    { p: [-0.51, 0.22, 0.28], kind: 1, rgb: [1, 0, 0] },
    { p: [-0.51, -0.22, 0.28], kind: 1, rgb: [1, 0, 0] },
  ];
  const spec = { ...corners, spatial_hull: true, height_bands: [
    { ...corners, upper_height_m: 0.56 },
    { ...corners, upper_height_m: 1.4, nose_setback_m: 1.2, rear_setback_m: 0.8 },
  ] };
  const original = builder.result();
  const authored = shapeFrontLoft(original, glowSprites(lamps), spec, dimensions);
  const result = shapePermanentBody(authored.mesh, authored.glow, spec, dimensions.length_m, { front: 2, rear: -2 }, null, {
    front: { depth: 0.09, lateral: [-0.35, -0.20, 0.05, 0.25] },
    rear: { depth: 0.13, lateral: [0.05, 0.14, 0.29, 0.43] },
  });
  const front = (y, z) => frontAt(result.mesh, y, z);
  close(front(0, 0.28).x, 0.41, 0.001);
  assert.ok(front(0, 0.41).x < 0.403, "the painted skin folds inward above the bumper contact plane");
  close(front(0.15, 0.28).x, 0.455, 0.001);
  close(front(0.15, 0.28).normal[1] / front(0.15, 0.28).normal[0], -0.45);
  close(front(0.32, 0.28).x, 0.5);
  const high = front(0, 0.7), upper = frontAt(authored.mesh, 0, 0.7);
  close(high.x, upper.x);
  close(high.normal[2], upper.normal[2]);

  const lookingRearward = mesh => mesh.map((value, i) => [0, 1, 3, 4].includes(i % STRIDE) ? -value : value);
  const rearAt = (mesh, y, z) => frontAt(lookingRearward(mesh), -y, z);
  close(rearAt(result.mesh, 0.22, 0.28).x, 0.37, 0.001);
  close(rearAt(result.mesh, -0.22, 0.28).x, 0.5);
  close(rearAt(result.mesh, 0.22, 0.92).x, rearAt(authored.mesh, 0.22, 0.92).x);
  const wheel = (_x, part) => part === 9;
  assert.deepEqual(selectedVertices(result.mesh, wheel), selectedVertices(original, wheel));
  for (const [index, expected] of [0.41, 0.51, -0.37, -0.51].entries()) {
    const offset = index * 6 * STRIDE;
    close(result.glow[offset], expected, 0.001);
    assert.deepEqual(result.glow.subarray(offset + 1, offset + STRIDE), authored.glow.subarray(offset + 1, offset + STRIDE));
  }
});

test("replay draws two different imprints and leaves the panel between them", () => {
  const builder = new TemplateBuilder();
  builder.box([-0.5, -0.5, 0.10], [0.5, 0.5, 1], "#ffffff", 1);
  builder.box([0.31, 0.32, 0.12], [0.41, 0.49, 0.28], "#222222", 9);
  const profile_m = [[-1, 0], [-0.96, 0], [-0.78, 0.18], [-0.58, 0.18], [-0.40, 0],
    [0.42, 0], [0.54, 0.12], [0.74, 0.12], [0.86, 0], [1, 0]];
  const local = normalizedLocalizedCrush({ ...dimensions, localized_crush_m: {
    front: { profile_m }, rear: { profile_m: profile_m.slice().reverse().map(([y, depth]) => [-y, depth]) },
  } });
  const original = builder.result();
  const lights = glowSprites([
    { p: [0.51, -0.34, 0.27], kind: 0, rgb: [1, 1, 1] },
    { p: [0.51, 0, 0.27], kind: 0, rgb: [1, 1, 1] },
    { p: [-0.51, 0.34, 0.27], kind: 1, rgb: [1, 0, 0] },
  ]);
  const result = shapePermanentBody(original, lights, null, dimensions.length_m, { front: 2, rear: -2 }, null, local);
  const first = shapePermanentBody(original, null, null, dimensions.length_m, { front: 2, rear: -2 }, null,
    { front: { depth: 0.18 / 4, lateral: [-0.48, -0.39, -0.29, -0.20] } });
  for (const z of [0.27, 0.40]) {
    close(frontAt(result.mesh, -0.34, z).x, frontAt(first.mesh, -0.34, z).x);
  }
  const rear = result.mesh.map((value, index) => [0, 1, 3, 4].includes(index % STRIDE) ? -value : value);
  for (const mesh of [result.mesh, rear]) {
    close(frontAt(mesh, -0.34, 0.27).x * 4, 1.82, 0.001);
    close(frontAt(mesh, 0.32, 0.27).x * 4, 1.88, 0.001);
    close(frontAt(mesh, 0, 0.27).x * 4, 2);
  }
  const wheel = (_x, part) => part === 9;
  assert.deepEqual(selectedVertices(result.mesh, wheel), selectedVertices(original, wheel));
  close(result.glow[0], 1.82 / 4, 0.001);
  close(result.glow[6 * STRIDE], 0.51);
  close(result.glow[12 * STRIDE], -1.82 / 4, 0.001);
});
