// v1 metric panel (G32 v0.3 Task 5; AV port spec §5.5 and §6.3, docs/superpowers/specs/2026-11-24-av-evaluation-port-design.md).
// Reads the core frames of one episode (port/episode.mjs frames(), protocol-1 frames of the C++ core or the JS core) and scores
// the ego on the four things the v1 suite asks: collisions, the closest approach to a lead (time headway and time to
// collision), hard-brake episodes and completion. A panel, not a score: no single number (spec §6.3(c)).
// Pure: it never writes to the frames, and every scan runs in a fixed order (frames by tick, agents by id).
// Rules written here (each is a plan call, flagged where it is not from a signed source):
// - A collision is a `contact` event that involves the ego. `tolerated_touch` events are never collisions (user rule
//   2026-12-05, "tolerated light contact does not count"); they are counted separately for information.
// - The core emits one `contact` per tick while bodies stay in contact, so one incident is a maximal run of consecutive-tick
//   contacts of the same ego/other pair. Incidents are counted and classified at their first tick.
// - Fault classification follows the nuPlan collision types the spec names (§6.3(a)): STOPPED_EGO, STOPPED_TRACK, ACTIVE_FRONT,
//   ACTIVE_REAR, ACTIVE_LATERAL. The thresholds and the lateral rule are this module's simplest testable version (assumed):
//   nuPlan decides lateral fault from the ego's lane position, this module from the ego's own lateral motion toward the other.
//   The 0.5 fault level the spec mentions is not reproduced (spec §6.3(a) flag 2): fault is 0 or 1. Known limit: like nuPlan, a
//   moving car that meets the ego's front (for example a wrong-way car in the head-on probe) is ACTIVE_FRONT and counts against the ego.
// - Time headway and TTC use the lead on the ego's path: the nearest other vehicle ahead whose lateral extent overlaps the ego's.
// - A hard brake is a run of consecutive ticks with the ego's longitudinal acceleration at or below -4.05 m/s^2 (the nuPlan
//   comfort lower bound, spec §6.3(a)); runs at or below -6 m/s^2 (the UN R157 reference brake) are counted as emergency
//   brakes as well. Ticks after the ego left traffic control (physics_state set) are ignored: an impact is not a brake.

export const METRIC_VERSION = "v1-0.1.0";

const BEHAVIOUR = { calibration: "under_validation", blocking_goal: "G4",
  basis: "behavioural realism is unvalidated until G4 (field flow/throughput); spec §6.3(b), plan Global Constraints" };
export const METRIC_DEFINITIONS = Object.freeze([
  { name: "collisions", unit: "count", ...BEHAVIOUR },
  { name: "at_fault_collisions", unit: "count", ...BEHAVIOUR },
  { name: "tolerated_touches", unit: "count", ...BEHAVIOUR },
  { name: "min_thw_s", unit: "s", ...BEHAVIOUR },
  { name: "min_ttc_s", unit: "s", ...BEHAVIOUR },
  { name: "hard_brake_count", unit: "count", ...BEHAVIOUR },
  { name: "emergency_brake_count", unit: "count", ...BEHAVIOUR },
  { name: "completed", unit: "0/1", ...BEHAVIOUR },
  { name: "completion_ratio", unit: "ratio", ...BEHAVIOUR },
].map(Object.freeze));

// nuPlan: stopped ego and stopped track speed bound.
export const STOPPED_BELOW_MPS = 0.05;
// Plan call, assumed: the contact point counts as front or rear when it lies within this distance of the ego's end.
export const END_ZONE_M = 0.75;
// Plan call, assumed: a lateral collision is the ego's fault when the ego's own motion toward the other is at least this speed.
export const LATERAL_FAULT_MPS = 0.1;
export const HARD_BRAKE_MPS2 = -4.05;
export const EMERGENCY_BRAKE_MPS2 = -6;
// Closing speed below which TTC is undefined; speed below which time headway is undefined.
export const MIN_CLOSING_MPS = 0.1;
export const MIN_EGO_SPEED_MPS = 0.1;
const NOT_VEHICLES = new Set(["pedestrian"]);

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const tickOf = frame => frame.observation.tick;
const speedOf = agent => Math.hypot(agent.velocity_mps[0], agent.velocity_mps[1]);

