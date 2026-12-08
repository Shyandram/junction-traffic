// Vehicle dynamics for the studio: a two-axle planar model with load transfer, tyre forces limited by a
// friction ellipse (peak → sliding), slip-angle relaxation, rate-limited steering, powertrain and brake
// limits with optional ABS, aerodynamic drag, rolling resistance, grade and crosswind, plus a modal
// suspension (pitch, roll) for presentation and load transfer. Coordinates: ENU, SI, yaw from +x.
//
// The model accepts either a force demand { ax, steer } (what the traffic logic wants) or raw driver
// controls { throttle, brake, steer }. It never exceeds what the tyres can transmit, so wet roads,
// ice and hydroplaning lengthen braking and widen turns on their own.

import { G, crosswind } from "./weather.js";
import { FaultSet, WHEELS_FOUR, WHEELS_TWO } from "./faults.js";
import { nativeCore } from "./native-core.js";
import { NativeVehicleBody } from "./native-vehicle.js";
import { buildPhysicsPresets } from "./library-presets.js";
// Share of the lateral load transfer carried by the front axle (roll stiffness distribution).
const FRONT_ROLL_SHARE = 0.55;
const DETACHED_MU = 0.5; // a corner without its wheel dragging on asphalt (steel/aluminium on asphalt ~0.4–0.6)
const nativeWheelForces = nativeCore?.solveWheelForces;
const nativeIntegrateBody = nativeCore?.integrateVehicleBody;
if (nativeCore && typeof nativeWheelForces !== "function") throw new Error("JUNCTION_NATIVE_CORE must export solveWheelForces");
if (nativeCore && typeof nativeIntegrateBody !== "function") throw new Error("JUNCTION_NATIVE_CORE must export integrateVehicleBody");
const WHEEL_INPUT_STRIDE = 13, WHEEL_OUTPUT_STRIDE = 6;
const REGULATED_ABS_MODE = 2;
const BODY_STATE_SIZE = 37;

const AIR = 1.225;
const RELAXATION_M = 0.45;
const LOW_SPEED = 1.2;

// Per-type presets: the legacy snapshot row with the library's sourced values of the mapped variant (physics/library-presets.js).
const base = buildPhysicsPresets();
export const VEHICLE_PRESETS = base;

// The physics preset a traffic type runs on (R7). heavy_vehicle and articulated_vehicle have no preset of their own and
// used to fall back to the car chassis; they now run on the truck preset, with the caller's mass, length and width (and
// the mass-scaled cornering stiffness) carrying their size. Every preset, crush, structure and default-mass lookup goes
// through this; the body keeps the caller's type.
const PHYSICS_TYPE = { heavy_vehicle: "truck", articulated_vehicle: "truck" };
export function physicsType(type) {
  return PHYSICS_TYPE[type] ?? type;
}

export function vehicleSpec(type = "car", given = {}) {
  const preset = base[physicsType(type)] ?? base.car;
  const overrides = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined && value !== null));
  const spec = { ...preset, type, ...overrides };
  // Scale stiffnesses with any mass override so handling stays consistent.
  const massScale = spec.mass / preset.mass;
  if (overrides.mass && !overrides.corneringFront) {
    spec.corneringFront = preset.corneringFront * massScale;
    spec.corneringRear = preset.corneringRear * massScale;
  }
  // A caller body shorter than the preset (a 6 m heavy vehicle on the 11.105 m truck preset) would otherwise keep the
  // preset wheelbase and put an axle outside the bumper. Derived rule, not a sourced value: the wheelbase scales with
  // length/preset.length, so both axles keep the preset's position as a fraction of the body length (overhang shares
  // and the front/rear split unchanged) and stay inside it because the preset's do. A longer body keeps the preset
  // wheelbase (already inside it); an explicit wheelbase override wins.
  if (overrides.length !== undefined && overrides.wheelbase === undefined && spec.length < preset.length) {
    spec.wheelbase = preset.wheelbase * spec.length / preset.length;
  }
  spec.inertia = spec.inertia ?? spec.mass * (spec.length ** 2 + spec.width ** 2) / 12;
  spec.a = spec.wheelbase * (1 - spec.front); // CG → front axle
  spec.b = spec.wheelbase * spec.front; // CG → rear axle
  spec.rollInertia = spec.mass * (spec.width ** 2 + spec.height ** 2) / 12;
  spec.pitchInertia = spec.mass * (spec.length ** 2 + spec.height ** 2) / 12;
  return spec;
}

