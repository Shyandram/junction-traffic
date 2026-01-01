// Pedestrian impact kinematics: a five-point, four-segment human (shank, thigh, trunk with arms, head) solved
// with position-based dynamics against a moving vehicle silhouette and the road. Motion is planar in the vehicle's
// travel plane with the lateral component carried ballistically, which covers the wrap and forward-projection
// trajectories of a struck pedestrian (bumper → bonnet → windscreen → flight → ground slide). It is not a
// validated injury model: joint resistance is a relaxed-muscle approximation and the vehicle is kinematic.
//
// Anthropometry follows Winter's segment fractions for a 50th percentile adult (1.75 m, 75 kg); the vehicle
// fronts are generic silhouettes with bumper, bonnet leading edge and windscreen heights in the ranges used by
// pedestrian-protection test procedures. Values are engineering approximations; calibrate per study.

import { G } from "./weather.js";
import { nativeCore } from "./native-core.js";

const POINTS = ["foot", "knee", "hip", "neck", "head"];
// Fractions of standing height for the joint heights and of body mass for the lumped point masses. The head point
// is the head centre, one head radius below the vertex, so a standing body is exactly `height_m` tall; it carries
// most of the head-and-neck mass (Winter: 8.1 % of body mass), the neck point the shoulders and upper trunk.
const HEIGHT_FRACTIONS = { foot: 0.03, knee: 0.285, hip: 0.53, neck: 0.845, head: 1 - 0.095 / 1.75 };
const MASS_FRACTIONS = { foot: 0.061, knee: 0.161, hip: 0.399, neck: 0.314, head: 0.065 };
const RADIUS = { foot: 0.055, knee: 0.065, hip: 0.14, neck: 0.12, head: 0.095 };
export const SEGMENTS = [
  { name: "shank", from: "foot", to: "knee", radius: 0.055 },
  { name: "thigh", from: "knee", to: "hip", radius: 0.08 },
  { name: "trunk", from: "hip", to: "neck", radius: 0.16 },
  { name: "head", from: "neck", to: "head", radius: 0.095 },
];
// Largest bend (radians) between consecutive segments. A pedestrian struck side-on is loaded in the frontal plane,
// where the knee (valgus/varus) and hip (ab/adduction) resist strongly, so the legs stay nearly straight; facing
// toward or away from the vehicle the knee and hip flex freely. Directional (hyperextension) limits are not
// modelled, so "front" and "back" give the same result.
const JOINT_LIMITS = {
  side: { knee: 0.3, hip: 0.8, neck: 0.9 },
  front: { knee: 2.2, hip: 1.9, neck: 1.1 },
  back: { knee: 2.2, hip: 1.9, neck: 1.1 },
};
const JOINTS = [["knee", "foot", "hip"], ["hip", "knee", "neck"], ["neck", "hip", "head"]];

// Vehicle side silhouettes in metres: x rearward-negative from the foremost point, z up from the road. The polygon
// runs from the front bottom over the top to the rear. Bumper top, bonnet leading edge (BLE) and windscreen base
// heights: car 0.52/0.74/0.93 m, SUV 0.62/0.98/1.12 m, van 0.65/1.05/1.25 m; truck and bus fronts are flat.
export const FRONT_PROFILES = {
  car: [[-0.06, 0.16], [0, 0.32], [0, 0.52], [-0.12, 0.74], [-1.05, 0.93], [-1.85, 1.38], [-3.2, 1.42], [-4.4, 1.0], [-4.45, 0.18]],
  suv: [[-0.06, 0.22], [0, 0.4], [0, 0.62], [-0.08, 0.98], [-1.0, 1.12], [-1.7, 1.62], [-3.6, 1.68], [-4.7, 1.62], [-4.75, 0.24]],
  van: [[-0.04, 0.22], [0, 0.42], [0, 0.65], [-0.1, 1.05], [-0.6, 1.25], [-1.25, 1.95], [-4.9, 2.0], [-5.0, 0.25]],
  truck: [[0, 0.35], [0, 2.55], [-0.25, 2.95], [-2.3, 2.95], [-2.3, 1.35], [-9.0, 1.35], [-9.0, 0.35]],
  bus: [[0, 0.3], [0, 2.85], [-0.2, 3.05], [-12.0, 3.05], [-12.0, 0.3]],
};
const PROFILE_FOR_TYPE = { car: "car", taxi: "car", suv: "suv", van: "van", truck: "truck", heavy_vehicle: "truck", bus: "bus",
  tram: "bus", emergency: "van" };
