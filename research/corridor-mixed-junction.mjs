import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { createFilteringObserver } from "./filtering-observer.mjs";
import { compareGreenDischarge, continuousGreenWindows, groupGreenCrossings, summarizeGreenDischarge } from "./green-discharge-comparison.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const STEP_NS = 100_000_000;
const DURATION = 3_600;
const APPROACH_LENGTH = 45;
const APPROACH_WIDTH = 4.5;
const APPROACH_SIGNAL = "approach-signal";
const RECEIVING_SIGNAL = "receiving-signal";
const WALK_SIGNAL = "walk-signal";
const RECEIVING_LENGTH = 6;
const RECEIVING_RELEASE = 380;
const TURN_RADIUS = 13;
const MOVEMENTS = ["through", "right"];
const TYPES = ["car", "motorcycle"];
const STOPPED_MPS = 0.2;
const CLEARANCE_EPSILON = 1e-8;
const CASES = ["open-centered", "open-filtering", "queued-centered", "queued-filtering"];
const TRIP_TRANSITIONS = { arrival_requested: "requested", spawn: "admitted", despawn: "completed" };

function upstreamProgram() {
  const changes = [[0, "red"], ...[220, 460, 700, 940, 1180].flatMap(tick =>
    [[tick, "green"], [tick + 140, "yellow"], [tick + 160, "red"]]), [1420, "green"]];
  return changes.map(([tick, state], index) => ({ signal_group_id: APPROACH_SIGNAL, tick, state,
    until_tick: changes[index + 1]?.[0] ?? DURATION + 1, source: "synthetic" }));
}

function demand() {
  // In the queued cases this car stops with less than one motorcycle length behind it.
  const arrivals = [{ id: "receiving-seed", type: "car", tick: 1, start_lane_id: "receiving", end_lane_id: "east-exit",
    desired_mps: 6, entry_front_s_m: RECEIVING_LENGTH - 0.1 }];
  for (const [wave, start] of [2, 160, 425, 690].entries()) {
    for (let index = 0; index < 12; index++) {
      const car = [0, 2, 5, 8, 11].includes(index);
      const turn = [2, 4, 7, 11].includes(index);
      arrivals.push({ id: `wave-${wave}-${index}`, type: car ? "car" : "motorcycle", tick: start + index * 8,
        start_lane_id: "approach", end_lane_id: turn ? "south-exit" : "east-exit",
        desired_mps: index === 0 ? 2.15 : car ? 6 : 6.5 });
    }
  }
  return arrivals;
}

