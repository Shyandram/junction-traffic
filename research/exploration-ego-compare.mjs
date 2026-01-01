import { CorridorWorld } from "./corridor-world.mjs";
import { createExplorationTrial, HybridCorridorWorld } from "./exploration-corridor.mjs";
import { createWaveDemand, waveCount } from "./exploration-ego.mjs";
import { isRecord, requireValid } from "./road-map.mjs";

function egoEntryLane(trial) {
  return trial.chunks.find(chunk => chunk.index === trial.ego.entryChunk).main.entry_lane_id;
}

export function egoFullMicroScenario(trial) {
  requireValid(trial.ego?.preload && !trial.ego.unload, "T2 requires ego preload: true and unload: false");
  const { ego, map, manifest, sections, restrictions } = trial;
  const { external_flow, ...closed_loop } = manifest.closed_loop;
  const start = sections[0].id;
  const terminal = sections.at(-1).id;
  const demand = createWaveDemand({ seed: manifest.generation.seed, fromWave: 0, toWave: waveCount(manifest.duration_ticks) });
  const arrivals = demand.filter(trip => trip.request_tick <= manifest.duration_ticks).map(trip => ({ id: trip.id,
    type: trip.type, tick: trip.request_tick, desired_mps: trip.desired_mps, start_lane_id: start, end_lane_id: terminal }));
  arrivals.push({ id: ego.id, type: "car", tick: ego.entryTick, desired_mps: ego.desiredMps, start_lane_id: egoEntryLane(trial),
    end_lane_id: trial.egoRoute.goalLaneId });
  return { manifest: { ...manifest, closed_loop }, map, arrivals, closures: restrictions ? [restrictions] : [] };
}

function measureFullMicro(trial, detectorLanes) {
  const world = new CorridorWorld();
  const scenario = egoFullMicroScenario(trial);
  const { id } = trial.ego;
  const egoArrival = scenario.arrivals.at(-1);
  const requestTicks = new Map(scenario.arrivals.map(row => [row.id, row.tick]));
  let fallback = false;
  try {
    world.reset(scenario);
  } catch (error) {
    // Other validation errors are errors in the paired fixture and must not be hidden by the alternate entrance.
    if (error.message !== `No route for ${id}: ${egoArrival.start_lane_id} -> ${egoArrival.end_lane_id}`) throw error;
    world.reset({ ...scenario, arrivals: [...scenario.arrivals.slice(0, -1), { ...egoArrival, start_lane_id: trial.sections[0].id }] });
    fallback = true;
  }
  const crossings = [];
  const travel = [];
  let spawn, goal, result;
  do {
    result = world.step();
    for (const event of result.events) {
      if (event.agent_id === id) {
        if (fallback ? event.type === "lane_enter" && event.lane_id === egoArrival.start_lane_id : event.type === "spawn") spawn = event.tick;
        if (event.type === "despawn" && event.reason === "route_completed") goal = event.tick;
      } else if (event.type === "despawn" && event.reason === "route_completed") {
        travel.push(event.tick - requestTicks.get(event.agent_id));
      }
      const chunkIndex = event.type === "lane_enter" ? detectorLanes.get(event.lane_id) : undefined;
      if (chunkIndex !== undefined) crossings.push({ chunkIndex, tick: event.tick });
    }
  } while (!goal && !result.done);
  requireValid(spawn && goal && goal > spawn, "The all-micro T2 ego did not finish its route");
  return { spawn, goal, crossings, travel, fallback };
}

function measureHybrid(trial, throughTick) {
  const crossings = [];
  const travel = [];
  const world = new HybridCorridorWorld({ onDetectorCrossing(row) { crossings.push(row); } });
  world.reset(trial);
  let spawn, result;
  while (!world.done) {
    result = world.step();
    for (const event of result.events) {
      if (event.type === "spawn" && event.agent_id === trial.ego.id) spawn = event.tick;
      if (event.type === "network_exit" && event.tick <= throughTick) travel.push(event.tick - event.request_tick);
    }
  }
  const goal = result.observation.tick;
  requireValid(spawn && result.observation.exploration.ego.goal_reached && goal > spawn, "The hybrid T2 ego did not finish its route");
  return { spawn, goal, crossings, travel };
}

