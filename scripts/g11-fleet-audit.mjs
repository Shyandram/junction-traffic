// Reproduce the display-only comparison in docs/realism-goals.md. No simulation, rendering or writes.
// node scripts/g11-fleet-audit.mjs > /tmp/vehicle-audit.json
import { readFileSync } from "node:fs";
import { FRONT_PROFILES, ragdollFrontKind } from "../physics/ragdoll.js";
import { physicsType } from "../physics/vehicle.js";
import { builtInVehicle, fleet } from "../studio/js/render/fleet/catalogue.js";
import { loadStudioMeshes, meshBox, pickMesh, rigidPair } from "../studio/js/render/mesh-assets.js";
import { NEAR_STRIDE } from "../studio/js/render/mesh-v2.js";

const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url)));
const files = read("../studio/assets/meshes/index.json"), { bodies } = read("../research/vehicle-body-shapes.json");
const store = await loadStudioMeshes("local", async () => ({ ok: true, json: () => files }));
const round = n => Math.round(n * 1000) / 1000;
const countries = ["TW", "GB", "US", "JP"];

// Intersect each triangle with the longitudinal centre plane. Upper envelope includes equipment such
// as the roof bar. Overall extents also include mirrors. Holes in a chassis are reported as missing.
function sections(spec, actor) {
  const mesh = builtInVehicle(spec.key), view = new DataView(mesh.buffer);
  const scale = meshBox(mesh, actor).length_m / mesh.size_m[0];
  const min = [Infinity, Infinity, Infinity], max = min.map(v => -v);
  const edges = [], position = i => [0, 1, 2].map(k => {
    const x = view.getFloat32(i*NEAR_STRIDE + 4*k, true) * scale + actor.position_m[k];
    min[k] = Math.min(min[k], x);
    max[k] = Math.max(max[k], x);
    return x;
  });
  for (let i = 0; i < mesh.near.vertices; i += 3) {
    const p = [position(i), position(i+1), position(i+2)];
    if (view.getUint8(i*NEAR_STRIDE + 26) === 8) continue;
    const points = [];
    for (const [j, a] of p.entries()) {
      const b = p[(j + 1) % 3];
      if (a[1] === 0) points.push([a[0], a[2]]);
      if (a[1]*b[1] < 0) points.push([0, 2].map(k => a[k] + a[1] / (a[1] - b[1]) * (b[k] - a[k])));
    }
    for (let j = 1; j < points.length; j++) edges.push([points[j-1], points[j]]);
    if (points.length > 2) edges.push([points.at(-1), points[0]]);
  }
  return { edges, min, max };
}

function top(edges, x) {
  let z = -Infinity;
  for (const [[a,b], [c,d]] of edges) {
    if (x < Math.min(a,c) || x > Math.max(a,c)) continue;
    z = Math.max(z, a === c ? Math.max(b,d) : b + (d-b)*(x-a)/(c-a));
  }
  return z;
}

// Same outline scale as native/core/world/crash_physics.cpp and human_body.cpp. This compares
// the default body-type profile, not a replay's per-agent landmark overrides or its motion.
function measure(spec) {
  const pair = spec.draws.includes("tractor");
  const [length, width, height] = pair ? [16.5, 2.55, 3.6] : spec.size_m;
  const variant = pair ? "articulated_vehicle" : spec.draws.find(id => id.includes(".")) ?? spec.draws[0];
  const type = variant.split(".")[0];
  const actor = { id: "sample", type, position_m: [0, 0, 0], length_m: length };
  const pieces = pair ? rigidPair(actor).map(part => sections(fleet.find(m => m.draws.includes(part.type)), part)) : [sections(spec, actor)];
  const edges = pieces.flatMap(p => p.edges), low = [0, 1, 2].map(k => Math.min(...pieces.map(p => p.min[k])));
  const high = [0, 1, 2].map(k => Math.max(...pieces.map(p => p.max[k])));
  // Same vehicle fronts as crash-physics-specs, without importing the scenario builder.
  const file = bodies[variant], kind = ragdollFrontKind(physicsType(type));
  const two = type === "motorcycle" || type === "bicycle";
  if (!two && kind < 0) throw new Error("no core profile for " + type);
  const profile = two ? [[0, 1.1], [-length, 1.1]] : file?.profile ?? Object.values(FRONT_PROFILES)[kind];
  const reach = -Math.min(...profile.map(p => p[0]));
  const points = profile.map(([x,z]) => [x*length/reach + length/2, file?.profile ? z*length/file.length_m : z]);
  const outline = points.map((p, i) => [p, points[(i+1) % points.length]]);
  const samples = [], errors = [];
  // One station every 4 cm, as in research/measure-vehicle-bodies.mjs. Signed error is Studio minus core.
  for (let x = -length/2 + 0.02; x < length/2; x += 0.04) {
    const a = top(edges, x), b = top(outline, x);
    if (Number.isFinite(a-b)) errors.push(a-b);
    samples.push([round(x), Number.isFinite(a) ? round(a) : null, Number.isFinite(b) ? round(b) : null]);
  }
  if (!errors.length) throw new Error("empty section for " + spec.key);
  return { model: pair ? "studio_tractor+studio_trailer" : spec.key, variant, nominal_m: [length, width, height],
    drawn_m: high.map((n, i) => round(n-low[i])), core: two ? "two-wheeler box" : file?.profile ? "indexed profile" : Object.keys(FRONT_PROFILES)[kind],
    missing: samples.length - errors.length, delta_z_m: [round(Math.min(...errors)), round(Math.max(...errors))], samples };
}

// The same sequence of identifiers and dimensions in either edition. Keep only distinct body keys
// (a local plate or paint alone does not create another body). These are design examples, not frequencies.
function appearances(country, type, length_m) {
  const sample = entries => {
    const keys = new Set();
    for (let i = 0; i < 256; i++) {
      const pick = pickMesh(entries, { type, id: "fleet-" + i, length_m }, false, country);
      // The same machine can be compiled with several riders or with its own accessory.
      if (pick) keys.add(pick.family ?? pick.bare ?? pick.mesh ?? pick.key);
    }
    return [...keys].sort();
  };
  const before = sample(files.assets), after = sample(store.entries);
  return { country, type, length_m, before, after, absent: before.filter(key => !after.includes(key)) };
}

const cases = [["car", 4.5], ["heavy_vehicle", 10.5], ["bus", 12], ["trailer", 13.6], ["motorcycle", 1.95], ["bicycle", 1.8]];
const diversity = countries.flatMap(country => cases.map(args => appearances(country, ...args)));
const profiles = fleet.filter(m => !m.draws.includes("trailer") && !m.replaces && m.draws.length).map(measure);
console.log(JSON.stringify({ indexed: files.assets.length, generated: fleet.length, diversity, profiles }, null, 2));
