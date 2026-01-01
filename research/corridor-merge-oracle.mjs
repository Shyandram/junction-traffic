// C-MZ1 MZ-0: the offline oracle for the merge counterexample corpus (design: docs/superpowers/specs/2026-12-02-g27-1b-merge-zone-arbitration-design.md, section 12.5).
//
// Question per scene: does a contact-free joint trajectory exist from the scene's initial state, under the scene's own external actions, in a stated control family F? It answers
// "found" (a member of F is contact-free; whether it also completes is recorded), "none" (every member of F was played and none is contact-free) or "unknown" (the budget ran
// out, or a member threw, before either). It is a research tool: nothing in the engine reads it.
//
// How a member is played. The REAL engine (CorridorWorld, JS solver) plays the scene with its merge zone removed and with the test-only option `testUncontrolledSeams` (no
// bare-junction arbitration), so the seam is geometry only and no rule decides who passes first. Everything else is the engine's: the discrete longitudinal solver, capability
// braking (a speed cap below the current speed brakes at capability, measured in `capabilityOf` below), car-following and the occupancy leader on the shared target lane, the
// I-5 contact detection and the footprint audit. The control is applied only through external speed caps (`speed_caps`, the same channel the scenes' own actions use), combined
// with the scene's own caps by the minimum. A contact-free member is therefore a physically realizable joint trajectory of the lawful solver; the merge mode and hold distance
// do not enter (they are rules), so the answer depends only on the scene's physics key (`physicsKey`).
//
// The control family F (per scene; vehicles grouped by approach lane and ordered by front position within an approach, FIFO):
//  - a PASSING ORDER per merge region: an interleaving of the region's approach queues (vehicles that start on the target lane are already through and are free). With two
//    regions in series (the `cross` layout) the downstream region's queue from the upstream target is the upstream order, and a vehicle can yield in both regions;
//  - each vehicle whose latest earlier vehicle in the order is of ANOTHER approach (its "predecessor" j) is a yielder; every other vehicle is FREE (no oracle cap). A yielder
//    takes one of 23 controls until j has cleared (j's rear past j's seam, or j gone), then is FREE:
//      LINE(d), d in D = {3, 2, 4, 1, 5, 1.5, 2.5, 6, 0.5, 8, 0} m: the closed-loop cap stationarySafeSpeed(seam - d - front, b) (stop with the front d before its seam);
//      BRAKE: cap 0 (brake at capability and wait);
//      SLOW(c), c in {3, 2, 4, 1, 6} m/s: cap c (a time shift without stopping);
//      HOLD(t), t in {20, 40, 10, 30, 60, 90} steps: cap 0 until step t whatever j does (an open-loop time shift);
//  - the first vehicle of the order is FREE, or (LEAD, one region only) capped at c in {0, 2, 5, 8} m/s for its first t in {2, 4, 7, 10, 15} steps: a timing shift of the
//    leader (the step-end poses at a polyline corner, where a turning body protrudes by up to half its length, depend on the leader's phase);
//  - plus the member "every vehicle FREE", the STAND-OFF members (every approaching vehicle stops for good, braking at capability or at LINE(d): all of D for two vehicles,
//    d in {1, 3, 5} for three or more) and (rev 3) the PARTIAL stand-offs (a proper subset stops for good, the rest are FREE; up to 4 approaching vehicles). Stand-offs are
//    contact-free runs that never complete (the C-LV1 shape); the partial ones recover the two platoon witnesses in which the leader passes and the rest stay back.
// The family A (rev 4, `FAMILIES.A`) is the arbiter's own action family made playable: P = FREE; a yielder takes Y(sigma, P_i) = LINE(seam - sigma) when its safe line sigma
// (per target and approach, MZ-3 compileSafeLines, table corridor-merge-oracle-sigma.mjs) is reachable at capability from the start state, else Y_B(P_i) = BRAKE; it is released
// when EVERY body of its predecessor set P_i (each earlier body of another approach in the region's order) has cleared (rear past its seam by the yielder's gap, 1b-AQ / C-AQ1);
// B = a (partial) stand-off with BRAKE or LINE(seam - sigma). No SLOW, HOLD or LEAD. A_mu is A whose members also keep the margin mu between bodies on different lanes
// (`searchScene(row, { mu })`). What F finds and A does not is the K1 list of the spec; AL (A plus F's LEAD) isolates LEAD's share of it.
// Grid justification: D spans the seam itself to beyond the largest corner protrusion of a turning car (half its length, 2.3 m) with sub-metre steps where the geometry is tight;
// SLOW spans walking pace to cruise/2; HOLD spans 1-9 s, the scenes' release times (0, 30, 40 steps) included. "none" is a statement about F and A only, never a proof that no
// contact-free trajectory exists: such a scene keeps the "exogenous-only" expectation (heuristic H1 of the spec).
// Limits: the processing order of the vehicles is the scene's listed order (in-step occupancy order can change a car-following trajectory; a witness in one order is still a
// lawful trajectory); the time grid is the solver's 0.1 s step; routes must not branch.

