// Wheel and actuator faults for VehicleBody: one-sided tyre pressure loss, limited braking per circuit or
// wheel, limited or stuck steering, plus telemetry loss (the part still works, but its state is unknown).
//
// Every fault names a component id shared with crash damage (damage.components), so a fault injected
// before a crash and the damage the crash adds to the same part stay one record:
//   wheel-front-left, wheel-front-right, wheel-rear-left, wheel-rear-right (two-wheelers: wheel-front,
//   wheel-rear), brake-front, brake-rear, steering.
// `source` tells why it exists: "scenario" (injected on purpose), "collision" (caused by a contact) or
// "observation" (telemetry loss only; physics unchanged).
//
// A second fault of the same kind on the same component (a crash on an already leaking tyre) is kept as its
// own contribution with its own start, ramp and severity, under the first fault's id: the part is as bad as
// its worst active contribution, and each contribution reports its own vehicle_fault event when it starts.
//
// Effect constants are typical published magnitudes, not a calibration:
//   - a flat passenger tyre keeps roughly 30–40 % of its cornering stiffness and its rolling resistance
//     rises from ~0.012 to ~0.15 (run-flat and blowout studies, e.g. Blythe & Day, SAE 2002-01-0547);
//   - peak grip falls with the deformed contact patch; 0.75 of nominal at zero pressure is assumed.

import { nativeCore } from "./native-core.js";

export const WHEELS_FOUR = ["front-left", "front-right", "rear-left", "rear-right"];
export const WHEELS_TWO = ["front", "rear"];
const KINDS = new Set(["tyre_deflation", "brake_limited", "steer_limited", "telemetry_loss"]);
const SOURCES = new Set(["scenario", "collision", "observation"]);
const nativeFaultEffects = nativeCore?.evaluateVehicleFaultEffects;
const nativeDueFaults = nativeCore?.selectDueVehicleFaults;
if (nativeCore && (typeof nativeFaultEffects !== "function" || typeof nativeDueFaults !== "function")) {
  throw new Error("Rebuild JUNCTION_NATIVE_CORE for vehicle fault effects and publication");
}
const FAULT_STRIDE = 7, WHEEL_EFFECT_STRIDE = 5, STEER_EFFECT_SIZE = 3, MAX_NATIVE_WHEELS = 32;

// Validate and fill one fault description. `wheelIds` (optional) are the vehicle's wheels: wheel-* ids must name one.
export function normalizeFault(raw, index = 0, wheelIds = null) {
  if (!raw || !KINDS.has(raw.kind)) throw new Error(`Unknown fault kind: ${raw?.kind}`);
  const source = raw.source ?? (raw.kind === "telemetry_loss" ? "observation" : "scenario");
  if (!SOURCES.has(source)) throw new Error(`Unknown fault source: ${source}`);
  const start = raw.start_s ?? 0, onset = raw.onset_s ?? 0;
  if (!Number.isFinite(start) || !Number.isFinite(onset)) throw new Error("start_s and onset_s must be finite");
  const fault = { id: raw.id ?? `fault-${index}`, kind: raw.kind, source, component_id: raw.component_id,
    start_s: start, onset_s: Math.max(0, onset) };
  if (raw.kind === "tyre_deflation") {
    if (!/^wheel-/.test(fault.component_id ?? "")) throw new Error("tyre_deflation needs a wheel-* component_id");
    fault.residual_pressure = clamp01(raw.residual_pressure ?? 0);
  } else if (raw.kind === "brake_limited") {
    fault.component_id ??= "brake-front";
    if (!/^(brake-(front|rear)$|wheel-)/.test(fault.component_id)) throw new Error("brake_limited needs brake-front, brake-rear or a wheel-* id");
    fault.capacity = clamp01(raw.capacity ?? 0);
  } else if (raw.kind === "steer_limited") {
    fault.component_id ??= "steering";
    if (fault.component_id !== "steering") throw new Error("steer_limited acts on component_id steering");
    const cap = raw.max_angle_rad ?? null;
    if (cap !== null && !Number.isFinite(cap)) throw new Error("max_angle_rad must be a finite number");
    fault.max_angle_rad = cap === null ? null : Math.max(0, cap);
    fault.rate_scale = clamp01(raw.rate_scale ?? 1);
    fault.stuck = !!raw.stuck;
  } else if (!fault.component_id) throw new Error("telemetry_loss needs a component_id");
  if (wheelIds && fault.component_id.startsWith("wheel-") && !wheelIds.includes(fault.component_id.slice(6))) {
    throw new Error(`${fault.component_id} is not a wheel of this vehicle (${wheelIds.map(id => `wheel-${id}`).join(", ")})`);
  }
  return fault;
}

