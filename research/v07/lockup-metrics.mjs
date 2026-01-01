// v0.7 T2: lockup measurement over a core frame stream (plan Task 2; definitions in the rules register, section 2.5 and 2.12).
//
// Pure functions, no core, no I/O. Frames are the rows of `junction_core_cli` output with `type: "frame"`:
// `{ observation: { tick, time_ns, signals?, agents, pending }, events }`. `signals` may be a delta (only the changed groups).
//
// Definitions (all registered before any run; row numbers in brackets):
//   completion [K-231]   a `despawn` event whose `agent_type` is not `pedestrian`.
//   approach [K-231]     the vehicle id up to its first `-` (`east`, `west`, ...). `options.approachOf` replaces it.
//   global gap [K-153]   `longest_no_completion_s` = the largest difference between neighbours of [0, completion times..., last frame time].
//   stretch [K-232]      a scope (one approach, one crosswalk) is "active" in a frame when something is waiting in it:
//                        approach: at least one vehicle of that approach is in `observation.agents`;
//                        crosswalk: pedestrian queue (requested minus finished, from events) is not empty.
//                        A stretch is a run of active frames with no completion in that scope (approach: a vehicle completion of that
//                        approach; crosswalk: a pedestrian `despawn` carrying that `crosswalk_id`). Its length is the time from the
//                        first frame of the stretch (or the previous completion, when the scope is still active) to the frame in which
//                        it ended (a completion, the scope going inactive, or the last frame). A stall is a stretch >= `stallThresholdS`.
//   stationary [K-233]   speed <= 1e-8 m/s.
//   mutual wait [K-234]  one (vehicle V, pedestrian P) pair holds for >= `stallThresholdS` of consecutive frames: V's `wait_reason` is
//                        `pedestrian_crossing` and V is stationary; P is a crosswalk walker (agent row with `crosswalk_id`) and
//                        stationary; `options.linkOf(vehicleId, crosswalkId)` is true (route movement conflicts with the crosswalk).
//   pending age [K-156]  from the `pedestrian_requested` event to the first of `pedestrian_crosswalk_enter` and `spawn` of the same
//                        agent. A pedestrian still waiting at the last frame is counted at its age then (right-censored).
//   wait cause [K-235]   every frame in which a crosswalk has a non-empty queue: an active walker -> `walker_active`; else the crosswalk's
//                        signal group is not `green` -> `signal_not_green`; else `vehicle_blocked`. Each pending pedestrian's waiting
//                        time is split by those causes; a pedestrian over the bound has a primary cause (largest share); `walker_active`
//                        and `signal_not_green` count as capacity-limited, `vehicle_blocked` as vehicle-limited.
//   stall root [K-241]   added after the first sweep: `wreck_blocked` when, in the stall's last active frame, any agent in the network has
//                        `wait_reason` `vehicle_disabled` (a crash left a disabled vehicle); otherwise the same as `cause`. `cause` is unchanged.
//   stall cause [K-236]  the snapshot of the stretch's last active frame, by priority: `exit_blocked` (a vehicle in scope has
//                        `wait_reason` `downstream_queue`) > `pedestrian_band_wait` (a vehicle in scope has `pedestrian_crossing`, or a
//                        crosswalk scope with a non-empty queue) > `queue` (any vehicle in scope has a wait reason) > `other`.
//                        Scope: global and crosswalk stalls look at all vehicles, approach stalls at that approach.
//                        The histogram of vehicle wait reasons over the stretch is reported for description only.

const STATIONARY_MPS = 1e-8; // K-233 (native/core/world/world.cpp:32 kTolerance)
export const STALL_CAUSES = Object.freeze(["exit_blocked", "pedestrian_band_wait", "queue", "other"]);
const CAUSES = Object.freeze(["walker_active", "signal_not_green", "vehicle_blocked"]);

const isVehicle = agent => agent.type !== "pedestrian";
const speedOf = agent => Math.hypot(...(agent.velocity_mps ?? [0, 0, 0]));
const stationary = agent => speedOf(agent) <= STATIONARY_MPS;
const defaultApproach = id => String(id).split("-")[0];
const round = (value, digits = 3) => (value === null || value === undefined ? value : Math.round(value * 10 ** digits) / 10 ** digits);

