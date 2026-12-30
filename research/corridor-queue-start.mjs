import { isRed } from "./signal-timeline.mjs";
import { createHash } from "node:crypto";

import { createEngineStream, engineUniform } from "../library/behaviour/index.js";
import { requireLegacyFlag } from "../physics/behaviour-legacy.js";
import { START_RULE_CONSTANTS, START_RULE_FUNCTIONS } from "./amit-signal-motion.mjs";
import { traitFraction } from "./corridor-trait-draw.mjs";
import { compileDirectedLine, inferredFront } from "./directed-line-observer.mjs";
import { isRecord, requireValid } from "./road-map.mjs";

/** The trait salt of the start-delay draw (plan Task 17): u = traitFraction(seed, agent id, "queue_start"). */
export const QUEUE_START_SALT = "queue_start";
export const LOGNORMAL_POSITION_MODE = "lognormal-position-v1";
/** The release bases of lognormal-position-v1: the head from green, a follower from its leader's detection, or lost. */
export const START_RELEASE_BASES = ["green", "leader_detection", "leader_lost"];

/** queue_start_release events counted by base ({ green, leader_detection, leader_lost }); other events are ignored. */
export function countStartReleases(events) {
  const counts = Object.fromEntries(START_RELEASE_BASES.map(base => [base, 0]));
  for (const event of events) {
    if (event.type !== "queue_start_release") continue;
    if (!(event.base in counts)) throw new Error(`Unknown queue start release base: ${event.base}`);
    counts[event.base]++;
  }
  return counts;
}
const CONFIRMED_ONSET_RULE = "confirmed-onset-v1";
const POSITION_GROUPS = ["1", "2-4", "5+"];
/** Queue-position groups of spec §5.3 ({1, 2–4, ≥5}), as research/amit-signal-motion.mjs positionGroup. */
const positionGroup = position => (position === 1 ? "1" : position <= 4 ? "2-4" : "5+");
/** The start window's distance tolerance of the field audit (research/amit-signal-motion.mjs TOLERANCE_M). */
const WINDOW_TOLERANCE_M = 1e-4;
const sameKeys = (value, keys) => isRecord(value) && Object.keys(value).sort().join() === [...keys].sort().join();
const compareIds = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** `context.legacy` is the required behaviour legacy flag ("pre-g27" true), resolved by the world (P1b-T2e). */
export function compileQueueStartResponse(settings, profiles, dt, duration, tolerance, context = {}) {
  const legacy = requireLegacyFlag(context.legacy);
  if (settings === undefined) return null;
  if (settings?.mode === LOGNORMAL_POSITION_MODE) return compileLognormalPosition(settings, profiles, dt, duration, tolerance, context);
  const { mode, seed, distance_m: distance, by_type_s: ranges } = settings ?? {};
  requireValid(isRecord(settings) && (mode === "signal_head" || mode === "signal_queue") && Number.isSafeInteger(seed) &&
    Number.isFinite(distance) && distance > 0 && isRecord(ranges) && Object.keys(ranges).length > 0,
  "Invalid corridor queue start response");
  const byType = new Map(Object.entries(ranges));
  for (const [type, range] of byType) {
    requireValid(profiles.has(type) && Array.isArray(range) && range.length === 2 &&
      Number.isFinite(range[0]) && Number.isFinite(range[1]) && range[0] >= 0 && range[1] >= range[0] &&
      Number.isSafeInteger(duration + Math.ceil(range[1] / dt)), `Invalid queue start response range for ${type}`);
    byType.set(type, [...range]);
  }
  const stream = legacy ? null : createEngineStream({ engine: "corridor", seed });

  return function planStart(agent, motion) {
    const range = byType.get(agent.type);
    if (!range || agent.speed !== 0) return null;
    const pending = agent.queueStart;
    const eligibleWait = agent.wait === "signal" || (mode === "signal_queue" && agent.wait === "queue");
    if (!pending && !eligibleWait) return null;
    const front = agent.position + agent.profile.length / 2;
    const next = agent.route.transitions.find(row => row.entry >= front - tolerance);
    if (!next || next.entry - front > distance) return null;
    const movement = next.movementId;
    const signal = motion.permits.get(movement)?.groupId;
    if (signal === undefined || motion.traffic.signals[signal].state !== "green") return null;
    if (pending?.movement === movement) return motion.tick < pending.readyTick ? { state: pending } : null;
    if (!eligibleWait) return null;
    const [minimum, maximum] = range;
    if (maximum === 0) return null;
    // A stable driver trait makes releases independent of the order in which agents are advanced. "off" draws it under its
    // own purpose, so it is no longer the red-entry willingness draw (G27 1b D11, 隱含第 19 條).
    const fraction = minimum === maximum ? 0 : legacy ? createHash("sha256").update(JSON.stringify([seed, agent.id])).digest().readUInt32LE() / 2 ** 32
      : engineUniform(stream, "engine.corridor.queue_start_uniform", agent.id, []);
    const delay = Math.ceil((minimum + fraction * (maximum - minimum)) / dt);
    if (!delay) return null;
    return { state: { movement, readyTick: motion.tick + delay }, delay };
  };
}

