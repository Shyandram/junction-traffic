// G32 v0.3 Task 9c: per-cell checks of the 18 "A" matrix cells, ON group (closed_loop.interaction enabled: reaction, jerk, intrusion,
// sidestep; build `interaction: "on"`, port/suite/v1/matrix.mjs). Pure functions over the protocol-1 frames of one episode, as the OFF
// checks (research/g32/v1-checks.mjs, which stay as they are: the OFF group keeps its status-quo expectations, this is a separate group).
//
// Only quantities with a written basis are asserted (plan section 5, Task 9 "反應檢查的寫法"); everything else is recorded.
//   hard   : a bound or identity with a written source. All of them hold for every seed.
//     - decel_within_capability   : no car brakes harder than its capability (profile.h car 4.0 m/s2; the scripted braking car of E3, L3,
//                                   S3 carries the 6.0 m/s2 override, friction cap kept)  [G27 D12 (c), D14 (b), U8]
//     - jerk_within_trait         : the brake-force rise per second never exceeds the car's sampled jerk trait; scripted (commanded)
//                                   cars are exempt, their command is the event  [G27 D15, G32 R4 (a), U2]
//     - model_collisions_zero     : no contact or collision-counting event has onset "model"  [G27 D13 (b)]
//     - reaction delay            : the observer perceives the hazard `ceil(reaction_time / dt)` ticks after it starts, with the
//                                   reaction time of its own sampled trait, when the hazard is in view at the onset; otherwise not
//                                   earlier than that  [G27 D54 (b), G32 R3 (c)]
//     - no_false_intrusion        : no `interaction_intrusion` event: nothing in an A cell moves inward over the R2 threshold  [R1, R2]
//     - fixture items             : the injected failure, object, pedestrian poses or contact happened (the cell tests what it says)
//   record : measured, reported, never failing (peak decel, jerk, gaps, TTC, first brake ticks, sidesteps, ...).
// The Task 9b B cells (E1, S1 cut-in; E2, L2, S2, R2, N2 nudge) add K3 (R1 prediction, R2 threshold): the observer's detection is the
// `interaction_intrusion` event, and the reaction delay runs from it to `interaction_perceived`. Hard: a nudge of 0.3 m or less gives no
// detection and no reaction; a nudge of 1.0 m or more, and every cut-in, is detected, before the body edge crosses the lane line; the
// lateral command reached the core and the pose followed it (the 9b hard items). The 0.5 m nudge sits between the thresholds: recorded.
// The OFF status-quo items of the B cells (brake at the capability as soon as the edge crosses, model-labelled overruns) are replaced here.
// The reaction time and jerk of a car are the sampled traits of the core (nativeCore.sampleReactionTraits(seed, id), the same SHA-256
// draw the world uses); the check refuses a build whose interaction params change a trait distribution, because it could not know
// the sampled values then. Nothing here is fitted.
import { nativeCore } from "../../physics/native-core.js";
import { firstBrakeOnset, minTtc, traceFromFrames } from "./measure.mjs";
import { LATERAL_RATE_LIMIT_MPS, lateralMeasure, summarise } from "./v1-checks.mjs";

export const ON_CHECKS_VERSION = "v1-checks-on-0.2.0";
export const DT_S = 0.1;
export const CAR_BRAKING_CAPABILITY_MPS2 = 4.0;
export const HARD_BRAKE_ASKED_MPS2 = 6.0;
const EPS = 1e-6;
// The observed speed is the path speed (hypot of the velocity): the x component alone reads a steering car (a K4 sidestep braking at capability) above its capability.
// A steering car braking at capability reads up to ~0.012 m/s2 above it (centre-point speed of a rear-axle car whose curvature grows: N2 sidestep, 4.011 observed against 4.000 applied).
const OBSERVED_TOL = 2e-2;
const BELOW_THRESHOLD_M = 0.3, DETECT_AT_M = 1.0; // nudge offsets of the plan's E2 set: 0.3 (below), 0.5 (between), 1.0 (above)
const TRAIT_PARAMS_ALLOWED = new Set(["seed", "max_decel_override_mps2"]);
const r = x => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 1000) / 1000 : x);