import { pathToFileURL } from "node:url";

import { CorridorWorld, corridorVehicleFootprint, corridorVehicleSpacing } from "./corridor-world.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { stationarySafeSpeed } from "./corridor-longitudinal.mjs";
import { SIGMA_OFFSETS } from "./corridor-merge-oracle-sigma.mjs";
import { actionsFor, corpusSceneJson, corpusScenes, initialRows } from "./corridor-merge-corpus.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";

const HALF_M = corridorVehicleFootprint("car").length_m / 2;
const DT = 0.1;
const LINES = [3, 2, 4, 1, 5, 1.5, 2.5, 6, 0.5, 8, 0];
const SLOWS = [3, 2, 4, 1, 6];
const HOLDS = [20, 40, 10, 30, 60, 90];
export const YIELD_CONTROLS = [...LINES.map(d => ({ kind: "line", d })), { kind: "brake" }, ...SLOWS.map(c => ({ kind: "slow", c })), ...HOLDS.map(t => ({ kind: "hold", t }))];
// the first vehicle of a passing order: FREE, or cap c for its first t steps (a timing shift of the leader; the step-end poses at a polyline corner depend on it)
export const LEAD_CONTROLS = [null, ...[0, 2, 5, 8].flatMap(c => [2, 4, 7, 10, 15].map(t => ({ kind: "lead", c, t })))];
// stand-off members (contact-free, never complete): every approaching vehicle stops (at capability, or at a line d before its seam) and never goes
const STOPS = [{ kind: "brake" }, ...LINES.map(d => ({ kind: "line", d }))];
const STOPS_LARGE = [{ kind: "brake" }, ...[1, 3, 5].map(d => ({ kind: "line", d }))];

/** The scene JSON the oracle plays: the corpus scene with its merge zones removed (the seam is geometry only). */
export function oracleSceneJson(row) {
  const json = corpusSceneJson(row);
  return { ...json, map: { ...json.map, merge_zones: [] } };
}

/** What the answer depends on: the geometry, the vehicles, the scene's own actions and its length (not the merge mode, hold distance or zone options: those are rules). */
export function physicsKey(row) {
  return JSON.stringify([row.layout ?? "single", row.approaches, row.approachLength ?? 30, row.outLength, row.vehicles, row.actions, row.steps]);
}

/** The layout signature sigma depends on (geometry, mode and hold: the guard's region rows are mode- and hold-dependent; spec rev 4, 4.6). */
export function sigmaSignature(row) {
  return JSON.stringify([row.layout ?? "single", row.approaches, row.mode, row.hold, row.zone ?? {}, row.outLength, row.approachLength ?? 30]);
}
/** seam - sigma for a car on `approach` into `target` in this scene (from the generated table of MZ-3 compileSafeLines; throws when the table lacks the layout). */
export function sigmaOffset(row, target, approach) {
  const offset = SIGMA_OFFSETS[sigmaSignature(row)]?.[`${target}|${approach}`];
  if (offset === undefined) throw new Error(`oracle: no sigma for ${target}|${approach} in ${sigmaSignature(row)}: regenerate corridor-merge-oracle-sigma.mjs`);
  return offset;
}

