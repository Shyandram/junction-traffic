// What the driver sees of their own vehicle that the meshes do not carry: mirror glass with what is behind in it, and a speed
// on the instrument cluster. Pure geometry and rules; cockpit-gl.js draws them.
//
// Places are in model metres (x forward, y left, z up), for a mesh with the driver on the left; they were read off each mesh
// (cockpit.test.mjs fails if a rebuilt mesh has nothing there any more). `centre` is the middle of the glass or panel face.

import { cityMirrors } from "./city-mirrors.js";
import { cabOf } from "./fleet/catalogue.js";
import { speedNumber, speedUnit } from "../units.js";
import { SEDAN_BACKING } from "./cockpit-backing.js";

// [assumption] the field each mirror shows, across: driver's side, passenger's side (a convex glass, so wider), inside. Chosen by
// eye, not taken from a mirror regulation's text (UN R46, FMVSS 111).
const NEAR_SIDE_DEG = 20, FAR_SIDE_DEG = 32, INSIDE_DEG = 22;
const MOTO_DEG = 32;       // [assumption] a motorcycle's two mirrors, both convex
const INSERT_SETBACK = 0.4;  // fraction of mirror width, see cockpitOf
const TOE_RAD = 0.11;    // [assumption] door mirrors look out from the flank by this much
const DOWN_RAD = 0.03;   // [assumption] and a little down

// aimFrom: driverHead's horizontal coordinates in metres to the nearest millimetre.
// Use an unsigned lateral distance so the same seat position works on either side.
// door: [x, y, z, width, height] of the left mirror; `right` where the two differ. inside: the same, with a housing of its own.
const PLACES = {
  car_sedan: { door: [0.68, 0.915, 1.035, 0.15, 0.11], inside: [0.575, 0.005, 1.255, 0.21, 0.055, 0], cluster: [0.645, 0.355, 0.918, 0.32, 0.17] },
  car_crossover: { door: [0.44, 0.958, 1.115, 0.2, 0.145], inside: [0.47, 0.07, 1.42, 0.19, 0.062, 0.06] },
  van_nv200: { door: [0.8, 0.925, 1.255, 0.11, 0.22] },
  truck_canter: { door: [2.376, 0.89, 1.415, 0.09, 0.28], right: [2.265, -0.975, 1.42, 0.12, 0.28], cluster: [2.155, 0.406, 1.345, 0.2, 0.1], plain: true },
  truck_isuzu: { aimFrom: [4.533, 0.551], door: [4.838, 1.462, 2.225, 0.18, 0.35] },
  chassis_isuzu: { aimFrom: [3.534, 0.552], door: [3.838, 1.462, 2.225, 0.18, 0.35] },
  cab_jp: { door: [1.591, 0.848, 1.179, 0.106, 0.084] },
  // Lower edge at 1.39 m to clear the passenger door sill as seen from the right seat.
  ambulance_gb: { aimFrom: [1.300, 0.348], door: [1.692, 1.248, 1.52, 0.14, 0.26] },
  ambulance_us_body: { aimFrom: [0.970, 0.431], door: [1.43, 1.31, 1.315, 0.12, 0.259], right: [1.41, -1.347, 1.329, 0.12, 0.259] },
  tractor_daf: { door: [2.36, 1.4, 2.4, 0.22, 0.5] },
  bus_coach: { door: [5.86, 1.45, 2.3, 0.16, 0.34] },
  // Motorcycles, seen from the saddle. `cant`: the mirror head's lean, its outer end up. `dial`: [..., tilt from upright to flat].
  // cvt, e_scooter and heavy_naked from the generators (native/scene/gen), scooter_* read off the mesh.
  cvt_1: scooter(), cvt_2: scooter(), cvt_3: scooter(), cvt_4: scooter(), e_scooter: scooter(),
  heavy_naked: { moto: true, door: [0.398, 0.321, 1.175, 0.098, 0.05], cluster: [0.435, 0, 1.041, 0.115, 0.058, 1.3] },
  scooter_1: { moto: true, door: [0.268, 0.3, 1.127, 0.12, 0.074], cluster: [0.375, 0, 1.032, 0.09, 0.052, 1.3] },
  scooter_2: { moto: true, door: [0.268, 0.3, 1.127, 0.12, 0.074], cluster: [0.375, 0, 1.032, 0.09, 0.052, 1.3] },
};
function scooter() { return { moto: true, cant: 0.42, door: [0.292, 0.308, 1.2, 0.106, 0.064], cluster: [0.3, 0, 1.127, 0.1, 0.062, 1.45] }; }