export class VehicleBody {
  #wheelInput;
  #wheelOutput;
  #bodyState;
  #native;

  // pose: { x, y, z, yaw, speed?, vx?, vy?, r? } in world frame.
  constructor(spec, pose = {}) {
    this.spec = typeof spec === "string" ? vehicleSpec(spec) : spec;
    this.x = pose.x ?? 0;
    this.y = pose.y ?? 0;
    this.z = pose.z ?? 0;
    this.yaw = pose.yaw ?? 0;
    const speed = pose.speed ?? 0;
    this.vx = pose.vx ?? speed * Math.cos(this.yaw);
    this.vy = pose.vy ?? speed * Math.sin(this.yaw);
    this.vz = 0;
    this.r = pose.r ?? 0;
    this.steer = 0;
    this.alphaF = 0; // relaxed slip angles
    this.alphaR = 0;
    this.pitch = 0; this.pitchRate = 0; this.roll = 0; this.rollRate = 0;
    this.ax = 0; this.ay = 0;
    this.control = { ax: 0, steer: 0 };
    this.disabled = false;
    this.telemetry = { saturation: 0, sliding: false, locked: false, skid: 0, mu: 1, frontLoad: 0.5 };
    const { mass, length, width, height } = this.spec;
    this.length = length; this.width = width; this.height = height;
    this.invMass = 1 / mass;
    this.invInertia = 1 / this.spec.inertia;
    this.type = this.spec.type;
    this.time = 0;
    this.faults = null;
    this.wheels = [];
  }

  // Wheel and actuator faults (see faults.js). Returns the stored fault record.
  addFault(raw) {
    this.faults ??= new FaultSet([], { wheelIds: this.wheelIds, maxSteer: this.spec.maxSteer });
    return this.faults.add(raw);
  }

  setFaults(list) {
    this.faults = list?.length ? new FaultSet(list, { wheelIds: this.wheelIds, maxSteer: this.spec.maxSteer }) : null;
  }

  get wheelIds() {
    return this.spec.lean ? WHEELS_TWO : WHEELS_FOUR;
  }

  get speed() {
    return Math.hypot(this.vx, this.vy);
  }

  // Longitudinal speed (body frame, signed).
  get u() {
    return this.vx * Math.cos(this.yaw) + this.vy * Math.sin(this.yaw);
  }

  setControl(control) {
    this.control = control;
  }

