import { nativeCore } from "./native-core.js";
import { packWorldFaults } from "./faults.js";

const SPEC_FIELDS = ["mass", "inertia", "a", "b", "wheelbase", "track", "cgHeight", "front", "maxSteer", "steerRate",
  "power", "brakeFront", "driveFront", "lean", "cda", "rolling", "corneringFront", "corneringRear",
  "pitchStiffness", "pitchDamping", "pitchInertia", "rollStiffness", "rollDamping", "rollInertia"];
const DYNAMICS = ["steer", "alphaF", "alphaR", "pitch", "pitchRate", "roll", "rollRate", "ax", "ay"];
const POSE = ["x", "y", "z", "yaw", "vx", "vy", "vz", "r", "length", "width", "height", "invMass", "invInertia"];
const WHEEL_STRIDE = 13;
export const VEHICLE_INPUT = 64;
export const VEHICLE_OUTPUT = 16 + 4 * WHEEL_STRIDE;
const EMPTY = new Float64Array(0);
const DRY = { peak: 1, slide: 0.8 };

export function packVehicle(rows, at, body, env, abs) {
  rows[at++] = 1;
  for (const key of SPEC_FIELDS) rows[at++] = body.spec[key] ?? 0;
  for (const key of DYNAMICS) rows[at++] = body[key];
  const mu = env?.mu ?? DRY;
  rows[at++] = mu.peak;
  rows[at++] = mu.slide;
  rows[at++] = env?.grade_rad ?? 0;
  rows[at++] = env?.wind_mps ?? 0;
  rows[at++] = env?.wind_from_rad ?? 0;
  rows[at++] = abs && env?.absModel === "regulated" ? 2 : Number(!!abs);
  const { ax, steer, throttle, brake } = body.control ?? {};
  rows[at++] = ax ?? 0;
  rows[at++] = steer ?? 0;
  rows[at++] = throttle ?? 0;
  rows[at++] = brake ?? 0;
  rows[at++] = Number(throttle !== undefined || brake !== undefined);
  rows[at++] = Number(ax != null);
  rows[at++] = Number(!!body.disabled);
  rows[at++] = body.faults?.maxSteer ?? NaN;
  for (const id of body.wheelIds) {
    const corner = body.corners?.[id];
    rows[at++] = corner?.toe ?? 0;
    rows[at++] = corner?.corneringScale ?? 1;
    rows[at++] = Number(!!corner?.detached);
    rows[at++] = Number(!!corner);
  }
}

export function syncVehicleFaults(handle, index, body) {
  const faults = body.faults;
  nativeCore.setPhysicsVehicleFaults(handle, index, faults ? packWorldFaults(faults, body.wheelIds) : EMPTY);
}

export function readVehicle(rows, at, body) {
  if (!rows[at]) return body.telemetry;
  at += 1;
  for (const key of DYNAMICS) body[key] = rows[at++];
  body.telemetry = { saturation: rows[at++], sliding: !!rows[at++], locked: !!rows[at++],
    mu: rows[at++], frontLoad: rows[at++], skid: rows[at++], slipF: body.alphaF, slipR: body.alphaR };
  body.wheels = body.wheelIds.map(id => {
    const wheel = { id, fz_n: rows[at++], fx_n: rows[at++], fy_n: rows[at++], body_fx_n: rows[at++], body_fy_n: rows[at++],
      slip_angle_rad: rows[at++], pressure_ratio: rows[at++], brake_capacity: rows[at++], saturation: rows[at++],
      locked: !!rows[at++], sliding: !!rows[at++] };
    const toe = rows[at++], corner = rows[at++];
    if (corner) Object.assign(wheel, { toe_rad: toe, detached: corner === 2 });
    return wheel;
  });
  return body.telemetry;
}

export class NativeVehicleBody {
  #handle = nativeCore.createPhysicsWorld();
  #pose = new Float64Array(19);
  #input = new Float64Array(VEHICLE_INPUT);
  #output = new Float64Array(VEHICLE_OUTPUT);

  constructor() {
    nativeCore.setPhysicsBodyIds(this.#handle, ["vehicle"]);
    this.#pose[0] = 1;
  }

  step(body, dt, env) {
    for (let i = 0; i < POSE.length; i++) this.#pose[i + 1] = body[POSE[i]];
    nativeCore.syncPhysicsBodies(this.#handle, this.#pose);
    packVehicle(this.#input, 0, body, env, env.abs ?? true);
    nativeCore.syncPhysicsVehicles(this.#handle, this.#input);
    if (body.faults || this.hadFaults) syncVehicleFaults(this.#handle, 0, body);
    this.hadFaults = !!body.faults;
    nativeCore.stepPhysicsVehicle(this.#handle, dt, body.time, Number(env.integrate !== false));
    nativeCore.readPhysicsBodies(this.#handle, this.#pose);
    for (let i = 0; i < 8; i++) body[POSE[i]] = this.#pose[i + 1];
    body.time += dt;
    nativeCore.readPhysicsVehicles(this.#handle, this.#output);
    return readVehicle(this.#output, 0, body);
  }
}
