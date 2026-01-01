import { isDeepStrictEqual } from "node:util";
import { InvalidBoundaryAction } from "../research/corridor-boundary.mjs";
import { polylineLength, project, sumoAngleToHeading } from "./geometry.mjs";
import { matchesPedestrianStage } from "./pedestrian-plan.mjs";
import { allowsVehicleClass } from "./sumo-net.mjs";
import { CMD, VAR } from "./traci.mjs";

const WALKING_STAGE = 2;
const ALIGNMENT_TOLERANCE_M = 0.05;
const sortIds = ids => [...ids].sort();
const distance = (a, b) => {
  const value = Math.hypot(a?.[0] - b?.[0], a?.[1] - b?.[1]);
  return Number.isFinite(value) ? value : Infinity;
};
const sameStation = (actual, expected) => Number.isFinite(actual) && Math.abs(actual - expected) <= 1e-6;

function walkingLane(network, edgeId) {
  const lanes = network.edges.get(edgeId)?.lanes.map(id => network.lanes.get(id))
    .filter(lane => !lane.internal && !lane.disallow.includes("all") && allowsVehicleClass(lane, "pedestrian")) ?? [];
  if (lanes.length !== 1) throw new Error(`Expected one SUMO walking lane on ${edgeId}`);
  return lanes[0];
}

/** Exchanges mapped crossings in route order and retains the verified walking continuation. */
export class SumoPedestrianExchange {
  #bindings = new Map();
  #departed = new Set();
  #arrived = new Set();
  #exterior = new Set();
  #core = new Map();
  #physics = new Map();
  #cleared = new Map();
  #pending = new Map();
  #returned = new Set();
  #continuations = new Map();
  #staged = new Map();
  #stagedIncidents = new Map();
  #incidentEdges = new Map();
  #decideIncident;
  #receipts = [];
  #incidentReturns = [];
  #pedestrianPlan;
  #verifiedLaunch;

