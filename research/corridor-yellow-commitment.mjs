import { cappedCapabilityOf } from "./corridor-capability.mjs";
import { isRecord, requireValid } from "./road-map.mjs";
import { intervalAt, yellowSignalWindows, isRed } from "./signal-timeline.mjs";

export function yellowApproachKinematics(speed, distance, braking, reaction, budget, tolerance = 1e-8) {
  const stopping_distance_m = speed * reaction + speed ** 2 / (2 * braking);
  const coast_to_line_s = speed > tolerance ? distance / speed : null;
  return { stopping_distance_m, coast_to_line_s, can_stop: distance >= stopping_distance_m - tolerance,
    within_time_budget: coast_to_line_s !== null && coast_to_line_s < budget };
}

export function validateYellowCommitmentSettings(settings) {
  const { reaction_s: reaction, comfortable_deceleration_mps2: comfortable, max_red_carry_s: carry,
    evaluate_on_entry: evaluateOnEntry = false } = settings ?? {};
  requireValid(isRecord(settings) && Number.isFinite(reaction) && reaction >= 0 && Number.isFinite(comfortable) && comfortable > 0 &&
    Number.isFinite(carry) && carry >= 0 && typeof evaluateOnEntry === "boolean", "Invalid corridor yellow commitment");
  return { reaction, comfortable, carry, evaluateOnEntry };
}

export function compileYellowCommitment(settings, signalIntervals = [], tolerance) {
  if (settings === undefined) return null;
  const { reaction, comfortable, carry, evaluateOnEntry } = validateYellowCommitmentSettings(settings);
  const windows = new Map([...Map.groupBy(signalIntervals, row => row.signal_group_id)].map(([id, rows]) =>
    [id, yellowSignalWindows(rows.toSorted((a, b) => a.tick - b.tick))]));

  return function decide(agent, front, motion, grip, hasSpace, atEntry = false) {
    if ((atEntry && !evaluateOnEntry) || agent.redEntry || agent.laneChange || agent.offset_m) return null;
    const next = agent.route.transitions.find(row => row.entry >= front - tolerance);
    if (!next) return null;
    const movement = next.movementId;
    const group = motion.permits.get(movement)?.groupId;
    const signal = motion.traffic.signals[group];
    if ((!isRed(signal?.state) && signal?.state !== "yellow") || !Number.isSafeInteger(signal.tick) ||
        motion.traffic.signalFaults?.has(group)) return null;
    const distance = Math.max(0, next.entry - front);
    let decision = agent.yellowBehavior;
    if (!decision || decision.movement !== movement) {
      if (signal.state !== "yellow" || (!atEntry && motion.tick !== signal.tick) || agent.tick > motion.tick || agent.speed <= tolerance) return null;
      const window = intervalAt(windows.get(group) ?? [], motion.tick);
      if (!window?.knownOnset || signal.tick < window.tick || (atEntry ? signal.tick > motion.tick : window.tick !== motion.tick)) return null;
      const { until_tick: yellowEnd, redUntilTick: redEnd } = window;
      const budget = (yellowEnd - motion.tick) * motion.dt + Math.min(carry, (redEnd - yellowEnd) * motion.dt);
      const brake = cappedCapabilityOf(agent, comfortable, grip, motion.legacy); // U5: min(comfortable, capability) * grip. Not a D15 site: the comfort is the scenario's, not the trait, in both modes. D14: profile.braking is max_decel_mps2
      const decisionAtOnset = yellowApproachKinematics(agent.speed, distance, brake, reaction, budget, tolerance);
      if (decisionAtOnset.can_stop || !decisionAtOnset.within_time_budget) return null;
      decision = { movement, yellowEnd, redEnd, ...(atEntry && { origin: "boundary_entry" }) };
    }
    const inWindow = signal.state === "yellow" ? motion.tick < decision.yellowEnd :
      motion.tick >= decision.yellowEnd && motion.tick < decision.redEnd && (motion.tick - decision.yellowEnd) * motion.dt < carry - tolerance;
    return inWindow && hasSpace(decision, distance + 1) ? decision : null;
  };
}
