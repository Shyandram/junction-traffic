import { ReplayWorld } from "./replay.mjs";
import { indexIds, isId, isRecord, isVector, requireValid, validateMap } from "./road-map.mjs";

const NS_PER_SECOND = 1e9;
const GEOMETRY_TOLERANCE = 1e-8;
const references = new Map([["rear", -1], ["center", 0], ["front", 1]]);

function compileSide(spec, role, laneIds, movementIds) {
  requireValid(isRecord(spec) && isId(spec.type), `Invalid PET ${role} binding`);
  const { type, lane_id, movement_id, direction_xy, grade = 0, reference = role === "leader" ? "rear" : "front" } = spec;
  const hasLane = lane_id !== undefined;
  const hasMovement = movement_id !== undefined;
  requireValid(hasLane !== hasMovement, `PET ${role} requires one lane ID or movement ID`);
  requireValid(hasLane ? laneIds.has(lane_id) : movementIds.has(movement_id), `Unknown PET ${role} lane or movement`);
  const length = Array.isArray(direction_xy) && direction_xy.length === 2 ? Math.hypot(...direction_xy) : 0;
  requireValid(Number.isFinite(length) && length > GEOMETRY_TOLERANCE && [...(direction_xy ?? [])].every(Number.isFinite),
    `Invalid PET ${role} direction`);
  requireValid(Number.isFinite(grade) && references.has(reference), `Invalid PET ${role} reference or grade`);
  const selector = hasLane ? "lane_id" : "movement_id";
  const id = hasLane ? lane_id : movement_id;
  const direction = direction_xy.map(value => value / length);
  return {
    binding: { type, [selector]: id, direction_xy: direction, grade, reference },
    selector, id, direction, grade, referenceSign: references.get(reference),
    tracks: new Map(), completed: new Set(), passages: [], gaps: [], uncertain: 0,
  };
}

function compileConflicts(map, bindings) {
  const { laneIds } = validateMap(map);
  const movementIds = new Set(map.movements.map(row => row.id));
  indexIds(bindings, "PET conflict");
  requireValid(bindings.length > 0, "Expected at least one PET conflict");
  return bindings.map(spec => {
    const { id, point_m, threshold_s = 3, max_lateral_m, vertical_tolerance_m } = spec;
    requireValid(Number.isFinite(threshold_s), `Invalid PET threshold: ${id}`);
    const thresholdNs = Math.round(threshold_s * NS_PER_SECOND);
    requireValid(isVector(point_m), `Invalid PET conflict point: ${id}`);
    requireValid(Number.isSafeInteger(thresholdNs) && thresholdNs > 0, `Invalid PET threshold: ${id}`);
    requireValid(Number.isFinite(max_lateral_m) && max_lateral_m >= 0 && Number.isFinite(vertical_tolerance_m) &&
      vertical_tolerance_m >= 0, `Invalid PET lateral or elevation tolerance: ${id}`);
    return {
      id, point: [...point_m], thresholdNs, lateral: max_lateral_m, vertical: vertical_tolerance_m,
      sides: {
        leader: compileSide(spec.leader, "leader", laneIds, movementIds),
        follower: compileSide(spec.follower, "follower", laneIds, movementIds),
      },
    };
  });
}

function project(agent, conflict, side, tick, time) {
  const { id, position_m, yaw_rad, length_m } = agent;
  requireValid(isVector(position_m) && Number.isFinite(yaw_rad), `Invalid PET pose: ${id}`);
  const [east, north] = side.direction;
  const heading = [Math.cos(yaw_rad), Math.sin(yaw_rad)];
  const forward = heading[0] * east + heading[1] * north;
  let offset = 0;
  if (side.referenceSign !== 0) {
    requireValid(Number.isFinite(length_m) && length_m > 0, `Invalid PET agent length: ${id}`);
    offset = side.referenceSign * length_m / 2 / Math.hypot(1, side.grade * forward);
  }
  const x = position_m[0] - conflict.point[0] + offset * heading[0];
  const y = position_m[1] - conflict.point[1] + offset * heading[1];
  const projected = x * east + y * north;
  const across = -x * north + y * east;
  // The longitudinal offset cancels when comparing the body reference to its local grade.
  const elevationError = position_m[2] - conflict.point[2] - side.grade * (projected - offset * forward);
  requireValid([projected, across, elevationError].every(Number.isFinite), `PET pose projection overflow: ${id}`);
  return {
    tick, time, across, d: Math.abs(projected) <= GEOMETRY_TOLERANCE ? 0 : projected,
    forward: forward > GEOMETRY_TOLERANCE,
    onLevel: Math.abs(elevationError) <= conflict.vertical + GEOMETRY_TOLERANCE,
  };
}

