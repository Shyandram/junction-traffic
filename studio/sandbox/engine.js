// Junction Studio sandbox engine. Independent of the research core: a compact closed-loop model that
// reflects the scene map faithfully and makes interactions explicit:
//   - longitudinal: IDM car following with virtual stops (signals, STOP, yielding, crosswalks)
//   - swerving (閃車): pass a blocking object inside the lane, on the right (motorcycles) or by
//     borrowing the opposite/adjacent lane after an oncoming/lag gap check, then return
//   - meeting (會車) on narrow two-way roads: width check, squeeze, or one party yields at a wide spot
//     (downhill yields, then the one closer to a spot), with reversing as a last resort
//   - junctions: conflict points between movements with signal, turn and first-come priority
//   - contacts: OBB overlap with z separation, impulse response, wrecks that block and are cleared
//   - physics (settings.physics "full", ../../physics): point impulses with friction and spin, Campbell
//     crush damage and disabled vehicles, wrecks sliding on real tyres, weather → road friction, sight
//     distance and headway, skid marks
// Output follows protocol 1 (scene + frame observation) so the same 3D view, panels and JSONL tools read it.
import { TrafficPhysics } from "../../physics/traffic.js";
import { buildRoutePath, pointInPolygon, segmentIntersection } from "./path.js";
import { FIDELITY, NO_PASSENGERS, VEHICLE, buildVariantTable, driverProfile, drawBody, drawLength, mulberry32, pickType } from "./profiles.js";
import { BIKE_SLIDE_MU, LYING_BOUNDS, RIDER_SLIDE_MU, chooseRiderOutcome, impactSide, launchRider, otherKind, stepRider } from "./rider.js";
import { DirectorControl } from "./directors.js";
import { LIBRARY } from "../../library/index.js";
import { FRICTION_LIMIT_ZETA, brakingCapability, createEngineStream, engineSequence, engineUniform } from "../../library/behaviour/index.js";
import { DRY_PEAK_MU } from "../../physics/weather.js";
import { resolveBehaviourLegacy } from "../../physics/behaviour-legacy.js";
import { REAR_AXLE, advanceAgent, constantBands, createKinState, inHomeCorridor, inSweptBand, itemLeaveGeom, kinLean, kinOf, lateralBands, lateralPrefilter,
  leavingGap, onLeavingSide, overlapsOutline, ownExtent, probeSweep, reachable, vehicleGeometry, whollyLeaving } from "./kinematics.js";
import { TrafficRules, turnOf } from "./rules.js";
import { weatherOptions } from "./scenarios.js";

export const DT = 0.05;
const HISTORY_SECONDS = 2.5;
const MAX_FRAMES = 24000;
const G = 9.81;

// G27 1b (D11): in "off" a scenario's create() gets this instead of a random stream; no built-in scene draws there.
const CREATE_MUST_NOT_DRAW = () => { throw new Error("scenario create() must not draw (D11)"); };
// In "off" every draw of an agent is keyed by its drawKey (the subject of the engine-stream draw); a missing key is a bug.
const requireDrawKey = drawKey => {
  if (typeof drawKey !== "string" || drawKey === "") throw new Error(`a draw needs the agent's drawKey in "off" (D11), got ${JSON.stringify(drawKey)}`);
  return drawKey;
};

// Representative width and length per class (motorcycle, car, heavy) for narrow-road reservations.
const CLASS_WIDTH = [0.8, 1.9, 2.6];
const CLASS_LENGTH = [2.0, 5.0, 11.0];
// Wait reasons of vehicles that are only waiting (not obstructions to drive around).
const WAITING = new Set(["signal", "queue", "yield", "box", "stop_sign", "crosswalk", "meeting", "blocked", "oncoming", "pedestrian",
  "single_lane_control", "police"]); // the last two: held by a flagger or a police officer (directors.js)
const QUEUE_FILTER_SPEED = 4;
// Wait reasons that mean "physically held by the vehicle in front".
const PHYSICAL = new Set(["queue", "oncoming", "box"]);
// Keep crosswalks clear (studio/README.md, junction section). A vehicle's body at rest must clear a crosswalk by
// this much (assumed, needs source: a half-metre of daylight between bumper and the marked edge).
const CROSSWALK_CLEAR_M = 0.5;
// Where a vehicle held off a crosswalk stops when no stop line governs it: 1.0 m short of the marked edge, as for a
// vehicle giving way to a pedestrian below (assumed, needs source).
const CROSSWALK_HOLD_M = 1.0;
// How far outside the marked crossing a pedestrian goes to get around the end of a standing vehicle
// (assumed, needs source). The way keeps the person's half width + 0.12 m (about 0.37 m) from the body plus a 0.1 m
// margin (wayAcross), so rounding the end of a 4.5 m car centred across the 3 m crossing takes about 1.22 m outside
// the marking. With 1.5 m a car up to about 4.85 m long is rounded with that margin, and up to about 5.25 m with
// less (wayAcross takes a free stretch of 0.2 m or less at its midpoint); a heavy vehicle or bus is not.
export const PEDESTRIAN_REACH_M = 1.5;
// Distance a pedestrian waiting for a vehicle keeps from its body (standing / moving vehicle), stepping back along
// the crossing at PEDESTRIAN_STEP_BACK_MPS when closer (all assumed, needs source). The step back stops where the
// step check in decidePedestrian would no longer hold the person.
const PEDESTRIAN_STAND_OFF_M = 0.4;
const PEDESTRIAN_STAND_OFF_MOVING_M = 1.0;
const PEDESTRIAN_STEP_BACK_MPS = 1.0;
// Speed at which a vehicle edges past a pedestrian standing beside its body who waits for it (assumed: walking pace).
const PEDESTRIAN_PASS_MPS = 1.0;
// Room kept from that pedestrian while edging past: the body widened by 0.05 m a side (assumed). A person beside the
// flank is a constraint for the leader check while within 0.2 m of it (the corridor margin), so the padding must be
// smaller than that for the rule ever to apply on a straight path.
const PEDESTRIAN_PASS_PAD_M = 0.1;

// Wait reasons of a director's stop (directors.js): the swerve creep must not run through one.
const DIRECTOR_STOPS = new Set(["single_lane_control", "police"]);
// Lateral dynamics (integrate()): vd ≤ ratio·v up to cap (heading geometry, about 35° crab for motorcycles, 25° for the
// rest), no sideways motion below minV unless edging (shuffle cap), desired vd = gain × the distance to the target,
// lateral acceleration ≤ ramp, and the body yawed about its centre by crab = atan2(vd, max(v, crabV)).
export const LATERAL = { ratio: { motorcycle: 0.7, other: 0.47 }, cap: { motorcycle: 1.5, other: 1.0 }, shuffle: { motorcycle: 0.8, other: 0.3 },
  minV: 0.2, gain: 1.1, ramp: 1.6, crabV: 1.5 };
// How far the trailing side of a pass can close on a stationary neighbour lying wholly on the side the move leaves
// (fix round 4 ruling, the moving-away exemption; fix round 5 ruling) [選擇]: an upper bound over the pass's own
// control schedules, not over every schedule integrate() allows. Margin analysis (stress 1200 seed 3, t = 320.05): the
// swept band `min(d, target) − width/2 − 0.25` refused car west-26 (body edge −0.648) for rider west-53 (edge −0.891):
// a real gap of 0.243 m, an "overlap" of 0.007 m made by the 0.25 m margin on the side being left. The centre only
// moves toward the target; what comes back is the outline as integrate() yaws the body about its centre by
// ψ = atan2(vd, max(|v|, crabV)): a point at station u on the trailing side shifts toward the neighbour by
// −u·sin ψ − (w/2)(1 − cos ψ), less the centre's own progress Δd. The bound clips the yawed outline to the stations
// beside the neighbour (the yaw also shortens the body along the lane, so more of it is beside) and runs integrate()'s
// own lateral law (LATERAL caps, shuffle on and off, ramp, desired = gain × the distance to the target) from the
// present v and vd over these schedules: a constant acceleration (0, the creep floor 0.5, integrate()'s cap
// 1.3 × profile a) held for SWING_HOLDS seconds, then braking at the comfortable b or at bMax to a stop and standing.
// Why not a true bound: the rear-half swing comes from integrate()'s centre-pivot yaw (a real vehicle yaws about its
// rear axle, so only the rear overhang comes back). Over arbitrary schedules a car's rear half can close 0.6–0.8 m
// wherever the neighbour lies (creep below minV with no lateral motion, then accelerate: +0.58 m over this bound on
// the seed-3 car; a piecewise-random schedule: +0.101 m; directors.test.mjs reports these), and the true bound
// (task-4-report.md, fix round 5) refuses those passes and starves the road (stress 1200 seed 3, calm 14, stress
// 1500/600 seed 1). Arbitrary schedules can therefore exceed this bound; any contact that results is caught by the
// T1 in-zone contact gates. The rear-axle pivot (and the band margin on the side being left) is a later engine goal.
// Assumes forward motion and road edges that do not clamp d before the target (passOption keeps the target inside).
export const SWING_HOLDS = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.8, 1.0, 1.25, 1.5, 2.0, 3.0, Infinity];
const SWING_STEPS = 400;
export function trailingClosing(mover, object, target) {
  const kind = mover.type === "motorcycle" ? "motorcycle" : "other";
  const halfL = mover.length / 2, halfW = mover.width / 2, toward = target > mover.d ? 1 : -1;
  const range = Math.abs(target - mover.d), lo = object.ds - object.halfLon, hi = object.ds + object.halfLon;
  if (hi <= -halfL) return 0; // wholly behind the body
  const p = mover.profile ?? {};
  // D14: p.b is comfort_decel_mps2 (the comfortable deceleration); p.bMax is max_decel_mps2 (the capability). Identifiers keep their names (R8).
  const top = 1.3 * Math.max(p.a ?? 0, 0.5), b = p.b ?? 0, bMax = Math.max(p.bMax ?? 0, b);
  // The body outline (centre advanced x, moved toward the target, yawed by ψ), clipped to the stations beside the
  // neighbour: the largest shift of an outline point past the starting trailing edge −w/2 (linear along each side, so
  // taken at the clipped ends).
  const corners = [[-halfL, -halfW], [halfL, -halfW], [halfL, halfW], [-halfL, halfW]];
  const swing = (x, moved, v, vd) => {
    const psi = Math.atan2(vd, Math.max(Math.abs(v), LATERAL.crabV)), c = Math.cos(psi), sn = Math.sin(psi);
    const pts = corners.map(([u, l]) => [x + u * c - l * sn, moved + u * sn + l * c]);
    let most = -Infinity;
    for (let i = 0; i < 4; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % 4];
      let t1 = 0, t2 = 1;
      if (x2 === x1) { if (x1 < lo || x1 > hi) continue; } else {
        const ta = (lo - x1) / (x2 - x1), tb = (hi - x1) / (x2 - x1);
        t1 = Math.max(0, Math.min(ta, tb)); t2 = Math.min(1, Math.max(ta, tb));
        if (t1 > t2) continue;
      }
      for (const k of [t1, t2]) most = Math.max(most, -halfW - (y1 + k * (y2 - y1)));
    }
    return most;
  };
  let worst = swing(0, 0, mover.v, (mover.vd ?? 0) * toward);
  for (const shuffle of [false, true]) for (const accel of [0, 0.5, top]) for (const hold of SWING_HOLDS)
    for (const brake of Number.isFinite(hold) ? [b, bMax] : [0]) {
      if (brake <= 0 && Number.isFinite(hold)) continue;
      let v = Math.max(0, mover.v), vd = (mover.vd ?? 0) * toward, x = 0, moved = 0;
      for (let step = 0; step < SWING_STEPS; step++) {
        const a = step * DT < hold ? accel : -brake;
        const next = Math.max(0, v + a * DT);
        x += (v + next) / 2 * DT;
        v = Math.abs(next) < 1e-3 ? 0 : next;
        if (hi - x <= -halfL) break; // the neighbour is behind the body
        let maxLat = v < LATERAL.minV ? 0 : Math.min(LATERAL.cap[kind], v * LATERAL.ratio[kind]);
        if (shuffle) maxLat = Math.max(maxLat, LATERAL.shuffle[kind]);
        vd += clamp(clamp((range - moved) * LATERAL.gain, -maxLat, maxLat) - vd, -LATERAL.ramp * DT, LATERAL.ramp * DT);
        moved += vd * DT;
        worst = Math.max(worst, swing(x, moved, v, vd));
        if (v === 0 && Math.abs(vd) < 1e-4) break;
      }
    }
  return Math.max(0, worst);
}
const laneWidthOf = lane => Number.isFinite(lane?.width_m) ? lane.width_m : 3.5;
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

function idm(v, v0, a, b, T, s0, gap = Infinity, leaderSpeed = 0) {
  // (v/v0)⁴ by multiplication: Math.pow's last bit differs between V8 versions (G31, determinism.test.mjs).
  const ratio = Math.max(0, v) / Math.max(0.1, v0), squared = ratio * ratio;
  const free = 1 - squared * squared;
  if (!Number.isFinite(gap)) return a * free;
  const dv = v - leaderSpeed;
  const desired = s0 + Math.max(0, v * T + v * dv / (2 * Math.sqrt(a * b)));
  const s = Math.max(0.05, gap);
  return a * (free - (desired / s) ** 2);
}

function turnPriority(movement) {
  if (Number.isFinite(movement.priority)) return movement.priority;
  const path = movement.path_m;
  if (!(path?.length >= 2)) return 2;
  const start = Math.atan2(path[1][1] - path[0][1], path[1][0] - path[0][0]);
  const end = Math.atan2(path.at(-1)[1] - path.at(-2)[1], path.at(-1)[0] - path.at(-2)[0]);
  const turn = wrap(end - start);
  if (Math.abs(turn) < 0.5) return 2;
  return turn < 0 ? 1 : 0; // right turns before left turns in right-hand traffic
}

function signalStateAt(program, time) {
  if (!program) return "unknown";
  const total = program.cycle.reduce((sum, [, duration]) => sum + duration, 0);
  let t = ((time + (program.offset ?? 0)) % total + total) % total;
  for (const [state, duration] of program.cycle) {
    if (t < duration) return state;
    t -= duration;
  }
  return program.cycle.at(-1)[0];
}

// Distance along polyline `path` to its first point within `reach` of polyline `other` (sampled every 0.5 m);
// the path length when they never come that close.
function convergeAt(path, other, reach = 2.8) {
  const distanceTo = (px, py) => {
    let best = Infinity;
    for (let i = 0; i < other.length - 1; i++) {
      const [x0, y0] = other[i], [x1, y1] = other[i + 1];
      const dx = x1 - x0, dy = y1 - y0;
      const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(px - x0 - dx * t, py - y0 - dy * t));
    }
    return best;
  };
  let travelled = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const [x0, y0] = path[i], [x1, y1] = path[i + 1];
    const length = Math.hypot(x1 - x0, y1 - y0);
    for (let s = 0; s < length; s += 0.5) {
      if (distanceTo(x0 + (x1 - x0) * s / length, y0 + (y1 - y0) * s / length) < reach) return travelled + s;
    }
    travelled += length;
  }
  return travelled;
}

// Separating-axis test between two oriented boxes (x, y, yaw, length, width). Returns { depth, normal } or null.
function satOverlap(a, b) {
  const ac = Math.cos(a.yaw), as = Math.sin(a.yaw), bc = Math.cos(b.yaw), bs = Math.sin(b.yaw);
  const ahl = a.length / 2, ahw = a.width / 2, bhl = b.length / 2, bhw = b.width / 2;
  const dx = b.x - a.x, dy = b.y - a.y;
  let depth = Infinity, nx = 0, ny = 0;
  const axes = [ac, as, -as, ac, bc, bs, -bs, bc];
  for (let i = 0; i < 8; i += 2) {
    const ux = axes[i], uy = axes[i + 1];
    const ra = ahl * Math.abs(ac * ux + as * uy) + ahw * Math.abs(-as * ux + ac * uy);
    const rb = bhl * Math.abs(bc * ux + bs * uy) + bhw * Math.abs(-bs * ux + bc * uy);
    const center = dx * ux + dy * uy;
    const overlap = ra + rb - Math.abs(center);
    if (overlap <= 0) return null;
    if (overlap < depth) {
      depth = overlap;
      nx = center >= 0 ? ux : -ux;
      ny = center >= 0 ? uy : -uy;
    }
  }
  return { depth, normal: [nx, ny] };
}

// Uniform spatial hash with numeric cell keys; buckets are reused between steps.
class SpatialGrid {
  constructor(cell) {
    this.cell = cell;
    this.cells = new Map();
    this.used = [];
  }

  clear() {
    for (const bucket of this.used) bucket.length = 0;
    this.used.length = 0;
  }

  insert(object) {
    const key = (Math.floor(object.x / this.cell) + 32768) * 65536 + Math.floor(object.y / this.cell) + 32768;
    let bucket = this.cells.get(key);
    if (!bucket) this.cells.set(key, bucket = []);
    if (!bucket.length) this.used.push(bucket);
    bucket.push(object);
  }

  // Objects in cells overlapping the square of half-size radius around (x, y), appended to out.
  near(x, y, radius, out = []) {
    const cell = this.cell;
    const x0 = Math.floor((x - radius) / cell) + 32768, x1 = Math.floor((x + radius) / cell) + 32768;
    const y0 = Math.floor((y - radius) / cell) + 32768, y1 = Math.floor((y + radius) / cell) + 32768;
    for (let i = x0; i <= x1; i++) {
      for (let j = y0; j <= y1; j++) {
        const bucket = this.cells.get(i * 65536 + j);
        if (bucket) for (let k = 0; k < bucket.length; k++) out.push(bucket[k]);
      }
    }
    return out;
  }
}

export class SandboxWorld {
  // `library` replaces the parameter library for variant bodies (tests); it is an argument, not a setting, because
  // settings are recorded with experiments and posted to the worker. `allowPolice` likewise: police at a junction is
  // built but not released (Task 12 ruling: the G20 lock target is unmet under police), so directors.js rejects a
  // junction director ("police_disabled") unless a test or a measurement script opts in here. No setting, rules
  // patch or worker message reaches it.
  // G26 (plan Task 3): settings.kinematics === "rear-axle" switches on the rear-axle kinematics (kinematics.js; default
  // off, G26-D24 (b); read here only and not in COMMON_SETTINGS, P3). `lateralArm: "diagnostic"` is the D12 diagnostic
  // arm, a constructor option like allowPolice (P4), effective only with the flag on.
  // G27 1b (Ruling R1): settings.behaviourLegacy "pre-g27" keeps the mulberry32 streams bit for bit; "off" draws every engine
  // draw from the D11 engine streams (engine-streams.js of the behaviour library) by purpose, subject and event key, so a draw no
  // longer depends on call order. An absent key reads JUNCTION_BEHAVIOUR_LEGACY unless `useEnvLegacy` is false (entry points
  // that write records, R6). `legacy`, `streams` and the agents' `drawKey` are never part of the scene, frames or metrics.
  constructor(definition, settings, { library, allowPolice = false, lateralArm = null, useEnvLegacy = true } = {}) {
    this.definition = definition;
    this.allowPolice = allowPolice === true;
    this.settings = { ...settings };
    this.rearAxle = this.settings.kinematics === REAR_AXLE;
    this.lateralArm = this.rearAxle && lateralArm === "diagnostic" ? "diagnostic" : null;
    this.kinLibrary = this.rearAxle ? (library ?? LIBRARY) : null;
    this.kinLat = this.rearAxle ? LATERAL : null;
    // probeSweep's per-tick cache (I5), cleared at the start of each step().
    this.kinSweepCache = this.rearAxle ? new Map() : null;
    // Flag-on diagnostics, read through kinematicsReport(); kept out of metrics() like variantCounts.
    this.kinDiag = this.rearAxle ? { reseats: 0, vrClamps: { lane: 0, movement: 0 }, rolloutCaps: 0, predictionCaps: 0, shuffleShift_m: 0,
      shuffleSteps: 0, boundaryOverrun: { max_m: 0, steps: 0 }, lateralClearLeaving: 0, passRefusals: { geometric: 0, margin: 0 },
      fanJump: { max_m: 0, steps: 0 }, capRefusals: 0 } : null;
    this.legacy = resolveBehaviourLegacy(this.settings.behaviourLegacy, { useEnv: useEnvLegacy });
    this.streams = null;
    if (this.legacy) {
      this.rng = mulberry32(this.settings.seed ?? 1);
      // A separate stream keeps lateral sampling from advancing the traffic-demand RNG.
      this.lateralRng = mulberry32((this.settings.seed ?? 1) ^ 0x9e3779b9);
      // Variant draws get their own stream too, so the class sequence and arrival times match class mode for a seed.
      this.variantRng = mulberry32((this.settings.seed ?? 1) ^ 0x7f4a7c15);
    } else {
      // Review Focus 1: a seed may be negative, fractional or above 2^32; mulberry32 takes seed >>> 0, and so does the stream.
      this.streams = createEngineStream({ engine: "sandbox", seed: (this.settings.seed ?? 1) >>> 0 });
      this.rng = CREATE_MUST_NOT_DRAW; // replaced by the direct stream once create() has returned
    }
    // The engine default is "class": records written before the setting existed must still reproduce.
    this.variantTable = this.settings.vehicleDetail === "variant" ? buildVariantTable(library) : null;
    // D59 ("off", Ruling R15): class mode takes each vehicle's length from a catalogue variant of its class (the same table
    // and shares as variant mode, `library` included); the ±3% jitter is gone.
    this.lengthTable = !this.legacy && !this.variantTable ? buildVariantTable(library) : null;
    this.variantCounts = {}; // class -> { spawned, fallback }; kept out of metrics() so result files stay as they were
    const built = definition.create(this.settings, this.rng);
    // "off": the direct stream serves tools and tests only (engine.sandbox.direct, subject "world", the k-th call [k]).
    if (!this.legacy) this.rng = engineSequence(this.streams, "engine.sandbox.direct", "world");
    this.manifest = { schema_version: "0.1", coordinate_frame: { axes: "ENU", origin: null }, step_ns: DT * 1e9,
      source: { dataset: "studio-sandbox", release: "1", recording_id: definition.id }, ...built.manifest };
    this.map = built.map;
    this.signals = built.signals ?? {};
    this.demand = (built.demand ?? []).map((entry, index) => ({ ...entry, index, next: 0, queue: [] }));
    this.crossingDemand = built.pedestrians ?? [];
    this.scripts = (built.scripts ?? []).map(script => ({ ...script, done: false }));
    this.scene = { type: "scene", protocol_version: 1, manifest: this.manifest, map: this.map };
    this.lanes = new Map(this.map.lanes.map(lane => [lane.id, lane]));
    this.movements = new Map((this.map.movements ?? []).map(movement => [movement.id, movement]));
    this.prepareControls();
    this.routes = new Map();
    this.agents = new Map();
    this.pedestrians = new Map();
    this.meetings = new Map();
    this.claims = new Map(); // agent id -> [claim per width class] on one-lane stretches
    this.requests = new Map(); // agent id -> waiting request for a one-lane stretch
    this.contacts = new Map();
    this.nearMisses = new Map();
    this.frames = [];
    this.maxFrames = Number.isFinite(this.settings.maxFrames) ? Math.max(0, this.settings.maxFrames) : MAX_FRAMES;
    this.tick = 0;
    this.time = 0;
    this.nextId = 1;
    this.nextUid = 1;
    this.events = [];
    // Perception history (ring buffer per agent) only when some driver perceives with a delay.
    this.historySize = Math.ceil(HISTORY_SECONDS / DT) + 1;
    this.useHistory = (FIDELITY[this.settings.fidelity] ?? FIDELITY.minimal).reaction(this.settings) > 0;
    this.grid = new SpatialGrid(20);
    this.contactGrid = new SpatialGrid(12);
    this.movementIndex = new Map(); // movement id -> agents approaching or on it this step
    this.crosswalkIndex = new Map(); // crosswalk id -> pedestrians this step
    this.stats = { spawned: 0, completed: 0, travel: 0, contacts: { touch: 0, minor: 0, severe: 0 }, nearMisses: 0,
      maneuvers: {}, meetings: 0, violations: 0 };
    for (const entry of this.demand) entry.next = this.sampleHeadway(entry);
    // "off": the headway drawn for an arrival is its ordinal, the event key of its route and class draws (Task 3 table).
    if (!this.legacy) for (const entry of this.demand) entry.nextOrdinal = entry.drawn;
    if (this.legacy) for (const crossing of this.crossingDemand) crossing.next = this.rng() * 6;
    else this.crossingDemand.forEach((crossing, index) => { crossing.next = engineUniform(this.streams, "engine.sandbox.pedestrian_initial", `x:${index}`, [0]) * 6; });
    for (const item of built.statics ?? []) this.addStatic(item);
    this.signalState = {};
    this.baseSignals = structuredClone(this.signals);
    this.signalPrograms = Object.entries(this.signals);
    this.movementByPair = new Map([...this.movements.values()].map(movement => [`${movement.incoming_lane_id}>${movement.outgoing_lane_id}`, movement]));
    // Live traffic rules (signs, junction restrictions, lane connections, limits, signal timing): rules.js.
    this.rules = new TrafficRules(this);
    // Flaggers and police officers (rules.directors): directors.js.
    this.directors = new DirectorControl(this);
    if (this.settings.rules) this.rules.replace(this.settings.rules);
    this.updateSignals();
    // Physics and weather. "basic" keeps the original normal impulse and constant wreck deceleration.
    this.physics = this.settings.physics === "basic" ? null : new TrafficPhysics({
      weather: { ...weatherOptions(this.settings), ...(built.weather ?? {}) },
      volumes: () => this.map.weather_volumes ?? [],
    });
    if (this.maxFrames > 0) this.frames.push(this.observe([]));
  }

