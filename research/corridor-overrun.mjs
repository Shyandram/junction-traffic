import { canStopBefore } from "./corridor-longitudinal.mjs";
// G27 phase 1b, Task 7B (D13 b, R22 to R24, R28, U2, U8). Typed overruns: the (source, reason) table, the episode tracker and the counters.
//
// In "off" nothing teleports. A vehicle that cannot stop at capability before a constraint (the kernel's mode 1 `overrun`, research/
// corridor-longitudinal.mjs) advances physically, and the world records one typed event per episode. `OVERRUN_CLASSES` is filled from
// census table 1 only (docs/superpowers/research/2026-11-26-g27-p1b-results/census-task-6.md, rows 1.1 to 1.48), classed by the binding term
// (SR-2): a body, a region or the end of the world is physical; a line is a rule. `handover` names what already applies once the vehicle
// has passed (census table 1, last column); "none" rows are 待簽核 in the inventory and add no behaviour.

const cls = (row, type, physical, handover) => Object.freeze({ row, type, physical, handover });

export const OVERRUN_CLASSES = Object.freeze({
  // body ahead (leaderWaitReason), table 1 rows 1.1 to 1.6
  "leaderWaitReason:queue": cls("1.1", "queue_overrun", true, "road_incident_1bY"),
  "leaderWaitReason:road_incident": cls("1.2", "road_incident_overrun", true, "road_incident_exposure_c58"),
  "leaderWaitReason:pedestrian_crossing": cls("1.3", "pedestrian_overrun", true, "physics_takeover"),
  "leaderWaitReason:road_object": cls("1.4", "object_overrun", true, "physics_takeover"),
  "leaderWaitReason:disabled_vehicle": cls("1.5", "stalled_vehicle_overrun", true, "physics_takeover"),
  "leaderWaitReason:roadside_stop": cls("1.6", "roadside_stop_overrun", true, "physics_takeover"),
  // gates (closedGate, gateAhead, centeredGates), rows 1.7 to 1.33
  "closedGate:closure": cls("1.7a", "closure_overrun", false, "lane_closed_notice_only"),
  "incidentGate:closure": cls("1.7b", "closure_overrun", true, "road_incident_1bY"),
  "closedGate:pedestrian_crossing": cls("1.8", "pedestrian_crossing_overrun", false, "none"),
  "closedGate:turn_restriction": cls("1.9", "turn_restriction_overrun", false, "none"),
  "closedGate:rail_crossing": cls("1.10", "rail_overrun", true, "rail_crossing_enter"),
  "closedGate:rail_pre_signal": cls("1.11", "rail_pre_signal_overrun", false, "rail_crossing_enter"),
  "closedGate:emergency_yield": cls("1.12", "emergency_yield_overrun", false, "none"),
  "closedGate:signal": cls("1.13", "red_overrun", false, "signal_pass"),
  "signalSetbackGate:signal": cls("1.14", "red_overrun", false, "signal_pass"),
  "closedGate:waiting_area_stop": cls("1.15", "waiting_area_stop_overrun", false, "none"),
  "gateAhead:waiting_area_full": cls("1.16", "waiting_area_full_overrun", false, "none"),
  "gateAhead:single_lane_control": cls("1.17", "single_lane_control_overrun", false, "single_lane_enter"),
  "singleLaneSetbackGate:single_lane_yield": cls("1.18", "single_lane_yield_overrun", false, "single_lane_enter"),
  "singleLaneSetbackGate:single_lane_control": cls("1.19", "single_lane_control_overrun", false, "single_lane_enter"),
  "requiredStopReason:stop_sign": cls("1.20", "stop_sign_overrun", false, "stop_sign_pass"),
  "requiredStopReason:junction_stop": cls("1.21", "junction_stop_overrun", false, "junction_pass"),
  "requiredStopReason:right_turn_on_red_stop": cls("1.22", "right_turn_on_red_stop_overrun", false, "signal_pass"),
  "requiredStopReason:all_way_stop": cls("1.23", "all_way_stop_overrun", false, "stop_sign_pass"),
  "gateAhead:conflict": cls("1.24", "conflict_overrun", false, "none"),
  "unsignalizedGate:junction_alternation": cls("1.25", "junction_alternation_overrun", false, "junction_pass"),
  "unsignalizedGate:yield": cls("1.26", "yield_overrun", false, "yield_pass"),
  "priorityYieldGate:yield": cls("1.26", "yield_overrun", false, "yield_pass"),
  "gateAhead:waiting_area_blocked": cls("1.29", "waiting_area_blocked_overrun", true, "road_incident_1bY"),
  "canReceive:downstream_queue": cls("1.30", "downstream_queue_overrun", false, "none"),
  "canReceiveBody:downstream_queue": cls("1.33", "downstream_queue_overrun", true, "road_incident_1bY"),
  // room variables of the longitudinal step, rows 1.34 to 1.47
  "room:parking_gate": cls("1.34", "parking_gate_overrun", true, "position_limit_clamp"),
  "room:filter_merge": cls("1.35", "filter_merge_overrun", false, "filter_end"),
  "room:boundary_queue": cls("1.36", "boundary_overrun", true, "position_limit_clamp"),
  "room:merge_yield": cls("1.37", "merge_overrun", false, "merge_reservation_u9"),
  "room:merge_queue": cls("1.38", "merge_overrun", false, "merge_reservation_u9"),
  "room:lane_change_target": cls("1.39", "lane_change_target_overrun", true, "road_incident_1bY"),
  "room:path_conflict": cls("1.40", "path_overrun", false, "path_side_u9"),
  "room:required_lane_change": cls("1.41", "required_lane_change_overrun", false, "missed_exit"),
  "room:vehicle_failure": cls("1.42", "vehicle_failure_overrun", false, "vehicle_failure_stop"),
  "room:transit_stop": cls("1.43", "transit_stop_overrun", false, "none"),
  "room:motorcycle_seam_clearance": cls("1.44", "seam_clearance_overrun", true, "seam_filter_retreat"),
  "room:emergency_passage_clearance": cls("1.45", "passage_clearance_overrun", true, "none"),
  "waitingPlan:waiting_area_stop": cls("1.46", "waiting_area_stop_overrun", false, "none"),
  "waitingPlan:waiting_area_next_green": cls("1.47", "waiting_area_next_green_overrun", false, "none"),
});

