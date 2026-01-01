import { indexIds, isId, requireValid } from "./road-map.mjs";

const EPSILON_M = 1e-8;

export function compileTransitStops(map, buildRoute, bus, duration) {
  const rows = map.transit_stops === undefined ? [] : map.transit_stops;
  indexIds(rows, "transit stop");
  const stops = new Map();
  if (!rows.length) return stops;
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  for (const { id, lane_id, center_s_m, dwell_ticks } of rows) {
    const lane = lanes.get(lane_id);
    requireValid(lane?.allowed_types.includes("bus") && Number.isFinite(lane.width_m) && lane.width_m >= bus.width,
      `Transit stop ${id} requires a bus-accessible lane with enough width`);
    const half = bus.length / 2;
    const length = buildRoute([lane_id]).length;
    requireValid(Number.isFinite(center_s_m) && center_s_m >= half && center_s_m <= length - half,
      `Transit stop ${id} must fit the bus body within the lane`);
    requireValid(Number.isSafeInteger(dwell_ticks) && dwell_ticks > 0 && Number.isSafeInteger(duration + dwell_ticks),
      `Invalid dwell ticks for transit stop ${id}`);
    stops.set(id, { stop_id: id, lane_id, center_s_m, dwell_ticks, width: lane.width_m });
  }
  return stops;
}

export function planTransitStops(stops, ids, request) {
  const { id, route, profile, entryFront } = request;
  requireValid(request.type === "bus" && Array.isArray(ids) && ids.length > 0 &&
    Array.from(ids).every(isId) && new Set(ids).size === ids.length, `Invalid transit stop schedule for ${id}`);
  const half = profile.length / 2;
  let previous = (entryFront ?? profile.length) - half;
  const planned = ids.map(stopId => {
    const stop = stops.get(stopId);
    const part = stop && route.parts.find(row => row.segment.location.lane_id === stop.lane_id);
    requireValid(part, `Transit stop ${stopId} is not on the route for ${id}`);
    requireValid(profile.width <= stop.width && stop.center_s_m >= half && stop.center_s_m <= part.segment.length - half,
      `Transit stop ${stopId} does not fit the body of ${id}`);
    const position = part.offset + stop.center_s_m;
    requireValid(position >= previous, `Transit stop ${stopId} is out of order or behind the entry for ${id}`);
    previous = position + profile.length;
    return { ...stop, position };
  });
  return { stops: planned, index: 0 };
}

export function transitStopRoom(agent, position, tick) {
  const state = agent.transit;
  if (!state) return Infinity;
  const released = state.readyTick !== undefined && tick >= state.readyTick;
  const stop = state.stops[state.index + Number(released)];
  return stop ? Math.max(0, stop.position - position) : Infinity;
}

export function advanceTransitStop(agent, position, speed, tick, events) {
  const state = agent.transit;
  const stop = state.stops[state.index];
  const event = { agent_id: agent.id, agent_type: agent.type, stop_id: stop.stop_id, lane_id: stop.lane_id };
  if (state.readyTick === undefined) {
    if (speed !== 0 || Math.abs(position - stop.position) > EPSILON_M) return state;
    const readyTick = tick + stop.dwell_ticks;
    events.push({ ...event, type: "transit_stop_arrive", dwell_ticks: stop.dwell_ticks, ready_tick: readyTick });
    return { ...state, readyTick };
  }
  if (position <= agent.position) return state;
  events.push({ ...event, type: "transit_stop_depart", ready_tick: state.readyTick });
  return state.index + 1 === state.stops.length ? undefined : { stops: state.stops, index: state.index + 1 };
}

export function transitObservation(state, tick) {
  if (tick === undefined || state?.readyTick === undefined) return undefined;
  const { stop_id, lane_id } = state.stops[state.index];
  return { stop_id, lane_id, ready_tick: state.readyTick, phase: tick < state.readyTick ? "dwelling" : "ready" };
}

export function interruptTransit(agent, reason, events) {
  if (agent.transit === undefined) return agent;
  events.push({ type: "transit_service_interrupted", agent_id: agent.id, agent_type: agent.type, reason,
    remaining_stop_ids: agent.transit.stops.slice(agent.transit.index).map(stop => stop.stop_id) });
  return { ...agent, transit: undefined };
}