  // G26 flag-on diagnostics (null when off): a copy of kinDiag.
  kinematicsReport() {
    return this.kinDiag ? structuredClone(this.kinDiag) : null;
  }

  // G26-D14 (a): the lateral position of the tracking point d_g, the rear axle's e_r with the flag on and the centre's
  // d with it off. Every control comparison and write of dTarget uses it (plan D14 table, "Control").
  trackD(agent) {
    return this.rearAxle ? kinOf(this, agent).eR : agent.d;
  }

  // G26 I5 (flag on): the items a lateral move's body can reach (kinematics.js lateralPrefilter); an instance method so a
  // test can replace it with the identity.
  kinPrefilter(agent, target, items) {
    return lateralPrefilter(this, agent, target, items);
  }

  // G26-D8/D9 bands of a lateral move (flag on): the forward prediction runs only when the prefilter keeps an item.
  kinBands(agent, target, items, constLeave, constTarget, options) {
    return this.kinPrefilter(agent, target, items).length ? lateralBands(this, agent, target, constLeave, constTarget, options)
      : constantBands(this, agent, target, constLeave, constTarget);
  }

  // --- scene preparation -------------------------------------------------------------------------

  prepareControls() {
    const groupsByStop = new Map();
    const groupsByMovement = new Map();
    for (const group of this.map.signal_groups ?? []) {
      for (const id of group.stop_line_ids ?? []) groupsByStop.set(id, group.id);
      for (const id of group.movement_ids ?? []) groupsByMovement.set(id, group.id);
    }
    this.groupsByStop = groupsByStop;
    this.groupsByMovement = groupsByMovement;
    this.stopControls = new Map((this.map.stop_controls ?? []).map(control => [control.stop_line_id, control]));
    // Conflict points between movement paths (crossing) and merges into the same outgoing lane.
    this.conflicts = new Map();
    const movements = [...this.movements.values()].filter(movement => movement.path_m?.length >= 2);
    const lengthTo = (path, index, t) => {
      let total = 0;
      for (let i = 1; i <= index; i++) total += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
      return total + t * Math.hypot(path[index + 1][0] - path[index][0], path[index + 1][1] - path[index][1]);
    };
    const add = (a, b, sa, sb) => {
      if (!this.conflicts.has(a.id)) this.conflicts.set(a.id, []);
      this.conflicts.get(a.id).push({ other: b.id, s: sa, otherS: sb });
    };
    for (let i = 0; i < movements.length; i++) {
      for (let j = i + 1; j < movements.length; j++) {
        const a = movements[i];
        const b = movements[j];
        if (a.incoming_lane_id === b.incoming_lane_id) continue;
        // Paths into the same lane share their end point; treat them as a merge (below), not a crossing.
        let found = a.outgoing_lane_id === b.outgoing_lane_id;
        for (let p = 0; p < a.path_m.length - 1 && !found; p++) {
          for (let q = 0; q < b.path_m.length - 1 && !found; q++) {
            const hit = segmentIntersection(a.path_m[p], a.path_m[p + 1], b.path_m[q], b.path_m[q + 1]);
            if (hit) {
              add(a, b, lengthTo(a.path_m, p, hit.t), lengthTo(b.path_m, q, hit.u));
              add(b, a, lengthTo(b.path_m, q, hit.u), lengthTo(a.path_m, p, hit.t));
              found = true;
            }
          }
        }
        if (a.outgoing_lane_id === b.outgoing_lane_id) {
          // Merge: the bodies meet where the paths first come within about two half-widths of each other,
          // well before the shared end point.
          const sa = convergeAt(a.path_m, b.path_m), sb = convergeAt(b.path_m, a.path_m);
          add(a, b, sa, sb);
          add(b, a, sb, sa);
        }
      }
    }
    // Crosswalk walking lines: path_m, or the midpoints of the two short polygon edges.
    this.crosswalks = new Map();
    for (const crossing of this.map.crosswalks ?? []) {
      let line;
      if (crossing.path_m?.length >= 2) line = [crossing.path_m[0], crossing.path_m.at(-1)];
      else if (crossing.polygon_m?.length === 4) {
        const p = crossing.polygon_m;
        const mid = (u, v) => [(u[0] + v[0]) / 2, (u[1] + v[1]) / 2, ((u[2] ?? 0) + (v[2] ?? 0)) / 2];
        line = Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]) < Math.hypot(p[3][0] - p[0][0], p[3][1] - p[0][1])
          ? [mid(p[0], p[1]), mid(p[2], p[3])] : [mid(p[0], p[3]), mid(p[1], p[2])];
      }
      if (!line) continue;
      const length = Math.hypot(line[1][0] - line[0][0], line[1][1] - line[0][1]);
      this.crosswalks.set(crossing.id, { crossing, line, length, yaw: Math.atan2(line[1][1] - line[0][1], line[1][0] - line[0][0]) });
    }
  }

  route(laneIds) {
    const key = laneIds.join(">");
    if (this.routes.has(key)) return this.routes.get(key);
    const path = buildRoutePath(this.map, laneIds);
    const stops = [];
    for (const stop of this.map.stop_lines ?? []) {
      if (!(stop.line_m?.length >= 2)) continue;
      for (const s of path.crossings(stop.line_m[0], stop.line_m.at(-1))) {
        // S-85 ("off", Ruling R16): a line through a vertex of the path is hit by both segments at the same s (identical
        // doubles in the junction scene, Task 3 census), so one line became two stops; keep the first hit only. Done before
        // the movement loop below, so the surviving stop carries the movement.
        if (!this.legacy && stops.some(item => item.id === stop.id && item.s === s)) continue;
        stops.push({ s, id: stop.id, lane: stop.lane_id, group: this.groupsByStop.get(stop.id), control: this.stopControls.get(stop.id) });
      }
    }
    // Every junction entry gets a stop position for signs set from the toolbar: the stop line when there is one,
    // otherwise a virtual line where the movement starts. Each stop knows the movement it leads into.
    for (const piece of path.pieces) {
      if (piece.kind !== "movement") continue;
      const movement = this.movements.get(piece.id);
      const lane = movement?.incoming_lane_id;
      const existing = stops.find(stop => stop.s > piece.s0 - 25 && stop.s <= piece.s0 + 1 && (stop.lane === lane || stop.lane === undefined));
      if (existing) { existing.movement = piece.id; existing.lane ??= lane; }
      else if (lane) stops.push({ s: piece.s0, id: `end:${lane}`, lane, movement: piece.id, virtual: true });
    }
    stops.sort((a, b) => a.s - b.s);
    const conflicts = [];
    const movementStart = new Map();
    for (const piece of path.pieces) {
      if (piece.kind !== "movement") continue;
      movementStart.set(piece.id, piece.s0);
      for (const conflict of this.conflicts.get(piece.id) ?? []) {
        conflicts.push({ s: piece.s0 + conflict.s, movement: piece.id, other: conflict.other, otherS: conflict.otherS });
      }
    }
    const crossings = [];
    for (const [id, walk] of this.crosswalks) {
      const polygon = walk.crossing.polygon_m;
      if (!(polygon?.length >= 3)) continue;
      for (const [s0, s1] of path.insideRanges(polygon)) {
        const mid = path.pose((s0 + s1) / 2);
        const along = (mid.x - walk.line[0][0]) * Math.cos(walk.yaw) + (mid.y - walk.line[0][1]) * Math.sin(walk.yaw);
        crossings.push({ id, s0, s1, pc: along });
      }
    }
    const movementPieces = path.pieces.filter(piece => piece.kind === "movement");
    // Crosswalks in path order with the junction movement each lies in and that movement's stop line, for
    // keepCrosswalksClear.
    const keepClear = [...crossings].sort((a, b) => a.s0 - b.s0).map(crossing => {
      const piece = movementPieces.find(item => crossing.s0 >= item.s0 - 0.1 && crossing.s0 <= item.s1 + 0.1);
      const stop = piece && stops.find(item => item.movement === piece.id && !item.virtual);
      return { s0: crossing.s0, s1: crossing.s1, movement: piece?.id ?? null, stopS: stop ? stop.s : piece?.s0 ?? null };
    });
    const route = { key, laneIds, path, stops, conflicts, crossings, movementStart, movementPieces, keepClear };
    this.routes.set(key, route);
    return route;
  }

  sampleHeadway(entry) {
    const rate = (entry.rate_vph ?? 300) * (this.settings.demandScale ?? 1) / 3600;
    if (rate <= 0) return Infinity;
    const minimum = entry.min_headway_s ?? 1.2;
    if (this.legacy) return this.time + minimum + -Math.log(1 - this.rng()) / rate;
    // "off" (D11): the entry's n-th headway, n = 0 at construction; `drawn` hands n to the caller that keeps the time.
    const n = entry.headways ?? 0;
    entry.headways = n + 1;
    entry.drawn = n;
    return this.time + minimum + -Math.log(1 - engineUniform(this.streams, "engine.sandbox.demand_headway", `e:${entry.index}`, [n])) / rate;
  }

  addStatic(item) {
    const route = this.route([item.lane_id]);
    const base = VEHICLE[item.type] ?? VEHICLE.obstacle;
    const pose = route.path.offsetPose(item.s_m, item.lateral_offset_m ?? 0);
    const agent = {
      id: item.id, type: item.type ?? "obstacle", static: true, route, s: item.s_m, d: item.lateral_offset_m ?? 0, v: 0, vd: 0, acc: 0,
      length: item.length_m ?? base.length, width: item.width_m ?? base.width, height: item.height_m ?? base.height,
      mass: Infinity, x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw + (item.yaw_offset ?? 0), pitch: 0, roll: 0,
      vx: 0, vy: 0, state: "static", kind: item.kind ?? "obstacle", clearAt: item.clear_after_s ?? null, uid: this.nextUid++,
    };
    this.agents.set(agent.id, agent);
  }

  // --- main loop ------------------------------------------------------------------------------------

  updateSignals() {
    for (const [id, program] of this.signalPrograms) this.signalState[id] = this.rules.groupOff(id) ? "off" : signalStateAt(program, this.time);
  }

  // Effective control for a signal group at a stop line (laneId) or crosswalk: a police officer's over the lamp,
  // else the lamp, else null (directors.js).
  controlFor(group, laneId = null, crosswalkId = null) {
    return this.directors.controlFor(group, laneId, crosswalkId);
  }

  restorePrograms() {
    this.signals = structuredClone(this.baseSignals);
    this.signalPrograms = Object.entries(this.signals);
  }

  movementBetween(fromLane, toLane) {
    return this.movementByPair.get(`${fromLane}>${toLane}`) ?? null;
  }

  // Rules changed while running: drivers whose remaining route is no longer allowed take another route from
  // their entry that shares the road already driven (a driver already inside a junction finishes its movement).
  onRulesChanged() {
    this.directors?.sync();
    if (!this.agents) return;
    for (const agent of this.agents.values()) {
      if (agent.static || agent.state === "collided" || agent.entryIndex === undefined) continue;
      const ids = agent.route.laneIds;
      if (this.rules.routeAllowed(ids, agent.type)) continue;
      const piece = agent.route.path.pieceAt(agent.s + agent.length / 2);
      if (piece.kind !== "lane") continue;
      const k = ids.indexOf(piece.id);
      if (k < 0) continue;
      const entry = this.demand[agent.entryIndex];
      const options = Array.isArray(entry?.route?.[0]) ? entry.route : entry ? [entry.route] : [];
      const prefix = ids.slice(0, k + 1).join(">");
      const candidates = options.filter(option => option.slice(0, k + 1).join(">") === prefix && this.rules.routeAllowed(option, agent.type));
      if (!candidates.length) continue;
      const next = this.rerouteChoice(agent, candidates);
      // G26 (review M7): with the flag on, agent.kin (sR, eR) stays valid only because every candidate shares this
      // route's geometry up to the current piece; kinOf re-seats on s/d writes, not on a change of path.
      agent.route = this.route(next);
      this.emit({ type: "reroute", agent_id: agent.id, lane_ids: next });
    }
    this.updateSignals();
  }

  // Remove every moving road user (vehicles, wrecks, pedestrians) and pending arrivals; parked objects stay.
  // The reroute pick (S-95): the main stream under "pre-g27"; in "off" the agent's m-th reroute draws [m] (D11).
  rerouteChoice(agent, candidates) {
    if (!this.legacy) {
      const m = agent.reroutes ?? 0;
      agent.reroutes = m + 1;
      return candidates[Math.floor(engineUniform(this.streams, "engine.sandbox.reroute", agent.drawKey, [m]) * candidates.length)];
    }
    const next = candidates[Math.floor(this.rng() * candidates.length)];
    return next;
  }

  clearTraffic() {
    let count = 0;
    for (const [id, agent] of this.agents) {
      if (agent.static) continue;
      if (agent.meeting) {
        const meeting = this.meetings.get(agent.meeting);
        if (meeting) this.endMeeting(agent.meeting, meeting);
      }
      this.claims.delete(id);
      this.requests.delete(id);
      this.physics?.release(id);
      this.agents.delete(id);
      count++;
    }
    count += this.pedestrians.size;
    this.pedestrians.clear();
    this.crosswalkIndex.clear();
    this.movementIndex.clear();
    for (const entry of this.demand) entry.queue.length = 0;
    this.emit({ type: "traffic_cleared", count });
    return count;
  }

  // Live settings (city-builder style: applied without restarting). Demand and mix are read at each arrival;
  // weather changes blend from the current state over a minute.
  setLive(patch = {}) {
    // trafficControl (automatic flaggers) applies when the world is built, not live (spec §4.6).
    for (const key of ["demandScale", "motorcycleShare", "heavyShare", "pedestrianScale", "redRunner"]) {
      if (patch[key] !== undefined) this.settings[key] = patch[key];
    }
    if (this.physics && (patch.weather !== undefined || patch.windSpeed !== undefined || patch.timeOfDay !== undefined)) {
      if (patch.weather !== undefined) this.settings.weather = patch.weather;
      if (patch.windSpeed !== undefined) this.settings.windSpeed = patch.windSpeed;
      if (patch.timeOfDay !== undefined) this.settings.timeOfDay = patch.timeOfDay;
      this.physics.weather.transitionTo(this.settings.weather, this.time, patch.weather !== undefined ? 60 : 0.01,
        { wind_mps: this.settings.windSpeed, time_of_day_h: this.settings.timeOfDay });
    }
    if (patch.demandScale !== undefined && this.legacy) for (const entry of this.demand) entry.next = Math.min(entry.next, this.sampleHeadway(entry));
    // "off": the same rule (S-97); the earlier arrival keeps the ordinal of the headway that set it.
    if (patch.demandScale !== undefined && !this.legacy) {
      for (const entry of this.demand) {
        const next = this.sampleHeadway(entry);
        if (next < entry.next) { entry.next = next; entry.nextOrdinal = entry.drawn; }
      }
    }
  }

  // Vehicles and mean speed per lane or movement (info view: congestion), as [count, meanSpeed, limit].
  laneStats() {
    const stats = {};
    for (const agent of this.agents.values()) {
      if (agent.static || !agent.route) continue;
      const piece = agent.route.path.pieceAt(agent.s);
      const entry = stats[piece.id] ??= [0, 0, piece.kind === "lane" ? this.rules.speedLimit(piece.lane) : null];
      entry[0]++;
      entry[1] += Math.max(0, agent.v);
    }
    for (const id in stats) stats[id][1] = Math.round(stats[id][1] / stats[id][0] * 10) / 10;
    return stats;
  }

  // Advance one step. step() returns a protocol-1 frame; step({ observe: false }) skips building the
  // observation (and frame recording) and returns { tick, time, events }; use currentObservation() on demand.
  step(options) {
    if (this.rearAxle) this.kinSweepCache.clear();
    const observe = options?.observe !== false;
    this.tick += 1;
    this.time = this.tick * DT;
    const events = [];
    this.events = events;
    this.updateSignals();
    this.physics?.update(this.time, DT);
    this.runScripts();
    this.buildIndex();
    this.spawnVehicles();
    this.spawnPedestrians();
    this.recordHistory();
    this.directors.update();
    if (this.tick % 20 === 0) this.resolveDeadlocks();
    const grid = this.grid;
    for (const agent of this.agents.values()) {
      if (agent.static || agent.state === "collided") continue;
      this.decide(agent, grid);
    }
    for (const person of this.pedestrians.values()) this.decidePedestrian(person, grid);
    for (const agent of this.agents.values()) this.integrate(agent);
    for (const person of this.pedestrians.values()) {
      if (person.rider) this.integrateRider(person);
      else this.integratePedestrian(person);
    }
    this.detectContacts();
    this.cleanup();
    if (!observe) return { tick: this.tick, time: this.time, events };
    const frame = this.observe(events);
    if (this.maxFrames > 0) {
      this.frames.push(frame);
      if (this.frames.length > this.maxFrames) this.frames.splice(0, this.frames.length - this.maxFrames);
    }
    return frame;
  }

  // Circular waits among stopped vehicles (A waits for B waits for C waits for A), typically inside a
  // junction after a late entry: like drivers making eye contact, the one held only by a priority rule
  // (yield before keep-clear), waiting longest, goes first for a few seconds.
  resolveDeadlocks() {
    const waiting = new Map();
    for (const agent of this.agents.values()) {
      if (!agent.static && agent.state !== "collided" && agent.v < 0.3 && agent.waitFor && agent.stoppedFor > 5) waiting.set(agent.id, agent);
    }
    const seen = new Set();
    const rank = { yield: 0, box: 1, meeting: 1, crosswalk: 3 };
    for (const start of waiting.values()) {
      if (seen.has(start.id)) continue;
      const chain = [];
      const index = new Map();
      let current = start;
      while (current && waiting.has(current.id) && !seen.has(current.id) && !index.has(current.id)) {
        index.set(current.id, chain.length);
        chain.push(current);
        // A wait for a pedestrian held by a standing vehicle continues to that vehicle.
        const person = this.pedestrians.get(current.waitFor);
        current = person ? this.agents.get(person.blockedBy) : this.agents.get(current.waitFor);
      }
      if (current && index.has(current.id)) {
        const cycle = chain.slice(index.get(current.id));
        // Through a pedestrian: the vehicle waiting for someone standing beside its body edges past them
        // (passPedestrian) for a few seconds. Someone standing in its way instead, with no way on past the
        // vehicle that holds them, turns back to the kerb they came from (once).
        for (const member of cycle) {
          const person = this.pedestrians.get(member.waitFor);
          if (!person) continue;
          member.pedPass = { id: person.id, until: this.time + 6 };
          if (!person.turnedBack && person.state === "walking" && !this.passPedestrian(member, person) && this.wayAcross(person, this.grid).blocked) {
            person.direction = -person.direction;
            person.turnedBack = true;
          }
        }
        cycle.sort((a, b) => (rank[a.waitReason] ?? 2) - (rank[b.waitReason] ?? 2) || b.stoppedFor - a.stoppedFor);
        const pick = cycle[0];
        if ((rank[pick.waitReason] ?? 2) < 2) pick.goUntil = this.time + 4;
        else {
          // Only physical waits (vehicles held by each other's bodies, typically inside a junction): let one
          // that can actually move — its next 1.5 m clear of what it waits for — ignore that leader briefly.
          let released = false;
          for (const member of [...cycle].sort((a, b) => b.stoppedFor - a.stoppedFor)) {
            const leader = this.agents.get(member.waitFor);
            if (leader && this.probeClear(member, leader)) {
              (member.mergeGo ??= new Map()).set(leader.id, this.time + 6);
              released = true;
              break;
            }
          }
          // Interlocked bodies (nobody can move without touching) for 10 s: the one furthest through its
          // movement edges past its blocker at walking pace, overlapping it briefly without a collision —
          // a last resort comparable to SUMO's teleport of jammed vehicles, reported as an event.
          if (!released && Math.min(...cycle.map(agent => agent.stoppedFor)) > 10) {
            const progress = agent => { const piece = agent.route.path.pieceAt(agent.s); return piece.kind === "movement" ? (agent.s - piece.s0) / Math.max(1, piece.s1 - piece.s0) : 0; };
            const member = [...cycle].sort((a, b) => progress(b) - progress(a))[0];
            const leader = this.agents.get(member.waitFor);
            if (leader) {
              (member.mergeGo ??= new Map()).set(leader.id, this.time + 8);
              (member.ghost ??= new Map()).set(leader.id, this.time + 8);
              this.emit({ type: "deadlock_resolved", agent_id: member.id, through_agent_id: leader.id, agent_ids: cycle.map(agent => agent.id),
                position_m: [member.x, member.y, (member.z ?? 0) + 0.5] });
            }
          }
        }
      }
      for (const agent of chain) seen.add(agent.id);
    }
  }

  // Protocol-1 observation of the current state (events of the latest step).
  currentObservation() {
    return this.observe(this.events).observation;
  }

  // Full protocol-1 frame of the current state.
  currentFrame() {
    return this.observe(this.events);
  }

  // Per-step indexes: spatial grid, agents near each movement, pedestrians per crosswalk.
  buildIndex() {
    const grid = this.grid;
    grid.clear();
    for (const list of this.movementIndex.values()) list.length = 0;
    for (const list of this.crosswalkIndex.values()) list.length = 0;
    for (const agent of this.agents.values()) {
      grid.insert(agent);
      if (!agent.static && agent.state !== "collided") this.indexMovements(agent);
    }
    for (const person of this.pedestrians.values()) {
      if (person.state === "done") continue;
      grid.insert(person);
      if (!person.crosswalkId) continue; // separated riders are not on a crossing
      let list = this.crosswalkIndex.get(person.crosswalkId);
      if (!list) this.crosswalkIndex.set(person.crosswalkId, list = []);
      list.push(person);
    }
  }

  indexMovements(agent) {
    const front = agent.s + agent.length / 2;
    for (const piece of agent.route.movementPieces) {
      if (front < piece.s0 - 61 || agent.s - agent.length / 2 > piece.s1 + 4) continue;
      let list = this.movementIndex.get(piece.id);
      if (!list) this.movementIndex.set(piece.id, list = []);
      list.push(agent);
    }
  }

  emit(event) {
    this.events.push({ tick: this.tick, ...event });
  }

  runScripts() {
    for (const script of this.scripts) {
      if (script.done || this.time < script.time) continue;
      if (script.type === "sudden_brake") {
        const lane = agent => !agent.static && agent.state !== "collided" && agent.type !== "pedestrian" &&
          (!script.lane_id || agent.route.laneIds[0] === script.lane_id);
        const all = [...this.agents.values()].filter(lane);
        const candidates = all.filter(agent => agent.s > (script.min_s ?? 30));
        const near = script.near_s ?? 120;
        candidates.sort((a, b) => Math.abs(a.s - near) - Math.abs(b.s - near));
        const followerOf = target => {
          let best = null;
          for (const agent of all) if (agent.route === target.route && agent.s < target.s && Math.abs(agent.d - target.d) < 1.2 && (!best || agent.s > best.s)) best = agent;
          return best;
        };
        const decel = script.decel ?? 7;
        const alive = agent => agent && this.agents.get(agent.id) === agent && agent.state !== "collided";
        // A distracted follower rear-ends the braking car only if it cannot stop in time.
        const tooClose = (target, follower) => {
          const gap = target.s - follower.s - (target.length + follower.length) / 2;
          const reach = follower.v * script.distract_follower + follower.v * follower.v / (2 * follower.profile.bMax);
          return gap + target.v * target.v / (2 * decel) < reach - 1;
        };
        if (script.distract_follower && !script.pair) {
          // Pick the car nearest near_s with a vehicle behind it (a car preferred); the follower then
          // tailgates (short time gap) until it is close enough for the scripted rear-end.
          const pairs = candidates.filter(item => item.type !== "motorcycle" && Math.abs(item.d) < 0.6 && item.v > 6)
            .map(item => ({ target: item, follower: followerOf(item) }))
            .filter(({ target, follower }) => follower && target.s - follower.s < 90);
          const pair = pairs.find(item => item.follower.type !== "motorcycle") ?? pairs[0];
          if (!pair && this.time < script.time + 40) continue;
          if (pair) {
            script.pair = { ...pair, since: this.time, profile: pair.follower.profile };
            const base = pair.follower.profile;
            pair.follower.profile = { ...base, T: 0.5, s0: 1.2, v0: base.v0 * 1.25, a: base.a * 1.3, aggressive: true };
          }
        }
        let target = candidates[0];
        let follower = null;
        if (script.pair) {
          ({ target, follower } = script.pair);
          if (!alive(target) || !alive(follower)) {
            if (alive(follower)) follower.profile = script.pair.profile;
            script.pair = null;
            continue;
          }
          const ready = tooClose(target, follower) && follower.acc > -0.5;
          if (!ready && this.time < script.pair.since + 25) continue;
          follower.profile = script.pair.profile;
        }
        script.done = true;
        if (!target) continue;
        target.script = { type: "sudden_brake", decel, holdUntil: null, hold: script.hold ?? 4 };
        this.emit({ type: "scripted_brake", agent_id: target.id });
        if (follower) {
          follower.distractedUntil = this.time + script.distract_follower;
          follower.frozenAcc = Math.max(0, follower.frozenAcc); // eyes off the road, foot still on the gas
        }
      }
    }
  }

  spawnVehicles() {
    for (const entry of this.demand) {
      while (this.time >= entry.next) {
        // "off": a queued arrival is its ordinal, so its draws do not depend on when or how often it is tried.
        entry.queue.push(this.legacy ? this.time : entry.nextOrdinal);
        entry.next = this.sampleHeadway(entry);
        if (!this.legacy) entry.nextOrdinal = entry.drawn;
      }
      if (!entry.queue.length) continue;
      const options = Array.isArray(entry.route[0]) ? entry.route : [entry.route];
      const ordinal = entry.queue[0]; // "off" only
      const [draw, type] = this.arrivalDraws(entry, ordinal);
      // Lane connections and vehicle restrictions set from the toolbar: pick among the routes still allowed.
      const allowed = this.rules.version ? options.filter(option => this.rules.routeAllowed(option, type)) : options;
      if (!allowed.length) {
        entry.queue.shift();
        entry.rejected = (entry.rejected ?? 0) + 1;
        continue;
      }
      const laneIds = allowed[Math.floor(draw * allowed.length)];
      const route = this.route(laneIds);
      const base = VEHICLE[type];
      // The body of this arrival, held on the entry until it is admitted: a failed room check must not redraw it, or the
      // realised variants skew toward short bodies. Behaviour constants stay on `base`.
      // "off": every draw of this arrival is keyed by a:<entry>:<ordinal>; a body held for an earlier ordinal (one rejected
      // by the rules, or cleared) is dropped instead of being handed on.
      const drawKey = this.legacy ? null : `a:${entry.index}:${ordinal}`;
      if (!this.legacy && entry.heldOrdinal !== ordinal) { entry.held = {}; entry.heldOrdinal = ordinal; }
      const held = (entry.held ??= {});
      const body = (held[type] ??= this.bodyFor(type, drawKey));
      let nearest = Infinity;
      let nearestSpeed = 0;
      const reach = body.length + 30;
      const origin = route.path.pose(reach / 2);
      const nearby = this.grid.near(origin.x, origin.y, reach / 2 + 12, this.scratch ??= []);
      for (const other of nearby) {
        if (other.type === "pedestrian" || !other.route) continue;
        if (other.route.laneIds[0] !== laneIds[0] && !(other.route === route)) {
          const projection = route.path.project(other.x, other.y, 0, reach);
          if (!projection || projection.distance > 2.5 || projection.s > reach) continue;
          if (projection.s - other.length / 2 < nearest) {
            nearest = projection.s - other.length / 2;
            nearestSpeed = other.v;
          }
          continue;
        }
        const gap = other.s - other.length / 2;
        if (gap < nearest) {
          nearest = gap;
          nearestSpeed = other.v;
        }
      }
      nearby.length = 0;
      const room = nearest - body.length;
      if (room < base.s0 + 1.5) continue;
      if (this.widthProfile(route) && this.oncomingAtEntry(route, body)) continue;
      entry.queue.shift();
      const profile = this.arrivalProfile(type, drawKey);
      const speed = Math.min(profile.v0 * 0.8, nearestSpeed + Math.sqrt(Math.max(0, room - profile.s0) * 2));
      delete held[type];
      this.spawnAgent(type, route, profile, speed, entry, body, drawKey);
    }
  }

  // The route draw and the class of the arrival at the head of an entry's queue. "pre-g27" redraws both at every attempt
  // (S-80); "off" keys both on the arrival's ordinal (subject e:<entry>), so a blocked arrival keeps them (Review Focus 4).
  arrivalDraws(entry, ordinal) {
    if (this.legacy) {
      const draw = Array.isArray(entry.route[0]) ? this.rng() : 0;
      const type = pickType(this.typeMix(entry), this.rng);
      return [draw, type];
    }
    const subject = `e:${entry.index}`;
    const draw = Array.isArray(entry.route[0]) ? engineUniform(this.streams, "engine.sandbox.route", subject, [ordinal]) : 0;
    const type = pickType(this.typeMix(entry), () => engineUniform(this.streams, "engine.sandbox.class", subject, [ordinal]));
    return [draw, type];
  }

  // The driver profile of an admitted arrival: the main stream under "pre-g27"; in "off" engine.sandbox.profile under the
  // arrival's drawKey, the k-th draw inside driverProfile taking [k].
  arrivalProfile(type, drawKey) {
    if (!this.legacy) return driverProfile(type, this.settings, engineSequence(this.streams, "engine.sandbox.profile", requireDrawKey(drawKey)));
    const profile = driverProfile(type, this.settings, this.rng);
    return profile;
  }

  // The body a new agent of this class gets: the class row, or one library variant in variant mode. In "off" its draws are
  // keyed by the agent's drawKey: the variant under engine.sandbox.variant; in class mode only the length, from a catalogue
  // variant of the class under engine.sandbox.length_variant (D59, R15), the rest of the class row unchanged. Classes
  // without a catalogue entry (obstacle) and pedestrians, whose length was never jittered, keep the class row.
  bodyFor(type, drawKey) {
    if (this.legacy) return this.variantTable ? drawBody(this.variantTable, type, this.variantRng) : VEHICLE[type];
    requireDrawKey(drawKey);
    if (this.variantTable) return drawBody(this.variantTable, type, engineSequence(this.streams, "engine.sandbox.variant", drawKey));
    if (type === "pedestrian" || !this.lengthTable[type]) return VEHICLE[type];
    return { ...VEHICLE[type], length: drawLength(this.lengthTable, type, engineSequence(this.streams, "engine.sandbox.length_variant", drawKey)) };
  }

  noteVariant(type, body) {
    if (!body.variant) return;
    const count = (this.variantCounts[type] ??= { spawned: 0, fallback: 0 });
    count.spawned++;
    if (body.variantFallback) count.fallback++;
  }

  // On a narrow road, hold an arrival while an oncoming vehicle holds the entry stretch.
  oncomingAtEntry(route, body) {
    const probe = { route, s: body.length / 2 + 0.5, length: body.length, width: body.width, v: 0, profile: { b: 2 } };
    const cls = this.widthClass(probe);
    for (let k = 0; k < 3; k++) {
      const stretches = this.narrowStretches(route, CLASS_WIDTH[cls] + CLASS_WIDTH[k] + 0.9, Math.max(body.length, CLASS_LENGTH[cls]), CLASS_LENGTH[k]);
      const first = stretches?.[0];
      if (first && first.a <= 0 && this.claimConflict(probe, first, cls, k)) return true;
    }
    return false;
  }
  typeMix(entry) {
    const mix = { ...(entry.mix ?? { car: 1 }) };
    const moto = this.settings.motorcycleShare;
    const heavy = this.settings.heavyShare;
    if (entry.useGlobalMix !== false && moto !== undefined) {
      const others = 1 - moto - (heavy ?? 0);
      return { car: Math.max(0, others), motorcycle: moto, heavy_vehicle: heavy ?? 0 };
    }
    return mix;
  }

  // `body` is the length, width, height and mass to use (spawnVehicles draws it before its room check); direct callers omit it.
  // `drawKey` ("off" only) is the subject of every draw of the agent: spawnVehicles passes a:<entry>:<ordinal>; a direct
  // spawn (no entry) gets d:<uid>.
  spawnAgent(type, route, profile, speed, entry, body, drawKey) {
    if (!this.legacy) drawKey = entry ? requireDrawKey(drawKey) : `d:${this.nextUid}`;
    if (body === undefined) body = this.bodyFor(type, drawKey);
    const base = VEHICLE[type];
    const id = `${entry?.prefix ?? type}-${this.nextId++}`;
    const laneWidth = laneWidthOf(route.path.pieces[0].lane);
    const lanePreference = this.lanePreferenceOf(base, drawKey);
    const d = this.defaultOffset({ type, width: body.width, lanePreference }, laneWidth);
    const pose = route.path.offsetPose(body.length / 2 + 0.5, d);
    const agent = {
      id, type, route, s: body.length / 2 + 0.5, d, v: speed, vd: 0, acc: 0, dTarget: d, lanePreference,
      // D59 ("off", R15): no length jitter; the length is the drawn catalogue model's (bodyFor).
      length: this.legacy ? body.length * (1 + (this.rng() - 0.5) * 0.06) : body.length, width: body.width, height: body.height, mass: body.mass,
      variant: body.variant ?? null, variantIndex: body.variantIndex ?? -1, variantFallback: body.variantFallback ?? false,
      riderVariant: body.riderVariant ?? null, riderVariantIndex: body.riderVariantIndex ?? -1, passengerVariants: body.passengerVariants ?? NO_PASSENGERS,
      riderStature: body.riderStature ?? null, riderMass: body.riderMass ?? null,
      profile, x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw, pitch: pose.pitch, roll: 0, vx: 0, vy: 0,
      state: "driving", maneuver: null, waitReason: null, spawnTime: this.time, stoppedFor: 0, yellow: new Map(),
      stopDone: new Set(), cooldown: 0, distractedUntil: 0, frozenAcc: 0, nextDistraction: Infinity, uid: this.nextUid++,
      hist: null, histFrom: this.tick, entryIndex: entry?.index,
    };
    if (this.legacy) {
      if (profile.distractionRate > 0) agent.nextDistraction = this.time + -Math.log(1 - this.rng()) / profile.distractionRate;
    } else {
      // "off": the j-th distraction (j = 0 first) starts after interval [j] and lasts duration [j] (decide).
      agent.drawKey = drawKey;
      agent.distractions = 0;
      if (profile.distractionRate > 0) agent.nextDistraction = this.time + -Math.log(1 - engineUniform(this.streams, "engine.sandbox.distraction_interval", drawKey, [0])) / profile.distractionRate;
    }
    if (this.rearAxle) {
      // G26: per-vehicle geometry and the rear-axle state (P22: every vehicle spawnAgent makes; no RNG draw).
      agent.geom = vehicleGeometry({ type, variant: body.variant ?? null, fallback: body.variantFallback ?? false, length: agent.length,
        bodyLength: body.length, width: body.width }, { ratio: LATERAL.ratio[type === "motorcycle" ? "motorcycle" : "other"], library: this.kinLibrary });
      agent.kin = createKinState(agent.geom, route.path, agent.s, agent.d);
    }
    this.agents.set(id, agent);
    this.grid.insert(agent);
    this.indexMovements(agent);
    if (this.widthProfile(route)) this.narrowClaims(agent, []);
    this.stats.spawned++;
    this.noteVariant(type, body);
    this.emit({ type: "spawn", agent_id: id, agent_type: type });
  }

  // The lateral lane preference (S-27): the lateral stream under "pre-g27"; in "off" engine.sandbox.lane_preference under the
  // agent's drawKey, events [0] and [1].
  lanePreferenceOf(base, drawKey) {
    if (!this.legacy) {
      const u = k => engineUniform(this.streams, "engine.sandbox.lane_preference", drawKey, [k]);
      return base.maxLaneOffset ? (u(0) + u(1) - 1) * base.maxLaneOffset : 0;
    }
    const lanePreference = base.maxLaneOffset ? (this.lateralRng() + this.lateralRng() - 1) * base.maxLaneOffset : 0;
    return lanePreference;
  }

  // Preferred lateral offset at the agent's position, centered inside junction movements.
  homeOffset(agent) {
    const piece = agent.route.path.pieceAt(agent.s + agent.length / 2);
    if (piece.kind === "movement") return 0;
    return this.defaultOffset(agent, laneWidthOf(piece.lane));
  }

  defaultOffset(agent, laneWidth) {
    if (agent.type === "motorcycle" && laneWidth >= 3.0) return -(laneWidth / 2 - agent.width / 2 - 0.45);
    const limit = Math.max(0, (laneWidth - agent.width) / 2 - 0.25);
    return clamp(agent.lanePreference ?? 0, -limit, limit);
  }

  spawnPedestrians() {
    if (!this.legacy) {
      this.spawnPedestriansOff();
      return;
    }
    for (const demand of this.crossingDemand) {
      const walk = this.crosswalks.get(demand.crosswalk_id);
      if (!walk || this.time < demand.next) continue;
      if (!this.rules.crossingAllowed(demand.crosswalk_id)) { demand.next = this.time + 1; continue; }
      const rate = (demand.rate_ph ?? 200) * (this.settings.pedestrianScale ?? 1) / 3600;
      demand.next = rate > 0 ? this.time + 1 + -Math.log(1 - this.rng()) / rate : Infinity;
      const direction = this.rng() < 0.5 ? 1 : -1;
      const crossingWidth = demand.width_m ?? 2.4;
      const offset = (this.rng() - 0.5) * crossingWidth * 0.8;
      const speed = 1.1 + this.rng() * 0.5;
      this.addPedestrian(demand.crosswalk_id, { direction, offset, speed, group: demand.signal_group_id });
    }
  }

  // spawnPedestrians in "off" (D11): the same rules (S-24, S-94); crossing i draws under subject x:<i>, its k-th spawn
  // taking event [k] for the interval, direction, offset and speed, and the person's body under p:<i>:<k>.
  spawnPedestriansOff() {
    for (let index = 0; index < this.crossingDemand.length; index++) {
      const demand = this.crossingDemand[index];
      const walk = this.crosswalks.get(demand.crosswalk_id);
      if (!walk || this.time < demand.next) continue;
      if (!this.rules.crossingAllowed(demand.crosswalk_id)) { demand.next = this.time + 1; continue; }
      const rate = (demand.rate_ph ?? 200) * (this.settings.pedestrianScale ?? 1) / 3600;
      const k = demand.spawns ?? 0;
      demand.spawns = k + 1;
      const u = name => engineUniform(this.streams, `engine.sandbox.pedestrian_${name}`, `x:${index}`, [k]);
      demand.next = rate > 0 ? this.time + 1 + -Math.log(1 - u("interval")) / rate : Infinity;
      const direction = u("direction") < 0.5 ? 1 : -1;
      const crossingWidth = demand.width_m ?? 2.4;
      const offset = (u("offset") - 0.5) * crossingWidth * 0.8;
      const speed = 1.1 + u("speed") * 0.5;
      this.addPedestrian(demand.crosswalk_id, { direction, offset, speed, group: demand.signal_group_id }, `p:${index}:${k}`);
    }
  }

  // A pedestrian waiting at the start of crosswalk `crosswalkId` (direction +1 walks from the line's first point).
  // `drawKey` ("off" only): the subject of the body draw; spawnPedestrians passes p:<crossing>:<k>, a direct call gets d:<uid>.
  addPedestrian(crosswalkId, { direction = 1, offset = 0, speed = 1.3, group } = {}, drawKey) {
    const walk = this.crosswalks.get(crosswalkId);
    const id = `ped-${this.nextId++}`;
    const body = this.bodyFor("pedestrian", this.legacy ? undefined : drawKey ?? `d:${this.nextUid}`);
    const person = {
      id, type: "pedestrian", walk, crosswalkId, group: group ?? walk.crossing.signal_group_id,
      direction, p: direction > 0 ? -1.2 : walk.length + 1.2, offset,
      v: 0, speed, state: "waiting", length: body.length, width: body.width, height: body.height, mass: body.mass,
      variant: body.variant ?? null, variantIndex: body.variantIndex ?? -1, variantFallback: body.variantFallback ?? false,
      x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, spawnTime: this.time, uid: this.nextUid++,
    };
    this.pedestrians.set(id, person);
    this.noteVariant("pedestrian", body);
    this.integratePedestrian(person);
    this.grid.insert(person);
    let list = this.crosswalkIndex.get(person.crosswalkId);
    if (!list) this.crosswalkIndex.set(person.crosswalkId, list = []);
    list.push(person);
    return person;
  }

  // Pose history per moving agent (x, y, yaw, v, vx, vy per tick) for delayed perception.
  recordHistory() {
    if (!this.useHistory) return;
    const size = this.historySize;
    const slot = (this.tick % size) * 6;
    for (const agent of this.agents.values()) {
      if (agent.static) continue;
      if (!agent.hist) {
        agent.hist = new Float64Array(size * 6);
        agent.histFrom = this.tick;
      }
      const h = agent.hist;
      h[slot] = agent.x; h[slot + 1] = agent.y; h[slot + 2] = agent.yaw;
      h[slot + 3] = agent.v; h[slot + 4] = agent.vx; h[slot + 5] = agent.vy;
    }
  }

  // Writes the state of `other` as perceived by `observer` (reaction delay) into out.
  perceived(observer, other, out) {
    out.x = other.x; out.y = other.y; out.yaw = other.yaw; out.v = other.v;
    out.vx = other.vx ?? Math.cos(other.yaw) * other.v;
    out.vy = other.vy ?? Math.sin(other.yaw) * other.v;
    const delay = observer.profile?.reaction ?? 0;
    if (delay <= 0 || other.static || !other.hist) return out;
    const back = Math.min(this.tick - other.histFrom, this.historySize - 1, Math.ceil(delay / DT - 1e-9));
    if (back <= 0) return out;
    const slot = ((this.tick - back) % this.historySize) * 6;
    const h = other.hist;
    // Drivers see where things are but react late to speed changes: the delayed state is carried
    // forward at its delayed velocity (errors come only from what changed since).
    const lag = back * DT;
    out.vx = h[slot + 4]; out.vy = h[slot + 5];
    out.x = h[slot] + out.vx * lag; out.y = h[slot + 1] + out.vy * lag; out.yaw = h[slot + 2]; out.v = h[slot + 3];
    return out;
  }

  objectList() {
    const objects = [];
    for (const agent of this.agents.values()) objects.push(agent);
    for (const person of this.pedestrians.values()) if (person.state !== "done") objects.push(person);
    return objects;
  }

  // Grid over arbitrary objects (debug helpers); the step itself reuses this.grid.
  buildGrid(objects, cell) {
    const grid = new SpatialGrid(cell);
    for (const object of objects) grid.insert(object);
    return grid;
  }

  // Lateral road extents at arc length s on the agent's path (left positive).
  edges(agent, s) {
    const piece = agent.route.path.pieceAt(s);
    const lane = piece.lane;
    const width = laneWidthOf(lane);
    if (piece.kind === "movement") {
      return { right: -width / 2 - 0.6, rightOwn: -width / 2 - 0.6, leftOwn: width / 2, leftBorrow: width / 2 + 0.6, opposite: null, bay: 0, width, lane };
    }
    const local = s - piece.s0;
    let bay = 0;
    for (const place of lane.passing_places ?? []) {
      if (local >= place.s_from_m && local <= place.s_to_m) {
        const ramp = Math.min(local - place.s_from_m, place.s_to_m - local, 4) / 4;
        bay = Math.max(bay, place.extra_width_m * Math.min(1, ramp));
      }
    }
    const shoulder = lane.shoulder_right_m ?? 0.25;
    const opposite = lane.opposite_lane_id ? this.lanes.get(lane.opposite_lane_id) : null;
    const adjacent = lane.adjacent_left_id ? this.lanes.get(lane.adjacent_left_id) : null;
    const adjacentRight = lane.adjacent_right_id ? this.lanes.get(lane.adjacent_right_id) : null;
    const leftBorrow = width / 2 + (opposite ? laneWidthOf(opposite) + (opposite.shoulder_right_m ?? 0.25) : adjacent ? laneWidthOf(adjacent) : 0);
    const right = adjacentRight ? -width / 2 - laneWidthOf(adjacentRight) - (adjacentRight.shoulder_right_m ?? 0.25) : -width / 2 - shoulder - bay;
    const rightOwn = adjacentRight ? -width / 2 : right;
    return { right, rightOwn, leftOwn: width / 2, leftBorrow, opposite, adjacent, adjacentRight, bay, width, lane };
  }

  // --- decisions ------------------------------------------------------------------------------------

  // Perception radius: what a driver needs at its speed; wide on narrow two-way roads (meeting) and
  // for borrowing decisions (oncoming gap).
  perceptionRadius(agent, wide) {
    if (wide) return 170;
    return Math.min(170, 45 + Math.abs(agent.v) * 6.5);
  }

  observeNeighbors(agent, grid, radius = 170) {
    const path = agent.route.path;
    const result = [];
    const nearby = this.nearScratch ??= [];
    nearby.length = 0;
    grid.near(agent.x, agent.y, radius, nearby);
    const other = this.perceivedScratch ??= {};
    const limit2 = (radius + 10) * (radius + 10);
    for (let index = 0; index < nearby.length; index++) {
      const raw = nearby[index];
      if (raw === agent || raw.state === "done") continue;
      this.perceived(agent, raw, other);
      const ex = other.x - agent.x;
      const ey = other.y - agent.y;
      if (ex * ex + ey * ey > limit2) continue;
      const projection = path.project(other.x, other.y, agent.s - 40, agent.s + radius + 10);
      if (!projection || Math.abs(projection.d) > 14) continue;
      if (Math.abs((raw.z ?? 0) - projection.z) > 3) continue;
      const relative = wrap(other.yaw - projection.yaw);
      const cos = Math.abs(Math.cos(relative));
      const sin = Math.abs(Math.sin(relative));
      const noise = this.perceptionNoise(agent, raw);
      const vx = other.vx;
      const vy = other.vy;
      const vAlong = vx * Math.cos(projection.yaw) + vy * Math.sin(projection.yaw);
      const vLat = -vx * Math.sin(projection.yaw) + vy * Math.cos(projection.yaw);
      let direction = "same";
      if (raw.type === "pedestrian" || (!raw.static && raw.type !== "obstacle" && Math.abs(relative) > 0.9 && Math.abs(relative) < 2.25)) direction = "cross";
      else if (Math.abs(relative) >= 2.25) direction = "opposite";
      result.push({
        agent: raw, s: agent.s + (projection.s - agent.s) * noise, d: projection.d, ds: (projection.s - agent.s) * noise,
        halfLat: 0.5 * (raw.length * sin + raw.width * cos), halfLon: 0.5 * (raw.length * cos + raw.width * sin),
        vAlong, vLat, direction,
      });
    }
    return result;
  }

  // Per-step perception noise (S-44, Ruling R4): the main stream under "pre-g27"; in "off" engine.sandbox.perception_noise
  // under the observer's drawKey, event [tick, observed uid], so it shares no stream with anything else. Since the D11
  // amendment of 2026-11-28 (user decision 3) that purpose hashes once per (observer, tick) and mixes the uid with
  // SplitMix64 (library engine-streams.js); this call is unchanged.
  perceptionNoise(agent, raw) {
    if (!this.legacy) {
      if (!agent.profile.perceptionNoise) return 1;
      const key = this.perceptionKey ??= [0, 0]; // one event-key array, refilled per draw (the library keeps no reference)
      key[0] = this.tick;
      key[1] = raw.uid;
      return 1 + (engineUniform(this.streams, "engine.sandbox.perception_noise", agent.drawKey, key) * 2 - 1) * agent.profile.perceptionNoise;
    }
    const noise = agent.profile.perceptionNoise ? 1 + (this.rng() * 2 - 1) * agent.profile.perceptionNoise : 1;
    return noise;
  }

  isBlockingObject(other) {
    if (other.static || other.state === "collided") return true;
    if (other.type === "pedestrian") return false;
    return other.v < 0.5 && other.stoppedFor > 4 &&
      !WAITING.has(other.waitReason);
  }

  // Two vehicles from different movements stopped nose to nose where their paths merge, each waiting for
  // the other: the one that can move without touching (its next 1.5 m of path is clear) goes first; if both
  // can, the one nearer the end of its movement. Returns true when `agent` may ignore `other` as a leader.
  mergeStandoff(agent, other, direction) {
    if (other.type === "pedestrian" || other.static || other.state === "collided" || !other.route) return false;
    // Once decided (here or by resolveDeadlocks), keep going for a few seconds while the way stays clear.
    if (agent.mergeGo?.get(other.id) > this.time) return agent.ghost?.get(other.id) > this.time || this.probeClear(agent, other);
    if (direction === "opposite" || agent.v > 1 || other.v > 1 || Math.max(agent.stoppedFor, other.stoppedFor) < 3 || other.waitFor !== agent.id) return false;
    const mine = agent.route.path.pieceAt(agent.s);
    const theirs = other.route.path.pieceAt(other.s);
    if (mine.id === theirs.id || (mine.kind !== "movement" && theirs.kind !== "movement")) return false;
    if (!this.probeClear(agent, other)) return false;
    const left = mine.s1 - agent.s, theirsLeft = theirs.s1 - other.s;
    const go = !this.probeClear(other, agent) || left < theirsLeft - 0.1 || (Math.abs(left - theirsLeft) <= 0.1 && agent.uid < other.uid);
    if (go) (agent.mergeGo ??= new Map()).set(other.id, this.time + 6);
    return go;
  }

  // A pedestrian standing beside the vehicle's body (outside its width, not ahead of its front) who waits for this
  // vehicle — directly (person.blockedBy) or through a circular wait found by resolveDeadlocks (agent.pedPass) —
  // would wait for ever if the vehicle waited for them too. The vehicle edges forward at walking pace instead,
  // while its body over the next 2.5 m of path (with its swing in a turn) stays clear of them.
  passPedestrian(agent, person) {
    if (person.v > 0) return false;
    if (person.blockedBy !== agent.id && !(agent.pedPass?.id === person.id && agent.pedPass.until > this.time)) return false;
    const c = Math.cos(agent.yaw), s = Math.sin(agent.yaw);
    const dx = person.x - agent.x, dy = person.y - agent.y;
    const along = dx * c + dy * s, across = -dx * s + dy * c;
    if (along > agent.length / 2 || Math.abs(across) < agent.width / 2 + person.width / 2 + 0.05) return false;
    return this.probeClear(agent, person, 2.5, PEDESTRIAN_PASS_PAD_M);
  }

  // Whether the body stays clear of `other` over the next `ahead` metres of path (sampled, so the swing of
  // a long vehicle in a turn is seen).
  probeClear(agent, other, ahead = 2.5, pad = 0.4) {
    // G26-D20 (a′) (flag on): the kinematic body ahead at v_lo and v_hi (kinematics.js probeSweep).
    if (this.rearAxle) {
      for (const rect of probeSweep(this, agent, ahead)) {
        if (satOverlap({ x: rect.x, y: rect.y, yaw: rect.yaw, length: rect.length + pad, width: rect.width + pad }, other)) return false;
      }
      return true;
    }
    for (let step = 0.5; step <= ahead + 1e-9; step += 0.5) {
      const pose = agent.route.path.offsetPose(agent.s + step, agent.d);
      if (satOverlap({ x: pose.x, y: pose.y, yaw: pose.yaw, length: agent.length + pad, width: agent.width + pad }, other)) return false;
    }
    return true;
  }

  // Weather/road limits for one driver, refreshed every 0.5 s (staggered across agents).
  driverLimits(agent) {
    if (agent.limits && (this.tick + agent.uid) % 10) return agent.limits;
    agent.road_class = agent.route.path.pieceAt(agent.s).lane?.road_class ?? null;
    agent.limits = this.physics.driverLimits(agent, agent.profile.v0);
    return agent.limits;
  }

  decide(agent, grid) {
    const p = agent.profile;
    const path = agent.route.path;
    const front = agent.s + agent.length / 2;
    const edges = this.edges(agent, agent.s);
    const wide = !!agent.meeting || !!agent.maneuver?.borrow || (edges.opposite && edges.leftBorrow - edges.right < 7.5);
    const radius = this.perceptionRadius(agent, wide);
    let neighbors = this.observeNeighbors(agent, grid, radius);
    const corridor = agent.width / 2 + 0.2 + 0.015 * agent.v;
    const constraints = []; // { gap, speed, reason, hard }
    let speedCap = Infinity;
    let waitReason = null;
    agent.shuffle = false;

    // Curve speed and lane limits (with physics, the accepted lateral acceleration falls with the road friction).
    const limits = this.physics ? this.driverLimits(agent) : null;
    const curvature = Math.max(path.curvature(agent.s + 6), path.curvature(agent.s + 18), path.curvature(agent.s + 30) * 0.8);
    if (curvature > 1e-4) speedCap = Math.min(speedCap, Math.sqrt((limits?.lateralAccel ?? 2.6) / curvature));
    const lane = path.pieceAt(agent.s).lane;
    const laneLimit = lane ? this.rules.speedLimit(lane) : null;
    if (laneLimit !== null) speedCap = Math.min(speedCap, laneLimit * (p.aggressive ? 1.15 : 1));

    // Leaders: objects ahead whose lateral extent overlaps the corridor.
    // G26-D10 (a) (flag on): the agent's own extent from its outline and the steady turn envelope (P10), with the
    // corridor's margin m = corridor − w/2 on each side; it replaces the bend/swing estimate.
    const own = this.rearAxle ? ownExtent(this, agent) : null;
    let maneuverRange = null;
    if (agent.maneuver?.target_offset_m !== undefined) {
      const t = agent.maneuver.target_offset_m;
      maneuverRange = this.rearAxle ? [Math.min(own.lo, t - agent.width / 2) - (corridor - agent.width / 2), Math.max(own.hi, t + agent.width / 2) + (corridor - agent.width / 2)]
        : [Math.min(agent.d, t) - corridor, Math.max(agent.d, t) + corridor];
    }
    let blocking = null;
    let intruder = null; // nearest oncoming vehicle in our corridor
    // Off-tracking in curves: straight bodies on a curved path swing outward at their ends.
    const bend = path.curvature(agent.s) / 8;
    for (const object of neighbors) {
      const gap = object.ds - object.halfLon - agent.length / 2;
      if (gap < -object.halfLon * 2 - agent.length) continue;
      if (object.ds <= 0 && gap < -0.5) continue;
      const swing = bend * (agent.length * agent.length + object.agent.length * object.agent.length);
      let overlap = this.rearAxle ? object.d + object.halfLat > own.lo - (corridor - agent.width / 2) && object.d - object.halfLat < own.hi + (corridor - agent.width / 2)
        : Math.abs(object.d - agent.d) < object.halfLat + corridor + swing;
      if (!overlap && object.direction === "opposite" && maneuverRange) {
        overlap = object.d + object.halfLat > maneuverRange[0] && object.d - object.halfLat < maneuverRange[1];
      }
      if (!overlap && object.direction === "cross") {
        const arrival = Math.max(0, gap) / Math.max(agent.v, 1);
        const predicted = object.d + object.vLat * Math.min(arrival, 3);
        // Extra margin only for someone moving toward our path (not for a person standing aside).
        const toward = (object.d - this.trackD(agent)) * object.vLat < -0.01;
        overlap = arrival < 3 && (this.rearAxle
          ? predicted + object.halfLat > own.lo - (corridor - agent.width / 2) - (toward ? 0.3 : 0.05) && predicted - object.halfLat < own.hi + (corridor - agent.width / 2) + (toward ? 0.3 : 0.05)
          : Math.abs(predicted - agent.d) < object.halfLat + corridor + (toward ? 0.3 : 0.05));
      }
      if (!overlap) continue;
      // A driver held by an officer cannot go first (directors.js heldByOfficer; Task 11 ruling): an oncoming or
      // crossing one is not waited for while the body stays clear of it over the stopping distance ahead (sampled
      // with the swing, probeClear), instead of the swing allowance above. Never true without an officer.
      if (object.direction !== "same" && this.directors.heldByOfficer(object.agent) &&
          // Lookahead: the comfortable stopping distance v²/(2b) plus 1 m, at least 2.5 m (both [假設], Task 11).
          this.probeClear(agent, object.agent, Math.max(2.5, agent.v * agent.v / (2 * p.b) + 1))) continue;
      if (object.agent.type === "pedestrian" && this.passPedestrian(agent, object.agent)) {
        speedCap = Math.min(speedCap, PEDESTRIAN_PASS_MPS);
        continue;
      }
      if (this.mergeStandoff(agent, object.agent, object.direction)) {
        speedCap = Math.min(speedCap, 1.5); // edge past the other at walking pace
        continue;
      }
      const leaderSpeed = object.direction === "cross" ? 0 : object.vAlong;
      // Keep extra room behind objects that will have to be driven around.
      const room = object.direction === "same" && this.isBlockingObject(object.agent) ? (agent.type === "motorcycle" ? 1.0 : 3.0) : 0;
      constraints.push({ gap: gap - room, room, speed: leaderSpeed,
        reason: object.direction === "opposite" ? "oncoming" : object.agent.type === "pedestrian" ? "pedestrian" : "queue", by: object.agent.id,
        slow: object.agent.type !== "pedestrian" && object.vAlong < 2.5, along: 2 * object.halfLon, direction: object.direction });
      if (object.direction !== "cross" && (!blocking || gap < blocking.gap)) blocking = { ...object, gap };
      if (object.direction === "opposite" && (!intruder || gap < intruder.gap)) intruder = { object, gap };
      const closing = agent.v - leaderSpeed;
      if (closing > 1 && gap > 0 && gap / closing < 1.4 && gap < 20) this.flagNearMiss(agent, object.agent, gap / closing);
    }

    // Narrow two-way roads: meeting logic with the nearest oncoming vehicle.
    let meetingTarget = null;
    const capSpeed = value => { speedCap = Math.min(speedCap, value); };
    if (agent.meeting) {
      // Stay with the partner of the active meeting until it has passed.
      const meeting = this.meetings.get(agent.meeting);
      const partnerId = meeting ? (meeting.a === agent.id ? meeting.b : meeting.a) : null;
      const partner = neighbors.find(object => object.agent.id === partnerId);
      if (meeting && partner && this.agents.get(partnerId)?.state !== "collided") {
        meetingTarget = this.resolveMeeting(agent, partner, constraints, capSpeed);
      } else if (meeting) this.endMeeting(agent.meeting, meeting);
      else agent.meeting = null;
    } else if (edges.opposite && this.widthProfile(agent.route)) {
      // Narrow two-way road: reserve one-lane stretches, keep right and pass slowly when meeting.
      this.narrowClaims(agent, constraints);
      let oncoming = null;
      let leaderAhead = Infinity;
      for (const object of neighbors) {
        const other = object.agent;
        if (other.type === "pedestrian" || other.static || other.state === "collided" || object.ds + object.halfLon <= 0) continue;
        if (object.direction === "opposite" && (!oncoming || object.ds < oncoming.ds)) oncoming = object;
        else if (object.direction === "same" && object.ds > 0 && Math.abs(object.d - agent.d) < 3 && object.ds < leaderAhead) leaderAhead = object.ds;
      }
      if (oncoming) {
        const other = oncoming.agent;
        const required = agent.width + other.width + 0.9;
        const gap = oncoming.ds - oncoming.halfLon - agent.length / 2;
        // Last resort when two vehicles still end up nose to nose: negotiate (wide spot or reversing).
        const faceOff = agent.v < 0.3 && gap < 12 && agent.waitFor === other.id && other.waitFor === agent.id;
        agent.faceOff = faceOff ? (agent.faceOff ?? 0) + DT : 0;
        if (agent.faceOff > 6 && !other.meeting && leaderAhead > oncoming.ds) {
          meetingTarget = this.resolveMeeting(agent, oncoming, constraints, capSpeed);
        } else if (gap < 60) {
          // Aim for the right edge where we will be alongside (pull into a bay while passing).
          const meet = gap < 30 ? Math.min(agent.s + oncoming.ds, agent.s + 25) : agent.s;
          meetingTarget = Math.min(this.rightmost(agent), this.rightmost(agent, meet));
          if (gap < 15 && agent.v < 2) agent.shuffle = true;
          const index = clamp(Math.round(agent.s), 0, agent.route.widths.length - 1);
          const width = agent.route.widths[index] + agent.route.extras[index];
          if (gap < 25 && width < required + 0.9) capSpeed(clamp(1.4 + (width - required) * 4, 1.4, 4.5));
        }
      }
    } else if (intruder && intruder.gap < 30 && !agent.maneuver?.borrow && edges.opposite && !intruder.object.agent.static &&
        intruder.object.agent.route?.path.pieceAt(intruder.object.agent.s).lane?.id === edges.opposite.id) {
      // Wide road, but an oncoming vehicle is in our lane (passing an obstruction): slow down and make
      // room at the right edge so it can get back.
      meetingTarget = this.rightmost(agent);
      capSpeed(Math.max(1.5, intruder.gap / 4));
      if (agent.v < 1) agent.shuffle = true;
    }    if (agent.reverse) {
      const crowded = neighbors.some(object => object.direction === "same" && object.ds < 0 &&
        -object.ds - object.halfLon - agent.length / 2 < 4);
      if (crowded) {
        agent.reverse = false;
        const meeting = this.meetings.get(agent.meeting);
        if (meeting) meeting.mode = "crawl";
      }
    }

    // Swerve / filter around a blocking object.
    const inJunction = path.pieceAt(front).kind === "movement";
    // Inside a junction only real obstructions (parked objects, wrecks) are driven around: lane splitting
    // past vehicles stalled in the box puts motorcycles across other movements' paths.
    const obstruction = other => other.static || other.state === "collided";
    if (inJunction && agent.maneuver?.type === "filter") {
      const reason = this.agents.get(agent.maneuver.reason_agent_id);
      if (!reason || !obstruction(reason)) this.endManeuver(agent, "junction");
    }
    // Likewise in a flagger's work segment (directors.js holdsPass): a filter past a vehicle, begun before it, ends,
    // and the rider gets back in line (a return, which holds its offset while the band beside it is taken).
    if (agent.maneuver?.type === "filter") {
      const reason = this.agents.get(agent.maneuver.reason_agent_id);
      if ((!reason || !obstruction(reason)) && this.directors.holdsPass(agent, { agent: reason ?? { static: false } })) {
        this.emit({ type: "maneuver_end", agent_id: agent.id, maneuver: this.publicManeuver(agent.maneuver), outcome: "work_zone" });
        agent.maneuver = { type: "return", target_offset_m: this.homeOffset(agent), reason_agent_id: agent.maneuver.reason_agent_id };
      }
    }
    // A swerve, filter or return that runs into another obstruction is re-planned around it.
    const current = agent.maneuver;
    const replan = !!current && ["swerve", "filter", "return"].includes(current.type) && !!blocking &&
      blocking.direction === "same" && blocking.agent.id !== current.reason_agent_id && this.isBlockingObject(blocking.agent) && blocking.gap < 12;
    if ((!current || replan) && !agent.meeting && (agent.cooldown <= this.time || replan) && blocking &&
        agent.distractedUntil <= this.time && // a distracted driver does not react with a maneuver either
        (!inJunction || obstruction(blocking.agent)) && !this.directors.holdsPass(agent, blocking)) { // flagger zone: held, or passing a vehicle
      const motorcycle = agent.type === "motorcycle";
      const lookahead = Math.max(18, agent.v * 4);
      const slowLeader = blocking.vAlong < Math.max(2.5, agent.v * 0.6);
      const queueAtRed = motorcycle && !p.ignoresRed && agent.v <= QUEUE_FILTER_SPEED && blocking.agent.type === "motorcycle" &&
        blocking.vAlong < 0.5 && ["signal", "queue", "police"].includes(blocking.agent.waitReason) &&
        lane && path.pieceAt(blocking.s).lane?.id === lane.id && agent.route.stops.some(stop =>
          !stop.virtual && stop.lane === lane.id && this.controlFor(stop.group, stop.lane)?.state === "red" &&
          stop.s >= Math.max(front, blocking.s + blocking.halfLon) && stop.s - front < 25);
      const eligible = blocking.gap < lookahead && blocking.direction === "same" &&
        (this.isBlockingObject(blocking.agent) || queueAtRed || (motorcycle && slowLeader && blocking.agent.type !== "motorcycle"));
      if (eligible) {
        // Borrowing needs the full oncoming view.
        if (radius < 170) neighbors = this.observeNeighbors(agent, grid, 170);
        const option = this.passOption(agent, blocking, neighbors, queueAtRed);
        if (option.maneuver) {
          // Same line as the maneuver in progress: just extend it past the new object.
          if (replan && current.type !== "return" && Math.abs(option.maneuver.target_offset_m - current.target_offset_m) < 0.3) {
            current.clearS = Math.max(current.clearS ?? -Infinity, option.maneuver.clearS);
          } else this.startManeuver(agent, option.maneuver);
        } else if (option.blocked && this.isBlockingObject(blocking.agent)) {
          waitReason = "blocked";
          // Waiting for a gap in oncoming traffic: mark where oncoming drivers would have to stop to let us by.
          if (option.borrow && agent.v < 0.5) {
            agent.blockedSince ??= this.time;
            const gate = path.pose(agent.s + option.passEnd + 16);
            agent.passGate = { x: gate.x, y: gate.y };
          }
        }
      }
    }
    const borrowing = agent.maneuver?.borrow && agent.maneuver.clearS !== undefined && agent.s - agent.length / 2 < agent.maneuver.clearS + 1.5;
    if (borrowing) {
      // Passing through the oncoming lane: oncoming drivers who can still stop let us finish.
      const gate = path.pose(agent.maneuver.clearS + agent.length + 8);
      agent.passGate = { x: gate.x, y: gate.y };
      agent.blockedSince = -Infinity;
    } else if (waitReason !== "blocked") {
      agent.blockedSince = null;
      agent.passGate = null;
    }
    // A pass already under way (blockedSince -Infinity) is let finish by oncoming drivers who can still stop: collision
    // avoidance. Alternate passing under a flagger is SegmentControl's job (directors.js), not a per-driver gate.
    // Otherwise oncoming drivers keep their right of way in their own lane and the waiting driver needs a real gap.
    if (!agent.maneuver?.borrow) for (const object of neighbors) {
      const other = object.agent;
      if (object.direction !== "opposite" || !other.passGate || object.ds < 0 || other.blockedSince !== -Infinity) continue;
      const gate = path.project(other.passGate.x, other.passGate.y, agent.s - 5, agent.s + object.ds + 5);
      if (!gate || gate.distance > 6) continue;
      const gap = gate.s - front - 1;
      if (gap > agent.v * agent.v / (2 * p.b) - 1) constraints.push({ gap, speed: 0, reason: "yield", by: other.id });
    }
    if (agent.maneuver && agent.maneuver.type !== "pass_oncoming" && agent.maneuver.type !== "yield_oncoming" && agent.maneuver.type !== "pull_over") {
      this.continueManeuver(agent, neighbors, cap => { speedCap = Math.min(speedCap, cap); });
    }

    // Signals and STOP control.
    for (const stop of agent.route.stops) {
      const distance = stop.s - front;
      if (distance < -0.5 || distance > 140) continue;
      // Effective control (police over the lamp). An officer's lane, virtual stop lines included, takes the police
      // branch (directors.js policeStop): it replaces the lamp, the map's STOP control, signs and turn on red.
      const effective = this.controlFor(stop.group, stop.lane ?? null);
      if (effective?.source === "police") {
        this.directors.policeStop(agent, stop, distance, constraints, limits);
        continue;
      }
      // Signs from the toolbar count only where no signal runs (rules.sign returns "none" otherwise).
      const sign = stop.lane ? this.rules.sign(stop.lane) : "none";
      if (sign === "yield" && distance < 30) speedCap = Math.min(speedCap, Math.max(4.5, distance * 0.45));
      let control = !!stop.control || sign === "stop";
      let key = stop.id;
      // `control` above is the STOP control of this stop line.
      const state = effective?.state ?? "unknown";
      // Turn on red: a right turn may go after a full stop, yielding to every permitted movement.
      if (!control && state === "red" && stop.movement && this.rules.turnOnRed(stop.lane) &&
          turnOf(this.movements.get(stop.movement)) === "right") {
        control = true;
        key = `${stop.id}:red`;
      }
      if (agent.redTurn === stop.movement && state !== "red") agent.redTurn = null;
      if (control) {
        if (agent.stopDone.has(key)) {
          if (key !== stop.id) agent.redTurn = stop.movement;
          continue;
        }
        constraints.push({ gap: distance - 0.3, speed: 0, reason: "stop_sign" });
        if (distance < 1.6 && agent.v < 0.15) {
          agent.stopTimer = (agent.stopTimer ?? 0) + DT;
          if (agent.stopTimer >= 1.0) {
            agent.stopDone.add(key);
            agent.stopTimer = 0;
            this.emit({ type: "stop_sign_full_stop", agent_id: agent.id, stop_line_id: stop.id, stopped_ticks: Math.round(1 / DT),
              ...(key !== stop.id ? { turn_on_red: true } : {}) });
          }
        }
        continue;
      }
      if (stop.virtual) continue;
      if (state === "green" || state === "unknown" || state === "off") continue;
      if (state === "red" && p.ignoresRed) continue;
      let mustStop = state === "red";
      if (state === "yellow") {
        if (!agent.yellow.has(stop.id)) {
          const needed = agent.v * agent.v / (2 * Math.max(0.5, distance));
          agent.yellow.set(stop.id, needed <= p.b * (p.aggressive ? 0.9 : 1.3));
        }
        mustStop = agent.yellow.get(stop.id);
      }
      if (mustStop) constraints.push({ gap: distance - 0.3, speed: 0, reason: "signal" });
    }
    // Flaggers (directors.js): held short of the stop position of a single-lane zone. Outside the `released` guard
    // below, so breaking a circular wait never lets a driver past a flagger.
    this.directors.constrain(agent, front, constraints, limits);

    // Junction conflict points. Keep conflict areas clear: do not enter one unless the queue ahead
    // leaves room to get the whole vehicle past it.
    let queueFree = Infinity;
    let queueBy = null;
    for (const constraint of constraints) {
      if ((constraint.reason === "queue" || constraint.reason === "oncoming") && constraint.slow && constraint.gap < queueFree) {
        queueFree = constraint.gap;
        queueBy = constraint.by;
      }
    }
    const released = agent.goUntil > this.time; // let go to break a circular wait
    for (const conflict of agent.route.conflicts) {
      if (released) break;
      const distance = conflict.s - front;
      if (distance > 70 || conflict.s + agent.length / 2 < agent.s - 0.5) continue;
      const effective = distance - Math.abs(agent.d);
      if (queueFree < distance + agent.length + 2.5 && effective >= 1.5 && this.rules.blockBox(conflict.movement) &&
          !(agent.v > 2 && effective < agent.v * agent.v / (2 * p.b * 1.6))) {
        constraints.push({ gap: distance - 2.0 - Math.abs(agent.d), speed: 0, reason: "box", by: queueBy, queue: true });
        continue;
      }
      const yieldTo = this.mustYield(agent, conflict, distance);
      if (yieldTo) constraints.push({ gap: distance - yieldTo.width / 2 - 1.5 - Math.abs(agent.d), speed: 0, reason: "yield", hard: false, by: yieldTo.id });
    }
    if (!released) this.keepCrosswalksClear(agent, front, constraints);
    else agent.crosswalkHold = false;

    // Crosswalks: give way to pedestrians on or entering the vehicle's crossing point.
    for (const crossing of agent.route.crossings) {
      const distance = crossing.s0 - front;
      // Already on the crossing: clear it (the leader check still stops for a person in the way).
      if (distance < 0 || distance > 60) continue;
      const canStop = distance > agent.v * agent.v / (2 * p.b * 1.5) || agent.v < 1;
      for (const person of this.crosswalkIndex.get(crossing.id) ?? []) {
        if (person.state === "done" || person.blockedBy === agent.id) continue;
        const ahead = (crossing.pc - person.p) * person.direction;
        // Someone pinned on the crossing by another, standing vehicle (no way past it, not side-stepping round
        // its end) is given way to only near our path: they cannot walk into it before we have passed. Anyone
        // else, including a person side-stepping or waiting for a moving vehicle, may walk on at any moment.
        const held = person.v === 0 && person.pinned && person.blockedBy !== agent.id;
        const onCrossing = person.state === "walking" && ahead > -2.5 && ahead < (held ? 2.5 : 7);
        const walkSignal = this.controlFor(person.group, null, crossing.id)?.state ?? "green";
        // Someone held at the kerb by a vehicle standing on the crossing is not about to step out, until the way
        // has started to open (then they may within the second).
        const kerbHeld = person.kerbHold && !(person.kerbOpenFor > 0);
        const starting = canStop && person.state === "waiting" && !kerbHeld && (walkSignal === "green" || walkSignal === "off") && ahead < 7;
        if (onCrossing || starting) {
          constraints.push({ gap: distance - 1.0, speed: 0, reason: "crosswalk", by: person.id });
          break;
        }
      }
    }

    // Longitudinal command. With physics, the road and weather bound what drivers do: the available
    // friction caps braking and acceleration, the sight distance caps speed, wet roads lengthen headway.
    const accel = limits ? Math.min(p.a, limits.maxAccel) : p.a;
    const comfort = limits ? Math.min(p.b, limits.maxBrake * 0.55) : p.b;
    const headway = limits ? p.T * limits.headwayScale : p.T;
    // U5 (G27 1b): capability = catalogue capability x grip (mu / the dry peak), capped at 0.92 * mu * g. Where mu.peak is 1 it is the legacy
    // Math.min(p.bMax, maxBrake) bit for bit. A bMax that is not finite and positive, or a mu.peak that is not positive, is outside brakingCapability's domain and keeps the legacy form.
    const bMax = !limits ? p.bMax : this.legacy || !(Number.isFinite(p.bMax) && p.bMax > 0 && limits.mu.peak > 0) ? Math.min(p.bMax, limits.maxBrake) :
      brakingCapability(p.bMax, limits.mu.peak / DRY_PEAK_MU, limits.mu.peak, G, FRICTION_LIMIT_ZETA);
    const v0 = Math.min(p.v0, speedCap, limits?.speedCap ?? Infinity);
    let acc = idm(agent.v, v0, accel, comfort, headway, p.s0);
    let reason = null;
    agent.waitFor = null;
    for (const constraint of constraints) {
      const value = idm(agent.v, v0, accel, comfort, headway, constraint.reason === "queue" || constraint.reason === "oncoming" ? p.s0 : 0.5,
        constraint.gap, constraint.speed);
      if (value < acc) {
        acc = value;
        reason = constraint.reason;
        agent.waitFor = constraint.by ?? null;
      }
      if (constraint.gap < 0 && constraint.reason !== "queue" && agent.v > 0.5 && constraint.gap > -3) acc = Math.min(acc, -bMax);
    }
    // Low-speed creep while a swerve is in progress so lateral motion can complete.
    if (agent.maneuver && ["swerve", "filter"].includes(agent.maneuver.type) && reason === "queue" && agent.v < 1.5 &&
        Math.abs(agent.dTarget - this.trackD(agent)) > 0.03) {
      // Creep only while there is real room ahead (gap without the keep-back margin); else edge sideways.
      let nearest = Infinity;
      for (const item of constraints) if (item.reason === "queue") nearest = Math.min(nearest, item.gap + (item.room ?? 0));
      // A director's stop counts as room too (directors.js; spec §7: nothing bypasses it). Without directors there
      // are no such constraints and this is a no-op.
      for (const item of constraints) if (DIRECTOR_STOPS.has(item.reason)) nearest = Math.min(nearest, item.gap);
      // Keep the stopping distance at the current grip in hand: nosing up to the obstruction leaves no room to turn out.
      if (nearest > 0.6 + agent.v * agent.v / (2 * bMax)) acc = Math.max(acc, 0.5);
      else agent.shuffle = true;
    } else if (!agent.reverse && agent.v < 0.4 && Math.abs((agent.dTarget ?? this.trackD(agent)) - this.trackD(agent)) > 0.25) {
      // A stopped vehicle cannot move sideways; roll forward slowly when there is room so it can reposition.
      const nearest = constraints.reduce((min, item) => Math.min(min, item.gap), Infinity);
      if (nearest > 1.5) acc = Math.max(acc, 0.4);
    }
    if (agent.script?.type === "sudden_brake") {
      if (agent.v > 0.1 && agent.script.holdUntil === null) acc = -agent.script.decel;
      else {
        agent.script.holdUntil ??= this.time + agent.script.hold;
        acc = Math.min(acc, 0);
        if (this.time >= agent.script.holdUntil) agent.script = null;
      }
    }
    if (p.distractionRate > 0 && agent.nextDistraction <= this.time) {
      if (this.legacy) {
        agent.distractedUntil = this.time + 1.2 + this.rng() * 1.8;
        agent.nextDistraction = this.time + -Math.log(1 - this.rng()) / p.distractionRate;
      } else {
        // "off" (D11): the agent's j-th distraction lasts duration [j]; the next one starts after interval [j + 1].
        const j = agent.distractions++;
        agent.distractedUntil = this.time + 1.2 + engineUniform(this.streams, "engine.sandbox.distraction_duration", agent.drawKey, [j]) * 1.8;
        agent.nextDistraction = this.time + -Math.log(1 - engineUniform(this.streams, "engine.sandbox.distraction_interval", agent.drawKey, [j + 1])) / p.distractionRate;
      }
    }
    if (agent.distractedUntil > this.time) acc = agent.frozenAcc;
    else agent.frozenAcc = acc;
    if (agent.reverse) acc = agent.v > -1.2 ? -1.0 : 0;
    agent.acc = clamp(acc, -bMax, accel * 1.3);
    agent.waitReason = agent.v < 0.5 ? (waitReason ?? (agent.meeting ? "meeting" : reason)) : null;

    // Lateral target.
    if (meetingTarget !== null) agent.dTarget = meetingTarget;
    else if (agent.maneuver?.hold) agent.dTarget = this.trackD(agent);
    else if (agent.maneuver?.target_offset_m !== undefined && agent.maneuver.target_offset_m !== null) agent.dTarget = agent.maneuver.target_offset_m;
    else agent.dTarget = this.homeOffset(agent);
    // Safety layer for every lateral move: never slide into something that is alongside.
    if (Math.abs(agent.dTarget - this.trackD(agent)) > 0.05 && !this.lateralClear(agent, neighbors, agent.dTarget)) agent.dTarget = this.trackD(agent);
    // Stopped nose to nose while partly in the oncoming lane: edge back toward our side with small shuffles.
    else if (agent.v < 0.5 && reason === "oncoming" && agent.dTarget < this.trackD(agent) - 0.1) agent.shuffle = true;
  }

  // Keep crosswalks clear. Where the slow queue ahead would bring the vehicle to rest with its body on a
  // crosswalk, it holds before that crosswalk instead; for a crosswalk inside a junction movement that it has not
  // entered yet, it holds at the movement's stop line.
  //  - Stop line: 道路交通安全規則 §102-I-13 — at a signalized junction, when the lane ahead (straight on or into
  //    the turn) is congested, stop before the stop line and do not enter the junction (penalty: 道路交通管理處罰
  //    條例 §58-3). The movement starts at the stop line and ends past the far (exit) crosswalk, so "room to clear"
  //    is room for the whole body beyond that crosswalk. 汽車 includes 機車 (規則 §2-I-1).
  //  - Near crosswalk: 道路交通標誌標線號誌設置規則 §170-I — a stopped vehicle's front overhang must not pass the
  //    stop line, which is set before the crosswalk.
  //  - Any other crosswalk, and the exit crosswalk once inside the junction: assumed (needs source). Analogy
  //    only: 規則 §111-I-1 bars 臨時停車 on a crosswalk, but 處罰條例 §3-10 defines that as stopping to set down
  //    or load, not a queue standstill; 規則 §103-II has drivers give way to pedestrians on the crosswalk.
  // The toolbar's junction rule blockBox: false switches this off for that junction's crosswalks, with the box rule.
  keepCrosswalksClear(agent, front, constraints) {
    const holding = agent.crosswalkHold;
    agent.crosswalkHold = false;
    const crossings = agent.route.keepClear;
    if (!crossings.length) return;
    // Where we come to rest. The queue: each vehicle ahead stops where it is when stopped or waiting, where its
    // braking brings it when it is braking, and in any case a jam gap behind the one before it; we stop a jam gap
    // behind the nearest. A conflict point held for the queue (the box rule above) counts as well (below).
    const jam = agent.profile.s0;
    let rest = Infinity, by = null, nearest = Infinity;
    // Only the queue in our own lane counts: oncoming or crossing vehicles in the corridor are conflicts for the
    // yield rules, not a congested lane ahead (§102-I-13).
    const queue = constraints.filter(item => item.reason === "queue" && item.direction === "same").sort((a, b) => b.gap + b.room - a.gap - a.room);
    // chain: predicted rest of the rear of the nearest queue vehicle seen so far (walking from the farthest), as a
    // distance from our front.
    let chain = Infinity, chainBy = null;
    for (const item of queue) {
      const other = this.agents.get(item.by);
      // At rest where it is only when (nearly) stopped or waiting; a braking one where its braking brings it; a
      // moving one that is not braking only behind the vehicles ahead of it (below).
      let own = Infinity;
      if (!other || other.v <= 0.3 || WAITING.has(other.waitReason)) own = item.gap + item.room;
      else if (other.acc < -0.3) own = item.gap + item.room + other.v * other.v / (2 * -other.acc);
      const behind = chain - jam - item.along;
      if (behind < own) chain = behind;
      else { chain = own; chainBy = item.by; }
    }
    if (Number.isFinite(chain)) { rest = front + chain - jam; by = chainBy; }
    // A conflict point held for the queue counts only while the queue vehicle it is held for is at rest: behind
    // one still moving (the box rule counts anything below 2.5 m/s) the prediction above decides.
    for (const item of constraints) {
      if (item.reason !== "box" || front + item.gap >= rest) continue;
      const other = item.queue ? this.agents.get(item.by) : null;
      if (other && !(other.v <= 0.3 || WAITING.has(other.waitReason))) continue;
      rest = front + item.gap; by = item.by ?? by;
    }
    if (!Number.isFinite(rest)) return;
    let hold = rest;
    for (let i = crossings.length - 1; i >= 0; i--) {
      const crossing = crossings[i];
      if (crossing.s0 < front || crossing.s0 - front > 70) continue; // already on it: clear it
      if (hold <= crossing.s0 - CROSSWALK_CLEAR_M || hold - agent.length >= crossing.s1 + CROSSWALK_CLEAR_M) continue;
      if (crossing.movement && !this.rules.blockBox(crossing.movement)) continue;
      hold = crossing.stopS !== null && front <= crossing.stopS + 0.1 ? crossing.stopS - 0.3 : crossing.s0 - CROSSWALK_HOLD_M;
      nearest = Math.min(nearest, hold);
    }
    if (!Number.isFinite(nearest)) return;
    const gap = nearest - front;
    // Too late to stop comfortably (as for the box rule): carry on. A hold already in force stays while it can
    // still be kept (or the vehicle has stopped at it). A new one is taken up when standing, or when it is at
    // least 1.5 m ahead, needs no more than 1.6 b to stop at, and the driver's response to it (IDM) is no harsher.
    const p = agent.profile, v = agent.v;
    const kept = holding && (gap > 0 ? v * v <= 2 * 1.6 * p.b * gap : v < 0.5);
    const taken = (v < 0.5 && gap > -0.5) ||
      (gap >= 1.5 && v * v <= 2 * 1.6 * p.b * gap && idm(v, p.v0, p.a, p.b, p.T, 0.5, gap, 0) >= -1.6 * p.b);
    if (!kept && !taken) return;
    agent.crosswalkHold = true;
    constraints.push({ gap, speed: 0, reason: "box", by });
  }

  // Lateral offset that keeps the vehicle at the right edge of the usable road here (into bays).
  rightmost(agent, s = agent.s) {
    const here = this.edges(agent, s);
    const front = this.edges(agent, s + agent.length / 2 - 0.5);
    const rear = this.edges(agent, s - agent.length / 2 + 0.5);
    return Math.max(here.right, front.right, rear.right) + agent.width / 2 + 0.15;
  }

  // Usable road width along a route (sampled every metre) when it has an opposite lane; null otherwise.
  // route.widths: own lane (with own passing places) plus the opposite lane; route.extra: widening
  // from passing places on the opposite lane (usable only while the other party pulls in there).
  widthProfile(route) {
    if (route.widths !== undefined) return route.widths;
    if (!route.path.pieces.some(piece => piece.lane?.opposite_lane_id)) return (route.widths = null);
    const count = Math.ceil(route.path.length) + 2;
    const widths = new Float32Array(count);
    const extras = new Float32Array(count);
    const probe = { route };
    let min = Infinity;
    for (let i = 0; i < count; i++) {
      const e = this.edges(probe, i);
      let extra = 0;
      const places = e.opposite?.passing_places;
      if (places?.length) {
        const pose = route.path.pose(i);
        const local = this.route([e.opposite.id]).path.project(pose.x, pose.y);
        if (local && local.distance < 8) {
          for (const place of places) {
            if (local.s < place.s_from_m || local.s > place.s_to_m) continue;
            const ramp = Math.min(local.s - place.s_from_m, place.s_to_m - local.s, 4) / 4;
            extra = Math.max(extra, place.extra_width_m * Math.min(1, ramp));
          }
        }
      }
      widths[i] = e.leftBorrow - e.right;
      extras[i] = extra;
      min = Math.min(min, widths[i]);
    }
    route.widthMin = min;
    route.extras = extras;
    route.stretchCache = new Map();
    // Wide roads never need coordination (two heavy vehicles fit).
    return (route.widths = min >= 2 * 2.6 + 0.9 + 0.9 ? null : widths);
  }

  // One-lane stretches { a, b, wait } (route arc length) for a pair needing `required` metres, seen by a
  // vehicle of length waitLength that may have to wait for one of length passLength. The wide gap before
  // a stretch is a refuge only if the waiting vehicle fits in its own wide part (it pulls in and waits at
  // its far end), or the gap is long enough for the passer to stay in its own passing place along the
  // whole waiter. Gaps that are not refuges are merged into the stretch.
  narrowStretches(route, required, waitLength = 5, passLength = 5) {
    const widths = this.widthProfile(route);
    if (!widths) return null;
    const key = `${Math.round(required * 10)}:${Math.round(waitLength)}:${Math.round(passLength)}`;
    if (route.stretchCache.has(key)) return route.stretchCache.get(key);
    const extras = route.extras;
    const raw = [];
    let start = -1;
    for (let i = 0; i < widths.length; i++) {
      const narrow = widths[i] + extras[i] < required;
      if (narrow && start < 0) start = i;
      if (!narrow && start >= 0) {
        raw.push([start - 1, i]);
        start = -1;
      }
    }
    if (start >= 0) raw.push([start - 1, Infinity]);
    const merged = [];
    for (const [a, b] of raw) {
      const last = merged.at(-1);
      const gapStart = last ? last.b : 0;
      let ownStart = -1;
      let ownEnd = -1;
      for (let i = Math.max(0, Math.ceil(gapStart)); i < Math.min(widths.length, a); i++) {
        if (widths[i] >= required) {
          if (ownStart < 0) ownStart = i;
          ownEnd = i;
        }
      }
      const own = ownStart >= 0 ? ownEnd - ownStart : 0;
      let wait = null;
      if (own >= waitLength + 2) wait = Math.min(a - 1, ownEnd - 0.5);
      // The passer stays in its passing place for its whole length while alongside: waiter in the middle.
      else if (a - gapStart >= waitLength + 2 * passLength + 4) wait = gapStart + passLength + waitLength + 1.5;
      else if (!last && a > waitLength + 1) wait = a - 1; // road start (no oncoming can be there: entry is held)
      if (last && wait === null) { last.b = b; continue; }
      merged.push({ a: last || a > waitLength + 1 ? a : -1, b, wait: wait ?? -Infinity });
    }
    const list = merged.length ? merged : null;
    route.stretchCache.set(key, list);
    return list;
  }

  // Width class of a vehicle for narrow-road reservations: [motorcycle, car, heavy].
  widthClass(agent) {
    return agent.width < 1.2 ? 0 : agent.width < 2.15 ? 1 : 2;
  }

  // Reservations on one-lane stretches (like a single-track line with passing loops): a vehicle claims
  // the next stretch before entering it, for each class of vehicle it could not meet there. It may claim
  // only when no oncoming vehicle of that class holds an overlapping claim (and after a long wait, or
  // when an uphill vehicle is waiting, the downhill side defers); otherwise it waits at the refuge,
  // pulled to the right. Claims are released once the vehicle has left the stretch.
  narrowClaims(agent, constraints) {
    const cls = this.widthClass(agent);
    const front = agent.s + agent.length / 2;
    const rear = agent.s - agent.length / 2;
    const path = agent.route.path;
    let held = this.claims.get(agent.id);
    if (!held) this.claims.set(agent.id, held = [[], [], []]);
    let waitAt = Infinity;
    let waitFor = null;
    const wanted = [];
    const lists = [null, null, null];
    const brake = agent.v * agent.v / (2 * agent.profile.b * 1.4);
    // Already inside a reserved one-lane stretch that runs into this one: carry on (others' requests no
    // longer apply to us there).
    // The same holds when a vehicle queued behind us holds it (we are in its way), or when we have been
    // released to break a circular wait.
    const released = agent.goUntil > this.time;
    const committed = next => released ||
      held.some(list => list.some(claim => front > claim.a - 0.5 && rear < claim.b + 0.5 && claim.b > next.a + 0.5)) ||
      [...this.claims.values()].some(lists => lists.some(list => list.some(claim => claim.agent !== agent &&
        claim.agent.route === agent.route && claim.agent.s < agent.s && claim.a < next.b && claim.b > next.a)));
    for (let k = 0; k < 3; k++) {
      const required = CLASS_WIDTH[cls] + CLASS_WIDTH[k] + 0.9;
      const stretches = this.narrowStretches(agent.route, required, Math.max(agent.length, CLASS_LENGTH[cls]), CLASS_LENGTH[k]);
      lists[k] = stretches;
      if (!stretches) continue;
      const mine = held[k];
      for (let i = mine.length - 1; i >= 0; i--) if (rear > mine[i].b + 0.5) mine.splice(i, 1); // left the stretch
      // Look at every stretch ahead within reach (a refuge can be shorter than the braking distance).
      for (const next of stretches) {
        if (next.b <= rear + 0.5 || mine.some(item => item.a === next.a)) continue;
        const inside = front > next.a - 0.5;
        const decision = next.wait - front;
        if (!inside && decision > brake + 25) break; // not yet relevant
        const forced = inside || decision < brake - 1;
        const blocker = this.claimConflict(agent, next, cls, k, !committed(next));
        if (blocker && !forced) {
          if (next.wait < waitAt) {
            waitAt = next.wait;
            waitFor = blocker.id;
          }
          break;
        }
        wanted.push({ k, next, forced });
      }
    }
    // Never hold a claim on a stretch beyond the place where we wait for another one.
    for (const { k, next, forced } of wanted) {
      if (!forced && next.a > waitAt - 0.5) continue;
      const p0 = path.pose(Math.max(0, next.a));
      const p1 = path.pose(Math.min(path.length, next.b));
      held[k].push({ a: next.a, b: next.b, wait: next.wait, cls, partner: k, x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y, agent });
    }
    if (waitAt !== Infinity) {
      for (let k = 0; k < 3; k++) {
        const mine = held[k];
        for (let i = mine.length - 1; i >= 0; i--) {
          if (front < mine[i].a - 0.5 && mine[i].a > waitAt - 0.5 && front < mine[i].wait - brake) mine.splice(i, 1);
        }
      }
    }
    if (waitAt === Infinity) {
      this.requests.delete(agent.id);
      agent.narrowWait = null;
      agent.narrowYield = false;
      return false;
    }
    constraints.push({ gap: waitAt - front, speed: 0, reason: "meeting", by: waitFor });
    agent.narrowWait ??= this.time;
    agent.narrowYield = true;
    agent.shuffle = true;
    // Ask, for every class of oncoming vehicle, for the stretch beyond the place where we wait.
    const requests = [];
    for (let k = 0; k < 3; k++) {
      const next = lists[k]?.find(item => item.a > waitAt - 2 && !held[k].some(claim => claim.a === item.a));
      if (!next) continue;
      const end = Math.min(path.length, next.b);
      const p0 = path.pose(Math.max(0, next.a));
      const p1 = path.pose(end);
      requests.push({ a: next.a, b: next.b, cls, partner: k, x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y, since: agent.narrowWait,
        climb: (p1.z - p0.z) / Math.max(1, end - next.a), agent });
    }
    this.requests.set(agent.id, requests);
    return true;
  }

  // An oncoming claim (or a request that has priority) on a stretch overlapping ours; returns its owner.
  claimConflict(agent, stretch, cls, k, requests = true) {
    const path = agent.route.path;
    const overlaps = item => {
      const p = path.project(item.x0, item.y0);
      const q = path.project(item.x1, item.y1);
      if (!p || !q || p.distance > 8 || q.distance > 8) return false;
      if (p.s <= q.s) return false; // same direction
      return q.s < Math.min(stretch.b, path.length) && p.s > Math.max(0, stretch.a);
    };
    for (const list of this.claims.values()) {
      for (const item of list[cls]) {
        if (item.cls !== k || item.agent === agent) break;
        if (overlaps(item)) return item.agent;
      }
    }
    // Defer to a waiting oncoming vehicle that has priority: one that climbs while we would descend
    // (unless we have waited 40 s and longer than it), else the one that has waited longest (12 s+).
    // The order is the same seen from either side, so two waiters never defer to each other.
    if (!requests) return null;
    const end = Math.min(path.length, stretch.b);
    const climb = (path.pose(end).z - path.pose(Math.max(0, stretch.a)).z) / Math.max(1, end - stretch.a);
    const mineSince = agent.narrowWait ?? this.time;
    for (const list of this.requests.values()) for (const item of list) {
      if (item.agent === agent || item.cls !== k || item.partner !== cls) continue;
      const first = since => this.time - since >= 40;
      let theirs;
      if (item.climb > 0.015 && climb < -0.015) theirs = !(first(mineSince) && mineSince < item.since);
      else if (item.climb < -0.015 && climb > 0.015) theirs = first(item.since) && item.since < mineSince;
      else theirs = this.time - item.since >= 12 && item.since < mineSince;
      if (theirs && overlaps(item)) return item.agent;
    }
    return null;
  }
  lateralClear(agent, neighbors, target) {
    if (this.rearAxle) return this.kinLateralClear(agent, neighbors, target);
    const toLeft = target > agent.d;
    const low = toLeft ? agent.d + agent.width / 2 : target - agent.width / 2 - 0.2;
    const high = toLeft ? target + agent.width / 2 + 0.2 : agent.d - agent.width / 2;
    const ahead = agent.length / 2 + 0.8;
    const behind = -agent.length / 2 - 0.8;
    const half = agent.width / 2;
    return !neighbors.some(item => item.agent.type !== "pedestrian" &&
      item.d + item.halfLat > low && item.d - item.halfLat < high &&
      item.ds - item.halfLon < ahead && item.ds + item.halfLon > behind &&
      // A leader (or follower) already in our lateral span is a longitudinal matter, not a lateral one.
      !(Math.abs(item.d - agent.d) < item.halfLat + half && Math.abs(item.ds) - item.halfLon - agent.length / 2 > 0.1));
  }

  // lateralClear with the flag on (G26-D9 (b), D14, D21 (a), D22 (b)). The target-side band runs from the outline's
  // target-side edge to targetEdge of lateralBands(…, 0.2, 0.2), widened to the post-hold drift (farEdge); the front
  // window adds the predictions' advance. The leaving side never refuses: an alongside item there closer than
  // C_max + δ (leaveGeom) is counted in kinDiag.lateralClearLeaving. Items outside the reach read the constants (I5).
  kinLateralClear(agent, neighbors, target) {
    const toLeft = target > this.trackD(agent);
    const items = neighbors.filter(item => item.agent.type !== "pedestrian");
    const bands = this.kinBands(agent, target, items, 0.2, 0.2, { drift: true });
    if (bands.refuse) return false; // P25 part 3
    const { lo, hi } = bands.range;
    const behind = -agent.length / 2 - 0.8;
    let clear = true;
    for (const item of items) {
      const reached = reachable(bands, item);
      const ahead = agent.length / 2 + 0.8 + (reached ? bands.advance : 0);
      if (!(item.ds - item.halfLon < ahead && item.ds + item.halfLon > behind)) continue;
      // A leader (or follower) already in the outline's lateral span is a longitudinal matter, not a lateral one.
      if (overlapsOutline(bands, item) && Math.abs(item.ds) - item.halfLon - agent.length / 2 > 0.1) continue;
      if (onLeavingSide(bands, item) && leavingGap(bands, item) < itemLeaveGeom(bands, item)) this.kinDiag.lateralClearLeaving++;
      const far = reached ? bands.farEdge : bands.targetConst;
      const low = toLeft ? hi : far, high = toLeft ? far : lo;
      if (item.d + item.halfLat > low && item.d - item.halfLat < high) clear = false;
    }
    return clear;
  }

  flagNearMiss(agent, other, ttc) {
    const key = [agent.id, other.id].sort().join("|");
    const last = this.nearMisses.get(key);
    if (last !== undefined && this.time - last < 6) return;
    this.nearMisses.set(key, this.time);
    this.stats.nearMisses++;
    this.emit({ type: "near_miss", agent_ids: [agent.id, other.id], ttc_s: +ttc.toFixed(2),
      position_m: [(agent.x + other.x) / 2, (agent.y + other.y) / 2, agent.z ?? 0] });
  }

  movementPermitted(other, movementId) {
    const group = this.groupsByMovement.get(movementId);
    const control = this.controlFor(group, this.movements.get(movementId)?.incoming_lane_id ?? null);
    if (!control || control.state !== "red") return true;
    const start = other.route.movementStart.get(movementId);
    return start !== undefined && other.s + other.length / 2 > start - 0.5;
  }

  mustYield(agent, conflict, distance) {
    const myPriority = turnPriority(this.movements.get(conflict.movement));
    // Inside the conflict area (or unable to stop before it) the vehicle keeps going; others yield to it.
    const effective = distance - Math.abs(agent.d);
    const committed = effective < 1.5 || (effective < agent.v * agent.v / (2 * agent.profile.b * 1.6) && agent.v > 2);
    if (committed) return null;
    // Turning on red after a full stop: yield to everyone with a green.
    const redTurn = agent.redTurn === conflict.movement;
    const myPermitted = redTurn || this.movementPermitted(agent, conflict.movement);
    // Signs (priority road / none / yield or stop) where no signal runs; equal ranks fall back to turn priority.
    const myRank = this.rules.rank(conflict.movement);
    const candidates = this.movementIndex.get(conflict.other);
    if (!candidates) return null;
    for (const other of candidates) {
      if (other === agent || other.static || other.state === "collided") continue;
      // A vehicle that is physically held by us cannot go first: do not wait for it.
      if (other.waitFor === agent.id && other.v < 0.3 && PHYSICAL.has(other.waitReason)) continue;
      // Nor can one held by an officer (Task 11 ruling): it enters only after the officer's box check (R9).
      if (this.directors.heldByOfficer(other)) continue;
      const otherConflict = other.route.movementStart.get(conflict.other) + conflict.otherS;
      const otherDistance = otherConflict - (other.s + other.length / 2);
      const otherLateral = Math.abs(other.d);
      if (otherDistance < -(other.length + agent.width + 0.5 + otherLateral)) continue;
      if (otherDistance > 60) continue;
      const inside = otherDistance - otherLateral < 1.5;
      if (inside) return other;
      const otherPermitted = this.movementPermitted(other, conflict.other);
      if (!otherPermitted) continue;
      if (!myPermitted) continue;
      const myTime = distance / Math.max(agent.v, 2);
      const otherTime = otherDistance / Math.max(other.v, 1);
      if (otherTime > myTime + 3) continue;
      const otherPriority = turnPriority(this.movements.get(conflict.other));
      const otherRank = this.rules.rank(conflict.other);
      let yieldNow;
      if (redTurn) yieldNow = true;
      else if (otherRank !== myRank) yieldNow = otherRank > myRank;
      else if (otherPriority !== myPriority) yieldNow = otherPriority > myPriority;
      else yieldNow = otherTime < myTime - 0.3 || (Math.abs(otherTime - myTime) <= 0.3 && other.id < agent.id);
      if (yieldNow) return other;
    }
    return null;
  }

  // Choose a lateral position to pass a blocking object, checking corridor safety.
  passOption(agent, blocking, neighbors, queueAtRed = false) {
    const motorcycle = agent.type === "motorcycle";
    const p = agent.profile;
    const clearance = p.clearance + 0.012 * agent.v;
    const atObject = this.edges(agent, blocking.s);
    const here = this.edges(agent, agent.s);
    const rightEdge = queueAtRed ? -Math.min(atObject.width, here.width) / 2 : Math.max(atObject.rightOwn, here.rightOwn);
    // Lane splitting works from either lane of a same-direction pair: a rider may straddle the line toward the lane on
    // its right just as toward the lane on its left.
    const splitRight = !queueAtRed && motorcycle && !!atObject.adjacentRight && !!here.adjacentRight;
    const right = rightEdge + agent.width / 2 + (splitRight ? -0.45 : 0.1);
    const borrowRight = Math.max(atObject.right, here.right) + agent.width / 2 + 0.3;
    // Motorcycles may straddle the line only toward a same-direction lane (lane splitting), never toward oncoming traffic.
    const split = !queueAtRed && motorcycle && atObject.adjacent && here.adjacent;
    const ownLeft = Math.min(atObject.leftOwn, here.leftOwn) - agent.width / 2 + (split ? 0.45 : -0.05);
    const borrowLeft = Math.min(atObject.leftBorrow, here.leftBorrow) - agent.width / 2 - 0.3;
    // Treat a chain of blocking objects (cones, barrier, parked vehicles) as one obstruction.
    const cluster = new Set([blocking.agent]);
    let lo = blocking.d - blocking.halfLat;
    let hi = blocking.d + blocking.halfLat;
    let clusterEnd = blocking.ds + blocking.halfLon;
    // A queued vehicle is not part of the roadworks it waits behind: those are judged on their own further on.
    for (let grown = this.isBlockingObject(blocking.agent); grown;) {
      grown = false;
      for (const object of neighbors) {
        if (cluster.has(object.agent) || object.direction === "opposite" || object.direction === "cross") continue;
        if (!this.isBlockingObject(object.agent)) continue;
        if (object.ds - object.halfLon > clusterEnd + agent.length + 4 || object.ds < blocking.ds - 2) continue;
        if (object.d - object.halfLat > hi + agent.width + 0.6 || object.d + object.halfLat < lo - agent.width - 0.6) continue;
        cluster.add(object.agent);
        lo = Math.min(lo, object.d - object.halfLat);
        hi = Math.max(hi, object.d + object.halfLat);
        clusterEnd = Math.max(clusterEnd, object.ds + object.halfLon);
        grown = true;
      }
    }
    const left = hi + clearance + agent.width / 2;
    const rightSide = lo - clearance - agent.width / 2;
    const options = [];
    if (left <= ownLeft) options.push({ type: motorcycle ? "filter" : "swerve", target: left, borrow: false });
    if (motorcycle && rightSide >= right) options.push({ type: "filter", target: rightSide, borrow: false });
    if (!queueAtRed && left > ownLeft && left <= borrowLeft) options.push({ type: "swerve", target: left, borrow: true });
    if (!queueAtRed && rightSide < right && rightSide >= borrowRight && (atObject.adjacentRight || here.adjacentRight)) {
      options.push({ type: "swerve", target: rightSide, borrow: true, side: "right" });
    }
    // Near a junction a rider may use either side, provided the whole body stays in its lane.
    const front = agent.s + agent.length / 2;
    const nextMovement = agent.route.movementPieces.find(piece => piece.s1 > front);
    if (nextMovement && nextMovement.s0 - front < 45 && !this.isBlockingObject(blocking.agent)) {
      const laneHalfWidth = Math.min(atObject.width, here.width) / 2;
      for (let i = options.length - 1; i >= 0; i--) {
        if (options[i].borrow || Math.abs(options[i].target) + agent.width / 2 > laneHalfWidth) options.splice(i, 1);
      }
    }
    // Moving traffic is never overtaken through the oncoming lane (it would never be "passed").
    if (!this.isBlockingObject(blocking.agent)) {
      for (let i = options.length - 1; i >= 0; i--) if (options[i].borrow) options.splice(i, 1);
    }
    if (!options.length) return { blocked: true, reason: "no_room" };
    // Prefer the smallest lateral move among options of the same kind (motorcycles keep to their side).
    if (motorcycle) options.sort((a, b) => (a.borrow - b.borrow) || Math.abs(a.target - this.trackD(agent)) - Math.abs(b.target - this.trackD(agent)));
    const passEnd = clusterEnd + agent.length + 4;
    const passSpeed = queueAtRed ? QUEUE_FILTER_SPEED : Math.max(Math.min(p.v0, motorcycle ? 9 : 8), agent.v);
    // An obstruction further on is no dead end for a motorcycle when it (with whatever adjoins it) leaves a
    // motorcycle-wide gap anywhere in the band the rider may use (own lane, shoulder, a split line): the rider filters
    // up to it and slips through there, as riders do past roadworks or between wrecks while the cars wait.
    const passableAhead = object => {
      if (!motorcycle) return false;
      const group = new Set([object]);
      let start = object.ds - object.halfLon;
      let end = object.ds + object.halfLon;
      for (let grown = true; grown;) {
        grown = false;
        for (const other of neighbors) {
          if (group.has(other) || cluster.has(other.agent) || other.direction !== "same" || !this.isBlockingObject(other.agent)) continue;
          if (other.ds - other.halfLon > end + agent.length + 4 || other.ds + other.halfLon < start - agent.length - 4) continue;
          group.add(other);
          start = Math.min(start, other.ds - other.halfLon);
          end = Math.max(end, other.ds + other.halfLon);
          grown = true;
        }
      }
      // Lateral intervals the group occupies over its whole length (conservative for staggered objects).
      const blocked = [...group].map(item => [item.d - item.halfLat, item.d + item.halfLat]).sort((p, q) => p[0] - q[0]);
      const margin = clearance + agent.width / 2;
      let low = -Infinity;
      for (const [from, to] of [...blocked, [Infinity, Infinity]]) {
        const lo = Math.max(low + margin, right);
        const hi = Math.min(from - margin, ownLeft);
        if (hi >= lo) return true;
        low = Math.max(low, to);
      }
      return false;
    };
    const wedged = this.directors.wedged(agent);
    const away = this.directors.movingAway(agent); // gated: director zones and their approach only
    for (const option of options) {
      const low = option.target - agent.width / 2 - 0.3;
      const high = option.target + agent.width / 2 + 0.3;
      const sweptLow = Math.min(agent.d, option.target) - agent.width / 2 - 0.25;
      const sweptHigh = Math.max(agent.d, option.target) + agent.width / 2 + 0.25;
      // Never pick a line that runs into another obstruction a little further on (e.g. filtering along
      // the kerb into roadworks).
      const deadEnd = neighbors.some(object => !cluster.has(object.agent) && object.direction === "same" && object.ds > 0 &&
        object.ds < passEnd + 80 && this.isBlockingObject(object.agent) && object.d + object.halfLat > low && object.d - object.halfLat < high &&
        !passableAhead(object));
      if (deadEnd) continue;
      // G26-D8/D9 (flag on): the swept band from the yawed outline, max(0.25, geometry) per side; refused for this step on
      // a curve when the prediction capped (P25 part 3).
      const bands = this.rearAxle ? this.kinBands(agent, option.target, neighbors.filter(object => !cluster.has(object.agent)), 0.25, 0.25) : null;
      if (bands?.refuse) continue;
      let safe = true;
      for (const object of neighbors) {
        if (cluster.has(object.agent)) continue;
        // Anti-wedge nudge (directors.js wedged(): stopped by a static object inside a flagger's zone for 10 s;
        // non-physical [選擇], gated to director zones): a static object wholly on the side the move leaves is not in
        // the swept band, so the comfort margin no longer pins the driver against it.
        if (wedged && object.agent.static && (this.rearAxle ? whollyLeaving(bands, object) : option.target > agent.d
          ? object.d + object.halfLat <= agent.d - agent.width / 2 : object.d - object.halfLat >= agent.d + agent.width / 2)) continue;
        // Our own follower (directly behind in the current lane) is not traffic in the target corridor.
        if (object.direction === "same" && object.ds < 0 && (this.rearAxle ? overlapsOutline(bands, object) : Math.abs(object.d - agent.d) < object.halfLat + agent.width / 2) &&
            -object.ds - object.halfLon - agent.length / 2 > -0.2) continue;
        // Moving-away exemption (fix round 4 ruling; gated to director zones and their approach) [derived]: a
        // stationary object wholly on the side the move leaves, farther from the body than the trailing edge can close
        // (trailingClosing above: the band's 0.25 m margin on that side is not geometry), does not refuse the move.
        if (away && (object.agent.static || (object.agent.v ?? 0) <= 0.05)) {
          const gap = this.rearAxle ? leavingGap(bands, object) : option.target > agent.d ? agent.d - agent.width / 2 - (object.d + object.halfLat)
            : object.d - object.halfLat - (agent.d + agent.width / 2);
          if (gap >= 0 && gap > (this.rearAxle ? itemLeaveGeom(bands, object) : trailingClosing(agent, object, option.target))) continue;
        }
        // Anything alongside in the swept lateral band blocks the move outright.
        const alongside = object.ds - object.halfLon < agent.length / 2 + 4 &&
          object.ds + object.halfLon > -agent.length / 2 - (Math.abs(object.vAlong) > 1 ? 2 : 0);
        if (alongside && (this.rearAxle ? inSweptBand(bands, object) : object.d + object.halfLat > sweptLow && object.d - object.halfLat < sweptHigh)) {
          // G26 (flag on): a leaving-side refusal is geometric when the gap from r0 is inside C_max + δ, else the margin's.
          if (this.rearAxle && onLeavingSide(bands, object)) this.kinDiag.passRefusals[leavingGap(bands, object) < itemLeaveGeom(bands, object) ? "geometric" : "margin"]++;
          safe = false; break;
        }
        const inCorridor = object.d + object.halfLat > low && object.d - object.halfLat < high;
        if (object.direction === "opposite" && option.borrow) {
          const lateralRisk = object.d - object.halfLat < high + 1.5;
          if (!lateralRisk || object.ds < 0) continue;
          // Time to clear the obstruction, accelerating from the current speed toward passSpeed.
          const distance = passEnd + Math.max(0, blocking.gap);
          const accelTime = Math.max(0, passSpeed - agent.v) / Math.max(0.5, p.a);
          const accelDistance = (agent.v + passSpeed) / 2 * accelTime;
          // From close behind the obstruction the sideways move comes first, at a crawl.
          const sideways = agent.v < 2 && blocking.gap < 4 ? Math.abs(option.target - this.trackD(agent)) / (motorcycle ? 1.0 : 0.6) : 0;
          const passTime = sideways + (accelDistance >= distance
            ? distance / Math.max(1, (agent.v + passSpeed) / 2)
            : accelTime + (distance - accelDistance) / passSpeed);
          // Oncoming must not reach the far end of the obstruction before we have cleared it; one that is
          // still speeding up (e.g. just past its own obstruction) is taken at the speed it is heading for.
          const raw = object.agent;
          const time = passTime + p.acceptMargin;
          const speeding = raw.acc > 0.2 && raw.profile ? Math.min(raw.profile.v0, Math.abs(object.vAlong) + raw.acc * time / 2) : 0;
          // The pass ends back in our own lane with room to spare: never drive up to an oncoming vehicle (even a
          // stopped one) and finish nose to nose in its lane.
          const free = object.ds - object.halfLon - passEnd - Math.max(Math.abs(object.vAlong), speeding) * time;
          if (free < 12) { safe = false; break; }
          continue;
        }
        if (!inCorridor) continue;
        // Crossing traffic (or a rider lying on the road) matters only where the pass runs, not far behind it.
        if (object.direction === "cross") {
          if (object.ds + object.halfLon > -agent.length / 2 && object.ds - object.halfLon < passEnd) { safe = false; break; }
          continue;
        }
        // An obstruction further on that leaves room inside the lane is handled when we reach it.
        if (object.direction === "same" && object.ds > 0 && this.isBlockingObject(object.agent) && passableAhead(object)) continue;
        // Our own follower (directly behind in the current lane) is not traffic in the target corridor.
        if (object.direction === "same" && object.ds < 0 && (this.rearAxle ? overlapsOutline(bands, object) : Math.abs(object.d - agent.d) < object.halfLat + agent.width / 2)) continue;
        if (object.direction === "same") {
          const gapAhead = object.ds - object.halfLon - agent.length / 2;
          const gapBehind = -object.ds - object.halfLon - agent.length / 2;
          if (object.ds >= 0 && gapAhead < passEnd && object.vAlong < passSpeed - 1) { safe = false; break; }
          if (object.ds < 0 && gapBehind < (object.vAlong > 0.5 ? 3 : 0.5) + Math.max(0, object.vAlong - agent.v) * 2) { safe = false; break; }
          if (object.ds >= 0 && gapAhead < 2) { safe = false; break; }
        }
      }
      if (safe) {
        return { maneuver: { type: option.type, target_offset_m: +option.target.toFixed(2), reason_agent_id: blocking.agent.id,
          borrow: option.borrow, passSpeed, clearS: agent.s + clusterEnd, queueAtRed } };
      }
    }
    return { blocked: true, reason: "gap", passEnd, borrow: options.some(option => option.borrow) };
  }

  startManeuver(agent, maneuver) {
    if (agent.maneuver) this.emit({ type: "maneuver_end", agent_id: agent.id, maneuver: this.publicManeuver(agent.maneuver) });
    agent.maneuver = maneuver;
    this.stats.maneuvers[maneuver.type] = (this.stats.maneuvers[maneuver.type] ?? 0) + 1;
    this.emit({ type: "maneuver_start", agent_id: agent.id, maneuver: this.publicManeuver(maneuver),
      position_m: [agent.x, agent.y, agent.z] });
  }

  endManeuver(agent, outcome = "done") {
    if (!agent.maneuver) return;
    this.emit({ type: "maneuver_end", agent_id: agent.id, maneuver: this.publicManeuver(agent.maneuver), outcome });
    agent.maneuver = null;
    agent.cooldown = this.time + 1.5;
  }

  publicManeuver(maneuver) {
    return { type: maneuver.type, target_offset_m: maneuver.target_offset_m, reason_agent_id: maneuver.reason_agent_id ?? null };
  }

  continueManeuver(agent, neighbors, cap) {
    const maneuver = agent.maneuver;
    const reason = this.agents.get(maneuver.reason_agent_id) ?? this.pedestrians.get(maneuver.reason_agent_id);
    const lane = agent.route.path.pieceAt(agent.s).lane;
    const home = this.homeOffset(agent);
    if (maneuver.type === "return") {
      if (Math.abs(this.trackD(agent) - home) < 0.15) { this.endManeuver(agent); return; }
      // Hold the current offset while anything occupies the band we would sweep back through.
      const low = Math.min(agent.d, home) - agent.width / 2 - 0.2;
      const high = Math.max(agent.d, home) + agent.width / 2 + 0.2;
      const ahead = agent.length / 2 + Math.max(3, agent.v * 1.2);
      // G26-D8/D9 (flag on): the band toward home from the yawed outline, max(0.2, geometry) per side; held on a curve when
      // the prediction capped (P25 part 3).
      const bands = this.rearAxle ? this.kinBands(agent, home, neighbors.filter(item => item.direction !== "opposite" && item.agent.type !== "pedestrian"), 0.2, 0.2) : null;
      maneuver.hold = bands?.refuse === true || neighbors.some(item => item.direction !== "opposite" && item.agent.type !== "pedestrian" &&
        (this.rearAxle ? inSweptBand(bands, item) : item.d + item.halfLat > low && item.d - item.halfLat < high) &&
        item.ds - item.halfLon < ahead && item.ds + item.halfLon > -agent.length / 2 - 1.5);
      // Stopped half in the oncoming lane (e.g. nose to nose after passing): edge back with small shuffles.
      if (!maneuver.hold && agent.v < 0.5) agent.shuffle = true;
      return;
    }
    // Give up a swerve that has made no progress for a while; it will be re-planned later.
    if (agent.v < 0.3 && !["signal", "stop_sign", "crosswalk", "yield", "box"].includes(agent.waitReason) && maneuver.type !== "filter") {
      maneuver.stall = (maneuver.stall ?? 0) + DT;
      if (maneuver.stall > 5) {
        this.endManeuver(agent, "stalled");
        agent.cooldown = this.time + 2.5;
        return;
      }
    } else maneuver.stall = 0;
    const object = reason ? neighbors.find(item => item.agent === reason) : null;
    const rear = agent.s - agent.length / 2;
    const clearS = Math.max(maneuver.clearS ?? -Infinity, object ? object.s + object.halfLon : -Infinity);
    const passed = (!object && maneuver.clearS === undefined) || rear > clearS + 1.5;
    if (passed) {
      // Return only when the home corridor beside us is free.
      const low = home - agent.width / 2 - 0.25;
      const high = home + agent.width / 2 + 0.25;
      // G26 (flag on): 0.25 m on the near side of home; on the far side max(0.25, the predicted excess toward home).
      const bands = this.rearAxle ? this.kinBands(agent, home, neighbors.filter(item => item.agent !== reason && item.direction === "same"), 0.25, 0.25) : null;
      const blocked = bands?.refuse === true || neighbors.some(item => item.agent !== reason && item.direction === "same" &&
        (this.rearAxle ? inHomeCorridor(bands, item, home, agent.width / 2 + 0.25) : item.d + item.halfLat > low && item.d - item.halfLat < high) && Math.abs(item.ds) < item.halfLon + agent.length / 2 + 2);
      if (!blocked) {
        this.emit({ type: "maneuver_end", agent_id: agent.id, maneuver: this.publicManeuver(maneuver), outcome: "passed" });
        agent.maneuver = { type: "return", target_offset_m: home, reason_agent_id: maneuver.reason_agent_id };
      }
      return;
    }
    if (maneuver.type === "filter" && reason && !maneuver.queueAtRed) cap(Math.max(3, (object?.vAlong ?? 0) + (agent.profile.aggressive ? 6 : 4)));
    else cap(maneuver.passSpeed ?? 8);
    // Abort a borrowing swerve when oncoming traffic closes in before we are alongside the object.
    if (maneuver.borrow && object) {
      const front = agent.s + agent.length / 2;
      const alongside = front > object.s - object.halfLon;
      if (!alongside) {
        const danger = neighbors.some(item => item.direction === "opposite" && item.ds > 0 &&
          item.d - item.halfLat < maneuver.target_offset_m + agent.width / 2 + 0.5 &&
          item.ds - Math.abs(item.vAlong) * 2.5 < 12);
        if (danger) {
          this.endManeuver(agent, "aborted");
          this.emit({ type: "lane_change_blocked", agent_id: agent.id, obstruction_id: reason?.id ?? null });
        }
      }
    }
  }

  // Width-aware meeting on narrow two-way roads. Returns a lateral target or null.
  resolveMeeting(agent, oncoming, constraints, cap) {
    const other = oncoming.agent;
    const key = [agent.id, other.id].sort().join("|");
    let meeting = this.meetings.get(key);
    const lane = agent.route.path.pieceAt(agent.s).lane;
    // Width needed to pass at a crawl; extra margin allows a faster squeeze.
    const required = agent.width + other.width + 0.9;
    if (!meeting) {
      const widthAt = s => {
        const e = this.edges(agent, s);
        return e.leftBorrow - e.right;
      };
      let minimum = Infinity;
      for (let s = agent.s; s <= agent.s + oncoming.ds; s += 2) minimum = Math.min(minimum, widthAt(s));
      if (minimum >= required + 0.9) return null;
      meeting = { a: agent.id, b: other.id, created: this.time, required };
      if (minimum >= required) {
        meeting.mode = "squeeze";
        meeting.cap = clamp(1.4 + (minimum - required) * 4, 1.4, 4.5);
      } else {
        const spotFor = (x, y, yDistance) => {
          // Farthest wide spot ahead of x that x reaches before y gets there.
          const speedX = Math.max(x.v, 3);
          const speedY = Math.max(Math.abs(y.v), 3);
          let best = null;
          for (let ahead = 0; ahead <= yDistance - y.length - x.length; ahead += 1) {
            const s = x.s + ahead;
            let ok = true;
            for (let k = -x.length / 2 - 0.5; k <= x.length / 2 + 0.5; k += 1) {
              const e = this.edges(x, s + k);
              if (e.leftBorrow - e.right < required) { ok = false; break; }
            }
            if (!ok) continue;
            const tx = ahead / speedX;
            const ty = (yDistance - ahead) / speedY;
            if (ahead === 0 || tx < ty - 2) best = s;
          }
          return best;
        };
        const otherProjection = other.route.path.project(agent.x, agent.y, other.s - 5, other.s + 200);
        const otherDistance = otherProjection ? otherProjection.s - other.s : oncoming.ds;
        const spotA = spotFor(agent, other, oncoming.ds);
        const spotB = spotFor(other, agent, otherDistance);
        const zHere = agent.route.path.pose(agent.s).z;
        const zThere = agent.route.path.pose(agent.s + oncoming.ds).z;
        const grade = (zThere - zHere) / Math.max(1, oncoming.ds);
        let yielder = null;
        if (spotA !== null && spotB === null) yielder = agent;
        else if (spotB !== null && spotA === null) yielder = other;
        else if (spotA !== null && spotB !== null) {
          if (Math.abs(grade) > 0.04) yielder = grade < 0 ? agent : other; // downhill gives way to uphill
          else if (Math.abs(agent.length - other.length) > 2) yielder = agent.length < other.length ? agent : other;
          else yielder = (spotA - agent.s) <= (spotB - other.s) ? agent : other;
        }
        if (yielder) {
          meeting.mode = "yield";
          meeting.yielder = yielder.id;
          meeting.passer = yielder === agent ? other.id : agent.id;
          meeting.spot = yielder === agent ? spotA : spotB;
        } else {
          // Nobody can reach a wide spot ahead: the lower-priority party reverses to the last one behind.
          const reverser = Math.abs(grade) > 0.04 ? (grade < 0 ? agent : other) : (agent.length <= other.length ? agent : other);
          let behind = null;
          for (let back = 1; back <= 80; back += 1) {
            const s = reverser.s - back;
            if (s < reverser.length) break;
            let ok = true;
            for (let k = -reverser.length / 2 - 0.5; k <= reverser.length / 2 + 0.5; k += 1) {
              const e = this.edges(reverser, s + k);
              if (e.leftBorrow - e.right < required) { ok = false; break; }
            }
            if (ok) { behind = s; break; }
          }
          meeting.mode = behind !== null ? "reverse" : "crawl";
          meeting.yielder = reverser.id;
          meeting.passer = reverser === agent ? other.id : agent.id;
          meeting.spot = behind;
        }
      }
      this.meetings.set(key, meeting);
      this.stats.meetings++;
      for (const id of [meeting.a, meeting.b]) {
        const party = this.agents.get(id);
        party.meeting = key;
        const role = meeting.mode === "squeeze" || meeting.mode === "crawl" ? "pass_oncoming"
          : id === meeting.yielder ? (meeting.mode === "yield" && this.edges(party, meeting.spot).bay > 0.3 ? "pull_over" : "yield_oncoming") : "pass_oncoming";
        this.startManeuver(party, { type: role, target_offset_m: null, reason_agent_id: id === meeting.a ? meeting.b : meeting.a, meetingMode: meeting.mode });
      }
    }

    // Apply roles.
    const self = agent.id;
    const e = this.edges(agent, agent.s);
    const rightmost = e.right + agent.width / 2 + 0.15;
    // Resolution: the other vehicle's rear has passed our front.
    if (oncoming.ds + oncoming.halfLon < -agent.length / 2 - 0.5) {
      this.endMeeting(key, meeting);
      return null;
    }
    const setTarget = value => {
      if (agent.maneuver) agent.maneuver.target_offset_m = +value.toFixed(2);
      return value;
    };
    if (meeting.mode === "squeeze" || meeting.mode === "crawl") {
      cap(meeting.mode === "crawl" ? 1.3 : meeting.cap ?? 4.5);
      agent.reverse = false;
      return setTarget(rightmost);
    }
    if (meeting.yielder === self) {
      const spot = meeting.spot;
      if (meeting.mode === "reverse" && agent.s > spot + 0.3) {
        agent.reverse = true;
      } else {
        agent.reverse = false;
        if (spot !== null && spot !== undefined) constraints.push({ gap: spot - agent.s - 0.2, speed: 0, reason: "meeting" });
      }
      const spotEdges = this.edges(agent, Math.max(agent.s, spot ?? agent.s));
      const target = spotEdges.right + agent.width / 2 + 0.15;
      const reached = Math.abs((spot ?? agent.s) - agent.s) < 1.5;
      return setTarget(reached ? target : rightmost);
    }
    // Passer: wait until the yielder has settled, then pass slowly keeping right.
    const yielder = this.agents.get(meeting.yielder);
    const settled = yielder && Math.abs(yielder.v) < 0.3 &&
      (Math.abs(this.trackD(yielder) - (yielder.dTarget ?? this.trackD(yielder))) < 0.35 || yielder.stoppedFor > 2);
    if (!settled) {
      constraints.push({ gap: oncoming.ds - oncoming.halfLon - agent.length / 2 - 14, speed: 0, reason: "meeting" });
    }
    cap(settled ? 5 : 3);
    return setTarget(rightmost);
  }

  endMeeting(key, meeting) {
    this.meetings.delete(key);
    this.emit({ type: "meeting_resolved", agent_ids: [meeting.a, meeting.b], mode: meeting.mode });
    for (const id of [meeting.a, meeting.b]) {
      const party = this.agents.get(id);
      if (!party || party.meeting !== key) continue;
      party.meeting = null;
      party.reverse = false;
      if (party.maneuver && ["pass_oncoming", "yield_oncoming", "pull_over"].includes(party.maneuver.type)) {
        this.emit({ type: "maneuver_end", agent_id: id, maneuver: this.publicManeuver(party.maneuver), outcome: "passed" });
        const lane = party.route.path.pieceAt(party.s).lane;
        party.maneuver = { type: "return", target_offset_m: this.homeOffset(party), reason_agent_id: null };
      }
    }
  }

  decidePedestrian(person, grid = null) {
    if (person.state === "collided" || person.state === "done") return;
    // An officer directs the crosswalk whatever its walk group (controlFor: police first; without a group and an
    // officer, null, read as green as before). Under an officer the walker starts on its phase (§134-4), never on a gap.
    const effective = this.controlFor(person.group, null, person.crosswalkId);
    const signal = effective?.state ?? "green";
    if (person.state === "waiting") {
      let clear = signal === "green";
      if (effective?.source !== "police" && (!person.group || signal === "off")) {
        // Unsignalized: wait for a gap in approaching traffic.
        const nearby = this.pedScratch ??= [];
        nearby.length = 0;
        this.grid.near(person.x, person.y, 70, nearby);
        clear = !nearby.some(agent => agent.type !== "pedestrian" && !agent.static && agent.v > 1 &&
          Math.hypot(agent.x - person.x, agent.y - person.y) < agent.v * 4 + 6);
      }
      // Wait at the kerb while standing vehicles leave no way over the crossing within reach of the marking,
      // instead of walking out among them; start once the way has stayed open for a second (no flicker).
      if (clear && grid) {
        const way = this.wayAcross(person, grid);
        if (way.blocked) { person.kerbHold = way.by; person.kerbOpenFor = 0; }
        else if (person.kerbHold) {
          person.kerbOpenFor = (person.kerbOpenFor ?? 0) + DT;
          if (person.kerbOpenFor >= 1) person.kerbHold = null;
        }
        if (person.kerbHold) clear = false;
      }
      if (clear) person.state = "walking";
    }
    person.v = person.state === "walking" ? person.speed : 0;
    person.blockedBy = null;
    // Pinned: held by a standing vehicle with no way past it within reach (not side-stepping round its end).
    person.pinned = false;
    if (person.v > 0 && grid) {
      // Do not walk into a vehicle on the crossing: wait beside a moving one; step round a standing one along a
      // line that stays within reach of the marked crossing (wayAcross), or wait beside it when there is none.
      const { walk } = person;
      const nearby = this.pedScratch ??= [];
      nearby.length = 0;
      grid.near(person.x, person.y, 12, nearby);
      for (const object of nearby) {
        if (object.type === "pedestrian" || object === person) continue;
        const moving = Math.abs(object.v ?? 0) > 0.3;
        const look = moving ? 1.0 : 0.35;
        const p = person.p + person.direction * look;
        const nextX = walk.line[0][0] + Math.cos(walk.yaw) * p - Math.sin(walk.yaw) * person.offset;
        const nextY = walk.line[0][1] + Math.sin(walk.yaw) * p + Math.cos(walk.yaw) * person.offset;
        const dx = nextX - object.x;
        const dy = nextY - object.y;
        const c = Math.cos(object.yaw), s = Math.sin(object.yaw);
        const along = Math.abs(dx * c + dy * s);
        const across = Math.abs(-dx * s + dy * c);
        const margin = moving ? 0.45 : 0.12;
        // Clearance includes the person's half width.
        if (along < object.length / 2 + margin + person.width / 2 && across < object.width / 2 + margin + person.width / 2) {
          person.v = 0;
          person.blockedBy = object.id;
          const way = moving ? null : this.wayAcross(person, grid);
          if (way && !way.blocked) {
            person.offset += clamp(way.offset - person.offset, -0.8 * DT, 0.8 * DT);
            // Keep to that line until past the vehicle (no drifting back onto the marking into its end).
            person.detourUntil = this.time + 3;
          } else {
            person.pinned = !moving && !(person.detourUntil > this.time);
            // Waiting for it: stand back from its body (it may move off, and a turning body sweeps sideways),
            // but only as far as the step check still holds the person (no blocked/unblocked flicker).
            const ox = person.x - object.x, oy = person.y - object.y;
            const ex = Math.max(0, Math.abs(ox * c + oy * s) - object.length / 2);
            const ey = Math.max(0, Math.abs(-ox * s + oy * c) - object.width / 2);
            const gap = Math.hypot(ex, ey) - person.width / 2;
            const standOff = moving ? PEDESTRIAN_STAND_OFF_MOVING_M : PEDESTRIAN_STAND_OFF_M;
            if (gap < standOff) {
              let back = person.p - person.direction * Math.min(PEDESTRIAN_STEP_BACK_MPS * DT, standOff - gap);
              back = person.direction > 0 ? Math.max(-1.2, back) : Math.min(walk.length + 1.2, back);
              const q = back + person.direction * look;
              const qx = walk.line[0][0] + Math.cos(walk.yaw) * q - Math.sin(walk.yaw) * person.offset - object.x;
              const qy = walk.line[0][1] + Math.sin(walk.yaw) * q + Math.cos(walk.yaw) * person.offset - object.y;
              if (Math.abs(qx * c + qy * s) < object.length / 2 + margin + person.width / 2 &&
                  Math.abs(-qx * s + qy * c) < object.width / 2 + margin + person.width / 2) person.p = back;
            }
          }
          break;
        }
      }
    }
    person.blockedFor = person.blockedBy ? (person.blockedFor ?? 0) + DT : 0;
    // Back onto the marked crossing after walking around a vehicle.
    const half = (person.walk.crossing.width_m ?? 3) / 2;
    if (!person.blockedBy && !(person.detourUntil > this.time) && Math.abs(person.offset) > half) person.offset -= Math.sign(person.offset) * Math.min(Math.abs(person.offset) - half, 0.5 * DT);
  }

  // The way over the rest of the crossing past standing vehicles: a straight line along the crossing, at most
  // PEDESTRIAN_REACH_M outside the marking, that clears every vehicle standing on the remaining path by the
  // person's half width and 0.12 m (the clearance of the step check in decidePedestrian). Returns
  // { blocked, offset, by }: the free line nearest the person's offset, or blocked (by one of the vehicles) when
  // there is none. Pedestrians cross on the crosswalk (道路交通安全規則 §134-I-1); the reach is assumed.
  wayAcross(person, grid) {
    const { walk } = person;
    const band = (walk.crossing.width_m ?? 3) / 2 + PEDESTRIAN_REACH_M;
    const keep = person.width / 2 + 0.12;
    const [ax, ay] = walk.line[0];
    const ux = Math.cos(walk.yaw), uy = Math.sin(walk.yaw);
    const from = person.direction > 0 ? person.p - 0.3 : -1.2;
    const to = person.direction > 0 ? walk.length + 1.2 : person.p + 0.3;
    const nearby = this.wayScratch ??= [];
    nearby.length = 0;
    grid.near(ax + ux * walk.length / 2, ay + uy * walk.length / 2, walk.length / 2 + 12, nearby);
    const blocks = this.wayBlocks ??= [];
    blocks.length = 0;
    let by = null;
    const corners = this.wayCorners ??= [[0, 0], [0, 0], [0, 0], [0, 0]];
    for (const object of nearby) {
      if (object.type === "pedestrian" || Math.abs(object.v ?? 0) > 0.3) continue;
      // The body widened by `keep` on every side, in crossing coordinates (p along, o across), clipped to the
      // remaining path: the lines o it leaves no way along are its o-range there.
      const relative = object.yaw - walk.yaw;
      const c = Math.cos(relative), s = Math.sin(relative);
      const hl = object.length / 2 + keep, hw = object.width / 2 + keep;
      const dx = object.x - ax, dy = object.y - ay;
      const pc = dx * ux + dy * uy, oc = -dx * uy + dy * ux;
      if (Math.abs(oc) > band + hl + hw || pc + hl + hw < from || pc - hl - hw > to) continue;
      const signs = [[1, 1], [1, -1], [-1, -1], [-1, 1]];
      for (let k = 0; k < 4; k++) {
        const [a, b] = signs[k];
        corners[k][0] = pc + a * hl * c - b * hw * s;
        corners[k][1] = oc + a * hl * s + b * hw * c;
      }
      let lo = Infinity, hi = -Infinity;
      for (let k = 0; k < 4; k++) {
        const [p0, o0] = corners[k], [p1, o1] = corners[(k + 1) % 4];
        if (p0 >= from && p0 <= to) { lo = Math.min(lo, o0); hi = Math.max(hi, o0); }
        for (const edge of [from, to]) {
          if ((p0 - edge) * (p1 - edge) < 0) {
            const o = o0 + (o1 - o0) * (edge - p0) / (p1 - p0);
            lo = Math.min(lo, o); hi = Math.max(hi, o);
          }
        }
      }
      if (!(lo <= hi) || hi < -band || lo > band) continue;
      blocks.push([lo, hi, object.id]);
    }
    if (!blocks.length) return { blocked: false, offset: person.offset, by: null };
    blocks.sort((a, b) => a[0] - b[0]);
    // Free stretches of [-band, band] between the blocked ones; aim at least 0.1 m inside a stretch. A stretch of
    // 0.2 m or less is taken at its midpoint, so the margin there is under 0.1 m (assumed).
    let best = null;
    const consider = (lo, hi) => {
      if (hi - lo <= 1e-6) return;
      const target = hi - lo > 0.2 ? clamp(person.offset, lo + 0.1, hi - 0.1) : (lo + hi) / 2;
      if (best === null || Math.abs(target - person.offset) < Math.abs(best - person.offset)) best = target;
    };
    let cursor = -band;
    for (const [lo, hi, id] of blocks) {
      if (lo > cursor) consider(cursor, Math.min(lo, band));
      if (hi > cursor && lo < band) by ??= id;
      cursor = Math.max(cursor, hi);
      if (cursor >= band) break;
    }
    if (cursor < band) consider(cursor, band);
    return best === null ? { blocked: true, offset: person.offset, by } : { blocked: false, offset: best, by: null };
  }

  // --- motion ---------------------------------------------------------------------------------------

  integrate(agent) {
    if (agent.static) {
      if (agent.clearAt !== null && agent.clearAt !== undefined && this.time >= agent.clearAt) agent.remove = "cleared";
      return;
    }
    if (agent.state === "collided" && agent.fallen) {
      this.slideFallen(agent);
      return;
    }
    if (agent.state === "collided" && this.physics) {
      // Wreck on its tyres (wheels locked or rolling free by damage): slides and spins down with the road friction.
      if (Math.hypot(agent.vx, agent.vy) > 0.02 || Math.abs(agent.spin ?? 0) > 0.01) this.physics.slide(agent, DT);
      else { agent.vx = 0; agent.vy = 0; agent.v = 0; agent.spin = 0; }
      if (this.time >= agent.clearAt && agent.v < 0.05) agent.remove = "wreck";
      return;
    }
    if (agent.state === "collided") {
      const speed = Math.hypot(agent.vx, agent.vy);
      const next = Math.max(0, speed - 6.5 * DT);
      if (speed > 0) {
        agent.vx *= next / speed;
        agent.vy *= next / speed;
      }
      agent.x += agent.vx * DT;
      agent.y += agent.vy * DT;
      agent.yaw += (agent.spin ?? 0) * DT;
      agent.spin = (agent.spin ?? 0) * Math.max(0, 1 - 2.5 * DT);
      agent.v = next;
      if (this.time >= agent.clearAt && next < 0.05) agent.remove = "wreck";
      return;
    }
    const previousYaw = agent.yaw;
    const minimum = agent.reverse ? -1.5 : 0;
    const v = Math.max(minimum, agent.v + agent.acc * DT);
    // G26 (plan Task 5, I4): the trapezoid's mean speed and the front before the step, computed in both modes.
    const vAvg = (agent.v + v) / 2;
    const frontBefore = agent.s + agent.length / 2;
    if (!this.rearAxle) agent.s += (agent.v + v) / 2 * DT;
    agent.v = Math.abs(v) < 1e-3 ? 0 : v;
    agent.stoppedFor = Math.abs(agent.v) < 0.3 ? agent.stoppedFor + DT : 0;
    if (this.rearAxle) {
      // The rear-axle kinematic bicycle (kinematics.js): s, d, pose, vd and the centre's ground velocity.
      advanceAgent(this, agent, vAvg, LATERAL);
      // Braking at the friction limit marks the road (copy of the legacy block below, same order: skid before lean).
      if (this.physics && (agent.acc < -4 || agent.skidding)) {
        agent.skidding = agent.acc < -4;
        this.physics.brakingMarks(agent, -agent.acc);
      }
      kinLean(this, agent);
    } else {
    // Lateral dynamics: bounded lateral speed and acceleration, slower at low speed.
    const motorcycle = agent.type === "motorcycle";
    const speed = Math.abs(agent.v);
    // Lateral speed is bounded by heading geometry (about 25° crab for cars, 35° for motorcycles).
    const kind = motorcycle ? "motorcycle" : "other";
    let maxLat = speed < LATERAL.minV ? 0 : Math.min(LATERAL.cap[kind], speed * LATERAL.ratio[kind]);
    // Waiting for an oncoming vehicle on a narrow road: edge over to the side with small shuffles.
    if (agent.shuffle) maxLat = Math.max(maxLat, LATERAL.shuffle[kind]);
    const desired = clamp((agent.dTarget - agent.d) * LATERAL.gain, -maxLat, maxLat);
    agent.vd += clamp(desired - agent.vd, -LATERAL.ramp * DT, LATERAL.ramp * DT);
    agent.d += agent.vd * DT;
    const e = this.edges(agent, agent.s);
    agent.d = clamp(agent.d, e.right + agent.width / 2 - 0.1, e.leftBorrow - agent.width / 2 + (motorcycle ? 0.6 : 0.1));
    const pose = agent.route.path.offsetPose(agent.s, agent.d);
    agent.x = pose.x;
    agent.y = pose.y;
    agent.z = pose.z;
    agent.pitch = pose.pitch;
    const crab = Math.atan2(agent.vd, Math.max(Math.abs(agent.v), LATERAL.crabV));
    agent.yaw = pose.yaw + (agent.v >= 0 ? crab : -crab);
    agent.vx = Math.cos(agent.yaw) * agent.v;
    agent.vy = Math.sin(agent.yaw) * agent.v;
    // Braking at the friction limit marks the road.
    if (this.physics && (agent.acc < -4 || agent.skidding)) {
      agent.skidding = agent.acc < -4;
      this.physics.brakingMarks(agent, -agent.acc);
    }
    if (motorcycle) {
      const yawRate = wrap(agent.yaw - previousYaw) / DT;
      const lean = clamp(-Math.atan(agent.v * yawRate / G), -0.6, 0.6);
      agent.roll += (lean - agent.roll) * Math.min(1, DT * 6);
    }
    }
    // Red-light violation when crossing a red stop line.
    // On a lane an officer directs the crossing goes to the officer instead (director_violation, plan R11), virtual and
    // STOP lines included; a policed junction's lane in no phase keeps its lamp, and its red-lamp count.
    for (const stop of agent.route.stops) {
      const police = this.directors.policeFor(stop.lane);
      if (police?.directs(stop.lane)) {
        const front = agent.s + agent.length / 2;
        const before = this.rearAxle ? frontBefore : front - agent.v * DT;
        if (before < stop.s && front >= stop.s) police.noteCrossing(agent, stop, before);
        continue;
      }
      if (stop.control || !stop.group || (stop.movement && agent.redTurn === stop.movement)) continue;
      const front = agent.s + agent.length / 2;
      const before = this.rearAxle ? frontBefore : front - agent.v * DT;
      if (before < stop.s && front >= stop.s && this.controlFor(stop.group, stop.lane ?? null)?.state === "red") {
        this.stats.violations++;
        this.emit({ type: "red_light_violation", agent_id: agent.id, stop_line_id: stop.id, position_m: [agent.x, agent.y, agent.z] });
      }
    }
    if (agent.s - agent.length / 2 >= agent.route.path.length) agent.remove = "exit";
  }

  integratePedestrian(person) {
    const { walk } = person;
    if (person.state === "collided") return;
    if (person.state === "walking") person.p += person.direction * person.v * DT;
    if ((person.direction > 0 && person.p > walk.length + 1.2) || (person.direction < 0 && person.p < -1.2)) person.state = "done";
    const [a] = walk.line;
    const yaw = walk.yaw + (person.direction > 0 ? 0 : Math.PI);
    person.x = a[0] + Math.cos(walk.yaw) * person.p - Math.sin(walk.yaw) * person.offset;
    person.y = a[1] + Math.sin(walk.yaw) * person.p + Math.cos(walk.yaw) * person.offset;
    person.z = a[2] ?? 0;
    person.yaw = yaw;
    person.vx = Math.cos(yaw) * person.v;
    person.vy = Math.sin(yaw) * person.v;
  }

  // --- contacts -------------------------------------------------------------------------------------

  detectContacts() {
    const grid = this.contactGrid;
    grid.clear();
    const objects = this.contactObjects ??= [];
    objects.length = 0;
    for (const agent of this.agents.values()) { objects.push(agent); grid.insert(agent); }
    for (const person of this.pedestrians.values()) if (person.state !== "done") { objects.push(person); grid.insert(person); }
    const touching = this.touching ??= new Set();
    touching.clear();
    const nearby = this.contactScratch ??= [];
    for (const a of objects) {
      nearby.length = 0;
      grid.near(a.x, a.y, a.length / 2 + 9.5, nearby);
      for (const b of nearby) {
        // Each unordered pair once; static-static and pedestrian-pedestrian pairs never touch.
        if (b.uid <= a.uid) continue;
        if (a.static && b.static) continue;
        if (a.type === "pedestrian" && b.type === "pedestrian") continue;
        if (Math.abs((a.z ?? 0) - (b.z ?? 0)) > 2.2) continue;
        if (a.rider?.phase === "airborne" || b.rider?.phase === "airborne") continue;
        const reach = (a.length + b.length) / 2 + 1;
        const dx = a.x - b.x, dy = a.y - b.y;
        if (dx * dx + dy * dy > reach * reach) continue;
        const hit = satOverlap(a, b);
        if (!hit) continue;
        if (a.ghost?.get(b.id) > this.time || b.ghost?.get(a.id) > this.time) continue; // deadlock pass-through
        const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
        touching.add(key);
        const [first, second] = a.id < b.id ? [a, b] : [b, a];
        const normal = first === a ? hit.normal : [-hit.normal[0], -hit.normal[1]];
        // Below walking-pace closing speed it is resting contact (a person brushing a standing car, two
        // creeping bumpers): push apart, no collision.
        const resting = Math.hypot((first.vx ?? 0) - (second.vx ?? 0), (first.vy ?? 0) - (second.vy ?? 0)) < 0.3;
        if (!this.contacts.has(key) && !resting) this.contact(first, second, normal, hit.depth);
        this.separate(first, second, normal, hit.depth);
        if (!resting || this.contacts.has(key)) this.contacts.set(key, this.time);
      }
    }
    for (const [key, time] of this.contacts) if (!touching.has(key) && this.time - time > 1) this.contacts.delete(key);
  }

  contact(a, b, normal, depth) {
    // Ground velocities before any impulse changes them (rider outcomes use the bike's riding speed).
    const before = [[a.vx ?? 0, a.vy ?? 0], [b.vx ?? 0, b.vy ?? 0]];
    const relative = [(b.vx ?? 0) - (a.vx ?? 0), (b.vy ?? 0) - (a.vy ?? 0)];
    const speed = Math.hypot(...relative);
    const approach = relative[0] * normal[0] + relative[1] * normal[1];
    let kind;
    if (a.type === "pedestrian" || b.type === "pedestrian") kind = "pedestrian";
    else if (a.static || b.static) kind = "object";
    else {
      const heading = Math.abs(wrap(a.yaw - b.yaw));
      kind = heading < 0.6 ? "rear_end" : heading > 2.5 ? "head_on" : "side";
    }
    const severity = speed < 1.5 ? "touch" : speed < 5 ? "minor" : "severe";
    this.stats.contacts[severity]++;
    const event = {
      type: "contact", agent_ids: [a.id, b.id], kind, severity, relative_speed_mps: +speed.toFixed(2),
      position_m: [(a.x + b.x) / 2, (a.y + b.y) / 2, ((a.z ?? 0) + (b.z ?? 0)) / 2 + 0.3], normal_enu: [normal[0], normal[1], 0],
    };
    // Full physics for vehicle and object contacts: point impulse with friction (spin from its lever arm)
    // and crush damage; pedestrian contacts keep the simple response.
    const physical = this.physics && kind !== "pedestrian" ? this.physics.impact(a, b) : null;
    if (physical) {
      event.position_m = [physical.position_m[0], physical.position_m[1], ((a.z ?? 0) + (b.z ?? 0)) / 2 + 0.4];
      Object.assign(event, {
        closing_speed_mps: physical.closing_speed_mps, normal_impulse_ns: physical.normal_impulse_ns,
        tangent_impulse_ns: physical.tangent_impulse_ns, dissipated_energy_j: physical.dissipated_energy_j,
        damage: physical.damage.map((item, index) => item && { agent_id: [a.id, b.id][index], zone: item.zone,
          crush_m: +item.crush_m.toFixed(3), delta_v_mps: +item.delta_v_mps.toFixed(2), disabled: item.disabled }),
      });
    }
    this.emit(event);
    for (const id of physical?.disabled_ids ?? []) {
      const party = id === a.id ? a : b;
      const piece = party.route?.path.pieceAt(party.s);
      this.emit({ type: "vehicle_disabled", agent_id: id, lane_id: piece?.kind === "lane" ? piece.id : null,
        position_m: [party.x, party.y, (party.z ?? 0) + 0.5], damage: party.damage });
    }
    // Basic: impulse along the contact normal (restitution 0.15); static bodies have infinite mass.
    const inverseA = Number.isFinite(a.mass) ? 1 / a.mass : 0;
    const inverseB = Number.isFinite(b.mass) ? 1 / b.mass : 0;
    if (!physical && approach < 0 && inverseA + inverseB > 0) {
      const impulse = -(1.15) * approach / (inverseA + inverseB);
      if (a.vx !== undefined) { a.vx -= impulse * inverseA * normal[0]; a.vy -= impulse * inverseA * normal[1]; }
      if (b.vx !== undefined) { b.vx += impulse * inverseB * normal[0]; b.vy += impulse * inverseB * normal[1]; }
    }
    const spin = FIDELITY[this.settings.fidelity]?.spin;
    const clearTime = { touch: 0.35, minor: 0.7, severe: 1 }[severity] * (this.settings.clearTime ?? 40);
    for (const party of [a, b]) {
      if (party.static) continue;
      if (party.rider) {
        // A rider already down is pushed along again; its own motion carries on from the new velocity.
        if (party.rider.phase === "rest") party.rider.phase = "sliding";
        party.clearAt = Math.max(party.clearAt, this.time + clearTime);
        continue;
      }
      if (party.type === "pedestrian") {
        party.state = "collided";
        party.height = 0.45;
        party.v = 0;
        party.clearAt = this.time + clearTime;
        continue;
      }
      if (party.maneuver) this.endManeuver(party, "contact");
      party.state = "collided";
      party.behavior = "collided";
      // A disabled vehicle waits for a tow: it blocks its lane for longer than one that can drive off.
      const disabled = party.damage?.disabled;
      party.clearAt = Math.max(party.clearAt ?? 0, this.time + (disabled ? Math.max(clearTime, (this.settings.clearTime ?? 40) * 1.5) : clearTime));
      if (!physical) party.spin = spin ? clamp((relative[0] * normal[1] - relative[1] * normal[0]) * 0.08 * (party === a ? 1 : -1), -1.2, 1.2) : 0;
      if (party.meeting) {
        const meeting = this.meetings.get(party.meeting);
        if (meeting) this.endMeeting(party.meeting, meeting);
      }
    }
    for (const [index, bike] of [a, b].entries()) {
      if (bike.type !== "motorcycle" || bike.static || bike.riderOutcome) continue;
      const other = index === 0 ? b : a;
      const toward = index === 0 ? normal : [-normal[0], -normal[1]];
      this.riderOutcome(bike, other, toward, before[index], speed, severity);
    }
  }

  // The draws of one crash (Ruling R5): its own mulberry32 stream under "pre-g27"; in "off" engine.sandbox.rider_outcome
  // under the bike's drawKey, the k-th draw of the crash taking [tick, k]. Neither touches world.rng.
  crashRandom(bike) {
    if (!this.legacy) {
      const tick = this.tick;
      let k = 0;
      return () => engineUniform(this.streams, "engine.sandbox.rider_outcome", bike.drawKey, [tick, k++]);
    }
    const random = mulberry32(((this.settings.seed ?? 1) * 0x9e3779b1) ^ (bike.uid * 0x85ebca6b) ^ this.tick);
    return random;
  }

  // Decide what happens to a motorcycle's rider in this crash (./rider.js) and separate the rider when it
  // comes off. Each crash draws from its own stream, so the outcome does not disturb traffic sampling.
  riderOutcome(bike, other, toward, before, closing, severity) {
    const random = this.crashRandom(bike);
    const impact = impactSide(bike, toward);
    const kind = otherKind(other);
    const outcome = chooseRiderOutcome({ speed: closing, impact, other: kind }, random);
    bike.riderOutcome = outcome;
    const event = { type: "rider_outcome", agent_id: bike.id, outcome, impact, other_id: other.id, other_kind: kind,
      closing_speed_mps: +closing.toFixed(2), severity, position_m: [bike.x, bike.y, (bike.z ?? 0) + 0.5] };
    if (outcome === "stayed") {
      this.emit(event);
      return;
    }
    const away = [-toward[0], -toward[1]];
    const launch = launchRider(outcome, { bike, before, after: [bike.vx ?? 0, bike.vy ?? 0], away, closing }, random);
    const groundZ = bike.z ?? 0;
    const id = `${bike.id}-rider`;
    const person = {
      // Variant mode: the rider variant's stature and body mass (+ helmet) when known, else the old 1.7 m and 75 kg.
      id, type: "pedestrian", state: "collided", length: 0.5, width: 0.5, height: bike.riderStature ?? 1.7, mass: bike.riderMass ?? 75,
      // Only the operator separates; passengers stay on the bike (their separation is a later sub-project).
      variant: null, riderVariant: bike.riderVariant ?? null,
      x: bike.x, y: bike.y, z: groundZ + launch.height, yaw: bike.yaw, v: Math.hypot(launch.velocity[0], launch.velocity[1]),
      vx: launch.velocity[0], vy: launch.velocity[1], vz: launch.velocity[2], spawnTime: this.time, uid: this.nextUid++,
      clearAt: bike.clearAt, sourceVehicleId: bike.id,
      rider: { outcome, phase: "airborne", groundZ, from: [bike.x, bike.y], airtime: 0, pitch: 0, roll: 0,
        pitchRate: launch.pitchRate, rollRate: launch.rollRate },
      // Never pushed by its own bike; the struck party only after the rider has come down.
      ghost: new Map([[bike.id, Infinity], [other.id, Infinity]]),
    };
    this.pedestrians.set(id, person);
    event.rider_id = id;
    this.emit(event);
    this.emit({ type: "rider_separated", agent_id: id, agent_type: "pedestrian", position_m: [person.x, person.y, person.z],
      source_vehicle_id: bike.id, rider_role: "operator", outcome });
    // Without its rider the motorcycle falls over (except when only the rider was thrown at low speed).
    if (outcome !== "thrown_aside" || closing > 3) {
      bike.fallen = { side: launch.side, angle: bike.roll ?? 0 };
      bike.spin = (bike.spin ?? 0) * 0.5;
    }
  }

  // Sliding friction for a body on the road here, scaled by the grip of the surface and weather.
  slideFriction(body, mu) {
    if (!this.physics) return mu;
    const peak = this.physics.friction(body, 1).peak;
    return mu * clamp(peak / 0.9, 0.12, 1.15);
  }

  integrateRider(person) {
    const rider = person.rider;
    const result = stepRider(person, DT, this.slideFriction(person, RIDER_SLIDE_MU));
    if (result === "landed") {
      const ghost = person.ghost;
      for (const [id, until] of ghost) if (until === Infinity && id !== person.sourceVehicleId) ghost.set(id, this.time + 1);
      this.emit({ type: "rider_landed", agent_id: person.id, position_m: [person.x, person.y, person.z], outcome: rider.outcome,
        throw_distance_m: +Math.hypot(person.x - rider.from[0], person.y - rider.from[1]).toFixed(2), airtime_s: +rider.airtime.toFixed(2) });
    } else if (result === "rest" && !rider.restEmitted) {
      rider.restEmitted = true;
      this.emit({ type: "rider_at_rest", agent_id: person.id, position_m: [person.x, person.y, person.z], outcome: rider.outcome,
        travel_m: +Math.hypot(person.x - rider.from[0], person.y - rider.from[1]).toFixed(2) });
    }
  }

  // A motorcycle down on its side: tips over, then slides and spins down on its body, not its tyres.
  slideFallen(agent) {
    const fall = agent.fallen;
    const target = fall.side * 1.4;
    fall.angle += clamp(target - fall.angle, -4 * DT, 4 * DT);
    agent.roll = fall.angle;
    const speed = Math.hypot(agent.vx ?? 0, agent.vy ?? 0);
    const next = Math.max(0, speed - this.slideFriction(agent, BIKE_SLIDE_MU) * G * DT);
    if (speed > 0) {
      agent.vx *= next / speed;
      agent.vy *= next / speed;
    }
    agent.x += agent.vx * DT;
    agent.y += agent.vy * DT;
    agent.yaw += (agent.spin ?? 0) * DT;
    agent.spin = (agent.spin ?? 0) * Math.max(0, 1 - 1.5 * DT);
    agent.v = next;
    if (this.time >= agent.clearAt && next < 0.05) agent.remove = "wreck";
  }

  separate(a, b, normal, depth) {
    const inverseA = a.static ? 0 : Number.isFinite(a.mass) ? 1 / a.mass : 0;
    const inverseB = b.static ? 0 : Number.isFinite(b.mass) ? 1 / b.mass : 0;
    const total = inverseA + inverseB;
    if (total === 0) return;
    // Only free bodies (collided or pedestrians) are pushed; path-following vehicles keep their pose.
    const correction = Math.min(depth, 0.5) * 0.8;
    if (a.state === "collided" || a.type === "pedestrian") { a.x -= normal[0] * correction * inverseA / total; a.y -= normal[1] * correction * inverseA / total; }
    if (b.state === "collided" || b.type === "pedestrian") { b.x += normal[0] * correction * inverseB / total; b.y += normal[1] * correction * inverseB / total; }
  }

  cleanup() {
    for (const [id, agent] of this.agents) {
      if (!agent.remove) continue;
      if (agent.remove === "exit") {
        this.stats.completed++;
        this.stats.travel += this.time - agent.spawnTime;
        this.emit({ type: "despawn", agent_id: id });
      } else {
        this.emit({ type: agent.remove === "wreck" ? "wreck_cleared" : "roadside_stop_cleared", agent_id: id });
      }
      if (agent.meeting) {
        const meeting = this.meetings.get(agent.meeting);
        if (meeting) this.endMeeting(agent.meeting, meeting);
      }
      this.claims.delete(id);
      this.requests.delete(id);
      this.physics?.release(id);
      this.agents.delete(id);
    }
    for (const [id, person] of this.pedestrians) {
      if (person.state === "done" || (person.state === "collided" && this.time >= person.clearAt)) this.pedestrians.delete(id);
    }
  }

  // --- observation ----------------------------------------------------------------------------------

  observe(events) {
    const agents = [];
    const r2 = value => Math.round(value * 100) / 100;
    const r3 = value => Math.round(value * 1000) / 1000;
    const r4 = value => Math.round(value * 10000) / 10000;
    for (const agent of this.agents.values()) {
      const piece = agent.static ? null : agent.route.path.pieceAt(agent.s);
      // A motorcycle on its side rolls about its base line: lift it so the low side stays on the road.
      const lift = agent.fallen ? agent.width / 2 * Math.abs(Math.sin(agent.roll ?? 0)) : 0;
      const item = {
        id: agent.id, type: agent.type, valid: true, length_m: r2(agent.length), width_m: agent.width, height_m: agent.height,
        position_m: [r3(agent.x), r3(agent.y), r3((agent.z ?? 0) + lift)], yaw_rad: r4(agent.yaw),
        pitch_rad: r4(agent.pitch ?? 0), roll_rad: r3(agent.roll ?? 0),
        velocity_mps: [r3(agent.vx ?? 0), r3(agent.vy ?? 0), 0], speed_mps: r3(Math.abs(agent.v)),
      };
      if (piece) {
        item[piece.kind === "lane" ? "lane_id" : "movement_id"] = piece.id;
        item.s_m = r2(agent.s - piece.s0);
      }
      item.lateral_offset_m = r3(agent.d ?? 0);
      item.variant = agent.variant ?? null;
      item.variant_fallback = agent.variant ? agent.variantFallback : null;
      item.rider_variant = agent.riderVariant ?? null;
      item.passenger_variants = agent.passengerVariants ?? NO_PASSENGERS;
      item.behavior = agent.static ? "parked" : agent.state === "collided" ? "collided" : agent.reverse ? "reversing" : agent.maneuver?.type ?? (agent.v < 0.3 ? "stopped" : "driving");
      item.wait_reason = agent.waitReason ?? null;
      if (agent.maneuver) item.maneuver = this.publicManeuver(agent.maneuver);
      if (agent.static) item.roadside_stop_kind = agent.kind;
      item.brake = agent.acc < -1.0 || (agent.v < 0.3 && !agent.static && agent.state !== "collided");
      item.contact = agent.state === "collided";
      if (agent.distractedUntil > this.time) item.distracted = true;
      if (agent.profile?.aggressive) item.aggressive = true;
      if (agent.damage) item.damage = agent.damage;
      if (agent.riderOutcome) {
        item.rider_outcome = agent.riderOutcome;
        if (agent.riderOutcome !== "stayed") item.rider_separated = true;
      }
      agents.push(item);
    }
    for (const person of this.pedestrians.values()) {
      if (person.state === "done") continue;
      if (person.rider) {
        agents.push(this.observeRider(person));
        continue;
      }
      agents.push({
        id: person.id, type: "pedestrian", valid: true, length_m: person.length, width_m: person.width, height_m: person.height,
        variant: person.variant ?? null, variant_fallback: person.variant ? person.variantFallback : null, rider_variant: null, passenger_variants: NO_PASSENGERS,
        position_m: [+person.x.toFixed(3), +person.y.toFixed(3), +(person.z ?? 0).toFixed(3)], yaw_rad: +person.yaw.toFixed(3),
        velocity_mps: [+person.vx.toFixed(3), +person.vy.toFixed(3), 0], speed_mps: person.v, crosswalk_id: person.crosswalkId,
        behavior: person.state, wait_reason: person.state === "waiting" ? "signal" : null, contact: person.state === "collided",
      });
    }
    const signals = {};
    for (const id in this.signalState) signals[id] = { state: this.signalState[id], source: "studio-sandbox" };
    const pending = {};
    for (const entry of this.demand) if (entry.queue.length) pending[entry.prefix ?? `entry-${entry.index}`] = entry.queue.length;
    const observation = { tick: this.tick, time_ns: Math.round(this.time * 1e9), signals, agents, pending, closed_lane_ids: [] };
    if (this.physics) observation.weather = { ambient: this.physics.ambient, volumes: this.map.weather_volumes ?? [] };
    const directors = this.directors.observe();
    if (directors) observation.directors = directors;
    return { type: "frame", observation, events };
  }

  observeRider(person) {
    const { rider } = person;
    const airborne = rider.phase === "airborne";
    const r3 = value => Math.round(value * 1000) / 1000;
    return {
      id: person.id, type: "pedestrian", valid: true, length_m: 0.5, width_m: 0.5, height_m: person.height,
      // A separated rider is a pedestrian: variant null, and the rider variant it was.
      variant: null, variant_fallback: null, rider_variant: person.riderVariant ?? null, passenger_variants: NO_PASSENGERS,
      position_m: [r3(person.x), r3(person.y), r3(person.z)], yaw_rad: r3(person.yaw),
      pitch_rad: airborne ? r3(rider.pitch) : 0, roll_rad: airborne ? r3(rider.roll) : 0,
      velocity_mps: [r3(person.vx), r3(person.vy), r3(airborne ? person.vz : 0)], speed_mps: r3(Math.hypot(person.vx, person.vy)),
      behavior: airborne ? "airborne" : rider.phase === "sliding" ? "sliding" : "lying", wait_reason: null, contact: true,
      source_vehicle_id: person.sourceVehicleId, rider_role: "operator", rider_outcome: rider.outcome,
      physics_state: rider.phase === "rest" ? "settled" : "moving",
      ...(!airborne && { body_bounds_m: LYING_BOUNDS }),
    };
  }

  // Tyre marks on the road: [{ points: [[x, y], …], width, time }] (oldest first), and a version that
  // changes whenever they do. Not part of the protocol-1 frame (kept out of recordings).
  skidMarks() {
    return { version: this.physics?.skidVersion ?? 0, marks: this.physics?.skidMarks() ?? [] };
  }

  metrics() {
    const moving = [...this.agents.values()].filter(agent => !agent.static);
    const speeds = moving.filter(agent => agent.state !== "collided").map(agent => agent.v);
    const metrics = {
      agents: moving.length, pedestrians: [...this.pedestrians.values()].filter(person => person.state !== "done" && !person.rider).length,
      averageSpeed: speeds.length ? speeds.reduce((a, b) => a + b, 0) / speeds.length : 0,
      stopped: speeds.filter(value => value < 0.3).length, completed: this.stats.completed,
      meanTravel: this.stats.completed ? this.stats.travel / this.stats.completed : 0,
      contacts: this.stats.contacts, nearMisses: this.stats.nearMisses, maneuvers: this.stats.maneuvers,
      meetings: this.stats.meetings, activeMeetings: this.meetings.size, violations: this.stats.violations,
      pending: this.demand.reduce((sum, entry) => sum + entry.queue.length, 0),
    };
    const directors = this.directors.metrics();
    if (directors) metrics.directors = directors;
    // Directors the rules name but sync() rejected (with the reason), only when there are any (G19 final review).
    const rejected = this.directors.rejected();
    if (rejected.length) metrics.directors_rejected = rejected;
    return metrics;
  }

  toJsonl() {
    return [JSON.stringify(this.scene), ...this.frames.map(frame => JSON.stringify(frame))].join("\n") + "\n";
  }
}