export const profileForType = type => FRONT_PROFILES[PROFILE_FOR_TYPE[type] ?? "car"];
// Overall widths (m) when the caller does not give `width_m`.
const WIDTHS = { car: 1.8, suv: 1.9, van: 2.0, truck: 2.5, bus: 2.55 };

// Friction coefficients: clothed body sliding on asphalt (reconstruction literature quotes 0.45–0.8, Searle used
// 0.66) and on painted metal or glass.
const MU_GROUND = 0.6, MU_VEHICLE = 0.3;
const SUBSTEP = 0.0005, ITERATIONS = 4, PROBES = 4;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len2 = (x, z) => Math.hypot(x, z);

// Closest point on the silhouette boundary to (x, z), its outward normal, and whether (x, z) is inside.
function silhouette(polygon, x, z) {
  let inside = false, best = Infinity, bestPoint, bestNormal, edge = -1;
  // Edge j runs from polygon[j] to polygon[i].
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [ax, az] = polygon[j], [bx, bz] = polygon[i];
    if ((az > z) !== (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) inside = !inside;
    const ex = bx - ax, ez = bz - az, length = ex * ex + ez * ez;
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / length));
    const px = ax + ex * t, pz = az + ez * t, distance = len2(x - px, z - pz);
    if (distance < best) { best = distance; bestPoint = [px, pz]; edge = j; }
  }
  // Outward direction: from the boundary to an outside point, from an inside point to the boundary; on the
  // boundary itself, the outward normal of the nearest edge (the polygon runs counter-clockwise in x-z).
  const outward = inside ? [bestPoint[0] - x, bestPoint[1] - z] : [x - bestPoint[0], z - bestPoint[1]], ol = len2(...outward);
  if (ol > 1e-9) bestNormal = [outward[0] / ol, outward[1] / ol];
  else {
    const [ax, az] = polygon[edge], [bx, bz] = polygon[(edge + 1) % polygon.length], el = len2(bx - ax, bz - az);
    bestNormal = [(bz - az) / el, -(bx - ax) / el];
  }
  return { inside, distance: best, point: bestPoint, normal: bestNormal, edge };
}

function surfaceName(profile, x, z) {
  // Flat fronts (truck, bus): the first edge is the whole front face.
  if (profile[1][1] - profile[0][1] > 1.5) return x > -0.3 ? "front" : "roof";
  const bonnetEnd = profile[4][0], windscreenTop = profile[5][0];
  if (z < profile[2][1] + 0.02 && x > -0.2) return "bumper";
  if (x > bonnetEnd - 0.02) return z < profile[3][1] + 0.05 && x > -0.25 ? "bonnet_leading_edge" : "bonnet";
  if (x > windscreenTop) return "windscreen";
  return "roof";
}

