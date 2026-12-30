// A motorcycle from its saddle: the same near mesh without the rider baked into it, and where his eyes were.
import { NEAR_STRIDE } from "./mesh-v2.js";

const made = new WeakMap();
const HELD = 200;   // of 255: a rider's vertex that turns with the bar this much is a hand on the grip (main.cpp: by distance)

// The baked rider's materials are those the builder appends after the machine's own: from the first textured cloth to the glass
// of the helmet's visor (native/scene/src/main.cpp).
function riderRange(asset) {
  const first = asset.materials.findIndex(material => material.kind === "cloth" && material.base >= 0);
  const last = first < 0 ? -1 : asset.materials.findIndex((material, i) => i > first && material.kind === "glass");
  return last < 0 ? null : [first, last];
}

const parts = asset => {
  const { vertex_at, vertices, index_at, indices, index_bytes } = asset.near;
  const view = new DataView(asset.buffer, asset.start + vertex_at, vertices * NEAR_STRIDE);
  const index = new DataView(asset.buffer, asset.start + index_at, indices * index_bytes);
  const at = i => (index_bytes === 2 ? index.getUint16(i * 2, true) : index.getUint32(i * 4, true));
  return { view, at, indices, vertices };
};

// The eye point in model metres: a little behind the rider's visor, so that the bar and the mirrors come into the picture as he
// sees them with a glance down. [assumption] 0.45 m back, 0.06 m up: judged from pictures. Null for a machine without a baked rider.
export function riderEye(asset) {
  if (asset.saddleEye) return asset.saddleEye;
  const range = asset.near && riderRange(asset);
  if (!range) return null;
  const { view, vertices } = parts(asset);
  let x = 0, z = 0, n = 0;
  for (let i = 0; i < vertices; i++) {
    const o = i * NEAR_STRIDE;
    if (view.getUint8(o + 24) !== range[1]) continue;
    x += view.getFloat32(o, true); z += view.getFloat32(o + 8, true); n++;
  }
  return n ? [x / n - 0.45, 0, z / n + 0.06] : null;
}

// Where a rider looks from and how: at the road as a car's driver does, and a picture tall enough to hold a signal head 5 m
// up by a stop line 5 m ahead together with the mirrors and the dial. [assumption] the gaze (the car's); the field, 87 degrees up
// and down, is what that takes. A design eye height of 1.35 m for riders (5th percentile; Muniandy et al. 2011, Malaysian
// motorcycle lanes) lies under the eyes these meshes give.
export function saddleSeat(asset) {
  const eye = riderEye(asset);
  // On a tall narrow screen the buttons over the top wrap into three rows, so the picture is let down below them, the horizon
  // with it (`drop`, of the half height: a shifted lens, not a tilted one), and is a little taller to keep the dial in.
  // [assumption] from a 390 px phone.
  return eye && { eye, gaze: -0.06, tall: 1.52, narrow: { tall: 1.6, drop: 0.2 } };
}

// Keep the hands, and the sleeves leading down to the bottom edge in a Studio saddle view.
export function saddleNear(asset) {
  if (made.has(asset)) return made.get(asset);
  const range = asset.near && riderRange(asset);
  let saddle = null;
  if (range || asset.saddleEye) {
    const { view, at, indices } = parts(asset), kept = [];
    const rider = v => {
      if (asset.saddleEye) return view.getUint8(v * NEAR_STRIDE + 26) === 8;
      const m = view.getUint8(v * NEAR_STRIDE + 24);
      return m >= range[0] && m <= range[1];
    };
    const held = v => view.getUint8(v * NEAR_STRIDE + 27) >= (asset.saddleEye ? 1 : HELD);
    for (let i = 0; i < indices; i += 3) {
      const t = [at(i), at(i + 1), at(i + 2)];
      if (!rider(t[0]) || t.every(held)) kept.push(...t);
    }
    // The new index list goes where the old one was: it is shorter, so it fits.
    const buffer = asset.buffer.slice(0), { index_at, index_bytes } = asset.near;
    // Leave the surviving sleeves visible when the driver's part is masked in the ego camera.
    if (asset.saddleEye) {
      const bytes = new Uint8Array(buffer, asset.start + asset.near.vertex_at);
      for (const i of kept) if (rider(i)) bytes[i * NEAR_STRIDE + 26] = 0;
    }
    const out = new DataView(buffer, asset.start + index_at, kept.length * index_bytes);
    kept.forEach((v, i) => index_bytes === 2 ? out.setUint16(i * 2, v, true) : out.setUint32(i * 4, v, true));
    saddle = { ...asset, buffer, near: { ...asset.near, indices: kept.length, glass_indices: 0 }, key: `${asset.key}:saddle` };
  }
  made.set(asset, saddle);
  return saddle;
}