function frameOf(agent) {
  const cos = Math.cos(agent.yaw_rad), sin = Math.sin(agent.yaw_rad);
  return { cos, sin, toLocal: (x, y) => ({ forward: cos * (x - agent.position_m[0]) + sin * (y - agent.position_m[1]),
    left: -sin * (x - agent.position_m[0]) + cos * (y - agent.position_m[1]) }) };
}

// The collision type and fault of one incident. `ego` and `other` are the agent rows just before the first contact tick (the
// previous frame's rows, the first contact frame's when there is no previous one); `point` is the contact position_m.
export function classifyCollision(ego, other, point) {
  const egoSpeed = speedOf(ego), otherSpeed = speedOf(other);
  const local = frameOf(ego).toLocal(point[0], point[1]);
  const half = ego.length_m / 2;
  const zone = local.forward >= half - END_ZONE_M ? "front" : local.forward <= -(half - END_ZONE_M) ? "rear" : "lateral";
  let type, atFault;
  if (egoSpeed < STOPPED_BELOW_MPS) { type = "STOPPED_EGO"; atFault = false; }
  else if (otherSpeed < STOPPED_BELOW_MPS && other.type !== "pedestrian") { type = "STOPPED_TRACK"; atFault = true; }
  else if (zone === "front") { type = "ACTIVE_FRONT"; atFault = true; }
  else if (zone === "rear") { type = "ACTIVE_REAR"; atFault = false; }
  else {
    type = "ACTIVE_LATERAL";
    // The ego's velocity component toward the other, in the ego frame.
    const dir = Math.sign(local.left) || 1;
    const egoLeftVelocity = -Math.sin(ego.yaw_rad) * ego.velocity_mps[0] + Math.cos(ego.yaw_rad) * ego.velocity_mps[1];
    atFault = dir * egoLeftVelocity >= LATERAL_FAULT_MPS;
  }
  return { type, zone, at_fault: atFault };
}

// Incidents of the ego: [{ other_id, first_tick, last_tick, ticks, type, zone, at_fault, severity }], in first-tick then id order.
export function collisionIncidents(frames, egoId) {
  const open = new Map(), incidents = [];
  let previous = null;
  for (const frame of frames) {
    const tick = tickOf(frame);
    const seen = new Set();
    for (const event of frame.events ?? []) {
      if (event.type !== "contact" || !Array.isArray(event.agent_ids) || !event.agent_ids.includes(egoId)) continue;
      const otherId = event.agent_ids.find(id => id !== egoId);
      if (otherId === undefined || seen.has(otherId)) continue;
      seen.add(otherId);
      const run = open.get(otherId);
      if (run && run.last_tick === tick - 1) { run.last_tick = tick; run.ticks += 1; continue; }
      const source = previous ?? frame;
      const ego = source.observation.agents.find(agent => agent.id === egoId) ?? frame.observation.agents.find(agent => agent.id === egoId);
      const other = source.observation.agents.find(agent => agent.id === otherId) ?? frame.observation.agents.find(agent => agent.id === otherId);
      const kind = ego && other ? classifyCollision(ego, other, event.position_m) : { type: "UNCLASSIFIED", zone: null, at_fault: false };
      const incident = { other_id: otherId, first_tick: tick, last_tick: tick, ticks: 1, ...kind, severity: event.severity ?? null };
      open.set(otherId, incident);
      incidents.push(incident);
    }
    previous = frame;
  }
  return incidents.sort((a, b) => a.first_tick - b.first_tick || byCodeUnit(a.other_id, b.other_id));
}

