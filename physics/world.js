// Physics world: vehicle dynamics (tyres, suspension, powertrain) plus continuous box–box contact with
// impulses and crush damage. Each step is split into substeps; within a substep the tyre forces set the
// velocities, then the world advances to each time of impact in order, resolves it, and continues.
// Remaining overlaps (pushing, wedged vehicles) get a positional correction and an inelastic impulse.
//
// Output rows follow protocol-1 agent fields so the studio can render physics directly.

import { advance, contactKind, gap, impulse, kinetic, overlap, contactPoint, normalSpeedAt, pointVelocity, sweep } from "./rigid.js";
import { applyImpactDamage, damageRecord, emptyDamage } from "./damage.js";
import { physicsType, VehicleBody, vehicleSpec } from "./vehicle.js";
import { bodyBounds, createStructure, crushedOutline, depositCrush } from "./structure.js";
import { cornerEffects, splitWheel, structuralComponents } from "./components.js";
import { G } from "./weather.js";
import { nativeCore } from "./native-core.js";
import { NativePhysicsWorld } from "./native-world.js";
import { createImpactLedger } from "./impact-ledger.js";

const nativeContactGroup = nativeCore?.solveContactGroup;
const nativeDrift = nativeCore?.advanceRigidBodies;
const nativeBroadPhase = nativeCore?.collectCandidatePairs;
const nativeLooseMotion = nativeCore?.advanceLooseWheels;
if (nativeCore && typeof nativeContactGroup !== "function") {
  throw new Error("JUNCTION_NATIVE_CORE must export solveContactGroup");
}
if (nativeCore && typeof nativeDrift !== "function") throw new Error("JUNCTION_NATIVE_CORE must export advanceRigidBodies");
if (nativeCore && typeof nativeBroadPhase !== "function") throw new Error("JUNCTION_NATIVE_CORE must export collectCandidatePairs");
if (nativeCore && typeof nativeLooseMotion !== "function") throw new Error("JUNCTION_NATIVE_CORE must export advanceLooseWheels");
export const contactGroupBackend = nativeContactGroup ? "cpp" : "javascript";
export const broadPhaseBackend = nativeBroadPhase ? "cpp" : "javascript";

// Detachable wheel per vehicle class: mass (kg, wheel + tyre), diameter and tyre width (m). Typical values:
// passenger car 16–22 kg, van ~25 kg, truck/bus steel wheel with tyre 80–100 kg.
const WHEEL_PARTS = { car: [18, 0.65, 0.22], van: [24, 0.7, 0.23], bus: [90, 1.05, 0.3], truck: [90, 1.05, 0.3] };
// A loose wheel on asphalt: rolling resistance along its plane, sliding friction across it.
const LOOSE_ROLL_MU = 0.03;
const LOOSE_SLIDE_MU = 0.6;
const LOOSE_WHEEL_STRIDE = 6;
const defaultEnvironment = () => ({ mu: { peak: 1, slide: 0.8 } });
const STRUCTURAL_TYPES = new Set(["car", "van", "bus", "truck", "motorcycle", "bicycle"]);