const clamp01 = value => Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));

// The faults on one vehicle. `effects(time)` is what the dynamics apply; `update(time)` returns events for
// contributions that start acting; `components(time)` is the reported part state.
export class FaultSet {
  #faultPacket;
  #effectPacket;
  #publicationPacket;

  constructor(faults = [], { wheelIds = null, maxSteer = null } = {}) {
    this.wheelIds = wheelIds;
    this.maxSteer = maxSteer;
    this.faults = [];
    this.started = new Set();
    for (const raw of faults) this.add(raw);
  }

  // Returns the contribution as stored; `id` is the shared record id (the first fault on that part and kind).
  add(raw) {
    const fault = normalizeFault(raw, this.faults.length, this.wheelIds);
    const existing = this.faults.find(item => item.component_id === fault.component_id && item.kind === fault.kind);
    if (existing) fault.id = existing.id;
    fault.key = this.faults.length;
    this.faults.push(fault);
    return fault;
  }

  // Fraction of the fault applied at `time` (0 before start, ramps over onset_s to 1).
  level(fault, time) {
    if (time < fault.start_s) return 0;
    return fault.onset_s > 0 ? Math.min(1, (time - fault.start_s) / fault.onset_s) : 1;
  }

  // Events for contributions that have started: time_s is the scheduled start, detected_s when it was reported.
  update(time, agentId) {
    const events = [];
    for (const fault of this.#due(time)) events.push(this.publish(fault, time, agentId));
    return events;
  }

  publish(fault, time, agentId) {
    this.started.add(fault.key);
    return { type: "vehicle_fault", agent_id: agentId, fault_id: fault.id, kind: fault.kind, component_id: fault.component_id,
      source: fault.source, sources: this.sourcesOf(fault.id, time), time_s: fault.start_s, detected_s: time, onset_s: fault.onset_s };
  }

  *#due(time) {
    const count = this.faults.length;
    if (!nativeDueFaults || !Number.isFinite(time)) {
      for (const fault of this.faults) if (!this.started.has(fault.key) && !(time < fault.start_s)) yield fault;
      return;
    }
    if (this.started.size === count) return;
    if (!this.#publicationPacket || this.#publicationPacket.starts.length < count) {
      this.#publicationPacket = { starts: new Float64Array(count), indices: new Float64Array(count) };
    }
    const { starts, indices } = this.#publicationPacket;
    for (let index = 0; index < count; index++) {
      const fault = this.faults[index];
      starts[index] = this.started.has(fault.key) ? Infinity : fault.start_s;
    }
    const ready = nativeDueFaults(starts, indices, count, time);
    for (let index = 0; index < ready; index++) yield this.faults[indices[index]];
  }

  sourcesOf(id, time) {
    return [...new Set(this.faults.filter(item => item.id === id && time >= item.start_s).map(item => item.source))];
  }

