// v0.9 Task 17: the frame observer of the G21 field rerun (registered in docs/superpowers/research/2026-12-09-v09-rules-register.md, "T17 登記").
// Pure: it takes the frames of a C++ core run (`observation` with the full signal map and the frame's events) and returns aggregates only.
//   hard gate (T17-4)   every valid vehicle, every tick whose previous tick is also observed: d = (v(t-1) - v(t)) / dt against the braking
//                       capability c = grip * min(b, 0.92 * 9.81) (native/core/world/world.cpp:41-46); gate: d <= c + 1e-9.
//   yellow onset (T17-5) the tick the stop line's signal group goes from a non-yellow state to yellow; the vehicles before the line (front inside
//                       the approach window and at most 1e-4 m past the line) that are stationary (speed <= 0.5 m/s).
//   watched vehicles (T17-6) per-vehicle summaries.
// Nothing here reads field data; the field metrics and the event tally live in research/v09/g21-rerun.mjs.
import { approachWindow } from "../amit-corridor-geometry.mjs";
import { compileDirectedLine, inferredFront } from "../directed-line-observer.mjs";

/** K-510 / T17-4: the tolerance of the gate ([assumption]: floating-point summation error bound). */
export const GATE_TOLERANCE = 1e-9;
/** native/core/world/world.cpp:41 kDryBrakingLimitMps2. */
export const DRY_BRAKING_LIMIT_MPS2 = 0.92 * 9.81;
/** research/amit-signal-motion.mjs:5 STOPPED_MPS (T13-7a). */
export const STOPPED_MPS = 0.5;
/** CPR section P2 judgement tolerance for "at the stop line" (0.05 m). */
export const ON_LINE_M = 0.05;
/** The strictly-zero speed bound of the secondary count (T17-5 (i)). */
export const STRICT_ZERO_MPS = 1e-9;
/** The approach-window tolerance and the "not past the line" bound of T17-5 (the same 1e-4 as research/amit-signal-motion.mjs TOLERANCE_M). */
export const LINE_TOLERANCE_M = 1e-4;
/** native/core/world/profile.h corridor_profiles(): the class max braking (braking_mps2 of the two classes of a G15 package). */
export const CLASS_BRAKING_MPS2 = Object.freeze({ car: 4.0, motorcycle: 3.5 });

const finite = v => typeof v === "number" && Number.isFinite(v);

/**
 * The braking capability by class for a run: the class table, overridden by the `max_decel_mps2` class rows of `behaviourSet` (closed_loop.behaviour_set).
 * A row with a nonzero sigma would be a per-vehicle draw, which this table cannot represent: refused. Returns `(type) => capability`; grip is 1
 * (T17-4: the package has no weather and no surface patches, which `assertNoWeather` checks).
 */
export function capabilityFor(behaviourSet = null, grip = 1) {
  const braking = { ...CLASS_BRAKING_MPS2 };
  for (const entry of behaviourSet?.parameter_set?.entries ?? []) {
    if (entry.quantity !== "max_decel_mps2") continue;
    // the compiled row (compileV09) names its class by sourceLevel/sourceKey; the parameter-set row by level/key
    const level = entry.sourceLevel ?? entry.level;
    const key = entry.sourceKey ?? entry.key;
    if (level !== "class") throw new Error(`g21: max_decel_mps2 row of level ${level} is not a class row`);
    const spread = entry.sigma !== 0 && entry.sigma !== undefined;
    const loaded = [entry.loadings, entry.gamma, entry.gammaSigma, entry.delta].some(o => o && Object.keys(o).length > 0);
    if (spread || loaded) throw new Error(`g21: max_decel_mps2 of ${key} varies per vehicle (sigma ${entry.sigma}, loadings/gamma set: ${loaded}): a per-vehicle draw`);
    braking[key] = entry.median;
  }
  return type => {
    const b = braking[type];
    if (!finite(b)) throw new Error(`g21: no braking value for class ${type}`);
    return grip * Math.min(b, DRY_BRAKING_LIMIT_MPS2);
  };
}

/** The scenario must have no weather and no surface drying (grip 1); `closedLoop` is the closed_loop handed to the core. */
export function assertNoWeather(closedLoop) {
  for (const key of ["weather", "surface_drying", "surface_patches"]) {
    if (closedLoop?.[key] !== undefined && closedLoop[key] !== null) throw new Error(`g21: closed_loop.${key} is set; the gate assumes grip 1`);
  }
}

/** Planar speed of a frame agent, or null. */
export function speedOf(agent) {
  const v = agent?.velocity_mps;
  if (!Array.isArray(v) || !v.every(finite)) return null;
  return Math.hypot(v[0], v[1]);
}

/**
 * v10 T3 (design 11.3): speed of a frame agent along its heading (yaw_rad), or null. A sideways move of a filtering rider (0.8 m/s) is not braking,
 * so the along-heading gate is the hard gate of the v10 report; the planar speed above stays the default measure.
 */