function classify(reasons, { queueNonEmpty = false } = {}) {
  if (reasons.has("downstream_queue")) return "exit_blocked";
  if (reasons.has("pedestrian_crossing") || queueNonEmpty) return "pedestrian_band_wait";
  if (reasons.size > 0) return "queue";
  return "other";
}

class Stretch {
  constructor(kind, id) {
    this.kind = kind;
    this.id = id;
    this.start = null; // time of the first frame of the open stretch
    this.longest = 0;
    this.completions = 0;
    this.histogram = {};
    this.lastReasons = new Set();
    this.lastQueueNonEmpty = false;
    this.lastWreck = false;
    this.stalls = [];
  }

  /** Close the open stretch at time `end` (a completion, the scope going inactive, or the last frame). */
  close(end, threshold) {
    if (this.start === null) return;
    const length = end - this.start;
    this.longest = Math.max(this.longest, length);
    if (length >= threshold - 1e-9) {
      this.stalls.push({
        scope: this.kind, id: this.id, start_s: round(this.start), end_s: round(end), length_s: round(length),
        cause: classify(this.lastReasons, { queueNonEmpty: this.lastQueueNonEmpty }),
        root: this.lastWreck ? "wreck_blocked" : classify(this.lastReasons, { queueNonEmpty: this.lastQueueNonEmpty }),
        wait_reasons: { ...this.histogram },
      });
    }
    this.start = null;
    this.histogram = {};
    this.lastReasons = new Set();
    this.lastQueueNonEmpty = false;
    this.lastWreck = false;
  }
}

