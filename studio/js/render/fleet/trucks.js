// Cab-over tractor dimensions from library/data/sources/heavy.js (hino-tw-700-tractor).
// Original unbranded design. Cab cuts, fittings, coupling and livery are assumptions.
// A 4x2 cab must never replace the independent axle or suspension poses of a physics replay.
import { fittings, windows } from "./cabin.js";
import { sides } from "./geometry.js";

export const frame = (b, start, end, z, track, height) => {
  for (const s of sides) b.block([(end + start) / 2, track * s, z], [end - start, 0.117, height], "frame");
  for (const x of [start + 0.098, end - 0.098]) b.block([x, 0, z], [0.123, track * 2, height - 0.02], "black");
};

// Common cab, positioned from the front bumper, with mirrors and steering on the appropriate side.
export function truckCab(b, spec, rear) {
  const { size_m: [length, width], cabHeight: top, sill, screen, axles } = spec;
  const end = length / 2, half = width / 2, scale = width / 2.49;
  const belt = [sill, rear + 0.01, screen, half - 0.057, 0.159 * scale];
  const header = [top - 0.226, rear + 0.07, screen - 0.13, half - 0.093, 0.148 * scale];
  const base = axles[0][2] * 0.69;
  b.shell([[base, rear, end - 0.04, half - 0.083, 0.18],
    [base + 0.061, rear, end, half - 0.018, 0.16],
    [base + 0.351, rear, end, half - 0.005, 0.154],
    [sill - 0.35, rear, end - 0.097, half, 0.139], belt],
  "paint", { top: !b.near, axles: axles.slice(0, 1), band: i => i === 0 ? "black" : undefined,
    decals: (s, patch, point) => {
      if (b.far) return;
      const [x,, radius] = axles[0], seam = rear + 0.496;
      const lower = Math.abs(seam - x) < radius + 0.093 ? 2 * radius + 0.096 : sill - 0.814;
      patch(seam - 0.0065, seam + 0.0065, lower, sill, "frame");
      b.block(point(rear + 0.637, sill - 0.194, 0.008), [0.182, 0.025, 0.063], "black", 0, 0.011);
      b.block(point(rear + 0.635, sill - 0.183, 0.025), [0.136, 0.015, 0.022], "alloy");
      if (spec.crew) {
        patch(rear + 1.603, rear + 1.619, sill - 0.803, sill, "frame");
        b.block(point(rear + 1.796, sill - 0.194, 0.008), [0.18, 0.025, 0.064], "black");
      }
    } });
  const posts = [[rear + 0.486, rear + 0.466, 0.09]];
  if (spec.crew) posts.push([rear + 1.611, rear + 1.596, 0.104]);
  windows(b, belt, header, posts, { blind: true, rearGlass: false });
  b.shell([header, [top - 0.15, rear + 0.092, screen - 0.143, half - 0.113, 0.166],
    [top - 0.053, rear + 0.142, screen - 0.215, half - 0.143, 0.2],
    [top, rear + 0.197, screen - 0.305, half - 0.23, 0.24]], spec.darkRoof ? "blacktop" : "paint");
  // Stacked intake openings, bright blade and a separate lower bumper grille.
  const panel = (z, w, h, finish, depth) => b.block([end - depth, 0, z], [0.134, w * scale, h], finish, 0, 0.036);
  const intake = (sill + base + 0.365) / 2;
  panel(intake, 1.74, sill - base - 0.457, "black", 0.074);
  panel(base + 0.205, 1.27, 0.192, "trim", 0.057);
  if (!b.far) {
    for (let i = 0; i < 5; i++) {
      const z = base + 0.513 + i * (sill - base - 0.7) / 4;
      const halfSpan = (0.69 + i * 0.031) * scale;
      for (const side of sides) {
        const strip = [[0, -0.016], [halfSpan - 0.072, 0.008], [halfSpan, 0.054]];
        const point = ([y, h], dh) => [end + 0.008 - y * 0.012, side * y, z + h + dh];
        for (let j = 1; j < strip.length; j++) {
          const a = strip[j-1], c = strip[j];
          const blade = [point(a, 0), point(c, 0), point(c, 0.032), point(a, 0.032)];
          b.face(side > 0 ? blade : blade.reverse(), i === 4 ? "bright" : "alloy");
          if (b.near) b.rod(point(a, 0.031), point(c, 0.031), 0.007, "bright");
        }
      }
    }
    b.block([end - 0.046, 0, base + 0.354], [0.12, width - 0.22, 0.029], "black");
    b.block([end + 0.021, 0, base + 0.216], [0.022, 0.38, 0.155], "white");
    b.block([screen - 0.112, 0, top - 0.21], [0.231, width - 0.4, 0.046], "trim");
  }
  for (const s of sides) {
    const x = axles[0][0], radius = axles[0][2], y = s * (half - 0.008);
    const at = (a, r) => [x + Math.cos(a) * r, y, radius + Math.sin(a) * r];
    if (!b.far) {
      for (let j = 0; j < 16; j++) {
        const a = Math.PI * j / 16, c = Math.PI * (j + 1) / 16;
        b.face([at(a, radius + 0.096), at(c, radius + 0.096), at(c, radius + 0.016), at(a, radius + 0.016)], "trim");
      }
      if (spec.crew) b.block([rear + 0.567, s * 0.573, sill + 0.16], [0.265, 0.564, 0.697], "seat", 0, 0.069);
      const step = (end - x - radius - 0.156) / 2;
      for (let i = 0; i < 2; i++) {
        b.block([end - step - 0.123, s * (half - 0.069), base + 0.044 + i * 0.263], [step * 2, 0.176, 0.199], "black", 0, 0.046);
        b.block([end - step - 0.123, s * (half - 0.051), base - 0.04 + i * 0.263], [step * 2, 0.156, 0.041], "alloy");
      }
      b.block([screen - 0.456, y, sill - 0.264], [0.131, 0.031, 0.048], "amber", 4);
      b.block([screen - 0.159, s * (half - 0.322), top - 0.145], [0.079, 0.141, 0.042], "amber");
    }
    const lamp = (offset, z, w, h, m, role, dx) => b.block([end + dx, s * offset * scale, z], [0.044, w * scale, h], m, role, 0.019);
    lamp(0.915, base + 0.224, 0.486, 0.256, "black", 0, -0.022);
    lamp(0.867, base + 0.238, 0.303, 0.118, "lamp", 3, 0.002);
    lamp(1.066, base + 0.233, 0.082, 0.141, "amber", 4, 0.001);
    if (b.near) for (let i = 0; i < 3; i++) lamp(0.766 + 0.108 * i, base + 0.175, 0.094, 0.011, "bright", 0, 0.009);
  }
  fittings(b, spec);
}