export function recordQueueStartResponse(plan, agentId, events) {
  if (!plan) return null;
  if (plan.delay !== undefined) {
    events.push({ type: "queue_start_wait", agent_id: agentId, movement_id: plan.state.movement, delay_ticks: plan.delay });
  }
  return plan.state;
}

/**
 * lognormal-position-v1 (G15 plan Task 17; spec §5.3 model 1; plan R13, R14 as amended in Tasks 15+16):
 * `{ mode, seed, distance_m, trigger: { rule: "confirmed-onset-v1", min_step_m: 0.02, min_intervals: 3, interval_s, jitter_m },
 * cells: { "<type>:<group>": { quantiles_s } } }`.
 *
 * At the pregreen frame P of a red-preceded green G = P + 1 (the field audit's admission frame), for each stop line of the
 * group, the core builds the field audit's leader pool from its own frame poses: every vehicle whose front lies between
 * the stop line and `distance_m` upstream of it, plus stop-line straddlers (front over, rear upstream). Candidates are the
 * pool vehicles whose own next stop line and group are these, whose type has cells, and that pass the queued test over the
 * standing window before P. The leader chain (START_RULE_FUNCTIONS.leaderOf over every pool body ahead, nearest-first by
 * front) fixes each candidate's position: 1 without a leader, else its leader's position + 1. Each candidate draws
 * u = traitFraction(seed, id, "queue_start") and delay ticks ceil(quantiles_s[floor(u·K)] / dt) from its
 * `<type>:<group>` cell. The head is held until G + delay; a follower until its leader's confirmed-onset detection tick +
 * delay. The trigger runs online and causally: every pool member's front distance is stepped through
 * START_RULE_FUNCTIONS.trigger (confirmedOnsetStep) on each frame from G on, sampled at `interval_s`, which must equal the
 * step (the field frame interval, research/amit-trajectories.mjs:7; no resampling is defined for other steps). A leader
 * that leaves the world or loses its track before confirming releases its follower `delay` ticks after the tick the loss is
 * seen ([assumed], Task 17; the field audit has no row for it: no_leader_trigger). The window ends with the green.
 *
 * Geometry is the field audit's: the stop line is the map stop line, the approach direction the incoming lane's last
 * segment, the front inferredFront() of the frame pose, and distance the perpendicular distance of compileDirectedLine.
 * Every body is in one channel per stop line; lateral overlap separates lanes. State lives on the agent (agent.queueStart):
 * `{ trace, traceStop, window }`, rebuilt each tick by `planStart.observe` before motion, so planning is independent of the
 * order in which agents are advanced and of the execution path.
 */
