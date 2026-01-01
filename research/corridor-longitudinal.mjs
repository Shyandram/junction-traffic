import { nativeCore } from "../physics/native-core.js";
import { leaderBrakingSpeed } from "./corridor-leader-braking.mjs";

if (nativeCore && typeof nativeCore.advanceLongitudinalVehicle !== "function") {
  throw new Error("JUNCTION_NATIVE_CORE must export advanceLongitudinalVehicle");
}

/**
 * G27 1b Task 7 (R31, N10): the longitudinal ABI. Version 2 adds the solver mode and the contact room to the single-vehicle call and
 * the Mode, ContactRoom and AheadReserve fields to the centered batch job. A core that lacks the constant or reports another value was
 * built before that layout, so it fails loudly here instead of mispacking jobs.
 */
export const LONGITUDINAL_ABI = 3; // ABI 3 (C-MZ1 MZ-6, spec section 8): visible limits per query row and batch part, Member per batch job
if (nativeCore && nativeCore.longitudinalAdvanceAbi !== LONGITUDINAL_ABI) {
  throw new Error(`Rebuild JUNCTION_NATIVE_CORE: longitudinal ABI ${nativeCore.longitudinalAdvanceAbi}, expected ${LONGITUDINAL_ABI}`);
}

export const longitudinalBackend = nativeCore ? "cpp" : "javascript";

/**
 * The fastest speed from which a vehicle that brakes at `braking` from the next step on still stops inside `room` (the formula the
 * solver has always used, extracted with no value change). A room within the tolerance allows only rest.
 */
export function stationarySafeSpeed(room, braking, dt, tolerance) {
  const step = braking * dt;
  return room <= tolerance ? 0 : Math.sqrt(step ** 2 + 2 * braking * room) - step;
}

/**
 * Whether a vehicle at `speed` can stop before `distance` when it brakes at `capability` from this step on (G27 1b Task 7, review M6).
 * It is the boundary of a multi-step rollout at capability, not of the one-tick clamp flag: the speed after this step's braking must not
 * exceed the stationary safe speed of the distance left after `reaction` seconds at the current speed. Equality can stop.
 */
export function canStopBefore(distance, speed, capability, dt, reaction = 0, tolerance = 0) {
  // a missing or non-numeric tolerance would compare against NaN and always answer false (7A review)
  if (!Number.isFinite(tolerance)) throw new TypeError("canStopBefore requires a finite tolerance");
  return Math.max(0, speed - capability * dt) <= stationarySafeSpeed(distance - speed * reaction, capability, dt, tolerance) + tolerance;
}

export function solveLongitudinalReference(speed, freeSpeed, room, stoppingRoom, braking, preferredBraking, dt,
  tolerance, leaderSafeSpeed, pacedSpeed) {
  const stationarySafe = stationarySafeSpeed(stoppingRoom, preferredBraking, dt, tolerance);
  const safeSpeed = Math.min(stationarySafe, leaderSafeSpeed);
  const boundedSpeed = Math.min(freeSpeed, Math.max(0, speed - braking * dt, safeSpeed));
  const nextSpeed = Math.min(boundedSpeed, pacedSpeed);
  return { boundedSpeed, nextSpeed, safetyBrake: nextSpeed * dt > room + tolerance };
}

export const solveLongitudinal = nativeCore?.solveLongitudinal ?? solveLongitudinalReference;