let measuredCapability;
/** The capability braking of a car in these scenes, measured in the engine (one step at cap 0 from 10 m/s). The scenes have uniform grip, so one value holds for all of them. */
export function capabilityOf() {
  if (measuredCapability !== undefined) return measuredCapability;
  const world = new CorridorWorld({ testUncontrolledSeams: true });
  const row = { approaches: ["feeder", "ramp"], outLength: 70, mode: "exclusive", hold: 10, vehicles: [["probe", "feeder", 10, 10]] };
  world.restoreFlow(oracleSceneJson(row), { tick: 1, start_lane_id: "feeder", end_lane_id: "out", active: initialRows(row), pending: [] });
  const [agent] = world.step({ speed_caps: [{ agent_id: "probe", max_speed_mps: 0 }] }).observation.agents;
  measuredCapability = (10 - Math.hypot(...agent.velocity_mps)) / DT;
  if (!(measuredCapability > 0)) throw new Error(`oracle: measured capability ${measuredCapability} is not positive`); // a braking <= 0 would make every line unreachable
  return measuredCapability;
}

const laneLength = (json, laneId) => {
  const lane = json.map.lanes.find(row => row.id === laneId);
  return lane.centerline_m.slice(1).reduce((sum, point, index) => sum + Math.hypot(...point.map((value, axis) => value - lane.centerline_m[index][axis])), 0);
};

/**
 * The scene's geometry in ROUTE coordinates: each vehicle's route (its start lane and the unique successors after it) with the offset of every lane on it, and the merge
 * regions (from the corpus scene's merge zones, upstream first) with, per vehicle that still has to pass a region, the route coordinate of its seam there (the end of its
 * approach lane) and its approach lane. A position on the route is offset(lane) + s (the centre), so a line or a clearance is a number on one axis per vehicle.
 */
function sceneModel(row) {
  const json = corpusSceneJson(row), lanes = new Map(json.map.lanes.map(lane => [lane.id, { length: laneLength(json, lane.id), successors: lane.successors }]));
  const offsets = new Map();
  const routeOf = start => {
    if (offsets.has(start)) return offsets.get(start);
    const route = new Map();
    for (let lane = start, offset = 0; lane !== undefined; lane = lanes.get(lane).successors[0]) {
      if (lanes.get(lane).successors.length > 1) throw new Error(`oracle: lane ${lane} branches; the oracle plays unique routes only`);
      route.set(lane, offset);
      offset += lanes.get(lane).length;
    }
    offsets.set(start, route);
    return route;
  };
  const vehicles = row.vehicles.map(([id, lane, front, speed]) => ({ id, lane, front, speed, route: routeOf(lane) }));
  // regions upstream first: a zone whose target is another zone's approach comes before it
  const zones = json.map.merge_zones.toSorted((a, b) => Number(a.approach_lane_ids.includes(b.target_lane_id)) - Number(b.approach_lane_ids.includes(a.target_lane_id)));
  const regions = zones.map(zone => {
    const members = new Map();
    for (const vehicle of vehicles) {
      const approach = zone.approach_lane_ids.find(lane => vehicle.route.has(lane));
      if (approach === undefined) continue;
      members.set(vehicle.id, { approach, seam: vehicle.route.get(approach) + lanes.get(approach).length, on: vehicle.lane === approach });
    }
    return { target: zone.target_lane_id, approaches: zone.approach_lane_ids, members };
  });
  return { json, lanes, vehicles, regions, byId: new Map(vehicles.map(vehicle => [vehicle.id, vehicle])) };
}

/** Interleavings of the approach queues (each a list of vehicle ids, FIFO). */
function interleavings(queues) {
  const result = [];
  const walk = (positions, order) => {
    if (order.length === queues.reduce((sum, queue) => sum + queue.length, 0)) { result.push(order); return; }
    for (const [index, queue] of queues.entries()) if (positions[index] < queue.length) {
      walk(positions.map((value, other) => other === index ? value + 1 : value), [...order, queue[positions[index]]]);
    }
  };
  walk(queues.map(() => 0), []);
  return result;
}
const product = function* (sets, chosen = []) {
  if (chosen.length === sets.length) { yield chosen; return; }
  for (const control of sets[chosen.length]) yield* product(sets, [...chosen, control]);
};
const subsets = items => items.reduce((sets, item) => [...sets, ...sets.map(set => [...set, item])], [[]]);

