// C-MZ1 tier 2 as an ENGINE LOOKAHEAD (spec rev 5.5, 4.2 / 5.3-5.5 / 7; MZ-4 prototype, round 2). Research code: no engine behaviour change, nothing wired into the
// world's decision path.
//
// Why (rev 5, 4.2): the engine's longitudinal law is not monotone, so the interval bracket of revs 4-4.2 was unsound (A14 at 2cbb559). A tier-2 candidate is verified by
// running the engine itself on a whole-world fork.
//
// The fork (4.2 (1)). `cloneWorld` is the ONE clone seam: the rev 5.1 whole-world `world.fork()` (corridor-world.mjs, D1; merged from g27-1b-fork 1a2f612), an
// explicit state copy that the same engine steps on the same backend. Every D1 feature class is gated (FORK_COVERED), so the fork covers signals, stop lines, timers,
// walkers and the rest; a world holding a class the caller does not accept (`forkCovered`, a subset of FORK_COVERED) or a value the copy cannot classify refuses it
// (CorridorForkRefused), and the lookahead is then "unknown" (fork_refused) -> tier 3, never a partial fork. Until the integration round (2026-12-03) the seam was an
// exact checkpoint restored into a fresh world (checkpointExactFlow / restoreExactFlow, `supportsMigration` worlds only); that path remains only where the exact
// checkpoint is itself the subject: the round-trip check (`restoreClone`, A16 (ii) / MZ-7) and the held_rest certificate, which reads the closure's complete state
// from the checkpoint (conditions 2-4: d_read, the tick audit and the probe's state comparison), so a world without exact checkpoints fails condition 2.
//
// Inputs (4.2 (2)). Levels (the harness's speed caps) are held at their step-start value. One-shot commands (the harness's `arrivals`) carry a consumed/pending record:
// the real run and each independent fork (candidate lookahead, joint lookahead, re-search, held_rest probe) start from the real step's record and fire each pending
// command exactly once within themselves (rev 5.4); clone step 0 fires the commands pending for the fork's step; a command for a later tick is never fired in a fork.
//
// Arbitration per step (real) and per clone step (replay), per region in zone order:
//  - tier 1 over the LOCKED domain (corridor-merge-locks: active locks; commitLocks once per region); else
//  - the committed tier-2 plan of the region (replay; no new lookahead); else in replay mode -> inconclusive (the whole corpus world is one dependency closure);
//  - real mode only: tier 1 over the relaxed domain (5.4), then tier 2 over the locked domain, then over the relaxed domain, then tier 3.
// Tier 2 (5.3, 5.4): the FIFO interleavings of the closed prefixes C_a (tier 1's `arbitration.prefix`), each cross-approach run head P or its yield (Y(sigma) if
// reachable, else Y_B), the TAIL placed after the prefixes by an exact tier-1 DP (placeTail: the tier-1 rules, locks, lexicographic greedy with feasible completion);
// candidates in lexicographic order (pi by R2 key position by position, then action progress); the first verified candidate is the plan.
// R2 class 1: a locked P (passage commitment) ranks first, in tier 1 (corridor-merge-arbiter, from the locks) and in the tier-2 keys here. BLOCKED here: commitment
// records, predicted takes and mode grants need the engine's merge reservation state, and the oracle world runs with merge_zones removed (testUncontrolledSeams), so it
// has no region owners, records or takes (reported).
// Verdict (4.2 (5)): rejected on a vehicle_contact or an overlapping footprint involving a member, or a MODEL PHYSICAL OVERRUN of a member (an overrun event with
// physical true and onset "model"); verified at an end point: clearance (every member cleared or gone, at the first clone step start that shows it, end kind "clear") or
// a held_rest certificate (below; end kind "held_rest"); unknown at K_max, over budget, inconclusive, or refused.
// Tier 3 (5.5): tier3() of corridor-merge-arbiter over the closed prefixes with actions {P, Y_B, B}, metrics from the ROBUST envelopes only (robustEnvelope, swept
// planar boxes, 4.3): the least maximum worst-case normal closing speed over touching pairs, then the latest earliest impact, then R2 with ties to B. The closing speed is
// a stated estimate (heuristic, flagged): max over the envelope speed bounds of the relative velocity along the line between the two bodies' poses. B rows get
// potential-contact wait-for edges (diagnostic only, rev 5.4).
// Joint check (rev 5.4, D6): components without tier 1 or replay are decided one at a time in zone order against the others (decided plans; undecided: the 5.4
// no-enumeration shape); one joint lookahead of the combination (with every replayed committed plan); search phase: the first failing component re-searched with the
// others fixed, at most J_max re-searches; then the downgrade phase: the failing components join D (irreversible within the step) and the combination is re-run until it
// verifies (at most C + 1 rounds); only the final combination's joint lookahead verifies; B_joint counts joint world-steps.
//
// held_rest (4.2, rev 5.3-5.5). The certificate at a clone step start k: (1) every uncleared member at rest behind sigma and held there by a harness zero-speed level;
// (2) the closure closed: every body and pending spawn outside the closure has a geometric reach set farther than d_read from the closure's geometry, no mutable
// routes, no physical actors, and the future read/write key bounds (R-bar / W-bar) are decided; (3) every tick-dependency inventory entry inert; (4) a probe (a fork
// of the lookahead's own fork at k, one replay step, charged to the component's B_steps or to B_joint) shows no contact, overlap or overrun and leaves the
// closure's complete checkpoint state and the arbiter state bit-identical apart from the tick.
// A16 (i) 5 and 6 (round 3): the two audits exist, each with a lint: the engine-wide tick-dependency inventory (corridor-tick-inventory.mjs: every tick read of
// corridor-world.mjs and its imports, 1416 sites under 39 rules; tickInventoryInert) and the read-range inventory (corridor-read-range-inventory.mjs: every
// range name of a spatial query; d_read = the largest planar read range of the scene's features, Infinity where none is bounded yet). Mode "audited" decides
// conditions 2 and 3 from them: condition 2 widens the closure's geometry by d_read, condition 3 evaluates tickInventoryInert in place of the round-2 null entry
// (the round-2 feature entries stay as extra conditions). Mode "certified" keeps the round-2 meaning (both audits undecidable, held_rest never applies) until the
// round-2 test that asserts it is replaced. The user approved (2026-12-03) making "audited" the default; "certified" stays as the legacy undecidable mode. That is the
// change. Mode "provisional" (measurement only, never a verdict the arbiter may use) assumes the two audits and evaluates everything else, as in round 2.
//
// Dependency closure (4.2 (4), rev 5.4-5.5) at lane-key granularity: a body's future write bound W-bar is every lane its robust envelope can reach (forward lane graph),
// its read bound R-bar that set plus every lane merging into it. This lane-level bound is the OUTER bound of the route read channel (every read that selects
// bodies by the reader's own route: leader, room ahead, gates, merge regions, bare-junction contenders, queues; corridor-read-range-inventory.mjs), at any
// distance along the lane graph; reads across lanes the graph does not link (the planar channel) are bounded by d_read in condition 2's geometric exclusion,
// not by widening R-bar (documented choice, rev 5.5 allows the lane-level outer bound). Components (region problems, and every
// uninvolved body on its own) join the closure when their bounds intersect, to a fixpoint. Writer logs per lane record every body that has occupied it in the fork;
// rowsRead counts member read lanes whose writer log holds a body outside the closure (a MODEL of rows_read: the engine has no rows_read instrumentation before MZ-6).
// In every corpus scene all lanes merge into one outlet, so the closure is the whole world.
//
// Local clones stay future work (rev 5, 4.2): not used.
//
// Round-2 findings (reported, not resolved here):
//  - a newcomer to a committed component (a body that becomes involved by 2.2 (a)/(c) after the plan was committed, e.g. c-cd1's b2) is not covered by the plan, so
//    a lookahead that meets one ends inconclusive (4.2 (4)); the spec does not say whether replay may place a stoppable newcomer as tail (H17);
//  - the state right after restoreFlow is not a one-step fixed point of the exact checkpoint (restore bookkeeping changes on the first step), so a held_rest
//    certificate taken at a restore step holds one step later;
//  - in two-approach geometry a held_rest plan's component dissolves (fewer than two involved approaches) before k*, so real-step re-validation is unreachable there;
//  - tier 3 on robust metrics picks B/B in restore-committed (both bodies committed at the restore): the robust B envelope stops both, the engine cannot, and the run
//    contacts (round 1's placeholder shape did not);
//  - the exact checkpoint is not a fixed point once two bodies overlap without a registered contact: in restore-committed (step 9 on) the live world lets
//    c-ramp overrun into b-feeder (queue_overrun, physical), while a clone restored from the same checkpoint registers the overlap as an exogenous
//    merge-guard contact (source "restore") and stops both; the --round-trip counter shows 24 mismatches of 90 there and 0 elsewhere (JS = native).
//    Resolved by the merge of g27-1b-fork-f2-ccd1 (C-CD1: the live step registers the overlap as a contact itself): 0 mismatches there, and the corpus run counts
//    unreported overlaps (corridor-merge-corpus's rule) per play, 0 in every row;
// Round 3 (spec rev 5.7):
//  - F1: tier 3 scores plans on command-faithful envelopes (commandEnvelope): a B / Y_B cap acts only while the body's centre is before its seam (where the controller
//    stops capping), then hi is the free rollout; lo keeps braking only when another engine rule can brake the body: a harness level, or a possible leader (heuristic
//    H22, leaderPossible: arrival order at the first shared lane, one step of margin; lane changes are not modelled). restore-committed still picks B/B: every plan
//    touches on the swept boxes at the 90-degree polyline corner, and B/B has the least closing speed. Table 4.8 per pair (contactClassification): under the oracle's
//    contact rule (vehicle_contact or an overlapping footprint) no candidate plan avoids the contact at any step since the restore, so all 6 plays are exogenous; on
//    engine contacts alone, c-ramp yielding behind b-feeder avoids it until step 4 (the overlap is the single-box footprint protruding past the corner, a few cm);
//  - F3: a newcomer is appended to the committed plan as tail (appendNewcomers) when stoppable, FIFO- and lock-consistent; c-cd1's 108 inconclusive lookaheads are 0;
//  - K1: 6 of the 7 A5 K1 scenes do not complete (endogenous stand-off under tier 3's B); Q12 returns to the user (docs/superpowers/research/...-q12-evidence.md);
//  - LEAD (Q12 option 1, user 2026-12-03): with every A candidate rejected, the first body of pi under a cap c > 0 for t steps (rev 4's AL grid without c = 0, which
//    would stop the priority car: controller ruling 2026-12-03); all 7 K1 scenes and the 4
//    K1 grid scenes complete, 310 of 310 platoon774 witnesses; the core corpus's decisions are unchanged outside K1 (only work counters grow);
//  - P6 is reached with a held body on each approach (re-validation from k*, each probe charged; the lifted hold re-arbitrates before motion).
// Integration rounds (2026-12-03): the clone seam is world.fork(); the held_rest certificate reads the fork state (certificateState), so it is decided on worlds the
// exact checkpoint refuses; signals that are steady over the hold are inert (corridor-tick-inventory steadySignals). Findings:
//  - A4: restore-committed's 6 contact plays differ between JS and native in one event field only (step 11, queue_overrun c-ramp, contact_room_m
//    0.16000000000000014 vs 0.15999999999999992; positions, decisions and every count equal). Engine float path, not the prototype: the C++ centered batch
//    (native/core/longitudinal.cpp) forms the body contact room as (offset + from - front - gap) + gap + travel, the JS solver (corridor-world roomAhead) as
//    (offset + from - front) + travel; at raw = -0.36, gap = 1.7 the two round differently. Fixed in C++ (the search returns its own distance, raw; the batch's
//    contact room is raw + travel; nearestRoadRoute returns raw, so the JS glue no longer forms room + gap); research/corridor-native-core.test.mjs "A4" tests;
//  - a signal world cannot reach held_rest yet: harness speed caps are accepted only by a migrating external-flow world (no signals) or a synchronous-boundary
//    world, and the boundary channel's tick rules (boundary, demand, vehicle-failure) are live in a boundary world; the lookahead's clone steps also pass no
//    target_tick, so a boundary world is not supported by the prototype either.
import { createHash } from "node:crypto";

import { CorridorForkRefused, CorridorWorld, FORK_COVERED, corridorVehicleFootprint, corridorVehicleProfile, corridorVehicleSpacing } from "./corridor-world.mjs";
import { stationarySafeSpeed } from "./corridor-longitudinal.mjs";
import { HARD_LIMIT, arrivalStep, tier1, tier3 } from "./corridor-merge-arbiter.mjs";
import { carConstants } from "./corridor-merge-containment.mjs";
import { actionsFor, corpusSceneJson, corpusScenes, initialRows } from "./corridor-merge-corpus.mjs";
import { K_MAX_SECONDS, brakingStep, freeStep, robustEnvelope } from "./corridor-merge-envelopes.mjs";
import { compileSafeLines, lineReachable, safeLineOf } from "./corridor-merge-lines.mjs";
import { activeLocks, admits, commitLocks, lockFor, passageCommitments } from "./corridor-merge-locks.mjs";
import { LEAD_CONTROLS, oracleSceneJson } from "./corridor-merge-oracle.mjs";
import { footprint, footprintsOverlap, sweptPlanarFootprints } from "./planar-footprints.mjs";
import { dRead } from "./corridor-read-range-inventory.mjs";
import { PREDICATES as TICK_PREDICATES, tickInventoryInert } from "./corridor-tick-inventory.mjs";
import { compileRoutes } from "./route-geometry.mjs";

const DT = 0.1, TOL = 1e-8, REST = 1e-6;
export const LOOKAHEAD_HORIZON_STEPS = Math.ceil(K_MAX_SECONDS / DT);
export const W_S = 10; // H6: stand-off rest window (steps)
export const J_MAX = 4; // placeholder (4.2 cost table): joint re-searches per step
/** Per component and step (B_steps, B_cand) and per step (J_max; B_joint sized (J_max + C + 2) K_max, 4.2 rev 5.4-5.5). Deterministic counts only. */
export const defaultBudget = () => ({ steps: HARD_LIMIT * LOOKAHEAD_HORIZON_STEPS, candidates: HARD_LIMIT });
export const jointBudget = components => ({ steps: (J_MAX + components + 2) * 2 * LOOKAHEAD_HORIZON_STEPS, jMax: J_MAX }); // (J_max + C + 2)(K_max + P_J), P_J <= K_max (rev 5.6)
const SHAPE = corridorVehicleFootprint("car");
const HALF_M = SHAPE.length_m / 2;
const GAP_M = corridorVehicleSpacing("car").gap_m;
const CONSTANTS = carConstants();
const byId = (a, b) => (a.id < b.id ? -1 : Number(a.id !== b.id));
const byCodeUnit = (a, b) => (a < b ? -1 : Number(a !== b));
export const frameKey = frame => JSON.stringify([frame.events.map(event => JSON.stringify(event)).sort(), frame.observation.agents.toSorted(byId)]);

// --- scene geometry (corpus scenes on the oracle's world) -----------------------------------------------------------------------------------------------------------
const routeLanes = (map, lane) => {
  const lanes = new Map(map.lanes.map(row => [row.id, row]));
  const ids = [];
  for (let id = lane; id !== undefined; id = lanes.get(id).successors[0]) ids.push(id);
  return ids;
};
const sceneCache = new Map();
/** The scene of a corpus row on the oracle's world; `row.extraLanes` (lane rows) are added to the map (fixtures with geometrically separate traffic). */
export function sceneOf(row) {
  if (row.scene) return row.scene; // MZ-6: the live world's arbiter context carries its scene (arbiterScene)
  const key = JSON.stringify([row.id, row.vehicles, row.layout, row.approaches, row.approachLength, row.outLength, row.mode, row.hold, row.zone, row.extraLanes]);
  if (!sceneCache.has(key)) {
    const base = oracleSceneJson(row), corpus = corpusSceneJson(row);
    const json = row.extraLanes ? { ...base, map: { ...base.map, lanes: [...base.map.lanes, ...row.extraLanes] } } : base;
    sceneCache.set(key, arbiterScene({ json, corpusMap: corpus.map, vehicles: row.vehicles }));
  }
  return sceneCache.get(key);
}
/**
 * The arbiter's scene (MZ-6): `json` the scenario the world prepares (arbitrated zones removed), `corpusMap` the map WITH its merge zones (the arbiter config's zone
 * list), `vehicles` [[id, start lane]] for the bodies whose routes are known at the start (others use the route from their current lane, routeOf).
 */