/** The event types of every overrun class (plus the legacy `safety_brake`, see `cannotStopEvents`). */
export const OVERRUN_TYPES = Object.freeze([...new Set(Object.values(OVERRUN_CLASSES).map(({ type }) => type))]);
const overrunTypes = new Set(OVERRUN_TYPES);

/** The class of a (source, reason) pair. An unknown pair throws: it is a missed census row, never a reason to teleport. */
export function overrunClass(source, reason) {
  const found = OVERRUN_CLASSES[`${source}:${reason}`];
  if (found === undefined) throw new Error(`no overrun class for ${source}:${reason}`);
  return found;
}

/**
 * R24: one overrun event per (agent, constraint instance), on the rising edge. The episode ends when the constraint stops binding (the
 * agent's next tick has no overrun for it) or when the agent stops. The tracker holds no random state and is reset with the world.
 */
const LOAD = Symbol("overrun episodes load"); // the fork's loader (not part of the public api)

export function overrunEpisodes() {
  const open = new Map(); // agent id -> Map(instance key -> true)
  const known = new Set(); // agent ids that have had a tick (a first tick has no previous tick: census table 4, onset "exogenous")
  const fresh = new Set(); // the agent ids whose first tick is the current one
  const exogenousOpen = new Map(); // agent id -> the episode keys with an exogenous event that are still open (M-2: inheritance is per constraint instance)
  const freshInfeasible = new Set(); // agent ids that were fresh and could not stop at this tick's first look (cleared by beginTick)
  const infeasible = new Map(); // agent id -> the contact operand key it could not stop before at its first tick, or at the first tick of that instance
  // C-IN1 (b), C-IN3a: agent id -> { keys, incidents, tick }: the mark of an operand that names road incidents, kept by them (see follow); `tick` is
  // the tick the mark was created, which names the collision counting key of its incidents
  const incidentMarks = new Map();
  const api = {
    /**
     * Called once per tick with the ids about to be advanced. An id with no previous tick (an admission, a restore, a flow import) is fresh
     * for this tick (census table 4, the trivial exogenous case: the state did not come from the model's own braking).
     */
    beginTick(agentIds) {
      fresh.clear();
      freshInfeasible.clear();
      for (const id of agentIds) if (!known.has(id)) {
        known.add(id);
        fresh.add(id);
      }
    },
    isFresh: agentId => fresh.has(agentId),
    /**
     * Marks the contact operand `key` of a fresh agent that cannot stop before it (canStopBefore false at its first tick): the state is
     * infeasible from the start, so an overrun of that operand has an exogenous onset however many ticks later it happens (U8).
     */
    markInfeasible(agentId, key, incidents, tick) {
      if (!incidents?.length) {
        infeasible.set(agentId, key);
        return;
      }
      // review M-2: a new incident operand of an agent whose incident mark is still live joins that mark (keys and incidents merged, its tick kept)
      const live = incidentMarks.get(agentId);
      if (live) {
        if (!live.keys.includes(key)) live.keys.push(key);
        for (const id of incidents) if (!live.incidents.includes(id)) live.incidents.push(id);
        return;
      }
      incidentMarks.set(agentId, { keys: [key], incidents: [...incidents], tick });
    },
    /** A fresh agent that cannot stop at its first tick: every overrun it records on this tick (any constraint instance) is exogenous. */
    markFreshInfeasible(agentId) {
      freshInfeasible.add(agentId);
    },
    /**
     * Drops the mark when the agent stops or its nearest contact operand is another one. C-IN1 (b): an incident mark (the incidents of the one body,
     * or the incidents that close the lane of a gate) instead persists across a relabel of their constraint (the lane's closure, then the body) and
     * across a temporary mask by another operand. An incident leaves it once it is no longer in force (`incidentActive(id)` false) or the agent can
     * stop before it: `incidentStoppable(id)` judges the incident's own room when there is one ahead (review M-1), else `stoppable` (the nearest
     * contact; no nearest contact is stoppable). The mark ends with its last incident, so a later crossing is judged on its own; it never transfers to
     * another constraint (onsetOf matches its keys or its incidents).
     */
    follow(agentId, key, stopped, { stoppable = false, incidentActive, incidentStoppable } = {}) {
      if (stopped || infeasible.get(agentId) !== key) infeasible.delete(agentId);
      const mark = incidentMarks.get(agentId);
      if (!mark) return;
      if (stopped) incidentMarks.delete(agentId);
      else if (incidentActive) {
        mark.incidents = mark.incidents.filter(id => incidentActive(id) && !(incidentStoppable?.(id) ?? stoppable));
        if (!mark.incidents.length) incidentMarks.delete(agentId);
      } else if (!mark.keys.includes(key)) incidentMarks.delete(agentId);
    },
    /** The onset of an overrun of `key` (C-IN1 (b): or of the body of a road incident `incident` of the agent's live incident mark). */
    onsetOf: (agentId, key, incident) => {
      const mark = incidentMarks.get(agentId);
      return infeasible.get(agentId) === key || Boolean(mark && (mark.keys.includes(key) || incident !== undefined && mark.incidents.includes(incident))) ||
        freshInfeasible.has(agentId) ? "exogenous" : "model";
    },
    /** C-IN3a: the tick the agent's live incident mark that names `incident` was created (undefined when there is none). */
    incidentMarkTick: (agentId, incident) => incidentMarks.get(agentId)?.incidents.includes(incident) ? incidentMarks.get(agentId).tick : undefined,
    /** Review M-1: the incidents of the agent's live incident mark. */
    incidentMarkOf: agentId => incidentMarks.get(agentId)?.incidents ?? [],
    /**
     * Records one tick's detection. `key` identifies the constraint instance (`"<source>:<reason>#<instance>"`); `details` carries the
     * event fields (`source`, `reason`, `onset`, `other_id`, `speed_before_mps`, ...). Returns the event on the rising edge, otherwise null.
     */
    observe(agent, key, detected, details = {}) {
      const mine = open.get(agent.id);
      if (!detected) {
        mine?.delete(key);
        return null;
      }
      if (mine?.has(key)) return null;
      const klass = overrunClass(details.source, details.reason);
      if (mine) mine.set(key, true);
      else open.set(agent.id, new Map([[key, true]]));
      const onset = details.onset ?? "model";
      if (onset === "exogenous") (exogenousOpen.get(agent.id) ?? exogenousOpen.set(agent.id, new Set()).get(agent.id)).add(key);
      const { source, reason, ...rest } = details;
      return { type: klass.type, agent_id: agent.id, agent_type: agent.type, source, reason, onset, physical: klass.physical,
        counts_as_collision: klass.physical || onset === "exogenous", ...rest };
    },
    /** Ends every open episode of `agentId` except the active key(s) (a key, a list of keys or undefined); all of them when the agent has stopped. */
    settle(agentId, activeKeys, stopped) {
      const mine = open.get(agentId);
      if (!mine) return;
      const active = Array.isArray(activeKeys) ? activeKeys : [activeKeys];
      for (const key of [...mine.keys()]) if (stopped || !active.includes(key)) mine.delete(key);
      for (const key of [...(exogenousOpen.get(agentId) ?? [])]) if (!mine.has(key)) exogenousOpen.get(agentId).delete(key);
      if (!mine.size) {
        open.delete(agentId);
        exogenousOpen.delete(agentId);
      }
    },
    /** Task 7C (1b-AD): the state an exact checkpoint carries (sorted, so it is deterministic): the open episodes, the agents with a previous tick, the infeasible marks. */
    snapshot(ids) {
      const sorted = values => [...values].sort();
      return { known: sorted([...known].filter(id => ids.has(id))), open: [...open].sort(([a], [b]) => a < b ? -1 : Number(a > b)).map(([id, keys]) => [id, sorted(keys.keys())]),
        infeasible: [...infeasible].sort(([a], [b]) => a < b ? -1 : Number(a > b)),
        ...(incidentMarks.size && { incident_marks: [...incidentMarks].sort(([a], [b]) => a < b ? -1 : Number(a > b))
          .map(([id, { keys, incidents, tick }]) => [id, [...keys], [...incidents], tick]) }), // C-IN1 (b), C-IN3a
        exogenous_open: [...exogenousOpen].filter(([id]) => ids.has(id)).sort(([a], [b]) => a < b ? -1 : Number(a > b)).map(([id, keys]) => [id, sorted(keys)]) };
    },
    /** Restores `snapshot`, keeping only the agents in `ids`. A missing field restores as empty. */
    restoreSnapshot(snapshot, ids) {
      const { known: knownIds = [], open: openRows = [], infeasible: marks = [], exogenous_open: exogenousIds = [], incident_marks: incidentRows = [] } = snapshot;
      if (![knownIds, openRows, marks, exogenousIds, incidentRows].every(Array.isArray)) throw new Error("Invalid overrun episode snapshot");
      // review M-3: the marks are type-checked: [id, key] and [id, keys, incidents, tick] (strings, a non-empty list of each, an integer tick)
      const strings = list => Array.isArray(list) && list.length > 0 && list.every(value => typeof value === "string");
      if (!marks.every(row => Array.isArray(row) && row.length === 2 && typeof row[1] === "string") ||
          !incidentRows.every(row => Array.isArray(row) && row.length === 4 && strings(row[1]) && strings(row[2]) && Number.isSafeInteger(row[3]))) {
        throw new Error("Invalid overrun episode snapshot");
      }
      api.reset();
      for (const id of knownIds) if (ids.has(id)) known.add(id);
      for (const [id, keys] of openRows) if (ids.has(id) && Array.isArray(keys)) open.set(id, new Map(keys.map(key => [key, true])));
      for (const [id, key] of marks) if (ids.has(id)) infeasible.set(id, key);
      for (const [id, keys, incidents, tick] of incidentRows) if (ids.has(id)) incidentMarks.set(id, { keys: [...keys], incidents: [...incidents], tick });
      for (const row of exogenousIds) if (Array.isArray(row) && ids.has(row[0])) exogenousOpen.set(row[0], new Set(row[1]));
    },
    hasOpen: agentId => open.get(agentId)?.size > 0,
    /**
     * Item 4 (F2 round 4): whether a table 4 cause is active for the agent: an infeasible mark (a fresh agent that could not stop at its first tick), a live incident
     * mark, this tick's fresh infeasibility, or an open episode whose onset was exogenous. The per-pair onset proof's history runs while this holds.
     */
    hasExogenousCause: agentId => infeasible.has(agentId) || incidentMarks.has(agentId) || freshInfeasible.has(agentId) || exogenousOpen.get(agentId)?.size > 0,
    /** Whether an open episode of `agentId` has an exogenous onset: a later takeover of a reservation by the same infeasible state inherits it (R36). */
    hasExogenousOpen: (agentId, instance) => [...(exogenousOpen.get(agentId) ?? [])].some(key => open.get(agentId)?.has(key) && key.endsWith(`#${instance}`)),
    openKeys: agentId => [...(open.get(agentId)?.keys() ?? [])],
    /**
     * G27 1b C-MZ1 rev 5.1 D1 (the whole-world fork): an independent tracker with an exact copy of every container, the per-tick ones (`fresh`,
     * `freshInfeasible`) included, so a fork taken between two steps behaves bit for bit as this tracker would. Stepping either never changes the other.
     */
    fork() {
      const next = overrunEpisodes();
      next[LOAD]({ open, known, fresh, exogenousOpen, freshInfeasible, infeasible, incidentMarks });
      return next;
    },
    [LOAD](state) {
      api.reset();
      for (const [id, keys] of state.open) open.set(id, new Map(keys));
      for (const id of state.known) known.add(id);
      for (const id of state.fresh) fresh.add(id);
      for (const [id, keys] of state.exogenousOpen) exogenousOpen.set(id, new Set(keys));
      for (const id of state.freshInfeasible) freshInfeasible.add(id);
      for (const [id, key] of state.infeasible) infeasible.set(id, key);
      for (const [id, { keys, incidents, tick }] of state.incidentMarks) incidentMarks.set(id, { keys: [...keys], incidents: [...incidents], tick });
    },
    reset() {
      open.clear();
      known.clear();
      fresh.clear();
      freshInfeasible.clear();
      exogenousOpen.clear();
      infeasible.clear();
      incidentMarks.clear();
    },
  };
  return api;
}