/**
 * The control families.
 *  - "F" is the rev-2 family (section 12.5 of the spec): 23 yield controls, LEAD timing, the yielder released when its predecessor's rear is past its seam.
 *  - "A" (rev 4) is the arbiter's action family A = {P, Y(sigma, P_i), Y_B(P_i), B} made playable with the arbiter's own choices: a yielder takes Y at its safe line sigma
 *    (per target and approach, from MZ-3 compileSafeLines, `sigmaOffset`) when sigma is reachable at the start (the arbiter takes the farthest reachable line, and every
 *    line is bounded by sigma, so the line IS sigma), and Y_B (BRAKE) otherwise; it is released when every body of its predecessor set P_i (every earlier body of another
 *    approach in the region's order) has cleared: rear past its seam by the yielder's gap (1b-AQ / C-AQ1). No SLOW, HOLD or LEAD. Stand-offs (B held): BRAKE or Y(sigma).
 *    Rev 4.1 (`mixed`): each yielder may instead proceed (P) although it is ordered after its predecessor, as tier 2's time-separated plans allow; every mix of P and yield
 *    per order is enumerated (yield first), except all-P (the "free" member).
 *  - "A3": A with sigma moved to at least 3 m before the seam (the A5 check for a fleet whose sigma lies further upstream).
 *  - "AL": A plus F's LEAD timing of the order's first body (isolates LEAD's effect on the K1 list).
 * The margin filter (`mu`, searchScene) is independent of the family: "A_mu" is A with it.
 */
const GAP_M = corridorVehicleSpacing("car").gap_m;
/** A yielder that proceeds although it is ordered after its predecessor (family A's P in a time-separated plan; no oracle cap). */
const PROCEED = Object.freeze({ kind: "proceed" });
export const FAMILIES = {
  F: { yield: YIELD_CONTROLS, lead: LEAD_CONTROLS, stops: STOPS, stopsLarge: STOPS_LARGE, releaseGap: 0 },
  A: { sigma: true, mixed: true, minOffset: 0, lead: [null], releaseGap: GAP_M },
};
FAMILIES.A3 = { ...FAMILIES.A, minOffset: 3 };
FAMILIES.AL = { ...FAMILIES.A, lead: LEAD_CONTROLS };

/**
 * The members of a family for a scene, in search order: every vehicle FREE; then each passing order (closest to the free-arrival order first) times its yielders' controls;
 * then the stand-offs: every approaching vehicle stops for good, then (rev 3) PARTIAL stand-offs: a proper subset stops for good and the rest are FREE (scenes of up to 4
 * approaching vehicles). With two regions (the `cross` layout) a member is a passing order per region (the downstream region's queue from the upstream region is the upstream
 * order), every yielder controlled against its own seam of that region; LEAD is not used there.
 * A control is { kind, ..., j, target, seam, jSeam } (seams in route coordinates); `controls` maps a vehicle id to its list of controls (one per region it yields in).
 */