export function arbiterScene({ json, corpusMap, vehicles }) {
  const corpus = { map: corpusMap };
  {
    const build = compileRoutes(json.map);
    const profile = corridorVehicleProfile("car");
    const table = compileSafeLines({ map: corpus.map, buildRoute: compileRoutes(corpus.map), shapeOf: () => ({ length_m: profile.length, width_m: profile.width }) });
    // upstream regions first (a zone whose target is another zone's approach)
    const zones = corpus.map.merge_zones.toSorted((a, b) => Number(a.approach_lane_ids.includes(b.target_lane_id)) - Number(b.approach_lane_ids.includes(a.target_lane_id)));
    const lanes = new Map(json.map.lanes.map(lane => [lane.id, lane]));
    const forward = new Map([...lanes.keys()].map(id => {
      const reach = new Set(), stack = [id];
      while (stack.length) { const at = stack.pop(); if (reach.has(at)) continue; reach.add(at); stack.push(...lanes.get(at).successors); }
      return [id, reach];
    }));
    const routeOf = new Map(json.map.lanes.map(lane => [lane.id, build(routeLanes(json.map, lane.id))]));
    const initial = vehicles.map(([id, lane]) => [id, routeLanes(json.map, lane)]);
    return { json, zones, table, lanes, forward, routeOf, routes: new Map(initial.map(([id, ids]) => [id, build(ids)])), build,
      learned: new Map(initial.map(([id, ids]) => [id, ids.join("\u0000")])) };
  }
}
/**
 * MZ-6 A6 (demand-fed involvement): a body's route is its own route lane ids in `world`. A body spawned after the scene was built (demand, a harness arrival, a spawn
 * inside a fork) gets its route when it first appears, and every route follows the world's if it changes (a reroute). The bodies the scene was built with start from
 * the first-successor chain of their lane (the corpus convention); where the world's route is the same chain, nothing changes. Deterministic: a route is a function
 * of the body's lane ids only, so the real world and its forks hold the same routes.
 */
function learnRoutes(scene, world, agents) {
  if (!agents.length) return;
  const ids = world.arbiterRouteLaneIds();
  for (const agent of agents) {
    const lanes = ids.get(agent.id);
    if (!lanes) continue;
    const key = lanes.join("\u0000");
    if (scene.learned.get(agent.id) === key) continue;
    scene.learned.set(agent.id, key);
    scene.routes.set(agent.id, scene.build(lanes));
  }
}
const whereOn = (route, agent) => {
  const part = route?.parts.find(entry => entry.segment.location.lane_id === agent.lane_id);
  return part ? { centre: part.offset + agent.s_m, laneStart: part.offset } : null;
};
const routeOfAgent = (scene, agent) => scene.routes.get(agent.id) ?? scene.routeOf.get(agent.lane_id);
const speedOf = agent => Math.hypot(...agent.velocity_mps);
// the pose of a body's centre at route coordinate s (polyline: the yaw of the span holding the centre, 4.3)
function poseAt(route, s) {
  for (const { offset, segment } of route.parts) for (const span of segment.spans) {
    if (s < offset + span.offset - 1e-9 || s > offset + span.end + 1e-9) continue;
    const along = s - offset - span.offset;
    return { position_m: span.start.map((value, axis) => value + along * span.direction[axis]), yaw: Math.atan2(span.direction[1], span.direction[0]), u: [span.direction[0], span.direction[1]] };
  }
  return null;
}

/**
 * THE single clone seam: { world } = world.fork({ covered }); throws CorridorForkRefused where the fork is refused. `scene` is not read: the fork carries the
 * world's own prepared scenario (every caller passes the scene the world was reset or restored from).
 */
export function cloneWorld(world, scene, { covered = FORK_COVERED } = {}) {
  return { world: world.fork({ covered }) };
}
/** The exact-checkpoint round trip (A16 (ii), MZ-7; not a clone seam): { world, checkpoint, observation }, the checkpoint restored into a fresh world. */
export function restoreClone(world, scene, { testUncontrolledSeams = true } = {}) {
  const checkpoint = world.checkpointExactFlow();
  const clone = new CorridorWorld({ testUncontrolledSeams });
  const observation = clone.restoreExactFlow(scene, checkpoint);
  return { world: clone, checkpoint, observation };
}
const forkRefusal = error => error instanceof CorridorForkRefused;
const checkpointRefusal = error => /does not support exact flow checkpoints|requires no physical actors/.test(error.message);

/**
 * The caps channel (the arbiter's output, 5.7, as external speed caps on the oracle world). `controls`: Map id -> [control], each { kind: "line" | "brake" | "slow" |
 * "hold" | "lead", line? or d, seam, preds? [{ j, jSeam }], releaseGap, forever?, c?, t? }; oracle member controls are accepted as they are. Event release at step start,
 * persistent in `released`. caps(agents, completed, step) -> Map id -> cap.
 */
export function createController({ controls, routes, released = new Set(), capability = CONSTANTS.capability, half = HALF_M }) {
  const caps = (agents, completed, step) => {
    const where = id => { const agent = agents.find(row => row.id === id); return agent ? whereOn(routes.get(id), agent) : null; };
    const result = new Map();
    const cap = (id, value) => result.set(id, Math.min(result.get(id) ?? Infinity, value));
    for (const [id, list] of controls) for (const [index, control] of list.entries()) {
      if (completed.has(id)) continue;
      const key = `${id}#${index}`; // MZ-6 (R4): `released` holds stable control keys (data), never object identities
      if (control.kind === "lead") { if (step < (control.from ?? 0) + control.t) cap(id, control.c); continue; } // LEAD: cap c for t steps from its commit step
      if (!released.has(key) && control.kind !== "hold" && !control.forever) {
        const clear = ({ j, jSeam }) => { const other = where(j); return other === null || completed.has(j) || other.centre - half >= jSeam + control.releaseGap; };
        if ((control.preds ?? [control]).every(clear)) released.add(key);
      }
      if (control.kind === "hold" ? step >= control.t : released.has(key)) continue;
      const self = where(id);
      if (self === null || self.laneStart >= control.seam) continue; // past its seam: a cap now would only stop it past the merge
      const front = self.centre + half, line = control.line ?? control.seam - control.d;
      cap(id, control.kind === "line" ? stationarySafeSpeed(Math.max(0, line - front), capability, DT, 1e-9) : control.kind === "slow" ? control.c : 0);
    }
    return result;
  };
  return { caps, released, controls, clone: () => createController({ controls, routes, released: new Set(released), capability, half }) };
}
const mergeCaps = (into, from) => { for (const [id, value] of from) into.set(id, Math.min(into.get(id) ?? Infinity, value)); return into; };
const capsOf = list => mergeCaps(new Map(), (list ?? []).map(({ agent_id, max_speed_mps }) => [agent_id, max_speed_mps]));
const asInput = caps => [...caps].map(([agent_id, max_speed_mps]) => ({ agent_id, max_speed_mps }));

// --- involvement and region problems (2.2) ------------------------------------------------------------------------------------------------------------------------------
/**
 * Per merge zone, the involved bodies at a step start (spec 2.2): the route reaches the target, not cleared (rear < seam + gap), and (a) the body overlaps the region
 * (front past seam - hold) or (c, rev 5.1 predictive) after one free step at hi_1 it could not stop before sigma. Returns [{ zone, bodies: [body] }] in zone order;
 * body = { id, approach, type, front, speed, capability, cruise, acceleration, sigma, seamFront, requestTick, reasons, kappa }.
 */
export function involvementOf(row, agents) {
  const { zones, table, routes } = sceneOf(row);
  return zones.map(zone => {
    const bodies = [];
    for (const agent of agents) {
      const route = routes.get(agent.id);
      if (!route) continue;
      const on = route.parts.find(entry => zone.approach_lane_ids.includes(entry.segment.location.lane_id));
      const into = route.parts.find(entry => entry.segment.location.lane_id === zone.target_lane_id);
      const here = whereOn(route, agent);
      if (!on || !into || here === null || here.centre - HALF_M >= into.offset + GAP_M) continue;
      const front = here.centre + HALF_M;
      if (front < on.offset) continue;
      const lane = on.segment.location.lane_id, speed = speedOf(agent), sigma = on.offset + safeLineOf(table, zone.target_lane_id, lane, "car");
      const reasons = [];
      if (front > into.offset - zone.hold_distance_m) reasons.push("a");
      const v1 = freeStep(speed, CONSTANTS.acceleration, 10, DT);
      if (!lineReachable({ front: front + v1 * DT, speed: v1, capability: CONSTANTS.capability, line: sigma, dt: DT, tolerance: TOL })) reasons.push("c");
      if (!reasons.length) continue;
      bodies.push({ id: agent.id, approach: lane, approachFront: front - on.offset, type: "car", front, speed, capability: CONSTANTS.capability, cruise: 10, acceleration: CONSTANTS.acceleration, sigma,
        seamFront: into.offset, requestTick: 1, reasons,
        kappa: lineReachable({ front, speed, capability: CONSTANTS.capability, line: sigma, dt: DT, tolerance: TOL }) ? 0 : 1 });
    }
    return { zone, bodies };
  });
}

/**
 * The region problems at a step start (tier-1 format, corridor-merge-arbiter): for each zone whose involved set holds two or more approaches, { target, approaches:
 * { lane: [body front first] }, dt, tolerance } with non-enumerable `bodies` (Map) and `queues` ([[ids]]).
 */
export function regionProblems(row, agents) {
  const problems = [];
  for (const { zone, bodies: involved } of involvementOf(row, agents)) {
    const approaches = Object.fromEntries(zone.approach_lane_ids.map(lane => [lane, []]));
    for (const body of involved) approaches[body.approach].push(body);
    // the queue order on an approach is the physical order (A6): by the front's position on the approach lane, since each body's route frame has its own upstream
    // offset (a route starts where the body entered the network); with every route starting on its approach (the corpus) this is the order by `front`
    for (const lane of Object.keys(approaches)) approaches[lane].sort((a, b) => b.approachFront - a.approachFront || byCodeUnit(a.id, b.id));
    if (Object.values(approaches).filter(queue => queue.length).length < 2) continue;
    const bodies = new Map(Object.values(approaches).flat().map(body => [body.id, body]));
    const queues = Object.values(approaches).map(queue => queue.map(body => body.id)).filter(queue => queue.length);
    problems.push(Object.defineProperties({ target: zone.target_lane_id, approaches, dt: DT, tolerance: TOL }, { bodies: { value: bodies }, queues: { value: queues } }));
  }
  return problems;
}

// --- actions and controls -------------------------------------------------------------------------------------------------------------------------------------------
const predsOf = (preds, bodies) => preds.map(j => ({ j, jSeam: bodies.get(j).seamFront }));
function controlFor(body, row, bodies) {
  if (row.lead) return { kind: "lead", c: row.lead.c, t: row.lead.t, from: row.lead.from }; // a P row under LEAD (Q12 option 1)
  if (row.action === "Y") return { kind: "line", line: row.line ?? body.sigma, seam: body.seamFront, preds: predsOf(row.predecessors, bodies), releaseGap: GAP_M };
  if (row.action === "Y_B") return { kind: "brake", seam: body.seamFront, preds: predsOf(row.predecessors, bodies), releaseGap: GAP_M };
  if (row.action === "B") return { kind: "brake", seam: body.seamFront, forever: true };
  return null;
}
/** The controls of plan rows [{ id, action, line, predecessors }] (P: none). */
export function controlsOf(problem, rows) {
  const controls = new Map();
  for (const row of rows) { const control = controlFor(problem.bodies.get(row.id), row, problem.bodies); if (control) controls.set(row.id, [control]); }
  return controls;
}
/** The controls of a tier-1 plan (Y rows: the line with release on P_i; P: none). */
export const tier1Controls = (problem, plan) => controlsOf(problem, plan.plan);
const reachable = body => lineReachable({ front: body.front, speed: body.speed, capability: body.capability, line: body.sigma, dt: DT, tolerance: TOL });
const yieldOf = body => reachable(body) ? "Y" : "Y_B";
const rowOf = (target, id, action, line, predecessors) => ({ id, target, action, line: action === "Y" ? line : null, predecessors: action === "Y" || action === "Y_B" ? predecessors.toSorted(byCodeUnit) : [] });

// the R2 key of each body (5.2): class 1 (a locked P) first, the lead-body arrival step (a follower never before the body ahead), request tick, id
function r2Keys(problem, locks) {
  const committed = new Set(locks ? passageCommitments(locks, problem.target) : []);
  const keys = new Map();
  for (const queue of problem.queues) {
    let ahead = -Infinity;
    for (const id of queue) {
      const body = problem.bodies.get(id);
      ahead = Math.max(ahead, arrivalStep({ front: body.front, speed: body.speed, cruise: body.cruise, acceleration: body.acceleration, seamFront: body.seamFront, dt: DT }));
      keys.set(id, [committed.has(id) ? 0 : 1, ahead, body.requestTick, id]);
    }
  }
  return keys;
}
const compareKey = (a, b) => { for (let index = 0; index < Math.min(a.length, b.length); index++) { if (a[index] < b[index]) return -1; if (a[index] > b[index]) return 1; } return a.length - b.length; };
/** Lexicographic comparison of candidate keys (exported for tests). */
export const compareCandidateKeys = compareKey;
function* interleavings(queues) {
  const live = queues.filter(queue => queue.length);
  if (!live.length) { yield []; return; }
  for (const [index, queue] of live.entries()) {
    const rest = live.map((other, at) => at === index ? other.slice(1) : other);
    for (const tail of interleavings(rest)) yield [queue[0], ...tail];
  }
}

/**
 * The tail (bodies behind the closed prefixes) placed after `prefixOrder` by the exact tier-1 DP (5.4, H17): state (placed per tail queue, last approach); a run follower
 * P, a run head Y(sigma) behind every earlier cross-approach body (P when there is none), feasible iff sigma is reachable and the lock admits it; the lexicographically
 * best order by R2 key with a feasible completion. Returns [{ id, action, predecessors }] or null (no tier-1 placement of the tail).
 */
export function placeTail(problem, prefixOrder, keys, locks = null) {
  const prefixSet = new Set(prefixOrder);
  const queues = problem.queues.map(queue => queue.filter(id => !prefixSet.has(id))).filter(queue => queue.length);
  const approach = id => problem.bodies.get(id).approach;
  const total = queues.reduce((sum, queue) => sum + queue.length, 0);
  const lastPrefix = prefixOrder.length ? approach(prefixOrder.at(-1)) : null;
  const placement = (id, placed, last) => {
    const preds = placed.filter(other => approach(other) !== approach(id));
    const action = last === approach(id) || !preds.length ? { action: "P", predecessors: [] } : { action: "Y", predecessors: preds };
    const body = problem.bodies.get(id);
    if (action.action === "Y" && !reachable(body)) return null;
    const lock = locks ? lockFor(locks, id, problem.target) : null;
    if (lock && !admits(lock, { action: action.action, line: body.sigma })) return null;
    return action;
  };
  const memo = new Map();
  const placedOf = k => [...prefixOrder, ...k.flatMap((count, q) => queues[q].slice(0, count))];
  const feasible = (k, last) => {
    if (k.reduce((sum, count) => sum + count, 0) === total) return true;
    const key = `${k.join(",")}|${last}`;
    if (memo.has(key)) return memo.get(key);
    let result = false;
    for (let q = 0; q < queues.length && !result; q++) {
      if (k[q] === queues[q].length) continue;
      const id = queues[q][k[q]];
      // the placed set of a DP state is the prefix plus the first k_q of each tail queue (order-free for P_i)
      if (!placement(id, placedOf(k), last)) continue;
      const next = [...k]; next[q]++;
      result = feasible(next, approach(id));
    }
    memo.set(key, result);
    return result;
  };
  const k = queues.map(() => 0);
  if (!feasible(k, lastPrefix)) return null;
  const rows = [];
  let last = lastPrefix;
  while (rows.length < total) {
    const heads = queues.map((queue, q) => ({ q, id: queue[k[q]] })).filter(head => head.id !== undefined).sort((a, b) => compareKey(keys.get(a.id), keys.get(b.id)));
    let chosen = null;
    for (const head of heads) {
      const action = placement(head.id, placedOf(k), last);
      if (!action) continue;
      const next = [...k]; next[head.q]++;
      if (!feasible(next, approach(head.id))) continue;
      chosen = { head, action };
      break;
    }
    if (!chosen) throw new Error("C-MZ1 tail DP: a feasible state has no feasible successor");
    k[chosen.head.q]++;
    last = approach(chosen.head.id);
    rows.push({ id: chosen.head.id, ...chosen.action });
  }
  return rows;
}

function prefixOrders(problem, first, locks) {
  const prefix = first.diagnostics?.["arbitration.prefix"] ?? {};
  const prefixQueues = problem.queues.map(queue => queue.slice(0, (prefix[problem.bodies.get(queue[0]).approach] ?? []).length));
  const keys = r2Keys(problem, locks);
  const orders = [...interleavings(prefixQueues)].map(order => ({ order, key: order.map(id => keys.get(id)).flat() })).sort((a, b) => compareKey(a.key, b.key));
  return { orders, keys };
}
function shapeOf(problem, order) {
  const approach = id => problem.bodies.get(id).approach;
  return order.map((id, index) => {
    const preds = order.slice(0, index).filter(other => approach(other) !== approach(id));
    const head = index > 0 && approach(order[index - 1]) !== approach(id);
    return { id, preds, options: head ? ["P", yieldOf(problem.bodies.get(id))] : ["P"] };
  });
}

/** The tier-2 candidate count (5.4: before enumerating; tail placements are fixed per prefix order). */
export function tier2Count(problem, first, locks = null) {
  const { orders } = prefixOrders(problem, first, locks);
  let count = 0;
  for (const { order } of orders) count += shapeOf(problem, order).reduce((product, row) => product * row.options.length, 1);
  return count;
}