/** `behaviourLegacy` ("pre-g27" or "off") is written into the manifest only when given; absent keeps the engine default (G27 1b Task 5). */
export function createMixedJunctionScenario(name, { pedestrians = false, behaviourLegacy } = {}) {
  requireValid(CASES.includes(name), `Expected a mixed junction case from ${CASES.join(", ")}`);
  const filtering = name.endsWith("-filtering");
  const downstreamQueue = name.startsWith("queued-");
  const receivingStart = APPROACH_LENGTH + TURN_RADIUS;
  const receivingEnd = receivingStart + RECEIVING_LENGTH;
  const approachPoint = [APPROACH_LENGTH, 0, 0];
  const rightEnd = [receivingStart, -TURN_RADIUS, 0];
  const releasePoint = [receivingEnd + 5, 0, 0];
  const lane = (id, centerline_m, successors = [], width_m = 3.5) =>
    ({ id, centerline_m, successors, width_m, allowed_types: [...TYPES] });
  const stop = (id, lane_id, x, width) => ({ id, lane_id, line_m: [[x, -width / 2, 0], [x, width / 2, 0]] });
  const map = {
    topology_version: "connected-3d-v1",
    lanes: [
      { ...lane("approach", [[0, 0, 0], approachPoint], ["receiving", "south-exit"], APPROACH_WIDTH),
        ...(filtering && { filtering: { width_m: APPROACH_WIDTH, side: "right", start_s_m: 2.5, end_s_m: 37 } }) },
      lane("receiving", [[receivingStart, 0, 0], [receivingEnd, 0, 0]], ["east-exit"]),
      lane("east-exit", [releasePoint, [110, 0, 0]]),
      lane("south-exit", [rightEnd, [receivingStart, -52, 0]]),
    ],
    movements: [
      { id: "through", incoming_lane_id: "approach", outgoing_lane_id: "receiving",
        path_m: [approachPoint, [receivingStart, 0, 0]], conflict_movement_ids: ["right"] },
      { id: "right", incoming_lane_id: "approach", outgoing_lane_id: "south-exit", speed_limit_mps: 4.5,
        path_m: [approachPoint, ...Array.from({ length: 11 }, (_, index) => {
          const angle = (index + 1) * Math.PI / 24;
          return [APPROACH_LENGTH + TURN_RADIUS * Math.sin(angle), TURN_RADIUS * (Math.cos(angle) - 1), 0];
        }), rightEnd] },
      { id: "receiving-release", incoming_lane_id: "receiving", outgoing_lane_id: "east-exit",
        path_m: [[receivingEnd, 0, 0], releasePoint] },
    ],
    signal_groups: [
      { id: APPROACH_SIGNAL, stop_line_ids: ["approach-stop"], movement_ids: [...MOVEMENTS] },
      { id: RECEIVING_SIGNAL, stop_line_ids: ["receiving-stop"], movement_ids: ["receiving-release"] },
    ],
    stop_lines: [stop("approach-stop", "approach", APPROACH_LENGTH, APPROACH_WIDTH),
      stop("receiving-stop", "receiving", receivingEnd, 3.5)],
  };
  const signalIntervals = [...upstreamProgram(),
    ...(downstreamQueue ? [{ signal_group_id: RECEIVING_SIGNAL, state: "red", tick: 0, until_tick: RECEIVING_RELEASE, source: "synthetic" }] : []),
    { signal_group_id: RECEIVING_SIGNAL, state: "green", tick: downstreamQueue ? RECEIVING_RELEASE : 0, until_tick: DURATION + 1,
      source: "synthetic" }];
  const scenarioName = pedestrians ? `${name}-pedestrians` : name;
  const walkingDemand = pedestrians ? [205, 220, 445, 460].map((tick, index) => ({
    id: `walker-${index + 1}`, tick, crosswalk_id: "zebra", direction: index < 2 ? 1 : -1, speed_mps: 1.3,
  })) : undefined;
  if (walkingDemand) {
    map.crosswalks = [{ id: "zebra", path_m: [[53, -8, 0], [53, 4, 0]], signal_group_id: WALK_SIGNAL,
      conflict_movement_ids: [...MOVEMENTS], pedestrian_flow: { width_m: 1.8, columns: 1, following_gap_m: 0.6 } }];
    map.signal_groups.push({ id: WALK_SIGNAL, movement_ids: [], stop_line_ids: [] });
    const changes = [[0, "red"], [200, "green"], [255, "red"], [440, "green"], [495, "red"]];
    for (const [index, [tick, state]] of changes.entries()) {
      signalIntervals.push({ signal_group_id: WALK_SIGNAL, tick, state, until_tick: changes[index + 1]?.[0] ?? DURATION + 1, source: "synthetic" });
    }
  }
  return {
    manifest: { schema_version: "0.1", scenario_id: `synthetic-mixed-junction-${scenarioName}`, site_id: "synthetic-mixed-junction",
      coordinate_frame: { axes: "ENU", origin: null }, step_ns: STEP_NS, duration_ticks: DURATION,
      source: { dataset: "synthetic", release: "mixed-junction-1", recording_id: scenarioName },
      closed_loop: { model: "lane-following-v1", ...(behaviourLegacy !== undefined && { behaviour_legacy: behaviourLegacy }) } },
    map, signalIntervals, arrivals: demand(), ...(walkingDemand && { pedestrians: walkingDemand }),
  };
}

