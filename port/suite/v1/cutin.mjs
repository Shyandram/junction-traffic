// Shared layout of the Task 9b cut-in cells (E1: the ego cuts in; S1: a side car cuts in front of the ego). One car (the cutter) steers
// from its own lane to the centre of the other lane with the lateral command (C++ `lateral_targets`, closed_loop.interaction.lateral
// only: the car keeps its route lane, the world sees its swept body in the other lane), and the target-lane car behind it is the car
// that has to react. The gap is a time gap: the bumper gap at the tick the command starts divided by the follower's speed (plan section
// 3.3: 0.6 to 1.5 s; the tight version is 0.8 s, which the lane-change request of the 9a cells cannot make, the probe cut-in-policy-tight
// is blocked at 4 m and 30 m, started at 45 m). Speeds: follower 18 m/s, cutter 15 m/s (demonstration values, assumed: the plan gives
// only the gap range).
import { lateralHold, vehicle } from "./matrix.mjs";

export const CUT_TICK = 15;
export const CUT_TARGET_M = 3.5;
export const CUT_DURATION_TICKS = 250;
export const FOLLOWER_MPS = 18;
export const CUTTER_MPS = 15;
export const TIGHT_GAP_S = 0.8;
export const GAP_TIMES_S = Object.freeze([0.6, 0.8, 1.0, 1.5]);
const CAR_LENGTH_M = 4.63;
const assumed = "cut-in layout (plan section 3.3: time gaps 0.6-1.5 s); speeds, spawn ticks and positions are demonstration values, the gap is measured at the tick the lateral command starts";

export const gapTag = gapS => (gapS === TIGHT_GAP_S ? "" : `-${String(gapS).replace(".", "p")}s`);

// follower: { id, lane, front }, cutter: { id, lane }. The follower's front and speed are given; the cutter's front is set so that the
// bumper gap at CUT_TICK (both cars at constant speed from spawn at tick 1; the first position is the spawn front) equals gapS * the
// follower's speed.
export function cutInParts({ follower, cutter, cutterTarget, gapS, extra = [], commandByEgo }) {
  const closing = (FOLLOWER_MPS - CUTTER_MPS) * 0.1 * (CUT_TICK - 1);
  const cutterFront = Math.round((follower.front + CAR_LENGTH_M + gapS * FOLLOWER_MPS + closing) * 100) / 100;
  const vehicles = [vehicle(follower.id, 1, follower.lane, follower.front, FOLLOWER_MPS, { assumed }),
    vehicle(cutter.id, 1, cutter.lane, cutterFront, CUTTER_MPS, { assumed }),
    ...extra.map(car => vehicle(car.id, 1, car.lane, car.front, FOLLOWER_MPS, { assumed }))];
  const note = `${cutter.id} cut-in: lateral target ${cutterTarget} m (one lane width) from tick ${CUT_TICK} on, bumper gap ${(gapS * FOLLOWER_MPS).toFixed(1)} m at the start`;
  return commandByEgo
    ? { vehicles, inputs: [], eventScript: [{ from_tick: CUT_TICK, to_tick: null, action: { lateral_target_m: cutterTarget }, assumed: note }] }
    : { vehicles, eventScript: [], inputs: lateralHold(cutter.id, CUT_TICK, CUT_DURATION_TICKS, cutterTarget, { assumed: note }) };
}
