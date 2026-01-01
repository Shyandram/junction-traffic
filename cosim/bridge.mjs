// One-way SUMO → core boundary bridge (synchronous-v1).
// SUMO keeps every vehicle; when one has fully entered a core entry lane it is
// submitted to the core as an external arrival. Nothing is written back to SUMO.

import { InvalidBoundaryAction, SYNCHRONOUS_ACTION_FIELDS } from "../research/corridor-boundary.mjs";
import { angleDifference, project, sumoAngleToHeading } from "./geometry.mjs";
import { edgeWayId } from "./sumo-net.mjs";
import { VAR } from "./traci.mjs";

export const VEHICLE_VARIABLES = [VAR.POSITION, VAR.ANGLE, VAR.SPEED, VAR.LANE_ID, VAR.EDGES, VAR.ROUTE_INDEX,
  VAR.VEHICLECLASS, VAR.LENGTH, VAR.WIDTH, VAR.HEIGHT, VAR.MAXSPEED, VAR.ALLOWED_SPEED, VAR.DISTANCE];

const CORE_TYPE = { passenger: "car", motorcycle: "motorcycle", truck: "heavy_vehicle" };
export const HANDOFF = { lateral_margin_m: 0.6, max_heading_rad: Math.PI / 4 };
// A vehicle on any lane of a multi-lane exit edge is within this distance of the chosen core exit lane's centre line.
const EXIT_MAX_OFFSET_M = 8;
// A vehicle this far inside the zone square that never crossed a core entry got in some other way.
const UNSEEN_DEPTH_M = 20;
const transportFields = new Set(["target_tick", "arrivals", "pedestrian_arrivals", "pedestrian_incident_arrivals",
  "signals", "receiving_slots", "receiving_groups"]);
const controllerFields = new Set(SYNCHRONOUS_ACTION_FIELDS.filter(key => !transportFields.has(key)));
export const isControllerActionField = key => controllerFields.has(key);

const tripId = (id, sequence) => sequence === 1 ? `sumo:${id}` : `sumo:${id}~${sequence}`;

function controlActions(control, observation, target_tick, step_ns) {
  if (typeof control !== "function") throw new TypeError("Expected a synchronous co-simulation controller function");
  const result = control({ target_tick, step_ns, observation: structuredClone(observation) });
  if (result === undefined) return {};
  if (!result || Object.getPrototypeOf(result) !== Object.prototype) {
    throw new InvalidBoundaryAction("Co-simulation controller must return a synchronous action object");
  }
  for (const key of Object.keys(result)) {
    if (!isControllerActionField(key)) throw new InvalidBoundaryAction(`Unsupported co-simulation controller field: ${key}`);
  }
  // Step with the serialized form so signed zero and every logged value replay identically.
  return JSON.parse(JSON.stringify(result, (_, value) => {
    if (value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value) ||
        Array.isArray(value) || typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) return value;
    throw new InvalidBoundaryAction("Co-simulation controller actions must be JSON values");
  }));
}

const reading = values => ({
  position: values[VAR.POSITION], angle: values[VAR.ANGLE], speed: values[VAR.SPEED], lane: values[VAR.LANE_ID],
  edges: values[VAR.EDGES], routeIndex: values[VAR.ROUTE_INDEX], vClass: values[VAR.VEHICLECLASS],
  length: values[VAR.LENGTH], width: values[VAR.WIDTH], height: values[VAR.HEIGHT],
  maxSpeed: values[VAR.MAXSPEED], allowedSpeed: values[VAR.ALLOWED_SPEED], distance: values[VAR.DISTANCE],
});

export class OneWayBridge {
  constructor({ core, table, network, step_s, half = null, watchWays = [], planBoundaryArrival, planReturn, vehicleResponses = {} }) {
    this.core = core;
    this.half = half;
    // SUMO edges on OSM ways the core omitted: which vehicles drive on them (import-gap measure).
    this.watchEdges = new Set([...network.edges.keys()].filter(id => watchWays.includes(edgeWayId(id))));
    this.onWatchedWays = new Map(); // SUMO id → first tick seen on such an edge
    this.unseen = [];               // SUMO vehicles found deep inside the zone without ever crossing a core entry
    this.table = table;
    this.network = network;
    this.step_s = step_s;
    this.planBoundaryArrival = planBoundaryArrival;
    this.planReturn = planReturn;
    this.vehicleResponses = structuredClone(vehicleResponses);
    this.vehicles = new Map();      // SUMO id → latest reading
    this.states = new Map();        // SUMO id → bridge state
    this.trips = new Map();         // core id → trip record
    this.skips = [];
    this.totals = { departed: 0, arrived: 0, crossed: 0, submitted: 0, rejected: 0, requested: 0, entered: 0, exited: 0, removed: 0 };
  }

