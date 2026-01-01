import { indexIds, isRecord, requireValid } from "./road-map.mjs";

const positiveInteger = value => Number.isSafeInteger(value) && value > 0;

export function indexParkingFacilities(parking = {}, map) {
  requireValid(isRecord(parking), "Expected parking configuration");
  const { facilities = [], initial_parked: initial = [] } = parking;
  indexIds(facilities, "parking facility");
  indexIds(initial, "initial parking vehicle");
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const receivedLanes = new Set(map.lanes.flatMap(lane => lane.successors));
  const entryLaneIds = new Set();
  const exitLaneIds = new Set();
  const byId = new Map();
  for (const facility of facilities) {
    const { id, entry_lane_id: entry, exit_lane_id: exit } = facility;
    requireValid(lanes.get(entry)?.successors.length === 0 && lanes.has(exit) && !receivedLanes.has(exit),
      `Parking facility ${id} requires a terminal entry and a source exit lane`);
    requireValid(entry !== exit && !entryLaneIds.has(entry) && !exitLaneIds.has(exit) &&
      !entryLaneIds.has(exit) && !exitLaneIds.has(entry), `Parking facility ${id} must have distinct access lanes`);
    requireValid([facility.capacity, facility.entry_gates, facility.entry_service_ticks,
      facility.exit_gates, facility.exit_service_ticks].every(positiveInteger), `Invalid parking facility capacity or service: ${id}`);
    entryLaneIds.add(entry);
    exitLaneIds.add(exit);
    byId.set(id, { ...facility });
  }
  return { byId, entryLaneIds, exitLaneIds, initial };
}

function insertParked(parked, vehicle) {
  // Latest departure first, preserving arrival order for equal ready times.
  let first = 0;
  let last = parked.length;
  while (first < last) {
    const middle = (first + last) >>> 1;
    if (parked[middle].ready <= vehicle.ready) last = middle;
    else first = middle + 1;
  }
  parked.splice(first, 0, vehicle);
}

function event(type, facility, vehicle) {
  return { type, facility_id: facility.config.id, agent_id: vehicle.id, agent_type: vehicle.type };
}

export class CorridorParking {
  #facilities;

  constructor(configurations, initial) {
    this.#facilities = new Map([...configurations].map(([id, config]) => [id, {
      config, entering: [], parked: [], exiting: [],
    }]));
    for (const { facilityId, request, releaseTick } of initial) {
      const facility = this.#facilities.get(facilityId);
      requireValid(facility.parked.length < facility.config.capacity, `Parking capacity exceeded at ${facilityId}`);
      insertParked(facility.parked, { request, ready: releaseTick });
    }
  }

  startEntry(agent, tick, events) {
    const { facilityId, departure, dwellTicks, releaseTick } = agent.parking;
    const facility = this.#facilities.get(facilityId);
    if (facility.entering.length + facility.parked.length >= facility.config.capacity) return "parking_full";
    if (facility.entering.length >= facility.config.entry_gates) return "parking_gate";
    facility.entering.push({
      request: departure, dwellTicks, releaseTick, ready: tick + facility.config.entry_service_ticks,
    });
    events.push(event("parking_entry_start", facility, departure));
    return null;
  }

  advance(tick, admitToRoad, events) {
    for (const facility of this.#facilities.values()) {
      const { config, parked } = facility;
      while (facility.entering[0]?.ready <= tick) {
        const { request, dwellTicks, releaseTick } = facility.entering.shift();
        insertParked(parked, { request, ready: Math.max(tick + dwellTicks, releaseTick) });
        events.push(event("parking_parked", facility, request));
      }
      facility.exiting = facility.exiting.filter(({ request, ready }) => {
        if (tick === ready) events.push(event("parking_exit_service_end", facility, request));
        if (tick < ready || !admitToRoad(request)) return true;
        events.push(event("parking_exit", facility, request));
        return false;
      });
      while (facility.exiting.length < config.exit_gates && parked.at(-1)?.ready <= tick) {
        const { request } = parked.pop();
        facility.exiting.push({ request, ready: tick + config.exit_service_ticks });
        events.push(event("parking_exit_start", facility, request));
      }
    }
  }

  /**
   * G27 1b C-MZ1 rev 5.1 D1 (world.fork()): an independent facility state for a forked world. The configurations are immutable (registered, shared); every
   * queue (entering, parked, exiting with their ready ticks and requests) is copied with the world's `copy`, so a request that is also an agent's
   * parking departure stays the same object within the fork.
   */
  fork({ copy, register }) {
    for (const { config } of this.#facilities.values()) register(config);
    const next = new CorridorParking(new Map(), []);
    next.#facilities = copy(this.#facilities);
    return next;
  }

  /** Test-only (forkStateForTest): the facility queues as data, copied with `copy`. */
  forkState(copy) {
    return copy(this.#facilities);
  }

  observe(tick) {
    return Object.fromEntries([...this.#facilities].map(([id, facility]) => {
      const { config, entering, parked, exiting } = facility;
      return [id, {
        capacity: config.capacity,
        free_spaces: config.capacity - entering.length - parked.length,
        entering: entering.length,
        parked: parked.length,
        exiting: exiting.length,
        exit_waiting_for_road: exiting.reduce((count, vehicle) => count + Number(vehicle.ready <= tick), 0),
      }];
    }));
  }
}