export function createLockupAccumulator(options = {}) {
  const stallThresholdS = options.stallThresholdS ?? 300; // K-153
  const pendingAgeBoundS = options.pendingAgeBoundS ?? 300; // K-156
  const approachOf = options.approachOf ?? defaultApproach;
  const crosswalkSignal = options.crosswalkSignal ?? {}; // crosswalk id -> signal group id
  const linkOf = options.linkOf ?? (() => true);
  const stepS = options.stepS ?? 0.1;

  const signalState = new Map();
  const approaches = new Map(); // id -> Stretch
  const crosswalks = new Map(); // id -> { stretch, queue:Set, pending:[ids], active, requested, started, completed, ... }
  const global = { completions: [0], best: 0, bestAt: 0, bestReasons: new Set(), bestWreck: false, prevReasons: new Set(), prevWreck: false };
  const pedestrians = new Map(); // id -> { crosswalk, requestS, startS, cause:{...} }
  const pairs = new Map(); // "V|P" -> { start, last }
  const stuckWalkers = new Map(); // walker id -> { start, last }
  const vehicleWaits = new Map(); // vehicle id -> { start, last }
  const counts = { vehicles_completed: 0, pedestrian_contacts: 0 };
  const eventCounts = {};
  let mutualPairsLongest = 0;
  let mutualPairs = 0;
  let stuckLongest = 0;
  let vehicleWaitLongest = 0;
  let prevS = null;
  let lastS = 0;
  let frames = 0;

  const approach = id => {
    let entry = approaches.get(id);
    if (!entry) { entry = new Stretch("approach", id); approaches.set(id, entry); }
    return entry;
  };
  const crosswalk = id => {
    let entry = crosswalks.get(id);
    if (!entry) {
      entry = { id, stretch: new Stretch("crosswalk", id), queue: new Set(), pending: [], active: null, requested: 0, started: 0, completed: 0,
        wait_s: Object.fromEntries(CAUSES.map(cause => [cause, 0])) };
      crosswalks.set(id, entry);
    }
    return entry;
  };

  const trackRun = (map, key, present, t, onClose) => {
    const run = map.get(key);
    if (present) {
      if (run) run.last = t; else map.set(key, { start: t, last: t });
    } else if (run) {
      onClose(run.last - run.start, key);
      map.delete(key);
    }
  };

  function push(frame) {
    const obs = frame.observation;
    frames += 1;
    const t = obs.time_ns !== undefined && obs.time_ns !== null ? obs.time_ns / 1e9 : obs.tick * stepS;
    const dt = prevS === null ? 0 : t - prevS;
    prevS = t;
    lastS = t;
    if (obs.signals) for (const [group, row] of Object.entries(obs.signals)) signalState.set(group, row.state);

    const completedApproach = new Set();
    const completedCrosswalk = new Set();
    for (const event of frame.events ?? []) {
      eventCounts[event.type] = (eventCounts[event.type] ?? 0) + 1;
      if (event.type === "despawn" && event.agent_type !== "pedestrian") {
        counts.vehicles_completed += 1;
        {
          const gap = t - global.completions.at(-1);
          if (gap > global.best) { global.best = gap; global.bestAt = global.completions.at(-1); global.bestReasons = global.prevReasons; global.bestWreck = global.prevWreck; }
        }
        global.completions.push(t);
        completedApproach.add(approachOf(event.agent_id));
      } else if (event.type === "pedestrian_requested" && event.crosswalk_id) {
        const cw = crosswalk(event.crosswalk_id);
        cw.requested += 1;
        cw.queue.add(event.agent_id);
        cw.pending.push(event.agent_id);
        pedestrians.set(event.agent_id, { crosswalk: event.crosswalk_id, requestS: t, startS: null, cause: Object.fromEntries(CAUSES.map(c => [c, 0])) });
      } else if ((event.type === "spawn" && event.agent_type === "pedestrian") || event.type === "pedestrian_crosswalk_enter") {
        const ped = pedestrians.get(event.agent_id);
        if (ped && ped.startS === null) {
          ped.startS = t;
          const cw = crosswalk(ped.crosswalk);
          cw.started += 1;
          cw.pending = cw.pending.filter(id => id !== event.agent_id);
          cw.active = event.agent_id;
        }
      } else if (event.type === "despawn" && event.agent_type === "pedestrian" && event.crosswalk_id && pedestrians.has(event.agent_id)) {
        const cw = crosswalk(event.crosswalk_id);
        cw.queue.delete(event.agent_id);
        cw.completed += 1;
        if (cw.active === event.agent_id) cw.active = null;
        completedCrosswalk.add(event.crosswalk_id);
      }
      if (event.type === "pedestrian_overrun" || event.type === "pedestrian_crossing_overrun" ||
          (event.type === "contact" && JSON.stringify(event).includes('"ped-'))) counts.pedestrian_contacts += 1;
    }

    const wreckNow = obs.agents.some(agent => agent.wait_reason === "vehicle_disabled");
    const vehicles = obs.agents.filter(isVehicle);
    const walkers = obs.agents.filter(agent => agent.type === "pedestrian" && agent.crosswalk_id);

    // approaches
    const presentApproaches = new Map();
    for (const vehicle of vehicles) {
      const id = approachOf(vehicle.id);
      if (!presentApproaches.has(id)) presentApproaches.set(id, new Set());
      if (vehicle.wait_reason) presentApproaches.get(id).add(vehicle.wait_reason);
    }
    for (const id of new Set([...approaches.keys(), ...presentApproaches.keys(), ...completedApproach])) {
      const entry = approach(id);
      if (completedApproach.has(id)) {
        entry.completions += 1;
        if (entry.start === null) entry.start = t; // completion in the first frame of an approach: nothing to close
        entry.close(t, stallThresholdS);
      }
      const present = presentApproaches.has(id);
      if (!present) { entry.close(prevS - dt, stallThresholdS); continue; }
      if (entry.start === null) entry.start = t;
      for (const vehicle of vehicles) if (approachOf(vehicle.id) === id && vehicle.wait_reason) entry.histogram[vehicle.wait_reason] = (entry.histogram[vehicle.wait_reason] ?? 0) + 1;
      entry.lastReasons = presentApproaches.get(id);
      entry.lastWreck = wreckNow;
    }

    // crosswalks: stretch, wait causes
    const allReasons = new Set(vehicles.map(vehicle => vehicle.wait_reason).filter(Boolean));
    global.prevReasons = allReasons;
    global.prevWreck = wreckNow;
    for (const cw of crosswalks.values()) {
      const nonEmpty = cw.queue.size > 0;
      if (completedCrosswalk.has(cw.id)) {
        if (cw.stretch.start === null) cw.stretch.start = t;
        cw.stretch.close(t, stallThresholdS);
      }
      if (!nonEmpty) { cw.stretch.close(prevS - dt, stallThresholdS); continue; }
      if (cw.stretch.start === null) cw.stretch.start = t;
      for (const vehicle of vehicles) if (vehicle.wait_reason) cw.stretch.histogram[vehicle.wait_reason] = (cw.stretch.histogram[vehicle.wait_reason] ?? 0) + 1;
      cw.stretch.lastReasons = allReasons;
      cw.stretch.lastQueueNonEmpty = true;
      cw.stretch.lastWreck = wreckNow;
      const group = crosswalkSignal[cw.id];
      const cause = cw.active ? "walker_active"
        : group !== undefined && group !== "" && signalState.get(group) !== "green" ? "signal_not_green" : "vehicle_blocked";
      cw.wait_s[cause] += dt * cw.pending.length;
      for (const id of cw.pending) pedestrians.get(id).cause[cause] += dt;
    }

    // mutual waits and stuck walkers
    const waitingVehicles = vehicles.filter(vehicle => vehicle.wait_reason === "pedestrian_crossing" && stationary(vehicle));
    const stillWalkers = walkers.filter(stationary);
    const seenPairs = new Set();
    for (const vehicle of waitingVehicles) for (const walker of stillWalkers) if (linkOf(vehicle.id, walker.crosswalk_id)) seenPairs.add(`${vehicle.id}|${walker.id}`);
    for (const key of [...seenPairs, ...pairs.keys()]) {
      trackRun(pairs, key, seenPairs.has(key), t, length => {
        mutualPairsLongest = Math.max(mutualPairsLongest, length);
        if (length >= stallThresholdS - 1e-9) mutualPairs += 1;
      });
    }
    const stillIds = new Set(stillWalkers.map(walker => walker.id));
    for (const id of new Set([...stillIds, ...stuckWalkers.keys()])) trackRun(stuckWalkers, id, stillIds.has(id), t, length => { stuckLongest = Math.max(stuckLongest, length); });
    const waitIds = new Set(vehicles.filter(vehicle => vehicle.wait_reason === "pedestrian_crossing").map(vehicle => vehicle.id));
    for (const id of new Set([...waitIds, ...vehicleWaits.keys()])) trackRun(vehicleWaits, id, waitIds.has(id), t, length => { vehicleWaitLongest = Math.max(vehicleWaitLongest, length); });
  }

  function finish() {
    const end = lastS;
    // close what is still open at the last frame
    for (const entry of approaches.values()) entry.close(end, stallThresholdS);
    for (const cw of crosswalks.values()) cw.stretch.close(end, stallThresholdS);
    for (const [key, run] of pairs) {
      const length = run.last - run.start;
      mutualPairsLongest = Math.max(mutualPairsLongest, length);
      if (length >= stallThresholdS - 1e-9) mutualPairs += 1;
      pairs.delete(key);
    }
    for (const run of stuckWalkers.values()) stuckLongest = Math.max(stuckLongest, run.last - run.start);
    for (const run of vehicleWaits.values()) vehicleWaitLongest = Math.max(vehicleWaitLongest, run.last - run.start);

    let longest = global.best;
    let longestAt = global.bestAt;
    let longestReasons = global.bestReasons;
    let longestWreck = global.bestWreck;
    if (end - global.completions.at(-1) > longest) { longest = end - global.completions.at(-1); longestAt = global.completions.at(-1); longestReasons = global.prevReasons; longestWreck = global.prevWreck; }
    const stalls = [];
    if (longest >= stallThresholdS - 1e-9) {
      stalls.push({ scope: "global", id: "all", start_s: round(longestAt), end_s: round(longestAt + longest), length_s: round(longest), cause: classify(longestReasons), root: longestWreck ? "wreck_blocked" : classify(longestReasons), wait_reasons: {} });
    }
    for (const entry of approaches.values()) stalls.push(...entry.stalls);
    for (const cw of crosswalks.values()) stalls.push(...cw.stretch.stalls);

    // pending ages
    const ages = [];
    const perCrosswalk = [...crosswalks.values()].sort((a, b) => (a.id < b.id ? -1 : 1)).map(cw => {
      const mine = [...pedestrians.values()].filter(ped => ped.crosswalk === cw.id);
      const ageOf = ped => (ped.startS ?? end) - ped.requestS;
      const over = mine.filter(ped => ageOf(ped) >= pendingAgeBoundS - 1e-9);
      const primary = ped => CAUSES.reduce((best, cause) => (ped.cause[cause] > ped.cause[best] ? cause : best), CAUSES[0]);
      const capacity = over.filter(ped => primary(ped) !== "vehicle_blocked").length;
      for (const ped of mine) if (ped.startS !== null) ages.push(ageOf(ped));
      return {
        id: cw.id, longest_no_completion_s: round(cw.stretch.longest), pedestrians_requested: cw.requested, started: cw.started, completed: cw.completed,
        still_pending_at_end: mine.filter(ped => ped.startS === null).length,
        max_pending_age_s: round(mine.length ? Math.max(...mine.map(ageOf)) : 0),
        over_bound: over.length, over_bound_capacity_limited: capacity, over_bound_vehicle_limited: over.length - capacity,
        wait_seconds_by_cause: Object.fromEntries(CAUSES.map(cause => [cause, round(cw.wait_s[cause], 1)])),
      };
    });
    ages.sort((a, b) => a - b);
    const quantile = q => (ages.length ? round(ages[Math.min(ages.length - 1, Math.floor(q * ages.length))]) : null);
    const stallCauses = Object.fromEntries(STALL_CAUSES.map(cause => [cause, stalls.filter(stall => stall.cause === cause).length]));
    return {
      duration_s: round(end),
      frames,
      vehicles_completed: counts.vehicles_completed,
      longest_no_completion_s: round(longest),
      per_crosswalk: perCrosswalk,
      per_approach: [...approaches.values()].sort((a, b) => (a.id < b.id ? -1 : 1))
        .map(entry => ({ id: entry.id, longest_no_completion_s: round(entry.longest), completed: entry.completions })),
      max_pending_age_s: round(Math.max(0, ...perCrosswalk.map(row => row.max_pending_age_s))),
      pending_age_started_s: { count: ages.length, p50: quantile(0.5), p90: quantile(0.9), max: round(ages.at(-1) ?? null) },
      over_bound_pedestrians: perCrosswalk.reduce((sum, row) => sum + row.over_bound, 0),
      over_bound_vehicle_limited: perCrosswalk.reduce((sum, row) => sum + row.over_bound_vehicle_limited, 0),
      mutual_wait_pairs: mutualPairs,
      max_mutual_wait_s: round(mutualPairsLongest),
      max_stationary_walker_s: round(stuckLongest),
      max_vehicle_pedestrian_wait_s: round(vehicleWaitLongest),
      pedestrian_contacts: counts.pedestrian_contacts,
      stalls,
      stall_causes: stallCauses,
      stall_roots: Object.fromEntries([...STALL_CAUSES, "wreck_blocked"].map(root => [root, stalls.filter(stall => stall.root === root).length])),
      event_counts: eventCounts,
    };
  }
  return { push, finish };
}

/**
 * `frames`: the `type: "frame"` rows in tick order. `events`: optional flat event list (each with `tick`); when given, the events of
 * `frames[i].events` are replaced by those whose `tick` equals `frames[i].observation.tick`.
 */
export function lockupMetrics(frames, events = null, options = {}) {
  const acc = createLockupAccumulator(options);
  const byTick = new Map();
  if (events) for (const event of events) { if (!byTick.has(event.tick)) byTick.set(event.tick, []); byTick.get(event.tick).push(event); }
  for (const frame of frames) acc.push(events ? { ...frame, events: byTick.get(frame.observation.tick) ?? [] } : frame);
  return acc.finish();
}