// `vehicle`: { type?, profile?, width_m?, position_m [x,y] of the foremost point (centre of the front) at t = 0,
//   heading_rad, speed_mps, brake_mps2 (deceleration once braking), brake_delay_s (from first contact) }.
// `pedestrian`: { position_m [x,y] (feet), velocity_mps [vx,vy], height_m, mass_kg, facing: side|front|back }.
// `miss` is true when the front passes the pedestrian without touching (offset beyond the vehicle's half-width).
class JavaScriptPedestrianImpact {
  constructor({ vehicle, pedestrian = {}, ground_mu = MU_GROUND, vehicle_mu = MU_VEHICLE, ground_z = 0 }) {
    if (!(Number.isFinite(vehicle?.speed_mps) && vehicle.speed_mps >= 0) || !Array.isArray(vehicle.position_m)) {
      throw new Error("PedestrianImpact: vehicle needs position_m and a non-negative speed_mps");
    }
    if (pedestrian.facing !== undefined && !JOINT_LIMITS[pedestrian.facing]) {
      throw new Error(`PedestrianImpact: facing must be ${Object.keys(JOINT_LIMITS).join("|")}`);
    }
    this.profile = vehicle.profile ?? profileForType(vehicle.type);
    this.halfWidth = (vehicle.width_m ?? WIDTHS[PROFILE_FOR_TYPE[vehicle.type] ?? "car"]) / 2;
    this.heading = vehicle.heading_rad ?? 0;
    this.cos = Math.cos(this.heading);
    this.sin = Math.sin(this.heading);
    this.vehicleStart = [...vehicle.position_m];
    this.vehicleSpeed0 = vehicle.speed_mps;
    this.brake = vehicle.brake_mps2 ?? 7;
    this.brakeDelay = vehicle.brake_delay_s ?? 0;
    this.groundMu = ground_mu;
    this.vehicleMu = vehicle_mu;
    this.groundZ = ground_z;
    const height = pedestrian.height_m ?? 1.75, mass = pedestrian.mass_kg ?? 75;
    this.height = height;
    this.mass = mass;
    this.limits = JOINT_LIMITS[pedestrian.facing ?? "side"];
    const origin = pedestrian.position_m ?? [0, 0];
    const walk = pedestrian.velocity_mps ?? [0, 0];
    this.radius = POINTS.map(name => RADIUS[name] * height / 1.75);
    this.inverseMass = POINTS.map(name => 1 / (MASS_FRACTIONS[name] * mass));
    this.position = POINTS.map(name => [origin[0], origin[1], ground_z + HEIGHT_FRACTIONS[name] * height]);
    this.position[0][2] = ground_z + this.radius[0];
    this.previous = this.position.map((point, i) => [point[0] - walk[0] * SUBSTEP, point[1] - walk[1] * SUBSTEP, point[2]]);
    this.rest = SEGMENTS.map(({ from, to }) => {
      const a = this.position[POINTS.indexOf(from)], b = this.position[POINTS.indexOf(to)];
      return Math.hypot(...sub(b, a));
    });
    this.time = 0;
    this.contactTime = null;
    this.contacts = [];
    this.touched = new Set();
    this.peakSpeed = 0;
    this.lastStep = SUBSTEP;
    this.restTime = 0;
    this.state = "moving";
    this.probeList = this.#probes();
    this.miss = false;
    // Before the vehicle reaches the pedestrian the solve is trivial; skip straight to the first touch.
    this.#advanceToContact(walk);
    // Simulation clock requested by step()/stepTo(); the solver advances only in whole substeps behind it, so the
    // result does not depend on how the caller chunks time.
    this.clock = this.time;
  }

  vehicleAt(t) {
    const braking = this.contactTime === null ? 0 : Math.max(0, t - this.contactTime - this.brakeDelay);
    const stop = this.vehicleSpeed0 / Math.max(1e-6, this.brake);
    const brakeTime = Math.min(braking, stop);
    const distance = this.vehicleSpeed0 * (t - braking) + this.vehicleSpeed0 * brakeTime - this.brake * brakeTime * brakeTime / 2;
    const speed = braking >= stop ? 0 : this.vehicleSpeed0 - this.brake * brakeTime;
    return { x: this.vehicleStart[0] + this.cos * distance, y: this.vehicleStart[1] + this.sin * distance, speed };
  }

  // Vehicle-frame coordinates (forward from the foremost point, height, lateral to the left) of a world point.
  local(point, vehicle) {
    const dx = point[0] - vehicle.x, dy = point[1] - vehicle.y;
    return [dx * this.cos + dy * this.sin, point[2] - this.groundZ, -dx * this.sin + dy * this.cos];
  }

