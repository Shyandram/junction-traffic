import { nativeCore } from "../physics/native-core.js";
import { indexIds, isId, requireValid } from "./road-map.mjs";
import { earliestArrival } from "./corridor-yield.mjs";

const fields = new Set(["id", "movement_ids", "max_convoy_vehicles", "clearance_ticks", "exit_clearance_m", "approach_distance_m",
  "control_source", "yield_setback_m", "priority_rule", "response_priority_roles", "joint_control_id"]);
const sources = new Set(["flagger", "portable_signal", "uncontrolled"]);
const emergencyRoles = new Set(["police", "ambulance", "fire_engine"]);
const nativePlan = nativeCore?.planSingleLaneSections;
if (nativeCore && typeof nativePlan !== "function") throw new Error("JUNCTION_NATIVE_CORE must export planSingleLaneSections");
const sectionInputStride = 15, sectionOutputStride = 4;
const coincides = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= 1e-6;
const length = points => points.slice(1).reduce((sum, point, i) => sum + Math.hypot(...point.map((value, axis) => value - points[i][axis])), 0);
const EPS = 1e-8;

export function jointSingleLaneSpan(section, movement, route) {
  const direction = section?.jointDirections?.get(movement);
  if (!direction) return undefined;
  if (!direction.paths.has(route)) {
    const index = route.transitions.findIndex(transition => transition.movementId === direction.entry);
    const complete = index >= 0 && direction.moves.every((id, offset) => route.transitions[index + offset]?.movementId === id);
    const span = complete && {
      start: route.transitions[index].entry - direction.setback,
      end: route.transitions[index + direction.moves.length - 1].exit + direction.clearance,
      transitions: route.transitions.slice(index, index + direction.moves.length),
    };
    direction.paths.set(route, span || null);
  }
  return direction.paths.get(route);
}

export function singleLaneAllows(section, movement, agent) {
  if (!section || section.permission === movement) return true;
  const span = jointSingleLaneSpan(section, movement, agent.route);
  return Boolean(span && agent.position + agent.profile.length / 2 > span.start + EPS);
}

function linkJointSections(members, lanes, movements, byMovement, protectedEnds) {
  const internalLanes = new Set();
  const controllers = [];
  for (const [id, sections] of members) {
    const error = `Joint single-lane control ${id} requires a contiguous bidirectional chain and common response roles`;
    const first = sections[0];
    requireValid(sections.length >= 2 && sections.every(section => section.responseRoles.size === first.responseRoles.size &&
      [...section.responseRoles].every(role => first.responseRoles.has(role))), error);
    const moves = sections.flatMap(section => section.ids.map(move => movements.get(move)));
    const byStart = new Map(moves.map(move => [move.incoming_lane_id, move]));
    const byEnd = new Map(moves.map(move => [move.outgoing_lane_id, move]));
    const entrances = moves.filter(move => !byEnd.has(move.incoming_lane_id));
    requireValid(byStart.size === moves.length && byEnd.size === moves.length && entrances.length === 2, error);
    const chains = entrances.map(entrance => {
      const chain = [];
      for (let move = entrance; move && chain.length <= sections.length; move = byStart.get(move.outgoing_lane_id)) chain.push(move);
      requireValid(chain.length === sections.length && new Set(chain.map(move => byMovement.get(move.id))).size === sections.length, error);
      return chain;
    });
    requireValid(chains[0].every((move, index) => byMovement.get(move.id) === byMovement.get(chains[1].at(-1 - index).id)), error);
    const ids = entrances.map(move => move.id);
    const uphillEntrances = chains.flatMap((chain, index) => chain.some(move =>
      byMovement.get(move.id).priorityMovement === move.id) ? [ids[index]] : []);
    requireValid(uphillEntrances.length <= 1, `Conflicting uphill priorities in joint single-lane control ${id}`);
    const controller = { ...first, id, ids, sections, readySince: new Map(), priorityMovement: uphillEntrances[0],
      clearance: Math.max(...sections.map(section => section.clearance)) };
    for (const chain of chains) {
      const entry = chain[0].id;
      const direction = { entry, moves: chain.map(move => move.id), paths: new WeakMap(),
        setback: byMovement.get(entry).setback, clearance: byMovement.get(chain.at(-1).id).exitClearance };
      for (const [index, move] of chain.entries()) {
        byMovement.get(move.id).jointDirections.set(move.id, direction);
        if (index === chain.length - 1) continue;
        const lane = move.outgoing_lane_id;
        requireValid(lanes.get(lane).successors.length === 1 &&
          [...lanes.values()].every(row => row.id === move.incoming_lane_id || !row.successors.includes(lane)), error);
        internalLanes.add(lane);
        if (!protectedEnds.has(lane)) protectedEnds.set(lane, []);
        protectedEnds.get(lane).push({ move: move.id, from: 0, until: Infinity });
      }
    }
    for (const section of sections) section.controller = controller;
    controllers.push(controller);
  }
  return { controllers, internalLanes };
}

