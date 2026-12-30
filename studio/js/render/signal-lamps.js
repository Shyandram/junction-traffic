// Signal display rules from 道路交通標誌標線號誌設置規則 (K0040014, 2026-03-11),
// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040014&flno=<article>:
//   §199: signal housings and visors are dark green (深綠色). The regulation names the colour only; the hex value is a
//         rendering choice: photographs show from a bright green (new) to nearly black (old).
//   §231 ¶1(5): the pedestrian clearance interval shows a flashing green walking figure before red.
//   §233 ¶1(3): flashing is 50-60 flashes per minute with equal on and off time; 60 per minute (1 s period) is used,
//         the same period as the vehicle flashing states in renderer.js.
import { MATERIAL } from "./geometry.js";

export const SIGNAL_HOUSING_COLOR = "#1a5a3a";

export const VEHICLE_LAMPS = {
  positions: [["red", 5.35], ["yellow", 4.95], ["green", 4.55]], depth: 0.272, radius: 0.139,
};
// Lamps of a head as [lamp, lateral offset to the driver's left, height].
export const VERTICAL_FACE = { ...VEHICLE_LAMPS, lamps: VEHICLE_LAMPS.positions.map(([lamp, height]) => [lamp, 0, height]) };
// Taiwan: a horizontal face on a mast arm. §203 allows horizontal or vertical faces and fixes the horizontal order from the driver's
// left as red, yellow, (left arrow,) green; Taiwanese scenes use the horizontal one at the user's request. §200: lens diameter
// 20, 25 or 30 cm. §220 ¶1(1)2: the bottom of an arm-mounted housing is 4.6-5.6 m above the road.
const FACE_HEIGHT = 5.15;
export const HORIZONTAL_FACE = {
  depth: 0.202, radius: 0.15, height: FACE_HEIGHT, housing: [0.24, 1.24, 0.44],
  // Each lamp has a round visor all the way round, cut back below. Taiwan's rules give no length: 10 in as New Jersey's
  // specification for 12 in heads (EBTS-1) has it, cut back to 0.45 of that below [假設].
  hood: [0.17, 0.254, 0.45],
  lamps: [["red", 0.39, FACE_HEIGHT], ["yellow", 0, FACE_HEIGHT], ["green", -0.39, FACE_HEIGHT]],
};
export const PEDESTRIAN_LAMPS = {
  positions: [["red", 2.9], ["green", 2.62]], depth: 0.166, radius: 0.099,
};
export const RAIL_LAMPS = { offsets: [-0.16, 0.16], height: 2.45, depth: 0.251, radius: 0.10 };

// The lit arrow of an arrow lamp ([left, up] as parts of the lens radius), pointing the way it lets go.
const ARROW_PARTS = [[[-0.16, -0.75], [0.16, -0.75], [0.16, 0.15], [-0.16, 0.15]], [[-0.55, 0.05], [0, 0.8], [0.55, 0.05]]];
const ARROW_TURN = { through: ([u, v]) => [u, v], left: ([u, v]) => [v, -u], right: ([u, v]) => [-v, u] };
export function addArrowLamp(mesh, at, { depth, radius }, lateral, height, arrow, paint) {
  for (const part of ARROW_PARTS) {
    const [a, b, c, d] = part.map(ARROW_TURN[arrow]).map(([u, v]) => at(-depth - 0.015, lateral + u * radius, height + v * radius));
    if (d) mesh.quad(a, b, c, d, paint);
    else mesh.triangle(a, b, c, paint);
  }
}

// Local x points away from approaching traffic and local y points to its left.
export function equipmentFrame([x, y, z], yaw) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return (forward, left, up) => [x + forward * c - left * s, y + forward * s + left * c, z + up];
}

