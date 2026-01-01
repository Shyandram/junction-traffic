import { sweptImpactContact } from "./impact-contact.mjs";
import { solveImpactImpulse } from "./impact-impulse.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { compileRangeSensors } from "./range-sensors.mjs";
import { indexIds, isId, isRecord, isVector, requireValid } from "./road-map.mjs";
import { validateManifest } from "./scene-input.mjs";

const SECOND_NS = 1e9;
const TIME_EPSILON_S = 1e-10;
const MAX_IMPACTS_PER_TICK = 64;
const nonnegative = value => Number.isFinite(value) && value >= 0;
const positive = value => Number.isFinite(value) && value > 0;

function compileBody(row) {
  const { id, type, position_m, velocity_mps = [0, 0, 0], yaw_rad, yaw_rate_rad_s = 0, length_m, width_m, height_m,
    mass_kg, yaw_inertia_kg_m2 = mass_kg * (length_m ** 2 + width_m ** 2) / 12, static: anchored = false } = row;
  const error = `Invalid planar impact body ${id}`;
  requireValid(isId(type) && isVector(position_m) && isVector(velocity_mps) && velocity_mps[2] === 0 &&
    [yaw_rad, yaw_rate_rad_s].every(Number.isFinite) && [length_m, width_m, height_m].every(positive) &&
    typeof anchored === "boolean", error);
  requireValid(anchored ? velocity_mps.every(speed => speed === 0) && yaw_rate_rad_s === 0 :
    positive(mass_kg) && positive(yaw_inertia_kg_m2) && Number.isFinite(1 / mass_kg) && Number.isFinite(1 / yaw_inertia_kg_m2), error);
  return { id, type, position_m: [...position_m], velocity_mps: [...velocity_mps], yaw_rad, yaw_rate_rad_s, length_m, width_m, height_m,
    inverse_mass_kg: anchored ? 0 : 1 / mass_kg, inverse_inertia_kg_m2: anchored ? 0 : 1 / yaw_inertia_kg_m2 };
}

function movesTo(body, seconds) {
  if (body.inverse_mass_kg === 0 || seconds === 0) return body;
  const angle = body.yaw_rad + seconds * body.yaw_rate_rad_s;
  return { ...body, position_m: body.position_m.map((value, axis) => value + seconds * body.velocity_mps[axis]),
    yaw_rad: Math.atan2(Math.sin(angle), Math.cos(angle)) };
}

function afterSurfaceResistance(body, dt, drag, damping) {
  if (body.inverse_mass_kg === 0 || drag === 0 && damping === 0) return body;
  const speed = Math.hypot(...body.velocity_mps);
  const scale = speed === 0 ? 1 : Math.max(0, 1 - drag * dt / speed);
  return { ...body, velocity_mps: body.velocity_mps.map(value => value * scale),
    yaw_rate_rad_s: body.yaw_rate_rad_s * Math.exp(-damping * dt) };
}

function nextImpact(bodies, horizon, material) {
  let next;
  for (const [i, first] of bodies.entries()) {
    for (let j = i + 1; j < bodies.length; j++) {
      const second = bodies[j];
      if (first.inverse_mass_kg === 0 && second.inverse_mass_kg === 0) continue;
      const contact = sweptImpactContact(first, second, next?.time_s ?? horizon);
      if (!contact || next && contact.time_s >= next.time_s - TIME_EPSILON_S) continue;
      const a = movesTo(first, contact.time_s), b = movesTo(second, contact.time_s);
      const impulse = solveImpactImpulse(a, b, { ...contact, ...material });
      if (!(impulse.normal_impulse_ns > 0)) continue;
      next = { ...contact, i, j, a, b, impulse };
      if (next.time_s <= TIME_EPSILON_S) return next;
    }
  }
  return next;
}