/** Tier-2 candidates in lexicographic order: { label, order, actions, rows, controls, key, admitted } (`admitted`: every row admitted by the active locks). */
export function* tier2Candidates(problem, first, locks = null) {
  const { orders, keys } = prefixOrders(problem, first, locks);
  for (const { order: prefixOrder } of orders) {
    const shape = shapeOf(problem, prefixOrder), pick = shape.map(() => 0);
    for (;;) {
      const prefixRows = shape.map((row, index) => ({ id: row.id, action: row.options[pick[index]], predecessors: row.options[pick[index]] === "P" ? [] : row.preds }));
      const tail = placeTail(problem, prefixOrder, keys, locks);
      if (tail) {
        const all = [...prefixRows, ...tail];
        const rows = all.map(row => rowOf(problem.target, row.id, row.action, problem.bodies.get(row.id).sigma, row.predecessors));
        const admitted = !locks || rows.every(row => admits(lockFor(locks, row.id, problem.target), row));
        const order = all.map(row => row.id), actions = all.map(row => row.action);
        yield { label: `${order.join(">")} ${order.map((id, index) => `${id}:${actions[index]}`).join(" ")}`, order, actions, rows, controls: controlsOf(problem, rows),
          key: [...order.flatMap(id => keys.get(id)), ...actions.map(action => action === "P" ? 0 : 1)], admitted };
      }
      let digit = pick.length - 1;
      while (digit >= 0 && pick[digit] === shape[digit].options.length - 1) pick[digit--] = 0;
      if (digit < 0) break;
      pick[digit]++;
    }
  }
}

// --- LEAD (Q12 option 1, user decision 2026-12-03; spec 14) ---------------------------------------------------------------------------------------------------------
/**
 * The LEAD grid: rev 4's AL (12.5), F's leader timing of the order's first body, cap c for t in {2, 4, 7, 10, 15} steps, from corridor-merge-oracle LEAD_CONTROLS (the
 * same values in the same order: c ascending, then t ascending) without c = 0: c in {2, 5, 8} m/s, 15 entries. c = 0 is excluded by the controller's ruling of
 * 2026-12-03: the user approved "the priority car keeps moving at a capped speed"; a cap of 0 for t steps stops the priority car, so it is not LEAD as signed.
 */
export const LEAD_GRID = Object.freeze(LEAD_CONTROLS.filter(control => control && control.c > 0).map(({ c, t }) => Object.freeze({ c, t })));
/**
 * LEAD candidates of one search (spec 14, Q12 option 1): every A candidate (tier2Candidates, in its lexicographic order) with its first body of pi proceeding under the
 * cap c for t steps from the commit step `step`, for each (c, t) of LEAD_GRID in order; the rest of the plan is the A candidate's own. The first body of pi is always a P
 * row (it has no predecessor), and stays a P row for the locks (a passage commitment under a temporary cap). Key: the A candidate's key, then 1 (LEAD after A), then
 * the grid index.
 */
export function* leadCandidates(problem, candidates, step) {
  for (const candidate of candidates) for (const [index, { c, t }] of LEAD_GRID.entries()) {
    const first = candidate.order[0];
    if (candidate.rows.find(row => row.id === first).action !== "P") throw new Error(`C-MZ1 LEAD: the first body ${first} of ${candidate.label} is not a P row`);
    const rows = candidate.rows.map(row => row.id === first ? { ...row, lead: Object.freeze({ c, t, from: step }) } : row);
    yield { ...candidate, label: `${candidate.label} ${first}:LEAD(${c},${t})`, rows, controls: controlsOf(problem, rows), lead: { id: first, c, t }, key: [...candidate.key, 1, index] };
  }
}
/** Whether a search's A candidates prove the plan unable to complete (the LEAD trigger, spec 14): every candidate tried and rejected (contact, overlap or model
 *  physical overrun). An unknown end (K_max, budget, hard limit, inconclusive, fork refusal), an untried candidate or no candidate at all is not a trigger. The prototype
 *  has no "proven stand-off" verdict: a stand-off end is either a held_rest certificate (verified) or unknown, so it never triggers here. */
export const leadTriggered = (stat, candidateCount) => !stat.verified && stat.unknown === null && candidateCount > 0 && stat.tried === candidateCount &&
  Object.values(stat.rejected).reduce((sum, count) => sum + count, 0) === candidateCount;

/**
 * The 5.4 no-enumeration shape (hard limit, unknown, an undecided component in the joint check): existing locks kept as they are; every unlocked body yields to every
 * earlier-by-R2 body of another approach (Y(sigma) if reachable, else Y_B); a body with none proceeds. Returns plan rows.
 */
export function unknownShape(problem, locks = null) {
  const keys = r2Keys(problem, locks), rows = [];
  const all = [...problem.bodies.values()];
  for (const body of all) {
    const lock = locks ? lockFor(locks, body.id, problem.target) : null;
    if (lock && lock.action !== "P" && lock.action !== "B") { rows.push(rowOf(problem.target, body.id, lock.action, lock.line, [...lock.predecessors])); continue; }
    const earlier = all.filter(other => other.approach !== body.approach && compareKey(keys.get(other.id), keys.get(body.id)) < 0).map(other => other.id);
    rows.push(rowOf(problem.target, body.id, earlier.length ? yieldOf(body) : "P", body.sigma, earlier));
  }
  return rows;
}
/** The 5.4 shape's controls (kept under its old name for the round-1 callers). */
export const fallbackControls = (problem, locks = null) => controlsOf(problem, unknownShape(problem, locks));

// --- tier 3 (5.5; rev 5.7 F1: command-faithful envelopes) -------------------------------------------------------------------------------------------------------------
/**
 * The command-faithful envelope of one tier-3 row (rev 5.7, F1): front positions lo/hi and speeds, k = 0..K. A B or Y_B row is the controller's brake control (cap 0,
 * `createController`): it acts only while the body is upstream of its release point, i.e. while its centre is before the seam (the controller stops capping once the
 * body's lane starts at or past the seam). Under the cap the engine brakes at capability (lo = hi). Past the release the body is uncapped: hi is the free rollout; lo
 * keeps braking only when `braked` (an engine rule other than the released cap can still brake it: a possible leader or a harness level), else lo is the free rollout
 * too. A Y_B row is also released when its predecessors clear: hi from `releaseHi` (the earliest step they can), lo never by that route (conservative). A P row is
 * uncapped from k = 0 (the harness level `cap` acts at k = 0 only, as in the robust envelope).
 */
export function commandEnvelope(body, { kind, cap = Infinity, K, releaseHi = Infinity, braked = true }) {
  const lo = [body.front], hi = [body.front], loSpeed = [body.speed], hiSpeed = [body.speed];
  const capped = (front, k, release) => kind !== "P" && front - HALF_M < body.seamFront && k < release;
  const free = (v, k) => freeStep(v, body.acceleration, body.cruise, DT, k === 0 ? cap : Infinity, body.capability);
  const brake = v => brakingStep(v, body.capability, body.cruise, DT);
  let releasedAt = null;
  for (let k = 0; k < K; k++) {
    const loCapped = capped(lo[k], k, Infinity), hiCapped = capped(hi[k], k, releaseHi);
    if (!hiCapped && releasedAt === null && kind !== "P") releasedAt = k;
    const vLo = loCapped || braked ? brake(loSpeed[k]) : free(loSpeed[k], k);
    const vHi = hiCapped ? brake(hiSpeed[k]) : free(hiSpeed[k], k);
    loSpeed.push(vLo); lo.push(lo[k] + vLo * DT);
    hiSpeed.push(vHi); hi.push(Math.max(hi[k] + vHi * DT, lo[k + 1]));
  }
  return { lo, hi, loSpeed, hiSpeed, releasedAt };
}
const firstReach = (front, speeds, line) => { let x = front; if (x >= line) return 0; for (let k = 0; k < speeds.length; k++) { x += speeds[k] * DT; if (x >= line - TOL) return k + 1; } return Infinity; };
const rollout = (speed, K, next) => { const out = []; let v = speed; for (let k = 0; k < K; k++) { v = next(v, k); out.push(v); } return out; };
/**
 * Leader exclusion (rev 5.7 F1, heuristic H22, flagged): can agent j be ahead of problem body i on a lane of i's route within K steps (so that car-following, an engine
 * rule other than the arbiter's cap, may brake i)? Same current lane: j's centre ahead. Otherwise, at the first lane L the two routes share ahead of both: j already on
 * L while i is not: yes; i already on L while j is not: no; else yes iff j's earliest front arrival at L (its free rollout, or the braking rollout under a B row) is no
 * later than one step after i's latest (braking at capability; never if i stops first). No shared lane ahead: no.
 */
function leaderPossible(row, agents, i, j, actionOf, K) {
  const scene = sceneOf(row);
  const ai = agents.find(agent => agent.id === i.id), aj = agents.find(agent => agent.id === j);
  if (!ai || !aj) return true;
  const ri = routeOfAgent(scene, ai), rj = routeOfAgent(scene, aj);
  const hi_ = whereOn(ri, ai), hj = whereOn(rj, aj);
  if (!hi_ || !hj) return true;
  if (ai.lane_id === aj.lane_id) return hj.centre > hi_.centre;
  const from = (route, lane) => route.parts.slice(route.parts.findIndex(part => part.segment.location.lane_id === lane));
  const ahead = new Map(from(rj, aj.lane_id).map(part => [part.segment.location.lane_id, part.offset]));
  const shared = from(ri, ai.lane_id).find(part => ahead.has(part.segment.location.lane_id));
  if (!shared) return false;
  const lane = shared.segment.location.lane_id, frontI = hi_.centre + HALF_M, frontJ = hj.centre + HALF_M;
  const lineI = shared.offset, lineJ = ahead.get(lane);
  const onI = ai.lane_id === lane, onJ = aj.lane_id === lane;
  if (onJ && !onI) return true;
  if (onI && !onJ) return false;
  const speedJ = speedOf(aj), speedI = speedOf(ai);
  const late = firstReach(frontI, rollout(speedI, K, v => brakingStep(v, i.capability, i.cruise, DT)), lineI);
  const action = actionOf.get(j);
  const seamJ = lineJ; // j's release point is its own seam (the start of the shared lane on its route)
  let x = frontJ;
  const early = firstReach(frontJ, rollout(speedJ, K, (v, k) => {
    const capped = action === "B" && x - HALF_M < seamJ;
    const next = capped ? brakingStep(v, CONSTANTS.capability, 10, DT) : freeStep(v, CONSTANTS.acceleration, 10, DT);
    x += next * DT;
    return next;
  }), lineJ);
  return early <= late + 1;
}
const envelopeCache = new WeakMap();
// per step k = 1..K, the swept planar boxes of the body's command-faithful occupancy [lo_{k-1}, hi_k] (centres) and the speed bounds at k
function robustBoxes(problem, row, body, spec, K) {
  let cache = envelopeCache.get(problem);
  if (!cache) envelopeCache.set(problem, cache = new Map());
  const key = `${body.id}|${spec.kind}|${K}|${spec.cap ?? Infinity}|${spec.releaseHi ?? Infinity}|${spec.braked}`;
  if (cache.has(key)) return cache.get(key);
  const route = sceneOf(row).routes.get(body.id);
  const envelope = commandEnvelope(body, { ...spec, K });
  const steps = [];
  for (let k = 1; k <= K; k++) {
    const from = envelope.lo[k - 1] - HALF_M, to = Math.min(envelope.hi[k] - HALF_M, route.length - HALF_M);
    const boxes = from > to ? [] : sweptPlanarFootprints(route, SHAPE, { start_s_m: from, end_s_m: to });
    steps.push({ boxes, speeds: [envelope.loSpeed[k], envelope.hiSpeed[k]], pose: poseAt(route, Math.min(envelope.hi[k], route.length) - HALF_M) });
  }
  const result = { steps, envelope };
  cache.set(key, result);
  return result;
}
/**
 * The envelope specs of a plan's rows (rev 5.7 F1): kind, the harness cap, Y_B's earliest release by its predecessors (rear past seam + gap on their hi), and `braked`
 * (a harness level holds the body, or another snapshot agent can lead it: H22). Without `agents` every body is braked (the plain robust lo).
 */
function envelopeSpecs(problem, row, rows, { K, caps, agents }) {
  const actionOf = new Map(rows.map(entry => [entry.id, entry.action]));
  const specs = new Map(), hiOf = new Map();
  for (const entry of rows) {
    const body = problem.bodies.get(entry.id);
    if (!body) continue;
    const kind = entry.action === "P" ? "P" : entry.action === "Y_B" ? "Y_B" : "B";
    const braked = caps.has(body.id) || !agents || agents.some(agent => agent.id !== body.id && leaderPossible(row, agents, body, agent.id, actionOf, K));
    let releaseHi = Infinity;
    if (kind === "Y_B") releaseHi = Math.max(0, ...entry.predecessors.map(j => {
      const pred = problem.bodies.get(j), hi = hiOf.get(j);
      if (!pred || !hi) return 0;
      const k = hi.findIndex(front => front - SHAPE.length_m >= pred.seamFront + GAP_M - TOL);
      return k < 0 ? Infinity : k;
    }));
    const spec = { kind, cap: caps.get(body.id) ?? Infinity, releaseHi, braked };
    specs.set(body.id, spec);
    hiOf.set(body.id, commandEnvelope(body, { ...spec, K }).hi);
  }
  return specs;
}
// the worst-case normal closing speed of a touching pair at step k (stated estimate, flagged): max over the speed bounds of the closing rate along the line of poses
function closing(a, b) {
  if (!a.pose || !b.pose) return Infinity;
  const dx = b.pose.position_m[0] - a.pose.position_m[0], dy = b.pose.position_m[1] - a.pose.position_m[1], norm = Math.hypot(dx, dy);
  let worst = 0;
  for (const va of a.speeds) for (const vb of b.speeds) {
    const wx = vb * b.pose.u[0] - va * a.pose.u[0], wy = vb * b.pose.u[1] - va * a.pose.u[1];
    worst = Math.max(worst, norm < 1e-9 ? Math.hypot(wx, wy) : Math.max(0, -(wx * dx + wy * dy) / norm));
  }
  return worst;
}
/** Tier-3 evaluation of a plan on the command-faithful envelopes (rev 5.7 F1): { maxClosing, earliestImpact, touching: [[i, j, k]] } over cross-approach pairs (4.4). */
export function robustEvaluate(problem, row, rows, { K = 120, caps = new Map(), agents = null } = {}) {
  let maxClosing = 0, earliestImpact = Infinity;
  const touching = [], specs = envelopeSpecs(problem, row, rows, { K, caps, agents });
  for (let index = 0; index < rows.length; index++) for (let other = index + 1; other < rows.length; other++) {
    const a = problem.bodies.get(rows[index].id), b = problem.bodies.get(rows[other].id);
    if (a.approach === b.approach) continue;
    const ea = robustBoxes(problem, row, a, specs.get(a.id), K).steps;
    const eb = robustBoxes(problem, row, b, specs.get(b.id), K).steps;
    for (let k = 0; k < K; k++) {
      if (!ea[k].boxes.some(x => eb[k].boxes.some(y => footprintsOverlap(x, y)))) continue;
      if (!touching.some(([i, j]) => i === a.id && j === b.id)) touching.push([a.id, b.id, k + 1]);
      earliestImpact = Math.min(earliestImpact, k + 1);
      maxClosing = Math.max(maxClosing, closing(ea[k], eb[k]));
    }
  }
  return { maxClosing, earliestImpact, touching };
}
/** Tier 3 (5.5) over the closed prefixes, the tail placed after them by the tier-1 DP; potential-contact wait-for edges of every B row (diagnostic, rev 5.4). */
export function tier3Plan(problem, first, row, { caps = new Map(), K = 120, agents = null } = {}) {
  const prefix = first.diagnostics?.["arbitration.prefix"] ?? {};
  const component = Object.fromEntries(Object.entries(prefix).filter(([, ids]) => ids.length).map(([lane, ids]) => [lane, ids.map(id => problem.bodies.get(id))]));
  const result = tier3(component, { target: problem.target, evaluate: plan => robustEvaluate(problem, row, plan, { K, caps, agents }) });
  if (result.status !== "plan") return { status: result.status, rows: unknownShape(problem), edges: [] };
  const keys = r2Keys(problem, null);
  const tail = placeTail(problem, [...result.order], keys) ?? [];
  const rows = [...result.plan.map(entry => rowOf(problem.target, entry.id, entry.action, null, [...entry.predecessors])),
    ...tail.map(entry => rowOf(problem.target, entry.id, entry.action, problem.bodies.get(entry.id).sigma, entry.predecessors))];
  // a B body gets an edge to every component body it would touch if it proceeded (robust envelopes, as tier 3 measures it)
  const edges = [];
  for (const b of result.plan.filter(entry => entry.action === "B")) {
    const proceeding = result.plan.map(entry => entry.id === b.id ? { ...entry, action: "P" } : entry);
    for (const [i, j] of robustEvaluate(problem, row, proceeding, { K, caps, agents }).touching) {
      const to = i === b.id ? j : j === b.id ? i : null;
      if (to) edges.push([b.id, to, "potential_contact"]);
    }
  }
  return { status: "plan", rows, edges, maxClosing: result.maxClosing, earliestImpact: result.earliestImpact, candidates: result.candidates };
}

