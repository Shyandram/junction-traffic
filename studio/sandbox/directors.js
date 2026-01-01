// Traffic directors for the sandbox (G19, docs/superpowers/specs/2026-11-24-traffic-direction-design.md): flaggers
// and police officers placed as traffic-rule entities (rules.directors, rules.js). A flagger runs one-way platoon
// release past an obstruction (SegmentControl); a police officer at a junction overrides its lamps (PoliceControl).
// The engine reaches all of it through a few one-line hooks (plan R2); the state machines, geometry and queries
// live here.
//
// Without any director the effective control is the lamp: controlFor() returns a shared frozen object per lamp
// state, so the hot read points allocate nothing and keep their defaults (plan R3), and the world is byte-identical
// to ef6f6c3 (fixtures/director-golden.json).

import { pointInPolygon, segmentIntersection } from "./path.js";
import { VEHICLE } from "./profiles.js";
import { turnOf } from "./rules.js";

// Parameters (plan Global Constraints; spec §5.3, §6.3). Basis of each value in PARAM_BASIS.
export const DIRECTOR_DEFAULTS = Object.freeze({
  segment: Object.freeze({
    min_go_s: 5,          // [假設]
    max_go_s: 45,         // [假設]; plausibility anchor TTI 0-6407-1 Table 21 p.63 (mean stop cycle about 1 min), not a calibration
    gap_s: 4,             // [US] Parr & Wolshon 2015, Table 8 p.63 (a headway > 4 s is a gap)
    clearance_s: 0,       // [假設], as the corridor default
    max_platoon: null,    // [選擇] optional cap (null: none), as corridor max_convoy_vehicles
    hold_setback_m: 1.0,  // [假設]
    detect_m: 150,        // [derived] 道路交通標誌標線號誌設置規則 §145 圖例一: the 施20 sign stands 150 m upstream of the flagger
  }),
  police: Object.freeze({
    min_go_s: 10,                 // [假設]
    gap_s: 4,                     // [US] Parr & Wolshon 2015, Table 8 p.63
    max_go_factor: 1.5,           // [假設] signalized: max go = that step's green × 1.5 ...
    max_go_cap_s: 120,            // [假設] ... limited to [min_go_s, 120]
    max_go_slider_s: 300,         // [假設] slider limit; 300 s spans Parr Tables 25–33 pp.80–81 (major through 111–295 s)
    unsignalized_max_go_s: 40,    // [假設]
    unsignalized_yellow_s: 3,     // [假設] change interval where no signal timing exists
    unsignalized_all_red_s: 2,    // [假設]
    detect_m: 150,                // [derived] as the flagger's: 設置規則 §145 圖例一 (施20 150 m upstream); Task 2 carry
  }),
});

// Basis of every parameter key (the UI marks "assumed" values 假設值; "choice" is a modelling option, [選擇]). Keys
// shared by segment and police (min_go_s, gap_s) have the same basis in both.
export const PARAM_BASIS = Object.freeze({
  min_go_s: "assumed",
  max_go_s: "assumed",
  gap_s: "US",
  clearance_s: "assumed",
  max_platoon: "choice", // [選擇] an option, unlimited by default
  hold_setback_m: "assumed",
  detect_m: "derived",
  max_go_factor: "assumed",
  max_go_cap_s: "assumed",
  max_go_slider_s: "assumed",
  unsignalized_max_go_s: "assumed",
  unsignalized_yellow_s: "assumed",
  unsignalized_all_red_s: "assumed",
});

// The lamp as an effective control: one frozen object per state, shared (no allocation on the hot path).
const SIGNAL_CONTROLS = new Map();
export function SIGNAL_CONTROL(state) {
  let control = SIGNAL_CONTROLS.get(state);
  if (!control) SIGNAL_CONTROLS.set(state, control = Object.freeze({ state, source: "signal", serial: 0 }));
  return control;
}

// Whether a driver at speed v can stop within `distance` (reaction distance plus braking at `brake`): spec §5.6.
// Plan deviation (Task 4 ruling): the driver keeps acting on the old state for its reaction time (plan R8), so its
// current acceleration `accel` (clamped ≥ 0) carries on over that time — spec §5.6 assumes constant speed, which
// misses a creeping driver who is speeding up. With accel 0 this is the spec's formula.
export function canStop(v, distance, reaction, brake, accel = 0) {
  const a = Math.max(0, accel);
  const reach = v * reaction + a * reaction * reaction / 2;
  const after = v + a * reaction;
  return distance >= reach + after * after / (2 * brake);
}

// Deceleration used for the stop/go decision at a change: 1.3 × comfortable, as the engine's yellow rule, but
// never beyond the friction limit (spec §5.6).
// The acceleration a driver may reach over its reaction time while it still acts on the old state (plan R8):
//   a⁺ = 0 when acc ≤ 0, else max(acc, min(profile.a, maxAccel)),
// i.e. one that is speeding up may go on to its own IDM maximum a (capped by grip, limits.maxAccel); one that is not
// speeding up is taken as holding its speed. Bound: a⁺ is never below the current acceleration and never above what
// the engine lets this driver reach (IDM acc ≤ a; grip caps it at maxAccel), so canStop() with a⁺ is conservative: it
// may commit a driver who could still stop, never hold one who cannot. [選擇] Recorded deviation against spec §5.6
// (which carries the current acceleration), accepted with ruling 3: a creeping rider passed the §5.6 judgement by
// 3 cm and reached 1.75 m/s² inside its reaction (seed 7, no distraction).
export function reactionAccel(agent, limits) {
  if (!(agent.acc > 0)) return 0;
  return Math.max(agent.acc, Math.min(agent.profile.a ?? 0, limits?.maxAccel ?? Infinity));
}

export function stopBrake(agent, limits) {
  return Math.min(agent.profile.b * 1.3, limits?.maxBrake ?? agent.profile.bMax);
}

// The state a driver acts on (plan R8): a director's change is taken up after the driver's reaction time, so within
// `reaction` of the change the previous state still holds. Lamp controls carry no change time and read as they are.
export function perceived(control, agent, time) {
  if (!control) return null;
  if (control.since !== undefined && control.previous !== undefined && time - control.since < (agent.profile?.reaction ?? 0)) return control.previous;
  return control.state;
}

// --- obstructions and zones (spec §4.2; plan R5, R6, R17) ---------------------------------------------------

// Objects on one lane less than a car length + 4 m apart are one obstruction: [derived] passOption()'s
// `agent.length + 4` for a car (plan R6).
const CLUSTER_GAP_M = VEHICLE.car.length + 4;
// The far (oncoming) entry line stands 50 m past the end of the obstruction: [cited] 道路交通標誌標線號誌設置規則
// §145 圖例一 (the oncoming flagger 50 m beyond the end of the works).
const FAR_LINE_M = 50;
// One flagger is drawn up to this zone length, else two: [假設]; MUTCD 2009 6C.11 [US] only says "short enough for
// one flagger to see from one end to the other".
const ONE_FLAGGER_MAX_M = 60;
// A flagger stands this far outside the right edge of the lane it controls: [假設].
const STAND_OFFSET_M = 0.6;
// A placement point picks the obstruction on its lane within this distance: [選擇] spec §4.2-1 (±60 m).
const PLACE_SEARCH_M = 60;
// Ticks between checks of the obstruction signature (plan R12): [選擇].
const OBSTRUCTION_CHECK_TICKS = 20;

const laneWidth = lane => Number.isFinite(lane?.width_m) ? lane.width_m : 3.5; // the engine's laneWidthOf default
const xy = pose => [pose.x, pose.y];
const xyz = pose => [pose.x, pose.y, pose.z];
const wrapYaw = yaw => Math.atan2(Math.sin(yaw), Math.cos(yaw));

// Whether a car cannot pass the cluster inside its own lane, i.e. passOption()'s own-lane option fails for a car
// (plan R5, [derived]): its left edge (hi, left positive) plus the car's clearance and half width lies beyond the
// lane's left edge less half a car width and 0.05 m. VEHICLE is the parameter-library snapshot of profiles.js.
function needsBorrow(hi, width) {
  return hi + VEHICLE.car.clearance + VEHICLE.car.width / 2 > width / 2 - VEHICLE.car.width / 2 - 0.05;
}

// Obstructions on the lanes, grouped (plan R6): objects for which world.isBlockingObject() holds (parked, works,
// wrecks, long-stopped vehicles), or only the scene's static objects (`staticOnly`, for automatic flaggers). s0, s1
// are lane-local arc lengths; lo, hi the lateral extent (left positive). Sorted by (lane_id, s0).
export function obstructionClusters(world, { staticOnly = false } = {}) {
  const items = [];
  for (const agent of world.agents.values()) {
    if (staticOnly ? !agent.static : !world.isBlockingObject(agent)) continue;
    const piece = agent.route?.path.pieceAt(agent.s);
    if (!piece || piece.kind !== "lane") continue; // inside a junction movement: not on a lane
    const s = agent.s - piece.s0;
    items.push({ lane_id: piece.id, s0: s - agent.length / 2, s1: s + agent.length / 2, lo: agent.d - agent.width / 2,
      hi: agent.d + agent.width / 2, id: agent.id });
  }
  items.sort((a, b) => (a.lane_id < b.lane_id ? -1 : a.lane_id > b.lane_id ? 1 : a.s0 - b.s0));
  const clusters = [];
  let current = null;
  for (const item of items) {
    if (current && current.lane_id === item.lane_id && item.s0 - current.s1 < CLUSTER_GAP_M) {
      current.s1 = Math.max(current.s1, item.s1);
      current.lo = Math.min(current.lo, item.lo);
      current.hi = Math.max(current.hi, item.hi);
      current.object_ids.push(item.id);
      continue;
    }
    clusters.push(current = { lane_id: item.lane_id, s0: item.s0, s1: item.s1, lo: item.lo, hi: item.hi, object_ids: [item.id] });
  }
  for (const cluster of clusters) {
    cluster.id = `${cluster.lane_id}-${Math.round(cluster.s0)}`;
    cluster.needs_borrow = needsBorrow(cluster.hi, laneWidth(world.lanes.get(cluster.lane_id)));
  }
  return clusters;
}

// The lane pair of a zone: A is the seed's lane, B its opposite lane (if any), with arc-length maps between them.
function lanePair(world, laneId) {
  const laneA = world.lanes.get(laneId);
  const oppositeId = laneA?.opposite_lane_id && world.lanes.has(laneA.opposite_lane_id) ? laneA.opposite_lane_id : null;
  const pathA = world.route([laneId]).path;
  const pathB = oppositeId ? world.route([oppositeId]).path : null;
  const across = (from, to) => s => { const pose = from.pose(s); return to.project(pose.x, pose.y).s; };
  return { laneA, oppositeId, laneB: oppositeId ? world.lanes.get(oppositeId) : null, pathA, pathB,
    aOf: pathB ? across(pathB, pathA) : null, bOf: pathB ? across(pathA, pathB) : null };
}

// The A-lane interval a single cluster asks for (spec §4.2 points 2–4): its own direction enters at the start of
// the obstruction; the other direction enters 50 m past its end.
function clusterInterval(pair, laneId, cluster) {
  if (cluster.lane_id === laneId) return [cluster.s0, cluster.s1 + FAR_LINE_M];
  return [pair.aOf(cluster.s1) - FAR_LINE_M, pair.aOf(cluster.s0)];
}

// Seed cluster plus every borrow-needing cluster on the lane pair whose interval overlaps, merged (spec §4.2-5).
function zoneExtent(world, clusters, seed) {
  const pair = lanePair(world, seed.lane_id);
  const onPair = clusters.filter(cluster => cluster.id !== seed.id && (cluster.lane_id === seed.lane_id ||
    (pair.oppositeId && cluster.lane_id === pair.oppositeId)) && cluster.needs_borrow);
  const members = [seed];
  let [entry, exit] = clusterInterval(pair, seed.lane_id, seed);
  for (let grown = true; grown;) {
    grown = false;
    for (const cluster of onPair) {
      if (members.includes(cluster)) continue;
      const [from, to] = clusterInterval(pair, seed.lane_id, cluster);
      if (from >= exit || to <= entry) continue;
      members.push(cluster);
      entry = Math.min(entry, from);
      exit = Math.max(exit, to);
      grown = true;
    }
  }
  members.sort((a, b) => (a.lane_id < b.lane_id ? -1 : a.lane_id > b.lane_id ? 1 : a.s0 - b.s0));
  return { pair, entry, exit, members };
}