function crossingFraction(previous, current, lateral) {
  if (!previous.forward || !current.forward || !previous.onLevel || !current.onLevel || previous.d > 0 || current.d <= 0) return null;
  const fraction = -previous.d / (current.d - previous.d);
  const across = previous.across * (1 - fraction) + current.across * fraction;
  return Math.abs(across) <= lateral + GEOMETRY_TOLERANCE ? fraction : null;
}

function noteSide(conflict, role, side, agent, tick, time, cadence) {
  if (agent.type !== side.binding.type || side.completed.has(agent.id)) return;
  const previous = side.tracks.get(agent.id);
  if (agent.valid !== true) {
    if (!previous && agent[side.selector] === side.id) {
      side.tracks.set(agent.id, { tick, time, lost: true });
    } else if (previous?.forward && previous.onLevel && previous.d <= 0 &&
        Math.abs(previous.across) <= conflict.lateral + GEOMETRY_TOLERANCE) previous.lost = true;
    return;
  }
  if (agent[side.selector] !== side.id) {
    if (previous?.lost) side.gaps.push([previous.time, time]);
    side.tracks.delete(agent.id);
    return;
  }
  const current = project(agent, conflict, side, tick, time);
  const fraction = previous ? crossingFraction(previous, current, conflict.lateral) : null;
  if (fraction !== null) {
    if (tick - previous.tick === cadence) {
      side.passages.push({ type: "pet_passage", conflict_id: conflict.id, role, agent_id: agent.id,
        ...(isId(agent.source_track_id) ? { source_track_id: agent.source_track_id } : {}),
        time_ns: previous.time + Math.round(fraction * (time - previous.time)), tick_interval: [previous.tick, tick] });
    } else {
      side.gaps.push([previous.time, time]);
      side.uncertain++;
    }
    side.completed.add(agent.id);
    side.tracks.delete(agent.id);
    return;
  }
  if (previous?.lost && (!current.forward || !current.onLevel || current.d > 0)) {
    side.gaps.push([previous.time, time]);
  }
  side.tracks.set(agent.id, current);
}

function comparePassages(a, b) {
  return a.time_ns - b.time_ns || (a.agent_id === b.agent_id ? 0 : a.agent_id < b.agent_id ? -1 : 1);
}

function pairPassages(passages, thresholdNs) {
  const matches = new Map();
  const ambiguous = new Set();
  let pending = [];
  for (let index = 0; index < passages.length;) {
    const time = passages[index].time_ns;
    const leaders = [];
    const followers = [];
    do {
      const passage = passages[index++];
      if (passage.role === "leader") leaders.push(passage);
      else followers.push(passage);
    } while (passages[index]?.time_ns === time);

    if (leaders.length) {
      const sameTime = followers.some(follower => leaders.some(leader => leader.agent_id !== follower.agent_id));
      if (sameTime) {
        for (const leader of leaders) ambiguous.add(leader);
        for (const leader of pending) {
          if (time - leader.time_ns <= thresholdNs) ambiguous.add(leader);
        }
      }
      pending = sameTime ? [] : leaders;
      continue;
    }
    if (!pending.length) continue;
    const lastTime = pending[0].time_ns;
    if (time - lastTime <= thresholdNs) {
      const eligible = followers.filter(follower => pending.some(leader => leader.agent_id !== follower.agent_id));
      if (!eligible.length) continue;
      if (eligible.length === 1 && pending.length === 1) matches.set(pending[0], eligible[0]);
      else for (const leader of pending) ambiguous.add(leader);
    }
    pending = [];
  }
  return { matches, ambiguous };
}

