import { nativeCore } from "./native-core.js";

const nativeStep = nativeCore?.advanceRolloverBody;
if (nativeCore && typeof nativeStep !== "function") throw new Error("Rebuild JUNCTION_NATIVE_CORE for rollover dynamics");

const gravity = 9.81;
const groundSlop = 0.002;
const substepSeconds = 0.0025;
const contactIterations = 8;
const up = [0, 0, 1];
const zero = [0, 0, 0];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (v, k) => [v[0] * k, v[1] * k, v[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = v => Math.sqrt(dot(v, v));
const finiteVector = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);

function rotate(q, v) {
  const axis = q.slice(1);
  const twice = scale(cross(axis, v), 2);
  return add(add(v, scale(twice, q[0])), cross(axis, twice));
}

function inverseWorldInertia(q, diagonal, vector) {
  const local = rotate([q[0], -q[1], -q[2], -q[3]], vector);
  return rotate(q, local.map((value, i) => value * diagonal[i]));
}

function advanceOrientation(q, omega, dt) {
  const axis = q.slice(1);
  const next = [q[0] - dot(omega, axis) * dt / 2,
    ...add(axis, scale(add(scale(omega, q[0]), cross(omega, axis)), dt / 2))];
  const length = Math.sqrt(next.reduce((sum, value) => sum + value * value, 0));
  return next.map(value => value / length);
}

function groundContactStep(state, inverseMass, inverseInertia, half, plane, friction, restitution, dt) {
  let { velocity, momentum } = state;
  const { center } = state;
  velocity[2] -= gravity * dt;
  const q = advanceOrientation(state.q, inverseWorldInertia(state.q, inverseInertia, momentum), dt);
  for (let axis = 0; axis < 3; axis++) center[axis] += velocity[axis] * dt;
  const contacts = [];
  let penetration = 0;
  const pointSpeed = arm => add(velocity, cross(inverseWorldInertia(q, inverseInertia, momentum), arm));
  for (const x of [-half[0], half[0]]) {
    for (const y of [-half[1], half[1]]) {
      for (const z of [-half[2], half[2]]) {
        const arm = rotate(q, [x, y, z]);
        const gap = center[2] + arm[2] - plane;
        if (gap > groundSlop) continue;
        penetration = Math.max(penetration, -gap);
        const normalSpeed = pointSpeed(arm)[2];
        contacts.push({ arm, normal: 0, tangent: zero, rebound: normalSpeed < -0.8 ? -normalSpeed * restitution : 0 });
      }
    }
  }

  const effective = (arm, direction) => {
    const torque = cross(arm, direction);
    return inverseMass + dot(torque, inverseWorldInertia(q, inverseInertia, torque));
  };
  const apply = (arm, impulse) => {
    velocity = add(velocity, scale(impulse, inverseMass));
    momentum = add(momentum, cross(arm, impulse));
  };
  for (let pass = 0; pass < contactIterations; pass++) {
    for (const contact of contacts) {
      const { arm, rebound, normal, tangent } = contact;
      contact.normal = Math.max(0, normal + (rebound - pointSpeed(arm)[2]) / effective(arm, up));
      apply(arm, scale(up, contact.normal - normal));
      const slide = pointSpeed(arm);
      slide[2] = 0;
      const speed = norm(slide);
      let desired = tangent;
      if (speed > 1e-10) {
        const direction = scale(slide, 1 / speed);
        desired = add(tangent, scale(direction, -speed / effective(arm, direction)));
      }
      const required = norm(desired);
      const limit = friction * contact.normal;
      contact.tangent = required > limit ? scale(desired, limit / required) : desired;
      apply(arm, add(contact.tangent, scale(tangent, -1)));
    }
  }
  center[2] += penetration;
  state.velocity = velocity;
  state.momentum = momentum;
  state.q = q;
  return { contacts: contacts.length, normalImpulseNs: contacts.reduce((sum, contact) => sum + contact.normal, 0), penetration };
}

function pose(state, halfHeight, inverseInertia) {
  const { center, q, velocity, momentum } = state;
  const [w, x, y, z] = q;
  const omega = inverseWorldInertia(q, inverseInertia, momentum);
  const base = rotate(q, [0, 0, -halfHeight]);
  return { center_m: [...center], position_m: add(center, base), velocity_mps: add(velocity, cross(omega, base)),
    yaw_rad: Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)),
    pitch_rad: Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x)))),
    roll_rad: Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)),
    yaw_rate_rad_s: omega[2], angular_speed_rad_s: norm(omega), center_speed_mps: norm(velocity) };
}

