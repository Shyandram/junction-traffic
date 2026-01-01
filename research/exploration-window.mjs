import { stitchCorridorChunks } from "./corridor-chunks.mjs";
import { MERGE_OUTLET_CLEARANCE_M } from "./corridor-merge-guard.mjs";
import { corridorVehicleSpacing, CorridorWorld } from "./corridor-world.mjs";
import { addCorridorMerge } from "./merge-corridor-map.mjs";
import { restoreMeso } from "./exploration-checkpoint.mjs";
import { requireValid } from "./road-map.mjs";

const TOLERANCE_M = 1e-8;
export const MESO_SPEED_MPS = 13;

function cutSections(sections) {
  const ids = new Set(sections.map(section => section.id));
  return sections.map(section => ids.has(section.successor_id) ? section : { ...section, successor_id: null });
}

export function selectWindow(trial, start) {
  const count = trial.manifest.generation.micro_indexes.length;
  const offset = start - trial.chunks[0].index;
  requireValid(Number.isSafeInteger(start) && offset > 0 && offset + count < trial.chunks.length,
    "Microscopic window requires upstream and downstream chunks");
  const chunks = trial.chunks.slice(offset, offset + count);
  const end = offset + count;
  const ranges = { upstream: [], middle: [], downstream: [] };
  for (const section of trial.sections) {
    const { ordinal } = trial.sectionInfo.get(section.id);
    ranges[ordinal < offset ? "upstream" : ordinal >= end ? "downstream" : "middle"].push(section);
  }
  const route = { start: ranges.middle[0].id, end: ranges.middle.at(-1).id };
  return {
    chunks, route, indexes: chunks.map(chunk => chunk.index),
    sections: ranges.middle, laneIds: new Set(ranges.middle.map(section => section.id)),
    upstream: cutSections(ranges.upstream), upstreamIds: new Set(ranges.upstream.map(section => section.id)),
    downstream: cutSections(ranges.downstream),
    ports: { entry: chunks[0].ports.west, exit: chunks.at(-1).ports.east },
  };
}

export function windowScenario(trial, window) {
  let { map } = stitchCorridorChunks(window.chunks);
  const mergeChunk = window.chunks.find(chunk => chunk.index === trial.merge?.index);
  if (mergeChunk) {
    const merged = addCorridorMerge(map, mergeChunk);
    map = { ...merged.map, merge_zones: [merged.merge] };
  }
  const closures = trial.restrictions && map.lanes.some(lane => lane.id === trial.restrictions.lane_id) ? [trial.restrictions] : [];
  return { manifest: trial.manifest, map, arrivals: [], closures };
}

// meso → micro for one section (R14, spec §6.5), downstream first. Each queued trip's candidate front is
// min(preferred, hold, leadRear − gap), as for FIFO. A travelling hole created at arrival − hole_ticks at the
// downstream end is now d_h = (tick − (arrival − hole_ticks)) · L / hole_ticks from it; while an unconsumed hole lies
// downstream of the candidate front, it becomes one jam spacing s_j = L / storage ahead of the trip. Holes upstream of
// every trip are dropped. Returns null when a trip would not fit (the move is retried later, as before).
export function reconstructSection(queue, holes, { length_m, storage, hole_ticks, hold_m, lead_rear_m, speed_per_tick }, tick) {
  const spacing_m = length_m / storage;
  const distances = holes.map(arrival => (tick - (arrival - hole_ticks)) * length_m / hole_ticks).sort((a, b) => a - b);
  let consumed = 0;
  let leadRear = lead_rear_m;
  const rows = [];
  for (const { trip, ready_tick } of queue) {
    const { length_m: length, gap_m: gap } = corridorVehicleSpacing(trip.type);
    const preferred = Math.max(length, length_m - Math.max(0, ready_tick - tick) * speed_per_tick);
    let front = Math.min(preferred, hold_m, leadRear - gap);
    while (consumed < distances.length && distances[consumed] < length_m - front + TOLERANCE_M) {
      leadRear -= spacing_m;
      consumed++;
      front = Math.min(preferred, hold_m, leadRear - gap);
    }
    if (front < length) return null;
    rows.push({ trip, ready_tick, front_m: front, queued: front < preferred - TOLERANCE_M });
    leadRear = front - length;
  }
  return { rows, consumed_holes: consumed, rear_m: leadRear };
}