function polylineHitsPolygon(line, polygon) {
  for (const point of line) if (pointInPolygon(point[0], point[1], polygon)) return true;
  for (let i = 0; i < line.length - 1; i++) {
    for (let j = 0; j < polygon.length; j++) {
      if (segmentIntersection(line[i], line[i + 1], polygon[j], polygon[(j + 1) % polygon.length])) return true;
    }
  }
  return false;
}

const polygonsMeet = (a, b) => polylineHitsPolygon([...a, a[0]], b) || b.some(point => pointInPolygon(point[0], point[1], a));

// Zone geometry from A-lane arc lengths [entry, exit]: the two lines across both lanes, the stands, and the
// rejections of plan R17 (a junction movement or a crosswalk inside the zone).
function buildZone(world, pair, laneId, entry, exit, members) {
  const { laneA, laneB, oppositeId, pathA, pathB, bOf } = pair;
  const wA = laneWidth(laneA), wB = laneB ? laneWidth(laneB) : wA;
  const near = s => pathA.offsetPose(s, -wA / 2); // A's right edge
  const far = s => pathB ? pathB.offsetPose(bOf(s), -wB / 2) : pathA.offsetPose(s, wA / 2 + wB); // B's right edge
  const polygon = [xy(near(entry)), xy(near(exit)), xy(far(exit)), xy(far(entry))];
  for (const movement of world.movements.values()) {
    if (movement.path_m?.length >= 2 && polylineHitsPolygon(movement.path_m, polygon)) return { rejected: "junction" };
  }
  for (const crossing of world.map.crosswalks ?? []) {
    if (crossing.polygon_m?.length >= 3 && polygonsMeet(polygon, crossing.polygon_m)) return { rejected: "crosswalk" };
  }
  const length = exit - entry;
  const yawA = pathA.pose(entry).yaw;
  const bEntry = pathB ? bOf(exit) : null;
  const bExit = pathB ? bOf(entry) : null;
  let stands;
  if (length <= ONE_FLAGGER_MAX_M) {
    // One flagger, on the shoulder opposite the closure (MUTCD 2009 6C.11 [US]), across from the seed obstruction,
    // facing the road.
    const mid = (members[0].lane_id === laneId ? (members[0].s0 + members[0].s1) / 2 : (entry + exit) / 2);
    const pose = pathB ? pathB.offsetPose(bOf(mid), -(wB / 2 + STAND_OFFSET_M)) : pathA.offsetPose(mid, wA / 2 + wB + STAND_OFFSET_M);
    stands = [{ side: "A", position_m: xyz(pose), yaw_rad: wrapYaw(pathB ? pose.yaw + Math.PI / 2 : yawA - Math.PI / 2) }];
  } else {
    // Two flaggers, each beside the entry line of the traffic it holds, facing that traffic (spec §4.2 points 2–3).
    const a = pathA.offsetPose(entry, -(wA / 2 + STAND_OFFSET_M));
    const b = pathB ? pathB.offsetPose(bEntry, -(wB / 2 + STAND_OFFSET_M)) : pathA.offsetPose(exit, wA / 2 + wB + STAND_OFFSET_M);
    stands = [{ side: "A", position_m: xyz(a), yaw_rad: wrapYaw(yawA + Math.PI) },
      { side: "B", position_m: xyz(b), yaw_rad: wrapYaw(pathB ? b.yaw + Math.PI : yawA) }];
  }
  return {
    lane_id: laneId, opposite_lane_id: oppositeId, a_entry_s: entry, a_exit_s: exit, b_entry_s: bEntry, b_exit_s: bExit,
    entry_m: [xy(near(entry)), xy(far(entry))], exit_m: [xy(near(exit)), xy(far(exit))], length_m: length,
    cluster_ids: members.map(cluster => cluster.id), object_ids: members.flatMap(cluster => cluster.object_ids), stands,
  };
}

// The managed zone of a flagger seeded at `seed` (a cluster of `clusters`), or { rejected: reason } (plan R17).
// A is the seed's direction; entry_m is A's entry line (B's exit), exit_m A's exit line (B's entry).
// Rejected (G19 final review) when the shifts leave no valid zone: entry at or past exit ("zone_inverted"), the entry
// line downstream of the seed obstruction's start ("entry_past_obstruction") or the exit line upstream of its end
// ("exit_before_obstruction"), for every merged cluster on A's lane, or a merged cluster on the opposite lane left
// outside the lines ("opposite_obstruction_outside"); either way an obstruction would not lie between the lines, so drivers would borrow
// the oncoming lane outside the managed zone. Then buildZone's junction/crosswalk rejections (plan R17), and last a
// lane with no opposite lane ("no_opposite": spec §4.2 holds the two directions of a lane pair in turn; on a one-way
// road traffic passes in the next lane of its own direction). Last, so a placement rejected before keeps its reason.
export function segmentZone(world, clusters, seed, { entryShift = 0, exitShift = 0 } = {}) {
  const { pair, entry: e, exit: x, members } = zoneExtent(world, clusters, seed);
  const entry = e + (Number(entryShift) || 0), exit = x + (Number(exitShift) || 0);
  if (!(entry < exit)) return { rejected: "zone_inverted" };
  // Every merged cluster, not only the seed (G19 re-review): one on A's lane spans [s0, s1]; one on the opposite lane
  // spans [aOf(s1), aOf(s0)] in A coordinates (its own entry, at its s0, is A's exit line side). EPS absorbs the
  // arc-length round trip of the unshifted zone, whose lines sit exactly on these ends.
  const EPS = 1e-6;
  for (const member of members) {
    if (member.lane_id === seed.lane_id) {
      if (entry > member.s0 + EPS) return { rejected: "entry_past_obstruction" };
      if (exit < member.s1 - EPS) return { rejected: "exit_before_obstruction" };
      continue;
    }
    const a0 = pair.aOf(member.s1), a1 = pair.aOf(member.s0);
    if (entry > Math.min(a0, a1) + EPS || exit < Math.max(a0, a1) - EPS) return { rejected: "opposite_obstruction_outside" };
  }
  const zone = buildZone(world, pair, seed.lane_id, entry, exit, members);
  if (!zone.rejected && !pair.oppositeId) return { rejected: "no_opposite" };
  return zone;
}

// Automatic flaggers (spec §4.6): one per merged zone of borrow-needing static obstructions, named after the
// zone's first cluster in (lane_id, s0) order. Each spec carries its zone (computed once, from the scene as built).
export function autoDirectorSpecs(world) {
  const clusters = obstructionClusters(world, { staticOnly: true });
  const covered = new Set();
  const specs = {};
  for (const cluster of clusters) {
    if (!cluster.needs_borrow || covered.has(cluster.id)) continue;
    let zone = segmentZone(world, clusters, cluster);
    if (zone.rejected) continue;
    const seed = clusters.find(item => item.id === zone.cluster_ids[0]);
    if (seed !== cluster) zone = segmentZone(world, clusters, seed);
    if (zone.rejected) continue;
    for (const id of zone.cluster_ids) covered.add(id);
    specs[`auto-${seed.lane_id}-${Math.round(seed.s0)}`] = { role: "flagger", kind: "segment", lane_id: seed.lane_id,
      s_m: (seed.s0 + seed.s1) / 2, zone };
  }
  return specs;
}

// A user's segment placement { lane_id, s_m, entry_shift_m?, exit_shift_m? } resolved against the obstructions now
// on the road (wrecks included, plan R6).
function resolvePlacement(world, spec) {
  if (!world.lanes.has(spec.lane_id) || !Number.isFinite(spec.s_m)) return { rejected: "no_obstruction" };
  const clusters = obstructionClusters(world);
  let seed = null, best = Infinity;
  for (const cluster of clusters) {
    if (cluster.lane_id !== spec.lane_id) continue;
    const distance = Math.max(0, cluster.s0 - spec.s_m, spec.s_m - cluster.s1);
    if (distance <= PLACE_SEARCH_M && distance < best) { seed = cluster; best = distance; }
  }
  if (!seed) return { rejected: "no_obstruction" };
  return segmentZone(world, clusters, seed, { entryShift: spec.entry_shift_m ?? 0, exitShift: spec.exit_shift_m ?? 0 });
}

// The zone's interval on `laneId` (one of its two lanes), for overlap tests.
function intervalOn(zone, laneId) {
  if (zone.lane_id === laneId) return [zone.a_entry_s, zone.a_exit_s];
  if (zone.opposite_lane_id === laneId && zone.b_entry_s !== null) return [zone.b_entry_s, zone.b_exit_s];
  return null;
}

function zonesOverlap(a, b) {
  const other = intervalOn(b, a.lane_id);
  if (!other) return false;
  return other[0] < a.a_exit_s && other[1] > a.a_entry_s;
}

// Static and wrecked objects (plan R12): when the set changes the Studio's obstruction markers are rebuilt.
function obstructionSignature(world) {
  const ids = [];
  for (const agent of world.agents.values()) if (agent.static || agent.state === "collided") ids.push(agent.uid);
  return ids.sort((a, b) => a - b).join(",");
}

// --- one flagger's zone (spec §5) --------------------------------------------------------------------------

// A held driver stops this far short of the stop position, as at a signal (engine.js `distance - 0.3`).
const STOP_GAP_M = 0.3;
// Clearance item 3 (spec §5.4): a driver still upstream can stop with this much room to spare.
const CLEAR_MARGIN_M = 0.5;   // spec §5.4 ("+ 0.5 < d"), [假設]
// A driver at or below this speed is at rest and so can stop whatever its distance: [選擇] (the 0.5 m margin of item 3
// is for drivers still braking; one already standing within 0.5 m of the line would otherwise hold the zone forever).
const AT_REST_MPS = 0.05;
// Run-out kept free on the far side of a zone (Task 4 ruling, liveness): a driver standing with its centre in the
// oncoming lane on the approach (a return after a pass blocked by the queue) is held this far short of its stop
// position, so the other side's batch can leave the zone in that lane and stop clear of it. Four cars at standstill
// spacing, 4 × (VEHICLE.car.length + VEHICLE.car.s0) = 26.8 m, rounded up [derived; the four is 選擇].
const RUNOUT_M = 30;
// A batch member standing this long is wedged, not queued (Task 4 ruling, stalls (a) and (b)) [假設].
const STUCK_S = 10;

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const OTHER = { A: "B", B: "A" };

export class SegmentControl {
  constructor(world, id, spec, zone, origin) {
    this.world = world;
    this.id = id;
    this.spec = spec;
    this.zone = zone;
    this.origin = origin;
    this.role = spec.role === "police" ? "police" : "flagger";
    this.params = { ...DIRECTOR_DEFAULTS.segment, ...(spec.params ?? {}) };
    this.objectIds = new Set(zone.object_ids);
    this.placedTick = world.tick;
    this.cache = new Map(); // route key -> { side, stopS, entryS, exitS } | null
    this.cacheVersion = world.rules?.version ?? 0;
    this.fronts = new Map(); // agent id -> front at the previous update (crossing detection)
    this.platoon = new Map(); // agent id -> order in the batch (spec §5.4 P)
    this.queue0 = new Set(); // R7: the batch core Q₀ still short of the stop position
    this.lastServed = null;
    this.order = 0;
    this.batchLength = 0;
    this.holding = false;
    this.reason = "placed";
    this.stats = { cycles: 0, throughput_A: 0, throughput_B: 0, violations: 0, simultaneous_go_steps: 0 };
    // Metrics only (read, never acted on): TTI 0-6407-1 Table 21 p.63 stop cycles and queues, platoons, delay (R14).
    this.tally = { holds: 0, holdSum: 0, holdMax: 0, queueSum: 0, queueMax: 0, platoons: 0, platoonSum: 0, platoonMax: 0,
      delays: 0, delaySum: 0 };
    this.periods = { A: null, B: null }; // open stop cycle per side: { arrival, queue }
    this.seen = new Map(); // agent id -> [time, distance to its stop position] when first seen within detect_m (R14)
    this.retiring = false;
    this.retired = false;
    // Placement (spec §5.6): all_stop, both sides held; previous is a state string from the start (perceived()).
    const time = world.time;
    this.state = "all_stop";
    this.side = null;
    this.serial = 1;
    this.since = time;
    this.goSince = time;
    this.lastCross = time;
    this.sides = { A: { state: "stop", previous: "stop", since: time }, B: { state: "stop", previous: "stop", since: time } };
    this.judge(["A", "B"]);
  }

