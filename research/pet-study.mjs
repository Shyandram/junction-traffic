import { createHash } from "node:crypto";

import { CorridorWorld } from "./corridor-world.mjs";
import { createPetObserver, measurePet } from "./pet-observer.mjs";

const REFERENCE_URL = "https://www.iot.gov.tw/zh_tw/archive/pub/reports/-89555092";
const OBSERVATION_S = 3600;
const FRAMES_PER_S = 3;
const STEP_NS = 333_333_333;
const DURATION = OBSERVATION_S * FRAMES_PER_S;
const THRESHOLD_S = 3;
const PET_THRESHOLDS_S = [1, 2, THRESHOLD_S];
const CONFLICT_ID = "right-turn-vs-straight";
const YIELD_RULE = {
  id: "right-turn-yields-to-straight", movement_id: "right-turn", priority_movement_ids: ["straight"],
  min_gap_s: 4, priority_lookahead_m: 50,
};
const REFERENCE_WINDOWS = [
  { id: "before", local_date: "2015-08-12", right_turn_cars: 72, straight_motorcycles: 430,
    conflicts_per_right_turn_car: 0.4, mean_pet_s: 1.36 },
  { id: "after", local_date: "2015-10-08", right_turn_cars: 75, straight_motorcycles: 377,
    conflicts_per_right_turn_car: 0.17, mean_pet_s: 1.54 },
];

function lane(id, type, centerline_m, successors = []) {
  return { id, allowed_types: [type], centerline_m, successors };
}

function requests(count, type, start_lane_id, end_lane_id, desired_mps, offset) {
  // An evenly spaced, bounded demand with a small repeating arrival variation.
  const usableTicks = DURATION - 60 * FRAMES_PER_S;
  return Array.from({ length: count }, (_, index) => ({
    id: `${type}-${index + 1}`, type, start_lane_id, end_lane_id, desired_mps,
    tick: 25 + offset + Math.floor(index * usableTicks / count) + (index * 13 + offset) % 11,
  }));
}

function trial({ id, right_turn_cars, straight_motorcycles }) {
  const map = {
    topology_version: "connected-3d-v1",
    lanes: [
      lane("turn-in", "car", [[0, -52, 0], [0, -9, 0]], ["turn-out"]),
      lane("turn-out", "car", [[10, 0, 0], [60, 0, 0]]),
      lane("straight-in", "motorcycle", [[5, -49, 0], [5, -6, 0]], ["straight-out"]),
      lane("straight-out", "motorcycle", [[5, 6, 0], [5, 55, 0]]),
    ],
    movements: [
      { id: "right-turn", incoming_lane_id: "turn-in", outgoing_lane_id: "turn-out",
        path_m: [[0, -9, 0], [0, -6, 0], [1, -3, 0], [3, 0, 0], [10, 0, 0]], conflict_movement_ids: ["straight"] },
      { id: "straight", incoming_lane_id: "straight-in", outgoing_lane_id: "straight-out",
        path_m: [[5, -6, 0], [5, 6, 0]], conflict_movement_ids: ["right-turn"] },
    ],
    stop_lines: [
      { id: "turn-stop", lane_id: "turn-in", line_m: [[-1.5, -9, 0], [1.5, -9, 0]] },
      { id: "straight-stop", lane_id: "straight-in", line_m: [[4, -6, 0], [6, -6, 0]] },
    ],
    signal_groups: [{ id: "northbound", movement_ids: ["right-turn", "straight"], stop_line_ids: ["turn-stop", "straight-stop"] }],
  };
  const signalIntervals = [];
  const cycle = 60 * FRAMES_PER_S;
  for (let tick = 0; tick < DURATION; tick += cycle) {
    signalIntervals.push(
      { signal_group_id: "northbound", state: "green", tick, until_tick: tick + 44 * FRAMES_PER_S, source: "synthetic" },
      { signal_group_id: "northbound", state: "yellow", tick: tick + 44 * FRAMES_PER_S,
        until_tick: tick + 47 * FRAMES_PER_S, source: "synthetic" },
      { signal_group_id: "northbound", state: "red", tick: tick + 47 * FRAMES_PER_S,
        until_tick: tick + cycle + Number(tick + cycle === DURATION), source: "synthetic" },
    );
  }

  return {
    manifest: {
      schema_version: "0.1", scenario_id: `synthetic-right-turn-${id}`, site_id: "synthetic-right-turn",
      coordinate_frame: { axes: "ENU", origin: null }, step_ns: STEP_NS, duration_ticks: DURATION,
      source: { dataset: "synthetic", release: "turn-pet-1", recording_id: id },
      closed_loop: { model: "lane-following-v1" },
    },
    map, signalIntervals,
    arrivals: [
      ...requests(right_turn_cars, "car", "turn-in", "turn-out", 5.5, 0),
      ...requests(straight_motorcycles, "motorcycle", "straight-in", "straight-out", 10, 6),
    ],
  };
}

