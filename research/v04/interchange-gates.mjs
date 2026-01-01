// v0.4 T10a: the gates A1 to A6 and the drain gate of plan docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md (Task 10a, Interfaces),
// evaluated on one C++ run. Pure functions on the compact run shape runInterchange (interchange-run.mjs) returns:
//   { exit_code, end_reason, step_s, hash, repeat_hash?, admitted, pending_final, frames: [{ tick, agents: [{ id, type, lane_id, position_m,
//     speed_mps, wait_reason }] }], events: [{ tick, type, ... }], lanes: [{ id, speed_limit_mps, speed_limit_by_type_mps?, allowed_types }] }
// Thresholds are the plan's constants register values; the two marked [assumption] there are assumptions here too.
export const STALL_S = 60; // [assumption] plan constants register, "60 s stall time" (gate A4)
export const STILL_MPS = 0.1; // the plan's A4 "below 0.1 m/s"
export const TELEPORT_M = 5; // docs/superpowers/research/2026-12-06-traffic-cpp-slice1-smoke.md (same check), gate A5
export const SPEED_TOLERANCE_MPS = 0.01; // plan gate A6 "lane cap + 0.01 m/s"
export const DRAIN_LIMIT_S = 600; // F1 U8b (alpha). Report-only on the C++ runs by the user decision of 2026-12-08 (hard before that)
export const FLOW_ENVELOPE_VEH_PER_H = 2400; // spec section 12.0 V-G12-1 (HCM figure, second hand), an upper sanity envelope only
export const MEAN_SPEED_RATIO = 0.8; // [assumption] plan constants register, soft, report-only
export const FLOW_BIN_S = 300; // [assumption] bin for the lane entry rate; no source
// Wait reasons the plan's A4 exempts: a signal, a merge queue, or a queue behind a stopped leader.
// "queue_behind_stopped_leader" is assigned here, not by the engine: a stationary car with no wait reason whose nearest car ahead on its lane
// (by s_m, no distance threshold) is also stationary.
export const EXEMPT_WAIT_REASONS = Object.freeze(["signal", "merge_queue", "queue", "queue_behind_stopped_leader"]);
const END_REASONS = new Set(["duration_reached", "all_complete"]);

const finite = value => typeof value === "number" && Number.isFinite(value);
const bump = (map, key, by = 1) => { map[key] = (map[key] ?? 0) + by; };

// Ids whose nearest car ahead on the same lane (larger s_m) is stationary. Frames without s_m give none.
function stoppedLeaders(agents) {
  const out = new Set();
  const byLane = new Map();
  for (const a of agents) if (a.lane_id && finite(a.s_m)) (byLane.get(a.lane_id) ?? byLane.set(a.lane_id, []).get(a.lane_id)).push(a);
  for (const list of byLane.values()) {
    list.sort((x, y) => x.s_m - y.s_m);
    for (let i = 0; i + 1 < list.length; i += 1) if (finite(list[i + 1].speed_mps) && list[i + 1].speed_mps < STILL_MPS) out.add(list[i].id);
  }
  return out;
}

function stallEpisodes(frames, step_s) {
  const open = new Map(); // id -> { from_tick, ticks, lane_id, reasons }
  const out = [];
  const close = (id, state, last_tick) => {
    if (state.ticks * step_s <= STALL_S) return;
    const wait_reason = Object.entries(state.reasons).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null;
    out.push({ agent_id: id, from_tick: state.from_tick, last_tick, seconds: +(state.ticks * step_s).toFixed(1), lane_id: state.lane_id, wait_reason,
      reasons: state.reasons, type: state.type });
  };
  let last = 0;
  for (const { tick, agents } of frames) {
    last = tick;
    const present = new Set();
    const leaderStill = stoppedLeaders(agents);
    for (const a of agents) {
      present.add(a.id);
      if (finite(a.speed_mps) && a.speed_mps < STILL_MPS) {
        let state = open.get(a.id);
        if (!state) open.set(a.id, state = { from_tick: tick, ticks: 0, lane_id: a.lane_id, reasons: {}, type: a.type });
        state.ticks += 1;
        bump(state.reasons, a.wait_reason ?? (leaderStill.has(a.id) ? "queue_behind_stopped_leader" : "none"));
      } else if (open.has(a.id)) { close(a.id, open.get(a.id), tick - 1); open.delete(a.id); }
    }
    for (const [id, state] of open) if (!present.has(id)) { close(id, state, tick - 1); open.delete(id); }
  }
  for (const [id, state] of open) close(id, state, last);
  return out.sort((a, b) => a.from_tick - b.from_tick || (a.agent_id < b.agent_id ? -1 : 1));
}

