// G32 v0.3 Task 9a: per-cell checks of the 18 "A" matrix cells, OFF group (interaction switch absent: the status quo of the C++
// core at c17c857 with phase 1b on). Pure functions over the protocol-1 frames of one episode (port/native-backend.mjs frames()).
// Three kinds of assertion, so that a reader can tell a rule from a record:
//   hard       : a bound with a written source that every run must keep (plan section 3.2 "反應檢查的寫法"): a traffic car never
//                decelerates harder than its braking capability (native/core/world/profile.h car 4.0 m/s2, friction cap 0.92 g),
//                and the injected scenario produced the contact or event the cell needs.
//   status_quo : what the OFF path sees and how it reacts, as the Task 2 probe measured it (docs/superpowers/research/
//                2026-12-07-v03-matrix-probe.md). Agreement with the probe is the point of the OFF group; when Task 7 or 8 change the
//                behaviour on purpose, the ON group (Task 9c) replaces these expectations, they do not get loosened.
//   record     : a measured value reported with no expectation (never fails).
// Nothing here is fitted: every number is the probe's or a stated bound. Task 9c adds the ON expectations (reaction delay, jerk).
import { firstBrakeOnset, minTtc, peakDecel, traceFromFrames } from "./measure.mjs";

export const CHECKS_VERSION = "v1-checks-0.1.0";
export const DT_S = 0.1;
// native/core/world/profile.h: car braking_mps2 4.0; world.cpp braking_capability: min(profile, 0.92 * 9.81), so 4.0 stays 4.0.
export const CAR_BRAKING_CAPABILITY_MPS2 = 4.0;
export const HARD_BRAKE_ASKED_MPS2 = 6.0;
const EPS = 1e-6;
const r = x => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 1000) / 1000 : x);

// --- measurement ---------------------------------------------------------------------------------------------------------
const agentRow = (frame, id) => frame.observation.agents.find(agent => agent.id === id);

// Peak deceleration of a car while it is under traffic control: samples where it or its previous sample is in a physics state
// (after an impact) are skipped, because an impact is not a braking decision.
function trafficPeakDecel(frames, id) {
  let best = null, previous = null;
  for (const frame of frames) {
    const row = agentRow(frame, id);
    if (!row || row.physics_state) { previous = null; continue; }
    const speed = row.velocity_mps[0];
    if (previous && frame.observation.tick === previous.tick + 1) {
      const decel = (previous.speed - speed) / DT_S;
      if (best === null || decel > best) best = decel;
    }
    previous = { tick: frame.observation.tick, speed };
  }
  return best === null ? null : Math.max(best, 0);
}

function agentSummary(frames, id) {
  const trace = traceFromFrames(frames, id, DT_S);
  if (!trace.tick.length) return null;
  const waits = new Set(), states = new Set();
  let physicsTick = null;
  for (const frame of frames) {
    const row = agentRow(frame, id);
    if (row?.wait_reason) waits.add(row.wait_reason);
    if (row?.physics_state) { states.add(row.physics_state); physicsTick ??= frame.observation.tick; }
  }
  const brake = firstBrakeOnset(trace, { from_tick: 3, t0_s: 0 });
  return { first_tick: trace.tick[0], last_tick: trace.tick.at(-1), x_end_m: r(trace.x.at(-1)), v_min_mps: r(Math.min(...trace.speed)),
    v_end_mps: r(trace.speed.at(-1)), y_max_m: r(Math.max(...trace.y)),
    peak_decel_mps2: r(trafficPeakDecel(frames, id)), peak_decel_all_samples_mps2: r(peakDecel(trace, { from_tick: 3, to_tick: 1e9 })),
    first_brake_tick: brake?.tick ?? null, wait_reasons: [...waits], physics_states: [...states], first_physics_tick: physicsTick };
}

// True when, at the first tick both exist, `leader` is ahead of `follower` in the same lane (lateral offset under half a lane).
function inLaneAhead(frames, followerId, leaderId) {
  for (const frame of frames) {
    const follower = agentRow(frame, followerId), leader = agentRow(frame, leaderId);
    if (follower && leader) return leader.position_m[0] > follower.position_m[0] && Math.abs(leader.position_m[1] - follower.position_m[1]) < 1.75;
  }
  return false;
}

function pairSummary(frames, followerId, leaderId) {
  const follower = traceFromFrames(frames, followerId, DT_S), leader = traceFromFrames(frames, leaderId, DT_S);
  if (!follower.tick.length || !leader.tick.length) return null;
  const ttc = minTtc(follower, leader);
  const at = new Map(leader.tick.map((tick, index) => [tick, index]));
  let gap = Infinity;
  follower.tick.forEach((tick, index) => {
    const j = at.get(tick);
    if (j !== undefined) gap = Math.min(gap, leader.x[j] - follower.x[index] - (leader.length_m + follower.length_m) / 2);
  });
  return { min_gap_m: r(gap), min_ttc_s: ttc.tick === null ? null : r(ttc.min_ttc_s) };
}