  #advanceToContact(walk) {
    // Closing speed along the heading; jump to 2 cm before the bumper face meets the nearest point.
    const start = this.vehicleAt(0);
    const ahead = this.position.map((point, i) => this.local(point, start)[0] - this.radius[i]);
    const gap = Math.min(...ahead);
    const closing = this.vehicleSpeed0 - (walk[0] * this.cos + walk[1] * this.sin);
    const lateralWalk = -walk[0] * this.sin + walk[1] * this.cos;
    const t = gap > 0.02 ? (closing > 0 ? (gap - 0.02) / closing : Infinity) : 0;
    // A body that is still beside the vehicle's footprint when the front reaches it is not struck.
    this.miss = !Number.isFinite(t) || this.position.every((point, i) =>
      Math.abs(this.local(point, start)[2] + lateralWalk * (t + 0.05)) > this.halfWidth + this.radius[i]);
    if (t > 0 && Number.isFinite(t) && !this.miss) {
      this.time = t;
      for (let i = 0; i < POINTS.length; i++) {
        this.position[i][0] += walk[0] * t; this.position[i][1] += walk[1] * t;
        this.previous[i][0] += walk[0] * t; this.previous[i][1] += walk[1] * t;
      }
    }
    this.startTime = this.time;
  }

  step(dt) {
    return this.stepTo(this.clock + dt);
  }

  // Advance to absolute solver time `t` (fixed substeps; up to one substep may remain for the next call).
  stepTo(t) {
    this.clock = Math.max(this.clock, t);
    while (this.state === "moving" && this.time + SUBSTEP <= this.clock + 1e-9) this.#substep(SUBSTEP);
    if (this.state === "settled") this.time = this.clock;
    return this.pose();
  }

  run(until = 6) {
    while (this.state === "moving" && this.time < until) this.#substep(SUBSTEP);
    this.clock = Math.max(this.clock, this.time);
    return this.pose();
  }

  #substep(h) {
    const position = this.position, previous = this.previous;
    const before = position.map(point => [...point]);
    this.bendBefore = this.#bends(before);
    for (let i = 0; i < position.length; i++) {
      const p = position[i], q = previous[i];
      // Time-corrected Verlet: p − q spans the previous substep.
      const prev = this.lastStep;
      const v = [(p[0] - q[0]) / prev, (p[1] - q[1]) / prev, (p[2] - q[2]) / prev];
      // Light air and tissue damping keeps the relaxed chain from ringing.
      const damp = 1 - 0.02 * h;
      p[0] += v[0] * h * damp; p[1] += v[1] * h * damp; p[2] += (v[2] * damp - G * h) * h;
    }
    this.time += h;
    this.lastStepNow = h;
    const vehicle = this.vehicleAt(this.time);
    const vehicleBefore = this.vehicleAt(this.time - h);
    const vehicleMove = [vehicle.x - vehicleBefore.x, vehicle.y - vehicleBefore.y];
    for (let iteration = 0; iteration < ITERATIONS; iteration++) {
      this.#segments();
      this.#joints();
      // Contacts are logged when first detected (normally the first pass, before any correction), so the
      // closing speed is the approach speed and the first-contact time is not delayed by the solve.
      this.#vehicle(vehicle, vehicleBefore, vehicleMove, before, true);
      this.#ground(before, true);
    }
    // Numerical safeguard: no body point moves faster than twice the impact speed plus 5 m/s (head and limb
    // speeds in wrap trajectories stay below about 1.5× the vehicle speed).
    const cap = (2 * this.vehicleSpeed0 + 5) * h;
    for (let i = 0; i < position.length; i++) {
      const d = sub(position[i], before[i]), distance = Math.hypot(...d);
      if (distance > cap) for (let axis = 0; axis < 3; axis++) position[i][axis] = before[i][axis] + d[axis] * cap / distance;
    }
    this.previous = before;
    this.lastStep = h;
    // Settle once every point is slow and the body lies on the road clear of the vehicle, or rests on a stopped one.
    const speed = Math.max(...position.map((p, i) => Math.hypot(...sub(p, before[i])) / h));
    const grounded = position.every((p, i) => p[2] - this.groundZ < this.radius[i] + 0.25);
    const ahead = Math.min(...position.map((p, i) => {
      const [x, , lateral] = this.local(p, vehicle);
      return Math.abs(lateral) > this.halfWidth + this.radius[i] ? Infinity : x - this.radius[i];
    }));
    if (this.contactTime !== null) {
      const total = this.inverseMass.reduce((sum, w) => sum + 1 / w, 0);
      const com = [0, 1].map(axis => position.reduce((sum, p, i) => sum + (p[axis] - before[i][axis]) / this.inverseMass[i], 0) / total / h);
      this.peakSpeed = Math.max(this.peakSpeed, Math.hypot(...com));
    }
    this.restTime = speed < 0.05 && (vehicle.speed === 0 || grounded && ahead > 0.3) ? this.restTime + h : 0;
    if (this.restTime > 0.3) {
      this.state = "settled";
      this.previous = position.map(point => [...point]);
    }
  }

  #segments() {
    SEGMENTS.forEach(({ from, to }, k) => {
      const i = POINTS.indexOf(from), j = POINTS.indexOf(to);
      const a = this.position[i], b = this.position[j], d = sub(b, a), length = Math.hypot(...d);
      if (length < 1e-9) return;
      const wi = this.inverseMass[i], wj = this.inverseMass[j], c = (length - this.rest[k]) / length / (wi + wj);
      for (let axis = 0; axis < 3; axis++) { a[axis] += d[axis] * c * wi; b[axis] -= d[axis] * c * wj; }
    });
  }

  // Joint ranges as momentum-conserving cone constraints: the bend between consecutive segments (in 3D, so the
  // limit does not depend on how the body lies relative to the travel plane) is projected back into the range
  // using the angle gradients of all three points, so the correction exerts no net force or torque.
  #joints() {
    for (const [joint, lower, upper] of JOINTS) {
      const limit = this.limits[joint];
      const ia = POINTS.indexOf(lower), ib = POINTS.indexOf(joint), ic = POINTS.indexOf(upper);
      const a = this.position[ia], b = this.position[ib], c = this.position[ic];
      const u = sub(b, a), w = sub(c, b), lu = Math.hypot(...u), lw = Math.hypot(...w);
      if (lu < 1e-6 || lw < 1e-6) continue;
      const bend = this.#bend(u, w);
      let excess = bend - limit;
      if (excess <= 0) continue;
      // Remove the bending into the limit made this substep in full and bleed older violation out slowly, so
      // the limit never fights the road hard enough to pump energy into the body.
      excess = Math.min(excess, Math.max(0, bend - this.bendBefore[joint]) + 0.0002);
      const cos = Math.cos(bend), sin = Math.max(1e-6, Math.sin(bend));
      const uh = u.map(x => x / lu), wh = w.map(x => x / lw);
      const gw = uh.map((x, k) => -(x - cos * wh[k]) / (lw * sin)), gu = wh.map((x, k) => -(x - cos * uh[k]) / (lu * sin));
      const grad = [gu.map(x => -x), gu.map((x, k) => x - gw[k]), gw];
      const weights = [this.inverseMass[ia], this.inverseMass[ib], this.inverseMass[ic]];
      const denominator = grad.reduce((sum, g, k) => sum + weights[k] * (g[0] ** 2 + g[1] ** 2 + g[2] ** 2), 0);
      if (denominator < 1e-12) continue;
      const lambda = excess / denominator;
      [a, b, c].forEach((point, k) => { for (let axis = 0; axis < 3; axis++) point[axis] -= weights[k] * grad[k][axis] * lambda; });
    }
  }

  #bend(u, w) {
    const cross = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    return Math.atan2(Math.hypot(...cross), u[0] * w[0] + u[1] * w[1] + u[2] * w[2]);
  }

  #bends(points) {
    return Object.fromEntries(JOINTS.map(([joint, lower, upper]) => {
      const a = points[POINTS.indexOf(lower)], b = points[POINTS.indexOf(joint)], c = points[POINTS.indexOf(upper)];
      return [joint, this.#bend(sub(b, a), sub(c, b))];
    }));
  }
  #plane(vector) {
    return [vector[0] * this.cos + vector[1] * this.sin, vector[2]];
  }
  #probes() {
    const probes = [];
    SEGMENTS.forEach(({ from, to, radius }) => {
      const i = POINTS.indexOf(from), j = POINTS.indexOf(to);
      for (let k = 0; k <= PROBES; k++) {
        if (k === 0 && from !== "foot") continue;
        const t = k / PROBES;
        probes.push({ i, j, t, segment: from, radius: radius * this.height / 1.75, part: k === PROBES ? to : from === "foot" && k === 0 ? "foot" : SEGMENTS.find(s => s.from === from).name });
      }
    });
    return probes;
  }

  #applyProbe(probe, delta) {
    const { i, j, t } = probe, a = this.position[i], b = this.position[j];
    const wi = this.inverseMass[i] * (1 - t), wj = this.inverseMass[j] * t;
    const norm = (1 - t) * wi + t * wj;
    if (norm <= 0) return;
    for (let axis = 0; axis < 3; axis++) {
      a[axis] += delta[axis] * wi / norm;
      b[axis] += delta[axis] * wj / norm;
    }
  }

  #point(probe, from = this.position) {
    const a = from[probe.i], b = from[probe.j];
    return [a[0] + (b[0] - a[0]) * probe.t, a[1] + (b[1] - a[1]) * probe.t, a[2] + (b[2] - a[2]) * probe.t];
  }

  // One correction per segment and pass, from its deepest probe: applying every probe of a segment in turn
  // over-rotates it against a flat face and launches it faster than the vehicle (a spurious restitution).
  #vehicle(vehicle, vehicleBefore, move, before, record) {
    const deepest = new Map();
    for (const probe of this.probeList) {
      const p = this.#point(probe), [x, z, lateral] = this.local(p, vehicle);
      if (x < this.profile.at(-1)[0] - 0.5 || x > 0.5 || z > 4 || Math.abs(lateral) > this.halfWidth + probe.radius) continue;
      const hit = silhouette(this.profile, x, z);
      let depth = hit.inside ? hit.distance + probe.radius : probe.radius - hit.distance;
      if (depth <= 0) continue;
      let [nx, nz] = hit.normal, normal = null, surface = null;
      const q = this.#point(probe, before), [qx, qz, qlat] = this.local(q, vehicleBefore);
      if (Math.abs(qlat) > this.halfWidth + probe.radius) {
        // Came in over the side of the vehicle: push it back out sideways (the side faces are vertical).
        const side = Math.sign(lateral) || 1;
        depth = this.halfWidth + probe.radius - Math.abs(lateral);
        normal = [-this.sin * side, this.cos * side, 0];
        surface = "side";
      } else if (hit.inside) {
        // A probe that crossed the boundary this substep is pushed back out through the face it entered by,
        // not through whichever face happens to be nearest now (which tunnels through thin bonnet sections).
        const entry = silhouette(this.profile, qx, qz);
        if (!entry.inside) {
          const polygon = this.profile, [ax, az] = polygon[entry.edge], [bx, bz] = polygon[(entry.edge + 1) % polygon.length];
          const el = len2(bx - ax, bz - az), ex = (bz - az) / el, ez = -(bx - ax) / el;
          const signed = (x - ax) * ex + (z - az) * ez;
          if (signed < probe.radius) { nx = ex; nz = ez; depth = probe.radius - signed; }
        }
      }
      if (!normal) {
        // The underbody never presses a limb into the road (that fights the ground constraint); a limb caught
        // below the vehicle is swept forward with it instead. Run-over is not modelled.
        if (nz < -0.2) { nx = 1; nz = 0; }
        normal = [nx * this.cos, nx * this.sin, nz];
      }
      if (depth <= 0) continue;
      // Tangential slip relative to the moving vehicle this substep, limited by Coulomb friction.
      const slip = [p[0] - q[0] - move[0], p[1] - q[1] - move[1], p[2] - q[2]];
      const along = slip[0] * normal[0] + slip[1] * normal[1] + slip[2] * normal[2];
      // Remove the approach made this substep in full; older overlap is bled out slowly so that a limb wedged
      // between the vehicle and the road is never launched by position correction.
      depth = Math.min(depth, Math.max(0, -along) + 0.00002);
      const tangent = [slip[0] - normal[0] * along, slip[1] - normal[1] * along, slip[2] - normal[2] * along];
      const tl = Math.hypot(...tangent), limit = this.vehicleMu * depth;
      const scale = tl > 1e-12 ? Math.min(1, limit / tl) : 0;
      const delta = [normal[0] * depth - tangent[0] * scale, normal[1] * depth - tangent[1] * scale, normal[2] * depth - tangent[2] * scale];
      if (!(deepest.get(probe.segment)?.depth >= depth)) deepest.set(probe.segment, { probe, delta, depth });
      if (record) this.#record(probe, surface ?? surfaceName(this.profile, hit.point[0], hit.point[1]), vehicle, normal, p, q);
    }
    for (const { probe, delta } of deepest.values()) this.#applyProbe(probe, delta);
  }

  #ground(before, record) {
    for (const probe of this.probeList) {
      const p = this.#point(probe), depth = this.groundZ + probe.radius - p[2];
      if (depth <= 0) continue;
      const q = this.#point(probe, before);
      const slip = [p[0] - q[0], p[1] - q[1]], sl = Math.hypot(...slip), limit = this.groundMu * Math.min(depth, Math.max(0, q[2] - p[2]) + 0.0001);
      const scale = sl > 1e-12 ? Math.min(1, limit / sl) : 0;
      this.#applyProbe(probe, [-slip[0] * scale, -slip[1] * scale, depth]);
      if (record && this.contactTime !== null) this.#record(probe, "ground", null, [0, 0, 1], p, q);
    }
  }

  #record(probe, surface, vehicle, normal, p, q) {
    const key = `${probe.part}:${surface}`;
    if (vehicle && this.contactTime === null) this.contactTime = this.time;
    if (this.touched.has(key)) return;
    this.touched.add(key);
    const h = this.lastStepNow;
    const relative = vehicle ? [(p[0] - q[0]) / h - vehicle.speed * this.cos, (p[1] - q[1]) / h - vehicle.speed * this.sin, (p[2] - q[2]) / h]
      : [(p[0] - q[0]) / h, (p[1] - q[1]) / h, (p[2] - q[2]) / h];
    const closing = Math.abs(relative[0] * normal[0] + relative[1] * normal[1] + relative[2] * normal[2]);
    const contact = { part: probe.part, surface, time_s: this.time, position_m: p.map(v => +v.toFixed(4)),
      closing_speed_mps: +closing.toFixed(3) };
    if (vehicle) {
      // Wrap-around distance: ground-level path over the silhouette from the road to the contact point.
      contact.wrap_around_distance_m = +this.#wrap(this.local(p, vehicle)).toFixed(3);
    }
    this.contacts.push(contact);
  }

  #wrap([x, z]) {
    let total = 0, best = Infinity, along = 0;
    const profile = this.profile;
    // Ground-to-bumper-bottom vertical run, then along the silhouette.
    total = profile[0][1];
    for (let i = 0; i + 1 < profile.length; i++) {
      const [ax, az] = profile[i], [bx, bz] = profile[i + 1];
      const ex = bx - ax, ez = bz - az, length = len2(ex, ez);
      const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (length * length)));
      const distance = len2(x - ax - ex * t, z - az - ez * t);
      if (distance < best) { best = distance; along = total + length * t; }
      total += length;
    }
    return along;
  }

  get points() {
    return Object.fromEntries(POINTS.map((name, i) => [name, [...this.position[i]]]));
  }

  // Rigid summary for consumers that accept one pose per pedestrian (core `physics.pedestrians`, range sensors):
  // feet-plane position under the centre of mass, the vehicle heading as yaw, zero pitch/roll, and body bounds
  // in that frame (min z = 0 at the lowest body surface).
  pose() {
    return pedestrianImpactPose(this);
  }

  // Throw distance: travel of the centre of mass along the heading from first contact to rest.
  summary() {
    const pose = this.pose(), first = this.contacts.find(contact => contact.surface !== "ground");
    const head = this.contacts.find(contact => contact.part === "head" && contact.surface !== "ground");
    const vehicle = this.vehicleAt(this.time);
    return {
      state: this.state,
      first_contact_s: this.contactTime,
      head_contact: head ? { surface: head.surface, time_after_contact_s: +(head.time_s - this.contactTime).toFixed(3),
        wrap_around_distance_m: head.wrap_around_distance_m, closing_speed_mps: head.closing_speed_mps } : null,
      peak_speed_mps: +this.peakSpeed.toFixed(3),
      contacts: this.contacts,
      rest_position_m: pose.position_m,
      vehicle_front_m: [+vehicle.x.toFixed(3), +vehicle.y.toFixed(3)],
    };
  }
}

