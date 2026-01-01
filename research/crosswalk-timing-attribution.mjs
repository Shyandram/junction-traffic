import { createCrosswalkEncounterObserver, crosswalkRectangle } from "./crosswalk-encounter-observer.mjs";
import { isVector, requireValid } from "./road-map.mjs";

function validateTrace(frames, name) {
  requireValid(Array.isArray(frames), `Expected ${name} crosswalk frames`);
  let previousTick = -1;
  let previousTime = -1;
  for (const frame of frames) {
    requireValid(Number.isSafeInteger(frame?.tick) && frame.tick > previousTick &&
      Number.isSafeInteger(frame.time_ns) && frame.time_ns > previousTime && Array.isArray(frame.agents),
    `Expected increasing crosswalk ticks and times in ${name} frames`);
    previousTick = frame.tick;
    previousTime = frame.time_ns;
  }
}

function partition(agents) {
  const pedestrians = [];
  const vehicles = [];
  for (const agent of agents) {
    (agent.type === "pedestrian" ? pedestrians : vehicles).push(agent);
  }
  return { pedestrians, vehicles };
}

function boundaryFraction(from, to, entering, inside) {
  let lower = 0, upper = 1;
  for (let i = 0; i < 24; i++) {
    const middle = (lower + upper) / 2;
    const point = from.map((coordinate, axis) => coordinate + middle * (to[axis] - coordinate));
    if (inside(point) === entering) upper = middle;
    else lower = middle;
  }
  return (lower + upper) / 2;
}

function completeTraversal(track, inside) {
  const first = track.findIndex(pose => pose.inside);
  const last = track.findLastIndex(pose => pose.inside);
  if (first < 1 || last === track.length - 1) return null;
  const visit = track.slice(first - 1, last + 2);
  if (visit.some((pose, index) => pose.tick !== visit[0].tick + index ||
    (index > 0 && index < visit.length - 1 && !pose.inside))) return null;
  let seconds = 0, distance = 0;
  for (let i = 1; i < visit.length; i++) {
    const from = visit[i - 1], to = visit[i];
    const fraction = i === 1 ? 1 - boundaryFraction(from.position, to.position, true, inside) :
      i === visit.length - 1 ? boundaryFraction(from.position, to.position, false, inside) : 1;
    seconds += fraction * (to.time_ns - from.time_ns) / 1e9;
    distance += fraction * Math.hypot(to.position[0] - from.position[0], to.position[1] - from.position[1]);
  }
  return seconds > 0 ? { dwell_s: seconds, path_m: distance, mean_speed_mps: distance / seconds } : null;
}

/** Measure a single observed traversal per vehicle with a visible pose on both sides of the boundary. */
export function compareCrosswalkVehicleTraversal({ geometry, observed, simulated, groupBy }) {
  validateTrace(observed, "observed");
  validateTrace(simulated, "simulated");
  const inside = crosswalkRectangle(geometry.path_m, geometry.width_m, geometry.vertical_tolerance_m);
  const observedByTick = new Map(observed.map(frame => [frame.tick, frame]));
  const tracks = [new Map(), new Map()];
  for (const frame of simulated) {
    const field = observedByTick.get(frame.tick);
    if (!field) continue;
    requireValid(field.time_ns === frame.time_ns, `Crosswalk clock disagreement at tick ${frame.tick}`);
    for (const [index, { tick, time_ns, agents }] of [field, frame].entries()) {
      for (const { id, type, valid, position_m: position } of agents) {
        if (!valid || (type !== "car" && type !== "motorcycle") || !isVector(position)) continue;
        if (!tracks[index].has(id)) tracks[index].set(id, []);
        tracks[index].get(id).push({ tick, time_ns, position, inside: inside(position) });
      }
    }
  }
  const matched = [];
  for (const [id, fieldTrack] of tracks[0]) {
    const modelTrack = tracks[1].get(id);
    if (!modelTrack) continue;
    const field = completeTraversal(fieldTrack, inside), model = completeTraversal(modelTrack, inside);
    if (field && model) matched.push({ id, field, model });
  }
  function summarize(rows) {
    const metrics = ["dwell_s", "path_m", "mean_speed_mps"];
    return { matched_vehicles: rows.length, ...Object.fromEntries(metrics.map(metric => {
      const fieldMean = rows.reduce((sum, row) => sum + row.field[metric], 0) / rows.length;
      const modelMean = rows.reduce((sum, row) => sum + row.model[metric], 0) / rows.length;
      return [metric, rows.length ? { field_mean: fieldMean, simulated_mean: modelMean, bias: modelMean - fieldMean } : null];
    })) };
  }
  return { ...summarize(matched), ...(groupBy && { by_group: Object.fromEntries(
    [...Map.groupBy(matched, row => groupBy(row.id))].map(([name, rows]) => [name, summarize(rows)])) }) };
}

