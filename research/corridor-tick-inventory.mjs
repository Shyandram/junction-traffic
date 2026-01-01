// The engine-wide TICK-DEPENDENCY INVENTORY of C-MZ1 (spec docs/superpowers/specs/2026-12-02-g27-1b-merge-zone-arbitration-design.md rev 5.6, 4.2 "End point
// held_rest" condition 3; A16 (i) 5). Research code: inventory, predicates and lint support only; no engine behaviour change.
//
// What it is. Every site of the engine's step that reads the absolute tick, or a value derived from it, is listed once (TICK_SITE_RULES in
// corridor-tick-inventory-sites.mjs), keyed `file::scope path::normalized expression` (corridor-tick-sites.mjs; no line numbers). Each site belongs to one RULE
// (below) that gives its class, the state it gates and its INERTNESS PREDICATE: a pure function of ({ json, checkpoint }, closure, horizon) that returns true
// only when that dependency cannot change anything the closure reads while the hold lasts. json is the scenario as the world was prepared from it
// (loadCorridorScenario shape: manifest, map, arrivals, signalIntervals, closures, parking, pedestrians, weather, range_sensors, signalFaults,
// driver_visibility, driver_response, emergency_response); checkpoint is the world's exact checkpoint at the step start (tick = the step-start tick);
// closure is { ids, lanes } (the dependency closure); horizon is the number of later steps (Infinity for held_rest).
//
// How the predicates are sound. A predicate either
//  (a) shows the feature that owns the branch is absent from the scenario and from the state (then the branch never runs, or runs on empty tables): most rules;
//  (b) shows the branch's tick-dependent outcome is constant over (tick, tick + horizon] (schedules with no boundary in that window);
//  (c) is constant true for a branch that cannot change anything the step computes for the closure: pure bookkeeping (the tick is stored or reported, never
//      branched on), code outside the step (compile, prepare, restore, checkpoint, field-audit helpers the engine never calls), the run-end test (no step exists
//      past the duration), stored tick constants never compared with the current tick (a body's request tick used as an order key), generic helpers whose
//      every caller is a site under its own rule (the caller's predicate covers the call).
// A predicate never observes a run of steps. Where no sound predicate exists the rule's predicate is NEVER (constant false) and the rule says why.
//
// Coverage across steps. A value stored into persisted state with a tick in it is state: the held_rest probe (condition 4) requires the closure's complete
// state bit-identical after one step, so a state write that depends on the tick fails it. The inventory is about branches whose OUTCOME depends on the tick
// while the state stays the same; those are exactly the sites, because the absolute tick is the one input the probe excludes from its comparison.
import { TICK_CARRIERS, TICK_CUTS, TICK_EDGES } from "./corridor-tick-config.mjs";
import { TICK_SITE_RULES } from "./corridor-tick-inventory-sites.mjs";

export const TICK_CLASSES = Object.freeze({
  SIGNAL: "signal plan / cycle / offset / override",
  TIMER: "absolute-tick timer (dwell, queue-start, response, sensor delay, gate / closure schedule)",
  DEMAND: "scheduled demand",
  SCENE: "scheduled scene action or incident",
  AGE: "since/age-keyed lock, hold or reservation",
  RNG: "tick-keyed RNG",
  LIVENESS: "liveness / diagnostic only",
  BOOKKEEPING: "pure bookkeeping (tick stored or reported, not branched on)",
  // two classes beyond the spec's minimum list (4.2 condition 3), so that nothing is filed under a class it does not belong to:
  CONSTANT: "stored tick constant (a body's request tick as an order key; never compared with the current tick)",
  OUTSIDE: "outside the step (compile, prepare, restore, checkpoint, or field-audit code the engine never calls)",
});
const C = TICK_CLASSES;