function demandLedger(arrivals) {
  const trips = new Map(arrivals.map(row => [row.id, { ...row, requested_tick: null, admitted_tick: null, completed_tick: null }]));
  const totals = { requested: 0, admitted: 0, completed: 0 };
  const byType = Object.fromEntries(TYPES.map(type => [type, { ...totals }]));
  const violations = [];
  const pending = new Set();
  const active = new Set();
  const lastRequest = Math.max(...arrivals.map(row => row.tick));
  let pendingPeak = 0;
  let pendingVehicleTicks = 0;
  let drainedTick = null;

  function step({ observation, events }) {
    const { tick, pending: reportedPending } = observation;
    const agents = observation.agents.filter(agent => agent.type !== "pedestrian");
    for (const event of events) {
      if (event.agent_type === "pedestrian" || !Object.hasOwn(TRIP_TRANSITIONS, event.type)) continue;
      const id = event.agent_id;
      const trip = trips.get(id);
      const status = TRIP_TRANSITIONS[event.type];
      const field = `${status}_tick`;
      const inOrder = event.type === "arrival_requested" ? tick === trip?.tick :
        event.type === "spawn" ? pending.has(id) && event.request_tick === trip?.tick :
          active.has(id) && event.reason === "route_completed";
      if (!trip || trip.type !== event.agent_type || trip[field] !== null || !inOrder) {
        violations.push({ tick, event: event.type, id, reason: "unexpected_transition" });
        continue;
      }
      trip[field] = tick;
      totals[status]++;
      byType[trip.type][status]++;
      if (event.type === "arrival_requested") pending.add(id);
      else if (event.type === "spawn") {
        pending.delete(id);
        active.add(id);
      } else active.delete(id);
    }
    const expectedRequested = arrivals.filter(row => row.tick <= tick).length;
    const seen = new Set(agents.map(agent => agent.id));
    if (totals.requested !== expectedRequested || seen.size !== agents.length || seen.size !== active.size ||
        agents.some(agent => !active.has(agent.id) || trips.get(agent.id)?.type !== agent.type) ||
        TYPES.some(type => byType[type].requested - byType[type].admitted !== reportedPending[type])) {
      violations.push({ tick, reason: "observation_mismatch", scheduled: expectedRequested, requested: totals.requested,
        pending: pending.size, reported_pending: { ...reportedPending }, active: [...active], reported_active: [...seen] });
    }
    pendingPeak = Math.max(pendingPeak, pending.size);
    pendingVehicleTicks += pending.size;
    if (tick >= lastRequest && totals.completed === trips.size) drainedTick ??= tick;
  }

  return { step, pending, trips, result() {
    return { ...totals, pending_peak: pendingPeak, pending_vehicle_ticks: pendingVehicleTicks,
      pending_end: pending.size, active_end: active.size, demand_drained_tick: drainedTick, by_type: byType, violations };
  } };
}

function pedestrianLedger(demand) {
  const trips = new Map(demand.map(row => [row.id, { ...row }]));
  const violations = [];
  let conflicts = 0, vehicleHolds = 0, pendingPeak = 0, pendingEnd = 0, activeEnd = 0;
  return {
    step({ observation, events }) {
      const { tick, agents, pending } = observation;
      for (const { type, agent_id: id, agent_type, reason } of events) {
        if (agent_type !== "pedestrian" || type !== "spawn" && type !== "despawn") continue;
        const trip = trips.get(id);
        if (type === "spawn" && trip?.admitted_tick === undefined && trip?.tick <= tick) trip.admitted_tick = tick;
        else if (type === "despawn" && trip?.admitted_tick <= tick && trip.completed_tick === undefined &&
          reason === "crosswalk_cleared") trip.completed_tick = tick;
        else violations.push({ tick, id, type });
      }
      const active = agents.filter(agent => agent.type === "pedestrian");
      const expected = new Set();
      pendingEnd = 0;
      for (const row of trips.values()) {
        if (row.admitted_tick === undefined && row.tick <= tick) pendingEnd++;
        if (row.admitted_tick !== undefined && row.completed_tick === undefined) expected.add(row.id);
      }
      activeEnd = active.length;
      if (pendingEnd !== (pending.pedestrian ?? 0) || activeEnd !== expected.size ||
          new Set(active.map(agent => agent.id)).size !== activeEnd ||
          active.some(agent => !expected.has(agent.id))) violations.push({ tick, reason: "pedestrian_ledger_mismatch" });
      if (activeEnd && agents.some(agent => MOVEMENTS.includes(agent.movement_id))) conflicts++;
      vehicleHolds += agents.filter(agent => agent.wait_reason === "pedestrian_crossing").length;
      pendingPeak = Math.max(pendingPeak, pendingEnd);
    },
    result() {
      const rows = [...trips.values()];
      return { requested: rows.length, admitted: rows.filter(row => row.admitted_tick !== undefined).length,
        completed: rows.filter(row => row.completed_tick !== undefined).length, pending_peak: pendingPeak,
        pending_end: pendingEnd, active_end: activeEnd, conflicting_occupancy_frames: conflicts, vehicle_hold_ticks: vehicleHolds,
        trips: rows, violations };
    },
  };
}

function parallelObservation(approachAgents, pairs) {
  // This straight eastbound approach keeps filtered bodies parallel to the centerline.
  let minimum = Infinity;
  const cars = approachAgents.filter(agent => agent.type === "car");
  for (const bike of approachAgents.filter(agent => agent.type === "motorcycle")) {
    for (const car of cars) {
      if (Math.abs(car.s_m - bike.s_m) >= (car.length_m + bike.length_m) / 2 - CLEARANCE_EPSILON) continue;
      const clearance = Math.abs(car.position_m[1] - bike.position_m[1]) - (car.width_m + bike.width_m) / 2;
      minimum = Math.min(minimum, clearance);
      pairs.add(JSON.stringify([car.id, bike.id]));
    }
  }
  return minimum;
}