export function* oracleMembers(row, familyName = "F") {
  const family = FAMILIES[familyName], model = sceneModel(row), braking = capabilityOf();
  const firstRegion = id => model.regions.find(region => region.members.has(id));
  const offsetOf = (region, id) => Math.max(family.minOffset, sigmaOffset(row, region.target, region.members.get(id).approach));
  const stand = (id, control) => ({ ...control, forever: true, seam: firstRegion(id).members.get(id).seam });
  // a sigma family's stops: BRAKE, or Y(sigma) held
  const stopsOf = id => family.sigma ? [{ kind: "brake" }, { kind: "line", d: offsetOf(firstRegion(id), id) }] : null;
  const approaching = model.vehicles.filter(vehicle => model.regions.some(region => region.members.get(vehicle.id)?.on));
  yield { label: "free", controls: new Map() };
  const regionOrders = [];
  for (const [index, region] of model.regions.entries()) {
    // the approach queues of this region: vehicles on the approach lane by front (FIFO), then those coming from an upstream region's target in that region's order
    const queuesFor = upstream => region.approaches.map(lane => {
      const on = model.vehicles.filter(vehicle => vehicle.lane === lane && region.members.has(vehicle.id)).toSorted((a, b) => b.front - a.front).map(vehicle => vehicle.id);
      const from = upstream.filter(({ region: other }) => other.target === lane).flatMap(({ order }) => order);
      return [...on, ...from];
    }).filter(queue => queue.length);
    regionOrders.push({ region, index, queuesFor });
  }
  const eta = vehicle => { const member = model.regions[0].members.get(vehicle.id); return member ? (member.seam - vehicle.front) / Math.max(vehicle.speed, 1) : 0; };
  const freeRank = new Map(approaching.toSorted((a, b) => eta(a) - eta(b) || (a.id < b.id ? -1 : 1)).map((vehicle, index) => [vehicle.id, index]));
  const sortOrders = orders => orders.toSorted((a, b) => distance(a) - distance(b));
  const distance = order => order.reduce((sum, id, index) => sum + Math.abs(index - (freeRank.get(id) ?? index)), 0);
  const yieldersOf = (region, order) => {
    const yielders = [];
    for (const [index, id] of order.entries()) {
      const approach = id => region.members.get(id).approach;
      const previous = order.slice(0, index).findLast(other => approach(other) !== approach(id));
      if (previous !== undefined && order[index - 1] === previous) yielders.push([id, previous]);
    }
    return yielders;
  };
  const controlFor = (region, id, j, control) => ({ ...control, j, target: region.target, seam: region.members.get(id).seam, jSeam: region.members.get(j).seam,
    releaseGap: family.releaseGap });
  // a sigma family's single control for a yielder: Y(sigma) when reachable from the start state, else Y_B; released on the whole predecessor set P_i
  const sigmaControlFor = (region, order, id, j) => {
    const vehicle = model.byId.get(id), member = region.members.get(id), d = offsetOf(region, id);
    const room = member.seam - d - vehicle.front;
    const reachable = room >= 0 && Math.max(0, vehicle.speed - braking * DT) <= stationarySafeSpeed(room, braking, DT, 1e-9) + 1e-9;
    const index = order.indexOf(id);
    const preds = order.slice(0, index).filter(other => region.members.get(other).approach !== member.approach).map(other => ({ j: other, jSeam: region.members.get(other).seam }));
    return { ...(reachable ? { kind: "line", d } : { kind: "brake" }), j, preds, target: region.target, seam: member.seam, jSeam: region.members.get(j).seam, releaseGap: family.releaseGap };
  };
  // every combination of region orders (upstream first)
  const combos = function* (index, upstream) {
    if (index === regionOrders.length) { yield upstream; return; }
    const { region, queuesFor } = regionOrders[index];
    const orders = sortOrders(interleavings(queuesFor(upstream)));
    for (const order of orders) yield* combos(index + 1, [...upstream, { region, order }]);
  };
  const leads = model.regions.length === 1 ? family.lead : [null];
  for (const lead of leads) for (const plan of combos(0, [])) {
    const yielders = plan.flatMap(({ region, order }) => yieldersOf(region, order).map(([id, j]) => ({ region, id, j })));
    if (!yielders.length && !lead) continue;
    const first = plan[0].order[0];
    const orderOf = region => plan.find(entry => entry.region === region).order;
    // rev 4.1: a sigma family also lets a yielder proceed (P) while ordered after j (tier 2's time-separated plans: mixed P / yield)
    const sets = family.sigma ? yielders.map(({ region, id, j }) => [sigmaControlFor(region, orderOf(region), id, j), ...family.mixed ? [PROCEED] : []])
      : yielders.map(() => family.yield);
    for (const chosen of product(sets)) {
      if (!lead && chosen.every(control => control === PROCEED)) continue; // the "free" member
      const controls = new Map();
      for (const [index, { region, id, j }] of yielders.entries()) {
        if (chosen[index] === PROCEED) continue;
        controls.set(id, [...controls.get(id) ?? [], family.sigma ? chosen[index] : controlFor(region, id, j, chosen[index])]);
      }
      if (lead) controls.set(first, [...controls.get(first) ?? [], lead]);
      yield { label: `${plan.map(({ order }) => order.join(">")).join(" | ")}${lead ? ` ${first}:${describe(lead)}` : ""} ${yielders.map(({ id, j }, index) => `${id}:${describe(chosen[index])}/${j}`).join(" ")}`, controls };
    }
  }
  const stopping = approaching.map(vehicle => vehicle.id);
  for (const chosen of product(stopping.map(id => stopsOf(id) ?? (stopping.length <= 2 ? family.stops : family.stopsLarge)))) {
    yield { label: `stand-off ${stopping.map((id, index) => `${id}:${describe(chosen[index])}`).join(" ")}`,
      controls: new Map(stopping.map((id, index) => [id, [stand(id, chosen[index])]])) };
  }
  // rev 3: partial stand-offs (recovers the platoon witnesses in which the leader passes and the rest stay back for good)
  if (stopping.length <= 4) for (const subset of subsets(stopping).filter(set => set.length && set.length < stopping.length)) {
    for (const chosen of product(subset.map(id => stopsOf(id) ?? family.stopsLarge))) {
      yield { label: `partial stand-off ${subset.map((id, index) => `${id}:${describe(chosen[index])}`).join(" ")}`,
        controls: new Map(subset.map((id, index) => [id, [stand(id, chosen[index])]])) };
    }
  }
}
const describe = control => control === PROCEED ? "P" : control.kind === "line" ? `line${Number(control.d.toFixed(3))}` : control.kind === "slow" ? `slow${control.c}` : control.kind === "hold" ? `hold${control.t}` :
  control.kind === "lead" ? `cap${control.c}<${control.t}` : control.kind;