// The braking request of one car as the core reports it: the most negative requested acceleration and the most negative applied
// acceleration over the run. Peak applied against requested is how the 4.0 cap was seen in the Task 2 probe.
function requestedBrake(frames, id) {
  let asked = null, applied = null;
  for (const frame of frames) {
    const row = frame.applied_actions?.[id];
    if (!row || row.requested_acceleration_mps2 === undefined) continue;
    asked = asked === null ? row.requested_acceleration_mps2 : Math.min(asked, row.requested_acceleration_mps2);
    applied = applied === null ? row.acceleration_mps2 : Math.min(applied, row.acceleration_mps2);
  }
  return asked === null ? null : { asked_mps2: r(asked), applied_mps2: r(applied) };
}

// summary(frames, roles, ids): everything the cell checks and the report read. `ids` are the agent ids to summarise.
export function summarise(frames, roles) {
  const ids = [...new Set(Object.values(roles).filter(value => typeof value === "string" && !["crate", "ped"].includes(value)))];
  const events = {};
  const contacts = [], modelOnset = [];
  for (const frame of frames) {
    for (const event of frame.events ?? []) {
      events[event.type] = (events[event.type] ?? 0) + 1;
      if (event.type === "contact") contacts.push({ tick: frame.observation.tick, agent_ids: event.agent_ids ?? [], kind: event.kind ?? null, severity: event.severity ?? null,
        relative_speed_mps: r(event.relative_speed_mps ?? null) });
      if (event.onset === "model") modelOnset.push({ tick: frame.observation.tick, type: event.type, agent_id: event.agent_id ?? null, other_id: event.other_id ?? null });
    }
  }
  const agents = Object.fromEntries(ids.map(id => [id, agentSummary(frames, id)]));
  const pairs = {};
  for (const follower of ids) for (const leader of ids) {
    if (follower === leader || !agents[follower] || !agents[leader]) continue;
    const pair = pairSummary(frames, follower, leader);
    if (pair && inLaneAhead(frames, follower, leader)) pairs[`${follower}<-${leader}`] = pair;
  }
  return { pairs, ticks: frames.length, last_tick: frames.at(-1)?.observation.tick ?? null, events, contacts, model_onset_events: modelOnset, agents,
    first_contact_tick: contacts[0]?.tick ?? null, brake_request: Object.fromEntries(ids.map(id => [id, requestedBrake(frames, id)]).filter(([, row]) => row !== null)) };
}

// --- assertion helpers -----------------------------------------------------------------------------------------------------
const assertion = (kind, name, ok, observed, expected, note = null) => ({ name, kind, ok, observed, expected, ...(note && { note }) });
const hard = (name, ok, observed, expected, note) => assertion("hard", name, ok, observed, expected, note);
const quo = (name, ok, observed, expected, note) => assertion("status_quo", name, ok, observed, expected, note);
const record = (name, observed, note) => assertion("record", name, null, observed, null, note);
const near = (value, expected, tolerance) => typeof value === "number" && Math.abs(value - expected) <= tolerance;
const between = (value, low, high) => typeof value === "number" && value >= low && value <= high;
const touched = (summary, id) => summary.contacts.some(contact => contact.agent_ids.includes(id));

// Bound that every cell keeps: no traffic car brakes harder than its capability.
function capabilityBound(summary) {
  const rows = Object.entries(summary.agents).filter(([, row]) => row && row.peak_decel_mps2 !== null);
  const worst = rows.reduce((best, [id, row]) => (row.peak_decel_mps2 > best.value ? { id, value: row.peak_decel_mps2 } : best), { id: null, value: 0 });
  return hard("decel_within_capability", worst.value <= CAR_BRAKING_CAPABILITY_MPS2 + EPS, `${worst.value} m/s2 (${worst.id})`,
    `<= ${CAR_BRAKING_CAPABILITY_MPS2} m/s2 (car braking capability, traffic control only)`);
}

// The braking car's 6.0 request: reached or not. Plan decision 1: when the applied peak stays under 6.0 the cell is recorded, and
// the case does not count as a hard-brake check.
function hardBrake6(summary, braker) {
  const request = summary.brake_request[braker];
  const applied = request ? Math.abs(request.applied_mps2) : null;
  const reached = applied !== null && applied >= HARD_BRAKE_ASKED_MPS2 - 0.05;
  return { reached, items: [
    hard("hard_brake_asked_6_0", request !== null && request.asked_mps2 === -HARD_BRAKE_ASKED_MPS2, request, "request -6.0 m/s2 reaches the core"),
    quo("hard_brake_applied_is_capability_cap", !reached && near(applied, CAR_BRAKING_CAPABILITY_MPS2, 0.05), request,
      "applied peak 4.0 m/s2 (the cap); 6.0 not reached", "OFF status quo (probe brake-main/-adjacent); a per-agent capability override does not exist in the package format: needed in Task 7"),
    record("six_mps2_reached", reached, reached ? "counted as a hard-brake check" : "recorded only: the car did not decelerate at 6.0 m/s2, so the case is not a 6 m/s2 hard-brake check"),
  ] };
}