  /** Vehicles whose front is inside an entry but whose rear is not yet (still undecided). */
  openCrossings() {
    return [...this.states.values()].filter(state => state.crossing).length;
  }

  checkpointState() {
    const { vehicles, states, trips, onWatchedWays, unseen, skips, totals } = this;
    return structuredClone({ vehicles, states, trips, onWatchedWays, unseen, skips, totals });
  }

  restoreCheckpointState({ vehicles, states, trips, onWatchedWays, unseen, skips, totals }) {
    if (this.states.size || this.vehicles.size || this.trips.size) throw new Error("Restore requires a new SUMO bridge");
    if (![vehicles, states, trips, onWatchedWays].every(value => value instanceof Map) ||
      !Array.isArray(unseen) || !Array.isArray(skips) || !Object.keys(this.totals).every(key => Number.isSafeInteger(totals?.[key]) && totals[key] >= 0)) {
      throw new Error("Invalid SUMO bridge checkpoint");
    }
    Object.assign(this, structuredClone({ vehicles, states, trips, onWatchedWays, unseen, skips, totals }));
  }

  depart(id, values) {
    this.totals.departed++;
    this.vehicles.set(id, reading(values));
    if (!this.states.has(id)) this.states.set(id, { phase: "outside", trip: 0, crossing: null });
  }

  update(id, values) {
    if (this.vehicles.has(id)) this.vehicles.set(id, reading(values));
  }

  suspend(id) {
    this.vehicles.delete(id);
  }

  resume(id, values, tick) {
    const state = this.states.get(id);
    if (state?.phase !== "handed") throw new Error(`Unexpected SUMO return: ${id}`);
    this.#sumoExit(state, tick, "external_return");
    const vehicle = reading(values);
    this.vehicles.set(id, vehicle);
    Object.assign(state, { returningLane: vehicle.lane, previousSumoLane: vehicle.lane, previousOutside: false });
  }

  arrive(id, tick) {
    this.totals.arrived++;
    const state = this.states.get(id);
    if (state?.phase === "handed") this.#sumoExit(state, tick, "sumo_arrival");
    if (state?.crossing) this.#skip(id, state, tick, "sumo_arrived_before_full_entry");
    this.vehicles.delete(id);
  }

