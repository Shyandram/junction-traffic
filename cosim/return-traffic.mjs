import { angleDifference, pointAt, polylineLength, project } from "./geometry.mjs";

const MAX_CONNECTING_DISTANCE_M = 10;
const CONNECTING_ACCELERATION_MPS2 = 1.5;

export function planSumoReturn(network, edges, exitIndex, coreLane, vehicleLength, vehicleClass, vehicleWidth) {
  const line = coreLane.centerline;
  const length = polylineLength(line);
  const { point, heading } = pointAt(line, length);
  let best;
  for (const index of [exitIndex, exitIndex + 1]) {
    const edge = network.edges.get(edges[index]);
    if (!edge) continue;
    for (const id of edge.lanes) {
      const lane = network.lanes.get(id);
      if (lane.internal || (lane.allow && !lane.allow.includes(vehicleClass)) || lane.disallow?.includes(vehicleClass) ||
          (lane.width !== undefined && lane.width < vehicleWidth) || !(lane.shapeLength > 0)) continue;
      if (edges[index + 1] !== undefined &&
          !network.connections.some(row => row.from === lane.edge && row.fromLane === lane.index && row.to === edges[index + 1])) continue;
      const hit = project(lane.shape, point);
      if (!hit || hit.distance > coreLane.width_m / 2 + 0.75 || angleDifference(hit.heading, heading) > Math.PI / 6) continue;
      const projected = hit.s * lane.length / lane.shapeLength;
      const station = Math.max(projected, vehicleLength);
      const advance = (station - projected) * lane.shapeLength / lane.length;
      const distance = Math.hypot(advance, hit.distance);
      if (advance > MAX_CONNECTING_DISTANCE_M || station >= lane.length - 0.05) continue;
      if (!best || distance < best.distance) best = { distance, plan: { edges: edges.slice(index),
        lane: lane.index, lane_id: id, station_m: station, speed_limit_mps: lane.speed, ...(advance > 0 && { bridged_distance_m: advance }) } };
    }
  }
  return best?.plan ?? null;
}

/** Jurisdiction transfers on successful commands and on SUMO's actual departure notification. */
export class SumoReturnQueue {
  #core = new Map();
  #ids = new Set();
  #pending = new Map();
  #occupiedLanes = new Set();
  completed = [];

  constructor(stepS = 0.1) { this.stepS = stepS; }

  get coreCount() { return this.#core.size; }
  get waitingCount() { return this.#pending.size; }
  get waiting() { return Array.from(this.#pending.values(), row => row.receipt); }
  isCoreOwned(id) { return this.#ids.has(id); }
  isAwaitingSumo(id) { return this.#pending.has(id); }

  checkpointState() {
    return structuredClone({ core: this.#core, completed: this.completed, ...(this.waitingCount && { pending: this.#pending }) });
  }

  restoreCheckpointState({ core, completed }) {
    if (this.coreCount || this.waitingCount || this.completed.length) throw new Error("Restore requires a new SUMO return queue");
    if (!(core instanceof Map) || !Array.isArray(completed) || new Set([...core.values()].map(record => record.sumo_id)).size !== core.size) {
      throw new Error("Invalid SUMO return checkpoint");
    }
    this.#core = structuredClone(core);
    this.#ids = new Set([...core.values()].map(record => record.sumo_id));
    this.completed = structuredClone(completed);
  }

  receivingGroups(arrivals = []) {
    const lanes = new Map();
    const group = (lane, id) => {
      if (!lanes.has(lane)) lanes.set(lane, { id: lane, agent_ids: [], slots: this.#occupiedLanes.has(lane) ? 0 : 1 });
      lanes.get(lane).agent_ids.push(id);
    };
    for (const [id, record] of this.#core) group(record.return_plan.lane_id, id);
    for (const { id, return_plan } of arrivals) group(return_plan.lane_id, id);
    return [...lanes.values()];
  }

  async accept(client, core_id, record) {
    if (this.#core.has(core_id) || this.#ids.has(record.sumo_id) || this.#pending.has(record.sumo_id)) {
      throw new Error(`Duplicate co-simulation custody: ${core_id}`);
    }
    await client.removeVehicle(record.sumo_id);
    this.#core.set(core_id, record);
    this.#ids.add(record.sumo_id);
  }

  async offer(client, exit) {
    const record = this.#core.get(exit.id);
    if (!record || this.#occupiedLanes.has(record.return_plan.lane_id) ||
        (record.end_lane_id !== undefined && record.end_lane_id !== exit.lane_id)) {
      throw new Error(`Unexpected co-simulation exit: ${exit.id}`);
    }
    const { sumo_id, type_id, speed_factor, return_plan } = record;
    const route_id = `junction-return:${exit.id}`;
    const limit = return_plan.speed_limit_mps;
    let speedCap = Math.min(limit, exit.speed_mps);
    const distance = return_plan.bridged_distance_m;
    let timing;
    if (distance > 0) {
      const reachedSpeed = Math.min(limit, Math.sqrt(speedCap ** 2 + 2 * CONNECTING_ACCELERATION_MPS2 * distance));
      const accelerating = (reachedSpeed - speedCap) / CONNECTING_ACCELERATION_MPS2;
      const cruise = Math.max(0, distance - (speedCap + reachedSpeed) / 2 * accelerating) / reachedSpeed;
      const departTick = exit.tick + Math.ceil((accelerating + cruise) / this.stepS);
      timing = { depart_s: departTick * this.stepS };
      speedCap = reachedSpeed;
    }
    // SUMO can reduce a "max" departure speed for an upcoming slow link or a shorter gap.
    const insertionFactor = speedCap > 0 ? Math.min(speed_factor, speedCap / limit) : speed_factor;
    await client.addRoute(route_id, return_plan.edges);
    await client.addVehicle(sumo_id, { route_id, type_id, lane: return_plan.lane, station_m: return_plan.station_m,
      speed_mps: speedCap > 0 ? "max" : 0, speed_factor: insertionFactor, ...timing });
    this.#core.delete(exit.id);
    this.#ids.delete(sumo_id);
    this.#occupiedLanes.add(return_plan.lane_id);
    const receipt = { sumo_id, core_id: exit.id, queued_tick: exit.tick, receiving_lane_id: return_plan.lane_id,
      exit_speed_mps: exit.speed_mps, insertion_speed_cap_mps: speedCap,
      ...(timing && { bridged_distance_m: distance, ...timing }) };
    this.#pending.set(sumo_id, { receipt, insertionFactor, originalFactor: speed_factor });
  }

  clear({ id }) {
    const record = this.#core.get(id);
    if (!record) throw new Error(`Unexpected co-simulation clearance: ${id}`);
    this.#core.delete(id);
    this.#ids.delete(record.sumo_id);
  }

  async confirmDeparted(client, id, inserted_tick, inserted_speed_mps) {
    const pending = this.#pending.get(id);
    if (!pending) return null;
    if (!Number.isFinite(inserted_speed_mps) || inserted_speed_mps < 0 ||
        inserted_speed_mps > pending.receipt.insertion_speed_cap_mps + 1e-6) {
      throw new Error(`Invalid SUMO insertion speed for ${id}: ${inserted_speed_mps}`);
    }
    if (pending.originalFactor !== pending.insertionFactor) {
      await client.setVehicleSpeedFactor(id, pending.originalFactor);
    }
    this.#pending.delete(id);
    this.#occupiedLanes.delete(pending.receipt.receiving_lane_id);
    const receipt = { ...pending.receipt, inserted_tick, inserted_speed_mps };
    this.completed.push(receipt);
    return receipt;
  }
}