/**
 * Plays one member. Returns { contactFree, complete, thrown, steps, contactAt, lastCompletion }. Stops at the first contact or overlapping footprint. `observe(step, agents,
 * caps)` (optional, for tests) sees every frame's sorted agents and the caps applied in that step.
 */
export function playMember(row, member, { observe, mu = 0 } = {}) {
  const model = sceneModel(row), json = oracleSceneJson(row);
  const world = new CorridorWorld({ testUncontrolledSeams: true });
  const braking = capabilityOf();
  const last = model.regions.at(-1).target;
  try {
    world.restoreFlow(json, { tick: 1, start_lane_id: row.vehicles[0][1], end_lane_id: last, active: initialRows(row), pending: [] });
  } catch (error) { return { contactFree: false, complete: false, thrown: `restore: ${error.message}`, steps: 0 }; }
  const audit = createCorridorFootprintAudit(), released = new Set(), completed = new Set(), ids = row.vehicles.map(([id]) => id);
  let previous = null, lastCompletion = null, muAt = null;
  // the margin filter (spec H13): each body of a pair on DIFFERENT lanes lengthened by mu towards its direction of travel
  const lengthened = agent => footprint({ ...agent, length_m: agent.length_m + mu,
    position_m: [agent.position_m[0] + Math.cos(agent.yaw_rad) * mu / 2, agent.position_m[1] + Math.sin(agent.yaw_rad) * mu / 2] });
  // the route coordinate of a vehicle's centre and of the start of the lane holding it (null once it has left the world)
  const where = id => {
    const vehicle = model.byId.get(id);
    if (!previous) return { centre: vehicle.front - HALF_M, laneStart: 0 };
    const agent = previous.find(other => other.id === id);
    return agent ? { centre: vehicle.route.get(agent.lane_id) + agent.s_m, laneStart: vehicle.route.get(agent.lane_id) } : null;
  };
  for (let step = 0; step < row.steps; step++) {
    const caps = new Map();
    for (const cap of actionsFor(row.actions, step, previous).speed_caps ?? []) caps.set(cap.agent_id, Math.min(caps.get(cap.agent_id) ?? Infinity, cap.max_speed_mps));
    for (const [id, list] of member.controls) for (const control of list) {
      if (completed.has(id)) continue;
      if (control.kind === "lead") {
        if (step < control.t) caps.set(id, Math.min(caps.get(id) ?? Infinity, control.c));
        continue;
      }
      if (!released.has(control) && control.kind !== "hold" && !control.forever) {
        const clear = ({ j, jSeam }) => { const other = where(j); return other === null || completed.has(j) || other.centre - HALF_M >= jSeam + control.releaseGap; };
        if ((control.preds ?? [control]).every(clear)) released.add(control); // every predecessor cleared (its rear past its seam by the gap), or gone
      }
      if (control.kind === "hold" ? step >= control.t : released.has(control)) continue;
      const self = where(id);
      if (self === null || self.laneStart >= control.seam) continue; // already on a lane past its seam: a cap now would only stop it past the merge
      const front = self.centre + HALF_M;
      const cap = control.kind === "line" ? stationarySafeSpeed(Math.max(0, control.seam - control.d - front), braking, DT, 1e-9) :
        control.kind === "slow" ? control.c : 0;
      caps.set(id, Math.min(caps.get(id) ?? Infinity, cap));
    }
    let frame;
    try { frame = world.step({ speed_caps: [...caps].map(([agent_id, max_speed_mps]) => ({ agent_id, max_speed_mps })) }); }
    catch (error) { return { contactFree: false, complete: false, thrown: `${step}: ${error.message}`, steps: step }; }
    for (const event of frame.events) {
      if (event.type === "vehicle_contact") return { contactFree: false, complete: false, steps: step, contactAt: step };
      if (event.type === "despawn") { completed.add(event.agent_id); lastCompletion = step; }
    }
    const agents = frame.observation.agents.toSorted((a, b) => a.id < b.id ? -1 : Number(a.id !== b.id));
    observe?.(step, agents, caps);
    audit.step(frame.observation.agents);
    for (const [index, a] of agents.entries()) for (const b of agents.slice(index + 1)) {
      if (a.position_m[2] >= b.position_m[2] + (b.height_m ?? 1.5) || b.position_m[2] >= a.position_m[2] + (a.height_m ?? 1.5)) continue;
      if (footprintsOverlap(footprint(a), footprint(b))) return { contactFree: false, complete: false, steps: step, contactAt: step };
      if (mu > 0 && muAt === null && a.lane_id !== b.lane_id && footprintsOverlap(lengthened(a), lengthened(b))) muAt = step;
    }
    previous = agents;
    if (frame.done || !agents.length) break;
  }
  if (audit.result().unique_vehicle_pairs) return { contactFree: false, complete: false, steps: row.steps };
  return { contactFree: true, complete: ids.every(id => completed.has(id)), steps: row.steps, lastCompletion, muClean: muAt === null, muAt };
}