const assertion = (kind, name, ok, observed, expected, note = null) => ({ name, kind, ok, observed, expected, ...(note && { note }) });
const hard = (name, ok, observed, expected, note) => assertion("hard", name, ok, observed, expected, note);
const record = (name, observed, note) => assertion("record", name, null, observed, null, note);

// --- per-agent series from the frames -------------------------------------------------------------------------------------------
// One row per tick the agent has an applied action: the applied acceleration, whether the car was commanded (the core echoes
// `requested_acceleration_mps2` for a scripted acceleration), whether it is in a physics state (after an impact the core is not
// deciding its brake), and its speed. Rows of a car in a physics state are left out of every bound: an impact is not a braking decision.
function series(frames) {
  const byId = new Map();
  for (const frame of frames) {
    const tick = frame.observation.tick;
    const observed = new Map(frame.observation.agents.map(agent => [agent.id, agent]));
    for (const [id, row] of Object.entries(frame.applied_actions ?? {})) {
      if (!byId.has(id)) byId.set(id, { id, rows: [], commanded: false, scalar: false });
      const agent = byId.get(id);
      const seen = observed.get(id);
      const physics = Boolean(seen?.physics_state);
      if (row.requested_acceleration_mps2 !== undefined && row.requested_acceleration_mps2 !== null) agent.commanded = true;
      if (row.longitudinal_path === "scalar") agent.scalar = true;
      agent.rows.push({ tick, accel: row.acceleration_mps2 ?? 0, speed: seen ? Math.hypot(seen.velocity_mps[0], seen.velocity_mps[1]) : null, physics });
    }
  }
  return byId;
}

function peakDecelApplied(agent) {
  let peak = 0;
  for (const row of agent.rows) if (!row.physics) peak = Math.max(peak, -row.accel);
  return peak;
}

// Largest rise of the brake magnitude per second between consecutive control ticks of a car the core is deciding for.
function peakBrakeJerk(agent) {
  let peak = 0, previous = null;
  for (const row of agent.rows) {
    if (row.physics) { previous = null; continue; }
    const brake = Math.max(0, -row.accel);
    if (previous && row.tick === previous.tick + 1) peak = Math.max(peak, (brake - previous.brake) / DT_S);
    previous = { tick: row.tick, brake };
  }
  return peak;
}

// Peak deceleration seen in the observed speed (a second look at the applied one), for control rows only.
function peakDecelObserved(agent) {
  let peak = 0, previous = null;
  for (const row of agent.rows) {
    if (row.physics || row.speed === null) { previous = null; continue; }
    if (previous && row.tick === previous.tick + 1) peak = Math.max(peak, (previous.speed - row.speed) / DT_S);
    previous = { tick: row.tick, speed: row.speed };
  }
  return peak;
}

// --- traits -------------------------------------------------------------------------------------------------------------------------
function traitsOf(block, ids) {
  if (!block) throw new Error("ON checks need the build's interaction block (build.interactionBlock)");
  if (!nativeCore?.sampleReactionTraits) throw new Error("ON checks need the native addon (JUNCTION_NATIVE_CORE) for sampleReactionTraits");
  const extra = Object.keys(block.params ?? {}).filter(key => !TRAIT_PARAMS_ALLOWED.has(key));
  if (extra.length) throw new Error(`ON checks assume the default trait distributions; params ${extra.join(", ")} change them`);
  const seed = block.params?.seed ?? 0;
  return Object.fromEntries(ids.map(id => {
    // v0.9 T2 (batch 3): the core draws the traits with the g27-engine-streams-v1 keys unless closed_loop.stream_keys is "pre-g27"; a core without
    // sampleReactionTraitsEngine predates that change and draws with the legacy keys.
    const traits = (nativeCore.sampleReactionTraitsEngine ?? nativeCore.sampleReactionTraits)(seed, id);
    return [id, { reaction_time_s: traits.reactionTimeS, brake_jerk_mps3: traits.brakeJerkMps3 }];
  }));
}