  // env: { mu: { peak, slide }, grade_rad, wind_mps, wind_from_rad, abs (default true), absModel? }
  step(dt, env = {}) {
    if (nativeCore?.stepPhysicsVehicle) {
      this.#native ??= new NativeVehicleBody();
      return this.#native.step(this, dt, env);
    }
    const s = this.spec;
    const c = Math.cos(this.yaw), sn = Math.sin(this.yaw);
    const u = this.vx * c + this.vy * sn;
    const v = -this.vx * sn + this.vy * c;
    const mu = env.mu ?? { peak: 1, slide: 0.8 };
    const abs = env.abs ?? true;
    const regulatedAbs = abs && env.absModel === "regulated";
    if (regulatedAbs && nativeCore && nativeCore.regulatedAbsMode !== REGULATED_ABS_MODE) {
      throw new Error("Rebuild JUNCTION_NATIVE_CORE to use the regulated ABS model");
    }
    const control = this.disabled ? { brake: 0.35, steer: this.steer } : this.control;
    const wheelIds = this.wheelIds;
    const faults = this.faults?.effects(this.time, wheelIds) ?? null;

    // Steering actuator (rate-limited; a fault can cap the angle, slow the rate or freeze it).
    const maxSteer = Math.max(0, Math.min(s.maxSteer, faults?.steer.maxAngle ?? Infinity));
    const steerTarget = Math.max(-maxSteer, Math.min(maxSteer, control.steer ?? 0));
    const steerStep = Math.max(0, s.steerRate * (faults?.steer.rateScale ?? 1) * dt);
    if (!faults?.steer.stuck) this.steer += Math.max(-steerStep, Math.min(steerStep, steerTarget - this.steer));
    if (Math.abs(this.steer) > maxSteer && !faults?.steer.stuck) this.steer = Math.sign(this.steer) * maxSteer;

    // Resistances.
    const drag = 0.5 * AIR * s.cda * u * Math.abs(u);
    const rolling = Math.abs(u) > 0.05 ? Math.sign(u) * s.rolling * s.mass * G : 0;
    const grade = s.mass * G * Math.sin(env.grade_rad ?? 0);
    const wind = crosswind(this, env.wind_mps ?? 0, env.wind_from_rad ?? 0);

    // Longitudinal force demand.
    let fxDemand;
    let reverseBrake = 0;
    if (control.throttle !== undefined || control.brake !== undefined) {
      const drive = (control.throttle ?? 0) * Math.min(s.power / Math.max(Math.abs(u), 3), s.mass * G * 0.9);
      const brake = (control.brake ?? 0) * s.mass * G * 1.15;
      if (u < -0.05 && brake > 0) {
        // While backing, pedal braking acts forward through both brake circuits. Throttle still acts at the driven axle.
        reverseBrake = brake;
        fxDemand = drive;
      } else {
        fxDemand = drive - Math.sign(u || 1) * brake * (Math.abs(u) > 0.05 ? 1 : 0);
        if (Math.abs(u) <= 0.05 && brake > 0) fxDemand = Math.max(0, fxDemand - brake);
      }
    } else {
      const wanted = control.ax ?? 0;
      fxDemand = s.mass * wanted + drag + rolling + grade;
      if (wanted > 0) fxDemand = Math.min(fxDemand, s.power / Math.max(Math.abs(u), 3) + drag + rolling + Math.max(0, grade));
    }
    const braking = fxDemand < 0 || reverseBrake > 0;
    // A stopped vehicle that wants to stay stopped holds with the brakes.
    const holding = Math.abs(u) < 0.15 && (braking || fxDemand === 0) && (control.ax ?? -(control.brake ?? 0)) <= 0;

    // Axle loads with longitudinal transfer from the previous step's acceleration.
    const weight = s.mass * G * Math.cos(env.grade_rad ?? 0);
    const transfer = s.mass * this.ax * s.cgHeight / s.wheelbase;
    const fzF = Math.max(0.05 * weight, weight * s.front - transfer);
    const fzR = Math.max(0.05 * weight, weight * (1 - s.front) + transfer);

    // Split the longitudinal demand between axles.
    let fxF, fxR;
    if (fxDemand >= 0) {
      fxF = s.driveFront ? fxDemand : 0;
      fxR = s.driveFront ? 0 : fxDemand;
    } else {
      fxF = fxDemand * s.brakeFront;
      fxR = fxDemand * (1 - s.brakeFront);
    }

    // Slip angles with first-order relaxation; low-speed blending avoids the singularity at u→0.
    const speed = Math.hypot(u, v);
    const uSafe = Math.max(Math.abs(u), LOW_SPEED) * (u < 0 ? -1 : 1);
    const alphaF = Math.atan2(v + s.a * this.r, Math.abs(uSafe)) - this.steer * Math.sign(uSafe);
    const alphaR = Math.atan2(v - s.b * this.r, Math.abs(uSafe));
    const relax = Math.min(1, Math.max(speed, 0.5) * dt / RELAXATION_M);
    this.alphaF += (alphaF - this.alphaF) * relax;
    this.alphaR += (alphaR - this.alphaR) * relax;

    // Tyre forces per wheel limited by the friction ellipse. Without ABS a saturated braking wheel locks
    // and slides (sliding μ, no cornering force). Cornering stiffness is shared between the wheels of an axle
    // by load; drive and brake force equally (open differential, one brake circuit per axle), so a lightly
    // loaded inner wheel saturates first. Below ~0.5 g this matches the former axle model within 1 %; near the
    // limit the left/right difference (and the steered wheels' unequal side forces) changes the yaw balance.
    // A fault acts on one wheel only (pressure, brake, grip, rolling drag). `px, py` locate the wheel so a
    // locked wheel slides against its own contact-patch velocity.
    const wheelForce = (fx, alpha, cornering, fz, braking, effect, px, py) => {
      let fy = -cornering * alpha * (effect?.corneringScale ?? 1);
      const peak = mu.peak * (effect?.muScale ?? 1) * fz * (braking && regulatedAbs ? 0.92 : 1);
      const slideMu = mu.slide * (effect?.muScale ?? 1);
      const total = Math.hypot(fx, fy);
      let saturation = peak > 0 ? total / peak : 0;
      if (saturation > 1) {
        if (braking && regulatedAbs) {
          // ABS modulates pressure to the effective grip limit. Brake demand is not measured slip.
          const scale = peak / total;
          return { fx: fx * scale, fy: fy * scale, saturation: 1, locked: false, sliding: false };
        }
        if (braking && !abs) {
          const slide = slideMu * fz;
          // Locked wheel: force opposes the contact patch's velocity (body frame, so it is not steered).
          const cu = u - py * this.r, cv = v + px * this.r;
          const norm = Math.hypot(cu, cv) || 1;
          return { fx: -slide * cu / norm, fy: -slide * cv / norm, saturation: 1, locked: true, sliding: true, bodyFrame: true };
        }
        // Beyond the peak the tyre slides: force falls toward sliding friction.
        const over = Math.min(1, (saturation - 1) * 2);
        const limit = peak * (1 - over) + slideMu * fz * over;
        const scale = (braking && abs ? 0.92 : 1) * limit / total;
        return { fx: fx * scale, fy: fy * scale, saturation: 1, locked: false, sliding: over > 0.3 };
      }
      return { fx, fy, saturation, locked: false, sliding: false };
    };
    // Lateral load transfer from the previous step's lateral acceleration (left is +y; a left turn loads the right).
    const rollTransfer = s.lean ? 0 : 2 * s.mass * this.ay * s.cgHeight / Math.max(0.3, s.track);
    const loads = {};
    if (s.lean) { loads.front = fzF; loads.rear = fzR; } else {
      const floor = 0.02 * weight;
      for (const [axleName, fz, share] of [["front", fzF, FRONT_ROLL_SHARE], ["rear", fzR, 1 - FRONT_ROLL_SHARE]]) {
        // Clamped so the inner wheel bottoms out at the floor and the axle keeps its total load.
        const limit = Math.max(0, fz / 2 - floor);
        const shift = Math.max(-limit, Math.min(limit, rollTransfer * share / 2));
        loads[`${axleName}-left`] = fz / 2 - shift;
        loads[`${axleName}-right`] = fz / 2 + shift;
      }
    }
    const cs = Math.cos(this.steer), ss = Math.sin(this.steer);
    const halfTrack = s.lean ? 0 : s.track / 2;
    let fx = -drag - rolling - grade;
    let fy = wind.fy;
    let mz = wind.mz;
    let saturation = 0, sliding = false, locked = false;
    const wheels = [];
    const nativeRows = nativeWheelForces ? [] : null;
    if (nativeRows) {
      this.#wheelInput ??= new Float64Array(WHEELS_FOUR.length * WHEEL_INPUT_STRIDE);
      this.#wheelOutput ??= new Float64Array(WHEELS_FOUR.length * WHEEL_OUTPUT_STRIDE);
    }
    const applyWheel = ({ id, isFront, fz, px, py, angle, effect, corner }, tyre) => {
      // Extra rolling drag of an underinflated tyre acts at that wheel, so it also yaws the car.
      const tyreDrag = !corner?.detached && effect?.rolling && Math.abs(u) > 0.05 ? -Math.sign(u) * effect.rolling * fz : 0;
      const wx = corner?.detached ? tyre.fx : tyre.fx + tyreDrag;
      const ca = angle === this.steer ? cs : Math.cos(angle), sa = angle === this.steer ? ss : Math.sin(angle);
      const [bx, by] = angle !== 0 && !tyre.bodyFrame ? [wx * ca - tyre.fy * sa, wx * sa + tyre.fy * ca] : [wx, tyre.fy];
      fx += bx;
      fy += by;
      mz += px * by - py * bx;
      saturation = Math.max(saturation, tyre.saturation);
      sliding ||= tyre.sliding;
      locked ||= tyre.locked;
      wheels.push({ id, fz_n: fz, fx_n: wx, fy_n: tyre.fy, body_fx_n: bx, body_fy_n: by,
        slip_angle_rad: isFront ? this.alphaF : this.alphaR,
        pressure_ratio: effect?.pressure ?? 1, brake_capacity: effect?.brake ?? 1, saturation: tyre.saturation, locked: tyre.locked, sliding: tyre.sliding,
        ...(corner ? { toe_rad: corner.toe ?? 0, detached: !!corner.detached } : {}) });
    };
    for (const id of wheelIds) {
      const isFront = id.startsWith("front");
      const axleLoad = isFront ? fzF : fzR;
      const fz = loads[id];
      const share = fz / Math.max(1e-9, s.lean ? axleLoad : (isFront ? loads["front-left"] + loads["front-right"] : loads["rear-left"] + loads["rear-right"]));
      const effect = faults?.wheels[id];
      const axleFx = isFront ? fxF : fxR;
      // An open differential and a brake circuit both apply equal torque to the two sides of an axle; a
      // limited circuit scales that wheel's braking force (the driver command is unchanged).
      const sideShare = s.lean ? 1 : 0.5;
      const axleBrake = axleFx < 0 ? axleFx : reverseBrake * (isFront ? s.brakeFront : 1 - s.brakeFront);
      const appliedBrake = axleBrake * sideShare * (effect?.brake ?? 1);
      const demand = Math.max(0, axleFx) * sideShare + appliedBrake;
      const px = isFront ? s.a : -s.b;
      const py = id.endsWith("left") ? halfTrack : id.endsWith("right") ? -halfTrack : 0;
      // Corner damage (components.js): toe misalignment and lost cornering stiffness, or a detached wheel.
      const corner = this.corners?.[id];
      const detached = corner?.detached;
      const toe = corner?.toe ?? 0;
      const angle = detached ? 0 : (isFront ? this.steer : 0) + toe;
      const parameters = { id, isFront, fz, px, py, angle, effect, corner };
      const alpha = (isFront ? this.alphaF : this.alphaR) - toe * Math.sign(uSafe);
      const cornering = (isFront ? s.corneringFront : s.corneringRear) * share;
      const isBraking = appliedBrake !== 0;
      const cornerEffect = corner ? { ...(effect ?? {}), corneringScale: (effect?.corneringScale ?? 1) * corner.corneringScale } : effect;
      if (nativeRows) {
        this.#wheelInput.set([demand, alpha, cornering, fz, mu.peak, mu.slide, cornerEffect?.muScale ?? 1,
          cornerEffect?.corneringScale ?? 1, Number(isBraking), regulatedAbs ? REGULATED_ABS_MODE : Number(Boolean(abs)), u - py * this.r, v + px * this.r,
          detached ? DETACHED_MU : 0], nativeRows.length * WHEEL_INPUT_STRIDE);
        nativeRows.push(parameters);
      } else if (detached) {
        // No tyre: the corner rests on the hub or suspension and drags (steel on asphalt, μ ≈ 0.5).
        const cu = u - py * this.r, cv = v + px * this.r;
        const norm = Math.hypot(cu, cv);
        const drag = norm > 0.05 ? DETACHED_MU * fz / norm : 0;
        applyWheel(parameters, { fx: -drag * cu, fy: -drag * cv, saturation: 1, locked: false, sliding: norm > 0.05, bodyFrame: true });
      } else {
        applyWheel(parameters, wheelForce(demand, alpha, cornering, fz, isBraking, cornerEffect, px, py));
      }
    }
    if (nativeRows) {
      const output = this.#wheelOutput;
      nativeWheelForces(this.#wheelInput, output, nativeRows.length);
      for (const [index, row] of nativeRows.entries()) {
        const at = index * WHEEL_OUTPUT_STRIDE;
        applyWheel(row, { fx: output[at], fy: output[at + 1], saturation: output[at + 2],
          locked: Boolean(output[at + 3]), sliding: Boolean(output[at + 4]), bodyFrame: Boolean(output[at + 5]) });
      }
    }
    this.wheels = wheels;

    this.#integrateBody(dt, u, v, c, sn, fx, fy, mz, holding, braking, env.integrate !== false);
    this.time += dt;
    this.telemetry = {
      saturation, sliding, locked, mu: mu.peak, frontLoad: fzF / (fzF + fzR),
      // Skid intensity for tyre marks: sliding at speed, or heavy saturation.
      skid: speed > 3 && (sliding || saturation > 0.97) ? Math.min(1, (sliding ? 0.6 : 0.3) + speed / 40) : 0,
      slipF: this.alphaF, slipR: this.alphaR,
    };
    return this.telemetry;
  }

  #integrateBody(dt, u, v, c, sn, fx, fy, mz, holding, braking, integratePose) {
    const s = this.spec;
    if (nativeIntegrateBody) {
      const state = this.#bodyState ??= new Float64Array(BODY_STATE_SIZE);
      state.set([
        this.x, this.y, this.yaw, this.r, this.pitch, this.pitchRate, this.roll, this.rollRate, this.ax, this.ay, this.vx, this.vy,
        u, v, fx, fy, mz, s.mass, s.inertia, dt, c, sn, Math.tan(this.steer), s.wheelbase,
        s.pitchStiffness || 0, s.pitchDamping, s.pitchInertia, s.rollStiffness || 0, s.rollDamping, s.rollInertia, s.cgHeight,
        Number(holding), Number(braking), Number(Boolean(s.lean)), Number(integratePose), LOW_SPEED * 2, G,
      ]);
      nativeIntegrateBody(state);
      [this.x, this.y, this.yaw, this.r, this.pitch, this.pitchRate, this.roll, this.rollRate,
        this.ax, this.ay, this.vx, this.vy] = state;
      return;
    }

    // Velocity is stored in the world frame, so body-frame forces map straight to acceleration here; the
    // rotating-frame terms (v·r, −u·r) appear by themselves when u, v are re-projected on the new heading.
    let du = fx / s.mass;
    let dv = fy / s.mass;
    let dr = mz / s.inertia;

    if (holding) {
      // Static friction holds the vehicle (up to μ·W) against grade and small residual speeds.
      u = 0; du = 0;
      v *= Math.max(0, 1 - 8 * dt);
      this.r *= Math.max(0, 1 - 8 * dt);
      dv = 0; dr = 0;
    }

    // Kinematic blend at low speed: yaw follows the bicycle geometry so parking-speed motion stays stable.
    const kinematic = Math.max(0, 1 - Math.abs(u) / (LOW_SPEED * 2));
    const yawKinematic = u * Math.tan(this.steer) / s.wheelbase;

    const uNext = u + du * dt;
    // Braking never reverses direction within a step.
    const uFinal = braking && Math.sign(uNext) !== Math.sign(u) && u !== 0 ? 0 : uNext;
    const vNext = (v + dv * dt) * (1 - kinematic) + v * kinematic * Math.max(0, 1 - 10 * dt);
    this.r = (this.r + dr * dt) * (1 - kinematic) + yawKinematic * kinematic;
    this.ax = (uFinal - u) / dt;
    // Lateral acceleration of the motion actually integrated: at parking speed the kinematic blend discards
    // the (saturated) tyre force, so only u·r remains.
    this.ay = dv * (1 - kinematic) + uFinal * this.r * kinematic;

    // Modal suspension: pitch from longitudinal, roll from lateral acceleration (presentation and load transfer).
    if (s.pitchStiffness) {
      const pitchMoment = -s.mass * this.ax * s.cgHeight * 0.35;
      const pitchAcc = (pitchMoment - s.pitchStiffness * this.pitch - s.pitchDamping * this.pitchRate) / s.pitchInertia;
      this.pitchRate += pitchAcc * dt;
      this.pitch += this.pitchRate * dt;
    }
    if (s.lean) {
      // Two-wheelers lean into the turn: φ = atan(ay / g).
      const lean = Math.atan2(this.ay, G);
      this.roll += (lean - this.roll) * Math.min(1, dt * 6);
    } else if (s.rollStiffness) {
      const rollMoment = s.mass * this.ay * s.cgHeight * 0.4;
      const rollAcc = (rollMoment - s.rollStiffness * this.roll - s.rollDamping * this.rollRate) / s.rollInertia;
      this.rollRate += rollAcc * dt;
      this.roll += this.rollRate * dt;
    }

    // Back to world frame and integrate pose.
    this.vx = uFinal * c - vNext * sn;
    this.vy = uFinal * sn + vNext * c;
    if (integratePose) {
      // The physics world integrates pose itself (with continuous contact) and passes integrate:false.
      this.x += this.vx * dt;
      this.y += this.vy * dt;
      this.yaw += this.r * dt;
    }

  }

  // Advance pose without tyre forces (free rigid motion), used for impact benchmarks and airborne parts.
  coast(dt) {
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    this.yaw += this.r * dt;
  }

  rigid() {
    return this;
  }
}

// Stopping distance for a constant-friction stop from speed v (reaction excluded) — reference for checks.
export function idealStoppingDistance(speed, mu) {
  return speed * speed / (2 * mu * G);
}
