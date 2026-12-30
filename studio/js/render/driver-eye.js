// The first-person view: where the watched vehicle's driver looks from, and what of their own vehicle is not drawn.
import { cockpitOf } from "./cockpit.js";
import { NEAR_STRIDE } from "./mesh-v2.js";

// Instance flag of the vehicle looked from (gl.js lights its inside).
export { OWN_CABIN_FLAG } from "./mesh-v2.js";

const heads = new WeakMap();

// The eye point in model metres, at the head of the mesh's seated driver; null for a mesh without one.
export function driverHead(asset) {
  if (asset.driverEye) return asset.driverEye;
  if (heads.has(asset)) return heads.get(asset);
  const node = asset.parts?.findIndex(part => part.name === "driver") ?? -1;
  let eye = null;
  if (node >= 0 && asset.near) {
    const { vertex_at, vertices } = asset.near;
    const view = new DataView(asset.buffer, asset.start + vertex_at, vertices * NEAR_STRIDE);
    const own = [];
    for (let i = 0; i < vertices; i++) {
      const o = i * NEAR_STRIDE;
      if (view.getUint8(o + 26) === node) own.push([view.getFloat32(o, true), view.getFloat32(o + 4, true), view.getFloat32(o + 8, true)]);
    }
    if (own.length) {
      const top = own.reduce((z, p) => Math.max(z, p[2]), -Infinity);
      const head = own.filter(p => p[2] > top - 0.2);
      const mean = a => head.reduce((sum, p) => sum + p[a], 0) / head.length;
      eye = [mean(0) + 0.08, mean(1), top - 0.18];   // [假設] eyes 8 cm ahead of the head's middle, 18 cm under its crown
    }
  }
  heads.set(asset, eye);
  return eye;
}

// The hidden parts of an agent's mesh when `ego` is the vehicle looked from: a windscreen is all but clear from the seat, and
// nobody sees their own head. Every other vehicle keeps its glazing.
export function ownHidden(agent, ego) {
  if (ego == null || agent.id !== ego && agent.id !== `${ego}:tractor`) return agent.hidden_parts;
  return [...(agent.hidden_parts ?? []), "glass", "driver"];
}

// Where the watched vehicle's own paint is what the driver takes for lining (pillars and header painted right through): above
// [model z] and within [model |y|] of the middle, which leaves the bonnet below and the door mirrors outside.
export function cabinBounds(asset) {
  const eye = driverHead(asset), mirror = cockpitOf(asset.key, false)?.mirrors[0];
  return eye && mirror ? [eye[2] - 0.2, Math.abs(mirror.centre[1]) - 0.08] : [1e9, 0];   // [assumption] the sill 0.2 m under the eye
}

// The model height above which a car's own trim and painted pillars are the light lining a car has (grey to beige, against
// the dark dashboard below); 1e9 where nothing is: lorries, buses and motorcycles. [assumption] 0.15 m under the eye (about the top of the dashboard), for
// bodies under 2 m high.
export function liningFrom(asset) {
  const eye = cockpitOf(asset.key, false)?.mirrors[0] && asset.size_m[2] < 2 ? driverHead(asset) : null;
  return eye ? eye[2] - 0.15 : 1e9;
}