const made = new Map();

// The mirrors and cluster of a mesh (`key` may carry the ":rhd" of a mesh whose sides are swapped); null for a mesh without.
// `rightHand`: the driver sits on the right.
export function cockpitOf(key, rightHand) {
  const name = key.replace(/:(rhd|saddle)$/, ""), place = PLACES[name] ?? cabOf(name) ?? cityMirrors(name);
  if (!place) return null;
  const at = `${name}:${rightHand ? 1 : 0}`;
  if (made.has(at)) return made.get(at);
  const flip = rightHand && !place.moto ? -1 : 1;
  const glass = (side, [x, y, z, width, height], across_deg) => ({ side, centre: [x, y, z], width, height, across_deg });
  const [x, y, z, width, height] = place.door;
  const driver = rightHand ? "right" : "left";
  const field = side => (place.moto ? MOTO_DEG : side === driver ? NEAR_SIDE_DEG : FAR_SIDE_DEG);
  // A swapped asymmetric cab carries its wider housing and its glass to the opposite door.
  const reflect = ([x, y, z, w, h]) => [x, -y, z, w, h];
  const other = place.right ?? [x, -y, z, width, height];
  const [left, right] = flip < 0 ? [reflect(other), reflect(place.door)] : [place.door, other];
  const mirrors = [glass("left", left, field("left")), glass("right", right, field("right"))];
  // A flat rear-facing pane is almost edge-on from these cabs. Set the normal
  // halfway between the sight line to the driver and the direction of mirrorView.
  // Only the insert turns. Set it back by 40% of its width [assumption] so the
  // inboard edge of its 1.12-wide rim stays clear of the original housing.
  if (place.aimFrom) for (const mirror of mirrors) {
    const [ex, ey] = place.aimFrom;
    mirror.centre[0] -= INSERT_SETBACK * mirror.width;
    const [x, y] = mirror.centre;
    mirror.yaw = 0.5 * (Math.atan2(y - ey*flip, x - ex) - Math.sign(y)*TOE_RAD);
  }
  if (place.cant) { mirrors[0].roll = place.cant; mirrors[1].roll = -place.cant; }
  // The inside mirror is aimed at the middle of the rear window (its sixth value, radians down), as a driver sets it; its
  // field is narrow, close to what a flat glass that size shows from the seat, so the seats and shelf stay at its edge.
  if (place.inside) { const [ix, iy, iz, w, h, down] = place.inside; mirrors.push({ ...glass("inside", [ix, iy * flip, iz, w, h], INSIDE_DEG), down }); }
  for (const mirror of mirrors) {
    mirror.rim = mirrorRim(mirror);
    mirror.glass = quadCorners(mirror.centre, mirror.width, mirror.height, false, 0, mirror.roll, mirror.yaw);
  }
  let cluster = null;
  if (place.cluster) { const [cx, cy, cz, w, h, tilt = 0] = place.cluster; cluster = { centre: [cx, cy * flip, cz], width: w, height: h, tilt, plain: place.moto === true || place.plain === true }; }
  const backing = name === "car_sedan" ? SEDAN_BACKING.map(([bx, by, bz, size]) => [bx, by * flip, bz, size]) : [];
  const cockpit = { mirrors, cluster, backing, steers: place.moto === true };
  made.set(at, cockpit);
  return cockpit;
}