  get controlSource() {
    return this.role;
  }

  // --- geometry ---

  // Where a route meets the zone (spec §5.1): crossing A's entry line before A's exit line is A, the reverse is B.
  geometry(route) {
    if (!route) return null;
    const version = this.world.rules?.version ?? 0;
    if (version !== this.cacheVersion) { this.cache.clear(); this.cacheVersion = version; }
    let found = this.cache.get(route.key);
    if (found !== undefined) return found;
    const entry = route.path.crossings(this.zone.entry_m[0], this.zone.entry_m[1])[0];
    const exit = route.path.crossings(this.zone.exit_m[0], this.zone.exit_m[1])[0];
    found = null;
    if (entry !== undefined && exit !== undefined && entry !== exit) {
      const side = entry < exit ? "A" : "B";
      const entryS = Math.min(entry, exit);
      found = { side, entryS, exitS: Math.max(entry, exit), stopS: entryS - this.params.hold_setback_m };
    }
    this.cache.set(route.key, found);
    return found;
  }

  sideOf(agent) {
    return this.geometry(agent.route)?.side ?? null;
  }

  // The stop position of `side` on `route` (spec §5.5): hold_setback_m short of that side's entry line.
  stopS(route, side) {
    const line = side === "A" ? this.zone.entry_m : this.zone.exit_m;
    const hit = route.path.crossings(line[0], line[1])[0];
    return hit === undefined ? null : hit - this.params.hold_setback_m;
  }

  // Where `route` leaves the zone (its own direction's exit line).
  exitS(route) {
    return this.geometry(route)?.exitS ?? null;
  }

  bodyInZone(agent) {
    const g = this.geometry(agent.route);
    return !!g && agent.s + agent.length / 2 > g.entryS && agent.s - agent.length / 2 < g.exitS;
  }

  // No vehicle of either direction has any part of its body in the zone (the obstructions themselves aside).
  zoneEmpty() {
    for (const agent of this.world.agents.values()) if (!agent.static && this.bodyInZone(agent)) return false;
    return true;
  }

  // --- drivers ---

  committed(agent) {
    return agent.directorCommitBy === this && agent.directorCommit === this.serial;
  }

  // Drivers of `side` short of its stop position and within detect_m of it, nearest first (ties by uid).
  approaching(side) {
    const list = [];
    for (const agent of this.world.agents.values()) {
      if (agent.static || agent.state === "collided") continue;
      const g = this.geometry(agent.route);
      if (!g || g.side !== side) continue;
      const distance = g.stopS - (agent.s + agent.length / 2);
      if (distance > 0 && distance <= this.params.detect_m) list.push({ agent, distance });
    }
    return list.sort((a, b) => a.distance - b.distance || a.agent.uid - b.agent.uid);
  }

  // Whether the driver's centre is out in the lane beside its own (past the centre line), at its current position.
  inOpposite(agent) {
    const edges = this.world.edges(agent, agent.s);
    return !!edges.opposite && agent.d > edges.leftOwn;
  }

  // Out in the oncoming lane for another reason than passing this zone's own obstruction (that one is released or
  // committed traffic on its way round, R19).
  outOfLane(agent) {
    return this.inOpposite(agent) && !(agent.maneuver?.borrow && this.objectIds.has(agent.maneuver.reason_agent_id));
  }

  // Where a driver out of its lane is held: RUNOUT_M short of its stop position, or further back while the far side's
  // batch is out and needs more room than that beside it (its length plus one car at standstill spacing).
  outHoldS(g) {
    let room = g.stopS - RUNOUT_M;
    if (this.side === OTHER[g.side] && (this.state === "go" || this.state === "closing")) {
      room = Math.min(room, g.entryS - this.batchLength - VEHICLE.car.length - VEHICLE.car.s0);
    }
    return room;
  }

  // The stop position a driver is held at: its side's, or outHoldS for one out of its lane that is still short of it.
  holdS(agent, g) {
    const front = agent.s + agent.length / 2;
    const out = this.outOfLane(agent) ? this.outHoldS(g) : -Infinity;
    return front < out ? out : g.stopS;
  }

  // Room left for the released side's batch beside the far side's approach: from the zone edge to the nearest driver
  // of the far side standing out of its lane there (Infinity when there is none).
  runoutRoom(side) {
    let room = Infinity;
    for (const { agent } of this.approaching(OTHER[side])) {
      if (!this.outOfLane(agent)) continue;
      const g = this.geometry(agent.route);
      room = Math.min(room, g.entryS - (agent.s + agent.length / 2));
    }
    return room;
  }

  // Wedged (stall (b); fix round 2 ruling: the approach too): a driver with its front at or past its stop position and
  // its tail short of its exit line, stationary for STUCK_S and held by an obstruction, not by the director or a queue:
  // no pass found ("blocked"), or waiting behind a static object or a wreck (a rider whose filter line ran onto a
  // cone). The one test of the engine's anti-wedge nudge (DirectorControl.wedged) and unstick().
  wedged(agent) {
    const g = this.geometry(agent.route);
    if (!g || agent.static || agent.state === "collided" || !(agent.stoppedFor >= STUCK_S)) return false;
    if (agent.s + agent.length / 2 < g.stopS || agent.s - agent.length / 2 >= g.exitS) return false;
    const by = this.world.agents.get(agent.waitFor);
    return agent.waitReason === "blocked" || !!by && (by.static || by.state === "collided");
  }

  // From detect_m before its stop position to its exit line (the zone and its approach).
  inApproach(agent) {
    const g = this.geometry(agent.route);
    return !!g && g.stopS - (agent.s + agent.length / 2) <= this.params.detect_m && agent.s - agent.length / 2 < g.exitS;
  }

  // A go of `side` released now would meet its own close condition at once (fix round 3 invariant: pick() holds
  // instead): no run-out room for even one car with the late-commit spare, or a platoon cap of 0.
  closesAtOnce(side) {
    if (VEHICLE.car.length + VEHICLE.car.s0 >= this.runoutRoom(side)) return "runout";
    if (this.params.max_platoon === 0) return "platoon";
    return null;
  }

  demand(side) {
    return this.approaching(side).length > 0;
  }

  limits(agent) {
    return this.world.physics ? this.world.driverLimits(agent) : null;
  }

  // The judgement at a change (spec §5.6, plan R19): each approaching driver of `sides` that cannot stop at its stop
  // position (reaction distance plus braking at stopBrake, no aggressive factor, current acceleration carried over
  // the reaction time) is committed and joins the batch, as is one already borrowing the oncoming lane past this
  // zone's obstruction, and one standing out in the oncoming lane inside the run-out (liveness ruling: held there it
  // would meet the other side's batch head-on at the zone's edge). A driver directly behind one that will stop (their
  // lateral extents overlap) is held with it: it cannot get past.
  judge(sides) {
    const commits = [];
    for (const side of sides) {
      const held = []; // lateral extents [lo, hi] of drivers that will stop
      for (const { agent, distance } of this.approaching(side)) {
        const p = agent.profile;
        const borrowing = !!agent.maneuver?.borrow && this.objectIds.has(agent.maneuver.reason_agent_id);
        const opposite = this.inOpposite(agent) && distance <= RUNOUT_M;
        const lo = agent.d - agent.width / 2, hi = agent.d + agent.width / 2;
        const behind = held.some(([a, b]) => lo < b && hi > a);
        let commit = borrowing || opposite;
        // The stop judgement at this change (spec §5.6), kept for single_lane_enter.cannot_stop_at_change, and why the
        // driver is committed (commit_reason): it cannot stop ("cannot_stop"), or it could but is already borrowing
        // past this zone's obstruction (R19, "borrowing") or stands in the oncoming lane inside the run-out
        // ("oncoming", Task 4 liveness ruling); the last two keep their honest judgement (false).
        const g = this.geometry(agent.route);
        const to = distance - (g.stopS - this.holdS(agent, g));
        const cannot = !canStop(agent.v, to, p.reaction, stopBrake(agent, this.limits(agent)), reactionAccel(agent, this.limits(agent)));
        if (!commit && !behind) {
          commit = cannot;
          if (!commit) held.push([lo, hi]);
        } else if (!commit) held.push([lo, hi]);
        if (!commit) continue;
        agent.directorCannotStop = cannot;
        agent.directorCommitReason = cannot ? "cannot_stop" : borrowing ? "borrowing" : "oncoming";
        agent.directorCommit = this.serial;
        agent.directorCommitBy = this;
        agent.directorCommitLane = opposite && !borrowing;
        agent.directorDropped = null;
        commits.push(agent);
      }
    }
    // Batch order of drivers committed together follows their vehicle IDs (plan: 同時發生的事以車輛 ID 排序).
    for (const agent of commits.sort(byId)) if (!this.platoon.has(agent.id)) this.platoon.set(agent.id, ++this.order);
  }

  // Stalls (a) and (b) (Task 4 ruling): a batch member stationary for STUCK_S short of its entry line (whatever holds
  // it, stall (a)) or wedged (the wedge test above, stall (b) and fix round 2) leaves the batch and is un-committed;
  // short of the entry line it is then held there (constrain). With its body in the zone the zone is still not clear:
  // the engine's anti-wedge nudge (engine.js, gated to director zones) frees it. Moving again on its released side, it
  // rejoins the batch (taken back while still wedged, it would only be dropped again at the next step).
  unstick(agent, g, front) {
    if (agent.directorDropped === this) {
      if (this.state === "go" && this.side === g.side && front >= g.stopS && agent.v > AT_REST_MPS) {
        agent.directorDropped = null;
        this.platoon.set(agent.id, ++this.order);
      }
      return;
    }
    if (!this.platoon.has(agent.id) || !(agent.stoppedFor >= STUCK_S) || agent.state === "collided") return;
    if (front >= g.entryS && !this.wedged(agent)) return;
    this.platoon.delete(agent.id);
    if (this.committed(agent)) agent.directorCommit = null;
    agent.directorCommitLane = false;
    agent.directorDropped = this;
  }

  // One committed for standing in the oncoming lane that, short of the stop position, got back into its own lane or
  // stands waiting behind a held driver of its own side is a held driver again (it waits in that queue; left in the
  // batch it would hold the changeover for ever).
  release(agent, g, front) {
    if (!agent.directorCommitLane || !this.committed(agent) || front >= g.stopS) return;
    const leader = this.world.agents.get(agent.waitFor);
    const queued = agent.v <= AT_REST_MPS && !!leader && this.sideOf(leader) === g.side && !this.committed(leader);
    if (this.inOpposite(agent) && !queued) return;
    agent.directorCommit = null;
    agent.directorCommitLane = false;
    this.platoon.delete(agent.id);
  }

  // Stop constraint for one driver (spec §5.5): short of its own stop position, within detect_m, the state it
  // perceives (plan R8) is not go, and it is not committed under this serial. No `by` (spec §7).
  // A driver past its stop position but short of the entry line that is not in the batch (one dropped from it, stall
  // (a)) is held at the entry line (Task 4 ruling).
  // One out of its lane short of the run-out is held at outHoldS; past a hold point that receded behind it, where it is.
  // In the work segment (a body between the entry and exit lines; fix round 2 ruling) every driver also follows the
  // nearest vehicle ahead of it on its side whatever their lateral offsets: no passing there (Task 4 ruling, option b;
  // §101-I-1), so a rider beside the queue (a filter ended at the segment, its return held by the queue) does not ride
  // on past it.
  constrain(agent, front, constraints) {
    const g = this.geometry(agent.route);
    if (!g || g.stopS - front > this.params.detect_m) return;
    if (this.bodyInZone(agent)) this.noPassing(agent, g, front, constraints);
    if (this.committed(agent)) return;
    if (front >= g.stopS && (front >= g.entryS || this.platoon.has(agent.id))) return;
    if (perceived(this.sides[g.side], agent, this.world.time) === "go") return;
    let hold = front >= g.stopS ? g.entryS : g.stopS;
    if (front < g.stopS - RUNOUT_M && this.outOfLane(agent)) hold = Math.max(front, this.outHoldS(g));
    constraints.push({ gap: hold - front - STOP_GAP_M, speed: 0, reason: "single_lane_control" });
  }

