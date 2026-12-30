// Original Studio vehicles, authored in metres (+x forward, +y left). Build only models the current
// replay uses. The near level uses the same vertex layout, glass pass, lamp codes and joints as JMSH v2.
// The two opaque distance levels go straight to InstancedModel, without serialising or quantising them.
import { hexToRgb, splitPolygon } from "../math.js";
import { NEAR_STRIDE, VEHICLE_PARTS } from "../mesh-v2.js";
import { TemplateBuilder, roundedRectangle } from "../template-builder.js";
import { addWheelWellWalls, carWheelWells, trimCarWheelWells } from "../car-wheel-wells.js";

export const sides = [-1, 1];
const finishes = {
  paint: ["#ffffff", "paint", 0.26], white: ["#eef0e9", "paint", 0.32],
  black: ["#171c20", "plastic", 0.42], trim: ["#343b40", "plastic", 0.44],
  frame: ["#252d30", "metal", 0.62, 0.24], alloy: ["#92999c", "metal", 0.38, 0.46],
  steel: ["#5c656c", "metal", 0.52, 0.36], bright: ["#cad2d5", "metal", 0.22, 0.56],
  chrome: ["#b3bbbd", "chrome", 0.12, 0.8], tyre: ["#202225", "rubber", 0.82],
  glass: ["#354754", "glass", 0.12], tint: ["#1c303c", "plastic", 0.17],
  lamp: ["#edf2ff", "glass", 0.15], red: ["#dc1b26", "paint", 0.29],
  amber: ["#ff981e", "glass", 0.18], blue: ["#1457bc", "paint", 0.28],
  seat: ["#474e55", "cloth", 0.81], dash: ["#3c4246", "plastic", 0.70],
  skin: ["#c79470", "skin", 0.6], hair: ["#302720", "cloth", 0.85], shirt: ["#3c5672", "cloth", 0.7],
  cream: ["#dfd5b9", "plastic", 0.67], yellow: ["#fcd331", "paint", 0.39],
  cargo: ["#d3d7d7", "metal", 0.58, 0.12], navy: ["#173255", "paint", 0.3],
  lime: ["#dbef24", "paint", 0.32], sky: ["#478ecb", "paint", 0.32],
  green: ["#00774c", "paint", 0.29],
  blacktop: ["#1b2023", "paint", 0.23], signal: ["#ff3931", "glass", 0.15],
};
const index = new Map(Object.keys(finishes).map((name, i) => [name, i]));
// The two finishes used by trimCarWheelWells for the arch lip and inner liner.
index.set("#dbe0e0", index.get("paint"));
index.set("#252d30", index.get("frame"));
const materials = Object.values(finishes).map(([rgb, kind, rough, metal = 0]) =>
  ({ color: hexToRgb(rgb), kind, rough, metal, base: -1, normal: -1, orm: -1 }));

class Body extends TemplateBuilder {
  constructor(detail) {
    super();
    this.near = detail === 2;
    this.far = detail === 0;
    this.node = 0;
    this.share = 0;
    this.bone = 0;
    this.parts = VEHICLE_PARTS.map(name => ({ name, pivot: [0, 0, 0], radius: 0 }));
  }

  // Carry the material and moving part in the colour slots until we finish clipping the shell.
  face(points, finish, part = 0, normals) {
    const material = index.get(finish);
    if (material === undefined) throw new Error(`Unknown body finish: ${finish}`);
    const node = finish === "glass" ? 5 : part === 3 ? 6 : part === 2 ? 7 : this.node;
    const code = this.wheelPart ?? (finish === "paint" ? 1 : part);
    super.face(points, [material, node, this.share + this.bone * 256], code, normals);
  }

  block([x, y, z], [l, w, h], finish, part = 0, radius = 0) {
    const a = [x - l / 2, y - w / 2, z - h / 2], b = [x + l / 2, y + w / 2, z + h / 2];
    if (radius && !this.far) this.roundedBox(a, b, finish, part, { radius, sections: this.near ? 3 : 1 });
    else this.box(a, b, finish, part, { bottom: true });
  }

  rod(a, b, r, finish, part = 0, sections = 6) {
    this.tube(a, b, r, finish, part, { sections });
  }