const bindings = [{
  id: CONFLICT_ID, point_m: [5, 0, 0], threshold_s: THRESHOLD_S, max_lateral_m: 0.6, vertical_tolerance_m: 0.3,
  leader: { type: "car", movement_id: "right-turn", direction_xy: [1, 0], reference: "rear" },
  follower: { type: "motorcycle", movement_id: "straight", direction_xy: [0, 1], reference: "front" },
}];
const sensitivityBindings = PET_THRESHOLDS_S.map(threshold_s => threshold_s === THRESHOLD_S ? bindings[0] :
  { ...bindings[0], id: `${CONFLICT_ID}-${threshold_s}s`, threshold_s });

function nearPairs(result) {
  return new Set(result.events.filter(row => row.outcome === "near_conflict" && row.conflict_id === CONFLICT_ID)
    .map(row => JSON.stringify([row.leader_id, row.follower_id])));
}

async function measureTrial(scenario, compareSampling = false) {
  const started = new Map();
  let yield_waits = 0;
  let right_turn_completed = 0;
  let rightTurnTicks = 0;
  const world = new CorridorWorld();
  const profiles = compareSampling ? [
    { key: "half_rate_even", cadence: 2, phase: 0 },
    { key: "half_rate_odd", cadence: 2, phase: 1 },
    { key: "missing_periodic_frames", cadence: 1, phase: 0, dropEvery: 30 },
  ].map(profile => ({ ...profile, departed: [], observer: createPetObserver(scenario.map, bindings,
    { step_ns: STEP_NS, sample_every_ticks: profile.cadence }) })) : [];
  function sample(observation, events = [], done = false) {
    for (const profile of profiles) {
      for (const event of events) if (event.type === "despawn") profile.departed.push(event);
      const { tick } = observation;
      if (tick % profile.cadence !== profile.phase || (!done && profile.dropEvery && tick > 0 && tick % profile.dropEvery === 0)) continue;
      profile.observer.observe(observation, profile.departed);
      profile.departed = [];
    }
  }
  const result = await measurePet(scenario, sensitivityBindings, { world: {
    reset(input) {
      const observation = world.reset(input);
      sample(observation);
      return observation;
    },
    step() {
      const step = world.step();
      sample(step.observation, step.events, step.done);
      for (const event of step.events) {
        if (event.type === "yield_wait") yield_waits++;
        if (event.type === "arrival_requested" && event.agent_type === "car") started.set(event.agent_id, event.tick);
        if (event.type === "despawn" && started.has(event.agent_id)) {
          right_turn_completed++;
          rightTurnTicks += event.tick - started.get(event.agent_id);
          started.delete(event.agent_id);
        }
      }
      return step;
    },
  } });
  const { leader_passages, follower_passages, observable_leaders, censored_leaders, near_conflicts,
    near_conflicts_per_observable_leader, mean_near_pet_s } = result.by_conflict[CONFLICT_ID];
  const threshold_sensitivity = sensitivityBindings.map(({ id, threshold_s }) => {
    const { observable_leaders, censored_leaders, near_conflicts, near_conflicts_per_observable_leader, mean_near_pet_s } = result.by_conflict[id];
    return { threshold_s, observable_leaders, censored_leaders, near_conflicts, near_conflicts_per_observable_leader, mean_near_pet_s };
  });
  const referencePairs = compareSampling ? nearPairs(result) : null;
  const sampling_sensitivity = Object.fromEntries(profiles.map(({ key, observer, cadence, phase, dropEvery }) => {
    const sampled = observer.finish();
    const { leader_passages, follower_passages, uncertain_leader_passages, uncertain_follower_passages,
      observable_leaders, censored_leaders, near_conflicts } = sampled.by_conflict[CONFLICT_ID];
    const pairs = nearPairs(sampled);
    const retained = pairs.intersection(referencePairs).size;
    return [key, { sample_every_ticks: cadence, phase_tick: phase, ...(dropEvery && { missing_every_ticks: dropEvery }),
      observations: sampled.observations, leader_passages, follower_passages, uncertain_leader_passages,
      uncertain_follower_passages, observable_leaders, censored_leaders, near_conflicts, retained_near_pairs: retained,
      missing_near_pairs: referencePairs.size - retained, new_near_pairs: pairs.size - retained }];
  }));
  return {
    observation_s: OBSERVATION_S, step_ns: STEP_NS, leader_passages, follower_passages, observable_leaders,
    censored_leaders, near_conflicts, near_conflicts_per_observable_leader, mean_near_pet_s,
    threshold_sensitivity, ...(compareSampling && { sampling_sensitivity }), right_turn_completed, yield_waits,
    mean_right_turn_travel_s: right_turn_completed > 0 ? rightTurnTicks * STEP_NS / (right_turn_completed * 1e9) : null,
  };
}