// The addon and fallback share the protocol pose projection and rounding.
export function pedestrianImpactPose(model) {
  const mass = model.inverseMass.map(w => 1 / w), total = mass.reduce((a, b) => a + b, 0);
  const com = [0, 1, 2].map(axis => model.position.reduce((sum, p, i) => sum + p[axis] * mass[i], 0) / total);
  const settled = model.state === "settled";
  const velocity = settled ? [0, 0, 0] : [0, 1, 2].map(axis =>
    model.position.reduce((sum, p, i) => sum + (p[axis] - model.previous[i][axis]) * mass[i], 0) / total / model.lastStep);
  const low = Math.min(...model.position.map((p, i) => p[2] - model.radius[i]));
  const base = Math.max(model.groundZ, low);
  const frame = model.position.map((p, i) => {
    const dx = p[0] - com[0], dy = p[1] - com[1];
    return [dx * model.cos + dy * model.sin, -dx * model.sin + dy * model.cos, p[2] - base, model.radius[i]];
  });
  const min = [0, 1, 2].map(axis => Math.min(...frame.map(p => p[axis] - p[3])));
  const max = [0, 1, 2].map(axis => Math.max(...frame.map(p => p[axis] + p[3])));
  min[2] = 0;
  const round = value => +value.toFixed(4);
  return {
    physics_state: model.state,
    time_s: round(model.time),
    position_m: [round(com[0]), round(com[1]), round(base)],
    velocity_mps: velocity.map(round),
    yaw_rad: round(model.heading),
    pitch_rad: 0,
    roll_rad: 0,
    body_bounds_m: { min: min.map(round), max: max.map((value, axis) => round(Math.max(value, min[axis] + 0.02))) },
    segments: SEGMENTS.map(({ name, from, to, radius }) => ({ name, from_m: model.position[POINTS.indexOf(from)].map(round),
      to_m: model.position[POINTS.indexOf(to)].map(round), radius_m: round(radius * model.height / 1.75) })),
  };
}