const isOverrun = event => overrunTypes.has(event.type);

/** The number of overrun events that count as collisions, optionally for one onset (`"model"` or `"exogenous"`). */
export const physicalOverruns = (events, onset) =>
  events.filter(event => isOverrun(event) && event.counts_as_collision && (onset === undefined || event.onset === onset)).length;

const pairKey = (first, second) => first < second ? `${first}|${second}` : `${second}|${first}`;
// C-IN3, C-IN3a: an event with a `collision_key` (`road_incident:<id>#<markTick>`: the overruns of one road incident, its lane closure and its body,
// under the same live incident mark of the same agent) is counted against that key; otherwise against its body (`other_id`) or its
// `<type>:<constraint>` pseudo id
const collisionKeyOf = event => pairKey(event.agent_id, event.collision_key ?? event.other_id ?? `${event.type}:${event.constraint_id ?? event.reason}`);

/**
 * R24: the union, by unordered pair, of the overrun contacts (a body: the pair of agent ids; a line or region: the agent against its
 * `<type>:<constraint>` pseudo id) and the footprint-audit pairs (`[idA, idB]` rows). One physical contact is counted once.
 */
export function collisionPairs(events, footprintPairs = []) {
  const pairs = new Set();
  for (const event of events) {
    if (!isOverrun(event) || !event.counts_as_collision) continue;
    pairs.add(collisionKeyOf(event));
  }
  for (const [first, second] of footprintPairs) pairs.add(pairKey(first, second));
  return pairs;
}