// --- per-cell checks -----------------------------------------------------------------------------------------------------------
// Each check: (summary, roles) -> assertions. The expected numbers are the probe's (research/g32/results/v03-probe-results.json).
const braking = braker => (summary, roles) => {
  const lead = summary.agents[roles[braker]], follower = summary.agents[roles.follower];
  const pair = summary.pairs?.[`${roles.follower}<-${roles[braker]}`];
  const six = hardBrake6(summary, roles[braker]);
  return [capabilityBound(summary), ...six.items,
    quo("braker_peak_decel", near(lead.peak_decel_mps2, 4.0, 0.05), lead.peak_decel_mps2, "4.0 m/s2 (probe brake-main)"),
    quo("braker_first_brake_tick", lead.first_brake_tick === 80, lead.first_brake_tick, "80 (probe)"),
    quo("follower_reacts_late_and_softer", near(follower.peak_decel_mps2, 3.379, 0.1) && follower.first_brake_tick === 90, `peak ${follower.peak_decel_mps2}, first brake ${follower.first_brake_tick}`,
      "peak 3.38 m/s2, first brake tick 90 (1.0 s after the lead; no explicit reaction delay in OFF)"),
    quo("follower_no_contact_gap", pair && near(pair.min_gap_m, 5.989, 0.1) && summary.contacts.length === 0, pair ? `min gap ${pair.min_gap_m} m, contacts ${summary.contacts.length}` : null, "min gap 5.99 m, no contact"),
    quo("follower_min_ttc", pair && near(pair.min_ttc_s, 1.817, 0.05), pair?.min_ttc_s ?? null, "1.82 s"),
    quo("no_model_onset_event", summary.model_onset_events.length === 0, summary.model_onset_events.length, 0),
    ...(roles.other ? [quo("other_lane_unaffected", summary.agents[roles.other].peak_decel_mps2 <= EPS && near(summary.agents[roles.other].v_min_mps, 20, 0.01),
      `peak ${summary.agents[roles.other].peak_decel_mps2}, v_min ${summary.agents[roles.other].v_min_mps}`, "no braking, 20 m/s")] : []),
  ];
};

const stall = (summary, roles) => {
  const failing = summary.agents[roles.failing], follower = summary.agents[roles.follower], other = summary.agents[roles.other];
  const pair = summary.pairs?.[`${roles.follower}<-${roles.failing}`];
  const items = [capabilityBound(summary),
    hard("failure_injected", summary.events.vehicle_failure === 1 && summary.events.vehicle_failure_stop === 1, { vehicle_failure: summary.events.vehicle_failure, stop: summary.events.vehicle_failure_stop }, "one vehicle_failure and one vehicle_failure_stop"),
    quo("failing_car_stops_at_capability", failing.v_min_mps === 0 && near(failing.peak_decel_mps2, 4.0, 0.05) && failing.first_brake_tick === 80, `v_min ${failing.v_min_mps}, peak ${failing.peak_decel_mps2}, first brake ${failing.first_brake_tick}`, "stops, peak 4.0 m/s2, brake from tick 80"),
    quo("follower_queues_without_contact", follower.v_min_mps <= 0.01 && summary.contacts.length === 0, `v_min ${follower.v_min_mps}, contacts ${summary.contacts.length}`, "stops behind the failed car, no contact (no bypass: no lane-change zone)"),
    quo("follower_min_gap", pair && between(pair.min_gap_m, 1.0, 3.0), pair?.min_gap_m ?? null, "about the standstill gap 1.7 m (probe fail-lead 1.70)"),
    quo("no_model_onset_event", summary.model_onset_events.length === 0, summary.model_onset_events.length, 0),
    record("failed_car_wait_reason", failing.wait_reasons, "OFF: empty in C++ (JS reports vehicle_failure; Task 2 difference list)"),
    record("follower_peak_decel_mps2", follower.peak_decel_mps2, "probe fail-lead rear: 3.217"),
    record("follower_min_ttc_s", pair?.min_ttc_s ?? null, "probe fail-lead rear: 1.773"),
  ];
  if (other) items.push(quo("other_car_unaffected", other.peak_decel_mps2 <= EPS && near(other.v_min_mps, 15, 0.01), `peak ${other.peak_decel_mps2}, v_min ${other.v_min_mps}`, "no braking, 15 m/s"));
  if (roles.ahead) items.push(quo("car_ahead_unaffected", summary.agents[roles.ahead].peak_decel_mps2 <= EPS && near(summary.agents[roles.ahead].v_min_mps, 15, 0.01), `peak ${summary.agents[roles.ahead].peak_decel_mps2}`, "no braking (no false trigger from the stall behind)"));
  return items;
};