export function alongHeadingSpeedOf(agent) {
  const v = agent?.velocity_mps;
  const yaw = agent?.yaw_rad;
  if (!Array.isArray(v) || !v.every(finite) || !finite(yaw)) return null;
  return v[0] * Math.cos(yaw) + v[1] * Math.sin(yaw);
}

/**
 * The observer. `monitoring` = closed_loop.study.monitoring (stop and upstream lines, signal_group_id), `stepNs`, `capability` = `capabilityFor(...)`,
 * `watch` = vehicle ids to summarise. `observe(frame, events)` is the `onFrame` callback of junctionCppRun; `result()` the aggregates.
 */
export function createG21Observer({ monitoring, stepNs, capability, watch = [], alongHeading = false }) {
  const dt = stepNs / 1e9;
  const groupId = monitoring.signal_group_id;
  if (!groupId) throw new Error("g21: the monitoring block has no signal_group_id");
  const nearStop = approachWindow(monitoring.upstream, monitoring.stop, LINE_TOLERANCE_M);
  const line = compileDirectedLine(monitoring.stop);
  const watching = new Set(watch);
  const previous = new Map(); // id -> { tick, speed }
  // v10 T3: with `alongHeading` the gate is evaluated a second time on the speed along the heading and reported as `gate_along_heading`;
  // `gate` and everything else stay the planar measure, byte-identical to a run without the option.
  const along = alongHeading ? { previous: new Map(), observations: 0, violations: 0, rows: [], maxRatio: { ratio: -Infinity, agent_id: null, tick: null, decel_mps2: null, capability_mps2: null } } : null;
  let previousState;
  let framesSeen = 0;
  let decelObservations = 0;
  let maxRatio = { ratio: -Infinity, agent_id: null, tick: null, decel_mps2: null, capability_mps2: null };
  let maxDecel = { decel_mps2: -Infinity, agent_id: null, tick: null, capability_mps2: null };
  let violations = 0;
  const violationRows = [];
  const onsets = [];
  const watched = new Map([...watching].map(id => [id, { agent_id: id, present: false, ticks: 0, max_decel_mps2: -Infinity, max_decel_tick: null, max_ratio: -Infinity,
    first_stationary_tick: null, first_stationary_front_to_line_m: null, first_stationary_signal: null, at_yellow_onset: [] }]));
  const capabilityChecks = { checked: 0, mismatches: [] };
  const stationaryNow = new Set(); // ids stationary at the previous tick: the first stationary tick of a watched vehicle

  function frontDistance(agent) {
    const xy = inferredFront(agent);
    if (!xy) return null;
    return { xy, distance: line.project([xy[0], xy[1], agent.position_m[2]]).distance };
  }

  return {
    observe(frame, events = []) {
      const { tick, agents } = frame;
      framesSeen++;
      const state = frame.signals?.[groupId]?.state;
      const typeOf = new Map();
      // 1. the gate
      for (const agent of agents) {
        if (agent.valid !== true || agent.type === "pedestrian") continue;
        typeOf.set(agent.id, agent.type);
        const speed = speedOf(agent);
        if (speed === null) continue;
        const before = previous.get(agent.id);
        if (before && before.tick === tick - 1) {
          const decel = (before.speed - speed) / dt;
          const cap = capability(agent.type);
          decelObservations++;
          const ratio = decel / cap;
          if (ratio > maxRatio.ratio) maxRatio = { ratio, agent_id: agent.id, tick, decel_mps2: decel, capability_mps2: cap };
          if (decel > maxDecel.decel_mps2) maxDecel = { decel_mps2: decel, agent_id: agent.id, tick, capability_mps2: cap };
          if (decel > cap + GATE_TOLERANCE) { violations++; if (violationRows.length < 20) violationRows.push({ agent_id: agent.id, tick, decel_mps2: decel, capability_mps2: cap }); }
          const row = watched.get(agent.id);
          if (row) {
            if (decel > row.max_decel_mps2) { row.max_decel_mps2 = decel; row.max_decel_tick = tick; }
            row.max_ratio = Math.max(row.max_ratio, ratio);
          }
        }
        previous.set(agent.id, { tick, speed });
        if (along) {
          const alongSpeed = alongHeadingSpeedOf(agent);
          if (alongSpeed !== null) {
            const was = along.previous.get(agent.id);
            if (was && was.tick === tick - 1) {
              const decel = (was.speed - alongSpeed) / dt;
              const cap = capability(agent.type);
              along.observations++;
              if (decel / cap > along.maxRatio.ratio) along.maxRatio = { ratio: decel / cap, agent_id: agent.id, tick, decel_mps2: decel, capability_mps2: cap };
              if (decel > cap + GATE_TOLERANCE) { along.violations++; if (along.rows.length < 20) along.rows.push({ agent_id: agent.id, tick, decel_mps2: decel, capability_mps2: cap }); }
            }
            along.previous.set(agent.id, { tick, speed: alongSpeed });
          }
        }
        const row = watched.get(agent.id);
        if (row) {
          row.present = true;
          row.ticks++;
          if (speed <= STOPPED_MPS && row.first_stationary_tick === null) {
            const front = frontDistance(agent);
            row.first_stationary_tick = tick;
            row.first_stationary_front_to_line_m = front ? front.distance : null;
            row.first_stationary_signal = state ?? null;
          }
        }
      }
      for (const [id, row] of previous) if (row.tick < tick) previous.delete(id);
      if (along) for (const [id, row] of along.previous) if (row.tick < tick) along.previous.delete(id);
      stationaryNow.clear();
      // 2. event capability cross-check
      for (const event of events) {
        if (!finite(event.capability_mps2) || typeof event.agent_id !== "string") continue;
        const type = typeOf.get(event.agent_id);
        if (type === undefined) continue;
        capabilityChecks.checked++;
        const expected = capability(type);
        if (Math.abs(expected - event.capability_mps2) > 1e-12) {
          if (capabilityChecks.mismatches.length < 10) capabilityChecks.mismatches.push({ agent_id: event.agent_id, type, tick, event_capability_mps2: event.capability_mps2, table_capability_mps2: expected, event_type: event.type });
        }
      }
      // 3. yellow onset
      if (state === "yellow" && previousState !== undefined && previousState !== "yellow") {
        const rows = [];
        for (const agent of agents) {
          if (agent.valid !== true || agent.type === "pedestrian") continue;
          const front = frontDistance(agent);
          const speed = speedOf(agent);
          if (!front || speed === null) continue;
          if (!nearStop(front.xy[0], front.xy[1]) || front.distance > LINE_TOLERANCE_M) continue;
          rows.push({ agent_id: agent.id, type: agent.type, front_to_line_m: front.distance, speed_mps: speed });
          const row = watched.get(agent.id);
          if (row) row.at_yellow_onset.push({ tick, front_to_line_m: front.distance, speed_mps: speed, in_window: true });
        }
        for (const [id, row] of watched) if (row.present && !rows.some(r => r.agent_id === id)) {
          const agent = agents.find(a => a.id === id && a.valid === true);
          if (agent) { const front = frontDistance(agent); row.at_yellow_onset.push({ tick, front_to_line_m: front ? front.distance : null, speed_mps: speedOf(agent), in_window: false }); }
        }
        const stationary = rows.filter(r => r.speed_mps <= STOPPED_MPS);
        onsets.push({ tick, in_window: rows.length, stationary: stationary.length,
          strictly_zero: stationary.filter(r => r.speed_mps < STRICT_ZERO_MPS).length,
          on_line: stationary.filter(r => Math.abs(r.front_to_line_m) <= ON_LINE_M).length,
          stationary_vehicles: stationary.map(r => ({ agent_id: r.agent_id, type: r.type, front_to_line_m: r.front_to_line_m, speed_mps: r.speed_mps })) });
      }
      previousState = state;
    },
    result() {
      const stationaryRows = onsets.flatMap(o => o.stationary_vehicles);
      return {
        frames: framesSeen,
        dt_s: dt,
        gate: {
          decel_observations: decelObservations,
          max_ratio: maxRatio.ratio === -Infinity ? null : maxRatio,
          max_decel: maxDecel.decel_mps2 === -Infinity ? null : maxDecel,
          violations,
          violation_rows: violationRows,
          passes: violations === 0,
          tolerance: GATE_TOLERANCE,
        },
        ...(along ? { gate_along_heading: { measure: "speed along yaw_rad", decel_observations: along.observations,
          max_ratio: along.maxRatio.ratio === -Infinity ? null : along.maxRatio, violations: along.violations, violation_rows: along.rows,
          passes: along.violations === 0, tolerance: GATE_TOLERANCE } } : {}),
        capability_event_check: capabilityChecks,
        yellow: {
          onsets: onsets.length,
          in_window: onsets.reduce((s, o) => s + o.in_window, 0),
          stationary: onsets.reduce((s, o) => s + o.stationary, 0),
          strictly_zero: onsets.reduce((s, o) => s + o.strictly_zero, 0),
          on_line: onsets.reduce((s, o) => s + o.on_line, 0),
          distinct_vehicles: new Set(stationaryRows.map(r => r.agent_id)).size,
          stationary_vehicle_ids: [...new Set(stationaryRows.map(r => r.agent_id))].sort(),
          per_onset: onsets.map(({ stationary_vehicles: _rows, ...rest }) => rest),
          stationary_vehicles: stationaryRows,
        },
        watched: [...watched.values()].map(row => ({ ...row, max_decel_mps2: row.max_decel_mps2 === -Infinity ? null : row.max_decel_mps2, max_ratio: row.max_ratio === -Infinity ? null : row.max_ratio })),
      };
    },
  };
}
