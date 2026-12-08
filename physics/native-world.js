// Mirror the native world state for direct callers and protocol observations.
import { nativeCore } from "./native-core.js";
import { seamNormals } from "./rigid.js";
import { ragdollFrontKind, RAGDOLL_STATE_SIZE, readWorldRagdoll } from "./ragdoll.js";
import { physicsType } from "./vehicle.js";
import { STIFFNESS, severityOf } from "./damage.js";
import { isPristineStructure } from "./structure.js";
import { cornerEffects, decodeStructuralComponents } from "./components.js";
import { packVehicle, readVehicle, syncVehicleFaults, VEHICLE_INPUT, VEHICLE_OUTPUT } from "./native-vehicle.js";

const ZONES = ["front", "rear", "left", "right"];
const KINDS = ["object", "pedestrian", "rear_end", "head_on", "side"];
const RIDER_OUTCOMES = ["stayed", "fell_with_bike", "thrown_over", "thrown_aside"];
const RIDER_PHASES = ["attached", "airborne", "sliding", "rest"];
const NO_PART = [0, 0, 0];
const DAMAGE_FIELDS = ["crush_m", "energy_j", "width_energy"];

function decodeDamage(rows, at) {
  if (!rows[at]) return null;
  return { zone: ZONES[rows[at] - 1], crush_m: rows[at + 1], energy_j: rows[at + 2],
    delta_v_mps: rows[at + 3], disabled: !!rows[at + 4], newly_disabled: !!rows[at + 5] };
}

// Mirrors the body state and contact packet layouts in native/core/world.cpp.
const BODY_STRIDE = 19;
const CONTACT_STRIDE = 41;
const POSE = ["x", "y", "z", "yaw", "vx", "vy", "vz", "r"];
const BODY_FIELDS = [...POSE, "length", "width", "height", "invMass", "invInertia"];
const STATIC = 14, IGNORE = 15, LOOSE = 16, SLIDE = 17, CONVEX = 18;
const EMPTY = new Float64Array(0);

function packShape(body) {
  const pieces = body.convex ? [body.convex] : body.pieces;
  if (!pieces?.length) return EMPTY;
  const seams = body.convex ? [body.seams ?? []] : pieces.length > 1 ? seamNormals(pieces) : [[]];
  const data = [];
  for (const [i, piece] of pieces.entries()) {
    data.push(piece.length, seams[i].length);
    for (const [x, y] of piece) data.push(x, y);
    for (const [x, y] of seams[i]) data.push(x, y);
  }
  return Float64Array.from(data);
}

function contact(rows, at) {
  const [mode, first, second, elapsed, x, y, z, nx, ny, width, jn, jt, closing, dissipated, relative] =
    rows.subarray(at, at + 15);
  return { mode, first, second, elapsed, hit: { point: [x, y, z], normal: [nx, ny], width },
    result: { jn, jt, closing, dissipated }, relative };
}

export class NativePhysicsWorld {
  #handle = nativeCore.createPhysicsWorld();
  #bodies = [];
  #ids = [];
  #indices = new Map();
  #state = EMPTY;
  #shapes = [];
  #damage = [];
  #world;
  #ledger;
  #vehicleInput = EMPTY;
  #vehicleOutput = EMPTY;
  #hadFaults = [];
  #ragdolls = [];