// --- one-shot commands (4.2 (2), rev 5.2-5.5) -----------------------------------------------------------------------------------------------------------------------
/** A consumed/pending record over a harness schedule [{ tick, id, arrival }] (tick = the step index it fires at). `fired` counts firings in this world. */
export function createLedger(schedule = [], consumed = new Set()) {
  const fired = new Map();
  return {
    schedule, consumed, fired,
    /** The commands pending for `step` (not consumed); marks them consumed and counts the firing. A fork never asks for a later tick. */
    take(step) {
      const due = schedule.filter(command => command.tick === step && !consumed.has(command.id));
      for (const command of due) { consumed.add(command.id); fired.set(command.id, (fired.get(command.id) ?? 0) + 1); }
      return due;
    },
    fork: () => createLedger(schedule, new Set(consumed)),
  };
}
const withCommands = (input, due) => due.length ? { ...input, arrivals: due.map(command => command.arrival) } : input;
/**
 * One step of a world driven by the arbiter (MZ-6, plan rev 3, 2.2): the harness levels go in as speed_caps, the arbiter's caps on the world's own arbiter channel
 * (stepWithArbiterCaps; motion uses min of the two, exactly as the merged speed_caps map this prototype passed before MZ-6). Every step of the prototype, its
 * lookaheads, probes and fixed-plan plays goes through here, so the live world's frames (its internal arbiter uses the same channel) and these are alike.
 */
// a step without harness levels sends no speed_caps key (A6: a rule-controlled corridor accepts only empty actions; its arbiter caps use their own channel)
// MZ-6 Stage B (B3, spec 5.7 (4)): `members` are the step's component members (membersOf the step-start agents); their sweeps are pre-written and they read only the
// rows below the visibility boundary, in the live world and in every prototype or fork step alike
const stepDriven = (world, levels, arbiterCaps, due = [], members = null) =>
  world.stepWithArbiterCaps(withCommands(levels.size ? { speed_caps: asInput(levels) } : {}, due), arbiterCaps, members);
/** MZ-6 Stage B (B3): the component members at a step start, the involved bodies of every region problem (spec 2.2, 5.7 (4)). */
export function membersOf(row, agents) {
  return new Set(regionProblems(row, agents).flatMap(problem => [...problem.bodies.keys()]));
}

// --- dependency closure, reach sets, writer logs (4.2 (4), rev 5.4-5.5) ---------------------------------------------------------------------------------------------
// W-bar: lanes the body can occupy over the remaining horizon (its forward lane graph); R-bar: W-bar plus every lane merging into one of them (lane-level d_read)
function bounds(scene, agent) {
  const write = scene.forward.get(agent.lane_id) ?? new Set([agent.lane_id]);
  const read = new Set(write);
  for (const lane of scene.lanes.values()) if (lane.successors.some(next => write.has(next))) read.add(lane.id);
  return { read, write };
}
const meets = (a, b) => { for (const value of a) if (b.has(value)) return true; return false; };
/**
 * The dependency closure of `seed` (ids) at a step start: units = region problems (bodies) and every uninvolved body alone; a unit joins when it shares a body with the
 * closure or its read/write bounds meet the closure's. Returns { ids: Set, lanes: Set (the closure's W-bar), reads: Set }.
 */
export function dependencyClosure(row, agents, seed) {
  const scene = sceneOf(row);
  const units = regionProblems(row, agents).map(problem => [...problem.bodies.keys()]);
  const inUnit = new Set(units.flat());
  for (const agent of agents) if (!inUnit.has(agent.id)) units.push([agent.id]);
  const byIdMap = new Map(agents.map(agent => [agent.id, agent]));
  const ids = new Set([...seed].filter(id => byIdMap.has(id))), lanes = new Set(), reads = new Set();
  const absorb = unit => { for (const id of unit) { ids.add(id); const b = bounds(scene, byIdMap.get(id)); b.write.forEach(lane => lanes.add(lane)); b.read.forEach(lane => reads.add(lane)); } };
  absorb([...ids]);
  for (let changed = true; changed;) {
    changed = false;
    for (const unit of units) {
      if (unit.every(id => ids.has(id))) continue;
      const shares = unit.some(id => ids.has(id));
      const touches = unit.some(id => { const b = bounds(scene, byIdMap.get(id)); return meets(b.write, reads) || meets(b.read, lanes); });
      if (shares || touches) { absorb(unit); changed = true; }
    }
  }
  return { ids, lanes, reads };
}
/** A writer log per lane (bodies that have occupied it in this world so far), and the model rows_read check of A16 (i) 6. */
function createWriterLog() {
  const log = new Map();
  return {
    log,
    record(agents) { for (const agent of agents) { if (!log.has(agent.lane_id)) log.set(agent.lane_id, new Set()); log.get(agent.lane_id).add(agent.id); } },
    violations(row, agents, members, closure) {
      const scene = sceneOf(row);
      let count = 0;
      for (const agent of agents) if (members.has(agent.id)) for (const lane of bounds(scene, agent).read) for (const writer of log.get(lane) ?? []) if (!closure.ids.has(writer) && agents.some(other => other.id === writer)) count++;
      return count;
    },
    clone() { const copy = createWriterLog(); for (const [lane, ids] of log) copy.log.set(lane, new Set(ids)); return copy; },
  };
}
// the geometric reach set of a lane (rev 5.5): the swept footprints, inflated by the half-width, of every forward lane path from it
const reachCache = new Map();
function reachOfLane(row, laneId) {
  const scene = sceneOf(row), key = `${JSON.stringify([row.id, row.extraLanes])}|${laneId}`;
  if (!reachCache.has(key)) {
    const route = scene.routeOf.get(laneId);
    reachCache.set(key, sweptPlanarFootprints(route, SHAPE, { padding_m: SHAPE.width_m / 2 }));
  }
  return reachCache.get(key);
}
// the closure's geometry: each closure body's footprint, and for each member its path to its sigma line, widened by `padding` (d_read) on every side
function closureGeometry(row, agents, closure, members, padding = 0) {
  const scene = sceneOf(row), boxes = [];
  for (const agent of agents) {
    if (!closure.ids.has(agent.id)) continue;
    const route = routeOfAgent(scene, agent), here = whereOn(route, agent);
    if (!here) continue;
    let end = here.centre;
    if (members.has(agent.id)) for (const { bodies } of involvementOf(row, [agent])) for (const body of bodies) end = Math.max(end, body.sigma - HALF_M);
    boxes.push(...sweptPlanarFootprints(route, SHAPE, { start_s_m: here.centre, end_s_m: end, padding_m: padding }));
  }
  return boxes;
}

// --- held_rest: the tick-dependency inventory (condition 3) and the certificate -------------------------------------------------------------------------------------
/**
 * The tick-dependency inventory (rev 5.4): each entry with its inertness predicate over the fork's scene and checkpoint; `inert: null` = no predicate (undecidable).
 * The engine-wide entry is null in mode "certified" (round 2: held_rest never applies); mode "audited" evaluates it as TICK_AUDIT (the linted inventory of every
 * tick read of the step, corridor-tick-inventory.mjs, A16 (i) 5). The feature entries apply in every mode (extra conditions next to the audit).
 */
export const TICK_INVENTORY = Object.freeze([
  // integration round 2: absent, or steady over the hold (corridor-tick-inventory steadySignals: one interval per group over the window, no edge, no fault)
  { entry: "signal plans (cycle, offset, phase timers, override expiry), signal faults", inert: ({ json, checkpoint }) => TICK_PREDICATES.steadySignals({ json, checkpoint }, null, Infinity) },
  { entry: "closure schedules (controls.at(tick))", inert: ({ json }) => !json.closures?.length },
  { entry: "scheduled demand and entrance queues (spawn ticks)", inert: ({ json, checkpoint }) => !json.arrivals?.length && !checkpoint.pending.length },
  { entry: "parking timers", inert: ({ json }) => json.parking === undefined },
  { entry: "walkers and crossings", inert: ({ json }) => json.pedestrians === undefined },
  { entry: "weather (tick-keyed optical transmission)", inert: ({ json }) => json.weather === undefined },
  { entry: "driver visibility sampling (tick-keyed)", inert: ({ json }) => json.driver_visibility === undefined },
  { entry: "driver response timers", inert: ({ json }) => json.driver_response === undefined },
  { entry: "delayed sensor samples", inert: ({ json }) => json.range_sensors === undefined },
  { entry: "emergency response and signal plans", inert: ({ json }) => json.emergency_response === undefined },
  { entry: "congestion rerouting (tick modulo interval)", inert: ({ json }) => json.manifest.closed_loop.congestion_routing === undefined },
  { entry: "queue-start hold ('when asked')", inert: ({ json }) => json.manifest.closed_loop.queue_start_response === undefined },
  { entry: "incident, contact, overrun and onset records keyed by tick", inert: ({ checkpoint }) => !checkpoint.road_incidents && !checkpoint.contact_incidents &&
    !checkpoint.pending_contact_events && !checkpoint.box_blocks && !checkpoint.taker_history && !checkpoint.path_holds && !checkpoint.yellow_go && !checkpoint.region_owners &&
    !checkpoint.crossing_overruns && !checkpoint.runner_onsets && !checkpoint.overrun_episodes?.open?.length },
  { entry: "arbiter locks keyed on since (age)", inert: () => true }, // corridor-merge-locks: holds() reads involvement and clearance only, never since
  { entry: "liveness timers W_s, T_s", inert: () => true }, // diagnostics only (section 7), they gate no motion
  { entry: "engine-wide audit: every tick read of the step through an inventoried accessor (lint)", inert: null }, // mode "audited": TICK_AUDIT
]);
/** The read-range inventory d_read (rev 5.5) in mode "certified": undecidable (round 2). Mode "audited" uses READ_RANGE_AUDIT. */
export const READ_RANGE_INVENTORY = Object.freeze({ audited: null });
/** Condition 3's engine-wide entry in mode "audited" (A16 (i) 5): every inventoried tick read inert over the hold. */
export const TICK_AUDIT = Object.freeze({ entry: "engine-wide tick inventory (corridor-tick-inventory.mjs, linted)", inert: tickInventoryInert });
/** Condition 2's read range in mode "audited" (A16 (i) 6): d_read of corridor-read-range-inventory.mjs, linted by corridor-read-range-inventory.test.mjs. */
export const READ_RANGE_AUDIT = Object.freeze({ dRead });
/**
 * The shared-key inventory (rev 5.6): every shared, non-spatial piece of forked state with its key class and its future read/write bound. The exact checkpoint's
 * top-level fields and the arbiter's state fields are linted against it (corridor-merge-lookahead.test.mjs); a field missing from it is a key of EVERY component, so the
 * closure becomes the whole world.
 */
export const SHARED_KEY_INVENTORY = Object.freeze({
  // the world's complete data state as the certificate reads it (corridor-world.mjs forkStateForTest, integration round 2; was the exact checkpoint's fields)
  tick: { class: "counter", bound: "the step counter; excluded from the state comparison" }, cursor: { class: "counters", bound: "the scheduled-arrival cursor: advanced by scheduled arrivals only (demand rules)" },
  queues: { class: "spawns", bound: "per entrance lane: the lane's reach set (condition 2 checks each queued request)" },
  pending: { class: "counters", bound: "per vehicle type: the count of scheduled arrivals not yet released (demand rules)" },
  agents: { class: "bodies", bound: "per body (spatial: occupancy through its envelope)" },
  reservedIds: { class: "counters", bound: "id registry: written by arrivals only (one-shot inputs), read by arrivals only" },
  physicalActors: { class: "physical", bound: "refused when non-empty (condition 2)" }, detached: { class: "physical", bound: "refused when non-empty (condition 2)" },
  separatedRiders: { class: "physical", bound: "refused when non-empty (condition 2)" }, surface: { class: "physical", bound: "refused when non-empty (condition 2)" },
  road: { class: "episodes", bound: "per incident lane: bodies whose envelope reaches it" },
  traffic: { class: "gates", bound: "per lane and signal group: closed lanes and signal states, a function of the control schedule (condition 3)" },
  boxBlocks: { class: "holds/lines", bound: "per body and box" }, runnerOnsets: { class: "episodes", bound: "per body" }, crossingOverruns: { class: "episodes", bound: "per body" },
  pathHolds: { class: "holds/lines", bound: "per body and path region" }, regionOwners: { class: "owners/reservations", bound: "per region: every body whose envelope enters it" },
  // merges of g27-1b-fork-f2-ccd1 (item 4 / round 6 I2, table 4.8): the per-pair onset proof's cause starts and epochs and the restore cause (agent id -> cause tick;
  // cause tick -> agent id -> step-start state; restored ids, bounds and leaders); the C1 supplement's bare-seam stand-offs (one merge_standoff per episode)
  causeStarts: { class: "episodes", bound: "per body" }, leaderCauseStarts: { class: "episodes", bound: "per body" },
  causeEpochs: { class: "episodes", bound: "per cause tick: every body present at it" },
  restoredIds: { class: "episodes", bound: "per body (the ids a restore imported, while present)" }, restoreBounds: { class: "episodes", bound: "per body" },
  restoreLeaders: { class: "episodes", bound: "per body" }, bareStandoffs: { class: "holds/lines", bound: "per bare seam: its contenders" },
  takerHistory: { class: "episodes", bound: "per body" }, contactIncidents: { class: "episodes", bound: "per contact pair (its bodies)" },
  pendingContactEvents: { class: "episodes", bound: "per contact pair" }, onsetFacts: { class: "episodes", bound: "per body and per closed lane" },
  overrun: { class: "episodes", bound: "per body (known / open / infeasible / exogenous_open lists keyed by agent id)" },
  yellowGo: { class: "gates", bound: "per signal group: every body approaching its stop lines" }, incidentPairs: { class: "episodes", bound: "per body" },
  emergency: { class: "emergency", bound: "per emergency vehicle (emergency feature: d_read and tick rules)" },
  emergencyJunctionRequests: { class: "emergency", bound: "per junction request (emergency feature)" }, emergencySignalPriority: { class: "emergency", bound: "per signal group (emergency feature)" },
  driverResponse: { class: "timers", bound: "per body (driver-response feature: tick rules)" }, driverResponseSamples: { class: "timers", bound: "per body (driver-response feature)" },
  pedestrianVisits: { class: "walkers", bound: "per boundary pedestrian (walker feature: d_read and tick rules)" },
  parking: { class: "facilities", bound: "per facility (parking feature: tick rules)" }, sensors: { class: "sensors", bound: "per sensor (sensor feature: d_read and tick rules)" },
  controls: { class: "gates", bound: "per single-lane section and unsignalized junction group (stop-control and single-lane features: d_read and tick rules)" },
  // the arbiter's state (this module)
  locks: { class: "locks", bound: "per (body, target): the bodies of the target's region problem" },
  plans: { class: "holds/lines", bound: "per target: the region's members (controls, end tick, reference frames)" },
  // RNG: createEngineStream draws keyed by agent id (comfort traits, queue start), per body
  rng: { class: "RNG streams", bound: "per body (keyed by agent id)" },
});
const HELD_REST_MODES = new Set(["off", "certified", "audited", "provisional"]);

/**
 * The held_rest certificate (4.2, rev 5.3-5.5) at a step start of `world` (a fork, or the real world for re-validation). `levels` = the held harness caps (Map);
 * `members` (Set); `state` the arbiter state; `replayCaps(agents, completed, step, state)` the replay arbitration's caps for the probe step; `budget` charged one step
 * (and refused if it does not fit). Returns { holds, failed: condition number or null, reason, probe: steps charged }.
 */