// Side crush at a wheel position (m) that starts deflating the tyre, and that leaves it flat. Assumed values:
// a rim or sidewall struck through ~5 cm of side structure is commonly cut; ~20 cm means a destroyed wheel.
const WHEEL_CRUSH_M = 0.05;
const WHEEL_FLAT_CRUSH_M = 0.2;
const round = (value, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;

const CELL = 12;
const MAX_TOI = 32;
const SECOND_NS = 1e9;
const RESTING_SPEED = 0.25; // m/s (< 1 km/h: resting or sliding contact, not an impact)
// Impacts this close in time are one simultaneous event (a vehicle squeezed between two others): their impulses
// are solved together, so the result does not depend on which pair the sweep happened to list first.
const SIMULTANEOUS_S = 2e-4;
const GROUP_ITERATIONS = 200;
const pairKey = (a, b) => (a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`);

function solveNativeContactGroup(contacts) {
  const bodies = [...new Set(contacts.flatMap(({ a, b }) => [a, b]))];
  const indices = new Map(bodies.map((body, index) => [body, index]));
  const packedBodies = new Float64Array(bodies.length * 7);
  for (const [index, body] of bodies.entries()) {
    packedBodies.set([body.x, body.y, body.vx, body.vy, body.r, body.invMass, body.invInertia], index * 7);
  }
  const packedContacts = new Float64Array(contacts.length * 14);
  for (const [index, { a, b, hit, material }] of contacts.entries()) {
    packedContacts.set([indices.get(a), indices.get(b), hit.point[0], hit.point[1], ...hit.normal,
      material.restitution, material.friction], index * 14);
  }
  nativeContactGroup(packedBodies, packedContacts, GROUP_ITERATIONS);
  for (const [index, body] of bodies.entries()) if (body.invMass || body.invInertia) {
    const offset = index * 7;
    body.vx = packedBodies[offset + 2];
    body.vy = packedBodies[offset + 3];
    body.r = packedBodies[offset + 4];
  }
  return contacts.filter((c, index) => {
    const offset = index * 14;
    if (packedContacts[offset + 8] === 0) return false;
    c.jn = packedContacts[offset + 9];
    c.jt = packedContacts[offset + 10];
    c.vn0 = packedContacts[offset + 11];
    c.vt0 = packedContacts[offset + 12];
    c.dissipated = packedContacts[offset + 13];
    return true;
  });
}

export class PhysicsWorld {
  #broadPhaseState;

  #driftState;
  #movingBodies;
  #looseState;
  #pendingLoose = [];
  #native = nativeCore?.stepPhysicsWorld ? new NativePhysicsWorld() : null;
  #ledger = null;

  // deform: crushed outlines change later contacts (off = rigid boxes, as the core impact benchmark).
  // detach: wheels torn off by side crush become loose bodies (physics.objects).
  // materialOverrides: [{ agent_ids: [idA, idB], restitution?, friction? }].
  // The native path samples environment and restitutionFor at step start.
  constructor({ restitution = 0.2, friction = 0.3, substep = 0.01, tyres = true, environment = null, damage = true,
    restitutionFor = null, materialOverrides = [], deform = true, detach = true, accounting = false } = {}) {
    this.deform = deform;
    this.detach = detach;
    this.accounting = accounting;
    this.detachEvents = [];
    this.material = { restitution, friction };
    this.restitutionFor = restitutionFor;
    this.materialOverrides = materialOverrides;
    this.substep = substep;
    this.tyres = tyres;
    this.environment = environment ?? defaultEnvironment;
    this.damageEnabled = damage;
    this.bodies = new Map();
    this.time = 0;
    this.tick = 0;
    this.stats = { contacts: 0, pairs: 0, toi: 0, groups: 0, stepMs: 0 };
    // Energy removed by resting-contact and overlap-correction impulses in this step, per body pair.
    this.sustained = new Map();
  }

  // spec: { type, x, y, z, yaw, speed | vx, vy, r, length, width, height, mass, static, abs, preset overrides }
  add(id, spec) {
    let body;
    if (spec.static || spec.type === "object" && spec.mass === undefined) {
      body = { id, type: spec.type ?? "object", static: true, x: spec.x, y: spec.y, z: spec.z ?? 0, yaw: spec.yaw ?? 0,
        vx: 0, vy: 0, vz: 0, r: 0, length: spec.length, width: spec.width, height: spec.height ?? 2, invMass: 0, invInertia: 0 };
    } else {
      const overrides = {};
      for (const key of ["mass", "length", "width", "height", "inertia"]) if (spec[key] !== undefined) overrides[key] = spec[key];
      body = new VehicleBody(vehicleSpec(spec.type ?? "car", overrides), spec);
      body.id = id;
      body.abs = spec.abs ?? true;
      body.damage = emptyDamage();
      // Local structure and parts for road vehicles only (a pedestrian has no bumper, doors or suspension).
      body.structure = STRUCTURAL_TYPES.has(physicsType(body.spec.type)) ? createStructure(body) : null;
      body.pieces = null;
      body.detached = new Set();
    }
    if (this.bodies.has(id)) this.#native?.clearEffects(id);
    this.bodies.set(id, body);
    return body;
  }

  remove(id) {
    this.#native?.clearEffects(id);
    this.bodies.delete(id);
  }

  get(id) {
    return this.bodies.get(id);
  }

  setControl(id, control) {
    this.bodies.get(id)?.setControl?.(control);
  }

  // Kinematic override (e.g. lane height or a scripted teleport).
  setPose(id, pose) {
    const body = this.bodies.get(id);
    if (body) Object.assign(body, pose);
  }

  step(dt) {
    const started = performance.now();
    this.#ledger = this.accounting ? createImpactLedger(this.bodies) : null;
    this.sustained.clear();
    let result;
    if (this.#native) {
      const environments = this.environment === defaultEnvironment ? null : new Map();
      if (environments) {
        for (const body of this.bodies.values()) {
          const hasImpactMotion = body.type === "pedestrian" && nativeCore.readPhysicsRagdolls ||
            body.type === "motorcycle" && nativeCore.readPhysicsRiders;
          if (body.static || !(this.tyres || body.loose || hasImpactMotion)) continue;
          body.time = this.time;
          const env = this.environment(body);
          environments.set(body, { ...env, ...(env?.mu && { mu: { ...env.mu } }) });
        }
      }
      this.#native.sync(this.bodies, environments);
      this.#native.syncDamage(WHEEL_PARTS);
      this.#native.syncVehicles(environments);
      this.#native.beginStep(this, this.#ledger);
      result = this.#native.step(dt);
    } else {
      const events = [];
      const steps = Math.max(1, Math.round(dt / this.substep));
      const h = dt / steps;
      for (let i = 0; i < steps; i++) this.#substep(h, events);
      result = { events, sustained: this.#flushSustained(), faults: this.#faultEvents() };
    }
    const { events, sustained, faults } = result;
    const detached = this.detachEvents;
    this.detachEvents = [];
    const accounting = this.#ledger?.finish(events, sustained);
    this.#ledger = null;
    this.tick += 1;
    this.stats.stepMs = performance.now() - started;
    return { events, sustained, faults, detached, time: this.time, ...(accounting && { accounting }) };
  }

  #substep(h, events) {
    this.#pendingLoose.length = 0;
    for (const body of this.bodies.values()) {
      if (body.static) continue;
      body.time = this.time; // faults are timed on the world clock
      if (body.loose) {
        if (!nativeLooseMotion) {
          const prior = this.#ledger?.measure([body]);
          this.#looseStep(body, h);
          this.#ledger?.record("loose_ground", prior, [body]);
        }
        else {
          this.#pendingLoose.push(body);
          // User environment callbacks can inspect earlier bodies' already-updated velocities.
          if (this.environment !== defaultEnvironment) this.#advanceLoose(h);
        }
      } else if (this.tyres) {
        if (this.#pendingLoose.length) this.#advanceLoose(h);
        const env = { ...this.environment(body), integrate: false, abs: body.abs };
        const prior = this.#ledger?.measure([body]);
        body.step(h, env);
        this.#ledger?.record("tire_and_powertrain", prior, [body]);
      }
    }
    if (this.#pendingLoose.length) this.#advanceLoose(h);
    let remaining = h;
    let elapsed = 0;
    const pairs = this.#candidatePairs(h);
    this.stats.pairs = pairs.length;
    // Each pair is resolved by time of impact at most once per substep; persistent touching after that
    // (pushing, a rotating corner sliding in) is handled by #separate as resting contact.
    // Sweep every candidate pair once; after an impact only pairs touching the two bodies are re-swept
    // (everyone else kept moving freely, so their times of impact just shift by the elapsed time).
    // Sweeps look SIMULTANEOUS_S past the substep end, so an impact just after the boundary still joins the
    // simultaneous group of one just before it (otherwise grouping would depend on where substeps fall).
    const hits = [];
    for (const pair of pairs) {
      const hit = sweep(pair[0], pair[1], remaining + SIMULTANEOUS_S);
      if (hit) hits.push({ pair, at: hit.time, hit });
    }
    const resolved = new Set();
    for (let iteration = 0; iteration < MAX_TOI && hits.length; iteration++) {
      let earliest = Infinity;
      for (const row of hits) earliest = Math.min(earliest, row.at);
      if (earliest > h) break; // only look-ahead hits left: they belong to the next substep
      // Every impact within SIMULTANEOUS_S of the earliest, in a stable order (by body ids, not insertion order).
      const group = hits.filter(row => row.at <= earliest + SIMULTANEOUS_S)
        .sort((p, q) => pairKey(...p.pair).localeCompare(pairKey(...q.pair)));
      this.#move(earliest - elapsed);
      elapsed = earliest;
      remaining = h - elapsed;
      this.stats.toi += 1;
      const involved = new Set();
      for (const row of group) {
        resolved.add(row.pair);
        involved.add(row.pair[0]);
        involved.add(row.pair[1]);
      }
      // A cached hit is expressed at its own impact-time pose; group members are at most SIMULTANEOUS_S away from it.
      const resolvedEvents = group.length === 1
        ? [this.#resolve(group[0].pair[0], group[0].pair[1], group[0].hit, this.time + elapsed)]
        : this.#resolveGroup(group, this.time + elapsed);
      for (const event of resolvedEvents) if (event) events.push(event);
      for (let i = hits.length - 1; i >= 0; i--) {
        const [p, q] = hits[i].pair;
        if (involved.has(p) || involved.has(q)) hits.splice(i, 1);
      }
      // Re-sweep every pair touching the bodies just resolved, including those pairs themselves: after the impulse
      // their contact point is opening, so a new hit means a genuine re-contact (e.g. a rotating corner swinging
      // back) and is resolved as an impact here instead of by the end-of-substep overlap correction, which would
      // make the outcome depend on the substep length.
      for (const pair of pairs) {
        if (!(involved.has(pair[0]) || involved.has(pair[1]))) continue;
        const hit = sweep(pair[0], pair[1], remaining + SIMULTANEOUS_S);
        if (hit && (!resolved.has(pair) || hit.time > 0)) hits.push({ pair, at: elapsed + hit.time, hit });
      }
    }
    this.#move(remaining);
    this.#separate(pairs);
    this.time += h;
  }

  #materialFor(a, b) {
    if (!this.materialOverrides.length && !this.restitutionFor) return this.material;
    const material = { ...this.material, ...this.restitutionFor?.(a, b) };
    for (const { agent_ids: [first, second], restitution, friction } of this.materialOverrides) {
      if ((first === a.id && second === b.id) || (first === b.id && second === a.id)) {
        material.restitution = restitution ?? material.restitution;
        material.friction = friction ?? material.friction;
      }
    }
    return material;
  }

  #move(t) {
    if (t <= 0) return;
    if (nativeDrift) {
      const moving = this.#movingBodies ??= [];
      moving.length = 0;
      for (const body of this.bodies.values()) if (!body.static) moving.push(body);
      const count = moving.length;
      if (!count) return;
      const needed = count * 8;
      if (!this.#driftState || this.#driftState.length < needed) {
        this.#driftState = new Float64Array(Math.max(needed, 2 * (this.#driftState?.length ?? 0)));
      }
      const state = this.#driftState;
      for (let index = 0; index < count; index++) {
        const { x, y, z, yaw, vx, vy, vz = 0, r } = moving[index];
        state.set([x, y, z, yaw, vx, vy, vz, r], index * 8);
      }
      nativeDrift(state, count, t);
      for (let index = 0; index < count; index++) {
        const body = moving[index], at = index * 8;
        body.x = state[at];
        body.y = state[at + 1];
        body.z = state[at + 2];
        body.yaw = state[at + 3];
      }
      moving.length = 0;
      return;
    }
    for (const body of this.bodies.values()) {
      if (body.static) continue;
      body.x += body.vx * t;
      body.y += body.vy * t;
      body.z += (body.vz ?? 0) * t;
      body.yaw += body.r * t;
    }
  }

  // Broad phase on a uniform grid of swept bounding circles.
  #candidatePairs(h) {
    const list = [...this.bodies.values()];
    const radius = body => Math.hypot(body.length, body.width) / 2 + Math.hypot(body.vx, body.vy) * h + 0.05;
    if (nativeBroadPhase) return this.#nativeCandidatePairs(list, radius);
    const grid = new Map();
    list.forEach((body, index) => {
      const r = radius(body);
      const x0 = Math.floor((body.x - r) / CELL), x1 = Math.floor((body.x + r) / CELL);
      const y0 = Math.floor((body.y - r) / CELL), y1 = Math.floor((body.y + r) / CELL);
      for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) {
        const key = gx * 73856093 ^ gy * 19349663;
        let cell = grid.get(key);
        if (!cell) grid.set(key, cell = []);
        cell.push(index);
      }
    });
    const seen = new Set();
    const pairs = [];
    for (const cell of grid.values()) {
      for (let i = 0; i < cell.length; i++) for (let j = i + 1; j < cell.length; j++) {
        const a = list[cell[i]], b = list[cell[j]];
        if (a.static && b.static) continue;
        const key = cell[i] < cell[j] ? cell[i] * 1e6 + cell[j] : cell[j] * 1e6 + cell[i];
        if (seen.has(key)) continue;
        seen.add(key);
        // A part just torn off starts inside its own vehicle: that pair is ignored until they first separate.
        const loose = a.ignore === b.id ? a : b.ignore === a.id ? b : null;
        if (loose) {
          if (overlap(a, b)) continue;
          loose.ignore = null;
        }
        if (Math.hypot(a.x - b.x, a.y - b.y) > radius(a) + radius(b)) continue;
        if (Math.min(a.z + a.height, b.z + b.height) <= Math.max(a.z, b.z) && (a.vz ?? 0) === (b.vz ?? 0)) continue;
        pairs.push([a, b]);
      }
    }
    return pairs;
  }

  #nativeCandidatePairs(list, radius) {
    const stride = 8;
    const required = list.length * stride;
    if (!this.#broadPhaseState || this.#broadPhaseState.length < required) {
      this.#broadPhaseState = new Float64Array(Math.max(required, 2 * (this.#broadPhaseState?.length ?? 0)));
    }
    const state = this.#broadPhaseState;
    let indices;
    for (const [index, body] of list.entries()) {
      let ignoredIndex = -1;
      if (body.ignore != null) {
        indices ??= new Map(list.map((row, ordinal) => [row.id, ordinal]));
        ignoredIndex = indices.get(body.ignore) ?? -1;
      }
      state.set([body.x, body.y, body.z, body.height, body.vz ?? 0, radius(body), body.static ? 1 : 0, ignoredIndex], index * stride);
    }
    const rows = nativeBroadPhase(state, list.length, CELL);
    const pairs = [];
    for (let index = 0; index < rows.length; index += 3) {
      const first = rows[index], second = rows[index + 1], gate = rows[index + 2];
      const a = list[first], b = list[second];
      // This exact hull check can clear ignore even when the sweep would later reject the pair.
      const loose = a.ignore === b.id ? a : b.ignore === a.id ? b : null;
      if (loose) {
        if (overlap(a, b)) continue;
        loose.ignore = null;
      }
      if (gate === 0 || (gate === 2 && Math.hypot(a.x - b.x, a.y - b.y) > state[first * stride + 5] + state[second * stride + 5])) continue;
      pairs.push([a, b]);
    }
    return pairs;
  }

  #resolve(a, b, hit, time) {
    const material = this.#materialFor(a, b);
    const relative = Math.hypot(a.vx - b.vx, a.vy - b.vy);
    const kind = contactKind(a, b, hit.normal);
    const result = impulse(a, b, hit.point, hit.normal, material);
    return this.#report(a, b, hit, time, kind, relative, result);
  }

  // Contact event (and crush) for one resolved impulse. Slow re-contacts are resting contact, not impacts: their
  // energy goes to the sustained-contact ledger instead of a separate impact.
  #report(a, b, hit, time, kind, relative, result) {
    if (result.jn <= 0) return null;
    this.#ledger?.fixedContact(a, b, hit.point, hit.normal, result);
    if (result.closing < RESTING_SPEED) {
      this.#sustain(a, b, hit.point, hit.width, result);
      return null;
    }
    this.stats.contacts += 1;
    const event = {
      type: "contact", tick: this.tick, contact_time_ns: Math.round(time * SECOND_NS), agent_ids: [a.id, b.id],
      position_m: hit.point, normal_xy: hit.normal, kind, relative_speed_mps: relative, closing_speed_mps: result.closing,
      normal_impulse_ns: result.jn, tangent_impulse_ns: result.jt, dissipated_energy_j: result.dissipated,
    };
    if (this.damageEnabled) {
      const magnitude = Math.hypot(result.jn, result.jt);
      const damage = applyImpactDamage({ body: a, damage: a.damage, static: a.static }, { body: b, damage: b.damage, static: b.static },
        { point: hit.point, width: hit.width, dissipated: result.dissipated, impulse: magnitude });
      event.damage = damage;
      for (const [index, body] of [a, b].entries()) {
        if (damage[index]?.newly_disabled) body.disabled = true;
        this.#structuralDamage(body, damage[index], hit.point, hit.width, time);
      }
    }
    return event;
  }

  // One contact's crush energy on one body: deposited on the struck face at the contact (structure.js), the
  // crushed outline replaces the box for later contacts, and the parts at that place change state
  // (components.js). Wheel effects use the existing fault kinds (source "collision") so a fault that was there
  // before the crash and the crash damage share one id.
  #structuralDamage(body, result, point, width, time) {
    if (!result || body.static || !body.structure || !result.zone) return;
    const c = Math.cos(body.yaw), s = Math.sin(body.yaw);
    const dx = point[0] - body.x, dy = point[1] - body.y;
    const lx = dx * c + dy * s, ly = -dx * s + dy * c;
    if (!depositCrush(body.structure, result.zone, lx, ly, width, result.energy_j)) return;
    if (this.deform) {
      const shape = crushedOutline(body.structure);
      body.pieces = shape?.pieces ?? null;
    }
    const { components, corners } = structuralComponents(body.structure, body.spec);
    body.structuralParts = components;
    body.tyreResidual ??= {};
    for (const [wheel, corner] of Object.entries(corners)) {
      const component = `wheel-${wheel}`;
      // Tyre: deflates from 5 cm of crush at the wheel, flat at 20 cm. A further contribution only for a further
      // loss of ≥ 10 % pressure (one crash is many contacts) or for reaching flat.
      if (corner.crush >= WHEEL_CRUSH_M) {
        const residual = Math.max(0, 1 - corner.crush / WHEEL_FLAT_CRUSH_M);
        const previous = body.tyreResidual[wheel];
        if (previous === undefined || residual <= previous - 0.1 || (residual === 0 && previous > 0)) {
          body.tyreResidual[wheel] = residual;
          body.addFault({ id: `${body.id}:${component}:tyre`, kind: "tyre_deflation", component_id: component, source: "collision",
            residual_pressure: residual, start_s: time, onset_s: 0.3 });
        }
      }
      // A front suspension bent past half its range bends the steering linkage: angle and rate halved.
      if (wheel.startsWith("front") && corner.suspension < 0.5 && !body.steeringBent) {
        body.steeringBent = true;
        body.addFault({ id: `${body.id}:steering:collision`, kind: "steer_limited", component_id: "steering", source: "collision",
          max_angle_rad: body.spec.maxSteer * 0.5, rate_scale: 0.5, start_s: time });
      }
      if (this.detach && corner.detach && !body.detached.has(wheel)) this.#detachWheel(body, wheel, time);
    }
    body.corners = cornerEffects(corners, body.detached);
  }

  // Tear a wheel off: the vehicle loses the wheel's mass and inertia, and a loose body continues with the
  // velocity the wheel hub had (momentum bookkeeping in components.js splitWheel).
  #detachWheel(body, wheel, time) {
    const spec = body.spec;
    // Two-wheelers are not modelled as shedding a wheel (a frontal hit bends the fork instead).
    const part = WHEEL_PARTS[spec.type];
    if (!part || spec.lean) return;
    const [mass, diameter, tyreWidth] = part;
    if (spec.mass - mass < spec.mass * 0.5) return;
    const prior = this.#ledger?.measure([body]);
    const split = splitWheel(body, spec, wheel, part);
    spec.mass = split.vehicle.mass;
    spec.inertia = split.vehicle.inertia;
    body.invMass = 1 / spec.mass;
    body.invInertia = 1 / spec.inertia;
    body.vx = split.vehicle.vx; body.vy = split.vehicle.vy; body.r = split.vehicle.r;
    body.detached.add(wheel);
    const id = `${body.id}:wheel-${wheel}`;
    const w = split.wheel;
    const loose = { id, type: "object", kind: "detached_component", loose: true, ignore: body.id,
      x: w.x, y: w.y, z: body.z ?? 0, vz: 0, yaw: w.yaw, vx: w.vx, vy: w.vy, r: w.r,
      length: diameter, width: tyreWidth, height: diameter, mass_kg: mass, invMass: 1 / mass, invInertia: 1 / w.inertia,
      source_agent_id: body.id, source_component_id: `wheel-${wheel}`, physics_state: "moving", spawned_s: time };
    this.bodies.set(id, loose);
    this.#ledger?.record("detachment", prior, [body, loose]);
    this.detachEvents.push({ type: "component_detached", agent_id: body.id, component_id: `wheel-${wheel}`, object_id: id,
      mass_kg: mass, time_s: time });
  }

  // Loose parts on the ground: a wheel rolls along its plane (rolling resistance) and slides across it (tyre
  // rubber on the road surface: at most 0.6, less on wet or icy roads).
  #looseStep(body, h) {
    const c = Math.cos(body.yaw), s = Math.sin(body.yaw);
    let along = body.vx * c + body.vy * s, across = -body.vx * s + body.vy * c;
    const slow = (value, decel) => Math.sign(value) * Math.max(0, Math.abs(value) - decel * h);
    const slide = Math.min(LOOSE_SLIDE_MU, this.environment(body)?.mu?.slide ?? LOOSE_SLIDE_MU);
    along = slow(along, LOOSE_ROLL_MU * G);
    across = slow(across, slide * G);
    body.vx = along * c - across * s;
    body.vy = along * s + across * c;
    body.r = slow(body.r, 4);
    const moving = Math.hypot(body.vx, body.vy) > 0.05 || Math.abs(body.r) > 0.05;
    if (!moving) { body.vx = 0; body.vy = 0; body.r = 0; }
  }

  #advanceLoose(h) {
    const bodies = this.#pendingLoose;
    const prior = this.#ledger?.measure(bodies);
    const size = bodies.length * LOOSE_WHEEL_STRIDE;
    if (!this.#looseState || this.#looseState.length < size) {
      this.#looseState = new Float64Array(Math.max(size, (this.#looseState?.length ?? LOOSE_WHEEL_STRIDE) * 2));
    }
    const state = this.#looseState;
    for (let i = 0; i < bodies.length; i += 1) {
      const body = bodies[i], at = i * LOOSE_WHEEL_STRIDE;
      state[at + 3] = Math.cos(body.yaw);
      state[at + 4] = Math.sin(body.yaw);
      state[at] = body.vx;
      state[at + 1] = body.vy;
      state[at + 5] = this.environment(body)?.mu?.slide ?? LOOSE_SLIDE_MU;
      state[at + 2] = body.r;
    }
    nativeLooseMotion(state, bodies.length, h, G);
    for (let i = 0; i < bodies.length; i += 1) {
      const body = bodies[i], at = i * LOOSE_WHEEL_STRIDE;
      body.vx = state[at];
      body.vy = state[at + 1];
      body.r = state[at + 2];
    }
    this.#ledger?.record("loose_ground", prior, bodies);
    bodies.length = 0;
  }

  // physics.objects rows for loose parts (core: docs/physics-object-feed.md). The state follows the velocity at
  // the end of the step (a settled part that was just struck is moving again).
  objects() {
    const rows = [];
    for (const body of this.bodies.values()) {
      if (!body.loose) continue;
      body.physics_state = body.vx || body.vy || body.r ? "moving" : "settled";
      rows.push({ id: body.id, kind: body.kind, physics_state: body.physics_state, position_m: [body.x, body.y, body.z],
        yaw_rad: body.yaw, velocity_mps: [body.vx, body.vy, 0], length_m: body.length, width_m: body.width, height_m: body.height,
        mass_kg: body.mass_kg, source_agent_id: body.source_agent_id, source_component_id: body.source_component_id });
    }
    return rows;
  }

  // damage.components for a vehicle: structural parts, fault records and detached wheels merged by id.
  #components(body) {
    const out = new Map();
    for (const part of body.structuralParts ?? []) out.set(part.id, { ...part, sources: [...part.sources] });
    for (const part of body.faults?.components(this.time) ?? []) {
      const existing = out.get(part.id);
      if (!existing) { out.set(part.id, part); continue; }
      existing.sources = [...new Set([...existing.sources, ...part.sources])];
      existing.fault_ids = part.fault_ids;
      if (part.observed === false) { existing.state = "unknown"; existing.observed = false; delete existing.remaining_function; }
      else if (part.remaining_function < (existing.remaining_function ?? 1)) Object.assign(existing, { state: part.state, remaining_function: part.remaining_function });
    }
    for (const wheel of body.detached ?? []) {
      const id = `wheel-${wheel}`;
      const existing = out.get(id) ?? { id, kind: "wheel", sources: [] };
      existing.sources = [...new Set([...(existing.sources ?? []), "collision"])];
      // A missing wheel is visible from outside the vehicle, so it is reported even when the wheel's telemetry is
      // lost (the loose wheel is in physics.objects, whose source part must read "detached").
      const { observed, ...rest } = existing;
      void observed;
      out.set(id, { ...rest, state: "detached", remaining_function: 0 });
    }
    return [...out.values()];
  }

  // Fault events (vehicle_fault) for faults that started acting by the current time.
  #faultEvents() {
    const out = [];
    for (const body of this.bodies.values()) if (body.faults) out.push(...body.faults.update(this.time + 1e-9, body.id));
    return out;
  }

  /**
   * Simultaneous impacts: accumulated normal and friction impulses for all contacts of the group are iterated to
   * convergence (projected Gauss–Seidel with a Newton restitution target per contact), so the outcome does not
   * depend on the order the pairs are visited. Each contact's dissipated energy is the work of its own impulses,
   * −½·j·(v_before + v_after); the contact energies add up exactly to the group's kinetic-energy loss.
   */
  #resolveGroup(group, time) {
    this.stats.groups += 1;
    const contacts = group.map(({ pair: [a, b], hit }) => {
      const material = this.#materialFor(a, b);
      const [nx, ny] = hit.normal;
      const t = [-ny, nx];
      return { a, b, hit, material, n: hit.normal, t, kind: contactKind(a, b, hit.normal),
        relative: Math.hypot(a.vx - b.vx, a.vy - b.vy) };
    });
    const active = nativeContactGroup ? solveNativeContactGroup(contacts) : this.#solveGroupReference(contacts);
    const ids = [...new Set(group.flatMap(({ pair }) => [pair[0].id, pair[1].id]))].sort();
    // Freeze the work of every impulse before any damage report mutates the bodies.
    for (const c of active) if (c.dissipated === undefined) {
      const [vn1, vt1] = this.#relative(c);
      c.dissipated = -0.5 * (c.jn * (c.vn0 + vn1) + c.jt * (c.vt0 + vt1));
    }
    return active.map(c => this.#report(c.a, c.b, c.hit, time, c.kind, c.relative,
      { jn: c.jn, jt: c.jt, closing: -c.vn0, dissipated: c.dissipated, group: ids }));
  }

  #solveGroupReference(contacts) {
    for (const c of contacts) {
      const { a, b, hit, t } = c;
      const ra = [hit.point[0] - a.x, hit.point[1] - a.y];
      const rb = [hit.point[0] - b.x, hit.point[1] - b.y];
      const cross = (r, v) => r[0] * v[1] - r[1] * v[0];
      const mass = dir => a.invMass + b.invMass + a.invInertia * cross(ra, dir) ** 2 + b.invInertia * cross(rb, dir) ** 2;
      Object.assign(c, { ra, rb, mN: mass(hit.normal), mT: mass(t), jn: 0, jt: 0 });
      [c.vn0, c.vt0] = this.#relative(c);
    }
    const active = contacts.filter(c => c.vn0 < 0 && c.mN > 0);
    const apply = (c, dn, dt) => {
      const px = dn * c.n[0] + dt * c.t[0], py = dn * c.n[1] + dt * c.t[1];
      for (const [body, sign, r] of [[c.a, -1, c.ra], [c.b, 1, c.rb]]) {
        if (!body.invMass && !body.invInertia) continue;
        body.vx += sign * px * body.invMass;
        body.vy += sign * py * body.invMass;
        body.r += sign * (r[0] * py - r[1] * px) * body.invInertia;
      }
    };
    for (let iteration = 0; iteration < GROUP_ITERATIONS; iteration++) {
      let change = 0;
      for (const c of active) {
        const [vn] = this.#relative(c);
        const jn = Math.max(0, c.jn + (-c.material.restitution * c.vn0 - vn) / c.mN);
        const dn = jn - c.jn;
        c.jn = jn;
        apply(c, dn, 0);
        let dt = 0;
        if (c.material.friction > 0 && c.mT > 0) {
          const [, vt] = this.#relative(c);
          const limit = c.material.friction * c.jn;
          const jt = Math.max(-limit, Math.min(limit, c.jt - vt / c.mT));
          dt = jt - c.jt;
          c.jt = jt;
          apply(c, 0, dt);
        }
        change = Math.max(change, Math.abs(dn), Math.abs(dt));
      }
      const scale = Math.max(1, ...active.map(c => c.jn));
      if (change <= 1e-9 * scale) break;
    }
    return active;
  }

  // Relative normal and tangential velocity of b against a at the contact point.
  #relative(c) {
    const va = pointVelocity(c.a, c.hit.point), vb = pointVelocity(c.b, c.hit.point);
    const dv = [vb[0] - va[0], vb[1] - va[1]];
    return [dv[0] * c.n[0] + dv[1] * c.n[1], dv[0] * c.t[0] + dv[1] * c.t[1]];
  }

  #sustain(a, b, point, width, result) {
    if (!(result.dissipated > 0)) return;
    const key = pairKey(a, b);
    const row = this.sustained.get(key) ?? { a, b, energy: 0, impulse: 0, point, width: 0 };
    row.energy += result.dissipated;
    row.impulse += Math.hypot(result.jn, result.jt);
    row.point = point;
    row.width = Math.max(row.width, width ?? 0);
    this.sustained.set(key, row);
  }

  // One `contact_sustained` row per pair whose resting / overlap-correction impulses removed energy this step,
  // so every joule the contact solver takes out of the bodies is reported (and counted as crush energy).
  #flushSustained() {
    const rows = [];
    for (const [, row] of [...this.sustained].sort(([p], [q]) => p.localeCompare(q))) {
      const [a, b] = row.a.id < row.b.id ? [row.a, row.b] : [row.b, row.a];
      const event = { type: "contact_sustained", tick: this.tick, agent_ids: [a.id, b.id], position_m: row.point,
        dissipated_energy_j: row.energy, normal_impulse_ns: row.impulse };
      if (this.damageEnabled) {
        // damage[i] belongs to agent_ids[i].
        event.damage = applyImpactDamage({ body: a, damage: a.damage, static: a.static },
          { body: b, damage: b.damage, static: b.static },
          { point: row.point, width: row.width, dissipated: row.energy, impulse: 0, sustained: true });
        for (const [index, body] of [a, b].entries()) {
          if (event.damage[index]?.newly_disabled) body.disabled = true;
          this.#structuralDamage(body, event.damage[index], row.point, row.width, this.time);
        }
      }
      rows.push(event);
    }
    return rows;
  }

  // Positional correction for bodies left overlapping (pushing, wedging) and an inelastic impulse if still closing.
  #separate(pairs) {
    for (const [a, b] of pairs) {
      const hit = overlap(a, b);
      if (!hit || hit.depth < 0.005) continue;
      const total = a.invMass + b.invMass;
      if (total <= 0) continue;
      const correction = (hit.depth - 0.004) * 0.8;
      const [nx, ny] = hit.normal;
      const prior = this.#ledger?.measure([a, b]);
      a.x -= nx * correction * a.invMass / total;
      a.y -= ny * correction * a.invMass / total;
      b.x += nx * correction * b.invMass / total;
      b.y += ny * correction * b.invMass / total;
      this.#ledger?.record("penetration_correction", prior, [a, b]);
      const { point, width } = contactPoint(a, b, hit.normal);
      if (normalSpeedAt(a, b, point, hit.normal) < 0) {
        const result = impulse(a, b, point, hit.normal, { restitution: 0, friction: this.material.friction });
        this.#ledger?.fixedContact(a, b, point, hit.normal, result);
        this.#sustain(a, b, point, width, result);
      }
    }
  }

  observation({ wheelTelemetry = false } = {}) {
    const agents = [];
    for (const body of this.bodies.values()) {
      if (body.loose) continue; // loose parts are reported by objects()
      const row = {
        id: body.id, type: body.type, position_m: [body.x, body.y, body.z], yaw_rad: body.yaw,
        velocity_mps: [body.vx, body.vy, body.vz ?? 0], yaw_rate_rad_s: body.r, speed_mps: Math.hypot(body.vx, body.vy),
        length_m: body.length, width_m: body.width, height_m: body.height,
      };
      if (body.static) row.static = true;
      else {
        row.pitch_rad = body.pitch;
        row.roll_rad = body.roll;
        row.acceleration_mps2 = body.ax;
        const damage = damageRecord(body.damage);
        if (damage) row.damage = damage;
        if (body.telemetry?.skid) row.skid = body.telemetry.skid;
        // Crushed envelope in the same solver frame as the pose (body frame: front, left, up).
        if (body.structure?.version) row.body_bounds_m = bodyBounds(body.structure, body.pieces ?? crushedOutline(body.structure)?.pieces);
        // Part states (structural damage, faults, detached wheels) and per-wheel telemetry.
        const components = this.#components(body);
        if (components.length) row.components = components;
        if (components.length || wheelTelemetry && body.wheels?.length) {
          // Hidden telemetry comes from the fault records (a torn-off wheel reads "detached" in components, but its
          // telemetry stays hidden); a missing wheel has no tyre data.
          const hidden = new Set((body.faults?.components(this.time) ?? []).filter(item => item.observed === false).map(item => item.id));
          row.wheels = (body.wheels ?? []).map(wheel => {
            const gone = body.detached?.has(wheel.id);
            if (hidden.has(`wheel-${wheel.id}`)) return { id: wheel.id, observed: false, ...(gone ? { detached: true } : {}) };
            if (gone) return { id: wheel.id, detached: true };
            // Horizontal contact force in vehicle axes (forward, left), sampled in the last tyre substep.
            const out = { id: wheel.id, load_n: round(wheel.fz_n), force_body_n: [round(wheel.body_fx_n), round(wheel.body_fy_n)],
              pressure_ratio: round(wheel.pressure_ratio, 3),
              brake_capacity: round(wheel.brake_capacity, 3), saturation: round(wheel.saturation, 3), locked: wheel.locked,
              ...(wheel.toe_rad ? { toe_rad: round(wheel.toe_rad, 4) } : {}), ...(wheel.detached ? { detached: true } : {}) };
            // A lost brake circuit hides the brake state of its wheels only; the tyre data is still observed.
            if (hidden.has(`brake-${wheel.id.startsWith("front") ? "front" : "rear"}`)) { delete out.brake_capacity; out.brake_observed = false; }
            return out;
          });
        }
      }
      if (body.ragdollPose) {
        Object.assign(row, body.ragdollPose, { speed_mps: Math.hypot(...body.ragdollPose.velocity_mps.slice(0, 2)) });
      }
      agents.push(row);
    }
    return agents;
  }

  // A separated motorcycle operator has its own ballistic and sliding pose.
  riders() {
    return this.#native?.riders() ?? [];
  }

  kineticEnergy() {
    let total = 0;
    for (const body of this.bodies.values()) total += kinetic(body);
    return total;
  }

  // Configure a world like the core impact benchmark (research/impact-cli.mjs scenario objects).
  static fromImpactScenario(scenario, options = {}) {
    const { restitution = 0.2, friction = 0.2, bodies } = scenario.impact;
    const world = new PhysicsWorld({ restitution, friction, tyres: false, damage: true, ...options });
    for (const row of bodies) {
      const [x, y, z] = row.position_m;
      const [vx, vy] = row.velocity_mps ?? [0, 0, 0];
      world.add(row.id, { type: row.type, x, y, z, yaw: row.yaw_rad ?? 0, vx, vy, r: row.yaw_rate_rad_s ?? 0,
        length: row.length_m, width: row.width_m, height: row.height_m, mass: row.mass_kg, static: row.static,
        inertia: row.yaw_inertia_kg_m2 });
    }
    return world;
  }
}

export { advance, gap };