// --- predicates ---------------------------------------------------------------------------------------------------------------------------------------------------------
const none = value => value === undefined || value === null || (Array.isArray(value) && value.length === 0);
const cl = json => json.manifest?.closed_loop ?? {};
const map = json => json.map ?? {};
const tickOf = checkpoint => checkpoint?.tick ?? 0;
/** No schedule boundary (row.tick or row.until_tick) inside [t, t + horizon + 1]: the scheduled state is the same at every step of the hold. */
const constantSchedule = (rows, t, horizon) => (rows ?? []).every(row => [row.tick, row.until_tick].every(edge => edge === undefined || edge < t || edge > t + horizon + 1));
export const PREDICATES = Object.freeze({
  always: () => true,
  never: () => false,
  noSignals: ({ json }) => none(map(json).signal_groups) && none(json.signalIntervals) && none(json.signalFaults) && none(map(json).signal_fail_safes) &&
    none(cl(json).external_signal_group_ids) && none(map(json).right_turn_on_red),
  // integration round 2 (2026-12-03): signals that are STEADY over the hold (class (b) above) are inert as well as absent ones. Steady: no signal faults,
  // fail-safes, external (harness-overridden) groups, right turn on red, red-entry behaviour or yellow commitment (their branches read the time since an onset or
  // a full stop), and every signal group shows one interval over the whole window [t, end] (end = min(t + horizon + 1, duration): no step reads a tick past the
  // duration) with no interval edge inside it, so every at(tick) of the hold returns the same signal states and no onset (signal.tick === motion.tick) falls in it
  steadySignals: ({ json, checkpoint }, closure, horizon = Infinity) => {
    if (PREDICATES.noSignals({ json })) return true;
    if (!none(json.signalFaults) || !none(map(json).signal_fail_safes) || !none(cl(json).external_signal_group_ids) || !none(map(json).right_turn_on_red)) return false;
    if (cl(json).red_entry_behavior !== undefined || cl(json).yellow_commitment !== undefined) return false;
    const t = tickOf(checkpoint), end = Math.min(t + horizon + 1, json.manifest?.duration_ticks ?? Infinity);
    const rows = json.signalIntervals ?? [];
    if (!rows.every(row => [row.tick, row.until_tick].every(edge => edge === undefined || edge < t || edge > end))) return false;
    return (map(json).signal_groups ?? []).every(group => rows.some(row => row.signal_group_id === group.id && row.tick < t && (row.until_tick === undefined || row.until_tick > end)));
  },
  noControlSchedule: ({ json, checkpoint }, closure, horizon) => PREDICATES.steadySignals({ json, checkpoint }, closure, horizon) && constantSchedule(json.closures, tickOf(checkpoint), horizon) &&
    none(map(json).rail_crossings) && none(map(json).lane_change_restrictions),
  noDemand: ({ json, checkpoint }, closure, horizon) => none(checkpoint?.pending) && cl(json).boundary_exchange === undefined && none(json.parking?.facilities ?? json.parking) &&
    (json.arrivals ?? []).every(row => row.tick < tickOf(checkpoint) || row.tick > tickOf(checkpoint) + horizon + 1),
  noBoundary: ({ json }) => cl(json).boundary_exchange === undefined,
  noParking: ({ json }) => none(json.parking?.facilities ?? json.parking),
  noWalkers: ({ json }) => none(json.pedestrians) && none(map(json).crosswalks),
  noWeather: ({ json }) => json.weather === undefined || json.weather === null,
  noSensors: ({ json }) => json.range_sensors === undefined || json.range_sensors === null,
  noDriverVisibility: ({ json }) => json.driver_visibility === undefined || json.driver_visibility === null,
  noDriverResponse: ({ json }) => json.driver_response === undefined || json.driver_response === null,
  noEmergency: ({ json }) => json.emergency_response === undefined || json.emergency_response === null,
  noCongestionRouting: ({ json }) => cl(json).congestion_routing === undefined,
  noQueueStart: ({ json }) => cl(json).queue_start_response === undefined,
  noRail: ({ json }) => none(map(json).rail_crossings),
  noTransit: ({ json }) => none(map(json).transit_stops),
  noStopControls: ({ json }) => none(map(json).stop_controls) && none(map(json).all_way_stops) && none(map(json).unsignalized_junctions),
  noSignalsOrStopControls: (ctx, closure, horizon) => PREDICATES.steadySignals(ctx, closure, horizon) && PREDICATES.noStopControls(ctx),
  noSingleLane: ({ json }) => none(map(json).single_lane_sections),
  noLaneChanges: ({ json, checkpoint }) => none(map(json).lane_change_zones) && none(map(json).lane_change_restrictions) &&
    (checkpoint?.active ?? []).every(row => row.last_lane_change === undefined && row.lastLaneChange === undefined),
  noLaneChangeRestrictions: ({ json }) => none(map(json).lane_change_restrictions),
  noTurnSchedule: ({ json }) => none(map(json).route_restrictions) && json.manifest?.turn_calendar === undefined,
  noRoadsideStops: ({ json }) => none(map(json).roadside_stops),
  noWaitingAreas: ({ json }) => none(map(json).waiting_areas),
  // physical actors, contacts and incidents: the exact checkpoint refuses a world with physical actors (C-150), and new physics rows arrive only through the
  // harness channel, which holds no new one-shot rows during a hold; what remains are recorded incidents and contacts
  noIncidents: ({ checkpoint }) => !checkpoint?.road_incidents && !checkpoint?.contact_incidents && !checkpoint?.pending_contact_events,
  noPhysics: ctx => PREDICATES.noIncidents(ctx) && PREDICATES.noRoadsideStops(ctx),
  noVehicleFailures: ({ json, checkpoint }) => cl(json).boundary_exchange === undefined &&
    (checkpoint?.active ?? []).every(row => row.vehicle_failure === undefined && row.vehicleFailure === undefined),
});

