import { crosswalkRectangle } from "./crosswalk-encounter-observer.mjs";
import { footprint } from "./planar-footprints.mjs";
import { indexIds, isVector, requireValid } from "./road-map.mjs";

const EPSILON_M = 1e-8;

function riderBounds(agent, origin, lateralX, lateralY) {
  const { length_m, width_m, yaw_rad } = agent;
  if (!Number.isFinite(length_m) || length_m <= 0 || !Number.isFinite(width_m) || width_m <= 0 || !Number.isFinite(yaw_rad)) return null;
  const body = footprint(agent);
  const x = body.x - origin[0];
  const y = body.y - origin[1];
  const alongCenter = -x * lateralY + y * lateralX;
  const acrossCenter = x * lateralX + y * lateralY;
  const alongHeading = Math.abs(-body.ux * lateralY + body.uy * lateralX);
  const acrossHeading = Math.abs(body.ux * lateralX + body.uy * lateralY);
  const alongExtent = alongHeading * body.halfLength + acrossHeading * body.halfWidth;
  const acrossExtent = acrossHeading * body.halfLength + alongHeading * body.halfWidth;
  return { id: body.id, alongStart: alongCenter - alongExtent, alongEnd: alongCenter + alongExtent,
    acrossStart: acrossCenter - acrossExtent, acrossEnd: acrossCenter + acrossExtent };
}

/** Compare observed motorcycle footprints in each nominal lane using the painted crosswalk axes. */
export function createParallelRiderObserver({ path_m, width_m, laneByAgent, min_lateral_gap_m = 0.1, vertical_tolerance_m = 0.5 } = {}) {
  requireValid(typeof laneByAgent === "function" && Number.isFinite(min_lateral_gap_m) && min_lateral_gap_m >= 0,
    "Expected a nominal lane callback and nonnegative lateral clearance");
  const inside = crosswalkRectangle(path_m, width_m, vertical_tolerance_m);
  const [origin, end] = path_m;
  const dx = end[0] - origin[0], dy = end[1] - origin[1];
  const length = Math.hypot(dx, dy);
  const lateralX = dx / length, lateralY = dy / length;
  const counts = { frames_observed: 0, missing_ticks: 0, motorcycle_samples: 0, eligible_motorcycle_samples: 0,
    candidate_pair_frames: 0, parallel_frames: 0, parallel_pair_frames: 0 };
  const exclusions = { invalid_pose_samples: 0, outside_rectangle_samples: 0, unassigned_lane_samples: 0,
    invalid_lane_samples: 0, invalid_footprint_samples: 0, no_longitudinal_overlap_pair_frames: 0,
    insufficient_lateral_gap_pair_frames: 0 };
  const lanes = new Map();
  const pairs = new Map();
  let lastTick = null;
  let lastTime = -1;

  return {
    observe({ tick, time_ns, agents }) {
      requireValid(Number.isSafeInteger(tick) && tick >= 0 && (lastTick === null || tick > lastTick) &&
        Number.isSafeInteger(time_ns) && time_ns >= 0 && time_ns > lastTime, "Expected increasing parallel-rider ticks and times");
      indexIds(agents, "parallel rider agent");
      const ridersByLane = new Map();
      for (const agent of agents) {
        if (agent.type !== "motorcycle") continue;
        counts.motorcycle_samples++;
        if (agent.valid !== true || !isVector(agent.position_m)) {
          exclusions.invalid_pose_samples++;
          continue;
        }
        if (!inside(agent.position_m)) {
          exclusions.outside_rectangle_samples++;
          continue;
        }
        const lane = laneByAgent(agent);
        if (lane === undefined) {
          exclusions.unassigned_lane_samples++;
          continue;
        }
        if (!Number.isSafeInteger(lane) || lane < 0) {
          exclusions.invalid_lane_samples++;
          continue;
        }
        const body = riderBounds(agent, origin, lateralX, lateralY);
        if (!body) {
          exclusions.invalid_footprint_samples++;
          continue;
        }
        if (!ridersByLane.has(lane)) ridersByLane.set(lane, []);
        ridersByLane.get(lane).push(body);
        counts.eligible_motorcycle_samples++;
      }
      let frameHasPair = false;
      for (const [lane_index, riders] of ridersByLane) {
        if (!lanes.has(lane_index)) lanes.set(lane_index, { lane_index, eligible_motorcycle_samples: 0, candidate_pair_frames: 0,
          parallel_frames: 0, parallel_pair_frames: 0, pairIds: new Set() });
        const lane = lanes.get(lane_index);
        const candidates = riders.length * (riders.length - 1) / 2;
        lane.eligible_motorcycle_samples += riders.length;
        lane.candidate_pair_frames += candidates;
        counts.candidate_pair_frames += candidates;
        let laneHasPair = false;
        for (const [index, first] of riders.entries()) {
          for (let secondIndex = index + 1; secondIndex < riders.length; secondIndex++) {
            const second = riders[secondIndex];
            const longitudinalOverlap = Math.min(first.alongEnd, second.alongEnd) - Math.max(first.alongStart, second.alongStart);
            if (longitudinalOverlap <= EPSILON_M) {
              exclusions.no_longitudinal_overlap_pair_frames++;
              continue;
            }
            const lateralGap = Math.max(first.acrossStart, second.acrossStart) - Math.min(first.acrossEnd, second.acrossEnd);
            if (lateralGap < min_lateral_gap_m - EPSILON_M) {
              exclusions.insufficient_lateral_gap_pair_frames++;
              continue;
            }
            const rider_ids = [first.id, second.id].sort();
            const key = JSON.stringify(rider_ids);
            if (!pairs.has(key)) pairs.set(key, { rider_ids, lanes: new Set(), frames: 0, first_tick: tick, last_tick: tick,
              min_lateral_gap_m: lateralGap, max_longitudinal_overlap_m: longitudinalOverlap });
            const pair = pairs.get(key);
            pair.lanes.add(lane_index);
            pair.frames++;
            pair.last_tick = tick;
            pair.min_lateral_gap_m = Math.min(pair.min_lateral_gap_m, lateralGap);
            pair.max_longitudinal_overlap_m = Math.max(pair.max_longitudinal_overlap_m, longitudinalOverlap);
            lane.pairIds.add(key);
            lane.parallel_pair_frames++;
            counts.parallel_pair_frames++;
            laneHasPair = true;
          }
        }
        if (laneHasPair) {
          lane.parallel_frames++;
          frameHasPair = true;
        }
      }
      if (frameHasPair) counts.parallel_frames++;
      counts.frames_observed++;
      if (lastTick !== null) counts.missing_ticks += tick - lastTick - 1;
      lastTick = tick;
      lastTime = time_ns;
    },
    result() {
      return { method: "crosswalk-parallel-riders-v1", min_lateral_gap_m, vertical_tolerance_m,
        ...counts, distinct_pairs: pairs.size, exclusions: { ...exclusions },
        by_lane: [...lanes.values()].sort((a, b) => a.lane_index - b.lane_index)
          .map(({ pairIds, ...lane }) => ({ ...lane, distinct_pairs: pairIds.size })),
        pairs: [...pairs.keys()].sort().map(key => {
          const { rider_ids, lanes: usedLanes, ...pair } = pairs.get(key);
          return { rider_ids: [...rider_ids], lane_indexes: [...usedLanes].sort((a, b) => a - b), ...pair };
        }) };
    },
  };
}