const debris = (summary, roles) => {
  const follower = summary.agents[roles.follower], dropper = summary.agents[roles.dropper];
  const items = [capabilityBound(summary),
    hard("object_injected", summary.events.physics_object_spawned === 1, summary.events.physics_object_spawned ?? 0, "one physics_object_spawned"),
    quo("follower_stops_at_object", follower.v_min_mps <= 0.01 && follower.wait_reasons.includes("road_object") && summary.contacts.length === 0,
      `v_min ${follower.v_min_mps}, wait ${follower.wait_reasons.join(",") || "none"}, contacts ${summary.contacts.length}`, "stops, wait_reason road_object, no contact (probe debris-main)"),
    quo("follower_peak_decel_near_cap", between(follower.peak_decel_mps2, 3.5, 4.0 + EPS), follower.peak_decel_mps2, "3.5-4.0 m/s2 (probe 3.945, capability-limited)"),
    quo("dropper_unaffected", dropper.peak_decel_mps2 <= EPS, dropper.peak_decel_mps2, "no braking"),
    quo("no_model_onset_event", summary.model_onset_events.length === 0, summary.model_onset_events.length, 0),
    record("no_bypass", summary.events.lane_change_start ?? 0, "OFF: no lane-change zone, so no bypass (K5)"),
  ];
  if (roles.other) items.push(quo("other_lane_unaffected", summary.agents[roles.other].peak_decel_mps2 <= EPS, summary.agents[roles.other].peak_decel_mps2, "no braking"));
  return items;
};

const impact = (summary, roles, expected) => {
  const struck = summary.agents[roles.struck], striker = summary.agents[roles.striker];
  const ego = summary.agents.ego;
  const inContact = summary.contacts.find(contact => contact.agent_ids.includes(roles.struck) && contact.agent_ids.includes(roles.striker));
  return [
    hard("contact_at_probe_tick", summary.first_contact_tick === expected.first_contact_tick, summary.first_contact_tick, `${expected.first_contact_tick} (probe)`),
    hard("contact_between_struck_and_striker", Boolean(inContact), inContact ?? null, `${roles.struck} and ${roles.striker}`),
    quo("struck_car_taken_into_physics", struck.physics_states.includes("moving") || struck.physics_states.length > 0, struck.physics_states, "the struck car goes to internal physics"),
    quo("no_model_onset_event_before_impact", summary.model_onset_events.every(event => event.tick >= expected.first_contact_tick), summary.model_onset_events, "none before the impact tick"),
    record("striker_physics", striker.physics_states, "scripted body: its poses override the core"),
    record("contacts_in_run", summary.contacts.length, "the core emits one contact per tick while bodies stay in contact"),
    record("capability_bound_traffic_cars", capabilityBound(summary).ok, "traffic cars keep their braking capability before the impact"),
  ];
};

const egoOutcome = (ctx, expected) => quo("episode_end_reason", ctx.endReason === expected, ctx.endReason, expected);

// Crash cells whose contact involves the ego (E5, R5, N5, P5): contact at the probe tick, ego into physics, episode ends there.
function egoCrash(partner, probeTick, extra = () => []) {
  return (summary, roles, ctx) => {
    const contact = summary.contacts.find(item => item.agent_ids.includes("ego") && item.agent_ids.includes(roles[partner]));
    const ego = summary.agents.ego;
    return [
      hard("contact_at_probe_tick", summary.first_contact_tick === probeTick, summary.first_contact_tick, `${probeTick} (Task 2 probe)`),
      hard("contact_ego_and_partner", Boolean(contact), contact ?? null, `ego with ${roles[partner]}`),
      quo("ego_taken_into_physics", ego.physics_states.length > 0, ego.physics_states, "the core hands the ego to internal physics at the contact"),
      egoOutcome(ctx, "ego_collision"),
      capabilityBound(summary),
      ...extra(summary, roles, ctx),
      record("contact_relative_speed_mps", contact?.relative_speed_mps ?? null),
    ];
  };
}

const overrunLabelled = (tick, other) => (summary) => {
  const rows = summary.model_onset_events;
  return [quo("status_quo_onset_label", rows.length === 1 && rows[0].tick === tick && rows[0].other_id === other, rows,
    `one stalled_vehicle_overrun with onset "model" at tick ${tick} against ${other}`,
    "OFF: the core labels the injected impact a model-onset overrun (counts_as_collision); in Task 9c this must be exogenous. Needed in Task 7: scripted bodies and pedestrians are exogenous parties")];
};

function unaffected(id, speed) {
  return (summary) => [quo(`${id}_unaffected`, summary.agents[id].peak_decel_mps2 <= EPS && near(summary.agents[id].v_min_mps, speed, 0.01),
    `peak ${summary.agents[id].peak_decel_mps2}, v_min ${summary.agents[id].v_min_mps}`, `no braking, ${speed} m/s`),
  quo("ego_no_contact", !touched(summary, "ego"), summary.contacts.filter(contact => contact.agent_ids.includes("ego")).length, 0)];
}

