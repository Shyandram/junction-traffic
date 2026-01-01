import { approachWindow } from "./amit-corridor-geometry.mjs";
import { simulatedBody } from "./amit-discharge-observer.mjs";
import { compileDirectedLine } from "./directed-line-observer.mjs";
import { isVector, requireValid } from "./road-map.mjs";

const STOPPED_MPS = 0.5;
// Allow roundoff from oriented velocity vectors and the eight-decimal SUMO export.
const SPEED_EPS_MPS = 1e-8;
const BOUNDARY_EPS_M = 1e-4;
const byType = (car = 0, motorcycle = 0) => ({ car, motorcycle });
const total = counts => counts.car + counts.motorcycle;

export function createAmitQueueAudit({ upstream, stop }, stepNs, intervals, {
  body = simulatedBody, include = () => true, trackPending = false,
} = {}) {
  requireValid(Number.isSafeInteger(stepNs) && stepNs > 0, "Invalid AMIT queue sample step");
  const inside = approachWindow(upstream, stop, BOUNDARY_EPS_M);
  const upstreamLine = compileDirectedLine(upstream);
  const stopLine = compileDirectedLine(stop);
  const samples = new Map(intervals.flatMap((row, index) => {
    const preceding = intervals[index - 1];
    return row.state === "green" && preceding?.state === "red" && preceding.until_tick === row.tick ? [[row.tick - 1, null]] : [];
  }));
  const pendingTicks = byType();
  let previousTick = -1;
  return {
    observe({ tick, agents, frameObserved = true, pending }) {
      requireValid(Number.isSafeInteger(tick) && tick > previousTick && (!trackPending || tick === previousTick + 1),
        "Expected ordered AMIT queue samples and consecutive pending steps");
      previousTick = tick;
      if (trackPending) {
        requireValid(pending && Object.values(pending).every(value => Number.isSafeInteger(value) && value >= 0),
          "Invalid AMIT pending vehicle counts");
        pendingTicks.car += pending.car ?? 0;
        pendingTicks.motorcycle += pending.motorcycle ?? 0;
      }
      if (!samples.has(tick) || !frameObserved) return;
      const stopped = byType();
      let tail_m = 0;
      let upstream_censored = false;
      for (const agent of agents) {
        if (!Object.hasOwn(stopped, agent.type) || agent.valid !== true || !include(agent, tick * stepNs) ||
            !isVector(agent.velocity_mps) || Math.hypot(...agent.velocity_mps) > STOPPED_MPS + SPEED_EPS_MPS) continue;
        const pose = body(agent);
        if (!pose || !inside(...pose.front)) continue;
        const front = [...pose.front, pose.z_m];
        const rear = [...pose.rear, pose.z_m];
        const rearAtEntry = upstreamLine.project(rear).distance;
        const frontAtEntry = upstreamLine.project(front).distance;
        stopped[agent.type]++;
        let visibleRear = rear;
        if (rearAtEntry <= BOUNDARY_EPS_M) {
          upstream_censored = true;
          if (rearAtEntry < 0 && frontAtEntry > rearAtEntry) {
            const fraction = frontAtEntry / (frontAtEntry - rearAtEntry);
            visibleRear = front.map((value, i) => value + fraction * (rear[i] - value));
          }
        }
        tail_m = Math.max(tail_m, -stopLine.project(visibleRear).distance);
      }
      samples.set(tick, { tick, stopped, tail_m, upstream_censored });
    },
    result() {
      const seconds = ticks => ticks * stepNs / 1e9;
      return { method: "amit-before-green-visible-stops-v1", threshold_mps: STOPPED_MPS,
        samples: [...samples].map(([tick, row]) => row ?? { tick, missing: true }),
        ...(trackPending && { pending_vehicle_seconds: byType(seconds(pendingTicks.car), seconds(pendingTicks.motorcycle)) }) };
    },
  };
}

export function compareAmitQueues(field, model) {
  requireValid(field.method === model.method && field.threshold_mps === model.threshold_mps &&
    field.samples.length === model.samples.length, "Expected matching AMIT queue sampling and settings");
  const error = { ...byType(), total: 0 };
  let paired_samples = 0;
  let tail_samples = 0;
  let tailError = 0;
  for (const [index, expected] of field.samples.entries()) {
    const actual = model.samples[index];
    requireValid(actual.tick === expected.tick, "Expected matching AMIT queue sample ticks");
    if (expected.missing || actual.missing) continue;
    paired_samples++;
    error.car += Math.abs(expected.stopped.car - actual.stopped.car);
    error.motorcycle += Math.abs(expected.stopped.motorcycle - actual.stopped.motorcycle);
    error.total += Math.abs(total(expected.stopped) - total(actual.stopped));
    if (expected.upstream_censored || actual.upstream_censored) continue;
    tail_samples++;
    tailError += Math.abs(expected.tail_m - actual.tail_m);
  }
  return { paired_samples, tail_samples,
    stopped_mae: Object.fromEntries(Object.entries(error).map(([key, value]) => [key, paired_samples ? value / paired_samples : null])),
    tail_mae_m: tail_samples ? tailError / tail_samples : null };
}