// Tolerated touches involving the ego, one count per event (the core emits one per touch).
export function countToleratedTouches(frames, egoId) {
  let count = 0;
  for (const frame of frames) {
    for (const event of frame.events ?? []) if (event.type === "tolerated_touch" && event.agent_ids?.includes(egoId)) count += 1;
  }
  return count;
}

// The lead of the ego in one frame: the nearest vehicle ahead whose lateral extent overlaps the ego's. Returns
// { id, gap_m, ego_speed_mps, closing_mps } or null. gap_m is the bumper-to-bumper distance along the ego's heading (the other's
// yaw is ignored, assumed: leads in the suite are within a few degrees of the ego's heading).
export function leadOf(ego, others) {
  const local = frameOf(ego);
  const egoVelocity = speedOf(ego);
  let best = null;
  for (const other of others) {
    if (other.id === ego.id || NOT_VEHICLES.has(other.type)) continue;
    const { forward, left } = local.toLocal(other.position_m[0], other.position_m[1]);
    if (forward <= 0) continue;
    if (Math.abs(left) >= (ego.width_m + other.width_m) / 2) continue;
    const gap = forward - (ego.length_m + other.length_m) / 2;
    if (gap < 0) continue;
    if (best === null || gap < best.gap_m || (gap === best.gap_m && byCodeUnit(other.id, best.id) < 0)) {
      const leadAlong = local.cos * other.velocity_mps[0] + local.sin * other.velocity_mps[1];
      best = { id: other.id, gap_m: gap, ego_speed_mps: egoVelocity, closing_mps: egoVelocity - leadAlong };
    }
  }
  return best;
}

// Minimum time headway and TTC over the frames (ego under traffic control, any frame in which it exists).
export function closestApproach(frames, egoId) {
  let thw = null, ttc = null;
  for (const frame of frames) {
    const ego = frame.observation.agents.find(agent => agent.id === egoId);
    if (!ego || ego.physics_state) continue;
    const lead = leadOf(ego, frame.observation.agents);
    if (!lead) continue;
    if (lead.ego_speed_mps >= MIN_EGO_SPEED_MPS) {
      const value = lead.gap_m / lead.ego_speed_mps;
      if (thw === null || value < thw.value) thw = { value, tick: tickOf(frame), lead_id: lead.id };
    }
    if (lead.closing_mps >= MIN_CLOSING_MPS) {
      const value = lead.gap_m / lead.closing_mps;
      if (ttc === null || value < ttc.value) ttc = { value, tick: tickOf(frame), lead_id: lead.id };
    }
  }
  return { thw, ttc };
}

// Hard-brake episodes from the ego's longitudinal acceleration (signed along its heading), one value per consecutive pair of
// frames in which the ego exists and is under traffic control. `dt` is the step in seconds.
export function brakeEpisodes(frames, egoId, dt) {
  const accelerations = [];
  let last = null;
  for (const frame of frames) {
    const ego = frame.observation.agents.find(agent => agent.id === egoId);
    if (!ego || ego.physics_state) { last = null; continue; }
    const along = Math.cos(ego.yaw_rad) * ego.velocity_mps[0] + Math.sin(ego.yaw_rad) * ego.velocity_mps[1];
    const tick = tickOf(frame);
    if (last && tick === last.tick + 1) accelerations.push({ tick, a: (along - last.along) / dt });
    last = { tick, along };
  }
  const runs = threshold => {
    let count = 0, inRun = false, previousTick = null;
    for (const { tick, a } of accelerations) {
      const hit = a <= threshold;
      if (hit && !(inRun && previousTick === tick - 1)) count += 1;
      inRun = hit;
      previousTick = tick;
    }
    return count;
  };
  return { hard: runs(HARD_BRAKE_MPS2), emergency: runs(EMERGENCY_BRAKE_MPS2), samples: accelerations.length };
}