function finishConflict(conflict, end, frameGaps) {
  const { id, sides, thresholdNs } = conflict;
  const { leader, follower } = sides;
  const passages = [...leader.passages, ...follower.passages].sort(comparePassages);
  const { matches, ambiguous } = pairPassages(passages, thresholdNs);
  const gaps = [...frameGaps];
  for (const side of Object.values(sides)) {
    for (const gap of side.gaps) gaps.push(gap);
    for (const point of side.tracks.values()) {
      if (point.lost) gaps.push([point.time, end]);
    }
  }
  gaps.sort((a, b) => a[0] - b[0]);

  const outcomes = [];
  let near = 0;
  let censored = 0;
  let mean = 0;
  let nextGap = 0;
  for (const lead of [...leader.passages].sort(comparePassages)) {
    const time = lead.time_ns;
    while (nextGap < gaps.length && gaps[nextGap][1] < time) nextGap++;
    let reason = null;
    if (end - time < thresholdNs) reason = "right_censored";
    else if (gaps[nextGap]?.[0] <= time + thresholdNs) reason = "observation_gap";
    else if (ambiguous.has(lead)) reason = "ambiguous_equal_time";
    const follow = matches.get(lead);
    const pet_s = follow ? (follow.time_ns - time) / NS_PER_SECOND : null;
    if (reason) censored++;
    else if (follow) {
      near++;
      mean += (pet_s - mean) / near;
    }
    outcomes.push({
      type: "pet_leader_outcome", conflict_id: id, leader_id: lead.agent_id, leader_time_ns: time,
      outcome: reason ? "censored" : follow ? "near_conflict" : "no_near_conflict",
      reason, follower_id: follow?.agent_id ?? null, follower_time_ns: follow?.time_ns ?? null, pet_s,
    });
  }

  const observable = leader.passages.length - censored;
  return {
    metrics: {
      binding: { id, point_m: [...conflict.point], threshold_s: thresholdNs / NS_PER_SECOND,
        max_lateral_m: conflict.lateral, vertical_tolerance_m: conflict.vertical,
        leader: { ...leader.binding, direction_xy: [...leader.direction] },
        follower: { ...follower.binding, direction_xy: [...follower.direction] } },
      leader_passages: leader.passages.length, follower_passages: follower.passages.length,
      uncertain_leader_passages: leader.uncertain, uncertain_follower_passages: follower.uncertain,
      observable_leaders: observable, censored_leaders: censored, near_conflicts: near,
      near_conflicts_per_observable_leader: observable ? near / observable : null, mean_near_pet_s: near ? mean : null,
    },
    passages, outcomes,
  };
}

// The fixed point is the origin of a separate transverse line for each flow.
// PET uses linearly interpolated reference-point passages, with continuous frames across a full threshold window.
export function createPetObserver(map, bindings, { step_ns: stepNs, sample_every_ticks: cadence = 1 } = {}) {
  requireValid(Number.isSafeInteger(stepNs) && stepNs > 0, "Invalid PET observer step_ns");
  requireValid(Number.isSafeInteger(cadence) && cadence > 0, "Invalid PET sampling cadence");
  const conflicts = compileConflicts(map, bindings);
  const frameGaps = [];
  let count = 0;
  let startTick;
  let lastTick = -1;
  let lastTime = -1;
  let finished = false;

  function observe({ tick, time_ns: time, agents }, events = []) {
    requireValid(!finished, "PET observer has finished");
    requireValid(Number.isSafeInteger(tick) && tick >= 0 && tick > lastTick &&
      Number.isSafeInteger(time) && time === tick * stepNs, "Invalid PET observation tick or time_ns");
    indexIds(agents, "PET snapshot agent");
    requireValid(Array.isArray(events), "Invalid PET observation events");
    const departed = events.filter(event => event.type === "despawn").map(event => event.agent_id);
    if (count === 0) startTick = tick;
    else {
      requireValid((tick - startTick) % cadence === 0, "Observation is outside the PET sampling cadence");
      if (tick - lastTick !== cadence) frameGaps.push([lastTime, time]);
    }
    for (const conflict of conflicts) {
      for (const [role, side] of Object.entries(conflict.sides)) {
        for (const agent of agents) noteSide(conflict, role, side, agent, tick, time, cadence);
        for (const id of departed) {
          const prior = side.tracks.get(id);
          if (prior?.lost) side.gaps.push([prior.time, time]);
          side.tracks.delete(id);
          side.completed.delete(id);
        }
      }
    }
    count++;
    lastTick = tick;
    lastTime = time;
  }

  function finish() {
    requireValid(count > 0, "PET observer needs observations");
    finished = true;
    const events = [];
    const summaries = [];
    for (const conflict of conflicts) {
      const { metrics, passages, outcomes } = finishConflict(conflict, lastTime, frameGaps);
      summaries.push([conflict.id, metrics]);
      for (const passage of passages) events.push({ ...passage, tick_interval: [...passage.tick_interval] });
      for (const outcome of outcomes) events.push(outcome);
    }
    return { method: "point-pet-v1", observations: count, observation_ticks: [startTick, lastTick],
      by_conflict: Object.fromEntries(summaries), events };
  }

  return { observe, finish };
}

export async function measurePet(scenario, bindings, { world = new ReplayWorld() } = {}) {
  const { scenario_id, source, step_ns } = scenario.manifest;
  const observer = createPetObserver(scenario.map, bindings, { step_ns });
  try {
    observer.observe(await world.reset(scenario));
    let result;
    do {
      result = await world.step();
      observer.observe(result.observation, result.events);
    } while (!result.done);
    return { scenario_id, source, ...observer.finish() };
  } finally {
    await world.close?.();
  }
}