  /** Best core entry lane under the vehicle's front, among the entries mapped from its SUMO lane. */
  #entryHit(vehicle, candidates) {
    const heading = sumoAngleToHeading(vehicle.angle);
    let best = null;
    for (const id of candidates) {
      const lane = this.core.lanes.get(id);
      const hit = project(lane.centerline, vehicle.position);
      if (hit.distance > lane.width_m / 2 + HANDOFF.lateral_margin_m) continue;
      if (angleDifference(hit.heading, heading) > HANDOFF.max_heading_rad) continue;
      if (!best || hit.distance < best.hit.distance) best = { lane, hit };
    }
    return best;
  }

  #skip(id, state, tick, reason, detail, blockLane = null) {
    this.skips.push({ sumo_id: id, tick, reason, ...(detail && { detail }), ...(state.crossing && { entry_lane_id: state.crossing.lane }) });
    state.crossing = null;
    state.blocked = blockLane;
  }

  #sumoExit(state, tick, how, vehicle) {
    const trip = this.trips.get(state.coreId);
    trip.sumo_exit_tick = tick;
    trip.sumo_exit = how;
    if (vehicle) trip.sumo_zone_distance_m = round(vehicle.distance - trip.sumo_distance_at_handoff_m);
    state.phase = "outside";
    state.coreId = null;
  }

  /** Destination: the first SUMO route edge (from the current one) that covers a core exit lane. */
  #destination(vehicle, type, entryLane, coreId) {
    let found = null;
    for (let index = Math.max(0, vehicle.routeIndex); index < vehicle.edges.length; index++) {
      const exits = this.table.exitBySumoEdge.get(vehicle.edges[index]);
      if (exits) { found = { edge: vehicle.edges[index], edgeIndex: index, exits }; break; }
    }
    if (!found) return { reason: "no_core_exit_on_sumo_route" };
    const { edge, edgeIndex, exits } = found;
    if (this.planBoundaryArrival) {
      const { lane } = entryLane;
      if (lane.length < vehicle.length) return { reason: "entry_lane_shorter_than_vehicle", detail: lane.id };
      if (vehicle.width > lane.width_m) return { reason: "vehicle_wider_than_lane", detail: lane.id };
      const options = [];
      let rejected;
      for (const exit of exits) {
        const arrival = this.#arrival(coreId, type, vehicle, entryLane, exit);
        try {
          const corePlan = this.planBoundaryArrival(arrival);
          const transfers = corePlan.required_lane_change_zone_ids?.length ?? Number(Boolean(corePlan.required_lane_change_zone_id));
          options.push({ start: entryLane, exit, edge, edgeIndex, corePlan, transfers, route: corePlan.initial_lane_ids });
        } catch (error) {
          if (error.constructor !== Error) throw error;
          rejected ??= error.message;
        }
      }
      options.sort((a, b) => a.transfers - b.transfers || a.route.length - b.route.length || a.exit.localeCompare(b.exit));
      if (options.length) return options[0];
      return { reason: "no_core_route_to_sumo_exit", detail: `${lane.id} -> ${exits.join("|")} via ${edge}: ${rejected}` };
    }
    for (const start of [entryLane, ...this.#siblings(vehicle, entryLane)]) {
      const options = exits.map(exit => ({ exit, route: this.core.route(start.lane.id, exit, type) })).filter(option => option.route)
        .sort((a, b) => a.route.length - b.route.length || a.exit.localeCompare(b.exit));
      if (options.length) return { start, exit: options[0].exit, edge, edgeIndex, route: options[0].route };
    }
    return { reason: "no_core_route_to_sumo_exit", detail: `${entryLane.lane.id} -> ${exits.join("|")} via ${edge}` };
  }

  #arrival(id, type, vehicle, start, exit) {
    const front = Math.max(vehicle.length, Math.min(round(start.hit.s), start.lane.length));
    const desired = Math.min(vehicle.maxSpeed, vehicle.allowedSpeed > 0 ? vehicle.allowedSpeed : vehicle.maxSpeed);
    return { id, type, start_lane_id: start.lane.id, end_lane_id: exit,
      entry_front_s_m: front, entry_speed_mps: round(Math.min(vehicle.speed, desired)), desired_mps: round(desired),
      length_m: vehicle.length, width_m: vehicle.width, height_m: vehicle.height };
  }

  /** Entries on the same SUMO edge as the vehicle, nearest first (lane reassignment when the SUMO lane cannot reach the exit). */
  #siblings(vehicle, chosen) {
    const sumoLane = this.network.lanes.get(vehicle.lane);
    const edge = sumoLane ? this.network.edges.get(sumoLane.edge) : null;
    const ids = new Set();
    for (const laneId of edge?.lanes ?? []) for (const id of this.table.entryBySumoLane.get(laneId) ?? []) ids.add(id);
    ids.delete(chosen.lane.id);
    return [...ids].map(id => {
      const lane = this.core.lanes.get(id);
      return { lane, hit: project(lane.centerline, vehicle.position) };
    }).filter(({ hit }) => hit.s >= 0 && hit.distance < 6).sort((a, b) => a.hit.distance - b.hit.distance);
  }

  #entryConnector(vehicle, state) {
    const previous = state.previousSumoLane;
    const cameFromOutside = state.previousOutside;
    state.previousSumoLane = vehicle.lane;
    state.previousOutside = this.half !== null && vehicle.position &&
      Math.max(Math.abs(vehicle.position[0]), Math.abs(vehicle.position[1])) > this.half;
    const candidate = this.table.entryConnectorByVia?.get(vehicle.lane);
    if (candidate && candidate.from_lane === previous && cameFromOutside && !state.blocked) {
      state.entryConnector = candidate;
    }
    const armed = state.entryConnector;
    if (!armed || vehicle.lane === armed.to_lane || armed.via_chain.has(vehicle.lane)) return armed;
    state.entryConnector = null;
    return null;
  }

  /** Build this tick's arrivals from the SUMO state after SUMO reached `tick`. */
  arrivals(tick) {
    const arrivals = [];
    for (const [id, vehicle] of this.vehicles) {
      const state = this.states.get(id);
      if (this.watchEdges.size && !this.onWatchedWays.has(id) && this.watchEdges.has(this.network.lanes.get(vehicle.lane)?.edge)) {
        this.onWatchedWays.set(id, tick);
      }
      if (state.phase === "handed") {
        state.previousSumoLane = vehicle.lane;
        state.previousOutside = false;
        this.#trackSumoExit(state, vehicle, tick);
        continue;
      }
      if (state.returningLane === vehicle.lane) continue;
      state.returningLane = null;
      const connector = this.#entryConnector(vehicle, state);
      const direct = this.table.entryBySumoLane.get(vehicle.lane);
      const directHit = direct ? this.#entryHit(vehicle, direct) : null;
      const receiving = connector && vehicle.lane === connector.to_lane;
      const connectorHit = receiving && !(directHit?.hit.s >= 0) ? this.#entryHit(vehicle, [connector.core_lane]) : null;
      const best = connectorHit ?? directHit;
      if ((!connector || receiving && !(best?.hit.s >= 0)) && !state.seen && !state.unseen && this.half !== null && vehicle.position &&
          Math.max(Math.abs(vehicle.position[0]), Math.abs(vehicle.position[1])) < this.half - UNSEEN_DEPTH_M) {
        state.unseen = true;
        this.unseen.push({ sumo_id: id, tick, sumo_lane: vehicle.lane });
      }
      if (!direct && !receiving) {
        if (connector) continue;
        if (state.crossing) this.#skip(id, state, tick, "left_entry_lane_before_full_entry");
        state.blocked = null;
        continue;
      }
      if (!best || best.hit.s < 0) continue;
      if (state.blocked === best.lane.id) continue; // already skipped on this entry
      if (!state.crossing) {
        state.seen = true;
        state.crossing = { lane: best.lane.id, tick };
        this.totals.crossed++;
      } else if (connectorHit) state.crossing.lane = best.lane.id;
      if (best.hit.s < vehicle.length) continue; // rear not yet inside
      const block = best.lane.id;
      const type = CORE_TYPE[vehicle.vClass];
      if (!type) { this.#skip(id, state, tick, "unsupported_vehicle_class", vehicle.vClass, block); continue; }
      const sequence = state.trip + 1;
      const coreId = tripId(id, sequence);
      const target = this.#destination(vehicle, type, best, coreId);
      if (target.reason) { this.#skip(id, state, tick, target.reason, target.detail, block); continue; }
      const start = target.start;
      const startLength = start.lane.length;
      if (startLength < vehicle.length) { this.#skip(id, state, tick, "entry_lane_shorter_than_vehicle", start.lane.id, block); continue; }
      if (vehicle.width > start.lane.width_m) { this.#skip(id, state, tick, "vehicle_wider_than_lane", start.lane.id, block); continue; }
      const arrival = this.#arrival(coreId, type, vehicle, start, target.exit);
      if (Object.hasOwn(this.vehicleResponses, id)) {
        const { response_role, response_to } = this.vehicleResponses[id];
        arrival.response_role = response_role;
        if (response_to !== undefined) arrival.response_to = response_to;
      }
      const returnPlan = this.planReturn?.(vehicle, target);
      if (this.planReturn && !returnPlan) {
        this.#skip(id, state, tick, "no_sumo_receiving_lane", target.exit, block);
        continue;
      }
      arrivals.push(arrival);
      const info = target.transfers > 0 ? null : this.core.routeInfo(target.route);
      this.trips.set(coreId, {
        core_route_remaining_m: info ? round(info.length - arrival.entry_front_s_m) : null, signalized_movements: info?.signals ?? null,
        ...(target.corePlan && { core_plan: target.corePlan }),
        ...(returnPlan && { return_plan: returnPlan }),
        sumo_distance_at_handoff_m: vehicle.distance, core_id: coreId, sumo_id: id, type, handoff_tick: tick, start_lane_id: start.lane.id,
        end_lane_id: target.exit, sumo_exit_edge: target.edge, sumo_exit_route_index: target.edgeIndex, sumo_lane: vehicle.lane,
        detected_entry_lane_id: best.lane.id,
        ...(connectorHit && { entry_connector_id: connector.id, submitted_after_connector: true }),
        lane_reassigned: start.lane.id !== best.lane.id, front_overshoot_m: round(Math.max(0, start.hit.s - startLength)),
        lateral_offset_m: round(start.hit.d), entry_speed_mps: arrival.entry_speed_mps, desired_mps: arrival.desired_mps,
        core_enter_tick: null, core_exit_tick: null, sumo_exit_tick: null });
      Object.assign(state, { phase: "handed", trip: sequence, coreId, crossing: null, blocked: null, entryConnector: null });
      this.totals.submitted++;
    }
    return arrivals.sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Step from the last committed Junction observation. The returned action is the exact replay input. */
  step(world, { observation, control, signals, receivingGroups, pedestrianArrivals = [], pedestrianIncidents = [] }) {
    const tick = observation.tick + 1;
    const controlled = control !== undefined;
    const inputs = controlled ? controlActions(control, observation, tick, Math.round(this.step_s * 1e9)) : undefined;
    const transactional = controlled || pedestrianArrivals.length > 0 || pedestrianIncidents.length > 0;
    const rollback = transactional ? this.#checkpointArrivals() : null;
    try {
      const arrivals = this.arrivals(tick);
      const action = { target_tick: tick, ...(arrivals.length && { arrivals }),
        ...(pedestrianArrivals.length && { pedestrian_arrivals: pedestrianArrivals }),
        ...(pedestrianIncidents.length && { pedestrian_incident_arrivals: pedestrianIncidents }), ...(signals !== undefined && { signals }),
        ...(receivingGroups && { receiving_groups: receivingGroups(arrivals) }), ...inputs };
      const frame = transactional ? world.step(action) : this.#stepWithArrivalRejections(world, action, tick);
      return { action, frame };
    } catch (error) {
      rollback?.();
      throw error;
    }
  }

  #checkpointArrivals() {
    // Arrival discovery only mutates records for current exterior readings and their existing or next trip.
    const states = new Map(), trips = new Map(), notWatched = [];
    for (const id of this.vehicles.keys()) {
      const state = this.states.get(id);
      states.set(id, { ...state, ...(state.crossing && { crossing: { ...state.crossing } }) });
      for (const key of [state.coreId, tripId(id, state.trip + 1)]) {
        if (key == null || trips.has(key)) continue;
        const trip = this.trips.get(key);
        trips.set(key, trip && { ...trip });
      }
      if (!this.onWatchedWays.has(id)) notWatched.push(id);
    }
    const totals = { ...this.totals };
    const skips = this.skips.length;
    const unseen = this.unseen.length;
    return () => {
      for (const [id, state] of states) this.states.set(id, state);
      for (const [id, trip] of trips) {
        if (trip) this.trips.set(id, trip);
        else this.trips.delete(id);
      }
      for (const id of notWatched) this.onWatchedWays.delete(id);
      Object.assign(this.totals, totals);
      this.skips.length = skips;
      this.unseen.length = unseen;
    };
  }

  #stepWithArrivalRejections(world, action, tick) {
    for (;;) {
      try {
        return world.step(action);
      } catch (error) {
        if (!(error instanceof InvalidBoundaryAction) || !action.arrivals?.length) throw error;
        const bad = action.arrivals.filter(arrival => error.message.endsWith(arrival.id) || error.message.includes(`${arrival.id}:`) ||
          error.message.includes(`${arrival.id} `)).sort((a, b) => b.id.length - a.id.length)[0];
        if (!bad) throw error;
        this.reject(bad, tick, error.message);
        action.arrivals = action.arrivals.filter(arrival => arrival !== bad);
        if (!action.arrivals.length) delete action.arrivals;
        if (action.receiving_groups) {
          action.receiving_groups = action.receiving_groups.map(group => ({
            ...group, agent_ids: group.agent_ids.filter(id => id !== bad.id),
          })).filter(group => group.agent_ids.length);
        }
      }
    }
  }

  /**
   * SUMO-side zone exit, independent of which SUMO lane the vehicle uses: once the vehicle is on (or one edge or
   * junction before) the route edge that carries the core exit, its front passing the end of the core exit lane's
   * centre line counts; having moved two edges beyond it on its route counts as a late detection.
   */
  #trackSumoExit(state, vehicle, tick) {
    const trip = this.trips.get(state.coreId);
    const exitIndex = vehicle.edges[trip.sumo_exit_route_index] === trip.sumo_exit_edge ? trip.sumo_exit_route_index
      : vehicle.edges.indexOf(trip.sumo_exit_edge);
    if (exitIndex < 0) { this.#sumoExit(state, tick, "sumo_rerouted", vehicle); return; }
    if (vehicle.routeIndex < exitIndex - 1) return;
    const lane = this.core.lanes.get(trip.end_lane_id);
    const hit = project(lane.centerline, vehicle.position);
    if (hit.s >= lane.length && hit.distance <= EXIT_MAX_OFFSET_M) this.#sumoExit(state, tick, "front_at_exit_end", vehicle);
    // SUMO may split the road at a junction just before the zone edge, so the core exit lane can end on the next edge.
    else if (vehicle.routeIndex > exitIndex + 1) this.#sumoExit(state, tick, "passed_exit_edge", vehicle);
  }

  /** SUMO vehicles that are not inside the core right now, as Studio agents (centre position, ENU yaw). */
  externalAgents() {
    const agents = [];
    for (const [id, vehicle] of this.vehicles) {
      if (this.states.get(id)?.phase === "handed" || !vehicle.position) continue;
      const yaw = sumoAngleToHeading(vehicle.angle);
      const back = vehicle.length / 2;
      agents.push({ id: `sumo-only:${id}`, type: CORE_TYPE[vehicle.vClass] ?? "car",
        position_m: [cm(vehicle.position[0] - back * Math.cos(yaw)), cm(vehicle.position[1] - back * Math.sin(yaw)), 0],
        yaw_rad: Math.round(yaw * 1000) / 1000, length_m: vehicle.length, width_m: vehicle.width, height_m: vehicle.height,
        speed_mps: cm(vehicle.speed) });
    }
    return agents;
  }

  /** The core refused an arrival: drop it and keep the SUMO vehicle outside. */
  reject(arrival, tick, message) {
    const trip = this.trips.get(arrival.id);
    this.trips.delete(arrival.id);
    const state = this.states.get(trip.sumo_id);
    // Block the entry the bridge detects under the vehicle (not a reassigned sibling), or it would be resubmitted every tick.
    Object.assign(state, { phase: "outside", coreId: null, crossing: null, blocked: trip.detected_entry_lane_id });
    this.skips.push({ sumo_id: trip.sumo_id, tick, reason: "rejected_by_core", detail: message, entry_lane_id: trip.detected_entry_lane_id,
      ...(trip.detected_entry_lane_id !== arrival.start_lane_id && { start_lane_id: arrival.start_lane_id }) });
    this.totals.submitted--;
    this.totals.rejected++;
  }

  /** Record the core's boundary result for `tick`. */
  record(frame) {
    const { boundary, observation } = frame;
    const tick = observation.tick;
    this.totals.requested += boundary.requested.length;
    for (const id of boundary.entered) {
      this.totals.entered++;
      const trip = this.trips.get(id);
      if (trip) trip.core_enter_tick = tick;
    }
    for (const exit of boundary.exited) {
      this.totals.exited++;
      const trip = this.trips.get(exit.id);
      if (trip) Object.assign(trip, { core_exit_tick: exit.tick, core_exit_lane_id: exit.lane_id, core_exit_speed_mps: round(exit.speed_mps) });
    }
    for (const removed of boundary.removed ?? []) {
      this.totals.removed++;
      const trip = this.trips.get(removed.id);
      if (trip) trip.core_removed = removed.reason;
    }
    const pending = Object.entries(observation.pending).reduce((sum, [type, count]) =>
      type === "pedestrian" ? sum : sum + count, 0);
    const active = observation.agents.filter(agent => this.trips.has(agent.id)).length;
    const problems = [];
    if (this.totals.submitted !== this.totals.requested) problems.push(`submitted ${this.totals.submitted} != core requested ${this.totals.requested}`);
    if (this.totals.requested !== this.totals.entered + pending) problems.push(`requested ${this.totals.requested} != entered ${this.totals.entered} + pending ${pending}`);
    if (this.totals.entered !== this.totals.exited + this.totals.removed + active) {
      problems.push(`entered ${this.totals.entered} != exited ${this.totals.exited} + removed ${this.totals.removed} + active ${active}`);
    }
    return { tick, pending, active, problems };
  }
}

const round = value => Math.round(value * 1e6) / 1e6;
const cm = value => Math.round(value * 100) / 100;

/** SUMO lanes outside the square detail zone, clipped at its edge, for Studio's context layer. */
export function outsideLanes(network, half, step = 1) {
  const inside = ([x, y]) => Math.abs(x) <= half && Math.abs(y) <= half;
  const lanes = [];
  for (const lane of network.lanes.values()) {
    if (lane.internal || lane.shape.length < 2) continue;
    let run = [];
    const flush = () => {
      if (run.length >= 2) lanes.push({ id: lane.id, width_m: lane.width, points: run.map(([x, y]) => [cm(x), cm(y), 0]) });
      run = [];
    };
    for (let index = 1; index < lane.shape.length; index++) {
      const [ax, ay] = lane.shape[index - 1], [bx, by] = lane.shape[index];
      const pieces = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step));
      for (let piece = index === 1 ? 0 : 1; piece <= pieces; piece++) {
        const point = [ax + (bx - ax) * piece / pieces, ay + (by - ay) * piece / pieces];
        if (inside(point)) flush();
        else run.push(point);
      }
    }
    flush();
  }
  // Keep the first and last point of every straight stretch only.
  for (const lane of lanes) {
    lane.points = lane.points.filter((point, index, all) => {
      if (index === 0 || index === all.length - 1) return true;
      const [a, b] = [all[index - 1], all[index + 1]];
      const cross = (point[0] - a[0]) * (b[1] - a[1]) - (point[1] - a[1]) * (b[0] - a[0]);
      return Math.abs(cross) > 0.02;
    });
  }
  return lanes;
}