export async function compareTaichungReference() {
  const windows = [];
  for (const reference of REFERENCE_WINDOWS) {
    const simulation = await measureTrial(trial(reference));
    const { near_conflicts_per_observable_leader, mean_near_pet_s } = simulation;
    windows.push({
      reference: { ...reference, local_time: "16:00–17:00", observation_s: OBSERVATION_S, near_conflict_count: null },
      simulation,
      difference: {
        conflicts_per_right_turn_car: near_conflicts_per_observable_leader === null
          ? null : near_conflicts_per_observable_leader - reference.conflicts_per_right_turn_car,
        mean_pet_s: mean_near_pet_s === null ? null : mean_near_pet_s - reference.mean_pet_s,
      },
    });
  }
  return {
    reference: { agency: "交通部運輸研究所", site: "臺中市文心路與向上路口南側", url: REFERENCE_URL,
      tables: ["4.2-4", "4.2-7"], time_zone: "Asia/Taipei" },
    comparison_scope: "descriptive_only", validation_status: "not_validated", near_conflict_threshold_s: THRESHOLD_S,
    limitations: [
      "Published counts are used as separate synthetic demand totals for each observation window.",
      "Geometry, signal timing, and within-hour arrivals are synthetic and unchanged between windows except for demand totals.",
      "Simulated movements reserve the conflict without modeling gap acceptance. Published PET uses manually marked trajectory intersections.",
      "Published rates are rounded. Underlying conflict counts and individual observations are unavailable in these tables.",
    ],
    windows,
  };
}

export async function compareYieldRule() {
  const windows = [];
  for (const reference of REFERENCE_WINDOWS) {
    const scenario = trial(reference);
    const baseline = await measureTrial(scenario, true);
    const yielding = await measureTrial({ ...scenario, map: { ...scenario.map, yield_rules: [YIELD_RULE] } }, true);
    windows.push({
      id: reference.id,
      demand_sha256: createHash("sha256").update(JSON.stringify(scenario.arrivals)).digest("hex"),
      baseline, yielding,
    });
  }
  return {
    comparison_scope: "synthetic_paired", validation_status: "not_validated", near_conflict_threshold_s: THRESHOLD_S,
    yield_rule: YIELD_RULE, windows,
  };
}