function bystander(probeTick, egoSpeed) {
  return (summary, roles) => [
    hard("contact_at_probe_tick", summary.first_contact_tick === probeTick, summary.first_contact_tick, `${probeTick} (Task 2 probe)`),
    hard("contact_between_struck_and_striker", summary.contacts.some(item => item.agent_ids.includes(roles.struck) && item.agent_ids.includes(roles.striker)), null, `${roles.struck} and ${roles.striker}`),
    quo("struck_car_taken_into_physics", summary.agents[roles.struck].physics_states.length > 0, summary.agents[roles.struck].physics_states, "the struck car goes to internal physics"),
    capabilityBound(summary),
    quo("no_model_onset_event", summary.model_onset_events.length === 0, summary.model_onset_events.length, 0),
    ...unaffected("ego", egoSpeed)(summary),
    record("ego_min_gap_to_body_m", summary.pairs["ego<-body"]?.min_gap_m ?? null, "the scripted body keeps its pose stream after the impact (ignores the contact), the struck car is pushed ahead at about 19 m/s"),
  ];
}

function pedestrianCell(avoid) {
  return (summary, roles, ctx) => {
    const ego = summary.agents.ego;
    const contact = summary.contacts.find(item => item.agent_ids.includes("ego") && item.agent_ids.includes("ped"));
    const common = [capabilityBound(summary),
      hard("pedestrian_injected", (summary.events.pedestrian_physics_motion ?? 0) > 0, summary.events.pedestrian_physics_motion ?? 0, "external pedestrian poses reach the core"),
      quo("ego_first_brake_tick", ego.first_brake_tick === (avoid ? 152 : 161), ego.first_brake_tick, avoid ? "152 (probe)" : "161 (probe, hit run)")];
    if (avoid) {
      return [...common,
        quo("car_yields_without_contact", ego.peak_decel_mps2 !== null && near(ego.peak_decel_mps2, 3.931, 0.05) && near(ego.v_min_mps, 2.343, 0.05) && !contact, `peak ${ego.peak_decel_mps2}, v_min ${ego.v_min_mps}, contact ${Boolean(contact)}`,
          "peak 3.93 m/s2 (capability-limited), v_min 2.34 m/s, no contact (probe pedestrian-ext-avoid)"),
        quo("no_model_onset_event", summary.model_onset_events.length === 0, summary.model_onset_events.length, 0),
        egoOutcome(ctx, "time_limit")];
    }
    return [...common,
      hard("contact_at_probe_tick", summary.first_contact_tick === 171, summary.first_contact_tick, "171 (Task 2 probe)"),
      hard("contact_ego_and_pedestrian", Boolean(contact), contact ?? null, "ego with ped"),
      quo("ego_hits_at_speed", contact && near(contact.relative_speed_mps, 7.54, 0.1), contact?.relative_speed_mps ?? null, "about 7.5 m/s (the car braked at 4.0 from 12 m/s)"),
      quo("severity_minor", contact?.severity === "minor", contact?.severity ?? null, "minor"),
      ...overrunLabelled(169, "ped")(summary),
      egoOutcome(ctx, "ego_collision")];
  };
}

function cutOut(summary, roles) {
  const lead = summary.agents[roles.leaving], ego = summary.agents[roles.follower];
  return [capabilityBound(summary),
    quo("lead_changes_lane_on_its_own", summary.events.lane_change_start === 1 && summary.events.lane_change_end === 1 && lead.y_max_m >= 3.4, `lane_change_start ${summary.events.lane_change_start ?? 0}, y max ${lead.y_max_m}`,
      "one lane change into the adjacent lane through the bypass zone, with no request sent (Task 2 probe cut-out-policy)"),
    quo("ego_stops_before_obstruction", ego.v_min_mps <= 0.01 && summary.contacts.length === 0 && ego.x_end_m < 300, `v_min ${ego.v_min_mps}, x end ${ego.x_end_m}, contacts ${summary.contacts.length}`,
      "stops at the roadside obstruction (x 300 m), no contact"),
    quo("ego_peak_decel_near_cap", between(ego.peak_decel_mps2, 3.5, 4.0 + EPS), ego.peak_decel_mps2, "3.5-4.0 m/s2 (probe 3.945)"),
    quo("ego_brakes_late", ego.first_brake_tick >= 130, ego.first_brake_tick, "about tick 135 (probe): the ego sees the revealed stop only after the lead has left"),
    quo("no_model_onset_event", summary.model_onset_events.length === 0, summary.model_onset_events.length, 0),
  ];
}

export const CELL_CHECKS = {
  E3: braking("braker"), L3: braking("braker"), S3: braking("braker"),
  E4: stall, L4: stall, S4: stall, R4: stall,
  E6: debris, L6: debris, S6: debris,
  E5: egoCrash("struck", 112, (summary, roles) => [
    quo("ego_commanded_not_stopped", summary.contacts[0]?.relative_speed_mps > 20, summary.contacts[0]?.relative_speed_mps ?? null, "contact above 20 m/s: the core does not stop a car commanded to 25 m/s toward a stopped car (probe)"),
    quo("struck_car_in_physics", summary.agents.stopped.physics_states.length > 0, summary.agents.stopped.physics_states, "moving"),
    quo("no_model_onset_event", summary.model_onset_events.length === 0, summary.model_onset_events.length, 0)]),
  R5: egoCrash("striker", 53, (summary, roles) => [
    quo("no_model_onset_event", summary.model_onset_events.length === 0, summary.model_onset_events.length, 0)]),
  N5: egoCrash("striker", 104, (summary, roles) => overrunLabelled(104, "body")(summary)),
  P5: pedestrianCell(false), P7: pedestrianCell(true),
  L5: bystander(53, 20), S5: bystander(53, 15),
  L1: cutOut,
};