export function heldRestCertificate({ row, scene = sceneOf(row).json, world, agents, completed, step, levels, members, state, ledger, replayCaps, budget, mode = "audited",
  covered = FORK_COVERED }) {
  const fail = (failed, reason, probe = 0) => ({ holds: false, failed, reason, probe });
  if (mode === "off") return fail(0, "off");
  // (1) held, not chosen
  const uncleared = [...members].filter(id => !completed.has(id) && agents.some(agent => agent.id === id) && involved(row, agents.find(agent => agent.id === id)));
  if (!uncleared.length) return fail(1, "no uncleared member (clearance end point)");
  for (const id of uncleared) {
    const agent = agents.find(other => other.id === id);
    if (speedOf(agent) > REST) return fail(1, `${id} not at rest`);
    const body = involvementOf(row, agents).flatMap(entry => entry.bodies).find(entry => entry.id === id);
    if (body && body.front > body.sigma + TOL) return fail(1, `${id} not behind sigma`);
    if (levels.get(id) !== 0) return fail(1, `${id} not held by a harness zero-speed level (chosen rest)`);
  }
  // the world's complete data state at the step start, from the fork's accessor (integration round 2: no exact checkpoint, so every class the fork covers)
  const { state: complete, view: checkpoint } = certificateState(world);
  // (2) closed closure: geometric exclusion of every outside body and pending spawn (outside the closure only, rev 5.6); no mutable routes; no physical actors;
  // shared-state bounds decided; an uninventoried shared key merges every component into the closure
  if (checkpoint.physical.length) return fail(2, `physical actors present (${checkpoint.physical.join(", ")}): the read-range physics term and the tick incident rules assume none`);
  const uninventoried = Object.keys(complete).filter(key => !Object.hasOwn(SHARED_KEY_INVENTORY, key));
  const closure = uninventoried.length ? { ids: new Set(agents.map(agent => agent.id)), lanes: new Set(), reads: new Set() } : dependencyClosure(row, agents, members);
  // mode "audited", d_read (A16 (i) 6): the closure's bodies read across lanes up to d_read, so an outside reach set must stay farther than d_read from the
  // closure's geometry (route reads are inside the lane-level closure); the other modes keep round 2's exclusion (no widening)
  const { d_read: readRange, terms: readTerms } = mode === "audited" ? READ_RANGE_AUDIT.dRead(scene, checkpoint) : { d_read: 0, terms: [] };
  const outside = agents.filter(agent => !closure.ids.has(agent.id));
  if (readRange === Infinity && (outside.length || checkpoint.pending.length)) {
    return fail(2, `d_read unbounded (${readTerms.filter(term => term.max === Infinity).map(term => term.rule).join(", ")}) with bodies or spawns outside the closure`);
  }
  const geometry = closureGeometry(row, agents, closure, members, readRange);
  for (const agent of outside) if (reachOfLane(row, agent.lane_id).some(box => geometry.some(other => footprintsOverlap(box, other)))) return fail(2, `${agent.id} can reach the closure`);
  for (const request of checkpoint.pending) if (reachOfLane(row, request.start_lane_id).some(box => geometry.some(other => footprintsOverlap(box, other)))) return fail(2, `spawn ${request.id} can reach the closure`);
  if (scene.manifest.closed_loop.congestion_routing !== undefined) return fail(2, "mutable routes (congestion rerouting)");
  if (mode === "certified" && READ_RANGE_INVENTORY.audited === null) return fail(2, "read-range inventory d_read not audited (undecidable)");
  // (3) every tick-dependency inventory entry inert
  for (const { entry, inert } of TICK_INVENTORY) {
    if (inert === null) {
      if (mode === "certified") return fail(3, `${entry}: not audited (undecidable)`);
      if (mode === "audited") {
        const ticks = TICK_AUDIT.inert({ json: scene, checkpoint }, closure, Infinity);
        if (!ticks.inert) return fail(3, `${TICK_AUDIT.entry}: live (rules ${ticks.rules.join(", ")})`);
      }
      continue;
    }
    if (!inert({ json: scene, checkpoint })) return fail(3, `${entry}: live`);
  }
  // (4) the probe: one replay step on a fork of this world, charged to the budget; safe and bit-identical closure state apart from the tick
  if (budget && budget.steps < 1) return fail(4, "probe does not fit the budget");
  if (budget) budget.steps--;
  // the probe inherits the record of the world it is taken from (`ledger`) and fires ZERO one-shot commands (rev 5.6)
  let probe;
  try { probe = cloneWorld(world, scene, { covered }).world; } catch (error) { if (forkRefusal(error)) return fail(2, "fork refused", 1); throw error; }
  const probeState = cloneState(state);
  const caps = replayCaps(agents, completed, step, probeState);
  if (caps.inconclusive) return fail(4, "probe replay inconclusive", 1);
  const frame = stepDriven(probe, levels, caps.caps, [], membersOf(row, agents));
  if (frame.events.some(event => event.type === "vehicle_contact" || /overrun/.test(event.type))) return fail(4, "probe step has a contact or overrun", 1);
  const after = frame.observation.agents.toSorted(byId);
  if (overlapping(after, closure.ids)) return fail(4, "probe step overlaps", 1);
  // the closure's part of the complete state (the fork state): its bodies and the per-body entries of the overrun episodes and onset facts; every other field
  // whole, the tick excluded
  const mine = id => closure.ids.has(id);
  if (closureStateKey(complete, mine) !== closureStateKey(certificateState(probe).state, mine)) return fail(4, "probe changes the closure state", 1);
  if (stateKey(probeState) !== stateKey(state)) return fail(4, "probe changes the arbiter state", 1);
  return { holds: true, failed: null, reason: "held_rest", probe: 1 };
}
/**
 * The held_rest certificate's reading of a world at a step start (integration round 2, 2026-12-03): the world's complete data state from the fork's own accessor
 * (CorridorWorld.forkStateForTest: the deep data copy that D1 compares a fork with; every class the fork covers, signals included, where the exact checkpoint
 * refuses), and `view`, the fields the audits read, in the shape of the exact checkpoint they were written against:
 *  - tick; pending: the queued entrance requests ({ id, start_lane_id }); active: the bodies (lastLaneChange, vehicleFailure as the predicates read them);
 *  - the record keys, each present only when non-empty (road_incidents, contact_incidents, pending_contact_events, box_blocks, taker_history, cause_history, restore_cause, bare_standoffs, path_holds,
 *    yellow_go, region_owners, crossing_overruns, runner_onsets) and overrun_episodes ({ open: ids });
 *  - physical: the physical-actor classes held (physical actors, detached bodies, separated riders, surface patches); condition 2 refuses a world holding any,
 *    as the exact checkpoint did (C-150), because the read-range physics term and the tick incident rules assume none.
 */
export function certificateState(world) {
  const state = world.forkStateForTest();
  const size = value => value instanceof Map || value instanceof Set ? value.size : Array.isArray(value) ? value.length : 0;
  const some = (key, value) => size(value) ? { [key]: true } : {};
  const pending = [...state.queues.values()].flatMap(({ requests, head }) => requests.slice(head).map(request => ({ id: request.id, start_lane_id: request.start })));
  const open = (state.overrun.open ?? []).map(([id]) => id);
  const physical = Object.entries({ physicalActors: state.physicalActors, detached: state.detached, separatedRiders: state.separatedRiders, surface: state.surface })
    .filter(([, value]) => size(value)).map(([key]) => key);
  const view = { tick: state.tick, pending, active: state.agents, physical,
    ...some("road_incidents", state.road.rows), ...some("contact_incidents", state.contactIncidents), ...some("pending_contact_events", state.pendingContactEvents),
    ...some("box_blocks", state.boxBlocks), ...some("taker_history", state.takerHistory), ...some("cause_history", state.causeEpochs), ...some("bare_standoffs", state.bareStandoffs), ...some("restore_cause", state.restoredIds), ...some("path_holds", state.pathHolds), ...some("yellow_go", state.yellowGo),
    ...((state.regionOwners.merge.length || state.regionOwners.path.length) && { region_owners: true }), ...some("crossing_overruns", state.crossingOverruns),
    ...some("runner_onsets", state.runnerOnsets), ...(open.length && { overrun_episodes: { open } }) };
  return { state, view };
}
/** A canonical key of `value` (Maps and Sets in their order, -0, NaN and the infinities kept distinct; plain-object keys sorted: a field's position is not state). */
const canonicalKey = value => JSON.stringify(value, (key, entry) => {
  if (entry instanceof Map) return { "<Map>": [...entry] };
  if (entry instanceof Set) return { "<Set>": [...entry] };
  if (entry && typeof entry === "object" && !Array.isArray(entry) && Object.getPrototypeOf(entry) === Object.prototype) {
    return Object.fromEntries(Object.keys(entry).sort().map(name => [name, entry[name]]));
  }
  if (typeof entry === "number" && (!Number.isFinite(entry) || Object.is(entry, -0))) return `<number ${Object.is(entry, -0) ? "-0" : entry}>`;
  if (typeof entry === "function" || typeof entry === "symbol" || typeof entry === "bigint") return `<${typeof entry} ${String(entry)}>`;
  return entry;
});
/** The closure's part of a complete state (certificateState().state): bodies and per-body overrun and onset entries of the closure only; the tick excluded. */
function closureStateKey(state, mine) {
  const idOf = entry => Array.isArray(entry) ? entry[0] : entry;
  const overrun = Object.fromEntries(Object.entries(state.overrun).map(([key, rows]) => [key, rows.filter(entry => mine(idOf(entry)))]));
  const onsetFacts = state.onsetFacts && { ...state.onsetFacts, bodies: new Map([...state.onsetFacts.bodies].filter(([id]) => mine(id))) };
  return canonicalKey({ ...state, tick: undefined, agents: state.agents.filter(agent => mine(agent.id)), overrun, onsetFacts });
}
const overlapping = (agents, ids) => {
  for (const [index, a] of agents.entries()) for (const b of agents.slice(index + 1)) {
    if (ids && !ids.has(a.id) && !ids.has(b.id)) continue;
    if (a.position_m[2] >= b.position_m[2] + (b.height_m ?? 1.5) || b.position_m[2] >= a.position_m[2] + (a.height_m ?? 1.5)) continue;
    if (footprintsOverlap(footprint(a), footprint(b))) return [a.id, b.id];
  }
  return null;
};

// --- arbiter state and one arbitration ------------------------------------------------------------------------------------------------------------------------------
/** Arbiter state: { locks (frozen lock rows), plans: Map target -> committed tier-2 plan { controller, members, rows, endTick, endKind, commitStep, frames, held, ... } }. */
const newState = () => ({ locks: Object.freeze([]), plans: new Map() });
/**
 * A plan's reference frames keyed by the absolute arbitrated step (MZ-6 G1): frame i of a lookahead taken at step `from` is the expected published frame of real step
 * from + i. A session's step is the world tick less the session's fixed origin (a restore starts a new session), so this is the absolute-tick key; never an offset
 * from the plan's commit. Regenerated frames (re-anchoring, a newcomer's join) replace the entries from their own step on.
 */
const framesByStep = (from, frames) => frames ? new Map(frames.map((key, index) => [from + index, key])) : null;
function cloneState(state) {
  return { locks: state.locks, plans: new Map([...state.plans].map(([target, plan]) => [target, { ...plan, controller: plan.controller.clone() }])) };
}
const stateKey = state => JSON.stringify([state.locks, [...state.plans].map(([target, plan]) => [target, plan.rows, plan.endTick, plan.endKind, [...plan.controller.released].map(key => plan.rows.findIndex(row => row.id === key.slice(0, key.lastIndexOf("#"))))])]);
function involved(row, agent) {
  const { zones, routes } = sceneOf(row), route = routes.get(agent.id), here = whereOn(route, agent);
  if (!route || here === null) return false;
  return zones.some(zone => {
    const on = route.parts.find(entry => zone.approach_lane_ids.includes(entry.segment.location.lane_id));
    const into = route.parts.find(entry => entry.segment.location.lane_id === zone.target_lane_id);
    return on && into && here.centre - HALF_M < into.offset + GAP_M;
  });
}
// the lock facts at a step start: involvement per (id, target) and clearance (rear past seam + gap, despawned, or off the route)
function lockFacts(row, agents, completed) {
  const involvedIn = new Map(involvementOf(row, agents).map(({ zone, bodies }) => [zone.target_lane_id, new Set(bodies.map(body => body.id))]));
  const { zones, routes } = sceneOf(row);
  const seamOf = new Map();
  return {
    isInvolved: (id, target) => involvedIn.get(target)?.has(id) ?? false,
    hasCleared: (id, target) => {
      if (completed.has(id)) return true;
      const agent = agents.find(other => other.id === id);
      if (!agent) return true;
      const route = routes.get(id), here = whereOn(route, agent);
      const zone = zones.find(entry => entry.target_lane_id === target);
      const into = route?.parts.find(entry => entry.segment.location.lane_id === zone?.target_lane_id);
      if (!here || !into) return true;
      seamOf.set(id, into.offset);
      return here.centre - HALF_M >= into.offset + GAP_M - TOL;
    },
  };
}

/** The replay arbitration a held_rest probe steps with (research helper: tests call heldRestCertificate on a real run's state). */
export const replayArbitration = row => (agents, completed, step, state) => arbitrate({ row, agents, completed, step, state, mode: "replay" });
/**
 * Newcomers during replay (rev 5.7 F3; H17): the bodies of the component's problem that are not members of its committed plan. Appended as the tail only if, for every
 * newcomer, (1) it can stop before sigma at capability; (2) appending it keeps FIFO on its approach (no member behind it), it holds no lock and no lock names it as a
 * predecessor (no lock of the plan changes), and its new lock commits; then (3) it becomes a member (the closure is recomputed from the members at every later step, and
 * the same replay verification compares its frames and waits for its clearance). Rows: Y at sigma behind every member (and earlier newcomer) on another approach, in
 * R2 key order. Mutates the plan only when every condition holds. Returns { ids, why } (ids empty: no newcomer), or null with `plan.refusal` set.
 */
export function appendNewcomers({ problem, plan, state, facts, step, routes }) {
  const newcomers = [...problem.bodies.keys()].filter(id => !plan.members.has(id));
  if (!newcomers.length) return { ids: [], why: null };
  const refuse = reason => { plan.refusal = reason; return null; };
  const active = activeLocks(state.locks, facts).filter(lock => lock.target === problem.target);
  const keys = r2Keys(problem, active);
  newcomers.sort((a, b) => compareKey(keys.get(a), keys.get(b)));
  for (const id of newcomers) {
    const body = problem.bodies.get(id);
    if (!reachable(body)) return refuse(`${id} cannot stop before sigma (condition 1)`);
    const queue = problem.approaches[body.approach].map(entry => entry.id), at = queue.indexOf(id);
    if (queue.slice(at + 1).some(other => plan.members.has(other))) return refuse(`${id} is ahead of a member on its approach (condition 2: FIFO)`);
    if (active.some(lock => lock.id === id)) return refuse(`${id} holds a lock (condition 2: locks)`);
    if (active.some(lock => lock.predecessors.includes(id))) return refuse(`a lock names ${id} as a predecessor (condition 2: locks)`);
  }
  const rows = [], placed = [...plan.members];
  for (const id of newcomers) {
    const body = problem.bodies.get(id);
    const predecessors = placed.filter(other => problem.bodies.has(other) && problem.bodies.get(other).approach !== body.approach);
    rows.push(rowOf(problem.target, id, "Y", body.sigma, predecessors));
    placed.push(id);
  }
  let locks;
  try { locks = commitLocks(state.locks, { tick: step, plans: rows, ...facts }); } catch (error) { return refuse(`lock commit: ${error.message} (condition 2: locks)`); }
  const added = controlsOf(problem, rows);
  plan.controller = createController({ controls: new Map([...plan.controller.controls, ...added]), routes, released: new Set(plan.controller.released) });
  plan.members = new Set([...plan.members, ...newcomers]);
  plan.rows = [...plan.rows, ...rows];
  plan.appended = [...(plan.appended ?? []), ...newcomers.map(id => ({ id, step }))];
  state.locks = locks;
  return { ids: newcomers, why: "tail" };
}
/**
 * One arbitration at a step start (real or replay). Per region in zone order: tier 1 over the locked domain, else the committed plan (replay), else (replay mode)
 * inconclusive, else (real mode) tier 1 relaxed, else the region is pending for `decidePending(pending, context)` (the joint check). Mutates `state` (locks).
 * Returns { caps, decisions, inconclusive?, pending, problems }.
 */
function arbitrate({ row, agents, completed, step, state, mode, decidePending }) {
  const { routes } = sceneOf(row);
  const problems = regionProblems(row, agents), active = new Set(problems.map(problem => problem.target));
  for (const [target, plan] of [...state.plans]) if (!active.has(target)) state.plans.delete(target);
  const facts = lockFacts(row, agents, completed);
  const caps = new Map(), decisions = [], pending = [];
  for (const problem of problems) {
    const ids = [...problem.bodies.keys()];
    const regionLocks = activeLocks(state.locks, facts).filter(lock => lock.target === problem.target);
    const first = tier1(problem, { locks: regionLocks });
    if (first.status === "plan") {
      state.locks = commitLocks(state.locks, { tick: step, plans: first.plan, ...facts });
      mergeCaps(caps, createController({ controls: tier1Controls(problem, first), routes }).caps(agents, completed, step));
      decisions.push({ target: problem.target, tier: 1 });
      continue;
    }
    const plan = state.plans.get(problem.target);
    const appended = plan ? appendNewcomers({ problem, plan, state, facts, step, routes }) : null;
    if (appended) {
      mergeCaps(caps, plan.controller.caps(agents, completed, step));
      decisions.push({ target: problem.target, tier: "replay", endKind: plan.endKind, ...(appended.ids.length && { appended: appended.ids, newcomer: appended.why }) });
      continue;
    }
    if (mode === "replay") return { inconclusive: problem.target, caps, decisions, pending, problems, ...(plan && { newcomerRefused: plan.refusal }) };
    state.plans.delete(problem.target);
    const relaxed = new Set(ids);
    const open = tier1(problem, { locks: [] });
    if (open.status === "plan") {
      state.locks = commitLocks(state.locks, { tick: step, plans: open.plan, ...facts, relaxed });
      mergeCaps(caps, createController({ controls: tier1Controls(problem, open), routes }).caps(agents, completed, step));
      decisions.push({ target: problem.target, tier: 1, relaxed: true });
      continue;
    }
    pending.push({ problem, first, regionLocks, facts });
  }
  if (pending.length) {
    const decided = decidePending(pending, { caps, decisions, facts });
    mergeCaps(caps, decided.caps);
    decisions.push(...decided.decisions);
  }
  return { caps, decisions, pending, problems };
}

// --- the lookahead -------------------------------------------------------------------------------------------------------------------------------------------------
/**
 * One lookahead (4.2) on a fork of `live.world` at a step start. `live` = { world, previous (sorted agents), completed, step, levels (Map), ledger };
 * `stepCaps` the arbiter's caps of the fork's step 0 (the candidate's and the other components' decided plans); `state` the arbiter state after this step's decisions
 * with the plans to verify committed in it (cloned here); `verify` Map target -> members (Set). `mode` "arbiter" (replay at k >= 1) or "plan" (`planControls` alone,
 * the oracle comparison). `forkCovered` (default FORK_COVERED): the fork classes this lookahead accepts; a world holding another is refused (unknown, "fork_refused").
 * Runs until every verified plan has reached an end point (clearance, or held_rest when `heldRest` permits), a member is in a contact,
 * overlap or model physical overrun (rejected), a replay is inconclusive, the budget is spent, or K_max (unknown).
 * Returns { verdict, reason, at, steps, probes, perTarget: Map target -> { verdict, reason, at, endKind }, frames?, rowsRead, heldRest: [{ k, failed, reason }] }.
 */