// computeV1Metrics({ frames, egoId, endReason?, progressM?, routeLengthM? }) -> the nine metrics of METRIC_DEFINITIONS, in order.
// `endReason` is the episode's end reason (port/episode.mjs); `completed` is 1 for "goal_reached", 0 for any other end reason and
// null when it is not given. `completion_ratio` is progressM / routeLengthM clipped to [0, 1] (1 when completed), null without
// both numbers. Values that need an event that never happened (no lead, no closing) are null, not zero.
export function computeV1Metrics({ frames, egoId, endReason = null, progressM = null, routeLengthM = null }) {
  const values = new Map(), details = new Map();
  const dt = frames.length && tickOf(frames[0]) > 0 ? frames[0].observation.time_ns / tickOf(frames[0]) / 1e9 :
    frames.length > 1 ? (frames[1].observation.time_ns - frames[0].observation.time_ns) / (tickOf(frames[1]) - tickOf(frames[0])) / 1e9 : null;
  const incidents = collisionIncidents(frames, egoId);
  values.set("collisions", incidents.length);
  values.set("at_fault_collisions", incidents.filter(incident => incident.at_fault).length);
  details.set("collisions", { incidents });
  values.set("tolerated_touches", countToleratedTouches(frames, egoId));
  const approach = closestApproach(frames, egoId);
  values.set("min_thw_s", approach.thw?.value ?? null);
  values.set("min_ttc_s", approach.ttc?.value ?? null);
  if (approach.thw) details.set("min_thw_s", { tick: approach.thw.tick, lead_id: approach.thw.lead_id });
  if (approach.ttc) details.set("min_ttc_s", { tick: approach.ttc.tick, lead_id: approach.ttc.lead_id });
  if (dt !== null && dt > 0) {
    const brakes = brakeEpisodes(frames, egoId, dt);
    values.set("hard_brake_count", brakes.hard);
    values.set("emergency_brake_count", brakes.emergency);
    details.set("hard_brake_count", { threshold_mps2: HARD_BRAKE_MPS2, samples: brakes.samples });
    details.set("emergency_brake_count", { threshold_mps2: EMERGENCY_BRAKE_MPS2 });
  }
  const completed = endReason === null ? null : endReason === "goal_reached" ? 1 : 0;
  values.set("completed", completed);
  if (completed === 1) values.set("completion_ratio", 1);
  else if (Number.isFinite(progressM) && Number.isFinite(routeLengthM) && routeLengthM > 0) {
    values.set("completion_ratio", Math.min(1, Math.max(0, progressM / routeLengthM)));
  }
  if (endReason !== null) details.set("completed", { end_reason: endReason });
  return METRIC_DEFINITIONS.map(({ name, unit, calibration }) => ({ name, value: values.get(name) ?? null, unit, calibration,
    ...(details.has(name) && { detail: details.get(name) }) }));
}

// Suite-level roll-up of one planner over many episodes (spec §6.5 reports intervals separately): `panels` are
// computeV1Metrics outputs. Counts are summed, rates are means over the episodes that have the value, minima are minima.
export function aggregateV1(panels) {
  const rows = panels.map(panel => Object.fromEntries(panel.map(metric => [metric.name, metric.value])));
  const sum = name => rows.reduce((total, row) => total + (row[name] ?? 0), 0);
  const known = name => rows.map(row => row[name]).filter(value => value !== null && value !== undefined);
  const mean = name => { const values = known(name); return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null; };
  const min = name => { const values = known(name); return values.length ? Math.min(...values) : null; };
  return { episodes: rows.length, collisions: sum("collisions"), at_fault_collisions: sum("at_fault_collisions"),
    episodes_with_collision: rows.filter(row => row.collisions > 0).length, tolerated_touches: sum("tolerated_touches"),
    min_thw_s: min("min_thw_s"), min_ttc_s: min("min_ttc_s"), hard_brake_count: sum("hard_brake_count"),
    emergency_brake_count: sum("emergency_brake_count"), completion_rate: mean("completed"), mean_completion_ratio: mean("completion_ratio") };
}
