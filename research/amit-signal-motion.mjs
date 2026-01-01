import { approachWindow } from "./amit-corridor-geometry.mjs";
import { compileDirectedLine, inferredFront } from "./directed-line-observer.mjs";
import { continuousGreenWindows } from "./green-discharge-comparison.mjs";

const SECOND_NS = 1e9;
const STOPPED_MPS = 0.5;
const MIN_ADVANCE_M = 0.02;
const ADVANCE_INTERVALS = 3;
/** Queue-position groups of spec §5.3 ({1, 2–4, ≥5}, Salles 2020 via the study §1.4). */
const positionGroup = position => (position === 1 ? "1" : position <= 4 ? "2-4" : "5+");
const compareIds = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** The standing window of the jitter rows: the second before green (G15 Task 15 fix round 1). */
const STANDING_WINDOW_S = 1;
const TOLERANCE_M = 1e-4;

/**
 * Starts (G15 Task 15; fix rounds 1 and 2, rulings in .superpowers/sdd/2026-11-24-car-parity-p0-p3/progress.md). With
 * `start`, the audit also returns a start row for every queued vehicle of each red-preceded green; `cycles` is exactly
 * what it is without `start` (the first-vehicle rows keep their own window, admission and unconfirmed 3-interval onset).
 * `start = { jitter_m, window_m, channelOf, trigger, leaderOf, queued, include?, standing_window_s? }`. The three
 * functions are the shared start rule (START_RULE_FUNCTIONS, handed to field and model runs alike by parity/amit-run.mjs
 * startOptions; binding on plan Task 17):
 * - Candidates: valid agents admitted by `start.include(agent, timeNs)` (default all) with the pregreen front between
 *   the stop line and `window_m` upstream of it (perpendicular distance; for G15 the clip's I3 insertion offset L) that
 *   are queued: `queued` (queuedAtGreen), net front displacement over the `standing_window_s` (1 s) before green at most
 *   jitter_m, with the frames at both ends observed. There is no lateral bound: the movement filter is `include`.
 *   Motorcycles that crossed the stop line on red and wait downstream of it are outside the window and have no start row.
 * - Confirmed onset: `trigger` (confirmedOnsetStep), R14 as amended. An advancing run (consecutive intervals each
 *   advancing ≥ 0.02 m, counted from the pregreen frame) is confirmed at the first tick at which it has at least three
 *   intervals and its net advance since the run's first frame exceeds jitter_m, the site's standing-jitter amplitude
 *   ([derived], research/fixtures/g15/standing-jitter.json). `onset_s` is the run's first frame, `detection_s` the
 *   confirming tick, both from green. A run that breaks first is discarded; a track gap first ends the search.
 * - Leader: `leaderOf` (findLeader) over every tracked vehicle physically ahead, any movement or class except pedestrians,
 *   whose pregreen front is inside the same start window or whose body straddles the stop line (front over it, rear
 *   upstream of it; such a vehicle is never a candidate). A vehicle wholly downstream of the line is not in the pool (the
 *   leader pool; start candidates or not, queued or not): the
 *   nearest one in the same channel with longitudinal precedence (its rear, front − length_m along the approach direction,
 *   not behind the follower's front) and lateral body overlap (|Δlat| of the centres across the approach direction <
 *   (w_f + w_l) / 2, no allowance). A non-candidate leader's onset uses the same trigger. No leader: a head, counted from
 *   green. `position` is the depth of the leader chain through every vehicle of the pool; `leader_start` says whether the
 *   leader has a start row. A follower's response counts from `leader_trigger_s`, its leader's detection tick.
 * - Channel: `channelOf({ agent_id, line_fraction }, stop)`, with the line fraction where the front's line along the
 *   approach direction meets the stop line, so a deep queue on a skewed approach keeps its lane's band.
 * - `standing`: per candidate, the largest backward displacement of its front over spans of at most three intervals in the
 *   standing window up to and including the pregreen frame (null unless every frame of it is observed), the input of the
 *   jitter amplitude (parity/cli.mjs jitter). A vehicle does not reverse, so a backward step is position noise.
 */