export function lookahead({ row, scene = row && sceneOf(row).json, live, stepCaps = new Map(), state = newState(), verify, horizon = LOOKAHEAD_HORIZON_STEPS, budget = null,
  mode = "arbiter", planControls = null, record = false, heldRest = "audited", clock = () => performance.now(), forkCovered = FORK_COVERED }) {
  if (!HELD_REST_MODES.has(heldRest)) throw new RangeError(`held_rest mode ${heldRest}`);
  const started = clock();
  let clone;
  try { clone = cloneWorld(live.world, scene, { covered: forkCovered }).world; }
  catch (error) {
    if (forkRefusal(error)) return { verdict: "unknown", reason: "fork_refused", at: 0, steps: 0, probes: 0, perTarget: new Map(), rowsRead: 0, heldRest: [], detail: error.message, classes: error.classes };
    throw error;
  }
  const cloneMs = clock() - started, { routes } = sceneOf(row);
  const fork = cloneState(state), ledger = (live.ledger ?? createLedger()).fork(), writers = createWriterLog();
  const planController = planControls && createController({ controls: planControls, routes });
  const done = new Set(live.completed), frames = record ? [] : undefined, levels = live.levels ?? new Map();
  verify = new Map([...verify].map(([target, members]) => [target, new Set(members)])); // newcomers appended in replay join the copy (F3), never the caller's sets
  const allMembers = new Set([...verify.values()].flatMap(members => [...members]));
  const perTarget = new Map([...verify.keys()].map(target => [target, null]));
  let agents = live.previous, steps = 0, probes = 0, stepMs = 0, rowsRead = 0;
  const heldTrace = [], heldSummary = {}, appendedIds = [], newcomerRefusals = [];
  writers.record(agents);
  const openTargets = () => [...perTarget].filter(([, verdict]) => verdict === null).map(([target]) => target);
  const finish = (verdict, reason, at) => {
    for (const target of openTargets()) perTarget.set(target, { verdict, reason, at });
    const verdicts = [...perTarget.values()];
    const overall = verdicts.some(entry => entry.verdict === "rejected") ? "rejected" : verdicts.every(entry => entry.verdict === "verified") ? "verified" : "unknown";
    const first = verdicts.find(entry => entry.verdict === overall) ?? { reason, at };
    return { verdict: overall, reason: first.reason, at: Math.max(...verdicts.map(entry => entry.at)), endKind: first.endKind, steps, probes, perTarget, cloneMs, stepMs, rowsRead,
      heldRest: heldTrace, heldSummary, fired: ledger.fired, appended: appendedIds, newcomerRefusals, ...(record && { frames }) };
  };
  const clearedSet = members => [...members].every(id => { if (done.has(id)) return true; const agent = agents.find(other => other.id === id); return !agent || !involved(row, agent); });
  const replay = (atAgents, completed, step, replayState) => arbitrate({ row, agents: atAgents, completed, step, state: replayState, mode: "replay" });
  for (let k = 0; k <= horizon; k++) {
    // end points at this clone step start
    for (const target of openTargets()) {
      if (clearedSet(verify.get(target))) { perTarget.set(target, { verdict: "verified", reason: "cleared", endKind: "clear", at: k }); continue; }
      if (heldRest !== "off" && mode === "arbiter") {
        const certificate = heldRestCertificate({ row, scene, world: clone, covered: forkCovered, agents, completed: done, step: live.step + k, levels, members: verify.get(target), state: fork, ledger,
          replayCaps: (a, c, s, st) => replay(a, c, s, st), budget, mode: heldRest });
        probes += certificate.probe;
        steps += certificate.probe;
        if (heldTrace.length < 3 || certificate.holds) heldTrace.push({ k, failed: certificate.failed, reason: certificate.reason });
        const reasonKey = `${certificate.failed ?? "holds"}: ${certificate.reason.replace(/^[^ ]+ (not|can)/, "<id> $1")}`;
        heldSummary[reasonKey] = (heldSummary[reasonKey] ?? 0) + 1;
        if (certificate.holds) perTarget.set(target, { verdict: "verified", reason: "held_rest", endKind: "held_rest", at: k });
      }
    }
    if (!openTargets().length) return finish("verified", "cleared", k);
    if (k === horizon) break;
    if (budget && budget.steps <= 0) return finish("unknown", "budget", k);
    let caps;
    if (k === 0) caps = mergeCaps(new Map(), stepCaps);
    else if (mode === "plan") caps = planController.caps(agents, done, live.step + k);
    else {
      const decided = replay(agents, done, live.step + k, fork);
      if (decided.inconclusive) { newcomerRefusals.push(decided.newcomerRefused ?? null); return finish("unknown", "inconclusive", k); }
      for (const decision of decided.decisions) for (const id of decision.appended ?? []) {
        verify.get(decision.target)?.add(id);
        allMembers.add(id);
        appendedIds.push({ id, k });
      }
      caps = mergeCaps(new Map(), decided.caps);
    }
    if (k === 0 && mode === "plan") mergeCaps(caps, planController.caps(agents, done, live.step));
    const t0 = clock();
    const frame = stepDriven(clone, levels, caps, k === 0 ? ledger.take(live.step) : [], membersOf(row, agents));
    stepMs += clock() - t0;
    steps++;
    if (budget) budget.steps--;
    frames?.push(frameKey(frame));
    for (const event of frame.events) {
      const ids = [event.agent_id, event.follower_id, event.leader_id].filter(Boolean);
      const bad = event.type === "vehicle_contact" || (/overrun/.test(event.type) && event.physical === true && event.onset === "model");
      if (!bad) continue;
      for (const target of openTargets()) if (ids.some(id => verify.get(target).has(id))) perTarget.set(target, { verdict: "rejected", reason: event.type === "vehicle_contact" ? "vehicle_contact" : "model_physical_overrun", at: k });
    }
    for (const event of frame.events) if (event.type === "despawn") done.add(event.agent_id);
    agents = frame.observation.agents.toSorted(byId);
    learnRoutes(sceneOf(row), clone, agents);
    const pair = overlapping(agents, allMembers);
    if (pair) for (const target of openTargets()) if (pair.some(id => verify.get(target).has(id))) perTarget.set(target, { verdict: "rejected", reason: "overlap", at: k });
    if ([...perTarget.values()].some(entry => entry?.verdict === "rejected") && verify.size === 1) return finish("rejected", "contact", k);
    writers.record(agents);
    rowsRead += writers.violations(row, agents, allMembers, dependencyClosure(row, agents, allMembers));
    if (frame.done || !agents.length) break;
  }
  return finish("unknown", "horizon", horizon);
}

// --- the real run ----------------------------------------------------------------------------------------------------------------------------------------------------
function setUp(row, order) {
  const { json } = sceneOf(row), rows = initialRows(row);
  const world = new CorridorWorld({ testUncontrolledSeams: true });
  const end = routeLanes(json.map, row.vehicles[0][1]).at(-1);
  const observation = world.restoreFlow(json, { tick: 1, start_lane_id: row.vehicles[0][1], end_lane_id: end, active: order.map(index => rows[index]), pending: [] });
  return { world, previous: observation.agents.toSorted(byId) };
}

/** Plays a corpus scene on the oracle's world with fixed plan `controls` (the oracle's member law). `onStep(step, live)` sees each step start. */
export function playPlan(row, controls, { order = row.vehicles.map((_, index) => index), steps = row.steps, onStep } = {}) {
  const { routes } = sceneOf(row);
  let { world, previous } = setUp(row, order);
  const controller = createController({ controls, routes }), completed = new Set(), frames = [], caps = [];
  let ended = "end";
  for (let step = 0; step < steps; step++) {
    const levels = capsOf(actionsFor(row.actions, step, step === 0 ? null : previous).speed_caps ?? []);
    onStep?.(step, { world, controller, previous, completed: new Set(completed), levels, step });
    const own = controller.caps(previous, completed, step), applied = asInput(mergeCaps(new Map(levels), own)); // `applied`: the motion caps, recorded as before
    caps.push(applied);
    const frame = stepDriven(world, levels, own, [], membersOf(row, previous));
    frames.push(frameKey(frame));
    for (const event of frame.events) if (event.type === "despawn") completed.add(event.agent_id);
    previous = frame.observation.agents.toSorted(byId);
    if (frame.events.some(event => event.type === "vehicle_contact")) { ended = "contact"; break; }
    if (frame.done || !previous.length) break;
  }
  return { frames, caps, ended };
}

// Tarjan SCCs of a wait-for graph (edges [from, to, type]): the cycles (SCCs of two or more bodies), each sorted
function cycles(edges) {
  const nodes = [...new Set(edges.flatMap(([a, b]) => [a, b]))].sort(byCodeUnit), out = new Map(nodes.map(node => [node, []]));
  for (const [a, b] of edges) out.get(a).push(b);
  let index = 0;
  const stack = [], on = new Set(), idx = new Map(), low = new Map(), result = [];
  const visit = v => {
    idx.set(v, index); low.set(v, index++); stack.push(v); on.add(v);
    for (const w of out.get(v)) {
      if (!idx.has(w)) { visit(w); low.set(v, Math.min(low.get(v), low.get(w))); } else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
    }
    if (low.get(v) === idx.get(v)) { const scc = []; let w; do { w = stack.pop(); on.delete(w); scc.push(w); } while (w !== v); if (scc.length > 1) result.push(scc.sort(byCodeUnit)); }
  };
  for (const node of nodes) if (!idx.has(node)) visit(node);
  return result;
}
// physical obstruction (5.2 K8, section 7): j's footprint lies in i's remaining path to its release point (seam + gap past the rear), i and j on different approaches
function obstructionEdges(row, agents) {
  const scene = sceneOf(row), edges = [];
  for (const { bodies } of involvementOf(row, agents)) for (const i of bodies) for (const j of bodies) {
    if (i.approach === j.approach) continue;
    const route = scene.routes.get(i.id), agentJ = agents.find(agent => agent.id === j.id);
    const path = sweptPlanarFootprints(route, SHAPE, { start_s_m: i.front - HALF_M, end_s_m: Math.min(route.length - HALF_M, i.seamFront + GAP_M + HALF_M) });
    if (path.some(box => footprintsOverlap(box, footprint(agentJ)))) edges.push([i.id, j.id, "obstruction"]);
  }
  return edges;
}
/** Stagnation episodes (section 7, rev 5.4): a wait-for cycle of any mix of the counted edge types, every member at rest for W_s steps; one episode per member set. */
function createStandoffs(edgeTypes, from = null) {
  const rest = new Map(from?.rest ?? []), episodes = (from?.episodes ?? []).map(entry => ({ ...entry })), open = new Map([...from?.open ?? []].map(([key, entry]) => [key, { ...entry }]));
  return {
    episodes,
    fork: () => createStandoffs(edgeTypes, { rest, episodes, open }),
    step(step, agents, edges, cleared) {
      for (const agent of agents) rest.set(agent.id, speedOf(agent) <= REST ? (rest.get(agent.id) ?? 0) + 1 : 0);
      const found = cycles(edges.filter(([, , type]) => edgeTypes.has(type))).filter(ids => ids.every(id => (rest.get(id) ?? 0) >= W_S));
      const seen = new Set();
      for (const ids of found) {
        const key = ids.join("|");
        seen.add(key);
        if (!open.has(key)) { open.set(key, { ids, since: step, idle: 0 }); episodes.push({ ids, since: step }); } else open.get(key).idle = 0;
      }
      for (const [key, entry] of [...open]) {
        if (seen.has(key)) continue;
        const ended = entry.ids.some(id => cleared(id) || !agents.some(agent => agent.id === id) || (rest.get(id) ?? 0) === 0);
        if (ended || ++entry.idle >= W_S) open.delete(key);
      }
    },
  };
}

/**
 * The prototype arbiter run on a corpus scene (rev 5.5). Options: `order`, `steps`, `record`, `budget` (per component and step), `heldRest` ("audited" default (user 2026-12-03) | "certified" |
 * "provisional" | "off"), `levels(step, previous)` (harness levels; default the scene's actions), `oneShots` (harness schedule [{ tick, id, arrival }]), `clock`
 * (wall time, diagnostic only), `roundTrip` (counter object: exact checkpoint round trip at every step).
 * Returns { frames, decisions, ended, searches, joints, equality, invalidations, kappaAtEntry, lateInvolvement, standoffs, standoffsWithB, waitFor, heldRestChecks,
 * ledger, forkFirings, realStepMs }.
 */
/**
 * The arbiter session (MZ-6): the state the prototype's run kept across steps, so the same code drives the prototype (runArbiter) and the live world (registered by
 * corridor-merge-arbitration.mjs). decide(world, step, levels, arrivals?) -> { arbiterCaps, due } before motion; observe(step, frame, levels, key?) -> { stop,
 * divergence } after it; fork() -> an independent copy of the decision state (a world fork carries one); result() -> the run's record.
 * `from`: the state a fork starts from (internal).
 */