// The camera that sees what a mirror shows, in model metres: behind the glass, looking back through it, the glass itself as its
// near plane. Its picture is put on the glass unturned (mirrorUV), which to the driver, who faces the other way, is mirrored.
export function mirrorView(mirror) {
  const out = mirror.side === "left" ? 1 : mirror.side === "right" ? -1 : 0;
  const near = mirror.width / 2 / Math.tan(mirror.across_deg * Math.PI / 360);
  // The eye straight ahead of the glass, so that the near plane passes through its middle.
  const eye = [mirror.centre[0] + near, mirror.centre[1], mirror.centre[2]];
  const target = [eye[0] - 10, eye[1] + Math.tan(TOE_RAD * out) * 10, eye[2] - Math.tan(mirror.down ?? DOWN_RAD) * 10];
  return { eye, target, near, aspect: mirror.width / mirror.height, fovY: 2 * Math.atan(mirror.height / 2 / near) };
}

// The two triangles of a quad facing back, as [x, y, z, u, v]: v upward, u toward the vehicle's left (a mirror's picture) or,
// for writing, toward its right, where a driver's line of text ends. `tilt` leans its top away (pi/2: flat, facing up), `roll`
// raises its left end. Positive yaw turns the back-facing normal towards the vehicle's right.
export function quadCorners([x, y, z], width, height, writing = false, tilt = 0, roll = 0, yaw = 0) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const corner = (across, v) => {
    const a = (across - 0.5) * width, b = (v - 0.5) * height;
    const u = b * Math.sin(tilt), w = a * Math.cos(roll) - b * Math.sin(roll) * Math.cos(tilt);
    return [x + c*u - s*w, y + s*u + c*w,
      z + a * Math.sin(roll) + b * Math.cos(roll) * Math.cos(tilt), writing ? 1 - across : across, v];
  };
  return [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 0), corner(1, 1), corner(0, 1)];
}

// Place a dark bezel 4 mm behind the glass. Where the pane turns away from a
// fixed housing, connect its edge to that shell. The edge follows the same
// sixth-power rounded rectangle as the fragment shader, u^6 + v^6 = 1.
function mirrorRim({ centre: [x,y,z], width, height, roll, yaw = 0 }) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const centre = [x + 0.004*c, y + 0.004*s, z];
  const w = 1.12*width, h = 1.2*height;
  const points = quadCorners(centre, w, h, false, 0, roll, yaw);
  if (!yaw) return points;

  const edge = [], rear = [];
  for (let i = 0; i < 24; i++) {
    const angle = i*Math.PI/12;
    const u = Math.cbrt(Math.cos(angle)), v = Math.cbrt(Math.sin(angle));
    // The side faces use the centre UV so corner clipping affects only the flat bezel.
    edge.push([centre[0] - s*u*w/2, centre[1] + c*u*w/2, z + v*h/2, 0.5, 0.5]);
    // [assumption] taper into the casing, 3 cm forward of its original glass.
    rear.push([x + INSERT_SETBACK*width + 0.03, y + u*width*0.45, z + v*height/2, 0.5, 0.5]);
  }
  for (let i = 0; i < edge.length; i++) {
    const j = (i+1) % edge.length;
    points.push(edge[i], edge[j], rear[j], edge[i], rear[j], rear[i]);
  }
  return points;
}

// Texture place of a point the mirror camera sees at `ndc`: u = 1 goes on the glass corner toward the vehicle's left.
export const mirrorUV = ([x, y]) => [(x + 1) / 2, (y + 1) / 2];

// Whether pictures are put in the mirrors at all: from the seat, with a graphics card that is keeping up.
export const reflects = ({ mode, software, quality }) => mode === "ego" && !software && quality !== "fast";
// Where the automatic quality has had to lower the picture, a mirror is redrawn every SLOW frames: blanked, as they were, a
// whole load could show flat glass (the frames after loading are the slow ones). [assumption] every fourth.
const SLOW = 4;

// Which mirror to redraw in this frame (an index), taking them in turn; null when none is to be. `visible(mirror)`: it is in view.
export function mirrorTurn(state, mirrors, { visible, ...at }) {
  if (!reflects(at)) return null;
  if (at.quality === "auto" && at.scale < 0.85) {
    state.wait = ((state.wait ?? -1) + 1) % SLOW;
    if (state.wait) return null;
  } else state.wait = undefined;
  for (let step = 0; step < mirrors.length; step++) {
    const i = (state.next + step) % mirrors.length;
    if (!visible(mirrors[i])) continue;
    state.next = (i + 1) % mirrors.length;
    return i;
  }
  return null;
}