// --- events -----------------------------------------------------------------------------------------------------------------------------
function eventsOf(frames) {
  const rows = [];
  for (const frame of frames) for (const event of frame.events ?? []) rows.push({ tick: frame.observation.tick, ...event });
  return rows;
}
const firstTick = (events, type) => events.find(event => event.type === type)?.tick ?? null;

// Collisions the model is responsible for (D13 (b)): a contact, or an event that counts as a collision, whose onset is not exogenous.
// A contact event with no onset field is counted as model: the ON group always labels contacts, so an unlabelled one is a defect.
export function modelCollisions(events) {
  const pairs = new Set(), counted = [];
  for (const event of events) {
    const contact = event.type === "contact";
    if (!contact && !event.counts_as_collision) continue;
    if (event.onset === "exogenous") continue;
    const key = contact ? `contact:${[...(event.agent_ids ?? [])].sort().join("+")}` : `${event.type}:${event.agent_id}:${event.other_id ?? ""}`;
    if (pairs.has(key)) continue;
    pairs.add(key);
    counted.push({ tick: event.tick, type: event.type, onset: event.onset ?? null, agents: event.agent_ids ?? [event.agent_id, event.other_id].filter(Boolean) });
  }
  return counted;
}

// --- cell table ---------------------------------------------------------------------------------------------------------------------------
// stimulus: { source (role or literal id), observers: [role], onset_tick | onset_event, in_view: true when the hazard is in view at the
// onset, so the delay is an identity; false when it only has to be no shorter than the trait }. `scripted`: roles whose acceleration is
// commanded by the cell. `six`: the role that carries the 6.0 m/s2 override. `fixture`: hard checks that the cell did what it says.
// A B cell (Task 9b) adds a row here and, if it needs one, a check in `CELL_EXTRAS`.
const failureFixture = (summary, events, roles) => [
  hard("failure_injected", summary.events.vehicle_failure === 1 && summary.events.vehicle_failure_stop === 1,
    { vehicle_failure: summary.events.vehicle_failure ?? 0, stop: summary.events.vehicle_failure_stop ?? 0 }, "one vehicle_failure and one vehicle_failure_stop"),
];
const objectFixture = summary => [hard("object_injected", summary.events.physics_object_spawned === 1, summary.events.physics_object_spawned ?? 0, "one physics_object_spawned")];
const contactFixture = (a, b) => (summary, events, roles) => {
  const contact = summary.contacts.find(item => item.agent_ids.includes(roles[a]) && item.agent_ids.includes(roles[b]));
  return [hard(`contact_${a}_${b}`, Boolean(contact), contact ? { tick: contact.tick, kind: contact.kind, relative_speed_mps: contact.relative_speed_mps } : null, `a contact between ${roles[a]} and ${roles[b]}`,
    "the tick moves with the sampled reaction of the cars involved; the OFF tick is in v1-checks.mjs")];
};

