import { sweptAnkengFootprints } from "./ankeng-drop-hold.mjs";
import { corridorVehicleFootprint } from "./corridor-world.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { poseAt } from "./route-geometry.mjs";

export const ARTICULATED_TYPE = "articulated_vehicle";
const TRAILER_LENGTH_M = 13;
const TRACTOR_FRONT_FROM_HITCH_M = 3.5;
const TRACTOR_REAR_FROM_HITCH_M = 2.6;
const HITCH_AHEAD_M = 4.75;
const WIDTH_M = 2.55;
const PADDING_M = 0.125;
const TRACTOR_CHORD_HALF_M = 2;
const SAMPLE_M = 0.125;

const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const heading = (from, to) => Math.atan2(to[1] - from[1], to[0] - from[0]);

// Exact no-slip heading update along one straight hitch displacement.
export function advanceTrailerHeading(yaw, hitchYaw, travel, drawbar) {
  const delta = wrap(hitchYaw - yaw);
  return hitchYaw - 2 * Math.atan(Math.tan(delta / 2) * Math.exp(-travel / drawbar));
}

function shifted([x, y, z], yaw, length) {
  return [x + length * Math.cos(yaw), y + length * Math.sin(yaw), z];
}

export function compileArticulatedPath(route, drawbar, step = SAMPLE_M) {
  const point = at => poseAt(route, at + HITCH_AHEAD_M, 0).position_m;
  const hitch = Array.from({ length: Math.ceil(route.length / step) + 1 }, (_, i) => point(i * step));
  const yaw = [heading(hitch[0], hitch[1])];
  const chords = hitch.slice(1).map((point, index) => {
    const from = hitch[index];
    const angle = heading(from, point);
    const distance = Math.hypot(point[0] - from[0], point[1] - from[1]);
    yaw.push(advanceTrailerHeading(yaw[index], angle, distance, drawbar));
    return { angle, distance };
  });
  return s => {
    const i = Math.min(chords.length - 1, Math.max(0, Math.floor(s / step)));
    const portion = Math.min(1, Math.max(0, s / step - i));
    const pivot = hitch[i].map((value, axis) => value + (hitch[i + 1][axis] - value) * portion);
    const tractorYaw = heading(point(s - TRACTOR_CHORD_HALF_M), point(s + TRACTOR_CHORD_HALF_M));
    const trailerYaw = advanceTrailerHeading(yaw[i], chords[i].angle, chords[i].distance * portion, drawbar);
    return [
      { body: "tractor", position_m: shifted(pivot, tractorYaw, (TRACTOR_FRONT_FROM_HITCH_M - TRACTOR_REAR_FROM_HITCH_M) / 2),
        yaw_rad: tractorYaw, length_m: TRACTOR_FRONT_FROM_HITCH_M + TRACTOR_REAR_FROM_HITCH_M, width_m: WIDTH_M },
      { body: "trailer", position_m: shifted(pivot, trailerYaw, -TRAILER_LENGTH_M / 2),
        yaw_rad: trailerYaw, length_m: TRAILER_LENGTH_M, width_m: WIDTH_M },
    ];
  };
}

function boxBetween(a, b) {
  const yawDelta = wrap(b.yaw_rad - a.yaw_rad);
  const yaw = a.yaw_rad + yawDelta / 2;
  const dx = b.position_m[0] - a.position_m[0], dy = b.position_m[1] - a.position_m[1];
  const rotationMargin = Math.hypot(a.length_m, a.width_m) * Math.abs(yawDelta) / 4;
  return footprint({ position_m: a.position_m.map((value, axis) => (value + b.position_m[axis]) / 2),
    yaw_rad: yaw, length_m: a.length_m + Math.abs(dx * Math.cos(yaw) + dy * Math.sin(yaw)) + 2 * (PADDING_M + rotationMargin),
    width_m: a.width_m + Math.abs(-dx * Math.sin(yaw) + dy * Math.cos(yaw)) + 2 * (PADDING_M + rotationMargin) });
}

function sweeps(route, type, end, drawbars, step) {
  const shape = corridorVehicleFootprint(type);
  const poses = type === ARTICULATED_TYPE ? drawbars.filter(drawbar => drawbar !== null)
    .map(drawbar => compileArticulatedPath(route, drawbar, step)) : [];
  const rigid = type !== ARTICULATED_TYPE || drawbars.includes(null);
  const boxes = [];
  for (let index = 0; index * step < end; index++) {
    const from = index * step, to = Math.min(end, (index + 1) * step);
    const swept = rigid ? sweptAnkengFootprints(route, shape, from, to) : [];
    for (const pose of poses) {
      const last = pose(to);
      swept.push(...pose(from).map((body, bodyIndex) => boxBetween(body, last[bodyIndex])));
    }
    for (const body of swept) boxes.push({ from, to, body });
  }
  return boxes;
}

/** Earliest waiting conflict for each successive lower bound on the owner's position. */
export function screenArticulatedEnvelope(waiting, opposing, waitType, opposingType, drawbars, ownerPositions, step = SAMPLE_M) {
  const opposingBoxes = sweeps(opposing, opposingType, opposing.length, drawbars, step);
  const bounds = body => [body.x - body.radius, body.x + body.radius];
  const byX = new Map();
  for (const row of opposingBoxes) {
    const [low, high] = bounds(row.body);
    for (let bin = Math.floor(low / 4); bin <= Math.floor(high / 4); bin++) {
      if (!byX.has(bin)) byX.set(bin, []);
      byX.get(bin).push(row);
    }
  }
  const seam = waiting.transitions[0].entry;
  const end = seam - corridorVehicleFootprint(waitType).length_m / 2;
  const unsafe = [];
  for (const { from, body } of sweeps(waiting, waitType, end, drawbars, step)) {
    const [low, high] = bounds(body);
    let latest = -Infinity;
    for (let bin = Math.floor(low / 4); bin <= Math.floor(high / 4); bin++) {
      const rows = byX.get(bin) ?? [];
      for (let i = rows.length - 1; i >= 0 && rows[i].to > latest; i--) {
        if (footprintsOverlap(body, rows[i].body)) latest = rows[i].to;
      }
    }
    if (Number.isFinite(latest)) unsafe.push({ hold: Math.ceil((end - from) / 0.25) * 0.25, latest });
  }
  let i = 0;
  return ownerPositions.map(position => {
    while (i < unsafe.length && unsafe[i].latest < position) i++;
    return unsafe[i]?.hold ?? 0;
  });
}

export function screenArticulatedHold(waiting, opposing, waitType, opposingType, drawbar, step = SAMPLE_M) {
  return screenArticulatedEnvelope(waiting, opposing, waitType, opposingType, [drawbar], [0], step)[0];
}
