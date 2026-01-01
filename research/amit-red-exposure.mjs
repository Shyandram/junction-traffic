import { approachWindow } from "./amit-corridor-geometry.mjs";
import { simulatedBody } from "./amit-discharge-observer.mjs";
import { compileDirectedLine, directedLineCrossing, inferredFront } from "./directed-line-observer.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { intervalAt, redSignalWindows } from "./signal-timeline.mjs";

const types = ["car", "motorcycle"];
const tolerance = 1e-8;
const clearDurationNs = 500_000_000;
const beyondStopM = 1;

function observedBody(actor, readBody) {
  const { front, rear, width_m, z_m } = readBody(actor) ?? {};
  if (!front?.every(Number.isFinite) || !rear?.every(Number.isFinite) || !(width_m > 0) ||
    !Number.isFinite(width_m) || !Number.isFinite(z_m)) return null;
  const dx = front[0] - rear[0], dy = front[1] - rear[1];
  const length_m = Math.hypot(dx, dy);
  if (!(length_m > tolerance) || !Number.isFinite(length_m)) return null;
  return { z_m, width_m, body: footprint({ id: actor.id, position_m: [(front[0] + rear[0]) / 2, (front[1] + rear[1]) / 2],
    yaw_rad: Math.atan2(dy, dx), length_m, width_m }) };
}

