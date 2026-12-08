// Parts whose state follows the local crush (structure.js): sensor mount, lamps, radiator, powertrain, fuel
// system, doors, and per corner the suspension / rim and the wheel. Ids match faults.js (wheel-front-left, …)
// so tyre faults, crash damage and detachment of the same wheel stay one record.
//
// Thresholds are assumed engineering values (crush in metres at the part's position), not a calibration:
//   - a bumper-mounted radar sits behind ~2–5 cm of fascia and foam;
//   - lamp housings break at a few centimetres;
//   - the radiator sits ~10–15 cm behind the bumper beam, the engine block ~30–40 cm;
//   - a wheel is reached by side crush at its position, or by front/rear crush deeper than the overhang minus
//     ~0.4 m (small-overlap crashes push the wheel back);
//   - suspension / rim damage starts at ~8 cm and the wheel is torn off at ~25 cm of crush at the wheel.

import { nativeCore } from "./native-core.js";
import { crushNear, packCrushProfiles } from "./structure.js";

const TYRE_CLEARANCE_M = 0.4;
export const SUSPENSION_IMPAIRED_M = 0.08;
export const SUSPENSION_FAILED_M = 0.18;
export const WHEEL_DETACH_M = 0.25;

const nativeAssessComponents = nativeCore?.assessStructuralComponents;
const nativeSplitWheel = nativeCore?.splitDetachedWheel;
if (nativeCore && (typeof nativeAssessComponents !== "function" || typeof nativeSplitWheel !== "function")) {
  throw new Error("Junction core lacks native structural component assessment or wheel splitting");
}

// Same part order as native/core/components.cpp, followed by wheel rows in wheelPositions order.
const NATIVE_PARTS = [
  ["radar-front", "sensor"],
  ["lamp-front-left", "lamp"], ["lamp-rear-left", "lamp"],
  ["lamp-front-right", "lamp"], ["lamp-rear-right", "lamp"],
  ["radiator", "radiator"], ["powertrain", "powertrain"], ["fuel-system", "fuel_system"],
  ["door-front-left", "door"], ["door-rear-left", "door"],
  ["door-front-right", "door"], ["door-rear-right", "door"],
];
const CORNER_STRIDE = 3;
const componentPacket = nativeAssessComponents ? new Float64Array(NATIVE_PARTS.length + 4 * CORNER_STRIDE) : null;
const wheelSplitPacket = nativeSplitWheel ? new Float64Array(14) : null;

const ramp = (crush, start, end) => crush <= start ? 1 : crush >= end ? 0 : 1 - (crush - start) / (end - start);
const round3 = value => Math.round(value * 1000) / 1000;

function stateOf(remaining) {
  return remaining >= 0.999 ? "intact" : remaining <= 0.05 ? "failed" : "impaired";
}

// Wheel positions in the body frame for four-wheelers (two-wheelers: on the centreline).
export function wheelPositions(spec) {
  const y = spec.lean ? 0 : spec.track / 2;
  const wheels = spec.lean ? { front: [spec.a, 0], rear: [-spec.b, 0] }
    : { "front-left": [spec.a, y], "front-right": [spec.a, -y], "rear-left": [-spec.b, y], "rear-right": [-spec.b, -y] };
  return wheels;
}

// Crush reaching a wheel: side crush at its position, or front/rear crush beyond the overhang at its corner.
export function wheelCrush(structure, spec, id, [x, y]) {
  const side = y > 0 ? "left" : y < 0 ? "right" : null;
  let crush = side ? crushNear(structure, side, x, 0.3) : 0;
  const end = x > 0 ? "front" : "rear";
  const overhang = structure.length / 2 - Math.abs(x);
  const pushed = crushNear(structure, end, y, 0.3) - Math.max(0, overhang - TYRE_CLEARANCE_M);
  return Math.max(crush, pushed, 0);
}

// Structural part records (only parts that are no longer intact) and the corner state per wheel.
export function decodeStructuralComponents(spec, values) {
  const components = [], corners = {};
  const add = (id, kind, remaining) => {
    if (remaining < 0.999) components.push({ id, kind, state: stateOf(remaining),
      remaining_function: round3(Math.max(0, remaining)), sources: ["collision"] });
  };
  NATIVE_PARTS.forEach(([id, kind], i) => add(id, kind, values[i]));
  Object.keys(wheelPositions(spec)).forEach((id, i) => {
    const row = NATIVE_PARTS.length + i * CORNER_STRIDE;
    const crush = values[row], suspension = values[row + 1];
    corners[id] = { crush, suspension, detach: values[row + 2] === 1 };
    add(`suspension-${id}`, "suspension", suspension);
  });
  return { components, corners };
}

