import { CorridorWorld } from "./corridor-world.mjs";
import { createCrosswalkPassageObserver } from "./crosswalk-passage-observer.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { ReplayWorld } from "./replay.mjs";
import { requireValid } from "./road-map.mjs";

const SECOND_NS = 1e9;
const CROSSWALK_ID = "C";
const MIN_OVERLAP_NS = 0.5 * SECOND_NS;
const SCREEN_MPS = [0.35, 2.5];

function offset([x, y, z], dx, dy, distance) {
  return [x + dx * distance, y + dy * distance, z];
}

export function pedestrianGeometry(crosswalk_path_m, crosswalk_width_m, inset_m, side_tolerance_m) {
  const [a, b] = crosswalk_path_m;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  requireValid(Number.isFinite(length) && Number.isFinite(inset_m) && inset_m > 0 && length > 2 * inset_m &&
    Number.isFinite(crosswalk_width_m) && crosswalk_width_m > 0 && Number.isFinite(side_tolerance_m) && side_tolerance_m >= 0,
  "Invalid crosswalk gates");
  const dx = (b[0] - a[0]) / length, dy = (b[1] - a[1]) / length;
  return { path_m: [offset(a, dx, dy, inset_m), offset(b, -dx, -dy, inset_m)], width_m: crosswalk_width_m + 2 * side_tolerance_m,
    crosswalk_path_m, crosswalk_width_m };
}

export async function observeRecordedPedestrians(scenario, geometry, directions, onObservation) {
  const observer = createCrosswalkPassageObserver({ ...geometry, ...(directions && {
    include: agent => directions.some(([entry, exit]) => agent.source_entry_label === entry && agent.source_exit_label === exit),
  }) });
  const observe = frame => {
    observer.observe(frame);
    onObservation?.(frame);
  };
  const world = new ReplayWorld();
  try {
    observe(await world.reset(scenario));
    let step;
    do {
      step = await world.step();
      observe(step.observation);
    } while (!step.done);
    return observer.result();
  } finally {
    await world.close();
  }
}