  // Horizontal slices [height, tail x, nose x, half-width, corner radius] in ascending order.
  shell(rows, finish, { bottom = true, top = true, axles = [], band, decals, ends } = {}) {
    const rings = rows.map(([z, tail, nose, half, radius]) =>
      roundedRectangle(tail, -half, nose, half, z, radius, this.near ? 5 : this.far ? 1 : 2));
    const start = this.data.length;
    this.loft(rings, finish, 0, { capBottom: bottom, capTop: top, sideMaterial: band && (i => [band(i) ?? finish]) });
    if (ends) ends(this.endStrips(start));
    // Decals on the flanks follow each change in slope and are cut by the same arches as the body.
    if (decals) for (const s of sides) {
      const point = (x, z, lift = 0.004) => {
        const j = rows.findIndex(row => row[0] >= z);
        const a = rows[j < 1 ? 0 : j-1], c = rows[j < 0 ? rows.length-1 : j];
        const y = a === c ? a[3] : a[3] + (c[3] - a[3]) * (z - a[0]) / (c[0] - a[0]);
        return [x, s * (y + lift), z];
      };
      // A door cut can lean across several bands. Interpolate its x at each change in slope.
      const patch = (left, right, low, high, colour, lift, shift = 0) => {
        const at = (x, z) => point(x + shift * ((z - low) / (high - low)), z, lift);
        for (let i = 1; i < rows.length; i++) {
          const a = Math.max(rows[i-1][0], low), c = Math.min(rows[i][0], high);
          if (c <= a) continue;
          const quad = [at(left, a), at(right, a), at(right, c), at(left, c)];
          this.face(s > 0 ? quad.reverse() : quad, colour);
        }
      };
      decals(s, patch, point);
    }
    if (!axles.length) return;
    const wheels = axles.flatMap(([x, track, r, w]) => sides.map(side =>
      ({ x, y: side * track / 2, width: w, radiusX: r + 0.035, radiusZ: r, travel: 0.045 })));
    const wells = carWheelWells(wheels, this.near, rings.at(-1), this.near ? 16 : this.far ? 5 : 9);
    const clipped = trimCarWheelWells(this.data.splice(start), wells, this.far ? null : this);
    addWheelWellWalls(this, wells, rows[0][0]);
    for (const value of clipped) this.data.push(value);
    return wells;
  }

  // Keep the same openings in the floor, seats and door panels. The shell already owns the liners.
  interior(wells, draw) {
    const start = this.data.length;
    draw();
    if (!wells) return;
    for (const value of trimCarWheelWells(this.data.splice(start), wells)) this.data.push(value);
  }

  // Clip a rising strip to each triangle of a curved nose or tail. The lamp surface follows
  // the original bumper all the way round its corners, with a small offset for depth testing.
  endStrips(start) {
    const faces = new Map(sides.map(dir => [dir, []]));
    for (let i = start; i < this.data.length; i += 33) {
      const p = [0, 11, 22].map(j => this.data.slice(i+j, i+j+6));
      const [a, c, d] = p;
      const nx = (c[1]-a[1])*(d[2]-a[2]) - (c[2]-a[2])*(d[1]-a[1]);
      if (Math.abs(nx) > 1e-8) faces.get(Math.sign(nx)).push(p);
    }
    return (dir, side, y0, y1, z, rise, h, colour, part = 0, layer = 1) => {
      const base = p => z + rise * (side * p[1] - y0) / (y1 - y0);
      const planes = [p => side*p[1]-y0, p => y1-side*p[1], p => p[2]-base(p), p => base(p)+h-p[2]];
      for (const face of faces.get(dir)) {
        let poly = face;
        for (const plane of planes) {
          if (poly.every(p => plane(p) < 0)) { poly = []; break; }
          if (poly.some(p => plane(p) < 0)) poly = splitPolygon(poly, plane).inside;
          if (poly.length < 3) break;
        }
        if (poly.length < 3) continue;
        const offset = layer * (this.near ? 0.003 : this.far ? 0.011 : 0.006);
        this.face(poly.map(([x, y, z]) => [x + offset * dir, y, z]), colour, part, poly.map(p => p.slice(3)));
      }
    };
  }