/**
 * One frame of the confirmed-onset trigger (R14 as amended): `state` = { tick, distance, run, runTick, runDistance, onset,
 * detection, lost } with tick and distance the last observed frame (distance to the stop line, negative upstream).
 * `distance` null or a skipped tick loses the track. Mutates `state`; a confirmed or lost state is left alone.
 */
export function confirmedOnsetStep(state, distance, tick, jitterM) {
  if (state.onset !== null || state.lost) return;
  if (distance === null || tick !== state.tick + 1) {
    state.lost = true;
    return;
  }
  if (distance - state.distance >= MIN_ADVANCE_M - 1e-8) {
    if (state.run === 0) { state.runTick = state.tick; state.runDistance = state.distance; }
    state.run++;
    if (state.run >= ADVANCE_INTERVALS && distance - state.runDistance > jitterM) { state.onset = state.runTick; state.detection = tick; }
  } else {
    state.run = 0;
  }
  state.distance = distance;
  state.tick = tick;
}

/**
 * The queued test (fix round 2): `trace` = [[tick, distance], ...] of one vehicle; queued when it holds frames at `fromTick`
 * and `toTick` (the second before green and the pregreen frame) whose distances differ by at most jitterM. The audit also
 * passes the agent (unused here; parity/cli.mjs jitter samples by pregreen speed so that J does not depend on itself).
 */
export function queuedAtGreen(trace, { jitterM, fromTick, toTick }) {
  const first = trace.find(([tick]) => tick === fromTick);
  const last = trace.find(([tick]) => tick === toTick);
  return Boolean(first && last) && Math.abs(last[1] - first[1]) <= jitterM;
}

/**
 * The leader search: among `bodies` ({ id, channel, front, rear, lateral, width }, along and across the approach
 * direction), the nearest one in the follower's channel whose rear is not behind the follower's front and whose body
 * overlaps it laterally (|Δlat| < (w_f + w_l) / 2); ties by id; null when none qualifies.
 */
export function findLeader(follower, bodies) {
  let leader = null;
  for (const other of bodies) {
    if (other.id === follower.id || other.channel !== follower.channel || other.rear < follower.front) continue;
    if (!(Math.abs(other.lateral - follower.lateral) < (other.width + follower.width) / 2)) continue;
    const gap = other.rear - follower.front;
    if (!leader || gap < leader.rear - follower.front || (gap === leader.rear - follower.front && compareIds(other.id, leader.id) < 0)) leader = other;
  }
  return leader;
}

/** The shared start-rule functions (parity/amit-run.mjs startOptions hands them to field and model runs). */
export const START_RULE_FUNCTIONS = Object.freeze({ trigger: confirmedOnsetStep, leaderOf: findLeader, queued: queuedAtGreen });
/**
 * The constants the shared start rule is built on (R14 as amended): the per-interval advance and the interval count of
 * confirmedOnsetStep, and the standing window of the queued test. The core's lognormal-position-v1 start response
 * (research/corridor-queue-start.mjs, plan Task 17) requires its trigger settings to equal them.
 */
export const START_RULE_CONSTANTS = Object.freeze({ min_step_m: MIN_ADVANCE_M, min_intervals: ADVANCE_INTERVALS, standing_window_s: STANDING_WINDOW_S });

/** Planar speed of a frame agent, or null when the frame carries no finite velocity. */
function speedOf(agent) {
  const v = agent?.velocity_mps;
  if (!Array.isArray(v) || !v.every(Number.isFinite)) return null;
  return Math.hypot(...v);
}

function checkStartRule(start) {
  const ok = Number.isFinite(start.jitter_m) && start.jitter_m >= 0 && Number.isFinite(start.window_m) && start.window_m >= 0 &&
    ["channelOf", "trigger", "leaderOf", "queued"].every(name => typeof start[name] === "function") &&
    (start.standing_window_s === undefined || (Number.isFinite(start.standing_window_s) && start.standing_window_s > 0));
  if (!ok) throw new Error("Motion audit start rule needs a finite jitter_m ≥ 0, a finite window_m ≥ 0 and channelOf, trigger, leaderOf and queued functions");
}

