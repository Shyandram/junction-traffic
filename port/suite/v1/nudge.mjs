// Shared layout of the Task 9b nudge cells (E2, L2, S2, R2): a two-lane road, one car drifts sideways by a small centre offset with
// the lateral command (C++ `lateral_targets`, closed_loop.interaction.lateral only) and holds it, then the command stops and the car
// steers back to its lane centre. The geometry is the probe `intrusion` of research/g32/v1-probe.mjs (nudger 130 m at 15 m/s,
// a main-lane car and an adjacent-lane car 25 m behind it at 17 m/s). The command schedule follows the probe's excursion (ramp 2 s,
// hold 3 s, return 2 s): the target is held for ramp + hold, 50 ticks from tick 5, then dropped. The numbers are demonstration
// parameters, not field data: the offsets 0.3, 0.5, 1.0 m are the plan's E2 set (plan section 3.3), the 3.5 m lane and the 4.63 m
// car are the suite's geometry.
import { lateralHold, vehicle } from "./matrix.mjs";

export const NUDGE_FIRST_TICK = 5;
export const NUDGE_TARGET_TICKS = 50;
export const NUDGE_LAST_TICK = NUDGE_FIRST_TICK + NUDGE_TARGET_TICKS - 1;
export const NUDGE_DURATION_TICKS = 150;
export const NUDGE_OFFSETS_M = Object.freeze([0.3, 0.5, 1.0]);
export const DEFAULT_NUDGE_M = 1.0;

const probeNote = "probe intrusion-<offset> (research/g32/v1-probe.mjs intrusion): ";
export const offsetTag = offsetM => (offsetM === DEFAULT_NUDGE_M ? "" : `-${String(offsetM).replace(".", "p")}`);

// cars: [{ id, lane, front, speed, tick }]; nudger: the id that drifts; direction: +1 toward the adjacent lane (left), -1 toward main;
// ego: true when the ego is the nudger (the command is then the B-EVENT action lateral_target_m), else the command is boundary input.
export function nudgeParts({ cars, nudger, direction, offsetM }) {
  const target = direction * offsetM;
  const vehicles = cars.map(car => vehicle(car.id, car.tick, car.lane, car.front, car.speed,
    car.assumed ? { assumed: car.assumed } : { note: `${probeNote}${car.probeRole}` }));
  if (nudger === "ego") {
    return { vehicles, inputs: [], eventScript: [{ from_tick: NUDGE_FIRST_TICK, to_tick: NUDGE_LAST_TICK, action: { lateral_target_m: target },
      note: `ego nudge: lateral_target_m ${target} m held for ${NUDGE_TARGET_TICKS} ticks (the probe's 2 s ramp and 3 s hold), then dropped` }] };
  }
  return { vehicles, eventScript: [], inputs: lateralHold(nudger, NUDGE_FIRST_TICK, NUDGE_LAST_TICK, target,
    { note: `${nudger} nudge: lateral_targets ${target} m held for ${NUDGE_TARGET_TICKS} ticks (the probe's 2 s ramp and 3 s hold), then dropped` }) };
}