  // Each wheel, rim and hub is attached to the same rolling axle. A dual has one pivot at the pair's centre.
  axle(i, [x, track, r, width], dual = false, spokes = 0) {
    const n = this.near ? 24 : this.far ? 8 : 12;
    for (const s of sides) {
      const y = s * track / 2;
      this.node = [1, 3, 9, 11][i] + (s < 0 ? 1 : 0);
      // The two opaque levels carry corner codes 9..12 for gl.js. The moving near level
      // already uses named parts. Trailing axles share the unmasked code 13.
      if (!this.near) this.wheelPart = i < 2 ? this.node + 8 : 13;
      Object.assign(this.parts[this.node], { pivot: [x, y, r], radius: r });
      for (const offset of dual && !this.far ? [-0.26, 0.26] : [0]) {
        this.wheel(x, y + width * offset, r, r, offset ? width * 0.48 : width, "tyre", 0, { sections: n, beveled: this.near });
      }
      const hub = (d, a = 0, q = 0) => [x + q * Math.cos(a), y + s * (width / 2 + d), r + q * Math.sin(a)];
      this.rod(hub(-0.014), hub(0.003), 0.68 * r, "alloy", 0, n);
      if (this.near) {
        this.rod(hub(0.003), hub(0.007), 0.60 * r, spokes ? "trim" : "steel", 0, 24);
        for (let k = 0; k < spokes; k++) {
          const a = k * Math.PI * 2 / spokes;
          for (const fork of sides) {
            const blade = [hub(0.019, a - 0.19, 0.228 * r), hub(0.019, a + 0.19, 0.228 * r),
              hub(0.014, a + 0.141 * fork + 0.069, 0.63 * r), hub(0.014, a + 0.141 * fork - 0.069, 0.63 * r)];
            this.face(s > 0 ? blade : blade.reverse(), "alloy");
          }
        }
        this.rod(hub(0.007), hub(0.025), 0.25 * r, "alloy", 0, 16);
        this.rod(hub(0.025), hub(0.032), 0.125 * r, "frame", 0, 12);
        for (let j = 0; j < 10; j++) {
          const a = Math.PI * j / 5;
          if (!spokes) this.rod(hub(0.007, a, 0.455 * r), hub(0.010, a, 0.455 * r), 0.096 * r, "black");
          if (!spokes || j % 2) this.rod(hub(0.025, a, 0.19 * r), hub(0.035, a, 0.19 * r), 0.029 * r, "bright");
        }
      }
    }
    this.wheelPart = undefined;
    this.node = 0;
  }
}

function distant(data, size) {
  const out = new Float32Array(data);
  for (let i = 0; i < out.length; i += 11) {
    for (let a = 0; a < 3; a++) {
      out[i + a] /= size[a];
      out[i + 3 + a] *= size[a];
    }
    out.set(materials[Math.round(data[i + 6])].color, i + 6);
  }
  return out;
}

function closeUp(data) {
  const vertices = data.length / 11, index_bytes = vertices <= 65535 ? 2 : 4;
  const index_at = vertices * NEAR_STRIDE;
  const buffer = new ArrayBuffer(index_at + vertices * index_bytes);
  const view = new DataView(buffer);
  const order = index_bytes === 2 ? new Uint16Array(buffer, index_at) : new Uint32Array(buffer, index_at);
  let solid = 0, glass = vertices;
  for (let v = 0; v < vertices; v++) {
    const i = v * 11, at = v * NEAR_STRIDE;
    // Cutting an arch interpolates the two unit normals on an edge. Restore the length before packing.
    const scale = 127 / Math.hypot(data[i + 3], data[i + 4], data[i + 5]);
    for (let a = 0; a < 3; a++) {
      view.setFloat32(at + a * 4, data[i + a], true);
      view.setInt8(at + 12 + a, Math.round(data[i + 3 + a] * scale));
    }
    const node = Math.round(data[i + 7]);
    view.setUint8(at + 24, Math.round(data[i + 6]));
    view.setUint8(at + 25, Math.round(data[i + 10]));
    view.setUint8(at + 26, node);
    const tag = Math.round(data[i + 8]);
    view.setUint8(at + 27, tag & 255);
    view.setUint8(at + 28, tag >>> 8);
    view.setUint8(at + 32, 255);
    if (node === 5) {
      if (v % 3 === 0) glass -= 3;
      order[glass + v % 3] = v;
    } else order[solid++] = v;
  }
  return { buffer, start: 0, near: { vertices, vertex_at: 0, indices: vertices, index_at, index_bytes, glass_indices: vertices - glass } };
}

export function buildVehicle(spec) {
  const { key, kind, size_m, draw, paint, rhd, rightHand } = spec;
  const body = new Body(2);
  draw(body, spec);
  const templates = [1, 0].map(detail => {
    const b = new Body(detail);
    draw(b, spec);
    return distant(b.data, size_m);
  });
  const packed = closeUp(body.data);
  if (spec.detached) {
    // The rider never walks. Both required JMSH clip slots refer to the same seated rest frame.
    const { joints, rest } = spec.rider;
    const at = Math.ceil(packed.buffer.byteLength / 4) * 4;
    const clip = { at, frames: 1, period_s: 1 };
    const buffer = new ArrayBuffer(at + (3 + joints.length * 4) * 4);
    new Uint8Array(buffer).set(new Uint8Array(packed.buffer));
    new Float32Array(buffer, at).set([...rest.pelvis, ...joints.flatMap(() => [0, 0, 0, 1])]);
    Object.assign(packed, { buffer, joints, seatRig: spec.rider, clips: { idle: clip, walk: clip }, clipData: {} });
  }
  return { key, kind, size_m, paint, rhd, rightHand, templates, frames: 1, version: 2, materials, images: [],
    steer: spec.steer, pedals: spec.pedals, saddleEye: spec.saddleEye,
    driverEye: spec.eye, parts: body.parts, ...packed };
}