export function createAmitSignalMotionAudit({ upstream, stop }, intervals, stepNs, {
  include = () => true, front = inferredFront, start,
} = {}) {
  if (start) checkStartRule(start);
  const isNearStop = approachWindow(upstream, stop, 1e-4);
  const line = compileDirectedLine(stop);
  const redEnds = new Set(intervals.filter(row => row.state === "red").map(row => row.until_tick));
  const windows = continuousGreenWindows(intervals, stepNs)
    .filter(window => window.knownOnset && redEnds.has(window.start / stepNs))
    .map(window => ({ start: window.start / stepNs, end: window.end / stepNs, candidates: new Map(),
      ineligible: new Map(), observed: false, starts: new Map() }));
  let index = 0;

  function position(agent) {
    const xy = agent?.valid === true && front(agent);
    if (!xy) return null;
    return line.project([...xy, agent.position_m[2]]).distance;
  }

  // Start geometry: approach direction u, its left normal, and the stop line as origin plus unit tangent.
  const startInclude = start?.include ?? (() => true);
  const standingIntervals = start ? Math.round((start.standing_window_s ?? STANDING_WINDOW_S) * SECOND_NS / stepNs) : 0;
  const history = new Map();
  const [ux, uy] = (() => {
    const [dx, dy] = stop.direction_xy;
    const norm = Math.hypot(dx, dy);
    return [dx / norm, dy / norm];
  })();
  const [p0, p1] = stop.line_m;
  const lineLength = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
  const [tx, ty] = [(p1[0] - p0[0]) / lineLength, (p1[1] - p0[1]) / lineLength];
  const crossTU = tx * uy - ty * ux;
  if (start && Math.abs(crossTU) < 1e-9) throw new Error("Motion audit start rule: the approach direction runs along the stop line");
  /** Fraction of the stop line where the line through `xy` along the approach direction meets it. */
  const hitFraction = ([x, y]) => Math.max(0, Math.min(1, ((x - p0[0]) * uy - (y - p0[1]) * ux) / crossTU / lineLength));

  /** Each start-admitted agent's front distance over the last standingIntervals + 1 observed ticks. */
  function recordHistory(tick, agents) {
    for (const agent of agents) {
      if (agent.valid !== true || !startInclude(agent, tick * stepNs)) continue;
      const distance = position(agent);
      if (distance === null) continue;
      const rows = history.get(agent.id) ?? [];
      rows.push([tick, distance]);
      if (rows.length > standingIntervals + 1) rows.shift();
      history.set(agent.id, rows);
    }
    for (const [id, rows] of history) if (rows.at(-1)[0] < tick - standingIntervals) history.delete(id);
  }

  function standingOf(id, tick) {
    const rows = (history.get(id) ?? []).filter(([at]) => at >= tick - standingIntervals);
    if (rows.length !== standingIntervals + 1 || rows.at(-1)[0] !== tick || rows[0][0] !== tick - standingIntervals) return null;
    let backward = 0;
    for (let i = 0; i < rows.length; i++) {
      for (let j = i + 1; j <= Math.min(rows.length - 1, i + ADVANCE_INTERVALS); j++) backward = Math.max(backward, rows[i][1] - rows[j][1]);
    }
    return backward;
  }

  const footprintOf = agent => Number.isFinite(agent.length_m) && Number.isFinite(agent.width_m) && agent.length_m > 0 && agent.width_m > 0;

  /** A body of the leader pool: the trigger state plus the geometry of findLeader. */
  function bodyOf(agent, xy, distance, tick, candidate) {
    const lon = xy[0] * ux + xy[1] * uy;
    const lineFraction = hitFraction(xy);
    return { id: agent.id, type: agent.type, candidate, initial: distance, distance, tick, run: 0, runTick: null, runDistance: null,
      onset: null, detection: null, lost: false, lineFraction,
      channel: start.channelOf({ agent_id: agent.id, line_fraction: lineFraction }, stop),
      front: lon, rear: lon - agent.length_m, lateral: -agent.position_m[0] * uy + agent.position_m[1] * ux, width: agent.width_m,
      standing: candidate ? standingOf(agent.id, tick) : null };
  }

  function admitStarts(window, tick, agents) {
    for (const agent of agents) {
      if (agent.valid !== true || agent.type === "pedestrian") continue;
      const xy = front(agent);
      if (!xy) continue;
      const distance = line.project([...xy, agent.position_m[2]]).distance;
      if (distance < -start.window_m - TOLERANCE_M) continue;
      if (distance > TOLERANCE_M) {
        // Front over the stop line: a leader (never a candidate) while its rear, 2 × centre − front, is still upstream.
        if (!footprintOf(agent)) continue;
        const rear = [2 * agent.position_m[0] - xy[0], 2 * agent.position_m[1] - xy[1], agent.position_m[2]];
        if (line.project(rear).distance < -TOLERANCE_M) window.starts.set(agent.id, bodyOf(agent, xy, distance, tick, false));
        continue;
      }
      const candidate = startInclude(agent, tick * stepNs) &&
        start.queued(history.get(agent.id) ?? [], { jitterM: start.jitter_m, fromTick: tick - standingIntervals, toTick: tick }, agent);
      if (!footprintOf(agent)) {
        if (candidate) throw new Error(`Motion audit start rule: ${agent.id} has no finite footprint (length_m, width_m)`);
        continue;
      }
      window.starts.set(agent.id, bodyOf(agent, xy, distance, tick, candidate));
    }
  }

  function advanceStarts(window, tick, active, frameObserved) {
    for (const row of window.starts.values()) {
      const agent = frameObserved ? active.get(row.id) : undefined;
      start.trigger(row, frameObserved ? position(agent) : null, tick, start.jitter_m);
    }
  }

  function startRows({ start: green, starts }) {
    const seconds = ticks => ticks * stepNs / SECOND_NS;
    const ordered = [...starts.values()].sort((a, b) => b.front - a.front || compareIds(a.id, b.id));
    const placed = new Map();
    for (const row of ordered) {
      // Every body ahead of this one is already placed (its front is ahead), so the search sees the whole pool ahead.
      const found = start.leaderOf(row, [...placed.values()]);
      const leader = found ? placed.get(found.id) : null;
      placed.set(row.id, { ...row, leader, position: leader ? leader.position + 1 : 1 });
    }
    return [...placed.values()].filter(row => row.candidate)
      .sort((a, b) => a.channel - b.channel || b.front - a.front || compareIds(a.id, b.id)).map(row => {
        const trigger = row.leader?.detection ?? null;
        let status;
        if (row.onset === null) status = row.lost ? "track_gap_before_motion" : "no_sustained_motion";
        else if (!row.leader) status = "paired";
        else if (trigger === null) status = "no_leader_trigger";
        else status = row.onset < trigger ? "pre_leader_start" : "paired";
        return { green_start_ns: green * stepNs, agent_id: row.id, type: row.type, position: row.position,
          position_group: positionGroup(row.position), channel: row.channel, line_fraction: row.lineFraction,
          front_to_stop_m: Math.max(0, -row.initial), onset_s: row.onset === null ? null : seconds(row.onset - green),
          detection_s: row.detection === null ? null : seconds(row.detection - green), leader_id: row.leader ? row.leader.id : null,
          leader_start: row.leader ? row.leader.candidate : null, leader_trigger_s: trigger === null ? null : seconds(trigger - green), status };
      });
  }

  return {
    observe({ tick, agents, frameObserved = true }) {
      if (start && frameObserved) recordHistory(tick, agents);
      while (windows[index] && tick >= windows[index].end) index++;
      const window = windows[index];
      if (!window || tick < window.start - 1) return;
      if (tick === window.start - 1) {
        window.observed = frameObserved;
        if (!frameObserved) return;
        for (const agent of agents) {
          if (agent.valid !== true || !agent.velocity_mps) continue;
          const xy = front(agent);
          if (!xy) continue;
          const distance = line.project([...xy, agent.position_m[2]]).distance;
          const speed = Math.hypot(...agent.velocity_mps);
          const before = { pregreen_speed_mps: speed, pregreen_front_distance_m: -distance };
          if (!include(agent, tick * stepNs)) {
            window.ineligible.set(agent.id, { ...before, status: "outside_upstream_cohort_at_pregreen" });
            continue;
          }
          if (!isNearStop(...xy)) {
            window.ineligible.set(agent.id, { ...before, status: "outside_approach_at_pregreen" });
            continue;
          }
          if (speed > STOPPED_MPS + 1e-8) {
            window.ineligible.set(agent.id, { ...before, status: "rolling_at_pregreen" });
            continue;
          }
          window.candidates.set(agent.id, { initial: distance, distance, tick, run: 0, startTick: null, onset: null, lost: false,
            speed: speed, startSpeed: null, onsetSpeed: null, detectionSpeed: null });
        }
        if (start) admitStarts(window, tick, agents);
        return;
      }
      const active = (window.candidates.size || window.starts.size) && new Map(agents.map(agent => [agent.id, agent]));
      if (window.starts.size) advanceStarts(window, tick, active, frameObserved);
      if (!window.candidates.size) return;
      for (const [id, row] of window.candidates) {
        if (row.onset !== null || row.lost) continue;
        const agent = frameObserved ? active.get(id) : undefined;
        const next = frameObserved ? position(agent) : null;
        if (next === null || tick !== row.tick + 1) {
          row.lost = true;
          continue;
        }
        const speed = speedOf(agent);
        if (next - row.distance >= MIN_ADVANCE_M - 1e-8) {
          // The onset is the frame an advancing run starts from; detection is the frame that completes the third interval.
          if (row.run === 0) { row.startTick = row.tick; row.startSpeed = row.speed; }
          row.run++;
          if (row.run === ADVANCE_INTERVALS) { row.onset = row.startTick; row.onsetSpeed = row.startSpeed; row.detectionSpeed = speed; }
        } else {
          row.run = 0;
        }
        row.distance = next;
        row.tick = tick;
        row.speed = speed;
      }
    },

    result(passages) {
      const stops = passages.filter(row => row.line_id === "stop" && row.signal_state === "green")
        .toSorted((a, b) => a.time_ns - b.time_ns);
      const seconds = ticks => ticks * stepNs / SECOND_NS;
      const cycles = windows.map(({ start, end, candidates, ineligible, observed }) => {
        const startNs = start * stepNs;
        const firstIndex = stops.findIndex(row => row.time_ns >= startNs);
        const first = stops[firstIndex];
        const summary = { green_start_ns: startNs, pregreen_frame_observed: observed };
        if (!first || first.time_ns >= end * stepNs) return { ...summary, status: "no_passage" };
        const passage = { ...summary, first_vehicle_id: first.agent_id, type: first.type,
          passage_offset_s: (first.time_ns - startNs) / SECOND_NS };
        if (stops[firstIndex + 1]?.time_ns === first.time_ns) return { ...passage, status: "tied_first_passage" };
        if (!observed) return { ...passage, status: "missing_pregreen_frame" };
        const sample = candidates.get(first.agent_id);
        if (!sample) return { ...passage,
          ...(ineligible.get(first.agent_id) ?? { status: "missing_first_vehicle_at_pregreen" }) };
        const stopped = { ...passage, initial_front_to_stop_m: Math.max(0, -sample.initial) };
        if (sample.onset === null) return { ...stopped, status: sample.lost ? "track_gap_before_motion" : "no_sustained_motion" };
        const motionOffset = seconds(sample.onset - start);
        if (motionOffset > passage.passage_offset_s) return { ...stopped, status: "passage_before_sustained_motion",
          sustained_motion_offset_s: motionOffset };
        return { ...stopped, status: "paired", sustained_motion_offset_s: motionOffset,
          motion_to_passage_s: passage.passage_offset_s - motionOffset,
          onset_speed_mps: sample.onsetSpeed, detection_speed_mps: sample.detectionSpeed };
      });
      const base = { stop_speed_mps: STOPPED_MPS, minimum_advance_m: MIN_ADVANCE_M, consecutive_advancing_intervals: ADVANCE_INTERVALS, cycles };
      if (!start) return base;
      const standing = windows.flatMap(({ start: green, starts }) => [...starts].filter(([, row]) => row.candidate).map(([id, row]) =>
        ({ green_start_ns: green * stepNs, agent_id: id, type: row.type, backward_excursion_m: row.standing }))
        .sort((a, b) => compareIds(a.agent_id, b.agent_id)));
      return { ...base, start_rule: { jitter_m: start.jitter_m, window_m: start.window_m,
        standing_window_s: start.standing_window_s ?? STANDING_WINDOW_S }, starts: windows.flatMap(startRows), standing };
    },
  };
}