function tractor(b, spec) {
  const rear = -spec.size_m[0] / 2;
  truckCab(b, spec, spec.cabRear);
  frame(b, rear + 0.065, 2.58, 0.816, 0.406, 0.281);
  const [front, drive] = spec.axles;
  b.axle(0, front);
  b.axle(1, drive, true);
  b.rod([drive[0], -0.93, drive[2]], [drive[0], 0.93, drive[2]], 0.104, "frame");
  b.block([rear + 0.065, 0, 0.633], [0.125, 2.23, 0.174], "trim");
  for (const s of sides) {
    const y = s * 0.894;
    b.block([rear + 0.014, y, 0.649], [0.056, 0.27, 0.105], "red", 2);
    b.block([rear + 0.019, y + 0.177 * s, 0.649], [0.053, 0.073, 0.105], "amber", 4);
    b.block([-0.29, s * 0.824, 0.641], [1.281, 0.592, 0.61], s > 0 ? "alloy" : "steel", 0, 0.106);
    const curve = (t, y, r) => [drive[0] + r * Math.cos(t), s * y, drive[2] + r * Math.sin(t)];
    const steps = b.far ? 6 : 20;
    for (let i = 0; i < steps; i++) {
      const a = i * Math.PI / steps, c = (i + 1) * Math.PI / steps;
      const r = drive[2] + 0.083;
      const cover = [curve(a, 0.555, r), curve(a, 1.244, r), curve(c, 1.244, r), curve(c, 0.555, r)];
      b.face(s > 0 ? cover.reverse() : cover, "trim");
      if (!b.far) b.face([curve(a, 1.244, r), curve(c, 1.244, r), curve(c, 1.244, r - 0.052), curve(a, 1.244, r - 0.052)], "frame");
    }
    b.block([drive[0] - 0.589, s * 0.91, 0.36], [0.035, 0.64, 0.378], "tyre");
    if (b.far) continue;
    for (const x of [-0.71, 0.113]) b.block([x, s * 0.828, 0.643], [0.069, 0.612, 0.63], "frame");
    b.rod([-0.185, s * 0.894, 0.935], [-0.185, s * 0.894, 1.011], 0.071, "black");
    b.block([spec.intake + 0.058, s * 0.896, 1.89], [0.116, 0.27, 1.745], "trim", 0, 0.063);
    for (let i = 0; i < 6; i++) b.block([spec.intake, s * 0.896, 2.46 + i * 0.041], [0.032, 0.228, 0.021], "black");
  }
  // Paired jaws leave the throat open towards the rear of the frame.
  b.block([spec.hitch[0], 0, 1.001], [0.821, 0.997, 0.148], "steel");
  for (const side of sides) {
    const jaw = [[-2.093, 0.217], [-1.646, 0.049], [-1.185, 0.049], [-1.33, 0.37], [-1.786, 0.448], [-2.093, 0.405]];
    b.loft([1.075, spec.hitch[1]].map(z => (side < 0 ? [...jaw].reverse() : jaw).map(([x, y]) => [x, y * side, z])), "frame");
  }
}

