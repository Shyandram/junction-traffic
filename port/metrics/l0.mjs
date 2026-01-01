// L0 metric panel (AV port P1, Task 7; spec §5.5 and §6.3(b), docs/superpowers/specs/2026-11-24-av-evaluation-port-design.md).
// Reads the core frames of one episode (port/episode.mjs frames()) and of its reference episode, the same scenario and seed
// with empty actions (B-RULE, spec §6.3(a) "進度參考"). A panel, not a score: L0 has no NFS and no single number (spec §6.3(c)).
// Pure: it never writes to the frames, and every sum runs in a fixed order (frames by tick, vehicles by id).

export const METRIC_VERSION = "l0-0.1.0";

// Spec §5.5: at L0 the core keeps the ego safe, so collisions, drivable area, driving direction and the speed limit hold by
// construction (structural_na, value null); TTC at L0 reflects the core's car following and is reference only, given here as
// structural_na with no value (Task 7 brief). Every behavioural metric stays under_validation until G4 (plan Global
// Constraints; spec §6.3(b) "行為真實性等 G4").
const BEHAVIOUR = { calibration: "under_validation", blocking_goal: "G4",
  basis: "behavioural realism is unvalidated until G4 (field flow/throughput); spec §6.3(b), plan Global Constraints" };
const STRUCTURAL = { calibration: "structural_na", blocking_goal: null,
  basis: "guaranteed by the core at L0 (spec §5.5); scored from L1 (P3)" };
export const METRIC_DEFINITIONS = Object.freeze([
  { name: "progress_m", unit: "m", ...BEHAVIOUR },
  { name: "travel_time_s", unit: "s", ...BEHAVIOUR },
  { name: "stop_count", unit: "count", ...BEHAVIOUR },
  { name: "mean_speed_mps", unit: "m/s", ...BEHAVIOUR },
  { name: "follower_delay_veh_s", unit: "veh·s", ...BEHAVIOUR },
  { name: "min_lateral_clearance_two_wheeler_m", unit: "m", ...BEHAVIOUR },
  { name: "lane_change_requested", unit: "count", ...BEHAVIOUR },
  { name: "lane_change_started", unit: "count", ...BEHAVIOUR },
  { name: "lane_change_deferred", unit: "count", ...BEHAVIOUR },
  { name: "ttc_min_s", unit: "s", ...STRUCTURAL, basis: "reference only at L0: it reflects the core's car following (spec §5.5); " +
    "scored from L1 (P3)" },
  { name: "at_fault_collisions", unit: "count", ...STRUCTURAL },
  { name: "drivable_area", unit: null, ...STRUCTURAL },
  { name: "driving_direction", unit: null, ...STRUCTURAL },
  { name: "speed_limit", unit: null, ...STRUCTURAL },
].map(Object.freeze));

// Task 7 brief, plan call, assumed: a stop is the speed falling below 0.3 m/s after it has exceeded 1 m/s.
export const STOP_BELOW_MPS = 0.3;
export const STOP_ARMED_ABOVE_MPS = 1;
// research/corridor-world.mjs:68 TWO_WHEELERS.
const TWO_WHEELERS = new Set(["motorcycle", "bicycle"]);
// Follower delay counts vehicles; pedestrians are agents of the corridor too and are left out.
const NOT_VEHICLES = new Set(["pedestrian"]);

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const speedOf = agent => Math.hypot(...agent.velocity_mps);

export function countStops(speeds) {
  let armed = false, stops = 0;
  for (const speed of speeds) {
    if (speed > STOP_ARMED_ABOVE_MPS) armed = true;
    else if (armed && speed < STOP_BELOW_MPS) {
      stops += 1;
      armed = false;
    }
  }
  return stops;
}

// Plan call, assumed: the unit of a lane-change request is a run of consecutive ticks on which the ego's applied
// lane_change_request names the same zone. The core answers every tick (deferred repeats each tick, started is one tick), so a
// per-tick count would measure how long a policy keeps asking. A run ends at a started tick, at a tick without a request or
// at a change of zone; it is started if it ends in started, deferred otherwise, with the reason of its last tick.
export function countLaneChanges(perTick) {
  let requested = 0, started = 0, deferred = 0, open = null;
  const reasons = new Map();
  const close = () => {
    if (!open) return;
    deferred += 1;
    reasons.set(open.reason, (reasons.get(open.reason) ?? 0) + 1);
    open = null;
  };
  for (const request of perTick) {
    if (!request) {
      close();
      continue;
    }
    if (open && open.zone !== request.zone_id) close();
    if (!open) {
      requested += 1;
      open = { zone: request.zone_id, reason: null };
    }
    if (request.status === "started") {
      started += 1;
      open = null;
    } else open.reason = request.reason ?? "unspecified";
  }
  close();
  const deferredReasons = Object.fromEntries([...reasons].sort(([a], [b]) => byCodeUnit(a, b)));
  return { requested, started, deferred, deferred_reasons: deferredReasons };
}