function uphillMovement(path, ids, sectionId) {
  const tolerance = 1e-6;
  const rise = path.at(-1)[2] - path[0][2];
  const direction = Math.sign(rise);
  requireValid(Math.abs(rise) > tolerance && path.slice(1).every((point, index) => direction * (point[2] - path[index][2]) >= -tolerance),
    `Uphill priority requires an unambiguous slope on section ${sectionId}`);
  return ids[rise > 0 ? 0 : 1];
}

function sectionMask(ids, contains) {
  return Number(contains(ids[0])) + 2 * Number(contains(ids[1]));
}

function planReference(group, busy, ready, response, tick) {
  const lastClear = group.occupied && !busy.length ? tick : group.lastClear;
  const waitingSide = busy.length === 1 ? group.ids.find(id => id !== busy[0]) : undefined;
  const preferredResponse = group.ids.find(id => response.has(id) && id !== group.lastServed) ??
    group.ids.find(id => response.has(id));
  const priorityResponse = response.get(waitingSide) ?? response.get(preferredResponse) ?? null;
  let permission = null, reset = false;
  if (busy.length === 1) {
    const [inUse] = busy;
    if (ready.has(inUse) && !response.has(waitingSide) &&
        (!ready.has(waitingSide) || !group.uncontrolled && group.committed < group.batch)) permission = inUse;
  } else if (!busy.length && (lastClear === null || tick - lastClear >= group.clearance)) {
    if (priorityResponse) permission = priorityResponse.movement_id;
    else if (ready.has(group.priorityMovement)) permission = group.priorityMovement;
    else if (group.uncontrolled) {
      permission = group.ids.filter(id => ready.has(id)).sort((a, b) =>
        group.readySince.get(a) - group.readySince.get(b) || ready.get(a) - ready.get(b) ||
        Number(a === group.lastServed) - Number(b === group.lastServed))[0] ?? null;
    } else permission = group.ids.find(id => ready.has(id) && id !== group.lastServed) ??
      group.ids.find(id => ready.has(id)) ?? null;
    reset = permission !== null;
  }
  return { permission, priorityResponse, lastClear, reset };
}

// The fields of a compiled section or joint controller that never change after compile, and the fields a run changes (exportState, importState).
const COMPILED_FIELDS = new Set(["id", "ids", "batch", "clearance", "exitClearance", "lookahead", "source", "setback", "uncontrolled", "priorityMovement",
  "responseRoles", "jointDirections", "controller", "sections"]);
const RUN_FIELDS = ["priorityResponse", "occupied", "lastClear", "lastServed", "entries", "committed", "permission", "readySince"];

