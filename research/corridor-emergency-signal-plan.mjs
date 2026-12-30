import { isRed } from "./signal-timeline.mjs";
import { indexIds, requireValid } from "./road-map.mjs";

export const EMERGENCY_SIGNAL_SOURCE = "emergency_signal_preemption";
const fields = new Set(["id", "signal_group_ids", "yellow_ticks", "all_red_ticks", "recovery_all_red_ticks"]);
const ordinaryStates = new Set(["green", "yellow", "red", "red_yellow"]);
const positiveTicks = ticks => Number.isSafeInteger(ticks) && ticks > 0;

export function compileEmergencySignalPlan(rows, { map, permits, externalSignalGroupIds = [], railSignalGroupIds = [], signalFaults = [] }) {
  if (rows === undefined) return null;
  indexIds(rows, "emergency signal controller");
  if (rows.length === 0) return null;

  const external = new Set(externalSignalGroupIds);
  const rail = new Set(railSignalGroupIds);
  const faultGroups = new Set(signalFaults.map(fault => fault.signal_group_id));
  for (const cabinet of map.signal_fail_safes ?? []) {
    for (const group of Object.keys(cabinet.fallback_displays)) faultGroups.add(group);
  }
  const groups = new Map(map.signal_groups.map(group => [group.id, group.movement_ids]));
  const claimed = new Set();
  const byMovement = new Map();
  const allCrosswalks = map.crosswalks ?? [];
  const controllers = rows.map(row => {
    const { id, signal_group_ids: ids, yellow_ticks: yellow, all_red_ticks: allRed, recovery_all_red_ticks: recovery } = row;
    requireValid(Object.keys(row).every(key => fields.has(key)) && Array.isArray(ids) && ids.length > 0 &&
      new Set(ids).size === ids.length && [...ids].every(group => groups.has(group)) && [yellow, allRed, recovery].every(positiveTicks),
    `Invalid emergency signal groups or timing for ${id}`);

    const movementGroups = new Map();
    const vehicleGroups = [];
    for (const group of ids) {
      requireValid(!claimed.has(group), `Overlapping emergency signal group ${group} at ${id}`);
      requireValid(!external.has(group), `External signal group ${group} cannot use emergency signal priority at ${id}`);
      requireValid(!rail.has(group), `Rail signal group ${group} cannot use emergency signal priority at ${id}`);
      requireValid(!faultGroups.has(group), `Fault-controlled signal group ${group} cannot use emergency signal priority at ${id}`);
      claimed.add(group);
      const movements = groups.get(group);
      const pedestrianGroup = allCrosswalks.some(crosswalk => crosswalk.signal_group_id === group);
      requireValid(!movements.length || !pedestrianGroup, `Mixed vehicle and pedestrian signal group ${group} at ${id}`);
      requireValid(movements.length > 0 || pedestrianGroup, `Unbound emergency signal group ${group} at ${id}`);
      if (movements.length) vehicleGroups.push(group);
      for (const movement of movements) {
        const permit = permits.get(movement);
        requireValid(permit?.groupId === group && !permit.yieldRule && !permit.railCrossing && !permit.singleLane &&
          !permit.junction && !permit.allWayGroup, `Emergency signal priority requires a protected movement: ${movement} at ${id}`);
        movementGroups.set(movement, group);
        byMovement.set(movement, id);
      }
    }
    requireValid(vehicleGroups.length > 0, `Emergency signal controller ${id} requires a vehicle group`);

    for (const [movement, permit] of permits) {
      const group = movementGroups.get(movement);
      for (const other of permit.conflicts) {
        const otherGroup = movementGroups.get(other);
        if (group === undefined && otherGroup === undefined) continue;
        requireValid(group !== undefined && otherGroup !== undefined && group !== otherGroup,
          `Emergency signal controller ${id} must separate and control conflicting movements ${movement} and ${other}`);
      }
    }
    const crosswalks = [];
    for (const { id: crossing, signal_group_id: group, conflict_movement_ids: conflicts } of allCrosswalks) {
      const controlled = ids.includes(group);
      const conflictsWithController = conflicts.some(movement => movementGroups.has(movement));
      if (!controlled && !conflictsWithController) continue;
      requireValid(controlled && conflicts.every(movement => movementGroups.has(movement)),
        `Emergency signal controller ${id} needs independent control of the entire conflict set for crosswalk ${crossing}`);
      crosswalks.push(crossing);
    }
    return { id, movementGroups, vehicleGroups, crosswalks, yellow, allRed, recovery,
      red: Object.fromEntries(ids.map(group => [group, "red"])) };
  });

  function step(previous, inputs) {
    const states = new Map();
    const overrides = new Map();
    const observations = [];
    for (const controller of controllers) {
      const state = advance(controller, previous?.get(controller.id), inputs);
      if (!state) continue;
      states.set(controller.id, state);
      for (const [group, color] of Object.entries(state.commands)) {
        overrides.set(group, { state: color, source: EMERGENCY_SIGNAL_SOURCE, emergency_agent_id: state.agentId,
          emergency_signal_controller_id: controller.id });
      }
      observations.push({ controller_id: controller.id, agent_id: state.agentId, movement_id: state.movementId,
        signal_group_id: state.group, phase: state.phase, phase_started_tick: state.tick, command_overrides: { ...state.commands } });
    }
    return { states, overrides, observations };
  }

  return { byMovement, step };
}

function advance(controller, current, { tick, requests, signals, occupiedMovements, blockedCrossings, occupiedCrosswalks }) {
  const { movementGroups, vehicleGroups, crosswalks, red, yellow, allRed, recovery } = controller;
  const setPhase = (phase, commands = red) => ({ ...current, phase, tick, commands });
  if (!current) {
    const request = requests.find(row => row.phase === "approaching" && movementGroups.has(row.movementId));
    if (!request || Object.keys(red).some(id => !ordinaryStates.has(signals[id]?.state))) return undefined;
    current = { agentId: request.agentId, movementId: request.movementId, group: movementGroups.get(request.movementId) };
    const endingGreens = vehicleGroups.filter(id => !isRed(signals[id].state));
    if (!endingGreens.length) return setPhase("all_red");
    const commands = { ...red };
    for (const group of endingGreens) commands[group] = "yellow";
    return setPhase("yellow", commands);
  }

  const elapsed = tick - current.tick;
  if (current.phase === "yellow") return elapsed >= yellow ? setPhase("all_red") : current;
  if (current.phase === "release_yellow") return elapsed >= yellow ? setPhase("recovery_all_red") : current;

  const request = requests.find(row => row.agentId === current.agentId && row.movementId === current.movementId);
  if (current.phase === "granted") {
    return request ? current : setPhase("release_yellow", { ...red, [current.group]: "yellow" });
  }

  // Restart the minimum interval if the prior commanded all-red was not confirmed by the displayed signals.
  if (Object.keys(red).some(id => !isRed(signals[id]?.state))) return setPhase(current.phase);
  const canGrant = current.phase === "all_red" && request?.phase === "approaching";
  const minimum = canGrant ? allRed : current.phase === "recovery_all_red" ? recovery : Math.max(allRed, recovery);
  if (elapsed < minimum || !occupiedMovements || [...movementGroups.keys()].some(id => occupiedMovements.has(id))) return current;
  if (crosswalks.length && (!occupiedCrosswalks || !blockedCrossings || crosswalks.some(id => occupiedCrosswalks.has(id)) ||
    [...movementGroups.keys()].some(id => blockedCrossings.has(id)))) return current;

  return canGrant ? setPhase("granted", { ...red, [current.group]: "green" }) : undefined;
}