  clearEffects(id) {
    const index = this.#indices.get(id);
    if (index !== undefined) nativeCore.setPhysicsEffectKind?.(this.#handle, index, -2);
  }

  #register(bodies) {
    let index = 0;
    if (bodies.size === this.#bodies.length) {
      for (const body of bodies.values()) {
        if (body !== this.#bodies[index] || body.id !== this.#ids[index]) break;
        index += 1;
      }
      if (index === bodies.size) return false;
    }
    this.#bodies = [...bodies.values()];
    this.#ids = this.#bodies.map(body => body.id);
    this.#indices = new Map(this.#ids.map((id, i) => [id, i]));
    nativeCore.setPhysicsBodyIds(this.#handle, this.#ids.map(String));
    if (nativeCore.setPhysicsEffectKind) {
      for (const [i, body] of this.#bodies.entries()) {
        let kind = ragdollFrontKind(body.type);
        if (kind < 0) kind = ragdollFrontKind(physicsType(body.type));
        if (body.type === "pedestrian") kind = 5;
        else if (body.type === "motorcycle") kind = 6;
        else if (body.type === "bicycle") kind = 7;
        if (kind >= 0) nativeCore.setPhysicsEffectKind(this.#handle, i, kind);
      }
    }
    this.#reserve();
    this.#shapes = [];
    this.#damage = [];
    this.#hadFaults = [];
    return true;
  }

  #reserve() {
    const count = this.#bodies.length * BODY_STRIDE;
    if (this.#state.length >= count) return;
    const next = new Float64Array(Math.max(count, this.#state.length * 2));
    next.set(this.#state);
    this.#state = next;
  }

  syncDamage(wheelParts) {
    for (const [index, body] of this.#bodies.entries()) {
      if (body.loose || (body.static && body.type !== "pedestrian")) continue;
      const { spec = {}, damage, structure } = body;
      const wheels = body.wheelIds ?? [];
      const detached = wheels.reduce((mask, wheel, i) => mask | (body.detached?.has(wheel) ? 1 << i : 0), 0);
      const stiffness = STIFFNESS[physicsType(body.type)] ?? STIFFNESS.car;
      const data = [Number(!!damage), Number(body.type === "pedestrian"), spec.mass ?? 0, spec.inertia ?? 0,
        spec.a ?? 0, spec.b ?? 0, spec.track ?? 0, spec.maxSteer ?? 0, Number(!!spec.lean),
        ...(wheelParts[spec.type] ?? NO_PART), detached, Number(!!body.steeringBent)];
      for (let i = 0; i < 4; i++) data.push(body.tyreResidual?.[wheels[i]] ?? -1);
      for (const zone of ZONES) data.push(...stiffness[zone]);
      for (const field of DAMAGE_FIELDS) for (const zone of ZONES) data.push(damage?.[field]?.[zone] ?? 0);
      data.push(damage?.delta_v_mps ?? 0, damage?.max_delta_v_mps ?? 0, damage?.impacts ?? 0, Number(!!damage?.disabled),
        Number(!!structure), structure?.length ?? 0, structure?.width ?? 0, structure?.version ?? 0);
      const prior = this.#damage[index];
      if (structure && !isPristineStructure(structure)) {
        for (const zone of ZONES) {
          const { coords, energy, crush } = structure.faces[zone];
          data.push(coords.length);
          for (let i = 0; i < coords.length; i++) data.push(coords[i], energy[i], crush[i]);
        }
      }
      if (!prior || data.length !== prior.data.length || data.some((v, i) => !Object.is(v, prior.data[i]))) {
        nativeCore.setPhysicsDamage(this.#handle, index, Float64Array.from(data));
        this.#damage[index] = { data };
      }
    }
  }

  syncVehicles(environments) {
    const count = this.#bodies.length * VEHICLE_INPUT;
    if (this.#vehicleInput.length < count) this.#vehicleInput = new Float64Array(count);
    for (const [i, body] of this.#bodies.entries()) {
      const at = i * VEHICLE_INPUT;
      if (!body.static && body.spec) packVehicle(this.#vehicleInput, at, body, environments?.get(body), body.abs ?? true);
      else this.#vehicleInput[at] = 0;
    }
    nativeCore.syncPhysicsVehicles(this.#handle, this.#vehicleInput);
    for (const [i, body] of this.#bodies.entries()) {
      if (body.static || !body.spec) continue;
      if (body.faults || this.#hadFaults[i]) syncVehicleFaults(this.#handle, i, body);
      this.#hadFaults[i] = !!body.faults;
    }
  }

  sync(bodies, environments) {
    const registered = this.#register(bodies);
    const state = this.#state;
    for (let i = 0, at = 0; i < this.#bodies.length; i += 1, at += BODY_STRIDE) {
      const body = this.#bodies[i];
      let dirty = registered;
      for (let j = 0; j < BODY_FIELDS.length; j += 1) {
        const key = BODY_FIELDS[j];
        const value = key === "vz" ? body.vz ?? 0 : body[key];
        if (!Object.is(value, state[at + 1 + j])) {
          state[at + 1 + j] = value;
          dirty = true;
        }
      }
      const fixed = body.static ? 1 : 0;
      const ignore = body.ignore == null ? -1 : this.#indices.get(body.ignore) ?? -1;
      const loose = body.loose ? 1 : 0;
      const slide = environments?.get(body)?.mu?.slide ?? 0.6;
      const convex = body.convex ? 1 : 0;
      dirty ||= state[at + STATIC] !== fixed || state[at + IGNORE] !== ignore ||
        state[at + LOOSE] !== loose || state[at + SLIDE] !== slide || state[at + CONVEX] !== convex;
      state[at + STATIC] = fixed;
      state[at + IGNORE] = ignore;
      state[at + LOOSE] = loose;
      state[at + SLIDE] = slide;
      state[at + CONVEX] = convex;
      state[at] = dirty ? 1 : 0;
      const shape = this.#shapes[i];
      if (!shape || shape.pieces !== body.pieces || shape.convex !== body.convex ||
          shape.seams !== body.seams || body.pieces || body.convex) {
        const data = packShape(body);
        if (!shape || data.length !== shape.data.length || data.some((value, j) => !Object.is(value, shape.data[j]))) {
          nativeCore.setPhysicsBodyShape(this.#handle, i, data);
        }
        this.#shapes[i] = { pieces: body.pieces, convex: body.convex, seams: body.seams, data };
      }
    }
    nativeCore.syncPhysicsBodies(this.#handle, state);
  }

  #read() {
    const state = this.#state;
    nativeCore.readPhysicsBodies(this.#handle, state);
    for (let i = 0, at = 0; i < this.#bodies.length; i += 1, at += BODY_STRIDE) {
      const body = this.#bodies[i];
      for (let j = 0; j < POSE.length; j += 1) {
        const key = POSE[j], value = state[at + 1 + j];
        if (!Object.is(body[key], value) && (key !== "vz" || body.vz !== undefined || value !== 0)) body[key] = value;
      }
      for (let j = POSE.length; j < BODY_FIELDS.length; j++) body[BODY_FIELDS[j]] = state[at + 1 + j];
      if (body.ignore != null && state[at + IGNORE] < 0 && this.#indices.has(body.ignore)) body.ignore = null;
    }
  }

  beginStep(world, ledger) {
    this.#world = world;
    this.#ledger = ledger;
    const { restitution, friction } = world.material;
    const materials = new Map();
    const add = (first, second, override) => {
      if (!override) return;
      if (first > second) [first, second] = [second, first];
      const key = first * this.#bodies.length + second;
      const prior = materials.get(key);
      materials.set(key, [first, second, override.restitution ?? prior?.[2] ?? restitution,
        override.friction ?? prior?.[3] ?? friction]);
    };
    if (world.restitutionFor) {
      for (let i = 0; i < this.#bodies.length; i += 1) {
        const a = this.#bodies[i];
        for (let j = i + 1; j < this.#bodies.length; j += 1) {
          const b = this.#bodies[j];
          if (!(a.static && b.static)) add(i, j, world.restitutionFor(a, b));
        }
      }
    }
    for (const override of world.materialOverrides) {
      const [a, b] = override.agent_ids;
      const first = this.#indices.get(a), second = this.#indices.get(b);
      if (first !== undefined && second !== undefined) add(first, second, override);
    }
    const overrides = materials.size ? Float64Array.from([...materials.values()].flat()) : EMPTY;
    const config = Float64Array.of(Number(world.damageEnabled), Number(world.deform), Number(world.detach),
      world.time, ...(ledger?.origin ?? [0, 0]));
    nativeCore.beginPhysicsStep(this.#handle, restitution, friction, Number(world.accounting), overrides, config);
  }

  #detached(a, index, time, wheelIndex, mass) {
    const wheel = a.wheelIds[wheelIndex], component = `wheel-${wheel}`, id = `${a.id}:${component}`;
    const loose = { id, type: "object", kind: "detached_component", loose: true, ignore: a.id,
      mass_kg: mass, invMass: 1 / mass, source_agent_id: a.id, source_component_id: component, physics_state: "moving", spawned_s: time };
    this.#world.bodies.set(id, loose);
    this.#bodies[index] = loose;
    this.#ids[index] = id;
    this.#indices.set(id, index);
    this.#shapes[index] = undefined;
    this.#damage[index] = undefined;
    this.#hadFaults[index] = false;
    this.#world.detachEvents.push({ type: "component_detached", agent_id: a.id, component_id: component,
      object_id: id, mass_kg: mass, time_s: time });
    return loose;
  }

  #readDamage() {
    const rows = nativeCore.readPhysicsDamage(this.#handle);
    let at = 0;
    while (at < rows.length) {
      const body = this.#bodies[rows[at++]];
      const [mass, inertia, disabled, dv, peak, impacts, detached, bent, version, shape, parts] = rows.subarray(at, at + 11);
      at += 11;
      const { damage, structure, spec } = body;
      spec.mass = mass;
      spec.inertia = inertia;
      Object.assign(damage, { disabled: !!disabled, delta_v_mps: dv, max_delta_v_mps: peak, impacts, severity: severityOf(peak) });
      const wheels = body.wheelIds;
      for (let i = 0; i < 4; i++) {
        const pressure = rows[at++];
        if (pressure >= 0 && wheels[i]) (body.tyreResidual ??= {})[wheels[i]] = pressure;
        if (detached & (1 << i)) body.detached.add(wheels[i]);
      }
      if (bent) body.steeringBent = true;
      for (const field of DAMAGE_FIELDS) {
        damage[field] ??= {};
        for (const zone of ZONES) damage[field][zone] = rows[at++];
      }
      const stiffness = STIFFNESS[physicsType(body.type)] ?? STIFFNESS.car;
      for (const zone of ZONES) {
        damage[zone] = Math.min(1, damage.crush_m[zone] / stiffness[zone][2]);
        const count = rows[at++];
        if (!count) continue;
        const { coords, energy, crush } = structure.faces[zone];
        coords.length = energy.length = crush.length = count;
        for (let i = 0; i < count; i++) {
          coords[i] = rows[at++]; energy[i] = rows[at++]; crush[i] = rows[at++];
        }
      }
      if (structure) structure.version = version;
      if (shape) {
        const numPieces = rows[at++], pieces = [];
        for (let i = 0; i < numPieces; i++) {
          const count = rows[at++], piece = [];
          for (let j = 0; j < count; j++) piece.push([rows[at++], rows[at++]]);
          pieces.push(piece);
        }
        body.pieces = pieces.length ? pieces : null;
      }
      if (parts) {
        const { components, corners } = decodeStructuralComponents(spec, rows.subarray(at, at + 24));
        body.structuralParts = components;
        body.corners = cornerEffects(corners, body.detached);
        at += 24;
      }
    }
  }

  #records(rows, start) {
    const events = [], sustained = [], faults = [];
    let spawned = false;
    const { tick, damageEnabled } = this.#world;
    for (let at = start; at < rows.length; at += CONTACT_STRIDE) {
      const mode = rows[at], a = this.#bodies[rows[at + 1]], second = rows[at + 2], time = rows[at + 3];
      if (mode === 3) {
        this.#detached(a, second, time, rows[at + 4], rows[at + 5]);
        spawned = true;
        continue;
      }
      if (mode === 4) {
        const component = `wheel-${a.wheelIds[second]}`;
        a.addFault({ id: `${a.id}:${component}:tyre`, kind: "tyre_deflation", component_id: component, source: "collision",
          residual_pressure: rows[at + 4], start_s: time, onset_s: 0.3 });
        continue;
      }
      if (mode === 5) {
        a.addFault({ id: `${a.id}:steering:collision`, kind: "steer_limited", component_id: "steering", source: "collision",
          max_angle_rad: rows[at + 4], rate_scale: 0.5, start_s: time });
        continue;
      }
      if (mode === 7) {
        this.#ledger?.nativeExchange(rows[at + 1], rows.subarray(at + 2, at + 7));
        continue;
      }
      if (mode === 8) {
        faults.push(a.faults.publish(a.faults.faults[second], time, a.id));
        continue;
      }
      const b = this.#bodies[second], { hit, result, relative } = contact(rows, at);
      if (mode === 2) this.#ledger?.penetrationCorrection(a, b, rows.subarray(at + 15, at + 33));
      if (mode !== 6) this.#ledger?.fixedContact(a, b, hit.point, hit.normal, result);
      if (mode !== 0 && mode !== 6) continue;
      const event = { type: mode === 6 ? "contact_sustained" : "contact", tick, agent_ids: [a.id, b.id],
        position_m: hit.point, dissipated_energy_j: result.dissipated, normal_impulse_ns: result.jn };
      if (mode === 0) Object.assign(event, { contact_time_ns: Math.round(time * 1e9), normal_xy: hit.normal,
        kind: KINDS[rows[at + 15]], relative_speed_mps: relative, closing_speed_mps: result.closing, tangent_impulse_ns: result.jt });
      if (damageEnabled) {
        event.damage = [decodeDamage(rows, at + 29), decodeDamage(rows, at + 35)];
        if (event.damage[0]?.newly_disabled) a.disabled = true;
        if (event.damage[1]?.newly_disabled) b.disabled = true;
      }
      (mode === 6 ? sustained : events).push(event);
    }
    if (spawned) this.#reserve();
    this.#read();
    this.#readDamage();
    sustained.sort((a, b) => a.agent_ids.join("|").localeCompare(b.agent_ids.join("|")));
    return { events, sustained, faults };
  }

  riders() {
    const data = nativeCore.readPhysicsRiders?.(this.#handle) ?? EMPTY;
    const rows = [];
    for (let at = 0; at < data.length; at += 13) {
      const [index, outcome, phase, x, y, z, yaw, vx, vy, vz, pitch, roll, airtime] = data.subarray(at, at + 13);
      const id = this.#bodies[index].id;
      if (!phase || this.#world.bodies.get(id) !== this.#bodies[index]) continue;
      rows.push({ id: `${id}-rider`, type: "pedestrian", source_vehicle_id: id, rider_role: "operator",
        outcome: RIDER_OUTCOMES[outcome], phase: RIDER_PHASES[phase], physics_state: phase === 3 ? "settled" : "moving",
        position_m: [x, y, z], velocity_mps: [vx, vy, vz], yaw_rad: yaw, pitch_rad: pitch, roll_rad: roll, airtime_s: airtime });
    }
    return rows;
  }

  step(dt) {
    const world = this.#world;
    const rows = nativeCore.stepPhysicsWorld(this.#handle, dt, world.substep, Number(world.tyres));
    const [pairs, toi, groups, time, lastStart] = rows.subarray(0, 5);
    const result = this.#records(rows, 5);
    for (const body of this.#ragdolls) delete body.ragdollPose;
    this.#ragdolls.length = 0;
    const ragdolls = nativeCore.readPhysicsRagdolls?.(this.#handle) ?? EMPTY;
    for (let at = 0; at < ragdolls.length; at += 5 + RAGDOLL_STATE_SIZE) {
      const [index, height, mass, heading, ground] = ragdolls.subarray(at, at + 5);
      const body = this.#bodies[index];
      body.ragdollPose = readWorldRagdoll(ragdolls.subarray(at + 5), height, mass, heading, ground);
      this.#ragdolls.push(body);
    }
    world.time = time;
    world.stats.pairs = pairs;
    world.stats.toi += toi;
    world.stats.groups += groups;
    world.stats.contacts += result.events.length;
    if (world.tyres) {
      const count = this.#bodies.length * VEHICLE_OUTPUT;
      if (this.#vehicleOutput.length < count) this.#vehicleOutput = new Float64Array(count);
      nativeCore.readPhysicsVehicles(this.#handle, this.#vehicleOutput);
    }
    for (const [index, body] of this.#bodies.entries()) {
      if (body.static) continue;
      if (body.loose) {
        if (body.spawned_s < lastStart) body.time = lastStart;
        body.physics_state = body.vx || body.vy || body.r ? "moving" : "settled";
      } else {
        body.time = world.tyres ? time : lastStart;
        if (world.tyres) readVehicle(this.#vehicleOutput, index * VEHICLE_OUTPUT, body);
      }
    }
    return result;
  }

}
