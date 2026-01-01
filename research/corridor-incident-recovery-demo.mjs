import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { createRoadIncidentScene } from "./corridor-road-incident-demo.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { compareRecoveryTimeline } from "./incident-recovery-observer.mjs";
import { createRampQueueObserver } from "./ramp-queue-observer.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

const variants = ["open", "immediate", "staged", "reclosure"];
const bridge = { id: "bridge-incident", kind: "bridge_failure", lane_ids: ["span"] };
const debris = { id: "workzone-obstruction", kind: "obstruction", lane_ids: ["span"] };
const confirmation = 20;

export function createIncidentRecoveryReplay(variant) {
  requireValid(variants.includes(variant), "Expected open, immediate, staged or reclosure");
  const scenario = createRoadIncidentScene(false);
  Object.assign(scenario.manifest, { scenario_id: `bridge-recovery-${variant}`, duration_ticks: 1800 });
  scenario.map.lanes.unshift({ id: "feed", centerline_m: [[-160, 0, 8], [0, 0, 8]],
    width_m: 3.5, successors: ["ramp"], allowed_types: ["car", "motorcycle"] });
  const actions = Array.from({ length: scenario.manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  for (let index = 0; index < 36; index++) {
    const type = index % 3 === 0 ? "motorcycle" : "car";
    const arrival = (id, start, end) => ({ id, type, start_lane_id: start, end_lane_id: end,
      desired_mps: 10, entry_speed_mps: 10, entry_front_s_m: CAR_LENGTH_M });
    actions[index * 25].arrivals = [arrival(`upper-${index}`, "feed", "exit")];
    if (index % 4 === 0) actions[index * 25].arrivals.push(arrival(`lower-${index}`, "ground", "ground"));
  }
  if (variant !== "open") {
    actions[99].physics = { road_incidents: [{ ...bridge, effect: "reported" }] };
    actions[119].physics = { road_incidents: [{ ...bridge, effect: "closed" }] };
    if (variant === "immediate") actions[459].physics = { cleared_road_incidents: [bridge.id] };
    else {
      actions[459].physics = { road_incidents: [{ ...bridge, effect: "restricted", speed_limit_mps: 3 }] };
      actions[619].physics = { cleared_road_incidents: [bridge.id] };
    }
    if (variant === "reclosure") {
      actions[519].physics = { road_incidents: [{ ...debris, effect: "closed" }] };
      actions[599].physics = { cleared_road_incidents: [debris.id] };
    }
  }
  return { scenario, actions };
}

function measure(variant) {
  const { scenario, actions } = createIncidentRecoveryReplay(variant);
  const queueObserver = createRampQueueObserver(scenario.map, { lane_ids: ["feed", "ramp"],
    max_speed_mps: 2, max_gap_m: 6, step_ns: scenario.manifest.step_ns });
  const world = new CorridorWorld();
  const exits = new Map(), trace = [];
  let requested = 0, upperExited = 0, upperPassed = 0, upperPending = 0, queue_tail_truncated_ticks = 0;
  function collect(observation) {
    const { tick, agents, closed_lane_ids, road_incidents = [] } = observation;
    const status = closed_lane_ids.includes("span") ? "closed" :
      road_incidents.some(row => row.effect === "restricted" && row.lane_ids.includes("span")) ? "restricted" : "open";
    const sample = queueObserver.step({ tick, agents });
    if (sample?.upstream_censored) queue_tail_truncated_ticks++;
    trace.push({ tick, status, passed: upperPassed, exited: upperExited,
      queue: sample && { vehicles: sample.queued_vehicles + upperPending, length_m: sample.queue_length_m } });
  }
  collect(world.reset(scenario));
  for (const action of actions) {
    const frame = world.step(action);
    const { observation, events, boundary } = frame;
    requested += boundary.requested.length;
    for (const { id } of boundary.requested) if (id.startsWith("upper-")) upperPending++;
    for (const id of boundary.entered) if (id.startsWith("upper-")) upperPending--;
    for (const row of boundary.exited) {
      exits.set(row.id, row.tick);
      if (row.id.startsWith("upper-")) upperExited++;
    }
    for (const row of events) if (row.type === "lane_enter" && row.lane_id === "span" && row.agent_id.startsWith("upper-")) upperPassed++;
    collect(observation);
    const pending = Object.values(observation.pending).reduce((sum, count) => sum + count, 0);
    requireValid(requested === pending + observation.agents.length + exits.size && upperPending >= 0,
      `Bridge recovery lost demand at step ${observation.tick}`);
  }
  requireValid(exits.size === requested, "Bridge recovery ended with unfinished demand");
  return { trace, exits, queue_tail_truncated_ticks };
}

// One variant's own run, for its exported package: the same quantities for every variant (open included), so design
// points compare by name. Exit times are boundary exit ticks times the step.
function measureRun(variant) {
  const { trace, exits, queue_tail_truncated_ticks } = measure(variant);
  const step_s = createRoadIncidentScene(false).manifest.step_ns / 1e9;
  const upper = [...exits].filter(([id]) => id.startsWith("upper-")).map(([, tick]) => tick * step_s);
  const queues = trace.filter(row => row.queue).map(row => row.queue);
  return { completed: exits.size, upper_completed: upper.length,
    upper_mean_exit_s: upper.length ? upper.reduce((sum, value) => sum + value, 0) / upper.length : null,
    upper_last_exit_s: upper.length ? upper.reduce((a, b) => Math.max(a, b)) : null,
    closed_ticks: trace.filter(row => row.status === "closed").length,
    restricted_ticks: trace.filter(row => row.status === "restricted").length,
    peak_queue_vehicles: queues.reduce((peak, row) => Math.max(peak, row.vehicles), 0),
    peak_queue_length_m: queues.reduce((peak, row) => Math.max(peak, row.length_m), 0), queue_tail_truncated_ticks };
}

export function compareIncidentRecovery() {
  const reference = measure("open");
  const step_ns = createRoadIncidentScene(false).manifest.step_ns;
  const lowerExits = run => Object.fromEntries([...run.exits].filter(([id]) => id.startsWith("lower-")));
  const lowerReference = lowerExits(reference);
  return { step_ns, confirmation_ticks: confirmation, ...Object.fromEntries(variants.slice(1).map(variant => {
    const trial = measure(variant);
    const lower_exits = lowerExits(trial);
    requireValid(JSON.stringify(lower_exits) === JSON.stringify(lowerReference), "Bridge recovery affected the independent road below");
    const delays = [...reference.exits].filter(([id]) => id.startsWith("upper-"))
      .map(([id, tick]) => (trial.exits.get(id) - tick) * step_ns / 1e9);
    return [variant, { ...compareRecoveryTimeline(reference.trace, trial.trace, { step_ns, confirmation_ticks: confirmation }),
      completed: trial.exits.size, lower_exits, queue_tail_truncated_ticks: trial.queue_tail_truncated_ticks,
      mean_upper_delay_s: delays.reduce((sum, delay) => sum + delay, 0) / delays.length, max_upper_delay_s: Math.max(...delays) }];
  })) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, variant: { type: "string", default: "staged" }, export: { type: "string" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = compareIncidentRecovery(), null, 2));
    else {
      const { scenario, actions } = createIncidentRecoveryReplay(values.variant);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : { ...measureRun(values.variant),
        // The recovery timeline is measured against the open reference, which has none of its own.
        ...(values.variant !== "open" && { vs_open: pick(compareIncidentRecovery(), values.variant) }) }) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