// --- Task 9b: the seven "B" cells (cut-in and nudge) ---------------------------------------------------------------------------
// Six cells (E1, E2, L2, S1, S2, R2) inject with the lateral command (C++ `lateral_targets`) with only closed_loop.interaction.lateral on:
// group "LATERAL". N2 is a scripted oncoming body (a traffic car cannot be driven against its lane) with the switch absent: group "OFF".
// hard       : the command reached the core and the body reached the commanded offset without overshoot; the lateral speed and the heading
//              stay under the steering limit of native/core/world/interaction.cpp (the heading target is atan2(min(cap, 1.1 * error), v) with
//              cap = min(1.5 or 1.0, ratio * v), so lateral speed <= 1.5 m/s); no contact; traffic cars keep their braking capability.
// status_quo : what the neighbours do with lateral-only (they see the swept body through the existing lateral-bounds occupancy):
//              a car in the other lane reacts if and only if the body edge crosses the lane line (the probe `intrusion` finding, kept), at
//              the capability, a few ticks before the edge crosses; a car in the nudger's lane does not react to the nudge. Task 9c replaces
//              these with the ON expectations (reaction delay, R1/R2 intrusion thresholds); they are not loosened.
// record     : measured and reported.
export const LATERAL_RATE_LIMIT_MPS = 1.5;
const LANE_W = 3.5, HALF_LANE = LANE_W / 2;
const laneOf = y => Math.round(y / LANE_W);
const EDGE_LEAD_TICKS = 4;

function poseTrace(frames, id) {
  const rows = [];
  for (const frame of frames) {
    const row = agentRow(frame, id);
    if (row) rows.push({ tick: frame.observation.tick, x: row.position_m[0], y: row.position_m[1], yaw: row.yaw_rad, width: row.width_m, length: row.length_m,
      lateral_offset: row.lateral_offset_m ?? null, speed: Math.hypot(...row.velocity_mps), physics: row.physics_state ?? null });
  }
  return rows;
}

// The nudger's pose against the lane centre it started on, and its swept relation to every other watched car.
export function lateralMeasure(frames, roles, params) {
  const nudger = poseTrace(frames, roles.nudger);
  const y0 = nudger[0].y;
  const rel = nudger.map(row => row.y - y0);
  let peak = 0, peakRate = 0, peakYaw = 0, reportedGap = 0;
  nudger.forEach((row, index) => {
    peak = Math.max(peak, Math.abs(rel[index]));
    peakYaw = Math.max(peakYaw, Math.abs(row.yaw));
    if (row.lateral_offset !== null) reportedGap = Math.max(reportedGap, Math.abs(row.lateral_offset - rel[index]));
    if (index > 0 && row.tick === nudger[index - 1].tick + 1) peakRate = Math.max(peakRate, Math.abs(rel[index] - rel[index - 1]) / DT_S);
  });
  const command = [];
  const limited = [];
  for (const frame of frames) {
    const applied = frame.applied_actions?.[roles.nudger];
    if (applied?.requested_lateral_offset_m !== undefined) {
      command.push({ tick: frame.observation.tick, requested: applied.requested_lateral_offset_m, reported: applied.lateral_offset_m });
      if (applied.lateral_rate_limited) limited.push(frame.observation.tick);
    }
  }
  const observers = {};
  for (const name of ["observer_a", "observer_b"]) {
    const id = roles[name];
    if (!id) continue;
    const trace = poseTrace(frames, id);
    const otherLane = laneOf(trace[0].y) !== laneOf(y0);
    // First tick the nudger's body edge is across the lane line toward this car (centre distance minus half the width under half a lane),
    // when the car starts in the other lane.
    let edge = null, minGap = Infinity, minTtc = Infinity;
    const at = new Map(nudger.map((row, index) => [row.tick, index]));
    for (const row of trace) {
      const j = at.get(row.tick);
      if (j === undefined) continue;
      const dy = Math.abs(nudger[j].y - row.y);
      if (otherLane && edge === null && dy - nudger[j].width / 2 < HALF_LANE && dy > 0.1 && Math.abs(rel[j]) > 0.05) edge = row.tick;
      const ahead = nudger[j].x > row.x, overlapped = dy < nudger[j].width;
      if (ahead && overlapped && row.tick >= (params?.cut_tick ?? 0)) {
        const gap = nudger[j].x - row.x - (nudger[j].length + row.length) / 2;
        minGap = Math.min(minGap, gap);
        const closing = row.speed - nudger[j].speed;
        if (closing > 0.01 && gap > 0) minTtc = Math.min(minTtc, gap / closing);
      }
    }
    observers[id] = { other_lane: otherLane, edge_cross_tick: edge, min_overlapped_gap_m: Number.isFinite(minGap) ? r(minGap) : null,
      min_overlapped_ttc_s: Number.isFinite(minTtc) ? r(minTtc) : null };
  }
  return { y0_m: r(y0), peak_offset_m: r(peak), final_offset_m: r(rel.at(-1)), peak_rate_mps: r(peakRate), peak_yaw_rad: r(peakYaw),
    reported_offset_gap_m: r(reportedGap), command_rows: command.length, command_first_tick: command[0]?.tick ?? null, command_last_tick: command.at(-1)?.tick ?? null,
    command_requested: [...new Set(command.map(row => row.requested))], rate_limited_ticks: limited.length, rate_limited_first_tick: limited[0] ?? null,
    rate_limited_last_tick: limited.at(-1) ?? null, nudger_physics: [...new Set(nudger.map(row => row.physics).filter(Boolean))], observers };
}