// A slightly domed lens. A lit one carries its own plane, in metres from its middle, where a shaded face has its normal, for the
// LED points that the shader shows near by (gl.js ledPoints).
const LENS_SIDES = 32, LENS_RISE_M = 0.01, LENS_TILT = 0.35;
export const LENS_MARK = 64;
export function addSignalLens(mesh, at, { depth, radius }, lateral, height, paint) {
  const lit = paint[3] > 1.5, material = mesh.material, base = at(0, 0, 0), middle = at(-depth - LENS_RISE_M, lateral, height);
  const turned = (forward, left, up) => at(forward, left, up).map((v, i) => v - base[i]);
  const rim = Array.from({ length: LENS_SIDES }, (_, k) => {
    const u = Math.cos(2 * Math.PI * k / LENS_SIDES), v = Math.sin(2 * Math.PI * k / LENS_SIDES), r = radius * 0.97;
    return { at: at(-depth, lateral + u * r, height + v * r), n: lit ? [u * r, v * r, LENS_MARK] : turned(-Math.sqrt(1 - LENS_TILT ** 2), u * LENS_TILT, v * LENS_TILT) };
  });
  mesh.material = lit ? 0 : MATERIAL.metal + 0.5;   // the unlit one is glass over a mirror: it shines like metal
  for (let k = 0; k < LENS_SIDES; k++) {
    const a = rim[k], b = rim[(k + 1) % LENS_SIDES];
    mesh.vertex(middle, lit ? [0, 0, LENS_MARK] : turned(-1, 0, 0), paint);
    mesh.vertex(b.at, b.n, paint);
    mesh.vertex(a.at, a.n, paint);
  }
  mesh.material = material;
}

const STANDING = [
  [[0, 0.034], [0, -0.019]], [[-0.032, -0.013], [-0.022, 0.024], [0.022, 0.024], [0.032, -0.013]],
  [[-0.015, -0.061], [-0.011, -0.015], [0.011, -0.015], [0.015, -0.061]],
];
const WALKING = [
  [[0.016, 0.037], [-0.007, -0.015], [0.024, -0.032], [0.044, -0.056]],
  [[0.042, 0.007], [0.016, 0.031], [-0.014, 0.017], [-0.036, 0.002]],
  [[-0.007, -0.015], [-0.023, -0.045], [-0.042, -0.057]],
];

// US §4I.02: an upraised hand (a solid palm, four fingers, thumb) in place of the standing figure.
const PALM = [[-0.0325, -0.01], [0.0315, -0.01], [0.0345, -0.035], [0.024, -0.0585], [-0.021, -0.0585], [-0.0325, -0.04]];
const HAND = [
  [[-0.026, -0.012], [-0.026, 0.045]], [[-0.009, -0.012], [-0.009, 0.062]], [[0.008, -0.012], [0.008, 0.062]], [[0.025, -0.012], [0.025, 0.048]], [[0.028, -0.04], [0.056, 0.002]],
];

export function addPedestrianFigure(mesh, at, lamp, height, paint, symbol = "man") {
  const depth = -PEDESTRIAN_LAMPS.depth - 0.012;
  const walking = lamp === "green", hand = !walking && symbol === "hand";
  // US symbols are at least 6 in = 152 mm high (§4I.02 ¶7).
  const scale = symbol === "hand" ? (hand ? 1.35 : 1.2) : 1, point = ([u, v]) => at(depth, u * scale, height + v * scale);
  if (!hand) mesh.limb(point([walking ? 0.023 : 0, 0.059]), at(depth - 0.002, (walking ? 0.023 : 0) * scale, height + 0.059 * scale), 0.014 * scale, paint, 0.014 * scale, 10);
  if (hand) for (let i = 2; i < PALM.length; i++) mesh.triangle(point(PALM[0]), point(PALM[i - 1]), point(PALM[i]), paint);
  for (const path of hand ? HAND : walking ? WALKING : STANDING) {
    for (let i = 1; i < path.length; i++) {
      const [u0, v0] = path[i - 1], [u1, v1] = path[i];
      const s = 0.0065 / Math.hypot(u1 - u0, v1 - v0);   // stroke half width, scaled with the figure by point()
      const du = -(v1 - v0) * s, dv = (u1 - u0) * s;
      mesh.quad(point([u0 + du, v0 + dv]), point([u1 + du, v1 + dv]), point([u1 - du, v1 - dv]), point([u0 - du, v0 - dv]), paint);
    }
  }
}