export const softwareDrawing = name => /swiftshader|llvmpipe|softpipe|software/i.test(name);

export function speedReading(speed_mps, country) {
  return { value: speedNumber(Math.abs(speed_mps), country), unit: speedUnit(country) };
}

// The camera and the overlay must land on the same surface as mesh2Vertex. A collision
// may have changed the box centre and all three dimensions. Take the actual instance
// packed by Renderer.writeInstance, so that a native envelope and a dent never stack.
export function cabinFrame(size, data, i = 0) {
  const j = i * 16;
  const body = { position_m: [data[j], data[j+1], data[j+2]], yaw_rad: data[j+3],
    pitch_rad: data[j+7], roll_rad: data[j+12] };
  const scale = size.map((v, k) => data[j+4+k] / v);
  const packed = data[j+15] & 65535;
  if (!packed) return { body, scale: scale[0], local: p => p.map((n, k) => n * scale[k]) };
  // Match the four 5 cm channels and smoothstep in AGENT_VS (gl.js). Only the
  // lens and dial vertices need this projection. Detached-wheel bits are separate.
  const hl = data[j+4] * 0.5, hw = data[j+5] * 0.5;
  const smooth = x => {
    const t = Math.min(1, Math.max(0, x));
    return t*t*(3 - 2*t);
  };
  const dent = (shift, edge, front) => {
    const depth = ((packed >> shift) & 15) * 0.05;
    const range = front ? depth*1.7 + 0.3 : depth*1.5 + 0.25;
    return depth * (1 - smooth(edge / range));
  };
  const local = p => {
    const [x,y,z] = p.map((n,k) => n * scale[k]);
    const centre = 1 - 0.55 * smooth(Math.abs(x) / Math.max(hl, 0.1));
    return [x + dent(4, hl+x, true) - dent(0, hl-x, true),
      y + centre * (dent(12, y+hw, false) - dent(8, hw-y, false)), z];
  };
  return { body, scale:scale[0], local };
}

// Where a point of the vehicle (metres of the drawn body) is in the world: roll, then pitch (nose up), then heading (gl.js).
export function vehiclePoint(body, [ahead, left, up]) {
  const roll = body.roll_rad ?? 0, tilt = body.pitch_rad ?? 0, heading = body.yaw_rad ?? 0;
  const side = Math.cos(roll) * left - Math.sin(roll) * up;
  const rolled = Math.sin(roll) * left + Math.cos(roll) * up;
  const along = Math.cos(tilt) * ahead - Math.sin(tilt) * rolled;
  return [body.position_m[0] + Math.cos(heading) * along - Math.sin(heading) * side,
    body.position_m[1] + Math.sin(heading) * along + Math.cos(heading) * side,
    body.position_m[2] + Math.sin(tilt) * ahead + Math.cos(tilt) * rolled];
}

// The column-major matrix of `place`, which turns and moves model places without bending them.
export function bodyMatrix(place) {
  const origin = place([0, 0, 0]);
  const columns = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].flatMap(axis => [...place(axis).map((v, k) => v - origin[k]), 0]);
  return [...columns, ...origin, 1];
}

// A point of a part that turns with a motorcycle's bar, turned about the steering axis `steer` { at, axis } by `angle`.
export function steered(steer, angle, point) {
  if (!steer || !angle) return point;
  const { at, axis: k } = steer, p = point.map((v, i) => v - at[i]), c = Math.cos(angle), s = Math.sin(angle);
  const along = (k[0] * p[0] + k[1] * p[1] + k[2] * p[2]) * (1 - c);
  const cross = [k[1] * p[2] - k[2] * p[1], k[2] * p[0] - k[0] * p[2], k[0] * p[1] - k[1] * p[0]];
  return p.map((v, i) => at[i] + v * c + cross[i] * s + k[i] * along);
}