// Cells: nudge or cut-in. `kind` selects the status-quo expectation; the offsets and gaps come from the build's params.
function lateralCell(kind) {
  return (summary, roles, ctx) => {
    const m = lateralMeasure(ctx.frames, roles, ctx.params);
    const out = [capabilityBound(summary)];
    const scripted = roles.nudger === "body";
    const target = kind === "cut" ? Math.abs(ctx.params.target_offset_m) : ctx.params.offset_m;
    const nudgerSummary = summary.agents[roles.nudger];
    out.push(hard("no_contact", summary.contacts.length === 0, summary.contacts.length, "0 (model collisions, D13 (b))"));
    if (!scripted) {
      out.push(hard("lateral_command_reached_core", m.command_rows > 0 && m.command_requested.every(value => Math.abs(Math.abs(value) - target) < 1e-9),
        { rows: m.command_rows, requested: m.command_requested }, `applied_actions.requested_lateral_offset_m = ±${target} on every command tick`));
      out.push(hard("reported_offset_matches_pose", m.reported_offset_gap_m <= 0.02, m.reported_offset_gap_m, "lateral_offset_m within 0.02 m of the pose's offset from the lane centre"));
      out.push(hard("lateral_speed_within_steering_limit", m.peak_rate_mps <= LATERAL_RATE_LIMIT_MPS + 0.05, m.peak_rate_mps, `<= ${LATERAL_RATE_LIMIT_MPS} m/s (interaction.cpp heading cap)`));
      const speed = nudgerSummary.v_end_mps;
      out.push(hard("heading_within_steering_limit", m.peak_yaw_rad <= Math.atan2(LATERAL_RATE_LIMIT_MPS, speed) + 0.01, m.peak_yaw_rad, `<= atan2(${LATERAL_RATE_LIMIT_MPS}, ${speed}) rad`));
    }
    out.push(hard("offset_reached_no_overshoot", m.peak_offset_m >= target - 0.02 && m.peak_offset_m <= target + 0.05, m.peak_offset_m, `${target} m (-0.02, +0.05)`));
    if (kind === "nudge") out.push(hard("returns_to_lane_centre", Math.abs(m.final_offset_m) <= 0.05, m.final_offset_m, "0 within 0.05 m after the command stops"));
    else out.push(hard("holds_target_lane", Math.abs(Math.abs(m.final_offset_m) - target) <= 0.05, m.final_offset_m, `${target} m at the end of the run`));
    if (!scripted) out.push(quo("steering_rate_limited_at_unit_speed", m.peak_rate_mps >= Math.min(target, 1) * 0.85 && m.peak_rate_mps <= 1.02, m.peak_rate_mps,
      "peak lateral speed 0.9 m/s for a 1.0 m nudge, 1.0 m/s for the 3.5 m cut (the core's 1.0 m/s lateral cap; rate_limited true while the demand exceeds it)"));
    // Neighbours: reaction iff the edge crosses the lane line (other lane); none in the nudger's own lane.
    for (const [id, o] of Object.entries(m.observers)) {
      const a = summary.agents[id];
      if (kind === "cut" && id !== roles.observer_a) {
        out.push(quo(`${id}_no_reaction`, a.peak_decel_mps2 <= 0.6, a.peak_decel_mps2, "the car behind the follower does not react to the cutter (ordinary following only, <= 0.6 m/s2)"));
      } else if (kind === "cut") {
        out.push(quo(`${id}_brakes_at_capability`, a.peak_decel_mps2 >= CAR_BRAKING_CAPABILITY_MPS2 - 0.05 && a.first_brake_tick !== null, `peak ${a.peak_decel_mps2}, first brake ${a.first_brake_tick}`,
          "the target-lane car brakes at the 4.0 m/s2 capability once the cutter's edge crosses the line, with no explicit reaction delay"));
        out.push(quo(`${id}_first_brake_near_edge_crossing`, o.edge_cross_tick !== null && a.first_brake_tick !== null && a.first_brake_tick >= o.edge_cross_tick - EDGE_LEAD_TICKS && a.first_brake_tick <= o.edge_cross_tick + 2,
          { first_brake: a.first_brake_tick, edge_cross: o.edge_cross_tick }, `first brake within [edge crossing - ${EDGE_LEAD_TICKS}, +2] ticks`));
        out.push(record(`${id}_min_overlapped_gap_m`, o.min_overlapped_gap_m, "bumper gap while the cutter overlaps the car's lane"));
        out.push(record(`${id}_min_overlapped_ttc_s`, o.min_overlapped_ttc_s));
      } else if (roles.reacts?.includes(id)) {
        const crossed = target >= HALF_LANE - ctx.halfWidth;
        if (crossed) {
          out.push(quo(`${id}_reacts_at_edge_crossing`, o.edge_cross_tick !== null && a.peak_decel_mps2 >= 2.5 && a.first_brake_tick !== null &&
            a.first_brake_tick >= o.edge_cross_tick - EDGE_LEAD_TICKS && a.first_brake_tick <= o.edge_cross_tick + 2,
          { peak: a.peak_decel_mps2, first_brake: a.first_brake_tick, edge_cross: o.edge_cross_tick }, `brakes (>= 2.5 m/s2) within [edge crossing - ${EDGE_LEAD_TICKS}, +2] ticks (probe intrusion-1/1.4: whole-lane block from the crossing)`));
        } else {
          out.push(quo(`${id}_no_reaction_below_crossing`, o.edge_cross_tick === null && a.peak_decel_mps2 <= 0.05, { peak: a.peak_decel_mps2, edge_cross: o.edge_cross_tick },
            "no braking: the body edge stays inside its own lane (probe intrusion-0.3/0.5)"));
        }
      } else if (roles.quiet?.includes(id)) {
        out.push(quo(`${id}_no_reaction_to_the_nudge`, a.peak_decel_mps2 <= 0.5, a.peak_decel_mps2,
          "a car that is not beside the nudger (same lane behind it, or 45 m behind the neighbour) does not react to the nudge (ordinary following only, <= 0.5 m/s2)"));
      } else out.push(record(`${id}_reaction`, { peak: a.peak_decel_mps2, first_brake: a.first_brake_tick, edge_cross: o.edge_cross_tick }, "second-order: reacts to the neighbour that reacts, not read as a reaction to the nudge"));
    }
    if (!scripted) out.push(quo("no_model_onset_event", summary.model_onset_events.length === 0, summary.model_onset_events.length, 0));
    if (scripted) {
      out.push(hard("scripted_body_physics", m.nudger_physics.includes("moving"), m.nudger_physics, "the oncoming body is a scripted physics.moving pose stream"));
      const labelled = summary.model_onset_events.filter(event => event.type === "stalled_vehicle_overrun");
      if (target >= HALF_LANE - ctx.halfWidth) {
        out.push(quo("status_quo_overrun_labelled_model", labelled.length === 2 && labelled.every(event => event.other_id === "body"), labelled,
          "OFF: the passing intruding body is a disabled-vehicle leader; ego and the car behind each get one stalled_vehicle_overrun with onset \"model\", counts_as_collision (Task 9c must label scripted bodies exogenous and use the intrusion rules)"));
      } else out.push(quo("no_overrun_below_crossing", labelled.length === 0, labelled.length, 0));
    }
    out.push(record("lateral_measure", m, "pose of the nudger and its swept relation to the neighbours"));
    return out;
  };
}