// --- rules --------------------------------------------------------------------------------------------------------------------------------------------------------------
// { class, predicate (a PREDICATES name), gates (the state the sites gate), why (the soundness argument; for NEVER, why no sound predicate exists) }
export const TICK_RULES = Object.freeze({
  "step-bookkeeping": { class: C.BOOKKEEPING, predicate: "always", gates: "nothing: the step's own tick counter and its copies (const tick, motion.tick, decision_tick, the #tick field), event and frame tick fields, observation snapshots",
    why: "the value is stored or reported; every branch on a copy of it is a site of its own rule" },
  "run-end": { class: C.LIVENESS, predicate: "always", gates: "the run's end (done / end_reason, the `tick < duration` guard)",
    why: "no step exists past the duration (step() throws), so no later step can change the closure; the guard computes no motion" },
  "diagnostics": { class: C.LIVENESS, predicate: "always", gates: "G27 invariant notes and hit records (physics/g27-invariants.js)", why: "the tick is written into a diagnostic message; no motion depends on it" },
  "contact-bookkeeping": { class: C.BOOKKEEPING, predicate: "always", gates: "contact incident ids and records (tick in the id), person-contact confirmation",
    why: "runs only when a contact happens: the closure has none at its fixed point (condition 4) and nothing outside it can reach it (condition 2); the tick is stored in the record, not branched on" },
  "request-order": { class: C.CONSTANT, predicate: "always", gates: "FIFO order keys (originalRequestTick ?? tick) of merge, path-conflict, emergency-junction, bare-junction, waiting-transfer and step orderings",
    why: "a body's request tick is fixed when it is admitted; these reads compare request ticks of bodies with each other, never with the current tick" },
  "validator": { class: C.BOOKKEEPING, predicate: "always", gates: "road-map requireValid(condition, message)", why: "a generic assertion helper; the tick dependence of each condition is a site at its call" },
  "schedule-helper": { class: C.TIMER, predicate: "always", gates: "signal-timeline intervalAt(rows, tick)", why: "a generic interval lookup; every caller passes the tick from a site under its own schedule rule, whose predicate covers the lookup" },
  "rng-tick-mix": { class: C.RNG, predicate: "always", gates: "engine-streams tick-mixed draws (TICK_MIX)",
    why: "TICK_MIX = { engine.sandbox.perception_noise }: the corridor engine never draws it (its draws are keyed by agent, trait and red ordinal); a new corridor draw keyed by the tick would pass the tick and appear as a new site" },
  "outside-compile": { class: C.OUTSIDE, predicate: "always", gates: "scenario compile and validation (schedules, timelines, durations), prepareScenario, lazy projection builds",
    why: "runs once at reset or at the first use, before or outside the step's tick-dependent branches; it reads schedule data and durations, not the current tick" },
  "outside-restore": { class: C.OUTSIDE, predicate: "always", gates: "checkpoint, restore and flow import (checkpointFlow, restoreFlow, checkpointExactFlow, restoreExactFlow, #initialize, overrun snapshots); world.fork() and the loaders it calls (walker fork/load, overrun episodes fork/LOAD), forkStateForTest",
    why: "runs at a fork or restore, not inside a step of the hold" },
  "fork-control-load": { class: C.BOOKKEEPING, predicate: "always", gates: "nothing: the per-world run state of the shared single-lane sections and Taiwan junction groups (readySince, lastPass), loaded by step() before #advance in a world that has forked (importState)",
    why: "the stored ticks are copied back into the shared compiled controls as the world exported them after its own last step; they are never compared with the current tick here, and every branch on them is a site of the single-lane or Taiwan-junction rules" },
  "outside-audit": { class: C.OUTSIDE, predicate: "always", gates: "field-audit code in imported modules (createAmitSignalMotionAudit, createDirectedLineObserver, green-discharge comparison)",
    why: "the engine never calls it: corridor-queue-start imports only START_RULE_CONSTANTS and START_RULE_FUNCTIONS (confirmedOnsetStep, findLeader, queuedAtGreen; the first and last are under queue-start)" },
  "outside-harness": { class: C.OUTSIDE, predicate: "always", gates: "planBoundaryArrival (the harness's arrival planning API)", why: "called by the harness between steps, not by the step" },
  "control-schedule": { class: C.SIGNAL, predicate: "noControlSchedule", gates: "controls.at(tick): signal states, closures, fail-safe and fault displays, rail gate states, lane-change restrictions",
    why: "with signals absent or steady over the hold window (steadySignals), no rail crossings or lane-change restrictions, and no closure boundary in the window, at(tick) returns the same traffic state at every tick" },
  "signals": { class: C.SIGNAL, predicate: "steadySignals", gates: "signal-dependent branches: red entry, yellow commitment, right turn on red, live signal clearance, fail-safe windows",
    why: "with no signals they never run; with steady signals red entry, yellow commitment, right turn on red and fail-safes are absent (steadySignals requires it), and live signal clearance needs an onset (signal.tick === motion.tick) that no step of the window has" },
  "signals-or-stop-controls": { class: C.SIGNAL, predicate: "noSignalsOrStopControls", gates: "reserveCrossings: junction passes, red entry, right turn on red after a full stop",
    why: "junction passes belong to unsignalized junctions (stop controls absent), red entry and right turn on red to signals (absent, or steady with both features absent); then they never run" },
  "boundary": { class: C.DEMAND, predicate: "noBoundary", gates: "the synchronous boundary exchange (target tick, external arrivals, caps keyed by tick)", why: "only a boundary world runs it" },
  "demand": { class: C.DEMAND, predicate: "noDemand", gates: "scheduled arrivals, entrance queues, admission speed at the request tick, request preparation",
    why: "no pending request, no boundary, no parking, and no scheduled arrival in the hold window: no admission runs" },
  "congestion": { class: C.TIMER, predicate: "noCongestionRouting", gates: "congestion rerouting (tick modulo the update interval, cooldown, scheduled-clearance forecast)", why: "only with closed_loop.congestion_routing" },
  "queue-start": { class: C.TIMER, predicate: "noQueueStart", gates: "queue-start response (green tick, ready tick, onset trigger, standing window)", why: "only with closed_loop.queue_start_response" },
  "driver-response": { class: C.TIMER, predicate: "noDriverResponse", gates: "driver response timers (noticed, started, attention gaps)", why: "only with driver_response" },
  "driver-visibility": { class: C.TIMER, predicate: "noDriverVisibility", gates: "driver visibility sampling (tick modulo period)", why: "only with driver_visibility" },
  "sensors": { class: C.TIMER, predicate: "noSensors", gates: "range sensor sampling, latency and delivery", why: "only with range_sensors" },
  "sensors-rng": { class: C.RNG, predicate: "noSensors", gates: "radar random draws keyed by (sensor, tick)", why: "only with range_sensors" },
  "weather": { class: C.TIMER, predicate: "noWeather", gates: "weather periods, volumes, surface drying, grip and visibility at tick", why: "only with weather" },
  "emergency": { class: C.SCENE, predicate: "noEmergency", gates: "emergency response timers, emergency signal plan phases, visibility of emergency vehicles", why: "only with emergency_response" },
  "walkers": { class: C.DEMAND, predicate: "noWalkers", gates: "pedestrian spawns (itinerary ticks), crossing waits, roadside ranges", why: "only with pedestrians or crosswalks" },
  "parking": { class: C.TIMER, predicate: "noParking", gates: "parking dwell, entry and exit service timers", why: "only with parking facilities" },
  "transit": { class: C.TIMER, predicate: "noTransit", gates: "transit stop dwell (ready tick)", why: "only with transit stops" },
  "rail": { class: C.TIMER, predicate: "noRail", gates: "rail crossing timelines, preemption and obstruction detectors (tick modulo period)", why: "only with rail crossings" },
  "stop-controls": { class: C.AGE, predicate: "noStopControls", gates: "stop-control holds, all-way-stop heads (first full stop), unsignalized junction passes", why: "only with stop controls, all-way stops or unsignalized junctions" },
  "single-lane": { class: C.AGE, predicate: "noSingleLane", gates: "single-lane section clearance (last clear tick)", why: "only with single-lane sections" },
  "lane-change": { class: C.AGE, predicate: "noLaneChanges", gates: "lane-change cooldown (tick since the last lane change), the record of a finished change",
    why: "only with lane-change zones or restrictions, and only for a body with a last lane change" },
  "lane-change-restrictions": { class: C.TIMER, predicate: "noLaneChangeRestrictions", gates: "scheduled lane-change restrictions", why: "only with map.lane_change_restrictions" },
  "turn-schedule": { class: C.TIMER, predicate: "noTurnSchedule", gates: "scheduled route restrictions (active ticks, turn calendar)", why: "only with route_restrictions or a turn calendar" },
  "roadside": { class: C.SCENE, predicate: "noRoadsideStops", gates: "roadside stops with a clear tick", why: "only with roadside stops" },
  "physics": { class: C.SCENE, predicate: "noPhysics", gates: "external physics actors and obstacles (clear ticks), physics contacts and faults",
    why: "the exact checkpoint refuses physical actors (C-150), new rows come only through the harness channel (no new one-shot rows in a hold), and no incident or roadside stop is recorded" },
  "incidents": { class: C.SCENE, predicate: "noIncidents", gates: "overrun incident marks (tick of the mark), road-incident collision keys", why: "only with a recorded road or contact incident" },
  "vehicle-failure": { class: C.TIMER, predicate: "noVehicleFailures", gates: "vehicle failure stop timers (stopped since, refuge search tick)", why: "failures arrive only through the boundary channel; none is active" },
  "waiting-areas": { class: C.SCENE, predicate: "noWaitingAreas", gates: "waiting-area transfers against physics obstacles (clear tick)", why: "only with waiting areas" },
});

