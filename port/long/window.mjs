// v0.5 Task 6, W-03 and the admission half of W-02. Interface layer: which ghost is sent to the core and when, and which car is taken out.
// Nothing here changes how a car moves in the core.

// The standstill gap of the car profile (native/core/world/profile.h, car gap_m 1.7): the core queues an arrival closer than this to a body
// in its lane (world.cpp has_admission_space), so the admission check keeps it as a minimum clearance. Cars only; a non-car ghost uses the same.
export const STANDSTILL_GAP_M = 1.7;
// Rules register K-20: a car slower than this that is retired at the rear counts as a truncated queue (lane_change.cpp kQueueLeaderMaxSpeedMps).
export const QUEUE_SLOW_MPS = 2.0;

export class WindowPolicy {
  constructor({ rear_m, front_m, margin_m, road_end_m = Infinity, dt_s = 0.1 } = {}) {
    for (const [name, value] of Object.entries({ rear_m, front_m, margin_m })) {
      if (!(Number.isFinite(value) && value >= 0)) throw new Error(`WindowPolicy ${name} must be a finite number >= 0, got ${value}`);
    }
    Object.assign(this, { rear_m, front_m, margin_m, road_end_m, dt_s });
  }

  bounds(egoS) { return { rear: egoS - this.rear_m, front: egoS + this.front_m }; }

  // The cars that left the window by more than the margin, the ego excluded. A car one or two ticks from the end of the road leaves by itself
  // (the core's own exit), so it is not retired. `rear_queue_truncated` counts the slow ones retired behind the window.
  retire(agents, egoS, egoId = "ego") {
    const ids = [];
    let rearQueueTruncated = 0;
    const { rear, front } = this.bounds(egoS);
    for (const agent of agents) {
      if (agent.id === egoId || !Number.isFinite(agent.s_m)) continue;
      const speed = Math.hypot(agent.velocity_mps[0], agent.velocity_mps[1]);
      if (agent.s_m + agent.length_m / 2 + 2 * speed * this.dt_s >= this.road_end_m) continue;
      if (agent.s_m < rear - this.margin_m) {
        ids.push(agent.id);
        if (speed < QUEUE_SLOW_MPS) rearQueueTruncated += 1;
      } else if (agent.s_m > front + this.margin_m) ids.push(agent.id);
    }
    return { ids, rear_queue_truncated: rearQueueTruncated };
  }

  retireIds(agents, egoS, egoId = "ego") { return this.retire(agents, egoS, egoId).ids; }
}

// admit(candidates, frame, { headway_s, defer_max_s, dt_s }) -> { admit, defer, forced }.
// A candidate is { id, lane_id, s_m (the centre it would enter at, at t1), speed_mps, length_m, deferred_ticks (0 when new) }. The real cars are the
// agents of the frame of t0 (the core checks a leader where it was at the start of the tick, so the leader is not moved on; the follower is moved on
// by one tick at its speed, the cautious side). A candidate may enter when the gap to its leader, less the standstill gap, is at
// least speed * headway_s (the candidate's own speed) and the gap to its follower, less the standstill gap, is at least the follower's speed * headway_s (no leader or follower: that side passes). The core takes one arrival per lane and tick and enters a
// queued one later at 0 m/s, so at most one candidate per lane is sent per tick and the rest wait. A candidate that has waited defer_max_s is
// sent anyway (`forced`), at min(speed, leader speed), and counted by the caller.
// `gap_tolerance_m` (default 0: the exact comparison) is the floating-point slack of the two gap tests. A ghost stream spaced by the same formula
// (ghost.mjs, W-11) can sit exactly on the threshold and come out a few 1e-12 m short (v08-coupling-design.md 9.4).
export function admit(candidates, frame, { headway_s = 1.0, defer_max_s = 5, dt_s = 0.1, gap_m = STANDSTILL_GAP_M, gap_tolerance_m = 0 } = {}) {
  const byLane = new Map();
  for (const agent of frame?.observation?.agents ?? []) {
    if (!byLane.has(agent.lane_id)) byLane.set(agent.lane_id, []);
    byLane.get(agent.lane_id).push({ s: agent.s_m, ahead: agent.s_m + agent.velocity_mps[0] * dt_s, speed: Math.hypot(agent.velocity_mps[0], agent.velocity_mps[1]),
      length: agent.length_m });
  }
  for (const list of byLane.values()) list.sort((a, b) => a.s - b.s);
  const deferMaxTicks = defer_max_s / dt_s;
  const overdue = c => (c.deferred_ticks ?? 0) >= deferMaxTicks - 1e-9;
  const order = [...candidates].sort((a, b) => Number(overdue(b)) - Number(overdue(a)) || (b.deferred_ticks ?? 0) - (a.deferred_ticks ?? 0) ||
    b.s_m - a.s_m || (a.id < b.id ? -1 : 1));
  const taken = new Set();
  const result = { admit: [], defer: [], forced: [] };
  for (const c of order) {
    const cars = byLane.get(c.lane_id) ?? [];
    let leader = null, follower = null;
    for (const car of cars) {
      if (car.s >= c.s_m) { leader = car; break; }
      follower = car;
    }
    const gapLead = leader ? (leader.s - leader.length / 2) - (c.s_m + c.length_m / 2) : Infinity;
    const gapFollow = follower ? (c.s_m - c.length_m / 2) - (follower.ahead + follower.length / 2) : Infinity;
    // The core measures the room to a leader from its standstill gap (query_room_ahead with the profile gap), so the headway is asked of the gap beyond it.
    const clear = gapLead - gap_m >= c.speed_mps * headway_s - gap_tolerance_m && gapFollow - gap_m >= (follower?.speed ?? 0) * headway_s - gap_tolerance_m;
    const laneFree = !taken.has(c.lane_id);
    if (laneFree && clear) { taken.add(c.lane_id); result.admit.push({ ...c, gap_lead_m: gapLead, gap_follow_m: gapFollow, follower_speed_mps: follower?.speed ?? null,
      leader_speed_mps: leader?.speed ?? null }); }
    else if (laneFree && overdue(c)) {
      taken.add(c.lane_id);
      result.forced.push({ ...c, speed_mps: Math.min(c.speed_mps, leader ? leader.speed : c.speed_mps), gap_lead_m: gapLead, gap_follow_m: gapFollow,
        follower_speed_mps: follower?.speed ?? null, leader_speed_mps: leader?.speed ?? null });
    } else result.defer.push(c);
  }
  return result;
}