  // No passing in the segment (spec §5.7; mechanism for ruling 4): a driver with its body in the work segment (entry to
  // exit line; fix round 2 ruling: §101-I-1 covers 道路施工地段, not the approach queue) follows the vehicle ahead of
  // it on its side's line, as a queue, even when that one is offset beside it (a work-zone return, a rider at the lane
  // edge), so no one overtakes within the segment. 道路交通安全規則 §101-I-1 (no overtaking at
  // 道路施工地段) and §101-I-3 (passing within one lane is overtaking), quoted at holdsPass() below [cited]. Gated on
  // directors: called only from constrain(), which the engine reaches through DirectorSet (none without a director
  // segment), so worlds without directors are unchanged (Gate A).
  noPassing(agent, g, front, constraints) {
    const line = this.lines?.get(g.side);
    if (!line) return;
    // Positions along the entry line, read live (the list is built in update(); bodies have moved since).
    const at = front - g.entryS;
    let leader = null, leaderRear = Infinity;
    for (const item of line) {
      const other = item.agent;
      if (other === agent || !this.world.agents.has(other.id)) continue;
      // Ahead: its front is ahead of ours (one alongside with its front ahead is not overtaken either).
      const rear = other.s - other.length / 2 - item.entryS;
      if (rear + other.length > at + 0.01 && rear < leaderRear) { leader = other; leaderRear = rear; }
    }
    if (!leader) return;
    if (Math.abs(leader.d - agent.d) < (leader.width + agent.width) / 2) return; // in line: the engine follows it already
    constraints.push({ gap: leaderRear - at, speed: leader.v, reason: "queue", by: leader.id });
  }

  // Whether this driver may not start a pass or a filter around `blocking` (spec §5.7, §5.8):
  //  - held: from detect_m to its stop position while its side is not released, nothing at all (a committed driver
  //    may: it has to get past the obstruction);
  //  - released or not, from detect_m to its exit line, no pass or filter past a vehicle that is not an obstruction
  //    (a moving or queued vehicle), so riders stay in the platoon (Task 4 ruling, option b). 道路交通安全規則 §101-I-1
  //    (https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040013&flno=101, read 2026-11-25): 「汽車超車時，應依
  //    下列規定：一、行經設有彎道、陡坡、狹橋、隧道、交岔路口標誌之路段或鐵路平交道、道路施工地段，不得超車。」
  //    [cited]. That a rider filtering past a vehicle within its lane is 超車 is an inference (spec §12 Q1); it is
  //    supported by §101-I-3 on the same page, which treats passing within one lane as overtaking: 「三、欲超越同一車道
  //    之前車時，須先按鳴喇叭二單響或變換燈光一次，不得連續密集按鳴喇叭或變換燈光迫使前車允讓。」 [cited]
  holdsPass(agent, blocking = null) {
    const g = this.geometry(agent.route);
    if (!g) return false;
    const front = agent.s + agent.length / 2;
    if (front < g.stopS - this.params.detect_m || agent.s - agent.length / 2 > g.exitS) return false;
    // Only a static object or a wreck may be passed here, as obstruction() for junctions in the engine (Task 4
    // ruling): a stopped vehicle in the segment is a queue, not an obstruction.
    if (blocking?.agent && !(blocking.agent.static || blocking.agent.state === "collided")) return true;
    if (front >= g.stopS || this.committed(agent)) return false;
    return !(this.state === "go" && this.side === g.side);
  }

  // --- state machine (spec §5.2–5.4) ---

  flip(side, state) {
    const control = this.sides[side];
    if (control.state === state) return;
    this.sides[side] = { state, previous: control.state, since: this.world.time };
  }

  // Clearance (spec §5.4): the batch P is empty, no vehicle body is in the zone, and every driver of `sides` short of
  // its stop position has taken in the change and can still stop 0.5 m short of it (plan deviation, Task 4 ruling: the
  // judgement of judge() — reaction distance, stopBrake, current acceleration — in place of v²/(2·bMax_grip) + 0.5 < d).
  cleared(sides) {
    if (this.platoon.size || !this.zoneEmpty()) return false;
    const time = this.world.time;
    for (const side of sides) {
      for (const { agent, distance } of this.approaching(side)) {
        const p = agent.profile;
        if (time - this.sides[side].since < (p.reaction ?? 0)) return false;
        if (agent.v <= AT_REST_MPS) continue;
        // The judgement of judge() (Task 4 ruling: one stop judgement), with the spec's 0.5 m margin.
        if (!canStop(agent.v, distance - CLEAR_MARGIN_M, p.reaction ?? 0, stopBrake(agent, this.limits(agent)),
          reactionAccel(agent, this.limits(agent)))) return false;
      }
    }
    return true;
  }

  wreckInZone() {
    for (const agent of this.world.agents.values()) if (!agent.static && agent.state === "collided" && this.bodyInZone(agent)) return true;
    return false;
  }

  // The side to release: the one not served last that has demand, else the other with demand; A on the first tie. A side
  // whose exit has no room for a batch (a far-side driver stands out of its lane there: room for less than one car and
  // the late-commit spare) is passed over while the other side has demand (that side's go lets the driver move on).
  // Fix round 3 invariant: never a side that would close at once (closesAtOnce); with none left it holds (null).
  pick() {
    const order = this.lastServed === "A" ? ["B", "A"] : ["A", "B"];
    const live = order.filter(side => this.demand(side) && !this.closesAtOnce(side));
    const roomy = live.filter(side => this.runoutRoom(side) >= 2 * (VEHICLE.car.length + VEHICLE.car.s0));
    return roomy[0] ?? live[0] ?? null;
  }

  beginGo(side, reason) {
    const world = this.world;
    const previous = this.state;
    this.serial++;
    this.state = "go";
    this.side = side;
    this.lastServed = side;
    this.since = this.goSince = this.lastCross = world.time;
    this.order = 0;
    this.batchLength = 0;
    this.holding = false;
    this.queue0 = new Set(this.approaching(side).map(item => item.agent.id)); // R7
    this.flip(side, "go");
    this.flip(OTHER[side], "stop");
    this.stats.cycles++;
    world.emit({ type: "single_lane_phase", director_id: this.id, permitted_side: side, previous, reason,
      control_source: this.controlSource });
  }

  beginClosing(reason) {
    this.serial++;
    this.state = "closing";
    this.reason = reason;
    this.since = this.world.time;
    this.holding = false;
    this.flip(this.side, "stop");
    this.judge([this.side]);
  }

  beginClear() {
    const world = this.world;
    this.serial++;
    this.state = "clear";
    this.since = world.time;
    const t = this.tally;
    t.platoons++; t.platoonSum += this.order; t.platoonMax = Math.max(t.platoonMax, this.order);
    world.emit({ type: "director_clear", director_id: this.id, side: this.side, platoon_size: this.order,
      duration_s: world.time - this.goSince });
  }

  // Changeover from go_X (spec §5.3), considered only while the other side has demand.
  changeReason() {
    const p = this.params;
    const elapsed = this.world.time - this.goSince;
    if (elapsed >= p.max_go_s) return "max";
    // Fix round 3 invariant: no go closes before min_go_s (force and a wreck aside: force() and the closing hold).
    if (elapsed < p.min_go_s) return null;
    // The batch must fit beside a far-side driver standing out of its lane: room for one more (a late commit) is kept.
    if (this.batchLength + VEHICLE.car.length + VEHICLE.car.s0 >= this.runoutRoom(this.side)) return "runout";
    if (p.max_platoon !== null && p.max_platoon !== undefined && this.order >= p.max_platoon) return "platoon";
    for (const id of this.queue0) if (!this.world.agents.has(id)) this.queue0.delete(id);
    if (this.queue0.size) return null;
    if (!this.demand(this.side)) return "empty";
    if (this.world.time - this.lastCross >= p.gap_s) return "gap";
    return null;
  }

  // A driver's front passed its stop position this step (spec §5.4 P; plan R11). A crossing while the side is not
  // released and the driver is not committed under this serial is a violation; during closing the driver still
  // joins the batch (spec §5.4: every crossing of the closing side, whatever the cause).
  crossed(agent, g, before) {
    const world = this.world;
    const side = g.side;
    const committed = this.committed(agent);
    const released = this.state === "go" && this.side === side;
    if (!released && !committed) {
      this.stats.violations++;
      world.emit({ type: "director_violation", agent_id: agent.id, director_id: this.id,
        cannot_stop: !canStop(agent.v, Math.max(0, g.stopS - before), agent.profile.reaction ?? 0, stopBrake(agent, this.limits(agent)),
          reactionAccel(agent, this.limits(agent))) });
    }
    if (released || committed || (this.state === "closing" && this.side === side)) {
      this.platoon.set(agent.id, this.platoon.get(agent.id) ?? ++this.order);
      if (released) { this.lastCross = world.time; this.queue0.delete(agent.id); this.batchLength += agent.length + VEHICLE.car.s0; }
      this.stats[`throughput_${side}`]++;
      this.tallyEntry(agent, side, released);
      world.emit({ type: "single_lane_enter", agent_id: agent.id, director_id: this.id, side, order: this.platoon.get(agent.id),
        committed, cannot_stop_at_change: committed ? agent.directorCannotStop ?? null : null,
        commit_reason: committed ? agent.directorCommitReason ?? null : null });
    }
  }

  update() {
    const world = this.world;
    // Crossings of the stop positions, and batch members leaving (tail past their exit line, or gone).
    const fronts = new Map();
    const crossings = [];
    const counts = { A: 0, B: 0 }; // metrics: drivers standing in each held side's queue
    for (const agent of world.agents.values()) {
      if (agent.static) continue;
      const g = this.geometry(agent.route);
      if (!g) continue;
      const front = agent.s + agent.length / 2;
      fronts.set(agent.id, front);
      const before = this.fronts.get(agent.id);
      if (before !== undefined && before < g.stopS && front >= g.stopS && agent.state !== "collided") crossings.push({ agent, g, before });
      if (agent.state !== "collided") this.watch(agent, g, front, counts);
    }
    for (const side of ["A", "B"]) if (this.periods[side]) this.periods[side].queue = Math.max(this.periods[side].queue, counts[side]);
    for (const id of this.seen.keys()) if (!fronts.has(id)) this.seen.delete(id);
    // Crossings of one step in vehicle-ID order (plan: 同時發生的事以車輛 ID 排序).
    for (const { agent, g, before } of crossings.sort((a, b) => byId(a.agent, b.agent))) this.crossed(agent, g, before);
    for (const agent of world.agents.values()) {
      if (agent.static) continue;
      const g = this.geometry(agent.route);
      if (!g) continue;
      const front = fronts.get(agent.id);
      this.release(agent, g, front);
      this.unstick(agent, g, front);
      if (this.platoon.has(agent.id) && agent.s - agent.length / 2 > g.exitS) this.platoon.delete(agent.id);
    }
    this.fronts = fronts;
    for (const id of this.platoon.keys()) if (!world.agents.has(id)) this.platoon.delete(id);
    // Moving vehicles in each side's work segment, by position along the entry line (noPassing).
    this.lines = new Map([["A", []], ["B", []]]);
    for (const agent of world.agents.values()) {
      if (agent.static || agent.state === "collided") continue;
      const g = this.geometry(agent.route);
      if (!g) continue;
      const front = fronts.get(agent.id);
      if (g.stopS - front > this.params.detect_m + 20 || agent.s - agent.length / 2 > g.exitS) continue;
      this.lines.get(g.side).push({ agent, entryS: g.entryS });
    }
    if (this.sides.A.state === "go" && this.sides.B.state === "go") this.stats.simultaneous_go_steps++;
    // R16: an automatic flagger whose obstructions have all left closes the side it has released and retires once the
    // zone is clear (manual directors stay).
    if (this.origin === "auto" && !this.retiring && !this.obstructed()) {
      this.retiring = true;
      if (this.state === "go") this.beginClosing("cleared");
    }
    switch (this.state) {
      case "all_stop":
        if (this.cleared(["A", "B"])) {
          if (this.retiring) { this.retire(); break; }
          const side = this.pick();
          if (side) this.beginGo(side, "placed");
        }
        break;
      case "go": {
        if (!this.demand(OTHER[this.side])) break;
        const reason = this.changeReason();
        if (reason) this.beginClosing(reason);
        break;
      }
      case "closing":
        // A wreck in the zone holds the changeover: the other side is not sent into it (spec §5.4).
        if (this.wreckInZone()) {
          if (!this.holding) world.emit({ type: "director_hold", director_id: this.id, reason: "wreck" });
          this.holding = true;
          break;
        }
        this.holding = false;
        if (!this.cleared([this.side])) break;
        this.beginClear();
        // falls through: with clearance_s 0 the other side goes in the same step
      case "clear":
        if (this.retiring) { this.retire(); break; }
        if (world.time - this.since >= this.params.clearance_s) {
          const side = this.pick();
          if (side) this.beginGo(side, this.reason);
        }
        break;
    }
  }