// The lateral hard items of the 9b cells (the command and the pose); the OFF status-quo items about neighbour braking are not carried over.
function lateralFixture(kind, roles, params, summary, m) {
  const out = [];
  const scripted = roles.nudger === "body";
  const target = kind === "cut" ? Math.abs(params.target_offset_m) : params.offset_m;
  if (!scripted) {
    out.push(hard("lateral_command_reached_core", m.command_rows > 0 && m.command_requested.every(value => Math.abs(Math.abs(value) - target) < 1e-9), { rows: m.command_rows, requested: m.command_requested },
      `applied_actions.requested_lateral_offset_m = +-${target} on every command tick`));
    out.push(hard("reported_offset_matches_pose", m.reported_offset_gap_m <= 0.02, m.reported_offset_gap_m, "lateral_offset_m within 0.02 m of the pose's offset from the lane centre"));
    out.push(hard("lateral_speed_within_steering_limit", m.peak_rate_mps <= LATERAL_RATE_LIMIT_MPS + 0.05, m.peak_rate_mps, `<= ${LATERAL_RATE_LIMIT_MPS} m/s (interaction.cpp heading cap)`));
    const speed = summary.agents[roles.nudger].v_end_mps;
    out.push(hard("heading_within_steering_limit", m.peak_yaw_rad <= Math.atan2(LATERAL_RATE_LIMIT_MPS, speed) + 0.01, m.peak_yaw_rad, `<= atan2(${LATERAL_RATE_LIMIT_MPS}, ${speed}) rad`));
  } else out.push(hard("scripted_body_physics", m.nudger_physics.includes("moving"), m.nudger_physics, "the oncoming body is a scripted physics.moving pose stream"));
  out.push(hard("offset_reached_no_overshoot", m.peak_offset_m >= target - 0.02 && m.peak_offset_m <= target + 0.05, m.peak_offset_m, `${target} m (-0.02, +0.05)`));
  if (kind === "nudge") out.push(hard("returns_to_lane_centre", Math.abs(m.final_offset_m) <= 0.05, m.final_offset_m, "0 within 0.05 m after the command stops"));
  else out.push(hard("holds_target_lane", Math.abs(Math.abs(m.final_offset_m) - target) <= 0.05, m.final_offset_m, `${target} m at the end of the run`));
  return out;
}

const nudge = (observers, { in_view = true, brake = true } = {}) => ({ k3: "nudge", fixture: () => [], stimulus: { source: "nudger", observers, onset: "intrusion", in_view, brake_starts_at_delay: brake } });
const cut = { k3: "cut", fixture: () => [], stimulus: { source: "nudger", observers: ["observer_a"], onset: "intrusion", in_view: true, brake_starts_at_delay: true } };

export const CELL_ON = Object.freeze({
  // Task 9b B cells. The delay runs from the observer's `interaction_intrusion` to its `interaction_perceived`; the core reports no first-seen
  // tick, and in some seeds the perception starts later than the detection (E2, L2, R2: 7 ticks instead of 5), so it is a lower bound.
  E1: cut, S1: cut,
  E2: nudge(["reacts"]), L2: nudge(["reacts"]), S2: nudge(["reacts"]), R2: nudge(["reacts"]),
  N2: nudge(["reacts"], { brake: false }),
  E3: { stimulus: { source: "braker", observers: ["follower"], onset_tick: 80, in_view: true, brake_starts_at_delay: true }, scripted: ["braker"], six: "braker", fixture: () => [] },
  L3: { stimulus: { source: "braker", observers: ["follower"], onset_tick: 80, in_view: true, brake_starts_at_delay: true }, scripted: ["braker"], six: "braker", fixture: () => [] },
  S3: { stimulus: { source: "braker", observers: ["follower"], onset_tick: 80, in_view: true, brake_starts_at_delay: true }, scripted: ["braker"], six: "braker", fixture: () => [] },
  E4: { stimulus: { source: "failing", observers: ["follower"], onset_tick: 80, in_view: true }, fixture: failureFixture },
  L4: { stimulus: { source: "failing", observers: ["follower"], onset_tick: 80, in_view: true }, fixture: failureFixture },
  S4: { stimulus: { source: "failing", observers: ["follower"], onset_tick: 80, in_view: true }, fixture: failureFixture },
  R4: { stimulus: { source: "failing", observers: ["follower"], onset_tick: 80, in_view: true }, fixture: failureFixture },
  E6: { stimulus: { source: "crate", observers: ["follower"], onset_event: "physics_object_spawned", in_view: false }, fixture: objectFixture },
  L6: { stimulus: { source: "crate", observers: ["follower"], onset_event: "physics_object_spawned", in_view: false }, fixture: objectFixture },
  S6: { stimulus: { source: "crate", observers: ["follower"], onset_event: "physics_object_spawned", in_view: false }, fixture: objectFixture },
  L1: { fixture: (summary, events, roles) => [hard("lead_left_the_lane", events.some(event => event.type === "lane_change_end" && event.agent_id === roles.leaving), { lane_change_start: summary.events.lane_change_start ?? 0, lane_change_end: summary.events.lane_change_end ?? 0 }, "the lead leaves by its own bypass")] },
  E5: { fixture: contactFixture("driver", "struck") },
  R5: { fixture: contactFixture("striker", "struck") },
  L5: { stimulus: { source: "striker", observers: ["follower"], onset_tick: 3, in_view: false }, fixture: contactFixture("striker", "struck") },
  S5: { fixture: contactFixture("striker", "struck") },
  N5: { stimulus: { source: "striker", observers: ["struck"], onset_tick: 3, in_view: false }, fixture: contactFixture("striker", "struck") },
  P5: { stimulus: { source: "pedestrian", observers: ["car"], onset_event: "pedestrian_physics_motion", in_view: false },
    fixture: (summary, events, roles) => [hard("pedestrian_injected", (summary.events.pedestrian_physics_motion ?? 0) > 0, summary.events.pedestrian_physics_motion ?? 0, "external pedestrian poses reach the core"),
      ...contactFixture("car", "pedestrian")(summary, events, roles)] },
  P7: { stimulus: { source: "pedestrian", observers: ["car"], onset_event: "pedestrian_physics_motion", in_view: false },
    fixture: summary => [hard("pedestrian_injected", (summary.events.pedestrian_physics_motion ?? 0) > 0, summary.events.pedestrian_physics_motion ?? 0, "external pedestrian poses reach the core")] },
});