const stopped = agent => Math.hypot(...agent.velocity_mps) <= STOPPED_MPS;
const isApproach = agent => agent.lane_id === "approach";
const isReceiving = agent => agent.lane_id === "receiving";

function measure(scenario) {
  const world = new CorridorWorld();
  const pedestrians = scenario.pedestrians && pedestrianLedger(scenario.pedestrians);
  const audit = createCorridorFootprintAudit({ includeMovements: true, includeCrosswalks: Boolean(pedestrians),
    includeSameSection: true, captureWitnesses: true,
    sweptActor: () => true });
  const filterObserver = createFilteringObserver({ width_m: APPROACH_WIDTH, centerline_m: [[0, 0, 0], [APPROACH_LENGTH, 0, 0]] },
    { include: isApproach });
  const ledger = demandLedger(scenario.arrivals);
  const windows = continuousGreenWindows(scenario.signalIntervals.filter(row => row.signal_group_id === APPROACH_SIGNAL), STEP_NS);
  const trace = createHash("sha256");
  const policyPasses = [];
  const parallelPairs = new Set();
  const downstreamWaiters = new Set();
  const crossings = [];
  const cycles = [];
  let parallelFrames = 0;
  let parallelClearance = Infinity;
  let downstreamWaitTicks = 0;
  let firstDownstreamWait = null;
  let lastDownstreamWait = null;
  let phase = 0;
  let before = world.reset(scenario);
  filterObserver.observe(before);
  audit.step(before.agents);
  let frame;
  do {
    const window = windows[phase];
    if (window?.start === before.time_ns) {
      // Sample the queue before any movement under the newly green indication.
      const approach = before.agents.filter(agent => isApproach(agent) && stopped(agent));
      cycles.push({ green_start_tick: before.tick, green_end_tick: Math.min(DURATION, window.end / STEP_NS),
        stopped_on_approach_ids: approach.map(agent => agent.id),
        stopped_approach_depth_m: approach.length ? APPROACH_LENGTH - Math.min(...approach.map(agent => agent.s_m - agent.length_m / 2)) : null,
        pending_ids: [...ledger.pending], stopped_on_receiving_lane_ids: before.agents.filter(agent => isReceiving(agent) && stopped(agent)).map(agent => agent.id) });
      phase++;
    }
    frame = world.step();
    trace.update(JSON.stringify(frame) + "\n");
    filterObserver.observe(frame.observation);
    audit.step(frame.observation.agents);
    ledger.step(frame);
    pedestrians?.step(frame);
    const approach = frame.observation.agents.filter(isApproach);
    const clearance = parallelObservation(approach, parallelPairs);
    if (clearance !== Infinity) {
      parallelFrames++;
      parallelClearance = Math.min(parallelClearance, clearance);
    }
    if (before.signals[APPROACH_SIGNAL].state === "green") {
      for (const agent of approach) {
        if (agent.wait_reason !== "downstream_queue") continue;
        downstreamWaitTicks++;
        firstDownstreamWait ??= before.tick;
        lastDownstreamWait = before.tick;
        downstreamWaiters.add(agent.id);
      }
    }
    for (const event of frame.events) {
      if (event.type === "filter_pass") policyPasses.push({ tick: event.tick, agent_id: event.agent_id, passed_agent_id: event.passed_agent_id });
      if (event.type !== "signal_pass") continue;
      const { agent_id, movement_id, signal_group_id, decision_tick, tick } = event;
      crossings.push({ agent_id, movement_id, signal_group_id, type: ledger.trips.get(agent_id).type, decision_tick, tick,
        state: event.signal_state ?? before.signals[signal_group_id].state });
    }
    before = frame.observation;
  } while (!frame.done);

  const upstreamCrossings = crossings.filter(row => row.signal_group_id === APPROACH_SIGNAL);
  const discharge = Object.fromEntries(["all", ...MOVEMENTS].map(movement => {
    const selected = upstreamCrossings.filter(row => row.state === "green" && (movement === "all" || row.movement_id === movement));
    // The interval's indication governs the step that publishes the crossing at its end.
    const records = selected.map(row => ({ ...row, time_ns: row.decision_tick * STEP_NS }));
    return [movement, summarizeGreenDischarge(windows, groupGreenCrossings(records, windows),
      [{ start_ns: 0, end_ns: DURATION * STEP_NS }])];
  }));
  const observedFiltering = filterObserver.result();
  return { flow: ledger.result(), ...(pedestrians && { pedestrian_flow: pedestrians.result() }),
    trips: [...ledger.trips.values()], crossings, discharge_by_movement: discharge,
    green_cycles: cycles.map(cycle => {
      const { green_start_tick: start, green_end_tick: end, stopped_on_approach_ids: beforeGreen } = cycle;
      const cohort = new Set(beforeGreen);
      const departed = upstreamCrossings.filter(row => start <= row.decision_tick && row.decision_tick < end && cohort.has(row.agent_id));
      return { ...cycle, stopped_cohort_crossed_ids: departed.map(row => row.agent_id),
        stopped_cohort_cleared_tick: beforeGreen.length && departed.length === beforeGreen.length ? departed.at(-1).tick : null };
    }),
    downstream_wait: { vehicle_ticks: downstreamWaitTicks, vehicle_ids: [...downstreamWaiters], first_decision_tick: firstDownstreamWait,
      last_decision_tick: lastDownstreamWait },
    filtering: { parallel_frames: parallelFrames, parallel_pair_ids: [...parallelPairs].map(pair => JSON.parse(pair)),
      parallel_min_clearance_m: parallelClearance === Infinity ? null : parallelClearance,
      policy_passes: policyPasses, observed_passes: observedFiltering.passes, measurement: observedFiltering },
    footprint_audit: audit.result(), trace_sha256: trace.digest("hex") };
}