/**
 * C-ON2 (T3-E (b), a narrow revision of R36): the onset of a vehicle contact that follows a takeover. `onset` is the onset the contact would inherit (the taker's takeover
 * onset), `history` the taker's step-start [position, speed, capability] of each tick from the takeover to the contact, `boundary` the taker's position at the touch (the
 * contact boundary). An exogenous onset is kept only if the taker could not stop before the boundary at any of those step starts (discrete canStopBefore, that tick's
 * capability, tau = 0); once it could, the contact is model. An empty history (no recorded takeover) is model. Any other onset is returned unchanged.
 */
/**
 * Item 4 (F2 round 4), the per-pair onset of a new contact: exogenous only when a table 4 cause activated the constraint (`cause` is the onset the cause carries) and the
 * follower could not stop before the pair's actual contact boundary at any step from the cause step to the contact (`history`: the step-start [position, speed,
 * capability] of each of those steps; discrete canStopBefore, tau 0). Otherwise model. One proof for every pair, takers included.
 */
export function contactOnset(cause, history, boundary, dt, tolerance) {
  return cause === "exogenous" && history?.length > 0 &&
    history.every(([position, speed, braking]) => !canStopBefore(boundary - position, speed, braking, dt, 0, tolerance)) ? "exogenous" : "model";
}