  // wheels: id → { pressure, corneringScale, muScale, rolling, brake }, steer: { maxAngle, rateScale, stuck }.
  effects(time, wheelIds) {
    if (nativeFaultEffects && this.level === defaultFaultLevel && Number.isFinite(time) &&
      (this.maxSteer == null || Number.isFinite(this.maxSteer)) && Array.isArray(wheelIds) &&
      wheelIds.length <= MAX_NATIVE_WHEELS && wheelIds.every(id => typeof id === "string" && !Object.hasOwn(Object.prototype, id))) {
      return this.#evaluateNative(time, wheelIds);
    }
    const wheels = {};
    for (const id of wheelIds) wheels[id] = { pressure: 1, corneringScale: 1, muScale: 1, rolling: 0, brake: 1 };
    const steer = { maxAngle: Infinity, rateScale: 1, stuck: false };
    for (const fault of this.faults) {
      const level = this.level(fault, time);
      if (!level) continue;
      if (fault.kind === "tyre_deflation") {
        const wheel = wheels[fault.component_id.slice("wheel-".length)];
        if (!wheel) continue;
        const pressure = 1 - (1 - fault.residual_pressure) * level;
        const loss = 1 - pressure;
        wheel.pressure = Math.min(wheel.pressure, pressure);
        wheel.corneringScale = Math.min(wheel.corneringScale, 1 - 0.65 * loss);
        wheel.muScale = Math.min(wheel.muScale, 1 - 0.25 * loss);
        wheel.rolling = Math.max(wheel.rolling, 0.14 * loss * loss);
      } else if (fault.kind === "brake_limited") {
        const capacity = 1 - (1 - fault.capacity) * level;
        for (const id of wheelIds) {
          const hit = fault.component_id === `wheel-${id}` || (fault.component_id === "brake-front" && id.startsWith("front"))
            || (fault.component_id === "brake-rear" && id.startsWith("rear"));
          if (hit) wheels[id].brake = Math.min(wheels[id].brake, capacity);
        }
      } else if (fault.kind === "steer_limited") {
        if (fault.max_angle_rad !== null) {
          // The cap closes in over onset_s from the vehicle's full lock (when known) to max_angle_rad.
          const full = this.maxSteer ?? fault.max_angle_rad;
          steer.maxAngle = Math.min(steer.maxAngle, full + (Math.min(full, fault.max_angle_rad) - full) * level);
        }
        steer.rateScale = Math.min(steer.rateScale, 1 - (1 - fault.rate_scale) * level);
        if (fault.stuck) steer.stuck = true;
      }
    }
    return { wheels, steer };
  }

