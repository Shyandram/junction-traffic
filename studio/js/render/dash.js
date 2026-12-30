// A dashboard, a steering wheel and a speed dial for the meshes that have none inside (the driver looked into an empty shell, the
// backs of the lamps below the windscreen). Our own plain geometry, placed by the mesh's driver and windscreen; drawn only for
// the vehicle looked from (cockpit-gl.js). [assumption] the sizes are those of an ordinary cab, read off no particular vehicle.
import { cockpitOf } from "./cockpit.js";
import { driverHead } from "./driver-eye.js";
import { NEAR_STRIDE } from "./mesh-v2.js";

const BARE = {
  car_crossover: "car", van_nv200: "car", truck_isuzu: "cab", chassis_isuzu: "cab", tractor_daf: "cab",
  bus_city_1: "cab", bus_city_2: "cab", bus_coach: "cab", bus_us: "cab", bus_gb_red: "cab", bus_gb_green: "cab",
};
// The wheel: its radius and lean from upright (a lorry's or bus's lies flatter).
const WHEEL = { car: { radius: 0.19, lean: 0.45 }, cab: { radius: 0.235, lean: 0.9 } };
const TOP = 0.17, FACE = 0.1, COLUMN = 0.07;   // shades: a top surface lit from the windscreen, a face toward the driver, the column

const made = new WeakMap();

// The foot of the windscreen ahead of the driver: its height and how far it reaches to either side.
function windscreen(asset, eye) {
  const { vertex_at, vertices, index_at, indices, index_bytes, glass_indices: glass = 0 } = asset.near;
  const view = new DataView(asset.buffer, asset.start + vertex_at, vertices * NEAR_STRIDE);
  const index = new DataView(asset.buffer, asset.start + index_at, indices * index_bytes);
  let foot = null, top = null, half = 0;
  for (let i = indices - glass; i < indices; i++) {
    const o = (index_bytes === 2 ? index.getUint16(i * 2, true) : index.getUint32(i * 4, true)) * NEAR_STRIDE;
    const [x, y, z] = [view.getFloat32(o, true), view.getFloat32(o + 4, true), view.getFloat32(o + 8, true)];
    if (x < eye[0] + 0.3) continue;
    half = Math.max(half, Math.abs(y));
    if (Math.abs(y) < 0.3 && (!foot || z < foot[1])) foot = [x, z];
    if (Math.abs(y) < 0.3 && (!top || z > top[1])) top = [x, z];
  }
  return foot && { x: foot[0], z: foot[1], half, top };
}

// Where a bare shell's own paint is lining below the sill too: [model z it starts at, model x it reaches], the windscreen's
// foot; ahead of that is the bonnet, seen as itself. [1e9, -1e9] for a mesh with an interior of its own.
export function liningBelow(asset) {
  const name = asset.key.replace(/:rhd$/, "");
  const eye = BARE[name] && asset.near && driverHead(asset), glass = eye && windscreen(asset, eye);
  return glass ? [eye[2] - (BARE[name] === "cab" ? 1.1 : 0.5), glass.x + 0.02] : [1e9, -1e9];
}

// The inside mirror's stalk: a square rod from the mirror's top back to the header, where the windscreen meets the roof.
function stalkTo(glass, mirror) {
  const [x, y, z] = mirror.centre, from = [x - 0.008, y, z + mirror.height / 2 - 0.008];
  const to = [glass.top[0] - 0.03, y, Math.max(glass.top[1] + 0.022, from[2] + 0.02)];
  const corners = p => [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([a, b]) => [p[0] + a * 0.007, p[1] + b * 0.011, p[2]]);
  const low = corners(from), high = corners(to), points = [];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    for (const p of [low[i], low[j], high[j], low[i], high[j], high[i]]) points.push([...p, COLUMN, 0]);
  }
  return points;
}