export function structuralComponents(structure, spec) {
  if (!structure) return { components: [], corners: {} };
  const L = structure.length, W = structure.width;
  const parts = [];
  const add = (id, kind, remaining) => {
    if (remaining < 0.999) parts.push({ id, kind, state: stateOf(remaining), remaining_function: round3(Math.max(0, remaining)), sources: ["collision"] });
  };
  if (nativeAssessComponents) {
    nativeAssessComponents(packCrushProfiles(structure), componentPacket, L, W, spec.a, spec.b,
      spec.lean ? 0 : spec.track, Number(Boolean(spec.lean)));
    return decodeStructuralComponents(spec, componentPacket);
  }
  const frontCentre = crushNear(structure, "front", 0, 0.3);
  const rearCentre = crushNear(structure, "rear", 0, 0.3);
  add("radar-front", "sensor", ramp(frontCentre, 0.02, 0.05));
  for (const [side, y] of [["left", W / 2 - 0.3], ["right", -(W / 2 - 0.3)]]) {
    add(`lamp-front-${side}`, "lamp", ramp(crushNear(structure, "front", y, 0.2), 0.01, 0.03));
    add(`lamp-rear-${side}`, "lamp", ramp(crushNear(structure, "rear", y, 0.2), 0.01, 0.03));
  }
  if (!spec.lean) {
    add("radiator", "radiator", ramp(frontCentre, 0.08, 0.15));
    add("powertrain", "powertrain", ramp(frontCentre, 0.2, 0.4));
    add("fuel-system", "fuel_system", ramp(rearCentre, 0.3, 0.5));
    for (const side of ["left", "right"]) {
      add(`door-front-${side}`, "door", ramp(crushNear(structure, side, L * 0.07, 0.4), 0.05, 0.15));
      add(`door-rear-${side}`, "door", ramp(crushNear(structure, side, -L * 0.13, 0.4), 0.05, 0.15));
    }
  }
  const corners = {};
  for (const [id, position] of Object.entries(wheelPositions(spec))) {
    const crush = wheelCrush(structure, spec, id, position);
    const suspension = ramp(crush, SUSPENSION_IMPAIRED_M, SUSPENSION_FAILED_M);
    corners[id] = { crush, suspension, detach: crush >= WHEEL_DETACH_M };
    add(`suspension-${id}`, "suspension", suspension);
  }
  return { components: parts, corners };
}

// Split a wheel of `mass` (kg), `diameter` and `tyreWidth` (m) off a planar rigid body
// `{x, y, yaw, vx, vy, r}` with `spec.mass` / `spec.inertia` (about the reference point = centre of mass).
// No force acts at the separation, so both pieces keep the yaw rate and the velocity field of the rigid body:
// the wheel leaves with its hub velocity, the rest with the velocity of its own centre of mass, which lies
// `mass / (M − mass)` of the wheel offset on the other side of the old one. Mass, linear and angular momentum
// and kinetic energy are conserved exactly with the rest at that centre. The vehicle keeps its old reference
// point (the shift, ~1–2 cm for a car, is ignored in its pose), so angular momentum computed with the rest at
// the old point differs by `mass · offset × velocity` terms of that size; `rest_centre` gives the exact point.
export function splitWheel(body, spec, wheel, [mass, diameter, tyreWidth]) {
  const [lx, ly] = wheelPositions(spec)[wheel];
  const c = Math.cos(body.yaw), s = Math.sin(body.yaw);
  if (nativeSplitWheel) {
    wheelSplitPacket.set([body.x, body.y, body.vx, body.vy, body.r, c, s, lx, ly,
      spec.mass, spec.inertia, mass, diameter, tyreWidth]);
    nativeSplitWheel(wheelSplitPacket);
    const [restMass, restInertia, restVx, restVy, restX, restY, x, y, vx, vy, inertia] = wheelSplitPacket;
    return { vehicle: { mass: restMass, inertia: restInertia, vx: restVx, vy: restVy, r: body.r, rest_centre: [restX, restY] },
      wheel: { x, y, yaw: body.yaw, vx, vy, r: body.r, mass, inertia } };
  }
  const ox = lx * c - ly * s, oy = lx * s + ly * c;
  const x = body.x + ox, y = body.y + oy;
  const vwx = body.vx - body.r * oy, vwy = body.vy + body.r * ox;
  const M = spec.mass, I = spec.inertia;
  const wheelInertia = mass * (3 * (diameter / 2) ** 2 + tyreWidth ** 2) / 12; // about the vertical axis
  const rest = M - mass;
  const k = mass / rest; // rest centre = old centre − k · wheel offset
  const dx = -k * ox, dy = -k * oy;
  const vx = body.vx - body.r * dy, vy = body.vy + body.r * dx;
  // Parallel axis: I = I_rest + rest·|d|² + I_wheel + mass·|offset|².
  const restInertia = I - wheelInertia - mass * (ox * ox + oy * oy) - rest * (dx * dx + dy * dy);
  return { vehicle: { mass: rest, inertia: restInertia, vx, vy, r: body.r, rest_centre: [body.x + dx, body.y + dy] },
    wheel: { x, y, yaw: body.yaw, vx: vwx, vy: vwy, r: body.r, mass, inertia: wheelInertia } };
}

// Per-wheel dynamics effect of corner damage: a bent suspension / rim misaligns the wheel (toe) and loses
// cornering stiffness; a detached wheel gives no tyre force and the corner drags on the ground.
// Toe sign: a struck left wheel is pushed in at the front edge, i.e. toed in (a negative steer-sense angle on the
// left, positive on the right).
export function cornerEffects(corners, detached) {
  const out = {};
  for (const [id, corner] of Object.entries(corners)) {
    const loss = 1 - corner.suspension;
    if (!loss && !detached.has(id)) continue;
    const side = id.endsWith("left") ? 1 : id.endsWith("right") ? -1 : 0;
    out[id] = { toe: -side * 0.035 * loss, corneringScale: 1 - 0.4 * loss, detached: detached.has(id) };
  }
  return out;
}