function compileLognormalPosition(settings, profiles, dt, duration, tolerance, { map, permits, stepNs, legacy } = {}) {
  requireLegacyFlag(legacy);
  const fail = message => requireValid(false, `Invalid corridor queue start response: ${message}`);
  const { seed, distance_m: distance, trigger, cells } = settings;
  if (!sameKeys(settings, ["mode", "seed", "distance_m", "trigger", "cells"])) fail("lognormal-position-v1 takes mode, seed, distance_m, trigger and cells");
  if (!Number.isSafeInteger(seed) || !Number.isFinite(distance) || !(distance > 0)) fail("seed must be an integer and distance_m positive");
  if (!sameKeys(trigger, ["rule", "min_step_m", "min_intervals", "interval_s", "jitter_m"]) || trigger.rule !== CONFIRMED_ONSET_RULE) {
    fail(`trigger must be { rule: "${CONFIRMED_ONSET_RULE}", min_step_m, min_intervals, interval_s, jitter_m }`);
  }
  if (trigger.min_step_m !== START_RULE_CONSTANTS.min_step_m || trigger.min_intervals !== START_RULE_CONSTANTS.min_intervals) {
    fail(`the confirmed-onset trigger is min_step_m ${START_RULE_CONSTANTS.min_step_m} and min_intervals ${START_RULE_CONSTANTS.min_intervals} (research/amit-signal-motion.mjs)`);
  }
  if (!Number.isSafeInteger(stepNs) || !Number.isFinite(trigger.interval_s) || Math.round(trigger.interval_s * 1e9) !== stepNs) {
    fail(`trigger interval_s ${trigger.interval_s} must equal the step ${stepNs} ns (the trigger samples every tick; no resampling is defined)`);
  }
  const jitter = trigger.jitter_m;
  if (!Number.isFinite(jitter) || jitter < 0) fail("trigger jitter_m must be finite and nonnegative");
  if (!isRecord(cells) || !Object.keys(cells).length) fail("cells must name at least one <type>:<group> cell");
  const tables = new Map();
  for (const [key, cell] of Object.entries(cells)) {
    const [type, group, ...rest] = key.split(":");
    if (rest.length || !profiles.has(type) || !POSITION_GROUPS.includes(group)) fail(`unknown cell ${key}`);
    const values = cell?.quantiles_s;
    if (!sameKeys(cell, ["quantiles_s"]) || !Array.isArray(values) || !values.length ||
        !values.every((value, i) => Number.isFinite(value) && value >= 0 && (i === 0 || value >= values[i - 1])) ||
        !Number.isSafeInteger(duration + Math.ceil(values.at(-1) / dt))) {
      fail(`cell ${key} must be { quantiles_s } with a nondecreasing list of finite nonnegative seconds`);
    }
    tables.set(key, [...values]);
  }
  for (const type of new Set([...tables.keys()].map(key => key.split(":")[0]))) {
    for (const group of POSITION_GROUPS) if (!tables.has(`${type}:${group}`)) fail(`${type} has no ${type}:${group} cell`);
  }
  const types = new Set([...tables.keys()].map(key => key.split(":")[0]));

  // Stop lines by id, with the approach direction of their lane, and the stop lines of each signal group.
  const lanes = new Map((map?.lanes ?? []).map(lane => [lane.id, lane]));
  const stopRows = new Map((map?.stop_lines ?? []).map(stop => [stop.id, stop]));
  const stops = new Map();
  const groupStops = new Map();
  for (const permit of permits?.values() ?? []) {
    const stop = stopRows.get(permit.stopId);
    if (!stop) continue;
    if (!stops.has(stop.id)) {
      const line = lanes.get(stop.lane_id)?.centerline_m;
      const [a, b] = line.slice(-2);
      const norm = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const u = [(b[0] - a[0]) / norm, (b[1] - a[1]) / norm];
      stops.set(stop.id, { id: stop.id, u, line: compileDirectedLine({ id: stop.id, line_m: stop.line_m, direction_xy: u }) });
    }
    const rows = groupStops.get(permit.groupId) ?? [];
    if (!rows.includes(stop.id)) rows.push(stop.id);
    groupStops.set(permit.groupId, rows);
  }
  const standing = Math.round(START_RULE_CONSTANTS.standing_window_s * 1e9 / stepNs);
  const { trigger: stepTrigger, leaderOf, queued } = START_RULE_FUNCTIONS;

  function ownStop(agent, motion) {
    const front = agent.position + agent.profile.length / 2;
    const next = agent.route.transitions.find(row => row.entry >= front - tolerance);
    const permit = next && motion.permits.get(next.movementId);
    if (!permit || !stops.has(permit.stopId)) return null;
    return { stopId: permit.stopId, groupId: permit.groupId, movementId: next.movementId, routeGap: next.entry - front };
  }

  function planStart(agent, motion) {
    const state = motion.queueStartStates?.get(agent.id);
    const window = state?.window;
    if (!window?.candidate || motion.tick < window.greenTick) return null;
    if (window.readyTick !== null && motion.tick >= window.readyTick) return null;
    return { state };
  }

  /**
   * The pre-motion pass of one step: `agents` are the vehicles of frame `motion.tick`, `nextSignals` the signal states of
   * the next tick (its green onsets open windows), `frameAgentOf` the frame snapshot of an agent. Returns the agents' new
   * start states by id; publishes queue_start_position and queue_start_release events.
   */
  planStart.observe = function observe(agents, motion, nextSignals, events, frameAgentOf) {
    const tick = motion.tick;
    const signals = motion.traffic.signals;
    const frames = new Map();
    const frameOf = agent => {
      if (!frames.has(agent.id)) frames.set(agent.id, frameAgentOf(agent));
      return frames.get(agent.id);
    };
    const distanceTo = (agent, stop) => {
      const frame = frameOf(agent);
      const xy = inferredFront(frame);
      return xy ? stop.line.project([...xy, frame.position_m[2]]).distance : null;
    };
    const states = new Map();
    const owns = new Map();
    for (const agent of agents) {
      const old = agent.queueStart ?? null;
      const own = ownStop(agent, motion);
      owns.set(agent.id, own);
      let trace;
      // The trace covers every vehicle that can pass the queued test at a pregreen frame (front within distance_m + J of
      // its stop line); the route-distance gate with 1 m to spare ([assumed]) only skips the pose of far vehicles.
      if (own && own.routeGap <= distance + jitter + 1) {
        const d = distanceTo(agent, stops.get(own.stopId));
        if (d !== null && d >= -(distance + jitter) - WINDOW_TOLERANCE_M) {
          const kept = old?.traceStop === own.stopId && old.trace?.at(-1)?.[0] === tick - 1 ? old.trace : [];
          trace = [...kept, [tick, d]].slice(-(standing + 1));
        }
      }
      let window = old?.window;
      if (window && signals[window.groupId]?.state !== "green") window = undefined;
      if (window) {
        const state = { ...window.trigger };
        stepTrigger(state, distanceTo(agent, stops.get(window.stopId)), tick, jitter);
        window = { ...window, trigger: state };
      }
      states.set(agent.id, trace || window ? { ...(trace && { trace, traceStop: own.stopId }), ...(window && { window }) } : null);
    }

    // Followers whose leader has confirmed (or is gone) get their release tick, counted from the leader's detection.
    for (const [id, state] of states) {
      const window = state?.window;
      if (!window?.candidate || window.readyTick !== null) continue;
      const leader = states.get(window.leaderId)?.window;
      let base, baseTick;
      if (!leader || leader.key !== window.key || leader.trigger.lost) [base, baseTick] = ["leader_lost", tick];
      else if (leader.trigger.detection !== null) [base, baseTick] = ["leader_detection", leader.trigger.detection];
      else continue;
      const readyTick = baseTick + window.delayTicks;
      state.window = { ...window, readyTick };
      events.push({ type: "queue_start_release", agent_id: id, movement_id: window.movementId, base, base_tick: baseTick, ready_tick: readyTick });
    }

    // Green onsets at the next tick open a window per stop line of the group, admitted from this (pregreen) frame.
    for (const [groupId, stopIds] of groupStops) {
      if (!isRed(signals[groupId]?.state) || nextSignals[groupId]?.state !== "green") continue;
      const greenTick = tick + 1;
      for (const stopId of stopIds) {
        const stop = stops.get(stopId);
        const [ux, uy] = stop.u;
        const key = `${stopId}@${greenTick}`;
        const pool = [];
        for (const agent of agents) {
          if (agent.type === "pedestrian") continue;
          const frame = frameOf(agent);
          const xy = inferredFront(frame);
          if (!xy) continue;
          const d = stop.line.project([...xy, frame.position_m[2]]).distance;
          if (d < -distance - WINDOW_TOLERANCE_M) continue;
          let candidate = false;
          if (d > WINDOW_TOLERANCE_M) {
            const rear = [2 * frame.position_m[0] - xy[0], 2 * frame.position_m[1] - xy[1], frame.position_m[2]];
            if (!(stop.line.project(rear).distance < -WINDOW_TOLERANCE_M)) continue;
          } else {
            const own = owns.get(agent.id);
            candidate = own?.stopId === stopId && own.groupId === groupId && types.has(agent.type) &&
              queued(states.get(agent.id)?.trace ?? [], { jitterM: jitter, fromTick: tick - standing, toTick: tick }, frame);
          }
          const lon = xy[0] * ux + xy[1] * uy;
          pool.push({ id: agent.id, agent, d, candidate, channel: 0, front: lon, rear: lon - frame.length_m,
            lateral: -frame.position_m[0] * uy + frame.position_m[1] * ux, width: frame.width_m });
        }
        pool.sort((a, b) => b.front - a.front || compareIds(a.id, b.id));
        const placed = [];
        const positions = new Map();
        for (const body of pool) {
          const found = leaderOf(body, placed);
          const position = found ? positions.get(found.id) + 1 : 1;
          positions.set(body.id, position);
          placed.push(body);
          const previous = states.get(body.id);
          // A vehicle in two pools opened at this tick keeps the one it is a candidate of (else the first).
          if (previous?.window?.greenTick === greenTick && (previous.window.candidate || !body.candidate)) continue;
          const window = { key, groupId, stopId, greenTick, candidate: body.candidate, position, leaderId: found?.id ?? null,
            trigger: { tick, distance: body.d, run: 0, runTick: null, runDistance: null, onset: null, detection: null, lost: false },
            movementId: null, delayTicks: null, readyTick: null };
          if (body.candidate) {
            const table = tables.get(`${body.agent.type}:${positionGroup(position)}`);
            const delayS = table[Math.floor(traitFraction(seed, body.id, QUEUE_START_SALT, { legacy }) * table.length)];
            window.movementId = owns.get(body.id).movementId;
            window.delayTicks = Math.ceil(delayS / dt);
            if (!found) window.readyTick = greenTick + window.delayTicks;
            events.push({ type: "queue_start_position", agent_id: body.id, movement_id: window.movementId, stop_line_id: stopId,
              green_tick: greenTick, position, position_group: positionGroup(position), leader_id: window.leaderId,
              delay_s: delayS, delay_ticks: window.delayTicks });
            if (!found) events.push({ type: "queue_start_release", agent_id: body.id, movement_id: window.movementId, base: "green",
              base_tick: greenTick, ready_tick: window.readyTick });
          }
          states.set(body.id, { ...(previous ?? {}), window });
        }
      }
    }
    return states;
  };
  return planStart;
}