// The collision shape is the same rectangular envelope used by the traffic feed.
export class RolloverBody {
  #state;
  #settings;
  #packet = new Float64Array(13);
  #result = new Float64Array(3);
  #quietSeconds = 0;

  constructor({ mass_kg: mass, length_m: length, width_m: width, height_m: height, center_m: center, velocity_mps: velocity,
    yaw_rad: yaw = 0, ground_m: plane = 0, friction = 0.45, restitution = 0.1 }) {
    if (![mass, length, width, height].every(value => Number.isFinite(value) && value > 0) ||
        !finiteVector(center) || !finiteVector(velocity) || ![yaw, plane, friction, restitution].every(Number.isFinite) ||
        friction < 0 || restitution < 0 || restitution > 1) throw new RangeError("Invalid rollover body parameters");
    const inverseInertia = [width * width + height * height, length * length + height * height, length * length + width * width]
      .map(value => 12 / (mass * value));
    const half = [length / 2, width / 2, height / 2];
    this.#state = { center: [...center], velocity: [...velocity], q: [Math.cos(yaw / 2), 0, 0, Math.sin(yaw / 2)], momentum: [...zero] };
    this.#settings = new Float64Array([1 / mass, ...inverseInertia, ...half, plane, friction, restitution]);
  }

  applyImpulse(localPoint, impulse) {
    if (!finiteVector(localPoint) || !finiteVector(impulse)) throw new RangeError("Invalid rollover impulse");
    const state = this.#state;
    state.velocity = add(state.velocity, scale(impulse, this.#settings[0]));
    state.momentum = add(state.momentum, cross(rotate(state.q, localPoint), impulse));
    this.#quietSeconds = 0;
  }

  setGroundFriction(friction) {
    if (!Number.isFinite(friction) || friction < 0) throw new RangeError("Invalid rollover ground friction");
    this.#settings[8] = friction;
  }

  step(seconds) {
    const size = Math.ceil(seconds / substepSeconds);
    if (!Number.isSafeInteger(size) || !Number.isFinite(seconds) || seconds <= 0) throw new RangeError("Invalid rollover step");
    const dt = seconds / size;
    const [inverseMass, ixx, iyy, izz, length, width, height, plane, friction, restitution] = this.#settings;
    const inertia = [ixx, iyy, izz], half = [length, width, height];
    const state = this.#state;
    let groundImpulse = 0, penetration = 0, contacts = 0;
    if (nativeStep) {
      this.#packet.set([...state.center, ...state.q, ...state.velocity, ...state.momentum]);
      nativeStep(this.#packet, this.#settings, size, dt, this.#result);
      const packet = this.#packet;
      state.center = [...packet.subarray(0, 3)];
      state.q = [...packet.subarray(3, 7)];
      state.velocity = [...packet.subarray(7, 10)];
      state.momentum = [...packet.subarray(10, 13)];
      [groundImpulse, penetration, contacts] = this.#result;
    } else {
      for (let index = 0; index < size; index++) {
        const step = groundContactStep(state, inverseMass, inertia, half, plane, friction, restitution, dt);
        groundImpulse += step.normalImpulseNs;
        penetration = Math.max(penetration, step.penetration);
        contacts = step.contacts;
      }
    }
    const observation = pose(state, height, inertia);
    const quiet = contacts >= 3 && observation.center_speed_mps < 0.035 && observation.angular_speed_rad_s < 0.035;
    this.#quietSeconds = quiet ? this.#quietSeconds + seconds : 0;
    return { ...observation, settled: this.#quietSeconds >= 0.2, ground_contact_count: contacts,
      ground_impulse_ns: groundImpulse, maximum_penetration_m: penetration };
  }
}