// Bodies on different levels (a bridge deck over a road) do not pass each other. Vertical extents [z, z + height_m] must
// overlap, as in research/corridor-pileup-response.mjs:42. Two-wheeler rows carry no height_m (research/corridor-world.mjs:64,
// the scooter's height would exclude the rider); a missing height takes the other body's (plan call, assumed), and with
// neither height known the pair counts as one level.
function sameLevel(a, b) {
  const ha = a.height_m ?? b.height_m, hb = b.height_m ?? a.height_m;
  if (ha === undefined) return true;
  const za = a.position_m[2] ?? 0, zb = b.position_m[2] ?? 0;
  return za < zb + hb && zb < za + ha;
}

// Footprints are rectangles centred on position_m (corridor agents report their centre: the ego enters with s_m = length/2),
// turned by yaw_rad. In the ego frame, the other's corners give its forward and left extents. While the forward extents overlap
// (and the bodies share a level) the clearance is the gap between the left extents (negative when the footprints overlap there
// too); otherwise null.
export function lateralClearance(ego, other) {
  if (!sameLevel(ego, other)) return null;
  const cos = Math.cos(ego.yaw_rad), sin = Math.sin(ego.yaw_rad);
  const dx = other.position_m[0] - ego.position_m[0], dy = other.position_m[1] - ego.position_m[1];
  const forward = cos * dx + sin * dy, left = -sin * dx + cos * dy;
  const relative = other.yaw_rad - ego.yaw_rad;
  const rc = Math.cos(relative), rs = Math.sin(relative);
  const halfL = other.length_m / 2, halfW = other.width_m / 2;
  // Half extents of the other's turned rectangle along the ego axes.
  const alongForward = Math.abs(rc) * halfL + Math.abs(rs) * halfW;
  const alongLeft = Math.abs(rs) * halfL + Math.abs(rc) * halfW;
  if (Math.abs(forward) >= ego.length_m / 2 + alongForward) return null;
  return Math.abs(left) - alongLeft - ego.width_m / 2;
}

const tickOf = frame => frame.observation.tick;

// Every non-ego vehicle seen in the frames: its request tick (the boundary arrival, the same in both runs) and, when it leaves
// within the frames, its travel time in ticks from that request to its exit. From the request rather than the spawn, so that
// an ego holding up an entrance delays the vehicles queued there. `endTick` is the last tick the frames cover.
function trips(frames, egoId) {
  const requestTick = new Map(), travel = new Map();
  for (const frame of frames) {
    for (const agent of frame.observation.agents) {
      if (agent.id !== egoId && !NOT_VEHICLES.has(agent.type) && Number.isFinite(agent.request_tick)) {
        requestTick.set(agent.id, agent.request_tick);
      }
    }
    for (const row of frame.boundary?.exited ?? []) {
      if (requestTick.has(row.id) && !travel.has(row.id)) travel.set(row.id, (row.tick ?? tickOf(frame)) - requestTick.get(row.id));
    }
  }
  return { requestTick, travel, endTick: frames.length ? tickOf(frames.at(-1)) : 0 };
}

// Σ over non-ego vehicles completing in both runs of (travel time - reference travel time), in veh·s, summed in id order.
// A vehicle that completes in only one run is censored by the end of the other run's frames (with the run-out, its cap):
// - it completed only in the reference: its delay is at least (run end - request) - reference travel time; the sum of these
//   is censored_lower_bound_veh_s, the delay the counted value leaves out at the least (fix round 1 ruling);
// - it completed only in the run: its delay is at most run travel time - (reference end - request), summed in
//   censored_upper_bound_run_only_veh_s (no lower bound exists).
// Vehicles unfinished in both runs are counted in unfinished_both; their delay is unknown. `truncated` is true when any vehicle
// was unfinished at the end of either run's frames.
function followerDelay(run, reference, egoId, dt, window) {
  const ours = trips(run, egoId), theirs = trips(reference, egoId);
  const ids = [...new Set([...ours.requestTick.keys(), ...theirs.requestTick.keys()])].sort(byCodeUnit);
  let ticks = 0, counted = 0, runOnly = 0, referenceOnly = 0, unfinishedBoth = 0, lower = 0, upper = 0;
  for (const id of ids) {
    const a = ours.travel.get(id), b = theirs.travel.get(id);
    const request = ours.requestTick.get(id) ?? theirs.requestTick.get(id);
    if (a !== undefined && b !== undefined) {
      ticks += a - b;
      counted += 1;
    } else if (b !== undefined) {
      referenceOnly += 1;
      lower += ours.endTick - request - b;
    } else if (a !== undefined) {
      runOnly += 1;
      upper += a - (theirs.endTick - request);
    } else unfinishedBoth += 1;
  }
  const censored = runOnly + referenceOnly;
  return { value: ticks * dt, detail: { window, counted, run_only: runOnly, reference_only: referenceOnly,
    unfinished_both: unfinishedBoth, censored_n: censored, censored_lower_bound_veh_s: lower * dt,
    censored_upper_bound_run_only_veh_s: upper * dt, run_end_tick: ours.endTick, reference_end_tick: theirs.endTick,
    truncated: censored + unfinishedBoth > 0 } };
}