/**
 * Searches a family ("F", "A" or "A3") for one scene. Stops at the first member that is contact-free and completes (or, with `needComplete` false, at the first contact-free
 * one); otherwise plays every member. Returns { status: "found" | "none" | "unknown", complete, member, runs, ms, thrown, lastCompletion }.
 */
export function searchScene(row, { family = "F", mu = 0, maxRuns = 20000, maxMs = 120_000, needComplete = row.steps >= 150 } = {}) {
  const started = Date.now();
  let runs = 0, thrown = 0, best = null;
  for (const member of oracleMembers(row, family)) {
    if (runs >= maxRuns || Date.now() - started > maxMs) return { status: best ? "found" : "unknown", complete: false, member: best, runs, ms: Date.now() - started, thrown, budget: true };
    runs++;
    const result = playMember(row, member, { mu });
    if (result.thrown) { thrown++; continue; }
    if (!result.contactFree || mu > 0 && !result.muClean) continue;
    if (result.complete || !needComplete) return { status: "found", complete: result.complete, member: member.label, runs, ms: Date.now() - started, thrown, lastCompletion: result.lastCompletion };
    best ??= member.label;
  }
  const status = best ? "found" : thrown ? "unknown" : "none";
  return { status, complete: false, member: best, runs, ms: Date.now() - started, thrown };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// CLI:
//   node research/corridor-merge-oracle.mjs [--controls F|A|A3|AL] [--mu m] [--tier core|full] [--family a,b] [--ids file] [--basis "no witness",analysis] [--json out.json] [--max-ms N]
//     searches one family; scenes with the same physics key are searched once (`--ids`: a JSON list of scene ids to restrict to)
//   node research/corridor-merge-oracle.mjs --emit research/corridor-merge-oracle-results.mjs --mu m --from-F f1.json,... --from-A a1.json,... --from-Amu m1.json,...
//     writes the id-keyed results module the corpus reads (every full-tier scene must be covered by both families, or it throws)
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2), flag = name => { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1]; };
  const { readFileSync, writeFileSync } = await import("node:fs");
  const code = result => result.status === "found" ? (result.complete ? "F" : "f") : result.status === "none" ? "n" : "u";
  const kind = result => result.status !== "found" ? "-" : /^partial stand-off/.test(result.member) ? "q" : /^stand-off/.test(result.member) ? "s" : "p";
  if (flag("--emit")) {
    const load = list => new Map(list.split(",").flatMap(path => JSON.parse(readFileSync(path, "utf8")).results.map(result => [result.id, result])));
    const F = load(flag("--from-F")), A = load(flag("--from-A")), M = load(flag("--from-Amu"));
    const rows = corpusScenes({ tier: "full", raw: true }), lines = [];
    for (const row of rows) {
      const results = [F, A, M].map(map => map.get(row.id));
      if (results.some(result => !result)) throw new Error(`oracle --emit: ${row.id} lacks a result (F, A, A_mu: ${results.map(Boolean)})`);
      lines.push(`  [${JSON.stringify(row.id)}, "${results.map(code).join("")}${results.map(kind).join("")}"],`);
    }
    writeFileSync(flag("--emit"), `// GENERATED by \`node research/corridor-merge-oracle.mjs --emit\` (C-MZ1 spec rev 4, section 12.5); do not edit by hand.\n` +
      `// Scene id -> six characters: the result in the rev-2 control family F, in the arbiter's family A (rev 4: Y at sigma when reachable, else Y_B; release on the\n` +
      `// predecessor set at clearance + gap; stand-offs) and in A_mu (A whose members also keep the margin mu = ${flag("--mu")} m between bodies on different lanes), then the\n` +
      `// kind of the member each found. Result: "F" a member is contact-free and completes, "f" contact-free only, "n" no member is\n` +
      `// contact-free, "u" unknown (budget or a throw). Kind: "p" a passing plan (or every vehicle free), "s" a stand-off (every approaching vehicle stops for good), "q" a\n` +
      `// partial stand-off (some stop for good, the rest free), "-" none found. Searches stop at the first completing member (steps >= 150) or the first contact-free one.\n` +
      `export const ORACLE_RESULTS = new Map([\n${lines.join("\n")}\n]);\n`);
    console.log(`wrote ${rows.length} scenes to ${flag("--emit")}`);
    process.exit(0);
  }
  const family = flag("--controls") ?? "F", bases = flag("--basis")?.split(","), ids = flag("--ids") && new Set(JSON.parse(readFileSync(flag("--ids"), "utf8")));
  const rows = corpusScenes({ tier: flag("--tier") ?? "full", families: flag("--family")?.split(","), raw: true })
    .filter(row => (!bases || bases.some(basis => String(row.basis).startsWith(basis))) && (!ids || ids.has(row.id)));
  const byKey = new Map(), started = Date.now();
  console.log(`family ${family}; mu ${Number(flag("--mu") ?? 0)}; capability ${capabilityOf()} m/s2; ${rows.length} scenes`);
  const results = [];
  for (const row of rows) {
    const key = FAMILIES[family].sigma ? physicsKey(row) + sigmaSignature(row) : physicsKey(row); // sigma depends on the mode's region rows and the hold
    if (!byKey.has(key)) byKey.set(key, searchScene(row, { family, mu: Number(flag("--mu") ?? 0), maxMs: Number(flag("--max-ms") ?? 120_000) }));
    const result = byKey.get(key);
    results.push({ id: row.id, family: row.family, basis: row.basis, ...result });
    console.log(`${result.status}${result.complete ? "+complete" : ""}\t${row.id}\truns ${result.runs}\t${result.ms} ms\t${result.member ?? ""}`);
  }
  const count = status => results.filter(result => result.status === status).length;
  console.log(`\n${results.length} scenes (${byKey.size} physics keys): found ${count("found")} (complete ${results.filter(result => result.complete).length}), none ${count("none")}, ` +
    `unknown ${count("unknown")}; ${((Date.now() - started) / 1000).toFixed(1)} s`);
  const json = flag("--json");
  if (json) writeFileSync(json, JSON.stringify({ family, mu: Number(flag("--mu") ?? 0), capability: capabilityOf(), results }, null, 1));
}
