import { comparePlanarSweeps, compilePlanarSweep, footprint, footprintsOverlap } from "./planar-footprints.mjs";

function contactPose({ id, type, lane_id, movement_id, crosswalk_id, s_m, position_m, yaw_rad, length_m, width_m, height_m }) {
  const location = crosswalk_id !== undefined ? { crosswalk_id } : movement_id === undefined ? { lane_id } : { movement_id };
  return { id, type, ...location, s_m,
    position_m: [...position_m], yaw_rad, length_m, width_m, height_m: height_m ?? 1.5 };
}

function createIntervalAudit(select, { captureWitness = false, groupByType = false } = {}) {
  const overlappingPairs = new Map();
  let previous;
  let intervals = 0;
  let overlappingIntervals = 0;
  let inconclusiveIntervals = 0;
  let firstOverlap;

  function step(bodies, frame) {
    const now = new Map(bodies.map(body => [body.id, { selected: select(body), owner: body.owner, pose: contactPose(body.agent) }]));
    const selectedPreviously = previous && [...previous.values()].some(row => row.selected);
    if (previous && (selectedPreviously || [...now.values()].some(row => row.selected))) {
      const rows = [];
      for (const [id, body] of now) {
        const before = previous.get(id);
        if (!before) continue;
        rows.push({ id, owner: body.owner, selected: before.selected || body.selected, before: before.pose, after: body.pose,
          sweep: compilePlanarSweep(before.pose, body.pose) });
      }
      if (rows.some(row => row.selected)) {
        intervals++;
        rows.sort((a, b) => a.sweep.minX - b.sweep.minX);
        let overlapping = false, inconclusive = false;
        for (const [index, a] of rows.entries()) {
          for (let j = index + 1; j < rows.length && rows[j].sweep.minX < a.sweep.maxX; j++) {
            const b = rows[j];
            if (a.owner === b.owner || !a.selected && !b.selected) continue;
            const result = comparePlanarSweeps(a.sweep, b.sweep);
            if (result.status === "inconclusive") inconclusive = true;
            if (result.status === "overlap") {
              overlapping = true;
              const ordered = a.id < b.id ? [a, b] : [b, a];
              overlappingPairs.set(JSON.stringify(ordered.map(row => row.id)), groupByType ?
                JSON.stringify(ordered.map(row => row.after.type ?? "unknown").sort()) : null);
              if (captureWitness && !firstOverlap) firstOverlap = {
                end_frame: frame, fraction: result.fraction, bodies: ordered.map(({ before, after }) => ({ before, after })),
              };
            }
          }
        }
        if (overlapping) overlappingIntervals++;
        if (inconclusive) inconclusiveIntervals++;
      }
    }
    previous = now;
  }
  return { step, result(intervalLabel) {
    const pairsByType = {};
    if (groupByType) for (const group of overlappingPairs.values()) pairsByType[group] = (pairsByType[group] ?? 0) + 1;
    return { [intervalLabel]: intervals, overlapping_intervals: overlappingIntervals,
      inconclusive_intervals: inconclusiveIntervals, unique_overlapping_pairs: overlappingPairs.size,
      ...(groupByType && { pairs_by_type: pairsByType }),
      ...(captureWitness && { first_overlap: firstOverlap ?? null }) };
  } };
}