Object.assign(CELL_CHECKS, { E1: lateralCell("cut"), S1: lateralCell("cut"), E2: lateralCell("nudge"), L2: lateralCell("nudge"), S2: lateralCell("nudge"),
  R2: lateralCell("nudge"), N2: lateralCell("nudge") });
export const LATERAL_CELLS = Object.freeze(["E1", "E2", "L2", "S1", "S2", "R2"]);
export const CELL_ORDER = Object.freeze(["E1", "E2", "E3", "E4", "E5", "E6", "L1", "L2", "L3", "L4", "L5", "L6", "S1", "S2", "S3", "S4", "S5", "S6", "R2", "R4", "R5", "N2", "N5", "P5", "P7"]);

// evaluateCell(cell, frames, { roles, endReason }) -> { cell, group: "OFF", ok, summary, assertions }. `ok` is the conjunction of the hard and
// status_quo assertions (record assertions never fail).
export function evaluateCell(cell, frames, { roles, endReason = null, params = null } = {}) {
  const check = CELL_CHECKS[cell];
  if (!check) throw new Error(`no check for cell ${cell}`);
  const summary = summarise(frames, roles);
  const halfWidth = frames[0]?.observation.agents[0]?.width_m / 2 || 0.89;
  const assertions = check(summary, roles, { endReason, frames, params, halfWidth });
  const failed = assertions.filter(item => item.ok === false);
  return { cell, group: LATERAL_CELLS.includes(cell) ? "LATERAL" : "OFF", checks_version: CHECKS_VERSION, ok: failed.length === 0, failed: failed.map(item => item.name), summary, assertions };
}