// { triangles: [x, y, z, shade, 0] in model metres, dial: { centre, width, height, tilt, plain } }; null for a mesh not listed.
export function dashFor(asset) {
  if (made.has(asset)) return made.get(asset);
  const name = asset.key.replace(/:rhd$/, ""), kind = BARE[name];
  const eye = kind && asset.near && driverHead(asset), glass = eye && windscreen(asset, eye);
  let dash = null;
  if (glass) {
    const triangles = [];
    const quad = (a, b, c, d, shade) => { for (const p of [a, b, c, a, c, d]) triangles.push([...p, shade, 0]); };
    const [ex, ey, ez] = eye, half = Math.min(glass.half, asset.size_m[1] / 2 - 0.12);
    // In a lorry or bus cab nothing else is under the windscreen: the edge is high enough to be seen looking ahead.
    const edge = ex + 0.62, edgeZ = ez - (kind === "cab" ? 0.28 : 0.37);   // the dashboard's near edge
    const far = Math.max(glass.x, edge + 0.12), farZ = Math.min(glass.z, ez - 0.33);
    const across = (x0, z0, x1, z1, shade, left = half, right = -half) => quad([x0, left, z0], [x0, right, z0], [x1, right, z1], [x1, left, z1], shade);
    across(edge, edgeZ, far, farZ, TOP);
    across(edge, edgeZ, edge + 0.04, edgeZ - 0.16, FACE);
    across(edge + 0.04, edgeZ - 0.16, edge + 0.04, Math.max(0.3, edgeZ - 0.75), FACE * 0.7);
    // The hood over the instruments: its face toward the driver carries the dial, its top and sides are closed.
    const w = 0.17, back = edge - 0.02, high = ez - 0.215, low = Math.min(edgeZ - 0.01, ez - 0.36), front = edge + 0.13;
    quad([back, ey + w, low], [back, ey - w, low], [back, ey - w, high], [back, ey + w, high], FACE);
    quad([back, ey + w, high], [back, ey - w, high], [front, ey - w, high - 0.03], [front, ey + w, high - 0.03], TOP);
    for (const side of [w, -w]) quad([back, ey + side, low], [front, ey + side, low], [front, ey + side, high - 0.03], [back, ey + side, high], FACE);
    // The wheel: a ring of rim, a boss and three spokes, on its column into the face of the dashboard.
    const { radius, lean } = WHEEL[kind], hub = [ex + 0.47, ey, ez - 0.36 - radius * Math.cos(lean)];
    const up = [Math.sin(lean), 0, Math.cos(lean)], axis = [Math.cos(lean), 0, -Math.sin(lean)];
    const at = (r, a, off = 0) => [hub[0] + up[0] * r * Math.sin(a) + axis[0] * off, hub[1] + r * Math.cos(a), hub[2] + up[2] * r * Math.sin(a) + axis[2] * off];
    const ring = 40, tube = 0.016;
    for (let i = 0; i < ring; i++) {
      const a = i / ring * 2 * Math.PI, b = (i + 1) / ring * 2 * Math.PI;
      const section = [[radius - tube, 0, FACE], [radius, -tube, TOP], [radius + tube, 0, FACE], [radius, tube, COLUMN]];
      section.forEach(([r, off, shade], k) => {
        const [r2, off2] = section[(k + 1) % 4];
        quad(at(r, a, off), at(r, b, off), at(r2, b, off2), at(r2, a, off2), shade);
      });
    }
    for (const a of [0, Math.PI, 1.5 * Math.PI]) quad(at(0.02, a - 1.2), at(radius, a - 0.05), at(radius, a + 0.05), at(0.02, a + 1.2), FACE);
    for (let i = 0; i < 12; i++) quad(hub, at(radius * 0.3, i / 12 * 2 * Math.PI), at(radius * 0.3, (i + 1) / 12 * 2 * Math.PI), hub, FACE);
    quad(at(0.03, 0, 0.005), at(0.03, Math.PI, 0.005), [edge + 0.04, ey - 0.03, edgeZ - 0.2], [edge + 0.04, ey + 0.03, edgeZ - 0.2], COLUMN);
    const dial = { centre: [back - 0.004, ey, high - 0.062], width: 0.2, height: 0.105, tilt: 0, plain: true };
    const mirror = cockpitOf(name, false)?.mirrors[2];
    dash = { triangles, stalk: mirror ? stalkTo(glass, mirror) : [], dial };
  }
  made.set(asset, dash);
  return dash;
}