/** Compare matched poses at common observation ticks. The mixed arms do not feed poses back into a world. */
export function compareCrosswalkTiming({ geometry, observed, simulated, fieldTicks } = {}) {
  validateTrace(observed, "observed");
  validateTrace(simulated, "simulated");
  requireValid(fieldTicks === undefined || (fieldTicks instanceof Set &&
    [...fieldTicks].every(tick => Number.isSafeInteger(tick) && tick >= 0)), "Expected fieldTicks to be a Set of nonnegative integer ticks");
  const names = ["field", "simulated_pedestrians", "simulated_vehicles", "simulated"];
  const arms = Object.fromEntries(names.map(name => [name, createCrosswalkEncounterObserver(geometry)]));

  let observedIndex = 0;
  let simulatedIndex = 0;
  let common = 0;
  let compared = 0;
  let first = null;
  let last = null;
  while (observedIndex < observed.length && simulatedIndex < simulated.length) {
    const field = observed[observedIndex];
    const model = simulated[simulatedIndex];
    if (field.tick < model.tick) {
      observedIndex++;
      continue;
    }
    if (model.tick < field.tick) {
      simulatedIndex++;
      continue;
    }
    observedIndex++;
    simulatedIndex++;
    common++;
    const { tick, time_ns } = field;
    requireValid(time_ns === model.time_ns, `Crosswalk clock disagreement at tick ${tick}`);
    if (fieldTicks && !fieldTicks.has(tick)) continue;

    arms.field.observe(field);
    arms.simulated.observe(model);
    const measured = partition(field.agents);
    const modeled = partition(model.agents);
    arms.simulated_pedestrians.observe({ tick, time_ns, agents: [...modeled.pedestrians, ...measured.vehicles] });
    arms.simulated_vehicles.observe({ tick, time_ns, agents: [...measured.pedestrians, ...modeled.vehicles] });
    compared++;
    first ??= tick;
    last = tick;
  }
  return {
    method: "crosswalk-timing-attribution-v1",
    trace: {
      observed_frames: observed.length, simulated_frames: simulated.length, common_frames: common, compared_frames: compared,
      observed_only_frames: observed.length - common, simulated_only_frames: simulated.length - common,
      excluded_common_frames: common - compared, requested_field_ticks: fieldTicks?.size ?? null,
      requested_ticks_without_common_frames: fieldTicks ? fieldTicks.size - compared : null,
      first_compared_tick: first, last_compared_tick: last,
    },
    ...Object.fromEntries(names.map(name => [name, arms[name].result().exposure])),
  };
}

/** Align a complete simulated vehicle visit to its measured entry without stretching its poses. */
export function compareCrosswalkVehicleEntryAlignment({ geometry, observed, simulated } = {}) {
  validateTrace(observed, "observed");
  validateTrace(simulated, "simulated");
  const observedByTick = new Map(observed.map(frame => [frame.tick, frame]));
  const common = new Map();
  const fieldVisits = new Map(), modelVisits = new Map();
  const inside = crosswalkRectangle(geometry.path_m, geometry.width_m, geometry.vertical_tolerance_m);
  const include = geometry.includeVehicle ?? (agent => agent.type === "car" || agent.type === "motorcycle");
  function record(frame, visits) {
    for (const agent of frame.agents) {
      if (!agent.valid || agent.type === "pedestrian" || !include(agent) || !isVector(agent.position_m) || !inside(agent.position_m)) continue;
      if (!visits.has(agent.id)) visits.set(agent.id, []);
      visits.get(agent.id).push({ tick: frame.tick, agent });
    }
  }
  for (const frame of simulated) {
    const field = observedByTick.get(frame.tick);
    if (!field) continue;
    requireValid(field.time_ns === frame.time_ns, `Crosswalk clock disagreement at tick ${frame.tick}`);
    common.set(frame.tick, field);
    record(field, fieldVisits);
    record(frame, modelVisits);
  }
  const complete = visits => visits && common.has(visits[0].tick - 1) && common.has(visits.at(-1).tick + 1) &&
    visits.every((pose, index) => pose.tick === visits[0].tick + index);
  const names = ["field", "observed_pedestrians_simulated_vehicles", "observed_pedestrians_aligned_vehicles"];
  const vehicles = names.map(() => new Map());
  function add(rows, start, schedule) {
    for (const [index, { agent }] of rows.entries()) {
      const tick = start + index;
      if (!schedule.has(tick)) schedule.set(tick, []);
      schedule.get(tick).push(agent);
    }
  }
  let matched = 0;
  let fieldDwell = 0, simulatedDwell = 0, absoluteDwellError = 0;
  const dwell = visits => (common.get(visits.at(-1).tick + 1).time_ns - common.get(visits[0].tick).time_ns) / 1e9;
  for (const [id, field] of fieldVisits) {
    const model = modelVisits.get(id);
    if (!complete(field) || !complete(model)) continue;
    const fieldStart = field[0].tick;
    if (!common.has(fieldStart + model.length) || !model.every((_, index) => common.has(fieldStart + index))) continue;
    matched++;
    const fieldSeconds = dwell(field), simulatedSeconds = dwell(model);
    fieldDwell += fieldSeconds;
    simulatedDwell += simulatedSeconds;
    absoluteDwellError += Math.abs(simulatedSeconds - fieldSeconds);
    add(field, fieldStart, vehicles[0]);
    add(model, model[0].tick, vehicles[1]);
    add(model, fieldStart, vehicles[2]);
  }
  const comparisons = names.map(() => createCrosswalkEncounterObserver(geometry));
  for (const [tick, frame] of common) {
    const walkers = frame.agents.filter(agent => agent.type === "pedestrian");
    for (const [index, observer] of comparisons.entries()) {
      observer.observe({ tick, time_ns: frame.time_ns, agents: [...walkers, ...(vehicles[index].get(tick) ?? [])] });
    }
  }
  return { common_frames: common.size, field_vehicles_seen: fieldVisits.size, simulated_vehicles_seen: modelVisits.size, matched_vehicles: matched,
    paired_center_dwell_s: matched ? { field_mean: fieldDwell / matched, simulated_mean: simulatedDwell / matched,
      bias: (simulatedDwell - fieldDwell) / matched, mae: absoluteDwellError / matched } : null,
    ...Object.fromEntries(names.map((name, index) => [name, comparisons[index].result().exposure])) };
}