export function summarizeTrips(trips, step_s) {
  const rows = [...trips.values()];
  const paired = rows.filter(trip => trip.core_exit_tick !== null && trip.sumo_exit_tick !== null && trip.sumo_exit === "front_at_exit_end");
  const diffs = paired.map(trip => ({
    core_s: (trip.core_exit_tick - trip.handoff_tick) * step_s,
    sumo_s: (trip.sumo_exit_tick - trip.handoff_tick) * step_s,
  }));
  const stats = values => {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const at = q => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
    return { n: values.length, min: round(sorted[0]), mean: round(values.reduce((a, b) => a + b, 0) / values.length),
      median: round(at(0.5)), p90: round(at(0.9)), max: round(sorted.at(-1)) };
  };
  const totalCore = diffs.reduce((sum, row) => sum + row.core_s, 0);
  const totalSumo = diffs.reduce((sum, row) => sum + row.sumo_s, 0);
  return {
    trips: rows.length,
    // Zone-time statistics below cover only trips paired on both sides; the rest are counted here, not hidden.
    paired: paired.length,
    excluded_from_zone_time: rows.length - paired.length,
    entry_delay_s: stats(rows.filter(trip => trip.core_enter_tick !== null).map(trip => (trip.core_enter_tick - trip.handoff_tick) * step_s)),
    lane_reassigned: rows.filter(trip => trip.lane_reassigned).length,
    planned_lane_changes: rows.filter(trip => trip.core_plan?.required_lane_change_zone_id !== undefined).length,
    connector_entries: rows.filter(trip => trip.submitted_after_connector).length,
    front_overshoot_m: stats(rows.map(trip => trip.front_overshoot_m)),
    route_length_difference_m: stats(paired.filter(trip => trip.sumo_zone_distance_m !== undefined && Number.isFinite(trip.core_route_remaining_m))
      .map(trip => trip.sumo_zone_distance_m - trip.core_route_remaining_m)),
    unsignalized: (() => {
      const rows = paired.filter(trip => trip.signalized_movements === 0);
      const core = rows.reduce((sum, trip) => sum + (trip.core_exit_tick - trip.handoff_tick) * step_s, 0);
      const sumo = rows.reduce((sum, trip) => sum + (trip.sumo_exit_tick - trip.handoff_tick) * step_s, 0);
      return { n: rows.length, total_time_ratio_core_over_sumo: sumo ? round(core / sumo) : null };
    })(),
    core_zone_time_s: stats(diffs.map(row => row.core_s)),
    sumo_zone_time_s: stats(diffs.map(row => row.sumo_s)),
    abs_difference_s: stats(diffs.map(row => Math.abs(row.core_s - row.sumo_s))),
    total_time_ratio_core_over_sumo: totalSumo ? round(totalCore / totalSumo) : null,
    sumo_exit_how: Object.fromEntries(Object.entries(Object.groupBy(rows, trip => trip.sumo_exit ?? "not_detected")).map(([key, list]) => [key, list.length])),
  };
}
