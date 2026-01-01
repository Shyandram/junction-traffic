import { createHash } from "node:crypto";
import { InvalidBoundaryAction } from "../research/corridor-boundary.mjs";
import { VEHICLE_VARIABLES } from "./bridge.mjs";
import { CMD, RESPONSE, VAR } from "./traci.mjs";

export class SumoBoundaryInterrupted extends Error {
  constructor(tick, stage, lastCommittedTick, cause) {
    super(`Co-simulation interrupted at tick ${tick} during ${stage} (last committed tick ${lastCommittedTick}): ${cause?.message ?? cause}`,
      { cause });
    this.name = "SumoBoundaryInterrupted";
    Object.assign(this, { tick, stage, lastCommittedTick });
  }
}

/** Transport between a live SUMO process and the synchronous Junction boundary. */
export class SumoBoundarySession {
  #committedTick = 0;
  #sumoTick;
  #sumoDrained = false;
  #sumoStopped = false;
  #busy = false;
  #interruption;
  #historyHash;
  #observation;

  constructor({ traci, bridge, world, custody, control, feed, pedestrians, checkpointing = false, restored }) {
    Object.assign(this, { traci, bridge, world, custody, control, feed, pedestrians });
    if (checkpointing) this.#historyHash = createHash("sha256");
    if (restored) {
      if (!this.#historyHash || !Number.isSafeInteger(restored.observation?.tick) || restored.observation.tick < 1) {
        throw new Error("Invalid co-simulation recovery boundary");
      }
      this.#observation = restored.observation;
      this.#committedTick = restored.observation.tick;
      this.#historyHash.update(restored.actions);
    }
    this.receivingGroups = custody ? arrivals => custody.receivingGroups(arrivals.map(({ id }) =>
      ({ id, return_plan: bridge.trips.get(id).return_plan }))) : undefined;
  }

