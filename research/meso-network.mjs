import { indexIds, isId, isRecord, requireValid } from "./road-map.mjs";

const nonnegative = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => nonnegative(value) && value > 0;

function tripIds(trips) {
  const ids = indexIds(trips, "meso arrival");
  for (const trip of trips) {
    requireValid(isId(trip.type) && (trip.request_tick === undefined || nonnegative(trip.request_tick)),
      `Invalid meso arrival ${trip.id}`);
  }
  return ids;
}

export class MesoNetwork {
  #sections = new Map();
  #downstreamFirst;
  #upstream = new Map();
  #closed = new Set();
  #pending = new Map();
  #lastGrants = new Map();
  #ids = new Set();
  #tick;

  constructor(sections, { tick = 0 } = {}) {
    const ids = indexIds(sections, "meso section");
    requireValid(ids.size > 0 && nonnegative(tick), "Expected meso sections and nonnegative tick");
    const positions = new Map(sections.map(({ id }, index) => [id, index]));
    for (const { id, storage, travel_ticks, headway_ticks, successor_id = null } of sections) {
      requireValid([storage, travel_ticks, headway_ticks].every(positive), `Invalid meso section ${id}`);
      requireValid(successor_id === null || positions.get(successor_id) > positions.get(id),
        `Invalid meso successor for section ${id}: expected a later section`);
      this.#sections.set(id, { id, storage, travel_ticks, headway_ticks, successor_id, queue: [], last_release_tick: null });
      this.#upstream.set(id, []);
      this.#pending.set(id, []);
    }
    for (const section of this.#sections.values()) {
      if (section.successor_id !== null) this.#upstream.get(section.successor_id).push(section);
    }
    this.#downstreamFirst = [...this.#sections.values()].reverse();
    this.#tick = tick;
  }

  #validateClosures(closed, message) {
    requireValid(Array.isArray(closed), message);
    for (const id of closed) requireValid(this.#sections.has(id), message);
  }

  #validateEntries(arrivals) {
    for (const { id, entry_section_id } of arrivals) {
      requireValid(this.#sections.has(entry_section_id), `Unknown meso entry section for arrival ${id}`);
    }
  }

