const CONNECTED_3D = "connected-3d-v1";
const SEAM_TOLERANCE_M = 0.05;

export const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
export const isId = value => typeof value === "string" && value.trim() !== "";
export const isVector = value => Array.isArray(value) && value.length === 3 &&
  Number.isFinite(value[0]) && Number.isFinite(value[1]) && Number.isFinite(value[2]);

export function requireValid(condition, message) {
  if (!condition) throw new Error(message);
}

export function indexIds(rows, label) {
  requireValid(Array.isArray(rows), `Expected ${label} array`);
  const ids = new Set();
  for (const row of rows) {
    requireValid(isRecord(row) && isId(row.id) && !ids.has(row.id), `Missing or duplicate ${label} ID`);
    ids.add(row.id);
  }
  return ids;
}

function checkReferences(ids, references, label) {
  requireValid(Array.isArray(references), `Expected ${label} references`);
  for (const reference of references) requireValid(ids.has(reference), `Unknown ${label}: ${reference}`);
}

function distance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function isPolyline(points) {
  if (!Array.isArray(points) || points.length < 2 || !isVector(points[0])) return false;
  for (let index = 1; index < points.length; index++) {
    if (!isVector(points[index])) return false;
    const length = distance(points[index - 1], points[index]);
    if (!Number.isFinite(length) || length <= 0) return false;
  }
  return true;
}

function validateConnectedTopology(map) {
  const byId = new Map(map.lanes.map(lane => [lane.id, lane]));
  const connectedByMovement = new Map();
  for (const lane of map.lanes) {
    requireValid(isPolyline(lane.centerline_m), `Invalid centerline: ${lane.id}`);
    requireValid(Array.isArray(lane.allowed_types) && [...lane.allowed_types].every(isId),
      `Invalid allowed types: ${lane.id}`);
    requireValid(new Set(lane.successors).size === lane.successors.length,
      `Duplicate successor lane: ${lane.id}`);
    requireValid(lane.speed_limit_mps === undefined || Number.isFinite(lane.speed_limit_mps) && lane.speed_limit_mps > 0,
      `Invalid lane speed limit: ${lane.id}`);
  }
  for (const movement of map.movements) {
    const incoming = byId.get(movement.incoming_lane_id);
    const outgoing = byId.get(movement.outgoing_lane_id);
    requireValid(incoming.successors.includes(outgoing.id), `Undeclared successor for movement: ${movement.id}`);
    const path = movement.path_m;
    requireValid(isPolyline(path), `Invalid movement path: ${movement.id}`);
    requireValid(distance(incoming.centerline_m.at(-1), path[0]) <= SEAM_TOLERANCE_M &&
      distance(path.at(-1), outgoing.centerline_m[0]) <= SEAM_TOLERANCE_M,
    `Disconnected movement path: ${movement.id}`);
    if (!connectedByMovement.has(incoming.id)) connectedByMovement.set(incoming.id, new Set());
    connectedByMovement.get(incoming.id).add(outgoing.id);
  }
  for (const lane of map.lanes) {
    for (const successor of lane.successors) {
      if (connectedByMovement.get(lane.id)?.has(successor)) continue;
      requireValid(distance(lane.centerline_m.at(-1), byId.get(successor).centerline_m[0]) <= SEAM_TOLERANCE_M,
        `Disconnected lane seam: ${lane.id} -> ${successor}`);
    }
  }
}