function asContactEvent({ a, b, impulse, normal_xy, position_m }, tick, contactTimeNs) {
  const alignment = Math.cos(a.yaw_rad - b.yaw_rad);
  const alongNormal = Math.abs(normal_xy[0] * Math.cos(a.yaw_rad) + normal_xy[1] * Math.sin(a.yaw_rad));
  const kind = a.type === "pedestrian" || b.type === "pedestrian" ? "pedestrian" :
    a.type === "object" || b.type === "object" || a.inverse_mass_kg === 0 || b.inverse_mass_kg === 0 ? "object" :
    alongNormal > 0.8 && alignment > 0.8 ? "rear_end" : alongNormal > 0.8 && alignment < -0.8 ? "head_on" : "side";
  return { type: "contact", tick, decision_tick: tick - 1, contact_time_ns: contactTimeNs, agent_ids: [a.id, b.id],
    position_m: [...position_m], normal_xy: [...normal_xy], kind,
    relative_speed_mps: Math.hypot(...a.velocity_mps.map((value, axis) => value - b.velocity_mps[axis])),
    closing_speed_mps: impulse.closing_speed_mps, normal_impulse_ns: impulse.normal_impulse_ns,
    tangent_impulse_ns: impulse.tangent_impulse_ns, dissipated_energy_j: impulse.dissipated_energy_j };
}

export class ImpactWorld {
  #setup;
  #bodies;
  #tick;

  get done() { return this.#tick === this.#setup?.duration; }

  reset({ manifest, impact, range_sensors } = {}) {
    validateManifest(manifest);
    requireValid(isRecord(impact), "Expected planar impact settings");
    const { bodies: rows, restitution = 0.2, friction = 0.2, ground_drag_mps2: drag = 0, yaw_damping_per_s: damping = 0 } = impact;
    requireValid(nonnegative(restitution) && restitution <= 1 && [friction, drag, damping].every(nonnegative), "Invalid impact material or surface resistance");
    indexIds(rows, "impact body");
    const bodies = rows.map(compileBody).sort((a, b) => a.id < b.id ? -1 : Number(a.id > b.id));
    for (const [index, a] of bodies.entries()) {
      for (const b of bodies.slice(index + 1)) {
        const [zA, zB] = [a.position_m[2], b.position_m[2]];
        requireValid(zA + a.height_m <= zB || zB + b.height_m <= zA || !footprintsOverlap(footprint(a), footprint(b)),
          `Impact bodies ${a.id} and ${b.id} overlap initially`);
      }
    }
    const sensors = range_sensors === undefined ? null : compileRangeSensors(range_sensors);
    this.#setup = { step: manifest.step_ns, duration: manifest.duration_ticks, dt: manifest.step_ns / SECOND_NS,
      material: { restitution, friction }, drag, damping, sensors };
    this.#bodies = bodies;
    this.#tick = 0;
    return this.#observe();
  }

  #observe() {
    const { step, sensors } = this.#setup;
    const agents = this.#bodies.map(({ inverse_mass_kg, inverse_inertia_kg_m2, ...body }) => ({ ...body,
      position_m: [...body.position_m], velocity_mps: [...body.velocity_mps], source_track_id: body.id, valid: true,
      ...(inverse_mass_kg === 0 ? { static: true } : { mass_kg: 1 / inverse_mass_kg }) }));
    const observation = { tick: this.#tick, time_ns: this.#tick * step, agents, signals: {}, closed_lane_ids: [], pending: {} };
    if (sensors) observation.range_measurements = sensors.sample(observation);
    return observation;
  }

  step(actions = {}) {
    requireValid(this.#setup && !this.done, "Call reset before stepping the impact world");
    requireValid(isRecord(actions) && Object.keys(actions).length === 0, "Impact benchmarks require empty actions");
    const { dt, step, duration, material, drag, damping } = this.#setup;
    const tick = this.#tick + 1;
    const events = [];
    let bodies = this.#bodies;
    let elapsed = 0;
    while (dt - elapsed > TIME_EPSILON_S) {
      const hit = nextImpact(bodies, dt - elapsed, material);
      if (!hit) {
        bodies = bodies.map(body => movesTo(body, dt - elapsed));
        break;
      }
      requireValid(events.length < MAX_IMPACTS_PER_TICK, `Impact solver did not finish tick ${tick}`);
      elapsed += hit.time_s;
      bodies = bodies.map(body => movesTo(body, hit.time_s));
      bodies[hit.i] = hit.impulse.first;
      bodies[hit.j] = hit.impulse.second;
      events.push(asContactEvent(hit, tick, this.#tick * step + Math.round(elapsed * SECOND_NS)));
    }
    this.#bodies = bodies.map(body => afterSurfaceResistance(body, dt, drag, damping));
    this.#tick = tick;
    const done = tick === duration;
    return { observation: this.#observe(), events, applied_actions: {}, done, end_reason: done ? "duration_reached" : null };
  }
}