export function takeoverContactOnset(onset, history, boundary, dt, tolerance) {
  const unable = history?.length > 0 && history.every(([position, speed, braking]) => !canStopBefore(boundary - position, speed, braking, dt, 0, tolerance));
  return onset === "exogenous" && !unable ? "model" : onset;
}

/**
 * R36: the collision count split by onset. An overrun event of a class that counts as a collision is one pair (a body: the two agent ids;
 * a line or region: the agent against its `<type>:<constraint>` pseudo id). A footprint-audit pair is counted once, in the overrun's own set if
 * the same pair is already there, otherwise under `exogenous` when either agent has an exogenous collision event and under `model` if not.
 * C-ON2: a pair with a vehicle_contact event that carries an onset is counted by that per-pair onset (the attribution the event already carries).
 * C-IN3, C-IN3a: the events that share a `collision_key` (one road incident's closure and body under one live incident mark, all exogenous) are one pair.
 */
export function collisionCounts(events, footprintPairs = []) {
  const exogenousAgents = new Set(events.filter(event => isOverrun(event) && event.counts_as_collision && event.onset === "exogenous")
    .map(event => event.agent_id));
  const contactOnsets = new Map();
  for (const event of events) if (event.type === "vehicle_contact" && event.onset !== undefined && event.follower_id !== undefined && event.leader_id !== undefined) {
    const key = pairKey(event.follower_id, event.leader_id);
    if (contactOnsets.get(key) !== "exogenous") contactOnsets.set(key, event.onset === "exogenous" ? "exogenous" : "model");
  }
  const model = new Set(), exogenous = new Set();
  for (const event of events) {
    if (!isOverrun(event) || !event.counts_as_collision) continue;
    (event.onset === "exogenous" ? exogenous : model).add(collisionKeyOf(event));
  }
  for (const [first, second] of footprintPairs) {
    const key = pairKey(first, second);
    if (model.has(key) || exogenous.has(key)) continue;
    if (contactOnsets.has(key)) (contactOnsets.get(key) === "exogenous" ? exogenous : model).add(key);
    else (exogenousAgents.has(first) || exogenousAgents.has(second) ? exogenous : model).add(key);
  }
  return { model: model.size, exogenous: exogenous.size, total: model.size + exogenous.size };
}

/** R28: the per-event test of `cannotStopEvents`, for consumers that read events one at a time. */
export const isCannotStopEvent = event => event.type === "safety_brake" || isOverrun(event);
/** R28: every event that records a vehicle that could not stop: the legacy `safety_brake` and each overrun type. */
export const cannotStopEvents = events => events.filter(event => event.type === "safety_brake" || isOverrun(event));