  // Whether any of the zone's obstructions is still on the road.
  obstructed() {
    for (const id of this.objectIds) if (this.world.agents.has(id)) return true;
    return false;
  }

  // R16: no longer in effect; DirectorControl drops it after this step's update.
  retire() {
    this.retired = true;
    this.state = "retired";
    this.side = null;
    this.flip("A", "stop");
    this.flip("B", "stop");
    this.world.emit({ type: "director_removed", director_id: this.id, reason: "obstruction_cleared" });
  }

  // Test hook (plan R15): the same transitions as a normal change, commit judgement and events included.
  force(state, side = this.side) {
    if (state === "go") this.beginGo(side ?? "A", "forced");
    else if (state === "closing") {
      if (this.state !== "go" || this.side !== side) { this.side = side; }
      this.beginClosing("forced");
    } else if (state === "clear") { this.side = side; this.beginClear(); }
    else if (state === "all_stop") {
      this.serial++;
      this.state = "all_stop";
      this.side = null;
      this.since = this.world.time;
      this.flip("A", "stop");
      this.flip("B", "stop");
      this.judge(["A", "B"]);
    }
  }

  // --- observation and metrics (spec §4.5, §8) ---

  // Metrics at an entry (a front past its stop position): the side's open stop cycle ends with its first released
  // entry (TTI 0-6407-1 Table 21 p.63: queue head arrival to departure), and the driver's delay (R14) is taken: the
  // time from first being seen within detect_m of its stop position to this crossing, less that distance at its
  // desired speed (detect_m / v0 for one seen entering detect_m; one that appears nearer, e.g. at the westbound
  // entry 119 m short of its stop, is charged its own distance [選擇, R14 generalised]).
  tallyEntry(agent, side, released) {
    const t = this.tally, time = this.world.time;
    const period = this.periods[side];
    if (released && period) {
      const hold = time - period.arrival;
      t.holds++; t.holdSum += hold; t.holdMax = Math.max(t.holdMax, hold);
      t.queueSum += period.queue; t.queueMax = Math.max(t.queueMax, period.queue);
      this.periods[side] = null;
    }
    const seen = this.seen.get(agent.id);
    if (seen) {
      t.delays++; t.delaySum += time - seen[0] - seen[1] / Math.max(0.1, agent.profile?.v0 ?? 0);
      this.seen.delete(agent.id);
    }
  }

  // Metrics bookkeeping for one approaching driver this step (read only: nothing here steers anyone). TTI 0-6407-1
  // observed the queue head at the flagger: a stop cycle of a held side opens when a driver of that side that is not
  // committed stands (< 0.5 m/s, the engine's waiting speed, engine.js waitReason) short of its stop position within
  // detect_m — held at the line or in the queue behind it — and closes at the side's first released entry; its
  // queue is the most such drivers standing at once during the cycle (TTI Table 21: vehicles in queue per cycle).
  // [選擇] the 0.5 m/s threshold and "first released entry" as the departure of the queue head.
  watch(agent, g, front, counts) {
    const distance = g.stopS - front;
    if (distance <= 0 || distance > this.params.detect_m) return;
    if (!this.seen.has(agent.id)) this.seen.set(agent.id, [this.world.time, distance]);
    if (this.sides[g.side].state === "go" || !(agent.v < 0.5) || this.committed(agent)) return;
    counts[g.side]++;
    this.periods[g.side] ??= { arrival: this.world.time, queue: 0 };
  }

  laneOf(side) {
    return side === "A" ? this.zone.lane_id : side === "B" ? this.zone.opposite_lane_id : null;
  }

  // observation.directors entry (spec §4.5): the gesture is "go" while a side is released, "stop" while the released
  // side is being closed (facing it), "all_stop" otherwise; per lane "go", "clearing" (the closing side's batch
  // leaving) or "stop".
  observe() {
    const r3 = value => Math.round(value * 1000) / 1000;
    const point = p => p.map(r3);
    const gesture = this.state === "go" ? "go" : this.state === "closing" ? "stop" : "all_stop";
    const states = {};
    for (const side of ["A", "B"]) {
      const lane = this.laneOf(side);
      if (!lane) continue;
      states[lane] = this.sides[side].state === "go" ? "go" : this.state === "closing" && this.side === side ? "clearing" : "stop";
    }
    const stands = this.zone.stands.map(stand => ({ side: stand.side, position_m: point(stand.position_m), yaw_rad: r3(stand.yaw_rad) }));
    return { id: this.id, role: this.role, kind: "segment", position_m: stands[0].position_m, yaw_rad: stands[0].yaw_rad, gesture,
      facing: gesture === "all_stop" ? null : this.laneOf(this.side), states,
      zone_m: [this.zone.entry_m.map(point), this.zone.exit_m.map(point)], stands };
  }

  // metrics().directors[id] (spec §8). Means are 0 before the first cycle (never NaN: lab flattenNumeric drops NaN).
  // A stop cycle still open (its side not yet released) counts as ended at the time of the call (fix round 1: a side
  // held to the end of the run is the longest hold); read only, the cycle itself stays open.
  metrics() {
    const t = { ...this.tally }, mean = (sum, n) => (n ? sum / n : 0);
    for (const side of ["A", "B"]) {
      const period = this.periods[side];
      if (!period) continue;
      const hold = this.world.time - period.arrival;
      t.holds++; t.holdSum += hold; t.holdMax = Math.max(t.holdMax, hold);
      t.queueSum += period.queue; t.queueMax = Math.max(t.queueMax, period.queue);
    }
    return { cycles: this.stats.cycles, hold_mean_s: mean(t.holdSum, t.holds), hold_max_s: t.holdMax,
      queue_mean: mean(t.queueSum, t.holds), queue_max: t.queueMax, platoon_mean: mean(t.platoonSum, t.platoons),
      platoon_max: t.platoonMax, throughput_A: this.stats.throughput_A, throughput_B: this.stats.throughput_B,
      delay_mean_s: mean(t.delaySum, t.delays), violations: this.stats.violations, simultaneous_go_steps: this.stats.simultaneous_go_steps };
  }
}

// --- police at a junction (spec §6; plan R4, R9, R10, R13, R20) ------------------------------------------------

const byKey = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// The approaches of a junction (plan R4): its incoming lanes joined through adjacent_left_id / adjacent_right_id, each
// group keyed by its smallest lane ID. Lanes without links are their own approach. Map<laneId, approachKey>.
export function approachesOf(world, junction) {
  const incoming = new Set(junction.incoming);
  const parent = new Map(junction.incoming.map(id => [id, id]));
  const find = id => { while (parent.get(id) !== id) id = parent.get(id); return id; };
  for (const id of [...incoming].sort(byKey)) {
    const lane = world.lanes.get(id);
    for (const next of [lane?.adjacent_left_id, lane?.adjacent_right_id]) {
      if (!next || !incoming.has(next)) continue;
      const a = find(id), b = find(next);
      if (a !== b) parent.set(a < b ? b : a, a < b ? a : b); // the smaller ID is the root, so the root is the key
    }
  }
  return new Map([...incoming].sort(byKey).map(id => [id, find(id)]));
}

// Through movements of an approach (rules.js turnOf), or all its movements when it has none.
function approachThroughs(world, junction, approaches, key) {
  const all = junction.movementIds.map(id => world.movements.get(id)).filter(m => m && approaches.get(m.incoming_lane_id) === key);
  const through = all.filter(m => turnOf(m) === "through");
  return through.length ? through : all;
}

const crossesLine = (path, line) => {
  for (let k = 1; k < path.length; k++) if (segmentIntersection(path[k - 1], path[k], line[0], line[1])) return true;
  return false;
};

// Police phases (spec §6.1, §6.3; plan R10). A signalized junction with its lamps on: one phase per step of its timing
// (the rules' timing, else the scene's baseTiming), vehicle groups mapped to lanes through stop_line_ids (and the
// incoming lanes of movement_ids), lanes to approaches, walk groups to crosswalks through crossing.signal_group_id;
// max_go_s = step green × max_go_factor within [min_go_s, max_go_cap_s]; change interval = the timing's yellow and
// allRed. Otherwise (no signals, or switched off, R10): approaches in key order, each joining the first phase whose
// through movements none of its own cross in world.conflicts (greedy); each crosswalk joins the first phase none of
// whose through movements crosses its walking line; max_go_s = unsignalized_max_go_s, change interval 3 + 2 s [假設].
export function policePhases(world, junction, params = DIRECTOR_DEFAULTS.police) {
  const approaches = approachesOf(world, junction);
  const p = { ...DIRECTOR_DEFAULTS.police, ...params };
  const timing = junction.signalized && !world.rules.signalsOff(junction)
    ? world.rules.rules.junctions[junction.id]?.timing ?? junction.baseTiming : null;
  const keysOf = lanes => [...new Set(lanes.map(lane => approaches.get(lane)))].sort(byKey);
  if (timing?.steps?.length) {
    const groups = new Map((world.map.signal_groups ?? []).map(group => [group.id, group]));
    const stopLane = new Map((world.map.stop_lines ?? []).map(stop => [stop.id, stop.lane_id]));
    const phases = timing.steps.filter(step => step.green > 0).map(step => {
      const lanes = new Set(), crosswalks = new Set();
      for (const id of step.groups) {
        const group = groups.get(id);
        for (const stop of group?.stop_line_ids ?? []) if (approaches.has(stopLane.get(stop))) lanes.add(stopLane.get(stop));
        for (const movementId of group?.movement_ids ?? []) {
          const lane = world.movements.get(movementId)?.incoming_lane_id;
          if (approaches.has(lane)) lanes.add(lane);
        }
        for (const crosswalk of junction.crosswalks) if (world.crosswalks.get(crosswalk)?.crossing.signal_group_id === id) crosswalks.add(crosswalk);
      }
      const laneList = [...lanes].sort(byKey);
      return { approaches: keysOf(laneList), lanes: laneList, crosswalks: [...crosswalks].sort(byKey),
        max_go_s: Math.min(p.max_go_cap_s, Math.max(p.min_go_s, step.green * p.max_go_factor)) };
    });
    return { phases, yellow_s: Math.max(0, timing.yellow ?? 3), all_red_s: Math.max(0, timing.allRed ?? 2) };
  }
  const keys = [...new Set(approaches.values())].sort(byKey);
  const throughs = new Map(keys.map(key => [key, approachThroughs(world, junction, approaches, key)]));
  const conflict = (a, b) => throughs.get(a).some(m => (world.conflicts.get(m.id) ?? []).some(c => throughs.get(b).some(n => n.id === c.other)));
  const groups = [];
  for (const key of keys) {
    const phase = groups.find(members => members.every(other => !conflict(key, other) && !conflict(other, key)));
    if (phase) phase.push(key); else groups.push([key]);
  }
  const crosswalksOf = groups.map(() => []);
  for (const crosswalk of [...junction.crosswalks].sort(byKey)) {
    const line = world.crosswalks.get(crosswalk)?.line;
    if (!line) continue;
    const k = groups.findIndex(members => members.every(key => throughs.get(key).every(m => !crossesLine(m.path_m, line))));
    if (k >= 0) crosswalksOf[k].push(crosswalk);
  }
  const phases = groups.map((members, k) => ({ approaches: members,
    lanes: [...approaches].filter(([, key]) => members.includes(key)).map(([lane]) => lane).sort(byKey),
    crosswalks: crosswalksOf[k], max_go_s: p.unsignalized_max_go_s }));
  return { phases, yellow_s: p.unsignalized_yellow_s, all_red_s: p.unsignalized_all_red_s };
}