function midpoint(sorted) {
  if (!sorted.length) return null;
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

function summarize(pairs, exposureS) {
  const sorted = pairs.toSorted((a, b) => a.entry_time_ns - b.entry_time_ns);
  let concurrent = [];
  let peak = 0;
  let overlapPairs = 0;
  let opposingPairs = 0;
  for (const pair of sorted) {
    concurrent = concurrent.filter(other => other.exit_time_ns > pair.entry_time_ns);
    for (const other of concurrent) {
      if (Math.min(other.exit_time_ns, pair.exit_time_ns) - pair.entry_time_ns < MIN_OVERLAP_NS) continue;
      overlapPairs++;
      if (other.direction !== pair.direction) opposingPairs++;
    }
    concurrent.push(pair);
    peak = Math.max(peak, concurrent.length);
  }
  return { completed: pairs.length, completions_per_minute: pairs.length * 60 / exposureS,
    peak_concurrent: peak, overlap_pairs_ge_0_5s: overlapPairs,
    opposing_overlap_pairs_ge_0_5s: opposingPairs,
    duration_p50_s: midpoint(pairs.map(pair => pair.duration_s).sort((a, b) => a - b)) };
}

export function pedestrianScenario(recording, comparison, pedestrian_flow) {
  const { geometry, requests } = comparison;
  const [a, b] = geometry.crosswalk_path_m;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const dx = (b[0] - a[0]) / length, dy = (b[1] - a[1]) / length;
  const half = geometry.crosswalk_width_m / 2;
  const { coordinate_frame, site_id, source } = recording.manifest;
  return {
    manifest: { schema_version: "0.1", scenario_id: `pedestrian-passage-${source?.recording_id ?? site_id}`, site_id, coordinate_frame,
      step_ns: comparison.step_ns, duration_ticks: comparison.duration_ticks, source, closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", coordinate_frame, lanes: [], movements: [], stop_lines: [], signal_groups: [],
      crosswalks: [{ id: CROSSWALK_ID, path_m: geometry.crosswalk_path_m, conflict_movement_ids: [],
        polygon_m: [offset(a, -dy, dx, half), offset(b, -dy, dx, half), offset(b, dy, -dx, half), offset(a, dy, -dx, half)],
        ...(pedestrian_flow && { pedestrian_flow }) }] },
    arrivals: [], pedestrians: requests,
  };
}

export function createPedestrianComparisonObserver(comparison) {
  const observer = createCrosswalkPassageObserver(comparison.geometry);
  const expected = new Map(comparison.field_pairs.map(pair => [pair.agent_id, pair]));
  let overlapFrames = 0;
  let lastTick = -1;
  return {
    observe(observation) {
      requireValid(observation.tick === lastTick + 1 && observation.time_ns === observation.tick * comparison.step_ns,
        "Expected consecutive observations on the comparison clock");
      lastTick = observation.tick;
      const bodies = observation.agents.map(agent => {
        requireValid(expected.has(agent.id) && agent.type === "pedestrian" && agent.valid,
          `Unexpected comparison agent ${agent.id}`);
        return footprint(agent);
      });
      if (bodies.some((body, index) => bodies.slice(index + 1).some(other => footprintsOverlap(body, other)))) overlapFrames++;
      observer.observe(observation);
    },
    result() {
      requireValid(lastTick === comparison.duration_ticks, "Incomplete pedestrian comparison window");
      const { pairs, entries, duration_s } = observer.result();
      const entered = new Set();
      for (const entry of entries) {
        requireValid(!entered.has(entry.agent_id) && expected.get(entry.agent_id).direction === entry.direction,
          `Unexpected or duplicate passage for ${entry.agent_id}`);
        entered.add(entry.agent_id);
      }
      const meanError = (rows, error) => rows.length ? rows.reduce((sum, row) => sum + Math.abs(error(row)), 0) / rows.length : null;
      return { ...summarize(pairs, duration_s), entered: entries.length, unmatched_passages: expected.size - pairs.length,
        entry_mae_s: meanError(entries, entry => (entry.time_ns - expected.get(entry.agent_id).entry_time_ns) / SECOND_NS),
        duration_mae_s: meanError(pairs, pair => pair.duration_s - expected.get(pair.agent_id).duration_s),
        body_overlap_frames: overlapFrames };
    },
  };
}

function simulate(recording, comparison, flow) {
  const world = new CorridorWorld();
  const observer = createPedestrianComparisonObserver(comparison);
  let spawned = 0;
  let cleared = 0;
  observer.observe(world.reset(pedestrianScenario(recording, comparison, flow)));
  let step;
  do {
    step = world.step();
    observer.observe(step.observation);
    for (const event of step.events) {
      if (event.type === "spawn") spawned++;
      if (event.type === "despawn") cleared++;
    }
  } while (!step.done);
  return { ...observer.result(), spawned, cleared, pending_at_end: step.observation.pending.pedestrian };
}

export function buildPedestrianDemand(recording, geometry, observed, { speed_mps = 1.2, columns = 2, following_gap_m = 0.2,
  entry_speed_model } = {}) {
  const { step_ns, duration_ticks, source } = recording.manifest;
  const lengthToGate = Math.hypot(...geometry.path_m[0].map((value, axis) => value - geometry.crosswalk_path_m[0][axis]));
  requireValid(Number.isFinite(speed_mps) && speed_mps > 0 && speed_mps * step_ns / SECOND_NS < lengthToGate,
    "Walking speed and step must allow observing the inset measurement gates");
  requireValid(entry_speed_model === undefined || (Number.isFinite(entry_speed_model?.intercept_mps) &&
    Number.isFinite(entry_speed_model.slope) && entry_speed_model.slope >= 0), "Invalid pedestrian entry speed model");
  const candidates = observed.pairs.filter(({ mean_speed_mps }) => mean_speed_mps >= SCREEN_MPS[0] && mean_speed_mps <= SCREEN_MPS[1])
    .sort((a, b) => a.entry_time_ns - b.entry_time_ns || a.id.localeCompare(b.id));
  const requests = [];
  const field_pairs = [];
  const sourcePedestrianIds = [];
  for (const pair of candidates) {
    const speed = entry_speed_model && Number.isFinite(pair.entry_speed_mps) && pair.entry_speed_mps > 0 ?
      Math.max(SCREEN_MPS[0], Math.min(SCREEN_MPS[1], entry_speed_model.intercept_mps + entry_speed_model.slope * pair.entry_speed_mps)) :
      speed_mps;
    requireValid(speed * step_ns / SECOND_NS < lengthToGate, "Fitted walking speed must allow observing the inset measurement gates");
    const leadTime = lengthToGate / speed * SECOND_NS;
    const tick = Math.round((pair.entry_time_ns - leadTime) / step_ns);
    if (tick < 1 || tick > duration_ticks) continue;
    const id = `walker-${requests.length + 1}`;
    sourcePedestrianIds.push(pair.agent_id);
    requests.push({ id, direction: pair.direction === "a_to_b" ? 1 : -1, tick, speed_mps: speed, crosswalk_id: CROSSWALK_ID });
    field_pairs.push({ agent_id: id, direction: pair.direction, entry_time_ns: pair.entry_time_ns, exit_time_ns: pair.exit_time_ns,
      duration_s: pair.duration_s });
  }
  const comparison = { schema: "amit-pedestrian-passage-v1", source, step_ns, duration_ticks, geometry, requests, field_pairs };
  const flow = { width_m: geometry.crosswalk_width_m, columns, following_gap_m };
  return { case: comparison, flow, sourcePedestrianIds, field: summarize(field_pairs, duration_ticks * step_ns / SECOND_NS),
    coverage: { entries: observed.entries.length, complete_gate_pairs: observed.pairs.length, censored: observed.censored.length,
      speed_screen_mps: SCREEN_MPS, speed_excluded: observed.pairs.length - candidates.length,
      request_outside_window: candidates.length - requests.length } };
}

export function comparePedestrianPassages(recording, geometry, observed, options) {
  const { sourcePedestrianIds, ...report } = buildPedestrianDemand(recording, geometry, observed, options);
  return { ...report, serialized: simulate(recording, report.case), striped: simulate(recording, report.case, report.flow) };
}