export function createArbiterSession(row, { previous: initial, record = false, budget = defaultBudget, heldRest = "audited", oneShots = [], clock = () => performance.now(),
  onStepStart = null, from = null } = {}) {
  const { routes } = sceneOf(row);
  let previous = initial;
  const state = from ? cloneState(from.state) : newState(), completed = new Set(from?.completed ?? []), frames = [], decisions = [], searches = [], joints = [];
  const invalidations = [], waitFor = [], heldRestChecks = [], regenerations = [];
  const equality = { checks: 0, divergences: [] }, firstInvolved = new Map(from?.firstInvolved ?? []), episodes = new Map(from?.episodes ?? []);
  const schedule = [...oneShots, ...from?.schedule ?? []].filter((command, index, all) => all.findIndex(other => other.id === command.id) === index);
  const ledger = from ? createLedger(schedule, new Set(from.ledger.consumed)) : createLedger(schedule), forkFirings = [];
  const standoffs = from ? from.standoffs.fork() : createStandoffs(new Set(["predecessor", "obstruction"]));
  const standoffsWithB = from ? from.standoffsWithB.fork() : createStandoffs(new Set(["predecessor", "obstruction", "potential_contact"]));
  let ended = from?.ended ?? "end", realStepMs = 0, previousLevels = new Map(from?.previousLevels ?? []);
  // C-CD1 completeness (corridor-merge-corpus's `unreported` rule): an overlapping pair on distinct lanes with overlapping heights and no contact event at or before this frame
  const touched = new Set(from?.touched ?? []), unreported = [];
  const trackFork = (step, kind, fired) => forkFirings.push({ step, kind, fired: Object.fromEntries(fired) });
  // the arbitration of one real step, before motion: { arbiterCaps (the arbiter's channel), due (the one-shot commands this step fires) }
  const decide = (world, step, levels, arrivals = []) => {
    learnRoutes(sceneOf(row), world, previous); // A6: bodies that appeared since the last step get their routes before anything reads them
    // the live world's harness arrivals of this step are one-shot commands of this step (4.2 (2)): a lookahead fork fires each exactly once at its clone step 0
    for (const [index, arrival] of arrivals.entries()) schedule.push({ tick: step, id: `live:${step}:${index}`, arrival });
    onStepStart?.(step, { world, previous, completed: new Set(completed), levels, state: cloneState(state), ledger: ledger.fork() }); // observation only (4.8 classification, P6)
    const dueNow = oneShots.filter(command => command.tick === step && !ledger.consumed.has(command.id));
    const changed = new Set([...new Set([...levels.keys(), ...previousLevels.keys()])].filter(id => levels.get(id) !== previousLevels.get(id)));
    for (const id of changed) if (step > 0) episodes.set(id, step); // an exogenous input episode opens for the changed body (6.2)
    // late involvement (2.2 (c), D3): first involved with kappa = 1 and no exogenous cause (restore at step 0, an input episode)
    for (const { bodies } of involvementOf(row, previous)) for (const body of bodies) {
      if (firstInvolved.has(body.id)) continue;
      firstInvolved.set(body.id, { id: body.id, step, kappa: body.kappa, exogenous: step === 0 || episodes.has(body.id) });
    }
    // invalidation before motion (D5): an exogenous level change or a one-shot touching a committed plan's closure; a held_rest plan re-validated from k*
    for (const [target, plan] of [...state.plans]) {
      const closure = dependencyClosure(row, previous, plan.members);
      if (step > 0 && ([...changed].some(id => closure.ids.has(id)) || dueNow.length)) {
        state.plans.delete(target);
        invalidations.push({ step, target, kind: "input", reason: dueNow.length ? "one-shot" : "level change" });
        continue;
      }
      if (plan.endKind === "clear" && step >= plan.endTick) { state.plans.delete(target); continue; } // handover at k* (D8)
      if (plan.endKind === "held_rest" && step >= plan.endTick) {
        const certificate = heldRestCertificate({ row, world, agents: previous, completed, step, levels, members: plan.members, state, ledger,
          replayCaps: (a, c, s, st) => arbitrate({ row, agents: a, completed: c, step: s, state: st, mode: "replay" }), budget: budget(), mode: heldRest });
        heldRestChecks.push({ step, target, holds: certificate.holds, failed: certificate.failed ?? null, reason: certificate.reason, probe: certificate.probe }); // probe: B_steps charged
        if (!certificate.holds) { state.plans.delete(target); invalidations.push({ step, target, kind: "endogenous", reason: certificate.reason }); }
      }
    }
    const live = { world, previous, completed: new Set(completed), step, levels, ledger };
    // the joint check (D6, rev 5.4): search phase, then the downgrade phase
    const decidePending = (pending, context) => {
      const C = pending.length, joint = jointBudget(C), budgets = new Map(pending.map(({ problem }) => [problem.target, budget()]));
      const chosen = new Map(), D = new Set(), stats = { step, components: C, lookaheads: 0, reSearches: 0, repeated: 0, jointSteps: 0, downgraded: 0, final: null, exhausted: false };
      const searchCount = new Map();
      const othersCaps = (exclude, plans) => {
        const caps = new Map(context.caps);
        for (const { problem, regionLocks } of pending) {
          if (problem.target === exclude) continue;
          const rows = plans.get(problem.target)?.rows ?? (D.has(problem.target) ? tier3Of(problem).rows : unknownShape(problem, regionLocks));
          mergeCaps(caps, createController({ controls: controlsOf(problem, rows), routes }).caps(previous, completed, step));
        }
        return caps;
      };
      const tier3Cache = new Map();
      const tier3Of = problem => {
        if (!tier3Cache.has(problem.target)) tier3Cache.set(problem.target, tier3Plan(problem, pending.find(entry => entry.problem === problem).first, row, { caps: levels, agents: previous }));
        return tier3Cache.get(problem.target);
      };
      const forkState = (plans, verifyTargets) => {
        const forked = cloneState(state);
        for (const { problem, facts } of pending) {
          const plan = plans.get(problem.target);
          const rows = plan?.rows ?? (D.has(problem.target) ? tier3Of(problem).rows : unknownShape(problem));
          forked.plans.set(problem.target, { controller: createController({ controls: controlsOf(problem, rows), routes }), members: new Set(problem.bodies.keys()), rows,
            endKind: verifyTargets.has(problem.target) ? "pending" : "fixed" });
          try { forked.locks = commitLocks(forked.locks, { tick: step, plans: rows, ...facts, relaxed: new Set(problem.bodies.keys()) }); } catch { /* the shape keeps existing locks */ }
        }
        return forked;
      };
      const search = target => {
        const entry = pending.find(item => item.problem.target === target), { problem, first, regionLocks } = entry;
        searchCount.set(target, (searchCount.get(target) ?? 0) + 1);
        const started = clock(), own = budgets.get(target), count = tier2Count(problem, first, regionLocks), members = new Set(problem.bodies.keys());
        const stat = { step, target, count, tried: 0, verified: false, unknown: null, refused: 0, cloned: 0, probes: 0, endKind: null, kEnd: null, wallMs: 0, rowsRead: 0,
          relaxed: false, research: searchCount.get(target) > 1, heldSummary: {}, appended: 0, newcomerRefused: {}, rejected: {},
          lead: { considered: false, tried: 0, rejected: {}, unknown: null, verified: null } };
        searches.push(stat);
        if (count > HARD_LIMIT) { stat.unknown = "hard_limit"; return null; }
        const candidates = [...tier2Candidates(problem, first, regionLocks)];
        // the candidates of `pool` in lexicographic order, admitted ones first; `lead`: LEAD candidates (their tallies in stat.lead). Both count against B_cand, B_steps.
        const tryPool = (pool, lead) => {
          const tally = lead ? stat.lead : stat;
          for (const pass of [true, false]) {
            for (const candidate of pool) {
              if (candidate.admitted !== pass) continue;
              if (stat.tried >= own.candidates || own.steps <= 0) { stat.unknown = "budget"; if (lead) stat.lead.unknown = "budget"; break; }
              stat.tried++;
              if (lead) stat.lead.tried++;
              const plans = new Map([...chosen].filter(([other]) => other !== target));
              plans.set(target, { rows: candidate.rows });
              const result = lookahead({ row, live, stepCaps: mergeCaps(othersCaps(target, plans), createController({ controls: candidate.controls, routes }).caps(previous, completed, step)),
                state: forkState(plans, new Set([target])), verify: new Map([[target, members]]), budget: own, record: true, heldRest, clock });
              trackFork(step, "candidate", ledgerFired(result));
              stat.cloned += result.steps; stat.probes += result.probes; stat.rowsRead += result.rowsRead; stat.appended += result.appended?.length ?? 0;
              for (const reason of result.newcomerRefusals ?? []) if (reason) stat.newcomerRefused[reason.replace(/^[^ ]+ /, "<id> ")] = (stat.newcomerRefused[reason.replace(/^[^ ]+ /, "<id> ")] ?? 0) + 1;
              for (const [reason, count] of Object.entries(result.heldSummary ?? {})) stat.heldSummary[reason] = (stat.heldSummary[reason] ?? 0) + count;
              if (result.reason === "fork_refused") stat.refused++;
              if (result.verdict === "verified") {
                stat.verified = true; stat.relaxed = !pass; stat.endKind = result.endKind; stat.kEnd = result.at; stat.wallMs = clock() - started;
                if (lead) stat.lead.verified = candidate.lead;
                return { rows: candidate.rows, candidate, result, relaxed: !pass };
              }
              if (result.verdict === "unknown") { stat.unknown = stat.unknown ?? result.reason; if (lead) stat.lead.unknown = stat.lead.unknown ?? result.reason; }
              if (result.verdict === "rejected") tally.rejected[result.reason] = (tally.rejected[result.reason] ?? 0) + 1;
            }
            if (stat.unknown === "budget") break;
          }
          return null;
        };
        const found = tryPool(candidates, false);
        if (found) return found;
        // LEAD (spec 14, Q12 option 1) only when every A candidate was tried and rejected (leadTriggered): never on unknown, a budget end or an external hold
        if (leadTriggered(stat, candidates.length)) {
          stat.lead.considered = true;
          const viaLead = tryPool([...leadCandidates(problem, candidates, step)], true);
          if (viaLead) return viaLead;
        }
        stat.wallMs = clock() - started;
        return null;
      };
      // the joint lookahead of the current combination: the tier-2 plans not in D, the tier-3 plans of D, every replayed committed plan
      const jointRun = () => {
        const plans = new Map([...chosen].filter(([target]) => !D.has(target)));
        const verifyTargets = new Map([...plans.keys()].map(target => [target, new Set(pending.find(entry => entry.problem.target === target).problem.bodies.keys())]));
        for (const [target, plan] of state.plans) if (!pending.some(entry => entry.problem.target === target)) verifyTargets.set(target, plan.members);
        if (!verifyTargets.size) return { perTarget: new Map(), skipped: true };
        if (joint.steps <= 0) { stats.exhausted = true; return null; }
        stats.lookaheads++;
        const before = joint.steps;
        const caps = othersCaps(null, plans);
        const result = lookahead({ row, live, stepCaps: caps, state: forkState(plans, new Set(plans.keys())), verify: verifyTargets, budget: joint, record: true, heldRest, clock });
        trackFork(step, "joint", ledgerFired(result));
        stats.jointSteps += before - joint.steps;
        if (result.verdict === "unknown" && result.reason === "budget") { stats.exhausted = true; return null; }
        return result;
      };
      // step 1: decide one at a time in the fixed order
      for (const { problem } of pending) { const found = search(problem.target); if (found) chosen.set(problem.target, found); else D.add(problem.target); }
      let final = null;
      const needsJoint = C > 1 || [...state.plans.keys()].some(target => !pending.some(entry => entry.problem.target === target));
      if (!needsJoint) final = { perTarget: new Map([...chosen].map(([target, found]) => [target, { verdict: "verified", endKind: found.result.endKind, at: found.result.at, frames: found.result.frames }])), reused: true };
      else {
        // search phase (at most J_max re-searches)
        for (;;) {
          const result = jointRun();
          if (result === null) break;
          const failing = [...result.perTarget].filter(([, verdict]) => verdict.verdict !== "verified").map(([target]) => target);
          if (!failing.length) { final = result; break; }
          const firstFailing = pending.map(entry => entry.problem.target).find(target => failing.includes(target) && chosen.has(target) && !D.has(target));
          if (!firstFailing || stats.reSearches >= joint.jMax) { final = { failing, result }; break; }
          stats.reSearches++;
          if ((searchCount.get(firstFailing) ?? 0) >= 2) stats.repeated++;
          const found = search(firstFailing);
          if (found) chosen.set(firstFailing, found); else { chosen.delete(firstFailing); D.add(firstFailing); }
        }
        // downgrade phase: every failing component joins D (irreversible), re-run until the combination verifies; only the final combination verifies
        while (final && final.failing) {
          for (const target of final.failing) {
            if (chosen.has(target)) { chosen.delete(target); D.add(target); stats.downgraded++; }
            else if (state.plans.has(target)) { state.plans.delete(target); invalidations.push({ step, target, kind: "joint", reason: "failed the joint lookahead" }); stats.downgraded++; }
          }
          const result = jointRun();
          if (result === null) { final = null; break; }
          const failing = [...result.perTarget].filter(([, verdict]) => verdict.verdict !== "verified").map(([target]) => target);
          final = failing.length ? { failing, result } : result;
        }
        if (final === null) { // B_joint spent: every plan not verified by the final combination's joint lookahead joins D
          for (const target of [...chosen.keys()]) { chosen.delete(target); D.add(target); stats.downgraded++; }
          for (const target of [...state.plans.keys()]) if (!pending.some(entry => entry.problem.target === target)) { state.plans.delete(target); invalidations.push({ step, target, kind: "joint", reason: "B_joint spent" }); }
        }
      }
      stats.final = final?.perTarget ? (final.reused ? "own lookahead" : "joint lookahead") : "none";
      joints.push(stats);
      // commit: tier-2 plans with the final lookahead's end point and frames (re-anchoring committed plans), tier 3 for D
      const caps = new Map(), out = [];
      for (const { problem, facts } of pending) {
        const target = problem.target;
        if (chosen.has(target) && final?.perTarget?.get(target)?.verdict === "verified") {
          const found = chosen.get(target), verdict = final.perTarget.get(target), framesOf = final.reused ? found.result.frames : final.frames ?? found.result.frames;
          const controller = createController({ controls: controlsOf(problem, found.rows), routes });
          state.locks = commitLocks(state.locks, { tick: step, plans: found.rows, ...facts, relaxed: found.relaxed ? new Set(problem.bodies.keys()) : new Set() });
          state.plans.set(target, { controller, members: new Set(problem.bodies.keys()), rows: found.rows, endTick: step + verdict.at, endKind: verdict.endKind, commitStep: step,
            frames: framesByStep(step, framesOf), held: JSON.stringify([...levels]), joint: !final.reused });
          mergeCaps(caps, controller.caps(previous, completed, step));
          out.push({ step, target, tier: 2, actions: found.candidate.actions, label: found.candidate.label, endKind: verdict.endKind, k: verdict.at, relaxed: found.relaxed,
            ...(found.candidate.lead && { lead: found.candidate.lead }),
            ...(record && { frames: framesOf }) });
          continue;
        }
        const plan = tier3Of(problem);
        state.locks = commitLocks(state.locks, { tick: step, plans: plan.rows, ...facts, relaxed: new Set(problem.bodies.keys()) });
        mergeCaps(caps, createController({ controls: controlsOf(problem, plan.rows), routes }).caps(previous, completed, step));
        const searched = searches.filter(entry => entry.step === step && entry.target === target).at(-1);
        out.push({ step, target, tier: searched?.unknown ? "unknown" : 3, reason: searched?.unknown ?? null, tier3: plan.status, rows: plan.rows, edges: plan.edges });
      }
      if (final?.perTarget && !final.reused) for (const [target, verdict] of final.perTarget) {
        const plan = state.plans.get(target);
        if (plan && plan.commitStep !== step) { plan.frames = framesByStep(step, final.frames); plan.commitStep = step; plan.endTick = step + verdict.at; plan.endKind = verdict.endKind; } // re-anchoring
      }
      return { caps, decisions: out };
    };
    const ledgerFired = result => result.fired ?? new Map();
    // newcomers joining a replayed plan (rev 5.7 F3; MZ-6 R10): the plan's reference frames are regenerated from the join step by a lookahead of the extended plan on
    // a fork of this step (replay mode: no search, no probe), with this step's caps, charged to a B_steps budget of this step. A regeneration that does not verify
    // drops the plan: the step's arbitration is undone and re-run without it, so the region re-arbitrates before motion. Terminates: each re-run drops one plan.
    const dropped = new Set();
    let decided;
    for (;;) {
      const snapshot = cloneState(state), marks = [searches.length, joints.length, invalidations.length, forkFirings.length];
      for (const target of dropped) state.plans.delete(target);
      decided = arbitrate({ row, agents: previous, completed, step, state, mode: "real", decidePending });
      const failed = decided.decisions.filter(decision => decision.appended?.length).find(decision => {
        const plan = state.plans.get(decision.target), own = budget(), before = own.steps;
        const result = lookahead({ row, live, stepCaps: decided.caps, state, verify: new Map([[decision.target, plan.members]]), budget: own, record: true, heldRest, clock });
        trackFork(step, "regeneration", ledgerFired(result));
        regenerations.push({ step, target: decision.target, appended: decision.appended, verdict: result.verdict, reason: result.reason, k: result.at, steps: before - own.steps });
        if (result.verdict !== "verified") return true;
        plan.frames = new Map([...plan.frames ?? []].filter(([at]) => at < step).concat([...framesByStep(step, result.frames)]));
        plan.endTick = step + result.at;
        plan.endKind = result.endKind;
        return false;
      });
      if (!failed) break;
      state.locks = snapshot.locks;
      state.plans = snapshot.plans;
      searches.length = marks[0]; joints.length = marks[1]; invalidations.length = marks[2]; forkFirings.length = marks[3];
      dropped.add(failed.target);
      invalidations.push({ step, target: failed.target, kind: "newcomer", reason: `the extended plan does not verify (${regenerations.at(-1).verdict}: ${regenerations.at(-1).reason})` });
    }
    for (const decision of decided.decisions) decisions.push({ step, ...decision });
    // wait-for graph (section 7): predecessor edges from the locks, physical obstruction, potential contact (tier-3 B rows; diagnostic only)
    const facts = lockFacts(row, previous, completed);
    const edges = [...activeLocks(state.locks, facts).filter(lock => lock.predecessors.length).flatMap(lock => lock.predecessors.map(j => [lock.id, j, "predecessor"])),
      ...obstructionEdges(row, previous), ...decided.decisions.flatMap(decision => decision.edges ?? [])];
    if (edges.some(([, , type]) => type === "potential_contact")) waitFor.push({ step, edges: edges.filter(([, , type]) => type === "potential_contact") });
    const cleared = id => completed.has(id) || !previous.some(agent => agent.id === id && involved(row, agent));
    standoffs.step(step, previous, edges, cleared);
    standoffsWithB.step(step, previous, edges, cleared);
    return { arbiterCaps: mergeCaps(new Map(), decided.caps), due: ledger.take(step), members: membersOf(row, previous) };
  };
  // after the real step's motion: the A14 comparison and the run's bookkeeping; returns true when the run ends (a contact, done, or no body left)
  const observe = (step, frame, levels, key = frameKey(frame)) => {
    frames.push(key);
    const divergencesBefore = equality.divergences.length;
    for (const [target, plan] of state.plans) {
      const expected = plan.frames?.get(step);
      if (expected === undefined) continue;
      equality.checks++;
      if (expected !== key) {
        equality.divergences.push({ scene: row.id, step, target, commitStep: plan.commitStep, inputChanged: JSON.stringify([...levels]) !== plan.held, joint: plan.joint });
        plan.frames = null;
      }
    }
    for (const event of frame.events) {
      if (event.type === "despawn") completed.add(event.agent_id);
      if (event.type === "vehicle_contact") touched.add([event.follower_id, event.leader_id].sort(byCodeUnit).join("|"));
    }
    previous = frame.observation.agents.toSorted(byId);
    for (const [index, a] of previous.entries()) for (const b of previous.slice(index + 1)) {
      if (a.lane_id === b.lane_id || a.position_m[2] >= b.position_m[2] + (b.height_m ?? 1.5) || b.position_m[2] >= a.position_m[2] + (a.height_m ?? 1.5)) continue;
      const pair = [a.id, b.id].sort(byCodeUnit).join("|");
      if (!touched.has(pair) && footprintsOverlap(footprint(a), footprint(b))) unreported.push(`${step}:${pair}`);
    }
    previousLevels = levels;
    const divergence = equality.divergences.length > divergencesBefore ? equality.divergences.at(-1) : null;
    if (frame.events.some(event => event.type === "vehicle_contact")) { ended = "contact"; return { stop: true, divergence }; }
    return { stop: frame.done === true || !previous.length, divergence };
  };
  const result = () => {
  const kappaAtEntry = [...firstInvolved.values()].filter(entry => entry.kappa === 1);
  return { frames, decisions, ended, searches, joints, equality, invalidations, kappaAtEntry, lateInvolvement: kappaAtEntry.filter(entry => !entry.exogenous),
    standoffs: standoffs.episodes, standoffsWithB: standoffsWithB.episodes, waitFor, heldRestChecks, regenerations, ledger, forkFirings, realStepMs, unreported };
  };
  const fork = () => createArbiterSession(row, { previous, record, budget, heldRest, oneShots, clock, onStepStart,
    from: { state, completed, firstInvolved, episodes, schedule, ledger, standoffs, standoffsWithB, ended, previousLevels, touched } });
  // A6: a step with no body on an arbitrated zone's approach or target lane (the live world decides this). Such a step has no region problem, so the arbitration
  // would drop every plan and change no lock; the session records the levels and the despawns, and takes `next` (the step's published agents, frozen) as the
  // previous observation when the following step engages again
  const idle = (step, levels, despawned, next) => {
    state.plans.clear();
    for (const id of despawned) completed.add(id);
    previousLevels = levels;
    if (next) previous = [...next].sort(byId);
  };
  return { decide, observe, idle, result, fork, get previous() { return previous; }, get row() { return row; }, addStepMs: ms => { realStepMs += ms; } };
}