// --- generic checks ------------------------------------------------------------------------------------------------------------------------
function boundChecks(agents, overrides, traits, scriptedIds) {
  const rows = [...agents.values()];
  const capability = id => overrides[id] ?? CAR_BRAKING_CAPABILITY_MPS2;
  const over = rows.filter(agent => peakDecelApplied(agent) > capability(agent.id) + EPS || peakDecelObserved(agent) > capability(agent.id) + OBSERVED_TOL)
    .map(agent => ({ id: agent.id, applied: r(peakDecelApplied(agent)), observed: r(peakDecelObserved(agent)), capability: capability(agent.id) }));
  const decel = hard("decel_within_capability", over.length === 0,
    over.length ? over : Object.fromEntries(rows.map(agent => [agent.id, { peak_applied: r(peakDecelApplied(agent)), capability: capability(agent.id) }])),
    `every car <= its capability (${CAR_BRAKING_CAPABILITY_MPS2} m/s2; override: ${JSON.stringify(overrides)})`, "applied acceleration and the speed difference of the observation, control rows only");
  const exempt = new Set([...scriptedIds, ...rows.filter(agent => agent.commanded).map(agent => agent.id)]);
  const jerkRows = rows.filter(agent => !exempt.has(agent.id));
  const jerkOver = jerkRows.filter(agent => peakBrakeJerk(agent) > traits[agent.id].brake_jerk_mps3 + EPS)
    .map(agent => ({ id: agent.id, jerk: r(peakBrakeJerk(agent)), trait: r(traits[agent.id].brake_jerk_mps3) }));
  const jerk = hard("jerk_within_trait", jerkOver.length === 0,
    jerkOver.length ? jerkOver : Object.fromEntries(jerkRows.map(agent => [agent.id, { peak: r(peakBrakeJerk(agent)), trait: r(traits[agent.id].brake_jerk_mps3) }])),
    "brake rise per second <= the car's sampled jerk trait (commanded cars exempt)", `exempt: ${[...exempt].join(", ") || "none"}`);
  return [decel, jerk];
}

// Observer ids of a stimulus: a role name (string valued in roles) or "reacts" (the ids the cell lists in roles.reacts).
const observerIds = (stimulus, roles) => stimulus.observers.flatMap(name => (name === "reacts" ? (roles.reacts ?? []).map(id => ({ role: id, id })) : [{ role: name, id: roles[name] }]));