  constructor({ map, network, bindings, entryToleranceM = 0.25, pedestrianPlan, incidentEdges = [], decideIncident }) {
    if (!(Number.isFinite(entryToleranceM) && entryToleranceM > 0)) throw new Error("Invalid pedestrian curb tolerance");
    this.entryToleranceM = entryToleranceM;
    this.#pedestrianPlan = pedestrianPlan;
    const crossings = new Map((map.crosswalks ?? []).map(row => [row.id, row]));
    for (const { crosswalk_id, direction, crossing_edge_id, exit_edge_id } of bindings) {
      const crosswalk = crossings.get(crosswalk_id);
      if (!crosswalk || (direction !== 1 && direction !== -1) || this.#bindings.has(crossing_edge_id) || crossing_edge_id === exit_edge_id) {
        throw new Error(`Invalid SUMO pedestrian binding for ${crosswalk_id}`);
      }
      const first = crosswalk.path_m[0], last = crosswalk.path_m.at(-1);
      const [entry, exit] = direction === 1 ? [first, last] : [last, first];
      const crossing = walkingLane(network, crossing_edge_id), outlet = walkingLane(network, exit_edge_id);
      if (crosswalk.path_m.some(point => point[2] !== 0) || [...crossing.shape, ...outlet.shape].some(point => (point[2] ?? 0) !== 0) ||
        distance(entry, crossing.shape[0]) > ALIGNMENT_TOLERANCE_M ||
        distance(exit, crossing.shape.at(-1)) > ALIGNMENT_TOLERANCE_M || distance(exit, outlet.shape[0]) > ALIGNMENT_TOLERANCE_M) {
        throw new Error(`SUMO pedestrian binding must align both flat curb ends of ${crosswalk_id}`);
      }
      this.#bindings.set(crossing_edge_id, { crosswalk_id, direction, exit_edge_id, entry, exit });
    }
    if (!Array.isArray(incidentEdges) || incidentEdges.length > 0 && typeof decideIncident !== "function") {
      throw new Error("SUMO pedestrian incident edges require an incident decision callback");
    }
    this.#decideIncident = decideIncident;
    for (const edgeId of incidentEdges) {
      if (this.#incidentEdges.has(edgeId) || this.#bindings.has(edgeId)) throw new Error(`Conflicting incident edge: ${edgeId}`);
      const { shape, width, length } = walkingLane(network, edgeId);
      if (!(width > 0) || !shape.every(point => (point[2] ?? 0) === 0)) throw new Error(`Incident edge must be flat: ${edgeId}`);
      this.#incidentEdges.set(edgeId, { shape, width, length: polylineLength(shape), nativeLength: length });
    }
  }

  get arrivals() { return [...this.#staged.values()].map(row => row.arrival); }
  get incidentArrivals() { return [...this.#stagedIncidents.values()].map(row => row.incident); }
  get receipts() { return structuredClone(this.#receipts); }
  get incidentReturns() { return structuredClone(this.#incidentReturns); }
  get removals() { return structuredClone([...this.#cleared.values()]); }

  checkpointState() {
    if (this.#staged.size || this.#stagedIncidents.size) {
      throw new Error("Cannot checkpoint before Junction commits staged pedestrian admissions");
    }
    return structuredClone({ bindings: this.#bindings, incidentEdges: this.#incidentEdges, entryToleranceM: this.entryToleranceM,
      departed: this.#departed, arrived: this.#arrived,
      exterior: this.#exterior, core: this.#core, physics: this.#physics, cleared: this.#cleared,
      returned: this.#returned, continuations: this.#continuations, receipts: this.#receipts, incidentReturns: this.#incidentReturns,
      planSha256: this.#pedestrianPlan?.sha256, ...(this.#pending.size && { pending: this.#pending }) });
  }

  restoreCheckpointState({ bindings, incidentEdges = new Map(), entryToleranceM, departed, arrived, exterior, core,
      physics = new Map(), cleared = new Map(),
      returned, continuations = new Map(),
      receipts, incidentReturns = [], planSha256 }) {
    if (this.#departed.size || this.#staged.size || this.#stagedIncidents.size || this.#pending.size) {
      throw new Error("Restore requires a new SUMO pedestrian exchange");
    }
    if (entryToleranceM !== this.entryToleranceM || !isDeepStrictEqual(bindings, this.#bindings) ||
        !isDeepStrictEqual(incidentEdges, this.#incidentEdges)) {
      throw new Error("Checkpoint pedestrian curb bindings differ");
    }
    if (planSha256 !== this.#pedestrianPlan?.sha256) throw new Error("Checkpoint pedestrian continuation manifest differs");
    if (![core, physics, cleared, continuations].every(rows => rows instanceof Map) ||
        ![departed, arrived, exterior, returned].every(rows => rows instanceof Set) || !Array.isArray(receipts) || !Array.isArray(incidentReturns)) {
      throw new Error("Invalid pedestrian ownership checkpoint");
    }
    const state = structuredClone({ departed, arrived, exterior, core, physics, cleared, returned, continuations, receipts, incidentReturns });
    this.#departed = state.departed;
    this.#arrived = state.arrived;
    this.#exterior = state.exterior;
    this.#core = state.core;
    this.#physics = state.physics;
    this.#cleared = state.cleared;
    this.#returned = state.returned;
    this.#continuations = state.continuations;
    this.#receipts = state.receipts;
    this.#incidentReturns = state.incidentReturns;
  }

  state() {
    const within = entered => sortIds([...this.#core.values()].filter(record => record.entered === entered).map(row => row.sumo_id));
    return { exterior: sortIds(this.#exterior), queued: within(false), crossing: within(true),
      returning: sortIds(this.#pending.keys()), arrived: sortIds(this.#arrived),
      ...(this.#physics.size > 0 && { physics: sortIds([...this.#physics.values()].map(row => row.sumo_id)) }),
      ...(this.#cleared.size > 0 && { removed: sortIds(this.#cleared.keys()) }) };
  }

  validateOwnership(observation, nativeIds) {
    const observed = observation.agents.filter(row => row.type === "pedestrian" && row.boundary_external);
    const walking = observed.filter(row => !row.physics_state).map(row => row.id);
    const physical = observed.filter(row => row.physics_state).map(row => row.id);
    const crossing = [...this.#core].filter(([, record]) => record.entered).map(([id]) => id);
    const { exterior, queued, returning, arrived, physics = [], removed = [] } = this.state();
    // SUMO publishes an added person only after it departs.
    if (!isDeepStrictEqual(sortIds(nativeIds), exterior) || !isDeepStrictEqual(sortIds(walking), sortIds(crossing)) ||
      !isDeepStrictEqual(sortIds(physical), sortIds(this.#physics.keys())) ||
      !isDeepStrictEqual(sortIds([...exterior, ...queued, ...crossing.map(id => this.#core.get(id).sumo_id), ...returning,
        ...arrived, ...physics, ...removed]),
        sortIds(this.#departed))) throw new Error(`Pedestrian boundary ownership disagrees at tick ${observation.tick}`);
  }

  validatePhysicsReturns(physics) {
    if (!Array.isArray(physics?.returned_pedestrians)) return;
    for (const request of physics.returned_pedestrians) {
      const record = this.#physics.get(request?.agent_id);
      if (record?.incident && !record.plan) {
        throw new InvalidBoundaryAction(`SUMO pedestrian has no supported return plan: ${record.sumo_id}`);
      }
    }
  }

  async #incidentReturnPlan(traci, id, edge, stage, priorPlan) {
    const index = stage.edges.indexOf(edge);
    if (index < 0 || index !== stage.edges.lastIndexOf(edge) || stage.destination_stop_id ||
        !Number.isFinite(stage.arrival_pos_m) || stage.arrival_pos_m < 0) return;
    const remaining = await traci.get(CMD.GET_PERSON, VAR.PERSON_STAGES_REMAINING, id);
    if (!Number.isSafeInteger(remaining) || remaining < 1) return;
    const type_id = await traci.get(CMD.GET_PERSON, VAR.TYPE, id);
    const depart_pos_m = await traci.get(CMD.GET_PERSON, VAR.LANEPOSITION, id);
    const { nativeLength } = this.#incidentEdges.get(edge);
    if (!Number.isFinite(depart_pos_m) || depart_pos_m < 0 || depart_pos_m >= nativeLength) return;
    const verified = priorPlan ? [
      { kind: "walk", edges: priorPlan.edges, departure_pos_m: priorPlan.depart_pos_m,
        arrival_pos_m: priorPlan.arrival_pos_m, speed_mps: priorPlan.speed_mps },
      ...(priorPlan.continuation ?? []),
    ] : this.#pedestrianPlan?.stagesFor(id);
    let speed_mps, continuation;
    if (remaining > 1 || verified) {
      if (!verified || verified.length < remaining || priorPlan && priorPlan.type_id !== type_id) return;
      const stages = verified.slice(-remaining);
      for (const [stageIndex, expected] of stages.entries()) {
        const native = await traci.getPersonStage(id, stageIndex, { details: true });
        if (!matchesPedestrianStage(native, expected)) return;
      }
      speed_mps = stages[0].speed_mps;
      continuation = stages.slice(1);
    } else speed_mps = await traci.get(CMD.GET_PERSON, VAR.SPEED, id);
    if (!(Number.isFinite(speed_mps) && speed_mps > 0)) return;
    return { type_id, edges: stage.edges.slice(index), depart_pos_m, arrival_pos_m: stage.arrival_pos_m,
      speed_mps, ...(continuation && { continuation }) };
  }

  async advance(traci, simulation, tick) {
    if (this.#pedestrianPlan && this.#verifiedLaunch !== traci) {
      await this.#pedestrianPlan.verifyLaunch(traci);
      this.#verifiedLaunch = traci;
    }
    const departed = simulation[VAR.DEPARTED_PERSON_IDS], arrived = simulation[VAR.ARRIVED_PERSON_IDS];
    if (!Array.isArray(departed) || !Array.isArray(arrived)) throw new Error("Missing SUMO pedestrian subscriptions");
    for (const id of departed) {
      const record = this.#pending.get(id);
      if (record) {
        const stage = await traci.getPersonStage(id);
        const type = await traci.get(CMD.GET_PERSON, VAR.TYPE, id);
        const { plan } = record;
        if (type !== plan.type_id || stage.type !== WALKING_STAGE || !isDeepStrictEqual(stage.edges, plan.edges) ||
          !sameStation(stage.arrival_pos_m, plan.arrival_pos_m) || !sameStation(stage.departure_pos_m, plan.depart_pos_m)) {
          throw new Error(`SUMO pedestrian return stage changed for ${id}`);
        }
        if (plan.continuation) {
          const remaining = await traci.get(CMD.GET_PERSON, VAR.PERSON_STAGES_REMAINING, id);
          if (remaining !== plan.continuation.length + 1) throw new Error(`SUMO pedestrian return plan length changed for ${id}`);
          for (const [index, expected] of plan.continuation.entries()) {
            const returned = await traci.getPersonStage(id, index + 1, { details: true });
            if (!matchesPedestrianStage(returned, expected)) throw new Error(`SUMO pedestrian return plan stage ${index + 1} changed for ${id}`);
          }
        }
        this.#pending.delete(id);
        this.#returned.add(id);
        const visit = record.incident ? record.lastVisit ?? 0 : record.arrival.crossing_visit ?? 1;
        this.#continuations.set(id, { visit, plan });
        if (record.incident) this.#incidentReturns.push({
          sumo_id: id, core_id: record.incident.id, source_edge_id: record.incident.source_edge_id, last_crossing_visit: visit,
          takeover_tick: record.takeoverTick, release_tick: record.exitTick, inserted_tick: tick, position_m: record.takeoverPosition, stage,
        });
        else this.#receipts.push({ sumo_id: id, core_id: record.arrival.id, entered_tick: record.enteredTick, queued_tick: record.exitTick,
          crosswalk_id: record.binding.crosswalk_id, crossing_visit: visit,
          handoff_tick: record.handoffTick, inserted_tick: tick, entry_position_m: record.entryPosition,
          exit_position_m: record.exitPosition, stage, type_id: type, speed_mps: plan.speed_mps,
          ...(record.resumeTick !== undefined && { physics_takeover_tick: record.takeoverTick, physics_resume_tick: record.resumeTick,
            physics_resume_position_m: record.resumePosition }),
          ...(plan.continuation && { continuation: plan.continuation, plan_sha256: this.#pedestrianPlan.sha256 }) });
      } else {
        if (this.#departed.has(id)) throw new Error(`Unexpected repeated SUMO pedestrian departure: ${id}`);
        this.#departed.add(id);
      }
      this.#exterior.add(id);
    }
    for (const id of arrived) {
      if (this.#exterior.delete(id)) {
        this.#arrived.add(id);
        this.#continuations.delete(id);
      }
      else if (!this.#core.has(`sumo-person:${id}`) && !this.#physics.has(`sumo-person:${id}`) &&
          !this.#pending.has(id) && !this.#cleared.has(id)) throw new Error(`Unexpected SUMO pedestrian arrival: ${id}`);
    }
    this.#staged.clear();
    this.#stagedIncidents.clear();
    for (const id of sortIds(this.#exterior)) {
      const previous = this.#continuations.get(id);
      if (this.#returned.has(id) && !previous) continue;
      const edge = await traci.get(CMD.GET_PERSON, VAR.ROAD_ID, id);
      const binding = this.#bindings.get(edge);
      const incidentLane = this.#incidentEdges.get(edge);
      if (incidentLane) {
        const position = await traci.get(CMD.GET_PERSON, VAR.POSITION, id);
        const projected = project(incidentLane.shape, position);
        if (!projected || !Number.isFinite(projected.distance) || projected.distance > incidentLane.width / 2 + this.entryToleranceM ||
            projected.s < -this.entryToleranceM || projected.s > incidentLane.length + this.entryToleranceM) {
          throw new Error(`SUMO pedestrian ${id} is outside the mapped incident edge`);
        }
        const chosen = this.#decideIncident({ sumo_id: id, source_edge_id: edge, position_m: [position[0], position[1], 0], tick });
        if (typeof chosen !== "boolean") throw new Error("Expected a synchronous pedestrian incident decision");
        if (chosen) {
          const stage = await traci.getPersonStage(id);
          const heading = await traci.get(CMD.GET_PERSON, VAR.ANGLE, id);
          if (stage.type !== WALKING_STAGE || !stage.edges.includes(edge) || !Number.isFinite(heading)) {
            throw new Error(`Expected a walking SUMO incident participant: ${id}`);
          }
          const coreId = `sumo-person:${id}`;
          const incident = { id: coreId, source_edge_id: edge, position_m: [position[0], position[1], 0],
            yaw_rad: sumoAngleToHeading(heading) };
          const plan = await this.#incidentReturnPlan(traci, id, edge, stage, previous?.plan);
          this.#stagedIncidents.set(coreId, { incident, sumo_id: id, lastVisit: previous?.visit, plan });
        }
      }
      if (!binding) continue;
      const position = await traci.get(CMD.GET_PERSON, VAR.POSITION, id);
      if (distance(binding.entry, position) > this.entryToleranceM) throw new Error(`SUMO pedestrian ${id} is past the mapped curb`);
      const stage = await traci.getPersonStage(id);
      const remaining = await traci.get(CMD.GET_PERSON, VAR.PERSON_STAGES_REMAINING, id);
      const index = stage.edges.indexOf(edge);
      const edges = stage.edges.slice(index + 1);
      if (!Number.isSafeInteger(remaining) || remaining < 1 || stage.type !== WALKING_STAGE || stage.destination_stop_id || index < 0 ||
        stage.edges.lastIndexOf(edge) !== index ||
        edges[0] !== binding.exit_edge_id || !(Number.isFinite(stage.arrival_pos_m) && stage.arrival_pos_m >= 0)) {
        throw new Error(`Unsupported SUMO walking continuation for ${id}`);
      }
      const type_id = await traci.get(CMD.GET_PERSON, VAR.TYPE, id);
      const speed_mps = await traci.get(CMD.GET_PERSON, VAR.SPEED, id);
      if (!(Number.isFinite(speed_mps) && speed_mps > 0)) throw new Error(`Expected a positive SUMO walking speed for ${id}`);
      const plan = { type_id, edges, depart_pos_m: 0, arrival_pos_m: stage.arrival_pos_m, speed_mps };
      const priorPlan = previous?.plan;
      const verified = priorPlan ? [
        { kind: "walk", edges: priorPlan.edges, departure_pos_m: priorPlan.depart_pos_m,
          arrival_pos_m: priorPlan.arrival_pos_m, speed_mps: priorPlan.speed_mps },
        ...(priorPlan.continuation ?? []),
      ] : this.#pedestrianPlan?.stagesFor(id);
      if (remaining > 1 || verified) {
        if (!verified || verified.length < remaining || (priorPlan && priorPlan.type_id !== type_id)) {
          throw new Error(`Unsupported SUMO multi-stage walking continuation without a matching trusted plan for ${id}`);
        }
        await this.#pedestrianPlan?.verifyLaunch(traci);
        const pendingStages = verified.slice(-remaining);
        for (const [stageIndex, expected] of pendingStages.entries()) {
          const native = await traci.getPersonStage(id, stageIndex, { details: true });
          if (!matchesPedestrianStage(native, expected)) throw new Error(`SUMO pedestrian stage ${stageIndex} differs from the trusted plan for ${id}`);
        }
        const plannedSpeed = pendingStages[0].speed_mps;
        if (!(Number.isFinite(plannedSpeed) && plannedSpeed > 0)) {
          throw new Error(`Mapped crosswalk must be on a speed-specified SUMO walking stage for ${id}`);
        }
        plan.speed_mps = plannedSpeed;
        if (pendingStages.length > 1 || this.#pedestrianPlan) plan.continuation = pendingStages.slice(1);
      }
      const arrival = { id: `sumo-person:${id}`, crosswalk_id: binding.crosswalk_id, direction: binding.direction, speed_mps,
        ...(previous && { crossing_visit: previous.visit + 1 }) };
      this.#staged.set(arrival.id, { arrival, sumo_id: id, binding, entryPosition: position, handoffTick: tick, plan });
    }
  }

  async commit(traci, frame) {
    const { requested = [], entered = [], exited = [], captured = [], taken_over = [], resumed = [], removed = [] } = frame.boundary.pedestrians ?? {};
    if (!isDeepStrictEqual(sortIds(requested.map(row => row.id)), sortIds(this.#staged.keys()))) {
      throw new Error("Junction pedestrian requests do not match staged SUMO arrivals");
    }
    if (!isDeepStrictEqual(sortIds(captured.map(row => row.id)), sortIds(this.#stagedIncidents.keys()))) {
      throw new Error("Junction pedestrian incidents do not match staged SUMO incidents");
    }
    for (const row of captured) {
      const record = this.#stagedIncidents.get(row.id);
      if (!this.#exterior.has(record.sumo_id) || this.#core.has(row.id) || this.#physics.has(row.id) ||
          row.source_edge_id !== record.incident.source_edge_id || !isDeepStrictEqual(row.position_m, record.incident.position_m)) {
        throw new Error(`Unexpected SUMO pedestrian incident admission: ${row.id}`);
      }
      await traci.removePerson(record.sumo_id);
      this.#exterior.delete(record.sumo_id);
      this.#physics.set(row.id, { ...record, takeoverTick: row.tick, takeoverPosition: row.position_m });
    }
    for (const { id } of requested) {
      const record = this.#staged.get(id);
      if (!this.#exterior.has(record.sumo_id) || this.#core.has(id)) throw new Error(`Unexpected pedestrian handoff: ${id}`);
      await traci.removePerson(record.sumo_id);
      this.#exterior.delete(record.sumo_id);
      this.#core.set(id, { ...record, entered: false });
    }
    for (const id of entered) {
      const record = this.#core.get(id);
      if (!record || record.entered) throw new Error(`Unexpected Junction pedestrian entry: ${id}`);
      record.entered = true;
      record.enteredTick = frame.observation.tick;
    }
    for (const row of taken_over) {
      const record = this.#core.get(row.id);
      if (!record?.entered || row.crosswalk_id !== record.binding.crosswalk_id || this.#physics.has(row.id)) {
        throw new Error(`Unexpected Junction pedestrian physics takeover: ${row.id}`);
      }
      this.#core.delete(row.id);
      this.#physics.set(row.id, { ...record, takeoverTick: row.tick, takeoverPosition: row.position_m });
    }
    for (const row of resumed) {
      const record = this.#physics.get(row.id);
      if (record?.incident) {
        if (!record.plan || row.source_edge_id !== record.incident.source_edge_id ||
            !isDeepStrictEqual(row.position_m, record.takeoverPosition) || this.#pending.has(record.sumo_id)) {
          throw new Error(`Unexpected Junction walking-edge return: ${row.id}`);
        }
        await traci.addWalkingPerson(record.sumo_id, record.plan);
        this.#physics.delete(row.id);
        this.#pending.set(record.sumo_id, { ...record, exitTick: row.tick });
        continue;
      }
      if (!record?.binding || row.crosswalk_id !== record.binding.crosswalk_id || this.#core.has(row.id)) {
        throw new Error(`Unexpected Junction pedestrian physics return: ${row.id}`);
      }
      this.#physics.delete(row.id);
      this.#core.set(row.id, { ...record, resumeTick: row.tick, resumePosition: row.position_m });
    }
    for (const row of removed) {
      const record = this.#physics.get(row.id);
      if (!record || row.crosswalk_id !== record.binding?.crosswalk_id || row.source_edge_id !== record.incident?.source_edge_id ||
          row.reason !== "pedestrian_physics_cleared") {
        throw new Error(`Unexpected Junction pedestrian physics clearance: ${row.id}`);
      }
      this.#physics.delete(row.id);
      this.#continuations.delete(record.sumo_id);
      this.#cleared.set(record.sumo_id, { sumo_id: record.sumo_id, core_id: row.id,
        ...(record.binding && { crosswalk_id: row.crosswalk_id, crossing_visit: record.arrival.crossing_visit ?? 1, handoff_tick: record.handoffTick }),
        ...(record.incident && { source_edge_id: row.source_edge_id, last_crossing_visit: record.lastVisit }),
        physics_takeover_tick: record.takeoverTick, cleared_tick: row.tick, takeover_position_m: record.takeoverPosition, reason: row.reason });
    }
    for (const row of exited) {
      const record = this.#core.get(row.id);
      if (!record?.entered || row.crosswalk_id !== record.binding.crosswalk_id || row.direction !== record.binding.direction ||
        row.position_m?.[2] !== 0 || distance(row.position_m, record.binding.exit) > ALIGNMENT_TOLERANCE_M) {
        throw new Error(`Unexpected Junction pedestrian exit: ${row.id}`);
      }
      await traci.addWalkingPerson(record.sumo_id, record.plan);
      this.#core.delete(row.id);
      this.#pending.set(record.sumo_id, { ...record, exitTick: row.tick, exitPosition: row.position_m });
    }
    this.validateOwnership(frame.observation, await traci.get(CMD.GET_PERSON, VAR.ID_LIST));
    this.#staged.clear();
    this.#stagedIncidents.clear();
  }
}