function validateDestinationGroups(groups, lanes) {
  indexIds(groups, "destination group");
  const byId = new Map(lanes.map(lane => [lane.id, lane]));
  for (const { id, lane_ids: ids } of groups) {
    requireValid(Array.isArray(ids) && ids.length >= 2 && new Set(ids).size === ids.length,
      `Expected distinct terminal lanes for destination group ${id}`);
    const outlets = ids.map(laneId => {
      const lane = byId.get(laneId);
      requireValid(lane && !lane.successors.length, `Expected terminal lane ${laneId} in destination group ${id}`);
      const end = lane.centerline_m.at(-1);
      const previous = lane.centerline_m.at(-2);
      const dx = end[0] - previous[0];
      const dy = end[1] - previous[1];
      const length = Math.hypot(dx, dy);
      requireValid(length > 0, `Invalid terminal heading on ${laneId} in destination group ${id}`);
      return { end, forward: [dx / length, dy / length] };
    });
    for (const [i, current] of outlets.entries()) {
      const [x, y] = current.forward;
      for (const prior of outlets.slice(0, i)) {
        const [u, v] = prior.forward;
        const [dx, dy, dz] = current.end.map((component, axis) => component - prior.end[axis]);
        requireValid(Math.abs(dz) <= 0.75 && Math.max(Math.abs(dx * x + dy * y), Math.abs(dx * u + dy * v)) <= 1 &&
          x * u + y * v >= Math.cos(Math.PI / 9), `Destination group ${id} must use a common terminal cross-section`);
      }
    }
  }
}

export function waitingAreaChannels(box) {
  return box.channels ?? [box];
}

export function validateMap(map) {
  requireValid(isRecord(map), "Expected a semantic map");
  const hasTopology = Object.hasOwn(map, "topology_version");
  requireValid(!hasTopology || map.topology_version === CONNECTED_3D,
    `Unsupported topology version: ${map.topology_version}`);
  const laneIds = indexIds(map.lanes, "lane");
  const movementIds = indexIds(map.movements, "movement");
  const stopIds = indexIds(map.stop_lines, "stop line");
  const signalIds = indexIds(map.signal_groups, "signal group");
  for (const lane of map.lanes) checkReferences(laneIds, lane.successors, "successor lane");
  for (const movement of map.movements) {
    checkReferences(laneIds, [movement.incoming_lane_id, movement.outgoing_lane_id], "movement lane");
    checkReferences(movementIds, movement.conflict_movement_ids ?? [], "conflicting movement");
    requireValid(movement.speed_limit_mps === undefined || Number.isFinite(movement.speed_limit_mps) && movement.speed_limit_mps > 0,
      `Invalid movement speed limit: ${movement.id}`);
  }
  for (const stop of map.stop_lines) {
    requireValid(Array.isArray(stop.line_m) && stop.line_m.length >= 2 && stop.line_m.every(isVector),
      `Invalid stop line geometry: ${stop.id}`);
  }
  for (const signal of map.signal_groups) {
    checkReferences(stopIds, signal.stop_line_ids, "stop line");
    checkReferences(movementIds, signal.movement_ids, "signal movement");
  }
  const signalById = new Map(map.signal_groups.map(signal => [signal.id, signal]));
  for (const box of map.waiting_areas ?? []) {
    requireValid(box.require_new_exit_green === undefined || typeof box.require_new_exit_green === "boolean",
      `Waiting area ${box.id} requires a boolean require_new_exit_green`);
    if (box.channels !== undefined) {
      requireValid(hasTopology && Array.isArray(box.channels) && box.channels.length > 0 &&
        ["entry_movement_id", "exit_movement_id", "slot_centers_m", "capacity"].every(key => !Object.hasOwn(box, key)),
      `Waiting area ${box.id} must configure capacity, slots and movements per channel`);
      indexIds(box.channels, "waiting area channel");
    }
    for (const channel of waitingAreaChannels(box)) {
      for (const [movementId, signalId] of [
        [channel.entry_movement_id, box.entry_signal_group_id],
        [channel.exit_movement_id, box.exit_signal_group_id],
      ]) {
        const signal = signalById.get(signalId);
        requireValid(movementIds.has(movementId) && signal?.movement_ids.includes(movementId),
          `Signal ${signalId} in waiting area ${box.id} controls no movement named ${movementId}`);
      }
    }
  }
  for (const crossing of map.crosswalks ?? []) {
    checkReferences(signalIds, crossing.signal_group_id == null ? [] : [crossing.signal_group_id], "crosswalk signal");
    checkReferences(movementIds, crossing.conflict_movement_ids ?? [], "crosswalk conflict");
  }
  if (hasTopology) validateConnectedTopology(map);
  if (map.destination_groups !== undefined) {
    requireValid(hasTopology, "Destination groups require connected lane geometry");
    validateDestinationGroups(map.destination_groups, map.lanes);
  }
  if (map.route_restrictions !== undefined) {
    requireValid(hasTopology, "Route restrictions require connected lane geometry");
    indexIds(map.route_restrictions, "route restriction");
    const affected = new Set();
    for (const { id, kind, lane_groups, applies_to_types, except_types, active_ticks, calendar } of map.route_restrictions) {
      requireValid(["no", "only"].includes(kind) && Array.isArray(lane_groups) && lane_groups.length >= 2,
        `Invalid route restriction: ${id}`);
      for (const types of [applies_to_types, except_types]) {
        requireValid(types === undefined || Array.isArray(types) && types.length > 0 &&
          new Set(types).size === types.length && types.every(isId), `Invalid route restriction vehicle types: ${id}`);
      }
      if (active_ticks !== undefined) {
        requireValid(Array.isArray(active_ticks) && active_ticks.length > 0 && active_ticks.every((row, index) =>
          Number.isSafeInteger(row?.tick) && row.tick >= 0 && Number.isSafeInteger(row.until_tick) && row.until_tick > row.tick &&
          (index === 0 || active_ticks[index - 1].until_tick <= row.tick)), `Invalid route restriction active intervals: ${id}`);
      }
      if (calendar !== undefined) {
        requireValid(active_ticks === undefined && Array.isArray(calendar) && calendar.length > 0 && calendar.every(row =>
          Number.isSafeInteger(row?.weekdays) && row.weekdays >= 1 && row.weekdays <= 127 &&
          Number.isSafeInteger(row.from_minute) && row.from_minute >= 0 &&
          Number.isSafeInteger(row.until_minute) && row.until_minute > row.from_minute && row.until_minute <= 1440),
        `Invalid route restriction calendar: ${id}`);
      }
      for (const group of lane_groups) {
        requireValid(Array.isArray(group) && group.length > 0 && new Set(group).size === group.length,
          `Invalid route restriction lane group: ${id}`);
        checkReferences(laneIds, group, "route restriction lane");
        for (const lane of group) affected.add(lane);
      }
    }
    requireValid((map.lane_change_zones ?? []).every(row => !affected.has(row.source_lane_id) && !affected.has(row.target_lane_id)),
      "Lane-change zones cannot touch route restriction lanes");
  }
  return { laneIds, signalIds };
}