export function compileSingleLaneSections(rows, lanes, movements, permitted) {
  indexIds(rows, "single-lane section");
  if (!rows.length) return null;
  const byMovement = new Map();
  const protectedEnds = new Map();
  const jointMembers = new Map();
  const groups = rows.map(row => {
    const { id, movement_ids: ids, max_convoy_vehicles: batch = 3, clearance_ticks: clearance = 0,
      exit_clearance_m: exitClearance = 0, approach_distance_m: lookahead = 25, control_source: source = "flagger",
      yield_setback_m: setback = 0, priority_rule: priorityRule, response_priority_roles: responsePriority,
      joint_control_id: jointId } = row;
    const uncontrolled = source === "uncontrolled";
    requireValid(Object.keys(row).every(key => fields.has(key)) && Array.isArray(ids) && ids.length === 2 &&
      new Set(ids).size === 2 && Array.from(ids).every(move => movements.has(move) && !byMovement.has(move)) &&
      Number.isSafeInteger(batch) && batch > 0 && Number.isSafeInteger(clearance) && clearance >= 0 &&
      Number.isFinite(exitClearance) && exitClearance >= 0 && Number.isFinite(lookahead) && lookahead > 0 && sources.has(source) &&
      Number.isFinite(setback) && setback >= 0 && (!uncontrolled || setback > 0),
    `Invalid single-lane section ${id}`);
    requireValid(priorityRule === undefined || priorityRule === "uphill" && uncontrolled,
      `Uphill priority requires an uncontrolled section: ${id}`);
    requireValid(jointId === undefined || uncontrolled && isId(jointId), `Joint control requires an uncontrolled section: ${id}`);
    requireValid(responsePriority === undefined || Array.isArray(responsePriority) && responsePriority.length > 0 &&
      new Set(responsePriority).size === responsePriority.length && Array.from(responsePriority).every(role => emergencyRoles.has(role)),
    `Response priority requires unique, recognized emergency roles: ${id}`);
    const [a, b] = ids.map(move => movements.get(move));
    const endpoints = [a.incoming_lane_id, a.outgoing_lane_id, b.incoming_lane_id, b.outgoing_lane_id];
    requireValid(new Set(endpoints).size === 4 && a.path_m.length === b.path_m.length &&
      a.path_m.every((point, index) => coincides(point, b.path_m.at(-1 - index))) &&
      [a, b].every(({ incoming_lane_id: start, outgoing_lane_id: end, path_m: path }) =>
        coincides(lanes.get(start).centerline_m.at(-1), path[0]) && coincides(lanes.get(end).centerline_m[0], path.at(-1))),
    `Single-lane paths must coincide in opposite directions with distinct approach and exit lanes: ${id}`);
    requireValid([a, b].every(move => setback < length(lanes.get(move.incoming_lane_id).centerline_m)), `Single-lane yield setback exceeds approach: ${id}`);
    const priorityMovement = priorityRule === "uphill" ? uphillMovement(a.path_m, ids, id) : undefined;
    const group = { id, ids: [...ids], batch, clearance, exitClearance, lookahead, source, setback, uncontrolled, priorityMovement,
      responseRoles: new Set(responsePriority), priorityResponse: null, occupied: false, lastClear: null, lastServed: null,
      entries: 0, committed: 0, permission: null, readySince: new Map(), jointDirections: new Map() };
    if (jointId !== undefined) {
      if (!jointMembers.has(jointId)) jointMembers.set(jointId, []);
      jointMembers.get(jointId).push(group);
    }
    for (const [index, move] of ids.entries()) {
      const permit = permitted.get(move) ?? { conflicts: new Set() };
      permit.conflicts.add(ids[1 - index]);
      permit.singleLane = group;
      permit.allowConcurrentFollowers = true;
      permitted.set(move, permit);
      byMovement.set(move, group);
      if (setback > 0) {
        const { incoming_lane_id: start, outgoing_lane_id: end } = movements.get(move);
        for (const [id, from, until] of [[start, length(lanes.get(start).centerline_m) - setback, Infinity], [end, 0, exitClearance]]) {
          if (!protectedEnds.has(id)) protectedEnds.set(id, []);
          protectedEnds.get(id).push({ move, from, until });
        }
      }
    }
    return group;
  });
  const { controllers, internalLanes } = linkJointSections(jointMembers, lanes, movements, byMovement, protectedEnds);
  const scheduling = [...groups.filter(group => !group.controller), ...controllers];
  const batchInput = nativePlan && new Float64Array(scheduling.length * sectionInputStride);
  const batchOutput = nativePlan && new Float64Array(scheduling.length * sectionOutputStride);

  function plan(agents, reservations, tick, canApproach, events, emergency) {
    const ready = new Map();
    const response = new Map();
    const uncontrolledApproaches = new Map();
    const uncontrolledResponders = new Map();
    const jointBusy = new Set();
    for (const section of groups) for (const [move, direction] of section.jointDirections) {
      if (reservations.get(move)?.size) jointBusy.add(direction.entry);
    }
    for (const agent of agents) {
      const front = agent.position + agent.profile.length / 2;
      for (const transition of agent.route.transitions) {
        const group = byMovement.get(transition.movementId);
        if (!group) continue;
        const direction = group.jointDirections.get(transition.movementId);
        if (direction) {
          if (direction.entry !== transition.movementId) continue;
          const span = jointSingleLaneSpan(group, transition.movementId, agent.route);
          if (!span) continue;
          if (front > span.start + EPS && agent.position - agent.profile.length / 2 < span.end - EPS) {
            jointBusy.add(direction.entry);
          }
        }
        const distance = transition.entry - group.setback - front;
        if (distance < -1e-8 || distance > group.lookahead || !canApproach(agent, transition, front, Math.max(0, distance))) continue;
        if (!group.uncontrolled) {
          ready.set(transition.movementId, 0);
          if (group.responseRoles.has(agent.response?.response_role) && !response.has(transition.movementId)) {
            response.set(transition.movementId, { agent_id: agent.id, movement_id: transition.movementId, ...agent.response });
          }
        }
        else {
          const movement = transition.movementId;
          const eta = earliestArrival(Math.max(0, distance), agent.speed, agent.cruise, agent.profile.acceleration);
          ready.set(movement, Math.min(eta, ready.get(movement) ?? Infinity));
          if (!emergency?.signals.size || !group.responseRoles.size) continue;
          if (!uncontrolledApproaches.has(movement)) uncontrolledApproaches.set(movement, []);
          uncontrolledApproaches.get(movement).push(agent.id);
          const signal = emergency.signals.get(agent.id);
          if (signal?.active && signal.siren && signal.lights && group.responseRoles.has(agent.response?.response_role) &&
              !agent.vehicleFailure && !agent.roadIncidentIds?.length) {
            if (!uncontrolledResponders.has(movement)) uncontrolledResponders.set(movement, []);
            uncontrolledResponders.get(movement).push({ agent, eta });
          }
        }
      }
    }
    const busyByGroup = scheduling.map((group, groupIndex) => {
      const busy = group.ids.filter(id => group.sections ? jointBusy.has(id) : reservations.get(id)?.size);
      if (group.uncontrolled) for (const [index, id] of group.ids.entries()) {
        if (!ready.has(id)) group.readySince.delete(id);
        else if (!group.readySince.has(id)) group.readySince.set(id, tick);
        const drivers = uncontrolledApproaches.get(group.ids[1 - index]);
        if (!drivers?.length) continue;
        const responders = uncontrolledResponders.get(id) ?? [];
        const selected = responders.filter(({ agent }) => drivers.every(driver => emergency.readyByDriver.get(driver)?.includes(agent.id)))
          .sort((a, b) => a.eta - b.eta || (a.agent.id < b.agent.id ? -1 : Number(a.agent.id > b.agent.id)))[0]?.agent;
        if (selected) response.set(id, { agent_id: selected.id, movement_id: id, ...selected.response,
          priority_basis: "driver_yield", yielding_agent_ids: [...drivers].sort() });
      }
      if (nativePlan) {
        const [first, second] = group.ids;
        batchInput.set([sectionMask(group.ids, id => ready.has(id)), sectionMask(group.ids, id => busy.includes(id)),
          sectionMask(group.ids, id => response.has(id)), group.ids.indexOf(group.priorityMovement), group.ids.indexOf(group.lastServed),
          Number(group.uncontrolled), group.committed, group.batch, Number(group.occupied), group.lastClear ?? -1, group.clearance,
          group.readySince.get(first) ?? Infinity, group.readySince.get(second) ?? Infinity,
          ready.get(first) ?? Infinity, ready.get(second) ?? Infinity], groupIndex * sectionInputStride);
      }
      return busy;
    });
    if (nativePlan) nativePlan(batchInput, tick, batchOutput);
    for (const [index, group] of scheduling.entries()) {
      const busy = busyByGroup[index];
      const row = index * sectionOutputStride;
      const { permission, priorityResponse, lastClear, reset } = nativePlan ? {
        permission: group.ids[batchOutput[row]] ?? null,
        priorityResponse: response.get(group.ids[batchOutput[row + 1]]) ?? null,
        lastClear: batchOutput[row + 2] < 0 ? null : batchOutput[row + 2],
        reset: Boolean(batchOutput[row + 3]),
      } : planReference(group, busy, ready, response, tick);
      group.lastClear = lastClear;
      group.occupied = busy.length > 0;
      if (reset) {
        group.entries = 0;
        group.committed = 0;
        for (const section of group.sections ?? []) section.entries = 0;
      }
      const previousYields = group.priorityResponse?.yielding_agent_ids;
      const nextYields = priorityResponse?.yielding_agent_ids;
      if (group.priorityResponse?.agent_id !== priorityResponse?.agent_id ||
          group.priorityResponse?.movement_id !== priorityResponse?.movement_id ||
          previousYields?.length !== nextYields?.length || nextYields?.some((id, index) => id !== previousYields[index])) events.push({
        type: "single_lane_response_priority",
        section_id: byMovement.get(priorityResponse?.movement_id ?? group.priorityResponse?.movement_id)?.id ?? group.id,
        control_source: group.source, ...(group.sections && { joint_control_id: group.id }),
        ...(priorityResponse ?? { agent_id: null, movement_id: null }),
      });
      group.priorityResponse = priorityResponse;
      for (const section of group.sections ?? [group]) {
        const next = group.sections ?
          section.ids.find(id => section.jointDirections.get(id).entry === permission) ?? null : permission;
        if (section.permission !== next) events.push({ type: "single_lane_phase", section_id: section.id,
          movement_id: next, control_source: section.source, ...(group.sections && { joint_control_id: group.id }) });
        section.permission = next;
      }
    }
  }

  function commit(group) {
    group.occupied = true;
    group.committed++;
    if (group.controller) group.controller.occupied = true;
  }

  function enter(group, movementId, agent, events) {
    group.occupied = true;
    group.lastServed = movementId;
    if (group.controller) {
      const { entry } = group.jointDirections.get(movementId);
      if (movementId === entry) {
        group.controller.lastServed = entry;
        group.controller.readySince.delete(entry);
      }
    }
    group.readySince.delete(movementId);
    group.entries++;
    events.push({ type: "single_lane_enter", section_id: group.id, movement_id: movementId, agent_id: agent.id,
      convoy_index: group.entries, control_source: group.source,
      ...(group.controller && { joint_control_id: group.controller.id }), ...agent.response });
  }
  function reserveLaneObstacle(lane, interval, reservations) {
    for (const { move, from, until } of protectedEnds.get(lane) ?? []) {
      if (interval.until <= from + 1e-8 || interval.from >= until - 1e-8) continue;
      if (!reservations.has(move)) reservations.set(move, new Set());
      reservations.get(move).add(interval.id);
    }
  }

  // G27 1b C-MZ1 rev 5.1 D1 (world.fork()): the run state of every section and joint controller, as data. The compiled sections are shared by a world and
  // its forks (permits, routes and occupancy refer to them); each world keeps its own copy of these fields and loads it before each of its steps
  // (CorridorWorld #controlState). A field that is neither compiled nor listed here refuses the export, so a new run field needs a fork rule.
  const runGroups = [...groups, ...controllers];
  function exportState() {
    return runGroups.map(group => {
      const unclassified = Object.keys(group).filter(key => !COMPILED_FIELDS.has(key) && !RUN_FIELDS.includes(key));
      requireValid(!unclassified.length, `Unclassified single-lane section state ${unclassified.join(", ")} at ${group.id}`);
      return Object.fromEntries(RUN_FIELDS.map(key => [key, key === "readySince" ? new Map(group.readySince) : structuredClone(group[key])]));
    });
  }
  function importState(state) {
    requireValid(Array.isArray(state) && state.length === runGroups.length, "Invalid single-lane section state");
    for (const [index, group] of runGroups.entries()) {
      for (const key of RUN_FIELDS) if (key !== "readySince") group[key] = structuredClone(state[index][key]);
      group.readySince.clear(); // the same Map, refilled in order
      for (const [movement, tick] of state[index].readySince) group.readySince.set(movement, tick);
    }
  }

  return { plan, commit, enter, reserveLaneObstacle, internalLanes, exportState, importState,
    supportsRoute: route => !internalLanes.has(route.laneIds[0]) && !internalLanes.has(route.laneIds.at(-1)),
    observe: () => groups.map(({ id, ids, permission, source, priorityMovement, priorityResponse, controller }) => {
      const response = controller?.priorityResponse ?? priorityResponse;
      return { id, permitted_movement_id: permission, control_source: source, ...(priorityMovement && { priority_movement_id: priorityMovement }),
        ...(controller && { joint_control_id: controller.id }), ...(response && ids.includes(response.movement_id) &&
          { priority_response: { ...response } }) };
    }) };
}
