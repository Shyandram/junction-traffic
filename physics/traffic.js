// Bridge between a traffic engine and the physics: weather and road surface, the friction each vehicle
// gets, the limits drivers respect (sight distance, braking capability, wet headway), proper impacts with
// crush damage, post-crash sliding on real tyres, and skid marks.
//
// Agents only need the common fields { id, type, x, y, z, yaw, vx, vy, spin?, length, width, height,
// mass?, static?, road_class? }. Nothing here depends on the engine's internals.

import { legacyTable } from "../library/engine-tables.js";
import { applyImpactDamage, damageRecord, emptyDamage } from "./damage.js";
import { contactKind, contactPoint, impulse, overlap } from "./rigid.js";
import { physicsType, VehicleBody, vehicleSpec } from "./vehicle.js";
import { G, WeatherModel, localConditions, sightSpeedLimit, tyreFriction } from "./weather.js";

// Mass for an agent that carries none, from the library's legacy snapshot (`physics_traffic_mass`).
const DEFAULT_MASS = Object.fromEntries(Object.entries(legacyTable("physics_traffic_mass")).map(([type, row]) => [type, row.mass]));
const SKID_STROKES = 600; // tyre-track polylines kept for the renderer
const STROKE_POINTS = 160;

export class TrafficPhysics {
  constructor({ weather = {}, volumes = () => [], restitution = 0.15, friction = 0.35 } = {}) {
    this.weather = new WeatherModel(weather);
    this.ambient = this.weather.ambient();
    this.volumes = volumes;
    this.material = { restitution, friction };
    this.bodies = new Map(); // collided agents sliding on tyres
    this.damage = new Map();
    this.skids = [];          // [{ points: [[x, y], …], width, time }] — two strokes per skidding vehicle
    this.activeSkids = new Map(); // agent id → [leftStroke, rightStroke]
    this.skidVersion = 0;
    this.strokeId = 0;
    this.time = 0;
  }

  update(time, dt) {
    this.time = time;
    this.ambient = this.weather.update(time, dt);
    return this.ambient;
  }

  // Tyre friction for an agent at its current speed and place (surface, road class, local weather volumes).
  friction(agent, speed = Math.hypot(agent.vx ?? 0, agent.vy ?? 0)) {
    const local = localConditions(this.ambient, this.volumes(), [agent.x, agent.y, (agent.z ?? 0) + 1]);
    const roadClass = agent.road_class ?? null;
    const surface = roadClass === "tunnel" ? "dry" : this.ambient.surface;
    return tyreFriction(surface, speed, { waterFilmMm: roadClass === "tunnel" ? 0 : this.ambient.water_film_mm, roadClass, grip: local.grip });
  }

  // What a careful driver does with this weather: never outdrive the sight distance, brake within the
  // available friction, keep a longer gap on wet or icy roads and react a little later in poor visibility.
  driverLimits(agent, desiredSpeed) {
    const local = localConditions(this.ambient, this.volumes(), [agent.x, agent.y, (agent.z ?? 0) + 1.2]);
    const mu = this.friction(agent, desiredSpeed);
    const visibility = Math.min(local.visibility, this.ambient.visibility_m);
    // Drivers also slow down on a slippery road (observed: ≈ 5–10 % in rain, 20–40 % on snow and ice).
    const gripFactor = Math.min(1, 0.4 + 0.6 * Math.sqrt(Math.min(1, mu.peak)));
    const speedCap = Math.min(desiredSpeed * gripFactor, sightSpeedLimit(visibility, mu.peak, 1.2, 0.85));
    const wetness = Math.max(0, 1 - mu.peak);
    return {
      speedCap,
      // Lateral acceleration drivers accept in curves: comfort on dry roads, a margin below the friction limit otherwise.
      lateralAccel: Math.min(2.6, mu.peak * G * 0.45),
      maxBrake: mu.peak * G * 0.92, // ABS-limited deceleration
      maxAccel: Math.min(3.5, mu.peak * G * 0.6),
      headwayScale: 1 + wetness * 1.2 + (visibility < 200 ? 0.4 : 0),
      reactionExtra: visibility < 150 ? 0.4 : 0,
      mu, visibility,
    };
  }