export function createAmitRedExposureObserver({ upstream, stop, signal_group_id }, intervals,
  { include = () => true, front = inferredFront, body = simulatedBody, eligibility } = {}) {
  const inside = approachWindow(upstream, stop);
  const line = compileDirectedLine(stop);
  const windows = redSignalWindows(intervals);
  const yaw = Math.atan2(stop.direction_xy[1], stop.direction_xy[0]);
  const forward = [Math.cos(yaw), Math.sin(yaw)];
  const [startX, startY, startZ] = stop.line_m[0];
  const approachRate = line.project([startX + forward[0], startY + forward[1], startZ]).distance;
  const exposures = new Map(), pending = new Map();
  let previousTick = -1;

  function finish(id, outcomeTick, outcome, reason) {
    exposures.set(id, { ...pending.get(id), outcomeTick, outcome, reason });
    pending.delete(id);
  }

  function observeClearance(id, exposure, bodies, timeNs) {
    const own = bodies.get(id);
    const [x, y, z] = exposure.point;
    const toLine = -line.project(exposure.point).distance / approachRate;
    const { along } = line.project([x + forward[0] * toLine, y + forward[1] * toLine, z]);
    if (!own || !Number.isSafeInteger(timeNs) || along < -tolerance || along > line.length + tolerance) {
      exposure.unknown = true;
      exposure.clearSince = null;
      return;
    }
    const length_m = toLine + beyondStopM;
    const swept = footprint({ position_m: [x + forward[0] * length_m / 2, y + forward[1] * length_m / 2],
      yaw_rad: yaw, length_m, width_m: own.width_m });
    for (const [otherId, other] of bodies) {
      if (otherId !== id && Math.abs(other.z_m - own.z_m) <= line.vertical_tolerance_m + tolerance && footprintsOverlap(swept, other.body)) {
        exposure.blocked = true;
        exposure.clearSince = null;
        return;
      }
    }
    exposure.clearSince ??= timeNs;
    exposure.clear = true;
    if (timeNs - exposure.clearSince >= clearDurationNs) exposure.sustained = true;
    return toLine;
  }

  function observeEligibleDecision(exposure, clearToLine, tick, timeNs) {
    const near = clearToLine !== undefined && clearToLine <= eligibility.approach_m + tolerance;
    exposure.eligibleClearSince = near ? exposure.eligibleClearSince ?? timeNs : null;
    exposure.eligible = near && exposure.red.knownOnset &&
      (tick - exposure.red.tick) * eligibility.step_ns / 1e9 >= eligibility.min_red_s - tolerance &&
      (timeNs - exposure.eligibleClearSince) / 1e9 >= eligibility.clear_s - tolerance;
  }

  return {
    observe({ tick, time_ns, agents, signals }) {
      const state = signals?.[signal_group_id]?.state;
      const red = state === "red" ? intervalAt(windows, tick) : undefined;
      if (red || pending.size) {
        const points = new Map();
        const bodies = new Map();
        for (const actor of agents) {
          if (!actor.valid) continue;
          const observed = red && observedBody(actor, body);
          if (observed) bodies.set(actor.id, observed);
          if (!types.includes(actor.type) || !include(actor)) continue;
          const xy = front(actor);
          if (!xy?.every(Number.isFinite) || !Number.isFinite(actor.position_m?.[2])) continue;
          const point = [...xy, actor.position_m[2]];
          const { along, z } = line.project(point);
          const fraction = Math.max(0, Math.min(1, along / line.length));
          const onLevel = Math.abs(z - (line.z0 * (1 - fraction) + line.z1 * fraction)) <= line.vertical_tolerance_m + tolerance;
          points.set(actor.id, { type: actor.type, point, onLevel, inZone: onLevel && inside(...xy) });
        }

        for (const [id, exposure] of pending) {
          const now = points.get(id);
          const paired = now?.type === exposure.type && tick === previousTick + 1;
          const crossed = paired && now.onLevel && directedLineCrossing(exposure.point, now.point, line) !== null;
          if (paired && red === exposure.red && exposure.eligible && (now.inZone || crossed)) {
            exposure.eligibleSteps = (exposure.eligibleSteps ?? 0) + 1;
            if (crossed) exposure.eligibleCrossing = true;
          }
          if (!paired) finish(id, tick, "censored", "missing_sample");
          else if (crossed) {
            if (red === exposure.red) finish(id, tick, "crossed_red");
            else finish(id, tick, "censored", "phase_boundary");
          } else if (!now.inZone) finish(id, tick, "censored", "left_approach");
          else if (red !== exposure.red) {
            if (tick === exposure.red.until_tick && (state === "green" || state === "yellow")) finish(id, tick, "stayed_upstream");
            else finish(id, tick, "censored", "phase_unavailable");
          } else exposure.point = now.point;
        }
        if (red) {
          for (const [id, { type, point, inZone }] of points) {
            if (inZone && !pending.has(id) && !exposures.has(id)) pending.set(id, { type, point, red, exposureTick: tick, clearSince: null });
          }
          for (const [id, exposure] of pending) {
            const clearToLine = observeClearance(id, exposure, bodies, time_ns);
            if (eligibility) observeEligibleDecision(exposure, clearToLine, tick, time_ns);
          }
        }
      }
      previousTick = tick;
    },

    samples(includeId = () => true) {
      const rows = [];
      function add(agent_id, { type, red, exposureTick, outcomeTick, outcome, reason, eligibleSteps = 0, eligibleCrossing = false }) {
        if (!includeId(agent_id)) return;
        rows.push({ agent_id, type, red_start_tick: red.tick, red_until_tick: red.until_tick, red_onset_known: red.knownOnset,
          exposure_tick: exposureTick, outcome_tick: outcomeTick, outcome, ...(reason && { censored_reason: reason }),
          ...(eligibility && { eligibility: { decision_steps: eligibleSteps, crossed: eligibleCrossing } }) });
      }
      for (const [id, row] of exposures) add(id, row);
      for (const [id, row] of pending) add(id, { ...row, outcomeTick: previousTick, outcome: "censored", reason: "recording_ended" });
      return rows;
    },

    result(includeId = () => true) {
      const totals = Object.fromEntries(types.map(type => [type, { crossed_red: 0, stayed_upstream: 0, censored: 0, censored_by_reason: {},
        clearance: { observed_clear: 0, sustained_clear: 0, blocked_only: 0, unknown: 0, crossed_red_with_clear: 0,
          crossed_red_with_sustained_clear: 0 } }]));
      function add(id, { type, outcome, reason, clear, sustained, blocked, unknown }) {
        if (!includeId(id)) return;
        const counts = totals[type];
        counts[outcome]++;
        if (reason) counts.censored_by_reason[reason] = (counts.censored_by_reason[reason] ?? 0) + 1;
        counts.clearance[clear ? "observed_clear" : blocked && !unknown ? "blocked_only" : "unknown"]++;
        if (sustained) counts.clearance.sustained_clear++;
        if (outcome === "crossed_red" && clear) counts.clearance.crossed_red_with_clear++;
        if (outcome === "crossed_red" && sustained) counts.clearance.crossed_red_with_sustained_clear++;
      }
      for (const [id, row] of exposures) add(id, row);
      for (const [id, row] of pending) add(id, { ...row, outcome: "censored", reason: "recording_ended" });
      for (const counts of Object.values(totals)) {
        const observable = counts.crossed_red + counts.stayed_upstream;
        const exposed = observable + counts.censored;
        Object.assign(counts, { exposed, observable, crossed_fraction_among_observable: observable ? counts.crossed_red / observable : null,
          lower_fraction: exposed ? counts.crossed_red / exposed : null,
          upper_fraction: exposed ? (counts.crossed_red + counts.censored) / exposed : null });
      }
      return totals;
    },
  };
}