function armResult(run, detectorLanes, { start, end, binTicks, stepS }) {
  const binCount = Math.max(0, Math.floor((end - start) / binTicks) + 1);
  const detectors = Object.fromEntries([...detectorLanes.values()].map(index => [index, Array(binCount).fill(0)]));
  for (const { chunkIndex, tick } of run.crossings) {
    if (tick >= start && tick <= end) detectors[chunkIndex][Math.floor((tick - start) / binTicks)]++;
  }
  const mean = run.travel.length ? run.travel.reduce((sum, ticks) => sum + ticks, 0) * stepS / run.travel.length : null;
  return { ego_spawn_tick: run.spawn, ego_goal_tick: run.goal, ego_travel_s: (run.goal - run.spawn) * stepS,
    detectors, all_trip_mean_travel_s: mean };
}

// The pure T2 arithmetic over two measured runs ({ spawn, goal, crossings, travel }); exported so it can be tested on
// hand-made crossing lists. detectorIndexes are the chunk indexes of the detectors.
export function compareT2Runs(hybridRun, microRun, detectorIndexes, { binTicks, stepS }) {
  const detectorLanes = new Map(detectorIndexes.map(index => [index, index]));
  const bins = { start: hybridRun.spawn, end: microRun.goal, binTicks, stepS };
  const hybrid = armResult(hybridRun, detectorLanes, bins);
  const full_micro = armResult(microRun, detectorLanes, bins);
  const ego_error = Math.abs(hybrid.ego_travel_s - full_micro.ego_travel_s) / full_micro.ego_travel_s;
  // A comparison ending earlier than the measurement interval, or a detector with no micro crossings, cannot supply WAPE.
  const detector_span_complete = hybridRun.goal >= microRun.goal && hybridRun.spawn <= microRun.goal;
  const flow_wape = Object.fromEntries(Object.entries(full_micro.detectors).map(([chunk, counts]) => {
    const denominator = counts.reduce((sum, count) => sum + count, 0);
    const numerator = counts.reduce((sum, count, bin) => sum + Math.abs(hybrid.detectors[chunk][bin] - count), 0);
    return [chunk, detector_span_complete && denominator ? numerator / denominator : null];
  }));
  const measured = hybrid.all_trip_mean_travel_s !== null && full_micro.all_trip_mean_travel_s !== null;
  const all_trip_bias = measured ? (hybrid.all_trip_mean_travel_s - full_micro.all_trip_mean_travel_s) / full_micro.all_trip_mean_travel_s : null;
  return { hybrid, full_micro, t2: { ego_error, flow_wape, all_trip_bias, pass_a: ego_error <= 0.05,
    pass_b: detector_span_complete && Object.values(flow_wape).every(error => error !== null && error <= 0.1), detector_span_complete } };
}

export function runEgoComparison(trialOptions = {}) {
  const { ego: options } = trialOptions;
  requireValid(isRecord(options), "T2 requires ego trial options");
  requireValid(!Object.hasOwn(options, "unload") || options.unload === false, "T2 requires unload: false");
  requireValid(!Object.hasOwn(options, "preload") || options.preload === true, "T2 requires preload: true");
  const trial = createExplorationTrial({ ...trialOptions, ego: { ...options, unload: false, preload: true } });
  const { ego, egoRoute } = trial;
  const detectorLanes = new Map(trial.chunks.filter(({ index }) => index > ego.entryChunk && index <= egoRoute.goalIndex &&
    (index - ego.entryChunk) % ego.detectorEvery === 0).map(chunk => [chunk.main.entry_lane_id, chunk.index]));
  const microRun = measureFullMicro(trial, detectorLanes);
  const hybridRun = measureHybrid(trial, microRun.goal);
  const { hybrid, full_micro, t2: { ego_error, flow_wape, all_trip_bias, pass_a, pass_b, detector_span_complete } } =
    compareT2Runs(hybridRun, microRun, [...detectorLanes.values()], { binTicks: ego.binTicks, stepS: trial.manifest.step_ns / 1e9 });
  return { hybrid, full_micro, t2: { ego_error, flow_wape, all_trip_bias, pass_a, pass_b,
    fallback_entry: microRun.fallback, detector_span_complete,
    ...(ego.mesoAheadChunks === 1 ? { t2_meso_ahead_chunks: 1 } : {}) } };
}