function reactionChecks(stimulus, roles, frames, events, traits, unexpectedDelayS, k3 = null) {
  const items = [];
  const source = roles[stimulus.source] ?? stimulus.source;
  for (const { role, id } of observerIds(stimulus, roles)) {
    const trait = traits[id].reaction_time_s + unexpectedDelayS;
    const expected = Math.ceil(trait / DT_S - 1e-9);
    const detection = stimulus.onset === "intrusion" ? events.find(event => event.type === "interaction_intrusion" && event.agent_id === id && event.other_id === source) : null;
    const perceived = events.find(event => event.type === "interaction_perceived" && event.agent_id === id && event.other_id === source);
    if (stimulus.onset === "intrusion") {
      const crossing = k3?.observers?.[id]?.edge_cross_tick ?? null;
      const brake = firstBrakeOnset(traceFromFrames(frames, id, DT_S), { from_tick: 3, t0_s: 0 });
      if (!detection) {
        // K3 below the thresholds: nothing detected, nothing perceived from this source, no braking.
        const below = k3.offset_m !== null && k3.offset_m <= BELOW_THRESHOLD_M;
        const quiet = !perceived;
        const required = k3.kind === "cut" || (k3.offset_m !== null && k3.offset_m >= DETECT_AT_M);
        if (required) { items.push(hard(`${role}_detected_before_crossing`, false, { intrusion: false, edge_cross_tick: crossing }, "the R1 prediction detects the intrusion before the body edge crosses the lane line")); continue; }
        items.push(below ? hard(`${role}_no_detection_below_threshold`, quiet && !detection, { intrusion: false, perceived: Boolean(perceived), first_brake_tick: brake?.tick ?? null }, `no interaction_intrusion and no reaction for a ${k3.offset_m} m nudge (R2 threshold)`)
          : record(`${role}_detection`, { intrusion: false, perceived: Boolean(perceived), first_brake_tick: brake?.tick ?? null }, "not detected (between the thresholds, or no crossing predicted)"));
        continue;
      }
      if (k3.offset_m !== null && k3.offset_m <= BELOW_THRESHOLD_M) {
        items.push(hard(`${role}_no_detection_below_threshold`, false, { intrusion_tick: detection.tick, perceived: Boolean(perceived), first_brake_tick: brake?.tick ?? null }, `no interaction_intrusion and no reaction for a ${k3.offset_m} m nudge (R2 threshold)`));
        continue;
      }
      const mustDetect = k3.kind === "cut" || (k3.offset_m !== null && k3.offset_m >= DETECT_AT_M);
      const before = crossing === null || detection.tick < crossing;
      items.push(mustDetect ? hard(`${role}_detected_before_crossing`, before, { intrusion_tick: detection.tick, edge_cross_tick: crossing }, "the R1 prediction detects the intrusion before the body edge crosses the lane line")
        : record(`${role}_detection`, { intrusion_tick: detection.tick, edge_cross_tick: crossing, first_brake_tick: brake?.tick ?? null, perceived_tick: perceived?.tick ?? null }, "detected between the thresholds"));
    }
    // Between the thresholds (a 0.5 m nudge) a detection need not end in a reaction: the intrusion can clear before the delay has run out.
    const optional = stimulus.onset === "intrusion" && !(k3.kind === "cut" || (k3.offset_m !== null && k3.offset_m >= DETECT_AT_M));
    const onset = detection ? detection.tick : (stimulus.onset_tick ?? firstTick(events, stimulus.onset_event));
    if (optional && !perceived) { items.push(record(`${role}_reaction`, { detected_tick: onset, perceived: false }, "detected, then no reaction (the intrusion cleared before the delay ran out)")); continue; }
    const delay = perceived && onset !== null ? perceived.tick - onset : null;
    // A detection is not the tick the observer starts to perceive (the core reports no first-seen tick): K3 delays are a lower bound, the identity is recorded.
    const exact = stimulus.in_view && stimulus.onset !== "intrusion";
    const ok = delay !== null && (exact ? delay === expected : delay >= expected);
    items.push(hard(`${role}_reaction_delay`, ok, { observer: id, source, onset_tick: onset, perceived_tick: perceived?.tick ?? null, delay_ticks: delay, reaction_time_s: r(trait) },
      exact ? `${expected} ticks = ceil(reaction time ${r(trait)} s / ${DT_S} s): the hazard is in view at the onset` : `>= ${expected} ticks = ceil(reaction time ${r(trait)} s / ${DT_S} s): the hazard comes into view after the onset, so only a lower bound`));
    if (stimulus.onset === "intrusion") items.push(record(`${role}_delay_equals_trait_ticks`, delay === expected, `delay ${delay} ticks, trait ${expected} ticks`));
    if (stimulus.brake_starts_at_delay && !optional) {
      const brake = firstBrakeOnset(traceFromFrames(frames, id, DT_S), { from_tick: 3, t0_s: 0 });
      items.push(hard(`${role}_braking_starts_at_delay`, brake?.tick === (perceived?.tick ?? -1), { first_brake_tick: brake?.tick ?? null, perceived_tick: perceived?.tick ?? null },
        "the first braking tick is the perceived tick (the hazard needs braking at once)"));
    }
  }
  return items;
}