/**
 * The prototype's external driver (MZ-4; the reference for MZ-6's live = prototype, T1): a corpus scene on the oracle's world, each step decided by the arbiter
 * session and applied through stepDriven. Returns the session's result.
 */
export function runArbiter(row, { order = row.vehicles.map((_, index) => index), steps = row.steps, record = false, budget = defaultBudget, heldRest = "audited",
  levels: levelsOf = (step, previous) => capsOf(actionsFor(row.actions, step, step === 0 ? null : previous).speed_caps ?? []), oneShots = [], clock = () => performance.now(),
  roundTrip = null, onStepStart = null, onFrame = null } = {}) {
  const { json } = sceneOf(row);
  const { world, previous } = setUp(row, order);
  const session = createArbiterSession(row, { previous, record, budget, heldRest, oneShots, clock, onStepStart });
  for (let step = 0; step < steps; step++) {
    const levels = levelsOf(step, session.previous);
    let trip = null;
    if (roundTrip) { try { trip = restoreClone(world, json).world; } catch (error) { if (checkpointRefusal(error)) roundTrip.refused++; else throw error; } }
    const { arbiterCaps, due, members } = session.decide(world, step, levels);
    const t0 = clock();
    const frame = stepDriven(world, levels, arbiterCaps, due, members);
    session.addStepMs(clock() - t0);
    const key = frameKey(frame);
    if (trip) { roundTrip.checks++; if (frameKey(stepDriven(trip, levels, arbiterCaps, due, members)) !== key) roundTrip.mismatches++; }
    onFrame?.(step, frame); // observation only (MZ-6 T1: applied_actions)
    if (session.observe(step, frame, levels, key).stop) break;
  }
  return session.result();
}

// --- table 4.8 onset per pair (rev 5.7 F1, 6.6): was the contact avoidable at some step since the restore? ----------------------------------------------------------
/**
 * The candidate plans of one step start for the avoidability check: per region problem, every FIFO interleaving and every action vector (first body P or B; later
 * bodies P, Y at sigma when they can stop before it, Y_B or B with the earlier cross-approach bodies as predecessors: the tier-2 and tier-3 action sets); cartesian over
 * problems, capped at `cap` (null when over: undetermined). No problem: the free play.
 */
function candidatePlans(row, agents, cap = 4096) {
  const problems = regionProblems(row, agents);
  if (!problems.length) return [{ label: "free", controls: new Map() }];
  const perProblem = problems.map(problem => {
    const out = [];
    const interleave = (k, prefix) => {
      if (prefix.length === problem.bodies.size) {
        const options = prefix.map((id, index) => {
          const body = problem.bodies.get(id);
          const preds = prefix.slice(0, index).filter(other => problem.bodies.get(other).approach !== body.approach);
          if (!preds.length) return [{ id, action: "P", predecessors: [] }, { id, action: "B", predecessors: [] }];
          return [{ id, action: "P", predecessors: [] }, ...(reachable(body) ? [{ id, action: "Y", line: body.sigma, predecessors: preds }] : []),
            { id, action: "Y_B", predecessors: preds }, { id, action: "B", predecessors: [] }];
        });
        const pick = options.map(() => 0);
        for (;;) {
          const rows = pick.map((index, position) => { const option = options[position][index]; return rowOf(problem.target, option.id, option.action, option.line ?? null, option.predecessors); });
          out.push({ label: rows.map(entry => `${entry.id}:${entry.action}`).join(" "), rows, problem });
          let position = 0;
          while (position < pick.length && ++pick[position] === options[position].length) pick[position++] = 0;
          if (position === pick.length) break;
        }
        return;
      }
      for (let a = 0; a < problem.queues.length; a++) if (k[a] < problem.queues[a].length) { k[a]++; prefix.push(problem.queues[a][k[a] - 1]); interleave(k, prefix); prefix.pop(); k[a]--; }
    };
    interleave(problem.queues.map(() => 0), []);
    return out;
  });
  const total = perProblem.reduce((product, list) => product * list.length, 1);
  if (total > cap) return null;
  let combos = [[]];
  for (const list of perProblem) combos = combos.flatMap(prefix => list.map(entry => [...prefix, entry]));
  return combos.map(parts => {
    const controls = new Map();
    for (const part of parts) for (const [id, list] of controlsOf(part.problem, part.rows)) controls.set(id, list);
    return { label: parts.map(part => part.label).join(" | "), controls };
  });
}
/**
 * From a real step start (`live` = { world, previous, completed, levels }, `step`): the first candidate plan (candidatePlans) whose play on a fork has no vehicle_contact
 * and no overlapping footprint (the oracle's contact rule) until every body involved at the start has cleared, within `horizon` steps. Returns its label, null when every
 * candidate contacts (unavoidable from here), or "undetermined" (too many candidates, or a refusing fork). `overlap: false` drops the footprint rule (engine contacts
 * only; diagnostic).
 */
export function avoidingPlan(row, live, step, { horizon = LOOKAHEAD_HORIZON_STEPS, overlap = true,
  levelsOf = (k, previous) => capsOf(actionsFor(row.actions, k, k === 0 ? null : previous).speed_caps ?? []) } = {}) {
  const { json, routes } = sceneOf(row);
  const candidates = candidatePlans(row, live.previous);
  if (!candidates) return "undetermined";
  const watched = new Set(involvementOf(row, live.previous).flatMap(({ bodies }) => bodies.map(body => body.id)));
  for (const candidate of candidates) {
    let clone;
    try { clone = cloneWorld(live.world, json).world; } catch (error) { if (forkRefusal(error)) return "undetermined"; throw error; }
    const controller = createController({ controls: candidate.controls, routes }), completed = new Set(live.completed);
    let agents = live.previous, ok = true;
    for (let k = 0; k < horizon; k++) {
      if ([...watched].every(id => { if (completed.has(id)) return true; const agent = agents.find(other => other.id === id); return !agent || !involved(row, agent); })) break;
      const levels = k === 0 ? live.levels : levelsOf(step + k, agents);
      const frame = stepDriven(clone, levels, controller.caps(agents, completed, step + k), [], membersOf(row, agents));
      if (frame.events.some(event => event.type === "vehicle_contact")) { ok = false; break; }
      for (const event of frame.events) if (event.type === "despawn") completed.add(event.agent_id);
      agents = frame.observation.agents.toSorted(byId);
      learnRoutes(sceneOf(row), clone, agents);
      if (overlap && overlapping(agents, null)) { ok = false; break; }
      if (frame.done || !agents.length) break;
    }
    if (ok) return candidate.label;
  }
  return null;
}
/**
 * Table 4.8 per pair (rev 5.7 F1; 6.6): plays the arbiter and, at every step start up to each contact, asks whether some candidate plan avoids contact (avoidingPlan).
 * A contact is exogenous only if it was unavoidable at the restore (step 0) and at every step since; otherwise model, with the last step it was avoidable and how.
 * Returns { ended, contacts: [{ pair, step, engineOnset, onset, lastAvoidable, by }], avoidable: per step start }.
 */
export function contactClassification(row, { order = row.vehicles.map((_, index) => index), heldRest = "audited", overlap = true } = {}) {
  const byStep = [];
  const run = runArbiter(row, { order, heldRest, onStepStart: (step, live) => byStep.push(avoidingPlan(row, live, step, { overlap })) });
  const contacts = [];
  run.frames.forEach((key, step) => {
    for (const text of JSON.parse(key)[0]) {
      const event = JSON.parse(text);
      if (event.type !== "vehicle_contact") continue;
      const upTo = byStep.slice(0, step + 1), last = upTo.findLastIndex(entry => entry !== null);
      contacts.push({ pair: [...event.vehicle_ids].sort(byCodeUnit), step, engineOnset: event.onset, onset: last < 0 ? "exogenous" : "model", lastAvoidable: last < 0 ? null : last,
        by: last < 0 ? null : upTo[last] });
    }
  });
  return { ended: run.ended, contacts, avoidable: byStep };
}

// --- corpus measurement (the 4.2 cost table, A14, refusals, held_rest, stand-offs, B_joint) ------------------------------------------------------------------------
const quantile = (values, q) => {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
};
const spread = values => ({ median: quantile(values, 0.5), p95: quantile(values, 0.95), max: values.length ? Math.max(...values) : null });

/** Plays every corpus scene (tier, families, ids) in both input orders with the prototype arbiter and aggregates per family. */
export function measureLookaheadCorpus({ tier = "core", families, ids, roundTrip = false, heldRest = "audited", onRow } = {}) {
  const rows = [];
  for (const row of corpusScenes({ tier, families, raw: true }).filter(entry => !ids || ids.includes(entry.id))) {
    const listed = row.vehicles.map((_, index) => index);
    for (const [orderName, order] of [["listed", listed], ["reversed", listed.toReversed()]]) {
      const started = performance.now();
      let run, thrown = null;
      const trips = { checks: 0, mismatches: 0, refused: 0 };
      try { run = runArbiter(row, { order, roundTrip: roundTrip ? trips : null, heldRest }); } catch (error) { thrown = `${error.message}\n${error.stack.split("\n").slice(1, 4).join("\n")}`; }
      const heldSummary = {};
      for (const search of run?.searches ?? []) for (const [reason, count] of Object.entries(search.heldSummary)) heldSummary[reason] = (heldSummary[reason] ?? 0) + count;
      const result = { id: row.id, family: row.family, order: orderName, thrown, wallMs: performance.now() - started, trips,
        ...(run && { ended: run.ended, searches: run.searches, joints: run.joints, equality: run.equality, kappaAtEntry: run.kappaAtEntry, lateInvolvement: run.lateInvolvement,
          standoffs: run.standoffs.length, standoffsWithB: run.standoffsWithB.length, invalidations: run.invalidations, heldRestChecks: run.heldRestChecks,
          tiers: run.decisions.reduce((counts, entry) => ({ ...counts, [entry.tier]: (counts[entry.tier] ?? 0) + 1 }), {}), realSteps: run.frames.length, realStepMs: run.realStepMs,
          heldSummary, unreported: run.unreported, appendedReal: run.decisions.reduce((sum, entry) => sum + (entry.appended?.length ?? 0), 0),
          digest: createHash("sha256").update(run.frames.join("\n")).digest("hex").slice(0, 16) }) };
      rows.push(result);
      onRow?.(result);
    }
  }
  const byFamily = new Map();
  for (const result of rows) {
    const entry = byFamily.get(result.family) ?? { family: result.family, plays: 0, thrown: 0, contacts: 0, arbitrations: 0, cloned: [], tried: [], kEnd: [], unknown: {}, refused: 0,
      verified: 0, heldRest: 0, tier3: 0, probes: 0, equalityChecks: 0, divergences: { input: 0, joint: 0, model: 0 }, defects: [], kappaEntry: 0, late: 0, standoffs: 0, standoffsWithB: 0,
      jointLookaheads: 0, jointSteps: 0, reSearches: 0, repeated: 0, downgraded: 0, invalidations: {}, rowsRead: 0, realSteps: 0, tripChecks: 0, tripMismatches: 0, tripRefused: 0,
      appendedFork: 0, appendedReal: 0, newcomerRefused: {}, unreported: 0 };
    byFamily.set(result.family, entry);
    entry.plays++;
    entry.tripChecks += result.trips.checks; entry.tripMismatches += result.trips.mismatches; entry.tripRefused += result.trips.refused;
    if (result.thrown) { entry.thrown++; entry.defects.push(`${result.id} ${result.order} threw: ${result.thrown}`); continue; }
    if (result.ended === "contact") entry.contacts++;
    for (const search of result.searches) {
      entry.arbitrations++;
      entry.cloned.push(search.cloned);
      entry.tried.push(search.tried);
      entry.probes += search.probes;
      entry.rowsRead += search.rowsRead;
      if (search.unknown) entry.unknown[search.unknown] = (entry.unknown[search.unknown] ?? 0) + 1;
      entry.refused += search.refused;
      entry.appendedFork += search.appended;
      for (const [reason, count] of Object.entries(search.newcomerRefused)) entry.newcomerRefused[reason] = (entry.newcomerRefused[reason] ?? 0) + count;
      if (search.verified) { entry.verified++; entry.kEnd.push(search.kEnd); if (search.endKind === "held_rest") entry.heldRest++; } else if (!search.unknown) entry.tier3++;
    }
    for (const joint of result.joints) { entry.jointLookaheads += joint.lookaheads; entry.jointSteps += joint.jointSteps; entry.reSearches += joint.reSearches; entry.repeated += joint.repeated; entry.downgraded += joint.downgraded; }
    for (const invalidation of result.invalidations) entry.invalidations[invalidation.kind] = (entry.invalidations[invalidation.kind] ?? 0) + 1;
    entry.realSteps += result.realSteps;
    entry.equalityChecks += result.equality.checks;
    for (const divergence of result.equality.divergences) {
      const kind = divergence.inputChanged ? "input" : divergence.joint ? "joint" : "model";
      entry.divergences[kind]++;
      if (kind === "model") entry.defects.push(`${result.id} ${result.order} step ${divergence.step} (plan of ${divergence.commitStep})`);
    }
    entry.appendedReal += result.appendedReal;
    entry.kappaEntry += result.kappaAtEntry.length;
    entry.late += result.lateInvolvement.length;
    entry.standoffs += result.standoffs;
    entry.standoffsWithB += result.standoffsWithB;
    entry.unreported += result.unreported.length;
    for (const overlap of result.unreported) entry.defects.push(`${result.id} ${result.order} unreported overlap ${overlap}`);
  }
  const familiesOut = [...byFamily.values()].map(entry => ({ ...entry, cloned: spread(entry.cloned), tried: spread(entry.tried), kEnd: spread(entry.kEnd) }));
  return { rows, families: familiesOut };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const flag = name => { const index = process.argv.indexOf(name); return index < 0 ? undefined : process.argv[index + 1] ?? true; };
  const started = performance.now();
  const { families } = measureLookaheadCorpus({ tier: flag("--tier") ?? "core", families: flag("--family")?.split(","), roundTrip: flag("--round-trip") !== undefined,
    heldRest: flag("--held-rest") ?? "audited",
    onRow: row => console.log(`${row.id}\t${row.order}\t${row.thrown ? `thrown ${row.thrown.split("\n")[0]}` : row.ended}\t${JSON.stringify(row.tiers ?? {})}\tsearches ${row.searches?.length ?? 0}` +
      `\tframes ${row.digest ?? "-"}\tequal ${row.equality?.checks ?? 0} div ${row.equality?.divergences.length ?? 0}\tstandoffs ${row.standoffs ?? "-"} (with B ${row.standoffsWithB ?? "-"})` +
      `\tlate ${row.lateInvolvement?.length ?? "-"}\theld ${(row.searches ?? []).filter(search => search.endKind === "held_rest").length}\ttrip ${row.trips.checks}/${row.trips.mismatches}/${row.trips.refused}\t${row.wallMs.toFixed(0)} ms` +
      `\theld_rest certificates ${JSON.stringify(row.heldSummary ?? {})}\tunreported ${row.unreported?.length ?? "-"}`) });
  const fmt = value => value === null || value === undefined ? "-" : Number.isInteger(value) ? String(value) : value.toFixed(3);
  const three = spreadOf => ["median", "p95", "max"].map(key => fmt(spreadOf[key])).join("/");
  console.log("\nfamily\tplays\tthrown\tcontacts\ttier-2 searches\tcloned med/p95/max\tcandidates med/p95/max\tK_end med/p95/max\tverified\theld_rest verified\ttier3\tunknown" +
    "\trefused\tprobes\tjoint lookaheads\tB_joint steps\tre-searches (repeated)\tdowngraded\tinvalidations\tequality checks\tdivergences input/joint/model\tkappa=1 at entry (late)" +
    "\tstandoff episodes (with B edges)\trowsRead\tround trip\tnewcomers appended fork/real\tnewcomer refusals\tunreported overlaps");
  for (const entry of families) {
    console.log([entry.family, entry.plays, entry.thrown, entry.contacts, entry.arbitrations, three(entry.cloned), three(entry.tried), three(entry.kEnd), entry.verified, entry.heldRest,
      entry.tier3, JSON.stringify(entry.unknown), entry.refused, entry.probes, entry.jointLookaheads, entry.jointSteps, `${entry.reSearches} (${entry.repeated})`, entry.downgraded,
      JSON.stringify(entry.invalidations), entry.equalityChecks, `${entry.divergences.input}/${entry.divergences.joint}/${entry.divergences.model}`, `${entry.kappaEntry} (${entry.late})`,
      `${entry.standoffs} (${entry.standoffsWithB})`, entry.rowsRead, `${entry.tripChecks}/${entry.tripMismatches}/${entry.tripRefused}`, `${entry.appendedFork}/${entry.appendedReal}`,
      JSON.stringify(entry.newcomerRefused), entry.unreported].join("\t"));
    for (const defect of entry.defects) console.log(`  defect: ${defect}`);
  }
  console.log(`\nbackend ${process.env.JUNCTION_NATIVE_CORE ? "native" : "js"}; held_rest ${flag("--held-rest") ?? "audited"}; ${((performance.now() - started) / 1000).toFixed(1)} s`);
}

/** Research helpers (Q12 evidence, section 7): the wait-for cycles of an edge list and the physical-obstruction edges at a step start. */
export { cycles as waitForCycles, obstructionEdges };