/** Arbiter-side tick dependencies of the lookahead's replay step (not engine code; kept from round 2, checked by reading corridor-merge-locks.mjs). */
export const ARBITER_TICK_ENTRIES = Object.freeze([
  { id: "arbiter::corridor-merge-locks::since", class: C.AGE, predicate: "always", gates: "lock rows' since",
    why: "holds() and activeLocks read involvement and clearance only, never since; a lock re-set with a new since changes the arbiter state, which the probe compares" },
  { id: "arbiter::liveness::W_s,T_s", class: C.LIVENESS, predicate: "always", gates: "stand-off windows (section 7)", why: "diagnostics only; they gate no motion" },
]);

/** One entry per inventoried site: { id (the site key), file, scope, expression, rule, class, predicate, gates, why }. */
export const TICK_INVENTORY = Object.freeze(Object.entries(TICK_SITE_RULES).flatMap(([rule, keys]) => keys.map(id => {
  const definition = TICK_RULES[rule];
  if (!definition) throw new Error(`tick inventory: unknown rule ${rule}`);
  const [file, scope, ...rest] = id.split("::");
  return Object.freeze({ id, file, scope, expression: rest.join("::"), rule, ...definition });
})));
export const TICK_LINT_OPTIONS = Object.freeze({ carriers: Object.keys(TICK_CARRIERS), edges: TICK_EDGES, cuts: Object.keys(TICK_CUTS) });

/**
 * Condition 3 of the held_rest certificate (4.2): every inventory entry inert for the closure over the horizon. `state` = { json, checkpoint } (the scenario and
 * the world's exact checkpoint at the step start); `closure` = { ids, lanes }; `horizon` = later steps (Infinity for held_rest). Returns { inert, failing:
 * [entry ids], rules: [failing rule names] }. Evaluates predicates only, never a run of steps.
 */
export function tickInventoryInert(state, closure, horizon = Infinity) {
  const verdicts = new Map();
  const ruleInert = rule => {
    if (!verdicts.has(rule)) verdicts.set(rule, PREDICATES[TICK_RULES[rule].predicate](state, closure, horizon) === true);
    return verdicts.get(rule);
  };
  const failing = TICK_INVENTORY.filter(entry => !ruleInert(entry.rule)).map(entry => entry.id);
  for (const entry of ARBITER_TICK_ENTRIES) if (PREDICATES[entry.predicate](state, closure, horizon) !== true) failing.push(entry.id);
  return { inert: failing.length === 0, failing, rules: [...verdicts].filter(([, ok]) => !ok).map(([rule]) => rule) };
}