// US §4I.04: whole seconds left of the change interval, from the interval's end tick the core publishes with each walk group. null when the
// viewer is not told (no interval: hand only) and outside the change interval, where the display stays dark.
export function countdownSeconds(signal, timeNs, stepNs) {
  if (signal?.state !== "yellow" || !Number.isFinite(signal.until_tick) || !(stepNs > 0) || !Number.isFinite(timeNs)) return null;
  const left = Math.ceil((signal.until_tick * stepNs - timeNs) / 1e9 - 1e-6);
  return left > 0 && left < 100 ? left : null;
}

// Where the countdown box sits beside the head (to the viewer's left) and its digits: seven segments, 0.17 m high (at least 6 in).
export const COUNTDOWN = { lateral: 0.37, height: 2.9, box: [0.29, 0.36, 0.3], depth: 0.158, high: 0.17, wide: 0.085 };
const SEGMENTS = ["abcdef", "bc", "abged", "abgcd", "fgbc", "afgcd", "afgedc", "abc", "abcdefg", "abcdfg"];
export function addCountdown(mesh, at, number, paint) {
  const { lateral, height, depth, high, wide } = COUNTDOWN, t = 0.018, text = String(number);
  // u runs to the driver's left, so the first digit has the larger u.
  for (const [i, digit] of [...text].entries()) {
    const centre = lateral + ((text.length - 1) / 2 - i) * (wide + 0.035);
    const bar = (u0, u1, v0, v1) => mesh.quad(at(-depth, centre + u0, height + v0), at(-depth, centre + u1, height + v0), at(-depth, centre + u1, height + v1), at(-depth, centre + u0, height + v1), paint);
    const x = wide / 2, y = high / 2;
    const shapes = { a: [-x, x, y - t, y], g: [-x, x, -t / 2, t / 2], d: [-x, x, -y, t - y], f: [x - t, x, 0, y], b: [-x, t - x, 0, y], e: [x - t, x, -y, 0], c: [-x, t - x, -y, 0] };
    for (const segment of SEGMENTS[digit]) bar(...shapes[segment]);
  }
}

// The vehicle lamps lit for a signal state. "red_yellow" (GB §6.1.1: red and amber together, still stop) lights both.
export const vehicleLamps = state => state === "permissive_green" ? ["green"] : state === "red_yellow" ? ["red", "yellow"] : [state];

// The vehicle lamps lit on one face. An arrow under a round-lamp face (roundGroupId, Japan) stays dark while that face shows green.
export function litLamps(head, stateOf) {
  if (head.roundGroupId && vehicleLamps(stateOf(head.roundGroupId)).includes("green")) return [];
  return vehicleLamps(stateOf(head.groupId));
}

// Lamps of a pedestrian head for a walk group state. The sandbox engine's walk groups use "yellow" for the clearance
// interval (no new starts), which §231 displays as flashing green; GB blacks the head out (table 11-1) and the US flashes the hand (§4I.02
// ¶8, 50-60 a minute) beside a countdown.
export function pedestrianLamps(state, timeNs, clearance = "flash-green") {
  if (state === "yellow") {
    const on = clearance !== "blackout" && (timeNs / 1e9) % 1 < 0.5;
    return { red: clearance === "flash-red" && on, green: clearance === "flash-green" && on };
  }
  return { red: state === "red", green: state === "green" };
}

// Each lit lamp of a vehicle face as a point just in front of its lens, facing the traffic that reads it. §200 asks that a lamp be seen
// clearly at 400 m; on screen a 30 cm lens at 80 m is two or three pixels and fades into its case, so the renderer keeps a lit one at
// least a few pixels across (gl.js SIGNAL_VS).
export function lampPoints({ base, yaw, face }, lit) {
  const at = equipmentFrame(base, yaw), normal = [-Math.cos(yaw), -Math.sin(yaw), 0];
  return face.lamps.filter(([lamp]) => lit.includes(lamp))
    .map(([lamp, lateral, height]) => ({ lamp, position: at(-face.depth - 0.05, lateral, height), normal, diameter: 2 * face.radius }));
}