// The officer's default stand (spec §4.3, plan R13): on a 0.25 m grid around the junction centre, nearest first (ties
// by angle from +x, then by x, then y), the first point at least STAND_CLEAR_M from every movement path of the
// junction, searched out to the nearest stop line; failing that, the corner of the paths' bounding box farthest from
// them. Faces the centre. Drawing only.
const STAND_CLEAR_M = VEHICLE.heavy_vehicle.width / 2 + 0.5; // 0.5 m [假設]; the widest vehicle type [選擇]
const STAND_GRID_M = 0.25; // [選擇] plan R13
function distanceToPolyline(x, y, path) {
  let best = Infinity;
  for (let k = 1; k < path.length; k++) {
    const [ax, ay] = path[k - 1], [bx, by] = path[k];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  }
  return best;
}
export function policeStand(world, junction) {
  const paths = junction.movementIds.map(id => world.movements.get(id)?.path_m).filter(path => path?.length >= 2);
  const [cx, cy, cz = 0] = junction.center;
  const clearance = (x, y) => paths.reduce((min, path) => Math.min(min, distanceToPolyline(x, y, path)), Infinity);
  const incoming = new Set(junction.incoming);
  let radius = Infinity;
  for (const stop of world.map.stop_lines ?? []) {
    if (!incoming.has(stop.lane_id) || !(stop.line_m?.length >= 2)) continue;
    const a = stop.line_m[0], b = stop.line_m.at(-1);
    radius = Math.min(radius, Math.hypot((a[0] + b[0]) / 2 - cx, (a[1] + b[1]) / 2 - cy));
  }
  if (!Number.isFinite(radius)) radius = paths.flat().reduce((max, q) => Math.max(max, Math.hypot(q[0] - cx, q[1] - cy)), 0);
  const n = Math.ceil(radius / STAND_GRID_M);
  const points = [];
  for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
    const r = Math.hypot(i, j) * STAND_GRID_M;
    if (r <= radius) points.push([r, Math.atan2(j, i), i, j]);
  }
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3]);
  const face = (x, y) => ({ position_m: [x, y, cz], yaw_rad: x === cx && y === cy ? 0 : Math.atan2(cy - y, cx - x) });
  for (const [, , i, j] of points) {
    const x = cx + i * STAND_GRID_M, y = cy + j * STAND_GRID_M;
    if (clearance(x, y) >= STAND_CLEAR_M) return face(x, y);
  }
  const xs = paths.flat().map(q => q[0]), ys = paths.flat().map(q => q[1]);
  const corners = [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)], [Math.min(...xs), Math.max(...ys)]];
  let best = corners[0], bestClear = -Infinity;
  for (const [x, y] of corners) { const c = clearance(x, y); if (c > bestClear) { best = [x, y]; bestClear = c; } }
  return face(best[0], best[1]);
}

// Lamp vocabulary of a police state (spec §6.2): go → green, stop → red, clearing → yellow.
const POLICE_STATE = { green: "go", red: "stop", yellow: "clearing" };
// Police demand reaches DIRECTOR_DEFAULTS.police.detect_m upstream of a stop line. Pedestrian states that count as
// demand at a crosswalk (waiting) and as occupying it (walking, R9).
const WAITING_PERSON = "waiting", WALKING_PERSON = "walking";

export class PoliceControl {
  constructor(world, id, spec, origin, junction) {
    this.world = world;
    this.id = id;
    this.spec = spec;
    this.origin = origin;
    this.role = "police";
    this.kind = "junction";
    this.junction = junction;
    this.params = { ...DIRECTOR_DEFAULTS.police, ...(spec.params ?? {}) };
    this.placedTick = world.tick;
    const stand = policeStand(world, junction);
    this.position_m = Array.isArray(spec.position_m) ? spec.position_m : stand.position_m;
    this.yaw_rad = Number.isFinite(spec.yaw_rad) ? spec.yaw_rad : stand.yaw_rad;
    this.stats = { cycles: 0, violations: 0, simultaneous_go_steps: 0 };
    // metrics() bookkeeping (read only: nothing here steers anyone): closed go phases, and per driver the time and
    // distance when first seen within detect_m of a directed stop line, closed at its crossing (delay, as the flagger's).
    this.tally = { goSum: 0, gos: 0, goMax: 0, delaySum: 0, delays: 0 };
    this.seen = new Map();
    this.fronts = new Map(); // agent id -> front at the previous update (stop-line crossings, for the gap)
    // R20: placed in changeover, serial 1; the first release picks the first phase with demand from phase 0.
    this.serial = 1;
    this.mode = "clearing";
    this.phase = 0;
    this.next = null;
    this.reason = "placed";
    this.since = this.goSince = this.lastCross = world.time;
    this.endedAtTick = world.tick;
    this.signature = null;
    this.controls = new Map(); // state key -> Control { state, previous, since, source: "police", serial }
    this.rebuild();
  }

  // Phases from the current rules (only here, from sync(): update() derives nothing). A change of the derived phases
  // restarts from changeover (Review Focus 4): the old phase index is not carried over.
  rebuild() {
    const derived = policePhases(this.world, this.junction, this.params);
    const signature = JSON.stringify(derived);
    if (signature === this.signature) return false;
    const first = this.signature === null;
    const was = lane => this.controls.get(this.laneKey?.get(lane))?.state ?? "red";
    const wasWalk = crosswalk => this.controls.get(`crosswalk:${crosswalk}`)?.state ?? "red";
    const before = first ? null : { lanes: new Map([...this.laneKey.keys()].map(lane => [lane, was(lane)])),
      crosswalks: new Map(this.crosswalkSet ? [...this.crosswalkSet].map(cw => [cw, wasWalk(cw)]) : []) };
    this.signature = signature;
    this.phases = derived.phases;
    this.yellow_s = derived.yellow_s;
    this.all_red_s = derived.all_red_s;
    const world = this.world;
    const approaches = approachesOf(world, this.junction);
    // One state object per approach, or per lane group of an approach where the phases split its lanes (a protected
    // left step serving only the bay): lanes share a key when they are in the same phases.
    const membership = lane => this.phases.map((phase, k) => (phase.lanes.includes(lane) ? k : "")).join(",");
    const split = new Map();
    for (const [lane, key] of approaches) {
      if (!this.phases.some(phase => phase.lanes.includes(lane))) continue;
      (split.get(key) ?? split.set(key, new Set()).get(key)).add(membership(lane));
    }
    this.laneKey = new Map();
    for (const [lane, key] of approaches) {
      if (!split.has(key)) continue; // a lane in no phase keeps the lamp (controlFor returns null)
      this.laneKey.set(lane, split.get(key).size > 1 ? `${key}#${membership(lane)}` : key);
    }
    this.crosswalkSet = new Set(this.phases.flatMap(phase => phase.crosswalks));
    this.phaseLanes = this.phases.map(phase => new Set(phase.lanes));
    this.phaseKeys = this.phases.map(phase => new Set(phase.lanes.map(lane => this.laneKey.get(lane))
      .concat(phase.crosswalks.map(cw => `crosswalk:${cw}`))));
    this.demand = this.phases.map(() => false);
    // R9: per phase, the movements that conflict with one of its movements (not its own), and the crosswalks its
    // movements cross (by the crosswalk's polygon, as the engine's route crossings, or its walking line).
    const movementsOf = this.phases.map(phase => this.junction.movementIds.filter(id => phase.lanes.includes(world.movements.get(id)?.incoming_lane_id)));
    this.conflicting = movementsOf.map(own => {
      const mine = new Set(own), out = new Set();
      for (const id of own) for (const c of world.conflicts.get(id) ?? []) if (!mine.has(c.other)) out.add(c.other);
      return [...out].sort(byKey);
    });
    this.crossed = movementsOf.map(own => this.junction.crosswalks.filter(cw => {
      const walk = world.crosswalks.get(cw);
      return own.some(id => {
        const path = world.movements.get(id)?.path_m;
        if (!(path?.length >= 2) || !walk) return false;
        return crossesLine(path, walk.line) || (walk.crossing.polygon_m?.length >= 3 && polylineHitsPolygon(path, walk.crossing.polygon_m));
      });
    }).sort(byKey));
    // The state objects: lanes and crosswalks green (or yellow) before become yellow (changeover), the rest red. A key
    // shared by several lanes is yellow when any of them was green.
    const time = world.time;
    const controls = new Map();
    const put = (key, prior) => {
      const state = prior === "green" || prior === "yellow" ? "yellow" : "red";
      if (controls.get(key)?.state === "yellow") return;
      controls.set(key, { state, previous: prior, since: time, source: "police", serial: 0 });
    };
    // At placement the state before is what the driver or walker was following (spec §6.1, R20: the officer starts
    // in changeover). With usable lamps (a signalized junction, lamps on, states read): the lamp; green or yellow
    // becomes yellow, so a driver that cannot stop any more is judged as at any change; red stays red. Without them
    // (lamps off, none, or not read yet while the world is built: settled in update()), controller ruling (fix round
    // 1): approaches with priority (no stop or yield sign) start clearing and sign-controlled ones start stopped; with
    // no approach having priority (all-way stop or no signs), or priority approaches whose through movements cross
    // (no right of way between them [選擇]), all start stopped; crosswalks without a lamp start stopped.
    const lampsUsable = this.junction.signalized && !world.rules.signalsOff(this.junction) &&
      this.junction.vehicleGroups.some(group => world.signals[group] && world.signalState[group] !== undefined);
    const lampPrior = group => {
      const state = group === undefined ? undefined : world.signalState[group];
      return state === "green" || state === "yellow" ? state : "red";
    };
    const signPrior = this.signPriority(approaches);
    const stopGroup = new Map();
    for (const stop of world.map.stop_lines ?? []) if (world.groupsByStop?.get(stop.id) !== undefined) stopGroup.set(stop.lane_id, world.groupsByStop.get(stop.id));
    for (const [lane, key] of this.laneKey) put(key, before ? before.lanes.get(lane) ?? "red"
      : lampsUsable ? lampPrior(stopGroup.get(lane)) : signPrior.has(approaches.get(lane)) ? "green" : "red");
    for (const cw of this.crosswalkSet) put(`crosswalk:${cw}`, before ? before.crosswalks.get(cw) ?? "red"
      : lampsUsable ? lampPrior(world.crosswalks.get(cw)?.crossing.signal_group_id ?? undefined) : "red");
    this.lampsPending = first && this.junction.vehicleGroups.some(group => world.signals[group] && world.signalState[group] === undefined);
    this.controls = controls;
    if (!first) {
      this.endGo();
      this.serial++;
      this.mode = "clearing";
      this.next = null;
      this.reason = "placed";
      this.since = time;
      this.endedAtTick = world.tick;
    }
    this.yellowFrom = new Set([...controls].filter(([, control]) => control.state === "yellow").map(([key]) => key));
    for (const control of controls.values()) Object.freeze(Object.assign(control, { serial: this.serial }));
    return true;
  }

  // Approach keys with priority at placement without usable lamps (see rebuild): the approaches none of whose lanes
  // carries a stop or yield sign, when another approach carries one and no two of them have crossing through
  // movements (world.conflicts); otherwise none.
  signPriority(approaches) {
    const world = this.world;
    const signs = world.rules.junctionRule(this.junction)?.signs ?? {};
    const controlled = new Set([...approaches].filter(([lane]) => signs[lane] === "stop" || signs[lane] === "yield").map(([, key]) => key));
    const keys = [...new Set(approaches.values())].filter(key => !controlled.has(key)).sort(byKey);
    if (!controlled.size || !keys.length) return new Set();
    const throughs = new Map(keys.map(key => [key, approachThroughs(world, this.junction, approaches, key)]));
    for (const a of keys) for (const b of keys) {
      if (a !== b && throughs.get(a).some(m => (world.conflicts.get(m.id) ?? []).some(c => throughs.get(b).some(n => n.id === c.other)))) return new Set();
    }
    return new Set(keys);
  }

  // Each state object follows the mode: in go, the phase's lanes and crosswalks green, the rest red; in changeover,
  // those green when it began yellow for yellow_s, then all red. A new object only when its state or the serial
  // changes (previous and since move only with the state: plan R8).
  setStates() {
    const time = this.world.time;
    const inYellow = this.mode === "clearing" && time - this.since < this.yellow_s;
    for (const [key, control] of this.controls) {
      const state = this.mode === "go" ? (this.phaseKeys[this.phase].has(key) ? "green" : "red")
        : inYellow && this.yellowFrom.has(key) ? "yellow" : "red";
      if (state === control.state && control.serial === this.serial) continue;
      this.controls.set(key, Object.freeze(state === control.state
        ? { ...control, serial: this.serial }
        : { state, previous: control.state, since: time, source: "police", serial: this.serial }));
    }
  }

  // Placed while the world was being built (no lamp states yet): the placement states are taken from the lamps now
  // (from update() and the force() test hook only).
  settleLamps() {
    if (!this.junction.vehicleGroups.some(group => this.world.signalState[group] !== undefined)) return;
    this.signature = null;
    this.rebuild();
  }