const FRONT_KINDS = Object.keys(FRONT_PROFILES);
const PART_NAMES = [...POINTS, "shank", "thigh", "trunk"];
const SURFACE_NAMES = ["bumper", "bonnet_leading_edge", "bonnet", "windscreen", "roof", "front", "side", "ground"];
export const RAGDOLL_STATE_SIZE = 37;

export function ragdollFrontKind(type) {
  return FRONT_KINDS.indexOf(PROFILE_FOR_TYPE[type]);
}

function readPoints(rows, start) {
  return POINTS.map((_, i) => Array.from(rows.subarray(start + i * 3, start + i * 3 + 3)));
}

function readState(model, rows) {
  const [time, clock, startTime, miss, settled, contactTime, peakSpeed] = rows;
  Object.assign(model, { time, clock, startTime, miss: !!miss, state: settled ? "settled" : "moving",
    contactTime: contactTime < 0 ? null : contactTime, peakSpeed, position: readPoints(rows, 7), previous: readPoints(rows, 22) });
  return model;
}

export function readWorldRagdoll(rows, height, mass, heading, groundZ) {
  return pedestrianImpactPose(readState({ heading, height, groundZ, cos: Math.cos(heading), sin: Math.sin(heading),
    radius: POINTS.map(name => RADIUS[name] * height / 1.75),
    inverseMass: POINTS.map(name => 1 / (MASS_FRACTIONS[name] * mass)), lastStep: SUBSTEP }, rows));
}