  #appendArrivals(arrivals) {
    for (const { entry_section_id, ...trip } of arrivals) this.#pending.get(entry_section_id).push(trip);
  }

  appendPath(outletId, sections) {
    const outlet = this.#sections.get(outletId);
    requireValid(outlet?.successor_id === null, "Expected an existing meso outlet section");

    const extension = new MesoNetwork(sections, { tick: this.#tick });
    const path = [...extension.#sections.values()];
    for (const [index, section] of path.entries()) {
      requireValid(!this.#sections.has(section.id), `Duplicate meso section ${section.id}`);
      requireValid(section.successor_id === (path[index + 1]?.id ?? null),
        `Invalid meso path successor for section ${section.id}`);
    }

    for (const section of path) {
      this.#sections.set(section.id, section);
      this.#upstream.set(section.id, extension.#upstream.get(section.id));
      this.#pending.set(section.id, extension.#pending.get(section.id));
    }
    outlet.successor_id = path[0].id;
    this.#upstream.get(outlet.successor_id).push(outlet);
    this.#downstreamFirst = extension.#downstreamFirst.concat(this.#downstreamFirst);
    return this.observe();
  }

  observe() {
    let pending = 0;
    let in_sections = 0;
    const slots = [];
    const sections = [];
    for (const { id, storage, travel_ticks, headway_ticks, queue } of this.#sections.values()) {
      const entry_closed = this.#closed.has(id);
      const waiting = this.#pending.get(id).length;
      const occupancy = queue.length;
      pending += waiting;
      in_sections += occupancy;
      slots.push([id, entry_closed ? 0 : Math.max(0, storage - occupancy - waiting)]);
      sections.push({ id, storage, travel_ticks, headway_ticks, occupancy, entry_closed,
        ready: occupancy > 0 && queue[0].ready_tick <= this.#tick });
    }
    return { tick: this.#tick, pending, in_sections, first_entry_slots: slots[0][1],
      entry_slots: Object.fromEntries(slots), sections };
  }

  // held_exits (plan ruling R2): sections that release nothing this tick (no transfer, no departure), e.g. a red signal.
  // It is a per-step input and never enters state or checkpoints, so the default [] keeps every trace unchanged.
  step({ arrivals = [], outlet_capacity = 0, closed_sections = [], held_exits = [] } = {}) {
    const ids = tripIds(arrivals);
    for (const id of ids) requireValid(!this.#ids.has(id), `Duplicate active meso ID ${id}`);
    const tick = this.#tick + 1;
    requireValid(nonnegative(outlet_capacity) && nonnegative(tick), "Invalid meso outlet capacity or tick");
    this.#validateClosures(closed_sections, "Unknown meso closed section");
    this.#validateClosures(held_exits, "Unknown meso held section");
    this.#validateEntries(arrivals);
    requireValid(this.#downstreamFirst.every(section => nonnegative(tick + section.travel_ticks)), "Meso travel deadline overflow");

    this.#appendArrivals(structuredClone(arrivals));
    this.#closed = new Set(closed_sections);
    this.#tick = tick;
    for (const id of ids) this.#ids.add(id);

    const departures = [];
    const transfers = [];
    const transferred = new Set();
    const held = new Set(held_exits);
    const canReceive = section => !this.#closed.has(section.id) && section.queue.length < section.storage;
    const canRelease = section => !held.has(section.id) && section.queue.length > 0 && section.queue[0].ready_tick <= tick &&
      (section.last_release_tick === null || tick - section.last_release_tick >= section.headway_ticks);
    const enter = (section, trip) => section.queue.push({ trip, ready_tick: tick + section.travel_ticks });
    const release = section => {
      section.last_release_tick = tick;
      return section.queue.shift().trip;
    };

    // Downstream releases free space for upstream traffic in the same tick.
    for (const section of this.#downstreamFirst) {
      if (section.successor_id === null && departures.length < outlet_capacity && canRelease(section)) {
        const trip = release(section);
        this.#ids.delete(trip.id);
        departures.push(trip);
      }
      if (!canReceive(section)) continue;
      const approaches = this.#upstream.get(section.id);
      const lastGrant = this.#lastGrants.get(section.id);
      const previous = approaches.findIndex(approach => approach.id === lastGrant);
      for (let offset = 1; offset <= approaches.length; offset++) {
        const approach = approaches[(previous + offset) % approaches.length];
        if (!canRelease(approach)) continue;
        const trip = release(approach);
        enter(section, trip);
        transfers.push({ trip: structuredClone(trip), from_section_id: approach.id, to_section_id: section.id });
        this.#lastGrants.set(section.id, approach.id);
        transferred.add(section.id);
        break;
      }
    }

    // Admit at most one trip per lane. Pending traffic can use any lane that did not receive a transfer.
    for (const section of this.#sections.values()) {
      const waiting = this.#pending.get(section.id);
      if (waiting.length && !transferred.has(section.id) && canReceive(section)) enter(section, waiting.shift());
    }
    return { tick, departures, transfers, observation: this.observe() };
  }

  checkpoint() {
    const pending = [];
    for (const [entry_section_id, waiting] of this.#pending) {
      for (const trip of waiting) pending.push({ ...trip, entry_section_id });
    }
    return structuredClone({ version: 1, tick: this.#tick, closed_sections: [...this.#closed],
      sections: [...this.#sections.values()], pending, last_grants: Object.fromEntries(this.#lastGrants) });
  }

  static fromCheckpoint(snapshot, { migrated = false } = {}) {
    requireValid(isRecord(snapshot) && snapshot.version === 1 && nonnegative(snapshot.tick), "Invalid meso checkpoint version or tick");
    const { sections, pending, tick, closed_sections, last_grants } = structuredClone(snapshot);
    const restored = new MesoNetwork(sections, { tick });
    restored.#validateClosures(closed_sections, "Invalid meso checkpoint closure");
    requireValid(Array.isArray(pending) && isRecord(last_grants), "Invalid meso checkpoint pending queue or grants");

    const trips = [...pending];
    for (const { id, queue, last_release_tick } of sections) {
      const section = restored.#sections.get(id);
      requireValid(Array.isArray(queue) && (migrated || queue.length <= section.storage) &&
        (last_release_tick === null || (nonnegative(last_release_tick) && last_release_tick <= tick)),
        "Invalid meso checkpoint queue");
      let previousReady = -1;
      for (const row of queue) {
        requireValid(isRecord(row) && nonnegative(row.ready_tick) &&
          (migrated ? row.ready_tick >= previousReady : row.ready_tick > previousReady) &&
          row.ready_tick <= tick + section.travel_ticks, "Invalid meso checkpoint travel deadline");
        previousReady = row.ready_tick;
        trips.push(row.trip);
      }
      section.queue = queue;
      section.last_release_tick = last_release_tick;
    }
    for (const [receiver, previous] of Object.entries(last_grants)) {
      requireValid(restored.#sections.get(previous)?.successor_id === receiver, "Invalid meso checkpoint merge grant");
      restored.#lastGrants.set(receiver, previous);
    }
    restored.#ids = tripIds(trips);
    restored.#validateEntries(pending);
    restored.#appendArrivals(pending);
    restored.#closed = new Set(closed_sections);
    return restored;
  }
}