function advanceReference(speed, freeSpeed, room, stoppingRoom, braking, preferredBraking, dt, tolerance,
  pacedSpeed, spacing, leaderSpeed, leaderBraking, leaderHeadway, position, limit, restSnapMps = 0, mode = 0, contactRoom = Infinity) {
  if (mode !== 0 && mode !== 1) throw new TypeError("advanceLongitudinalVehicle mode must be 0 or 1");
  const movingLimit = leaderHeadway === 0 ? Infinity : leaderBrakingSpeed(spacing, leaderSpeed, leaderBraking, preferredBraking, dt, leaderHeadway);
  const { boundedSpeed, nextSpeed: plannedSpeed, safetyBrake } = solveLongitudinalReference(speed, freeSpeed, room,
    stoppingRoom, braking, preferredBraking, dt, tolerance, movingLimit, pacedSpeed);
  // Rules 1b-M, 1b-R, 1b-S (restSnapMps 0 disables them). A follower whose gap bound to a leader at exact rest is under restSnapMps (the gap is
  // holding it, not its own acceleration limit) does not creep toward the standstill position at gap / headway forever: it rolls the
  // remaining room at a constant low speed, min(restSnapMps, room / dt), and stops exactly there (room 0, speed 0). The displacement is
  // speed * dt, so there is no jump. A roll needs the speed change to be within the braking capability (speed - braking * dt <= roll speed)
  // and within the acceleration limit (roll speed <= freeSpeed); otherwise the planned speed stands.
  let rollSpeed = null;
  if (!safetyBrake && leaderHeadway !== 0 && leaderSpeed === 0 && movingLimit < restSnapMps) {
    const target = room <= tolerance ? 0 : Math.min(restSnapMps, room / dt, freeSpeed, pacedSpeed);
    if (speed - braking * dt <= target) rollSpeed = target;
  }
  // Reported for tests: the rest rule holds the follower at exact rest (the roll ended at room 0). It does not make the follower ask for its
  // start response: it cannot move safely (rule 1b-U; docs/amit-green-start-response.md).
  const restHeld = rollSpeed === 0;
  if (mode === 1) return advanceNoTeleport(speed, braking, dt, tolerance, room, contactRoom, position, limit, boundedSpeed, plannedSpeed,
    safetyBrake, rollSpeed, restHeld);
  const nextSpeed = safetyBrake ? room / dt : rollSpeed !== null ? rollSpeed : plannedSpeed;
  const atSpeed = velocity => Math.min(limit, position + Math.min(velocity * dt, room));
  return { boundedSpeed, plannedSpeed, nextSpeed, nextPosition: atSpeed(nextSpeed), heldPosition: atSpeed(0), safetyBrake, restHeld,
    overrun: false, gapIntrusion: false };
}

// Mode 1 ("off", R22): nothing clamps to `room` and nothing teleports. The vehicle brakes at capability (floor = the lowest speed one
// step of braking leaves). If even that floor reaches past the contact room it overruns: it advances at the floor speed and reports
// `overrun`. Otherwise it keeps the planned speed, and a planned step past `room` is only a `gapIntrusion` (a diagnostic, not an overrun).
// `safetyBrake` is the legacy flag and is reported false here. The rest roll (1b-M) applies when the planned step fits `room`, as in mode 0.
function advanceNoTeleport(speed, braking, dt, tolerance, room, contactRoom, position, limit, boundedSpeed, plannedSpeed, planExceedsRoom,
  rollSpeed, restHeld) {
  const floor = Math.max(0, speed - braking * dt);
  const overrun = floor * dt > contactRoom + tolerance;
  const nextSpeed = overrun ? floor : rollSpeed !== null ? rollSpeed : plannedSpeed;
  const atSpeed = velocity => Math.min(limit, position + velocity * dt);
  return { boundedSpeed, plannedSpeed, nextSpeed, nextPosition: atSpeed(nextSpeed), heldPosition: atSpeed(0), safetyBrake: false,
    restHeld: overrun ? false : restHeld, overrun, gapIntrusion: !overrun && planExceedsRoom };
}

/**
 * Whether a follower asks its start response this tick (rules 1b-M, 1b-U). A follower the rest rule holds at exact rest (restHeld) cannot
 * move safely and never asks, whatever its planned speed (the planned speed room / headway can exceed the tolerance when the headway is
 * under 1 s). Otherwise it asks when it would move: at the speed it has, or at the planned speed it would have had before a roll.
 * The C++ batch (longitudinal.cpp, start_held) applies the same condition.
 */
export const asksStartResponse = (step, tolerance) =>
  !step.restHeld && (step.nextSpeed > tolerance || (!exceedsRoom(step) && step.plannedSpeed > tolerance));

/**
 * Whether the planned step passes the room. Mode 0 reports it as `safetyBrake` (and clamps); mode 1 reports `overrun` or `gapIntrusion` and
 * does not clamp. Every consumer that read `safetyBrake` to mean "the plan exceeds the room" (the zipper-pace event, the start response)
 * reads this, so mode 1 changes none of their conditions (7B decision; the C++ batch uses the same disjunction).
 */
export const exceedsRoom = step => step.safetyBrake || step.overrun || step.gapIntrusion;

/** The JavaScript reference, always, so tests can compare the native kernel against it (G27 1b rule 1b-M). */
export const advanceLongitudinalReference = advanceReference;
export const advanceLongitudinalVehicle = nativeCore?.advanceLongitudinalVehicle ?? advanceReference;
