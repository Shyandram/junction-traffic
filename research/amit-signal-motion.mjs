// Shared queue start rules for the public simulator. The export test compares
// each definition with its counterpart in the full simulator.
const MIN_ADVANCE_M = 0.02;
const ADVANCE_INTERVALS = 3;
const compareIds = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const STANDING_WINDOW_S = 1;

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

export function queuedAtGreen(trace, { jitterM, fromTick, toTick }) {
  const first = trace.find(([tick]) => tick === fromTick);
  const last = trace.find(([tick]) => tick === toTick);
  return Boolean(first && last) && Math.abs(last[1] - first[1]) <= jitterM;
}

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

export const START_RULE_FUNCTIONS = Object.freeze({ trigger: confirmedOnsetStep, leaderOf: findLeader, queued: queuedAtGreen });
export const START_RULE_CONSTANTS = Object.freeze({ min_step_m: MIN_ADVANCE_M, min_intervals: ADVANCE_INTERVALS, standing_window_s: STANDING_WINDOW_S });