export function evaluateGates(run, { through_lane_ids = [] } = {}) {
  const { frames, events, step_s, lanes } = run;
  const lane = new Map(lanes.map(row => [row.id, row]));
  const by = type => events.filter(event => event.type === type);

  // A1
  const A1 = { pass: run.exit_code === 0 && END_REASONS.has(run.end_reason), exit_code: run.exit_code, end_reason: run.end_reason ?? null };
  // A2
  const A2 = run.repeat_hash === undefined || run.repeat_hash === null
    ? { pass: null, note: "second run not made" }
    : { pass: run.hash === run.repeat_hash, hash: run.hash, repeat_hash: run.repeat_hash };
  // A3
  const contacts = by("contact");
  const A3 = { pass: contacts.length === 0, contacts: contacts.length, tolerated_touches: by("tolerated_touch").length, contact_events: contacts.slice(0, 10) };
  // Red-signal events are reported apart from A3 (controller decision 2026-12-08).
  const red = by("red_overrun");
  const red_overrun = { count: red.length, physical_false: red.filter(event => event.physical === false).length, by_reason: {} };
  for (const event of red) bump(red_overrun.by_reason, event.reason ?? "none");
  // A4
  const episodes = stallEpisodes(frames, step_s);
  const exempt = episodes.filter(e => EXEMPT_WAIT_REASONS.includes(e.wait_reason));
  const stalls = episodes.filter(e => !EXEMPT_WAIT_REASONS.includes(e.wait_reason));
  const A4 = { pass: stalls.length === 0, stalls, exempt, stall_s: STALL_S, still_mps: STILL_MPS };
  // A5, A6 and the soft items share one pass over the agents.
  const previous = new Map();
  const teleports = [];
  const nonfinite = [];
  const speed_violations = [];
  let norm_only_exceedances = 0;
  const along = new Map(); // id -> { lane_id, s_m }
  const class_violations = [];
  const unknown_lane = new Set();
  let speed_sum = 0, speed_n = 0, through_sum = 0, through_limit_sum = 0, through_n = 0;
  const throughSet = new Set(through_lane_ids);
  const lastTick = frames.length ? frames[frames.length - 1].tick : 0;
  const entries = new Map(); // lane id -> bins -> distinct vehicles entering the lane
  const onLane = new Map();
  const binS = lastTick * step_s < FLOW_BIN_S ? lastTick * step_s : FLOW_BIN_S;
  for (const { tick, agents } of frames) {
    for (const a of agents) {
      const p = a.position_m;
      if (!Array.isArray(p) || !p.every(finite) || !finite(a.speed_mps)) { nonfinite.push({ agent_id: a.id, tick }); continue; }
      const before = previous.get(a.id);
      if (before) {
        const step = Math.hypot(p[0] - before[0], p[1] - before[1], (p[2] ?? 0) - (before[2] ?? 0));
        if (step > TELEPORT_M) teleports.push({ agent_id: a.id, tick, step_m: +step.toFixed(2) });
      }
      previous.set(a.id, p);
      speed_sum += a.speed_mps; speed_n += 1;
      const row = lane.get(a.lane_id);
      if (!row) { if (a.lane_id) unknown_lane.add(a.lane_id); }
      else {
        const cap = row.speed_limit_by_type_mps?.[a.type] ?? row.speed_limit_mps;
        // A6 reads the along-lane speed, ds/dt of s_m on the same lane: the velocity norm adds a lane change's lateral component (about 2 m/s,
        // which is 0.1 to 0.2 m/s over the cap at 17 to 28 m/s) and is not a speed along the lane. Without s_m the norm is used.
        const prior = along.get(a.id);
        const speed = finite(a.s_m) ? (prior && prior.lane_id === a.lane_id ? (a.s_m - prior.s_m) / step_s : null) : a.speed_mps;
        along.set(a.id, { lane_id: a.lane_id, s_m: a.s_m });
        if (finite(cap) && a.speed_mps > cap + SPEED_TOLERANCE_MPS && !(speed !== null && speed > cap + SPEED_TOLERANCE_MPS)) norm_only_exceedances += finite(a.s_m) ? 1 : 0;
        if (finite(cap) && speed !== null && speed > cap + SPEED_TOLERANCE_MPS) speed_violations.push({ agent_id: a.id, tick, lane_id: a.lane_id, speed_mps: +speed.toFixed(3), norm_mps: +a.speed_mps.toFixed(3), cap_mps: cap });
        if (Array.isArray(row.allowed_types) && !row.allowed_types.includes(a.type)) class_violations.push({ agent_id: a.id, tick, lane_id: a.lane_id, type: a.type });
        if (throughSet.has(a.lane_id)) { through_sum += a.speed_mps; through_limit_sum += row.speed_limit_mps; through_n += 1; }
      }
      if (a.lane_id && onLane.get(a.id) !== a.lane_id) {
        onLane.set(a.id, a.lane_id);
        if (binS > 0) {
          const bin = Math.min(Math.floor((tick * step_s) / binS), Math.max(0, Math.round((lastTick * step_s) / binS) - 1));
          const bins = entries.get(a.lane_id) ?? entries.set(a.lane_id, new Map()).get(a.lane_id);
          bins.set(bin, (bins.get(bin) ?? 0) + 1);
        }
      }
    }
  }
  const A6 = { pass: speed_violations.length === 0 && class_violations.length === 0, speed_violations: speed_violations.slice(0, 20), speed_violation_count: speed_violations.length,
    norm_only_exceedances, class_violations: class_violations.slice(0, 20), class_violation_count: class_violations.length, unknown_lanes: [...unknown_lane].sort() };

  // Conservation (A5).
  const spawned = by("spawn").length;
  const missedIds = new Set(by("missed_exit").map(event => event.agent_id));
  const despawns = by("despawn");
  const completedEvents = despawns.filter(event => event.reason === "route_completed");
  const completed_at_destination = completedEvents.filter(event => !missedIds.has(event.agent_id)).length;
  const missed_exit_completed = completedEvents.length - completed_at_destination;
  const despawned_other = despawns.length - completedEvents.length;
  const active = frames.length ? frames[frames.length - 1].agents.length : 0;
  const pending = run.pending_final ?? 0;
  const conserved = run.admitted === spawned + pending && spawned === completed_at_destination + missed_exit_completed + despawned_other + active;
  const A5 = { pass: conserved && teleports.length === 0 && nonfinite.length === 0, conserved, admitted: run.admitted, spawned, completed_at_destination,
    missed_exit: by("missed_exit").length, missed_exit_completed, despawned_other, active, pending, teleports: teleports.slice(0, 20), teleport_count: teleports.length,
    nonfinite: nonfinite.slice(0, 20), max_step_limit_m: TELEPORT_M };

  // Drain by 600 s (report-only since the user decision of 2026-12-08, so it sits under soft) and completion.
  const finalAgents = frames.length ? frames[frames.length - 1].agents : [];
  const remaining_by_lane = {};
  const remaining_by_reason = {};
  for (const a of finalAgents) { bump(remaining_by_lane, a.lane_id ?? "none"); bump(remaining_by_reason, a.wait_reason ?? "none"); }
  const drain = { hard: false, pass: active + pending === 0, active, pending, ran_s: +(lastTick * step_s).toFixed(1), limit_s: DRAIN_LIMIT_S, remaining_by_lane, remaining_by_reason };
  const completed = completedEvents.length;
  const completion = { completed, admitted: run.admitted, rate: run.admitted > 0 ? completed / run.admitted : null };

  // Soft items (report only).
  let flowMax = { lane_id: null, veh_per_h: 0 };
  const flowOver = [];
  for (const [lane_id, bins] of entries) {
    for (const [bin, count] of bins) {
      const rate = (count / binS) * 3600;
      if (rate > flowMax.veh_per_h) flowMax = { lane_id, veh_per_h: +rate.toFixed(1), bin };
      if (rate > FLOW_ENVELOPE_VEH_PER_H) flowOver.push({ lane_id, bin, veh_per_h: +rate.toFixed(1) });
    }
  }
  const mean_through_mps = through_n ? through_sum / through_n : null;
  const mean_limit = through_n ? through_limit_sum / through_n : null;
  const soft = {
    drain,
    mean_speed_mps: speed_n ? +(speed_sum / speed_n).toFixed(3) : null,
    mean_through_speed: { mps: mean_through_mps, limit_mps: mean_limit, limit_ratio: through_n ? mean_through_mps / mean_limit : null, within: through_n ? mean_through_mps >= MEAN_SPEED_RATIO * mean_limit : null,
      samples: through_n, ratio_threshold: MEAN_SPEED_RATIO },
    max_lane_flow: { veh_per_h_max: flowMax.veh_per_h, lane_id: flowMax.lane_id, within: flowOver.length === 0, over: flowOver.slice(0, 10), envelope_veh_per_h: FLOW_ENVELOPE_VEH_PER_H, bin_s: binS,
      note: "distinct vehicles entering the lane per bin, so it counts lane changes in and spawns; an upper bound on the passing rate" },
  };
  return { A1, A2, A3, A4, A5, A6, completion, red_overrun, soft };
}