  // Whether this officer directs the lane (it is in one of its phases); a lane of the junction in no phase keeps its lamp.
  directs(laneId) {
    return this.laneKey.has(laneId);
  }

  // A read: never rebuilds (the placement states settle from the lamps in update()).
  controlFor(laneId, crosswalkId) {
    if (crosswalkId) return this.controls.get(`crosswalk:${crosswalkId}`) ?? null;
    const key = this.laneKey.get(laneId);
    return key === undefined ? null : this.controls.get(key) ?? null;
  }

  // Demand per phase (spec §6.3): a driver short of a stop line of one of its lanes within detect_m, or a pedestrian
  // waiting at one of its crosswalks; and whether a front crossed a stop line of the phase in go this step (the gap).
  scan() {
    const world = this.world;
    this.demand.fill(false);
    let crossed = false;
    const detect = this.params.detect_m;
    for (const agent of world.agents.values()) {
      if (agent.static || agent.state === "collided") continue;
      const front = agent.s + agent.length / 2;
      const before = this.fronts.get(agent.id);
      this.fronts.set(agent.id, front);
      for (const stop of agent.route.stops) {
        if (!this.laneKey.has(stop.lane)) continue;
        if (front < stop.s && stop.s - front <= detect) {
          for (let k = 0; k < this.phases.length; k++) if (this.phaseLanes[k].has(stop.lane)) this.demand[k] = true;
          if (!this.seen.has(agent.id)) this.seen.set(agent.id, [world.time, stop.s - front]);
        } else if (before !== undefined && before < stop.s && front >= stop.s) {
          if (this.mode === "go" && this.phaseLanes[this.phase].has(stop.lane)) crossed = true;
          const seen = this.seen.get(agent.id);
          if (seen) {
            this.tally.delays++; this.tally.delaySum += world.time - seen[0] - seen[1] / Math.max(0.1, agent.profile?.v0 ?? 0);
            this.seen.delete(agent.id);
          }
        }
      }
    }
    if (world.tick % OBSTRUCTION_CHECK_TICKS === 0) {
      for (const id of this.fronts.keys()) if (!world.agents.has(id)) this.fronts.delete(id);
      for (const id of this.seen.keys()) if (!world.agents.has(id)) this.seen.delete(id);
    }
    for (let k = 0; k < this.phases.length; k++) {
      if (this.demand[k]) continue;
      for (const cw of this.phases[k].crosswalks) {
        for (const person of world.crosswalkIndex.get(cw) ?? []) if (person.state === WAITING_PERSON) { this.demand[k] = true; break; }
        if (this.demand[k]) break;
      }
    }
    return crossed;
  }

  // R9: once the change interval is over, phase k is released only when no vehicle body is on a movement conflicting
  // with one of its movements and no pedestrian is walking on a crosswalk its movements cross. [derived]
  clearFor(k) {
    const world = this.world;
    for (const id of this.conflicting[k]) {
      for (const agent of world.movementIndex.get(id) ?? []) {
        const piece = agent.route.movementPieces.find(item => item.id === id);
        if (piece && agent.s + agent.length / 2 > piece.s0 && agent.s - agent.length / 2 < piece.s1) return false;
      }
    }
    for (const cw of this.crossed[k]) for (const person of world.crosswalkIndex.get(cw) ?? []) if (person.state === WALKING_PERSON) return false;
    return true;
  }

  // The next phase in cyclic order after `from` with demand (spec §6.3), or null.
  nextWithDemand(from) {
    const n = this.phases.length;
    for (let step = 1; step <= n; step++) { const k = (from + step) % n; if (this.demand[k]) return k; }
    return null;
  }

  beginGo(k, reason) {
    const world = this.world;
    this.mode = "go";
    this.phase = k;
    this.next = null;
    this.goSince = this.lastCross = world.time;
    this.stats.cycles++;
    this.setStates();
    world.emit({ type: "police_phase", director_id: this.id, junction_id: this.junction.id, phase: k,
      approaches: this.phases[k].approaches, reason, ended_at_tick: this.endedAtTick });
  }

  // A go phase ends (changeover, force, or a rules change): its length for go_mean_s / go_max_s.
  endGo() {
    if (this.mode !== "go") return;
    const length = this.world.time - this.goSince;
    this.tally.gos++; this.tally.goSum += length; this.tally.goMax = Math.max(this.tally.goMax, length);
  }

  beginClearing(reason, next) {
    this.endGo();
    this.serial++;
    this.mode = "clearing";
    this.reason = reason;
    this.next = next;
    this.since = this.world.time;
    this.endedAtTick = this.world.tick;
    this.yellowFrom = this.phaseKeys[this.phase];
    this.setStates();
  }

  // Changeover from go (spec §6.3), considered only while another phase has demand.
  changeReason() {
    const p = this.params;
    const elapsed = this.world.time - this.goSince;
    const max = this.phases[this.phase].max_go_s;
    if (elapsed >= max) return "max";
    if (elapsed < p.min_go_s) return null;
    if (!this.demand[this.phase]) return "empty";
    if (this.world.time - this.lastCross >= p.gap_s) return "gap";
    return null;
  }

  update() {
    if (this.lampsPending) this.settleLamps();
    if (!this.phases.length) return;
    const world = this.world;
    const crossed = this.scan();
    if (this.mode === "go") {
      if (crossed) this.lastCross = world.time;
      // Gate B, structurally 0: a step counts when a green lane outside the phase in go is the incoming lane of a
      // movement conflicting with one of the phase's movements (conflicting[k]).
      if (this.conflictingGreen()) this.stats.simultaneous_go_steps++;
      const next = this.nextWithDemand(this.phase);
      if (next === null || next === this.phase) return;
      const reason = this.changeReason();
      if (reason) this.beginClearing(reason, next);
      return;
    }
    const elapsed = world.time - this.since;
    if (elapsed < this.yellow_s + this.all_red_s) {
      if (elapsed >= this.yellow_s) this.setStates();
      return;
    }
    this.setStates();
    // After placement or a rebuild the first release takes the first phase with demand from phase 0, else phase 0.
    const k = this.next ?? this.nextWithDemand(this.phases.length - 1) ?? 0;
    if (this.clearFor(k)) this.beginGo(k, this.reason);
  }

  conflictingGreen() {
    const own = this.phaseKeys[this.phase];
    for (const id of this.conflicting[this.phase]) {
      const key = this.laneKey.get(this.world.movements.get(id)?.incoming_lane_id);
      if (key !== undefined && !own.has(key) && this.controls.get(key)?.state === "green") return true;
    }
    return false;
  }

  // Test hook (plan R15): phase k goes now; counts as a change (serial + 1, R20).
  force(k) {
    if (this.lampsPending) this.settleLamps();
    this.endGo();
    this.serial++;
    this.endedAtTick = this.world.tick;
    this.beginGo(k, "forced");
  }

  // A front crossed a stop line of one of the officer's lanes (engine.js integrate(); plan R11): a director_violation
  // when that approach is not released (its state is not green) and the driver is not committed: it still perceives
  // go (within its reaction time of the change, R8), or it was judged unable to stop when it perceived the stop
  // (DirectorControl.policeStop). Not a red_light_violation, and not in stats.violations (the red-lamp count).
  // `before` is the front at the start of the step. The event carries judged_can_stop, that judgement (null if none).
  noteCrossing(agent, stop, before = agent.s + agent.length / 2) {
    const control = this.controlFor(stop.lane, null);
    if (!control || control.state === "green") return;
    if (perceived(control, agent, this.world.time) === "green") return;          // still acting on go (R8)
    const judged = agent.yellow?.get(`${stop.id}:${control.serial}`);
    if (judged === false) return; // committed
    const world = this.world;
    // A route lists a stop line once per path piece it meets (the lane's end and the movement's start, at the same s):
    // one crossing per driver and stop line in a step.
    if (this.crossTick !== world.tick) { this.crossTick = world.tick; this.crossings = new Set(); }
    const once = `${agent.id}|${stop.id}`;
    if (this.crossings.has(once)) return;
    this.crossings.add(once);
    const limits = world.physics ? world.driverLimits(agent) : null;
    this.stats.violations++;
    world.emit({ type: "director_violation", agent_id: agent.id, director_id: this.id,
      cannot_stop: !canStop(agent.v, Math.max(0, stop.s - before), agent.profile?.reaction ?? 0, stopBrake(agent, limits), reactionAccel(agent, limits)),
      judged_can_stop: judged ?? null });
  }

  // observation.directors entry (spec §4.5): states by lane and crosswalk ("go", "stop", "clearing"); the gesture is
  // "go" (facing the phase's first approach) in go and "all_stop" in changeover (Task 6 ruling: §6.1 changeover).
  observe() {
    const r3 = value => Math.round(value * 1000) / 1000;
    const states = {};
    for (const lane of [...this.laneKey.keys()].sort(byKey)) states[lane] = POLICE_STATE[this.controls.get(this.laneKey.get(lane)).state];
    for (const cw of [...this.crosswalkSet].sort(byKey)) states[cw] = POLICE_STATE[this.controls.get(`crosswalk:${cw}`).state];
    return { id: this.id, role: this.role, kind: "junction", junction_id: this.junction.id, position_m: this.position_m.map(r3),
      yaw_rad: r3(this.yaw_rad), gesture: this.mode === "go" ? "go" : "all_stop",
      facing: this.mode === "go" ? this.phases[this.phase].approaches[0] ?? null : null, phase: this.phase, mode: this.mode, states };
  }

  // metrics().directors[id] (spec §8): go phases (a go still under way counts as ended at the time of the call; read
  // only), director violations, steps with a conflicting green (Gate B, 0) and the mean delay of drivers through a
  // directed stop line (time from first seen within detect_m to the crossing, less that distance at the driver's
  // desired speed). Means are 0 before the first sample (never NaN: lab flattenNumeric drops NaN).
  metrics() {
    const t = this.tally, mean = (sum, n) => (n ? sum / n : 0);
    let { goSum, gos, goMax } = t;
    if (this.mode === "go") { const open = this.world.time - this.goSince; goSum += open; gos++; goMax = Math.max(goMax, open); }
    return { cycles: this.stats.cycles, go_mean_s: mean(goSum, gos), go_max_s: goMax, violations: this.stats.violations,
      simultaneous_go_steps: this.stats.simultaneous_go_steps, delay_mean_s: mean(t.delaySum, t.delays) };
  }
}

// All directors of one world: the automatic flaggers (world.autoDirectors, derived when the world is built and
// never written to the rules) and the entries of rules.directors.
export class DirectorControl {
  constructor(world) {
    this.world = world;
    this.obstructionVersion = 0;
    this.signature = obstructionSignature(world);
    this.directors = new Map(); // id -> SegmentControl | PoliceControl, active only
    this.segments = [];
    this.listing = [];
    this.resolved = new Map(); // user id -> { key, zone }: geometry is resolved when an entry first appears or changes
    this.retired = new Map(); // id -> control: automatic flaggers retired (R16); kept for metrics, never rebuilt
    this.pending = []; // director_placed / director_removed from rules edits, emitted at the next update()
    world.autoDirectors = world.settings.trafficControl === "flagger" ? autoDirectorSpecs(world) : {};
    this.sync();
  }