// Standard 16.5 m visual combination. A high-sided freight trailer is an additional shape alongside the private reefer.
// Position of kingpin and bogie and side-guard geometry are assumptions, not trailer dynamics.
function trailer(b, spec) {
  const [length, width, height] = spec.size_m, half = width / 2, end = length / 2;
  const bottom = spec.floor + 0.056;
  b.block([0, 0, (height + bottom) / 2], [length - 0.04, width - 0.034, height - bottom], "cargo", 0, 0.043);
  b.block([0, 0, spec.floor + 0.028], [length, width, 0.056], "steel");
  frame(b, -6.655, 2.917, 1.10, 0.461, 0.271);
  const [pin, tip, radius] = spec.hitch;
  b.rod([pin, 0, tip], [pin, 0, spec.floor + 0.016], radius, "steel");
  b.block([-6.528, 0, 0.445], [0.135, 2.329, 0.139], "alloy");
  b.block([-6.653, 0, 0.922], [0.27, 2.335, 0.251], "frame");
  for (const s of sides) {
    b.block([-6.785, s * 0.818, 0.924], [0.044, 0.366, 0.116], "red", 2);
    b.block([-6.784, s * 1.068, 0.924], [0.045, 0.099, 0.116], "amber", 4);
    for (const x of [-1.838, 2.961]) b.block([x, s * 1.073, 0.907], [0.128, 0.079, 0.728], "frame");
    for (const z of [0.614, 0.912]) b.block([0.39, s * 1.129, z], [5.67, 0.067, 0.129], "alloy");
    for (const x of [-6.712, 6.712]) b.block([x, s * half, 2.445], [0.15, 0.021, 2.294], "alloy");
    b.block([0, s * half, height - 0.068], [length, 0.011, 0.127], "bright");
    b.block([0, s * half, 1.398], [length, 0.012, 0.152], "navy");
    if (b.far) continue;
    for (let j = -9; j <= 9; j++) {
      b.block([j * 0.686, s * (half - 0.012), 2.467], [0.039, 0.04, 1.962], "alloy");
      b.block([j * 0.686, s * (half + 0.009), 1.347], [0.229, 0.012, 0.028], j % 2 ? "red" : "white");
    }
    for (const x of [-6.514, -2.376, 2.845, 6.514]) b.block([x, s * (half + 0.015), 1.264], [0.11, 0.035, 0.051], "amber");
    b.block([-6.79, s * 0.613, 2.409], [0.023, 1.186, 2.213], "alloy");
    b.block([-6.809, s * 0.613, 2.409], [0.021, 1.119, 2.135], "cargo");
    for (const y of [0.207, 0.905]) {
      b.rod([-6.851, s * y, 1.399], [-6.851, s * y, 3.443], 0.027, "steel");
      b.block([-6.873, s * (y + 0.111), 1.802], [0.048, 0.259, 0.047], "frame");
      for (const z of [1.53, 2.314, 3.31]) b.block([-6.848, s * y, z], [0.067, 0.12, 0.073], "alloy");
    }
    b.block([-6.591, s * 0.911, 0.401], [0.041, 0.591, 0.503], "tyre");
    b.block([3.021, s * 0.897, 0.941], [0.162, 0.192, 0.642], "steel");
    b.block([3.021, s * 0.897, 0.614], [0.274, 0.269, 0.042], "frame");
  }
  spec.axles.forEach((axle, i) => b.axle(i, axle));
}

export const trucks = [
  { key: "studio_tractor", kind: "vehicle", draws: ["tractor"], size_m: [5.755, 2.49, 3.025],
    hitch: [-1.61, 1.185], intake: 0.519, cabRear: 0.596, cabHeight: 3.025, sill: 1.875, screen: 2.746, axles: [[1.4675, 2.03, 0.53775, 0.315], [-1.8325, 1.82, 0.52175, 0.623]],
    eye: [1.616, 0.635, 2.414], cockpit: { door: [2.616, 1.409, 2.256, 0.212, 0.451], cluster: [2.437, 0.635, 2.075, 0.293, 0.102], plain: true },
    draw: tractor, rhd: true, paint: "#e1e7eb" },
  { key: "studio_trailer", kind: "vehicle", draws: ["trailer"], size_m: [13.6, 2.5, 3.6],
    hitch: [6.7 - 1.61 * 6 / 5.755, 1.126, 0.043], floor: 1.185 * 6 / 5.755,
    axles: [-3.22, -4.51, -5.8].map(x => [x, 2.04, 0.478, 0.385]), draw: trailer },
];