class NativePedestrianImpact extends JavaScriptPedestrianImpact {
  #world = nativeCore.createPhysicsWorld();

  constructor(options) {
    super(options);
    const { vehicle, pedestrian = {} } = options;
    const rows = Float64Array.of(...this.vehicleStart.slice(0, 2), this.heading, this.vehicleSpeed0, this.brake, this.brakeDelay,
      this.halfWidth * 2, ...(pedestrian.position_m ?? [0, 0]).slice(0, 2), ...(pedestrian.velocity_mps ?? [0, 0]).slice(0, 2),
      this.groundMu, this.vehicleMu, this.height, this.mass, this.groundZ, +(this.limits !== JOINT_LIMITS.side),
      Math.max(0, ragdollFrontKind(vehicle.type)), ...(vehicle.profile == null ? [] : vehicle.profile.flat()));
    readState(this, nativeCore.startPedestrianImpact(this.#world, rows));
  }

  #advance(time, run) {
    // Keep direct point edits working for callers that nudge the initial pose.
    const points = Float64Array.from([...this.position.flat(), ...this.previous.flat()]);
    const rows = nativeCore.advancePedestrianImpact(this.#world, time, +run, points);
    readState(this, rows);
    for (let at = RAGDOLL_STATE_SIZE + this.contacts.length * 8; at < rows.length; at += 8) {
      const [part, surface, time_s, x, y, z, speed, wrap] = rows.subarray(at, at + 8);
      const contact = { part: PART_NAMES[part], surface: SURFACE_NAMES[surface], time_s,
        position_m: [x, y, z].map(v => +v.toFixed(4)), closing_speed_mps: +speed.toFixed(3) };
      if (contact.surface !== "ground") contact.wrap_around_distance_m = +wrap.toFixed(3);
      this.contacts.push(contact);
    }
    return this.pose();
  }

  stepTo(time) {
    return this.#advance(time, false);
  }

  run(until = 6) {
    return this.#advance(until, true);
  }
}

export const ragdollBackend = nativeCore?.startPedestrianImpact ? "cpp" : "javascript";
export const PedestrianImpact = ragdollBackend === "cpp" ? NativePedestrianImpact : JavaScriptPedestrianImpact;

// Precompute the whole impact and resample it at a fixed step (seconds) from the first contact: what replay
// exporters and the sandbox use so that seeking stays exact.
export function solvePedestrianImpact(options, { step_s = 0.1, until_s = 6 } = {}) {
  const impact = new PedestrianImpact(options);
  const start = impact.time;
  const frames = [];
  for (let t = 0; t <= until_s + 1e-9; t += step_s) {
    frames.push({ t: +(t).toFixed(6), ...impact.step(t === 0 ? 0 : step_s) });
    if (impact.state === "settled" && frames.at(-1).physics_state === "settled" && frames.length > 1) break;
  }
  return { start_s: start, frames, summary: impact.summary() };
}
