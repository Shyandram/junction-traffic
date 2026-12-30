import { splitPolygon, v3 } from "./math.js";
import { TemplateBuilder } from "./template-builder.js";

const STRIDE = 11;
const EPSILON = 1e-8;
const WELL_LINER = "#252d30";
const FENDER_LIP = "#dbe0e0";

export function suspensionWheelWellLayout(agent, limits) {
  const { length_m: length, width_m: width, height_m: height, suspension_geometry: geometry } = agent;
  if (![length, width, height, geometry?.wheel_diameter_m, geometry?.wheel_width_m]
    .every(value => Number.isFinite(value) && value > 0) || geometry.wheels?.length !== 4) return null;
  const radius = geometry.wheel_diameter_m / 2;
  const stable = value => Math.round(value * 1e6) / 1e6;
  const layout = [];
  for (let i = 0; i < 4; i++) {
    const side = i % 2 === 0 ? 1 : -1;
    const offset = geometry.wheels[i]?.offset_m ?? geometry.wheels[i ^ 1]?.offset_m;
    if (!offset || !Number.isFinite(offset[0]) || !Number.isFinite(offset[1]) || Math.abs(offset[1]) <= 0) return null;
    const compression = i < 2 ? limits?.front_compression_m : limits?.rear_compression_m;
    const travel = Number.isFinite(compression) && compression >= 0 ? compression : 0.045;
    layout.push({ x: stable(offset[0] / length), y: stable(side * Math.abs(offset[1]) / width),
      radiusX: radius / length, radiusZ: radius / height, width: geometry.wheel_width_m / width,
      travel: travel / height });
  }
  return layout;
}

function deckHeight(ring, x) {
  let height = Infinity;
  const consider = (a, b) => {
    if (x < Math.min(a[0], b[0]) || x > Math.max(a[0], b[0])) return;
    const z = a[0] === b[0] ? Math.min(a[2], b[2]) : a[2] + (b[2] - a[2]) * (x - a[0]) / (b[0] - a[0]);
    height = Math.min(height, z);
  };
  for (let i = 1; i < ring.length; i++) {
    consider(ring[i - 1], ring[i]);
    consider(ring[0], ring[i]);
  }
  return height;
}

export function carWheelWells(wheels, detailed, deck, segments = detailed ? 16 : 10) {
  // Circumscribe the tyre so the chords stay outside its curved tread.
  const allowance = 1 / Math.cos(Math.PI / (2 * segments));
  return wheels.map(({ x, y, radiusX, radiusZ, width, travel = 0 }) => {
    const sign = Math.sign(y);
    const inner = Math.max(0.08, Math.abs(y) - width / 2 - 0.032);
    const rx = (radiusX + 0.012) * allowance;
    const profile = Array.from({ length: segments + 1 }, (_, i) => {
      const angle = Math.PI * i / segments;
      const abscissa = x + rx * Math.cos(angle);
      return { x: abscissa, rise: Math.sin(angle), ceiling: deckHeight(deck, abscissa) - 0.024 };
    });
    const clearance = (radiusZ + 0.021) * allowance;
    const center = Math.max(radiusZ, Math.min(radiusZ + travel, ...profile.map(p => p.ceiling - p.rise * clearance)));
    const rise = Math.min(clearance, ...profile.filter(p => p.rise > EPSILON).map(p => (p.ceiling - center) / p.rise));
    const curve = profile.map(p => [p.x, center + Math.max(0.01, rise) * p.rise]);
    const contour = [[x + rx, 0], ...curve, [x - rx, 0]];
    const rim = contour.slice(1).map(([bx, bz], i) => {
      const [ax, az] = contour[i];
      const length = Math.hypot(bx - ax, bz - az);
      return p => ((bx - ax) * (p[2] - az) - (bz - az) * (p[0] - ax)) / length;
    });
    return { contour, rim, inner, sign, planes: [p => sign * p[1] - inner, ...rim] };
  });
}

function addLiner(builder, polygon, well) {
  const strip = (a, b, c, d, color, part) => {
    for (const face of [[a, b, c], [a, c, d]]) {
      if (v3.length(v3.cross(v3.sub(face[1], a), v3.sub(face[2], a))) > EPSILON) builder.face(face, color, part);
    }
  };
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length];
    if (!well.rim.some(distance => Math.abs(distance(a)) < EPSILON && Math.abs(distance(b)) < EPSILON)) continue;
    if (Math.hypot(a[0] - b[0], a[2] - b[2]) < EPSILON) continue;
    const atDepth = (p, depth) => [p[0], well.sign * Math.max(well.inner, well.sign * p[1] - depth), p[2]];
    const innerA = atDepth(a, Infinity), innerB = atDepth(b, Infinity);
    const lipA = atDepth(a, 0.009), lipB = atDepth(b, 0.009);
    strip(a.slice(0, 3), b.slice(0, 3), lipB, lipA, FENDER_LIP, 1);
    strip(lipA, lipB, innerB, innerA, WELL_LINER, 0);
  }
}

function subtractWell(polygon, well, lining) {
  const kept = [];
  let removed = polygon;
  for (const plane of well.planes) {
    const { inside, outside } = splitPolygon(removed, plane);
    if (inside.length < 3) return [polygon];
    if (outside.length >= 3) kept.push(outside);
    removed = inside;
  }
  if (lining) addLiner(lining, removed, well);
  return kept;
}

export function trimCarWheelWells(mesh, wells, lining) {
  const triangles = [];
  for (let i = 0; i < mesh.length; i += STRIDE * 3) {
    const triangle = [0, 1, 2].map(j => Array.from(mesh.slice(i + j * STRIDE, i + (j + 1) * STRIDE)));
    let surfaces = [triangle];
    for (const well of wells) {
      if (well.planes.some(plane => triangle.every(point => plane(point) < EPSILON))) continue;
      surfaces = surfaces.flatMap(polygon => subtractWell(polygon, well, lining));
    }
    for (const polygon of surfaces) {
      const a = polygon[0];
      for (let j = 1; j + 1 < polygon.length; j++) {
        const b = polygon[j], c = polygon[j + 1];
        const area = v3.cross(v3.sub(b, a), v3.sub(c, a));
        if (v3.length(area) > EPSILON) triangles.push(...a, ...b, ...c);
      }
    }
  }
  return triangles;
}

export function addCarShellWithWheelWells(builder, rings, wells, sideMaterial) {
  const shell = new TemplateBuilder(), lining = new TemplateBuilder();
  shell.loft(rings, "#ffffff", 1, { sideMaterial });
  const trimmed = trimCarWheelWells(shell.data, wells, lining);
  const floor = rings[0][0][2];
  addWheelWellWalls(lining, wells, floor);
  for (const data of [trimmed, lining.data]) for (const value of data) builder.data.push(value);
}

export function addWheelWellWalls(lining, wells, floor) {
  for (const well of wells) {
    const wall = well.contour.map(([x, z]) => [x, well.sign * well.inner, Math.max(z, floor)]);
    const [first, ...rim] = wall;
    // The fan starts at the bottom middle so every curved upper facet has a valid normal.
    const center = [(first[0] + wall.at(-1)[0]) / 2, well.sign * well.inner, floor];
    for (let i = 0; i < rim.length; i++) {
      const a = wall[i], b = rim[i];
      if (a[2] <= floor && b[2] <= floor) continue;
      lining.face(well.sign > 0 ? [center, b, a] : [center, a, b], WELL_LINER, 0);
    }
  }
}