  // Resolve a contact between two agents: a point impulse with friction at the true contact point,
  // spin from the eccentric impulse, Campbell crush damage. Mutates vx, vy, spin on both agents.
  // `normal` points from a to b. Returns fields to merge into the contact event.
  impact(a, b) {
    const bodyA = this.#asBody(a);
    const bodyB = this.#asBody(b);
    const hit = overlap(bodyA, bodyB);
    if (!hit) return null;
    const { point, width } = contactPoint(bodyA, bodyB, hit.normal);
    const before = [Math.hypot(bodyA.vx, bodyA.vy), Math.hypot(bodyB.vx, bodyB.vy)];
    const result = impulse(bodyA, bodyB, point, hit.normal, this.material);
    if (result.jn <= 0) return null;
    const damage = applyImpactDamage(
      { body: bodyA, damage: this.#damageOf(a), static: Boolean(a.static) },
      { body: bodyB, damage: this.#damageOf(b), static: Boolean(b.static) },
      { point, width, dissipated: result.dissipated, impulse: Math.hypot(result.jn, result.jt) });
    for (const [agent, body] of [[a, bodyA], [b, bodyB]]) {
      if (agent.static) continue;
      agent.vx = body.vx;
      agent.vy = body.vy;
      agent.spin = body.r;
      agent.v = Math.hypot(body.vx, body.vy);
      agent.damage = damageRecord(this.damage.get(agent.id));
    }
    return {
      kind: contactKind(bodyA, bodyB, hit.normal), position_m: point, normal_xy: hit.normal,
      closing_speed_mps: +result.closing.toFixed(3), normal_impulse_ns: +result.jn.toFixed(1), tangent_impulse_ns: +result.jt.toFixed(1),
      dissipated_energy_j: Math.round(result.dissipated), damage, delta_v_mps: before,
      disabled_ids: [a, b].filter((agent, index) => damage[index]?.newly_disabled).map(agent => agent.id),
    };
  }

  // Post-crash motion on real tyres: the vehicle slides, spins down and stops according to the road
  // friction (much further on wet roads or ice). Mutates the agent pose and velocity.
  slide(agent, dt) {
    let body = this.bodies.get(agent.id);
    if (!body) {
      body = new VehicleBody(vehicleSpec(agent.type === "pedestrian" ? "car" : agent.type, { mass: agent.mass ?? DEFAULT_MASS[physicsType(agent.type)] ?? 1500,
        length: agent.length, width: agent.width, height: agent.height }), { x: agent.x, y: agent.y, z: agent.z ?? 0, yaw: agent.yaw,
        vx: agent.vx ?? 0, vy: agent.vy ?? 0, r: agent.spin ?? 0 });
      body.disabled = true;
      this.bodies.set(agent.id, body);
    } else {
      // The engine may have pushed the wreck (separation); adopt its pose and velocity first.
      Object.assign(body, { x: agent.x, y: agent.y, yaw: agent.yaw, vx: agent.vx ?? body.vx, vy: agent.vy ?? body.vy, r: agent.spin ?? body.r });
    }
    const mu = this.friction(agent, body.speed);
    const x0 = body.x, y0 = body.y;
    const telemetry = body.step(dt, { mu, abs: false, wind_mps: this.ambient.wind_mps, wind_from_rad: this.ambient.wind_from_rad });
    Object.assign(agent, { x: body.x, y: body.y, yaw: body.yaw, vx: body.vx, vy: body.vy, spin: body.r, v: body.speed,
      pitch: body.pitch, roll: body.roll });
    // A sliding wreck leaves marks.
    if (body.speed > 1.5 && agent.type !== "pedestrian") this.#skid(agent);
    else this.activeSkids.delete(agent.id);
    void x0; void y0;
    return telemetry;
  }

  // Skid marks from hard braking of path-following vehicles (deceleration close to the friction limit).
  brakingMarks(agent, decel) {
    const speed = Math.hypot(agent.vx ?? 0, agent.vy ?? 0);
    const mu = speed >= 3 ? this.friction(agent, speed) : null;
    if (!mu || decel < mu.peak * G * 0.85) {
      this.activeSkids.delete(agent.id);
      return;
    }
    this.#skid(agent);
  }

  release(id) {
    this.bodies.delete(id);
    this.damage.delete(id);
    this.activeSkids.delete(id);
  }

  // Tyre marks for the renderer: [{ id, points, width, time }] (oldest first, capped; `time` = last extended);
  // skidVersion bumps on change.
  skidMarks() {
    return this.skids;
  }

  // Extend (or start) the two rear-tyre tracks of a skidding vehicle.
  #skid(agent) {
    const c = Math.cos(agent.yaw ?? 0), s = Math.sin(agent.yaw ?? 0);
    const half = Math.max(0.3, (agent.width ?? 1.8) / 2 - 0.25);
    const back = (agent.length ?? 4.5) * 0.3;
    const wheels = agent.type === "motorcycle" || agent.type === "bicycle" ? [0] : [half, -half];
    let strokes = this.activeSkids.get(agent.id);
    if (!strokes || strokes.length !== wheels.length || strokes[0].points.length >= STROKE_POINTS) {
      strokes = wheels.map(() => ({ id: ++this.strokeId, points: [], width: agent.type === "motorcycle" ? 0.12 : 0.22, time: this.time }));
      this.skids.push(...strokes);
      this.activeSkids.set(agent.id, strokes);
      if (this.skids.length > SKID_STROKES) {
        const dropped = this.skids.splice(0, this.skids.length - SKID_STROKES);
        for (const [id, active] of this.activeSkids) if (active.some(stroke => dropped.includes(stroke))) this.activeSkids.delete(id);
      }
    }
    wheels.forEach((offset, index) => {
      const point = [agent.x - c * back - s * offset, agent.y - s * back + c * offset, agent.z ?? 0];
      const stroke = strokes[index];
      const last = stroke.points.at(-1);
      if (!last || Math.hypot(point[0] - last[0], point[1] - last[1]) > 0.25) stroke.points.push(point);
      stroke.time = this.time;
    });
    this.skidVersion++;
  }

  #damageOf(agent) {
    if (agent.static) return null;
    let damage = this.damage.get(agent.id);
    if (!damage) this.damage.set(agent.id, damage = emptyDamage());
    return damage;
  }

  #asBody(agent) {
    const mass = agent.static ? Infinity : agent.mass ?? DEFAULT_MASS[physicsType(agent.type)] ?? 1500;
    const length = agent.length ?? 4.5, width = agent.width ?? 1.8;
    const inertia = mass * (length * length + width * width) / 12;
    return {
      id: agent.id, type: agent.static ? "object" : agent.type, x: agent.x, y: agent.y, z: agent.z ?? 0, yaw: agent.yaw ?? 0,
      vx: agent.vx ?? 0, vy: agent.vy ?? 0, r: agent.spin ?? 0, length, width, height: agent.height ?? 1.5,
      invMass: Number.isFinite(mass) ? 1 / mass : 0, invInertia: Number.isFinite(inertia) ? 1 / inertia : 0,
    };
  }
}