function routeFrontier(weighted) {
  const queue = [];
  let cursor = 0;
  let ordinal = 0;
  const earlier = (a, b) => a.cost < b.cost || a.cost === b.cost && a.ordinal < b.ordinal;
  return {
    push(entry) {
      if (!weighted) return queue.push(entry);
      entry.ordinal = ordinal++;
      let index = queue.length;
      queue.push(entry);
      while (index > 0) {
        const parent = (index - 1) >>> 1;
        if (!earlier(entry, queue[parent])) break;
        queue[index] = queue[parent];
        index = parent;
      }
      queue[index] = entry;
    },
    take() {
      if (!weighted) return queue[cursor++];
      const first = queue[0];
      const last = queue.pop();
      if (!queue.length) return first;
      let index = 0;
      while (index * 2 + 1 < queue.length) {
        let child = index * 2 + 1;
        if (child + 1 < queue.length && earlier(queue[child + 1], queue[child])) child++;
        if (!earlier(queue[child], last)) break;
        queue[index] = queue[child];
        index = child;
      }
      queue[index] = last;
      return first;
    },
  };
}

export function createLaneNetwork(map, { resolveCalendar, routing = "lane-count" } = {}) {
  validateMap(map);
  requireValid(map.topology_version === CONNECTED_3D, `Routing requires topology version ${CONNECTED_3D}`);
  requireValid(["lane-count", "distance", "free-flow-time"].includes(routing), "Invalid corridor routing mode");
  const weighted = routing !== "lane-count";
  const pathLength = points => points.slice(1).reduce((length, point, index) => length + distance(point, points[index]), 0);
  const cost = (length, speed) => routing === "distance" ? length : length / speed;
  const lanes = new Map(map.lanes.map(lane => [lane.id, {
    successors: [...lane.successors],
    allowedTypes: new Set(lane.allowed_types),
    ...(weighted && { speed: lane.speed_limit_mps ?? 50 / 3.6,
      cost: cost(pathLength(lane.centerline_m), lane.speed_limit_mps ?? 50 / 3.6) }),
  }]));
  const connectors = new Map();
  if (weighted) for (const { incoming_lane_id: from, outgoing_lane_id: to, path_m: path, speed_limit_mps: speed } of map.movements) {
    if (!connectors.has(from)) connectors.set(from, new Map());
    connectors.get(from).set(to, cost(pathLength(path), speed ?? Math.min(lanes.get(from).speed, lanes.get(to).speed)));
  }
  const patterns = (map.route_restrictions ?? []).map(({ kind, lane_groups, applies_to_types, except_types, active_ticks, calendar }) => ({
    kind, groups: lane_groups.map(group => new Set(group)), appliesTo: applies_to_types && new Set(applies_to_types),
    exceptions: new Set(except_types),
    intervals: calendar ? resolveCalendar?.(calendar) ?? [] : active_ticks?.map(({ tick, until_tick }) => ({ tick, until_tick })),
  }));
  const starts = new Map();
  const hasStaticRestrictions = patterns.some(row => !row.intervals);
  for (const [index, pattern] of patterns.entries()) {
    for (const lane of pattern.groups[0]) {
      if (!starts.has(lane)) starts.set(lane, []);
      starts.get(lane).push([index, 1]);
    }
  }

  function advance(active, lane, type, onScheduledViolation) {
    const next = [];
    for (const [rule, count] of active) {
      const pattern = patterns[rule];
      const { kind, groups } = pattern;
      const matches = groups[count].has(lane);
      if (kind === "only" && !matches || kind === "no" && matches && count === groups.length - 1) {
        if (!onScheduledViolation) return null;
        onScheduledViolation(pattern);
      }
      if (matches && count + 1 < groups.length) next.push([rule, count + 1]);
    }
    for (const start of starts.get(lane) ?? []) {
      const { appliesTo, exceptions, intervals } = patterns[start[0]];
      if (Boolean(intervals) === Boolean(onScheduledViolation) && (!appliesTo || appliesTo.has(type)) &&
          !exceptions.has(type)) next.push(start);
    }
    return next;
  }

  function routeState(ids, type) {
    let active = [];
    for (const [index, lane] of ids.entries()) {
      if (!lanes.get(lane)?.allowedTypes.has(type) || index && !lanes.get(ids[index - 1]).successors.includes(lane)) return null;
      active = advance(active, lane, type);
      if (!active) return null;
    }
    return active;
  }

  const legCost = (from, to, delays) => weighted ? lanes.get(to).cost + (connectors.get(from)?.get(to) ?? 0) + (delays?.get(to) ?? 0) : 1;

  function legArrival(from, to, end, elapsed, delays, timing) {
    const clearAt = to === end ? undefined : timing?.clearanceByLane.get(to);
    if (clearAt === undefined) return elapsed + legCost(from, to, delays);
    // The earliest exit is a FIFO function of arrival. Later labels cannot
    // overtake an earlier label at the same lane and restriction state.
    return Math.max(elapsed + legCost(from, to), clearAt);
  }

  function restrictedRoute(start, end, type, prefix, excluded, delays, timing) {
    const active = routeState([...prefix, start], type);
    if (!active) return null;
    const queue = routeFrontier(weighted);
    const key = (lane, state) => JSON.stringify([lane, state]);
    const initialKey = key(start, active);
    const elapsed = timing?.elapsed ?? 0;
    const best = new Map([[initialKey, elapsed]]);
    queue.push({ lane: start, active, parent: null, key: initialKey, cost: elapsed });
    let entry;
    while ((entry = queue.take())) {
      if (entry.cost !== best.get(entry.key)) continue;
      if (entry.lane === end) {
        const route = [];
        for (let current = entry; current; current = current.parent) route.push(current.lane);
        return route.reverse();
      }
      for (const lane of lanes.get(entry.lane).successors) {
        if (excluded?.has(lane) || !lanes.get(lane).allowedTypes.has(type)) continue;
        const state = advance(entry.active, lane, type);
        if (!state) continue;
        const id = key(lane, state);
        const total = legArrival(entry.lane, lane, end, entry.cost, delays, timing);
        if (total >= (best.get(id) ?? Infinity)) continue;
        best.set(id, total);
        queue.push({ lane, active: state, parent: entry, key: id, cost: total });
      }
    }
    return null;
  }

  function findRoute(startId, endId, agentType, { excludedLanes, prefixLanes = [], laneDelays, timing } = {}) {
    requireValid(lanes.has(startId), `Unknown route start: ${startId}`);
    requireValid(lanes.has(endId), `Unknown route end: ${endId}`);
    requireValid(isId(agentType), "Invalid route agent type");
    if (!lanes.get(startId).allowedTypes.has(agentType) || !lanes.get(endId).allowedTypes.has(agentType)) return null;
    if (weighted || hasStaticRestrictions) return restrictedRoute(startId, endId, agentType, prefixLanes, excludedLanes, laneDelays, timing);

    const queue = [startId];
    const previous = new Map([[startId, null]]);
    for (let index = 0; index < queue.length; index++) {
      const id = queue[index];
      if (id === endId) {
        const route = [];
        for (let current = endId; current !== null; current = previous.get(current)) route.push(current);
        return route.reverse();
      }
      for (const next of lanes.get(id).successors) {
        if (previous.has(next) || excludedLanes?.has(next) || !lanes.get(next).allowedTypes.has(agentType)) continue;
        previous.set(next, id);
        queue.push(next);
      }
    }
    return null;
  }

  // routesFrom(start, type)(end) is findRoute(start, end, type), for many ends: one search from the start finds them all. (A search
  // takes the lanes in the same order whatever its end is, and keeps the first way to each.)
  function routesFrom(startId, agentType) {
    if (weighted) return endId => findRoute(startId, endId, agentType);
    requireValid(lanes.has(startId), `Unknown route start: ${startId}`);
    requireValid(isId(agentType), "Invalid route agent type");
    let found; // lane -> the first entry that reached it
    const search = () => {
      found = new Map();
      const start = lanes.get(startId).allowedTypes.has(agentType) && { lane: startId, active: routeState([startId], agentType), parent: null };
      if (!start || !start.active) return;
      const queue = [start], seen = new Set(hasStaticRestrictions ? [JSON.stringify([startId, start.active])] : [startId]);
      for (let index = 0; index < queue.length; index++) {
        const entry = queue[index];
        if (!found.has(entry.lane)) found.set(entry.lane, entry);
        for (const lane of lanes.get(entry.lane).successors) {
          if (!lanes.get(lane).allowedTypes.has(agentType)) continue;
          let active, key = lane;
          if (hasStaticRestrictions) {
            active = advance(entry.active, lane, agentType);
            if (!active) continue;
            key = JSON.stringify([lane, active]);
          }
          if (seen.has(key)) continue;
          seen.add(key);
          queue.push({ lane, active, parent: entry });
        }
      }
    };
    return endId => {
      requireValid(lanes.has(endId), `Unknown route end: ${endId}`);
      if (!found) search();
      const route = [];
      for (let entry = found.get(endId); entry; entry = entry.parent) route.push(entry.lane);
      return route.length ? route.reverse() : null;
    };
  }

  const scheduledRestrictions = patterns.some(row => row.intervals?.length) ? (ids, type) => {
    const byTransition = new Map();
    let active = [];
    for (const [index, lane] of ids.entries()) {
      active = advance(active, lane, type, ({ intervals }) => {
        const transition = index - 1;
        if (!byTransition.has(transition)) byTransition.set(transition, []);
        byTransition.get(transition).push(intervals);
      });
    }
    return byTransition;
  } : undefined;
  function routeCost(ids, delays, timing) {
    const elapsed = timing?.elapsed ?? 0;
    let total = elapsed;
    const end = ids.at(-1);
    for (let index = 1; index < ids.length; index++) total = legArrival(ids[index - 1], ids[index], end, total, delays, timing);
    return total - elapsed;
  }
  return { findRoute, routesFrom, routeCost, allowsRoute: (ids, type) => ids.length > 0 && routeState(ids, type) !== null, scheduledRestrictions };
}