// summary of one braking car for the hard-brake gate: asked and applied, and the physical deceleration seen.
function sixGate(agents, id) {
  const agent = agents.get(id);
  const applied = agent ? peakDecelApplied(agent) : 0;
  const observed = agent ? peakDecelObserved(agent) : 0;
  const reached = applied >= HARD_BRAKE_ASKED_MPS2 - 0.05 && observed >= HARD_BRAKE_ASKED_MPS2 - 0.05;
  return { reached, applied: r(applied), observed: r(observed) };
}

// evaluateCellOn(cell, frames, { roles, endReason, build }) -> { cell, group: "ON", ok, summary, assertions, ... }.
export function evaluateCellOn(cell, frames, { roles, endReason = null, build = null } = {}) {
  const spec = CELL_ON[cell];
  if (!spec) throw new Error(`no ON check for cell ${cell}`);
  const block = build?.interactionBlock ?? null;
  const summary = summarise(frames, roles);
  const events = eventsOf(frames);
  const agents = series(frames);
  const traits = traitsOf(block, [...agents.keys()]);
  const overrides = block?.params?.max_decel_override_mps2 ?? {};
  const scriptedIds = (spec.scripted ?? []).map(role => roles[role]);
  const params = build?.params ?? null;
  const assertions = [];
  const k3 = spec.k3 ? { kind: spec.k3, offset_m: params?.offset_m ?? null, ...lateralMeasure(frames, roles, params) } : null;

  assertions.push(...spec.fixture(summary, events, roles));
  assertions.push(...boundChecks(agents, overrides, traits, scriptedIds));
  const collisions = modelCollisions(events);
  assertions.push(hard("model_collisions_zero", collisions.length === 0, collisions.length ? collisions : 0, "0 collisions with onset model (D13 (b))",
    "contacts and counts_as_collision events whose onset is not exogenous; the injected impacts (scripted body, scripted acceleration, external pedestrian) are exogenous"));
  if (spec.stimulus) assertions.push(...reactionChecks(spec.stimulus, roles, frames, events, traits, block?.params?.unexpected_delay_s ?? 0, k3));
  const intrusions = events.filter(event => event.type === "interaction_intrusion");
  if (k3) {
    assertions.push(...lateralFixture(spec.k3, roles, params, summary, k3));
    const overruns = events.filter(event => event.type === "stalled_vehicle_overrun");
    assertions.push(hard("overruns_exogenous", overruns.every(event => event.onset === "exogenous"), overruns.map(event => ({ tick: event.tick, agent: event.agent_id, onset: event.onset ?? null })),
      "every stalled_vehicle_overrun is labelled exogenous (a scripted body or a lateral command is an injected event; OFF labels the N2 overruns model)"));
    assertions.push(record("intrusion_events", intrusions.map(event => ({ tick: event.tick, agent: event.agent_id, other: event.other_id, predicted_intrusion_m: r(event.predicted_intrusion_m), inward_speed_mps: r(event.inward_speed_mps) }))));
    assertions.push(record("lateral_measure", k3 && Object.fromEntries(Object.entries(k3).filter(([key]) => !["kind", "offset_m"].includes(key))), "pose of the nudger and its swept relation to the neighbours"));
  } else {
    assertions.push(hard("no_false_intrusion", intrusions.length === 0, intrusions.map(event => ({ tick: event.tick, agent: event.agent_id, other: event.other_id })), "none: no car in an A cell moves inward over the R2 speed threshold"));
  }

  let six = null;
  if (spec.six) {
    const id = roles[spec.six];
    six = sixGate(agents, id);
    const asked = agents.get(id)?.rows.some(row => row.accel <= -HARD_BRAKE_ASKED_MPS2 + 0.05) ?? false;
    assertions.push(hard("override_reaches_6_0", six.reached, { car: id, applied_peak_mps2: six.applied, observed_peak_mps2: six.observed, override: overrides[id] ?? null, applied_6_0: asked },
      `applied and observed peak deceleration of ${id} >= ${HARD_BRAKE_ASKED_MPS2 - 0.05} m/s2 (the request is -6.0, params.max_decel_override_mps2 on this car only); only then is the cell a hard-brake check`));
    assertions.push(record("six_mps2_reached", six.reached, six.reached ? "counted as a 6.0 m/s2 hard-brake check" : "recorded only: the car did not decelerate at 6.0 m/s2"));
  }

  // --- records ---------------------------------------------------------------------------------------------------------------------------
  for (const agent of agents.values()) {
    assertions.push(record(`agent_${agent.id}`, { peak_decel_mps2: r(peakDecelApplied(agent)), peak_brake_jerk_mps3: r(peakBrakeJerk(agent)), trait_reaction_time_s: r(traits[agent.id].reaction_time_s),
      trait_brake_jerk_mps3: r(traits[agent.id].brake_jerk_mps3), commanded: agent.commanded, solver: agent.scalar ? "scalar" : "legacy" }));
  }
  for (const [pair, row] of Object.entries(summary.pairs)) assertions.push(record(`pair_${pair}`, row, "minimum bumper gap and TTC"));
  for (const [id, row] of Object.entries(summary.agents)) if (row) assertions.push(record(`first_brake_${id}`, row.first_brake_tick, `v_min ${row.v_min_mps} m/s, waits ${row.wait_reasons.join(",") || "none"}`));
  assertions.push(record("perceived_events", events.filter(event => event.type === "interaction_perceived").map(event => ({ tick: event.tick, agent: event.agent_id, source: event.other_id }))));
  assertions.push(record("sidestep_events", events.filter(event => event.type === "interaction_sidestep").map(event => ({ tick: event.tick, agent: event.agent_id, other: event.other_id })), "K4: in-lane sidestep when braking is not enough"));
  const exogenous = events.filter(event => event.type === "contact" && event.onset === "exogenous");
  assertions.push(record("exogenous_contacts", { ticks: exogenous.length, first_tick: exogenous[0]?.tick ?? null, pairs: [...new Set(exogenous.map(event => (event.agent_ids ?? []).join("+")))] }));
  const overrun = events.filter(event => event.type === "stalled_vehicle_overrun");
  assertions.push(record("overrun_events", overrun.map(event => ({ tick: event.tick, agent: event.agent_id, other: event.other_id ?? null, onset: event.onset ?? null, counts_as_collision: event.counts_as_collision ?? null })),
    "OFF labels the scripted-body and pedestrian overruns (N5, P5) onset model; ON labels them exogenous (N5) or emits none (P5)"));
  assertions.push(record("episode_end_reason", endReason));
  assertions.push(record("interaction_block", block, "closed_loop.interaction of this run"));

  const failed = assertions.filter(item => item.ok === false);
  return { cell, group: "ON", checks_version: ON_CHECKS_VERSION, ok: failed.length === 0, failed: failed.map(item => item.name), six_mps2: six, summary, assertions };
}