export function repartitionWindow({ trial, window, micro, upstream, downstream, trips, decisionClosed }) {
  const snapshot = micro.checkpointFlow();
  const { tick, pending } = snapshot;
  const { laneIds: inside } = window;
  const { merge } = trial;
  const feeder = merge?.approach_lane_ids[1];
  const departingPending = pending.filter(row => !inside.has(row.start_lane_id));
  if (departingPending.some(row => row.start_lane_id !== feeder)) return null;

  const sections = new Map(trial.sections.map(section => [section.id, section]));
  const laneActors = new Map(trial.sections.map(section => [section.id, []]));
  for (const row of snapshot.active) {
    const { lane_id: lane } = row;
    const { length_m } = trial.sectionInfo.get(lane);
    const nextLane = sections.get(lane).successor_id;
    const half = corridorVehicleSpacing(row.type).length_m / 2;
    const rear = row.s_m - half;
    const front = row.s_m + half;
    const retained = inside.has(lane);
    const exitsMerge = lane === merge?.target_lane_id;
    const entersMerge = nextLane === merge?.target_lane_id;
    const startsOutside = (lane === window.route.start || !retained || exitsMerge) && rear < -TOLERANCE_M;
    const endsOutside = (!retained || !inside.has(nextLane)) && front > length_m + TOLERANCE_M;
    const ownsDepartingMerge = !retained && ((entersMerge && front > length_m - merge.hold_distance_m + TOLERANCE_M) ||
      (exitsMerge && rear < MERGE_OUTLET_CLEARANCE_M - TOLERANCE_M));
    if (startsOutside || endsOutside || ownsDepartingMerge) return null;
    laneActors.get(lane).push(row);
  }
  for (const rows of laneActors.values()) rows.sort((a, b) => b.s_m - a.s_m);

  const left = upstream.checkpoint();
  const right = downstream.checkpoint();
  const backlog = [...left.pending, ...right.pending];
  if (backlog.some(row => row.entry_section_id !== feeder && inside.has(row.entry_section_id))) return null;
  const nextPending = [...pending.filter(row => inside.has(row.start_lane_id)), ...backlog.filter(row => inside.has(row.entry_section_id))
    .map(row => ({ id: row.id, type: row.type, tick: row.request_tick, desired_mps: row.desired_mps, start_lane_id: row.entry_section_id }))];
  backlog.push(...departingPending.map(row => ({ ...trips.get(row.id), entry_section_id: row.start_lane_id })));
  const meso = new Map([...left.sections, ...right.sections].map(section => [section.id, section]));
  // trial.meso.speedMps is MESO_SPEED_MPS (13) in FIFO mode, so FIFO floats are unchanged (plan Task 13).
  const { speedMps } = trial.meso;
  const ltm = trial.meso.model === "ltm";
  const speedPerTick = speedMps * trial.manifest.step_ns / 1e9;
  const active = [];
  const rearByLane = new Map();
  const toMicro = [];
  // Rule C-EX1: for each trip this move brings into micro, the clear distance from its front to the rear of its same-path leader body (the
  // next vehicle downstream in the rebuilt window, Infinity when there is none). Travelling holes are not bodies, so they do not count.
  const importClearance = new Map();
  for (const { id, successor_id } of window.sections.toReversed()) {
    const { length_m } = trial.sectionInfo.get(id);
    let leadRear = length_m + (rearByLane.get(successor_id) ?? Infinity);
    const routeOrigin = id === feeder ? { start_lane_id: feeder } : {};
    const section = meso.get(id);
    if (!section) {
      for (const row of laneActors.get(id)) {
        const half = corridorVehicleSpacing(row.type).length_m / 2;
        if (row.s_m + half > leadRear + TOLERANCE_M) return null;
        leadRear = row.s_m - half;
        active.push({ ...row, ...routeOrigin });
      }
      rearByLane.set(id, leadRear);
      continue;
    }
    const hold = successor_id === merge?.target_lane_id ? length_m - merge.hold_distance_m : length_m;
    // Holes exist only in LTM mode; a FIFO section reconstructs exactly as before.
    const built = reconstructSection(section.queue, ltm ? section.holes : [], { length_m, storage: section.storage,
      hole_ticks: section.hole_ticks ?? null, hold_m: hold, lead_rear_m: leadRear, speed_per_tick: speedPerTick }, tick);
    if (!built) return null;
    let leaderRear = leadRear;
    for (const { trip, ready_tick, front_m: front, queued } of built.rows) {
      const { length_m: length } = corridorVehicleSpacing(trip.type);
      importClearance.set(trip.id, leaderRear - front);
      leaderRear = front - length;
      active.push({ id: trip.id, type: trip.type, tick: trip.request_tick, desired_mps: trip.desired_mps,
        lane_id: id, s_m: front - length / 2, ...routeOrigin,
        speed_mps: queued || ready_tick <= tick ? 0 : Math.min(speedMps, trip.desired_mps),
        wait_reason: queued ? "queue" : null });
      toMicro.push(trip.id);
    }
    rearByLane.set(id, built.rear_m);
  }

  const toMeso = [];
  const lastGrants = { ...left.last_grants, ...right.last_grants };
  const seedMeso = parts => {
    const successors = new Map(parts.map(section => [section.id, section.successor_id]));
    return restoreMeso({ version: ltm ? 2 : 1, ...(ltm ? { model: "meso-ltm" } : {}), tick,
      pending: backlog.filter(row => successors.has(row.entry_section_id)), closed_sections: successors.has(decisionClosed) ? [decisionClosed] : [],
      last_grants: Object.fromEntries(Object.entries(lastGrants).filter(([target, from]) => successors.get(from) === target)),
      sections: parts.map(section => {
        const existing = meso.get(section.id);
        if (existing) return { ...existing, successor_id: section.successor_id };
        const { length_m } = trial.sectionInfo.get(section.id);
        const queue = laneActors.get(section.id).map(row => {
          const front = row.s_m + corridorVehicleSpacing(row.type).length_m / 2;
          const remaining = Math.max(0, length_m - front);
          return { trip: trips.get(row.id), ready_tick: tick + Math.ceil(remaining / speedPerTick) };
        });
        for (const { trip } of queue) toMeso.push(trip.id);
        // A section converted from micro starts with no holes and fresh clocks (spec §6.5, holes_reset).
        return ltm ? { ...section, queue, holes: [], last_exit_tick: null, last_entry_tick: null, blocked_since: null } :
          { ...section, queue, last_release_tick: null };
      }),
    }, { migrated: true });
  };
  const nextUpstream = seedMeso(window.upstream);
  const nextDownstream = seedMeso(window.downstream);
  const nextMicro = new CorridorWorld();
  nextMicro.restoreFlow(windowScenario(trial, window), { tick, start_lane_id: window.route.start,
    end_lane_id: window.route.end, active, pending: nextPending }, { importClearance });
  return { micro: nextMicro, upstream: nextUpstream, downstream: nextDownstream, toMicro, toMeso };
}