/** Check per-frame boxes on distinct lanes, with optional swept checks between consecutive frames. */
export function createCorridorFootprintAudit({ trackLaneChanges = false, captureWitnesses = false, includeMovements = false,
  includeCrosswalks = false, includeSameSection = false, sweptActor } = {}) {
  const pairs = new Set();
  const lanePairs = new Map();
  const changePairs = trackLaneChanges ? new Set() : null;
  const transferSweep = trackLaneChanges ? createIntervalAudit(body => body.changing) : null;
  const actorSweep = sweptActor ? createIntervalAudit(body => sweptActor(body.agent), { captureWitness: captureWitnesses, groupByType: true }) : null;
  const witnesses = captureWitnesses ? new Map() : null;
  let frames = 0;
  let overlappingFrames = 0;
  let framesWithTransfer = 0;
  let overlappingTransferFrames = 0;

  return {
    step(agents, finishingTransfers) {
      frames++;
      const bodies = [];
      let maxRadius = 0;
      for (const agent of agents) {
        if (!agent.valid) continue;
        const lane = includeCrosswalks && agent.crosswalk_id ? `crosswalk:${agent.crosswalk_id}` :
          includeMovements ? (agent.movement_id ? `movement:${agent.movement_id}` : agent.lane_id && `lane:${agent.lane_id}`) : agent.lane_id;
        if (!lane) continue;
        const body = footprint(agent);
        bodies.push({ ...body, owner: agent.body_owner_id ?? agent.id, lane, z: agent.position_m[2], top: agent.position_m[2] + (agent.height_m ?? 1.5),
          changing: trackLaneChanges && (agent.lane_change !== undefined || finishingTransfers?.has(agent.id)),
          ...(witnesses || transferSweep || actorSweep ? { agent } : {}) });
        maxRadius = Math.max(maxRadius, body.radius);
      }
      transferSweep?.step(bodies, frames);
      actorSweep?.step(bodies, frames);
      const bins = new Map();
      let hit = false;
      let changeHit = false;
      if (trackLaneChanges && bodies.some(body => body.changing)) framesWithTransfer++;
      // Centers of overlapping boxes are no farther than one bin apart on the x axis.
      const binWidth = Math.max(1, 2 * maxRadius);
      for (const body of bodies) {
        const index = Math.floor(body.x / binWidth);
        for (let neighbor = index - 1; neighbor <= index + 1; neighbor++) {
          for (const other of bins.get(neighbor) ?? []) {
            if (body.owner === other.owner) continue;
            const sameLane = body.lane === other.lane;
            const change = body.changing || other.changing;
            if ((sameLane && !change && !includeSameSection) || body.z >= other.top || other.z >= body.top || !footprintsOverlap(body, other)) continue;
            const key = JSON.stringify([body.id, other.id].sort());
            if (change) {
              changeHit = true;
              changePairs.add(key);
            }
            if (sameLane && !includeSameSection) continue;
            hit = true;
            pairs.add(key);
            const laneKey = JSON.stringify([body.lane, other.lane].sort());
            if (!lanePairs.has(laneKey)) lanePairs.set(laneKey, new Set());
            lanePairs.get(laneKey).add(key);
            if (witnesses && !witnesses.has(laneKey)) {
              const ordered = body.lane < other.lane ? [body, other] : [other, body];
              witnesses.set(laneKey, { frame: frames, bodies: ordered.map(({ agent }) => contactPose(agent)) });
            }
          }
        }
        if (!bins.has(index)) bins.set(index, []);
        bins.get(index).push(body);
      }
      if (hit) overlappingFrames++;
      if (changeHit) overlappingTransferFrames++;
    },
    result() {
      return { frames_checked: frames, overlapping_frames: overlappingFrames, unique_vehicle_pairs: pairs.size,
        lane_pairs: Object.fromEntries([...lanePairs].sort(([a], [b]) => a < b ? -1 : Number(a > b))
          .map(([lanes, ids]) => [lanes, ids.size])),
        ...(witnesses ? { first_overlap_by_lane_pair: Object.fromEntries(witnesses) } : {}),
        ...(trackLaneChanges ? { lane_changes: { frames_checked: frames, frames_with_active_or_finishing_transfer: framesWithTransfer,
          overlapping_frames: overlappingTransferFrames, unique_vehicle_pairs: changePairs.size },
        swept_lane_changes: transferSweep.result("intervals_with_transfer") } : {}),
        ...(actorSweep && { swept_actors: actorSweep.result("intervals_with_selected_actor") }) };
    },
  };
}
