import { createHash } from "node:crypto";

import { createEngineStream, engineUniform } from "../library/behaviour/index.js";
import { requireLegacyFlag } from "../physics/behaviour-legacy.js";
import { indexIds, isRecord, requireValid } from "./road-map.mjs";

const POSITION_EPSILON_M = 1e-8;
const SPEED_EPSILON_MPS = 1e-8;

export function compileStopControls(map) {
  const rows = map.stop_controls === undefined ? [] : map.stop_controls;
  indexIds(rows, "stop control");
  const controls = new Map();
  if (rows.length === 0) return controls;

  const movements = new Map(map.movements.map(movement => [movement.id, movement]));
  const stopLines = new Map(map.stop_lines.map(line => [line.id, line]));
  for (const { id, movement_id: movementId, stop_line_id: stopId, min_stop_s: minStopSeconds = 0 } of rows) {
    const movement = movements.get(movementId);
    requireValid(movement && !controls.has(movementId), `Unknown or duplicate STOP movement: ${movementId}`);
    requireValid(stopLines.get(stopId)?.lane_id === movement.incoming_lane_id && stopLines.has(stopId),
      `STOP control ${id} needs a stop line for lane ${movement.incoming_lane_id}`);
    requireValid(Number.isFinite(minStopSeconds) && minStopSeconds >= 0, `Invalid STOP duration for ${id}`);
    controls.set(movementId, { id, stopId, minStopSeconds });
  }
  return controls;
}

function stoppedTicksFor(control, state) {
  if (state?.controlId !== control.id || state.signalGroupId !== control.signalGroupId ||
      !Number.isSafeInteger(state.stoppedTicks) || state.stoppedTicks < 1) return 0;
  return state.stoppedTicks;
}

export function stopControlHolds(control, state, dt) {
  if (!control) return false;
  const stoppedTicks = stoppedTicksFor(control, state);
  if (stoppedTicks === 0) return true;
  const elapsedSeconds = stoppedTicks * dt;
  const rounding = Number.EPSILON * Math.max(elapsedSeconds, control.minStopSeconds);
  return control.minStopSeconds - elapsedSeconds > rounding;
}

export function activeStopControl(permit, signals) {
  return permit?.stopControl ?? (signals?.[permit?.groupId]?.state === "flashing_red" ? permit?.flashStopControl : undefined);
}

export function compileStopCompliance(settings, profiles, { legacy } = {}) {
  requireLegacyFlag(legacy); // G27 1b: resolved by the world (P1b-T2e)
  if (settings === undefined) return null;
  const { seed, approach_m: approach, max_roll_speed_mps: rollSpeed, rolling_willingness_by_type: byType, allow_all_way: allowAllWay } = settings ?? {};
  requireValid(isRecord(settings) && Object.keys(settings).length === (allowAllWay === undefined ? 4 : 5) && Number.isSafeInteger(seed) &&
    (allowAllWay === undefined || typeof allowAllWay === "boolean") &&
    Number.isFinite(approach) && approach > 0 && Number.isFinite(rollSpeed) && rollSpeed > 0 &&
    isRecord(byType) && Object.keys(byType).length > 0 && Object.entries(byType).every(([type, value]) =>
      profiles.has(type) && Number.isFinite(value) && value >= 0 && value <= 1), "Invalid STOP compliance settings");
  const probabilities = new Map(Object.entries(byType));
  const stream = legacy ? null : createEngineStream({ engine: "corridor", seed }); // "off": G27 1b D11

  function plan(agent, front, { permits, traffic, dt }, braking, events) {
    const probability = probabilities.get(agent.type);
    if (probability === undefined || agent.laneChange || agent.offset_m) return;
    const transition = agent.route.transitions.find(row => front <= row.entry + POSITION_EPSILON_M);
    if (!transition || transition.entry - front > approach) return;
    const permit = permits.get(transition.movementId);
    const control = activeStopControl(permit, traffic.signals);
    if (!control || permit.allWayGroup && (!allowAllWay || agent.response?.response_role) || permit.junction || permit.singleLane || permit.railCrossing) return;
    const distance = Math.max(0, transition.entry - front);
    let state = agent.stopCompliance;
    if (state?.controlId !== control.id || state.entry !== transition.entry) {
      const fraction = legacy ? createHash("sha256").update(JSON.stringify(["corridor-stop-compliance-v1", seed, agent.id])).digest().readUInt32LE() / 2 ** 32
        : engineUniform(stream, "engine.corridor.stop_compliance", agent.id, []);
      state = { controlId: control.id, entry: transition.entry, willing: fraction < probability };
      events?.push({ type: "stop_sign_compliance_decision", agent_id: agent.id, agent_type: agent.type, movement_id: transition.movementId,
        stop_control_id: control.id, stop_line_id: control.stopId, decision: state.willing ? "rolling_stop" : "full_stop",
        ...(permit.allWayGroup && { all_way_stop_id: permit.allWayGroup.id }),
        ...(control.signalGroupId && { signal_group_id: control.signalGroupId }), distance_m: distance, approach_speed_mps: agent.speed });
    }
    if (!state.willing || agent.stopState || agent.speed <= SPEED_EPSILON_MPS) return { state };
    const brakingStep = braking * dt;
    // Keep enough distance to reach the configured rolling speed. A step that cannot
    // reach that speed leaves the ordinary stop requirement in force.
    const limit = Math.max(rollSpeed, Math.sqrt(brakingStep ** 2 + rollSpeed ** 2 + 2 * braking * distance) - brakingStep);
    return { state, control, movementId: transition.movementId, distance, rollSpeed, limit };
  }
  return Object.assign(plan, { allowAllWay: allowAllWay === true });
}

export function advanceStopState(agent, nextPosition, nextSpeed, permits, dt, tolerance, { signals, tick, resolveControl } = {}) {
  const { position, speed, stopState } = agent;
  if (!stopState && Math.abs(speed) > SPEED_EPSILON_MPS) return undefined;
  const halfLength = agent.profile.length / 2;
  const front = position + halfLength;
  const transition = agent.route.transitions.find(({ entry }) => front <= entry + POSITION_EPSILON_M);
  if (!transition) return undefined;
  const { entry, movementId } = transition;
  const permit = permits.get(movementId);
  const control = resolveControl ? resolveControl(permit, agent) : activeStopControl(permit, signals);
  const nextFront = nextPosition + halfLength;
  if (!control || entry - front > tolerance || nextFront > entry + POSITION_EPSILON_M) return undefined;
  if (!stopControlHolds(control, stopState, dt)) return stopState;

  // Credit only time spent stationary across an entire simulation step at the line.
  if (Math.abs(speed) > SPEED_EPSILON_MPS || Math.abs(nextSpeed) > SPEED_EPSILON_MPS ||
      Math.abs(nextPosition - position) > POSITION_EPSILON_M) return undefined;
  const stopped = stoppedTicksFor(control, stopState);
  return { controlId: control.id, stoppedTicks: stopped + 1,
    ...(control.signalGroupId !== undefined && { signalGroupId: control.signalGroupId }),
    ...(tick !== undefined && { fullStopTick: stopped > 0 ? stopState.fullStopTick : tick }) };
}