  #evaluateNative(time, wheelIds) {
    const capacity = this.faults.length * FAULT_STRIDE;
    if (!this.#faultPacket || this.#faultPacket.length < capacity) this.#faultPacket = new Float64Array(capacity);
    const size = STEER_EFFECT_SIZE + wheelIds.length * WHEEL_EFFECT_STRIDE;
    if (!this.#effectPacket || this.#effectPacket.length < size) this.#effectPacket = new Float64Array(size);
    const input = this.#faultPacket, output = this.#effectPacket;
    const count = packFaults(this, wheelIds, input, false);
    nativeFaultEffects(input, output, count, wheelIds.length, time, this.maxSteer ?? NaN);
    const wheels = {};
    wheelIds.forEach((id, index) => {
      const at = STEER_EFFECT_SIZE + index * WHEEL_EFFECT_STRIDE;
      wheels[id] = { pressure: output[at], corneringScale: output[at + 1], muScale: output[at + 2],
        rolling: output[at + 3], brake: output[at + 4] };
    });
    return { wheels, steer: { maxAngle: output[0], rateScale: output[1], stuck: output[2] === 1 } };
  }

  // Reported component records (damage.components shape): only parts with an active fault.
  components(time) {
    const out = new Map();
    for (const fault of this.faults) {
      const level = this.level(fault, time);
      if (!level) continue;
      const record = out.get(fault.component_id) ?? { id: fault.component_id, kind: componentKind(fault.component_id),
        state: "intact", sources: [], fault_ids: [] };
      if (!record.fault_ids.includes(fault.id)) record.fault_ids.push(fault.id);
      if (!record.sources.includes(fault.source)) record.sources.push(fault.source);
      if (fault.kind === "telemetry_loss") record.observed = false;
      else {
        const remaining = fault.kind === "tyre_deflation" ? 1 - (1 - fault.residual_pressure) * level
          : fault.kind === "brake_limited" ? 1 - (1 - fault.capacity) * level
          : this.steerRemaining(fault, level);
        record.remaining_function = Math.min(record.remaining_function ?? 1, Math.round(remaining * 1000) / 1000);
        record.state = record.remaining_function <= 0.05 ? "failed" : "impaired";
      }
      out.set(fault.component_id, record);
    }
    // A part whose telemetry is lost reports unknown state, whatever the physics does with it.
    for (const record of out.values()) if (record.observed === false) { record.state = "unknown"; delete record.remaining_function; }
    return [...out.values()];
  }

  // Remaining steering function: the smaller of the angle range left and the rate left; stuck is none.
  steerRemaining(fault, level) {
    if (fault.stuck) return 0;
    let remaining = 1 - (1 - fault.rate_scale) * level;
    if (fault.max_angle_rad !== null) {
      const full = this.maxSteer;
      const angle = full ? Math.min(1, fault.max_angle_rad / full) : fault.max_angle_rad > 0 ? 0.5 : 0;
      remaining = Math.min(remaining, 1 - (1 - angle) * level);
    }
    return remaining;
  }
}

// World rows keep contribution indices and publication state, including telemetry-only faults.
export function packWorldFaults(set, wheelIds) {
  const input = new Float64Array(set.faults.length * (FAULT_STRIDE + 1));
  packFaults(set, wheelIds, input, true);
  return input;
}

function packFaults(set, wheelIds, input, world) {
  const masks = new Map();
  let front = 0, rear = 0;
  wheelIds.forEach((id, index) => {
    const bit = 1 << index;
    masks.set(`wheel-${id}`, ((masks.get(`wheel-${id}`) ?? 0) | bit) >>> 0);
    if (id.startsWith("front")) front = (front | bit) >>> 0;
    if (id.startsWith("rear")) rear = (rear | bit) >>> 0;
  });
  let count = 0;
  const stride = FAULT_STRIDE + Number(world);
  for (const fault of set.faults) {
    const tyre = fault.kind === "tyre_deflation", brake = fault.kind === "brake_limited", steer = fault.kind === "steer_limited";
    if (!world && !(tyre || brake || steer)) continue;
    const target = fault.component_id, at = count++ * stride;
    input[at] = tyre ? 0 : brake ? 1 : steer ? 2 : 3;
    input[at + 1] = target === "brake-front" ? front : target === "brake-rear" ? rear : (masks.get(target) ?? 0);
    input[at + 2] = fault.start_s;
    input[at + 3] = fault.onset_s;
    input[at + 4] = tyre ? fault.residual_pressure : brake ? fault.capacity : fault.rate_scale;
    input[at + 5] = fault.max_angle_rad ?? NaN;
    input[at + 6] = Number(Boolean(fault.stuck));
    if (world) input[at + 7] = Number(set.started.has(fault.key));
  }
  return count;
}

const defaultFaultLevel = FaultSet.prototype.level;

function componentKind(id) {
  if (id.startsWith("wheel-")) return "wheel";
  if (id.startsWith("brake-")) return "brake";
  if (id === "steering") return "steering";
  return "component";
}

// Which wheel a side impact at body-frame longitudinal offset `lx` (m, + forward) reaches, if any.
export function wheelNearImpact(spec, zone, lx) {
  if (zone !== "left" && zone !== "right") return null;
  const axle = Math.abs(lx - spec.a) < 0.6 ? "front" : Math.abs(lx + spec.b) < 0.6 ? "rear" : null;
  if (!axle) return null;
  return spec.lean ? `wheel-${axle}` : `wheel-${axle}-${zone}`;
}