  // Rules changed (rules.directors edited, or replaced). A director whose resolved entry is unchanged keeps its state;
  // a new or changed one starts at all_stop. Overlap is judged first against directors already active, then
  // automatic before user entries, then by ID (plan R17).
  sync() {
    const world = this.world;
    const rules = world.rules?.rules?.directors ?? {};
    const auto = world.autoDirectors ?? {};
    const candidates = [];
    const listing = [];
    for (const id of Object.keys(auto).sort()) {
      if (rules[id] && !rules[id].suppressed) continue; // a user entry under this ID replaces it
      const entry = { id, origin: "auto", spec: auto[id], zone: auto[id].zone, key: id };
      if (this.retired.has(id)) listing.push({ ...entry, status: "retired", reason: "obstruction_cleared" });
      else if (rules[id]?.suppressed) listing.push({ ...entry, status: "suppressed", reason: null });
      else candidates.push(entry);
    }
    const seen = new Set();
    for (const id of Object.keys(rules).sort()) {
      const spec = rules[id];
      if (!spec || spec.suppressed) continue;
      seen.add(id);
      const key = JSON.stringify(spec);
      let zone = null;
      if (spec.kind === "segment") {
        let cached = this.resolved.get(id);
        if (!cached || cached.key !== key) this.resolved.set(id, cached = { key, zone: resolvePlacement(world, spec) });
        zone = cached.zone;
      }
      candidates.push({ id, origin: "user", spec, zone, key });
    }
    for (const id of [...this.resolved.keys()]) if (!seen.has(id)) this.resolved.delete(id);
    const rank = entry => (this.directors.get(entry.id)?.key === entry.key ? 0 : entry.origin === "auto" ? 1 : 2);
    candidates.sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const accepted = [];
    const next = new Map();
    const policed = new Set(); // junction ids with an officer
    for (const entry of candidates) {
      if (entry.spec.kind === "junction") {
        // Police at a junction (spec §6): only the police role directs a junction, one officer per junction.
        const junction = world.rules.junctions.find(item => item.id === entry.spec.junction_id);
        // Not released (Task 12 ruling): rejected unless the world was built with allowPolice (engine.js constructor).
        const reason = !world.allowPolice ? "police_disabled" : entry.spec.role !== "police" ? "role" : !junction ? "no_junction"
          : policed.has(junction.id) ? "overlap" : null;
        if (reason) { listing.push({ ...entry, status: "rejected", reason }); continue; }
        policed.add(junction.id);
        listing.push({ ...entry, status: "active", reason: null });
        const existing = this.directors.get(entry.id);
        let control = existing?.key === entry.key ? existing : null;
        if (control) control.rebuild(); // Review Focus 4: the phases follow the current rules (timing, lamps off)
        else control = new PoliceControl(world, entry.id, entry.spec, entry.origin, junction);
        control.key = entry.key;
        next.set(entry.id, control);
        continue;
      }
      if (entry.spec.kind !== "segment") { listing.push({ ...entry, status: "rejected", reason: "unsupported" }); continue; }
      // Police is not released on a segment either (Task 12 ruling; G19 final review): only with allowPolice.
      if (entry.spec.role === "police" && !world.allowPolice) { listing.push({ ...entry, status: "rejected", reason: "police_disabled" }); continue; }
      if (entry.zone.rejected) { listing.push({ ...entry, status: "rejected", reason: entry.zone.rejected }); continue; }
      if (accepted.some(other => zonesOverlap(entry.zone, other.zone) || zonesOverlap(other.zone, entry.zone))) {
        listing.push({ ...entry, status: "rejected", reason: "overlap" });
        continue;
      }
      accepted.push(entry);
      listing.push({ ...entry, status: "active", reason: null });
      const existing = this.directors.get(entry.id);
      const control = existing?.key === entry.key ? existing : new SegmentControl(world, entry.id, entry.spec, entry.zone, entry.origin);
      control.key = entry.key;
      next.set(entry.id, control);
    }
    // Mid-run placements and removals (spec §8): rules.apply() runs between steps, with no event list of its own, so
    // they wait for the next update(). Directors of the scene as built (tick 0) are not announced.
    if (world.tick > 0) {
      const events = [];
      for (const [id, control] of this.directors) {
        if (next.get(id) === control) continue;
        const spec = rules[id];
        const reason = next.has(id) ? "replaced" : spec?.suppressed ? "suppressed" : !spec && control.origin === "user" ? "deleted"
          : !spec && !auto[id] ? "deleted" : "rejected";
        events.push({ id, order: 0, event: { type: "director_removed", director_id: id, reason } });
      }
      for (const [id, control] of next) {
        if (this.directors.get(id) === control) continue;
        events.push({ id, order: 1, event: { type: "director_placed", director_id: id, role: control.role,
          kind: control instanceof PoliceControl ? "junction" : "segment",
          placed_tick: control.placedTick } });
      }
      events.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.order - b.order));
      for (const item of events) this.pending.push(item.event);
    }
    this.directors = new Map([...next].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    this.segments = [...this.directors.values()].filter(control => control instanceof SegmentControl);
    this.police = [...this.directors.values()].filter(control => control instanceof PoliceControl);
    this.policeByLane = new Map();
    this.policeByCrosswalk = new Map();
    this.policeByJunction = new Map();
    for (const control of this.police) {
      this.policeByJunction.set(control.junction.id, control);
      for (const lane of control.junction.incoming) this.policeByLane.set(lane, control);
      for (const crosswalk of control.junction.crosswalks) this.policeByCrosswalk.set(crosswalk, control);
    }
    this.listing = listing.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  // R16: drop automatic flaggers that retired during this step's update.
  dropRetired() {
    for (const [id, control] of this.directors) {
      if (!control.retired) continue;
      this.directors.delete(id);
      this.retired.set(id, control);
      const entry = this.listing.find(item => item.id === id);
      if (entry) Object.assign(entry, { status: "retired", reason: "obstruction_cleared" });
    }
    this.segments = this.segments.filter(control => !control.retired);
  }

  // Once per step, after recordHistory() and before resolveDeadlocks() (plan P11), in director ID order.
  update() {
    const world = this.world;
    if (world.tick % OBSTRUCTION_CHECK_TICKS === 0) {
      const signature = obstructionSignature(world);
      if (signature !== this.signature) { this.signature = signature; this.obstructionVersion++; }
    }
    if (this.pending.length) {
      for (const event of this.pending) world.emit(event);
      this.pending = [];
    }
    let retired = false;
    for (const control of this.directors.values()) { // one pass in director ID order (plan: 依指揮者 ID 排序更新)
      control.update();
      retired ||= !!control.retired;
    }
    if (retired) this.dropRetired();
  }

  // Effective control at a stop line, movement or crosswalk (plan R3): police first, else the lamp of `group`,
  // else null (no lamp: each read point keeps its own default).
  controlFor(group, laneId = null, crosswalkId = null) {
    if (this.police.length) {
      const officer = laneId ? this.policeByLane.get(laneId) : crosswalkId ? this.policeByCrosswalk.get(crosswalkId) : null;
      const control = officer?.controlFor(laneId, crosswalkId);
      if (control) return control;
    }
    const state = this.world.signalState[group];
    return state === undefined ? null : SIGNAL_CONTROL(state);
  }

  policeFor(laneId) {
    return this.policeByLane.get(laneId) ?? null;
  }

  // The engine's police branch of the signal loop (spec §6.2, §7; plan R2 ⑦): a stop line (or a virtual one) on a lane
  // an officer directs. It replaces the lamp, the map's STOP control, the toolbar's signs and turn on red there.
  //  - go (green, as perceived after the driver's reaction time, R8): no constraint;
  //  - stop (red): held at the line, whatever p.ignoresRed (that applies to lamps only, §7);
  //  - clearing (yellow): held unless it cannot stop.
  // The stop judgement (Task 7 fix round 1, ruling I1) is made once per stop line and change serial
  // (`${stop.id}:${serial}` in agent.yellow; the lamp's entries are keyed by stop.id alone), at the first step the
  // driver perceives the officer's non-go, on its state then: canStop(v, d, 0, stopBrake), 1.3 × comfortable within
  // the friction limit, no aggressive 0.9 factor (§5.6). Its reaction time is spent by then: until it perceives the
  // change it acts on go (R8), and a crossing in that time is committed (noteCrossing). The flagger's judge() decides
  // at the change itself, reaction distance included (recorded, not changed: the T1 fixture stays).
  // No driver is held with its front over the line (fix round 1, minor 2): it is in the junction, where the changeover
  // waits for it (R9 clearFor), and its crossing is already recorded (noteCrossing); held 0–0.5 m past the line, its
  // body on the movement would hold the next release (J1 aggressive seed 5, north-129; seed 2, north-203).
  // No `by` on the constraint (spec §7: no deadlock breaking past an officer).
  policeStop(agent, stop, distance, constraints, limits) {
    const control = this.policeByLane.get(stop.lane)?.controlFor(stop.lane, null);
    if (!control) return;
    if (stop.movement && agent.redTurn === stop.movement) agent.redTurn = null; // no turn on red under an officer
    const state = perceived(control, agent, this.world.time);
    if (state === "green" || distance < 0) return;
    const key = `${stop.id}:${control.serial}`;
    if (!agent.yellow.has(key)) agent.yellow.set(key, canStop(agent.v, distance, 0, stopBrake(agent, limits)));
    if (state === "red" || agent.yellow.get(key)) constraints.push({ gap: distance - STOP_GAP_M, speed: 0, reason: "police" });
  }

  policeAt(junctionId) {
    return this.policeByJunction.has(junctionId);
  }

  // Task 11 ruling (police circular wait): a driver held by an officer — standing (< 0.3 m/s) with its front short of
  // its next stop line on a directed lane, and that approach's state red — cannot go before the officer releases it,
  // and the officer releases it only once the box is clear (R9 clearFor). A vehicle in the box that waits for it
  // waits for ever. engine.js decide() and mustYield() do not take such a driver as a yield target (cf. "a vehicle
  // physically held by us cannot go first"). Without police it is never true, so worlds without officers are unchanged.
  heldByOfficer(agent) {
    if (!this.policeByLane.size || !agent?.route || agent.static || !(agent.v < 0.3)) return false;
    const front = agent.s + agent.length / 2;
    for (const stop of agent.route.stops) {
      if (stop.s < front) continue;
      const officer = stop.lane ? this.policeByLane.get(stop.lane) : null;
      return !!officer && officer.controlFor(stop.lane, null)?.state === "red";
    }
    return false;
  }

  // Stop constraints from directors for one driver this step.
  constrain(agent, front, constraints, limits) {
    for (const control of this.segments) control.constrain(agent, front, constraints, limits);
  }

  // Whether a director holds this driver from starting to borrow the oncoming lane (or to filter).
  holdsPass(agent, blocking = null) {
    for (const control of this.segments) if (control.holdsPass(agent, blocking)) return true;
    return false;
  }

  // The engine's moving-away pass exemption applies (engine.js passOption; fix round 4 ruling): a driver in a director
  // zone or its approach. Without director segments it is never true, so worlds without directors are unchanged.
  movingAway(agent) {
    for (const control of this.segments) if (control.inApproach(agent)) return true;
    return false;
  }

  wedged(agent) {
    for (const control of this.segments) if (control.wedged(agent)) return true;
    return false;
  }

  get(id) {
    return this.directors.get(id) ?? null;
  }

  // observation.directors and metrics().directors appear only when there is a director.
  observe() {
    if (!this.directors.size) return null;
    return [...this.directors.values()].map(control => control.observe());
  }

  // Retired automatic flaggers keep their metrics (they directed part of the run).
  // Entries sync() rejected (G19 final review): listed in metrics() so a run with a rejected director (police not
  // released, an invalid zone) does not pass for one with it. Empty without rejections.
  rejected() {
    return this.listing.filter(entry => entry.status === "rejected")
      .map(entry => ({ id: entry.id, role: entry.spec.role ?? "flagger", kind: entry.spec.kind ?? "segment", reason: entry.reason }));
  }

  metrics() {
    if (!this.directors.size && !this.retired.size) return null;
    const all = [...this.directors.values(), ...this.retired.values()].sort(byId);
    return Object.fromEntries(all.map(control => [control.id, control.metrics()]));
  }

  describe() {
    const world = this.world;
    const directors = this.listing.map(entry => {
      const { spec, zone } = entry;
      const row = { id: entry.id, role: spec.role ?? "flagger", kind: spec.kind ?? "segment", origin: entry.origin,
        status: entry.status, reason: entry.reason };
      if (row.kind === "segment" && zone && !zone.rejected) Object.assign(row, structuredClone(zone));
      if (row.kind === "junction") Object.assign(row, { junction_id: spec.junction_id ?? null, position_m: spec.position_m ?? null,
        yaw_rad: spec.yaw_rad ?? null });
      const control = this.directors.get(entry.id);
      if (control instanceof PoliceControl) Object.assign(row, { position_m: control.position_m, yaw_rad: control.yaw_rad, state: control.mode,
        phase: control.phase });
      else if (control) Object.assign(row, { state: control.state, side: control.side });
      return row;
    });
    const clusters = obstructionClusters(world);
    const obstructions = clusters.map(cluster => {
      const pose = world.route([cluster.lane_id]).path.offsetPose((cluster.s0 + cluster.s1) / 2, (cluster.lo + cluster.hi) / 2);
      return { id: cluster.id, lane_id: cluster.lane_id, s0: cluster.s0, s1: cluster.s1, point: xyz(pose),
        needs_borrow: cluster.needs_borrow, zone: segmentZone(world, clusters, cluster) };
    });
    return { directors, obstructions, obstructionVersion: this.obstructionVersion };
  }
}