// The ego's trip in the episode frames: spawn tick, exit tick (null without one), the per-tick applied actions after the
// spawn and the observed rows. The episode starts at the spawn (port/episode.mjs reset).
function egoTrip(frames, egoId) {
  let spawnTick = null, exitTick = null;
  const applied = [], rows = [];
  for (const frame of frames) {
    const tick = tickOf(frame);
    if (spawnTick === null && frame.events.some(event => event.type === "spawn" && event.agent_id === egoId)) spawnTick = tick;
    if (spawnTick === null) continue;
    const row = frame.observation.agents.find(agent => agent.id === egoId);
    if (row) rows.push(row);
    if (tick > spawnTick) applied.push(frame.applied_actions?.[egoId] ?? null);
    if (exitTick === null && (frame.boundary?.exited ?? []).some(item => item.id === egoId)) {
      exitTick = tick;
      break;
    }
  }
  const endTick = exitTick ?? (frames.length ? tickOf(frames.at(-1)) : null);
  return { spawnTick, exitTick, endTick, applied, rows };
}

function minClearance(frames, egoId, spawnTick, endTick) {
  let min = null;
  for (const frame of frames) {
    const tick = tickOf(frame);
    if (tick < spawnTick || tick > endTick) continue;
    const ego = frame.observation.agents.find(agent => agent.id === egoId);
    if (!ego) continue;
    for (const other of frame.observation.agents) {
      if (other.id === egoId || !TWO_WHEELERS.has(other.type)) continue;
      const gap = lateralClearance(ego, other);
      if (gap !== null && (min === null || gap < min)) min = gap;
    }
  }
  return min;
}

// computeL0Metrics({ frames, egoId, reference, runOut? }) -> the fourteen metrics of METRIC_DEFINITIONS, in that order.
// `frames` and `reference` are the episode's and the reference episode's frames. `runOut` (optional; Task 7 ruling) gives both
// runs continued to the scenario duration (Episode.runOut): an episode ends when the ego exits, before the vehicles it held up
// have left, so follower delay over the episode windows alone misses them. Without runOut it uses the episode windows.
export function computeL0Metrics({ frames, egoId, reference, runOut = null }) {
  const values = new Map(), details = new Map();
  const dt = frames.length ? frames[0].observation.time_ns / tickOf(frames[0]) / 1e9 : null;
  const trip = egoTrip(frames, egoId);
  if (trip.spawnTick !== null) {
    let progress = 0;
    // The distance the core moved the ego on each tick after its spawn: the applied speed over one step. It equals the
    // episode's route_s_m gain, exit tick included (port/episode.mjs #trackProgress; checked in l0.test.mjs).
    for (const action of trip.applied) progress += (action?.speed_mps ?? 0) * dt;
    const durationS = (trip.endTick - trip.spawnTick) * dt;
    values.set("progress_m", progress);
    values.set("travel_time_s", trip.exitTick === null ? null : (trip.exitTick - trip.spawnTick) * dt);
    values.set("stop_count", countStops(trip.rows.map(speedOf)));
    values.set("mean_speed_mps", durationS > 0 ? progress / durationS : null);
    values.set("min_lateral_clearance_two_wheeler_m", minClearance(frames, egoId, trip.spawnTick, trip.endTick));
    const lanes = countLaneChanges(trip.applied.map(action => action?.lane_change_request ?? null));
    values.set("lane_change_requested", lanes.requested);
    values.set("lane_change_started", lanes.started);
    values.set("lane_change_deferred", lanes.deferred);
    details.set("lane_change_deferred", { reasons: lanes.deferred_reasons });
  }
  if (reference && dt !== null) {
    const delay = runOut ? followerDelay(runOut.frames, runOut.reference, egoId, dt, "run_out") :
      followerDelay(frames, reference, egoId, dt, "episode");
    values.set("follower_delay_veh_s", delay.value);
    details.set("follower_delay_veh_s", delay.detail);
  }
  return METRIC_DEFINITIONS.map(({ name, unit, calibration }) => ({ name,
    value: calibration === "structural_na" ? null : values.get(name) ?? null, unit, calibration,
    ...(details.has(name) && { detail: details.get(name) }) }));
}