export function runMixedJunctionExperiment({ pedestrians = false, behaviourLegacy } = {}) {
  const cases = pedestrians ? ["open-filtering", "queued-filtering"] : CASES;
  const scenarios = cases.map(name => createMixedJunctionScenario(name, { pedestrians, behaviourLegacy }));
  const arrivals = JSON.stringify(scenarios[0].arrivals);
  requireValid(scenarios.every(scenario => JSON.stringify(scenario.arrivals) === arrivals), "Expected fixed mixed junction demand");
  const walkingDemand = pedestrians ? JSON.stringify(scenarios[0].pedestrians) : undefined;
  requireValid(!pedestrians || scenarios.every(scenario => JSON.stringify(scenario.pedestrians) === walkingDemand),
    "Expected fixed pedestrian demand");
  const runs = Object.fromEntries(cases.map((name, index) => [name, measure(scenarios[index])]));
  const compare = (reference, treatment) => Object.fromEntries(["all", ...MOVEMENTS].map(movement => [movement,
    compareGreenDischarge(runs[reference].discharge_by_movement[movement], runs[treatment].discharge_by_movement[movement],
      [5_000_000_000, 10_000_000_000])]));
  const comparison = pedestrians ? { downstream_queue: compare("open-filtering", "queued-filtering") } :
    Object.fromEntries(["open", "queued"].map(condition => [condition, compare(`${condition}-centered`, `${condition}-filtering`)]));
  return { experiment: "synthetic-mixed-junction", step_ns: STEP_NS, duration_ticks: DURATION,
    last_request_tick: scenarios[0].arrivals.at(-1).tick, receiving_queue_release_tick: RECEIVING_RELEASE,
    stopped_threshold_mps: STOPPED_MPS, demand_sha256: createHash("sha256").update(arrivals).digest("hex"),
    ...(walkingDemand && { pedestrian_demand_sha256: createHash("sha256").update(walkingDemand).digest("hex") }), runs, comparison };
}

if (import.meta.main) {
  try {
    let report;
    const usage = `Usage: node research/corridor-mixed-junction.mjs [--pedestrians] [--export <new-directory> --case <${CASES.join("|")}>] [--behaviour-legacy <pre-g27|off>]`;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" }, help: { type: "boolean" },
      pedestrians: { type: "boolean" }, "behaviour-legacy": { type: "string" } } });
    const options = { pedestrians: values.pedestrians, behaviourLegacy: values["behaviour-legacy"] };
    if (values.help) console.log(usage);
    else if (values.export && values.case) console.log(await writeCorridorPackage(createMixedJunctionScenario(values.case, options), values.export));
    else if (values.export !== undefined || values.case !== undefined) throw new Error(usage);
    else console.log(JSON.stringify(report = runMixedJunctionExperiment(options), null, 2));
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(runMixedJunctionExperiment(options), "runs", values.case)) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