  async withJointCheckpoint(write) {
    if (!this.#historyHash || !this.#observation || !this.custody || this.#sumoStopped) {
      throw new Error("Checkpointing requires a committed bidirectional session");
    }
    this.#requireTick(this.#committedTick + 1);
    if (this.#sumoTick !== undefined) throw new Error("Cannot checkpoint after advancing SUMO without a matching Junction step");
    this.#busy = true;
    try {
      const custody = this.custody.checkpointState();
      return await write({ tick: this.#committedTick, observation: structuredClone(this.#observation),
        actionHash: this.#historyHash.copy().digest("hex"), bridge: this.bridge.checkpointState(), custody,
        pedestrians: this.pedestrians?.checkpointState() });
    } finally {
      this.#busy = false;
    }
  }

  #requireTick(tick) {
    if (this.#interruption) throw this.#interruption;
    if (this.#busy) throw new Error("A co-simulation operation is already in progress");
    if (tick !== this.#committedTick + 1) throw new Error(`Co-simulation expected tick ${this.#committedTick + 1}, got ${tick}`);
  }

  async advanceSumo(tick) {
    this.#requireTick(tick);
    if (this.#sumoStopped) throw new Error("The drained one-way SUMO clock was already stopped");
    if (this.#sumoTick === tick) throw new Error(`SUMO already advanced to tick ${tick}`);
    this.#busy = true;
    try {
      const simulation = await this.#advance(tick);
      this.#sumoTick = tick;
      this.#sumoDrained = !this.custody && !this.pedestrians && simulation[VAR.MIN_EXPECTED] === 0 && this.bridge.vehicles.size === 0;
      return simulation;
    } catch (cause) {
      this.#interruption = new SumoBoundaryInterrupted(tick, "SUMO advance", this.#committedTick, cause);
      throw this.#interruption;
    } finally {
      this.#busy = false;
    }
  }

  async #advance(tick) {
    const { bridge, custody, traci, feed } = this;
    const time = tick * bridge.step_s;
    const results = await traci.step(time);
    const simulation = results.find(result => result.response === RESPONSE.SIM)?.values;
    if (!Number.isFinite(simulation?.[VAR.TIME]) || Math.abs(simulation[VAR.TIME] - time) > 1e-6) {
      throw new Error(`Unexpected SUMO clock at tick ${tick}: ${simulation?.[VAR.TIME]}`);
    }
    for (const result of results) {
      if (result.response === RESPONSE.SIM) {
        for (const id of simulation[VAR.DEPARTED_IDS]) {
          const values = await traci.subscribeVehicle(id, VEHICLE_VARIABLES);
          if (await custody?.confirmDeparted(traci, id, tick, values[VAR.SPEED])) {
            values[VAR.ALLOWED_SPEED] = await traci.get(CMD.GET_VEHICLE, VAR.ALLOWED_SPEED, id);
            bridge.resume(id, values, tick);
          } else bridge.depart(id, values);
        }
        for (const id of simulation[VAR.ARRIVED_IDS]) {
          if (custody?.isCoreOwned(id) || custody?.isAwaitingSumo(id)) continue;
          bridge.arrive(id, tick);
        }
      } else if (result.response === RESPONSE.VEHICLE) bridge.update(result.id, result.values);
      else if (result.response === RESPONSE.TL) feed.set(result.id, result.values[VAR.TL_RED_YELLOW_GREEN_STATE]);
    }
    await this.pedestrians?.advance(traci, simulation, tick);
    return simulation;
  }

  async stepJunction(observation, { sumoStopped = false } = {}) {
    const tick = observation.tick + 1;
    this.#requireTick(tick);
    const offline = sumoStopped && this.#sumoDrained && this.#sumoTick === undefined;
    if (!offline && this.#sumoTick !== tick) throw new Error(`Junction is awaiting SUMO at tick ${tick}`);
    this.#busy = true;
    let stage = "before Junction step";
    try {
      if (!offline) this.traci.assertConnected?.();
      stage = "Junction step";
      const { bridge, control, feed, receivingGroups, pedestrians, world } = this;
      const validatedControl = typeof control === "function" && pedestrians?.validatePhysicsReturns ? context => {
        const result = control(context);
        pedestrians.validatePhysicsReturns(result?.physics);
        return result;
      } : control;
      const { action, frame } = bridge.step(world, { observation, control: validatedControl, signals: feed?.signals(), receivingGroups,
        pedestrianArrivals: pedestrians?.arrivals, pedestrianIncidents: pedestrians?.incidentArrivals });
      stage = "ownership exchange";
      const check = await this.#commit(frame);
      if (this.#historyHash) {
        this.#historyHash.update(`${JSON.stringify(action)}\n`);
        this.#observation = structuredClone(frame.observation);
      }
      this.#committedTick = tick;
      this.#sumoTick = undefined;
      this.#sumoStopped = offline;
      return { action, frame, check };
    } catch (cause) {
      // Invalid actions are rejected before the world commits and leave the acknowledged SUMO step available.
      if (stage === "Junction step" && cause instanceof InvalidBoundaryAction) throw cause;
      this.#interruption = new SumoBoundaryInterrupted(tick, stage, this.#committedTick, cause);
      throw this.#interruption;
    } finally {
      this.#busy = false;
    }
  }

  async #commit(frame) {
    const { bridge, custody, traci } = this;
    const check = bridge.record(frame);
    if (custody) {
      for (const { id } of frame.boundary.requested) {
        const trip = bridge.trips.get(id);
        const type_id = await traci.get(CMD.GET_VEHICLE, VAR.TYPE, trip.sumo_id);
        const speed_factor = await traci.get(CMD.GET_VEHICLE, VAR.SPEED_FACTOR, trip.sumo_id);
        await custody.accept(traci, id, { ...trip, type_id, speed_factor });
        bridge.suspend(trip.sumo_id);
      }
      for (const exit of frame.boundary.exited) await custody.offer(traci, exit);
      for (const removal of frame.boundary.removed ?? []) custody.clear(removal);
      const held = custody.coreCount + custody.waitingCount;
      if (custody.coreCount !== check.active + check.pending ||
          bridge.totals.departed !== bridge.totals.arrived + bridge.totals.removed + bridge.vehicles.size + held) {
        check.problems.push("Combined SUMO, Junction and return queue counts disagree");
      }
    }
    await this.pedestrians?.commit(traci, frame);
    return check;
  }
}
